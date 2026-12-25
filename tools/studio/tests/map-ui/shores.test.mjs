/** Water at the edge of a cliff, and what's scattered beside houses. */

import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { startApp } from "../browser.mjs";
import { ask, at, lookAt, makeMap, wait } from "./kit.mjs";

test("shores", { timeout: 200000 }, async (t) => {
  await using app = await startApp({ size: [1280, 720] });
  const page = await makeMap(app, { name: "Shores", template: "empty" });
  const shot = (name) => (process.env.SHOTS ? page.screenshot(path.join(process.env.SHOTS, `${name}.png`)) : null);
  const done = () => page.eval(() => studioMap.doc.history.undoLabel);
  await lookAt(page, 0, 1, 34);

  await t.test("a stream and a pond stop at the edge of a cliff, and the stream offers to fall down there", async () => {
    await page.eval(async () => {
      const lib = await import("/lib/map/index.js");
      studioMap.doc.change("test", (map) => lib.setWhere(map, (x, z) => (Math.abs(x) < 12 && z > -13 && z < -3 ? -1 : 1), 3));
    });
    const down = () => ask(page, (map) => [...map.heights].reduce((n, y, i) => n + (map.wet[i >> 2] && y < 0.5 && Math.floor((i >> 2) / (map.grid.size[0] + 2 * map.border)) + map.grid.min[1] - map.border >= -3 ? 1 : 0), 0));
    await page.key("5");
    await page.click('.mode[data-mode="stream"]');
    // A little past the edge, as anybody would who wants it to run over.
    for (const [x, z] of [[-6, -12], [-5, -8], [-6, -2]]) {
      await page.click(await at(page, x, z));
      await wait(400);
    }
    await page.key("Enter");
    const level = await ask(page, (map) => map.water.at(-1).level);
    assert.ok(level > 2.4 && level < 3, `it stays up there: ${level}`);
    assert.equal(await down(), 0, "the ground below stays dry");
    await page.click('.mode[data-mode="pond"]');
    await page.drag(await at(page, 6, -4), await at(page, 7, -4), { steps: 4 });
    assert.ok((await ask(page, (map) => map.water.at(-1).level)) > 2.4, "a pond at the edge too");
    assert.equal(await down(), 0);
    await page.waitFor(() => /up to the edge of the cliff/.test(document.querySelector(".toasts, .toast")?.textContent ?? ""));
    await shot("tools-stream-edge");
    await page.eval(() => [...document.querySelectorAll("button")].find((b) => b.textContent === "Let it fall down there").click());
    assert.equal(await done(), "add a waterfall");
    const [fall] = await ask(page, (map) => map.falls);
    assert.ok(Math.abs(fall.x + 6) <= 1.5 && fall.yaw === 0, JSON.stringify(fall));
    assert.equal((await page.eval(() => studioMap.checkNow())).filter((p) => p.thing === `falls ${fall.id}`).map((p) => p.message).join(), "");
    assert.match(await page.text(".statusbar"), /got a small pool at its foot/);
    assert.equal(await ask(page, (map) => map.water.at(-1).name), "Pool");
    await wait(300);
    await shot("tools-stream-falls");
    // Where there is no edge, but one near: that's said, and not that a cliff has to be made.
    await page.click('.mode[data-mode="fall"]');
    await page.click(await at(page, 2, 3));
    assert.match(await page.text(".statusbar"), /Point at the edge itself/);
    await page.click(await at(page, 2, 12));
    assert.match(await page.text(".statusbar"), /There is no cliff here/);
  });

  await t.test("a stream that is drawn over the edge falls there and goes on below, in one step", async () => {
    await page.eval(async () => {
      const lib = await import("/lib/map/index.js");
      while (studioMap.doc.history.undo());
      studioMap.doc.change("test", (map) => lib.setWhere(map, (x, z) => (Math.abs(x) < 12 && z > -13 && z < -3 ? -1 : 1), 3));
    });
    await page.click('.mode[data-mode="stream"]');
    for (const [x, z] of [[-6, -12], [-5, -7], [-5, 0], [-2, 7]]) {
      await page.click(await at(page, x, z));
      await wait(400);
    }
    await page.key("Enter");
    assert.equal(await done(), "dig a stream");
    assert.deepEqual(await ask(page, (map) => [map.water.map((w) => w.level > 2), map.falls.length]), [[true, false], 1]);
    assert.match(await page.text(".statusbar"), /falls over the edge/);
    assert.deepEqual(await page.eval(() => [...studioMap.selection].sort()), ["falls f1", "water w1", "water w2"]);
    assert.deepEqual((await page.eval(() => studioMap.checkNow())).filter((p) => /^(falls|water)/.test(p.thing ?? "")).map((p) => p.message), []);
    await wait(300);
    await shot("tools-stream-over");
    await page.key("Ctrl+Z");
    assert.deepEqual(await ask(page, (map) => [map.water.length, map.falls.length]), [0, 0]);
    // A pond that reaches the edge falls over it in all its width.
    await page.click('.mode[data-mode="pond"]');
    await page.drag(await at(page, -6, -5), await at(page, 4, -5), { steps: 12 });
    await page.click('.mode[data-mode="fall"]');
    await page.click(await at(page, 0, -3));
    const { width } = await ask(page, (map) => map.falls[0]);
    assert.ok(width >= 9, `${width} wide`);
    await wait(300);
    await shot("tools-fall-fits");
    await page.key("Escape");
  });

  await t.test("a waterfall and the pond behind it are connected in one step", async () => {
    await page.eval(async () => {
      const lib = await import("/lib/map/index.js");
      while (studioMap.doc.history.undo());
      studioMap.doc.change("test", (map) => lib.setWhere(map, (x, z) => (Math.abs(x) < 12 && z > -13 && z < -3 ? -1 : 1), 3));
      studioMap.doc.change("test pond", (map) => lib.digPond(map, lib.disc(0, -9, 2.5), { level: 2.7 }));
    });
    const wet = () => page.eval(async () => {
      const { fallCourses } = await import("/lib/map/index.js");
      const { map } = studioMap;
      return { falls: map.falls.length, water: map.water.map((w) => w.name), ground: [...map.heights].reduce((a, b) => a + b, 0), from: fallCourses(map).map((c) => c.above?.id ?? null) };
    });
    const before = await wet();
    await page.key("5");
    await page.click('.mode[data-mode="fall"]');
    await page.move(await at(page, 0, -2.6));
    await wait(100);
    assert.match(await page.text(".statusbar"), /The water behind it is led here. It gets a small pool/);
    await page.click(await at(page, 0, -2.6));
    assert.equal(await done(), "add a waterfall");
    const after = await wet();
    assert.deepEqual([after.falls, after.water, after.from], [1, ["Pond", "Pool"], ["w1"]]);
    await wait(300);
    await shot("tools-fall-connected");
    await page.key("Ctrl+Z");
    assert.deepEqual(await wet(), before, "one step to undo");
    // On a map of before, it's a problem with a button.
    await page.eval(async () => {
      const lib = await import("/lib/map/index.js");
      studioMap.doc.change("test", (map) => lib.addFall(map, { x: 0, z: -3 }));
      studioMap.showPanel("problems");
    });
    const button = (where) => page.eval((where) => [...document.querySelectorAll(`${where} button`)].find((b) => /^Connect them$/.test(b.textContent.trim()))?.click() ?? null, where);
    await page.waitFor(() => /isn't connected to the pond behind it/.test(document.querySelector(".problem-panel")?.textContent ?? ""));
    await page.waitFor(() => [...document.querySelectorAll(".problem-panel button")].some((b) => b.textContent === "Connect them"));
    await button(".problem-panel");
    assert.equal(await done(), "connect the waterfall");
    assert.deepEqual((await wet()).from, ["w1"]);
    assert.deepEqual((await page.eval(() => studioMap.checkNow())).filter((p) => p.thing?.startsWith("falls")), []);
    await page.key("Ctrl+Z");
    await button(".properties");
    assert.equal(await done(), "connect the waterfall");
    await button(".properties");
    assert.match(await page.text(".statusbar"), /has all the water there is near it/);
    // And a pond that's dug near a fall is led to it when the pointer is lifted.
    await page.eval(async () => {
      const lib = await import("/lib/map/index.js");
      while (studioMap.doc.history.undo());
      studioMap.doc.change("test", (map) => lib.setWhere(map, (x, z) => (Math.abs(x) < 12 && z > -13 && z < -3 ? -1 : 1), 3));
      studioMap.doc.change("test", (map) => lib.addFall(map, { x: 0, z: -3 }));
      studioMap.setTool("water");
    });
    await page.click('.mode[data-mode="pond"]');
    await lookAt(page, 0, -6, 34);
    await page.drag(await at(page, -4, -9), await at(page, 1, -9), { steps: 6 });
    assert.equal((await wet()).from.length, 1);
    assert.notEqual((await wet()).from[0], null);
    await page.key("Ctrl+Z");
    assert.deepEqual((await wet()).from, [null]);
    await lookAt(page, 0, 1, 34);
    // A ramp through a pond: its water ends in the air, and a button puts both right.
    await page.eval(async () => {
      const lib = await import("/lib/map/index.js");
      studioMap.doc.change("test", (map) => lib.digPond(map, lib.disc(4, -8, 3.5), { level: 2.7 }));
      studioMap.doc.change("test", (map) => lib.addRamp(map, { from: [16, -8], to: [5, -8], width: 3 }));
      studioMap.showPanel("problems");
    });
    await page.waitFor(() => /lies over it[^]*no shore here/.test(document.querySelector(".problem-panel")?.textContent ?? ""));
    await page.eval(() => [...document.querySelectorAll(".problem-panel button")].find((b) => b.textContent === "Dry it up there").click());
    assert.equal(await done(), "dry the ramp");
    assert.deepEqual((await page.eval(() => studioMap.checkNow())).filter((p) => /^(ramps|water)/.test(p.thing ?? "")), []);
    await wait(300);
    await shot("tools-ramp-dry");
    await page.eval(() => studioMap.setTool("water"));
    await lookAt(page, 0, 1, 34);
  });

  await t.test("bushes that are scattered stay out of a house", async () => {
    await page.eval(async () => {
      const { doc, kit, tools } = studioMap;
      const lib = await import("/lib/map/index.js");
      while (doc.history.undo());
      await kit.need(["cottage_red"]);
      doc.change("test", (m) => lib.addPiece(m, { piece: "cottage_red", x: 0, z: 0, yaw: 0, scale: 1, y: null }));
      studioMap.setTool("pieces");
      tools.pieces.set({ mode: "scatter", mix: ["bush"] });
      Object.assign(tools.pieces.brush, { radius: 6, gap: 1, density: 1 });
    });
    await page.drag(await at(page, -4, 5), await at(page, 4, 5), { steps: 6 });
    const inside = await ask(page, (map, { kit }) => {
      const [w, d] = kit.piece("cottage_red").cells;
      return [map.pieces.length, map.pieces.filter((p) => p.piece !== "cottage_red" && Math.abs(p.x) < w / 2 - 0.3 && Math.abs(p.z) < d / 2 - 0.3).length];
    });
    assert.ok(inside[0] > 10, inside.join());
    assert.equal(inside[1], 0);
  });
});
