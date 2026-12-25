/** What an artist's hands do without thinking, and what goes wrong between one press and the next. */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { browserPath, startApp } from "../browser.mjs";
import { makeProject } from "../helpers.mjs";

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test("drawing with habits from other programs", { skip: !browserPath(), timeout: 240_000 }, async (t) => {
  const project = makeProject();
  t.after(() => project.remove());
  fs.rmSync(path.join(project.root, "art/characters"), { recursive: true, force: true }); // the characters of the real project aren't this test's
  await using app = await startApp({ root: project.root, size: [1600, 900] });
  const page = await app.open("/character/");
  await page.waitFor("document.documentElement.dataset.ready");

  /** Where a pixel of the drawing is in the window. */
  const at = (x, y) =>
    page.eval((x, y) => {
      const { view } = studioCharacter;
      const box = view.canvas.getBoundingClientRect();
      const [a, b] = view.toScreen(x + 0.5, y + 0.5);
      return [box.left + a / devicePixelRatio, box.top + b / devicePixelRatio];
    }, x, y);
  const drag = async (from, to, options) => page.drag(await at(...from), await at(...to), options);
  const use = (settings) => page.eval((s) => void studioCharacter.use(s), settings);
  const go = (to) => page.eval((to) => studioCharacter.go(to), to);
  /** How many pixels the layer in hand has here. */
  const count = () => page.eval(() => studioCharacter.pixels().reduce((n, p) => n + (p ? 1 : 0), 0));
  const box = () => page.eval(() => { const c = studioCharacter.doc.celOf(studioCharacter.at.layer, studioCharacter.key); return c && [c.x, c.y, c.w, c.h]; });

  await t.test("a blank character", async () => {
    await page.click("text=Blank");
    await page.type("Habits");
    await page.click("text=Make the character");
    await page.waitFor("Boolean(window.studioCharacter?.view)");
    await use({ tool: "pencil", colour: "#c83232", second: "#3264c8", perfect: true, size: 1 });
    page.expectNoErrors();
  });

  await t.test("the view stays while the first strokes are drawn", async () => {
    const look = () => page.eval(() => { const { zoom, x, y } = studioCharacter.view; return [zoom, x, y]; });
    const before = await look();
    await drag([40, 40], [49, 40]);
    // Eight frames as wide as this are too many for the row: it gets a scrollbar.
    await go({ animation: "walk", index: 0 });
    await wait(100);
    await go({ animation: "idle", index: 0 });
    await wait(100);
    assert.deepEqual(await look(), before);
    await page.key("0");
    assert.ok((await look())[0] <= 8, "a line isn't blown up to fill the window");
    await page.key("Ctrl+Z");
    page.expectNoErrors();
  });

  await t.test("keys pressed during a stroke don't disturb it", async () => {
    await drag([40, 40], [49, 40]);
    // Undo would take the line away and the stroke bring it back; another frame would get this one's whole picture.
    await drag([40, 45], [49, 45], { hold: async () => { for (const k of ["Ctrl+Z", ".", "Del", "e"]) await page.key(k); } });
    assert.equal(await count(), 20);
    assert.deepEqual(await page.eval(() => [studioCharacter.at.index, studioCharacter.set.tool]), [0, "pencil"]);
    await drag([40, 50], [49, 50], { hold: () => page.key("Esc") });
    assert.equal(await count(), 20, "Esc calls the stroke off");
    page.expectNoErrors();
  });

  await t.test("a frame that the rig draws during a stroke isn't covered by the old one", async () => {
    await go({ animation: "walk", index: 0 });
    await drag([40, 40], [44, 40], { hold: () => page.eval(() => {
      const { doc, key } = studioCharacter;
      doc.change("something else", (tx) => tx.set("body", key, { x: 60, y: 60, w: 3, h: 1, px: new Uint32Array(3).fill(0xff00ff00) }));
    }) });
    assert.equal(await count(), 8, "both are there");
    await page.key("Ctrl+Z");
    assert.equal(await count(), 3);
    await page.key("Ctrl+Z");
    await go({ animation: "idle", index: 0 });
  });

  await t.test("a stroke ends if the button went up where nobody saw it", async () => {
    await page.down(await at(60, 40));
    await page.move(await at(64, 40));
    page.held = undefined;
    await page.move(await at(64, 44));
    assert.equal(await count(), 28, "as far as it was seen, with its corner thinned");
    await drag([60, 50], [62, 50]);
    assert.equal(await count(), 31, "and the next one works");
  });

  await t.test("Space moves the canvas right after a button was pressed, and doesn't press it again", async () => {
    const middle = await at(64, 64);
    const x = () => page.eval(() => studioCharacter.view.x);
    for (const what of [".toolbar.upright [aria-label=Pencil]", "text=Add a copy of this frame", ".swatch", "text=More for this frame"]) {
      await page.click(what);
      if (await page.exists(".menu:popover-open")) await page.key("Esc");
      await page.hover(middle);
      const [from, pixels, frames] = [await x(), await count(), await page.eval(() => studioCharacter.animation.frames.length)];
      const space = { key: " ", code: "Space", number: 32, text: " " };
      await page.keyEvent("keyDown", space, []);
      await page.drag(middle, [middle[0] + 24, middle[1]]);
      await page.keyEvent("keyUp", space, []);
      assert.deepEqual([(await x()) - from, await count(), await page.eval(() => studioCharacter.animation.frames.length)], [24, pixels, frames], what);
    }
    page.expectNoErrors();
  });

  await t.test("Enter in the brush size gives the keys back to the tools", async () => {
    await page.click(".option-bar .input");
    await page.key("Ctrl+A");
    await page.type("4");
    await page.key("Enter");
    await wait(30);
    await page.key("e");
    assert.deepEqual(await page.eval(() => [studioCharacter.set.size, studioCharacter.set.tool]), [4, "eraser"]);
    await use({ size: 1, tool: "pencil" });
  });

  await t.test("a pen's other end rubs out", async () => {
    const before = await count();
    const [x, y] = await at(40, 40);
    await page.eval((x, y, to) => {
      const canvas = document.querySelector(".paper");
      canvas.setPointerCapture = canvas.releasePointerCapture = () => {}; // there is no real pen
      for (const [type, cx, buttons] of [["pointerdown", x, 32], ["pointermove", to, 32], ["pointerup", to, 0]]) canvas.dispatchEvent(new PointerEvent(type, { clientX: cx, clientY: y, button: type === "pointermove" ? -1 : 5, buttons, pointerId: 7, pointerType: "pen", bubbles: true }));
      delete canvas.setPointerCapture;
      delete canvas.releasePointerCapture;
    }, x, y, (await at(49, 40))[0]);
    assert.equal(await count(), before - 10);
    page.expectNoErrors();
  });

  await t.test("four turns end where they began", async () => {
    await page.key("m");
    await drag([40, 45], [46, 48]);
    const before = await box();
    for (let i = 0; i < 4; i++) await page.click("text=Turn right");
    assert.deepEqual(await box(), before);
    assert.deepEqual(await page.eval(() => { const s = studioCharacter.selection; return [s.indexOf(1) % 128, Math.floor(s.indexOf(1) / 128)]; }), [40, 45]);
    await page.key("Esc");
  });

  await t.test("copying nothing says so, and keeps what was copied before", async () => {
    await page.key("m");
    await drag([40, 45], [46, 45]);
    await page.key("Ctrl+C");
    await drag([10, 10], [14, 14]);
    await page.key("Ctrl+C");
    await page.waitForSelector(`text=There's nothing on "Body" to copy in the selection.`);
    assert.equal(await page.eval(() => studioCharacter.clipboard.w), 7);
    await page.key("Esc");
    page.expectNoErrors();
  });
});
