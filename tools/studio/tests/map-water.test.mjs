/** Water at the edge of cliffs, down slopes and in hollows: it never hangs in the air. */
import assert from "node:assert/strict";
import test from "node:test";
import * as m from "../lib/map/index.js";
import { theKit } from "./map-kit.mjs";

/** High ground north of z = 0. */
function hill(high = 2) {
  const map = m.newMap({ id: "hill", size: [40, 36], border: 4 });
  m.setWhere(map, (x, z) => z, high);
  return map;
}
/** Every cell as `{x, z, i, wet, low}`: its water and its lowest corner. */
function cells(map) {
  const { x0, z0, w } = m.area(map);
  return Array.from(map.wet, (wet, i) => ({ x: x0 + (i % w), z: z0 + Math.floor(i / w), i, water: wet ? map.water[wet - 1] : null, low: Math.min(...map.heights.subarray(i * 4, i * 4 + 4)) }));
}
/** Places where water ends in the air: beside it lies ground that is much lower than its surface, and nothing between holds it. */
function hanging(map) {
  const out = [];
  for (const { x, z, water } of cells(map)) {
    if (!water) continue;
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      for (const t of [0.1, 0.5, 0.9]) {
        const at = (far) => [dx ? x + 0.5 + dx * far : x + t, dz ? z + 0.5 + dz * far : z + t];
        const other = m.waterAt(map, ...at(0.51));
        if (other && other.level > water.level - 0.1) continue;
        if (m.groundHeight(map, ...at(0.49)) < water.level && m.groundHeight(map, ...at(0.51)) < water.level - 0.3) out.push(`${x},${z}`);
      }
    }
  }
  return out;
}
const south = (map, i, w = m.area(map).w) => m.area(map).z0 + Math.floor(i / w) >= 0;
/** The ground south of the edge, and the water on it. */
const below = (map) => cells(map).filter(({ i }) => south(map, i)).map(({ i, water }) => [water?.id ?? null, ...map.heights.subarray(i * 4, i * 4 + 4)]);

test("a stream that is led to the edge of a cliff stops there, whether its line ends before, on or behind the edge", () => {
  for (const end of [-1.4, -0.6, 0, 0.4, 1]) {
    for (const [from, x] of [[[2, -14], 0], [[-6, -10], 3]]) {
      const map = hill();
      const was = below(map);
      const { water } = m.digStream(map, [from, [x + 1, -6], [x, end]], { width: 3.2 });
      assert.equal(water.level, 1.7, `ends at ${end}`);
      assert.deepEqual(hanging(map), []);
      assert.deepEqual(below(map), was, "the ground below was dug");
      // It comes to the edge in its full width, with a low bank before it that holds it.
      const last = cells(map).filter((c) => c.z === -1 && c.water && c.low < 1.65);
      assert.ok(last.length >= 3, `ends at ${end}: ${last.length} cells wide`);
      for (const { x: cx } of last) {
        const bank = m.groundHeight(map, cx + 0.5, -0.001);
        assert.ok(bank > 1.76 && bank < 2.03, `a bank of ${bank}`);
      }
      // And there a waterfall finds it, with and without water at its foot.
      for (const pond of [false, true]) {
        if (pond) m.digPond(map, m.disc(x, 3.4, 3), { level: m.shoreLevel(map, x, 3.4, 3) });
        const place = m.fallPlace(map, x, 0);
        assert.deepEqual([place.z, place.yaw, place.above, Boolean(place.below)], [0, 0, water.id, pond]);
        const { fall } = m.addFall(map, { x: place.x, z: place.z, yaw: place.yaw, width: 3 });
        assert.deepEqual(m.checkFalls(map).map((f) => f.message), pond ? [] : ["this waterfall ends on dry ground: dig a pond at its foot"]);
        // Its sheet covers the bank it runs over.
        for (const one of m.fallCourses(map)[0].falling) {
          for (let step = one.start; step < one.edge + 1; step += 0.1) {
            const ground = m.groundHeight(map, fall.x + one.s, Math.min(-1e-4, fall.z + step * 0.1));
            assert.ok(one.y(step) > ground - 1e-3, `the bank shows ${(ground - one.y(step)).toFixed(3)} through the water`);
          }
        }
        m.removeFall(map, fall.id);
      }
    }
  }
});

test("a pond on a hill stays there when it's dug at the edge, and when the brush goes over it", () => {
  for (const banks of ["soft", "cliff"]) {
    const map = hill();
    const was = below(map);
    const level = m.shoreLevel(map, 0, -2, 3);
    assert.equal(level, 1.7);
    const { water } = m.digPond(map, m.disc(0, -2, 3), { level, banks });
    assert.deepEqual([hanging(map), below(map)], [[], was]);
    m.strokeWater(map, water.id, [0, -2], [8, 3], 2.5, { banks });
    m.strokeWater(map, water.id, [8, 3], [8, 12], 2.5, { banks });
    assert.deepEqual([hanging(map), below(map)], [[], was]);
    assert.ok(cells(map).some((c) => c.water && c.x > 4), "it isn't bigger");
    // Again where it's dug already changes nothing.
    const [h, wet] = [map.heights.slice(), map.wet.slice()];
    m.paintWater(map, water.id, { x: 0, z: -2, radius: 3 }, { banks });
    assert.deepEqual([map.heights, map.wet], [h, wet]);
  }
  // At the foot of the hill it counts what's down there.
  assert.equal(m.shoreLevel(hill(), 0, 2, 3), -0.3);
});

test("water doesn't run down a slope at one height", () => {
  const map = m.newMap({ id: "slope", size: [40, 24], border: 4 });
  const { x0, w } = m.area(map);
  map.heights = map.heights.map((_, i) => -0.15 * Math.max(0, x0 + (Math.floor(i / 4) % w) + (i & 1)));
  const { water } = m.digPond(map, m.disc(-4, 0, 3), { level: -0.3 });
  m.strokeWater(map, water.id, [-4, 0], [12, 0], 2.5);
  assert.deepEqual(hanging(map), []);
  assert.ok(cells(map).some((c) => c.water && c.x > 0));
  assert.ok(!cells(map).some((c) => c.water && c.x > 3));
});

test("a hollow can be filled, and a dry bed filled again", () => {
  const map = m.newMap({ id: "pit", size: [40, 32], border: 4 });
  m.setCells(map, { x: 0, z: 0, radius: 4, shape: "square" }, -2);
  const { water } = m.digPond(map, m.disc(-8, 0, 3), { level: -0.3 });
  m.strokeWater(map, water.id, [-8, 0], [4, 0], 3);
  assert.equal(m.waterAt(map, 2.5, 0.5)?.id, water.id);
  const wet = map.wet.slice();
  m.eraseWater(map, { x: -8, z: 0, radius: 3 });
  assert.notDeepEqual(map.wet, wet);
  m.strokeWater(map, water.id, [-8, 0], [-7, 0], 3);
  assert.equal(m.waterAt(map, -8, 0.5)?.id, water.id);
});

test("a hollow that water is dug through fills up, and beside others a bank stays", () => {
  const field = (size) => {
    const map = m.newMap({ id: "hollow", size: [44, 32], border: 4 });
    m.setWhere(map, m.rect(0, -size, size, 0), -1);
    return map;
  };
  const inside = (map, size) => cells(map).filter((c) => c.water && c.x >= 0 && c.x < size && c.z >= -size && c.z < 0).length;
  // Through a small one: all of it.
  let map = field(6);
  m.digStream(map, [[-10, -3], [3, -3]], { width: 3, level: -0.3 });
  assert.deepEqual([inside(map, 6), hanging(map)], [36, []]);
  // Past it: none of it. Through a large one, or into one with a pond in it: nor there.
  for (const [size, line, pond] of [[6, [[-10, 2], [16, 2]]], [12, [[-10, -3], [5, -3]]], [12, [[-10, 2], [16, 2]], 2]]) {
    map = field(size);
    if (pond) m.digPond(map, m.disc(6, -6, pond), { level: -1.3 });
    const before = inside(map, size);
    m.digStream(map, line, { width: 3, level: -0.3 });
    assert.deepEqual([inside(map, size), hanging(map)], [before, []], `${size} ${line.join(" ")}`);
  }
  // Into a pond that lies a little lower it still runs.
  map = m.newMap({ id: "low", size: [40, 32], border: 4 });
  const { water } = m.digPond(map, m.disc(6, 0, 4), { level: -0.6 });
  const own = cells(map).filter((c) => c.water).length;
  m.digStream(map, [[-10, 0], [4, 0]], { width: 3, level: -0.3 });
  assert.ok(map.wet.filter((n) => n && map.water[n - 1].id === water.id).length < own);
});

test("where the caller says where a stream ends, it ends there", () => {
  const map = hill(3);
  m.digStream(map, [[0, -14], [0, 0]], { width: 3, level: 2.7, depth: 0.8, where: (x, z) => z < -3 });
  assert.equal(Math.max(...cells(map).filter((c) => c.water).map((c) => c.z)), -4);
  assert.ok(m.groundHeight(map, 0.5, -3.01) < 2.5, "a bank was left at the end");
});

test("water that meets other water lies flush with it", () => {
  // An island: a beach that goes down into the sea.
  const island = () => {
    const map = m.newMap({ id: "island", size: [48, 40], border: 4 });
    m.digPond(map, (x, z) => 11 - Math.hypot(x, z), { level: -0.45, depth: 1.6, name: "The sea" });
    return map;
  };
  /** Steps in the water: where two bodies lie side by side at different levels. */
  const steps = (map) => {
    const { w } = m.area(map);
    return [...map.wet].filter((n, i) => n && [i + 1, i + w].some((k) => map.wet[k] && Math.abs(map.water[map.wet[k] - 1].level - map.water[n - 1].level) > 0.01)).length;
  };
  let map = island();
  const { water } = m.digStream(map, [[0, 0], [6, 4], [16, 4]], { width: 3 });
  assert.equal(water.level, -0.45);
  assert.deepEqual([steps(map), hanging(map)], [0, []]);
  assert.ok(m.waterAt(map, 3, 2.5) === water, "and it's there on the land");
  // Out of a pond that lies deeper than usual, into another one.
  map = m.newMap({ id: "two", size: [48, 32], border: 4 });
  m.digPond(map, m.disc(-10, 0, 4), { level: -0.6 });
  m.digPond(map, m.disc(12, 0, 4), { level: -0.3 });
  assert.equal(m.digStream(map, [[-10, 0], [4, 1]], { width: 3 }).water.level, -0.6);
  // A pond that runs into another one, and one beside it.
  assert.equal(m.shoreLevel(map, -5, 2, 3), -0.6);
  assert.equal(m.shoreLevel(map, -10, 9, 3), -0.3);
  assert.equal(m.shoreLevel(map, 12, 0, 2), -0.3, "in it: like it");
  // Up a cliff to a pond: the stream is one of the low ground, and what lies up there doesn't lift it.
  map = hill();
  m.digPond(map, m.disc(0, -8, 3), { level: 1.7 });
  assert.equal(m.digStream(map, [[0, 12], [0, 3], [0, -6]], { width: 3 }).water.level, -0.3);
});

test("where two waters of different height touch, the higher one runs down to the lower without a gap", () => {
  const make = (second) => {
    const map = m.newMap({ id: "rapid", size: [40, 32], border: 4 });
    m.digPond(map, m.rect(-8, -4, 0, 4), { level: -0.3, banks: "cliff" });
    m.digPond(map, m.rect(0, -4, 8, 4), { level: second, banks: "cliff" });
    return [0, 1].map((n) => m.waterSurface(map, n).positions);
  };
  const heights = (positions, x) => [...new Set([...positions].filter((_, i) => i % 3 === 1 && Math.abs(positions[i - 1] - x) < 1e-6).map((y) => Math.round(y * 100) / 100))];
  const [high, low] = make(-0.6);
  assert.deepEqual([heights(high, 0), heights(low, 0)], [[-0.6], [-0.6]]);
  assert.deepEqual([heights(high, -1), heights(low, 1)], [[-0.3], [-0.6]], "one cell further they are level");
  // Far apart they are two waters, with a fall between them.
  const [above, under] = make(-1.5);
  assert.deepEqual([heights(above, 0), heights(under, 0)], [[-0.3], [-1.5]]);
});

test("water on a hill doesn't stand over a ramp, and where it does, that is said", async () => {
  const kit = await theKit();
  const make = () => {
    const map = hill();
    map.player_spawn = [10, 10];
    return [map, () => m.addRamp(map, { kind: "earth", from: [0, 2], to: [0, -4], width: 3, ground: "dirt" }).ramp];
  };
  // The ramp first: the pond keeps off it, and can still be walked past.
  const [map, addRamp] = make();
  addRamp();
  const { water } = m.digPond(map, m.disc(4, -4, 3.5), { level: 1.7 });
  assert.ok(m.waterAt(map, 4.5, -3.5));
  const { ground } = m.surfaceOf(map);
  for (const { x, z, i, water: own } of cells(map)) {
    if (own) assert.ok(Math.min(...ground.subarray(i * 4, i * 4 + 4)) > -1.5 && (Math.abs(x + 0.5) > 1.5 || z < -3), `water over the ramp at ${x}, ${z}`);
  }
  assert.deepEqual(m.checkMap(map, kit, new m.WalkGrid(map, kit)).filter((p) => p.where.startsWith("ramps")), []);
  // The pond first, and a ramp through the middle of it.
  const [other, through] = make();
  m.digPond(other, m.disc(0, -4, 3.5), { level: 1.7, name: "Mill pond" });
  through();
  const [said, ...more] = m.checkMap(other, kit, new m.WalkGrid(other, kit)).filter((p) => p.where.startsWith("ramps")).map((p) => p.message);
  assert.match(said, /^nobody can walk up the ramp: Mill pond lies over it/);
  assert.deepEqual(more, []);
  assert.equal(water.level, 1.7);
});

/** The painted grounds without their shade: one number per pixel, and where a pixel lies. */
function picture(map, kit) {
  const painter = new m.GroundPainter(map, kit);
  painter.paint();
  const [tile] = painter.tiles;
  const sand = kit.catalog.grounds.findIndex((g) => g.id === "sand");
  const { x0, z0 } = m.area(map);
  return { painter, sandAt: (px, pz) => tile.kinds[pz * tile.width + px] === sand, width: tile.width, height: tile.height, place: (px, pz) => [x0 + (px + 0.5) / 32, z0 + (pz + 0.5) / 32] };
}

test("shores follow the waterline: no corners of cells, no spikes, whatever the height of the bank", async () => {
  const kit = await theKit();
  for (const [under, seed] of [[0.1, 1], [0.3, 2], [0.3, 3], [0.6, 4]]) {
    const map = m.newMap({ id: "shore", size: [16, 16], border: 2, seed });
    m.digPond(map, m.disc(0.3, -0.2, 3.5), { level: -under });
    const { sandAt, width, height, place } = picture(map, kit);
    // The strip of sand outside the water, in every direction: how wide it is.
    const wide = [];
    for (let n = 0; n < 180; n++) {
      const [dx, dz] = [Math.cos((n * Math.PI) / 90), Math.sin((n * Math.PI) / 90)];
      let [line, sand] = [0, 0];
      for (let r = 1.5; r < 6.5; r += 1 / 32) {
        const [x, z] = [0.3 + dx * r, -0.2 + dz * r];
        if (m.groundHeight(map, x, z) < -under) line = r;
        const { x0, z0 } = m.area(map);
        if (sandAt(Math.floor((x - x0) * 32), Math.floor((z - z0) * 32))) sand = r;
      }
      wide.push(sand - line);
    }
    const mean = wide.reduce((s, v) => s + v, 0) / wide.length;
    assert.ok(mean > 0.2 && mean < 0.5, `${mean.toFixed(2)} wide on average, ${under} under the ground`);
    assert.ok(Math.min(...wide) > 0 && Math.max(...wide) < 0.95, `from ${Math.min(...wide).toFixed(2)} to ${Math.max(...wide).toFixed(2)} wide`);
    // No side of it runs straight along a row or column of pixels, as the side of a cell does.
    for (const [w, h, at] of [[width, height, sandAt], [height, width, (a, b) => sandAt(b, a)]]) {
      for (let j = 1; j < h; j++) {
        for (let i = 0, run = 0; i < w; i++) {
          run = at(i, j) !== at(i, j - 1) ? run + 1 : 0;
          assert.ok(run < 40, `a straight side of ${run} pixels at ${place(...(w === width && at === sandAt ? [i, j] : [j, i]))}`);
        }
      }
    }
  }
  // Straight sides stay as they are: there is grass up to them.
  const map = m.newMap({ id: "basin", size: [16, 16], border: 2 });
  m.digPond(map, m.rect(-3, -3, 3, 3), { level: -0.3, banks: "cliff" });
  const { sandAt, width, height, place } = picture(map, kit);
  for (let z = 0; z < height; z++) {
    for (let x = 0; x < width; x++) {
      const [px, pz] = place(x, z);
      if (Math.max(Math.abs(px), Math.abs(pz)) > 3.05) assert.ok(!sandAt(x, z), `sand at ${px}, ${pz}`);
    }
  }
});

test("water at the foot of a cliff makes no shore on top of it, nor the other way round", async () => {
  const kit = await theKit();
  const made = (above, below) => {
    const map = m.newMap({ id: "both", size: [24, 24], border: 2 });
    m.setWhere(map, (x, z) => (z < 0 ? -1 : 1), 3);
    if (above) m.digPond(map, m.disc(0, -2.5, 3), { level: 2.7, where: (x, z) => z < 0 });
    if (below) m.digPond(map, m.rect(-7, 0, 7, 4), { level: -0.3, where: (x, z) => z > 0 });
    return picture(map, kit);
  };
  const [both, above, below] = [made(true, true), made(true, false), made(false, true)];
  const count = { above: 0, below: 0 };
  for (let j = 0; j < both.height; j++) for (let i = 0; i < both.width; i++) {
    const [x, z] = both.place(i, j);
    const side = z < 0 ? "above" : "below";
    assert.equal(both.sandAt(i, j), (z < 0 ? above : below).sandAt(i, j), `at ${x}, ${z}`);
    if (both.sandAt(i, j)) count[side]++;
  }
  assert.ok(count.above > 500 && count.below > 500);
});

test("painting a part around a shore gives what painting everything would", async () => {
  const kit = await theKit();
  const map = m.newMap({ id: "part", size: [24, 24], border: 3 });
  const live = new m.LiveMap(map, kit);
  live.everything();
  const { water, dirty } = m.digPond(map, m.disc(0, 0, 3.5), { level: -0.3 });
  live.apply(dirty);
  const same = (what) => {
    const fresh = new m.GroundPainter(map, kit);
    fresh.paint();
    fresh.tiles.forEach((tile, n) => {
      for (const layer of ["kinds", "data"]) {
        const at = tile[layer].findIndex((v, i) => v !== live.painter.tiles[n][layer][i]);
        assert.equal(at, -1, `${what}: ${layer} differ at ${(at % tile.width) / 32}, ${Math.floor(at / tile.width) / 32}`);
      }
    });
  };
  same("a pond");
  // Dry cells beside it, one after the other, and the water itself.
  for (const [x, z] of [[4, 0], [-5, 1], [0, 4], [3, 3], [-4, -4]]) {
    live.apply(m.raiseCells(map, { x, z, radius: 1.2 }, 0.4));
    same(`raised at ${x}, ${z}`);
  }
  live.apply(m.paintWater(map, water.id, { x: 4, z: 1, radius: 2 }));
  same("more water");
  live.apply(m.paintGround(map, { x: 3, z: -3, radius: 1.5 }, "dirt"));
  same("dirt at the shore");
  live.apply(m.eraseWater(map, { x: -3, z: 0, radius: 1.5 }));
  same("less water");
});

test("the surface of water is worked out again only if something changed that it depends on", () => {
  const map = m.newMap({ id: "kept", size: [60, 60], border: 4 });
  m.setWhere(map, (x, z) => (z < 0 ? -1 : 1), 3);
  const [above, below] = [m.digPond(map, m.disc(0, -4, 6), { level: 2.7, where: (x, z) => z < 0 }).water, m.digPond(map, m.disc(0, 5, 5), { level: -0.3, where: (x, z) => z > 0 }).water];
  m.digStream(map, [[16, 18], [9, 12], [2, 7]], { width: 3 });
  m.addFall(map, m.fallPlace(map, 0, 0, { width: 4 }));
  const surfaces = (of = map) => of.water.map((_, i) => m.waterSurface(of, i));
  const first = surfaces();
  m.raiseCells(map, { x: -20, z: 15, radius: 3 }, 1);
  surfaces().forEach((surface, i) => assert.equal(surface, first[i]));
  // Whatever is changed, it's what a map gets that was just opened.
  const edits = [
    () => m.raiseCells(map, { x: 0, z: 0, radius: 1.5 }, 0.4), () => m.raiseCells(map, { x: 3, z: 8, radius: 2 }, 0.5), () => m.raiseCells(map, { x: 9, z: 12, radius: 1 }, -0.4),
    () => m.updateFall(map, "f1", { width: 6 }), () => m.updateFall(map, "f1", { x: 1 }), () => m.updateWater(map, below.id, { level: -0.35 }), () => m.eraseWater(map, { x: -4, z: -6, radius: 1.5 }),
    () => m.strokeWater(map, above.id, [-3, -8], [-6, -9], 2), () => m.updateWater(map, "w3", { level: -0.6 }), () => m.removeFall(map, "f1"), () => m.removeWater(map, above.id),
  ];
  edits.forEach((edit, n) => {
    edit();
    assert.deepEqual(surfaces(), surfaces(m.parseMap(m.stringifyMap(map))), `edit ${n + 1}`);
  });
});
