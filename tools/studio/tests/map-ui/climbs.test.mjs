/** The stairs and ramps that a path up a cliff gets by itself: they belong to it. What is built where is tested in `map-drawn-climbs.test.mjs`. */

import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { startApp } from "../browser.mjs";
import { ask, at, lookAt, makeMap, save, textOf, wait } from "./kit.mjs";

const skip = await import("../../lib/map/drawnclimbs.js").then(() => false, () => "this library builds no stairs for paths yet");

test("a path up a cliff", { skip, timeout: 120000 }, async (t) => {
  await using app = await startApp({ size: [1600, 900] });
  const page = await makeMap(app, { name: "Climbs", template: "empty" });
  const shot = (name) => (process.env.SHOTS ? page.screenshot(path.join(process.env.SHOTS, `${name}.png`)) : null);
  const climbs = () => page.eval(async () => (await import("/lib/map/index.js")).climbsOf(studioMap.map).map(({ by, kind, climb, from, to }) => ({ by, kind, climb, from, to })));
  const said = () => page.text(".statusbar");
  const chosen = () => page.eval(() => [...studioMap.selection]);
  const point = async (p) => {
    await page.move([p[0] - 4, p[1]]);
    await page.move(p);
    await wait(200);
  };
  await page.eval(async () => {
    const { setWhere } = await import("/lib/map/index.js");
    studioMap.doc.change("cliff", (map) => setWhere(map, (x, z) => (z < -2 ? -1 : 1), 2));
  });
  await lookAt(page, 0, 0, 24);
  const draw = async (x) => {
    await page.key("3");
    await page.click('[data-mode="road"]');
    // Its end lies on the hill, so it's further up in the picture.
    const end = await page.eval((x) => (({ x: a, y }) => [a, y])(studioMap.view.stage.toPage(x, 2, -9)), x);
    await page.drag(await at(page, x, 8), end, { steps: 14 });
    await wait(300);
  };
  /** The middle of the first one, on the page. */
  const onStairs = () => page.eval(async () => {
    const { view, map } = studioMap;
    const [{ from, to }] = (await import("/lib/map/index.js")).climbsOf(map);
    const [x, z] = [(from[0] + to[0]) / 2, (from[1] + to[1]) / 2];
    const q = view.stage.toPage(x, view.heightAt(x, z), z);
    return [q.x, q.y];
  });

  await t.test("a paved one has stairs, and one undo takes them with it", async () => {
    await page.key("3");
    await page.click('[data-mode="road"]');
    await page.click('.draw-panel [data-id="cobble"]');
    await draw(-4);
    assert.deepEqual((await climbs()).map((c) => [c.by, c.climb]), [["path1", "stairs"]]);
    await shot("climbs-stairs");
    await page.key("Ctrl+Z");
    await wait(100);
    assert.deepEqual(await climbs(), []);
    await page.key("Ctrl+Y");
    await wait(100);
    assert.equal((await climbs()).length, 1);
  });

  await t.test("a click on them chooses the path; they can't be dragged or deleted by themselves", async () => {
    await page.key("Escape");
    await page.key("1");
    const before = await textOf(page);
    const stairs = await onStairs();
    await point(stairs);
    await page.click(stairs);
    assert.deepEqual(await chosen(), ["roads path1"]);
    await page.key("Delete");
    assert.match(await said(), /These stairs belong to the path, and only go with it/);
    assert.equal(await textOf(page), before);
    await page.eval(() => studioMap.select([]));
    await page.drag(stairs, [stairs[0] + 130, stairs[1] + 20], { steps: 6 });
    assert.match(await said(), /These stairs belong to the path\. Move the path, and they move too\./);
    assert.equal(await textOf(page), before);
  });

  await t.test("they move with the path, and people walk up", async () => {
    const [{ from }] = await climbs();
    await page.eval(() => studioMap.select(["roads path1"]));
    await page.drag(await at(page, -4, 6.5), await at(page, 1, 6.5), { steps: 8 });
    await wait(200);
    const now = await climbs();
    assert.equal(now.length, 1);
    assert.ok(now[0].from[0] > from[0] + 3, `from ${from} to ${now[0].from}`);
    assert.ok(await ask(page, (map, { live }, x) => live.grid.leads([x, 7], [x, -8], 60), Math.floor(now[0].from[0])));
    assert.deepEqual(await page.eval(() => studioMap.checkNow().map((p) => p.message)), []);
  });

  await t.test("a dirt one has a ramp, which is just the path: Delete takes it", async () => {
    await page.key("3");
    await page.click('[data-mode="road"]');
    await page.click('.draw-panel [data-id="dirt"]');
    await draw(-8);
    const both = await climbs();
    assert.deepEqual(both.map((c) => [c.by, c.kind]).sort(), [["path1", "stone"], ["path2", "earth"]]);
    await shot("climbs-both");
    await page.key("Escape");
    const { from, to } = both.find((c) => c.by === "path2");
    const ramp = await page.eval((x, z) => (({ x: a, y }) => [a, y])(studioMap.view.stage.toPage(x, studioMap.view.heightAt(x, z), z)), (from[0] + to[0]) / 2, (from[1] + to[1]) / 2);
    await point(ramp);
    await page.key("Delete");
    await wait(150);
    assert.deepEqual(await ask(page, (map) => map.roads.map((r) => r.id)), ["path1"]);
    await save(page);
    await page.waitFor(() => /Saved and in the game/.test(document.querySelector(".state").innerText));
    page.expectNoErrors();
  });
});
