/** Rubbing out a part of what was drawn, joining two of them, and heights set by hand (`drawn.js`). */

import assert from "node:assert/strict";
import test from "node:test";
import { courseFor } from "../lib/map/drawncourse.js";
import { linesOf } from "../lib/map/drawnrules.js";
import * as m from "../lib/map/index.js";
import { readFile, theKit } from "./map-kit.mjs";

const kit = await theKit();
const newMap = () => m.newMap({ id: "t", size: [64, 64] });
const line = (map, points, fields = {}) => m.addDrawn(map, { kind: "fence", points, ...fields }).drawn;
const road = (map, points, fields = {}) => m.addRoad(map, { points, ...fields }).road;
const WAVE = [[-20, 0], [-12, 4], [-4, -3], [5, 3], [12, -2], [20, 1]];
/** How far a course strays from another one at most, looked at between two lengths of its own. */
const strays = (one, other, from = 0, to = one.long) => Math.max(...one.places().filter(({ s }) => s >= from && s <= to).map(({ x, z }) => other.near(x, z).distance));
const openings = (map, id) => m.openingsOf(map, kit, id).map(({ as, x, choice }) => ({ as, x: Math.round(x), choice }));

test("a part rubbed out of a line or path leaves the rest where it was", () => {
  for (const list of ["drawn", "roads"]) {
    const cut = list === "drawn" ? m.cutDrawn : m.cutRoad;
    for (const [from, to] of [[10, 16], [3, 5], [22, 30], [0.2, 12], [30, 99], [16, 10]]) {
      const map = newMap();
      const old = list === "drawn" ? line(map, WAVE, { name: "Old", height: 1.4 }) : road(map, WAVE, { name: "Old", ground: "cobble", width: 2 });
      const course = courseFor(old);
      const [a, b] = [Math.max(0, Math.min(from, to)), Math.min(course.long, Math.max(from, to))];
      const { left, right, dirty } = cut(map, old.id, from, to);
      assert.ok(dirty.drawn && dirty.x1 > dirty.x0);
      assert.deepEqual([Boolean(left), Boolean(right)], [a > 0.5, b < course.long - 0.5]);
      assert.deepEqual(map[list].map((t) => t.id), [left, right].filter(Boolean).map((t) => t.id));
      assert.equal((left ?? right).id, old.id, "the first one that's left goes on being the same thing");
      for (const [part, at, long] of [[left, 0, a], [right, b, course.long - b]]) {
        if (!part) continue;
        const { points, id, ...fields } = part;
        const { points: _, id: __, ...before } = old;
        assert.deepEqual(fields, before);
        assert.ok(Math.abs(courseFor(part).long - long) < 0.3, `${long} long, not ${courseFor(part).long}`);
        assert.ok(strays(courseFor(part), course) < 0.12, `${list} ${from} to ${to}: ${strays(courseFor(part), course)} off`);
        const [start, end] = [course.at(at), course.at(at + long)];
        assert.ok(Math.hypot(points[0][0] - start.x, points[0][1] - start.z) < 0.02 && Math.hypot(points.at(-1)[0] - end.x, points.at(-1)[1] - end.z) < 0.02);
      }
    }
  }
});

test("all of it, next to nothing, and one that isn't there", () => {
  const map = newMap();
  const { id } = line(map, [[-8, 0], [8, 0]]);
  assert.equal(m.cutDrawn(map, "nobody", 1, 2).dirty, null);
  const { left, right } = m.cutDrawn(map, id, 0.3, 15.8);
  assert.deepEqual([left, right, map.drawn], [null, null, []], "scraps go too");
  const dot = line(map, [[1, 1]]);
  m.cutDrawn(map, dot.id, 0, 1);
  assert.deepEqual(map.drawn, []);
});

test("one that goes round opens where it's rubbed out, over its beginning too", () => {
  for (const [from, to] of [[10, 14], [2, 5], [37, 41.5], [38, 3]]) {
    const map = newMap();
    const old = line(map, [[-8, 0], [0, -8], [8, 0], [0, 8]], { closed: true });
    const course = courseFor(old);
    const gone = (to - from + course.long) % course.long;
    const { left, right } = m.cutDrawn(map, old.id, from, to);
    assert.deepEqual([left.id, left.closed, right, map.drawn.length], [old.id, false, null, 1]);
    const now = courseFor(left);
    assert.ok(!now.closed && Math.abs(now.long - (course.long - gone)) < 0.2, `${now.long} of ${course.long}`);
    assert.ok(strays(now, course) < 0.12);
    const middle = course.at(from + gone / 2);
    assert.ok(now.near(middle.x, middle.z).distance > gone * 0.4, "nothing is left where it was rubbed out");
  }
  const map = newMap();
  const ring = line(map, [[-8, 0], [0, -8], [8, 0], [0, 8]], { closed: true });
  assert.equal(m.cutDrawn(map, ring.id, 0, 99).left, null);
});

test("corners stay sharp, wherever the cut is", () => {
  const map = newMap();
  const { id } = line(map, [[-10, 0], [0, 0], [0, 0], [0, 10], [0, 10], [10, 10]]);
  const { left, right } = m.cutDrawn(map, id, 14, 16);
  assert.deepEqual([left, right].map((t) => courseFor(t).corners.length), [1, 1]);
  const other = newMap();
  const at = line(other, [[-10, 0], [0, 0], [0, 0], [0, 10]]);
  const parts = m.cutDrawn(other, at.id, 9, 11);
  assert.deepEqual([parts.left, parts.right].map((t) => courseFor(t).corners.length), [0, 0]);
  assert.ok(strays(courseFor(parts.right), courseFor(at)) < 0.02);
});

test("each side keeps the choices made for its own openings, and no others", () => {
  const map = newMap();
  const { id } = line(map, [[-20, 0], [20, 0]]);
  for (const x of [-14, -6, 8, 15]) road(map, [[x, -9], [x, 9]], { width: 2 });
  linesOf(map, kit);
  m.chooseOpening(map, id, { x: -14, z: 0 }, "closed");
  m.chooseOpening(map, id, { x: 15, z: 0 }, "open");
  const { left, right } = m.cutDrawn(map, id, 17, 21);
  assert.deepEqual(openings(map, left.id), [{ as: "closed", x: -14, choice: true }, { as: "gate", x: -6, choice: false }]);
  assert.deepEqual(openings(map, right.id), [{ as: "gate", x: 8, choice: false }, { as: "open", x: 15, choice: true }]);
  assert.deepEqual([left.choices.length, right.choices.length], [1, 1]);
  // The opening rubbed out with it takes its choice along: what comes near later is new.
  const rest = m.cutDrawn(map, left.id, 3, 9);
  assert.deepEqual([rest.left.choices, rest.right.choices], [[], []]);
  assert.deepEqual(openings(map, rest.right.id), [{ as: "gate", x: -6, choice: false }]);
});

test("rubbed out and joined again it's as it was", () => {
  for (const list of ["drawn", "roads"]) {
    const [cut, join] = list === "drawn" ? [m.cutDrawn, m.joinDrawn] : [m.cutRoad, m.joinRoads];
    const map = newMap();
    const old = list === "drawn" ? line(map, WAVE) : road(map, WAVE);
    const { left, right } = cut(map, old.id, 15, 15.6);
    for (const [a, b] of [[left.id, right.id]]) {
      const done = join(map, a, b);
      const thing = done.drawn ?? done.road;
      assert.deepEqual([thing.id, map[list].length], [old.id, 1]);
      assert.ok(strays(courseFor(thing), courseFor(old)) < 0.25, `${strays(courseFor(thing), courseFor(old))} off`);
      assert.equal(courseFor(thing).corners.length, 0);
    }
  }
});

test("two are joined at the ends that are near each other, whichever way they were drawn", () => {
  const [one, two] = [[[-12, 0], [-6, 1], [0, 0]], [[0.4, 0.2], [6, -1], [12, 0]]];
  for (const [p, q] of [[one, two], [one.toReversed(), two], [one, two.toReversed()], [one.toReversed(), two.toReversed()]]) {
    const map = newMap();
    const [a, b] = [line(map, p, { height: 1.5, name: "First" }), line(map, q, { kind: "hedge", name: "Second" })];
    const { drawn, dirty } = m.joinDrawn(map, a.id, b.id);
    assert.deepEqual([drawn.id, drawn.kind, drawn.height, drawn.name], [a.id, "fence", 1.5, "First"], "it stays what the first one is");
    assert.deepEqual(map.drawn, [drawn]);
    // The first keeps its own way.
    assert.deepEqual(p === one ? drawn.points[0] : drawn.points.at(-1), [-12, 0]);
    assert.ok(Math.abs(courseFor(drawn).long - 24.3) < 0.4);
    assert.ok(dirty.x0 < -12 && dirty.x1 > 12);
  }
});

test("at an angle it stays a corner; far apart it goes straight from one to the other; with itself it closes", () => {
  const map = newMap();
  line(map, [[-10, 0], [0, 0]]);
  line(map, [[0.2, 0.3], [0, 10]]);
  assert.equal(courseFor(m.joinDrawn(map, "line1", "line2").drawn).corners.length, 1);
  line(map, [[8, 10], [16, 10]]);
  const { drawn } = m.joinDrawn(map, "line1", map.drawn.at(-1).id);
  assert.ok(courseFor(drawn).near(4, 10).distance < 1.2);
  const ring = line(map, [[-20, 12], [-10, 12], [-10, 22], [-20, 22]]);
  assert.equal(m.joinDrawn(map, ring.id, ring.id).drawn.closed, true);
  assert.equal(m.joinDrawn(map, ring.id, ring.id), null, "it is already");
  assert.equal(m.joinDrawn(map, ring.id, "nobody"), null);
  // Two halves of a ring: the other ends are near each other too.
  const halves = newMap();
  line(halves, [[-8, 0], [0, -8], [8, 0]]);
  line(halves, [[8.2, 0.2], [0, 8], [-8, 0.3]]);
  assert.equal(courseFor(m.joinDrawn(halves, "line1", "line2").drawn).closed, true);
});

test("what was chosen for the openings of both stays", () => {
  const map = newMap();
  const [a, b] = [line(map, [[-20, 0], [0, 0]]), line(map, [[20, 0], [0.3, 0]])];
  for (const x of [-10, 10]) road(map, [[x, -9], [x, 9]], { width: 2 });
  linesOf(map, kit);
  m.chooseOpening(map, a.id, { x: -10, z: 0 }, "open");
  m.chooseOpening(map, b.id, { x: 10, z: 0 }, "closed");
  const { drawn } = m.joinDrawn(map, a.id, b.id);
  assert.deepEqual(openings(map, drawn.id), [{ as: "open", x: -10, choice: true }, { as: "closed", x: 10, choice: true }]);
});

test("one undo takes a cut or a join back, and the page shows what is there", async () => {
  const map = newMap();
  const { id } = line(map, WAVE);
  road(map, [[0, -12], [0, 12]]);
  const live = await m.openLive(map, { kit, readFile });
  live.everything();
  const before = m.stringifyMap(map);
  const step = (change) => {
    const edit = m.beginEdit(map);
    const shown = live.apply(change());
    return { shown, edit: edit.finish() };
  };
  const cut = step(() => m.cutDrawn(map, id, 8, 12).dirty);
  assert.deepEqual(cut.shown.drawn.map((d) => [d.id, d.parts.length > 0]), [["line1", true], ["line2", true]]);
  const both = m.stringifyMap(map);
  const join = step(() => m.joinDrawn(map, "line1", "line2").dirty);
  assert.deepEqual(join.shown.drawn.map((d) => [d.id, d.parts.length > 0]).sort(), [["line1", true], ["line2", false]]);
  live.apply(join.edit.undo());
  assert.equal(m.stringifyMap(map), both);
  const shown = live.apply(cut.edit.undo());
  assert.equal(m.stringifyMap(map), before);
  assert.deepEqual(shown.drawn.map((d) => [d.id, d.parts.length > 0]).sort(), [["line1", true], ["line2", false]]);
  assert.deepEqual(live.grid.why, new m.WalkGrid(map, kit).why);
});

test("a height set by hand", () => {
  const top = (map, id) => {
    let most = 0;
    for (const { positions } of m.drawnParts(map, kit, id).flat()) for (let i = 1; i < positions.length; i += 3) most = Math.max(most, positions[i]);
    return most;
  };
  for (const [kind, { tall }] of Object.entries(m.DRAWN)) {
    const map = newMap();
    const { id } = line(map, [[-12, 0], [12, 0]], { kind });
    const usual = top(map, id);
    for (const height of [0.6, 1.5, 2]) {
      m.updateDrawn(map, id, { height });
      // Leaves and battlements keep their size: only what is under them grows.
      const more = (top(map, id) - usual) / tall;
      assert.ok(height < 1 ? more < -0.25 : more > (height - 1) * 0.7 && more < (height - 1) * 1.2, `${kind} at ${height}: ${more} of its height more`);
    }
    // No lower and no higher than this.
    m.updateDrawn(map, id, { height: 9 });
    assert.equal(map.drawn[0].height, 2);
    m.updateDrawn(map, id, { height: 0.1 });
    assert.equal(map.drawn[0].height, 0.6);
    // However low, people get through where a path does.
    road(map, [[0, -9], [0, 9]], { width: 2 });
    const grid = new m.WalkGrid(map, kit);
    assert.ok(grid.leads([0, -6], [0, 6], 14), `${kind}: the way through is free`);
    assert.equal(m.openingsOf(map, kit, id).length, 1);
  }
});
