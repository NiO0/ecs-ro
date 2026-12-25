// Blocking out: which ground is one block, what goes along when it is lifted, and that undo brings all of it back.
import assert from "node:assert/strict";
import test from "node:test";
import { newLamp } from "../lib/level.js";
import * as m from "../lib/map/index.js";
import { readFile, theKit } from "./map-kit.mjs";

const flat = (more = {}) => m.newMap({ id: "a", size: [40, 40], border: 4, ...more });
/** A box of ground at a height, by its corners. */
const box = (map, a, b, level, way = 0) => m.blockOut(map, m.boxCells(map, a, b), level, way);
const lift = (map, x, z, amount) => m.liftCells(map, m.blockAt(map, x, z).cells, amount);
const at = (map, x, z) => m.round(m.baseHeight(map, x + 0.5, z + 0.5));

test("a box of ground stands at its height with cliffs around it", () => {
  const map = flat();
  const dirty = box(map, [2, 3], [9, 8], 1.5, 1);
  assert.deepEqual([dirty.x0, dirty.z0, dirty.x1, dirty.z1, dirty.heights], [2, 3, 10, 9, true]);
  assert.equal(at(map, 2, 3), 1.5);
  assert.equal(at(map, 9, 8), 1.5);
  assert.equal(at(map, 1, 3), 0);
  assert.equal(at(map, 10, 8), 0);
  assert.equal(box(map, [2, 3], [9, 8], 1.5, 1), null, "nothing is left to do");
  // The other way round, and half beyond the map.
  assert.equal(m.boxCells(map, [9, 8], [2, 3]).length, 48);
  assert.equal(m.boxCells(map, [-24, -24], [-30, -30]).length, 1);
});

test("raising leaves what is higher, digging leaves what is lower, slopes become flat", () => {
  const map = flat();
  box(map, [0, 0], [3, 3], 3);
  box(map, [6, 0], [7, 3], -1.5);
  m.ramp(map, { from: [-6, 2], to: [0, 2], width: 2, low: 0, high: 3 });
  assert.equal(m.changedCells(map, m.boxCells(map, [0, 0], [3, 3]), 1.5, 1).length, 0);
  box(map, [-8, -2], [9, 5], 1.5, 1);
  assert.equal(at(map, 1, 1), 3, "the higher block stands on it now");
  assert.equal(at(map, 6, 1), 1.5);
  assert.equal(at(map, -3, 2), 1.5, "the ramp is gone");
  box(map, [-8, -2], [9, 5], 0, -1);
  assert.equal(at(map, 1, 1), 0);
  box(map, [6, 0], [7, 3], -1.5, -1);
  box(map, [4, -2], [9, 5], -1, -1);
  assert.equal(at(map, 6, 1), -1.5, "a deeper hole stays");
});

test("a block is the flat ground there, with what stands on it", () => {
  const map = flat();
  box(map, [-10, -10], [5, 5], 1.5);
  box(map, [-4, -4], [-1, -1], 3); // in its middle
  box(map, [3, -10], [5, -8], 3); // in its corner
  m.sculpt(map, { x: -7, z: 2, radius: 2 }, 0.7); // a hill
  const block = m.blockAt(map, 1, 1);
  assert.equal(block.y, 1.5);
  assert.equal(block.cells.length, 256);
  assert.ok(block.flat < 256 - 16 - 9);
  assert.equal(block.whole, false);
  assert.equal(m.blockAt(map, -2, -2).cells.length, 16);
  assert.equal(m.blockAt(map, -7, 2), null, "not on the hill itself");
  assert.equal(m.blockAt(map, 99, 0), null);
  assert.equal(m.blockAt(map, 15, 15).whole, true, "the land around everything");

  // A courtyard is not part of the wall around it, a lower neighbour isn't either; higher ground that goes on beyond it stays.
  const other = flat();
  box(other, [-10, -10], [5, 5], 1.5);
  box(other, [-6, -6], [1, 1], 0);
  box(other, [6, -20], [19, 19], 4);
  assert.equal(m.blockAt(other, -9, -9).cells.length, 256 - 64);
});

test("lifting keeps the shape and takes along what has a height of its own", async () => {
  const kit = await theKit();
  const map = flat();
  box(map, [-10, -10], [5, 5], 1.5);
  m.sculpt(map, { x: -6, z: -6, radius: 2 }, 0.6);
  const { water } = m.addWater(map, { level: 1.3 });
  m.paintWater(map, water.id, { x: 1, z: 1, radius: 2 }, { depth: 1 });
  const onRoof = m.addPiece(map, { piece: "crate", x: -8, z: 3, y: 4 }).piece;
  const onGround = m.addPiece(map, { piece: "crate", x: -8, z: 0 }).piece;
  const off = m.addPiece(map, { piece: "crate", x: 12, z: 0, y: 4 }).piece;
  map.lamps.push(newLamp({ position: [0, 3.5, -8] }), newLamp({ position: [12, 2, 0] }));
  const heights = map.heights.slice();
  const wet = map.wet.slice();
  const before = m.stringifyMap(map);
  const edit = m.beginEdit(map);
  const dirty = lift(map, -9, -9, 1.5);
  assert.ok(dirty.heights && dirty.pieces && dirty.water);
  const inside = new Set(m.boxCells(map, [-10, -10], [5, 5]));
  for (let i = 0; i < heights.length; i++) assert.ok(Math.abs(map.heights[i] - heights[i] - (inside.has(i >> 2) ? 1.5 : 0)) < 0.011, `corner ${i}`);
  assert.deepEqual(map.wet, wet);
  assert.equal(map.water[0].level, 2.8);
  assert.deepEqual([onRoof.y, onGround.y, off.y], [5.5, null, 4]);
  assert.deepEqual(map.lamps.map((l) => l.position[1]), [5, 2]);
  assert.deepEqual(m.checkMap(map, kit, new m.WalkGrid(map, kit)).filter((p) => p.where.startsWith("water")), []);
  const { undo, redo } = edit.finish();
  const after = m.stringifyMap(map);
  undo();
  assert.equal(m.stringifyMap(map), before);
  redo();
  assert.equal(m.stringifyMap(map), after);
});

test("a stream that runs on beyond the block keeps its level", () => {
  const map = flat();
  const { water } = m.addWater(map, { level: -0.3 });
  m.paintWater(map, water.id, { x: 0, z: 0, radius: 6 }, { depth: 1 });
  m.liftCells(map, m.brushCells(map, { x: 0, z: 0, radius: 2 }), 0.5);
  assert.equal(map.water[0].level, -0.3);
});

test("raised paths and ramps that meet a block go along with it", async () => {
  const kit = await theKit();
  const map = flat({ player_spawn: [-10, 12] });
  box(map, [-20, -20], [19, -10], 3);
  const { raised: path } = m.addRaised(map, { points: [{ x: -6, z: 4, y: 3 }, { x: -6, z: -9, y: 3 }], width: 3, end: { kind: "join" } });
  const { ramp } = m.addRamp(map, { kind: "stone", from: [6, -4], to: [6, -10], width: 3, high: 3 });
  const problems = () => m.checkMap(map, kit, new m.WalkGrid(map, kit)).filter((p) => /^(raised|ramps):/.test(p.where)).map((p) => p.message);
  assert.deepEqual(problems(), []);
  lift(map, 0, -15, 1);
  assert.deepEqual(map.raised.find((r) => r.id === path.id).points.map((p) => p.y), [3, 4], "the end that joins the block, not the start");
  assert.equal(map.ramps.find((r) => r.id === ramp.id).high, 4);
  assert.deepEqual(problems().filter((t) => /than what it should join/.test(t)), []);
});

test("ground doesn't leave its limits", () => {
  const map = flat();
  box(map, [0, 0], [3, 3], 39);
  const before = map.heights.slice();
  assert.equal(lift(map, 1, 1, 1.5), null);
  assert.deepEqual(map.heights, before);
  assert.equal(at(map, 1, 1), 39);
  assert.ok(lift(map, 1, 1, 1));
});

test("the flat grounds are named in their middle", () => {
  const map = flat();
  box(map, [-10, -10], [-1, -1], 1.5);
  box(map, [4, 4], [5, 5], 3);
  const grounds = m.flatGrounds(map);
  assert.deepEqual(grounds.map((g) => [g.y, g.cells]).sort(), [[0, 48 * 48 - 104], [1.5, 100]].sort());
  const block = grounds.find((g) => g.y === 1.5);
  assert.ok(Math.abs(block.x + 5) <= 1 && Math.abs(block.z + 5) <= 1);
  assert.equal(m.flatGrounds(map, 4).length, 3);
});

test("height changes near water paint the same picture as the whole", async () => {
  const kit = await theKit();
  const map = flat();
  const { water } = m.addWater(map, { level: -0.3 });
  for (let z = -18; z < 18; z += 2) m.paintWater(map, water.id, { x: Math.sin(z / 5) * 4, z, radius: 1.6 }, { depth: 1 });
  const live = await m.openLive(map, { kit, readFile });
  live.everything();
  for (const [a, b, y] of [[[-12, -12], [-3, 3], 1.5], [[2, -4], [10, 6], -1.5], [[-2, -2], [2, 2], 0.5]]) live.apply(box(map, a, b, y));
  live.apply(lift(map, -11, -11, 1));
  // The same with the shade laid later, after several changes, or before another kind of change.
  assert.deepEqual(live.apply(box(map, [-12, 6], [-4, 12], 1), { lazy: true }).pictures, []);
  live.apply(box(map, [-9, 8], [2, 15], 3), { lazy: true });
  live.apply(m.paintGround(map, { x: -4, z: 8, radius: 3 }, "dirt"), { lazy: true });
  assert.ok(live.owes);
  assert.ok(live.settle().length > 0);
  assert.equal(live.owes, false);
  const whole = await m.openLive(map, { kit, readFile });
  whole.everything();
  live.painter.tiles.forEach((tile, i) => assert.equal(Buffer.compare(Buffer.from(tile.data), Buffer.from(whole.painter.tiles[i].data)), 0));
});
