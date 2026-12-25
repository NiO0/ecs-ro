// The ground's meshes: no holes, sound normals, sound rock, and pictures that fit.
import assert from "node:assert/strict";
import test from "node:test";
import * as m from "../lib/map/index.js";
import { randomFrom, wander } from "../lib/map/noise.js";
import { stepHeight } from "../lib/map/raised.js";
import { foldedHeight, rockOut } from "../lib/map/terrain.js";
import { randomEditor, smallMap, theKit } from "./map-kit.mjs";

/** All triangles of a map's ground and rock (without the turf that hangs there, which has gaps by itself), sorted into cells. */
function solids(map, kit) {
  const cells = new Map();
  const triangles = [];
  const parts = m.chunksOf(map).map(({ cx, cz }) => m.buildChunk(map, kit, cx, cz)).flatMap(({ floor, cliff, steps }) => [...floor, ...cliff, ...steps]);
  if (map.edge === "land") parts.push(...m.buildFarLand(map, kit, 6));
  for (const { material, positions, indices } of parts) {
    if (material.endsWith("_cut")) continue;
    for (let i = 0; i < indices.length; i += 3) {
      const t = [0, 1, 2].map((k) => positions.subarray(indices[i + k] * 3, indices[i + k] * 3 + 3));
      const n = triangles.push(t) - 1;
      const [x0, x1] = [Math.min(...t.map((p) => p[0])), Math.max(...t.map((p) => p[0]))];
      const [z0, z1] = [Math.min(...t.map((p) => p[2])), Math.max(...t.map((p) => p[2]))];
      for (let z = Math.floor(z0 - 1e-4); z <= z1 + 1e-4; z++) {
        for (let x = Math.floor(x0 - 1e-4); x <= x1 + 1e-4; x++) {
          const key = `${x},${z}`;
          if (!cells.has(key)) cells.set(key, []);
          cells.get(key).push(n);
        }
      }
    }
  }
  return { cells, triangles };
}

/** How far along a ray it meets a triangle's front, or `null`: the game doesn't draw backs. */
function meets(p, d, [a, b, c]) {
  const [ux, uy, uz] = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const [vx, vy, vz] = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
  const [nx, ny, nz] = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
  const facing = nx * d[0] + ny * d[1] + nz * d[2];
  if (facing > -1e-12) return null;
  const t = (nx * (a[0] - p[0]) + ny * (a[1] - p[1]) + nz * (a[2] - p[2])) / facing;
  const q = [p[0] + d[0] * t, p[1] + d[1] * t, p[2] + d[2] * t];
  const side = (e, f) => (f[1] - e[1]) * (q[2] - e[2]) * nx - (f[2] - e[2]) * (q[1] - e[1]) * nx + (f[2] - e[2]) * (q[0] - e[0]) * ny - (f[0] - e[0]) * (q[2] - e[2]) * ny + (f[0] - e[0]) * (q[1] - e[1]) * nz - (f[1] - e[1]) * (q[0] - e[0]) * nz;
  const long = nx * nx + ny * ny + nz * nz;
  for (const [e, f] of [[a, b], [b, c], [c, a]]) if (side(e, f) < -1e-9 * Math.max(1, long)) return null;
  return t;
}

/** The ground's exact height, as its folded cells, cut cells and steps have it. */
function exact(map, x, z) {
  const [cx, cz] = [Math.floor(x), Math.floor(z)];
  const i = m.cellIndex(map, cx, cz);
  if (i < 0) return -Infinity;
  const surface = m.surfaceOf(map);
  const region = surface.regionAt(x, z);
  if (region?.kind === "stairs") return stepHeight(region, x, z);
  return surface.cuts.has(i) ? surface.heightIn(i, x - cx, z - cz) : foldedHeight(...surface.heights.subarray(i * 4, i * 4 + 4), x - cx, z - cz);
}

test("no hole shows from above, whatever the ground looks like", async () => {
  const kit = await theKit();
  for (const seed of [1, 2, 3]) {
    const map = smallMap(kit, { size: [26, 24], border: 3 });
    m.setSettings(map, { edge: seed === 3 ? "land" : "drop" });
    const edit = randomEditor(map, kit, seed);
    for (let i = 0; i < 70; i++) edit();
    const { cells, triangles } = solids(map, kit);
    const random = randomFrom(seed + 50);
    const a = m.area(map);
    let holes = 0;
    let looked = 0;
    for (let n = 0; n < 4000; n++) {
      // A place on the ground, seen from some side and height.
      const target = [a.x0 + 0.5 + random() * (a.w - 1), 0, a.z0 + 0.5 + random() * (a.d - 1)];
      target[1] = exact(map, target[0], target[2]);
      const [turn, tilt] = [random() * Math.PI * 2, 0.5 + random() * 0.9];
      const d = [Math.cos(turn) * Math.cos(tilt), -Math.sin(tilt), Math.sin(turn) * Math.cos(tilt)];
      const back = 24 / Math.sin(tilt);
      const p = target.map((v, k) => v - d[k] * back);
      const near = new Set();
      for (let s = 0; s <= back + 2; s += 0.2) {
        const [x, z] = [Math.floor(p[0] + d[0] * s), Math.floor(p[2] + d[2] * s)];
        for (const k of cells.get(`${x},${z}`) ?? []) near.add(k);
      }
      let first = Infinity;
      for (const k of near) {
        const t = meets(p, d, triangles[k]);
        if (t !== null && t > 0 && t < first) first = t;
      }
      // Where the look enters the exact ground: flat triangles with upright walls between them.
      let real = 0;
      for (; real < back + 1; real += 0.02) if (p[1] + d[1] * real < exact(map, p[0] + d[0] * real, p[2] + d[2] * real)) break;
      looked++;
      if (first > real + 0.08) holes++;
    }
    assert.equal(holes, 0, `seed ${seed}: ${holes} of ${looked} looks went through`);
  }
});

test("chunks meet: the ground's points along their borders are the same", async () => {
  const kit = await theKit();
  const map = smallMap(kit);
  m.roughen(map, { x: 0, z: 0, radius: 30, shape: "square" }, 0.5);
  // Every grid point has one normal per height, whichever chunk or cell it is drawn by.
  const seen = new Map();
  for (const { cx, cz } of m.chunksOf(map)) {
    for (const { positions, normals } of m.buildChunk(map, kit, cx, cz).floor) {
      for (let i = 0; i < positions.length; i += 3) {
        const key = [positions[i], positions[i + 1].toFixed(3), positions[i + 2]].join();
        const normal = [...normals.subarray(i, i + 3)].map((v) => v.toFixed(3)).join();
        if (seen.has(key)) assert.equal(normal, seen.get(key), `at ${key}`);
        seen.set(key, normal);
      }
    }
  }
  assert.ok(seen.size > 2000);
});

test("hills are shaded softly, terraces stay flat up to their edge", async () => {
  const kit = await theKit();
  const map = m.newMap({ id: "a", size: [16, 16], border: 0 });
  m.setWhere(map, (x) => x + 4, 2);
  m.sculpt(map, { x: 3, z: 0, radius: 3 }, 1);
  const { floor, cliff } = m.buildChunk(map, kit, 0, 0);
  let slopes = 0;
  for (const { positions, normals } of floor) {
    for (let i = 0; i < positions.length; i += 3) {
      assert.ok(Math.abs(Math.hypot(...normals.subarray(i, i + 3)) - 1) < 1e-5);
      if (positions[i] <= -4) assert.ok(normals[i + 1] > 0.9999, "the terrace looks straight up");
      else if (normals[i + 1] < 0.995) slopes++;
    }
  }
  assert.ok(slopes > 10);
  assert.deepEqual(cliff.map((p) => p.material), ["cliff_rock", "fringe_cut", "ground_grass"]);
});

test("each cliff can be made of another rock, and turf hangs only over natural ones", async () => {
  const kit = await theKit();
  for (const { id, material, fringe } of kit.catalog.cliffs) {
    const map = m.newMap({ id: "a", size: [16, 16], border: 0 });
    m.setWhere(map, (x) => x, 2);
    m.paintRock(map, { x: 0, z: 0, radius: 20, shape: "square" }, id);
    const used = m.buildChunk(map, kit, 0, 0).cliff.map((p) => p.material);
    assert.ok(used.includes(material), id);
    assert.equal(used.includes("fringe_cut"), fringe, id);
  }
});

test("the ground's picture: tiles, pixels per cell, and grounds where they're painted", async () => {
  const kit = await theKit();
  const map = m.newMap({ id: "long", size: [140, 20], border: 4 });
  m.paintGround(map, { x: 0, z: 0, radius: 6 }, "cobble");
  const painter = new m.GroundPainter(map, kit);
  const rects = painter.paint();
  assert.deepEqual(painter.tiles.map(({ width, height }) => [width, height]), [[4096, 896], [640, 896]]);
  assert.equal(rects.length, 2);
  // On average, the picture has the colours of the grounds' own.
  const mean = (x, z) => {
    const pixels = painter.rgba({ tile: 0, x: (x + 74) * 32, y: (z + 14) * 32, w: 64, h: 64 });
    const sum = [0, 0, 0];
    for (let i = 0; i < pixels.length; i += 4) for (let k = 0; k < 3; k++) sum[k] += pixels[i + k] / (pixels.length / 4);
    return sum;
  };
  const near = (color, id) => {
    const want = [1, 3, 5].map((i) => parseInt(kit.ground(id).color.slice(i, i + 2), 16));
    return Math.hypot(...want.map((v, k) => v - color[k]));
  };
  assert.ok(near(mean(-1, -1), "cobble") < 25);
  assert.ok(near(mean(-20, -1), "grass") < 25);
  // Every chunk's picture coordinates lie on its own tile.
  for (const { cx, cz } of m.chunksOf(map)) {
    const { floor, tile } = m.buildChunk(map, kit, cx, cz);
    assert.equal(tile, cx < 8 ? 0 : 1);
    for (const { uvs } of floor) assert.ok(uvs.every((v) => v >= -1e-6 && v <= 1 + 1e-6));
  }
});

test("natural rock leans back under a rim of turf, and stays out of the cells people walk in", async () => {
  const kit = await theKit();
  const noise = wander(7);
  for (const tall of [0.7, 1.2, 2, 3, 6]) {
    let foot = 0;
    for (let i = 0; i < 60; i++) {
      const [x, z] = [i * 0.5, i * 0.31];
      for (let y = 0; y <= tall; y += 0.05) {
        const out = rockOut(noise, x, y, z, 0, tall);
        assert.ok(out > 0 && out < (y > 0.3 ? 0.55 : 0.72), `${out} at ${y} of ${tall}`);
        if (tall - y < 0.15) assert.ok(out < 0.08, "under the turf it starts upright");
      }
      foot += rockOut(noise, x, 0, z, 0, tall) / 60;
    }
    // Seen along the edge from above, the lean is all there is to see of the rock.
    assert.ok(foot > (tall < 1 ? 0.2 : 0.4), `the foot of ${tall} reaches ${foot}`);
  }

  // A cliff that faces east: from its edge on the ground goes on over the rock's rim.
  const map = m.newMap({ id: "rim", size: [16, 16], border: 0, seed: 3 });
  m.setWhere(map, (x) => x, 3);
  const parts = m.chunksOf(map).flatMap(({ cx, cz }) => m.buildChunk(map, kit, cx, cz).cliff);
  const reach = (wanted) => {
    let far = 0;
    for (const { material, positions } of parts) {
      if (!wanted(material)) continue;
      for (let i = 0; i < positions.length; i += 3) if (positions[i + 1] > 2.8 && positions[i + 1] < 3.1 && Math.abs(positions[i + 2]) < 6) far = Math.max(far, positions[i]);
    }
    return far;
  };
  const [turf, rock] = [reach((n) => n.startsWith("ground_")), reach((n) => n.includes("rock"))];
  assert.ok(turf > rock && turf > 0.05 && turf < 0.3, `turf ${turf}, rock ${rock}`);
});
