/**
 * A map made in the Map Builder, in the real game: a picture of it, and the Play button. It opens the game's window for some
 * seconds, so it only runs when asked for: `STUDIO_GAME=1 node --test tools/studio/tests/map-ui/game.test.mjs`.
 */

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { startApp } from "../browser.mjs";
import { lendGame } from "../character/kit.mjs";
import { ask, at, lookAt, makeMap, save, wait } from "./kit.mjs";

const SHOTS = process.env.SHOTS ?? path.join(os.tmpdir(), "studio-map-ui");

/** Every file in a folder with its time and size: whether anything was written there. */
const listed = (folder) => (fs.existsSync(folder) ? fs.readdirSync(folder, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => {
  const file = path.join(e.parentPath, e.name);
  const { mtimeMs, size } = fs.statSync(file);
  return `${file} ${size} ${mtimeMs}`;
}) : []);

/** What went wrong, but for the sounds and pictures that a copy of the project for tests leaves out. */
const wrong = (lines) => lines.filter((l) => /\bERROR\b|panicked/.test(l) && !/Path not found: .*assets.(audio|ui)\//.test(l));

test("a map in the real game", { timeout: 300000, skip: !process.env.STUDIO_GAME && "opens the game's window: set STUDIO_GAME=1" }, async (t) => {
  await using app = await startApp({ size: [1600, 900] });
  const game = lendGame(app.root);
  assert.ok(game, "the game must be built");
  const saves = path.join(process.env.APPDATA ?? os.homedir(), "ecs_ro");
  const savesBefore = listed(saves);
  const page = await makeMap(app, { name: "Proof", template: process.env.TEMPLATE ?? "meadow" });
  // Some of everything: a hill, a pond, a house, a fence, a lantern and a wood.
  await lookAt(page, 0, 4, 30);
  await page.key("2");
  await page.click('.mode[data-mode="layout"]');
  await page.drag(await at(page, -14, -6), await at(page, -6, -1));
  await page.key("5");
  await page.drag(await at(page, 6, 9), await at(page, 8, 9));
  const put = async (piece, x, z, turns = 0) => {
    await page.key("6");
    await page.eval((piece) => studioMap.tools.pieces.set({ mode: "place", piece, yaw: 0 }), piece);
    await page.move(await at(page, x, z));
    for (let i = 0; i < turns; i++) await page.key("R");
    await page.click(await at(page, x, z));
  };
  await put("cottage_red", 7, -1);
  await put("lamp_post", 2, 3);
  await put("barrels", 3, 0);
  await page.key("6");
  await page.click('.mode[data-mode="line"]');
  await page.drag(await at(page, -10, 9), await at(page, -3, 9));
  await page.key("Escape");
  await save(page);
  assert.equal(await page.eval(() => studioMap.doc.built), true);
  const spawn = await ask(page, (map) => map.player_spawn);
  await page.screenshot(path.join(SHOTS, "proof-build.png"));

  await t.test("looks as in Studio's Game view", async () => {
    await page.eval((cell) => studioMap.tell("walk", cell), spawn);
    await page.waitFor(() => Boolean(studioMap.walking));
    await wait(1500);
    await page.screenshot(path.join(SHOTS, "proof-studio.png"), { of: ".viewport" });
    await page.key("Escape");
    const picture = path.join(SHOTS, "proof-game.png");
    fs.rmSync(picture, { force: true });
    const args = ["--level", "levels/proof/proof.level.ron", "--at", spawn.join(","), "--screenshot", picture, "--frames", "300", "--mute", "--no-save"];
    const said = await new Promise((resolve) => execFile(game, args, { cwd: app.root, env: { ...process.env, BEVY_ASSET_ROOT: app.root }, timeout: 120000, maxBuffer: 1e8 }, (error, out, err) => resolve(`${error?.message ?? ""}${out}${err}`)));
    assert.ok(fs.existsSync(picture), said.slice(-3000));
    assert.deepEqual(wrong(said.replace(/\u001b\[[0-9;]*m/g, "").split("\n")), []);
  });

  await t.test("Play starts it at the place, and stops it again", async () => {
    await page.eval(() => (globalThis.studioPlayArgs = ["--no-save", "--mute"]));
    await page.eval(() => studioMap.setMode("build"));
    await lookAt(page, 0, 4, 30);
    await page.key("1");
    const cell = [0, 9];
    // Something changed: Play saves and builds first.
    await page.eval(() => studioMap.select([`pieces ${studioMap.map.pieces.at(-1).id}`]));
    await page.key("Down");
    assert.equal(await page.eval(() => studioMap.doc.history.dirty), true);
    await page.move(await at(page, cell[0] + 0.5, cell[1] + 0.5));
    await page.key("F5");
    const playing = async () => (await fetch(new URL("/api/play", app.url))).json();
    const until = async (what, good, seconds = 90) => {
      for (const end = Date.now() + seconds * 1000; Date.now() < end; await wait(250)) {
        const state = await playing();
        if (good(state)) return state;
        if (state.phase === "ended" && !what.includes("end")) break;
      }
      throw new Error(`Waited for ${what}: ${JSON.stringify(await playing(), null, 1).slice(-3000)}`);
    };
    const state = await until("the game to start", (s) => s.running && s.lines.length > 0);
    t.diagnostic(`runs: ${state.level}, mode ${state.mode}, ${state.ranWith?.exe}. ${state.note}`);
    assert.equal(state.level, "levels/proof/proof.level.ron");
    assert.equal(await page.eval(() => studioMap.doc.history.dirty || !studioMap.doc.built), false, "it was saved and built first");
    await wait(9000);
    const later = await playing();
    assert.equal(later.running, true, later.lines.join("\n"));
        assert.deepEqual(wrong(later.lines), []);
    fs.writeFileSync(path.join(SHOTS, "proof-play.txt"), later.lines.join("\n"));
    await page.screenshot(path.join(SHOTS, "proof-playing.png"));
    // The button stops it now.
    await page.eval(() => [...document.querySelectorAll(".topbar button")].find((b) => b.textContent.trim() === "Stop").click());
    await until("the game to end", (s) => !s.running, 15);
    await page.waitFor(() => [...document.querySelectorAll(".topbar button")].some((b) => b.textContent.trim() === "Play"));
    assert.equal(await page.eval(() => document.querySelectorAll(".toast.error").length), 0, "stopping it isn't an error");
  });

  assert.deepEqual(listed(saves), savesBefore, "the player's own saves aren't touched");
  page.expectNoErrors();
});
