/** The Problems list: a click on a line leads to the place it's about, and the place can be seen there. */

import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { startApp } from "../browser.mjs";
import { makeMap, wait } from "./kit.mjs";

test("a click on a problem", { timeout: 200000 }, async (t) => {
  await using app = await startApp({ size: [1600, 900] });
  const page = await makeMap(app, { name: "Wrong", template: "empty" });
  const shot = (name) => (process.env.SHOTS ? page.screenshot(path.join(process.env.SHOTS, `${name}.png`)) : null);
  /** Clicks a problem. @returns {Promise<{chosen: string[], off: number}>} `off`: how far its place is from the middle of the view, 1 at the edge */
  const show = async (words) => {
    const place = await page.eval((words) => {
      const line = [...document.querySelectorAll(".problem-panel .problem")].find((b) => new RegExp(words).test(b.innerText));
      const box = line?.getBoundingClientRect();
      return box && [box.x + box.width / 2, box.y + box.height / 2];
    }, words);
    assert.ok(place, `${words} is in the list`);
    await page.click(place);
    await wait(900);
    return page.eval((words) => {
      const { view, selection, found } = studioMap;
      const { cell: [x, z] } = found.find((p) => new RegExp(words).test(p.message));
      const box = view.stage.canvas.getBoundingClientRect();
      const p = view.stage.toPage(x + 0.5, view.heightAt(x + 0.5, z + 0.5), z + 0.5);
      return { chosen: [...selection], off: Math.max(Math.abs((p.x - box.x) / box.width - 0.5), Math.abs((p.y - box.y) / box.height - 0.5)) * 2 };
    }, words);
  };

  await t.test("leads to the wall that hangs in the air, the arch that's too low and the ramp under water", async () => {
    await page.eval(async () => {
      const lib = await import("/lib/map/index.js");
      const { kit, doc } = studioMap;
      await kit.need(["castle_wall_8", "castle_wall_gate", "bush_rose", "house_red"]);
      doc.change("pit", (map) => lib.blockOut(map, lib.boxCells(map, [-13, -12], [-10, -6]), -3));
      doc.change("wall", (map) => lib.addPiece(map, { piece: "castle_wall_8", x: -9, z: -9, yaw: 0 }));
      doc.change("gate", (map) => lib.addPiece(map, { piece: "castle_wall_gate", x: 10, z: -4, yaw: 0, y: 0 }));
      doc.change("path", (map) => lib.addRaised(map, { points: [{ x: 10, z: -14, y: 2.6 }, { x: 10, z: 12, y: 2.6 }], width: 3 }));
      doc.change("hill", (map) => lib.blockOut(map, lib.boxCells(map, [-13, 2], [-9, 8]), 2));
      doc.change("ramp", (map) => lib.addRamp(map, { from: [-8, 5], to: [-4, 5], width: 3 }));
      doc.change("water", (map) => lib.digPond(map, lib.disc(-3, 5, 4)));
      doc.change("house", (map) => lib.mergeDirty(lib.addPiece(map, { piece: "house_red", x: 0, z: -8, yaw: 0 }).dirty, lib.addPiece(map, { piece: "bush_rose", x: 1, z: -8, yaw: 0 }).dirty));
      studioMap.checkNow();
      studioMap.showPanel("problems");
      await studioMap.view.ready();
    });
    const list = await page.text(".problem-panel");
    assert.match(list, /Castle wall, 8 long hangs in the air/);
    for (const [words, thing] of [["hangs in the air", "pieces p1"], ["too high for Castle wall with a gate", "pieces p2"], ["Pond lies over it", "ramps ramp1"]]) {
      const { chosen, off } = await show(words);
      assert.deepEqual(chosen, [thing]);
      assert.ok(off < 0.75, `${words}: its place is in sight (${off.toFixed(2)})`);
    }
    await shot("problem-ramp");
  });

  await t.test("what stands inside a house can be seen: what hides it turns see-through until something else is chosen", async () => {
    const { chosen } = await show("Blossom bush");
    const bush = await page.eval(() => studioMap.map.pieces.find((p) => p.piece === "bush_rose").id);
    assert.deepEqual(chosen, [`pieces ${bush}`]);
    const hidden = () => page.eval(() => {
      const { reveal, view } = studioMap;
      const p = studioMap.map.pieces.find((q) => q.piece === "bush_rose");
      const { x, y } = view.stage.toPage(p.x, view.live.rest(p) + 0.5, p.z);
      return { faded: [...(reveal.see?.fading.values() ?? [])].map((one) => [one.piece?.piece, Math.round(one.alpha * 100) / 100]), under: studioMap.thingAt({ x, y, hit: view.stage.pick(x, y), cell: [0, 0], ground: { x: p.x, z: p.z }, earth: { x: p.x, z: p.z } }) };
    });
    const now = await hidden();
    assert.ok(now.faded.length > 0 && now.faded.every(([piece, alpha]) => piece === "house_red" && alpha < 0.8), JSON.stringify(now.faded));
    assert.equal(now.under, `pieces ${bush}`, "and a click goes through to it");
    await shot("problem-bush");
    await page.key("Esc");
    await wait(500);
    assert.deepEqual((await hidden()).faded, [], "the house is whole again");
  });

  await t.test("of a long path it shows the place that's meant, not all of it", async () => {
    for (const end of ["start", "end"]) {
      const { chosen, off } = await show(`The ${end} of the raised path`);
      assert.deepEqual(chosen, ["raised r1"]);
      assert.ok(off < 0.3, `the ${end} is in the middle (${off.toFixed(2)})`);
    }
  });
});
