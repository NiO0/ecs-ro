/** The Character Creator's tools, one by one, with a real mouse and keyboard: drawing, frames, poses, anchors, bringing sheets in, and lost work. */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { encodePng } from "../../lib/png.js";
import { browserPath, startApp } from "../browser.mjs";
import { makeProject } from "../helpers.mjs";

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test("the Character Creator's tools", { skip: !browserPath(), timeout: 240_000 }, async (t) => {
  const project = makeProject();
  t.after(() => project.remove());
  fs.rmSync(path.join(project.root, "art/characters"), { recursive: true, force: true }); // the characters of the real project aren't this test's
  await using app = await startApp({ root: project.root, size: [1600, 900] });
  const page = await app.open("/character/");
  await page.waitFor("document.documentElement.dataset.ready");

  const open = async (file, mode = "draw") => {
    await page.goto(`/character/?file=${file}&mode=${mode}`);
    await page.waitFor("Boolean(window.studioCharacter?.view) && document.documentElement.dataset.ready");
  };
  /** Where a pixel of the drawing is in the window. */
  const at = (x, y) =>
    page.eval((x, y) => {
      const { view } = studioCharacter;
      const box = view.canvas.getBoundingClientRect();
      const [a, b] = view.toScreen(x + 0.5, y + 0.5);
      return [box.left + a / devicePixelRatio, box.top + b / devicePixelRatio];
    }, x, y);
  const drag = async (from, to, options) => page.drag(await at(...from), await at(...to), options);
  const click = async (x, y, options) => page.click(await at(x, y), options);
  /** The drawing on the chosen layer, as rows of letters: `.` for nothing, then a letter for each colour in the order of `colours`. */
  const picture = (x0, y0, w, h, colours) =>
    page.eval((x0, y0, w, h, colours) => {
      const a = studioCharacter;
      const px = a.pixels();
      const hex = (v) => `#${[v & 255, (v >> 8) & 255, (v >> 16) & 255].map((c) => c.toString(16).padStart(2, "0")).join("")}`;
      return Array.from({ length: h }, (_, y) => Array.from({ length: w }, (_, x) => {
        const v = px[(y0 + y) * a.size[0] + x0 + x];
        return v ? "abcdefgh"[colours.indexOf(hex(v))] ?? "?" : ".";
      }).join(""));
    }, x0, y0, w, h, colours);
  const [RED, BLUE] = ["#c83232", "#3264c8"];
  const use = (settings) => page.eval((s) => void studioCharacter.use(s), settings);
  const clear = async () => (await page.key("Escape"), await page.key("Del"));

  await t.test("a blank character", async () => {
    await page.click("text=Blank");
    await page.type("Sketch");
    await page.click("text=Make the character");
    await page.waitFor("Boolean(window.studioCharacter?.view)");
    await use({ colour: RED, second: BLUE, perfect: true, size: 1 });
    page.expectNoErrors();
  });

  await t.test("pencil, second colour, eraser and line", async () => {
    await page.key("b");
    await drag([40, 40], [44, 40]);
    await drag([40, 42], [44, 42], { button: "right" });
    assert.deepEqual(await picture(40, 40, 5, 3, [RED, BLUE]), ["aaaaa", ".....", "bbbbb"]);
    await page.key("e");
    await drag([41, 40], [42, 40]);
    assert.deepEqual(await picture(40, 40, 5, 1, [RED]), ["a..aa"]);
    await clear();
    await page.key("l");
    await drag([40, 40], [44, 44]);
    assert.deepEqual(await picture(40, 40, 5, 5, [RED]), ["a....", ".a...", "..a..", "...a.", "....a"]);
    await clear();
    page.expectNoErrors();
  });

  await t.test("rectangle, fill, replace, pick, and mirrored drawing", async () => {
    await page.key("u");
    await use({ filled: false });
    await drag([40, 40], [44, 43]);
    assert.deepEqual(await picture(40, 40, 5, 4, [RED]), ["aaaaa", "a...a", "a...a", "aaaaa"]);
    await page.key("g");
    await click(42, 41, { button: "right" });
    assert.deepEqual(await picture(40, 40, 5, 4, [RED, BLUE]), ["aaaaa", "abbba", "abbba", "aaaaa"]);
    await page.key("x");
    await click(40, 40, { modifiers: ["Alt"] });
    assert.equal(await page.eval(() => studioCharacter.set.colour), RED);
    await use({ colour: RED, second: BLUE });
    await clear();
    await page.key("b");
    await use({ mirror: true });
    const middle = await page.eval(() => studioCharacter.model.canvas.ground[0]);
    await click(middle - 3, 50);
    assert.deepEqual(await picture(middle - 4, 50, 8, 1, [RED]), [".a....a."]);
    await use({ mirror: false });
    await clear();
    page.expectNoErrors();
  });

  await t.test("select, move, flip, nudge, copy to another frame", async () => {
    await page.key("b");
    await drag([40, 40], [42, 40]);
    await click(40, 41);
    await page.key("m");
    await drag([39, 39], [43, 42]);
    await drag([40, 40], [50, 40]);
    assert.deepEqual(await picture(40, 40, 14, 2, [RED]), ["..........aaa.", "..........a..."]);
    await page.key("Shift+H");
    assert.deepEqual(await picture(48, 40, 6, 2, [RED]), ["..aaa.", "....a."]);
    await page.key("ArrowDown");
    assert.deepEqual(await picture(48, 40, 6, 3, [RED]), ["......", "..aaa.", "....a."]);
    await page.key("Ctrl+C");
    await page.key("Alt+B"); // an empty frame behind this one
    assert.equal(await page.eval(() => studioCharacter.at.index), 1);
    assert.deepEqual(await picture(48, 40, 6, 3, [RED]), ["......", "......", "......"]);
    await page.key("Ctrl+V");
    await page.waitFor(() => studioCharacter.pixels().some((p) => p));
    assert.deepEqual(await picture(48, 40, 6, 3, [RED]), ["......", "..aaa.", "....a."]);
    await page.key("Escape");
    page.expectNoErrors();
  });

  await t.test("frames: copy, delete, and undoing all of it", async () => {
    const count = () => page.eval(() => studioCharacter.animation.frames.length);
    const before = await count();
    await page.key("Alt+N");
    assert.equal(await count(), before + 1);
    await page.key("Alt+C");
    assert.equal(await count(), before);
    for (let i = 0; i < 200 && (await page.eval(() => studioCharacter.doc.dirty)); i++) await page.key("Ctrl+Z");
    assert.equal(await page.eval(() => studioCharacter.doc.dirty), false, "back to where it was saved");
    assert.equal(await page.eval(() => [...studioCharacter.doc.cels.values()].reduce((n, m) => n + m.size, 0)), 0, "nothing is drawn");
    page.expectNoErrors();
  });

  await t.test("arrows go to other frames and directions, when nothing is selected", async () => {
    const where = () => page.eval(() => `${studioCharacter.at.index} ${studioCharacter.at.view}`);
    await page.key("Escape");
    await page.key("b"); // the move tool, in hand after pasting, takes the arrows too
    await page.key("Alt+N");
    assert.equal(await where(), "1 S");
    await page.key("ArrowLeft");
    await page.key("ArrowDown");
    assert.equal(await where(), "0 SW");
    await page.key("ArrowUp");
    await page.key("ArrowRight");
    assert.equal(await where(), "1 S");
    await page.key("Ctrl+Z");
    assert.equal(await page.eval(() => studioCharacter.animation.frames.length), 1);
    page.expectNoErrors();
  });

  await t.test("work that was never saved comes back", async () => {
    await page.key("Escape");
    await page.key("b");
    await drag([40, 40], [44, 40]);
    assert.deepEqual(await picture(40, 40, 5, 1, [RED]), ["aaaaa"]);
    await wait(2200);
    page.leave = true;
    await page.reload();
    await page.waitFor("Boolean(window.studioCharacter?.view)");
    await page.waitForSelector("text=Bring it back");
    assert.deepEqual(await picture(40, 40, 5, 1, [RED]), ["....."]);
    // Drawing on before deciding must not cost the copy.
    await click(60, 60);
    await wait(2200);
    await page.click("text=Bring it back");
    assert.deepEqual(await picture(40, 40, 5, 1, [RED]), ["aaaaa"]);
    await page.key("Ctrl+S");
    await page.waitFor("!studioCharacter.doc.dirty");
    page.expectNoErrors();
  });

  await t.test("brings in a sheet of the game", async () => {
    await page.goto("/character/?file=assets/sprites/gm_female_body.sprite.ron");
    await page.waitForSelector("text=Make the character");
    await page.click("text=Make the character");
    await page.waitFor("Boolean(window.studioCharacter?.view)", "taking the sheet apart");
    const { frames, anchors } = await page.eval(() => {
      const { model, doc } = studioCharacter;
      return { frames: [...doc.cels.values()].reduce((n, m) => n + m.size, 0), anchors: model.animations.flatMap((a) => a.frames).filter((f) => Object.values(f.anchors ?? {}).some((v) => v.neck)).length };
    });
    assert.ok(frames > 20 && anchors > 5, `${frames} pictures, ${anchors} frames with a neck`);
    page.expectNoErrors();
  });

  await t.test("brings in a picture with even cells", async () => {
    const data = new Uint8ClampedArray(96 * 160 * 4);
    for (let row = 0; row < 5; row++) for (let col = 0; col < 3; col++) for (let y = 8; y < 30; y++) for (let x = 12; x < 20; x++) data.set([40 * row + 40, 80 * col + 40, 90, 255], ((row * 32 + y) * 96 + col * 32 + x) * 4);
    const file = path.join(project.root, "grid_test.png");
    fs.writeFileSync(file, await encodePng({ width: 96, height: 160, data }));
    await page.goto("/character/");
    await page.waitFor("document.documentElement.dataset.ready");
    // Without it the browser, which has no window, takes the file dialog as cancelled.
    await page.send("Page.setInterceptFileChooserDialog", { enabled: true });
    await page.click("text=From a picture");
    await page.waitFor("Boolean(document.querySelector('.file-choice'))");
    await page.upload(".file-choice", [file]);
    await page.waitForSelector("text=Make the character");
    await page.click("text=Make the character");
    await page.waitFor("Boolean(window.studioCharacter?.view)");
    assert.deepEqual(await page.eval(() => studioCharacter.model.animations.map((a) => [a.views, a.frames.length])), [["Five", 3]]);
    assert.equal(await page.eval(() => [...studioCharacter.doc.cels.values()].reduce((n, m) => n + m.size, 0)), 15);
    page.expectNoErrors();
  });

  await t.test("poses and anchors move by dragging", async () => {
    await page.goto("/character/");
    await page.waitFor("document.documentElement.dataset.ready");
    await page.click("text=With the posable body");
    await page.waitForSelector(".preset-card canvas");
    await page.type("Dancer");
    await page.click("text=Make the character");
    await page.waitFor("Boolean(window.studioCharacter?.view)");
    await page.eval(() => studioCharacter.go({ mode: "pose", animation: "idle", index: 0, view: "S" }));
    await wait(300);
    const hand = await page.eval(async () => {
      const { jointsOf } = await import("/lib/character/rigdraw.js");
      const j = jointsOf(studioCharacter.model, studioCharacter.frame, "S");
      return [j.wristR ?? j.handR, Object.keys(j)];
    });
    assert.ok(hand[0], hand[1].join());
    const [x, y] = [Math.round(hand[0].x), Math.round(hand[0].y)];
    const print = () => page.eval(() => JSON.stringify([studioCharacter.frame.pose, studioCharacter.frame.anchors.S.handR, [...(studioCharacter.flat(studioCharacter.key).cel?.px ?? [])].reduce((s, v) => (s * 31 + v) >>> 0, 7)]));
    const before = await print();
    await drag([x, y], [x - 14, y - 22]);
    await wait(300);
    const after = await print();
    const [[, a0, p0], [, a1, p1]] = [JSON.parse(before), JSON.parse(after)];
    assert.ok(a1.x < a0.x - 5 && a1.y < a0.y - 10, `the hand followed: ${JSON.stringify([a0, a1])}`);
    assert.notEqual(p0, p1, "the frame was drawn again");
    await page.key("Ctrl+Z");
    assert.equal(await print(), before);

    await page.key("Alt+5");
    await wait(300);
    const neck = await page.eval(() => studioCharacter.frame.anchors.S.neck);
    await drag([Math.round(neck.x), Math.round(neck.y)], [Math.round(neck.x) + 3, Math.round(neck.y) - 2]);
    const moved = await page.eval(() => studioCharacter.frame.anchors.S.neck);
    assert.deepEqual([Math.round(moved.x - neck.x), Math.round(moved.y - neck.y)], [3, -2]);
    page.expectNoErrors();
  });

  await t.test("no shortcut is written with a key's name that Studio doesn't use", async () => {
    // "ArrowLeft" would silently never run: it's "Left" here.
    const wrong = await page.eval(async () => {
      const { shortcuts } = await import("/shared/ui.js");
      return shortcuts.all.flatMap((s) => [s.keys].flat()).filter((k) => /Arrow|Escape|Delete/.test(k));
    });
    assert.deepEqual(wrong, []);
  });
});
