// Waterfalls: their water lies on the real ground and nowhere floats, they snap to good places, and say what is wrong with them.
import assert from "node:assert/strict";
import test from "node:test";
import * as m from "../lib/map/index.js";
import { readFile, theKit } from "./map-kit.mjs";

/** High ground north of z = 0 and a pond before it; `edge(x)` says where the high ground ends, `height(x, z)` how high it is. */
function falls({ edge = () => 0, height = () => 3, pond = true } = {}) {
  const map = m.newMap({ id: "falls", size: [32, 32], border: 2 });
  const a = m.area(map);
  for (let z = a.z0; z < a.z1; z++) {
    for (let x = a.x0; x < a.x1; x++) {
      if (z >= edge(x)) continue;
      m.CORNERS.forEach(([i, j], k) => (map.heights[((z - a.z0) * a.w + x - a.x0) * 4 + k] = height(x + i, z + j)));
    }
  }
  m.forgetSurface(map);
  if (pond) m.digPond(map, m.disc(0, 3, 6), { level: -0.3, where: (x, z) => z > edge(Math.floor(x)) });
  return map;
}

const PLACES = {
  "a straight cliff": [{}, { x: 0, z: 0, width: 3 }],
  "the corner of a hill": [{ edge: (x) => (x < 0 ? 0 : -9) }, { x: 0, z: 0, yaw: 45, width: 3 }],
  "an edge that runs to and fro": [{ edge: (x) => [0, 1, 0, -1][x & 3] }, { x: 0, z: 0, width: 4 }],
  "uneven ground": [{ height: (x, z) => 3 + 0.5 * Math.sin(x * 1.3) + 0.2 * Math.sin(z * 2) }, { x: 0, z: 0, width: 4 }],
  "a soft slope": [{ height: (x, z) => Math.min(3, -z * 0.8) }, { x: 0, z: -4, width: 3 }],
};

for (const [name, [ground, fall]] of Object.entries(PLACES)) {
  test(`the water follows ${name}`, async () => {
    const map = falls(ground);
    m.addFall(map, fall);
    const course = m.fallCourse(map, map.falls[0]);
    assert.equal(course.share, 1, "it comes down over all of its width");
    assert.equal(course.below, map.water[0]);
    const [fx, fz] = course.way;
    for (const one of course.strips) {
      const place = (step) => [fall.x + one.s * fz + fx * step * 0.1, fall.z - one.s * fx + fz * step * 0.1];
      const ground = (step, reach = 0.4) => {
        let [low, high] = [Infinity, -Infinity];
        for (const i of [-reach, 0, reach]) {
          for (const j of [-reach, 0, reach]) {
            const [x, z] = place(step);
            const h = m.isUnder(map, x + i, z + j) ? -0.3 : m.groundHeight(map, x + i, z + j);
            [low, high] = [Math.min(low, h), Math.max(high, h)];
          }
        }
        return [low, high];
      };
      const [, top] = ground(one.edge);
      assert.ok(Math.abs(one.y(one.edge) - top) < 0.25, `the edge lies on the ground: ${one.y(one.edge)} over ${top}`);
      for (let step = Math.ceil(one.start); step <= one.end - 1; step++) {
        const [low, high] = ground(step, 0.05);
        assert.ok(one.y(step) > low - 0.03, "it runs over the ground, not through it");
        // Where it doesn't fly, it lies on the ground around.
        if (one.air(step) === 0) assert.ok(one.y(step) < Math.max(high, ground(step)[1]) + 0.1, `it doesn't float: ${one.y(step)} over ${high}`);
        if (step > one.edge) assert.ok(one.y(step) <= one.y(step - 1) + 0.16, "it doesn't climb");
      }
      assert.ok(one.y(one.end) < -0.3, "it ends under the water");
    }
    const parts = m.fallParts(map, map.falls[0], await theKit());
    assert.deepEqual(parts.map((p) => p.material).filter((n) => n.startsWith("waterfall")), ["waterfall_cut", "waterfall_sheet"]);
    for (const part of parts) assert.ok(part.positions.every(Number.isFinite) && part.uvs.every(Number.isFinite) && part.normals.every(Number.isFinite));
    assert.deepEqual(m.checkFalls(map), []);
    // It foams where it lands.
    const water = m.waterSurface(map, 0);
    const [end] = [course.strips[course.strips.length >> 1]].map((one) => [fall.x + one.s * fz + fx * one.end * 0.1, fall.z - one.s * fx + fz * one.end * 0.1]);
    let foam = 0;
    for (let i = 0; i < water.colors.length; i += 3) if (water.colors[i] < 0.75) foam = Math.max(foam, 2 - Math.hypot(water.positions[i] - end[0], water.positions[i + 2] - end[1]));
    assert.ok(foam > 0.8, "it foams where it lands");
  });
}

test("falls on one spot show one water, and say so", () => {
  const map = falls();
  m.addFall(map, { x: 0, z: 0, width: 3 });
  m.addFall(map, { x: 1, z: 0, width: 3 });
  m.addFall(map, { x: 0.25, z: 0, width: 2 });
  const [first, second, third] = m.fallCourses(map);
  assert.equal(first.strips.some((one) => one.shared), false);
  assert.ok(second.strips.some((one) => one.shared) && !second.strips.every((one) => one.shared));
  assert.ok(third.strips.every((one) => one.shared));
  assert.deepEqual(m.fallParts(map, map.falls[2]), [], "what isn't seen isn't drawn");
  const said = m.checkFalls(map);
  assert.deepEqual(said.map((p) => p.fall.id), ["f2", "f3"]);
  assert.match(said[0].message, /overlaps another one \(f1\)/);
  assert.match(said[1].message, /same place as another one \(f1\)/);
  // Side by side is fine.
  m.updateFall(map, "f2", { x: 3 });
  m.removeFall(map, "f3");
  assert.deepEqual(m.checkFalls(map).map((p) => p.message), []);
});

test("a fall that can't work says why, and where it could stand", async () => {
  const kit = await theKit();
  const map = falls();
  map.player_spawn = [0, 12];
  const say = (fields) => {
    map.falls = [];
    m.addFall(map, { width: 3, ...fields });
    const [problem] = m.checkFalls(map);
    return problem;
  };
  for (const [fields, why] of [[{ x: 0, z: -5 }, /nowhere to fall/], [{ x: 0, z: 0, yaw: 180 }, /nowhere to fall/]]) {
    const { message, place } = say(fields);
    assert.match(message, why);
    assert.match(message, new RegExp(`nearest good place is ${place.x}, ${place.z}, facing south`));
    assert.equal(place.yaw, 0);
    assert.ok(Math.abs(place.z) < 0.3);
    assert.equal(say(place), undefined, "there it works");
  }
  assert.match(say({ x: 14, z: 0 }).message, /ends on dry ground/);
  const far = say({ x: 0, z: 13 });
  assert.match(far.message, /raise a cliff first/);
  assert.equal(far.place, null);
  // The whole map's problems have it, too.
  say({ x: 0, z: -5 });
  const { problems } = await m.exportMap(map, { readFile, kit });
  const [problem] = problems.filter((p) => p.where === "falls:f1");
  assert.deepEqual([problem.severity, problem.cell, problem.place.yaw], ["warning", [0, -5], 0]);
});

test("the best place near a click lies on the edge and faces the way it drops", () => {
  const map = falls({ edge: (x) => (x < -4 ? 5 : x < 6 ? 0 : -7) });
  const near = (x, z, options) => {
    const { x: px, z: pz, yaw } = m.fallPlace(map, x, z, options) ?? {};
    return [px, pz, yaw];
  };
  assert.deepEqual(near(0.4, 0.8), [0.5, 0, 0]);
  assert.deepEqual(near(1, -1.4), [1, 0, 0]);
  assert.deepEqual(near(-3.4, 2.4).slice(0, 1).concat(near(-3.4, 2.4)[2]), [-4, 90], "the side of the western part");
  assert.deepEqual(near(6.6, -3.5), [6, -3.5, 90]);
  assert.deepEqual(near(0, -12), [undefined, undefined, undefined], "no edge is near");
  assert.equal(m.fallPlace(map, 12, 8, { reach: 3 }), null);
});

test("heights set by hand hold where there is no ground to fall from", () => {
  const map = m.newMap({ id: "falls", size: [16, 16] });
  m.addFall(map, { x: 0, z: 0, width: 3, top: 4, bottom: 0.5 });
  const { top, bottom } = m.fallLevels(map, map.falls[0]);
  assert.deepEqual([top, bottom], [4, 0.5]);
  const [sheet] = m.fallParts(map, map.falls[0]).filter((p) => p.material === "waterfall_sheet");
  const heights = sheet.positions.filter((_, i) => i % 3 === 1);
  assert.ok(Math.max(...heights) < 4.2 && Math.min(...heights) > 0.2);
});

test("a stream feeds a fall at its edge, and one without water springs up between stones", async () => {
  const kit = await theKit();
  const map = falls();
  m.addFall(map, { x: 0, z: 0, width: 3 });
  const stones = () => m.fallParts(map, map.falls[0], kit).filter((p) => !p.material.startsWith("waterfall"));
  assert.equal(m.fallCourse(map, map.falls[0]).above, null);
  assert.equal(stones().length, 1);
  const { water } = m.digStream(map, [[0, -12], [0, 0]], { width: 4, level: 2.7, depth: 0.8, where: (x, z) => z < 0 });
  const course = m.fallCourse(map, map.falls[0]);
  assert.equal(course.above, water);
  assert.ok(course.falling.every((one) => one.edge - one.start < 4), "it starts where the water ends");
  assert.equal(m.fallLevels(map, map.falls[0]).top, 2.7);
  assert.equal(stones().length, 0);
});

test("no stones of the cliff's foot stand in falling water, also when the fall comes, moves and goes", async () => {
  const kit = await theKit();
  const map = m.newMap({ id: "foot", size: [48, 24], border: 4 });
  m.setWhere(map, (x, z) => z, 2);
  const live = new m.LiveMap(map, kit);
  const shown = new Map();
  const take = ({ cliffs }) => cliffs.forEach((c) => shown.set(`${c.cx},${c.cz}`, c.parts));
  /** Points of the rock that stand out further than the rock's face does, near the ground. */
  const stones = (x0, x1) => {
    let n = 0;
    for (const parts of shown.values()) {
      for (const { positions } of parts) for (let i = 0; i < positions.length; i += 3) if (positions[i] > x0 && positions[i] < x1 && positions[i + 1] > 0.1 && positions[i + 1] < 0.8 && positions[i + 2] > 0.56) n++;
    }
    return n;
  };
  take(live.everything());
  const width = 5;
  const places = [-17, -10, -2.5, 4, 11, 24].filter((x) => stones(x - width / 2, x + width / 2) > 0);
  assert.ok(places.length > 1, `there are stones to begin with: ${places}`);
  const fresh = () => {
    const other = new m.LiveMap(map, kit).everything().cliffs;
    for (const c of other) assert.deepEqual(shown.get(`${c.cx},${c.cz}`), c.parts, `the rock of ${c.cx},${c.cz} is as after opening the map`);
  };
  const { fall, dirty } = m.addFall(map, { x: places[0], z: 0, width });
  take(live.apply(dirty));
  assert.equal(stones(places[0] - width / 2, places[0] + width / 2), 0);
  fresh();
  take(live.apply(m.updateFall(map, fall.id, { x: places[1] })));
  assert.equal(stones(places[1] - width / 2, places[1] + width / 2), 0);
  assert.ok(stones(places[0] - width / 2, places[0] + width / 2) > 0, "they are back where it was");
  fresh();
  take(live.apply(m.removeFall(map, fall.id)));
  fresh();
});

test("falls are kept while ground changes somewhere else, and are worked out again when it changes near one", async () => {
  const kit = await theKit();
  const map = m.newMap({ id: "kept", size: [80, 60], border: 4 });
  m.setWhere(map, (x, z) => (z < 0 ? -1 : 1), 3);
  m.digPond(map, m.disc(-20, -4, 6), { level: 2.7, where: (x, z) => z < 0 });
  m.digPond(map, m.disc(18, 5, 5), { level: -0.3, where: (x, z) => z > 0 });
  const falls = [[-20, 0], [18, 0]].map(([x, z]) => m.addFall(map, { x, z, yaw: 0, width: 4 }).fall);
  const all = (of = map) => of.falls.map((fall) => m.fallParts(of, fall, kit));
  const first = all();
  assert.ok(first.every((parts) => parts.length));
  m.raiseCells(map, { x: 0, z: 20, radius: 3 }, 1);
  all().forEach((parts, i) => assert.equal(parts, first[i]));
  // Whatever is changed near them, it's what a map gets that was just opened.
  const edits = [
    ...[[-20, 4], [-20, 1.5], [-17.4, 0.5], [-20, -3], [18, -4], [18, 9], [20.6, 0]].map(([x, z]) => () => m.raiseCells(map, { x, z, radius: 1.5 }, 0.4)),
    () => m.updateFall(map, falls[0].id, { width: 6 }), () => m.addFall(map, { x: 13.5, z: 0, yaw: 0, width: 4 }), () => m.raiseCells(map, { x: 13, z: 1, radius: 1.5 }, 0.4),
  ];
  edits.forEach((edit, n) => {
    edit();
    assert.deepEqual(all(), all(m.parseMap(m.stringifyMap(map))), `edit ${n + 1}`);
  });
});

test("no grass grows through a fall, and round about it stays", async () => {
  const kit = await theKit();
  const map = m.newMap({ id: "grass", size: [40, 40], border: 4 });
  m.setWhere(map, (x, z) => (z < 0 ? -1 : 1), 3);
  m.paintCover(map, { x: 0, z: 0, radius: 8 }, "tall", 9);
  /** The feet of the cards. */
  const standing = () => {
    const at = [];
    for (let cz = 0; cz < 4; cz++) for (let cx = 0; cx < 4; cx++) for (const { positions: p } of m.buildCover(map, kit, cx, cz)) for (let i = 0; i < p.length; i += 12) at.push([(p[i] + p[i + 3]) / 2, (p[i + 2] + p[i + 5]) / 2]);
    return at;
  };
  const near = ([x, z]) => Math.abs(x) < 1.9 && z > -0.8 && z < 0.4;
  assert.ok(standing().some(near));
  const before = standing().length;
  m.addFall(map, { x: 0, z: 0, yaw: 0, width: 4 });
  assert.equal(standing().filter(near).length, 0);
  assert.ok(standing().length > before * 0.8);
});
