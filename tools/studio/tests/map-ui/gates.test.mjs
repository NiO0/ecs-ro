/** Gates and gatehouses that are put into walls and fences, with mouse and keyboard. */

import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { startApp } from "../browser.mjs";
import { ask, at, lookAt, makeMap, textOf, wait } from "./kit.mjs";

test("gates in walls", { timeout: 200000 }, async (t) => {
  await using app = await startApp({ size: [1600, 900] });
  const page = await makeMap(app, { name: "Gates", template: "empty" });
  const shot = (name) => (process.env.SHOTS ? page.screenshot(path.join(process.env.SHOTS, `${name}.png`)) : null);
  const pieces = () => ask(page, (map) => map.pieces.map((p) => `${p.piece} ${p.x} ${p.z} ${p.yaw}`).sort());
  const said = () => page.text(".statusbar");
  const free = (...cells) => ask(page, (map, { live }, cells) => cells.map(([x, z]) => live.grid.isFree(x, z)), cells);
  /** Draws a wall with the mouse. */
  const line = async (piece, from, to) => {
    await page.key("6");
    await page.click('.mode[data-mode="line"]');
    await page.fill(".palette-panel .search-box .input", "");
    await page.click(`.card[data-piece^="${piece}"]`);
    await page.drag(await at(page, ...from), await at(page, ...to), { steps: 6 });
    await wait(150);
  };
  /** Takes a gate from the cards that Line shows below. */
  const gate = async (name) => {
    await page.click(`.cards[aria-label="Gates"] .card[data-id="${name}"]`);
    await page.eval((name) => studioMap.view.models.load(name).then(() => 1), name);
  };
  const point = async (place) => {
    const p = await at(page, ...place);
    await page.move([p[0] - 4, p[1]]);
    await page.move(p);
    await wait(120);
    return p;
  };

  await t.test("a gatehouse opens the wall it's put on, wherever on the wall one points", async () => {
    await lookAt(page, 0, -3, 30);
    await line("castle_wall", [-14, -5], [12, -5]);
    assert.deepEqual(await free([-4, -5], [-4, -6]), [false, false], "the wall is closed");
    const before = await textOf(page);
    await shot("gate-cards");
    await gate("gatehouse_open");
    // At the battlements: the ground seen past them lies far behind the wall.
    const top = await point([-4, -4, 5.5]);
    assert.match(await said(), /It goes into the wall here/);
    await shot("gate-hover");
    await page.click(top);
    assert.deepEqual(await pieces(), ["castle_wall_2 -9 -5 0", "castle_wall_2 1 -5 0", "castle_wall_2 11 -5 0", "castle_wall_4 -12 -5 0", "castle_wall_8 6 -5 0", "gatehouse_open -4 -5 0"]);
    assert.deepEqual(await free([-4, -4], [-4, -5], [-4, -6], [-10, -5], [1, -5]), [true, true, true, false, false], "there's a way through, and only there");
    await shot("gate-in-wall");
    // The gate and the wall are one step.
    await page.key("Ctrl+Z");
    assert.equal(await textOf(page), before);
    await page.key("Ctrl+Y");
  });

  await t.test("moved along the wall its opening goes with it, and it stays on the line", async () => {
    await page.key("Escape");
    await page.key("1");
    await page.drag(await at(page, -4, -2.4, 7), await at(page, 3, -2.4, 7), { steps: 8 });
    const [house] = (await pieces()).filter((p) => p.startsWith("gatehouse"));
    assert.match(house, /^gatehouse_open [2-6] -5 0$/);
    assert.deepEqual(await free([-4, -5], [3, -5], [3, -6]), [false, true, true]);
    await page.key("R");
    assert.match((await pieces()).find((p) => p.startsWith("gatehouse")), /-5 180$/, "a quarter turn would stand across the wall");
    assert.deepEqual(await free([3, -5]), [true]);
    await page.key("Right");
    assert.notEqual((await pieces()).find((p) => p.startsWith("gatehouse")).split(" ")[1], house.split(" ")[1]);
    assert.deepEqual(await free([-4, -5]), [false]);
  });

  await t.test("into a fence that runs away from the camera, turned along it", async () => {
    await lookAt(page, -14, 6, 26);
    await line("fence", [-13.5, 0], [-13.5, 12]);
    await gate("fence_gate");
    await page.click(await point([-13.3, 5.2]));
    const now = (await pieces()).filter((p) => p.startsWith("fence"));
    assert.ok(now.some((p) => /^fence_gate -13\.5 [57] 90$/.test(p)), now.join("; "));
    assert.equal(now.filter((p) => !p.startsWith("fence_gate")).reduce((sum, p) => sum + Number(p.match(/_(\d)/)[1]), 0), 10, "what's left of 12 cells");
    assert.ok((await free([-14, 5], [-14, 6], [-14, 4], [-14, 7])).includes(true));
  });

  await t.test("says so when a corner is in the way, when nothing fits, and leaves a locked wall alone", async () => {
    await page.key("Escape");
    await page.key("Escape");
    await page.eval(async () => {
      const { addPiece } = await import("/lib/map/index.js");
      studioMap.doc.change("walls", (map) => {
        for (const p of [["tower_battlements", 5, 6], ["castle_wall_4", 5, 6], ["castle_wall_2", 8, 6], ["low_wall_2", 3, 14.5]]) addPiece(map, { piece: p[0], x: p[1], z: p[2] });
        addPiece(map, { piece: "castle_wall_8", x: 14, z: 6 }).piece.locked = true;
        return { x0: -20, z0: -18, x1: 20, z1: 18, pieces: true };
      });
      await studioMap.view.ready();
    });
    await lookAt(page, 8, 6, 26);
    await page.key("6");
    await page.eval(() => studioMap.tools.pieces.set({ mode: "place", piece: "castle_wall_gate" }));
    await page.eval(() => studioMap.view.models.load("castle_wall_gate").then(() => 1));
    await point([5.2, 7.6]);
    assert.match(await said(), /doesn't fit here: tower with battlements would stand in the way through/i);
    await shot("gate-corner");
    const count = (await pieces()).length;
    await point([15.5, 6.2]);
    assert.match(await said(), /This wall is locked/);
    assert.equal((await pieces()).length, count);
  });

  await t.test("a wall that is drawn over a gate leaves it open", async () => {
    await page.key("Escape");
    await page.eval(async () => {
      const { addPiece } = await import("/lib/map/index.js");
      studioMap.doc.change("arch", (map) => addPiece(map, { piece: "stone_arch", x: -4.5, z: 11.5 }).dirty);
    });
    await lookAt(page, -4, 10, 26);
    await line("low_wall", [-11, 11.5], [3, 11.5]);
    assert.deepEqual(await free([-5, 11], [-4, 11], [-10, 11], [1, 11]), [true, true, false, false]);
  });

  await t.test("Alt puts it down as it is", async () => {
    const walls = (await pieces()).filter((p) => p.startsWith("low_wall")).length;
    await page.eval(() => studioMap.tools.pieces.set({ mode: "place", piece: "fence_gate", yaw: 0 }));
    await page.click(await at(page, 1, 11.4), { modifiers: ["Alt"] });
    assert.equal((await pieces()).filter((p) => p.startsWith("low_wall")).length, walls);
  });
});
