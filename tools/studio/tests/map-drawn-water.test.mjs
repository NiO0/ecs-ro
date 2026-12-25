/** What happens where drawn lines and paths come to water (DRAWN.md, "The rules"). */

import assert from "node:assert/strict";
import test from "node:test";
import * as m from "../lib/map/index.js";
import { linesOf } from "../lib/map/drawnrules.js";
import { depthsOf } from "../lib/map/drawnwater.js";
import { readGlb } from "../lib/glb.js";
import { readFile, theKit } from "./map-kit.mjs";

const kit = await theKit();
const KINDS = Object.keys(m.DRAWN);
const line = (map, kind, points, fields = {}) => m.addDrawn(map, { kind, points, ...fields }).drawn;
const road = (map, points, fields = {}) => m.addRoad(map, { points, ...fields }).road;
const lineOf = (map, id) => linesOf(map, kit).get(id);
const built = (map) => m.builtPieces(map, kit);
/** A map with a stream from west to east. */
function atStream({ size = 48, width = 5, depth = 1.4 } = {}) {
  const map = m.newMap({ id: "t", size: [size, size] });
  m.digStream(map, [[-size, 0], [0, 0.6], [size, 0]], { width, level: -0.35, depth });
  return map;
}
/** What would spoil a map, but for the player's start and the like. */
async function problems(map) {
  const live = await m.openLive(map, { kit, readFile });
  return live.problems().filter((p) => /^(roads|drawn)/.test(p.where)).map((p) => `${p.where}: ${p.message}`);
}
/** Whether somebody can walk from one place to another. */
async function leads(map, from, to) {
  const live = await m.openLive(map, { kit, readFile });
  const [a, b] = [from, to].map((p) => p.map(Math.floor));
  return live.grid.reachable(...a)[live.grid.index(...b)] >= 0;
}

test("a line stops at the shore and goes on at the other side, each end with a post on dry ground", () => {
  for (const kind of KINDS) for (const lean of [0, 6]) {
    const map = atStream();
    const { id } = line(map, kind, [[-lean, -14], [lean, 14]]);
    const l = lineOf(map, id);
    const deep = depthsOf(map);
    assert.deepEqual(l.runs.map((r) => `${r.start.how} ${r.end.how}`), ["free free", "free free"], kind);
    for (const { places } of l.strands()) for (const [x, z] of places) assert.ok(deep(x, z) < 0, `${kind} stands in water at ${x} ${z}`);
    const [north, south] = l.strands().map(({ places }) => places);
    // As near to the water as its end can stand.
    for (const [x, z] of [north.at(-1), south[0]]) assert.ok(Math.abs(z) < 2.5 + 2.2 && Math.abs(x) < 6, `${kind} ends at ${x} ${z}`);
    assert.ok(m.drawnParts(map, kit, id).length >= 2);
  }
});

test("a line that goes round a pond's shore, one that is all in it, and what is too short beside it", async () => {
  const map = m.newMap({ id: "t", size: [48, 48] });
  m.digPond(map, m.disc(0, 0, 6), { level: -0.3 });
  line(map, "fence", [[0, 0], [12, 0], [12, 12], [0, 12]], { closed: true });
  line(map, "fence", [[-3, 0], [3, 0]]);
  line(map, "low_wall", [[-6.8, 0], [4, 0.5]]);
  assert.equal(lineOf(map, "line1").runs.length, 1, "one piece, though it begins in the water");
  assert.equal(lineOf(map, "line2").runs.length, 0);
  assert.equal(lineOf(map, "line3").runs.length, 0, "no wall that is all pillar");
  assert.ok((await problems(map)).some((text) => text.startsWith("drawn:line2: nothing is seen of")));
  // Two fences that end near each other in the water don't meet there.
  line(map, "fence", [[-12, -12], [0.2, -0.2]]);
  line(map, "fence", [[12, -12], [-0.2, -0.2]]);
  for (const id of ["line4", "line5"]) assert.deepEqual(lineOf(map, id).runs.map((r) => [r.start.how, r.end.how, r.end.pose]), [["free", "free", null]]);
});

test("a path over water gets a bridge one can walk over, whatever its angle and width", async () => {
  for (const width of [1, 3, 5, 8]) for (const angle of [0, 13, 30, 45, 58]) {
    const map = atStream();
    const [dx, dz] = m.turn(0, 1, angle);
    const { id } = road(map, [[-dx * 15, -dz * 15], [0, 0], [dx * 15, dz * 15]], { width, ground: angle === 30 ? "cobble" : "dirt" });
    const bridges = built(map);
    const text = `${width} wide at ${angle}`;
    assert.ok(bridges.length, text);
    const family = angle === 30 ? "bridge_stone" : width <= 3 ? "bridge_narrow" : "bridge_wide";
    const deep = depthsOf(map);
    for (const b of bridges) {
      assert.equal(kit.piece(b.piece).family, family, text);
      assert.equal(b.by, `roads ${id}`);
      assert.ok(Math.abs(((b.yaw - angle + 90) % 180) - 90) < 6, `${text}: it lies along the path`);
    }
    // Both ends lie on dry ground over all their width, and no more of it than two cells.
    const [first, last] = [bridges[0], bridges.at(-1)];
    for (const [b, way] of [[first, -1], [last, 1]]) {
      const [w, long] = kit.piece(b.piece).cells;
      for (const side of [-0.45, 0, 0.45]) {
        const [x, z] = m.turn(side * w, (way * long) / 2, b.yaw);
        assert.ok(deep(b.x + x, b.z + z) <= 0, `${text}: its end hangs over the water`);
        assert.ok(Math.abs(m.groundHeight(map, b.x + x, b.z + z) - b.y) < 0.4, `${text}: its end is at the ground`);
      }
    }
    assert.deepEqual(await problems(map), [], text);
    assert.ok(await leads(map, [-dx * 14, -dz * 14], [dx * 14, dz * 14]), text);
  }
});

test("a wide water has a row of bridges, and a path that ends in the water a jetty", async () => {
  const map = m.newMap({ id: "t", size: [64, 48] });
  m.digPond(map, m.disc(0, 0, 13), { level: -0.3 });
  road(map, [[-24, 2], [24, 1]]);
  const row = built(map);
  assert.deepEqual(row.map((b) => b.piece), ["bridge_narrow_10", "bridge_narrow_10", "bridge_narrow_10"]);
  assert.equal(new Set(row.map((b) => b.yaw)).size, 1);
  assert.deepEqual(await problems(map), []);
  const other = m.newMap({ id: "t", size: [64, 48] });
  m.digPond(other, m.disc(0, 0, 13), { level: -0.3 });
  const { id } = road(other, [[-24, 2], [-9, 1]]);
  assert.deepEqual(built(other).map((b) => b.piece), ["jetty"]);
  assert.deepEqual(await problems(other), []);
  // All in the water it leads nowhere.
  m.updateRoad(other, id, { points: [[-6, 2], [6, 1]] });
  assert.equal(built(other).length, 0);
  assert.match((await problems(other))[0], /leads into water here, and no bridge fits/);
});

/** How long a row of bridges is, from end to end. */
const longOf = (row) => {
  const [a, b] = [row[0], row.at(-1)];
  return Math.hypot(a.x - b.x, a.z - b.z) + [a, b].reduce((sum, p) => sum + (kit.piece(p.piece).cells[1] / 2) * p.scale, 0);
};

test("a bridge is as long as the water needs, with a landing on both sides", () => {
  for (const ground of ["dirt", "cobble"]) for (const width of [2, 5]) for (let wide = 3; wide <= 22; wide += 0.5) {
    const map = m.newMap({ id: "t", size: [64, 64] });
    m.digStream(map, [[-64, 0], [64, 0]], { width: wide, level: -0.35, depth: 1.4 });
    road(map, [[0, -26], [0, 26]], { width, ground });
    const row = built(map);
    const deep = depthsOf(map);
    let water = 0;
    for (let z = -20; z < 20; z += 0.05) if (deep(0, z) > 0) water += 0.05;
    const over = longOf(row) - water;
    assert.ok(over > 0.7 && over < 3.2, `${ground} ${width} wide, over ${water.toFixed(1)}: ${over.toFixed(2)} longer`);
    for (const { scale } of row) assert.ok(scale > 0.86 && scale <= 1.12);
  }
});

test("where two wooden bridges meet, the railing has one post: no gap, and nothing flickers", () => {
  const END = 0.3; // so far from its end the kit's bridge has its last post
  for (const width of [2, 5]) for (let wide = 7; wide <= 24; wide += 1) {
    const map = m.newMap({ id: "t", size: [64, 64] });
    m.digStream(map, [[-64, 0], [64, 0]], { width: wide, level: -0.35, depth: 1.4 });
    road(map, [[-4, -26], [5, 26]], { width });
    const row = built(map);
    for (let i = 1; i < row.length; i++) {
      const [a, b] = [row[i - 1], row[i]];
      const reach = [a, b].reduce((sum, p) => sum + (kit.piece(p.piece).cells[1] / 2 - END) * p.scale, 0);
      assert.ok(Math.abs(Math.hypot(a.x - b.x, a.z - b.z) - reach) < 0.02, "their posts stand in the same place");
      assert.ok(Math.abs(a.scale - b.scale) > 0.01 && Math.abs(a.y - b.y) > 0.015, "but no face lies in another");
      assert.ok(Math.abs(a.y - b.y) < 0.03, "and nobody would stumble");
    }
  }
});

test("in deep water the legs of a bridge and the piers of one of stone stand on the bed", async () => {
  for (const [ground, material] of [["dirt", "timber"], ["cobble", "castle_stone"]]) {
    const map = m.newMap({ id: "t", size: [64, 48] });
    m.digStream(map, [[-64, 0], [64, 0]], { width: 12, level: -0.35, depth: 3.5 });
    const { id } = road(map, [[-3, -18], [4, 18]], { ground });
    const live = await m.openLive(map, { kit, readFile });
    const shown = (changes) => changes.cliffs.filter((c) => c.cx === "piles");
    const [piles] = shown(live.everything());
    assert.equal(piles.cz, id);
    const bottoms = [];
    for (const { material: is, positions: p } of piles.parts) {
      assert.equal(is, material);
      for (let i = 0; i < p.length; i += 3) if (p[i + 1] < m.baseHeight(map, p[i], p[i + 2]) - 0.1) bottoms.push([p[i], p[i + 2]]);
    }
    assert.ok(bottoms.length >= 16, "in the bed");
    // They end under the deck, and hold what the kit's model ends with.
    const top = Math.max(...piles.parts.flatMap(({ positions: p }) => Array.from({ length: p.length / 3 }, (_, i) => p[i * 3 + 1])));
    const kitEnds = ground === "dirt" ? -1.85 : -2.6;
    assert.ok(top > kitEnds + 0.2 && top < kitEnds + 0.8, `${top}`);
    // The level has them too, and the page hears of them only when they change.
    const { json } = readGlb((await m.exportMap(map, { readFile, kit })).glb);
    assert.ok(json.nodes.some((n) => n.name?.startsWith(`piles_${id}`)));
    assert.equal(shown(live.apply(m.updateRoad(map, id, { name: "Deep" }))).length, 0);
    const moved = shown(live.apply(m.updateRoad(map, id, { points: [[-1, -18], [4, 18]] })));
    assert.ok(moved.length === 1 && moved[0].parts.length);
    const gone = shown(live.apply(m.removeRoad(map, id)));
    assert.deepEqual(gone.map((c) => [c.cz, c.parts]), [[id, []]]);
  }
  // In shallow water the kit's legs are long enough.
  const map = atStream();
  road(map, [[0, -14], [0, 14]]);
  const live = await m.openLive(map, { kit, readFile });
  assert.ok(!live.everything().cliffs.some((c) => c.cx === "piles"));
});

test("where a bridge stands already, nobody builds another", () => {
  const map = atStream();
  road(map, [[0, -14], [0, 14]]);
  const [{ x, z }] = built(map);
  road(map, [[-8, -14], [0, -6], [0, 6], [8, 14]]);
  assert.deepEqual(built(map).map((b) => b.by), ["roads path1"]);
  m.addPiece(map, { piece: "bridge_wide_8", x, z });
  assert.equal(built(map).length, 0);
});

test("banks of different heights: it goes on to where the lower one is high enough", async () => {
  const map = atStream();
  // The southern bank rises only three cells behind the shore.
  m.setWhere(map, (px, pz) => pz + 2.6, 0.75);
  m.setWhere(map, (px, pz) => 7 - pz, 0.75);
  road(map, [[0, -14], [0, 14]]);
  const [b] = built(map);
  assert.equal(b.y, 0.75);
  assert.ok(await leads(map, [0, -13], [0, 13]));
});

test("a line ends beside a bridge, not on it", () => {
  const map = atStream();
  road(map, [[0, -14], [0, 14]]);
  const [b] = built(map);
  const end = b.z - (kit.piece(b.piece).cells[1] / 2) * b.scale + 0.3;
  line(map, "fence", [[-9, end], [9, end]]);
  const l = lineOf(map, "line1");
  assert.deepEqual(l.runs.map((r) => `${r.start.how} ${r.end.how}`), ["free face", "face free"]);
  const [[, left], [right]] = l.strands().map(({ places }) => [places[0], places.at(-1)]);
  for (const v of [-left[0], right[0]]) assert.ok(v > 1.6 * b.scale && v < 1.8 * b.scale, `beside its railing: ${v}`);
});

test("the page is told of bridges that come, move and go, and the grid and the plants follow", async () => {
  const map = atStream();
  m.growCover(map);
  const live = await m.openLive(map, { kit, readFile });
  assert.deepEqual(live.everything().built, []);
  const { road: path, dirty } = m.addRoad(map, { points: [[0, -14], [0, 14]] });
  const come = live.apply(dirty);
  assert.equal(come.built.length, 1);
  const same = () => {
    const fresh = new m.WalkGrid(map, kit);
    assert.deepEqual([live.grid.why, live.grid.heights], [fresh.why, fresh.heights]);
  };
  same();
  assert.ok(live.grid.isFree(0, 0));
  assert.equal(live.apply(m.updateRoad(map, path.id, { name: "To the mill" })).built, null, "nothing about it changed");
  assert.equal(live.apply(m.updateRoad(map, path.id, { points: [[6, -14], [7, 14]] })).built.length, 1);
  same();
  assert.ok(!live.grid.isFree(0, 0));
  // More water, then none.
  const [water] = map.water;
  live.apply(m.updateWater(map, water.id, { level: -0.9 }));
  same();
  const gone = live.apply(m.removeWater(map, water.id));
  assert.deepEqual(gone.built, []);
  same();
});

test("a path isn't painted where water stands over it", () => {
  const map = atStream();
  road(map, [[0, -14], [0, 14]], { width: 5 });
  assert.equal(m.groundAt(map, 0, -8), "dirt");
  assert.notEqual(m.groundAt(map, 0, 0), "dirt");
  m.removeWater(map, map.water[0].id);
  assert.equal(m.groundAt(map, 0, 0), "dirt");
});

test("the level has the bridges, at their places, and the game walks over them as the editor says", async () => {
  const map = atStream();
  road(map, [[0, -14], [3, 14]]);
  road(map, [[-14, -14], [-6, 12]], { width: 5, ground: "paving" });
  const [b] = built(map);
  const { glb, problems: found } = await m.exportMap(map, { readFile, kit });
  const { json } = readGlb(glb);
  const nodes = json.nodes.filter((n) => n.name?.startsWith(b.piece) || n.name?.startsWith(`floor_${b.piece}`));
  assert.ok(nodes.length >= 2);
  assert.deepEqual(found.filter((p) => p.where.startsWith("roads")), []);
  const [grid, baked] = [new m.WalkGrid(map, kit), m.bakeGlb(readGlb(glb), map.grid)];
  for (let i = 0; i < grid.why.length; i++) {
    assert.equal(Boolean(baked.blocked[i]), grid.why[i] !== m.WHY.free);
    for (let k = 0; k < 4; k++) assert.ok(Math.abs(baked.heights[i * 4 + k] - grid.heights[i * 4 + k]) < 0.002);
  }
});

test("while an end is pulled slowly over the water, bridges come and go only once each", () => {
  const map = atStream({ size: 64 });
  const { id } = road(map, [[-4, -16], [0, -6], [3, -2]]);
  let last = "";
  let changes = 0;
  for (let i = 0; i <= 220; i++) {
    m.updateRoad(map, id, { points: [[-4, -16], [0, -6], [3, -2 - 3 + i * 0.1]] });
    const now = built(map).map((b) => b.piece).join();
    if (now !== last) changes++;
    last = now;
  }
  // None, a jetty, the bridge.
  assert.ok(changes <= 3, `${changes} times`);
  // And sideways, along the stream.
  const seen = [];
  for (let i = 0; i < 160; i++) {
    m.updateRoad(map, id, { points: [[-16 + i * 0.2, -14], [-14 + i * 0.2, 0], [-17 + i * 0.2, 14]] });
    const [{ x, yaw }] = built(map);
    if (seen.length) assert.ok(Math.abs(x - seen.at(-1).x) < 0.6 && Math.abs(((yaw - seen.at(-1).yaw + 540) % 360) - 180) < 6, `it jumps at ${i}: ${seen.at(-1).x} ${seen.at(-1).yaw}, ${x} ${yaw}`);
    seen.push({ x, yaw });
  }
});

test("the same map gives the same bridges, however it came to be", () => {
  const map = atStream();
  const { id } = road(map, [[-9, -14], [2, 14]]);
  line(map, "fence", [[-12, -5], [12, -4]]);
  for (let i = 0; i < 12; i++) {
    m.updateRoad(map, id, { points: [[-9 + i, -14], [2, 14]], width: 1 + (i % 5) });
    built(map);
  }
  const again = m.parseMap(m.stringifyMap(map));
  assert.deepEqual(built(again), built(map));
  assert.deepEqual(lineOf(again, "line1").runs, lineOf(map, "line1").runs);
});
