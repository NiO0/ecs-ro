import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { SPRITE_SCALE } from "../lib/sprite.js";

const project = new URL("../../../", import.meta.url);
const read = (path) => readFile(new URL(path, project), "utf8");

test("the game, Studio and the Blender add-on draw people at the same size", async () => {
  const game = /pub const SPRITE_SCALE: f32 = ([\d.]+);/.exec(await read("src/sprite3d/mod.rs"));
  const blender = /^SPRITE_SCALE = ([\d.]+)/m.exec(await read("tools/blender/ro_level_tools/catalog.py"));
  assert.equal(Number(game?.[1]), SPRITE_SCALE);
  assert.equal(Number(blender?.[1]), SPRITE_SCALE);
});
