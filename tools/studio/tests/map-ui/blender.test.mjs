/**
 * Blender beside the Map Builder: own pieces that come and change by themselves, copies of maps, and what's said when
 * there is no Blender or an older Studio is running. The server's part is tested in `tests/blender.test.mjs`. No window is
 * ever opened: what would be is written down.
 */

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { Blender } from "../../server/blender.mjs";
import { ROOT } from "../helpers.mjs";
import { ask, at, lookAt, makeMap, openMap, save, shown, startWithoutPieces, textOf, wait } from "./kit.mjs";

const real = await new Blender(ROOT).search();
const skip = real?.version && !real.problem ? false : "there's no Blender here";
const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), "../../../blender/tests/studio_models.py");

/** Blender alone takes 6 to 9 seconds for a file, and longer while the computer has other work. */
const BLENDER = 40_000;
/** Like `page.waitFor`, for what comes after Blender has run. */
const soon = (page, check, ...args) => page.until(() => page.eval(check, ...args), String(check).slice(0, 200), BLENDER);

const shotOf = (page) => (name) => (process.env.SHOTS ? page.screenshot(path.join(process.env.SHOTS, `${name}.png`)) : null);
const toMyPieces = async (page) => {
  await page.key("6");
  await page.eval(() => studioMap.tell("palette", "My pieces"));
  await page.waitFor(() => document.querySelector(".my-pieces")?.checkVisibility());
};
const mine = (page) => page.eval(() => [...document.querySelectorAll(".my-pieces")].map((e) => e.innerText).join("\n"));
const toasts = (page) => page.eval(() => [...document.querySelectorAll(".toast .text")].map((t) => t.innerText).join("\n"));
/** Waits for a message. It comes a moment after the piece it is about: the page reads the list of pieces in between. */
const says = (page, words) => page.until(async () => words.test(await toasts(page)), `the message ${words}`, BLENDER);
const fileMenu = async (page, item) => {
  await page.click(".topbar-file");
  await page.click(`text=${item}`);
};

test("an older Studio is running", { timeout: 120000 }, async () => {
  await using app = await startWithoutPieces({ size: [1280, 720] });
  // One that doesn't know these calls: everything else goes through to the real one.
  const old = http.createServer((req, res) => {
    if (req.url.startsWith("/api/blender")) return res.writeHead(404, { "Content-Type": "application/json" }).end(JSON.stringify({ error: "There is no such call." }));
    const target = new URL(app.url);
    const headers = { ...req.headers, host: target.host, ...(req.headers.origin ? { origin: target.origin } : {}) };
    const onward = http.request({ host: "127.0.0.1", port: target.port, path: req.url, method: req.method, headers }, (answer) => {
      res.writeHead(answer.statusCode, answer.headers);
      answer.pipe(res);
    });
    onward.on("error", () => res.destroy());
    res.on("close", () => onward.destroy());
    req.pipe(onward);
  });
  await new Promise((done) => old.listen(0, "127.0.0.1", done));
  try {
    const page = await shown(await app.open(`http://127.0.0.1:${old.address().port}/map/?file=art/maps/greenhollow.map.json`));
    await toMyPieces(page);
    assert.match(await mine(page), /Close Studio and start studio\.cmd again to use Blender\./);
    await shotOf(page)("blender-old");
    await fileMenu(page, "Open a copy in Blender...");
    assert.match(await page.text("dialog"), /Close Studio and start studio\.cmd again to use Blender\./);
    await page.key("Escape");
    // All the rest works: the pieces of the kit, and saving.
    await page.eval(() => studioMap.tell("palette", "Buildings"));
    assert.ok((await page.eval(() => document.querySelectorAll(".palette .card").length)) > 5);
    await page.eval(() => studioMap.doc.change("rename", (map) => ((map.name = "Hollow"), null)));
    await save(page);
    assert.match(fs.readFileSync(path.join(app.root, "art/maps/greenhollow.map.json"), "utf8"), /"Hollow"/);
    // Studio's own window says 404 for the one question it was asked, and nothing else.
    page.expectNoErrors(/404/);
  } finally {
    old.closeAllConnections();
    old.close();
  }
});

test("without Blender", { timeout: 120000 }, async (t) => {
  await using app = await startWithoutPieces({ size: [1280, 720], blender: { places: [] } });
  const page = await openMap(app, "art/maps/greenhollow.map.json");
  await toMyPieces(page);
  assert.match(await mine(page), /Blender is missing.*isn't installed.*Choose where it is/s);
  await shotOf(page)("blender-missing");

  await t.test("a wrong place is told in the same dialog", async () => {
    await page.click("text=New piece in Blender");
    await page.waitForSelector(".find-blender");
    await page.fill(".find-blender .input", "C:\\Windows\\notepad.exe");
    await page.click(".find-blender footer .primary");
    await soon(page, () => document.querySelector(".find-blender .field-error").textContent);
    assert.match(await page.text(".find-blender .field-error"), /The program is called blender/);
    await shotOf(page)("blender-choose");
    await page.key("Escape");
    await page.waitFor(() => !document.querySelector("dialog"));
  });

  await t.test("the right one goes on where it was needed", { skip }, async () => {
    await page.click("text=Choose where it is...");
    await page.waitForSelector(".find-blender");
    // As Windows copies it.
    await page.fill(".find-blender .input", `"${real.path}"`);
    await page.click(".find-blender footer .primary");
    await soon(page, () => !document.querySelector("dialog") && !/missing/.test(document.querySelector(".my-pieces").innerText));
    await says(page, /Studio uses Blender \d/);
  });
  // A refused place is a 400.
  page.expectNoErrors(/400/);
});

test("own pieces", { skip, timeout: 600000 }, async (t) => {
  const windows = [];
  await using app = await startWithoutPieces({ size: [1280, 720], blender: { window: async (exe, args) => void windows.push(args) } });
  const models = fs.mkdtempSync(path.join(os.tmpdir(), "studio-test-"));
  t.after(() => fs.rmSync(models, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  await promisify(execFile)(real.path, ["--background", "--factory-startup", "--disable-autoexec", "--python-exit-code", "1", "--python", SCRIPT, "--", "make", models], { windowsHide: true, timeout: 120000 });
  const file = (rel) => path.join(app.root, rel);
  const read = (rel) => fs.readFileSync(file(rel));
  /** As Blender saves: whole, under its last name at once. */
  const saveModel = (from, name, bytes = fs.readFileSync(path.join(models, from))) => {
    fs.writeFileSync(file(`art/pieces/${name}@`), bytes);
    fs.renameSync(file(`art/pieces/${name}@`), file(`art/pieces/${name}`));
  };
  const ready = (page, made) => soon(page, (made) => Boolean(studioMap.kit.piece("my_red_house") && studioMap.kit.piece("my_red_house").made !== made && !document.querySelector(".blender-pill").checkVisibility()), made);
  const height = (page) => page.eval(() => studioMap.view.models.get("my_red_house")?.size[1]);
  const drawn = (page) => page.eval(() => studioMap.view.things.kinds.get("my_red_house")?.ids.length ?? 0);
  const state = (page) => page.text(".state");
  const banners = (page) => page.eval(() => document.querySelector(".banners").innerText);

  // Two maps that will have the house, one of them never open while it changes.
  let page = await makeMap(app, { name: "Homes", template: "empty" });
  const shot = (name) => shotOf(page)(name);

  await t.test("a new piece begins in Blender, and never over another", async () => {
    await toMyPieces(page);
    assert.match(await mine(page), /Your own models\. Press the button, build it in Blender and save/);
    await page.click("text=New piece in Blender");
    await page.fill("dialog .input", "Old Tower");
    await page.click("dialog footer .primary");
    await soon(page, () => document.querySelector(".blender-pill").checkVisibility());
    assert.equal(await page.text(".blender-pill"), "Blender is preparing Old Tower...");
    await soon(page, () => /Nothing in it yet/.test(document.querySelector(".my-pieces.after").innerText));
    assert.match(await mine(page), /Old Tower\s+Nothing in it yet/);
    assert.deepEqual(windows.map((args) => path.basename(args[1])), ["old_tower.blend"]);
    await shot("blender-new");
    await page.click("text=New piece in Blender");
    await page.fill("dialog .input", "old tower");
    await page.click("dialog footer .primary");
    await page.waitFor(() => /already/.test(document.querySelector("dialog")?.innerText));
    await page.click("text=Open that one");
    await page.waitFor(() => !document.querySelector("dialog"));
  });

  await t.test("a saved model is a card by itself, and stands on the map like any piece", async () => {
    const kit = Object.keys(JSON.parse(fs.readFileSync(path.join(ROOT, "tools/studio/kit/catalog.json"), "utf8")).pieces).length;
    saveModel("house.blend", "red_house.blend");
    await soon(page, () => document.querySelector(".blender-pill").checkVisibility());
    assert.equal(await page.text(".blender-pill"), "Blender is working on Red House...");
    await ready(page);
    await page.waitForSelector('.card[data-piece="my_red_house"]');
    await says(page, /Red House is ready under "My pieces"/);
    assert.match(await page.eval(() => document.querySelector('.card[data-piece="my_red_house"] img, .card[data-piece="my_red_house"] canvas') && document.querySelector(".search-box .input").placeholder), new RegExp(`\\b${kit + 1}\\b`));
    await page.click('.card[data-piece="my_red_house"]');
    await lookAt(page, 0, 0, 26);
    await page.click(await at(page, 2.5, -3));
    await page.key("Escape");
    assert.equal(await ask(page, (map) => map.pieces.filter((p) => p.piece === "my_red_house").length), 1);
    await save(page);
    assert.equal(await state(page), "Saved and in the game");
    await page.eval(() => studioMap.view.ready());
    assert.deepEqual([await height(page), await drawn(page)], [3, 1]);
    await shot("blender-placed");
  });

  await t.test("Open in Blender: on the card, and in Properties", async () => {
    windows.length = 0;
    await toMyPieces(page);
    await page.hover('.card[data-piece="my_red_house"]');
    await page.click('.card[data-piece="my_red_house"] .to-blender');
    for (let i = 0; i < 40 && !windows.length; i++) await wait(50);
    assert.deepEqual([windows[0][0], path.basename(windows[0][1])], ["--disable-autoexec", "red_house.blend"]);
    // Taking hold of the sign isn't choosing the piece.
    assert.equal(await page.eval(() => studioMap.tools.pieces.piece), null);
    await page.key("1");
    await page.eval(() => studioMap.select([`pieces ${studioMap.map.pieces.find((p) => p.piece === "my_red_house").id}`]));
    assert.match(await page.text(".own-piece"), /Made in Blender/i);
    await page.click(".own-piece .button");
    await page.waitFor(() => /opened a moment ago/.test(document.querySelector(".toasts").innerText));
    assert.equal(windows.length, 1);
  });

  await t.test("the new version is on the map by itself, in the game's level too, and nothing is asked", async () => {
    // The same house stands on another map, which is closed.
    await page.eval(async () => {
      const { stringifyMap, parseMap } = await import("/lib/map/index.js");
      const { api } = await import("/shared/api.js");
      const { build } = await import("/map/builder.js");
      const other = parseMap(studioMap.doc.text());
      Object.assign(other, { id: "homes_2", name: "Second Homes" });
      const text = stringifyMap(other);
      const { glb, levelText } = await build(text, studioMap.catalog);
      await api.writeAll([{ path: "art/maps/homes_2.map.json", content: text, isNew: true }, { path: "assets/levels/homes_2/homes_2.level.ron", content: levelText, isNew: true }, { path: "assets/levels/homes_2/homes_2.glb", content: glb, isNew: true }]);
    });
    await page.waitFor(() => studioMap.catalog.levels.some((l) => l.id === "homes_2"));
    const before = [read("assets/levels/homes/homes.glb"), read("assets/levels/homes_2/homes_2.glb"), read("art/maps/homes.map.json")];
    const made = await page.eval(() => studioMap.kit.piece("my_red_house").made);
    saveModel("house_blue.blend", "red_house.blend");
    const began = Date.now();
    await ready(page, made);
    t.diagnostic(`on the map ${((Date.now() - began) / 1000).toFixed(1)} s after it was saved`);
    await soon(page, () => studioMap.doc.built);
    await page.eval(() => Promise.all([studioMap.blender.building, studioMap.view.ready()]));
    assert.deepEqual([await height(page), await drawn(page)], [5, 1]);
    await says(page, /Red House is up to date on this map/);
    await wait(700);
    assert.equal(await state(page), "Saved and in the game");
    assert.equal(await banners(page), "");
    assert.equal(await page.exists("dialog"), false);
    assert.notDeepEqual(read("assets/levels/homes/homes.glb"), before[0]);
    assert.notDeepEqual(read("assets/levels/homes_2/homes_2.glb"), before[1]);
    assert.deepEqual(read("art/maps/homes.map.json"), before[2]);
    // What was built beside the page is what saving builds.
    const there = read("assets/levels/homes/homes.glb");
    await page.key("Ctrl+S");
    await wait(1500);
    assert.deepEqual(read("assets/levels/homes/homes.glb"), there);
    await shot("blender-changed");
  });

  await t.test("work that isn't saved stays as it is, and out of the level", async () => {
    await page.eval(() => studioMap.doc.change("rename", (map) => ((map.name = "Half done"), null)));
    const text = await textOf(page);
    const made = await page.eval(() => studioMap.kit.piece("my_red_house").made);
    saveModel("house.blend", "red_house.blend");
    await ready(page, made);
    await soon(page, () => studioMap.doc.built);
    assert.equal(await textOf(page), text);
    assert.equal(await state(page), "Not saved");
    assert.equal(await page.eval(() => studioMap.doc.history.undoLabel), "rename");
    assert.doesNotMatch(read("assets/levels/homes/homes.level.ron").toString(), /Half done/);
    assert.equal(await height(page), 3);
    await page.key("Ctrl+Z");
    assert.equal(await state(page), "Saved and in the game");
    await page.key("Ctrl+Y");
    await save(page);
    assert.equal(await banners(page), "");
  });

  await t.test("a broken model says so, and the last good one stays", async () => {
    const good = fs.readFileSync(path.join(models, "house.blend"));
    saveModel("", "red_house.blend", good.subarray(0, 30000));
    await toMyPieces(page);
    await soon(page, () => Boolean(document.querySelector(".my-pieces .own-line.warn")));
    // In a low window only that it's broken, so that the pieces stay in sight; a click says why.
    assert.match(await mine(page), /Red House couldn't be used/);
    await page.click(".my-pieces .own-line.warn .own-head");
    assert.match(await mine(page), /Red House\s+.*broken or only half.*The last version that worked stays\./s);
    await says(page, /Red House couldn't be used/);
    assert.ok(await page.exists('.card[data-piece="my_red_house"] .to-blender.wrong'));
    assert.deepEqual([await height(page), await drawn(page), await state(page)], [3, 1, "Saved and in the game"]);
    await shot("blender-broken");
    await page.eval(() => studioMap.select([`pieces ${studioMap.map.pieces.find((p) => p.piece === "my_red_house").id}`]));
    assert.match(await page.text(".own-piece"), /broken or only half/);
    saveModel("house.blend", "red_house.blend");
    await soon(page, () => !document.querySelector(".my-pieces .own-line.warn") && !document.querySelector(".blender-pill").checkVisibility());
    assert.doesNotMatch(await page.text(".own-piece"), /broken/);
    assert.ok(!(await page.exists('.card[data-piece="my_red_house"] .to-blender.wrong')));
  });

  await t.test("one that changed while no map was open is put in when its map is opened", async () => {
    const old = read("assets/levels/homes/homes.glb");
    await page.close();
    saveModel("house_blue.blend", "red_house.blend");
    const list = () => JSON.parse(read("art/pieces/built/pieces.json").toString());
    const { made } = list().pieces.find((p) => p.id === "my_red_house");
    await page.until(() => list().pieces.find((p) => p.id === "my_red_house").made !== made, "the house to be made again", BLENDER);
    assert.deepEqual(read("assets/levels/homes/homes.glb"), old);
    page = await openMap(app, "art/maps/homes.map.json");
    await soon(page, () => studioMap.doc.built === true && !document.querySelector(".blender-pill").checkVisibility());
    await page.eval(() => studioMap.blender.building);
    assert.notDeepEqual(read("assets/levels/homes/homes.glb"), old);
    assert.equal(await state(page), "Saved and in the game");
    assert.equal(await banners(page), "");
    assert.equal(await page.eval(() => studioMap.view.ready().then(() => studioMap.view.models.get("my_red_house").size[1])), 5);
  });

  await t.test("a deleted file: it stays where it stands, isn't offered, and can go once no map has it", async () => {
    fs.rmSync(file("art/pieces/red_house.blend"));
    await toMyPieces(page);
    await soon(page, () => /Its Blender file is gone/.test(document.querySelector(".my-pieces.after").innerText));
    assert.match(await mine(page), /Red House\s+Its Blender file is gone\. It stays on Half done, Second Homes/);
    assert.equal(await page.exists('.card[data-piece="my_red_house"]'), false);
    assert.equal(await drawn(page), 1);
    await shot("blender-gone");
    await page.eval(() => studioMap.doc.change("clear", (map) => ((map.pieces.length = 0), { x0: -10, z0: -10, x1: 10, z1: 10, pieces: true })));
    await save(page);
    fs.rmSync(file("art/maps/homes_2.map.json"));
    await page.eval(() => studioMap.blender.look());
    await page.waitForSelector("text=Take it away");
    await page.eval(() => document.querySelector(".my-pieces.after").scrollIntoView({ block: "end" }));
    await page.click("text=Take it away");
    await soon(page, () => !studioMap.kit.piece("my_red_house"));
    assert.doesNotMatch(await mine(page), /Red House/);
    assert.equal(fs.existsSync(file("art/pieces/built/my_red_house.glb")), false);
  });

  await t.test("a copy of the map in Blender", async () => {
    windows.length = 0;
    await page.eval(() => studioMap.doc.change("rename", (map) => ((map.name = "Homes again"), null)));
    await fileMenu(page, "Open a copy in Blender...");
    assert.match(await page.text("dialog"), /What you change there doesn't change this map\./);
    await shot("blender-copy");
    await page.click("text=Save and open");
    await soon(page, () => /This is a copy/.test(document.querySelector(".toasts")?.innerText));
    await shot("blender-copied");
    assert.deepEqual(windows.map((args) => path.basename(args[1])), ["homes_copy.blend"]);
    assert.ok(fs.existsSync(file("art/maps/blender/homes_copy.blend")));
    assert.match(read("art/maps/homes.map.json").toString(), /Homes again/);
    assert.equal(await state(page), "Saved and in the game");
  });
  // The one refusal: a name that's taken.
  page.expectNoErrors(/409/);
});
