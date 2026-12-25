/** Blocking out a map: boxes that stand a step higher, and the keys that lift the block under the pointer. */

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { startApp } from "../browser.mjs";
import { lendGame } from "../character/kit.mjs";
import { ask, at, lookAt, makeMap, openMap, save, textOf, wait } from "./kit.mjs";

test("laying out a map", { timeout: 300000 }, async (t) => {
  await using app = await startApp({ size: [1280, 720] });
  const page = await makeMap(app, { name: "Blocks", template: "empty" });
  const shot = (name) => (process.env.SHOTS ? page.screenshot(path.join(process.env.SHOTS, `${name}.png`)) : null);
  const steps = () => page.eval(() => studioMap.doc.history.undoLabel);
  const ground = (x, z) => ask(page, (map, { view }, x, z) => Math.round(view.groundAt(x + 0.5, z + 0.5) * 100) / 100, x, z);
  const said = () => page.text(".statusbar");
  const undoAll = async () => {
    for (let i = 0; i < 40 && (await page.eval(() => studioMap.doc.history.canUndo)); i++) await page.key("Ctrl+Z");
  };
  await lookAt(page, 0, 0, 30);
  const start = await textOf(page);
  await page.key("2");

  await t.test("Layout comes first, and says what a step means", async () => {
    assert.equal(await page.eval(() => document.querySelector(".mode[aria-pressed=true]").dataset.mode), "layout");
    const words = () => page.text(".step-says");
    await page.click('.step-height[data-step="0.5"]');
    assert.match(await words(), /knees: people can step up/);
    await page.key("j");
    assert.match(await words(), /hips: it needs a ramp or stairs/);
    await page.key("j");
    await page.key("j");
    assert.equal(await page.eval(() => studioMap.tools.ground.layout.step), 3);
    await page.key("Shift+J");
    assert.equal(await page.eval(() => studioMap.tools.ground.layout.step), 1.5);
    assert.match(await words(), /As high as a person/);
    const clipped = await page.eval(() => [...document.querySelectorAll(".tool-body .button, .tool-body .key-list li")].filter((b) => b.getBoundingClientRect().right > document.querySelector(".tool-body").getBoundingClientRect().right - 4).map((b) => b.textContent));
    assert.deepEqual(clipped, []);
  });

  await t.test("a box stands one step higher; before that its shape and size are shown", async () => {
    await page.drag(await at(page, -9.5, -5.5), await at(page, -2.5, -0.5), {
      hold: async () => {
        await wait(60);
        assert.equal(await page.eval(() => studioMap.tools.ground.layout.label.text), "8 x 6 cells, height 0 → 1.5");
        assert.ok(await page.eval(() => studioMap.view.marks.shown.has("block")));
        assert.equal(await textOf(page), start, "nothing has changed yet");
        await shot("layout-1-box");
      },
    });
    assert.equal(await steps(), "raise a block");
    assert.deepEqual([await ground(-10, -6), await ground(-3, -1), await ground(-11, -6), await ground(-2, -1)], [1.5, 1.5, 0, 0]);
    assert.equal(await page.eval(() => studioMap.tools.ground.layout.label), null);
    assert.match(await said(), /Raised to 1.5. People need a ramp or stairs/);
  });

  await t.test("Shift digs, even when it's pressed during the drag; Esc takes it back", async () => {
    const before = await textOf(page);
    await page.down(await at(page, 2.5, 2.5));
    await page.move(await at(page, 5.5, 4.5));
    await page.keyEvent("rawKeyDown", { key: "Shift", code: "ShiftLeft", number: 16 }, ["Shift"]);
    await wait(80);
    assert.equal(await page.eval(() => studioMap.tools.ground.layout.label.text), "4 x 3 cells, height 0 → -1.5");
    await page.up({ modifiers: ["Shift"] });
    await page.keyEvent("keyUp", { key: "Shift", code: "ShiftLeft", number: 16 }, []);
    assert.equal(await ground(3, 3), -1.5);
    assert.equal(await steps(), "dig a block");
    await page.key("Ctrl+Z");
    await page.down(await at(page, 2.5, 2.5));
    await page.move(await at(page, 5.5, 4.5));
    await page.key("Escape");
    await page.up();
    assert.equal(await textOf(page), before);
  });

  await t.test("Page Up lifts the whole block under the pointer, one step for each press", async () => {
    await page.move(await at(page, -6, -3));
    const before = await textOf(page);
    for (const high of [3, 4.5, 6]) {
      await page.key("PageUp");
      await wait(450); // the view follows; the mouse rests
      assert.deepEqual([await ground(-10, -6), await ground(-3, -1), await ground(-11, -6)], [high, high, 0]);
    }
    assert.equal(await steps(), "lift the ground");
    for (let i = 0; i < 3; i++) await page.key("PageDown");
    assert.equal(await textOf(page), before, "and back, though the ground moved away under the pointer");
    // Held down it doesn't race.
    await page.eval(() => { for (let i = 0; i < 20; i++) document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "PageUp", code: "PageUp", repeat: i > 0, bubbles: true, cancelable: true })); });
    assert.equal(await ground(-6, -3), 3);
    await page.key("Ctrl+Z");
    assert.equal(await textOf(page), before);
  });

  await t.test("+ and − do the same on every keyboard, zooming with Ctrl stays the browser's", async () => {
    const press = (key, code, more = {}) => page.eval((init) => !document.querySelector(".viewport").dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init })), { key, code, ...more });
    const now = () => ground(-6, -3);
    for (const [key, code, more] of [["=", "Equal"], ["+", "Equal", { shiftKey: true }], ["+", "BracketRight"], ["*", "BracketRight", { shiftKey: true }], ["+", "NumpadAdd"]]) {
      assert.equal(await press(key, code, more), true);
      assert.equal(await now(), 3, `${key} on ${code}`);
      await press("-", code === "Equal" ? "Minus" : "NumpadSubtract");
      assert.equal(await now(), 1.5);
    }
    for (const [key, code, more] of [["*", "NumpadMultiply"], ["+", "Equal", { ctrlKey: true }], ["-", "Minus", { ctrlKey: true }]]) {
      assert.equal(await press(key, code, more), false);
      assert.equal(await now(), 1.5, key);
    }
    // Letters and digits by their place where the keyboard has others: Arabic, French.
    const tool = () => page.eval(() => studioMap.tool.id);
    await press("&", "Digit1");
    assert.equal(await tool(), "select");
    await press("\u0662", "Digit2");
    assert.equal(await tool(), "ground");
    await press("\u062a", "KeyJ");
    assert.equal(await page.eval(() => studioMap.tools.ground.layout.step), 3);
    await press("\u0640", "KeyJ", { shiftKey: true });
    assert.equal(await page.eval(() => studioMap.tools.ground.layout.step), 1.5);
  });

  await t.test("what stands on a block goes along, and nothing on it is cleared away", async () => {
    await page.eval(() => {
      const { doc, kit } = studioMap;
      void kit;
      doc.change("test", (map) => {
        map.pieces.push({ id: "t1", piece: "tree_green_m", x: -9.4, z: -5.4, y: null, yaw: 0, scale: 1 }, { id: "t2", piece: "crate", x: -5, z: -3, y: 4, yaw: 0, scale: 1 }, { id: "t3", piece: "bush_green", x: 9, z: 6, y: null, yaw: 0, scale: 1 });
        map.player_spawn = [-7, -2];
        return { x0: -12, z0: -8, x1: 12, z1: 8, pieces: true };
      });
    });
    await page.move(await at(page, -4, -2));
    await page.key("PageUp");
    const found = await ask(page, (map, { live, view }) => ({ pieces: map.pieces.length, tree: live.rest(map.pieces[0]), crate: map.pieces[1].y, start: view.heightAt(-6.5, -1.5) }));
    assert.deepEqual(found, { pieces: 3, tree: 3, crate: 5.5, start: 3 });
    // A block on top of it goes along too.
    await page.key("Ctrl+Z");
    await page.click('.step-height[data-step="1"]');
    await page.drag(await at(page, -5.5, -4.5), await at(page, -3.5, -2.5));
    assert.equal(await ground(-5, -4), 2.5);
    await page.move(await at(page, -8.5, -1.5));
    await page.key("PageUp");
    assert.deepEqual([await ground(-9, -2), await ground(-5, -4)], [2.5, 3.5]);
    await page.key("Ctrl+Z");
    await page.key("Ctrl+Z");
    await page.key("Ctrl+Z");
  });

  await t.test("with Shift only what's under the brush; uneven ground keeps its shape", async () => {
    const before = await textOf(page);
    await page.eval(() => studioMap.tools.ground.set({ brush: { ...studioMap.tools.ground.brush, radius: 1 } }));
    await page.move(await at(page, -6, -3));
    await page.key("Shift+PageUp");
    assert.deepEqual([await ground(-7, -4), await ground(-6, -3), await ground(-8, -4), await ground(-5, -3)], [2.5, 2.5, 1.5, 1.5]);
    await page.key("Ctrl+Z");
    assert.equal(await textOf(page), before);
    await page.eval(() => studioMap.tools.ground.set({ brush: { ...studioMap.tools.ground.brush, radius: 2 } }));
    // A hill.
    await page.click('.mode[data-mode="raise"]');
    await page.move(await at(page, 6, 4));
    await page.down();
    await wait(500);
    await page.up();
    const corners = () => ask(page, (map, { live }) => live.grid && [5, 6].flatMap((x) => [4, 5].map((z) => studioMap.view.groundAt(x + 0.3, z + 0.2))));
    const hill = await corners();
    assert.ok(new Set(hill).size > 2);
    await page.move(await at(page, 6, 4));
    await page.key("PageUp"); // also in the other modes of the tool
    (await corners()).forEach((y, i) => assert.ok(Math.abs(y - hill[i] - 1) < 0.012, `${y} was ${hill[i]}`));
    await page.key("Ctrl+Z");
    await page.key("Ctrl+Z");
    await page.click('.mode[data-mode="layout"]');
  });

  await t.test("the land around everything starts a new block instead", async () => {
    await page.move(await at(page, 5, 3));
    await page.key("PageUp");
    assert.deepEqual([await ground(5, 3), await ground(12, 3), await ground(-6, -3)], [1, 0, 1.5]);
    assert.match(await said(), /A new block, height 1\./);
    await wait(450);
    await page.key("PageUp");
    assert.deepEqual([await ground(5, 3), await ground(12, 3)], [2, 0], "the second press lifts what the first one made");
    await page.key("Ctrl+Z");
    await page.key("Ctrl+Z");
  });

  await t.test("pointing at the side of a block means the block", async () => {
    await wait(100);
    assert.equal(await page.eval(() => studioMap.view.marks.shown.has("block")), false, "no outline is left of a block that was undone");
    await page.key("PageUp"); // where the mouse still is
    const wall = await page.eval(() => {
      const p = studioMap.view.stage.toPage(5, 0.5, 5);
      return [p.x, p.y + 1];
    });
    await page.move(wall);
    await wait(60);
    await page.key("PageUp");
    assert.equal(await ground(5, 3), 2);
    await page.key("Ctrl+Z");
    await page.key("Ctrl+Z");
  });

  await t.test("heights are coloured and written down, but only for whoever builds", async () => {
    const shown = () => page.eval(() => [studioMap.view.stage.materials.shared.uHeights.value, studioMap.marking.levels.map((l) => l.text).sort().join(" ")]);
    await wait(150);
    assert.deepEqual(await shown(), [1, "0 1.5"]);
    await shot("layout-2-heights");
    await page.key("g");
    await wait(150);
    assert.deepEqual(await shown(), [0, ""]);
    await page.key("m");
    await wait(100);
    assert.deepEqual(await shown(), [0, ""], "never in the Game view");
    await page.key("t");
    await wait(700);
    assert.deepEqual(await shown(), [1, "0 1.5"]);
    await shot("layout-3-top");
    await page.key("m");
    await wait(100);
    assert.deepEqual(await shown(), [0, ""], "its switch turns it off here too");
    await page.key("m");
    await page.key("1");
    await wait(100);
    assert.deepEqual(await shown(), [0, ""], "by itself only while blocks are laid out");
    await page.key("m");
    await wait(100);
    assert.deepEqual(await shown(), [1, "0 1.5"]);
    await page.key("m");
    await page.key("b");
    await page.key("2");
    await wait(700);
  });

  await t.test("the keys work right after a slider or a typed height", async () => {
    await page.click(".layout-form input[type=range]");
    await page.move(await at(page, -6, -3));
    await wait(80);
    const before = await ground(-6, -3);
    await page.key("PageUp");
    assert.equal(await ground(-6, -3), before + 1);
    await page.key("Ctrl+Z");
    await page.fill(".layout-form .field .input", "2.25");
    await wait(800);
    await page.move(await at(page, -6, -3.2));
    await wait(80);
    await page.key("+");
    assert.equal(await ground(-6, -3), before + 2.25);
    await page.key("Ctrl+Z");
    assert.equal(await page.eval(() => studioMap.tools.ground.layout.step), 2.25);
  });

  await t.test("the round brush draws a block, and Alt goes on at the same height", async () => {
    await page.eval(() => studioMap.tools.ground.layout.setStep(1.5));
    await page.eval(() => [...document.querySelectorAll(".layout-form [role=radio]")].find((b) => b.textContent === "Round").click());
    await page.drag(await at(page, 5, -4), await at(page, 10, -4), { steps: 15 });
    assert.deepEqual([await ground(5, -4), await ground(10, -4), await ground(7, -5)], [1.5, 1.5, 1.5]);
    await page.drag(await at(page, 9, -4), await at(page, 9, 3), { steps: 15, modifiers: ["Alt"] });
    assert.equal(await ground(9, 3), 1.5);
    await page.eval(() => [...document.querySelectorAll(".layout-form [role=radio]")].find((b) => b.textContent === "Box").click());
  });

  await t.test("the list of keys names them, and so does the hint", async () => {
    assert.match(await page.text(".statusbar"), /Page Up and Page Down lift or lower the block under the pointer/);
    await page.key("?");
    await page.waitForSelector(".shortcut-sheet");
    const sheet = await page.text(".shortcut-sheet");
    for (const words of [/Lift the block under the pointer by a step/, /Page Up/, /Only|only what's under the brush/, /Next height of a step/, /Colour the ground by its height/]) assert.match(sheet, words);
    await page.key("Escape");
  });

  await t.test("it's saved as it is, and undone to the start", async () => {
    await save(page);
    const text = await textOf(page);
    assert.equal(fs.readFileSync(path.join(app.root, "art/maps/blocks.map.json"), "utf8"), text);
    const again = await openMap(app, "art/maps/blocks.map.json");
    assert.equal(await textOf(again), text);
    assert.equal(await again.eval(() => studioMap.tools.ground.layout.step), 1.5, "the step is remembered");
    await again.close();
    await undoAll();
    assert.equal(await textOf(page), start);
    page.expectNoErrors();
  });
});

test("a small map laid out in under a minute", { timeout: 300000 }, async (t) => {
  await using app = await startApp({ size: [1280, 720] });
  const page = await makeMap(app, { name: "Rough", template: "empty" });
  const shot = (name) => (process.env.SHOTS ? page.screenshot(path.join(process.env.SHOTS, `${name}.png`)) : null);
  const ground = (x, z) => ask(page, (map, { view }, x, z) => Math.round(view.groundAt(x + 0.5, z + 0.5) * 100) / 100, x, z);
  const empty = await textOf(page);
  await lookAt(page, -1, -1, 33);
  const from = Date.now();
  const box = async (a, b, options) => page.drag(await at(page, ...a), await at(page, ...b), { steps: 10, ...options });
  /** The step by its big button, as anyone would. */
  const step = (high) => page.click(`.step-height[data-step="${high}"]`);

  await page.key("2");
  await step(1.5);
  await box([-14, -11], [11, -5]);
  await step(3);
  await box([-13.5, -10.5], [-7.5, -8.5]);
  await step(0.5);
  await box([6, 2], [12, 7]);
  await step(1.5);
  await box([-13, 2], [-6, 7], { modifiers: ["Shift"] });
  await page.key("3");
  await page.click('.mode[data-mode="ramp"]');
  await box([0.5, 1.5], [0.5, -5.8]);
  await page.key("2");
  await step(1);
  await page.move(await at(page, 9, 4.5));
  await page.key("PageUp");
  assert.deepEqual(await Promise.all([[0, -8], [-10, -10], [9, 4], [-10, 4], [3, 4]].map((c) => ground(...c))), [1.5, 4.5, 1.5, -1.5, 0]);
  const made = await textOf(page);
  let steps = 0;
  for (; await page.eval(() => studioMap.doc.history.canUndo); steps++) await page.key("Ctrl+Z");
  assert.equal(steps, 6, "one step for each thing done");
  assert.equal(await textOf(page), empty);
  for (let i = 0; i < steps; i++) await page.key("Ctrl+Shift+Z");
  assert.equal(await textOf(page), made);
  await save(page);
  const seconds = (Date.now() - from) / 1000;
  t.diagnostic(`${seconds.toFixed(0)} s for five shapes, a lift, undo, redo and saving`);
  assert.ok(seconds < 60);
  await page.move(await at(page, 9, 4.5));
  await wait(300);
  await shot("rough-build");
  await page.key("t");
  await wait(900);
  await shot("rough-top");
  await page.key("b");
  assert.equal(await page.eval(() => studioMap.doc.built), true);
  assert.deepEqual((await page.eval(() => studioMap.checkNow())).map((p) => p.message), []);

  await t.test("in the real game", { skip: !process.env.STUDIO_GAME && "opens the game's window: set STUDIO_GAME=1" }, async () => {
    const game = lendGame(app.root);
    assert.ok(game, "the game must be built");
    const picture = path.join(process.env.SHOTS ?? app.root, "rough-game.png");
    fs.rmSync(picture, { force: true });
    const args = ["--level", "levels/rough/rough.level.ron", "--at", "0,3", "--walk", "N:110", "--screenshot", picture, "--frames", "300", "--mute", "--no-save"];
    const said = await new Promise((resolve) => execFile(game, args, { cwd: app.root, env: { ...process.env, BEVY_ASSET_ROOT: app.root }, timeout: 120000, maxBuffer: 1e8 }, (error, out, err) => resolve(`${error?.message ?? ""}${out}${err}`)));
    assert.ok(fs.existsSync(picture), said.slice(-3000));
  });
  page.expectNoErrors();
});
