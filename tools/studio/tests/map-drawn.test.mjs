/** Drawn lines and paths: what the map keeps of them, and the course they take. What meets what is in map-drawn-rules, the look in map-drawn-look. */

import assert from "node:assert/strict";
import test from "node:test";
import { randomFrom } from "../lib/map/noise.js";
import * as m from "../lib/map/index.js";
import { Course, courseFor } from "../lib/map/drawncourse.js";
import { theKit } from "./map-kit.mjs";
import { readText } from "./helpers.mjs";

const kit = await theKit();
const near = (a, b, off, text) => assert.ok(Math.abs(a - b) <= off, `${text ?? ""} ${a} isn't ${b}`);

test("a map without drawn lines keeps its file to the byte, and the lists come only when they're needed", () => {
  const text = readText("art/maps/greenhollow.map.json").replaceAll("\r\n", "\n");
  const map = m.parseMap(text);
  assert.deepEqual([map.drawn, map.roads], [[], []]);
  assert.equal(m.stringifyMap(map), text);
  const { drawn } = m.addDrawn(map, { kind: "fence", points: [[0, 0], [8, 0]] });
  const { road } = m.addRoad(map, { points: [[4, -4], [4, 4]] });
  const [again, saved] = [m.parseMap(m.stringifyMap(map)), m.stringifyMap(map)];
  assert.deepEqual([again.drawn, again.roads], [[drawn], [road]]);
  assert.equal(m.stringifyMap(again), saved);
  assert.equal(saved.split("\n").filter((l) => l.includes(`"${drawn.id}"`) || l.includes(`"${road.id}"`)).length, 2, "a line of the file each");
  m.removeDrawn(map, drawn.id);
  m.removeRoad(map, road.id);
  assert.equal(m.stringifyMap(map), text);
});

test("what's wrong in a file is said in plain words", () => {
  const text = (fields) => m.stringifyMap(Object.assign(m.newMap({ id: "t", size: [16, 16] }), fields));
  const refuses = (list, thing, words) => assert.throws(() => m.parseMap(text({ [list]: [thing] })), (e) => e instanceof m.MapError && words.test(e.message));
  refuses("drawn", { id: "a", kind: "moat", points: [[0, 0]] }, /drawn line "a" is of a kind this builder doesn't know: "moat"/);
  refuses("drawn", { id: "a", kind: "fence", points: [] }, /drawn line "a" needs an id, and points/);
  refuses("drawn", { kind: "fence", points: [[0, 0]] }, /needs an id/);
  refuses("drawn", { id: "a", kind: "fence", points: [[0, 0]], choices: 3 }, /choices of the drawn line "a"/);
  refuses("roads", { id: "p", points: [[0, "x"]] }, /path "p" needs an id, and points/);
  // What only is out of bounds is put right.
  const map = m.parseMap(text({ drawn: [{ id: "a", kind: "hedge", points: [[0, 0], [4, 0]], height: 9 }], roads: [{ id: "p", points: [[0, 0], [4, 0]], width: 40 }] }));
  assert.deepEqual([map.drawn[0].height, map.drawn[0].closed, map.drawn[0].choices, map.roads[0].width, map.roads[0].ground], [2, false, [], 8, "dirt"]);
});

test("each change is one step to undo, and a new size of the map leaves them where they are", () => {
  const map = m.newMap({ id: "t", size: [24, 24] });
  const steps = [m.stringifyMap(map)];
  const done = [];
  const step = (what) => {
    const edit = m.beginEdit(map);
    what();
    const made = edit.finish();
    assert.ok(made, "something was changed");
    done.push(made);
    steps.push(m.stringifyMap(map));
  };
  step(() => m.addDrawn(map, { kind: "fence", points: [[-8, 0], [8, 0]] }));
  step(() => m.addRoad(map, { points: [[0, -8], [0, 8]] }));
  step(() => m.chooseOpening(map, "line1", { x: 0, z: 0 }, "open"));
  step(() => m.moveDrawn(map, "roads", "path1", ([x, z]) => [x + 3, z]));
  step(() => m.updateDrawn(map, "line1", { height: 1.5 }));
  step(() => m.resizeMap(map, { min: [-20, -20], size: [40, 40] }));
  step(() => m.removeRoad(map, "path1"));
  assert.deepEqual(map.drawn[0].points, [[-8, 0], [8, 0]]);
  for (let i = done.length - 1; i >= 0; i--) {
    assert.ok(done[i].undo());
    assert.equal(m.stringifyMap(map), steps[i]);
  }
  for (const [i, { redo }] of done.entries()) {
    assert.ok(redo().drawn || i === 5);
    assert.equal(m.stringifyMap(map), steps[i + 1]);
  }
  const edit = m.beginEdit(map);
  m.updateDrawn(map, "line1", { points: [[0, 0], [1, 1]] });
  edit.cancel();
  assert.equal(m.stringifyMap(map), steps.at(-1));
  assert.equal(m.updateDrawn(map, "line1", { height: 1.5 }), null, "nothing new is no change");
  assert.equal(m.updateDrawn(map, "nobody", { height: 1.5 }), null);
});

test("a line goes through its points as one smooth curve, and corners are sharp where two points lie on each other", () => {
  for (const n of [6, 8, 12]) {
    const course = new Course(Array.from({ length: n }, (_, i) => [5 * Math.cos((i / n) * 2 * Math.PI), 5 * Math.sin((i / n) * 2 * Math.PI)]), true);
    for (const { x, z } of course.places()) near(Math.hypot(x, z), 5, n > 6 ? 0.05 : 0.15, "round");
    // No kink where it closes.
    const [a, b] = [course.at(0), course.at(course.long - 0.01)];
    assert.ok(a.dx * b.dx + a.dz * b.dz > 0.999);
  }
  const square = courseFor({ points: [[0, 0], [8, 0], [8, 0], [8, 6]], closed: false });
  near(square.long, 14, 1e-9);
  assert.deepEqual(square.corners, [8]);
  for (const { x, z } of square.places()) assert.ok(z === 0 || x === 8);
  const places = m.courseOf({ points: [[0, 0], [3, 1], [9, 0]], closed: false });
  assert.deepEqual([places[0].x, places[0].z, places[0].s, places.at(-1).x], [0, 0, 0, 9]);
  for (let i = 1; i < places.length; i++) assert.ok(places[i].s - places[i - 1].s <= 0.25 + 1e-9 && places[i].s > places[i - 1].s);
});

test("a line that ends near its own beginning closes", () => {
  const ring = (last) => courseFor({ points: [[0, 0], [6, 0], [6, 6], [0, 6], last], closed: false });
  assert.equal(ring([0.3, 0.5]).closed, true);
  assert.equal(ring([0, 2]).closed, false);
  assert.equal(courseFor({ points: [[0, 0], [1, 0], [0.4, 0]], closed: false }).closed, false, "but not a tiny one");
});

// ---------------------------------------------------------------- simplify

/** A trail as a hand draws it: `at(t)` with a little trembling. */
function drawnBy(at, long, seed = 1, tremble = 0.06) {
  const random = randomFrom(seed);
  return Array.from({ length: Math.round(long * 8) + 1 }, (_, i) => at(i / 8).map((v) => v + (random() - 0.5) * 2 * tremble));
}

test("few points come of a drawn trail, and the line stays close to it", () => {
  const wave = (t) => [t, 3 * Math.sin(t / 3)];
  const points = m.simplify(drawnBy(wave, 20));
  assert.ok(points.length >= 4 && points.length <= 8, `${points.length} points`);
  for (const { x, z } of new Course(points, false).places()) near(z, wave(x)[1], 0.35, "off the trail");
  const even = m.simplify(drawnBy((t) => [t, 0], 20));
  assert.ok(even.length <= 8);
  for (const { z } of new Course(even, false).places()) near(z, 0, 0.07, "a trembling hand still draws a straight line");
});

test("while the trail grows, what was drawn a moment ago stays as it is", () => {
  const trails = [
    drawnBy((t) => [t, 3 * Math.sin(t / 3)], 30),
    drawnBy((t) => [6 * Math.cos(t / 6), 6 * Math.sin(t / 6)], 30, 2),
    drawnBy((t) => (t < 10 ? [t, 0] : [10, t - 10]), 22, 3),
    drawnBy((t) => [t * Math.cos(t / 9), t * Math.sin(t / 9)], 26, 4, 0.12),
  ];
  for (const [n, trail] of trails.entries()) {
    let last = null;
    for (let i = 1; i <= trail.length; i++) {
      const points = m.simplify(trail.slice(0, i));
      const course = points.length > 1 ? new Course(points, false) : null;
      if (last?.course && course) {
        // Every point but the last is settled ...
        assert.ok(points.length >= last.points.length);
        for (let k = 0; k < last.points.length - 1; k++) assert.deepEqual(points[k], last.points[k], `trail ${n}, ${i} points: number ${k} moved`);
        // ... and nothing further back than a post or three moves so that one could see it.
        for (let s = 0; s < last.course.long - 6; s += 0.5) {
          const { x, z } = last.course.at(s);
          near(course.near(x, z).distance, 0, 0.09, `trail ${n}, ${i} points, at ${s}`);
        }
      }
      last = { points, course };
    }
  }
});

test("straight: only along x, z and at 45 degrees, on the cells", () => {
  const trail = drawnBy((t) => (t < 8 ? [0.2 + t, 0.3 + t * 0.04] : [8.4, t - 7.6]), 15);
  assert.deepEqual(m.simplify(trail, { straight: true }), [[0.5, 0.5], [8.5, 0.5], [8.5, 0.5], [8.5, 7.5]]);
  for (const point of m.simplify(trail, { straight: true, crossings: true }).flat()) assert.ok(Number.isInteger(point), "or on their crossings, for castle walls");
  // A corner stays where it is while the line goes on.
  for (let i = trail.length - 40; i < trail.length; i++) assert.deepEqual(m.simplify(trail.slice(0, i), { straight: true }).slice(0, 3), [[0.5, 0.5], [8.5, 0.5], [8.5, 0.5]]);
  const slant = m.simplify(drawnBy((t) => [t * 0.7, t * 0.68], 10), { straight: true });
  assert.equal(slant.length, 2);
  assert.equal(slant[1][0] - slant[0][0], slant[1][1] - slant[0][1]);
});

test("a line of one point, of no length or with points on each other is nothing, and no error", () => {
  const map = m.newMap({ id: "t", size: [24, 24] });
  m.addRoad(map, { points: [[0, -8], [0, 8]] });
  const live = new m.LiveMap(map, kit);
  for (const kind of Object.keys(m.DRAWN)) for (const points of [[[0, 0]], [[0, 0], [0, 0]], [[0, 0], [0, 0], [0, 0]], [[0, 0], [0.01, 0]]]) {
    const { drawn, dirty } = m.addDrawn(map, { kind, points });
    live.apply(dirty);
    assert.deepEqual(m.drawnParts(map, kit, drawn.id), []);
    assert.deepEqual(m.openingsOf(map, kit, drawn.id), []);
    assert.ok(m.courseOf(drawn).length >= 1);
    assert.equal(m.nearestDrawn(map, 0.2, 0, 0.5).id, drawn.id, "it can be found, for going on with it");
    live.apply(m.removeDrawn(map, drawn.id));
  }
  for (const points of [[[5, 5]], [[5, 5], [5, 5]]]) live.apply(m.addRoad(map, { points }).dirty);
  assert.deepEqual(m.simplify([]), []);
  assert.deepEqual(m.simplify([[1.234, 2]]), [[1.23, 2]]);
});

test("what's near a place is found, with the point one could pull", () => {
  const map = m.newMap({ id: "t", size: [40, 40] });
  m.addDrawn(map, { kind: "fence", points: [[-8, 0], [0, 0], [8, 0]] });
  m.addRoad(map, { points: [[4, -8], [4, 8]], width: 4 });
  assert.deepEqual(m.nearestDrawn(map, -4, 0.5, 1), { list: "drawn", id: "line1", s: 4, x: -4, z: 0 });
  assert.deepEqual(m.nearestDrawn(map, 0.2, 0.3, 1).point, 1);
  assert.equal(m.nearestDrawn(map, -8.2, 0, 1).end, "start");
  assert.deepEqual([m.nearestDrawn(map, 4, 7.8, 1)].map(({ id, end }) => [id, end]), [["path1", "end"]]);
  assert.equal(m.nearestDrawn(map, 5.8, 5, 0.5).id, "path1", "a path is found over its whole width");
  assert.equal(m.nearestDrawn(map, 4, 0.1, 0.5).id, "line1", "a fence before the path under it");
  assert.equal(m.nearestDrawn(map, -4, 3, 1), null);
});
