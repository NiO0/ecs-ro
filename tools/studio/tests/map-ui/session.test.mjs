/**
 * The first ten minutes with the Map Builder, with nothing but mouse and keyboard: from "New map" with bare ground to walking through
 * a small village in the real game, in a small and a large window. It opens the game's window for some seconds, so it only runs
 * when asked for: `STUDIO_GAME=1 node --test tools/studio/tests/map-ui/session.test.mjs`.
 */

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { startApp } from "../browser.mjs";
import { lendGame } from "../character/kit.mjs";
import { ask, at, makeMap, save, textOf, wait } from "./kit.mjs";

const SHOTS = process.env.SHOTS ?? path.join(os.tmpdir(), "studio-map-ui");
const listed = (folder) => (fs.existsSync(folder) ? fs.readdirSync(folder, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => {
  const { mtimeMs, size } = fs.statSync(path.join(e.parentPath, e.name));
  return `${e.parentPath}/${e.name} ${size} ${mtimeMs}`;
}) : []);

for (const size of [[1280, 720], [1600, 900]]) {
  const name = size.join("x");
  test(`from a new map to the game at ${name}`, { timeout: 300000, skip: !process.env.STUDIO_GAME && "opens the game's window: set STUDIO_GAME=1" }, async (t) => {
    await using app = await startApp({ size });
    const game = lendGame(app.root);
    assert.ok(game, "the game must be built");
    const saves = path.join(process.env.APPDATA ?? os.homedir(), "ecs_ro");
    const savesBefore = listed(saves);
    const page = await makeMap(app, { name: "Brookside", template: "empty" });
    const shot = (what) => page.screenshot(path.join(SHOTS, `session-${name}-${what}.png`));
    const mode = (id) => page.click(`[data-mode="${id}"]`);
    /** Finds a piece by its name, as someone would, and takes it in hand. */
    const take = async (words, id) => {
      await page.fill('.palette-top input[type="search"]', words);
      await page.click(`.card[data-piece="${id}"]`);
    };
    const count = (piece) => ask(page, (map, _, piece) => map.pieces.filter((p) => p.piece.startsWith(piece)).length, piece);

    await t.test("shapes the ground", async () => {
      await page.key("2");
      await mode("raise");
      await page.drag(await at(page, -12, -10), await at(page, -8, -11), { steps: 25 });
      assert.ok(await ask(page, (map) => Math.max(...map.heights) > 0.2));
      await mode("layout");
      await page.drag(await at(page, 5, -12), await at(page, 14, -7), { steps: 12 });
      assert.ok(await ask(page, (map) => Math.max(...map.heights) >= 1.5));
      await page.key("3");
      await mode("ramp");
      await page.drag(await at(page, 9.5, -3), await at(page, 9.5, -9), { steps: 12 });
      assert.match(await page.eval(() => studioMap.doc.history.undoLabel), /ramp/);
      await shot("1-ground");
    });
    await t.test("paints a path and digs a pond", async () => {
      await page.key("3");
      await mode("road");
      for (const [x, z] of [[0, 14], [0, 5], [4, 1], [9.5, -2]]) await page.click(await at(page, x, z));
      await page.key("Enter");
      await page.key("5");
      await page.drag(await at(page, -11, 4), await at(page, -8, 5), { steps: 10 });
      assert.equal(await ask(page, (map) => map.water.length), 1);
    });
    await t.test("places, moves and turns pieces, draws a fence and scatters a wood", async () => {
      await page.key("6");
      await mode("place");
      await take("cottage", "cottage_red");
      await page.click(await at(page, -5, -3));
      assert.equal(await count("cottage_red"), 1);
      await page.key("6");
      await take("well", "well");
      await page.click(await at(page, 6, 6));
      assert.equal(await count("well"), 1);
      // It stays in hand for the next one. Let go of, it's dragged to a better place.
      await page.key("Escape");
      const before = await ask(page, (map) => map.pieces.find((p) => p.piece === "well").x);
      await page.drag(await at(page, 6, 6, 0.6), await at(page, 9, 6, 0.6), { steps: 12 });
      assert.equal(await ask(page, (map) => map.pieces.find((p) => p.piece === "well").x), before + 3);
      assert.equal(await count("well"), 1);
      await page.key("6");
      await mode("line");
      await page.drag(await at(page, 4, 11), await at(page, 13, 11), { steps: 12 });
      assert.ok((await count("fence")) > 0);
      await mode("scatter");
      await page.drag(await at(page, -14, 12), await at(page, -8, 13), { steps: 14 });
      assert.ok((await count("tree")) > 0);
      await shot("2-pieces");
    });
    await t.test("undoes and does again", async () => {
      const text = await textOf(page);
      for (let i = 0; i < 4; i++) await page.key("Ctrl+Z");
      assert.notEqual(await textOf(page), text);
      for (let i = 0; i < 4; i++) await page.key("Ctrl+Y");
      assert.equal(await textOf(page), text);
      await page.key("Escape");
      await save(page);
      assert.equal(await page.eval(() => studioMap.doc.built), true);
      await shot("3-saved");
    });
    await t.test("plays it from the pointer, and walks up the ramp", async () => {
      const wrong = (lines) => lines.filter((l) => /\bERROR\b|panicked/.test(l) && !/Path not found: .*assets.(audio|ui)\//.test(l));
      // Without touching the player's own save.
      await page.eval(() => (globalThis.studioPlayArgs = ["--no-save", "--mute"]));
      await page.key("1");
      await page.move(await at(page, 4.5, 1.5));
      await page.key("F5");
      const playing = async () => (await fetch(new URL("/api/play", app.url))).json();
      let state = await playing();
      for (const end = Date.now() + 60000; Date.now() < end && !state.lines.some((l) => /Entered Brookside/.test(l)); await wait(300)) state = await playing();
      assert.ok(state.lines.some((l) => /Entered Brookside/.test(l)), JSON.stringify(state).slice(-3000));
      await wait(3000);
      state = await playing();
      assert.equal(state.running, true);
      assert.equal(state.level, "levels/brookside/brookside.level.ron");
      assert.deepEqual(wrong(state.lines), []);
      await shot("4-playing");
      await page.eval(() => [...document.querySelectorAll(".topbar button")].find((b) => b.textContent.trim() === "Stop").click());
      for (const end = Date.now() + 15000; Date.now() < end && (await playing()).running; ) await wait(200);
      assert.equal((await playing()).running, false);
      // Play takes no pictures, so the same game is started once more for one: from the path up the ramp.
      const picture = path.join(SHOTS, `session-${name}-5-game.png`);
      fs.rmSync(picture, { force: true });
      const args = ["--level", "levels/brookside/brookside.level.ron", "--at", "4,1", "--walk", "E:60,N:130", "--screenshot", picture, "--frames", "480", "--mute", "--no-save"];
      const said = await new Promise((resolve) => execFile(game, args, { cwd: app.root, env: { ...process.env, BEVY_ASSET_ROOT: app.root }, timeout: 90000, maxBuffer: 1e8 }, (error, out, err) => resolve(`${error?.message ?? ""}${out}${err}`)));
      assert.ok(fs.existsSync(picture), said.slice(-3000));
      assert.deepEqual(wrong(said.replace(/\u001b\[[0-9;]*m/g, "").split("\n")), []);
    });
    assert.deepEqual(listed(saves), savesBefore, "the player's own saves aren't touched");
    page.expectNoErrors();
  });
}
