/** The ground raised and lowered on a map with ramps, raised paths and drawn paths: only what lies there is worked out anew, and it's as if all of it had been. */

import assert from "node:assert/strict";
import test from "node:test";
import { climbsOf } from "../lib/map/drawnclimbs.js";
import * as m from "../lib/map/index.js";
import { bareSurfaceOf, surfaceOf } from "../lib/map/surface.js";
import { theKit } from "./map-kit.mjs";

const kit = await theKit();
await kit.needFloors(m.newMap({ id: "t" }));

const level = (size = [56, 56]) => Object.assign(m.newMap({ id: "t", size }), { player_spawn: [0, 20] });
/** Level ground with a cliff along z = 0: what lies north of it is higher. */
const atCliff = (high = 2) => {
  const map = level();
  m.setWhere(map, (x, z) => z, high);
  return map;
};
const box = (x0, z0, x1, z1) => (x, z) => Math.max(x0 - x, x - x1, z0 - z, z - z1);
const spot = (x, z, radius = 2) => ({ x, z, radius, shape: "round" });

/** Everything a surface says, as something to compare. */
function said(surface) {
  const region = (r) => r && `${r.look} ${r.owner}`;
  const { heights, ground, paint, grounds, owner, walled, railed, rocky, trails, infos, boxes } = surface;
  return {
    heights, ground, paint, grounds, owner, walled, railed, rocky, trails, infos: [...infos], boxes: [...boxes], regions: surface.regions.map(region),
    things: surface.things.map(({ list, id, key, record, raised }) => ({ list, id, key, record, raised })),
    cuts: [...surface.cuts].map(([i, { down, drop, halves }]) => [i, down, drop, halves.map((half) => ({ ...half, region: region(half.region) }))]),
    edges: surface.edges.map((edge) => ({ ...edge, region: region(edge.region), lower: region(edge.lower) })),
  };
}

/** Whether what is known about a map by now is what somebody finds out who sees it for the first time. */
function asFresh(map, what) {
  // The same map, but nothing is remembered about it.
  const other = { ...map };
  const [climbs, fresh] = [climbsOf(map), climbsOf(other)];
  assert.equal(climbs.sign, fresh.sign, `${what}: stairs`);
  assert.deepEqual([[...climbs.spans], climbs.missed], [[...fresh.spans], fresh.missed], `${what}: where paths lead`);
  for (const [name, of] of [["the ground alone", bareSurfaceOf], ["with paths", surfaceOf]]) {
    const [now, wanted] = [said(of(map)), said(of(other))];
    for (const key of Object.keys(wanted)) assert.deepEqual(now[key], wanted[key], `${what}: ${key}, ${name}`);
  }
}

/** Raises and lowers the ground at places, one after the other, and looks each time. */
function sculpted(map, places, what) {
  asFresh(map, what);
  for (const [x, z, by, radius = 2] of places) {
    m.sculpt(map, spot(x, z, radius), by);
    asFresh(map, `${what}, raised by ${by} at ${x} ${z}`);
  }
}

test("ramps: the ground beside them, under them and at their ends", () => {
  const map = atCliff();
  const { ramp } = m.addRamp(map, { kind: "earth", from: [-8, 6], to: [-8, -1], width: 3, ground: "dirt" });
  // Two of rock side by side: the first one's paint ends beside its rock, not on that of the second.
  m.addRamp(map, { kind: "rock", from: [8, 5], to: [8, -1], width: 3, ground: "dirt" });
  m.addRamp(map, { kind: "rock", from: [11, 5], to: [11, -1], width: 3, ground: null });
  // Its foot lies on the first one, so it goes up and down with that.
  const { ramp: third } = m.addRamp(map, { kind: "earth", from: [-8, 3], to: [2, -2], width: 2, ground: "sand" });
  sculpted(map, [
    [20, 20, 0.4], [-11, 3, 0.7], [-8, 2, 0.9], [-8, 7, 0.6], [-8, 7, -1.2], [-8, -3, 0.8], [8, 6, 0.5], [8, -2, -0.6], [10, 3, 0.3], [2, -3, 1], [20, 20, -0.4],
  ], "ramps");
  m.paintGround(map, spot(20, 20), "sand");
  asFresh(map, "with a ground more");
  m.paintGround(map, spot(-8, 8, 3), "sand");
  asFresh(map, "painted over the foot");
  // One that lies over the foot of the first: that keeps the height it had before this one came.
  m.addRamp(map, { kind: "earth", from: [-14, 6], to: [-3, 6], width: 3, ground: "dirt", low: 0, high: 3 });
  sculpted(map, [[20, 20, 0.3], [-3, 10, 0.4]], "one across the foot");
  m.updateRamp(map, third.id, { width: 4, to: [3, -4] });
  asFresh(map, "a wider one");
  m.removeRamp(map, ramp.id);
  asFresh(map, "one less");
  map.ramps.reverse();
  m.sculpt(map, spot(4, 2), 0.3);
  asFresh(map, "laid the other way round");
});

test("masonry: beside a raised path, before its ends and at built cliffs", () => {
  const map = level();
  m.addRaised(map, { points: [[-10, 0], [6, 0], [12, 6]], level: 2, width: 3, rail: "parapet", start: { kind: "stairs" }, end: { kind: "ramp" } });
  sculpted(map, [[20, -20, 0.5], [0, 3, 0.4], [0, 3, 0.4], [-16, 0, 0.6], [15, 9, -0.7], [0, 0, 3]], "a raised path");

  // Its end looks for level ground across a ditch, and finds as much as there is right at its end: nothing is built there, but it has looked.
  const ditch = level();
  m.setWhere(ditch, box(5, -8, 13, 8), -8);
  m.addRaised(ditch, { points: [[-6, 0], [4, 0]], level: 0, width: 3, start: { kind: "wall" }, end: { kind: "stairs" } });
  assert.ok(!bareSurfaceOf(ditch).regions.some(({ kind }) => kind !== "flat"));
  sculpted(ditch, [[15, 0, -1.2], [15, 0, 0.8], [11, 0, 5]], "a path that ends at a ditch");

  const built = level();
  m.setWhere(built, box(-4, -4, 4, 4), 2);
  m.setWhere(built, box(4, 0, 5, 5), 2);
  m.setWhere(built, box(5, 1, 6, 5), 2);
  m.paintRock(built, { x: 0, z: 0, radius: 9, shape: "square" }, "castle_stone");
  sculpted(built, [[20, 20, 0.5], [0, 6, 0.3], [6.5, -1.5, 0.4, 1], [0, 0, 0.5]], "a built cliff");
  m.paintRock(built, { x: -4, z: -4, radius: 3, shape: "square" }, built.cliffs[0]);
  asFresh(built, "a corner of natural rock");
  m.paintRock(built, { x: 0, z: 0, radius: 9, shape: "square" }, built.cliffs[0]);
  asFresh(built, "no longer built");
});

test("drawn paths: each looks again where the ground, water, a bridge or the stairs of another one changed", () => {
  const map = atCliff();
  for (const x of [-16, -4, 8]) m.addRoad(map, { points: [[x, 12], [x, -12]], width: 3, ground: x < 0 ? "cobble" : "dirt" });
  sculpted(map, [[22, 22, 0.4], [-16, 0, 0.5], [-16, 3, 0.7], [8, -2, 1.2], [8, 6, 0.8], [-4, 4, -0.6]], "three paths");

  // The second one crosses where the first has its stairs. When those go, it needs its own.
  const two = atCliff();
  m.addRoad(two, { points: [[0, 12], [0, -12]], width: 5 });
  m.addRoad(two, { points: [[-6, 8], [1, 1], [1, -8]], width: 2 });
  asFresh(two, "two at one place");
  const before = climbsOf(two).filter(({ by }) => by === "path2").length;
  m.updateRoad(two, "path1", { points: [[-20, 12], [-20, -12]] });
  asFresh(two, "the first one moved away");
  assert.ok(climbsOf(two).filter(({ by }) => by === "path2").length > before, "the second one has stairs of its own now");
  two.roads = [...two.roads].reverse();
  m.sculpt(two, spot(22, 22), 0.2);
  asFresh(two, "the other one first");
  m.removeRoad(two, "path1");
  asFresh(two, "one path less");

  // Water at the foot of the step: no stairs lead out of that. First it's there, then it sinks, and the ground stays as it is. It's a strip too narrow for
  // a bridge, or that would be what changed.
  const wet = atCliff();
  const a = m.area(wet);
  for (let x = -6; x < 6; x++) m.setCorners(wet, -a.z0 * a.w + x - a.x0, -0.7, -0.7, 0.35, 0.35);
  m.addRoad(wet, { points: [[0, 9], [0, -12]], width: 3 });
  const { water } = m.digPond(wet, m.disc(20, 20, 4), { level: -0.3 });
  asFresh(wet, "with a pond far away");
  assert.equal(climbsOf(wet).length, 1);
  for (let x = -6; x < 6; x++) wet.wet[-a.z0 * a.w + x - a.x0] = 1;
  m.dirty(-6, 0, 6, 1, "water");
  asFresh(wet, "with water before the step");
  assert.equal(climbsOf(wet).length, 0);
  m.updateWater(wet, water.id, { level: -1.5 });
  asFresh(wet, "with less water");
  assert.equal(climbsOf(wet).length, 1);

  // A raised path over the step.
  const over = atCliff();
  m.addRamp(over, { kind: "earth", from: [-20, 8], to: [-20, -1], width: 3, ground: "dirt" });
  m.addRoad(over, { points: [[0, 12], [0, -12]], width: 3 });
  asFresh(over, "a path");
  m.addRaised(over, { points: [[-6, 0], [6, 0]], level: 4, width: 5, start: { kind: "wall" }, end: { kind: "wall" } });
  asFresh(over, "under a raised one");

  // Somebody's own stairs lead up there; then they're moved in place, as the page does it.
  const own = atCliff();
  m.addRoad(own, { points: [[0, 12], [0, -12]], width: 3 });
  assert.equal(climbsOf(own).length, 1);
  const { piece } = m.addPiece(own, { piece: "stairs_2", x: 0, z: 1 });
  asFresh(own, "with somebody's stairs");
  m.updatePiece(own, piece.id, { x: 20 });
  asFresh(own, "with those moved away");
  assert.equal(climbsOf(own).length, 1);
});

test("many small edits, one after the other", () => {
  let state = 11;
  const random = (from, to) => from + (to - from) * ((state = (state * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  const map = atCliff(3);
  m.addRamp(map, { kind: "earth", from: [-18, 8], to: [-18, -1], width: 3, ground: "dirt" });
  m.addRamp(map, { kind: "rock", from: [-10, 7], to: [-10, -1], width: 3, ground: "dirt" });
  m.addRaised(map, { points: [[14, 6], [14, -6]], level: 3, width: 3, start: { kind: "stairs" }, end: { kind: "join" } });
  m.addRoad(map, { points: [[0, 14], [0, -14]], width: 3, ground: "cobble" });
  m.addRoad(map, { points: [[-20, 10], [6, 9], [7, -12]], width: 3 });
  for (let k = 0; k < 60; k++) {
    m.sculpt(map, spot(random(-24, 24), random(-10, 14), random(1, 4)), random(-1, 1));
    if (k % 7 === 3) m.updateRoad(map, "path2", { points: [[-20, 10], [6, 9], [random(4, 9), -12]] });
    asFresh(map, `edit ${k}`);
  }
});

test("what lies elsewhere is taken over, not worked out again", () => {
  const map = atCliff(3);
  m.addRamp(map, { kind: "earth", from: [-18, 8], to: [-18, -1], width: 3, ground: "dirt" });
  // It lies over the foot of the first one, which began there before.
  m.addRamp(map, { kind: "earth", from: [-24, 8], to: [-13, 8], width: 3, ground: "dirt", low: 0, high: 3 });
  m.addRaised(map, { points: [[14, 6], [14, -6]], level: 3, width: 3, start: { kind: "stairs" }, end: { kind: "join" } });
  for (const x of [-6, 2]) m.addRoad(map, { points: [[x, 12], [x, -12]], width: 3 });
  m.paintGround(map, spot(22, 14), "sand");
  const before = bareSurfaceOf(map);
  surfaceOf(map);
  // Paths look at the ground through this.
  const { prototype } = before.constructor;
  const { ownHeight } = prototype;
  let looks = [];
  prototype.ownHeight = function (x, z) {
    looks.push(x);
    return ownHeight.call(this, x, z);
  };
  try {
    m.sculpt(map, spot(22, 22), 0.5);
    const now = bareSurfaceOf(map);
    climbsOf(map);
    assert.notEqual(now, before);
    assert.ok(now.laid.every((one, i) => one === before.laid[i]) && now.edges === before.edges && now.owner === before.owner, "ramps and masonry");
    assert.equal(looks.length, 0, "no path looks again");
    m.sculpt(map, spot(3, 2), 0.5);
    climbsOf(map);
    assert.ok(looks.length > 0 && looks.every((x) => x > -2), "only the path beside it does");
    looks = [];
    const { ground, heights } = bareSurfaceOf(map);
    m.paintGround(map, spot(22, 22), "sand");
    climbsOf(map);
    assert.ok(bareSurfaceOf(map).ground === ground && bareSurfaceOf(map).heights === heights, "paint changes no heights");
    assert.equal(looks.length, 0);
  } finally {
    prototype.ownHeight = ownHeight;
  }
});
