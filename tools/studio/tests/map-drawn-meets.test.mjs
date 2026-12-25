/** What happens where drawn lines meet each other and other things that stand in their way (DRAWN.md, "The rules"). */

import assert from "node:assert/strict";
import test from "node:test";
import * as m from "../lib/map/index.js";
import { linesOf } from "../lib/map/drawnrules.js";
import { bodiesOfPieces } from "../lib/map/drawnbodies.js";
import { eachNode, readAccessor, transformPoint } from "../lib/glb.js";
import { readFile, theKit } from "./map-kit.mjs";

const kit = await theKit();
const near = (a, b, off, text) => assert.ok(Math.abs(a - b) <= off, `${text ?? ""} ${a} isn't ${b}`);
const newMap = (size = 48) => m.newMap({ id: "t", size: [size, size] });
const line = (map, kind, points, fields = {}) => m.addDrawn(map, { kind, points, ...fields }).drawn;
const lineOf = (map, id) => linesOf(map, kit).get(id);
/** Where the runs of a line begin and end, on the ground. */
const ends = (map, id) => lineOf(map, id).strands().map(({ places }) => [places[0], places.at(-1)].map((p) => p.map((v) => Math.round(v * 100) / 100 + 0)));
const hows = (map, id) => lineOf(map, id).runs.map((r) => `${r.start.how} ${r.end.how}`);
const KINDS = Object.keys(m.DRAWN);

/** How many fence posts stand within a quarter of a cell of a place. */
function postsAt(map, x, z) {
  // A post alone, to know how many corners it has.
  const one = newMap();
  line(one, "fence", [[0, 0], [2, 0]]);
  const each = m.drawnParts(one, kit, "line1").flat().find((p) => p.material === "timber").positions.length / 6;
  let n = 0;
  for (const { id } of map.drawn) for (const { material, positions: p, opening } of m.drawnParts(map, kit, id).flat()) {
    if (material === "timber" && !opening) for (let i = 0; i < p.length; i += 3) if (Math.hypot(p[i] - x, p[i + 2] - z) < 0.25) n++;
  }
  return n / each;
}

test("an end that comes near an equal line goes on to it, one that runs a little over it stops there, and they share one post", () => {
  for (const kind of KINDS) for (const [x, z] of [[1, 0.5], [1, 0.1], [1, -0.5], [2.6, 0.4]]) {
    const map = newMap();
    const one = line(map, kind, [[-9, 0], [9, 0]]);
    const two = line(map, kind, [[1, 8], [x, z]]);
    const [[, [ex, ez]]] = ends(map, two.id);
    near(ez, 0, 0.02, `${kind} to ${z}: its end`);
    near(ex, x, 0.4, `${kind} to ${z}: its end`);
    assert.deepEqual(hows(map, two.id), ["free taken"]);
    assert.deepEqual(hows(map, one.id), ["free shared", "taken free"]);
    near(ends(map, one.id)[0][1][0], ex, 0.02, "the post is where it ends");
    if (kind === "fence") assert.equal(postsAt(map, ex, ez), 1);
  }
  // Too far away, or going past it: nothing to do with each other.
  for (const points of [[[1, 8], [1, 1.2]], [[-6, 1.2], [6, 1.2]], [[-6, 0.85], [6, 0.85]]]) {
    const map = newMap();
    line(map, "fence", [[-9, 0], [9, 0]]);
    line(map, "fence", points);
    assert.deepEqual([hows(map, "line1"), hows(map, "line2")], [["free free"], ["free free"]]);
  }
});

test("two ends near each other are one corner, whoever was there first, and three as well", () => {
  for (const kind of KINDS) {
    const map = newMap();
    line(map, kind, [[-9, 0], [0, 0]]);
    line(map, kind, [[0.4, 0.4], [0.5, 8]]);
    assert.deepEqual([hows(map, "line1"), hows(map, "line2")], [["free shared"], ["taken free"]], kind);
    assert.deepEqual(ends(map, "line2")[0][0], [0, 0], "the second one comes to the first");
    line(map, kind, [[8, -0.3], [0.3, -0.3]]);
    assert.deepEqual(hows(map, "line3"), ["free taken"]);
    assert.deepEqual(ends(map, "line3")[0][1], [0, 0]);
    if (kind === "fence") assert.equal(postsAt(map, 0, 0), 1);
  }
  // Both run over: they meet where they cross.
  const map = newMap();
  line(map, "fence", [[-9, 0], [0.5, 0]]);
  line(map, "fence", [[0.1, -0.4], [0.1, 8]]);
  assert.deepEqual([ends(map, "line1")[0][1], ends(map, "line2")[0][0]], [[0.1, 0], [0.1, 0]]);
});

test("where two cross, both go through one post", () => {
  for (const kind of KINDS) {
    const map = newMap();
    line(map, kind, [[-9, -4], [9, 5]]);
    line(map, kind, [[-6, 6], [6, -6]]);
    assert.deepEqual([hows(map, "line1"), hows(map, "line2")], [["free shared", "taken free"], ["free taken", "taken free"]], kind);
    const [[, a]] = ends(map, "line1");
    const [[, b]] = ends(map, "line2");
    near(Math.hypot(a[0] - b[0], a[1] - b[1]), 0, 0.02);
    if (kind === "fence") assert.equal(postsAt(map, ...a), 1);
  }
  // One that crosses itself, and one whose end comes back to its own middle.
  const map = newMap();
  line(map, "fence", [[-8, 0], [0, 0], [5, -3], [2, -7], [-2, -3], [-1, 6]]);
  assert.equal(lineOf(map, "line1").runs.length, 3);
  line(map, "fence", [[-8, 14], [0, 14], [6, 11], [0, 8], [-3, 13.6]]);
  assert.deepEqual(hows(map, "line2"), ["free shared", "taken taken"]);
});

test("a line drawn over another one isn't there twice", () => {
  const map = newMap();
  line(map, "fence", [[-9, 0], [9, 0]]);
  line(map, "fence", [[-4, 0.1], [4, -0.1]]);
  assert.deepEqual(hows(map, "line2"), []);
  m.updateDrawn(map, "line2", { points: [[-4, 6], [-3, 0.5], [-1, 0], [3, 0], [5, 0.5], [6, 6]] });
  assert.deepEqual(hows(map, "line2"), ["free taken", "taken free"]);
  const [[, a], [b]] = ends(map, "line2");
  near(a[1], 0, 0.02);
  near(b[1], 0, 0.02);
  assert.match(m.checkMap(map, kit, new m.WalkGrid(map, kit)).map((p) => p.message).join(), /^(?!.*nothing is left)/s);
});

test("what is weaker ends at the face of what is stronger, and goes on behind it", () => {
  const strong = ["castle_wall", "low_wall", "palisade", "hedge", "fence"];
  strong.forEach((big, i) => {
    for (const kind of strong.slice(i + 1)) for (const slant of [0, 3]) {
      const map = newMap();
      line(map, big, [[-9, 0], [9, 0]]);
      line(map, kind, [[1 - slant, 8], [1 + slant, -8]]);
      assert.deepEqual([hows(map, "line1"), hows(map, "line2")], [["free free"], ["free face", "face free"]], `${kind} through ${big}`);
      const half = m.DRAWN[big].thick / 2;
      for (const [k, [a, b]] of ends(map, "line2").entries()) near(Math.abs((k ? a : b)[1]), half, slant ? 0.4 : 0.26, `${kind} at ${big}: at its face`);
      // One that only comes near ends there too, and what sticks out behind it is gone.
      for (const z of [half + 0.6, 0, -half - 0.5]) {
        m.updateDrawn(map, "line2", { points: [[1, 8], [1, z]] });
        assert.deepEqual(hows(map, "line2"), ["free face"], `${kind} to ${z} at ${big}`);
        near(ends(map, "line2")[0][1][1], half, 0.26);
      }
    }
  });
});

test("a line goes through where the stronger one is open, and ends at a gate's post", () => {
  const map = newMap();
  line(map, "castle_wall", [[-14, 0], [14, 0]]);
  line(map, "fence", [[0, 9], [0, -9]]);
  assert.equal(hows(map, "line2").length, 2);
  m.addRoad(map, { points: [[0, 12], [0, -12]], width: 4 });
  assert.deepEqual(hows(map, "line2"), ["free free"], "along the path, through the gate");
  // Of its own kind: beside a gate its post is there already.
  const other = newMap();
  line(other, "fence", [[-9, 0], [9, 0]]);
  line(other, "fence", [[2, 8], [1.9, 0.4]]);
  m.addRoad(other, { points: [[0, 9], [0, -9]], width: 3 });
  assert.deepEqual(hows(other, "line2"), ["free taken"]);
  const [o] = m.openingsOf(other, kit, "line1");
  near(ends(other, "line2")[0][1][0], o.x + o.width / 2, 0.05);
  assert.equal(postsAt(other, o.x + o.width / 2, 0), 0, "no second post beside the gate's own");
  // In the middle of the gap there is nothing to come to.
  m.updateDrawn(other, "line2", { points: [[0, 8], [0, 0.4]] });
  assert.deepEqual(hows(other, "line2"), ["free free"]);
});

test("nothing jumps to and fro while an end is pulled slowly over another line", () => {
  for (const [big, kind] of [["fence", "fence"], ["castle_wall", "castle_wall"], ["low_wall", "fence"], ["castle_wall", "hedge"], ["palisade", "palisade"]]) for (const slant of [0, 0.7]) {
    const map = newMap();
    line(map, big, [[-12, 1], [-4, -1], [4, 1], [12, 0]]);
    line(map, kind, [[0, 9], [0, 8]]);
    const states = [];
    let last = null;
    for (let z = 5; z >= -6; z -= 0.05) {
      m.updateDrawn(map, "line2", { points: [[0, 9], [(5 - z) * slant, z]] });
      const now = hows(map, "line2").join();
      const end = ends(map, "line2").at(-1)[1];
      if (states.at(-1) !== now) states.push(now);
      if (last) assert.ok(Math.hypot(end[0] - last[0], end[1] - last[1]) < m.DRAWN[big].thick + 1.4, `${kind} at ${big}: ${last} ${end}`);
      last = end;
    }
    // Free, joined, and through it.
    assert.equal(states.length, 3, `${kind} at ${big}: ${states.join(" > ")}`);
  }
});

test("nobody slips through where lines meet", () => {
  for (const [big, kind] of [["fence", "fence"], ["castle_wall", "fence"], ["low_wall", "hedge"], ["palisade", "low_wall"], ["hedge", "hedge"]]) {
    const map = newMap();
    // A yard of two lines: one round three sides, the other across its open one.
    line(map, big, [[-7.3, 6.2], [-7.6, -5.4], [-7.6, -5.4], [6.4, -6.1], [6.4, -6.1], [7.2, 6.8]]);
    line(map, kind, [[-6.9 + m.DRAWN[big].thick / 2, 4.9], [6.5 - m.DRAWN[big].thick / 2, 3.6]]);
    map.player_spawn = [-20, -20];
    const grid = new m.WalkGrid(map, kit);
    assert.equal(grid.reachable(-20, -20)[grid.index(0, 0)], -1, `${kind} at ${big}`);
  }
});

test("the same lines give the same result, however they came to be", () => {
  const map = newMap();
  line(map, "castle_wall_low", [[-12, -8], [12, -8]]);
  line(map, "fence", [[0, 8], [0, 1]]);
  line(map, "fence", [[-9, 0], [9, 0]]);
  line(map, "fence", [[4, 7], [4, -6]]);
  for (let i = 0; i < 12; i++) {
    m.updateDrawn(map, "line2", { points: [[0, 8], [i / 3 - 2, 1.5 - i / 6]] });
    m.updateDrawn(map, "line1", { points: [[-12, -8 + i / 2], [12, -8]] });
    if (i === 6) m.addRoad(map, { points: [[2, 9], [1, -14]] });
    linesOf(map, kit);
  }
  const fresh = m.parseMap(m.stringifyMap(map));
  for (const { id } of map.drawn) {
    assert.equal(lineOf(map, id).state, lineOf(fresh, id).state);
    assert.deepEqual(lineOf(map, id).cells, lineOf(fresh, id).cells);
    assert.deepEqual(m.drawnParts(map, kit, id), m.drawnParts(fresh, kit, id));
  }
});

// ---------------------------------------------------------------- houses and other pieces

/** How far a place is from what a piece's model shows at the height of a fence, in the model's own space. */
async function wallsOf(id) {
  await kit.need([id]);
  const glb = kit.models.get(id);
  const cut = [];
  eachNode(glb.json, (node, matrix) => {
    if (node.mesh === undefined) return;
    for (const { attributes, indices } of glb.json.meshes[node.mesh].primitives) {
      const p = readAccessor(glb, attributes.POSITION);
      const order = readAccessor(glb, indices);
      for (let i = 0; i < order.length; i += 3) {
        const at = [0, 1, 2].map((k) => transformPoint(matrix, p[order[i + k] * 3], p[order[i + k] * 3 + 1], p[order[i + k] * 3 + 2]));
        const on = at.flatMap((a, k) => {
          const b = at[(k + 1) % 3];
          const t = (0.9 - a[1]) / (b[1] - a[1]);
          return a[1] < 0.9 !== b[1] < 0.9 ? [[a[0] + (b[0] - a[0]) * t, a[2] + (b[2] - a[2]) * t]] : [];
        });
        if (on.length === 2) cut.push(on);
      }
    }
  });
  return (x, z) => Math.min(...cut.map(([a, b]) => {
    const [rx, rz] = [b[0] - a[0], b[1] - a[1]];
    const t = Math.max(0, Math.min(1, ((x - a[0]) * rx + (z - a[1]) * rz) / (rx * rx + rz * rz || 1)));
    return Math.hypot(x - a[0] - rx * t, z - a[1] - rz * t);
  }));
}

test("a fence that runs into a house or tower ends at its wall, as the model has it, and goes on behind it", async () => {
  const houses = [...kit.pieces.values()].filter((p) => m.sortOf(p) === "Buildings" || /^(tower|castle_(keep|hall)|gatehouse$)/.test(p.id)).filter((p) => p.id !== "pavilion");
  assert.ok(houses.length > 20);
  for (const { id } of houses) {
    const far = await wallsOf(id);
    for (const yaw of [0, 90, 25]) for (const at of [0, 0.8]) {
      const map = newMap(72);
      m.addPiece(map, { piece: id, x: 0, z: 0, yaw });
      line(map, "fence", [[-22, at], [22, at + 2]]);
      assert.deepEqual(hows(map, "line1"), ["free face", "face free"], `${id} ${yaw}`);
      const [[, a], [b]] = ends(map, "line1");
      for (const [x, z] of [a, b]) {
        const [px, pz] = m.turn(x, z, -yaw);
        // Half a post is 0.14: it touches the wall, or the frame of a door beside it.
        assert.ok(far(px, pz) < 0.33, `${id}, turned ${yaw}: ${far(px, pz)} from its wall`);
      }
    }
  }
});

test("thick walls go in until no gap is left, slanting ones and at round towers too", () => {
  for (const [piece, kind, points] of [["tower_red", "castle_wall_low", [[-14, 0], [14, 1]]], ["house_red", "castle_wall_low", [[-14, 14], [14, -14]]], ["tower_blue", "low_wall", [[-14, 5], [14, 0]]], ["house_red", "hedge", [[-10, 12], [10, -10]]]]) {
    const map = newMap();
    m.addPiece(map, { piece, x: 0, z: 0 });
    const { id } = line(map, kind, points);
    const [, body] = [0, bodiesOfPieces(map, kit)[0]];
    const l = lineOf(map, id);
    assert.deepEqual(hows(map, id), ["free face", "face free"]);
    for (const [k, run] of l.runs.entries()) {
      const p = l.course.at(k ? run.from : run.to);
      for (const o of [-l.half, l.half]) assert.ok(body.far(p.x - p.dz * o, p.z + p.dx * o) < 0, `${kind} at ${piece}`);
    }
  }
});

test("trees, lamps and what stands on a roof aren't in the way, and a house that is moved away leaves the line whole", async () => {
  const map = newMap();
  line(map, "fence", [[-20, 0], [20, 0]]);
  for (const [i, piece] of ["tree_green_m", "bush_green", "lamp_post", "crate", "flowers_red", "stairs_1"].entries()) m.addPiece(map, { piece, x: i * 5 - 14, z: 0 });
  m.addPiece(map, { piece: "house_red", x: 0, z: 0, y: 8 });
  assert.equal(hows(map, "line1").length, 1);
  const { piece } = m.addPiece(map, { piece: "house_red", x: 0, z: 0 });
  assert.equal(hows(map, "line1").length, 2);
  const live = await m.openLive(map, { kit, readFile });
  live.everything();
  const changes = live.apply(m.updatePiece(map, piece.id, { z: 12 }));
  assert.deepEqual(changes.drawn.map((d) => d.id), ["line1"], "and the page is told");
  assert.equal(hows(map, "line1").length, 1);
});

test("a fence goes on to a fence that is a piece, and takes its posts", () => {
  const map = newMap();
  m.addPiece(map, { piece: "fence_8", x: 0, z: 0 });
  line(map, "fence", [[4.4, 0.3], [12, 2]]);
  line(map, "fence", [[1, 8], [1, 0.5]]);
  line(map, "fence", [[-2.1, 8], [-1.9, -8]]);
  assert.deepEqual([hows(map, "line1"), hows(map, "line2"), hows(map, "line3")], [["taken free"], ["free shared"], ["free taken", "taken free"]]);
  assert.deepEqual([ends(map, "line1")[0][0], ends(map, "line2")[0][1]], [[4, 0], [1, 0]]);
  assert.deepEqual([postsAt(map, 4, 0), postsAt(map, 1, 0), postsAt(map, -2, 0)], [0, 1, 0]);
});
