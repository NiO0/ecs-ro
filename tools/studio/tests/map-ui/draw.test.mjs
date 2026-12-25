/** Paths, fences, hedges and walls drawn by hand, with mouse and keyboard: `web/map/tools/pencil.js`, `tools/grips.js` and `openings.js`. */

import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { startApp } from "../browser.mjs";
import { ask, at, lookAt, makeMap, save, textOf, wait } from "./kit.mjs";

/** What a hand does on the map, with places in cells or, with "px", on the page. */
function handOn(page) {
  const place = async (p) => (p[2] === "px" ? [p[0], p[1]] : at(page, ...p));
  const things = (list) => ask(page, (map, _, list) => map[list].map((t) => ({ ...t })), list);
  const steps = () => page.eval(() => studioMap.doc.history.past?.length ?? studioMap.doc.history.steps?.length);
  return {
    place, things, steps,
    mode: (id) => page.click(`[data-mode="${id}"]`),
    /** Presses, moves along the places and lets go. `hold`: called before letting go. */
    async stroke(places, { modifiers, hold, n = 6 } = {}) {
      let last = await place(places[0]);
      await page.move(last, { modifiers });
      await wait(120);
      await page.down(last, { modifiers });
      for (const next of places.slice(1)) {
        const to = await place(next);
        for (let k = 1; k <= n; k++) {
          await page.move([last[0] + ((to[0] - last[0]) * k) / n, last[1] + ((to[1] - last[1]) * k) / n], { modifiers });
          await wait(12);
        }
        last = to;
      }
      await wait(60);
      await hold?.();
      await page.up({ modifiers });
      await wait(200);
    },
    async corners(places, options) {
      for (const p of places) {
        await page.click(await place(p), options);
        await wait(420);
      }
    },
    /** Points at a place, slowly enough for the grips to show. */
    async point(p) {
      const [x, y] = await place(p);
      await page.move([x - 3, y]);
      await page.move([x, y]);
      await wait(180);
    },
    /** Where a grip is on the page: the `n`th of its kind along the line; of the two at the sides the lower one. */
    async grip(kind, n = 0) {
      const found = await page.eval((kind, n) => {
        const { labels, stage } = studioMap.view;
        const box = stage.canvas.getBoundingClientRect();
        const all = labels.handles.filter((h) => h.handle.grip && h.handle.kind === kind);
        const g = kind === "side" ? all.toSorted((a, b) => b.y - a.y)[n] : all.toSorted((a, b) => a.handle.index - b.handle.index)[n];
        return g ? [g.x + box.left, g.y + box.top, "px"] : null;
      }, kind, n);
      assert.ok(found, `there is no ${kind} to pull`);
      return found;
    },
    grips: () => page.eval(() => studioMap.view.labels.handles.filter((h) => h.handle.grip).length),
    wheel: async (dy) => {
      const [x, y] = page.mouse;
      await page.send("Input.dispatchMouseEvent", { type: "mouseWheel", x, y, deltaX: 0, deltaY: dy, buttons: 1, button: "left", modifiers: 0 });
      await wait(80);
    },
    openings: (id) => ask(page, async (map, { kit }, id) => (await import("/lib/map/index.js")).openingsOf(map, kit, id).map(({ x, z, as, choice }) => ({ x, z, as, choice })), id),
  };
}
const far = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

test("drawing", { timeout: 240000 }, async (t) => {
  await using app = await startApp({ size: [1600, 900] });
  const page = await makeMap(app, { name: "Drawn", template: "empty" });
  const shot = (name) => (process.env.SHOTS ? page.screenshot(path.join(process.env.SHOTS, `${name}.png`)) : null);
  const { corners, grip, grips, mode, openings, point, stroke, things, wheel } = handOn(page);
  const said = () => page.text(".statusbar");
  const free = (...cells) => ask(page, (map, { live }, cells) => cells.map(([x, z]) => live.grid.isFree(x, z)), cells);
  await lookAt(page, 0, 0, 24);
  const empty = await textOf(page);

  await t.test("a path is drawn freely, and is one step for undo", async () => {
    await page.key("3");
    assert.equal(await page.eval(() => document.querySelector('[data-mode="road"]').getAttribute("aria-pressed")), "true", "Draw begins with paths");
    await stroke([[-10, 4], [-4, 1], [2, 3], [9, 0]], {
      hold: async () => assert.equal((await things("roads")).length, 1, "it's there while the button is still down"),
    });
    const [road] = await things("roads");
    assert.ok(road.points.length < 9, `a clean line, not ${road.points.length} dots`);
    assert.ok(far(road.points[0], [-10, 4]) < 0.3 && far(road.points.at(-1), [9, 0]) < 0.3, "it goes from where to where it was drawn");
    assert.equal(road.width, 3);
    await page.key("Ctrl+Z");
    assert.equal(await textOf(page), empty);
    // Under the pointer there's nothing any more, and another tool doesn't look for it.
    await page.key("1");
    await page.key("3");
    page.expectNoErrors();
    await page.key("Ctrl+Y");
    assert.equal((await things("roads")).length, 1);
  });

  await t.test("a fence across it gets a gate, and only there one can walk through", async () => {
    await mode("fence");
    await stroke([[-1, -7], [0, 0], [-1, 9]]);
    const [fence] = await things("drawn");
    assert.equal(fence.kind, "fence");
    const [gate, ...more] = await openings(fence.id);
    assert.equal(more.length, 0);
    assert.equal(gate.as, "gate");
    assert.deepEqual(await free([Math.floor(gate.x), Math.floor(gate.z)], [-1, -5], [-1, 7]), [true, false, false]);
    await shot("draw-gate");
  });

  await t.test("the gate goes with the path while the path is bent", async () => {
    const [before] = await openings("line1");
    await point([-4, 1.4]);
    assert.ok(await grips(), "the handles show without a click");
    assert.equal(await ask(page, (map, { selection }) => selection.size), 0, "and nothing is chosen");
    const dot = await grip("point", 1);
    await stroke([dot, [dot[0], dot[1] + 130, "px"]], {
      hold: async () => {
        const [now] = await openings("line1");
        assert.ok(now.z - before.z > 1.5, `it has gone from ${before.z} to ${now.z} while the button is still down`);
        assert.deepEqual(await free([Math.floor(now.x), Math.floor(now.z)], [Math.floor(before.x), Math.floor(before.z - 1)]), [true, false]);
        await shot("draw-bend");
      },
    });
    await page.key("Ctrl+Z");
    assert.deepEqual(await openings("line1"), [before], "one step back, and it's where it was");
  });

  await t.test("between two dots there's a new one", async () => {
    const [{ points: before }] = await things("roads");
    await point([-7, 2.6]);
    const small = await grip("more");
    await stroke([small, [small[0], small[1] - 60, "px"]]);
    assert.equal((await things("roads"))[0].points.length, before.length + 1);
    // Del takes the dot under the pointer away, and not the path.
    await page.key("Del");
    assert.deepEqual((await things("roads"))[0].points.length, before.length);
    await page.key("Ctrl+Z");
    await page.key("Ctrl+Z");
  });

  await t.test("an end is pulled on, and back along the path", async () => {
    await point([8, 0.2]);
    await stroke([await grip("end", 1), [12, -2], [13, 2]]);
    let [road, ...more] = await things("roads");
    assert.equal(more.length, 0, "it's still one path");
    assert.ok(far(road.points.at(-1), [13, 2]) < 0.4, `it ends at ${road.points.at(-1)}`);
    await point([12.6, 1]);
    await stroke([await grip("end", 1), [12, -1.6], [9, 0], [6, 1.2]]);
    [road] = await things("roads");
    assert.ok(far(road.points.at(-1), [6, 1.4]) < 1, `it ends at ${road.points.at(-1)}`);
    assert.ok(road.points.every(([x]) => x < 6.6), "nothing of it is left beyond");
    await page.key("Ctrl+Z");
    await page.key("Ctrl+Z");
    assert.ok(far((await things("roads"))[0].points.at(-1), [9, 0]) < 0.3);
  });

  await t.test("a new stroke from an end goes on with the line", async () => {
    await mode("road");
    await stroke([[9, 0], [10, 5]]);
    const roads = await things("roads");
    assert.equal(roads.length, 1);
    assert.ok(far(roads[0].points.at(-1), [10, 5]) < 0.4);
    await page.key("Ctrl+Z");
  });

  await t.test("sizes: at the side, over the top, and with the wheel", async () => {
    await point([-4, 1.4]);
    const side = await grip("side");
    await stroke([side, [side[0], side[1] + 60, "px"]], { hold: async () => assert.match(await page.eval(() => studioMap.view.labels.list?.map((l) => l.text).join() ?? "wide"), /wide/) });
    const [{ width }] = await things("roads");
    assert.ok(width > 3.5, `the path is ${width} wide now`);
    await point([-0.7, 6, 0.6]);
    const top = await grip("top");
    await stroke([top, [top[0], top[1] - 30, "px"]]);
    const [{ height }] = await things("drawn");
    assert.ok(height > 1.2, `the fence is ${height} high now`);
    await page.key("Ctrl+Z");
    await page.key("Ctrl+Z");
    await mode("road");
    const camera = await page.eval(() => studioMap.view.rig.goal.height);
    await stroke([[-10, -8], [-4, -8]], { hold: async () => (await wheel(-100), await wheel(-100)) });
    assert.equal((await things("roads")).at(-1).width, 4);
    assert.equal(await page.eval(() => studioMap.view.rig.goal.height), camera, "the view stays while the button is down");
    assert.equal(await page.eval(() => document.querySelector(".draw-panel input[type=number], .draw-panel .field-number input, .draw-panel input.input")?.value), "4", "the next one is as wide");
    await page.key("Ctrl+Z");
  });

  await t.test("an opening can be something else, and by itself again", async () => {
    const [gate] = await openings("line1");
    await point([gate.x, gate.z]);
    assert.match(await said(), /A gate in the fence, by itself|A click changes the gate/);
    await page.click(await at(page, gate.x, gate.z));
    await page.waitForSelector(".opening-row:not([hidden])");
    await shot("draw-row");
    const box = await page.rect(".opening-row");
    const posts = await page.eval((x, z) => [-1.5, 0, 1.5].map((d) => { const p = studioMap.view.stage.toPage(x, 0.5, z + d); return [p.x, p.y]; }), gate.x, gate.z);
    assert.ok(posts.every(([x, y]) => x < box.x || x > box.x + box.width || y < box.y || y > box.y + box.height), "the row doesn't cover the gate");
    await page.click('.opening-kind[data-as="closed"]');
    await wait(150);
    assert.deepEqual((await openings("line1")).map((o) => [o.as, o.choice]), [["closed", true]]);
    assert.deepEqual(await free([Math.floor(gate.x), Math.floor(gate.z)]), [false]);
    await page.key("Escape");
    assert.equal(await page.eval(() => document.querySelector(".opening-row").hidden), true, "Esc puts the row away");
    assert.equal(await page.eval(() => studioMap.tool.id), "paths");
    // Where it's closed there is only fence, but it can be opened again.
    await page.click(await at(page, gate.x, gate.z, 0.5));
    await page.waitForSelector(".opening-row:not([hidden])");
    await page.click(".opening-kind.by-itself");
    await wait(150);
    assert.deepEqual((await openings("line1")).map((o) => [o.as, o.choice]), [["gate", false]]);
    await page.key("Escape");
    await page.key("Ctrl+Z");
    await page.key("Ctrl+Z");
  });

  await t.test("Alt rubs a part out, and Del takes the whole thing", async () => {
    await stroke([[3, 2.8], [6, 1.6]], { modifiers: ["Alt"], hold: () => shot("draw-rub") });
    assert.equal((await things("roads")).length, 2, "two paths are left");
    await point([8.4, 0.2]);
    await page.key("Del");
    assert.equal((await things("roads")).length, 1);
    await page.key("Ctrl+Z");
    await page.key("Ctrl+Z");
    assert.equal((await things("roads")).length, 1);
    assert.ok(far((await things("roads"))[0].points.at(-1), [9, 0]) < 0.3);
  });

  await t.test("corner by corner, with Backspace, Esc and Enter", async () => {
    await mode("wall");
    const before = await textOf(page);
    await corners([[-10, -8], [-4, -8], [-4, -5]]);
    await page.key("Backspace");
    await page.move(await at(page, -5, -10));
    await wait(80);
    await page.key("Enter");
    const wall = (await things("drawn")).at(-1);
    assert.deepEqual([wall.points[0], wall.points.at(-1)].map((p) => p.map(Math.round)), [[-10, -8], [-4, -8]], "only what was clicked");
    await page.key("Ctrl+Z");
    await corners([[-10, -8], [-4, -8]]);
    await page.key("Escape");
    assert.equal(await textOf(page), before, "nothing of it stays");
    // A double click ends it too, and it has corners.
    await corners([[-10, -8], [-4, -8]]);
    await page.click(await at(page, -4, -4), { count: 2 });
    await wait(200);
    assert.equal(await ask(page, (map, { tool }) => tool.unfinished), false);
    const made = (await things("drawn")).at(-1);
    assert.equal(made.points.filter(([x, z]) => far([x, z], [-4, -8]) < 0.4).length, 2, "a corner is there twice");
    await page.key("Ctrl+Z");
    assert.equal(await textOf(page), before);
  });

  await t.test("Shift keeps it straight, and at its beginning it goes all the way round", async () => {
    await mode("castle");
    await page.eval(() => studioMap.view.rig.moveTo(0, 0));
    await stroke([[4.2, -7.8], [12.4, -8.3], [12.2, -2.7]], { modifiers: ["Shift"] });
    const straight = (await things("drawn")).at(-1);
    assert.deepEqual(straight.points, [[4, -8], [12, -8], [12, -8], [12, -3]]);
    await page.key("Ctrl+Z");
    await stroke([[3, -9], [12, -9], [12, -2], [3, -2], [3, -8.6]]);
    const ring = (await things("drawn")).at(-1);
    assert.equal(ring.closed, true);
    await shot("draw-ring");
    await page.key("Ctrl+Z");
  });

  await t.test("two of a kind become one where they meet", async () => {
    await mode("hedge");
    await stroke([[-12, -10], [-8, -10]]);
    await stroke([[-3, -10], [-7.6, -10]], { hold: async () => assert.match(await page.eval(() => studioMap.pencil.label?.text), /joins/) });
    const hedges = (await things("drawn")).filter((d) => d.kind === "hedge");
    assert.equal(hedges.length, 1);
    await page.key("Ctrl+Z");
    assert.equal((await things("drawn")).filter((d) => d.kind === "hedge").length, 1);
    await page.key("Ctrl+Z");
  });

  await t.test("in the Select tool they're bent, moved, turned, copied and taken away like everything else", async () => {
    await page.key("1");
    await point([-0.8, 5, 0.6]);
    assert.ok(await grips(), "the handles show here too");
    await page.click(await at(page, -0.8, 6, 0.6));
    assert.deepEqual(await ask(page, (map, { selection }) => [...selection]), ["drawn line1"]);
    assert.match(await page.text(".tabs-panel, .properties, [role=tabpanel]"), /Fence/);
    await shot("draw-properties");
    const [before] = await things("drawn");
    await page.key("Ctrl+D");
    await wait(150);
    assert.equal((await things("drawn")).length, 2);
    await page.key("R");
    await page.key("Right");
    await page.key("Del");
    await wait(150);
    assert.deepEqual(await things("drawn"), [before]);
    // Moved as a whole, with its gate going along the path.
    await page.click(await at(page, -0.8, 6, 0.6));
    await stroke([[-0.8, 7, 0.6], [-4, 7, 0.6]]);
    const [moved] = await things("drawn");
    assert.ok(Math.abs(moved.points[0][0] - before.points[0][0] + 3.2) < 0.8, `moved to ${moved.points[0]}`);
    const [gate] = await openings("line1");
    assert.equal(gate.as, "gate");
    await page.key("Ctrl+Z");
    await page.key("Escape");
  });

  await t.test("trees on a path make way, and come back with one step of undo", async () => {
    await page.key("6");
    await page.eval(async () => {
      const { addPiece, mergeDirty } = await import("/lib/map/index.js");
      studioMap.doc.change("trees", (map) => mergeDirty(...[-8, 8].map((x) => addPiece(map, { piece: "tree_green_s", x, z: -10 }).dirty)));
    });
    await wait(300);
    await page.key("3");
    await mode("road");
    await stroke([[-12, -10], [-4, -10]]);
    assert.deepEqual(await ask(page, (map) => map.pieces.map((p) => p.x)), [8]);
    assert.match(await said(), /1 tree made way/);
    await page.key("Ctrl+Z");
    assert.equal(await ask(page, (map) => map.pieces.length), 2);
  });

  await t.test("what is only half drawn is saved too, and it's all there when the map is opened again", async () => {
    await lookAt(page, -4, 6, 24);
    await mode("hedge");
    await corners([[-10, 10], [-5, 10]]);
    await save(page);
    const file = JSON.parse(await fs.readFile(path.join(app.root, "art/maps/drawn.map.json"), "utf8"));
    assert.deepEqual([file.roads.length, file.drawn.length], [1, 2]);
    await page.eval(() => location.reload());
    await wait(500);
    await page.waitFor(() => document.documentElement?.dataset.ready === "true" && Boolean(globalThis.studioMap));
    assert.deepEqual([(await things("roads")).length, (await things("drawn")).length], [1, 2]);
    assert.equal((await openings("line1")).length, 1);
  });
  page.expectNoErrors();
});

test("the way to Draw", { timeout: 90000 }, async (t) => {
  await using app = await startApp({ size: [1280, 720] });
  const page = await makeMap(app, { name: "Way", template: "meadow" });
  const shot = (name) => (process.env.SHOTS ? page.screenshot(path.join(process.env.SHOTS, `${name}.png`)) : null);

  await t.test("everything it has fits in a small window", async () => {
    for (const id of ["road", "fence", "hedge", "wall", "castle", "path", "ramp", "edge", "platform"]) {
      await page.key("3");
      await page.click(`[data-mode="${id}"]`);
      const { height, inner, wide, across } = await page.eval(() => { const b = document.querySelector(".tool-body"); return { height: b.clientHeight, inner: b.scrollHeight, wide: b.clientWidth, across: b.scrollWidth }; });
      assert.ok(across <= wide, `${id}: ${across} of ${wide} across`);
      if (["road", "fence", "castle"].includes(id)) assert.ok(inner <= height + 120, `${id}: ${inner} of ${height}`);
    }
    await page.click('[data-mode="road"]');
    await shot("draw-small");
  });

  await t.test("Paint's Path leads there, and who knew Paths is told once", async () => {
    assert.equal(await page.eval(() => document.querySelectorAll(".toast").length), 0, "someone new hears nothing of it");
    await page.key("4");
    await page.click('.mode[data-mode="path"]');
    assert.deepEqual(await ask(page, (map, { tool }) => [tool.id, tool.mode]), ["paths", "road"]);
    await page.eval(() => {
      localStorage.setItem("studio.map.recent", '["rock_1"]');
      localStorage.removeItem("studio.map.draw.known");
      location.reload();
    });
    await wait(500);
    await page.waitFor(() => document.documentElement?.dataset.ready === "true" && Boolean(globalThis.studioMap));
    await page.key("3");
    await page.waitForSelector(".toast");
    assert.match(await page.text(".toast"), /Paths is now Draw/);
    await shot("draw-told");
    await page.eval(() => document.querySelector(".toast button")?.click());
    await wait(400);
    await page.key("1");
    await page.key("3");
    await wait(200);
    assert.equal(await page.eval(() => document.querySelectorAll(".toast").length), 0);
  });
  page.expectNoErrors();
});
