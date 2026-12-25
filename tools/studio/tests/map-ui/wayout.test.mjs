/** A path on the ground that leads out of the walkable part: it's said, with a warp to put there. */

import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { startApp } from "../browser.mjs";
import { ask, at, lookAt, makeMap, wait } from "./kit.mjs";

test("a path that leads out of the map", { timeout: 90000 }, async (t) => {
  await using app = await startApp({ size: [1600, 900] });
  const page = await makeMap(app, { name: "Way out", template: "empty" });
  const edge = await ask(page, (map) => map.grid.min[0] + map.grid.size[0]);
  await lookAt(page, edge - 3, 0, 24);
  await page.key("3");
  await page.click('[data-mode="road"]');
  const draw = async (a, b) => {
    await page.drag(await at(page, ...a), await at(page, ...b), { steps: 10 });
    await wait(250);
  };
  const toast = () => page.eval(() => document.querySelector(".toast")?.innerText ?? "");

  await t.test("one that stays inside is left alone", async () => {
    await draw([edge - 9, -4], [edge - 2, -4]);
    assert.equal(await toast(), "");
  });
  await t.test("one that leaves offers a warp on its last free cell", async () => {
    await draw([edge - 9, 2.5], [edge + 3, 2.5]);
    assert.match(await toast(), /This path leads out/);
    if (process.env.SHOTS) await page.screenshot(path.join(process.env.SHOTS, "wayout.png"));
    await page.eval(() => [...document.querySelectorAll(".toast button")].find((b) => b.innerText === "Put a warp there").click());
    await page.waitForSelector(".arrival");
    assert.deepEqual(await ask(page, (map) => map.warps.map((w) => w.cell)), [[edge - 1, 2]]);
    await page.key("Escape");
    await page.waitFor(() => !document.querySelector(".arrival"));
  });
  await t.test("with a warp there it's a way on, and nothing is said", async () => {
    await page.eval(() => document.querySelectorAll(".toast button").forEach((b) => b.click()));
    await page.key("3");
    await draw([edge - 9, 4], [edge + 3, 3.6]);
    assert.doesNotMatch(await toast(), /leads out/);
  });
  page.expectNoErrors();
});
