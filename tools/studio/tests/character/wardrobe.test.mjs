/**
 * Costumes, layers, colours, poses and exports, through the menus and dialogs, with a character of the first version.
 * `STUDIO_SHOTS=<folder>` keeps pictures of the steps, to look at.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { openAttach, openSprite } from "../../lib/sprite.js";
import { browserPath, startApp } from "../browser.mjs";
import { makeProject } from "../helpers.mjs";

const FILE = "art/characters/first/character.json";

test("the wardrobe, layers, colours and poses", { skip: !browserPath(), timeout: 240_000 }, async (t) => {
  const project = makeProject();
  t.after(() => project.remove());
  const full = (file) => path.join(project.root, file);
  fs.rmSync(full("art/characters"), { recursive: true, force: true }); // the characters of the real project aren't this test's
  fs.cpSync(fileURLToPath(new URL("./first-character", import.meta.url)), full("art/characters/first"), { recursive: true });
  await using app = await startApp({ root: project.root, size: [1600, 900] });
  const page = await app.open(`/character/?file=${FILE}`);
  await page.waitFor("Boolean(window.studioCharacter?.view) && document.documentElement.dataset.ready");

  const shot = async (name) => {
    if (!process.env.STUDIO_SHOTS) return;
    await new Promise((resolve) => setTimeout(resolve, 500));
    await page.screenshot(path.join(process.env.STUDIO_SHOTS, `${name}.png`));
  };
  const go = (at) => page.eval((at) => void studioCharacter.go(at), at);
  const model = () => page.eval(() => studioCharacter.model);
  const at = () => page.eval(() => ({ ...studioCharacter.at }));
  const costume = async (id) => (await model()).costumes.find((c) => c.id === id);
  /** A number that tells pictures apart: what's worn, in this frame and view. */
  const look = (where = {}) =>
    page.eval((where) => {
      const a = studioCharacter;
      const old = { ...a.at };
      a.go(where);
      const { cel } = a.flat(a.key);
      a.go(old);
      return cel ? cel.px.reduce((n, p) => (Math.imul(n, 31) + p) >>> 0, cel.x * 1000 + cel.y) : 0;
    }, where);
  const colours = () => page.eval(() => new Set([...studioCharacter.flat(studioCharacter.key).cel.px]).size);
  const row = (id) => `.dock.layers [data-id="${id}"]`;
  const layerMenu = async (id, item) => {
    await page.rightClick(row(id));
    await page.click(`text=${item}`);
  };
  const more = async (dock, item) => {
    await page.click(`.dock.${dock} > header .button:last-child`);
    await page.click(`text=${item}`);
  };
  const frame = { animation: "walk", index: 0, view: "SW" };

  await t.test("a costume from ready parts, and another that shows it in other colours", async () => {
    await page.click("text=New costume");
    await page.click("text=From ready parts...");
    await page.click("text=Leather scout");
    await shot("1-new-costume");
    await page.click("text=Make it");
    await page.waitFor(() => studioCharacter.model.costumes[0]?.layers.length > 0, 20_000);
    const scout = (await at()).costume;
    assert.equal((await costume(scout)).name, "Leather scout");
    await shot("2-dressed");

    await page.click("text=New costume");
    await page.click("text=The same in other colours...");
    await page.type("Night scout");
    await page.click("details.changer summary");
    await page.eval(() => {
      const [hue] = document.querySelectorAll("details.changer[open] input[type=range]");
      hue.value = 150;
      hue.dispatchEvent(new Event("input", { bubbles: true }));
      hue.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await shot("3-variant");
    await page.click("text=Make it");
    await page.waitFor(() => Boolean(studioCharacter.costume.of));
    const night = (await at()).costume;
    const made = await costume(night);
    assert.deepEqual([made.name, made.of, made.layers.length], ["Night scout", scout, 0]);
    assert.ok(made.recolour.length > 0);
    assert.notEqual(await look({ costume: night, ...frame }), await look({ costume: scout, ...frame }));
    page.expectNoErrors();
  });

  await t.test("a mask hides the body under one costume only", async () => {
    const [scout, night] = (await model()).costumes.map((c) => c.id);
    await go({ mode: "draw", costume: scout, ...frame });
    const before = { scout: await look(), night: await look({ costume: night }), body: await look({ costume: null }) };
    await more("layers", "Mask: hide parts of the body");
    const mask = (await costume(scout)).layers.find((l) => l.kind === "mask" && l.name === "Hide parts");
    assert.equal((await at()).layer, mask.id);
    await page.key("b");
    await page.eval(() => studioCharacter.use({ size: 12 }));
    const paper = await page.rect(".paper");
    await page.drag([paper.x + paper.width * 0.45, paper.y + paper.height * 0.3], [paper.x + paper.width * 0.55, paper.y + paper.height * 0.3]);
    await shot("4-mask");
    assert.notEqual(await look(), before.scout, "part of the face is gone");
    assert.notEqual(await look({ costume: night }), before.night, "also in the variant, which follows it");
    assert.equal(await look({ costume: null }), before.body, "the body itself is whole");
    await page.key("Ctrl+Z");
    assert.equal(await look(), before.scout);
    await page.key("Ctrl+Z");
    assert.ok(!(await costume(scout)).layers.some((l) => l.id === mask.id));
    page.expectNoErrors();
  });

  await t.test("layers: copy, join, lock, hide, and all into one", async () => {
    const [scout] = (await model()).costumes.map((c) => c.id);
    await go({ costume: scout, ...frame });
    const before = await look();
    const [first] = (await costume(scout)).layers.filter((l) => l.kind === "rig" && l.side !== "back").sort((a, b) => b.z - a.z);
    const count = (await costume(scout)).layers.length;
    await layerMenu(first.id, "Duplicate");
    const copy = (await at()).layer;
    assert.notEqual(copy, first.id);
    assert.equal((await costume(scout)).layers.length, count + 1);
    await shot("5-layers");
    await layerMenu(copy, "Join with the one below");
    assert.equal((await costume(scout)).layers.length, count);
    assert.equal(await look(), before, "the same picture in the same place");
    const back = await look({ view: "N" });
    await more("layers", "Join the costume's layers");
    const joined = await costume(scout);
    assert.ok(joined.layers.filter((l) => l.kind !== "mask").length <= 5, `${joined.layers.map((l) => l.name)}`);
    assert.ok(joined.layers.every((l) => l.kind !== "rig"));
    assert.deepEqual([await look(), await look({ view: "N" })], [before, back], "it still looks the same, from both sides");
    await shot("5b-joined");
    await page.key("Ctrl+Z");
    await page.key("Ctrl+Z");
    await page.key("Ctrl+Z");
    assert.equal((await costume(scout)).layers.length, count);

    // Hidden only here; and a locked layer takes no paint.
    const body = await look({ costume: null });
    await page.hover(row("hair_bob"));
    await page.click(`${row("hair_bob")} .layer-buttons .button:last-child`);
    assert.ok((await costume(scout)).hide.includes("hair_bob"), `hidden: ${(await costume(scout)).hide}`);
    assert.equal(await look({ costume: null }), body);
    await page.key("Ctrl+Z");
    await go({ layer: first.id });
    await page.hover(row(first.id));
    await page.click(`${row(first.id)} .layer-buttons .button:first-child`);
    assert.equal((await costume(scout)).layers.find((l) => l.id === first.id).locked, true);
    await page.key("b");
    const paper = await page.rect(".paper");
    await page.click([paper.x + paper.width / 2, paper.y + paper.height / 2]);
    assert.equal(await look(), before);
    await page.key("Ctrl+Z");
    page.expectNoErrors();
  });

  await t.test("colours: a palette from a file, a ramp changed in the drawing, and fewer colours", async () => {
    const [scout] = (await model()).costumes.map((c) => c.id);
    await go({ costume: scout, ...frame });
    const palette = path.join(project.root, "dawn.hex");
    fs.writeFileSync(palette, ["1a1c2c", "5d275d", "b13e53", "ef7d57", "ffcd75", "a7f070", "38b764", "257179", "29366f"].join("\n"));
    await page.send("Page.setInterceptFileChooserDialog", { enabled: true });
    await more("palette", "Bring in a palette...");
    await page.upload(".file-choice", [palette]);
    await page.waitFor(() => studioCharacter.model.ramps.some((r) => r.name === "dawn"));
    assert.equal((await model()).ramps.find((r) => r.name === "dawn").colours.length, 9);
    await shot("6-palette");

    const before = await look();
    await more("palette", "Change the colours...");
    await page.click("details.changer:nth-of-type(1) summary");
    await page.eval(() => {
      const [hue] = document.querySelectorAll("details.changer[open] input[type=range]");
      hue.value = -120;
      hue.dispatchEvent(new Event("input", { bubbles: true }));
      hue.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await shot("7-recolour");
    await page.click("text=Change");
    await page.waitFor("!document.querySelector('dialog[open]')");
    await shot("8-recoloured");
    await page.key("Ctrl+Z");
    assert.equal(await look(), before);

    const many = await colours();
    await more("palette", "Use fewer colours...");
    await page.fill("dialog[open] input[type=text]", "8");
    await shot("9-fewer");
    await page.click("text=Change the colours");
    await page.waitFor("!document.querySelector('dialog[open]')");
    assert.ok((await colours()) <= 9 && many > 9, `${await colours()} of ${many}, with see-through`);
    await shot("10-fewer");
    await page.key("Ctrl+Z");
    assert.equal(await look(), before);
    page.expectNoErrors();
  });

  await t.test("frames in between, a picture for every direction, and all of them at once", async () => {
    await go({ costume: null, animation: "sit", index: 0, view: "SW", layer: "body" });
    const count = (await model()).animations.find((a) => a.id === "walk").frames.length;
    await go({ animation: "walk" });
    await page.rightClick(".thumb-frame, .timeline [data-key]");
    await page.click("text=Add in-betweens...");
    await page.click("text=Add them");
    await page.waitFor((n) => studioCharacter.animation.frames.length === n + 1, count);
    assert.equal((await at()).index, 1);
    assert.notEqual(await look({ index: 1 }), await look({ index: 0 }));
    await shot("11-between");
    const zoom = () => page.eval(() => studioCharacter.view.zoom);
    const all = await zoom();
    await page.click("text=Show every direction");
    await page.waitFor((all) => studioCharacter.view.zoom < all, all); // it still shows the whole figure in what room is left
    await shot("12-all-directions");
    await page.click("text=Show every direction");
    await page.waitFor((all) => studioCharacter.view.zoom === all, all);
    await page.key("Ctrl+Z");
    page.expectNoErrors();
  });

  await t.test("poses: copy to another frame, mirrored", async () => {
    await go({ mode: "pose", costume: null, ...frame });
    await page.waitForSelector("text=Copy");
    const pose = (i) => page.eval((i) => studioCharacter.animation.frames[i].pose, i);
    await page.click("text=Copy");
    await go({ index: 2 });
    const before = await look();
    await page.click("text=Paste");
    assert.deepEqual(await pose(2), await pose(0));
    assert.equal(await look(), await look({ index: 0 }), "and it's drawn like the other one");
    await shot("13-pose");
    await page.click("text=Paste mirrored");
    assert.notDeepEqual(await pose(2), await pose(0));
    await page.key("Ctrl+Z");
    await page.key("Ctrl+Z");
    assert.equal(await look(), before);
    page.expectNoErrors();
  });

  await t.test("headless for the game, and asking before it replaces someone's changes", async () => {
    const [scout] = (await model()).costumes.map((c) => c.id);
    await go({ mode: "draw", costume: scout, ...frame });
    await page.key("Escape");
    await page.click("text=Export");
    await page.waitForSelector(".export-dialog canvas");
    const base = "assets/sprites/character_leather_scout";
    await page.click("text=The game's heads");
    await shot("14-headless");
    await page.click("dialog[open] footer .button:last-child");
    await page.waitForSelector("text=It's in the game's folder now");
    const heads = openAttach(fs.readFileSync(full(`${base}.heads.ron`), "utf8")).model;
    assert.equal(heads.entries.find((e) => e.id === "walk").views.length, 5, "a head for each direction");
    assert.equal(openSprite(fs.readFileSync(full(`${base}.sprite.ron`), "utf8")).model.image, "character_leather_scout.png");
    await page.click("text=Done");

    fs.appendFileSync(full(`${base}.heads.ron`), "// mine\n");
    await page.click("text=Export");
    await page.waitForSelector(".export-dialog canvas");
    await page.click("dialog[open] footer .button:last-child");
    await page.waitForSelector("text=Replace your changes?");
    await shot("15-conflict");
    await page.click("text=Cancel");
    assert.match(fs.readFileSync(full(`${base}.heads.ron`), "utf8"), /\/\/ mine/);

    // With its own head again, the file for heads isn't needed any more.
    await page.key("Escape");
    await page.click("text=Export");
    await page.waitForSelector(".export-dialog canvas");
    await page.click("text=Its own");
    await page.click("dialog[open] footer .button:last-child");
    await page.click("text=Replace them");
    await page.waitForSelector("text=It's in the game's folder now");
    assert.ok(!fs.existsSync(full(`${base}.heads.ron`)));
    await page.click("text=Done");
    page.expectNoErrors();
  });

  await t.test("an independent costume keeps its look when the body changes", async () => {
    const [scout, night] = (await model()).costumes.map((c) => c.id);
    await go({ costume: scout, ...frame });
    const before = { scout: await look({ costume: scout }), night: await look({ costume: night }) };
    await page.rightClick(`.wardrobe [data-id="${scout}"]`);
    await page.click("text=Make it independent...");
    await page.click("text=Make it independent");
    await page.waitFor((id) => studioCharacter.model.costumes.find((c) => c.id === id).detached === true, scout);
    assert.equal(await look({ costume: scout }), before.scout, "nothing looks different");
    await page.eval(() => studioCharacter.doc.change("paint the face", (tx) => tx.set("head", studioCharacter.key, null)));
    assert.equal(await look({ costume: scout }), before.scout);
    await shot("16-independent");
    await page.key("Ctrl+S");
    await page.waitFor(() => !studioCharacter.doc.dirty);
    // The files have the newest fingerprints of the rig's pictures; the open page doesn't need them.
    const plain = (m) => JSON.stringify(m, (key, value) => (key === "print" ? undefined : value));
    const saved = await model();
    await page.goto(`/character/?file=${FILE}`);
    await page.waitFor("Boolean(window.studioCharacter?.view)");
    assert.equal(plain(await model()), plain(saved));
    assert.equal(await look({ costume: scout, ...frame }), before.scout, "also after opening it again");
    page.expectNoErrors();
  });
});
