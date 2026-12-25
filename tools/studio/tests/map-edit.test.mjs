// Edits: each does what it says, tells truly where, and can be taken back.
import assert from "node:assert/strict";
import test from "node:test";
import * as m from "../lib/map/index.js";
import { randomEditor, readFile, smallMap, theKit } from "./map-kit.mjs";

const flat = (options = {}) => m.newMap({ id: "flat", size: [24, 24], border: 2, ...options });
const at = (map, x, z) => m.groundHeight(map, x, z);
const FLAG_OF = { heights: "heights", paint: "paint", rock: "rock", walk: "walk", wet: "water", short: "cover", tall: "cover", flowers: "cover" };

test("what an edit reports covers everything it changed", async () => {
  const kit = await theKit();
  const map = smallMap(kit);
  const a = m.area(map);
  const layers = () => ({ heights: map.heights, paint: map.paint, rock: map.rock, walk: map.walk, wet: map.wet, ...map.cover });
  const edit = randomEditor(map, kit, 21);
  const seen = new Set();
  for (let i = 0; i < 160; i++) {
    const before = Object.fromEntries(Object.entries(layers()).map(([k, v]) => [k, v.slice()]));
    const pieces = JSON.stringify(map.pieces);
    const { name, dirty } = edit();
    const after = layers();
    for (const [layer, old] of Object.entries(before)) {
      const across = layer === "paint" ? a.w * m.SUB : a.w;
      const per = layer === "heights" ? 4 : 1;
      const sub = layer === "paint" ? m.SUB : 1;
      for (let k = 0; k < old.length; k++) {
        if (old[k] === after[layer][k]) continue;
        const cell = Math.floor(k / per);
        const [x, z] = [a.x0 + Math.floor((cell % across) / sub), a.z0 + Math.floor(Math.floor(cell / across) / sub)];
        assert.ok(dirty, `${name} changed ${layer} and said nothing`);
        assert.ok(dirty[FLAG_OF[layer]], `${name} changed ${layer} without its flag`);
        assert.ok(x >= dirty.x0 && x < dirty.x1 && z >= dirty.z0 && z < dirty.z1, `${name} changed ${layer} at ${x}, ${z}, outside ${JSON.stringify(dirty)}`);
      }
    }
    if (JSON.stringify(map.pieces) !== pieces) assert.ok(dirty?.pieces, `${name} changed pieces without saying so`);
    seen.add(name);
  }
  assert.ok(seen.size >= 19);
});

test("the same edits give the same map", async () => {
  const kit = await theKit();
  const texts = [1, 2].map(() => {
    const map = smallMap(kit);
    const edit = randomEditor(map, kit, 4);
    for (let i = 0; i < 80; i++) edit();
    return m.stringifyMap(map);
  });
  assert.equal(texts[0], texts[1]);
});

test("hills are soft, terraces hard", () => {
  const map = flat();
  m.sculpt(map, { x: 0, z: 0, radius: 4 }, 1);
  assert.equal(at(map, 0, 0), 1);
  assert.ok(at(map, 2, 0) > 0.2 && at(map, 2, 0) < 0.8);
  assert.equal(at(map, 4.5, 0), 0);
  // No cliffs came up: neighbours still share their corners.
  const same = (x, z) => {
    const h = map.heights;
    const [i, e, s] = [m.cellIndex(map, x, z) * 4, m.cellIndex(map, x + 1, z) * 4, m.cellIndex(map, x, z + 1) * 4];
    return h[i + 1] === h[e] && h[i + 3] === h[e + 2] && h[i + 2] === h[s] && h[i + 3] === h[s + 1];
  };
  for (let z = -6; z < 6; z++) for (let x = -6; x < 6; x++) assert.ok(same(x, z), `${x}, ${z}`);

  m.setCells(map, { x: 8, z: 8, radius: 2, shape: "square" }, 2);
  assert.equal(at(map, 8, 8), 2);
  assert.equal(at(map, 5.9, 8), 0);
  assert.equal(at(map, 6.1, 8), 2);
});

test("a ramp joins two levels in steps the player can take", async () => {
  const kit = await theKit();
  const map = flat({ player_spawn: [0, 8] });
  m.setWhere(map, (x, z) => z, 2);
  let grid = new m.WalkGrid(map, kit);
  assert.equal(grid.reachable(0, 8)[grid.index(0, -5)], -1); // a cliff
  const way = { from: [0.5, 4.1], to: [0.5, -0.1] };
  assert.ok(m.steepness(map, way) < map.max_step);
  m.ramp(map, { from: [0.5, 4], to: [0.5, 0], width: 3 });
  grid = new m.WalkGrid(map, kit);
  assert.ok(grid.reachable(0, 8)[grid.index(0, -5)] > 0);
  assert.equal(grid.reachable(0, 8)[grid.index(-3, -1)] >= 0, true); // all of the terrace
  // Not in at its high side, only at its foot.
  assert.equal(grid.passable(-2, 0, 1, 0), false);
});

test("smoothing with weld turns a cliff into a slope", () => {
  const map = flat();
  m.setWhere(map, (x) => x, 1);
  for (let i = 0; i < 12; i++) m.smoothGround(map, { x: 0, z: 0, radius: 5 }, 1, { weld: true });
  const step = Math.abs(at(map, -0.01, 0) - at(map, 0.01, 0));
  assert.ok(step < 0.05, `a step of ${step} is left`);
});

test("painting: brushes, paths, fills and grounds of the kit", () => {
  const map = flat();
  assert.equal(m.groundAt(map, 0.5, 0.5), "grass");
  assert.ok(m.paintGround(map, { x: 0.5, z: 0.5, radius: 1 }, "dirt").paint);
  assert.equal(m.groundAt(map, 0.5, 0.5), "dirt");
  assert.equal(m.groundAt(map, 3, 0.5), "grass");
  assert.equal(m.paintGround(map, { x: 0.5, z: 0.5, radius: 1 }, "dirt"), null); // it is dirt already
  m.paintPath(map, [[-14, 5], [14, 5]], 2, "cobble");
  assert.equal(m.groundAt(map, -9, 5), "cobble");
  // The road cuts the grass in two: a fill stays on its side.
  m.fillGround(map, 0, 9, "sand");
  assert.equal(m.groundAt(map, 8, 10), "sand");
  assert.equal(m.groundAt(map, 8, -8), "grass");
  assert.deepEqual(map.grounds, ["grass", "dirt", "cobble", "sand"]);
});

test("water: a pond is dug, blocks where it's deep, and dries up again", async () => {
  const kit = await theKit();
  const map = flat();
  const made = m.digPond(map, m.disc(0, 0, 5), { level: -0.3, depth: 1.5 });
  assert.ok(made.dirty.water && made.dirty.heights);
  assert.equal(map.water.length, 1);
  assert.ok(at(map, 0, 0) < -1);
  assert.equal(m.waterAt(map, 0, 0), map.water[0]);
  const grid = new m.WalkGrid(map, kit);
  assert.equal(grid.why[grid.index(0, 0)], m.WHY.water);
  assert.equal(grid.isFree(9, 9), true);
  const surface = m.waterSurface(map, 0);
  assert.equal(surface.material, "water");
  assert.ok(surface.flow.every((v) => v === 0)); // still
  m.eraseWater(map, { x: 0, z: 0, radius: 9 });
  assert.equal(map.wet.some((v) => v > 0), false);
});

test("water: a stream has a current, and a fall lands in it with foam", () => {
  const map = flat();
  m.setWhere(map, (x, z) => z, 3);
  m.digStream(map, [[0, -14], [0, 0]], { width: 3, level: 2.7, depth: 0.8, where: (x, z) => z < 0 });
  m.digStream(map, [[0, 0], [0, 14]], { width: 3, level: -0.3, depth: 1, where: (x, z) => z > 0 });
  m.addFall(map, { x: 0, z: 0, width: 3 });
  const levels = m.fallLevels(map, map.falls[0]);
  assert.ok(Math.abs(levels.top - 2.7) < 1e-6 && Math.abs(levels.bottom + 0.3) < 1e-6);
  const below = m.waterSurface(map, 1);
  let [south, foam] = [0, 0];
  for (let i = 0; i < below.flow.length / 2; i++) {
    south += below.flow[i * 2 + 1];
    if (below.colors[i * 3] < 0.7) foam++;
  }
  assert.ok(south > 0, "it runs south");
  assert.ok(foam > 0, "it foams");
});

test("pieces are added, turned, copied and removed", () => {
  const map = flat();
  const { piece, dirty } = m.addPiece(map, { piece: "crate", x: 2.5, z: 3.5, yaw: -90 });
  assert.equal(piece.yaw, 270);
  assert.ok(dirty.pieces);
  const copy = m.copyPieces(map, piece.id, 2, 0).pieces[0];
  assert.notEqual(copy.id, piece.id);
  assert.equal(copy.x, 4.5);
  assert.ok(m.updatePiece(map, copy.id, { yaw: 450, scale: 2 }));
  assert.equal(map.pieces[1].yaw, 90);
  assert.equal(m.updatePiece(map, "nobody", { x: 0 }), null);
  assert.ok(m.removePieces(map, [piece.id]));
  assert.deepEqual(map.pieces.map((p) => p.id), [copy.id]);
});

test("things in a row: walls and fences are laid piece by piece", async () => {
  const kit = await theKit();
  const map = flat();
  m.layLine(map, kit, "low_wall", [-8, 0], [6, 0]);
  assert.ok(map.pieces.length >= 3);
  const grid = new m.WalkGrid(map, kit);
  for (let x = -7; x < 5; x++) assert.ok(!grid.isFree(x, 0) || !grid.isFree(x, -1), `a gap at ${x}`);
});

test("scatter keeps its distance and stays on its ground", async () => {
  const map = flat();
  m.paintGround(map, { x: 0, z: 0, radius: 5 }, "dirt");
  const { pieces } = m.scatter(map, { pieces: ["tree_green_m"], shape: m.rect(-12, -12, 12, 12), gap: 3, seed: 3, on: ["grass"] });
  assert.ok(pieces.length > 8);
  for (const p of pieces) {
    assert.equal(m.groundAt(map, p.x, p.z), "grass");
    for (const q of pieces) if (p !== q) assert.ok(Math.hypot(p.x - q.x, p.z - q.z) >= 2.9);
  }
});

test("what is scattered doesn't grow into houses and walls", async () => {
  const kit = await theKit();
  const scattered = (options) => {
    const map = m.newMap({ id: "yard", size: [40, 40] });
    m.addPiece(map, { piece: "inn", x: -8, z: -6, yaw: 90 });
    m.addPiece(map, { piece: "cottage_red", x: 9, z: 4 });
    m.addPiece(map, { piece: "castle_wall_gate", x: 0, z: 12 });
    m.layLine(map, kit, "low_wall", [4, -10], [16, -10]);
    assert.ok(map.pieces.every((p) => kit.piece(p.piece)));
    const { pieces } = m.scatter(map, { pieces: ["bush_green", "bush_small", "tree_green_m", "rock"], shape: () => -1, gap: 1.6, keepOff: 1.5, scale: [0.8, 1.3], seed: 8, ...options });
    return { map, pieces, bad: m.badlyPlaced(map, kit).filter((b) => /partly inside/.test(b.message)) };
  };
  const [plain, careful] = [scattered({}), scattered({ kit })];
  assert.ok(plain.bad.length > 5, `without the kit it can't know better: ${plain.bad.length}`);
  assert.deepEqual(careful.bad.map((b) => b.message), []);
  assert.ok(careful.pieces.length > plain.pieces.length * 0.7, "and the yard is still green");
  // Close to a house, but not in it.
  assert.ok(careful.pieces.some((p) => Math.hypot(p.x - 9, p.z - 4) < 5));
  // Where nothing is in the way, the kit changes nothing.
  const far = { shape: m.rect(12, 8, 19, 19), box: { x0: 12, z0: 8, x1: 19, z1: 19 } };
  assert.deepEqual(scattered({ ...far, kit }).pieces, scattered(far).pieces);
});

test("a new size keeps what was there", async () => {
  const map = smallMap(await theKit());
  const look = (x, z) => [at(map, x, z), m.groundAt(map, x, z), m.waterAt(map, x, z)?.id];
  const spots = [[-2, 3], [8, 5], [12, -14], [-19.5, 15.5], [0, 0]];
  const before = spots.map(([x, z]) => look(x, z));
  const text = m.stringifyMap(map);
  const { min, size } = structuredClone(map.grid);
  const small = map.border;
  m.resizeMap(map, { min: [min[0] - 9, min[1] - 4], size: [size[0] + 14, size[1] + 11], border: 3 });
  assert.deepEqual(spots.map(([x, z]) => look(x, z)), before);
  assert.equal(at(map, min[0] - 9, min[1] - 4), 2); // the terrace goes on
  assert.equal(at(map, min[0] - 9, min[1] + size[1] + 5), 0);
  // Back to the old size: nothing is missing but the plants of cells that were outside for a while.
  m.resizeMap(map, { min, size, border: small });
  const strip = (t) => t.replace(/"cover_\w+": \[[^\]]*\],?\s*/g, "").replace(/"wet": \[[^\]]*\],?\s*/g, "");
  assert.equal(strip(m.stringifyMap(map)), strip(text));
});

test("many edits as one step back", async () => {
  const kit = await theKit();
  const map = smallMap(kit);
  const before = m.stringifyMap(map);
  const record = m.beginEdit(map);
  const edit = randomEditor(map, kit, 6);
  for (let i = 0; i < 40; i++) edit();
  const step = record.finish();
  const after = m.stringifyMap(map);
  assert.notEqual(after, before);
  step.undo();
  assert.equal(m.stringifyMap(map), before);
  step.redo();
  assert.equal(m.stringifyMap(map), after);
  assert.equal(m.beginEdit(map).finish(), null); // nothing happened
  const other = m.beginEdit(map);
  m.setCells(map, { x: 0, z: 0, radius: 3 }, 5);
  other.cancel();
  assert.equal(m.stringifyMap(map), after);
});

test("undoing a new name or tune doesn't build the map anew", async () => {
  const map = smallMap(await theKit());
  const before = m.stringifyMap(map);
  const record = m.beginEdit(map);
  Object.assign(map, { name: "Somewhere else", notes: "Later", music: null, max_step: 0.9 });
  const step = record.finish();
  for (const run of ["undo", "redo", "undo"]) assert.ok(!step[run]().settings, `${run} asks for everything`);
  assert.equal(m.stringifyMap(map), before);
  // What the whole ground depends on does.
  const other = m.beginEdit(map);
  m.setSettings(map, { edge: map.edge === "drop" ? "land" : "drop" });
  assert.ok(other.finish().undo().settings);
});

test("a variant from Blender counts as what it was made from: its height, its shade, what grows there and what is said", async () => {
  // A kit of its own, with a variant of each of these: of the same shape, in the palette's category for own pieces.
  const kit = await m.loadKit(readFile);
  const ids = ["castle_wall_gate", "castle_wall_4", "fence_4", "stairs_2", "bridge_wide_6", "cottage_red", "tree_green_m", "bush_green", "rock", "crate"];
  for (const id of ids) {
    const info = kit.piece(id);
    assert.ok(info, id);
    kit.pieces.set(`my_${id}`, { ...info, id: `my_${id}`, category: "My pieces", kind: info.category, variantOf: id });
    assert.equal(m.sortOf(kit.piece(`my_${id}`)), m.sortOf(info));
  }
  await kit.need([...kit.pieces.keys()].filter((id) => ids.includes(id.replace("my_", ""))));
  const make = (name) => {
    const map = m.newMap({ id: "variants", size: [40, 32], border: 4 });
    m.setWhere(map, (x, z) => z + 10, 2);
    m.addRaised(map, { points: [[0.5, 9], [0.5, -5]], height: 1.5, width: 3 });
    m.digPond(map, m.disc(-12, 6, 3.5), { level: -0.3 });
    const put = (id, x, z, yaw = 0) => m.addPiece(map, { piece: name(id), x, z, yaw });
    put("castle_wall_gate", 0.5, 0);
    put("castle_wall_4", 6, 0);
    put("castle_wall_4", 8, 1);
    put("fence_4", -6, 1);
    put("bush_green", -6, 1.2);
    put("stairs_2", 10, -9);
    put("bridge_wide_6", -12, 6, 90);
    put("rock", -13, 7);
    put("crate", -11, 4);
    put("cottage_red", 12, 6);
    put("bush_green", 13, 6);
    put("tree_green_m", 14, 12);
    m.growCover(map);
    return map;
  };
  const [plain, own] = [make((id) => id), make((id) => `my_${id}`)].map((map) => {
    const live = new m.LiveMap(map, kit);
    const { covers } = live.everything();
    return { rests: map.pieces.map((p) => live.rest(p)), why: live.grid.why, heights: live.grid.heights, picture: live.painter.tiles[0].data, covers, said: live.problems().map((p) => `${p.where} ${p.message}`) };
  });
  assert.ok(plain.said.length > 1, plain.said.join());
  assert.ok(plain.rests.some((y) => y !== 0));
  for (const what of Object.keys(plain)) assert.deepEqual(own[what], plain[what], what);
});
