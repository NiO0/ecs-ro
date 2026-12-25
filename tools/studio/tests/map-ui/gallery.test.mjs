/** The Map Builder's first page: pictures of every map and level, new ones, copies, and taking them away. And a warp's way back into another map. */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { startApp } from "../browser.mjs";
import { changedLines } from "../helpers.mjs";
import { PAGE, ask, at, lookAt, makeMap, openMap, save, shown, wait } from "./kit.mjs";

test("the gallery of maps", { timeout: 200000 }, async (t) => {
  await using app = await startApp({ size: [1600, 900] });
  const inside = (file) => path.join(app.root, file);
  const shot = (page, name) => (process.env.SHOTS ? page.screenshot(path.join(process.env.SHOTS, `${name}.png`)) : null);
  const menu = (page, name, words) => page.click(`[aria-label="More for ${name}"]`).then(() => page.waitForSelector("[role=menuitem]")).then(() => page.eval((words) => [...document.querySelectorAll("[role=menuitem]")].find((b) => b.textContent.includes(words)).click(), words));
  const cards = (page) => page.eval(() => [...document.querySelectorAll(".map-card:not(.new) b")].map((b) => b.textContent));

  const page = await app.open(PAGE);
  await t.test("shows every map and level with its picture", async () => {
    await page.waitFor(() => document.documentElement.dataset.ready === "true");
    // Those without a picture yet say what they wait for.
    const waiting = await page.eval(() => [...document.querySelectorAll(".map-card:not(.new) .shot:not(:has(img))")].map((s) => s.innerText));
    assert.ok(waiting.length > 0 && waiting.every((w) => w === "Taking its picture..."), JSON.stringify(waiting));
    await shot(page, "gallery-waiting");
    const names = await cards(page);
    for (const name of ["Test Field", "Meadow", "Training Area"]) assert.ok(names.includes(name), names.join());
    for (let i = 0; i < 40 && (await page.eval(() => document.querySelectorAll(".map-card .shot img").length)) < names.length; i++) await wait(500);
    assert.equal(await page.eval(() => document.querySelectorAll(".map-card .shot img").length), names.length);
    await shot(page, "gallery");
  });

  await t.test("asks for a good name for a new map", async () => {
    await page.click(".map-card.new");
    await page.waitForSelector(".newmap .shape");
    await shot(page, "gallery-new");
    await page.fill(".newmap-body .input", "Meadow");
    await page.click(".newmap footer .primary");
    await wait(200);
    assert.ok(await page.exists(".newmap"), "the name of a level that's there isn't taken");
    await page.key("Escape");
  });

  const made = await makeMap(app, { name: "North Road", template: "empty" });
  await t.test("a warp with a way back, into a Blender level and into another map", async () => {
    const lead = async (name, x, z) => {
      await lookAt(made, 0, 0, 30);
      await made.key("7");
      await made.click('.mode[data-mode="warps"]');
      await made.click(await at(made, x + 0.5, z + 0.5));
      await made.waitForSelector(".arrival .item");
      await made.eval((name) => [...document.querySelectorAll(".arrival .item")].find((i) => i.textContent.includes(name)).click(), name);
      await made.waitFor(() => Boolean(document.querySelector(".arrival .plan canvas, canvas.plan, .plan")));
      await wait(1200);
      await made.click(".arrival .plan");
      await made.eval(() => {
        const box = [...document.querySelectorAll(".arrival input[type=checkbox]")].at(-1);
        if (!box.checked) box.click();
      });
      await shot(made, `gallery-arrival-${name.toLowerCase().replaceAll(" ", "_")}`);
      await made.click(".arrival footer .primary");
      await made.waitFor(() => [...document.querySelectorAll(".toast")].some((x) => x.textContent.includes("The way back is made")));
      await made.eval(() => document.querySelectorAll(".toast button").forEach((b) => b.click()));
      await wait(300);
    };
    const field = inside("assets/levels/test_field/test_field.level.ron");
    const before = fs.readFileSync(field, "utf8");
    await lead("Test Field", 6, 4);
    const after = fs.readFileSync(field, "utf8");
    const changed = changedLines(before, after);
    assert.ok(changed.length <= 2 && changed.every((l) => l.startsWith("+") || changed.length === 2), JSON.stringify(changed));
    assert.ok(after.includes("levels/north_road/north_road.level.ron"));
    await save(made);
    // Into a map built here: its map and its level both have it.
    const other = await makeMap(app, { name: "South Road", template: "empty" });
    await other.close();
    await made.waitFor(() => studioMap.catalog.levels.some((l) => l.id === "south_road"));
    await lead("South Road", -6, 4);
    assert.ok(fs.readFileSync(inside("art/maps/south_road.map.json"), "utf8").includes("levels/north_road/north_road.level.ron"));
    assert.ok(fs.readFileSync(inside("assets/levels/south_road/south_road.level.ron"), "utf8").includes("levels/north_road/north_road.level.ron"));
    await save(made);
    const { problems } = await (await fetch(new URL("/api/check", app.url))).json();
    assert.deepEqual(problems.filter((p) => p.severity === "error" && /north_road|south_road|test_field/.test(p.file)), []);
    const south = await openMap(app, "art/maps/south_road.map.json");
    await south.waitFor(() => studioMap.doc.built === true); // found out by building it once more, in the background
    assert.equal(await ask(south, (map) => map.warps.length), 1);
    south.expectNoErrors();
    await south.close();
    made.expectNoErrors();
  });

  await t.test("copies and deletes a map with its level", async () => {
    const first = await app.open(PAGE);
    await first.waitFor(() => document.documentElement.dataset.ready === "true");
    await menu(first, "South Road", "Copy to a new map");
    await first.waitForSelector(".dialog .input");
    await first.fill(".dialog .input", "Third Road");
    await first.click(".dialog footer .primary");
    await first.waitFor(() => [...document.querySelectorAll(".map-card b")].some((b) => b.textContent === "Third Road"));
    for (const file of ["art/maps/third_road.map.json", "assets/levels/third_road/third_road.level.ron", "assets/levels/third_road/third_road.glb"]) assert.ok(fs.existsSync(inside(file)), file);
    // Where others lead there, that's said before anything is gone.
    await menu(first, "South Road", "Delete");
    await first.waitForSelector(".dialog .danger");
    assert.match(await first.text(".dialog"), /Other places lead here\s*North Road (and Third Road lead|leads) to this map/);
    await shot(first, "gallery-delete-led-to");
    await first.key("Escape");
    await menu(first, "Third Road", "Delete");
    await first.waitForSelector(".dialog .danger");
    assert.doesNotMatch(await first.text(".dialog"), /lead here/);
    await shot(first, "gallery-delete");
    await first.click(".dialog .danger");
    await first.waitFor(() => ![...document.querySelectorAll(".map-card b")].some((b) => b.textContent === "Third Road"));
    for (const file of ["art/maps/third_road.map.json", "assets/levels/third_road/third_road.level.ron", "assets/levels/third_road/third_road.glb"]) assert.ok(!fs.existsSync(inside(file)), file);
    assert.ok(!fs.existsSync(inside("assets/levels/third_road")), "its folder goes too");
    assert.ok(fs.existsSync(inside("art/maps/south_road.map.json")));
    // A click on a card opens it.
    await first.click('[aria-label="Open South Road"]');
    await shown(first);
    assert.equal(await first.eval(() => studioMap.doc.path), "art/maps/south_road.map.json");
    first.expectNoErrors();
  });
  page.expectNoErrors();
});
