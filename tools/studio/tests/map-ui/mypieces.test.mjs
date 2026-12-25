/** "My pieces" in a low window: files that couldn't be used don't push the pieces out of sight. Without Blender: only what the page shows. */

import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { makeMap, startWithoutPieces } from "./kit.mjs";

test("two broken files", { timeout: 60000 }, async () => {
  await using app = await startWithoutPieces({ size: [1280, 720], blender: { places: [] } });
  const page = await makeMap(app, { name: "Own", template: "empty" });
  await page.key("6");
  await page.eval(() => {
    const { blender } = studioMap;
    const why = "Blender can't read this file. It may be broken or only half copied. Open it in Blender and save it again.";
    clearTimeout(blender.timer);
    blender.now = { ...blender.now, blender: { found: true, message: "" }, files: ["red_house", "blue_house"].map((id) => ({ path: `art/pieces/${id}.blend`, state: "failed", problems: [why], pieces: [id] })) };
    const groups = document.querySelector(".palette-top select");
    groups.value = "My pieces";
    groups.dispatchEvent(new Event("change", { bubbles: true }));
    studioMap.tell("blender");
  });
  const lines = () => page.eval(() => [...document.querySelectorAll(".own-line.warn")].map((l) => [l.querySelector(".own-head").innerText.trim(), l.querySelector(".own-more").checkVisibility(), l.offsetHeight]));
  const two = await lines();
  assert.equal(two.length, 2);
  for (const [words, open, high] of two) {
    assert.match(words, /couldn't be used/);
    assert.equal(open, false);
    assert.ok(high < 45, `${high} px high`);
  }
  await page.click(".own-line .own-head");
  assert.deepEqual((await lines()).map(([, open]) => open), [true, false]);
  assert.match(await page.text(".own-line .own-more"), /Open it in Blender and save it again/);
  if (process.env.SHOTS) await page.screenshot(path.join(process.env.SHOTS, "mypieces-broken.png"));
  page.expectNoErrors();
});
