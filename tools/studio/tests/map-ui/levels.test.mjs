/** Blender's levels in the Map Builder: only what's on them changes, and their files only where they must. */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { startApp } from "../browser.mjs";
import { changedLines } from "../helpers.mjs";
import { PAGE, ask, at, lookAt, openMap, save, shown, textOf, wait } from "./kit.mjs";

const LEVELS = ["test_field", "meadow", "training_area"];

test("Blender's levels", { timeout: 300000 }, async (t) => {
  await using app = await startApp({ size: [1600, 900] });
  for (const id of LEVELS) {
    const file = `assets/levels/${id}/${id}.level.ron`;
    const full = path.join(app.root, file);
    const glb = path.join(app.root, `assets/levels/${id}/${id}.glb`);
    const before = fs.readFileSync(full);
    const scenery = fs.readFileSync(glb);
    const page = await openMap(app, file);

    await t.test(`${id}: saving without changes leaves every byte`, async () => {
      assert.equal(await page.eval(() => studioMap.doc.isLevel && !studioMap.doc.history.dirty), true);
      await page.key("Ctrl+S");
      await wait(500);
      assert.ok(before.equals(fs.readFileSync(full)));
      // A change that was undone is none either.
      await page.key("1");
      await page.eval(() => studioMap.select([`npcs ${studioMap.map.npcs[0].uid}`]));
      await page.key("Right");
      await page.key("Ctrl+Z");
      await page.key("Ctrl+S");
      await wait(500);
      assert.ok(before.equals(fs.readFileSync(full)));
    });

    await t.test(`${id}: somebody moved changes one line`, async () => {
      // Someone with room beside them, dragged by their sprite in the plan.
      const { name, cell, to } = await ask(page, (map, { live }) => {
        for (const { name, cell: [x, z] } of map.npcs) for (const [dx, dz] of [[2, 1], [-2, 1], [2, -1], [1, 2]]) if (live.grid.isFree(x + dx, z + dz) && !map.npcs.some((o) => o.cell[0] === x + dx && o.cell[1] === z + dz)) return { name, cell: [x, z], to: [x + dx, z + dz] };
      });
      await page.eval((name, cell) => studioMap.select([`npcs ${studioMap.map.npcs.find((n) => n.name === name && n.cell[0] === cell[0] && n.cell[1] === cell[1]).uid}`]), name, cell);
      await lookAt(page, cell[0], cell[1], 16);
      const [a, b] = [await at(page, cell[0] + 0.5, cell[1] + 0.5, 0.9), await at(page, to[0] + 0.5, to[1] + 0.5, 0.9)];
      await page.drag(a, b);
      assert.equal(await page.eval(() => studioMap.doc.history.undoLabel), `move ${name}`);
      await save(page);
      const changed = changedLines(before.toString(), fs.readFileSync(full, "utf8"));
      assert.equal(changed.length, 2, `the old line and the new one: ${JSON.stringify(changed)}`);
      assert.ok(JSON.stringify(changed).includes(`cell: (${to[0]}, ${to[1]})`), JSON.stringify(changed));
      assert.ok(scenery.equals(fs.readFileSync(glb)), "the scenery isn't touched");
      assert.deepEqual(await page.eval(() => studioMap.checkNow().filter((p) => p.severity === "error")), []);
    });

    await t.test(`${id}: a lamp is added without touching the rest`, async () => {
      const saved = fs.readFileSync(full, "utf8");
      const [x, z] = await ask(page, (map, { live }) => {
        const [sx, sz] = map.player_spawn;
        for (let r = 3; r < 12; r++) for (const [dx, dz] of [[r, 0], [-r, 0], [0, r], [0, -r]]) if ([0, 1, 2].every((k) => live.grid.isFree(sx + dx + k, sz + dz))) return [sx + dx, sz + dz];
      });
      await lookAt(page, x, z, 18);
      await page.key("7");
      await page.click('.mode[data-mode="lamps"]');
      await page.click(await at(page, x + 0.5, z + 0.5));
      assert.equal(await page.eval(() => studioMap.doc.history.undoLabel), "add a lamp");
      await save(page);
      const [then, now] = [saved.split("\n"), fs.readFileSync(full, "utf8").split("\n")];
      assert.ok(now.length >= then.length && now.length <= then.length + 2, `${then.length} to ${now.length} lines`);
      assert.deepEqual(then.filter((line) => line.trim().startsWith("//") && !now.includes(line)), [], "comments stay");
      page.expectNoErrors();
      await page.close();
    });
  }

  await t.test("a level's scenery as the start of a new map", async () => {
    const page = await app.open(PAGE);
    const source = fs.readFileSync(path.join(app.root, "assets/levels/meadow/meadow.level.ron"));
    await page.waitForSelector(".map-card:not(.new)");
    await page.click('[aria-label="More for Meadow"]');
    await page.waitForSelector("[role=menuitem]");
    await page.eval(() => [...document.querySelectorAll("[role=menuitem]")].find((b) => b.textContent.includes("start of a new map")).click());
    await page.fill(".dialog .input", "Meadow Two");
    await page.click(".dialog footer .primary");
    await shown(page);
    const facts = await ask(page, (map, { doc }) => ({ path: doc.path, built: doc.built, terrain: map.terrain, people: map.npcs.length, lamps: map.lamps.length, size: map.grid.size }));
    assert.deepEqual(facts, { path: "art/maps/meadow_two.map.json", built: true, terrain: false, people: 0, lamps: 4, size: [72, 48] });
    assert.ok(source.equals(fs.readFileSync(path.join(app.root, "assets/levels/meadow/meadow.level.ron"))));
    // (Three lamps of its own, and the one from above.) Pieces can be put on it.
    await page.key("6");
    await page.fill(".palette-panel .input", "well");
    const free = await ask(page, (map, { live }) => {
      for (let z = -4; z < 12; z++) for (let x = -20; x < 20; x++) if ([0, 1, 2, 3, 4, 5].every((k) => [0, 1, 2, 3, 4].every((j) => live.grid.isFree(x + k, z + j)))) return [x + 3, z + 2];
    });
    await lookAt(page, ...free, 18);
    await page.click('.card[data-piece="well"]');
    await page.click(await at(page, ...free));
    await save(page);
    const text = await textOf(page);
    assert.ok(text.includes('"well"'));
    assert.equal(await page.eval(() => studioMap.doc.built), true);
    page.expectNoErrors();
  });
});
