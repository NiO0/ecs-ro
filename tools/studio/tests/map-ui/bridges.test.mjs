/** Bridges that a path over water gets by itself: they're drawn like pieces, but belong to their path. What is built where is tested in `map-drawn-water.test.mjs`. */

import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { startApp } from "../browser.mjs";
import { ask, at, lookAt, makeMap, save, textOf, wait } from "./kit.mjs";

const skip = await import("../../lib/map/drawnwater.js").then(() => false, () => "this library builds no bridges yet");

test("a path over a stream", { skip, timeout: 200000 }, async (t) => {
  await using app = await startApp({ size: [1600, 900] });
  const page = await makeMap(app, { name: "Bridges", template: "empty" });
  const shot = (name) => (process.env.SHOTS ? page.screenshot(path.join(process.env.SHOTS, `${name}.png`)) : null);
  /** The bridges there are, and how many the picture has of them. */
  const built = () => page.eval(() => {
    const { built, kinds } = studioMap.view.things;
    return built.map((p) => [p.by, p.piece.replace(/_\d+$/, ""), kinds.get(p.piece)?.ids.includes(p.id) ?? false]);
  });
  /** The middle of the first one on the page, on its boards. */
  const onBridge = () => page.eval(() => {
    const { view } = studioMap;
    const [p] = view.things.built;
    const q = view.stage.toPage(p.x, p.y + 0.15, p.z);
    return [q.x, q.y];
  });
  const said = () => page.text(".statusbar");
  const chosen = () => page.eval(() => [...studioMap.selection]);
  const point = async (p) => {
    await page.move([p[0] - 4, p[1]]);
    await page.move(p);
    await wait(200);
  };
  await page.eval(async () => {
    const { digStream } = await import("/lib/map/index.js");
    studioMap.doc.change("stream", (map) => digStream(map, [[-16, -2], [0, -2], [16, -2]], { width: 4 }));
    await studioMap.view.ready();
  });
  await lookAt(page, 0, 0, 24);

  await t.test("a bridge is there while the path is still being drawn, and goes with an undo", async () => {
    await page.key("3");
    await page.click('[data-mode="road"]');
    const [from, to] = [await at(page, -3, 6), await at(page, -3, -9)];
    await page.move(from);
    await page.down(from);
    for (let i = 1; i <= 16; i++) {
      await page.move([from[0] + ((to[0] - from[0]) * i) / 16, from[1] + ((to[1] - from[1]) * i) / 16]);
      await wait(16);
    }
    await wait(150);
    assert.deepEqual(await built(), [["roads path1", "bridge_narrow", true]]);
    await page.up();
    await page.eval(() => studioMap.view.ready());
    assert.deepEqual(await built(), [["roads path1", "bridge_narrow", true]]);
    assert.equal(await ask(page, (map) => map.pieces.length), 0, "it isn't one of the map's pieces");
    await page.key("Ctrl+Z");
    await wait(100);
    assert.deepEqual(await built(), []);
    assert.equal(await page.eval(() => [...studioMap.view.things.kinds.values()].reduce((n, k) => n + k.ids.length, 0)), 0);
    await page.key("Ctrl+Y");
    await wait(100);
    assert.equal((await built()).length, 1);
    await shot("bridge");
  });

  await t.test("a click on it chooses its path; it can't be dragged or deleted by itself", async () => {
    await page.key("Escape");
    await page.key("1");
    const before = await textOf(page);
    const bridge = await onBridge();
    await point(bridge);
    await page.click(bridge);
    assert.deepEqual(await chosen(), ["roads path1"]);
    await shot("bridge-chosen");
    await page.key("Delete");
    assert.match(await said(), /This bridge belongs to the path, and only goes with it/);
    assert.equal(await textOf(page), before);
    // Nothing chosen: a drag that begins on it isn't a box, and moves nothing.
    await page.eval(() => studioMap.select([]));
    await page.drag(bridge, [bridge[0] + 130, bridge[1] + 20], { steps: 6 });
    assert.match(await said(), /This bridge belongs to the path\. Move the path, and it moves too\./);
    assert.deepEqual(await chosen(), ["roads path1"]);
    assert.equal(await textOf(page), before);
    // The same in Draw, where Delete takes what one points at.
    await page.key("Escape");
    await page.key("3");
    await point(bridge);
    await page.key("Delete");
    assert.match(await said(), /only goes with it/);
    assert.equal(await textOf(page), before);
  });

  await t.test("it moves with its path", async () => {
    await page.key("1");
    const { x } = await page.eval(() => studioMap.view.things.built[0]);
    await page.eval(() => studioMap.select(["roads path1"]));
    const from = await at(page, -3, 4.2);
    await page.drag(from, await at(page, 2, 4.2), { steps: 8 });
    await wait(150);
    const now = await page.eval(() => studioMap.view.things.built);
    assert.equal(now.length, 1);
    assert.ok(now[0].x > x + 3, `from ${x} to ${now[0].x}`);
    await page.key("Ctrl+Z");
    await wait(100);
    assert.equal((await page.eval(() => studioMap.view.things.built))[0].x, x);
  });

  await t.test("one walks over it, and it's on the small map", async () => {
    const { x, z, y } = await page.eval(() => studioMap.view.things.built[0]);
    assert.ok(await ask(page, (map, { live }, x, z) => live.grid.isFree(Math.floor(x), Math.floor(z)), x, z));
    assert.ok(Math.abs((await page.eval((x, z) => studioMap.view.heightAt(x, z), x, z)) - y) < 0.5, "people stand on its boards");
    const brown = await page.eval(async (x, z) => {
      const { drawPlan } = await import("/map/minimap.js");
      const { map, kit, live, view } = studioMap;
      const at = [x, z].map((v, i) => Math.floor(v) - map.grid.min[i] + map.border);
      const colour = (built) => [...drawPlan(map, kit, live.grid, built).getContext("2d").getImageData(...at, 1, 1).data].slice(0, 3).join();
      return [colour([]), colour(view.things.built)];
    }, x, z);
    assert.notEqual(brown[0], brown[1]);
  });

  await t.test("the level in the game has it, and the page says nothing about it as a problem", async () => {
    assert.deepEqual(await page.eval(() => studioMap.checkNow().map((p) => p.message)), []);
    await save(page);
    await page.waitFor(() => /Saved and in the game/.test(document.querySelector(".state").innerText));
    assert.deepEqual(await built(), [["roads path1", "bridge_narrow", true]]);
    page.expectNoErrors();
  });
});
