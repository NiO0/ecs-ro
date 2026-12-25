/** What makes way for new water, cliffs, paths and houses, and that tools only touch what they show: the selection, the brush and the names. */

import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { startApp } from "../browser.mjs";
import { ask, at, lookAt, makeMap, textOf, wait } from "./kit.mjs";

test("making way", { timeout: 200000 }, async (t) => {
  await using app = await startApp({ size: [1280, 720] });
  const page = await makeMap(app, { name: "Making Way", template: "empty" });
  const shot = (name) => (process.env.SHOTS ? page.screenshot(path.join(process.env.SHOTS, `${name}.png`)) : null);
  /** Puts pieces there without the mouse, as the ground of a test: `[piece, x, z, more]`. */
  const put = (...list) => page.eval(async (list) => {
    const { addPiece } = await import("/lib/map/index.js");
    return studioMap.doc.change("prepare", (map) => {
      const made = list.map(([piece, x, z, more]) => addPiece(map, { piece, x, z }));
      list.forEach(([, , , more], i) => Object.assign(made[i].piece, more));
      const [first, ...rest] = made.map((m) => m.dirty);
      return { dirty: rest.reduce((a, b) => ({ ...a, ...b, x0: Math.min(a.x0, b.x0), z0: Math.min(a.z0, b.z0), x1: Math.max(a.x1, b.x1), z1: Math.max(a.z1, b.z1) }), first), ids: made.map((m) => m.piece.id) };
    }).ids;
  }, list);
  const pieces = () => ask(page, (map) => map.pieces.map((p) => p.piece).sort());
  const clean = async () => {
    await page.key("Escape");
    await page.key("Escape");
    while (await page.eval(() => studioMap.doc.history.canUndo)) await page.eval(() => studioMap.doc.history.undo());
    await page.eval(() => document.querySelectorAll(".toast .button:last-child").forEach((b) => b.click()));
  };
  const toasts = () => page.eval(() => [...document.querySelectorAll(".toast")].map((t) => t.textContent).join("|"));
  const setting = async (on) => {
    const box = 'input[type="checkbox"]';
    const now = await page.eval((box) => {
      const el = [...document.querySelectorAll(`.tool-body ${box}`)].find((b) => /Clear what/.test(b.closest("label, .field").textContent));
      el.dataset.clearing = "true";
      return el.checked;
    }, box);
    if (now !== on) await page.click('[data-clearing="true"]');
    assert.equal(await page.eval(() => studioMap.options.clear), on);
  };

  await t.test("a pond takes the trees in it along, as one step", async () => {
    await clean();
    await lookAt(page, 0, 0, 26);
    await put(["tree_green_m", -3.5, -3], ["bush_green", -2, -2], ["reeds", -3, -1.5], ["tree_green_m", 7, 3], ["tree_green_m", -5, -3, { locked: true }], ["cottage_red", -3, -9]);
    const before = await textOf(page);
    await page.key("5");
    await page.drag(await at(page, -4, -2.5), await at(page, -2, -2.5), { steps: 10 });
    await wait(150);
    assert.deepEqual(await pieces(), ["cottage_red", "reeds", "tree_green_m", "tree_green_m"]);
    assert.ok(await ask(page, (map) => map.pieces.some((p) => p.locked)), "what's locked stays");
    assert.match(await page.text(".said"), /1 tree and 1 bush made way/);
    await shot("way-pond");
    await page.key("Ctrl+Z");
    assert.equal(await textOf(page), before, "one step brings all of it back");
  });

  await t.test("without the setting it's offered instead", async () => {
    await clean();
    await put(["tree_green_m", -3.5, -3], ["bush_green", -2, -2], ["cottage_red", -3, -9]);
    await page.key("5");
    await setting(false);
    await page.drag(await at(page, -4, -2.5), await at(page, -2, -2.5), { steps: 10 });
    await page.waitForSelector(".toast");
    assert.match(await toasts(), /1 tree and 1 bush stand in the water/);
    assert.equal((await pieces()).length, 3);
    await shot("way-offered");
    await page.eval(() => [...document.querySelectorAll(".toast .button")].find((b) => b.textContent === "Clear them").click());
    assert.deepEqual(await pieces(), ["cottage_red"]);
    assert.match(await page.eval(() => studioMap.doc.history.undoLabel), /in the way/);
    await setting(true);
  });

  await t.test("a house in new water is never taken away, but it's said; and a piece the kit doesn't know is no trouble", async () => {
    await clean();
    await put(["well", 0, -2], ["no_such_piece", 8, 8]);
    await page.key("5");
    await page.drag(await at(page, -4, -2), await at(page, 3, -2), { steps: 10 });
    assert.equal((await pieces()).length, 2);
    await page.waitForSelector(".toast");
    assert.match(await toasts(), /Well.* stands in the water now/);
  });

  await t.test("a path goes through bushes, but not through a tree beside it", async () => {
    await clean();
    await put(["bush_green", 0, 2], ["flowers_red", 3, 2.2], ["tree_green_m", 0, 6]);
    await page.key("3");
    await page.click('[data-mode="road"]');
    await page.click(await at(page, -6, 2));
    await page.click(await at(page, 6, 2));
    await page.key("Enter");
    assert.deepEqual(await pieces(), ["tree_green_m"]);
    await page.key("Ctrl+Z");
    assert.equal((await pieces()).length, 3);
  });

  await t.test("a house is put on bushes, and shows before what will go", async () => {
    await clean();
    await put(["bush_green", 0, -1], ["flowers_red", 2, 0], ["rock_small", 9, 0]);
    await page.key("6");
    await page.eval(() => studioMap.tools.pieces.set({ mode: "place", piece: "cottage_red" }));
    await page.move(await at(page, 0.5, 0.5));
    await wait(200);
    assert.match(await page.text(".said"), /will make way/);
    await shot("way-house");
    await page.click(await at(page, 0.5, 0.5));
    assert.deepEqual(await pieces(), ["cottage_red", "rock_small"]);
    await page.key("Ctrl+Z");
    assert.equal((await pieces()).length, 3);
  });

  await t.test("a house that's moved onto a bush only offers it", async () => {
    await clean();
    await put(["well", -6, 0], ["bush_green", 3, 0]);
    await page.key("1");
    const from = await at(page, -6, 0, 0.8);
    const to = await at(page, 3, 0, 0.8);
    await page.drag(from, to, { steps: 12 });
    await page.waitForSelector(".toast");
    assert.match(await toasts(), /1 bush stands where it was put/);
    assert.equal((await pieces()).length, 2);
  });

  await t.test("a cliff takes away what would hang over its edge", async () => {
    await clean();
    await put(["bush_green", 0, 0], ["bush_green", 3, 0]);
    await page.key("2");
    await page.click('.mode[data-mode="layout"]');
    await page.eval(() => studioMap.tools.ground.set({ brush: { ...studioMap.tools.ground.brush, radius: 3, shape: "square" } }));
    await page.click(await at(page, 0.2, 0.2)); // cells -3 to 3: the second bush stands on the edge
    assert.deepEqual(await ask(page, (map) => map.pieces.map((p) => p.x)), [0]);
  });

  await t.test("a brush of three cells always covers three by three, and shows them", async () => {
    await clean();
    await page.key("8");
    await page.eval(() => studioMap.tools.walk.set({ mode: "blocked", radius: 1.5 }));
    const blocked = () => ask(page, (map) => map.walk.reduce((n, w) => n + (w ? 1 : 0), 0));
    for (const [x, z] of [[0.1, 0.1], [0.5, 0.5], [0.95, 0.4], [0.5, 0.98]]) {
      await page.click(await at(page, x, z));
      assert.equal(await blocked(), 9, `at ${x}, ${z}`);
      await page.key("Ctrl+Z");
    }
    await page.eval(() => studioMap.tools.walk.set({ radius: 1 }));
    for (const [x, z] of [[0.1, 0.1], [0.45, 0.6], [0.9, 0.9]]) {
      await page.click(await at(page, x, z));
      assert.equal(await blocked(), 4, `at ${x}, ${z}`);
      await page.key("Ctrl+Z");
    }
  });

  await t.test("a tool lets go of what was chosen before", async () => {
    await clean();
    const [id] = await put(["well", -6, 0]);
    await page.eval((id) => studioMap.select([`pieces ${id}`]), id);
    await page.key("6");
    await page.click('.card[data-piece="cottage_red"]');
    assert.equal(await page.eval(() => studioMap.selection.size), 0);
    assert.match(await page.text(".properties"), /Ready to place.*Cottage, red roof/s);
    await page.move(await at(page, 3, 3));
    await page.key("Delete");
    await page.key("R");
    assert.deepEqual(await ask(page, (map) => map.pieces.map((p) => [p.piece, p.yaw])), [["well", 0]]);
    assert.equal(await page.eval(() => studioMap.tools.pieces.yaw), 90, "R turns what's in hand");
  });

  await t.test("names step aside for each other, and stay clickable", async () => {
    await clean();
    await page.eval(() => studioMap.doc.change("people", (map) => {
      map.lamps.push(...[0, 1].map((i) => ({ uid: `l${i}`, position: [i * 0.6, 2, 1], color: [1, 0.8, 0.5], intensity: 1, range: 6 })));
      map.warps.push(...[0, 1, 2, 3].map((i) => ({ uid: `w${i}`, cell: [i - 1, 1], to: "levels/meadow/meadow.level.ron", spawn: [0, 0] })));
      return null;
    }));
    await page.key("1");
    await page.key("Escape");
    await lookAt(page, 0, 0, 40);
    await wait(300);
    await shot("way-names");
    const spots = await page.eval(() => studioMap.view.labels.spots.map(({ box, thing }) => ({ box, key: `${thing.kind} ${thing.id}` })));
    const names = spots.filter(({ box }) => box[2] - box[0] > 20);
    for (const a of names) for (const b of names) if (a !== b) assert.ok(a.box[2] <= b.box[0] || b.box[2] <= a.box[0] || a.box[3] <= b.box[1] || b.box[3] <= a.box[1], `${a.key} covers ${b.key}`);
    for (let i = 0; i < 4; i++) assert.ok(spots.some((s) => s.key === `warps w${i}`), `w${i} can be found`);
  });
  page.expectNoErrors();
});
