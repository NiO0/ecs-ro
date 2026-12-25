// The map file: what's written comes back the same, small edits are small diffs, and mistakes are explained.
import assert from "node:assert/strict";
import test from "node:test";
import * as m from "../lib/map/index.js";
import { changedLines, projectFiles, readText } from "./helpers.mjs";
import { randomEditor, smallMap, theKit } from "./map-kit.mjs";

const layers = (map) => ({ heights: map.heights, paint: map.paint, rock: map.rock, walk: map.walk, wet: map.wet, ...map.cover });

test("a map comes back from its file as it was, whatever was done to it", async () => {
  const kit = await theKit();
  const map = smallMap(kit);
  const edit = randomEditor(map, kit, 8);
  for (let i = 0; i < 60; i++) edit();
  const text = m.stringifyMap(map);
  const again = m.parseMap(text);
  assert.equal(m.stringifyMap(again), text);
  for (const [name, values] of Object.entries(layers(map))) {
    const other = layers(again)[name];
    // Heights are written to the hundredth.
    assert.ok(values.every((v, i) => Math.abs(v - other[i]) <= 0.0051), name);
  }
  for (const list of ["pieces", "water", "falls"]) assert.equal(again[list].length, map[list].length);
  assert.deepEqual(again.grid, map.grid);
  assert.deepEqual(again.player_spawn, map.player_spawn);
});

test("every map of the project opens, and saving it loses nothing", () => {
  const files = projectFiles("art/maps", ".map.json");
  assert.ok(files.length > 0);
  for (const file of files) {
    const map = m.parseMap(readText(file));
    const text = m.stringifyMap(map);
    assert.equal(m.stringifyMap(m.parseMap(text)), text, file);
    assert.deepEqual(Object.keys(JSON.parse(readText(file))).filter((key) => !(key in JSON.parse(text))), [], file);
  }
});

test("small edits are small diffs", async () => {
  const map = smallMap(await theKit());
  const lines = (edit) => {
    const before = m.stringifyMap(map);
    edit();
    return changedLines(before, m.stringifyMap(map)).length;
  };
  assert.equal(lines(() => m.setWalk(map, { x: 3.5, z: 4.5, radius: 0.4 }, "blocked")) > 0, true); // the layer appears
  assert.equal(lines(() => m.setWalk(map, { x: 6.5, z: 9.5, radius: 0.4 }, "blocked")), 2); // one row
  assert.equal(lines(() => m.updatePiece(map, map.pieces[1].id, { x: 3 })), 2);
  assert.equal(lines(() => m.raiseCells(map, { x: 0.5, z: 11.5, radius: 0.4 }, 1)), 2);
});

test("broken files are refused with a reason", () => {
  const good = JSON.parse(m.stringifyMap(m.newMap({ id: "a", size: [4, 4], border: 0 })));
  const bad = (change, words) => {
    const json = structuredClone(good);
    change(json);
    assert.throws(() => m.parseMap(JSON.stringify(json)), (e) => e instanceof m.MapError && words.test(e.message), String(words));
  };
  assert.throws(() => m.parseMap("{"), m.MapError);
  assert.throws(() => m.parseMap("[]"), m.MapError);
  bad((j) => (j.version = 99), /version 99/);
  bad((j) => (j.id = "Not good"), /small letters/);
  bad((j) => (j.grid.size = [4, 900]), /cells a side/);
  bad((j) => (j.walk = [".4", ".4", ".4"]), /3 rows/);
  bad((j) => (j.walk = [".4", ".9", ".4", ".4"]), /row 2 is too long/);
  bad((j) => (j.walk = [".4", ".4", "?4", ".4"]), /row 3/);
  bad((j) => (j.heights = ["0*4", "0*3", "0*4", "0*4"]), /row 2 is too short/);
  bad((j) => (j.heights = ["0*4", "x*4", "0*4", "0*4"]), /isn't a height/);
  bad((j) => (j.wet = ["a4", ".4", ".4", ".4"]), /wet/); // there is no water "a"
  bad((j) => (j.pieces = {}), /pieces/);
});

test("a file with only the needed parts gets sensible values", () => {
  const map = m.parseMap(`{"version": 1, "id": "tiny", "grid": {"min": [0, 0], "size": [3, 2]}, "pieces": [{"id": "p1", "piece": "crate", "x": 1.5, "z": 0.5}]}`);
  assert.equal(map.name, "tiny");
  assert.deepEqual(map.pieces[0], { id: "p1", piece: "crate", x: 1.5, z: 0.5, y: null, yaw: 0, scale: 1 });
  assert.equal(map.heights.length, 3 * 2 * 4);
  assert.equal(map.edge, "drop");
});

test("ids nobody has yet", () => {
  assert.equal(m.freshId([], "p"), "p1");
  assert.equal(m.freshId([{ id: "p1" }, { id: "p12" }, { id: "odd" }], "p"), "p13");
});
