/** Water near a waterfall is led to it: channels from the pond behind the edge and to the one below, and a pool where there is none. */
import assert from "node:assert/strict";
import test from "node:test";
import * as m from "../lib/map/index.js";
import { theKit } from "./map-kit.mjs";
import { EDGES, UNDER, faults, onLine, row } from "./map-water-kit.mjs";
import { eyeOn } from "./map-rays.mjs";
import { looker } from "../lib/map/falls.js";
import { fallSheets } from "../lib/map/fallsheet.js";

const HIGH = 3;

/** High ground with an edge, a fall in its middle, and ponds so far from it behind and before it. */
function apart(edge, behind, before, { width = 3, aside = 0 } = {}) {
  const map = m.newMap({ id: "apart", size: [48, 48], border: 4 });
  m.setWhere(map, (x, z) => (edge.high(x, z) ? -1 : 1), HIGH);
  const { p, out } = onLine(edge, 0);
  const at = (d) => [p[0] + out[0] * d + out[1] * aside, p[1] + out[1] * d - out[0] * aside];
  const R = 3.5;
  const dig = (d, name) => {
    const [x, z] = at(d);
    return m.digPond(map, m.disc(x, z, R), { level: m.shoreLevel(map, x, z, R - 0.5), name }).water;
  };
  const above = behind === null ? null : dig(-behind - R, "Above");
  const below = before === null ? null : dig(before + R, "Below");
  row(map, edge, [0], width);
  return { map, fall: map.falls[0], above, below, p, out };
}
/** The narrowest place of the water between two points, as deep as a hand at least, and the highest ground in the middle of it. */
function narrowest(map, water, [ax, az], [bx, bz]) {
  const long = Math.hypot(bx - ax, bz - az);
  const [dx, dz] = [(bx - ax) / long, (bz - az) / long];
  const wet = (x, z) => m.waterAt(map, x, z) === water && m.groundHeight(map, x, z) < water.level - 0.1;
  let least = Infinity;
  for (let t = 0; t <= long; t += 0.25) {
    let n = 0;
    for (let s = -8; s <= 8; s += 0.25) if (wet(ax + dx * t - dz * s, az + dz * t + dx * s)) n += 0.25;
    least = Math.min(least, wet(ax + dx * t, az + dz * t) ? n : 0);
  }
  return least;
}

for (const [name, edge] of Object.entries(EDGES)) {
  test(`a channel leads a pond that lies up to six cells off to a fall over ${name}`, async () => {
    const kit = await theKit();
    for (const far of [1, 2, 3, 4.5, 6]) {
      const { map, fall, above, below, p, out } = apart(edge, far, 0.5);
      const heights = map.water.map((w) => w.level);
      const { above: way, apart: off } = m.fallLacks(map, fall);
      const near = !way;
      assert.deepEqual(m.checkFalls(map).map((one) => one.message), off ? ["this waterfall isn't connected to the pond behind it"] : [], `${far} cells off`);
      assert.ok(off || far < 2);
      const made = m.connectFall(map, fall.id);
      if (!near) assert.equal(made.above, above, `${far} cells off`);
      assert.ok(far < 1.5 || !near);
      assert.deepEqual(m.checkFalls(map).map((one) => one.message), [], `${far} cells off`);
      assert.deepEqual(map.water.map((w) => w.level), heights, "no water rises or sinks, and none is new");
      const course = m.fallCourse(map, fall);
      assert.equal(course.above, above);
      assert.equal(course.below, below);
      const wet = course.falling.filter((one) => one.above === above).length / course.strips.length;
      assert.ok(wet > 0.7, `${far} cells off, ${Math.round(wet * 100)}% of the fall comes from the pond`);
      const [e, q] = [2, far + 2].map((d) => [p[0] - out[0] * d, p[1] - out[1] * d]);
      const least = narrowest(map, above, e, q);
      assert.ok(least >= 2.2, `${far} cells off, the channel is ${least} wide`);
      assert.deepEqual(faults(eyeOn(m, map, kit), edge, -0.75, 0.75, { drop: HIGH }).slice(0, 5), [], `${far} cells off`);
      assert.equal(m.connectFall(map, fall.id), null, "and that's it");
    }
  });
}

test("where a channel rises to its edge, no ground comes through the sheet of the fall", () => {
  let looked = 0;
  for (const [name, edge] of Object.entries(EDGES)) for (const far of [2, 4.5]) {
    const { map, fall } = apart(edge, far, 0.5);
    m.connectFall(map, fall.id);
    const look = looker(map);
    for (const { stations } of fallSheets(map)) for (const one of stations.slice(2, -2)) {
      // Farther back its sides lie in the sand of the shore.
      for (let k = -7; k <= 0; k += 0.5) {
        const ground = look(...one.at(k))[2];
        assert.ok(one.y(k) > ground, `${name}, ${far} cells off: ${(ground - one.y(k)).toFixed(3)} of ground over the sheet at step ${k}`);
        looked++;
      }
    }
  }
  assert.ok(looked > 100);
});

test("the water of a fall is led to a pond near its foot, and gets a pool if there is none", async () => {
  const kit = await theKit();
  for (const [name, edge] of Object.entries(EDGES)) {
    for (const far of [1, 3, 5, null]) {
      const { map, fall, above, below, p, out } = apart(edge, 2, far);
      const high = Array.from(map.heights, (v) => v > HIGH - 0.01);
      const made = m.connectFall(map, fall.id);
      if (far === null) assert.equal(made.pool.name, "Pool");
      else if (made?.below) assert.equal(made.below, below, `${name}, ${far} cells off`);
      const course = m.fallCourse(map, fall);
      const end = below ?? made.pool;
      assert.ok(Math.abs(end.level + UNDER) < 0.06, `it lies at ${end.level}`);
      const wet = course.falling.filter((one) => one.below === end).length / course.strips.length;
      assert.ok(wet > 0.8, `${name}, ${far} cells off: ${Math.round(wet * 100)}% of it lands in the water`);
      if (made?.below) assert.ok(narrowest(map, below, [p[0] + out[0] * 1.4, p[1] + out[1] * 1.4], [p[0] + out[0] * (far + 2), p[1] + out[1] * (far + 2)]) >= 2.4, `${name}, ${far} cells off`);
      const a = m.area(map);
      map.heights.forEach((v, i) => {
        const cell = Math.floor(i / 4);
        assert.ok(!high[i] || v > HIGH - 0.01 || map.wet[cell] === 1 || v > above.level + 0.05, `the cliff is dug away at ${a.x0 + (cell % a.w)}, ${a.z0 + Math.floor(cell / a.w)}`);
      });
      assert.deepEqual(m.checkFalls(map).map((one) => one.message), []);
      assert.equal(course.above, above, `${name}, ${far} cells off`);
      if (far === 3 || far === null) assert.deepEqual(faults(eyeOn(m, map, kit), edge, -0.75, 0.75, { drop: HIGH }).slice(0, 5), [], `${name}, ${far} cells off`);
    }
  }
});

test("a pond that only touches the edge doesn't do for a fall, one along half of it does", () => {
  const { map, fall } = apart(EDGES["a straight edge"], 1, 1);
  assert.equal(m.fallCourse(map, fall).above, map.water[0], "water could seep over the grass");
  assert.equal(m.fallLacks(map, fall).apart, true);
  const half = apart(EDGES["a straight edge"], 0, 1, { aside: -1 });
  assert.equal(m.fallLacks(half.map, half.fall).apart, false);
  assert.deepEqual(m.checkFalls(half.map), []);
  m.connectFall(half.map, half.fall.id);
  assert.equal(m.fallLacks(half.map, half.fall).above, null, "but one can have all of it connected");
});

test("a channel bends to a pond that lies aside, and is as wide as its fall", () => {
  for (const width of [1.5, 3, 5]) {
    for (const aside of [-4, 4]) {
      const { map, fall, above } = apart(EDGES["a straight edge"], 2.5, 1, { width, aside });
      assert.equal(m.connectFall(map, fall.id)?.above, above, `${width} wide`);
      const { strips } = m.fallCourse(map, fall);
      assert.ok(strips.filter((one) => one.above === above).length > strips.length * 0.75, `${width} wide`);
    }
  }
});

test("no channel goes through a hill, over low ground, or to water at another height", () => {
  const lacks = (change) => {
    const { map, fall } = apart(EDGES["a straight edge"], 4, 1);
    change(map);
    return m.fallLacks(map, fall).above;
  };
  const between = (x, z) => (z > -3.5 && z < -1.5 ? -1 : 1);
  assert.ok(lacks(() => {}));
  assert.equal(lacks((map) => m.setWhere(map, between, HIGH + 3)), null, "a hill");
  assert.equal(lacks((map) => m.setWhere(map, between, 0)), null, "a gorge");
  assert.equal(lacks((map) => m.updateWater(map, "w1", { level: HIGH - 2 })), null, "a pond in a pit");
});

test("water that is dug near a fall is led to it, and only that water", () => {
  const { map, fall } = apart(EDGES["a straight edge"], null, 0.5);
  assert.equal(m.joinFalls(map, "w1"), null);
  const { water } = m.digStream(map, [[-9, -9], [-4, -6], [9, -5]], { width: 3 });
  assert.equal(m.fallCourse(map, fall).above, null);
  const dirty = m.joinFalls(map, water.id);
  assert.ok(dirty.heights && dirty.water);
  assert.equal(m.fallCourse(map, fall).above, water);
  assert.equal(map.water.length, 2);
});

test("a path over a channel gets a bridge, and one over a stream that is widened a longer one", async () => {
  const kit = await theKit();
  const { map, fall } = apart(EDGES["a straight edge"], 5, 1);
  await kit.need(m.bridgeIds?.(kit) ?? []);
  m.addRoad(map, { points: [[-8, -3], [8, -3]], width: 2, ground: "dirt" });
  const live = new m.LiveMap(map, kit);
  live.everything();
  assert.equal(m.builtPieces(map, kit).length, 0);
  const { built } = live.apply(m.connectFall(map, fall.id).dirty);
  assert.ok(built?.length, "the bridge is there with the channel");
  const long = (list) => list.reduce((sum, p) => sum + kit.piece(p.piece).cells[1], 0);
  const wider = live.apply(m.widenWater(map, "w1", m.disc(0, -3, 4), { x0: -4, x1: 4, z0: -7, z1: 1 }));
  assert.ok(long(wider.built) > long(built), "and grows with it");
  const fresh = new m.LiveMap(map, kit).everything();
  assert.deepEqual(wider.built, fresh.built);
});
