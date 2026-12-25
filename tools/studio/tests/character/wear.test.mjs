/** Trying a look on in the game: the stand-in for the project that only differs in its `looks.ron`. */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { openLooks } from "../../lib/sprite.js";
import { Game } from "../../server/game.mjs";
import { makeProject } from "../helpers.mjs";

test("a look is tried on without changing the project", async (t) => {
  const project = makeProject({ art: false });
  t.after(() => project.remove());
  const at = (file) => path.join(project.root, file);
  const looks = fs.readFileSync(at("assets/looks.ron"), "utf8");
  // In place of the game: tells what it was given, and what's in its assets.
  const script = `const fs = require("node:fs"), root = process.env.BEVY_ASSET_ROOT;
    console.log(JSON.stringify({ root, looks: fs.readFileSync(root + "/assets/looks.ron", "utf8"), sprites: fs.readdirSync(root + "/assets/sprites").length, args: process.argv.slice(1) }));`;
  const play = async (request) => {
    const game = new Game(project.root, { instead: { command: process.execPath, args: ["-e", script, "--"] } });
    await game.play({ level: "levels/meadow/meadow.level.ron", ...request });
    await game.playing?.ended;
    await new Promise((resolve) => setTimeout(resolve, 200));
    return JSON.parse(game.state.lines.join(""));
  };
  const count = fs.readdirSync(at("assets/sprites")).length;

  const wearing = await play({ wear: { body: "sprites/gm_female_body.sprite.ron", head: "sprites/male_heads.sprite.ron" }, args: ["--hair", "3"] });
  const { model } = openLooks(wearing.looks);
  assert.deepEqual([model.default.body, model.default.head, model.classes], ["sprites/gm_female_body.sprite.ron", "sprites/male_heads.sprite.ron", []]);
  assert.equal(wearing.sprites, count, "it sees the project's own sheets");
  assert.ok(wearing.args.includes("--hair"));
  assert.notEqual(path.resolve(wearing.root), path.resolve(project.root));

  // Afterwards the links are gone, and what they led to is still there.
  assert.deepEqual(fs.readdirSync(at(".studio/wear/assets")), []);
  assert.equal(fs.readdirSync(at("assets/sprites")).length, count);
  assert.equal(fs.readFileSync(at("assets/looks.ron"), "utf8"), looks);

  assert.equal(path.resolve((await play({})).root), path.resolve(project.root), "without a look the game gets the project itself");
  for (const body of ["sprites/nobody.sprite.ron", "../secret.sprite.ron", "looks.ron", 7]) await assert.rejects(play({ wear: { body } }), /no sheet/, String(body));
});
