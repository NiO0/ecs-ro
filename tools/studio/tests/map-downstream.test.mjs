/** A stream that is drawn over a cliff in one go falls there, and runs on below. */
import assert from "node:assert/strict";
import test from "node:test";
import * as m from "../lib/map/index.js";
import { theKit } from "./map-kit.mjs";
import { EDGES, faults, onLine } from "./map-water-kit.mjs";
import { eyeOn } from "./map-rays.mjs";

/** Land with an edge, and a line over it at an angle to the way down. */
function over(edge, { drop = 3, angle = 0, before = 9, behind = 9, up = false, size = 56 } = {}) {
  const map = m.newMap({ id: "over", size: [size, size], border: 4 });
  m.setWhere(map, (x, z) => (edge.high(x, z) ? -1 : 1), drop);
  const { p, out } = onLine(edge, 0);
  const a = (angle * Math.PI) / 180;
  const way = [out[0] * Math.cos(a) - out[1] * Math.sin(a), out[1] * Math.cos(a) + out[0] * Math.sin(a)];
  const at = (d) => [p[0] + way[0] * d, p[1] + way[1] * d];
  const points = [at(-before), at(-before / 2), at(behind / 2), at(behind)];
  return { map, points: up ? points.reverse() : points };
}

for (const [name, edge] of Object.entries(EDGES)) {
  test(`one stroke over ${name}: a stream, a fall and a stream`, async () => {
    const kit = await theKit();
    for (const drop of [1.5, 3, 6]) {
      for (const angle of [0, 25, -25]) {
        const { map, points } = over(edge, { drop, angle });
        const said = `${drop} high, ${angle} degrees`;
        const { waters, falls, dirty } = m.digDown(map, points, { width: 3 });
        assert.equal(waters.length, 2, said);
        assert.equal(falls.length, 1, said);
        assert.ok(dirty.water && dirty.heights);
        const [above, below] = waters;
        assert.ok(Math.abs(above.level - (drop - 0.3)) < 0.06 && Math.abs(below.level + 0.3) < 0.06, `${said}: ${above.level}, ${below.level}`);
        const course = m.fallCourse(map, falls[0]);
        assert.equal(course.above, above, said);
        assert.equal(course.below, below, said);
        assert.deepEqual(m.checkFalls(map), [], said);
        assert.deepEqual(m.openShores(map), [], said);
        if (!angle) assert.deepEqual(faults(eyeOn(m, map, kit), edge, -0.75, 0.75, { drop }).slice(0, 4), [], said);
      }
    }
  });
}

test("over two cliffs it falls twice", () => {
  const map = m.newMap({ id: "two", size: [60, 60], border: 4 });
  m.setWhere(map, (x, z) => (z < -5 ? -1 : 1), 5);
  m.setWhere(map, (x, z) => (z >= -5 && z < 5 ? -1 : 1), 2.5);
  const { waters, falls } = m.digDown(map, [[0, -15], [1, 0], [0, 15]], { width: 3 });
  assert.deepEqual(waters.map((w) => w.level.toFixed(2)), ["4.70", "2.20", "-0.30"]);
  assert.equal(falls.length, 2);
  falls.forEach((fall, i) => assert.deepEqual([m.fallCourse(map, fall).above, m.fallCourse(map, fall).below], [waters[i], waters[i + 1]]));
  assert.deepEqual(m.checkFalls(map), []);
});

test("one that ends at the edge only runs up to it, one a little farther falls into a pool or into the water there", () => {
  const edge = EDGES["a straight edge"];
  const short = over(edge, { behind: 1 });
  const one = m.digDown(short.map, short.points, { width: 3 });
  assert.deepEqual([one.waters.length, one.falls.length, Boolean(one.edge)], [1, 0, true]);
  const far = over(edge, { behind: 2.3 });
  const two = m.digDown(far.map, far.points, { width: 3 });
  assert.deepEqual([two.falls.length, two.waters.at(-1).name], [1, "Pool"]);
  const met = over(edge, { behind: 9 });
  const pond = m.digPond(met.map, m.disc(0, 7, 4), { level: -0.3 }).water;
  const three = m.digDown(met.map, met.points, { width: 3 });
  assert.equal(three.falls.length, 1);
  assert.equal(m.waterAt(met.map, 0, 7), pond);
  assert.equal(three.waters[1].level, pond.level);
});

test("up a cliff, over a hill and on level ground nothing falls", () => {
  const edge = EDGES["a straight edge"];
  const { map, points } = over(edge, { up: true });
  const first = m.digDown(map, points, { width: 3 });
  assert.deepEqual([first.waters.length, first.falls.length], [1, 0]);
  assert.equal(first.waters[0].level, -0.3);
  const hill = m.newMap({ id: "hill", size: [50, 50], border: 4 });
  m.setWhere(hill, (x, z) => (Math.abs(z) < 3 ? -1 : 1), 2);
  assert.equal(m.digDown(hill, [[0, -12], [0, 0], [0, 12]], { width: 3 }).falls.length, 0);
  const level = m.newMap({ id: "level", size: [50, 50], border: 4 });
  const same = m.newMap({ id: "level", size: [50, 50], border: 4 });
  m.digDown(level, [[-12, 0], [0, 2], [12, 0]], { width: 3 });
  m.digStream(same, [[-12, 0], [0, 2], [12, 0]], { width: 3 });
  assert.equal(m.stringifyMap(level), m.stringifyMap(same));
});

test("down a low step it runs without a fall, and what it leaves has always water in it", () => {
  const map = m.newMap({ id: "steps", size: [60, 60], border: 4 });
  m.setWhere(map, (x, z) => (z < 2 ? -1 : 1), 2.5);
  m.setWhere(map, (x, z) => (z < -6 ? -1 : 1), 3);
  const { waters, falls } = m.digDown(map, [[0, -16], [0, -2], [0, 12]], { width: 3 });
  assert.deepEqual(waters.map((w) => w.level.toFixed(2)), ["2.70", "2.20", "-0.30"]);
  assert.equal(falls.length, 1);
  assert.deepEqual([m.fallCourse(map, falls[0]).above, m.fallCourse(map, falls[0]).below], waters.slice(1));
  assert.deepEqual(m.checkFalls(map), []);
  // The first two touch: one runs down into the other.
  const [a, b] = [map.water.indexOf(waters[0]) + 1, map.water.indexOf(waters[1]) + 1];
  const { w } = m.area(map);
  assert.ok(map.wet.some((v, i) => v === a && map.wet[i + w] === b));
  const used = new Set(map.wet);
  assert.ok(map.water.every((_, i) => used.has(i + 1)));
});
