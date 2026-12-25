/**
 * The ways to begin without the posable body, from the first click to the game's folder: a blank canvas, a sheet of the game, and a picture of one's own.
 * `STUDIO_SHOTS=<folder>` keeps pictures of the steps, to look at.
 */

import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { encodePng } from "../../lib/png.js";
import { VIEW_LISTS } from "../../lib/character/model.js";
import { browserPath, startApp } from "../browser.mjs";
import { makeProject } from "../helpers.mjs";
import { gameSheet, lendGame, played } from "./kit.mjs";

const PAUSE = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test("beginning without the posable body", { skip: !browserPath(), timeout: 300_000 }, async (t) => {
  const project = makeProject();
  t.after(() => project.remove());
  const full = (file) => path.join(project.root, file);
  fs.rmSync(full("art/characters"), { recursive: true, force: true }); // the characters of the real project aren't this test's
  const hasGame = lendGame(project.root);
  await using app = await startApp({ root: project.root, size: [1600, 900] });
  const page = await app.open("/character/");

  const shot = async (name) => {
    if (!process.env.STUDIO_SHOTS) return;
    await PAUSE(500);
    await page.screenshot(path.join(process.env.STUDIO_SHOTS, `${name}.png`));
  };
  const gallery = async () => {
    await page.goto("/character/");
    await page.waitFor("document.documentElement.dataset.ready");
  };
  const opened = () => page.waitFor("Boolean(window.studioCharacter?.view) && document.documentElement.dataset.ready");
  const go = (at) => page.eval((at) => void studioCharacter.go(at), at);
  const model = () => page.eval(() => studioCharacter.model);
  const use = (settings) => page.eval((s) => void studioCharacter.use(s), settings);
  const at = (x, y) =>
    page.eval((x, y) => {
      const { view } = studioCharacter;
      const box = view.canvas.getBoundingClientRect();
      const [a, b] = view.toScreen(x + 0.5, y + 0.5);
      return [box.left + a / devicePixelRatio, box.top + b / devicePixelRatio];
    }, x, y);
  const drag = async (from, to, options) => page.drag(await at(...from), await at(...to), options);
  /** Draws a filled box with the rectangle tool. */
  const block = async (colour, from, to) => {
    await use({ tool: "rectangle", colour, filled: true });
    await drag(from, to);
  };
  const drawn = (costume = null) => page.eval((costume) => {
    const a = studioCharacter;
    return a.model.animations.map((x) => [x.id, x.frames.flatMap((f) => (x.views === "Five" ? 5 : 2) && Object.keys({ S: 1, SW: 1, W: 1, NW: 1, N: 1 }).filter((v) => a.flat(`${f.id}/${v}`, costume).cel)).length]);
  }, costume);
  const exportNow = async () => {
    await page.key("Ctrl+E");
    await page.waitForSelector(".export-dialog .sprite-preview");
  };
  const finishExport = async () => {
    await page.click("dialog[open] footer .button:last-child");
    await page.waitForSelector("text=It's in the game's folder now");
    await page.click("text=Done");
  };
  /** Every picture of an exported sheet, put together as the game does, is what the editor shows. */
  const same = async (name, costume, heads = null) => {
    const body = await gameSheet(`sprites/${name}.sprite.ron`, project.root);
    const { canvas, animations } = await model();
    let compared = 0;
    for (const a of animations.filter((x) => body.animations.has(x.id))) for (const [i, f] of a.frames.entries()) for (const view of VIEW_LISTS[a.views]) {
      const shown = await page.eval((key, costume) => {
        const { cel } = studioCharacter.flat(key, costume);
        return cel && { ...cel, px: [...cel.px] };
      }, `${f.id}/${view}`, costume);
      const out = new Uint32Array(canvas.width * canvas.height);
      if (shown) for (let y = 0; y < shown.h; y++) out.set(shown.px.slice(y * shown.w, (y + 1) * shown.w), (shown.y + y) * canvas.width + shown.x);
      const game = played({ body, animation: a.id, frame: i, view }, canvas);
      assert.ok(out.every((v, n) => v === game[n]), `${a.id} ${i} ${view} is the same`);
      compared++;
    }
    return { compared, body, heads };
  };
  const clean = async (name) => {
    // To look at in the real game, in a copy of the project.
    if (process.env.STUDIO_SHOTS) for (const f of fs.readdirSync(full("assets/sprites")).filter((f) => f.startsWith(name))) fs.copyFileSync(full(`assets/sprites/${f}`), path.join(process.env.STUDIO_SHOTS, f));
    const problems = await page.eval(() => fetch("/api/check").then((r) => r.json()));
    assert.ok(!JSON.stringify(problems).includes(name), JSON.stringify(problems).slice(0, 600));
    if (!hasGame) return;
    const answer = await page.eval(() => fetch("/api/validate", { method: "POST" }).then((r) => r.json()));
    assert.notEqual(answer.ok, null, answer.note);
    assert.ok(!JSON.stringify(answer.problems).includes(name), JSON.stringify(answer.problems).slice(0, 800));
  };

  // ---- Blank ----------------------------------------------------------------------------------------

  await t.test("blank: empty frames for standing and walking, with a figure to draw over", async () => {
    await gallery();
    await shot("p1-start");
    await page.click("text=Blank");
    await page.type("Ink Knight");
    await page.click("dialog .pick-field");
    await page.click("text=The posable body");
    await shot("p2-blank");
    await page.click("text=Make the character");
    await opened();
    const m = await model();
    assert.equal(m.rig, null);
    assert.deepEqual(m.animations.map((a) => [a.id, a.views, a.fps, a.frames.length]), [["idle", "Five", 4, 1], ["walk", "Five", 12, 8]]);
    assert.ok(m.ramps.length > 4, "colours to begin with");
    assert.deepEqual(m.layers.map((l) => [l.id, l.kind]), [["guide", "ref"], ["body", "paint"]]);
    assert.equal(await page.eval(() => studioCharacter.layer.id), "body", "ready to draw on");
    assert.ok(await page.eval(() => Boolean(studioCharacter.doc.celOf("guide", "walk3/W"))), "the figure is there on every frame");
    assert.deepEqual(await drawn(), [["idle", 0], ["walk", 0]], "but it isn't part of the drawing");
    assert.deepEqual(await page.eval(() => [...document.querySelectorAll('[aria-label="What to do"] button')].map((b) => b.textContent.trim())), ["Draw", "All sides", "Anchors"], "nothing that needs the posable body");
    await shot("p3-ready");
    page.expectNoErrors();
  });

  await t.test("blank: drawn, and brought to the other frames and directions", async () => {
    await block("#4872b0", [52, 48], [76, 84]);
    await block("#dfa27e", [54, 24], [74, 46]);
    await block("#9a6638", [54, 86], [61, 114]);
    await block("#9a6638", [67, 86], [74, 114]);
    assert.deepEqual(await drawn(), [["idle", 1], ["walk", 0]]);
    // To every direction, through the frame's menu.
    const copy = async (animation) => {
      await page.rightClick(".frame-card");
      await page.click("text=Copy this picture to...");
      await page.eval((animation) => {
        for (const s of document.querySelectorAll("dialog[open] select")) {
          const o = [...s.options].find((o) => o.label === animation || o.label === "Every direction");
          if (!o) continue;
          s.value = o.value;
          s.dispatchEvent(new Event("change", { bubbles: true }));
        }
      }, animation);
      await page.click("text=Copy");
      await page.waitForSelector(".toast");
    };
    await copy("Standing");
    assert.deepEqual(await drawn(), [["idle", 5], ["walk", 0]]);
    await go({ animation: "walk", index: 0, view: "SW" });
    page.expectNoErrors();
  });

  await t.test("blank: one drawing on all frames, then a step on each", async () => {
    await page.eval(() => { studioCharacter.also = "strip"; studioCharacter.tell("settings"); });
    const on = await page.eval(() => studioCharacter.targets().length);
    assert.equal(on, 7, "with the frame itself, all eight");
    await block("#4872b0", [52, 48], [76, 84]);
    await block("#dfa27e", [54, 24], [74, 46]);
    await page.eval(() => { studioCharacter.also = "this"; studioCharacter.tell("settings"); });
    for (let i = 0; i < 8; i++) {
      await go({ index: i });
      const step = [0, 2, 4, 2, 0, -2, -4, -2][i];
      await block("#9a6638", [54 + step, 86], [61 + step, 114 - Math.max(0, step)]);
      await block("#9a6638", [67 - step, 86], [74 - step, 114 + Math.min(0, step)]);
    }
    assert.deepEqual(await drawn(), [["idle", 5], ["walk", 8]]);
    await shot("p4-walk");
    page.expectNoErrors();
  });

  await t.test("blank: what the game still needs, and an animation more", async () => {
    await page.key("Alt+1");
    await page.waitForSelector(".need-list");
    const line = (n) => page.eval((n) => document.querySelectorAll(".need")[n].innerText.replace(/\s+/g, " "), n);
    assert.match(await line(0), /Standing all 5 pictures drawn/);
    assert.match(await line(1), /Walking 8 of 40 pictures drawn/);
    assert.match(await line(5), /Attack: sword not there yet/);
    await shot("p5-needs");
    await page.click(".need:nth-child(6) .button");
    await page.waitFor(() => studioCharacter.at.animation === "attack_sword");
    const a = (await model()).animations.at(-1);
    assert.deepEqual([a.id, a.views, a.hit_frame, a.looping, a.frames.length], ["attack_sword", "Two", 3, false, 6]);
    assert.ok(await page.eval(() => Boolean(studioCharacter.doc.celOf("guide", `${studioCharacter.animation.frames[2].id}/NW`))), "with the figure to draw over");
    // It was one step.
    await page.key("Ctrl+Z");
    assert.equal((await model()).animations.length, 2);
    await page.key("Ctrl+Y");
    assert.equal((await model()).animations.length, 3);
    await page.click(".need:nth-child(2) .button");
    assert.deepEqual(await page.eval(() => [studioCharacter.at.mode, studioCharacter.at.animation, studioCharacter.at.view]), ["draw", "walk", "S"], "the first empty picture");
    page.expectNoErrors();
  });

  await t.test("a picture copied in another program is pasted, and one that's too big is cut into frames", async () => {
    const paste = async (image) => {
      const bytes = [...(await encodePng(image))];
      await page.eval((bytes) => {
        const data = new DataTransfer();
        data.items.add(new File([new Uint8Array(bytes)], "image.png", { type: "image/png" }));
        document.body.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
      }, bytes);
    };
    const plain = (width, height, colour) => ({ width, height, data: new Uint8ClampedArray(new Uint32Array(width * height).fill(colour).buffer) });
    await go({ animation: "walk", index: 0, view: "S" });
    await paste(plain(20, 60, 0xff3232c8));
    await page.waitFor(() => studioCharacter.pixels().some((p) => p));
    assert.equal(await page.eval(() => studioCharacter.pixels().filter((p) => p === 0xff3232c8).length), 1200);
    await page.key("Escape");

    // Five directions below each other, as one animation.
    const sheet = plain(256, 640, 0);
    const px = new Uint32Array(sheet.data.buffer);
    for (let row = 0; row < 5; row++) for (let col = 0; col < 2; col++) for (let y = 40; y < 116; y++) for (let x = 50; x < 78; x++) px[(row * 128 + y) * 256 + col * 128 + x] = 0xff000000 | ((40 * row + 60) << (col * 8));
    const before = (await model()).layers.length;
    await paste(sheet);
    await page.waitForSelector("text=Bring in a picture");
    await shot("p6-bring-in");
    await page.click("text=Bring it in");
    await page.waitFor((n) => studioCharacter.model.layers.length > n, before);
    const made = (await model()).layers.at(-1);
    assert.equal(await page.eval((id) => studioCharacter.doc.cels.get(id).size, made.id), 10, "on two frames, from five sides");
    assert.deepEqual(await page.eval((id) => { const c = studioCharacter.doc.celOf(id, "walk1/N"); return [c.x, c.y, c.w, c.h]; }, made.id), [50, 40, 28, 76], "at the same place");
    await page.key("Ctrl+Z");
    assert.equal((await model()).layers.length, before);
    await page.key("Ctrl+Z");
    page.expectNoErrors();
  });

  await t.test("blank: a costume over it, saved and exported", async () => {
    await go({ mode: "draw", animation: "idle", index: 0, view: "S" });
    await page.click("text=New costume");
    await page.click("text=Empty, to draw myself");
    await page.type("Red Cape");
    await page.click("text=Make it");
    await page.waitFor(() => studioCharacter.model.costumes.length === 1);
    await block("#b0443f", [48, 50], [54, 96]);
    await shot("p7-costume");
    assert.equal(await page.eval(() => studioCharacter.pixels().filter((p) => p).length), 7 * 47, "only the cape is on its layer");
    await page.key("Ctrl+S");
    await page.waitForSelector("text=Saved.");
    await exportNow();
    await shot("p8-export");
    await finishExport();
    const { compared, body } = await same("ink_knight_red_cape", "red_cape");
    assert.equal(compared, 5 + 40);
    assert.ok(!body.animations.has("attack_sword"), "nothing is drawn on it yet: nobody could be seen while it plays");
    // Once it's drawn it comes along by itself.
    await go({ costume: null, animation: "attack_sword", index: 0, view: "SW", layer: "body" });
    await page.eval(() => { studioCharacter.also = "strip"; studioCharacter.tell("settings"); });
    await block("#dfa27e", [54, 24], [74, 114]);
    await page.eval(() => { studioCharacter.also = "this"; studioCharacter.tell("settings"); });
    await go({ costume: "red_cape" });
    await exportNow();
    await finishExport();
    assert.ok((await same("ink_knight_red_cape", "red_cape")).body.animations.has("attack_sword"));
    assert.ok(!fs.existsSync(full("assets/sprites/ink_knight_red_cape.heads.ron")), "it has its own head");
    await clean("ink_knight");
    page.expectNoErrors();
  });

  // ---- From a sheet ---------------------------------------------------------------------------------

  await t.test("a sheet of the game: taken apart, changed, dressed and exported with the game's heads", async () => {
    const files = ["png", "sprite.ron", "frames.ron", "heads.ron", "weapons.ron"].map((e) => full(`assets/sprites/gm_female_body.${e}`)).filter((f) => fs.existsSync(f));
    const prints = () => files.map((f) => crypto.createHash("sha256").update(fs.readFileSync(f)).digest("hex"));
    const before = prints();
    await gallery();
    await page.click("text=From a sheet of the game");
    await page.click("text=Gm Female Body");
    await page.click("text=Make the character");
    await opened();
    const m = await model();
    assert.equal(m.headless, true, "the sheet has no head of its own");
    assert.ok(m.animations.length >= 8);
    await go({ mode: "body", animation: "walk" });
    await shot("p9-sheet-sides");
    await go({ mode: "draw", animation: "idle", index: 0, view: "S" });
    await page.click("text=New costume");
    await page.click("text=Empty, to draw myself");
    await page.type("Sash");
    await page.click("text=Make it");
    await page.waitFor(() => studioCharacter.model.costumes.length === 1);
    const [gx, gy] = m.canvas.ground;
    await block("#4872b0", [gx - 12, gy - 40], [gx + 12, gy - 36]);
    await shot("p10-sheet-draw");
    await page.key("Ctrl+S");
    await page.waitForSelector("text=Saved.");
    await exportNow();
    assert.equal(await page.eval(() => document.querySelector(".export-dialog [aria-checked=true], .export-dialog [aria-pressed=true]").textContent), "The game's heads");
    await shot("p11-sheet-export");
    await finishExport();
    const name = "my_gm_female_body_sash";
    const { body } = await same(name, "sash");
    // The game's heads hang where they hung on the sheet it came from.
    const old = await gameSheet("sprites/gm_female_body.sprite.ron", project.root);
    let heads = 0;
    for (const a of m.animations) for (const [strip] of VIEW_LISTS[a.views].entries()) for (let i = 0; i < a.frames.length; i++) {
      const [was, is] = [old, body].map((s) => {
        const [row, first] = s.animations.get(a.id).strips[strip];
        const key = s.heads.get(a.id)?.[strip]?.[i] ?? s.defaultHead(s.animations.get(a.id), strip);
        return key && [Math.round(key.x), Math.round(key.y - s.frameAt(row, first + i).pivot[1])];
      });
      assert.deepEqual(is, was, `${a.id} ${strip} ${i}`);
      heads++;
    }
    assert.ok(heads > 60, `${heads} heads`);
    await clean(name);
    assert.deepEqual(prints(), before, "the sheet itself stays as it was");
    page.expectNoErrors();
  });

  // ---- From a picture -------------------------------------------------------------------------------

  await t.test("a picture of one's own: cut into cells, with a neck for the game's head", async () => {
    const [w, hh] = [48, 80];
    const image = { width: w * 4, height: hh * 5, data: new Uint8ClampedArray(w * 4 * hh * 5 * 4) };
    const px = new Uint32Array(image.data.buffer);
    for (let r = 0; r < 5; r++) for (let c = 0; c < 4; c++) for (let y = 20; y < 75; y++) for (let x = 14; x < 34; x++) px[(r * hh + y) * w * 4 + c * w + x] = 0xff000000 | (80 + r * 30) | ((90 + c * 30) << 8);
    const file = path.join(project.root, "my_monk.png");
    fs.writeFileSync(file, await encodePng(image));
    await gallery();
    await page.send("Page.setInterceptFileChooserDialog", { enabled: true });
    await page.click("text=From a picture");
    await page.waitForSelector(".file-choice", { hidden: true }).catch(() => {});
    await page.upload(".file-choice", [file]);
    await page.waitForSelector("dialog[open] .grid-preview");
    const fields = "dialog[open] .grid-dialog input[inputmode=decimal]";
    for (const [i, v] of [w, hh, w / 2, 75].entries()) {
      await page.eval((fields, i, v) => {
        const input = document.querySelectorAll(fields)[i];
        input.value = v;
        input.dispatchEvent(new Event("input", { bubbles: true }));
        input.dispatchEvent(new Event("change", { bubbles: true }));
      }, fields, i, v);
    }
    assert.deepEqual(await page.eval(() => [...document.querySelectorAll("dialog[open] .grid-dialog select")].map((s) => s.selectedOptions[0].label)), ["5 rows: front to back"], "the rows follow the size of the cells");
    await shot("p12-picture");
    await page.click("text=Make the character");
    await opened();
    const m = await model();
    assert.equal(m.name, "my monk");
    assert.deepEqual(m.animations.map((a) => [a.id, a.views, a.frames.length]), [["idle", "Five", 4]]);

    // The neck goes on every frame of the direction with one click, then everywhere.
    await go({ mode: "anchors", animation: "idle", index: 0, view: "S" });
    await page.click(await at(m.canvas.ground[0], m.canvas.ground[1] - 55));
    const necks = () => page.eval(() => studioCharacter.model.animations.flatMap((a) => a.frames.flatMap((f) => Object.values(f.anchors).filter((x) => x.neck))).length);
    assert.equal(await necks(), 4);
    await page.click("text=Put them on the 16 pictures without");
    assert.equal(await necks(), 20);
    await shot("p13-anchors");
    // Moving it on all frames of the direction at once.
    await page.click("text=All frames");
    const [x, y] = [m.canvas.ground[0], m.canvas.ground[1] - 55];
    const neck = () => page.eval(() => studioCharacter.model.animations[0].frames.map((f) => f.anchors.S.neck.y));
    const was = await neck();
    await page.drag(await page.eval((x, y) => {
      const { view } = studioCharacter;
      const box = view.canvas.getBoundingClientRect();
      const a = studioCharacter.frame.anchors.S.neck;
      const [sx, sy] = view.toScreen(a.x, a.y);
      return [box.left + sx / devicePixelRatio, box.top + sy / devicePixelRatio];
    }, x, y), await page.eval(() => {
      const { view } = studioCharacter;
      const box = view.canvas.getBoundingClientRect();
      const a = studioCharacter.frame.anchors.S.neck;
      const [sx, sy] = view.toScreen(a.x, a.y - 3);
      return [box.left + sx / devicePixelRatio, box.top + sy / devicePixelRatio];
    }));
    assert.deepEqual(await neck(), was.map((v) => v - 3));
    await page.key("Ctrl+S");
    await page.waitForSelector("text=Saved.");
    await exportNow();
    await page.click("text=The game's heads");
    await finishExport();
    assert.ok(fs.existsSync(full("assets/sprites/my_monk.heads.ron")));
    await clean("my_monk");
    page.expectNoErrors();
  });
});
