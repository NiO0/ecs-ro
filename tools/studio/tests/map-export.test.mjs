// Built levels: files the game can trust, that are walked on just as the editor showed.
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { buildMap } from "../bin/build-map.mjs";
import { greenhollow } from "../examples/greenhollow.mjs";
import { eachNode, readAccessor, readGlb } from "../lib/glb.js";
import { openLevel } from "../lib/level.js";
import * as m from "../lib/map/index.js";
import { assertValid } from "./glb-check.mjs";
import { readBytes, readText } from "./helpers.mjs";
import { randomEditor, readFile, smallMap, theKit } from "./map-kit.mjs";

const names = (glb) => glb.json.nodes.map((n) => n.name);

/** The game's own reading of an export must be the grid that the editor showed. */
function sameGrid(map, kit, glb, scenery) {
  const grid = new m.WalkGrid(map, kit, scenery);
  const baked = m.bakeGlb(glb, map.grid);
  let worst = 0;
  const wrong = [];
  for (let i = 0; i < grid.why.length; i++) {
    const at = [grid.x0 + (i % grid.w), grid.z0 + Math.floor(i / grid.w)];
    if (Boolean(baked.blocked[i]) !== (grid.why[i] !== m.WHY.free)) wrong.push(at);
    for (let k = 0; k < 4; k++) worst = Math.max(worst, Math.abs(baked.heights[i * 4 + k] - grid.heights[i * 4 + k]));
  }
  assert.deepEqual(wrong, [], "cells that are blocked in only one of the two");
  assert.ok(worst < 0.002, `heights differ by up to ${worst}`);
  return grid;
}

test("the showcase: no problems, a sound file, and the grid the editor showed", async () => {
  const kit = await theKit();
  // Made anew, not read: the map in `art/maps` is the user's to change.
  const map = m.parseMap(m.stringifyMap(greenhollow(kit)));
  const start = performance.now();
  const { glb, level, levelText, problems, stats } = await m.exportMap(map, { readFile, kit });
  const took = performance.now() - start;
  assert.deepEqual(problems, []);
  assert.ok(took < 5000, `took ${Math.round(took)} ms`);
  assert.ok(stats.bytes < 20e6 && stats.triangles < 400_000, JSON.stringify(stats));
  const file = assertValid(glb, "greenhollow");
  const grid = sameGrid(map, kit, file);

  // All of the village can be walked to: the upper terrace with the mill, the bridge's far side, the inn.
  const steps = grid.reachable(...map.player_spawn);
  for (const [x, z] of [[8, -21], [-2, -12], [24, 8], [-18, 0], [-20, 15]]) assert.ok(steps[grid.index(x, z)] > 0, `${x}, ${z}`);

  const { model } = openLevel(levelText);
  assert.equal(model.name, "Greenhollow");
  assert.equal(model.npcs.length, 3);
  assert.equal(model.interiors.length, 1);
  assert.deepEqual(model.player_spawn, level.player_spawn);
  // Every room opens something, every wall that opens is there.
  for (const prefix of model.interiors[0].cutaway) assert.ok(names(file).some((n) => n.startsWith(prefix)), prefix);
  // Names the game looks for, and one of each.
  for (const start of ["floor_ground_", "cliff_", "water_", "waterfall_", "sway_", "col_"]) assert.ok(names(file).some((n) => n.startsWith(start)), start);
  assert.equal(new Set(names(file)).size, names(file).length, "names are unique");
});

test("maps of every sort are walked on as the editor showed", async () => {
  const kit = await theKit();
  for (const seed of [31, 32, 33, 34]) {
    const map = smallMap(kit);
    if (seed === 34) m.setSettings(map, { edge: "land" });
    const edit = randomEditor(map, kit, seed);
    for (let i = 0; i < 80; i++) edit();
    const { glb } = await m.exportMap(map, { readFile, kit });
    sameGrid(map, kit, assertValid(glb, `seed ${seed}`));
  }
});

test("exporting twice gives the same bytes", async () => {
  const kit = await theKit();
  const [a, b] = [0, 1].map(() => m.exportMap(smallMap(kit), { readFile, kit }));
  assert.equal(Buffer.compare(Buffer.from((await a).glb), Buffer.from((await b).glb)), 0);
  assert.equal((await a).levelText, (await b).levelText);
});

test("two inns: each opens its own roof, and has its own lamps", async () => {
  const kit = await theKit();
  const map = m.newMap({ id: "inns", size: [60, 40] });
  m.addPiece(map, { piece: "inn", x: -16, z: -2 });
  m.addPiece(map, { piece: "inn", x: 14, z: -2, yaw: 180 });
  map.player_spawn = [0, 10];
  const { glb, level, problems } = await m.exportMap(map, { readFile, kit });
  assert.deepEqual(problems, []);
  const [one, two] = level.interiors;
  const opened = (room) => names(readGlb(glb)).filter((n) => room.cutaway.some((c) => n.startsWith(c)));
  assert.ok(opened(one).length > 0 && opened(one).length === opened(two).length);
  assert.equal(opened(one).filter((n) => opened(two).includes(n)).length, 0);
  assert.notEqual(one.name, two.name);
  assert.deepEqual([one.area.size, two.area.size].map((s) => s.join()), Array(2).fill(kit.piece("inn").interior.area.size.join()));
  const inside = (room) => level.lamps.filter((l) => l.position[0] >= room.area.min[0] && l.position[0] < room.area.min[0] + room.area.size[0] && l.position[2] >= room.area.min[1] && l.position[2] < room.area.min[1] + room.area.size[1]).length;
  assert.ok(inside(one) > 0);
  assert.equal(inside(one), inside(two));
});

test("a map can stand on an existing level, which stays whole", async () => {
  const kit = await theKit();
  const old = readGlb(readBytes("assets/levels/meadow/meadow.glb"));
  const { model } = openLevel(readText("assets/levels/meadow/meadow.level.ron"));
  const map = m.newMap({ id: "meadow_more", min: model.grid.min, size: model.grid.size, border: 0, terrain: false, scenery: "assets/levels/meadow/meadow.glb", max_step: model.max_step, player_spawn: model.player_spawn });
  const plain = await m.exportMap(map, { readFile, kit });
  const file = assertValid(plain.glb, "meadow_more");
  assert.deepEqual(names(file).sort(), names(old).sort());
  const grid = sameGrid(map, kit, file, old);
  // It bakes the same as the level itself.
  const own = m.bakeGlb(old, model.grid);
  assert.deepEqual([...grid.heights], [...own.heights]);
  assert.deepEqual([...grid.why].map((w) => (w ? 1 : 0)), [...own.blocked]);

  // Something put on it, a cell closed and one opened by hand.
  const free = [];
  const closed = [];
  for (let z = -8; z < 8; z++) for (let x = -8; x < 8; x++) (grid.isFree(x, z) ? free : closed).push([x, z]);
  const [cx, cz] = free[40];
  const { piece } = m.addPiece(map, { piece: "crate", x: cx + 0.5, z: cz + 0.5, y: grid.height(cx, cz) });
  assert.ok(piece);
  m.setWalk(map, { x: free[90][0] + 0.5, z: free[90][1] + 0.5, radius: 0.4 }, "blocked");
  if (closed.length) m.setWalk(map, { x: closed[0][0] + 0.5, z: closed[0][1] + 0.5, radius: 0.4 }, "open");
  const more = await m.exportMap(map, { readFile, kit });
  const now = sameGrid(map, kit, assertValid(more.glb, "with a crate"), old);
  assert.equal(now.isFree(cx, cz), false);
  assert.equal(now.isFree(...free[90]), false);
  if (closed.length) assert.equal(now.isFree(...closed[0]), true);
});

test("what would spoil a level is said", async () => {
  const kit = await theKit();
  const map = m.newMap({ id: "bad", size: [30, 30] });
  m.setWhere(map, m.rect(-3, -15, 15, -4), 3); // a plateau without a way up
  m.addPiece(map, { piece: "no_such_thing", x: 0, z: 0 });
  m.addPiece(map, { piece: "inn", x: -4.5, z: 5, yaw: 30 });
  map.npcs.push({ name: "Up there", sprite: "a.sprite.ron", cell: [5, -10], facing: "S", dialogue: "guide", role: "Talk" });
  map.npcs.push({ name: "Below", sprite: "a.sprite.ron", cell: [5, -3], facing: "S", dialogue: "guide", role: "Talk" });
  map.warps.push({ cell: [6, -10], to: "levels/test_field/test_field.level.ron", spawn: [0, 0] });
  map.spawners.push({ mob: "drops", count: 2, center: [8, -10], radius: 2, respawn_secs: 5 });
  map.player_spawn = [10, 10];
  const { problems } = await m.exportMap(map, { readFile, kit });
  const said = (words) => problems.filter((p) => words.test(p.message));
  assert.equal(said(/no_such_thing/).length, 1);
  assert.equal(said(/can't get to Up there/).length, 1);
  assert.equal(said(/Below/).length, 0);
  assert.equal(said(/get to this warp/).length, 1);
  assert.equal(said(/where drops appears/).length, 1);
  assert.equal(said(/whole cells/).length, 1);
  map.player_spawn = [99, 0];
  assert.ok((await m.exportMap(map, { readFile, kit })).problems.some((p) => p.where.startsWith("player_spawn") && p.severity === "error"));
});

test("the builder writes levels of its own, and never touches others", async (t) => {
  // A little project: the kit and textures are read from the real one.
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "studio-map-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const kit = await theKit();
  const put = async (file, text) => {
    await fs.mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await fs.writeFile(path.join(root, file), text);
  };
  for (const folder of ["assets", "art", "tools"]) await fs.mkdir(path.join(root, folder), { recursive: true });
  const map = smallMap(kit, { id: "made" });
  await put("art/maps/made.map.json", m.stringifyMap(map));
  const first = await buildMap("made", { root, kit });
  assert.equal(first.ok, true, first.lines.join("\n"));
  const level = await fs.readFile(path.join(root, m.levelPath("made")), "utf8");
  assert.ok(m.isBuilt(level));
  assert.ok(level.startsWith("// Made by the Map Builder"));
  assertValid(new Uint8Array(await fs.readFile(path.join(root, m.levelGlbPath("made")))), "made");
  assert.equal((await buildMap("made", { root, kit })).ok, true); // again, over its own

  // A level from Blender with the same name stays as it is.
  const blender = readText("assets/levels/meadow/meadow.level.ron");
  await put(m.levelPath("made"), blender);
  const refused = await buildMap("made", { root, kit, anyway: true });
  assert.equal(refused.ok, false);
  assert.match(refused.lines[0], /wasn't made from a map/);
  assert.equal(await fs.readFile(path.join(root, m.levelPath("made")), "utf8"), blender);

  // Errors: nothing is written.
  map.id = "broken";
  map.player_spawn = [999, 0];
  await put("art/maps/broken.map.json", m.stringifyMap(map));
  assert.equal((await buildMap("broken", { root, kit })).ok, false);
  await assert.rejects(fs.access(path.join(root, m.levelPath("broken"))));
  assert.equal((await buildMap("nowhere", { root, kit })).ok, false);
  await put("art/maps/other.map.json", m.stringifyMap(map));
  assert.match((await buildMap("other", { root, kit })).lines[0], /must match/);
});

test("the command line builds maps with the owner's own pieces too", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "own-piece-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const put = async (file, content) => {
    await fs.mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await fs.writeFile(path.join(root, file), content);
  };
  // The kit's crate stands in for a model saved in Blender.
  await fs.cp(new URL("../kit", import.meta.url), path.join(root, "tools/studio/kit"), { recursive: true });
  await fs.cp(new URL("../../../art/textures", import.meta.url), path.join(root, "art/textures"), { recursive: true });
  const { catalog } = await theKit();
  const own = { ...catalog.pieces.find((p) => p.id === "crate"), id: "my_box", name: "Box", source: "box.blend", made: "1" };
  await put("art/pieces/built/pieces.json", JSON.stringify({ version: 1, pieces: [own], files: { "box.blend": { pieces: [{ id: "my_box" }] } } }));
  await put("art/pieces/built/my_box.glb", readBytes("tools/studio/kit/crate.glb"));

  const map = m.newMap({ id: "mine", name: "Mine" });
  m.addPiece(map, { piece: "my_box", x: 3, z: 3 });
  await put("art/maps/mine.map.json", m.stringifyMap(map));
  await fs.mkdir(path.join(root, "assets"));
  const { ok, lines } = await buildMap("mine", { root });
  assert.equal(ok, true, lines.join("\n"));
  const glb = readGlb(new Uint8Array(await fs.readFile(path.join(root, m.levelGlbPath("mine")))));
  assert.ok(names(glb).some((n) => /my_box|crate/.test(n)), "the box is in the level");
});

test("no level of the project was made by the builder, but the ones that have a map", () => {
  for (const id of ["meadow", "test_field", "training_area"]) assert.equal(m.isBuilt(readText(m.levelPath(id))), false, id);
});

test("grass sways from its foot, and water runs where it's told", async () => {
  const kit = await theKit();
  const { glb } = await m.exportMap(smallMap(kit), { readFile, kit });
  const file = readGlb(glb);
  let [blades, currents] = [0, 0];
  eachNode(file.json, (node) => {
    if (node.mesh === undefined) return;
    for (const { attributes } of file.json.meshes[node.mesh].primitives) {
      if (node.name.startsWith("sway_grass")) {
        const foot = readAccessor(file, attributes.TEXCOORD_1);
        const up = foot.filter((_, i) => i % 2 === 0);
        assert.ok(Math.min(...up.subarray(0, 400)) <= 0.001 && Math.max(...up.subarray(0, 400)) > 0.1, node.name);
        blades++;
      }
      if (/^water_/.test(node.name)) {
        assert.ok(readAccessor(file, attributes.TEXCOORD_1).some((v) => Math.abs(v) > 0.1), node.name);
        assert.ok(attributes.COLOR_0 !== undefined);
        currents++;
      }
    }
  });
  assert.ok(blades > 4);
  assert.equal(currents, 2);
});

test("a brush stroke on a 72 x 48 map is shown in time", async () => {
  const kit = await theKit();
  const map = smallMap(kit, { size: [72, 48], border: 8 });
  const live = await m.openLive(map, { kit, readFile });
  live.everything();
  const median = (op) => {
    const times = [];
    for (let i = 0; i < 40; i++) {
      const [x, z] = [-20 + i * 0.4, 8 + Math.sin(i / 6) * 5];
      const start = performance.now();
      live.apply(op(x, z, i));
      times.push(performance.now() - start);
    }
    return times.sort((a, b) => a - b)[20];
  };
  const crate = map.pieces.find((p) => p.piece === "crate").id;
  const times = {
    sculpt: median((x, z) => m.sculpt(map, { x, z, radius: 2.5 }, 0.1)),
    paint: median((x, z, i) => m.paintGround(map, { x, z, radius: 1.5 }, i % 2 ? "dirt" : "cobble")),
    plants: median((x, z, i) => m.paintCover(map, { x, z, radius: 2 }, "tall", i % 9)),
    block: median((x, z, i) => m.setWalk(map, { x, z, radius: 1 }, i % 2 ? "blocked" : "open")),
    move: median((x, z) => m.updatePiece(map, crate, { x, z })),
  };
  // They take 0.3 to 10 ms on the machine this was made on. Three times that still feels live.
  for (const [name, ms] of Object.entries(times)) assert.ok(ms < 30, `${name}: ${ms.toFixed(1)} ms`);
});

test("pieces in each other, in water or over an edge are pointed out", async () => {
  const kit = await theKit();
  const map = m.newMap({ id: "bad", size: [40, 40], min: [-20, -20], border: 0 });
  m.setWhere(map, m.rect(-20, -20, 20, -10), 2);
  m.digPond(map, m.disc(10, 10, 4), { level: -0.3, depth: 1.5 });
  const put = (piece, x, z, more) => m.addPiece(map, { piece, x, z, ...more }).piece;
  const fine = () => assert.deepEqual(m.badlyPlaced(map, kit), []);
  // What belongs together, or stands on something by hand.
  put("cottage_red", -10.5, 5.5);
  m.layLine(map, kit, "fence", [-18, 12.5], [-10, 12.5]);
  m.layLine(map, kit, "fence", [-10.5, 12], [-10.5, 18]);
  put("rock", 10, 10);
  put("tree_green_m", 0, 15);
  put("rock_small", 0.4, 15);
  put("crate", 3, 3);
  put("crate", 3, 3, { y: 1 });
  fine();

  const bad = [put("hay", -13, 6), put("tree_gold_s", 11, 10), put("shop_blue", 0, -11)];
  const found = m.badlyPlaced(map, kit);
  assert.deepEqual(found.map((f) => f.piece.id).sort(), bad.map((p) => p.id).sort(), JSON.stringify(found.map((f) => f.message)));
  assert.match(found.find((f) => f.piece === bad[0]).message, /inside/);
  assert.match(found.find((f) => f.piece === bad[1]).message, /water/);
  assert.match(found.find((f) => f.piece === bad[2]).message, /edge/);
  const { problems } = await m.exportMap(map, { readFile, kit });
  assert.equal(problems.filter((p) => p.severity === "warning" && /inside|water|edge/.test(p.message)).length, 3);
  m.removePieces(map, bad.map((p) => p.id));
  fine();

  // Woods never grow into any of them.
  m.scatter(map, { pieces: ["tree_green_l", "pine_l"], shape: () => -1, gap: 2, keepOff: 6, seed: 5 });
  assert.ok(map.pieces.length > 60);
  fine();
});

test("a start that nobody can leave is said once, and isn't blamed on everything else", async () => {
  const kit = await theKit();
  const make = (spawn) => {
    const map = m.newMap({ id: "stuck", size: [40, 40] });
    m.setCells(map, { x: 10, z: 10, radius: 2, shape: "square" }, 2); // a block without a way down
    m.setWhere(map, m.rect(-18, -18, -10, -10), 3); // and a hill without a way up
    m.addRaised(map, { points: [[-4.5, 4.5], [-4.5, -4.5]], height: 1.5 });
    map.npcs.push({ name: "Healer", sprite: "a.sprite.ron", cell: [0, 5], facing: "S", dialogue: "guide", role: "Heal" });
    map.warps.push({ cell: [6, -10], to: "levels/test_field/test_field.level.ron", spawn: [0, 0] });
    map.spawners.push({ mob: "drops", count: 2, center: [8, -10], radius: 2, respawn_secs: 5 });
    map.player_spawn = spawn;
    return map;
  };
  const said = (map) => m.checkMap(map, kit, new m.WalkGrid(map, kit)).map((p) => `${p.where}: ${p.message}`);
  assert.deepEqual(said(make([0, 0])), []);
  const [one, ...more] = said(make([10, 10]));
  assert.match(one, /^player_spawn: the player starts somewhere they can't get away from: there are only 16 cells to walk on/);
  assert.deepEqual(more, []);
  // What is wrong by itself is still said.
  const map = make([10, 10]);
  map.npcs.push({ name: "Hermit", sprite: "a.sprite.ron", cell: [-15, -15], facing: "S", dialogue: "guide", role: "Talk" });
  assert.deepEqual(said(map).map((s) => s.slice(0, 40)), ["player_spawn: the player starts somewhere", "npcs[1]: the player can't get to Hermit"].map((s) => s.slice(0, 40)));
  // On a blocked cell the same.
  m.setWalk(map, { x: 10.5, z: 10.5, radius: 0.4 }, "blocked");
  assert.deepEqual(said(map), ["player_spawn: the player starts on a blocked cell", "npcs[1]: the player can't get to Hermit"]);
  // Two halves with a wall between them: here the far half is what can't be reached.
  const halves = m.newMap({ id: "halves", size: [40, 40] });
  m.setWhere(halves, (x) => Math.abs(x - 8), 3);
  halves.npcs.push({ name: "Healer", sprite: "a.sprite.ron", cell: [-10, 0], facing: "S", dialogue: "guide", role: "Heal" });
  halves.player_spawn = [15, 0];
  m.setWhere(halves, (x) => Math.abs(x - 8) - 1, 3);
  assert.deepEqual(said(halves), ["npcs[0]: the player can't get to Healer"]);
});

test("monsters that have hardly any dry cell to appear on are reported", async () => {
  const kit = await theKit();
  const said = (pond, spawner) => {
    const map = m.newMap({ id: "wet", size: [40, 40] });
    map.player_spawn = [0, 15];
    if (pond) m.digPond(map, m.disc(0, 0, pond));
    map.spawners.push({ mob: "drops", count: 5, center: [0, 0], radius: 3, respawn_secs: 5, ...spawner });
    return m.checkMap(map, kit, new m.WalkGrid(map, kit)).map((p) => `${p.severity} ${p.where}: ${p.message}`);
  };
  assert.deepEqual(said(5, { radius: 2 }), ["error spawners[0]: there is no free cell for drops to appear on: it's all deep water"]);
  assert.match(said(5).join(), /^warning spawners\[0\]: most of where drops appears is deep water: only \d+ of 49 cells (is|are) free$/);
  assert.deepEqual(said(3, { radius: 4 }), [], "a pond in the middle does no harm");
  assert.deepEqual(said(5, { radius: 3, center: [4, 0] }), []);
  assert.deepEqual(said(0, { radius: 1 }), []);
  assert.deepEqual(said(0, { radius: 1, count: 12 }), [], "many on a small dry place are fine");
});
