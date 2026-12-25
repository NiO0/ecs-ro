// Raised paths, built edges and ramps: what they cover, that they can be walked, and that the ground below stays as it was.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import * as m from "../lib/map/index.js";
import { assertValid } from "./glb-check.mjs";
import { fixture } from "./helpers.mjs";
import { readFile, theKit } from "./map-kit.mjs";

const layers = (map) => createHash("sha1").update(map.heights).update(map.paint).update(map.rock).update(map.walk).digest("hex");
const flat = (more = {}) => m.newMap({ id: "a", size: [48, 48], border: 4, ...more });
const gridOf = async (map) => new m.WalkGrid(map, await theKit());
const stepsTo = (grid, map, x, z) => grid.reachable(...map.player_spawn)[grid.index(x, z)];

/** A castle path: stairs up, a bend at 45 degrees, a platform with a branch, and on to a plateau. */
function castle() {
  const map = flat({ player_spawn: [-10, 20] });
  m.setWhere(map, (x, z) => z + 14, 3);
  const { raised: path } = m.addRaised(map, { points: [{ x: -10, z: 12, y: 3 }, { x: -10, z: 4, y: 3 }, { x: -4, z: -2, y: 3, pad: [7, 7] }, { x: -4, z: -14, y: 3 }], width: 3, end: { kind: "join" } });
  const { raised: branch } = m.addRaised(map, { points: [[-4, -2], [8, -2]], level: 3, width: 3, rail: "parapet", start: { kind: "join" }, end: { kind: "ramp" } });
  return { map, path, branch };
}

test("a path is laid over the ground, and leaves it as it was", () => {
  const map = flat();
  m.sculpt(map, { x: 0, z: 0, radius: 6 }, 1.3);
  const [before, text] = [layers(map), m.stringifyMap(map)];
  assert.ok(!text.includes("raised"), "a map without paths doesn't mention them");
  const { raised } = m.addRaised(map, { points: [[-6, 0], [6, 0]], height: 1 });
  assert.equal(raised.points[0].y, m.round(m.baseHeight(map, -5.5, 0.5) + 1), "the height is over the ground at its start");
  assert.equal(m.round(m.groundHeight(map, 0.5, 0.5)), raised.points[0].y);
  assert.equal(m.groundAt(map, 0.5, 0.5), "paving");
  assert.deepEqual(m.raisedAt(map, 0.5, 0.5), { list: "raised", id: raised.id });
  m.updateRaised(map, raised.id, { width: 5, points: [[-6, 3, 2], [6, 3, 2]], rail: "kerb" });
  assert.equal(m.groundHeight(map, 0.5, 5.4), 2);
  const again = m.parseMap(m.stringifyMap(map));
  assert.deepEqual(again.raised, map.raised);
  m.removeRaised(map, raised.id);
  assert.equal(layers(map), before);
  assert.equal(m.stringifyMap(map), text);
});

test("a castle path: up its stairs, around the bend, over the platform and onto the plateau", async () => {
  const kit = await theKit();
  const { map, path, branch } = castle();
  const grid = await gridOf(map);
  for (const [name, x, z] of [["the first step", -10, 18], ["the top of the stairs", -10, 12], ["the bend", -10, 4], ["the slant", -7, 1], ["the platform", -6, -4], ["the branch", 8, -2], ["the plateau", -4, -18]]) {
    assert.ok(stepsTo(grid, map, x, z) >= 0, name);
  }
  // Only by its ends: beside the path it is 3 down.
  assert.ok(!grid.passable(-9, 6, 1, 0));
  assert.deepEqual(m.checkMap(map, kit, grid), []);
  const { start, climbs } = m.raisedInfo(map, path.id);
  assert.deepEqual([start.long, start.steep, climbs.length], [6, 0.5, 0]);
  assert.ok(m.raisedInfo(map, branch.id).end.steep <= 0.34 + 1e-6);

  // The game reads the very same from the file.
  const { glb } = await m.exportMap(map, { readFile, kit });
  const baked = m.bakeGlb(assertValid(glb, "castle"), map.grid);
  for (let i = 0; i < grid.why.length; i++) {
    assert.equal(Boolean(baked.blocked[i]), grid.why[i] !== m.WHY.free, `cell ${i}`);
    for (let k = 0; k < 4; k++) assert.ok(Math.abs(baked.heights[i * 4 + k] - grid.heights[i * 4 + k]) < 0.002);
  }
});

test("where paths cross or widen there is no edge; at 45 degrees the wall is straight", () => {
  const { map } = castle();
  const surface = m.surfaceOf(map);
  const inside = (e) => {
    const [x, z] = [(e.ax + e.bx) / 2, (e.az + e.bz) / 2];
    return x > -7 && x < 0 && z > -5 && z < 1 && surface.thingAt(x + 0.1, z + 0.1) && surface.thingAt(x - 0.1, z - 0.1);
  };
  assert.deepEqual(surface.edges.filter(inside), []);
  const slanted = surface.edges.filter((e) => Math.abs(e.out[0] * e.out[1]) > 0.1);
  assert.ok(slanted.length >= 4);
  // On either side of the slanted run all of them lie on one line.
  for (const way of [1, -1]) assert.equal(new Set(slanted.filter((e) => e.out[0] * way > 0).map((e) => e.ax + e.az)).size, 1);
});

test("heights that change on the way are stairs or a ramp, and the ends follow the ground", async () => {
  const map = flat({ player_spawn: [-20, 0] });
  const { raised } = m.addRaised(map, { points: [{ x: -10, z: 0, y: 1 }, { x: 4, z: 0, y: 3 }], width: 2 });
  let grid = await gridOf(map);
  assert.ok(stepsTo(grid, map, 3, 0) > 0);
  assert.equal(m.raisedInfo(map, raised.id).climbs[0].steep, 0.5);
  m.updateRaised(map, raised.id, { climb: "ramp" });
  const [climb] = m.raisedInfo(map, raised.id).climbs;
  assert.ok(climb.long > 13 && climb.steep < 0.16, "a ramp takes the room there is");
  // Digging at the foot makes the stairs longer.
  const { long } = m.raisedInfo(map, raised.id).start;
  m.setCells(map, { x: -15, z: 0, radius: 6, shape: "square" }, -1);
  assert.equal(m.raisedInfo(map, raised.id).start.long, long + 2);
  grid = await gridOf(map);
  assert.ok(grid.height(-14, 0) < 0);
});

test("a parapet keeps people on a low path, a kerb doesn't", async () => {
  for (const [rail, stops] of [["none", false], ["kerb", false], ["parapet", true], ["battlements", true]]) {
    const map = flat();
    m.addRaised(map, { points: [[-6, 0], [6, 0]], height: 0.5, width: 3, rail });
    const grid = await gridOf(map);
    assert.equal(!grid.passable(0, 1, 0, 1), stops, rail);
    assert.ok(grid.passable(0, 0, 0, 1), `${rail}: on the path itself nothing is in the way`);
  }
});

test("built cliffs: walls with coping, straight where they run down a staircase of cells", async () => {
  const kit = await theKit();
  const map = flat();
  m.setWhere(map, (x, z) => x + z, 2);
  const { heights } = m.surfaceOf(map);
  assert.equal(heights, map.heights, "natural rock changes nothing");
  m.paintRock(map, { x: 0, z: 0, radius: 60, shape: "square" }, "castle_stone", { rail: "parapet" });
  const surface = m.surfaceOf(map);
  const wall = surface.edges.filter((e) => Math.abs(e.ax) < 15 && Math.abs(e.az) < 15);
  assert.ok(wall.length > 15 && wall.every((e) => e.out[0] > 0.7 && e.out[1] > 0.7 && e.rock === "castle_stone" && e.rail === "parapet"));
  const parts = m.chunksOf(map).flatMap(({ cx, cz }) => m.buildChunk(map, kit, cx, cz).cliff.map((p) => p.material));
  assert.ok(parts.includes("trim_stone") && parts.includes("castle_stone"));
  assert.equal(m.parseMap(m.stringifyMap(map)).cliffs[1], "castle_stone:parapet");
});

test("ramps: earth banks blend in, rock keeps its sides, stone is built", async () => {
  const kit = await theKit();
  for (const kind of m.RAMP_KINDS) {
    const map = flat({ player_spawn: [0, 12] });
    m.setWhere(map, (x, z) => z, 3);
    const before = layers(map);
    const { ramp } = m.addRamp(map, { kind, from: [0.5, 8], to: [0.5, -1], width: 3, ground: "dirt" });
    const grid = await gridOf(map);
    assert.deepEqual(m.checkMap(map, kit, grid), [], kind);
    assert.ok(stepsTo(grid, map, 0, -10) > 0, `${kind}: up on the plateau`);
    assert.ok(m.rampInfo(map, ramp.id).steep < 0.6);
    const beside = m.surfaceOf(map).edges.length;
    assert.equal(beside > 0, kind === "stone");
    if (kind === "earth") {
      // From its middle to the side the ground falls no steeper than a bank.
      for (let x = 2; x < 6; x++) assert.ok(Math.abs(m.groundHeight(map, x, 4.5) - m.groundHeight(map, x + 1, 4.5)) < 1);
      assert.equal(m.groundAt(map, 0.5, 4.5), "dirt");
    }
    m.updateRamp(map, ramp.id, { from: [4.5, 9] });
    m.removeRamp(map, ramp.id);
    assert.equal(layers(map), before);
  }
  // Its foot and top ease in and out.
  const map = flat();
  m.addRamp(map, { kind: "earth", from: [0, 8], to: [0, 0], low: 0, high: 3 });
  const rise = (z) => m.groundHeight(map, 0.01, z) - m.groundHeight(map, 0.01, z + 1);
  assert.ok(rise(7) < rise(4) && rise(0) < rise(4));
});

test("what is wrong with a path is said", async () => {
  const kit = await theKit();
  const said = async (change) => {
    const map = flat({ player_spawn: [-20, 0] });
    change(map);
    return m.checkMap(map, kit, await gridOf(map)).map((p) => p.message).join("\n");
  };
  const path = (more) => ({ points: [[-6, 0], [6, 0]], level: 2, name: "The path", ...more });
  assert.equal(await said((map) => m.addRaised(map, path())), "");
  assert.match(await said((map) => m.addRaised(map, path({ end: { kind: "join" } }))), /the end of The path is 2\.00 higher than what it should join/);
  assert.match(await said((map) => m.addRaised(map, path({ end: { kind: "stairs", length: 1 } }))), /the end of The path is too steep/);
  assert.match(await said((map) => m.addRaised(map, path({ points: [[-6, 0, 1], [-4, 0, 5], [6, 0, 5]] }))), /The path (has no room to climb|is too steep)/);
  assert.match(await said((map) => m.addRaised(map, path({ start: { kind: "wall" }, end: { kind: "wall" } }))), /can't get onto The path/);
  assert.match(await said((map) => m.addRaised(map, path({ points: [[-6, 0], [21, 0]] }))), /leads off the map/);
  for (const [z, message] of [[4, /stands in the way of The path/], [0, /stands only half on The path/]]) {
    assert.match(await said((map) => {
      m.addPiece(map, { piece: "inn", x: 0, z });
      m.addRaised(map, path());
    }), message);
  }
});

test("moving, widening and removing a path is one step back each", async () => {
  const { map, path } = castle();
  const live = await m.openLive(map, { kit: await theKit(), readFile });
  live.everything();
  const text = m.stringifyMap(map);
  const record = m.beginEdit(map);
  for (let i = 0; i < 4; i++) live.apply(m.updateRaised(map, path.id, { points: path.points.map((p, k) => (k ? p : { ...p, x: -10 - i })) }));
  live.apply(m.removeRaised(map, path.id));
  const step = record.finish();
  assert.ok(step.dirty.raised && !step.dirty.settings);
  live.apply(step.undo());
  assert.equal(m.stringifyMap(map), text);
  assert.equal(m.groundHeight(map, -9.5, 8.5), 3);
  live.apply(step.redo());
  assert.equal(m.groundHeight(map, -9.5, 8.5), 0);
});

test("a map from before there were paths opens, saves and is walked on as ever", async () => {
  const text = fixture("new_map.map.json");
  const map = m.parseMap(text);
  assert.equal(m.stringifyMap(map), text);
  assert.ok(m.surfaceOf(map).plain && m.surfaceOf(map).heights === map.heights);
  const grid = await gridOf(map);
  assert.ok(grid.why.every((w) => w === m.WHY.free) && grid.heights.every((h) => h === 0));
});

test("a file with a broken path or ramp says which", () => {
  const map = flat();
  m.addRaised(map, { points: [[-6, 0], [6, 0]] });
  m.addRamp(map, { from: [0, 10], to: [0, 4], high: 2 });
  const bad = (change, words) => {
    const json = JSON.parse(m.stringifyMap(map));
    change(json);
    assert.throws(() => m.parseMap(JSON.stringify(json)), (e) => e instanceof m.MapError && words.test(e.message));
  };
  bad((j) => (j.raised = {}), /raised should be a list/);
  bad((j) => delete j.raised[0].points, /raised path .*needs an id and points/);
  bad((j) => (j.raised[0].points[1] = { x: 3 }), /raised path/);
  bad((j) => delete j.ramps[0].to, /ramp .*needs an id, and from and to/);
});

test("a ramp made for good eases in and out, and stays easy to walk", () => {
  const map = flat();
  m.setWhere(map, (x, z) => z, 3);
  m.ramp(map, { from: [0.5, 8], to: [0.5, 0], width: 3 });
  const rise = (z) => m.baseHeight(map, 0.5, z - 0.99) - m.baseHeight(map, 0.5, z);
  const steps = [8, 7, 6, 5, 4, 3, 2, 1].map((z) => rise(z - 0.005));
  assert.ok(steps[0] < 0.25 && steps[7] < 0.25, "level at its ends");
  assert.ok(Math.max(...steps) <= map.max_step, `${Math.max(...steps)} in its middle`);
  assert.ok(Math.abs(steps.reduce((a, b) => a + b) - 3) < 0.1);
});

test("dragging a point of a path is shown in time", async () => {
  const { map, path } = castle();
  const live = await m.openLive(map, { kit: await theKit(), readFile });
  live.everything();
  const times = [];
  for (let i = 0; i < 40; i++) {
    const start = performance.now();
    live.apply(m.updateRaised(map, path.id, { points: path.points.map((p, k) => (k === 1 ? { ...p, x: -10 - (i % 6) } : p)) }));
    times.push(performance.now() - start);
  }
  const ms = times.sort((a, b) => a - b)[20];
  // About 20 ms on the machine this was made on.
  assert.ok(ms < 75, `${ms.toFixed(1)} ms`);
});

test("a path joins another one wherever it begins on it, on its border too", async () => {
  const kit = await theKit();
  const base = () => {
    const map = m.newMap({ id: "field", size: [40, 32], border: 4 });
    return [map, m.addRaised(map, { points: [[-10.5, 0.5], [10.5, 0.5]], height: 1.5, width: 3 }).raised];
  };
  // From its middle to one cell beside it.
  for (const z of [0.5, 1.2, 1.99, 2.01, 2.5, 3.2, -0.9, -1.5, -2.2]) {
    for (const to of [[4.5, z < 0.5 ? -9.5 : 9.5], [12.5, z < 0.5 ? -9.5 : 9.5]]) {
      const [map, first] = base();
      const place = m.joinAt(map, 4.5, z, 3);
      assert.deepEqual(place, { x: 4.5, z: 0.5, y: 1.5, on: { list: "raised", id: first.id } }, `begins at ${z}`);
      const { raised } = m.addRaised(map, { points: [[place.x, place.z, place.y], [...to, place.y]], width: 3, start: { kind: "join" } });
      const grid = new m.WalkGrid(map, kit);
      assert.deepEqual(m.checkMap(map, kit, grid).filter((p) => p.where.startsWith("raised")), []);
      // One can walk from one onto the other, and the new one has no stairs beside the first.
      assert.ok(grid.leads([0, 0], [4, z < 0.5 ? -4 : 4], 8));
      assert.equal(m.surfaceOf(map).regions.filter((r) => r.kind === "stairs" && m.surfaceOf(map).things[r.owner].id === raised.id).length, 1);
      assert.deepEqual(m.joinAt(map, 4.5, z, 3, raised.id), place);
    }
  }
  const [map] = base();
  assert.equal(m.joinAt(map, 4.5, 3.7, 3), null, "beside it, without touching it");
  assert.equal(m.joinAt(map, 4.5, 3.7, 6)?.z, 0.5, "a wide one reaches it");
  // On its stairs: at the top of them, where it's level.
  assert.deepEqual([m.joinAt(map, 13, 0.5, 3).x, m.joinAt(map, 13, 0.5, 3).y], [10.5, 1.5]);
});
