/** Raised paths, platforms, ramps and stone edges: drawing them, changing them afterwards, and what is said about them. */

import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { startApp } from "../browser.mjs";
import { ask, at, lookAt, makeMap, openMap, save, textOf, wait } from "./kit.mjs";

test("raised paths and ramps", { timeout: 400000 }, async (t) => {
  await using app = await startApp({ size: [1280, 720] });
  let page = await makeMap(app, { name: "Paths", template: "empty" });
  const shot = (name) => (process.env.SHOTS ? page.screenshot(path.join(process.env.SHOTS, `${name}.png`)) : null);
  const label = () => page.eval(() => studioMap.doc.history.undoLabel);
  const said = () => page.text(".statusbar");
  const chosen = () => page.eval(() => [...studioMap.selection]);
  const raised = () => ask(page, (map) => map.raised.map((r) => ({ ...r, points: r.points.map((p) => [p.x, p.z, p.y]), pads: r.points.map((p) => p.pad ?? null), start: r.start.kind, end: r.end.kind })));
  const ramps = () => ask(page, (map) => map.ramps);
  const problems = () => page.eval(() => studioMap.checkNow().map((p) => [p.message, p.thing]));
  /** A place at a height, for pointing at what stands there. */
  const over = (x, y, z) => page.eval((x, y, z) => (({ x: a, y: b }) => [a, b])(studioMap.view.stage.toPage(x, y, z)), x, y, z);
  const grip = async (kind, n = 0) => {
    await wait(60);
    return page.eval((kind, n) => {
      const { view } = studioMap;
      const box = view.stage.canvas.getBoundingClientRect();
      const all = view.labels.handles.filter((h) => h.handle.kind === kind).sort((a, b) => (a.handle.index ?? 0) - (b.handle.index ?? 0));
      return all[n] && [all[n].x + box.left, all[n].y + box.top];
    }, kind, n);
  };
  const drag = async (from, to, options = {}) => {
    await page.move(from);
    await wait(60);
    await page.drag(from, to, { steps: 8, ...options });
    await wait(80);
  };
  const mode = (id) => page.click(`[data-mode="${id}"]`);
  const pictureOf = (title, id) => page.eval((title, id) => [...document.querySelectorAll(".properties .choice-block")].find((b) => b.querySelector("h4")?.textContent === title).querySelector(`[data-id="${id}"]`).click(), title, id);
  // A hill in the north, for paths and ramps to lead up to.
  await page.eval(async () => {
    const { setWhere } = await import("/lib/map/index.js");
    studioMap.doc.change("hill", (map) => ((map.player_spawn = [0, 14]), setWhere(map, (x, z) => (z < -8 && x > 0 ? -1 : 1), 2)));
  });
  await lookAt(page, 0, 1, 30);
  const start = await textOf(page);
  const undoAll = async () => {
    for (let i = 0; i < 60 && (await label()) !== "hill"; i++) await page.key("Ctrl+Z");
    assert.equal(await textOf(page), start, "everything can be undone");
  };

  await t.test("clicks make a path with stairs, which joins the hill at its height", async () => {
    await page.key("3");
    await mode("path");
    await page.click(await at(page, -7.5, 6.5));
    await wait(420);
    // Where that is now: the path will stand higher there, and people don't aim at that.
    const bend = await at(page, -7.2, -2.5);
    await page.move(bend);
    await wait(80);
    // What's shown is real already: it stands in the map, but can't be undone yet.
    assert.deepEqual((await raised()).map((r) => [r.points, r.start, r.end]), [[[[-7.5, 6.5, 1.5], [-7.5, -2.5, 1.5]], "stairs", "stairs"]]);
    assert.equal(await label(), "hill");
    // The view stays where it is, though the ground in its middle rises: else the next click would land beside the pointer.
    const eye = () => page.eval(() => studioMap.view.rig.camera.position.toArray());
    const before = await eye();
    await page.move(await at(page, 0, 1));
    await wait(250);
    assert.ok((await ask(page, (map, { view }) => view.heightAt(0.5, 1.5))) >= 1.5);
    assert.deepEqual(await eye(), before);
    await page.move(bend);
    await wait(80);
    await page.click(bend);
    await wait(420);
    // Joined to the hill it's as high as that, whatever the slider says; so that's said below it.
    const says = () => page.text(".draw-panel .step-says");
    assert.match(await says(), /^(As high as a person|[\d.]+ times a person)\.$/);
    await page.move(await over(5.5, 2, -11.5));
    await wait(120);
    assert.equal(await says(), "This one is 2 high, as it joins what's there.");
    await page.click(await over(5.5, 2, -11.5));
    await wait(420);
    await shot("paths-1-drawing");
    await page.key("Enter");
    const [r] = await raised();
    assert.deepEqual([r.points, r.start, r.end, r.width, r.rail], [[[-7.5, 6.5, 2], [-7.5, -2.5, 2], [5.5, -11.5, 2]], "stairs", "join", 3, "none"], "all of it is as high as the hill");
    assert.deepEqual(await problems(), []);
    assert.equal(await label(), "build a raised path");
    assert.deepEqual(await chosen(), ["raised r1"]);
    await shot("paths-2-made");
    const made = await textOf(page);
    await page.key("Ctrl+Z");
    assert.equal(await textOf(page), start, "one step to undo");
    await page.key("Ctrl+Shift+Z");
    assert.equal(await textOf(page), made);
  });

  await t.test("Backspace, undo and Esc while drawing", async () => {
    await undoAll();
    await page.click(await at(page, -7.5, 6.5));
    await wait(420);
    await page.click(await at(page, -7.5, -1.5));
    await wait(420);
    await page.click(await at(page, 3.5, -1.5));
    await wait(100);
    assert.equal((await raised())[0].points.length, 3);
    await page.key("Ctrl+Z");
    await page.eval(() => studioMap.tool.leave());
    assert.equal((await raised())[0].points.length, 2, "undo takes the last point back, not what was done before");
    await page.key("Backspace");
    assert.equal((await raised())[0].points.length, 1);
    await page.key("Escape");
    assert.equal(await textOf(page), start);
    assert.equal(await page.eval(() => studioMap.tool.id), "paths", "Esc only lets the drawing be");
    // A path needs two points; a double click ends one, also if the hand trembles.
    const [x, y] = await at(page, -7.5, 6.5);
    await page.click([x, y]);
    await wait(420);
    const [u, v] = await at(page, 2.5, 6.5);
    await page.click([u, v]);
    await page.click([u + 3, v + 2]);
    assert.deepEqual((await raised()).map((r) => r.points), [[[-7.5, 6.5, 1.5], [2.5, 6.5, 1.5]]]);
    assert.equal(await label(), "build a raised path");
    await undoAll();
  });

  await t.test("one drag makes a straight path, and the height keys work while drawing", async () => {
    await page.key("Escape");
    await page.key("3");
    await mode("path");
    const [from, to] = [await at(page, -8.5, 4.5), await at(page, 4.5, 5.2)];
    await page.move(from);
    await page.down();
    await page.move([(from[0] + to[0]) / 2, to[1]]);
    await page.move(to);
    await page.key("PageUp");
    assert.equal((await raised())[0].points[0][2], 3);
    await page.key("PageDown");
    await page.up();
    assert.deepEqual((await raised()).map((r) => [r.points, r.start, r.end]), [[[[-8.5, 4.5, 1.5], [4.5, 4.5, 1.5]], "stairs", "stairs"]], "in line, though the mouse was not quite");
    // Only one panel with these settings at a time: that of the chosen path, till one asks for the next one's.
    const panels = () => page.eval(() => [".tool-panel", ".properties"].map((p) => document.querySelectorAll(`${p} .picture-card:not([data-mode])`).length > 0));
    assert.deepEqual(await panels(), [false, true]);
    assert.match(await page.text(".tool-panel"), /settings on the right are for the chosen path/);
    await shot("paths-3b-chosen");
    await page.click(".stepped-back .button");
    assert.deepEqual(await panels(), [true, true]);
    assert.match(await page.text(".tool-panel"), /For the next path/);
    await page.key("Escape");
    assert.deepEqual(await panels(), [true, false]);
    assert.doesNotMatch(await page.text(".tool-panel"), /For the next path/);
    await page.eval(() => studioMap.select(["raised r1"]));
    await wait(60);
  });

  await t.test("its points, height and settings can be changed", async () => {
    await drag(await grip("point", 1), await at(page, 6.5, 1.5));
    assert.equal(await label(), "move a point");
    assert.deepEqual((await raised())[0].points[1], [6.5, 1.5, 1.5]);
    await page.move(await grip("more", 0));
    assert.match(await said(), /Drag it to bend the path here/);
    // The small grip becomes a point of its own.
    await drag(await grip("more", 0), await over(-1.5, 1.5, 7.5));
    assert.equal(await label(), "add a point");
    assert.equal((await raised())[0].points.length, 3);
    const lift = await grip("lift");
    await drag(lift, [lift[0], lift[1] - 45]);
    assert.equal(await label(), "lift the path");
    const high = (await raised())[0].points.map((p) => p[2]);
    assert.ok(high[0] > 2 && high.every((y) => y === high[0]), `${high}`);
    await page.key("Ctrl+Z");
    // The keys lift by the step of the ground's layout.
    await page.move(await over(6.5, 1.5, 1.5));
    await page.key("PageUp");
    await page.key("PageUp");
    assert.deepEqual((await raised())[0].points.map((p) => p[2]), [4.5, 4.5, 4.5]);
    await page.key("PageDown");
    await page.key("PageDown");
    assert.deepEqual((await raised())[0].points.map((p) => p[2]), [1.5, 1.5, 1.5]);
    for (const [title, id, field, value] of [["Rail", "battlements", "rail", "battlements"], ["Stone", "rubble_stone", "edge", "rubble_stone"], ["Begins with", "ramp", "start", "ramp"], ["Ends with", "wall", "end", "wall"]]) {
      await pictureOf(title, id);
      assert.equal((await raised())[0][field], value);
      assert.equal(await page.eval((title, id) => [...document.querySelectorAll(".properties .choice-block")].find((b) => b.querySelector("h4")?.textContent === title).querySelector(`[data-id="${id}"]`).getAttribute("aria-pressed"), title, id), "true");
    }
    await shot("paths-3-changed");
    assert.deepEqual(await page.eval(() => {
      const panel = document.querySelector(".properties").parentElement;
      const edge = panel.getBoundingClientRect().left + panel.clientWidth;
      return [...panel.querySelectorAll("*")].filter((e) => e.getBoundingClientRect().right > edge + 0.5).map((e) => `${e.className}: ${e.textContent.slice(0, 30)}`);
    }), [], "nothing sticks out of the panel");
    // An end that is told to join takes the height of what is there, and the rest of the path stays up.
    await pictureOf("Ends with", "join");
    assert.deepEqual((await raised())[0].points.map((p) => p[2]), [1.5, 1.5, 0]);
    assert.deepEqual(await problems(), []);
    await page.key("Ctrl+Z");
    // A point that is clicked can be made a platform, or taken away.
    await page.click(await grip("point", 1));
    assert.match(await page.text(".point-box"), /Point 2 of 3/);
    await page.click(".point-box input[type=checkbox]");
    assert.deepEqual((await raised())[0].pads[1], [7, 7]);
    await page.click(await grip("point", 1));
    await page.key("Delete");
    assert.equal((await raised())[0].points.length, 2, "Delete is for the point that was clicked");
    await page.key("Delete");
    assert.equal((await raised()).length, 0, "and then for the path");
    await undoAll();
  });

  await t.test("paths branch off each other, and go up together", async () => {
    await page.eval(() => studioMap.tools.paths.setPath({ width: 3, rail: "none", edge: "castle_stone" }));
    await drag(await at(page, -7.5, 7.5), await at(page, -7.5, -4.5));
    await page.key("Escape");
    await page.click(await over(-7.5, 1.5, 1.5));
    await wait(420);
    await page.click(await at(page, 3.5, 1.5));
    await wait(420);
    await page.key("Enter");
    assert.deepEqual((await raised()).map((r) => [r.points, r.start, r.end])[1], [[[-7.5, 1.5, 1.5], [3.5, 1.5, 1.5]], "join", "stairs"]);
    assert.deepEqual(await problems(), []);
    await shot("paths-4-branch");
    await page.key("Escape");
    await page.move(await over(-7.5, 1.5, 5.5));
    await page.key("PageUp");
    const both = await raised();
    assert.deepEqual(both[0].points.map((p) => p[2]), [3, 3]);
    assert.equal(both[1].points[0][2], 3, "the branch still meets it");
    assert.deepEqual(await problems(), []);
    await undoAll();
    // Where there's no room for its stairs, that's said at once.
    await page.key("3");
    await mode("path");
    await page.eval(async () => {
      const { addPiece } = await import("/lib/map/index.js");
      studioMap.doc.change("house", (map) => addPiece(map, { piece: "cottage_red", x: 4.5, z: -6.5 }).dirty);
    });
    await page.click(await at(page, 4.5, 6.5));
    await wait(420);
    await page.click(await at(page, 4.5, -1.5));
    await wait(420);
    await page.key("Enter");
    assert.match(await said(), /The end of the raised path leads nowhere: something is in the way/);
    assert.deepEqual((await problems()).map((p) => p[1]), ["raised r1"]);
    await undoAll();
  });

  await t.test("one that begins on another one's border joins its middle", async () => {
    const before = await textOf(page);
    await page.eval(async () => {
      const lib = await import("/lib/map/index.js");
      studioMap.doc.change("test", (m) => lib.addRaised(m, { points: [{ x: -10, z: 0.5, y: 1.5 }, { x: 10, z: 0.5, y: 1.5 }], width: 3, start: { kind: "stairs" }, end: { kind: "stairs" } }));
      studioMap.setTool("paths");
      studioMap.tools.paths.set({ mode: "path" });
    });
    // Just beside it: the new one is wide enough to reach into it.
    await page.click(await at(page, 0, 3));
    await wait(400);
    await page.click(await at(page, 0, 10));
    await page.key("Enter");
    const [first, start] = await ask(page, (map) => [map.raised.at(-1).points[0], map.raised.at(-1).start.kind]);
    assert.equal(start, "join");
    assert.ok(Math.abs(first.z - 0.5) < 0.01 && Math.abs(first.y - 1.5) < 0.01, JSON.stringify(first));
    await page.eval(() => studioMap.setTool("select"));
    while ((await label()) !== "hill" && (await textOf(page)) !== before) await page.key("Ctrl+Z");
  });

  await t.test("a platform by itself, and one on a path", async () => {
    await page.key("3");
    await mode("platform");
    await drag(await at(page, -5.5, -3.5), await at(page, 1.5, 1.5));
    const [p] = await raised();
    assert.deepEqual([p.start, p.end, p.pads.length], ["wall", "stairs", 2], JSON.stringify(p));
    assert.deepEqual(await ask(page, (map, { view }) => [[-5.5, -3.5], [1.5, 1.5], [2.5, 1.5], [-5.5, 2.5]].map(([x, z]) => view.heightAt(x, z))), [1.5, 1.5, 0, 0], "it covers the box that was drawn");
    assert.deepEqual(await problems(), []);
    await shot("paths-5-platform");
    // Its corners make it larger, and its stairs can lead down on any side.
    await drag(await grip("corner", 0), await over(-8, 1.5, -5));
    assert.equal(await label(), "change the platform's size");
    const highs = (...places) => ask(page, (map, { view }, places) => places.map(([x, z]) => Math.round(view.heightAt(x, z) * 10) / 10), places);
    assert.deepEqual(await highs([-7.5, -4.5], [1.5, 1.5], [-8.5, -4.5], [-7.5, -5.5]), [1.5, 1.5, 0, 0]);
    await page.eval(() => [...document.querySelectorAll(".properties .choice button, .properties .group button")].find((b) => b.textContent.trim() === "E").click());
    assert.equal(await label(), "turn the stairs");
    assert.deepEqual(await highs([-7.5, -4.5], [1.5, 1.5], [-3, 2.5]), [1.5, 1.5, 0]);
    assert.ok((await highs([2.5, -1.5]))[0] > 0.8, "stairs in the east now");
    assert.deepEqual(await problems(), []);
    await shot("paths-5b-platform");
    await mode("path");
    await drag(await at(page, -9.5, 7.5), await at(page, 6.5, 7.5));
    await mode("platform");
    await page.click(await over(-1.5, 1.5, 7.5));
    const path2 = (await raised())[1];
    assert.deepEqual([path2.points.length, path2.pads[1]], [3, [7, 7]]);
    await undoAll();
  });

  await t.test("ramps of three kinds, which end at the cliff's edge", async () => {
    await page.key("3");
    await mode("ramp");
    for (const [kind, x] of [["earth", 3], ["rock", 8.5], ["stone", 13.5]]) {
      await page.click(`.tool-panel .picture-card[data-id="${kind}"]`);
      await drag(await at(page, x, -1.5), await at(page, x + 0.4, -10));
      assert.equal(await label(), "build a ramp");
      const ramp = (await ramps()).at(-1);
      assert.equal(ramp.kind, kind);
      assert.ok(Math.abs(ramp.to[1] - (kind === "stone" ? -8.5 : -8)) < 0.1 && Math.abs(ramp.to[0] - ramp.from[0]) < 0.01, `straight, and to the edge: ${JSON.stringify(ramp)}`);
      assert.match(await said(), /Easy to walk up|people can walk up/);
      await page.key("Escape");
    }
    assert.equal((await ramps()).length, 3, "each choice was for the next one");
    assert.deepEqual(await problems(), []);
    await shot("paths-6-ramps");
    // Begun right at the foot, the ramp takes the room it needs.
    await undoAll();
    await page.click('.tool-panel .picture-card[data-id="earth"]');
    const [from, to] = [await at(page, 6, -7.2), await at(page, 6, -9)];
    await page.move(from);
    await page.down();
    await page.move([to[0], (from[1] + to[1]) / 2]);
    await page.move(to);
    await wait(80);
    await page.up();
    assert.match(await said(), /begins further out/);
    assert.deepEqual(await problems(), []);
    assert.ok((await ramps())[0].from[1] > -4, JSON.stringify(await ramps()));
    // Pushed together it gets too steep: that's said, and stands under Problems with a way there.
    await drag(await grip("point", 0), await at(page, 6, -6.9));
    const [[message, thing]] = await problems();
    assert.match(message, /The ramp is too steep to walk/);
    assert.equal(thing, "ramps ramp1");
    await page.key("Escape");
    await page.eval(() => studioMap.showPanel("problems"));
    await page.click(".problem-panel button, .problem-panel [role=button], .problem-panel li");
    assert.deepEqual(await chosen(), ["ramps ramp1"], "a click on the problem goes there");
    // Pulling its foot away makes it easy.
    await wait(700);
    await drag(await grip("point", 0), await at(page, 6, -1));
    assert.equal(await label(), "move the ramp");
    assert.deepEqual(await problems(), []);
    await undoAll();
    // A click on the cliff finds foot and top by itself. On level ground there's no ramp.
    await page.key("3");
    await mode("ramp");
    await lookAt(page, 0, 1, 30);
    await page.click(await at(page, 6, -7));
    assert.equal((await ramps()).length, 1);
    assert.deepEqual(await problems(), []);
    await page.key("Escape");
    await drag(await at(page, -8, 8), await at(page, -8, 3));
    assert.equal((await ramps()).length, 1);
    assert.match(await said(), /level ground/);
    await undoAll();
  });

  await t.test("stone edges for a whole block or a part of it", async () => {
    await page.key("3");
    await mode("edge");
    await page.click('.tool-panel .picture-card[data-id="castle_stone"]');
    await page.click('.tool-panel .picture-card[data-id="battlements"]');
    await page.click(await over(6, 2, -11));
    assert.equal(await label(), "edge of stone blocks");
    const rock = (x, z) => ask(page, (map, _, x, z) => map.cliffs[map.rock[(z + 26) * 56 + x + 28]], x, z);
    assert.deepEqual([await rock(3, -9), await rock(15, -12), await rock(3, -5)], ["castle_stone:battlements", "castle_stone:battlements", await rock(-5, 5)]);
    await page.move(await at(page, -3, 4));
    await wait(80);
    await shot("paths-7-edges");
    await page.click(await at(page, -4, 4));
    assert.match(await said(), /no block here/);
    // The same choice stands in the Paint tool, with all kinds of rock.
    await page.key("4");
    await mode("rock");
    await page.click('.tool-panel .card[data-id="earth"]');
    await page.eval(() => [...document.querySelectorAll(".tool-panel .form button")].find((b) => b.textContent === "Brush").click());
    await page.click(await over(6, 2, -8.5));
    assert.equal(await rock(6, -9), "earth");
    assert.equal(await rock(15, -12), "castle_stone:battlements");
    await undoAll();
    await page.eval(() => studioMap.edges.set({ whole: true, cliff: "castle_stone", rail: "none" }));
  });

  await t.test("trees in the way go, and stay where a path was let be", async () => {
    await page.eval(async () => {
      const { addPiece, mergeDirty } = await import("/lib/map/index.js");
      studioMap.doc.change("trees", (map) => mergeDirty(...[["tree_green_s", -4.5, 4.5], ["bush_green", 0.5, 4.5], ["tree_green_s", 0.5, 9.5]].map(([piece, x, z]) => addPiece(map, { piece, x, z }).dirty)));
    });
    const pieces = () => ask(page, (map) => map.pieces.map((p) => p.piece));
    await page.key("3");
    await mode("path");
    const [from, to] = [await at(page, -8.5, 4.5), await at(page, 4.5, 4.5)];
    await page.click(from);
    await wait(420);
    await page.move(to);
    await wait(100);
    assert.deepEqual(await pieces(), ["tree_green_s"], "two are gone while it's still being drawn");
    assert.match(await said(), /1 tree and 1 bush will make way/);
    await page.move(await at(page, -8.5, 9.5));
    await wait(100);
    assert.equal((await pieces()).length, 3, "led elsewhere, they're back");
    await page.key("Escape");
    assert.equal((await pieces()).length, 3);
    await drag(from, to);
    assert.deepEqual(await pieces(), ["tree_green_s"]);
    assert.match(await said(), /1 tree and 1 bush made way/);
    await page.key("Ctrl+Z");
    assert.equal((await pieces()).length, 3, "all in one step");
    await undoAll();
  });

  await t.test("in the Select tool: choosing, moving, turning, copying", async () => {
    await drag(await at(page, -7.5, 7.5), await at(page, -7.5, 1.5));
    await page.key("1");
    await page.click(await over(-7.5, 1.5, 4.5));
    assert.deepEqual(await chosen(), ["raised r1"]);
    assert.equal(await page.eval(() => studioMap.nameOf([...studioMap.selection])), "Raised path");
    // Held at the path itself, beside its grips.
    await drag(await over(-6.6, 1.5, 6.6), await over(-1.6, 1.5, 5.6));
    assert.deepEqual((await raised())[0].points, [[-2.5, 6.5, 1.5], [-2.5, 0.5, 1.5]]);
    await page.key("r");
    const [a, b] = (await raised())[0].points;
    assert.equal(a[1], b[1], "it lies across now");
    assert.equal(Math.abs(a[0] - b[0]), 6);
    await page.key("Ctrl+D");
    assert.equal((await raised()).length, 2);
    assert.deepEqual(await chosen(), ["raised r2"]);
    assert.deepEqual(await problems(), []);
    await page.key("ArrowDown");
    await page.key("Delete");
    assert.equal((await raised()).length, 1);
    // They stand in the list, and a box chooses them.
    await page.key("Escape");
    await page.waitFor(() => /Raised paths \(1\)/.test(document.querySelector(".outliner").textContent));
    await undoAll();
  });

  await t.test("saved, opened again, and the same", async () => {
    await page.key("3");
    await mode("path");
    await page.click(await at(page, -7.5, 6.5));
    await wait(420);
    await page.click(await at(page, -7.5, -2.5));
    await wait(100);
    // Saving finishes what is being drawn.
    await save(page);
    assert.equal((await raised()).length, 1);
    assert.equal(await page.eval(() => studioMap.doc.built), true);
    const text = await textOf(page);
    page.expectNoErrors();
    page = await openMap(app, "art/maps/paths.map.json");
    assert.equal(await textOf(page), text);
    assert.deepEqual((await raised()).map((r) => r.points), [[[-7.5, 6.5, 1.5], [-7.5, -2.5, 1.5]]]);
    page.expectNoErrors();
  });
});
