/** The Character Creator as a person uses it, in a real browser, against a copy of the project. */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { decodePng, encodePng } from "../../lib/png.js";
import { openLooks } from "../../lib/sprite.js";
import { openCast } from "../../lib/story.js";
import { browserPath, startApp } from "../browser.mjs";
import { makeProject } from "../helpers.mjs";
import { gameSheet, lendGame, played } from "./kit.mjs";

const HERO = "art/characters/hero/character.json";
const until = async (check) => {
  for (let i = 0; i < 50; i++) {
    if (check()) return;
    await wait(100);
  }
  assert.fail(`waited too long for ${check}`);
};
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
/** Pixels as a number, to compare pictures. */
const print = `(cel) => cel ? cel.x + "," + cel.y + "," + cel.w + "x" + cel.h + ":" + cel.px.reduce((s, v) => (Math.imul(s, 31) + v) >>> 0, 7) : null`;
const cel = (page, layer, key) => page.eval(`(${print})(studioCharacter.doc.celOf(${JSON.stringify(layer)}, ${JSON.stringify(key)}))`);
/** What a frame looks like with a costume on, as the editor shows it. */
const look = (page, key, costume) => page.eval(`(${print})(studioCharacter.flat(${JSON.stringify(key)}, ${JSON.stringify(costume)}).cel)`);
const go = (page, at) => page.eval((to) => studioCharacter.go(to), at);

async function saved(page) {
  await page.key("Ctrl+S");
  await page.waitFor("!studioCharacter.doc.dirty", "saving");
}

test("the Character Creator, from nothing to the game", { skip: !browserPath(), timeout: 240_000 }, async (t) => {
  const project = makeProject();
  t.after(() => project.remove());
  fs.rmSync(path.join(project.root, "art/characters"), { recursive: true, force: true }); // the characters of the real project aren't this test's
  const full = (file) => path.join(project.root, file);
  const hasGame = lendGame(project.root);
  await using app = await startApp({ root: project.root, size: [1600, 900] });
  const page = await app.open("/character/");
  await page.waitFor("document.documentElement.dataset.ready");

  await t.test("makes a character from the posable body", async () => {
    await page.click("text=With the posable body");
    await page.waitForSelector(".preset-card canvas");
    // It asks for a name rather than making one up.
    await page.click("text=Make the character");
    await page.waitForSelector("text=Give them a name first.");
    await page.type("Hero");
    await page.click("text=Make the character");
    await page.waitFor("window.studioCharacter && document.documentElement.dataset.ready");
    assert.ok(fs.existsSync(full(HERO)));
    assert.equal(await page.eval(() => studioCharacter.at.mode), "body");
    page.expectNoErrors();
  });

  await t.test("can be renamed, in the open and from the gallery", async () => {
    await page.fill(".name-field input", "");
    assert.equal(await page.eval(() => document.querySelector(".name-field input").value), "Hero", "it can't be without one");
    await page.fill(".name-field input", "Old Hero ");
    assert.equal(await page.eval(() => studioCharacter.model.name), "Old Hero");
    assert.equal(await page.text(".topbar-file"), "Old Herothe body");
    await saved(page);
    await page.click(".topbar-file");
    await page.click("text=All characters");
    await page.waitForSelector("text=More for Old Hero");
    await page.click("text=More for Old Hero");
    await page.click("text=Rename...");
    await page.fill("dialog[open] input", "Hero");
    await page.click("text=Rename");
    await page.waitForSelector("text=More for Hero");
    assert.equal(JSON.parse(fs.readFileSync(full(HERO), "utf8")).name, "Hero");
    await page.click("text=Open Hero");
    await page.waitFor("Boolean(window.studioCharacter?.view)");
    page.expectNoErrors();
  });

  let painted;
  await t.test("paints, undoes and redoes", async () => {
    await go(page, { mode: "draw", animation: "idle", index: 0, view: "S", costume: null, layer: "body" });
    await page.key("b");
    const key = await page.eval(() => studioCharacter.key);
    const before = await cel(page, "body", key);
    const paper = await page.rect(".paper");
    const [x, y] = [paper.x + paper.width / 2, paper.y + paper.height / 2];
    await page.drag([x - 20, y], [x + 26, y + 6]);
    painted = await cel(page, "body", key);
    assert.notEqual(painted, before);
    await page.key("Ctrl+Z");
    assert.equal(await cel(page, "body", key), before);
    await page.key("Ctrl+Y");
    assert.equal(await cel(page, "body", key), painted);
    page.expectNoErrors();
  });

  await t.test("makes a costume over the body", async () => {
    await page.click("text=New costume");
    await page.click("text=From ready parts...");
    await page.click("text=Traveller");
    await page.click("text=Make it");
    await page.waitFor("studioCharacter.model.costumes[0]?.layers.some((l) => l.name === 'Tunic')");
    assert.equal(await page.eval(() => studioCharacter.at.costume), "traveller");
    page.expectNoErrors();
  });

  await t.test("a change to the body reaches the costume, and hand paint stays", async () => {
    const key = await page.eval(() => studioCharacter.key);
    const dressed = await look(page, key, "traveller");
    await page.key("Alt+1");
    await page.eval(() => studioCharacter.doc.edit("make it taller", (m) => (m.rig.body = { ...m.rig.body, height: 100 })));
    await page.waitForSelector("text=Draw the frames");
    assert.equal(await look(page, key, "traveller"), dressed, "nothing is drawn before the person says so");
    await page.click("text=Draw the frames");
    await page.waitFor("!document.querySelector('.banners progress') && !document.querySelector('[data-id=draw]')", "drawing");
    assert.notEqual(await look(page, key, "traveller"), dressed);
    const kept = await page.eval(() => {
      const { doc, key } = studioCharacter;
      const [shown, drawn] = [doc.celOf("body", key), doc.drawnOf("body", key)];
      const at = (c, x, y) => (c && x >= c.x && y >= c.y && x < c.x + c.w && y < c.y + c.h ? c.px[(y - c.y) * c.w + x - c.x] : 0);
      let own = 0;
      for (let y = 0; y < 160; y++) for (let x = 0; x < 160; x++) if (at(shown, x, y) !== at(drawn, x, y)) own++;
      return own;
    });
    assert.ok(kept > 5, `${kept} pixels painted by hand are left`);
    page.expectNoErrors();
  });

  await t.test("notices what another program painted on a layer", async () => {
    await saved(page);
    const file = full("art/characters/hero/layers/traveller.tunic.png");
    const image = await decodePng(new Uint8Array(fs.readFileSync(file)));
    let changed = 0;
    for (let i = 0; i < image.data.length && changed < 40; i += 4) if (image.data[i + 3]) (image.data.set([255, 0, 255, 255], i), changed++);
    fs.writeFileSync(file, await encodePng(image));
    await page.waitForSelector("text=Take it in");
    const before = await page.eval(() => studioCharacter.doc.stamp);
    await page.click("text=Take it in");
    await page.waitFor((stamp) => studioCharacter.doc.stamp !== stamp, before);
    const pink = await page.eval(() => {
      const { doc, model } = studioCharacter;
      let n = 0;
      for (const cel of doc.cels.get("traveller.tunic").values()) for (const v of cel.px) if (v === 0xffff00ff) n++;
      return n;
    });
    assert.equal(pink, 40);
    await saved(page);
    page.expectNoErrors();
  });

  await t.test("exports to the game, and the sheet shows what the editor shows", async () => {
    await page.key("Ctrl+E");
    await page.waitForSelector(".export-dialog .sprite-preview");
    await page.click("text=Export");
    await page.waitForSelector("text=It's in the game's folder now");
    const base = "assets/sprites/hero_traveller";
    for (const ending of [".png", ".frames.ron", ".sprite.ron", ".weapons.ron"]) assert.ok(fs.existsSync(full(base + ending)), ending);
    assert.ok(!fs.existsSync(full(`${base}.heads.ron`)), "one piece needs no heads");
    // "Walk around" starts the game in it. The game itself stays out of this test.
    await page.eval(() => {
      const real = window.fetch;
      window.fetch = (url, o) => {
        if (!String(url?.url ?? url).includes("/api/play") || o?.method !== "POST") return real(url, o);
        window.asked = JSON.parse(o.body);
        window.fetch = real;
        return Promise.resolve(new Response(JSON.stringify({ running: false, lines: [] }), { headers: { "Content-Type": "application/json" } }));
      };
    });
    await page.click("text=Walk around");
    await page.waitFor(() => Boolean(window.asked));
    assert.equal(await page.eval(() => window.asked.wear.body), "sprites/hero_traveller.sprite.ron");
    // A class wears it, and someone in the story.
    await page.eval(() => {
      const select = document.querySelector("dialog[open] .use-row:nth-child(2) select");
      select.value = [...select.options].find((o) => o.label === "Mage").value;
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await page.click("text=Wear it");
    const ref = "sprites/hero_traveller.sprite.ron";
    await page.waitForSelector(".toast");
    const mage = () => openLooks(fs.readFileSync(full("assets/looks.ron"), "utf8")).model.classes.find((c) => c.id === "mage");
    await until(() => mage()?.body === ref);
    assert.equal(mage().head, null, "it has a head of its own");
    const person = await page.eval(() => studioCharacter.catalog.cast[0].id);
    await page.click("text=Give it");
    await until(() => openCast(fs.readFileSync(full(`assets/story/${person}.cast.ron`), "utf8")).model.sprite === ref);
    await page.click("text=Done");

    // Every frame, put together as the game does, is what the editor shows.
    const body = await gameSheet("sprites/hero_traveller.sprite.ron", project.root);
    const { canvas, frames } = await page.eval(() => {
      const { model } = studioCharacter;
      return { canvas: model.canvas, frames: model.animations.flatMap((a) => a.frames.flatMap((f, frame) => (a.views === "Five" ? ["S", "SW", "W", "NW", "N"] : a.views === "Two" ? ["SW", "NW"] : ["SW"]).map((view) => ({ animation: a.id, frame, view, key: `${f.id}/${view}` })))) };
    });
    let compared = 0;
    for (const { animation, frame, view, key } of frames) {
      const shown = await page.eval((key) => {
        const { cel } = studioCharacter.flat(key, "traveller");
        return cel && { ...cel, px: [...cel.px] };
      }, key);
      const out = new Uint32Array(canvas.width * canvas.height);
      if (shown) for (let y = 0; y < shown.h; y++) out.set(shown.px.slice(y * shown.w, (y + 1) * shown.w), (shown.y + y) * canvas.width + shown.x);
      const game = played({ body, animation, frame, view }, canvas);
      assert.ok(out.every((v, i) => v === game[i]), `${animation} ${frame} ${view} is the same`);
      compared++;
    }
    assert.ok(compared > 100);
    page.expectNoErrors();
  });

  await t.test("the check finds nothing wrong with it", async () => {
    const problems = await page.eval(() => fetch("/api/check").then((r) => r.json()));
    const ours = JSON.stringify(problems).includes("hero_traveller");
    assert.equal(ours, false, JSON.stringify(problems).slice(0, 600));
  });

  await t.test("the game's own check finds nothing wrong with it", { skip: !hasGame }, async () => {
    const answer = await page.eval(() => fetch("/api/validate", { method: "POST" }).then((r) => r.json()));
    assert.notEqual(answer.ok, null, answer.note);
    // Other content may have problems of its own.
    assert.ok(!JSON.stringify(answer.problems).includes("hero_traveller"), JSON.stringify(answer.problems).slice(0, 800));
  });

  await t.test("a character from the first version: one stroke changes one layer's files, and no other", async () => {
    const first = full("art/characters/first");
    fs.cpSync(new URL("./first-character", import.meta.url), first, { recursive: true });
    const files = () => Object.fromEntries(fs.readdirSync(path.join(first, "layers"), { recursive: true }).filter((f) => f.endsWith(".png")).map((f) => [f.replaceAll("\\", "/"), fs.readFileSync(path.join(first, "layers", f)).toString("base64")]));
    const before = files();
    await page.goto("/character/?file=art/characters/first/character.json&mode=draw");
    await page.waitFor("Boolean(window.studioCharacter?.view)");
    assert.equal(await page.eval(() => studioCharacter.doc.dirty), false);
    await go(page, { animation: "idle", index: 0, view: "S", layer: "body" });
    await page.key("b");
    const paper = await page.rect(".paper");
    await page.drag([paper.x + paper.width / 2 - 20, paper.y + paper.height / 2], [paper.x + paper.width / 2 + 20, paper.y + paper.height / 2]);
    await saved(page);
    const after = files();
    assert.deepEqual(Object.keys(after).filter((f) => after[f] !== before[f]).sort(), ["body.png", "rig/body.png"]);
    const pixels = async (base64) => Buffer.from((await decodePng(new Uint8Array(Buffer.from(base64, "base64")))).data);
    assert.ok((await pixels(after["rig/body.png"])).equals(await pixels(before["body.png"])), "what the rig drew is kept beside it");
    page.expectNoErrors();
    await page.goto(`/character/?file=${HERO}`);
    await page.waitFor("Boolean(window.studioCharacter?.view)");
  });

  await t.test("everything is there after opening it again", async () => {
    const key = await page.eval(() => studioCharacter.key);
    const before = await look(page, key, "traveller");
    await page.reload();
    await page.waitFor("window.studioCharacter && document.documentElement.dataset.ready");
    await go(page, { costume: "traveller" });
    assert.equal(await look(page, key, "traveller"), before);
    assert.equal(await page.eval(() => studioCharacter.doc.dirty), false);
    page.expectNoErrors();
  });
});
