// Taking away what was painted, scattered or drawn: with a button that can be seen, and the same in all three.

import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { startApp } from "../browser.mjs";
import { ask, at, lookAt, makeMap, wait } from "./kit.mjs";

const SHOTS = process.env.SHOTS;

test("take away", { timeout: 170000 }, async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  const page = await makeMap(app, { name: "Take away", template: "empty" });
  const shot = (name) => SHOTS && page.screenshot(path.join(SHOTS, `${name}.png`));
  await lookAt(page, 0, 0, 26);
  const away = (on) => page.click(`.away-pair:not([hidden]) [data-away="${on}"]`);
  const pressed = () => page.eval(() => document.querySelector('.away-pair:not([hidden]) [data-away="true"]')?.getAttribute("aria-pressed"));
  const said = () => page.eval(() => document.querySelector(".said")?.innerText ?? "");
  const drag = async (a, b, modifiers) => {
    await page.drag(await at(page, ...a), await at(page, ...b), { steps: 12, modifiers });
    await wait(100);
  };
  const grown = () => ask(page, (map) => ["short", "tall", "flowers"].reduce((sum, kind) => sum + map.cover[kind].filter(Boolean).length, 0));
  const plants = async () => {
    await page.key("4");
    await page.click('.mode[data-mode="plants"]');
  };

  await t.test("plants: grown and taken away with nothing but the buttons, and Undo brings them back", async () => {
    await plants();
    await page.click('.card[data-id="meadow"]');
    await drag([-8, 0], [8, 0]);
    const all = await grown();
    assert.ok(all > 30, `${all} grew`);
    await away(true);
    assert.equal(await page.eval(() => document.querySelector('.card[data-id="meadow"] .name').innerText), "Everything", "it says what goes");
    assert.match(await page.eval(() => document.querySelector(".statusbar").innerText), /should go/);
    await drag([-9, 0], [9, 0]);
    assert.equal(await grown(), 0);
    assert.equal(await page.eval(() => studioMap.doc.history.undoLabel), "take plants away");
    await page.key("Ctrl+Z");
    assert.equal(await grown(), all);
    await shot("takeaway-plants");
  });

  await t.test("one kind of plant alone", async () => {
    await away(true);
    await page.click('.card[data-id="flowers"]');
    const count = (kind) => ask(page, (map, _, kind) => map.cover[kind].filter(Boolean).length, kind);
    const [flowers, tall] = [await count("flowers"), await count("tall")];
    await drag([-9, 0], [9, 0]);
    assert.ok(flowers > 0);
    assert.equal(await count("flowers"), 0);
    assert.equal(await count("tall"), tall, "the grass stays");
    await page.key("Ctrl+Z");
  });

  await t.test("Shift or Alt turns it round while it's held; Esc and another tool go back to growing", async () => {
    await page.click('.card[data-id="tall"]');
    const before = await grown();
    await drag([-8, 6], [8, 6], ["Shift"]);
    const more = await grown();
    assert.ok(more > before, "while taking away, Shift lets grow");
    await page.key("Esc");
    assert.equal(await pressed(), "false");
    await drag([-8, 6], [8, 6], ["Alt"]);
    assert.equal(await grown(), before, "while growing, Alt takes away");
    await away(true);
    await page.key("1");
    await plants();
    assert.equal(await pressed(), "false");
  });

  await t.test("scattered pieces: the mix, or all that grows", async () => {
    await page.key("6");
    await page.click('.mode[data-mode="scatter"]');
    const pieces = () => ask(page, (map) => map.pieces.length);
    await drag([-8, -7], [8, -7]);
    const all = await pieces();
    assert.ok(all > 5, `${all} pieces`);
    await away(true);
    await drag([-9, -7], [9, -7]);
    assert.equal(await pieces(), 0);
    await page.key("Ctrl+Z");
    assert.equal(await pieces(), all);
    // Another mix: these aren't in it.
    await page.eval(() => [...document.querySelectorAll(".palette-more .button")].find((b) => b.innerText === "Rocks").click());
    await drag([-9, -7], [9, -7]);
    assert.equal(await pieces(), all);
    assert.match(await said(), /None of these are in the mix/);
    await page.click('[data-all="true"]');
    await drag([-9, -7], [9, -7]);
    assert.equal(await pieces(), 0);
    assert.equal(await said(), "");
    await shot("takeaway-scatter");
  });

  await t.test("the wrong brush says where the right one is", async () => {
    await drag([-2, 0], [2, 0]);
    assert.match(await said(), /This grass was painted\. Take it away under Paint, Plants/);
    await page.eval(() => studioMap.doc.change("put flowers", (map, kit) => {
      const piece = studioMap.kit.catalog.pieces.find((p) => /^flowers/.test(p.id));
      studioMap.tools.pieces.set({ mode: "place" });
      studioMap.tools.pieces.add("put flowers", [{ piece: piece.id, x: 0.5, z: 10.5, y: null, yaw: 0, scale: 1 }]);
    }));
    await plants();
    await away(true);
    await drag([-1, 10.5], [2, 10.5]);
    assert.match(await said(), /What grows here are pieces/);
  });

  await t.test("a right click on painted grass leads there; Delete says so", async () => {
    await page.key("1");
    const spot = await at(page, -4.5, 0.5);
    await page.move(spot);
    await wait(100);
    await page.key("Del");
    assert.match(await said(), /This grass is painted on/);
    await page.click(spot, { button: "right" });
    await page.waitFor(() => document.querySelector(".menu-item"));
    await page.eval(() => [...document.querySelectorAll(".menu-item")].find((b) => /Take grass away/.test(b.innerText)).click());
    assert.equal(await pressed(), "true");
    await drag([-9, 0], [9, 0]);
    assert.equal(await grown(), 0);
  });

  await t.test("what's drawn: a part with the button, the whole with Delete", async () => {
    await page.key("3");
    await page.click('[data-mode="fence"]');
    await drag([-8, 5], [8, 5]);
    const fences = () => ask(page, (map) => map.drawn.length);
    assert.equal(await fences(), 1);
    assert.match(await said(), /Point at the fence/);
    await away(true);
    assert.equal(await said(), "", "words about the last one go");
    await drag([-1, 5], [1, 5]);
    assert.equal(await fences(), 2, "a gap in the middle leaves two");
    await shot("takeaway-draw");
    await page.key("Ctrl+Z");
    assert.equal(await fences(), 1);
    await page.move(await at(page, 4, 5));
    await wait(100);
    await page.key("Del");
    assert.equal(await fences(), 0);
    await page.key("Ctrl+Z");
    // Whoever chooses a kind wants to draw it.
    await page.click('[data-mode="hedge"]');
    assert.equal(await pressed(), "false");
    await drag([-8, 9], [8, 9]);
    assert.equal(await fences(), 2);
    assert.match(await said(), /Point at the hedge/);
    await page.click('[data-mode="wall"]');
    assert.equal(await said(), "", "words about a hedge aren't for a wall");
  });

  await t.test("raised paths, platforms and ramps have no such pair", async () => {
    for (const mode of ["path", "platform", "ramp", "edge"]) {
      await page.click(`[data-mode="${mode}"]`);
      assert.equal(await page.eval(() => Boolean(document.querySelector(".draw-panel .away-pair:not([hidden])"))), false, mode);
    }
  });

  assert.deepEqual(page.errors, []);
});

test("in a small window the settings of what's drawn need no scrolling", { timeout: 90000 }, async (t) => {
  const app = await startApp({ size: [1280, 720] });
  t.after(() => app.close());
  const page = await makeMap(app, { name: "Small", template: "empty" });
  await page.key("3");
  for (const mode of ["road", "fence", "hedge", "wall", "castle"]) {
    await page.click(`[data-mode="${mode}"]`);
    const hidden = await page.eval(() => {
      const body = document.querySelector(".tool-body").getBoundingClientRect();
      return [...document.querySelectorAll(".tool-body .field, .tool-body .card, .tool-body .key-fold")].filter((el) => el.getBoundingClientRect().bottom > body.bottom).map((el) => el.innerText);
    });
    assert.deepEqual(hidden, [], mode);
  }
  // Unfolded once, the keys are there in every tool.
  await page.click(".tool-body .key-fold");
  await page.key("4");
  assert.equal(await page.eval(() => document.querySelector(".tool-body .key-list").checkVisibility()), true);
  assert.deepEqual(page.errors, []);
});
