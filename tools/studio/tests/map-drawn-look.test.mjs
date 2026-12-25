/** What drawn lines look like, on the ground and in the level: measured, since nobody looks at every picture. */

import assert from "node:assert/strict";
import test from "node:test";
import { readGlb } from "../lib/glb.js";
import * as m from "../lib/map/index.js";
import { linesOf } from "../lib/map/drawnrules.js";
import { randomFrom } from "../lib/map/noise.js";
import { assertValid } from "./glb-check.mjs";
import { randomEditor, readFile, smallMap, theKit } from "./map-kit.mjs";

const kit = await theKit();
const KINDS = Object.keys(m.DRAWN);
const newMap = (size = 48) => m.newMap({ id: "t", size: [size, size] });
const hills = () => {
  const map = newMap();
  m.sculpt(map, { x: -8, z: 0, radius: 9, shape: "round" }, 2.4);
  m.sculpt(map, { x: 9, z: 3, radius: 7, shape: "round" }, -1.2);
  return map;
};
const ring = (r, n = 8) => Array.from({ length: n }, (_, i) => [r * Math.cos((i / n) * 2 * Math.PI), r * Math.sin((i / n) * 2 * Math.PI)]);
const COURSES = {
  straight: { points: [[-13, 0], [13, 0]] },
  curved: { points: [[-14, -3], [-6, 3], [2, -3], [8, 4], [14, 0]] },
  tight: { points: [[-6, 0], [0, 0], [1.2, 1], [0, 2], [-6, 2]] },
  corners: { points: [[-10, -8], [-10, -8], [10, -8], [10, -8], [10, 8], [10, 8], [-10, 8], [-10, 8]], closed: true },
  round: { points: ring(8), closed: true },
  short: { points: [[0, 0], [1.3, 0.4]] },
};

/** The feet of a line's square posts, in the order along it: `{x, y, z}`. */
function postsOf(map, id) {
  const found = [];
  for (const part of m.drawnParts(map, kit, id).flat()) {
    if (part.material !== "timber" || part.opening) continue;
    const p = part.positions;
    for (let i = 0; i < p.length; i += 3) {
      const near = found.find((f) => Math.hypot(f.x / f.n - p[i], f.z / f.n - p[i + 2]) < 0.4);
      if (near) Object.assign(near, { x: near.x + p[i], z: near.z + p[i + 2], n: near.n + 1, y: Math.min(near.y, p[i + 1]), top: Math.max(near.top, p[i + 1]) });
      else found.push({ x: p[i], z: p[i + 2], n: 1, y: p[i + 1], top: p[i + 1] });
    }
  }
  const course = m.courseOf(map.drawn.find((d) => d.id === id));
  const along = ({ x, z }) => course.reduce((best, q) => (Math.hypot(q.x - x, q.z - z) < Math.hypot(best.x - x, best.z - z) ? q : best)).s;
  return found.map(({ x, z, n, y, top }) => ({ x: x / n, z: z / n, y, top })).map((p) => ({ ...p, s: along(p) })).sort((a, b) => a.s - b.s);
}

test("every mesh is sound: real numbers, faces turned outwards, and nothing without a size", () => {
  for (const make of [newMap, hills]) for (const kind of KINDS) for (const [name, course] of Object.entries(COURSES)) for (const width of [0, 3, 5]) {
    const map = make();
    const { drawn } = m.addDrawn(map, { kind, ...course });
    if (width) m.addRoad(map, { points: [[1, -14], [0, 14]], width });
    for (const part of m.drawnParts(map, kit, drawn.id).flat()) {
      const { positions: p, normals: n, uvs, colors, indices, material } = part;
      const what = `${kind}, ${name}, ${width}, ${material}`;
      assert.ok([p, n, uvs, colors].every((list) => list.every(Number.isFinite)), what);
      assert.ok(p.length === n.length && uvs.length * 3 === p.length * 2 && colors.length === p.length, what);
      assert.ok(indices.length && indices.every((i) => i * 3 < p.length), what);
      let away = 0;
      for (let i = 0; i < indices.length; i += 3) {
        const [a, b, c] = [indices[i] * 3, indices[i + 1] * 3, indices[i + 2] * 3];
        const [u, v] = [[0, 1, 2].map((k) => p[b + k] - p[a + k]), [0, 1, 2].map((k) => p[c + k] - p[a + k])];
        const cross = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
        if (Math.hypot(...cross) > 1e-4 && cross[0] * n[a] + cross[1] * n[a + 1] + cross[2] * n[a + 2] < -1e-5) away++;
      }
      // Leaves are seen from both sides.
      if (!/leaf|sway/.test(material)) assert.equal(away, 0, `${what}: ${away} faces are turned inwards`);
    }
  }
});

test("posts stand at an even distance, also where the line bends, and one alone at each corner and where a line closes", () => {
  for (const [name, course] of Object.entries(COURSES)) {
    const map = newMap();
    const { drawn } = m.addDrawn(map, { kind: "fence", ...course });
    const posts = postsOf(map, drawn.id);
    const long = m.courseOf(drawn).at(-1).s;
    const gaps = posts.slice(1).map((p, i) => p.s - posts[i].s);
    if (drawn.closed) gaps.push(long - posts.at(-1).s + posts[0].s);
    else assert.ok(posts[0].s < 0.2 && posts.at(-1).s > long - 0.2, `${name}: a post at each end`);
    for (const gap of gaps) assert.ok(gap > Math.min(long, 0.9) && gap < (2 * 7) / 6 + 0.2, `${name}: ${gap}`);
    // From one to the next it only changes a little.
    if (name !== "tight") for (let i = 1; i < gaps.length; i++) assert.ok(gaps[i] / gaps[i - 1] < 1.6 && gaps[i - 1] / gaps[i] < 1.6, `${name}: ${gaps.map((g) => g.toFixed(2))}`);
    if (name === "corners") for (const [x, z] of course.points) assert.equal(posts.filter((p) => Math.hypot(p.x - x, p.z - z) < 0.5).length, 1);
    // No post is built twice in one place: that would flicker.
    const boxes = m.drawnParts(map, kit, drawn.id).flat().filter((p) => p.material === "timber").reduce((n, p) => n + p.positions.length / 3, 0) / posts.length;
    const single = newMap();
    m.addDrawn(single, { kind: "fence", points: [[0, 0], [2, 0]] });
    assert.equal(boxes, m.drawnParts(single, kit, "line1").flat().find((p) => p.material === "timber").positions.length / 6, name);
  }
});

test("posts stay where they are while the end is pulled, and while a gate moves elsewhere", () => {
  const map = newMap();
  const { drawn } = m.addDrawn(map, { kind: "fence", points: [[-16, 0], [-4, 0]] });
  let last = postsOf(map, drawn.id);
  for (let x = -3.75; x <= 16; x += 0.25) {
    m.updateDrawn(map, drawn.id, { points: [[-16, 0], [x, 0]] });
    const now = postsOf(map, drawn.id);
    for (const [i, post] of last.slice(0, -4).entries()) assert.ok(Math.hypot(post.x - now[i].x, post.z - now[i].z) < 0.01, `end at ${x}: post ${i} moved`);
    last = now;
  }
  const { road } = m.addRoad(map, { points: [[6, -8], [6, 8]] });
  for (let x = 6; x < 10; x += 0.25) {
    m.updateRoad(map, road.id, { points: [[x, -8], [x, 8]] });
    for (const [i, post] of last.slice(0, 7).entries()) assert.ok(Math.abs(post.x - postsOf(map, drawn.id)[i].x) < 0.01);
  }
});

test("nothing floats and nothing is sunk, on hills and in hollows", () => {
  for (const kind of KINDS) for (const [name, course] of Object.entries(COURSES)) {
    const map = hills();
    const { drawn } = m.addDrawn(map, { kind, ...course });
    m.addRoad(map, { points: [[1, -14], [0, 14]], width: 3 });
    const { tall } = m.DRAWN[kind];
    for (const [i, parts] of m.drawnParts(map, kit, drawn.id).entries()) {
      // Under each spot of the line there's something that goes into the ground, and something that stands well over it.
      const low = new Map();
      for (const { positions: p, material } of parts) for (let k = 0; k < p.length; k += 3) {
        if (/cut|sway/.test(material)) continue;
        const key = `${Math.round(p[k] / 3)},${Math.round(p[k + 2] / 3)}`;
        const over = p[k + 1] - m.groundHeight(map, p[k], p[k + 2]);
        const had = low.get(key) ?? { low: Infinity, high: -Infinity };
        low.set(key, { low: Math.min(had.low, over), high: Math.max(had.high, over) });
      }
      const all = [...low.values()];
      assert.ok(Math.min(...all.map((s) => s.low)) < -0.1, `${kind}, ${name}, stretch ${i} floats`);
      assert.ok(Math.max(...all.map((s) => s.high)) > tall * 0.6, `${kind}, ${name}, stretch ${i} is sunk`);
      assert.ok(Math.max(...all.map((s) => s.high)) < Math.max(tall * 1.35 + 0.8, 7.4) + 1, `${kind}, ${name}, stretch ${i} is too high: ${Math.max(...all.map((s) => s.high))}`);
    }
  }
  // Posts reach the ground one by one, and stand upright.
  const map = hills();
  const { drawn } = m.addDrawn(map, { kind: "fence", ...COURSES.curved });
  for (const { x, z, y, top } of postsOf(map, drawn.id)) {
    const ground = m.groundHeight(map, x, z);
    assert.ok(y < ground - 0.15 && y > ground - 0.6, `a post at ${x}, ${z} stands ${y - ground} over the ground`);
    assert.ok(Math.abs(top - ground - 1.35) < 0.12);
  }
});

test("battlements stand evenly from one tower to the next, however long the wall is", () => {
  for (const long of [23, 23.6, 24.2, 24.9, 31.3, 40]) {
    const map = newMap(64);
    const { id } = m.addDrawn(map, { kind: "castle_wall_low", points: [[-28, 0], [28, 0]] }).drawn;
    for (const x of [-long / 2, long / 2]) {
      m.addRoad(map, { points: [[x, -6], [x, 6]], width: 3 });
      m.chooseOpening(map, id, { x, z: 0 }, "open");
    }
    // The free places between what stands on top, along one side of the wall between the two gaps.
    const places = m.drawnParts(map, kit, id).flat().filter((p) => p.material === "castle_stone").flatMap(({ positions: p }) => Array.from({ length: p.length / 3 }, (_, i) => [...p.slice(i * 3, i * 3 + 3)]));
    const xs = [...new Set(places.filter(([x, y, z]) => y > 3.4 && z > 0.6 && Math.abs(x) < long / 2).map(([x]) => Math.round(x * 100) / 100))].sort((a, b) => a - b);
    // Its worn edges lie closer together than its two sides.
    const sides = xs.filter((x, i) => i === 0 || x - xs[i - 1] > 0.12);
    const free = [];
    for (let i = 1; i + 1 < sides.length; i += 2) free.push(sides[i + 1] - sides[i]);
    assert.ok(free.length > 6, `${free.length} at ${long}`);
    assert.ok(Math.min(...free) > 0.75 && Math.max(...free) < 1.35, `${long}: ${free.map((v) => v.toFixed(2))}`);
  }
});

test("nobody runs into a gate: over the path's width it's free up to over people's heads", () => {
  for (const kind of KINDS) for (const width of [2, 3, 5]) for (const as of m.AS.slice(0, 3)) for (const slant of [0, 4]) {
    const map = newMap();
    m.addDrawn(map, { kind, points: [[-13, 0], [13, 0]], choices: [{ x: 0, z: 0, as }] });
    m.addRoad(map, { points: [[-slant, -10], [slant, 10]], width });
    const [o] = m.openingsOf(map, kit, "line1");
    assert.equal(o.as, as);
    for (const part of m.drawnParts(map, kit, "line1").flat()) for (let k = 0; k < part.positions.length; k += 3) {
      const [x, y, z] = part.positions.subarray(k, k + 3);
      if (/leaf|sway/.test(part.material) || y > 2.4) continue;
      // An open leaf of a gate hangs at the side.
      const clear = width / 2 - (as === "gate" && part.opening ? 0.75 : 0.25);
      assert.ok(Math.abs(x - o.x) > clear || Math.abs(z) > (part.opening ? 2.2 : 1.5), `${kind}, ${as}, ${width} wide: ${part.material} at ${[x, y, z].map((v) => v.toFixed(2))}`);
    }
  }
});

test("a ring that nothing interrupts has all that a straight one has", () => {
  for (const kind of KINDS) {
    const map = newMap(80);
    const { drawn } = m.addDrawn(map, { kind, points: Array.from({ length: 8 }, (_, i) => [7 * Math.cos(i * 0.785), 7 * Math.sin(i * 0.785)]), closed: true });
    const straight = m.addDrawn(map, { kind, points: [[-22, 20], [22, 20]] }).drawn;
    const [ring, line] = [drawn, straight].map(({ id }) => m.drawnParts(map, kit, id));
    // Rails, battlements and flowers come at every so many posts; and so does the next object.
    const amount = (parts) => Map.groupBy(parts.flat(), (p) => p.material);
    const [there, usual] = [amount(ring), amount(line)];
    for (const [material, parts] of usual) {
      const count = (list) => (list ?? []).reduce((sum, p) => sum + p.indices.length, 0);
      assert.ok(count(there.get(material)) > count(parts) * 0.6, `${kind}: ${count(there.get(material))} of ${material}, a straight one has ${count(parts)}`);
    }
    assert.ok(ring.length > 3, `${kind}: ${ring.length} objects`);
  }
});

test("in stretches short enough that only what hides the player fades, gates by themselves", () => {
  for (const kind of KINDS) {
    const map = newMap(80);
    m.addDrawn(map, { kind, points: [[-35, 0], [-10, 5], [10, -5], [35, 0]] });
    m.addRoad(map, { points: [[0, -10], [0, 10]] });
    const stretches = m.drawnParts(map, kit, "line1");
    assert.ok(stretches.length >= 9, `${kind}: ${stretches.length}`);
    for (const [i, parts] of stretches.entries()) {
      const xs = parts.flatMap((p) => Array.from(p.positions).filter((_, k) => k % 3 === 0));
      assert.ok(Math.max(...xs) - Math.min(...xs) < 11.5, `${kind}, stretch ${i} is ${Math.max(...xs) - Math.min(...xs)} wide`);
      assert.ok(parts.every((p) => p.stretch === i));
    }
    const [o] = m.openingsOf(map, kit, "line1");
    const gates = stretches.filter((parts) => parts[0].opening);
    assert.equal(gates.length, 1);
    assert.deepEqual(gates[0].map((p) => p.opening), gates[0].map(() => ({ x: o.x, z: o.z })));
  }
});

// ---------------------------------------------------------------- at the edge of a cliff

/** Ground that is 2.5 higher in the north, with a cliff along z = 0. */
const cliff = () => {
  const map = newMap();
  for (let z = -24; z < 0; z++) for (let x = -24; x < 24; x++) for (let k = 0; k < 4; k++) map.heights[m.cellIndex(map, x, z) * 4 + k] = 2.5;
  return map;
};
const heightsOf = (parts) => parts.flatMap(({ positions: p }) => Array.from({ length: p.length / 3 }, (_, i) => p[i * 3 + 1]));

test("right at the edge of a cliff a line stands on top, where one can see it, not in the rock", () => {
  for (const kind of KINDS) for (const z of [0, 0.15, -0.6]) {
    const map = cliff();
    const { id } = m.addDrawn(map, { kind, points: [[-8, z], [8, z]] }).drawn;
    const parts = m.drawnParts(map, kit, id).flat();
      assert.ok(Math.max(...heightsOf(parts)) > 3.2, `${kind} at ${z}`);
    // A hedge and a fence don't hang down over the rock, walls do: they are built up from its foot.
    if (/hedge|fence/.test(kind)) assert.ok(Math.min(...heightsOf(parts.filter((p) => !p.material.startsWith("leaves")))) > 2.5 - 1.3, `${kind} at ${z} hangs down`);
  }
  // Farther before it, it stands below.
  const map = cliff();
  const { id } = m.addDrawn(map, { kind: "fence", points: [[-8, 1], [8, 1]] }).drawn;
  assert.ok(Math.max(...heightsOf(m.drawnParts(map, kit, id).flat())) < 2);
});

test("no grass hangs over the rock where a wall stands on its edge, and it's back when the wall goes", async () => {
  const map = cliff();
  const live = await m.openLive(map, { kit, readFile });
  const tufts = (cliffs) => cliffs.flatMap((c) => c.parts).filter((p) => p.material === "fringe_cut").reduce((sum, p) => sum + p.indices.length, 0);
  const all = tufts(live.everything().cliffs);
  const { drawn, dirty } = m.addDrawn(map, { kind: "castle_wall_low", points: [[-10, -1], [10, -1]] });
  const come = live.apply(dirty);
  assert.ok(come.cliffs.length, "the page hears of it");
  // Eight triangles on each of the cells along it.
  assert.equal(all - tufts(live.everything().cliffs), 20 * 24);
  // One that stands farther back leaves the edge alone, and so does what one can see through.
  assert.ok(live.apply(m.updateDrawn(map, drawn.id, { points: [[-10, -4], [10, -4]] })).cliffs.length);
  assert.equal(tufts(live.everything().cliffs), all);
  live.apply(m.removeDrawn(map, drawn.id));
  live.apply(m.addDrawn(map, { kind: "fence", points: [[-10, 0], [10, 0]] }).dirty);
  assert.equal(tufts(live.everything().cliffs), all);
});

// ---------------------------------------------------------------- in the page and in the level

/** What a screen would show of drawn lines, the ground's picture, plants and walking. */
class Screen {
  constructor(live) {
    this.live = live;
    this.drawn = new Map();
    this.take(live.everything());
  }

  take(changes) {
    const { live } = this;
    if (changes.all) {
      this.covers = new Map();
      this.cliffs = new Map();
      this.pictures = live.painter.tiles.map((t) => new Uint8Array(t.width * t.height * 4));
      this.drawn.clear();
    }
    for (const { id, parts } of changes.drawn ?? []) {
      if (parts.length) this.drawn.set(id, parts);
      else this.drawn.delete(id);
    }
    for (const c of changes.covers) this.covers.set(`${c.cx},${c.cz}`, c.parts);
    for (const c of changes.cliffs) this.cliffs[c.parts.length ? "set" : "delete"](`${c.cx},${c.cz}`, c.parts);
    this.paint(changes.pictures);
    if (changes.walk) this.why = live.grid.why.slice();
  }

  paint(rects) {
    const { live } = this;
    for (const rect of rects) {
      const pixels = live.painter.rgba(rect);
      const { width } = live.painter.tiles[rect.tile];
      for (let j = 0; j < rect.h; j++) this.pictures[rect.tile].set(pixels.subarray(j * rect.w * 4, (j + 1) * rect.w * 4), ((rect.y + j) * width + rect.x) * 4);
    }
  }

  differences(other) {
    const same = (a, b) => {
      try {
        assert.deepEqual(a, b);
        return true;
      } catch {
        return false;
      }
    };
    const sorted = (map) => [...map].sort(([a], [b]) => (a < b ? -1 : 1));
    return [
      ...(same(sorted(this.drawn), sorted(other.drawn)) ? [] : ["drawn"]), ...(same(sorted(this.covers), sorted(other.covers)) ? [] : ["covers"]),
      ...(same(sorted(this.cliffs), sorted(other.cliffs)) ? [] : ["cliffs"]),
      ...(this.pictures.every((p, i) => Buffer.compare(p, other.pictures[i]) === 0) ? [] : ["pictures"]), ...(Buffer.compare(this.why, other.why) === 0 ? [] : ["walk"]),
    ];
  }
}

test("while things are drawn, moved and undone, the page shows what it would show if the map were opened anew", async () => {
  const map = smallMap(kit);
  await kit.need(["bridge_wide_6", "stairs_2", ...m.piecesOf(map)]);
  const screen = new Screen(await m.openLive(map, { kit, readFile }));
  const random = randomFrom(11);
  const pick = (list) => list[Math.floor(random() * list.length)];
  const spot = () => [Math.round(random() * 36 - 18), Math.round(random() * 28 - 14)];
  const course = () => Array.from({ length: 2 + Math.floor(random() * 3) }, spot);
  const other = randomEditor(map, kit, 5);
  const edits = {
    addDrawn: () => m.addDrawn(map, { kind: pick(KINDS), points: course(), closed: random() < 0.3 }).dirty,
    addRoad: () => m.addRoad(map, { points: course(), width: pick([1, 2, 3, 5]), ground: pick(m.ROAD.grounds) }).dirty,
    pull: () => {
      const list = pick(["drawn", "roads"]);
      const thing = pick(map[list]);
      return thing && m[list === "drawn" ? "updateDrawn" : "updateRoad"](map, thing.id, { points: thing.points.with(Math.floor(random() * thing.points.length), spot()) });
    },
    choose: () => {
      const line = pick(map.drawn);
      const o = line && pick(m.openingsOf(map, kit, line.id));
      return o && m.chooseOpening(map, line.id, o, pick([null, ...m.AS]));
    },
    move: () => map.drawn.length && m.moveDrawn(map, "drawn", pick(map.drawn).id, ([x, z]) => [x + 1, z - 1]),
    remove: () => {
      const list = pick(["drawn", "roads"]);
      return map[list].length > 3 && m[list === "drawn" ? "removeDrawn" : "removeRoad"](map, pick(map[list]).id);
    },
    other: () => other().dirty,
  };
  const wrong = [];
  const steps = [];
  let last = new Set();
  for (let i = 0; i < 70; i++) {
    const name = i < 4 ? ["addDrawn", "addRoad", "addDrawn", "addRoad"][i] : pick(Object.keys(edits));
    const record = m.beginEdit(map);
    const dirty = edits[name]() || null;
    const step = record.finish();
    if (step) steps.push(step);
    // Now and then its picture follows, in parts, and the next change comes before all of it is there.
    screen.take(screen.live.apply(dirty, { lazy: random() < 0.7 }));
    screen.paint(screen.live.settle({ ms: 0 }));
    if (i % 2) continue;
    while (screen.live.owes) screen.paint(screen.live.settle({ ms: 0 }));
    const now = screen.differences(new Screen(await m.openLive(map, { kit, readFile })));
    for (const what of now) if (!last.has(what)) wrong.push(`${what} after ${name} (${i})`);
    last = new Set(now);
  }
  assert.deepEqual(wrong, []);
  assert.ok(map.drawn.length > 2 && map.roads.length > 2);
  for (const step of steps.slice(-20).reverse()) screen.take(screen.live.apply(step.undo()));
  assert.deepEqual(screen.differences(new Screen(await m.openLive(map, { kit, readFile }))), [], "after undo");
});

test("the ground's picture can follow a path that is moved, in parts: first where it changed most", async () => {
  const map = smallMap(kit);
  const live = await m.openLive(map, { kit, readFile });
  live.everything();
  const { road } = m.addRoad(map, { points: [[-16, -10], [0, 0], [16, 10]], width: 2 });
  const { pictures, floors } = live.apply(m.updateRoad(map, road.id, { points: [[-16, -10], [2, -2], [16, 10]] }), { lazy: true });
  assert.deepEqual(pictures, []);
  assert.ok(floors.length > 0 && live.owes);
  const first = live.settle({ ms: 0, near: [15, 9] });
  assert.ok(first.length === 1 && live.owes);
  const { x0, z0 } = m.pictureTiles(map)[first[0].tile];
  const [x, z] = [x0 + (first[0].x + first[0].w / 2) / 32, z0 + (first[0].y + first[0].h / 2) / 32];
  assert.ok(Math.hypot(x - 15, z - 9) < 8, `${x}, ${z}`);
  let parts = 1;
  while (live.owes) parts += live.settle({ ms: 0 }).length;
  assert.ok(parts > 4);
  // Only what the path can have changed was painted.
  assert.deepEqual([live.settle(), live.settle({ ms: 0 })], [[], []]);
});

test("the level has them: an object for each stretch, a sound file, and the game walks where the editor showed", async () => {
  const map = hills();
  map.player_spawn = [0, 12];
  for (const [i, kind] of KINDS.entries()) m.addDrawn(map, { kind, points: [[-20 + i * 5, -16], [-18 + i * 5, -9], [-20 + i * 5, -2]] });
  m.addDrawn(map, { kind: "fence", points: ring(5).map(([x, z]) => [x, z + 12]), closed: true });
  m.addRoad(map, { points: [[-24, -9], [24, -8]] });
  m.addRoad(map, { points: [[0, 0], [0, 12]], ground: "cobble" });
  const { glb, problems } = await m.exportMap(map, { readFile, kit });
  assert.deepEqual(problems.filter((p) => p.severity === "error"), []);
  const file = assertValid(glb, "drawn");
  const names = file.json.nodes.map((n) => n.name);
  for (const { id } of map.drawn) assert.equal(names.filter((n) => n.startsWith(`drawn_${id}_`)).length, m.drawnParts(map, kit, id).length, id);
  const grid = new m.WalkGrid(map, kit);
  const baked = m.bakeGlb(file, map.grid);
  for (let i = 0; i < grid.why.length; i++) assert.equal(Boolean(baked.blocked[i]), grid.why[i] !== m.WHY.free, `cell ${i}`);
  for (const [x, z] of linesOf(map, kit).get("line9").cells) assert.equal(grid.isFree(x, z), false);
  assert.ok(grid.reachable(0, 12)[grid.index(-22, 2)] > 0, "out of the ring by its gate");
  assert.ok(readGlb(glb));
});

test("a path lies over the paint without changing it, and takes the plants under it away only while it's there", async () => {
  const map = newMap();
  m.paintGround(map, { x: 0, z: 0, radius: 30, shape: "round" }, "grass_lush");
  m.growCover(map);
  const [paint, cover, grounds] = [map.paint.slice(), structuredClone(map.cover), [...map.grounds]];
  const { road } = m.addRoad(map, { points: [[-10, -4], [0, 2], [10, 0]], width: 3, ground: "cobble" });
  assert.deepEqual([map.paint, map.cover, map.grounds], [paint, cover, grounds]);
  for (const { x, z } of m.courseOf(road)) assert.equal(m.groundAt(map, x, z), "cobble");
  assert.equal(m.groundAt(map, 0, 9), "grass_lush");
  const later = m.addRoad(map, { points: [[0, -10], [0, 10]], width: 2, ground: "dirt" }).road;
  assert.equal(m.groundAt(map, 0, 2), "dirt", "the later one lies on top");
  m.removeRoad(map, later.id);
  assert.equal(m.groundAt(map, 0, 2), "cobble");
  m.removeRoad(map, road.id);
  assert.equal(m.groundAt(map, 0, 2), "grass_lush");
});
