/** Paths that go through fences, hedges and walls: these open by themselves, while the path is still being drawn. */

import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { startApp } from "../browser.mjs";
import { ask, at, lookAt, makeMap, textOf, wait } from "./kit.mjs";

test("paths through walls", { timeout: 300000 }, async (t) => {
  await using app = await startApp({ size: [1600, 900] });
  const page = await makeMap(app, { name: "Crossings", template: "empty" });
  const shot = (name) => (process.env.SHOTS ? page.screenshot(path.join(process.env.SHOTS, `${name}.png`)) : null);
  const pieces = (like = "") => ask(page, (map, _, like) => map.pieces.filter((p) => new RegExp(like).test(p.piece)).map((p) => `${p.piece} ${p.x} ${p.z} ${p.yaw}`).sort(), like);
  const said = () => page.eval(() => document.querySelector(".statusbar .said")?.textContent ?? "");
  /** Whether one can walk along these points. */
  const open = (...points) => ask(page, (map, { live }, points) => points.map(([x, z]) => live.grid.isFree(Math.floor(x), Math.floor(z))), points);
  /** An empty map again, with walls: `[piece, x, z, way, length]`, or `[piece, corner, corner]` all the way round. */
  const walls = (...rows) => page.eval(async (rows) => {
    const lib = await import("/lib/map/index.js");
    const { lineFamily, lineOf, roundOf } = await import("/map/lines.js");
    const { kit, doc } = studioMap;
    studioMap.setTool("select");
    while (doc.history.undo());
    doc.change("walls", (map) => ({ dirty: lib.mergeDirty(...rows.flatMap(([id, a, b, way, length]) => {
      const family = lineFamily(kit, id);
      const list = way ? lineOf(family, { start: [a, b], runs: [{ way, length }] }) : roundOf(family, a, b);
      return list.map((p) => lib.addPiece(map, p).dirty);
    })) }));
    await studioMap.view.ready();
  }, rows);
  const paint = async (width) => {
    await page.key("3");
    await page.click('[data-mode="road"]');
    await page.eval((width) => void studioMap.pencil.set({ width }), width);
  };
  const click = async (x, z) => {
    await page.click(await at(page, x, z));
    // Two quick clicks would end it.
    await wait(400);
  };
  await lookAt(page, 0, 2, 40);

  await t.test("a gate goes into the fence while the path is still being drawn, and it's one step", async () => {
    await walls(["fence_4", -16, 0, [1, 0], 32]);
    const before = await textOf(page);
    assert.deepEqual(await open([-3, 0.5]), [false]);
    await paint(2.5);
    await click(-3, -8);
    await page.move(await at(page, -3, 0));
    await wait(120);
    assert.deepEqual(await pieces("gate"), [], "it only comes up to it");
    await page.move(await at(page, -3, 3));
    await wait(120);
    assert.deepEqual(await pieces("gate"), ["fence_gate -3 0.5 0"]);
    assert.match(await said(), /A gate goes into the fence/);
    await shot("crossing-drawing");
    // Drawn on elsewhere, the gate goes along and the fence closes behind it.
    await page.move(await at(page, 5, 4));
    await wait(120);
    const [moved] = await pieces("gate");
    assert.ok(Number(moved.split(" ")[1]) > 0, moved);
    assert.equal((await pieces("gate")).length, 1);
    assert.deepEqual(await open([-3, 0.5]), [false]);
    await page.key("Escape");
    assert.equal(await textOf(page), before, "given up, nothing is left of it");
    await click(-3, -8);
    await click(-3, 8);
    await page.key("Enter");
    assert.deepEqual(await open([-3.5, 0], [-2.5, 0], [-5.5, 0], [0, 0]), [true, true, false, false]);
    const cells = await ask(page, (map) => map.pieces.reduce((sum, p) => sum + (p.piece === "fence_corner" ? 1 : Number(p.piece.match(/_(\d)$/)?.[1] ?? 0)), 0));
    assert.equal(cells, 30, "the rest of the fence is all there");
    await page.key("Ctrl+Z");
    assert.equal(await textOf(page), before);
  });

  await t.test("nothing of a path that isn't finished stays on the map", async () => {
    await walls(["fence_4", -16, 0, [1, 0], 32]);
    const before = await textOf(page);
    const start = async () => {
      await paint(2.5);
      await click(-3, -8);
      await click(-3, 4);
      await page.move(await at(page, 2, 7));
      await wait(80);
      assert.notEqual(await textOf(page), before);
    };
    await start();
    await page.key("Backspace");
    await wait(80);
    await page.key("Backspace");
    assert.equal(await textOf(page), before, "both points taken back");
    await start();
    await page.key("Ctrl+Z");
    await wait(80);
    await page.key("Escape");
    assert.equal(await textOf(page), before, "taken back");
    // Only what was clicked stays when something else is taken in hand, and it can be undone.
    for (const other of [() => page.click('[data-mode="fence"]'), () => page.key("1")]) {
      await start();
      await other();
      assert.deepEqual(await ask(page, (map) => map.roads.map((r) => r.points.at(-1))), [[-3, 4]]);
      await page.key("Ctrl+Z");
      assert.equal(await textOf(page), before);
    }
    // A fence that's changed by something else meanwhile finishes the path; the next one begins anew.
    await start();
    await page.key("Ctrl+S");
    await wait(300);
    assert.equal(await page.eval(() => Boolean(studioMap.pencil.line)), false, "saved: the path is finished");
    assert.equal((await pieces("gate")).length, 1);
    await page.key("Ctrl+Z");
    assert.equal(await textOf(page), before);
  });

  await t.test("the mouse held down draws freely, and leading a raised path's point through a fence opens it", async () => {
    await walls(["fence_4", -16, 0, [1, 0], 32]);
    const before = await textOf(page);
    await paint(2);
    const way = [[-6, -8], [-5, -5], [-3, -2], [-3, 1], [-5, 4], [-4, 8]];
    const spots = [];
    for (const [x, z] of way) spots.push(await at(page, x, z));
    await page.move(spots[0]);
    await page.down(spots[0]);
    for (const p of spots.slice(1)) {
      await page.move(p);
      await wait(40);
    }
    assert.equal((await pieces("gate")).length, 1, "while the button is still down");
    await page.up();
    assert.equal((await pieces("gate")).length, 1);
    await page.key("Ctrl+Z");
    assert.equal(await textOf(page), before);
    await page.key("1");
    await page.eval(async () => {
      const lib = await import("/lib/map/index.js");
      studioMap.doc.change("path", (map) => lib.addRaised(map, { points: [{ x: 6.5, z: -9.5, y: 1 }, { x: 6.5, z: -3.5, y: 1 }], width: 3, start: "stairs", end: "wall", edge: "castle_stone", paving: "paving", rail: "none", climb: "stairs" }));
      studioMap.select([`raised ${studioMap.map.raised[0].id}`]);
    });
    await wait(100);
    const grip = await at(page, 6.5, -3.5);
    await page.move(grip);
    await page.down(grip);
    await page.move(await at(page, 6.5, 1.5));
    await wait(60);
    await page.move(await at(page, 6.5, 4.5));
    await wait(120);
    assert.equal((await pieces("gate")).length, 1, "it opens while the point is led");
    await page.up();
    await wait(60);
    assert.deepEqual(await open([5.5, 0.5], [6.5, 0.5], [7.5, 0.5], [1, 0.5]), [true, true, true, false]);
    assert.doesNotMatch(await page.eval(() => [...document.querySelectorAll(".toast")].map((t) => t.textContent).join()), /on the path now/, "no complaint about the gate on it");
    await page.key("Ctrl+Z");
    assert.deepEqual(await pieces("gate"), []);
  });

  await t.test("each kind of wall opens in its own way, all on one path", async () => {
    await walls(["fence_4", -16, -13, [1, 0], 24], ["palisade_4", -16, -9, [1, 0], 24], ["low_wall_4", -16, -5, [1, 0], 24], ["hedge_4", -16, -1, [1, 0], 24], ["castle_wall_8", -16, 4, [1, 0], 24], ["castle_wall_low_8", -16, 9, [1, 0], 24]);
    await paint(2.5);
    await click(-6, -16);
    await click(-6, 14);
    await page.key("Enter");
    assert.deepEqual((await pieces("gate|pier")).map((p) => p.split(" ")[0]), ["castle_wall_gate", "castle_wall_gate", "fence_gate", "palisade_gate", "pier", "pier"]);
    assert.ok((await pieces("pillar")).length >= 2);
    assert.ok((await pieces("gate")).every((p) => p.split(" ")[1] === "-6"), "every gate stands in the middle of the path");
    for (let z = -16; z < 14; z++) assert.deepEqual(await open([-6, z + 0.5]), [true], `blocked at ${z}`);
    assert.match(await said(), /4 gates go in, and 2 walls open/);
    await shot("crossing-kinds");
  });

  await t.test("wider than any gate: a gap over the whole width, with posts", async () => {
    await walls(["palisade_4", -12, 0, [1, 0], 24], ["castle_wall_8", -12, 6, [1, 0], 24]);
    await paint(6);
    await click(0, -6);
    await click(0, 12);
    await page.key("Enter");
    assert.deepEqual((await pieces("gate|corner")).map((p) => p.split(" ")[0]), ["castle_wall_corner", "castle_wall_corner", "palisade_corner", "palisade_corner"]);
    assert.deepEqual(await open([-2.5, 0.5], [2.5, 0.5], [-2.5, 6], [2.5, 6], [-6, 0.5], [6, 0.5]), [true, true, true, true, false, false]);
  });

  await t.test("slanting, at a corner, and past the end", async () => {
    await walls(["fence_4", -16, 0, [1, 0], 12], ["low_wall_4", [2, -12], [14, -2]], ["fence_4", 2, 8, [1, 0], 12]);
    await paint(2.5);
    await click(-14, -4);
    await click(-6, 5);
    await page.key("Enter");
    assert.deepEqual(await open([-10, 0.5], [-11, 0.5], [-9, 0.5]), [true, true, true]);
    await click(-1, -15);
    await click(8, -6);
    await page.key("Enter");
    // Both sides at the corner open.
    assert.deepEqual(await open([2.5, -11.5], [3.5, -10.5], [2.5, -10.5], [3.5, -11.5]), [true, true, true, true]);
    await click(14, 3);
    await click(14, 13);
    await page.key("Enter");
    assert.deepEqual(await open([13.5, 8.5], [9.5, 8.5]), [true, false]);
    await shot("crossing-corner");
  });

  await t.test("beside it, along it, and up to it nothing happens", async () => {
    await walls(["fence_4", -16, 0, [1, 0], 24], ["hedge_4", 12, -10, [0, 1], 20]);
    const before = await pieces();
    await paint(2.5);
    for (const way of [[[-15, 1.6], [0, 1.4], [7, 1.8]], [[-12, 0.9], [-2, -0.2], [6, 0.8]], [[-10, 8], [-10, 2]], [[9, -9], [9, 9]]]) {
      for (const [x, z] of way) await click(x, z);
      await page.key("Enter");
      assert.deepEqual(await pieces(), before, JSON.stringify(way));
    }
  });

  await t.test("a path that ends in a wall opens it as soon as some of it comes out behind", async () => {
    await walls(["castle_wall_low_8", -12, 0, [1, 0], 24], ["fence_4", -12, 8, [1, 0], 24]);
    await paint(3);
    await click(0, -8);
    await page.move(await at(page, 0, -0.8, 0));
    await wait(120);
    assert.deepEqual(await pieces("gate"), [], "it doesn't come out yet");
    // Over the wall the pointer is where the ground would be.
    await page.move(await at(page, 0, 0.6));
    await wait(120);
    assert.equal((await pieces("castle_wall_gate")).length, 1);
    await page.key("Escape");
    await click(0, 14);
    await click(0, 8.4);
    await page.key("Enter");
    assert.equal((await pieces("fence_gate")).length, 1);
  });

  await t.test("a gate that's there already stays the only one", async () => {
    await walls(["fence_4", -16, 0, [1, 0], 24]);
    await paint(2.5);
    for (let i = 0; i < 2; i++) {
      await click(-4 + i * 0.6, -6);
      await click(-4 + i * 0.6, 6);
      await page.key("Enter");
      assert.equal((await pieces("gate")).length, 1);
    }
  });

  await t.test("a locked fence stays closed, and so do all with the box unticked", async () => {
    await walls(["fence_4", -16, 0, [1, 0], 24]);
    await page.eval(() => studioMap.doc.change("lock", (map) => (map.pieces.forEach((p) => (p.locked = true)), null)));
    await paint(2.5);
    await click(-4, -6);
    await click(-4, 6);
    assert.match(await said(), /The fence is locked/);
    await page.key("Enter");
    assert.deepEqual(await pieces("gate"), []);
    await walls(["fence_4", -16, 0, [1, 0], 24]);
    await paint(2.5);
    await page.eval(() => [...document.querySelectorAll("label")].find((l) => /Open fences/.test(l.textContent)).click());
    await click(-4, -6);
    await click(-4, 6);
    await page.key("Enter");
    assert.deepEqual(await pieces("gate"), []);
    await page.eval(() => studioMap.setOption("open", true));
  });

  await t.test("raised paths: under a castle's arch, over a fence with its gate, and through at the stairs", async () => {
    await walls(["castle_wall_8", -2, -6, [1, 0], 16], ["fence_4", -2, 2, [1, 0], 16], ["low_wall_4", -2, 8, [1, 0], 16], ["fence_4", -2, 13, [1, 0], 16]);
    const before = await textOf(page);
    await page.key("3");
    await page.click('[data-mode="path"]');
    await click(6.5, -13);
    await click(6.5, 10.5);
    await page.key("Enter");
    const gates = await ask(page, (map, { live }) => map.pieces.filter((p) => /gate/.test(p.piece)).map((p) => [p.piece, Math.round(live.rest(p) * 100) / 100]));
    assert.deepEqual(gates.sort(), [["castle_wall_gate", 0], ["fence_gate", 1.5]]);
    // Nothing stands in the path or its stairs.
    for (let z = -12; z < 15; z++) assert.deepEqual(await open([6.5, z + 0.5]), [true], `blocked at ${z}`);
    assert.deepEqual((await ask(page, (_, editor) => editor.checkNow().map((p) => p.message))).filter((m) => /raised path/.test(m)), []);
    await shot("crossing-raised");
    await page.key("Ctrl+Z");
    assert.equal(await textOf(page), before);
  });

  await t.test("the other way round: a fence that's drawn across paths leaves them open", async () => {
    await walls(["fence_4", -19, 17, [1, 0], 4]);
    await page.eval(async () => {
      const lib = await import("/lib/map/index.js");
      studioMap.doc.change("ways", (map) => lib.mergeDirty(
        lib.paintPath(map, [[-12, -14], [-11, 14]], 2.5, "dirt"), lib.paintPath(map, [[-2, -14], [-3, 14]], 5, "cobble"),
        // A yard isn't a path, and neither is grass of another green.
        lib.paintWhere(map, "dirt", (x, z) => Math.abs(x - 6) < 3 && Math.abs(z) < 2.5, { x0: 2, z0: -4, x1: 10, z1: 4 }), lib.paintPath(map, [[14, -14], [14, 14]], 3, "grass_lush"),
      ));
    });
    await page.key("6");
    await page.click('.mode[data-mode="line"]');
    await page.click('.card[data-piece^="palisade"]');
    const [a, b] = [await at(page, -17, 0.5), await at(page, 17, 0.5)];
    await page.drag(a, b, { steps: 8 });
    await wait(150);
    assert.equal((await pieces("palisade_gate")).length, 1);
    assert.deepEqual(await open([-11.5, 0.5], [-2.5, 0.5], [-1.5, 0.5], [-3.5, 0.5], [6, 0.5], [14, 0.5], [-7, 0.5]), [true, true, true, true, false, false, false]);
    assert.match(await said(), /A gate goes into the palisade, and the palisade opens/);
    await shot("crossing-line");
  });

  page.expectNoErrors();
});
