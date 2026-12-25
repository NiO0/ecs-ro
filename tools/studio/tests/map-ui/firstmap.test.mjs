/** A map that was just made with nothing on it: it says what to do first, can begin with a ready landscape, and is easy to rename with its files. */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import zlib from "node:zlib";
import { startApp } from "../browser.mjs";
import { ask, at, lookAt, openMap, save, shown, wait } from "./kit.mjs";

/** Packs the first picture of a `.glb` anew, as another browser would: other bytes, the same picture. */
function repacked(glb) {
  const length = glb.readUInt32LE(12);
  const json = JSON.parse(glb.subarray(20, 20 + length));
  const body = glb.subarray(28 + length);
  const at = json.images[0].bufferView;
  const parts = json.bufferViews.map(({ byteOffset = 0, byteLength }) => body.subarray(byteOffset, byteOffset + byteLength));
  const png = parts[at];
  const chunks = [];
  for (let i = 8; i < png.length; i += png.readUInt32BE(i) + 12) chunks.push({ type: png.toString("latin1", i + 4, i + 8), data: png.subarray(i + 8, i + 8 + png.readUInt32BE(i)) });
  const data = zlib.deflateSync(zlib.inflateSync(Buffer.concat(chunks.filter((c) => c.type === "IDAT").map((c) => c.data))), { level: 2 });
  const chunk = (type, content) => {
    const out = Buffer.alloc(content.length + 12);
    out.writeUInt32BE(content.length, 0);
    out.write(type, 4, "latin1");
    content.copy(out, 8);
    out.writeUInt32BE(zlib.crc32(out.subarray(4, content.length + 8)), content.length + 8);
    return out;
  };
  parts[at] = Buffer.concat([png.subarray(0, 8), ...chunks.filter((c) => c.type !== "IDAT" && c.type !== "IEND").map((c) => chunk(c.type, c.data)), chunk("IDAT", data), chunk("IEND", Buffer.alloc(0))]);
  let offset = 0;
  const padded = parts.map((p, i) => {
    Object.assign(json.bufferViews[i], { byteOffset: offset, byteLength: p.length });
    const full = Buffer.alloc(Math.ceil(p.length / 4) * 4);
    p.copy(full);
    offset += full.length;
    return full;
  });
  json.buffers[0].byteLength = offset;
  let text = JSON.stringify(json);
  while (Buffer.byteLength(text) % 4) text += " ";
  const head = Buffer.alloc(20);
  glb.copy(head, 0, 0, 20);
  head.writeUInt32LE(28 + Buffer.byteLength(text) + offset, 8);
  head.writeUInt32LE(Buffer.byteLength(text), 12);
  const next = Buffer.alloc(8);
  next.writeUInt32LE(offset, 0);
  next.write("BIN\0", 4, "latin1");
  return Buffer.concat([head, Buffer.from(text), next, ...padded]);
}

test("a new map with nothing on it", { timeout: 240000 }, async (t) => {
  await using app = await startApp({ size: [1280, 720] });
  const inside = (file) => path.join(app.root, file);
  const files = { map: "art/maps/new_map.map.json", level: "assets/levels/new_map/new_map.level.ron", glb: "assets/levels/new_map/new_map.glb" };
  fs.rmSync(inside("assets/levels/new_map"), { recursive: true, force: true });
  fs.copyFileSync(new URL("fixtures/just_ground.map.json", import.meta.url), inside(files.map));
  let page = await openMap(app, files.map);
  const shot = (name) => (process.env.SHOTS ? page.screenshot(path.join(process.env.SHOTS, `${name}.png`)) : null);
  const card = (run) => page.eval(`(${run})(document.querySelector(".first-steps"))`);
  const fileMenu = async (label) => {
    await page.click(".topbar-file");
    await page.waitForSelector(".menu-item");
    await page.click(await page.eval((label) => {
      const item = [...document.querySelectorAll(".menu-item")].find((i) => i.textContent.includes(label));
      item.dataset.chosen = "true";
      return "[data-chosen=true]";
    }, label));
  };

  const state = () => page.text(".statusbar .state");
  await t.test("saves and builds as it is, and says in plain words whether it's in the game", async () => {
    await page.waitFor(() => studioMap.doc.built === false);
    assert.equal(await state(), "Saved, but not in the game yet");
    assert.equal(await page.text(".state-do"), "Put it in");
    await shot("first-not-in-game");
    await page.click(".state-do");
    await page.waitFor(() => studioMap.doc.built === true);
    assert.equal(await state(), "Saved and in the game");
    assert.equal(await page.exists(".state-do"), false);
    assert.ok(fs.existsSync(inside(files.glb)));
    assert.equal(fs.readFileSync(inside(files.map), "utf8"), fs.readFileSync(new URL("fixtures/just_ground.map.json", import.meta.url), "utf8").replaceAll("\r\n", "\n"));
  });

  await t.test("is known as built when another browser packed its picture", async () => {
    const old = fs.readFileSync(inside(files.glb));
    const other = repacked(old);
    assert.notEqual(other.length, old.length);
    await page.eval(() => localStorage.clear());
    await page.close();
    fs.writeFileSync(inside(files.glb), other);
    page = await openMap(app, files.map);
    await page.waitFor(() => studioMap.doc.built !== null);
    assert.equal(await page.eval(() => studioMap.doc.built), true);
    // Something else in it really is another level.
    const broken = Buffer.from(other);
    broken[broken.length - 40] ^= 0x40;
    await page.eval(() => localStorage.clear());
    await page.close();
    fs.writeFileSync(inside(files.glb), broken);
    page = await openMap(app, files.map);
    await page.waitFor(() => studioMap.doc.built !== null);
    assert.equal(await page.eval(() => studioMap.doc.built), false);
    assert.equal(await state(), "The game has an older version");
    await page.click(".state-do");
    await page.waitFor(() => studioMap.doc.built === true);
  });

  await t.test("can begin with a ready landscape, which can be undone", async () => {
    assert.equal(await card((c) => c.hidden), false);
    await shot("first-empty");
    await page.click(".first-steps > .button");
    await page.waitForSelector(".newmap .shape");
    await wait(300);
    await shot("first-shapes");
    await page.click('.newmap .shape[data-id="valley"]');
    await page.click(".newmap footer .primary");
    await page.waitFor(() => studioMap.map.pieces.length > 40);
    await wait(600);
    await shot("first-valley");
    assert.equal(await ask(page, (map) => map.name), "New map");
    assert.ok(await card((c) => c.querySelector(":scope > .button").hidden));
    await page.key("Ctrl+Z");
    assert.deepEqual(await ask(page, (map) => [map.pieces.length, map.water.length, map.grid.size]), [0, 0, [40, 36]]);
    assert.ok(!(await card((c) => c.querySelector(":scope > .button").hidden)));
  });

  await t.test("leads through the first steps, and ticks them off", async () => {
    /** The card only shows this step and the next, until all are asked for. */
    const open = async () => (await page.eval(() => document.querySelector(".first-steps").matches(".working:not(.whole)"))) && page.click('.first-steps header [data-tip="All steps"]');
    const step = async (id, points, { end } = {}) => {
      await open();
      await page.click(`.step[data-step="${id}"]`);
      await wait(150);
      assert.equal(await page.eval((id) => document.querySelector(`.step[data-step="${id}"]`).getAttribute("aria-pressed"), id), "true");
      await page.drag(await at(page, ...points[0]), await at(page, ...points[1]), { steps: 12 });
      if (end) await page.key(end);
      await wait(200);
      assert.ok(await page.eval((id) => document.querySelector(`.step[data-step="${id}"]`).classList.contains("done"), id), id);
    };
    await step("layout", [[8, 5], [12, 9]]);
    await step("ground", [[-6, -10], [4, -11]]);
    await step("paths", [[-9, 9], [-2, 9]]);
    assert.deepEqual(await ask(page, (map) => map.raised.map((r) => [r.points.length, r.start.kind, r.end.kind])), [[2, "stairs", "stairs"]]);
    await step("paint", [[-9, 2], [9, 2]]);
    await step("fence", [[2, -2], [2, 5]]);
    assert.equal(await ask(page, async (map, { kit }) => (await import("/lib/map/index.js")).openingsOf(map, kit, map.drawn[0].id).length), 1, "the path goes through it");
    await step("water", [[5, -4], [8, -4]]);
    await open();
    await page.click('.step[data-step="house"]');
    await page.click(await at(page, -5, -3));
    await wait(300);
    await step("trees", [[-12, -6], [-10, -8]]);
    await shot("first-steps");
    assert.equal(await page.eval(() => document.querySelectorAll(".step.done").length), 8);
    assert.ok(await ask(page, (map) => map.pieces.some((p) => p.piece === "cottage_red") && map.pieces.length > 1 && map.water.length === 1));
  });

  await t.test("once seen, the steps begin small, and never cover the map by themselves again", async () => {
    await save(page);
    await page.close();
    page = await openMap(app, files.map);
    assert.equal(await card((c) => c.hidden), false);
    assert.ok((await card((c) => c.offsetHeight)) < 50, "only its title");
    assert.match(await card((c) => c.innerText), /First steps: 8 of 9/);
    await shot("first-steps-small");
    await page.click('.first-steps header [data-tip="All steps"]');
    assert.ok((await card((c) => c.offsetHeight)) > 250);
    await page.click(".first-steps header .button:last-child");
    assert.equal(await card((c) => c.hidden), true);
  });

  await t.test("gets another name, with its files and what leads to it", async () => {
    const field = inside("assets/levels/test_field/test_field.level.ron");
    const ref = "levels/new_map/new_map.level.ron";
    const talk = inside("assets/npcs/warp_agent.dialogue.ron");
    const said = fs.readFileSync(talk, "utf8");
    const first = /levels\/\w+\/\w+\.level\.ron/.exec(said)[0];
    fs.writeFileSync(talk, said.replace(first, ref));
    await save(page);
    await fileMenu("Rename");
    await page.waitForSelector(".dialog .input");
    await page.fill(".dialog .input", "Willow Vale");
    await shot("first-rename");
    assert.match(await page.eval(() => document.querySelector(".dialog").textContent), /warp_agent\.dialogue\.ron/);
    await page.click(".dialog footer .primary");
    await page.waitFor(() => location.search.includes("willow_vale"));
    await shown(page);
    for (const file of Object.values(files)) assert.ok(!fs.existsSync(inside(file)), file);
    for (const file of Object.values(files)) assert.ok(fs.existsSync(inside(file.replaceAll("new_map", "willow_vale"))), file);
    assert.equal(fs.readFileSync(talk, "utf8"), said.replace(first, "levels/willow_vale/willow_vale.level.ron"));
    assert.ok(fs.existsSync(field));
    assert.deepEqual(await ask(page, (map, { doc }) => [map.id, map.name, doc.built, doc.history.dirty]), ["willow_vale", "Willow Vale", true, false]);
    assert.ok(await ask(page, (map) => map.pieces.some((p) => p.piece === "cottage_red")));
    // Closed before, so it stays closed.
    assert.equal(await card((c) => c.hidden), true);
    const { problems } = await (await fetch(new URL("/api/check", app.url))).json();
    assert.deepEqual(problems.filter((p) => p.severity === "error" && /willow|new_map|warp_agent/.test(p.file + p.message)), []);
  });

  await t.test("is saved as another map", async () => {
    await page.key("6");
    await page.click('.card[data-piece="cottage_green"]');
    await lookAt(page, 0, 8);
    await page.click(await at(page, 2, 12));
    await fileMenu("Save as a new map");
    await page.waitForSelector(".dialog .input");
    await page.fill(".dialog .input", "Second Vale");
    await page.click(".dialog footer .primary");
    await page.waitFor(() => location.search.includes("second_vale"));
    await shown(page);
    assert.ok(fs.readFileSync(inside("art/maps/second_vale.map.json"), "utf8").includes("cottage_green"));
    assert.ok(!fs.readFileSync(inside("art/maps/willow_vale.map.json"), "utf8").includes("cottage_green"));
    assert.ok(fs.existsSync(inside("assets/levels/second_vale/second_vale.glb")));
  });
  page.expectNoErrors();
});
