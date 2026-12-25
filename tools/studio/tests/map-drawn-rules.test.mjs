/** What happens where a drawn line meets a path (DRAWN.md, "The rules"). */

import assert from "node:assert/strict";
import test from "node:test";
import * as m from "../lib/map/index.js";
import { linesOf } from "../lib/map/drawnrules.js";
import { theKit } from "./map-kit.mjs";

const kit = await theKit();
const near = (a, b, off, text) => assert.ok(Math.abs(a - b) <= off, `${text ?? ""} ${a} isn't ${b}`);
const newMap = (size = 48) => m.newMap({ id: "t", size: [size, size] });
const fence = (map, fields = {}) => m.addDrawn(map, { kind: "fence", points: [[-12, 0], [12, 0]], ...fields }).drawn;
const path = (map, x, fields = {}) => m.addRoad(map, { points: [[x, -8], [x, 8]], ...fields }).road;
const all = (map, id = "line1") => m.openingsOf(map, kit, id);

test("what a path makes of each kind of line", () => {
  const want = {
    fence: ["gate", "open"], palisade: ["gate", "open"], low_wall: ["open", "arch"], hedge: ["open", "arch"], hedge_roses: ["open", "arch"], hedge_violet: ["open", "arch"],
    castle_wall: ["gate", "gate"], castle_wall_low: ["gate", "gate"],
  };
  assert.deepEqual(Object.keys(want).sort(), Object.keys(m.DRAWN).sort());
  for (const [kind, [narrow, wide]] of Object.entries(want)) for (const [width, as] of [[2, narrow], [3, narrow], [4, wide], [6, wide]]) {
    const map = newMap();
    const { id } = fence(map, { kind });
    assert.deepEqual(all(map, id), [], "whole without a path");
    path(map, 1, { width });
    const [o, ...more] = all(map, id);
    assert.equal(more.length, 0);
    assert.deepEqual([o.as, o.by, o.choice], [as, "roads path1", false], `${kind}, ${width} wide`);
    near(o.x, 1, 0.01, "in the path's middle");
    near(o.z, 0, 0.01);
    assert.ok(o.width >= width - 0.01 && o.width <= Math.max(width + 0.8, 2.41), `${kind}: ${o.width} for a path ${width} wide`);
    near(Math.abs(o.dir[0]), 1, 1e-6, "square to the path");
  }
});

test("a crossing is found wherever it lies, also right on the points of both, and once", () => {
  for (const [ax, az] of [[0, 0], [-1, 0], [1, 1], [0.5, 0.25]]) for (const bend of [0, 1, 2.5]) for (const closed of [false, true]) {
    const map = newMap();
    m.addDrawn(map, { kind: "fence", points: [[-8, 0], [0, bend], [8, 0], ...(closed ? [[0, 14]] : [])], closed });
    m.addRoad(map, { points: [[ax, -8 + az], [ax, bend], [ax, 6 + az]], width: 3 });
    assert.deepEqual(all(map).map((o) => o.as), ["gate"], `${[ax, az, bend, closed]}`);
  }
});

test("a line along the edge of a path stays, and its corner opens no further than where it goes on beside the path", () => {
  const map = newMap();
  fence(map, { points: [[-12, 0], [0, 0], [0, 0], [0, 12]] });
  m.addRoad(map, { points: [[-1.2, -10], [-1.2, 14]], width: 3 });
  const [o, ...more] = all(map);
  assert.equal(more.length, 0);
  near(o.s + o.width / 2, 12, 0.01);
});

test("take the path away or stop it before the line, and the line is whole again", () => {
  const map = newMap();
  fence(map);
  path(map, 0);
  assert.equal(all(map).length, 1);
  m.updateRoad(map, "path1", { points: [[0, -8], [0, -3]] });
  assert.equal(all(map).length, 0);
  // It opens as soon as the path's edge is at it, not only its middle.
  m.updateRoad(map, "path1", { points: [[0, -8], [0, -1.4]] });
  assert.equal(all(map).length, 1);
  m.removeRoad(map, "path1");
  assert.equal(all(map).length, 0);
});

test("a slanting path gets as much room as it needs", () => {
  const map = newMap();
  fence(map);
  m.addRoad(map, { points: [[-8, -8], [8, 8]], width: 3 });
  const [o] = all(map);
  near(o.width, 3 * Math.SQRT2, 0.45, "at 45 degrees");
  near(o.x, 0, 0.05);
  // A path along the fence doesn't take all of it.
  m.updateRoad(map, "path1", { points: [[-11, -1], [11, 1]] });
  assert.ok(all(map).reduce((sum, q) => sum + q.width, 0) < 10);
});

test("two that would touch are one, and as wide as both", () => {
  const map = newMap();
  fence(map);
  path(map, -2, { width: 2 });
  path(map, 2, { width: 2 });
  assert.deepEqual(all(map).map((o) => Math.round(o.x)), [-2, 2]);
  m.updateRoad(map, "path2", { points: [[0.5, -8], [0.5, 8]] });
  const [one, ...none] = all(map);
  assert.equal(none.length, 0);
  near(one.width, 4.5, 0.1);
  assert.equal(one.as, "open", "together they are too wide for a gate");
});

test("near a corner or an end it moves over, or takes the end with it", () => {
  const corner = (x) => {
    const map = newMap();
    fence(map, { points: [[-12, 0], [0, 0], [0, 0], [0, 12]] });
    m.addRoad(map, { points: [[x, -8], [x, 4]], width: 2 });
    return all(map);
  };
  for (let x = -6; x <= -0.2; x += 0.1) for (const o of corner(x)) {
    const free = 12 - (o.s + o.width / 2);
    assert.ok(Math.abs(free) < 0.01 || free >= 0.49, `path at ${x}: ${free} of the fence left before the corner`);
  }
  const map = newMap();
  fence(map);
  path(map, 11.6);
  const line = linesOf(map, kit).get("line1");
  assert.equal(line.runs.length, 1, "no scrap of fence is left beyond the path");
  near(line.runs[0].to, 24 - 1.9, 0.1);
  assert.deepEqual(all(map)[0].can, ["open", "closed"], "without its other side it can't be a gate");
});

test("a person's choice holds, goes along with its opening, and can be taken back", () => {
  const map = newMap();
  fence(map);
  path(map, -4);
  path(map, 5);
  assert.ok(m.chooseOpening(map, "line1", { x: 5, z: 1 }, "open").drawn);
  assert.deepEqual(all(map).map((o) => [o.as, o.choice]), [["gate", false], ["open", true]]);
  // The path is pulled along the fence, far beyond where the choice was made.
  for (let x = 5; x <= 10; x += 0.25) m.updateRoad(map, "path2", { points: [[x, -8], [x, 8]] });
  assert.deepEqual(all(map).map((o) => o.as), ["gate", "open"]);
  near(map.drawn[0].choices[0].x, 10, 0.2);
  // The whole fence is moved, with its choices.
  for (const list of ["drawn", "roads"]) for (const { id } of map[list]) m.moveDrawn(map, list, id, ([x, z]) => [-z, x]);
  assert.deepEqual(all(map).map((o) => o.as), ["gate", "open"]);
  // It is in the file.
  assert.deepEqual(all(m.parseMap(m.stringifyMap(map))).map((o) => o.as), ["gate", "open"]);
  const { x, z } = all(map)[1];
  for (const as of ["arch", "closed", "gate"]) {
    m.chooseOpening(map, "line1", { x, z }, as);
    assert.deepEqual([all(map)[1].as, map.drawn[0].choices.length], [as, 1]);
  }
  m.chooseOpening(map, "line1", { x, z }, null);
  assert.deepEqual([all(map)[1].as, map.drawn[0].choices], ["gate", []]);
});

test("a closed opening is a whole fence", () => {
  const map = newMap();
  fence(map);
  const whole = [linesOf(map, kit).get("line1").cells.length, m.drawnParts(map, kit, "line1").flat().reduce((n, p) => n + p.indices.length, 0)];
  path(map, 0);
  m.chooseOpening(map, "line1", { x: 0, z: 0 }, "closed");
  assert.deepEqual([linesOf(map, kit).get("line1").cells.length, m.drawnParts(map, kit, "line1").flat().reduce((n, p) => n + p.indices.length, 0)], whole);
});

test("a painted path opens a line if it plainly leads through", () => {
  const painted = (paint) => {
    const map = newMap();
    fence(map);
    paint(map);
    return all(map).map(({ x, by, as, width }) => [Math.round(x), by, as, Math.round(width)]);
  };
  assert.deepEqual(painted((map) => m.paintPath(map, [[3, -8], [3, 8]], 3, "dirt")), [[3, "paint", "gate", 3]]);
  assert.deepEqual(painted((map) => m.paintPath(map, [[3, -8], [3, 8]], 5, "cobble")), [[3, "paint", "open", 5]]);
  assert.deepEqual(painted((map) => m.paintPath(map, [[3, -8], [3, 0.5]], 3, "dirt")), [], "one that ends there doesn't lead through");
  assert.deepEqual(painted((map) => m.paintPath(map, [[-12, 0], [12, 0]], 3, "dirt")), [], "nor one along it");
  assert.deepEqual(painted((map) => m.paintPath(map, [[0, -14], [0, 14]], 20, "dirt")), [], "a square isn't a path");
  assert.deepEqual(painted((map) => m.paintPath(map, [[3, -8], [3, 8]], 3, "flowers")), [], "nor is what grows");
  // A drawn path over a painted one counts once.
  assert.deepEqual(painted((map) => { m.paintPath(map, [[3, -8], [3, 8]], 3, "dirt"); path(map, 3); }).map(([, by]) => by), ["roads path1"]);
});

test("a raised path opens a line too", () => {
  const map = newMap();
  fence(map, { kind: "castle_wall" });
  m.addRaised(map, { points: [{ x: 0, z: -9 }, { x: 0, z: 9 }], width: 3, height: 1 });
  assert.deepEqual(all(map).map(({ by, as }) => [by, as]), [[`raised ${map.raised[0].id}`, "gate"]]);
});

test("the same map gives the same result, however it came to be", () => {
  const map = newMap();
  fence(map, { kind: "hedge", points: [[-12, -3], [-4, 2], [4, -2], [12, 3]] });
  for (let x = -14; x <= 3; x += 0.7) {
    if (map.roads.length) m.updateRoad(map, "path1", { points: [[x, -9], [x + 1, 9]] });
    else path(map, x);
  }
  m.updateDrawn(map, "line1", { kind: "fence" });
  const again = m.parseMap(m.stringifyMap(map));
  assert.deepEqual(all(again), all(map));
  assert.deepEqual(m.drawnParts(again, kit, "line1"), m.drawnParts(map, kit, "line1"));
});

test("nothing jumps to and fro while a path is moved slowly", () => {
  for (const kind of ["fence", "low_wall", "castle_wall"]) for (const width of [2, 3, 3.4]) {
    const map = newMap();
    fence(map, { kind, points: [[-12, 0], [-2, 2], [6, 2], [6, 2], [6, 12]] });
    path(map, -15, { width });
    const states = [];
    let last = null;
    for (let x = -15; x <= 10; x += 0.05) {
      m.updateRoad(map, "path1", { points: [[x, -9], [x, 5]] });
      const now = all(map).map((o) => o.as).join() || "-";
      if (states.at(-1) !== now) states.push(now);
      const [o] = all(map);
      if (o && last) assert.ok(Math.hypot(o.x - last.x, o.z - last.z) < 0.75, `${kind} ${width}: the gate jumps from ${last.x} to ${o.x}`);
      last = o;
    }
    // Nothing, the end is taken, the gate, the corner, and nothing again; no state comes back soon after it was left.
    assert.ok(states.length <= 9, `${kind}, ${width}: ${states.join(" > ")}`);
    for (let i = 3; i < states.length; i++) assert.ok(!(states[i] === states[i - 2] && states[i - 1] === states[i - 3]), `${kind}, ${width}: ${states.join(" > ")}`);
  }
});

// ---------------------------------------------------------------- walking

test("nobody slips through a line, but a path leads in", () => {
  for (const kind of ["fence", "palisade", "low_wall", "hedge", "castle_wall"]) {
    const map = newMap();
    // Slanting on every side, where a line of cells is thinnest.
    m.addDrawn(map, { kind, points: Array.from({ length: 8 }, (_, i) => [10 * Math.cos((i + 0.3) * (Math.PI / 4)), 10 * Math.sin((i + 0.3) * (Math.PI / 4))]), closed: true });
    map.player_spawn = [-20, -20];
    const grid = new m.WalkGrid(map, kit);
    assert.equal(grid.reachable(-20, -20)[grid.index(0, 0)], -1, `${kind}: closed all round`);
    for (const width of [1, 2, 3, 5]) {
      const { dirty, road } = m.addRoad(map, { points: [[0.5, -20], [0.5, 0]], width });
      grid.update(dirty);
      assert.ok(grid.reachable(-20, -20)[grid.index(0, 0)] > 0, `${kind}: a path ${width} wide leads in`);
      const [o] = m.openingsOf(map, kit, "line1");
      for (let x = Math.ceil(0.5 - width / 2 + 0.3); x + 1 <= 0.5 + width / 2 - 0.3; x++) assert.ok(grid.isFree(x, Math.floor(o.z)), `${kind}: free over the path's width, ${x}`);
      grid.update(m.removeRoad(map, road.id));
      assert.equal(grid.reachable(-20, -20)[grid.index(0, 0)], -1, `${kind}: and closed again`);
    }
  }
});

test("problems say in plain words what can't work", async () => {
  await kit.needFloors(newMap());
  const said = (make) => {
    const map = newMap();
    map.player_spawn = [-20, -20];
    make(map);
    return m.checkMap(map, kit, new m.WalkGrid(map, kit)).filter((p) => /^(drawn|roads):/.test(p.where)).map((p) => `${p.where} ${p.message}`);
  };
  assert.deepEqual(said((map) => { fence(map); path(map, 0); }), []);
  assert.match(said((map) => fence(map, { points: [[1, 1]] })).join(), /^drawn:line1 the fence is only a dot/);
  assert.match(said((map) => fence(map, { points: [[90, 0], [99, 0]], name: "Old fence" })).join(), /^drawn:line1 Old fence lies outside the map/);
  assert.match(said((map) => { fence(map); path(map, 0); m.addPiece(map, { piece: "crate", x: -0.5, z: 0.5, scale: 3 }); }).join(), /drawn:line1 nobody gets through the fence here: something stands in the opening/);
  assert.match(said((map) => { fence(map, { points: [[-1, 0], [1, 0]] }); path(map, 0, { width: 5 }); }).join(), /nothing is left of the fence: a path takes all of it/);
  assert.match(said((map) => { m.addRoad(map, { points: [[0, 2], [0, -2]] }); m.setCells(map, { x: 0, z: -8, radius: 8, shape: "square" }, 5); }).join(), /^roads:path1 the path has no room for a ramp here: the ground rises by 5/);
  assert.match(said((map) => { path(map, 0); m.addPiece(map, { piece: "inn", x: 0, z: 0 }); }).join(), /^roads:path1 something blocks the path here/);
  assert.deepEqual(said((map) => { path(map, 0); m.digStream(map, [[-24, 0], [24, 0]], { width: 4, level: -0.35, depth: 1.4 }); }), []);
  assert.match(said((map) => { path(map, 0); m.digPond(map, m.disc(0, 0, 21), { level: -0.35, depth: 1.4 }); }).join(), /^roads:path1 the path leads into water here, and no bridge fits/);
  assert.match(said((map) => { fence(map, { points: [[-3, 3], [-2.4, -2], [2.4, -2], [3, 3]], choices: [{ x: 0, z: -2, as: "gate" }] }); path(map, 0, { width: 6 }); }).join(), /bends too much here for a gate/);
});
