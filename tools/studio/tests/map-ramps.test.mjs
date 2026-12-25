/** The look of ramps: where they meet a cliff, their sides, and how their paint ends. */
import assert from "node:assert/strict";
import test from "node:test";
import * as m from "../lib/map/index.js";
import { buildCliffs, chunksOf, foldedHeight } from "../lib/map/terrain.js";
import { theKit } from "./map-kit.mjs";

/** High ground north of z = 0, with ramps as the page's tool places them: their top just behind the edge. */
function hill(ramps, { high = 2, size = [40, 32] } = {}) {
  const map = m.newMap({ id: "hill", size, border: 4 });
  m.setWhere(map, (x, z) => z, high);
  for (const ramp of ramps) m.addRamp(map, { ground: "dirt", width: 3, ...ramp });
  return map;
}
const earth = (x, long = 6, more = {}) => ({ kind: "earth", from: [x, long - 0.5], to: [x, -0.5], ...more });
const rock = (x, long = 6, more = {}) => ({ ...earth(x, long, more), kind: "rock" });

/** How far the ground drops at each grid point along the edge of the hill, from x0 to x1. */
function drops(map, x0, x1) {
  const { heights: h, index } = m.surfaceOf(map);
  const at = index.bind(m.surfaceOf(map));
  return Array.from({ length: x1 - x0 + 1 }, (_, n) => Math.max(0, h[at(x0 + n, -1) * 4 + 2] - h[at(x0 + n, 0) * 4]));
}

/** The meshes of all cliffs of a map, by material: `{material, positions, indices}`. */
const cliffs = (map, kit) => chunksOf(map).flatMap(({ cx, cz }) => buildCliffs(map, kit, cx, cz).parts);

function groundUnder(map, x, z) {
  const s = m.surfaceOf(map);
  const [cx, cz] = [Math.floor(x), Math.floor(z)];
  const i = s.index(cx, cz) * 4;
  return foldedHeight(...s.heights.subarray(i, i + 4), x - cx, z - cz);
}

test("the feet of banks and rock beside a ramp stand on the ground", async () => {
  const kit = await theKit();
  for (const map of [hill([earth(-5.8, 2.1, { width: 4 }), earth(6.3, 2.4)]), hill([earth(-5.5), earth(6.5)]), hill([earth(0.5, 4)], { high: 4 })]) {
    let hang = 0;
    for (const { material, positions: p, indices } of cliffs(map, kit)) {
      if (material === "fringe_cut") continue;
      const key = (i) => [0, 1, 2].map((k) => Math.round(p[i * 3 + k] * 500)).join();
      const sides = new Map();
      for (let t = 0; t < indices.length; t += 3) {
        for (let e = 0; e < 3; e++) {
          const [a, b, c] = [indices[t + e], indices[t + ((e + 1) % 3)], indices[t + ((e + 2) % 3)]];
          const name = [key(a), key(b)].sort().join("|");
          sides.set(name, sides.has(name) ? null : [a, b, c]);
        }
      }
      for (const side of sides.values()) {
        if (!side) continue;
        const [a, b, c] = side;
        // A lower rim: the face lies above it.
        if (p[c * 3 + 1] < Math.max(p[a * 3 + 1], p[b * 3 + 1]) + 0.02) continue;
        const [x, y, z] = [0, 1, 2].map((k) => (p[a * 3 + k] + p[b * 3 + k]) / 2);
        const over = y - groundUnder(map, x, z);
        // Not the upright seams between two pieces, whose rows needn't be the same; and higher up it is the sod that rolls over the rock.
        const flat = Math.abs(p[a * 3 + 1] - p[b * 3 + 1]) < Math.hypot(p[a * 3] - p[b * 3], p[a * 3 + 2] - p[b * 3 + 2]) * 1.5;
        if (flat && over > 0.08 && over < 0.4) hang++;
      }
    }
    assert.ok(hang === 0, `${hang} feet hang in the air`);
  }
});

test("a cliff beside a ramp ends at once: no small step is left", () => {
  for (const [x, long, width] of [[0.5, 6, 3], [0, 6, 3], [0.2, 2.1, 4], [0.35, 3, 2.5]]) {
    const list = drops(hill([earth(x, long, { width })]), -8, 8);
    assert.ok(list.every((d) => d < 0.02 || d >= m.CLIFF), `${x}: ${list.map((d) => d.toFixed(2)).join(" ")}`);
    assert.ok(list[0] === 2 && list.at(-1) === 2 && list[8] < 0.02);
  }
});

test("ramps close together leave a slope between them, those further apart a piece of cliff", () => {
  const between = (gap, more) => drops(hill([earth(-gap / 2), earth(gap / 2)], more), -Math.floor(gap / 2), Math.floor(gap / 2));
  assert.ok(between(5).every((d) => d < 0.02), "a scrap of rock in the grass");
  assert.ok(between(8).some((d) => d === 2), "no cliff left");
  // What people built stays: only what ramps cut off is tidied.
  const block = hill([]);
  m.setCells(block, { x: 5, z: 8, radius: 0.5, shape: "square" }, 1.5);
  const before = block.heights.slice();
  m.addRamp(block, { ...earth(-5.5), width: 3, ground: "dirt" });
  const at = m.cellIndex(block, 5, 8) * 4;
  assert.deepEqual([...m.surfaceOf(block).heights.subarray(at, at + 4)], [...before.subarray(at, at + 4)]);
  assert.deepEqual(block.heights, before, "the map's own ground changed");
});

test("the sides of a rock ramp are rock all the way down, up to the dirt", async () => {
  const kit = await theKit();
  const map = hill([rock(0.5)]);
  const parts = cliffs(map, kit);
  const [x0, x1] = [-1, 2]; // the cells it covers
  /** Where a material's points stand out beside the ramp, for a cell along it. */
  const outside = (material, z) => parts.filter((p) => p.material === material).flatMap(({ positions: p }) => {
    const found = [];
    for (let i = 0; i < p.length; i += 3) if (p[i + 2] >= z && p[i + 2] <= z + 1 && (Math.abs(p[i] - x0) < 0.8 || Math.abs(p[i] - x1) < 0.8) && (p[i] < x0 - 0.1 || p[i] > x1 + 0.1)) found.push(p[i]);
    return found;
  });
  for (const z of [0, 1, 2, 3]) {
    assert.ok(outside("cliff_rock", z).length > 8, `no rock beside the ramp at ${z}`);
    assert.equal(outside(kit.ground("dirt").material, z).length, 0, `dirt hangs out of the side at ${z}`);
  }
  // No strip of grass between the dirt and the rock.
  const { paint, grounds, area: a } = m.surfaceOf(map);
  for (let z = 0; z < 5; z++) for (const x of [x0 + 0.1, x1 - 0.1]) assert.equal(grounds[paint[Math.floor((z + 0.5 - a.z0) * 4) * a.w * 4 + Math.floor((x - a.x0) * 4)]], "dirt");
});

test("turf hangs over the edge until the rock ends", async () => {
  const kit = await theKit();
  const map = hill([earth(0.5)]);
  const list = drops(map, -10, 12);
  const hang = cliffs(map, kit).filter((p) => p.material === "fringe_cut");
  list.slice(1).forEach((drop, n) => {
    if (Math.max(drop, list[n]) < m.CLIFF) return;
    const x = -10 + n;
    assert.ok(hang.some(({ positions: p }) => p.some((v, i) => i % 3 === 0 && v >= x + 0.1 && v <= x + 0.9 && Math.abs(p[i + 2]) < 0.8)), `bare rock at ${x}`);
  });
});

test("the paint of a ramp runs out into the grass, and stops at a road", () => {
  /** Painted samples in each row beyond the lower end. */
  const rows = (map) => {
    const { paint, grounds, area: a } = m.surfaceOf(map);
    return Array.from({ length: 14 }, (_, n) => {
      const j = (5.5 - a.z0) * 4 + n;
      let count = 0;
      for (let i = 0; i < a.w * 4; i++) if (grounds[paint[j * a.w * 4 + i]] === "dirt") count++;
      return count;
    });
  };
  for (const kind of [earth, rock]) {
    const list = rows(hill([kind(0.5)]));
    assert.ok(list[0] >= 8, `narrow right at the end: ${list}`);
    assert.ok(list[1] >= list[4] && list[4] < list[0] && list.at(-1) === 0, `a straight end: ${list}`);
    assert.ok(list.filter((n) => n > 0 && n < list[0] * 0.8).length >= 2, `a straight end: ${list}`);
  }
  const road = hill([earth(0.5)]);
  m.paintWhere(road, "cobble", (x, z) => (z > 5.5 ? -1 : 1));
  assert.deepEqual(rows(road), new Array(14).fill(0), "dirt lies on the road");
});

test("a painted ramp has stones beside it that stand on the ground, and none in the way", async () => {
  const kit = await theKit();
  const map = hill([earth(0.5, 8)]);
  const stones = cliffs(map, kit).filter((p) => p.material === kit.cliff("boulder_rock").material);
  const points = stones.flatMap(({ positions: p }) => Array.from({ length: p.length / 3 }, (_, i) => p.slice(i * 3, i * 3 + 3)));
  assert.ok(points.length > 28 * 4, "no stones");
  for (const [x, y, z] of points) {
    assert.ok(Math.abs(x - 0.5) > 0.9, `a stone lies in the way at ${x}, ${z}`);
    assert.ok(y - groundUnder(map, x, z) < 0.45, `a stone hangs at ${x}, ${y}, ${z}`);
  }
  assert.equal(cliffs(hill([earth(0.5, 8, { ground: null })]), kit).filter((p) => p.material === kit.cliff("boulder_rock").material).length, 0);
});
