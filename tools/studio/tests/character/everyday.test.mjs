/** Everyday work on a character that's drawn by hand: bringing pictures to other frames, costumes, copies in other colours. */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { browserPath, startApp } from "../browser.mjs";
import { makeProject } from "../helpers.mjs";

test("everyday work on a drawn character", { skip: !browserPath(), timeout: 240_000 }, async (t) => {
  const project = makeProject();
  t.after(() => project.remove());
  fs.rmSync(path.join(project.root, "art/characters"), { recursive: true, force: true }); // the characters of the real project aren't this test's
  await using app = await startApp({ root: project.root, size: [1600, 900] });
  const page = await app.open("/character/");
  await page.waitFor("document.documentElement.dataset.ready");

  const go = (to) => page.eval((to) => studioCharacter.go(to), to);
  const use = (settings) => page.eval((s) => void studioCharacter.use(s), settings);
  const model = () => page.eval(() => structuredClone(studioCharacter.model));
  const at = (x, y) => page.eval((x, y) => { const { view } = studioCharacter; const box = view.canvas.getBoundingClientRect(); const [a, b] = view.toScreen(x + 0.5, y + 0.5); return [box.left + a / devicePixelRatio, box.top + b / devicePixelRatio]; }, x, y);
  const block = async (colour, from, to) => (await use({ tool: "rectangle", colour, filled: true }), page.drag(await at(...from), await at(...to)));
  /** The colour of a pixel as a costume shows it. */
  const colour = (costume, x, y) => page.eval((costume, x, y) => { const { cel } = studioCharacter.flat(studioCharacter.key, costume); const p = x < cel.x || y < cel.y || x >= cel.x + cel.w || y >= cel.y + cel.h ? 0 : cel.px[(y - cel.y) * cel.w + x - cel.x]; return p && [p & 255, (p >> 8) & 255, (p >> 16) & 255]; }, costume, x, y);
  const choose = (label, option) => page.eval((label, option) => {
    const field = [...document.querySelectorAll("dialog[open] .field")].find((f) => f.querySelector(".field-label")?.textContent === label);
    const select = field.querySelector("select");
    select.value = [...select.options].find((o) => o.text === option).value;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  }, label, option);
  const says = () => page.eval(() => document.querySelector("dialog[open] p.hint").textContent);
  const turn = (name, by) => page.eval((name, by) => {
    const row = [...document.querySelectorAll("dialog[open] details.changer")].find((d) => d.querySelector("summary .cut").textContent === name);
    row.open = true;
    const hue = row.querySelector("input[type=range]");
    hue.value = by;
    for (const e of ["input", "change"]) hue.dispatchEvent(new Event(e, { bubbles: true }));
  }, name, by);
  const rows = () => page.eval(() => [...document.querySelectorAll("dialog[open] details.changer summary .cut")].map((s) => s.textContent));

  await t.test("a picture is copied to all the frames of an animation at once", async () => {
    await page.click("text=Blank");
    await page.type("Everyday");
    await page.click("text=Make the character");
    await page.waitFor("Boolean(window.studioCharacter?.view)");
    await go({ animation: "walk", index: 0, view: "S" });
    await block("#dfa27e", [55, 30], [72, 112]);
    await page.rightClick(".frame-card");
    await page.click("text=Copy this picture to...");
    assert.equal(await says(), "It goes to 1 picture.", "the next frame");
    await choose("Frame", "1");
    assert.match(await says(), /the picture itself/);
    await page.click("text=Copy");
    assert.ok(await page.exists("dialog[open]"), "there's nothing to copy onto itself");
    await choose("Frame", "All 8 frames");
    await choose("Direction", "Every direction");
    assert.equal(await says(), "It goes to 39 pictures.");
    await page.click("text=Copy");
    await page.waitForSelector("text=Copied to 39 pictures.");
    assert.equal(await page.eval(() => studioCharacter.doc.cels.get("body").size), 40);
    await page.key("Ctrl+Z");
    assert.equal(await page.eval(() => studioCharacter.doc.cels.get("body").size), 1);
    await page.key("Ctrl+Y");
    page.expectNoErrors();
  });

  await t.test("messages don't cover the layers or the frames", async () => {
    await page.eval(async () => (await import("/shared/ui.js")).toast("A message that takes two lines, because it has rather a lot to say about something.", { time: 0 }));
    const [toast, layers, frames] = [await page.rect(".toast:last-child"), await page.rect(".right-dock"), await page.rect(".frame-card")];
    assert.ok(toast.x + toast.width <= layers.x, "beside the panels");
    assert.ok(toast.y + toast.height <= frames.y, "above the timeline");
    await page.eval(() => document.querySelectorAll(".toast").forEach((x) => x.remove()));
    page.expectNoErrors();
  });

  await t.test("a copy of a costume in other colours can have another skin too", async () => {
    await page.click("text=New costume");
    assert.ok(!(await page.exists("text=The same in other colours...")), "there's no costume yet");
    await page.click("text=Empty, to draw myself");
    await page.type("Shirt");
    await page.click("text=Make it");
    await page.waitFor(() => studioCharacter.model.costumes.length === 1);
    await block("#b0443f", [55, 50], [72, 80]);
    await page.click("text=New costume");
    await page.click("text=The same in other colours...");
    assert.deepEqual(await rows(), ["Red", "Skin"], "only the colours it's drawn with");
    await page.type("Orc");
    await turn("Skin", 100);
    await page.click("text=Make it");
    await page.waitFor(() => studioCharacter.costume?.name === "Orc");
    const [skin, shirt] = [await colour("orc", 60, 40), await colour("orc", 60, 60)];
    assert.ok(skin[1] > skin[0], `green: ${skin}`);
    assert.deepEqual(shirt, [0xb0, 0x44, 0x3f]);
    assert.deepEqual(await colour("shirt", 60, 40), [0xdf, 0xa2, 0x7e], "the costume it's from stays");

    // Later the shirt gets another colour as well, though it had none of its own.
    await page.rightClick('.outfit[data-id="orc"]');
    await page.click("text=Change its colours...");
    await turn("Red", -140);
    await page.click("text=Change");
    await page.waitFor(() => studioCharacter.costume.recolour.length === 2);
    assert.deepEqual(await colour("orc", 60, 40), skin);
    assert.ok((await colour("orc", 60, 60))[2] > 150, "blue");

    await page.rightClick('.outfit[data-id="orc"]');
    await page.click("text=Make it independent...");
    await page.click("text=Make it independent");
    await page.waitFor(() => !studioCharacter.costume.of);
    assert.deepEqual(await colour("orc", 60, 40), skin, "cut loose it keeps its skin");
    assert.equal((await model()).costumes.length, 2);
    page.expectNoErrors();
  });
});
