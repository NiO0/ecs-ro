/** Putting down many pieces one after the other, and finding them in the list. */

import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { startApp } from "../browser.mjs";
import { ask, at, lookAt, makeMap, wait } from "./kit.mjs";

test("placing", { timeout: 200000 }, async (t) => {
  await using app = await startApp({ size: [1280, 720] });
  const page = await makeMap(app, { name: "Placing", template: "empty" });
  const shot = (name) => (process.env.SHOTS ? page.screenshot(path.join(process.env.SHOTS, `${name}.png`)) : null);
  const placed = () => ask(page, (map) => map.pieces.map((p) => p.piece));
  const inHand = () => page.eval(() => studioMap.tools.pieces.piece);
  const note = () => page.eval(() => document.querySelector(".pointer-note:not([hidden])")?.textContent ?? "");
  const take = async (id) => {
    // As the wheel would: the foot of the panel can lie over the last cards.
    await page.eval((id) => void document.querySelector(`.card[data-piece="${id}"]`).scrollIntoView({ block: "center" }), id);
    await page.click(`.card[data-piece="${id}"]`);
    await page.eval((id) => studioMap.view.models.load(id).then(() => 1), id);
  };
  await lookAt(page, 0, 0, 32);

  await t.test("a piece stays in hand until Escape or a right click", async () => {
    await page.key("6");
    await take("cottage_green");
    await page.click(await at(page, -9, -4));
    await wait(120);
    assert.match(await note(), /Click for another one. Esc or right click: done/);
    await shot("placing-note");
    await page.click(await at(page, 3, -4));
    assert.deepEqual(await placed(), ["cottage_green", "cottage_green"]);
    assert.equal(await inHand(), "cottage_green");
    assert.ok(await page.eval(() => document.querySelector('.card[data-piece="cottage_red"]').checkVisibility()), "the list is still there");
    await page.key("Escape");
    assert.equal(await inHand(), null);
    assert.equal(await note(), "");
    assert.equal(await page.eval(() => studioMap.tool.id), "pieces");
    await take("cabin");
    await page.click(await at(page, -4, 7));
    await page.rightClick(await at(page, 4, 9));
    assert.equal(await inHand(), null);
    assert.equal(await page.exists(".menu"), false);
  });

  await t.test("a double click doesn't put two into each other, nor a click on a house", async () => {
    await take("cottage_red");
    const p = await at(page, 11, 6);
    await page.click(p);
    await page.click(p);
    assert.equal((await placed()).filter((id) => id === "cottage_red").length, 1);
    await page.move(await at(page, 0, 12));
    await page.click(await at(page, 3.5, -4));
    assert.equal((await placed()).filter((id) => id === "cottage_red").length, 1);
    assert.match(await page.text(".statusbar"), /doesn't fit here: Cottage, green roof is in the way. Alt and a click puts it there anyway/);
    await page.click(await at(page, 3.5, -4), { modifiers: ["Alt"] });
    assert.equal((await placed()).filter((id) => id === "cottage_red").length, 2);
    await page.key("Ctrl+Z");
    // Taken back, the place is free again without moving the mouse.
    await page.click(p);
    await page.key("Ctrl+Z");
    await page.key("Ctrl+Z");
    await page.move(await at(page, 11, 6.2));
    await page.click(p);
    assert.equal((await placed()).filter((id) => id === "cottage_red").length, 1);
    await page.key("Escape");
  });

  await t.test("with nothing in hand, a click takes what's on the map", async () => {
    await page.drag(await at(page, -9, -2.6, 1), await at(page, -9, 2.4, 1), { steps: 6 });
    assert.equal(await page.eval(() => studioMap.tool.id), "select");
    const house = await ask(page, (map) => map.pieces[0]);
    assert.ok(house.z > 0, `it stands at ${house.z}`);
  });

  await t.test("one that's dragged from the list is chosen where it was dropped", async () => {
    await page.key("6");
    await page.drag('.card[data-piece="house_red"]', await at(page, 0, 9), { steps: 8 });
    await wait(120);
    assert.deepEqual([(await placed()).at(-1), await inHand(), await page.eval(() => studioMap.tool.id)], ["house_red", null, "pieces"]);
    const { x } = await ask(page, (map) => map.pieces.at(-1));
    await page.key("R");
    await page.key("Left");
    const now = await ask(page, (map) => map.pieces.at(-1));
    assert.deepEqual([now.yaw, now.x < x], [90, true]);
    await page.key("Del");
    assert.ok(!(await placed()).includes("house_red"));
  });

  await t.test("while there are words in the search, the kind says All kinds, and comes back", async () => {
    await page.key("6");
    const kind = () => page.eval(() => document.querySelector(".palette-top select").selectedOptions[0].textContent);
    assert.equal(await kind(), "Buildings");
    await page.click(".palette-top input[type=search]");
    await page.type("barrel");
    assert.ok(await page.exists('.card[data-piece="barrel"]'));
    assert.equal(await kind(), "All kinds");
    await shot("placing-search");
    await page.eval(() => {
      const search = document.querySelector(".palette-top input[type=search]");
      search.value = "";
      search.dispatchEvent(new Event("input"));
    });
    assert.equal(await kind(), "Buildings");
  });

  page.expectNoErrors();
});
