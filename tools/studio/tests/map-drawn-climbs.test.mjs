/** Drawn paths that lead up a cliff: the stairs and ramps they make by themselves (`drawnclimbs.js`). */

import assert from "node:assert/strict";
import test from "node:test";
import { readGlb } from "../lib/glb.js";
import { linesOf } from "../lib/map/drawnrules.js";
import * as m from "../lib/map/index.js";
import { readFile, theKit } from "./map-kit.mjs";

const kit = await theKit();
const { climbsOf } = m;

/** Level ground with a cliff along z = 0: what lies north of it is higher. */
const atCliff = (high = 2) => {
  const map = m.newMap({ id: "t", size: [56, 56] });
  map.player_spawn = [0, 20];
  m.setWhere(map, (x, z) => z, high);
  return map;
};
const box = (x0, z0, x1, z1) => (x, z) => Math.max(x0 - x, x - x1, z0 - z, z - z1);
const road = (map, points, more = {}) => m.addRoad(map, { points, width: 3, ...more }).road;
const only = (map) => {
  const list = climbsOf(map);
  assert.equal(list.length, 1);
  return list[0];
};
const problems = (map) => m.checkMap(map, kit, new m.WalkGrid(map, kit)).filter((p) => /^(drawn|roads|ramps|raised):/.test(p.where)).map((p) => p.message);
const longOf = ({ from, to }) => Math.hypot(to[0] - from[0], to[1] - from[1]);
/** Whether somebody gets on foot from one cell to another. */
const walks = (map, from, to) => new m.WalkGrid(map, kit).leads(from, to, 60);
await kit.needFloors(m.newMap({ id: "t" }));
await kit.need(["stairs_2"]);

test("a dirt path up a cliff makes an earth ramp, and the map itself stays as it is", () => {
  const map = atCliff();
  assert.equal(walks(map, [0, 9], [0, -9]), false);
  const [heights, paint] = [map.heights.slice(), map.paint.slice()];
  road(map, [[0, 12], [0, -12]]);
  const ramp = only(map);
  assert.deepEqual([ramp.kind, ramp.ground, ramp.width, ramp.by], ["earth", "dirt", 3, "path1"]);
  // From the path in front of the edge, at an easy slope, to a little behind it.
  assert.ok(Math.abs(ramp.to[1] + 0.5) < 0.05 && Math.abs(longOf(ramp) - 5.6) < 0.1, `${ramp.from} to ${ramp.to}`);
  assert.ok(walks(map, [0, 9], [0, -9]));
  assert.deepEqual(problems(map), []);
  assert.deepEqual([map.heights, map.paint, map.ramps], [heights, paint, []]);
  // The other way round it's the same ramp.
  const other = atCliff();
  road(other, [[0, -12], [0, 12]]);
  assert.deepEqual(only(other), ramp);
  // Without the path the ground is as before.
  m.removeRoad(map, "path1");
  assert.equal(climbsOf(map).length, 0);
  assert.deepEqual(m.surfaceOf(map).heights, map.heights);
  assert.equal(walks(map, [0, 9], [0, -9]), false);
});

test("a paved one makes stone stairs, along the grid or at 45 degrees; at other angles it's a paved ramp", () => {
  for (const ground of ["cobble", "paving"]) {
    const map = atCliff();
    road(map, [[0.3, 12], [0.3, -12]], { ground });
    const stairs = only(map);
    assert.deepEqual([stairs.kind, stairs.climb, stairs.paving, stairs.low, stairs.high], ["stone", "stairs", ground, 0, 2]);
    assert.ok(stairs.width > 3 && stairs.to[1] === 0, "wider than the path, and up to the edge");
    assert.ok(walks(map, [0, 9], [0, -9]));
    assert.deepEqual(problems(map), []);
    // Who points at them points at the path.
    assert.deepEqual(m.raisedAt(map, stairs.from[0], stairs.from[1] - 1.5), { list: "roads", id: "path1" });
  }
  const slanted = atCliff();
  road(slanted, [[-9, 9], [9, -9]], { ground: "cobble", width: 2 });
  const { kind, from, to } = only(slanted);
  assert.deepEqual([kind, to[0] - from[0]], ["stone", from[1] - to[1]]);
  assert.deepEqual(problems(slanted), []);
  const askew = atCliff();
  road(askew, [[-6, 12], [6, -12]], { ground: "cobble" });
  assert.deepEqual([only(askew).kind, only(askew).ground], ["earth", "cobble"]);
  assert.deepEqual(problems(askew), []);
});

test("the path leads to its stairs, and lines beside it make way where it really is", () => {
  const map = atCliff();
  road(map, [[0.4, 14], [0.4, -14]], { ground: "cobble", width: 2 });
  const line = m.addDrawn(map, { kind: "fence", points: [[-12, -0.6], [12, -0.6]] }).drawn.id;
  const [opening] = m.openingsOf(map, kit, line);
  const stairs = only(map);
  assert.ok(Math.abs(opening.x - stairs.to[0]) < 0.06, `a gate at ${opening.x}, stairs at ${stairs.to[0]}`);
  // Far from them it's where it was drawn.
  const far = m.addDrawn(map, { kind: "fence", points: [[-12, 11], [12, 11]] }).drawn.id;
  assert.ok(Math.abs(m.openingsOf(map, kit, far)[0].x - 0.4) < 0.01);
});

test("a line over the steps stops at both sides of the stairs; over a ramp, before and behind the stairs it has a gate", () => {
  const byHand = (map) => m.addRamp(map, { kind: "stone", climb: "stairs", from: [0, 6], to: [0, 0], width: 4 });
  const byPath = (map) => road(map, [[0, 14], [0, -14]], { ground: "cobble" });
  for (const make of [byPath, byHand]) for (const [kind, { thick }] of Object.entries(m.DRAWN)) for (const lean of [0, 1.5]) {
    const map = atCliff(3);
    make(map);
    const [stairs] = [...m.climbsOf(map), ...map.ramps];
    const { id } = m.addDrawn(map, { kind, points: [[-9, 3 - lean], [9, 3 + lean]] }).drawn;
    assert.deepEqual(m.openingsOf(map, kit, id), [], `${kind}: no gate on the steps`);
    const strands = linesOf(map, kit).get(id).strands().map(({ places }) => places);
    assert.equal(strands.length, 2);
    for (const [x] of [strands[0].at(-1), strands[1][0]]) {
      const gap = Math.abs(x - stairs.to[0]) - stairs.width / 2;
      // A hedge a little earlier, since its leaves reach farther than it does.
      const most = kind.startsWith("hedge") ? 0.36 : 0.2;
      assert.ok(gap < most && gap > most - 0.35 - Math.abs(lean) * thick * 0.2, `${kind} ends ${gap} before the stairs`);
    }
    // Its foot is on the ground beside the stairs, not on their steps.
    const tall = Math.max(...m.drawnParts(map, kit, id).flat().flatMap((p) => Array.from({ length: p.positions.length / 3 }, (_, i) => p.positions[i * 3 + 1])));
    const usual = atCliff(3);
    const alone = m.addDrawn(usual, { kind, points: [[-9, 3 - lean], [-4, 3 - lean / 2]] }).drawn.id;
    const other = Math.max(...m.drawnParts(usual, kit, alone).flat().flatMap((p) => Array.from({ length: p.positions.length / 3 }, (_, i) => p.positions[i * 3 + 1])));
    assert.ok(tall < other + 0.35, `${kind} is ${tall} high beside the stairs, ${other} elsewhere`);
    assert.ok(walks(map, [0, 9], [0, -9]));
  }
  for (const [ground, z] of [["dirt", 3], ["cobble", 9], ["cobble", -0.6]]) {
    const map = atCliff(3);
    road(map, [[0, 14], [0, -14]], { ground });
    const { id } = m.addDrawn(map, { kind: "fence", points: [[-9, z], [9, z]] }).drawn;
    assert.deepEqual(m.openingsOf(map, kit, id).map((o) => o.as), ["gate"], `${ground} at ${z}`);
  }
});

test("no leaves of a hedge hang over the steps", () => {
  for (const kind of Object.keys(m.DRAWN).filter((k) => k.startsWith("hedge"))) for (const z of [1.2, 3, 4.6]) {
    const map = atCliff(3);
    road(map, [[0, 14], [0, -14]], { ground: "cobble" });
    const { to: [x], width } = only(map);
    const { id } = m.addDrawn(map, { kind, points: [[-9, z], [9, z]] }).drawn;
    // What lies higher than the steps under it, and farther in than their kerb. A corner or two of the leaves' pictures may, since those are clear.
    const over = m.drawnParts(map, kit, id).flat().flatMap(({ positions: p }) => Array.from({ length: p.length / 3 }, (_, i) => [...p.slice(i * 3, i * 3 + 3)])).filter(([px, y, pz]) => Math.abs(px - x) < width / 2 - 0.4 && y > m.groundHeight(map, px, pz) + 0.05);
    assert.ok(over.length < 4, `${kind} at ${z}: ${over.length} corners over the steps`);
  }
});

test("a line stops at the stairs of a raised path as well, and across their foot it has a gate", () => {
  const open = (map, kind, points) => {
    const { id } = m.addDrawn(map, { kind, points }).drawn;
    return { gates: m.openingsOf(map, kit, id).map((o) => o.as), ends: linesOf(map, kit).get(id).strands().map(({ places }) => [places[0], places.at(-1)]) };
  };
  for (const kind of ["fence", "castle_wall_low", "hedge"]) {
    const make = () => {
      const map = m.newMap({ id: "t", size: [56, 56] });
      return [map, m.addRaised(map, { points: [[0.5, 0.5], [0.5, -12.5]], level: 2, width: 3 }).raised];
    };
    const [map, raised] = make();
    const { long, z } = m.surfaceOf(map).infos.get(raised.id).feet.start;
    assert.ok(long > 2, "it has stairs down to the south");
    const beside = open(map, kind, [[-8, z - long / 2], [9, z - long / 2]]);
    assert.deepEqual(beside.gates, [], `${kind}: no gate on the steps`);
    assert.equal(beside.ends.length, 2);
    for (const [x] of [beside.ends[0][1], beside.ends[1][0]]) assert.ok(Math.abs(x - 0.5) > 1.35 && Math.abs(x - 0.5) < 1.9, `${kind} ends at ${x}`);
    const [other] = make();
    assert.equal(open(other, kind, [[-8, z + 0.9], [9, z + 0.9]]).gates.length, 1, `${kind}: one can walk up to the steps`);
  }
});

test("the kerb of the stairs ends with their lowest post", () => {
  for (const points of [[[0.5, 14], [0.5, -14]], [[-9, 9], [9, -9]]]) {
    const map = atCliff(3);
    road(map, points, { ground: "cobble", width: 2 });
    const { from, to } = only(map);
    const long = Math.hypot(to[0] - from[0], to[1] - from[1]);
    const live = new m.LiveMap(map, kit);
    const trim = live.everything().cliffs.flatMap((c) => c.parts).filter((p) => p.material === "trim_stone");
    const lowest = Math.min(...trim.flatMap((p) => Array.from({ length: p.positions.length / 3 }, (_, i) => ((p.positions[i * 3] - from[0]) * (to[0] - from[0]) + (p.positions[i * 3 + 2] - from[1]) * (to[1] - from[1])) / long)));
    assert.ok(trim.length && lowest > -0.2, `it begins ${-lowest} before the first step`);
  }
});

test("little room", () => {
  // It begins right at the cliff: then it goes into the hill, but no farther out than it was drawn.
  for (const ground of ["dirt", "cobble"]) {
    const map = atCliff();
    road(map, [[0, 1], [0, -14]], { ground });
    const ramp = only(map);
    assert.ok(ramp.from[1] <= 1.01 && ramp.to[1] < -2, `${ground}: ${ramp.from} to ${ramp.to}`);
    assert.ok(walks(map, [0, 2], [0, -9]));
    assert.deepEqual(problems(map), []);
  }
  // Too short on both sides: rather none, and it's said.
  const map = atCliff(4);
  road(map, [[0, 1.5], [0, -1.5]]);
  assert.equal(climbsOf(map).length, 0);
  assert.match(problems(map).join(), /^the path has no room for a ramp here: the ground rises by 4\. Let it begin farther from the edge$/);
});

test("several steps: a ditch, a ridge, terraces", () => {
  for (const ground of ["dirt", "cobble"]) {
    const ditch = m.newMap({ id: "t", size: [56, 56] });
    m.setWhere(ditch, box(-20, -4, 20, 4), -1.5);
    road(ditch, [[0, 14], [0, -14]], { ground });
    const down = climbsOf(ditch);
    assert.equal(down.length, 2);
    assert.ok(Math.min(...down.map((r) => Math.max(r.from[1], r.to[1]))) <= Math.max(...down.map((r) => Math.min(r.from[1], r.to[1]))), "they don't lie on each other");
    assert.ok(walks(ditch, [0, 9], [0, -9]));
    const ridge = m.newMap({ id: "t", size: [56, 56] });
    m.setWhere(ridge, box(-20, -2, 20, 2), 2);
    road(ridge, [[0, 14], [0, -14]], { ground });
    assert.equal(climbsOf(ridge).length, 2);
    assert.ok(walks(ridge, [0, 9], [0, -9]));
    const terraces = atCliff(1);
    m.setWhere(terraces, (x, z) => z + 2, 2);
    road(terraces, [[0, 14], [0, -14]], { ground });
    assert.ok(only(terraces) && walks(terraces, [0, 9], [0, -9]), "one for both");
    for (const map of [ditch, ridge, terraces]) assert.deepEqual(problems(map), []);
  }
  const far = atCliff(1);
  m.setWhere(far, (x, z) => z + 9, 2);
  road(far, [[0, 14], [0, -20]]);
  assert.equal(climbsOf(far).length, 2);
});

test("none where something else leads over the step", () => {
  // A ramp that somebody made there, stairs that are a piece, a raised path.
  const own = atCliff();
  m.addRamp(own, { kind: "earth", from: [0, 6], to: [0, -0.5], width: 4, ground: "dirt" });
  road(own, [[0, 12], [0, -12]]);
  assert.equal(climbsOf(own).length, 0);
  const piece = atCliff();
  m.addPiece(piece, { piece: "stairs_2", x: 0, z: 1.5, yaw: 0 });
  road(piece, [[0, 12], [0, -12]], { ground: "cobble", width: 2 });
  assert.equal(climbsOf(piece).length, 0);
  const raised = atCliff();
  m.addRaised(raised, { points: [[0.5, 4.5], [0.5, -4.5]], level: 2, width: 3 });
  road(raised, [[0.5, 14], [0.5, -14]]);
  assert.equal(climbsOf(raised).length, 0);
  // One that lies across the path stops people, but stairs onto it nobody asked for.
  const across = atCliff();
  m.addRaised(across, { points: [[-9.5, 8.5], [9.5, 8.5]], level: 1.5, width: 3 });
  road(across, [[0, 16], [0, -12]]);
  assert.ok(only(across).from[1] < 7 && only(across).to[1] < 0);
  assert.deepEqual(problems(across), ["a raised path lies across the path here"]);
  // Two paths up the same way share the first one's.
  const two = atCliff();
  road(two, [[0, 12], [0, -12]]);
  road(two, [[1, 14], [0.5, 0], [-1, -12]]);
  assert.deepEqual(climbsOf(two).map((r) => r.by), ["path1"]);
});

test("a bridge over a gorge needs none, and behind a stream they begin behind its bridge", () => {
  const gorge = atCliff(2.5);
  m.setWhere(gorge, (x, z) => 6 - z, 2.5);
  m.digStream(gorge, [[-28, 3], [28, 3]], { width: 3, level: -0.35, depth: 1.4 });
  road(gorge, [[0, 16], [0, -12]]);
  assert.ok(m.builtPieces(gorge, kit).length > 0);
  assert.equal(climbsOf(gorge).length, 0);
  assert.deepEqual(problems(gorge), []);
  const stream = atCliff();
  m.digStream(stream, [[-28, 9], [28, 9]], { width: 3, level: -0.35, depth: 1.4 });
  road(stream, [[0, 20], [0, -12]]);
  const [bridge] = m.builtPieces(stream, kit);
  const half = kit.piece(bridge.piece).cells[1] / 2;
  assert.ok(only(stream).from[1] <= bridge.z - half + 0.3, `${only(stream).from} and a bridge to ${bridge.z - half}`);
  assert.ok(walks(stream, [0, 18], [0, -9]));
});

test("a path along the edge of a cliff makes none", () => {
  const map = atCliff();
  road(map, [[-20, 0.3], [20, -0.3]]);
  assert.equal(climbsOf(map).length, 0);
  const round = m.newMap({ id: "t", size: [56, 56] });
  m.setWhere(round, (x, z) => Math.hypot(x, z) - 9, 2);
  road(round, [[9, 0], [0, 9], [-9, 0], [0, -9]], { closed: true, width: 2 });
  assert.equal(climbsOf(round).length, 0);
});

test("one that goes round has its ramps wherever it begins", () => {
  const points = [[10, 0], [10, -10], [-10, -10], [-10, 0], [-10, 10], [10, 10]];
  const lists = [0, 1, 3, 5].map((k) => {
    const map = atCliff();
    m.setWhere(map, (x, z) => z + 0.02, 2);
    road(map, [...points.slice(k), ...points.slice(0, k)], { closed: true });
    assert.deepEqual(problems(map), []);
    return climbsOf(map).map(({ from, to }) => [...from, ...to].map((v) => Math.round(v * 10) / 10 + 0)).sort((a, b) => a[0] - b[0]);
  });
  assert.equal(lists[0].length, 2);
  for (const list of lists) list.forEach((one, i) => one.forEach((v, j) => assert.ok(Math.abs(v - lists[0][i][j]) < 0.35, `${list} and ${lists[0]}`)));
});

test("nothing jumps to and fro while the path is pulled slowly", () => {
  const map = atCliff();
  const { id } = road(map, [[0, 12], [0, -12]]);
  let last = only(map);
  let moves = 0;
  for (let i = 1; i <= 150; i++) {
    m.updateRoad(map, id, { points: [[i * 0.05, 12], [0, -12]] });
    const now = only(map);
    // By a quarter of a cell each way, and in between it stays the same one: else all the ground around it would be built anew every time.
    for (const k of ["from", "to"]) for (const j of [0, 1]) assert.ok(Math.abs(now[k][j] - last[k][j]) <= 0.25, `${last[k]} to ${now[k]} at ${i}`);
    assert.ok(now.from[0] >= last.from[0], `back from ${last.from} to ${now.from} at ${i}`);
    if (now !== last) moves++;
    last = now;
  }
  assert.ok(moves > 5 && moves < 40, `it moved ${moves} times`);
  // Stairs step from cell to cell, one way only, and become a ramp once.
  m.updateRoad(map, id, { points: [[0, 12], [0, -12]], ground: "cobble" });
  const seen = [];
  for (let i = 0; i <= 200; i++) {
    m.updateRoad(map, id, { points: [[i * 0.05, 12], [0, -12]] });
    const { kind, from, to } = only(map);
    const sign = kind === "stone" ? `${from} ${to}` : kind;
    if (seen.at(-1) !== sign) seen.push(sign);
  }
  assert.equal(new Set(seen).size, seen.length, seen.join(" | "));
  assert.equal(seen.at(-1), "earth");
});

test("what stands beside a path stands on the ground that it makes, and the page is told", async () => {
  const map = atCliff();
  const line = m.addDrawn(map, { kind: "fence", points: [[2.4, 10], [2.4, 0.4]] }).drawn.id;
  const live = await m.openLive(map, { kit, readFile });
  live.everything();
  const { road: made, dirty } = m.addRoad(map, { points: [[0, 12], [0, -12]], width: 3 });
  const out = live.apply(dirty);
  assert.ok(out.floors.length && out.cliffs.length && out.rest && out.walk);
  assert.deepEqual(out.drawn.map((d) => d.id), [line], "the fence beside it stands on its bank now");
  const fresh = new m.LiveMap(map, kit).everything();
  const same = (list, all) => list.every(({ cx, cz, parts }) => JSON.stringify(parts.map((p) => [...p.positions])) === JSON.stringify(all.find((c) => c.cx === cx && c.cz === cz).parts.map((p) => [...p.positions])));
  assert.ok(same(out.floors, fresh.floors) && same(out.cliffs, fresh.cliffs));
  assert.deepEqual(live.grid.heights, new m.WalkGrid(map, kit).heights);
  // Taken away, all is as before; undone, it's there again.
  const [before, edit] = [live.grid.heights.slice(), m.beginEdit(map)];
  const gone = live.apply(m.removeRoad(map, made.id));
  assert.ok(gone.floors.length && gone.cliffs.length);
  assert.deepEqual(live.grid.heights, new m.WalkGrid(map, kit).heights);
  const back = live.apply(edit.finish().undo());
  assert.ok(back.floors.length && back.cliffs.length);
  assert.deepEqual(back.drawn.map((d) => d.id), [line]);
  assert.deepEqual(live.grid.heights, before);
});

test("only what a ramp changes is built anew: far cliffs, ponds and waterfalls aren't, and nothing is while it stays", async () => {
  const map = atCliff();
  // A cliff, a pond and a waterfall far from the path.
  m.setWhere(map, (x, z) => Math.hypot(x + 20, z - 18) - 4, 2);
  const pond = m.digPond(map, m.disc(18, 14, 4));
  assert.ok(pond && map.water.length === 1);
  m.addFall(map, { x: 20, z: 0, yaw: 0, width: 2 });
  const live = await m.openLive(map, { kit, readFile });
  live.everything();
  const { id } = road(map, [[0, 12], [0, -12]]);
  live.apply({ x0: -3, z0: -14, x1: 3, z1: 14, paint: true });
  const pull = (points) => {
    const was = only(map);
    const out = live.apply(m.updateRoad(map, id, { points }), { lazy: true });
    return { out, same: only(map) === was };
  };
  let [stayed, moved] = [0, 0];
  for (let i = 1; i <= 30; i++) {
    const { out, same } = pull([[i * 0.04, 12], [0, -12]]);
    same ? stayed++ : moved++;
    assert.equal(out.water, null, "the water is far off");
    assert.equal(out.falls, null);
    for (const { cx, cz } of out.cliffs) {
      const [x, z] = [(cx + 0.5) * 16, (cz + 0.5) * 16].map((v) => v - 28);
      assert.ok(Math.abs(x) <= 16 && Math.abs(z) <= 24, `rock at ${x} ${z}`);
    }
    if (same) assert.equal(out.rest, false, "no ground moved");
  }
  assert.ok(stayed > 10 && moved > 1, `${stayed} and ${moved}`);
});

test("the level has them, and the game walks up as the editor says", async () => {
  const map = atCliff();
  road(map, [[-8, 14], [-7, -12]]);
  road(map, [[8, 14], [8, -12]], { ground: "paving" });
  const text = m.stringifyMap(map);
  const { glb, problems: found } = await m.exportMap(map, { readFile, kit });
  assert.deepEqual(found.filter((p) => /^(roads|ramps)/.test(p.where)), []);
  assert.equal(m.stringifyMap(map), text);
  assert.ok(!text.includes("step1"), "the map doesn't keep them");
  const [grid, baked] = [new m.WalkGrid(map, kit), m.bakeGlb(readGlb(glb), map.grid)];
  for (let i = 0; i < grid.why.length; i++) {
    assert.equal(Boolean(baked.blocked[i]), grid.why[i] !== m.WHY.free);
    for (let k = 0; k < 4; k++) assert.ok(Math.abs(baked.heights[i * 4 + k] - grid.heights[i * 4 + k]) < 0.002);
  }
});
