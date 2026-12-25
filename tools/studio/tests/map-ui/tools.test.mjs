/** The Map Builder's other tools, each used as a person would, on a small new map. */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { startApp } from "../browser.mjs";
import { PAGE, ask, at, lookAt, makeMap, openMap, save, shown, textOf, wait } from "./kit.mjs";

test("the Map Builder's tools", { timeout: 300000 }, async (t) => {
  await using app = await startApp({ size: [1280, 720] });
  const page = await makeMap(app, { name: "Tools", template: "empty" });
  const file = path.join(app.root, "art/maps/tools.map.json");
  const shot = (name) => (process.env.SHOTS ? page.screenshot(path.join(process.env.SHOTS, `${name}.png`)) : null);
  const done = () => page.eval(() => studioMap.doc.history.undoLabel);
  const chosen = () => page.eval(() => [...studioMap.selection]);
  const put = async (piece, x, z) => {
    await page.key("6");
    await page.fill(".palette-panel .input", piece.replaceAll("_", " "));
    await page.eval((id) => studioMap.tools.pieces.set({ mode: "place", piece: id }), piece);
    await page.click(await at(page, x, z));
    return ask(page, (map) => map.pieces.at(-1));
  };
  const menu = async (words) => {
    await page.waitForSelector("[role=menuitem]");
    await page.eval((words) => [...document.querySelectorAll("[role=menuitem]")].find((b) => b.textContent.includes(words)).click(), words);
  };

  await t.test("the ground: lower with Shift, smooth, flatten, rough", async () => {
    await lookAt(page, 0, 1, 34);
    await page.key("2");
    await page.click('.mode[data-mode="raise"]');
    const ground = (x, z) => ask(page, (map, { view }, x, z) => view.groundAt(x, z), x, z);
    await page.move(await at(page, 5, -5));
    await page.key("]");
    assert.ok((await page.eval(() => studioMap.tools.ground.brush.radius)) > 3, "] makes the brush bigger");
    await page.key("[");
    await page.down(null, { modifiers: ["Shift"] });
    await wait(500);
    await page.up({ modifiers: ["Shift"] });
    assert.equal(await done(), "lower the ground");
    const deep = await ground(5, -5);
    assert.ok(deep < -0.2, String(deep));
    await page.click('.mode[data-mode="smooth"]');
    await page.move(await at(page, 5, -5));
    await page.down();
    await wait(700);
    await page.up();
    assert.equal(await done(), "smooth the ground");
    assert.ok((await ground(5, -5)) > deep);
    await page.click('.mode[data-mode="flat"]');
    await page.drag(await at(page, -6, -6), await at(page, 5, -5), { steps: 20, hold: () => wait(400) });
    assert.equal(await done(), "flatten the ground");
    assert.ok(Math.abs(await ground(5, -5)) < 0.1, `level with where it began: ${await ground(5, -5)}`);
    await page.click('.mode[data-mode="rough"]');
    await page.drag(await at(page, -8, 6), await at(page, -2, 6), { steps: 10 });
    assert.equal(await done(), "roughen the ground");
    for (let i = 0; i < 4; i++) await page.key("Ctrl+Z");
    assert.equal(await textOf(page), fs.readFileSync(file, "utf8"));
  });

  await t.test("paint: brush, fill, cover", async () => {
    await page.key("4");
    await page.click('.mode[data-mode="brush"]');
    await page.click('.card[data-id="sand"]');
    await page.drag(await at(page, -10, 2), await at(page, -4, 2), { steps: 10 });
    assert.equal(await done(), "paint sand");
    await page.click('.mode[data-mode="fill"]');
    await page.click('.card[data-id="snow"], .card[data-id="grass_dry"]');
    await page.click(await at(page, -7, 2));
    assert.match(await done(), /^fill with/);
    await page.click('.mode[data-mode="plants"]');
    await page.drag(await at(page, 2, 2), await at(page, 9, 4), { steps: 10 });
    assert.equal(await done(), "grow plants");
    const grown = () => ask(page, (map) => map.cover.tall.filter(Boolean).length + map.cover.short.filter(Boolean).length);
    const much = await grown();
    assert.ok(much > 20);
    await page.drag(await at(page, 2, 2), await at(page, 9, 4), { steps: 10, modifiers: ["Shift"] });
    assert.ok((await grown()) < much, "Shift takes them away");
    await shot("tools-paint");
  });

  await t.test("water: a stream with a current, a waterfall, drying up", async () => {
    await page.key("2");
    await page.click('.mode[data-mode="layout"]');
    await page.drag(await at(page, 2, -11), await at(page, 16, -6), { steps: 12 });
    await page.key("5");
    await page.click('.mode[data-mode="stream"]');
    for (const [x, z] of [[9, 2], [8, 7], [2, 9]]) await page.click(await at(page, x, z));
    await page.key("Enter");
    assert.equal(await done(), "dig a stream");
    assert.ok(await ask(page, (map) => map.water.at(-1).flow.points.length >= 3));
    await page.click('.mode[data-mode="fall"]');
    const foot = await ask(page, (map, { view }) => {
      for (let z = -12; z < 4; z += 0.25) if (view.groundAt(9, z) - view.groundAt(9, z + 0.6) > 1) return [9, z + 0.3];
    });
    // The waterfall itself is shown where a click would put it, and is gone with the pointer.
    const shownFall = () => page.eval(() => studioMap.view.land.shown.has("preview x") || studioMap.view.land.shown.has("preview"));
    await page.move(await at(page, foot[0], foot[1]));
    await wait(80);
    assert.equal(await shownFall(), true);
    await shot("tools-fall-preview");
    await page.move(await at(page, foot[0] - 14, foot[1] + 4));
    await wait(80);
    assert.equal(await shownFall(), false);
    assert.match(await page.text(".statusbar"), /no cliff here/);
    await page.click(await at(page, foot[0], foot[1]));
    assert.match(await done(), /waterfall/);
    assert.deepEqual(await ask(page, (map) => map.falls.map((f) => [Math.abs(f.x - 9) <= 0.5, f.yaw])), [[true, 0]]);
    await wait(80);
    assert.equal(await shownFall(), false);
    await shot("tools-water");
    // Another click there means the same one, a little further along.
    await page.key("5");
    await page.click('.mode[data-mode="fall"]');
    await page.click(await at(page, foot[0] + 1, foot[1]));
    assert.equal(await done(), "move the waterfall");
    assert.deepEqual(await ask(page, (map) => map.falls.map((f) => Math.abs(f.x - 10) <= 0.5)), [true]);
    // One that stands in it all the same, from a map of before, is found.
    await page.eval(() => {
      const { x, z, yaw, width } = studioMap.map.falls[0];
      studioMap.doc.change("test", (map) => (map.falls.push({ id: "f9", x: x - 1, z, yaw, width, top: null, bottom: null }, { id: "f10", x: x - 5, z, yaw, width, top: null, bottom: null }), null));
    });
    assert.deepEqual((await page.eval(() => studioMap.checkNow())).filter((p) => /overlaps another one: one that is wider/.test(p.message)).map((p) => p.thing), ["falls f9"]);
    await page.key("Ctrl+Z");
    // One on level ground can be sent to the edge it was meant for.
    await page.eval(() => {
      const { x, z, yaw, width } = studioMap.map.falls[0];
      studioMap.doc.change("test", (map) => (Object.assign(map.falls[0], { z: z - 3 }), { x0: x - 3, z0: z - 6, x1: x + 3, z1: z + 4, water: true, heights: true, settings: true }));
      studioMap.showPanel("problems");
      return width + yaw;
    });
    await page.waitFor(() => [...document.querySelectorAll(".problem-panel button")].some((b) => b.textContent === "Move it to a good place"));
    await shot("tools-fall-problem");
    const from = await ask(page, (map) => map.falls[0].z);
    await page.eval(() => [...document.querySelectorAll(".problem-panel button")].find((b) => b.textContent === "Move it to a good place").click());
    assert.equal(await done(), "move the waterfall");
    assert.ok((await ask(page, (map) => map.falls[0].z)) > from + 1);
    assert.equal(await page.eval(() => studioMap.checkNow().filter((p) => p.place).length), 0);
    assert.deepEqual(await page.eval(() => [...studioMap.selection]), [await ask(page, (map) => `falls ${map.falls[0].id}`)]);
    await wait(700);
    await page.key("Ctrl+Z");
    await page.key("Ctrl+Z");
    await lookAt(page, 0, 1, 34);
    await page.key("5");
    await page.click('.mode[data-mode="dry"]');
    const before = await ask(page, (map) => map.wet.filter(Boolean).length);
    await page.drag(await at(page, 3, 9), await at(page, 7, 7), { steps: 10 });
    assert.match(await done(), /dry/);
    assert.notEqual(await ask(page, (map) => map.wet.filter(Boolean).length), before);
    await page.key("Ctrl+Z");
    assert.equal(await ask(page, (map) => map.wet.filter(Boolean).length), before);
  });

  await t.test("a wall all the way round has its corners", async () => {
    await page.key("6");
    await page.click('.mode[data-mode="line"]');
    await page.eval(() => studioMap.tools.pieces.set({ mode: "line", piece: "castle_wall_4", round: true }));
    await page.drag(await at(page, -14, -12), await at(page, -4, -4), { steps: 10 });
    const names = await ask(page, (map) => map.pieces.map((p) => p.piece));
    assert.ok(names.length >= 8, names.join());
    assert.ok(names.filter((n) => /corner|tower/.test(n)).length >= 4, names.join());
    await page.key("Ctrl+Z");
    await page.eval(() => studioMap.tools.pieces.set({ round: false }));
  });

  await t.test("towers are found with the walls, and go onto a wall's line", async () => {
    await page.key("6");
    await page.click('.mode[data-mode="place"]');
    await page.fill(".search-box .input", "wall");
    const found = await page.eval(() => [...document.querySelectorAll(".palette .card")].map((c) => c.dataset.piece));
    assert.deepEqual(["tower_blue", "tower_red", "tower_tall", "tower_battlements"].filter((id) => !found.includes(id)), []);
    await page.eval(() => studioMap.tools.pieces.set({ mode: "line", piece: "castle_wall_4", round: false }));
    await page.drag(await at(page, -14, -10), await at(page, -2, -10), { steps: 8 });
    await page.key("Enter");
    const walls = await ask(page, (map) => map.pieces.filter((p) => p.piece.startsWith("castle_wall")).map((p) => [p.x, p.z]));
    assert.ok(walls.length >= 1, "a wall");
    if (process.env.SHOTS) await page.screenshot(path.join(process.env.SHOTS, "tools-towers.png"));
    await page.click('.palette-more [data-id="tower_red"]');
    // A little beside the wall's middle.
    await page.click(await at(page, -8, walls[0][1] + 1.2));
    const tower = await ask(page, (map) => map.pieces.find((p) => p.piece === "tower_red"));
    assert.equal(tower.z, walls[0][1]);
    assert.deepEqual(await page.eval(() => studioMap.checkNow().filter((p) => /tower|wall/i.test(p.message)).map((p) => p.message)), []);
    await page.key("Escape");
    await page.key("Ctrl+Z");
    await page.key("Ctrl+Z");
    assert.equal(await ask(page, (map) => map.pieces.filter((p) => /castle|tower/.test(p.piece)).length), 0);
  });

  await t.test("choosing: click, box, Shift, everything alike", async () => {
    await page.key("1");
    await page.key("Escape");
    await put("well", -12, 8);
    await put("barrels", -8, 8);
    await put("barrels", -8, 5);
    await page.key("1");
    await page.key("Escape");
    assert.deepEqual(await chosen(), []);
    await page.click(await at(page, -12, 8, 0.8));
    assert.equal((await chosen()).length, 1);
    await page.click(await at(page, -8, 8, 0.4), { modifiers: ["Shift"] });
    assert.equal((await chosen()).length, 2);
    await page.key("Escape");
    await page.drag(await at(page, -15, 3), await at(page, -5.5, 11), { steps: 8 });
    assert.equal((await chosen()).filter((k) => k.startsWith("pieces")).length, 3);
    await page.key("Escape");
    await page.click(await at(page, -8, 8, 0.4));
    await page.eval(() => studioMap.selectAlike());
    assert.equal((await chosen()).length, 2);
  });

  await t.test("copy and paste, Alt-drag, group, lock, hide", async () => {
    const count = () => ask(page, (map) => map.pieces.length);
    const before = await count();
    await page.key("Ctrl+C");
    await page.move(await at(page, 0, -2));
    await page.key("Ctrl+V");
    assert.equal(await count(), before + 2);
    assert.equal((await chosen()).length, 2, "what was put there is chosen");
    await page.key("Ctrl+G");
    await page.key("Escape");
    const [first, second] = await ask(page, (map) => map.pieces.slice(-2));
    assert.equal(first.group, second.group);
    assert.ok(first.group);
    await page.click(await at(page, first.x, first.z, 0.4));
    assert.equal((await chosen()).length, 2, "a group is chosen as one");
    await page.drag(await at(page, first.x, first.z, 0.4), await at(page, first.x + 3, first.z, 0.4), { modifiers: ["Alt"], steps: 8 });
    assert.equal(await count(), before + 4, "Alt makes a copy");
    await page.key("L");
    const locked = await ask(page, (map) => map.pieces.filter((p) => p.locked).length);
    assert.equal(locked, 2);
    await page.key("Del");
    assert.equal(await count(), before + 4, "what's locked stays");
    await page.key("L");
    await page.key("H");
    assert.equal(await ask(page, (map) => map.pieces.filter((p) => p.hidden).length), 2);
    await page.key("H");
    await page.key("Del");
    assert.equal(await count(), before + 2);
  });

  await t.test("replace, and what the panel on the right changes", async () => {
    await page.click(await at(page, -12, 8, 0.8));
    const [key] = await chosen();
    const id = key.split(" ")[1];
    const piece = () => ask(page, (map, _, id) => map.pieces.find((p) => p.id === id), id);
    await page.eval(() => [...document.querySelectorAll(".properties button, .tabs button, button")].find((b) => b.textContent.trim() === "Replace...").click());
    await page.waitForSelector(".dialog");
    await page.type("fountain");
    await wait(150);
    await page.key("Enter");
    await page.waitFor((id) => studioMap.map.pieces.find((p) => p.id === id).piece === "fountain", id);
    assert.match(await done(), /^replace with fountain/);
    // The panel tells about the piece that stands there now, not about the one that was clicked.
    const name = await page.eval(() => studioMap.kit.piece("fountain").name);
    await page.waitFor((name) => document.querySelector(".prop-title h3").textContent === name, name);
    await page.key("Ctrl+Z");
    await page.waitFor((name) => document.querySelector(".prop-title h3").textContent !== name, name);
    await page.key("Ctrl+Y");
    await page.waitFor((name) => document.querySelector(".prop-title h3").textContent === name, name);
    await page.key("R");
    assert.equal((await piece()).yaw, 90);
    await page.key("Right");
    assert.equal((await piece()).x, -11);
    await page.key("Ctrl+Z");
    assert.equal((await piece()).x, -12);
    await shot("tools-props");
  });

  await t.test("the menu of the right mouse button", async () => {
    await lookAt(page, 8, 8, 24);
    await page.rightClick(await at(page, 12.5, 10.5));
    await menu("The player starts here");
    assert.equal(await done(), "move the player's start");
    assert.deepEqual(await ask(page, (map) => map.player_spawn), [12, 10]);
  });

  await t.test("blocked and open cells by hand, and walking around", async () => {
    await page.key("8");
    await page.click('.mode[data-mode="blocked"]');
    await page.drag(await at(page, 13.5, 7.5), await at(page, 13.5, 13.5), { steps: 14 });
    assert.equal(await ask(page, (map, { live }) => live.grid.isFree(13, 10)), false);
    await shot("tools-walk");
    await page.key("1");
    await page.move(await at(page, 11.5, 10.5));
    await page.key("P");
    await page.waitFor(() => Boolean(studioMap.walking));
    await page.key("D", { hold: () => wait(900) });
    const { x } = await page.eval(() => ({ x: studioMap.walking.x ?? studioMap.walking.at?.x ?? studioMap.walking.cell[0] }));
    assert.ok(x < 13, `the blocked cells stop the player: ${x}`);
    await shot("tools-around");
    await page.key("Escape");
    assert.equal(await page.eval(() => Boolean(studioMap.walking)), false);
  });

  await t.test("a problem leads to its place", async () => {
    await page.key("7");
    await page.click('.mode[data-mode="warps"]');
    await page.click(await at(page, 10.5, 12.5));
    await page.waitForSelector(".arrival");
    await page.key("Escape");
    await page.key("1");
    await page.key("Escape");
    await page.eval(() => studioMap.look([]));
    await wait(700);
    await page.eval(() => studioMap.showPanel("problems"));
    await page.waitForSelector(".problem");
    await shot("tools-problems");
    await page.click(".problem button, .problem");
    await wait(900);
    assert.equal((await chosen())[0]?.split(" ")[0], "warps");
    const { x, z } = await page.eval(() => studioMap.view.rig.goal);
    assert.ok(Math.hypot(x - 10.5, z - 12.5) < 3, `${x}, ${z}`);
    await page.key("Del");
  });

  await t.test("the map's name and size", async () => {
    await page.eval(() => studioMap.showPanel("level"));
    await page.eval(() => [...document.querySelectorAll("button")].find((b) => b.textContent.includes("Change size")).click());
    await page.waitForSelector(".dialog");
    await shot("tools-size");
    await page.key("Escape");
    await wait(200);
  });

  await t.test("the sheet of keys", async () => {
    await page.key("?");
    await page.waitForSelector(".dialog, .shortcut-sheet");
    await shot("tools-keys");
    await page.key("Escape");
    await wait(200);
  });

  await t.test("saves, and comes back after a crash without saving", async () => {
    await save(page);
    const saved = fs.readFileSync(file, "utf8");
    await page.key("1");
    await page.eval(() => studioMap.select([`pieces ${studioMap.map.pieces.at(-1).id}`]));
    await page.key("Del");
    const text = await textOf(page);
    assert.notEqual(text, saved);
    await wait(1800);
    // As if the browser had stopped: another page of the same browser finds the copy.
    await page.reload();
    await shown(page);
    assert.equal(await textOf(page), saved);
    await page.waitForSelector('[data-id="recovery"]');
    await shot("tools-recovery");
    // Something was done since: it isn't thrown away without a word.
    await page.key("1");
    const gone = await page.eval(() => {
      const p = studioMap.map.pieces.findLast((p) => !p.group);
      studioMap.select([`pieces ${p.id}`]);
      return studioMap.kit.piece(p.piece).name;
    });
    await page.waitFor((name) => document.querySelector(".prop-title h3")?.textContent === name, gone);
    await page.key("Right");
    const today = await textOf(page);
    await page.click('[data-id="recovery"] .primary');
    await page.waitForSelector(".dialog");
    await shot("tools-recovery-ask");
    await page.eval(() => [...document.querySelectorAll(".dialog button")].find((b) => /keep the new/i.test(b.textContent)).click());
    await wait(400);
    assert.equal(await textOf(page), today);
    assert.ok(await page.exists('[data-id="recovery"]'), "it's still there to be brought back later");
    await page.click('[data-id="recovery"] .primary');
    await page.waitForSelector(".dialog");
    await page.eval(() => [...document.querySelectorAll(".dialog button")].find((b) => /bring/i.test(b.textContent)).click());
    await page.waitFor((text) => studioMap.doc.text() === text, text);
    await wait(100);
    assert.equal(await page.eval(() => studioMap.selection.size), 0, "what was chosen is no longer the same thing");
    assert.ok(!(await page.exists(".prop-title")));
    await save(page);
    assert.equal(fs.readFileSync(file, "utf8"), text);
  });

  await t.test("a file that something else changed is asked about", async () => {
    await page.key("1");
    await page.eval(() => studioMap.select([`pieces ${studioMap.map.pieces.at(-1).id}`]));
    await page.key("Right");
    const mine = await textOf(page);
    const other = fs.readFileSync(file, "utf8").replace('"Tools"', '"Tools of another"');
    fs.writeFileSync(file, other);
    await page.waitForSelector('[data-id="outside"]');
    await page.key("Ctrl+S");
    await page.waitForSelector(".dialog");
    await shot("tools-conflict");
    assert.equal(fs.readFileSync(file, "utf8"), other, "nothing is written before the answer");
    await page.eval(() => [...document.querySelectorAll(".dialog button")].find((b) => /mine/i.test(b.textContent)).click());
    await page.waitFor(() => !studioMap.doc.history.dirty);
    assert.equal(fs.readFileSync(file, "utf8"), mine);
  });

  await t.test("without changes of one's own, the changed file is opened again", async () => {
    fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace('"Tools"', '"Tools of another"'));
    await page.waitFor(() => document.documentElement.dataset.ready === "true" && globalThis.studioMap?.map.name === "Tools of another");
  });

  page.expectNoErrors(/409/);
});
