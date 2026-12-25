/** Builds a small village in the Map Builder with mouse and keyboard, as a person would, and checks it as the game does. */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { startApp } from "../browser.mjs";
import { lendGame } from "../character/kit.mjs";
import { ask, at, lookAt, makeMap, openMap, save, textOf, wait } from "./kit.mjs";

test("a village from the New map dialog to the game's own check", { timeout: 300000 }, async (t) => {
  await using app = await startApp({ size: [1600, 900] });
  const api = async (address, options) => (await fetch(new URL(address, app.url), options)).json();
  const shot = (name) => (process.env.SHOTS ? page.screenshot(path.join(process.env.SHOTS, `${name}.png`)) : null);
  const page = await makeMap(app, { name: "Test Village", template: "meadow" });
  const file = path.join(app.root, "art/maps/test_village.map.json");
  const steps = [];
  /** Does something and checks that it can be undone by this name. */
  const step = async (label, run) => {
    await run();
    await page.waitFor((label) => studioMap.doc.history.undoLabel === label && !studioMap.doc.editing, label).catch(async () => {
      assert.equal(await page.eval(() => studioMap.doc.history.undoLabel), label);
    });
    steps.push(label);
  };
  const start = await textOf(page);

  await t.test("a new map is a file and a level from the start", async () => {
    assert.ok(fs.existsSync(file));
    assert.equal(fs.readFileSync(file, "utf8"), start);
    assert.ok(fs.existsSync(path.join(app.root, "assets/levels/test_village/test_village.glb")));
    assert.equal(await page.eval(() => studioMap.doc.built && !studioMap.doc.history.dirty), true);
    assert.equal(await ask(page, (map) => map.npcs.length + map.spawners.length), 0, "a new map comes without people and monsters");
  });

  await t.test("shapes the ground", async () => {
    await lookAt(page, 10, 11, 26);
    await page.key("2");
    await page.click('.mode[data-mode="raise"]');
    const high = () => ask(page, (map, editor) => editor.view.groundAt(14, 13));
    const before = await high();
    await step("raise the ground", async () => {
      await page.move(await at(page, 14, 13));
      await page.down();
      await wait(500);
      await page.up();
    });
    assert.ok((await high()) > before + 0.2, `${before} to ${await high()}`);
    await page.click('.mode[data-mode="layout"]');
    await step("raise a block", async () => page.drag(await at(page, 12, 3), await at(page, 20, 8)));
    assert.ok((await ask(page, (map, editor) => editor.view.groundAt(16, 5))) >= 1.4);
    await page.key("3");
    await page.click('.mode[data-mode="ramp"]');
    await step("build a ramp", async () => page.drag(await at(page, 16, 11), await at(page, 16, 7)));
  });

  await t.test("paints a path", async () => {
    await page.key("3");
    await page.click('[data-mode="road"]');
    await page.click('.tool-panel .card[data-id="cobble"]');
    await step("draw a path", async () => {
      for (const [x, z] of [[1, 9], [5, 11], [9, 10]]) await page.click(await at(page, x, z));
      await page.key("Enter");
    });
    assert.deepEqual(await ask(page, (map) => map.roads.map((r) => r.ground)), ["cobble"]);
  });

  await t.test("digs a pond", async () => {
    await page.key("5");
    await step("dig a pond", async () => page.drag(await at(page, 8, 15), await at(page, 10, 15)));
    assert.equal(await ask(page, (map) => map.water.length), 1);
    await shot("village-ground");
  });

  let house;
  await t.test("places a house, a fence and trees", async () => {
    await lookAt(page, -2, 6, 30);
    await page.key("6");
    await page.click('.card[data-piece="cottage_red"]');
    await step("add Cottage, red roof", async () => {
      await page.move(await at(page, -8, 5));
      await page.key("R");
      await page.key("R");
      await page.click(await at(page, -8, 5));
    });
    house = await ask(page, (map) => map.pieces.at(-1));
    assert.deepEqual([house.piece, house.yaw], ["cottage_red", 180]);
    assert.equal(await page.eval(() => studioMap.tools.pieces.piece), "cottage_red", "it stays in hand for the next one");
    await page.key("Escape");
    // Dragged from the list this time.
    await page.key("6");
    await step("add Well", async () => {
      await page.fill(".palette-panel .input", "well");
      await page.drag('.card[data-piece="well"]', await at(page, 4, 5));
    });
    await page.key("6");
    await page.fill(".palette-panel .input", "");
    await page.click('.mode[data-mode="line"]');
    await step("draw fence", async () => page.drag(await at(page, -14, 12), await at(page, -4, 12)));
    const fence = await ask(page, (map) => map.pieces.filter((p) => p.piece.startsWith("fence")));
    assert.ok(fence.length >= 2, `${fence.length} pieces of fence`);
    await page.key("Escape");
    await page.click('.mode[data-mode="scatter"]');
    const trees = await ask(page, (map) => map.pieces.length);
    await step("scatter pieces", async () => page.drag(await at(page, -16, -6), await at(page, -8, -8)));
    assert.ok((await ask(page, (map) => map.pieces.length)) > trees + 2);
    await page.key("Escape");
    await shot("village-pieces");
  });

  await t.test("moves, copies and turns what's chosen", async () => {
    await page.key("1");
    const [x, z] = [house.x, house.z];
    await step("move Cottage, red roof", async () => page.drag(await at(page, x, z, 3), await at(page, x, z - 3, 3)));
    const moved = await ask(page, (map, _, id) => map.pieces.find((p) => p.id === id), house.id);
    assert.deepEqual([moved.x, moved.z], [x, z - 3]);
    await step("turn Cottage, red roof", () => page.key("R"));
    assert.equal(await ask(page, (map, _, id) => map.pieces.find((p) => p.id === id).yaw, house.id), 270);
    await step("duplicate Cottage, red roof", () => page.key("Ctrl+D"));
    await step("delete Cottage, red roof", () => page.key("Del"));
  });

  await t.test("places the player's start, people, monsters, a warp and a lamp", async () => {
    await lookAt(page, 0, 6, 30);
    await page.key("7");
    await page.click('.mode[data-mode="start"]');
    await step("move the player's start", async () => page.click(await at(page, 0.5, 10.5)));
    assert.deepEqual(await ask(page, (map) => map.player_spawn), [0, 10]);
    await page.key("7");
    await page.click('.mode[data-mode="npcs"]');
    await page.click(".tool-body .card");
    // Pressed where they stand, and drawn on to where they look.
    await step(`add ${await page.text(".tool-body .card[aria-pressed=true] .name")}`, async () => page.drag(await at(page, 2.5, 8.5), await at(page, 5.5, 8.5)));
    const npc = await ask(page, (map) => map.npcs[0]);
    assert.deepEqual([npc.cell, npc.facing], [[2, 8], "E"]);
    await page.key("7");
    await page.click('.mode[data-mode="spawners"]');
    await page.click('.card[data-id="drops"]');
    await step("add monsters", async () => page.drag(await at(page, -8.5, 14.5), await at(page, -4.5, 14.5)));
    const [area] = await ask(page, (map) => map.spawners);
    assert.deepEqual([area.mob, area.center, area.radius], ["drops", [-9, 14], 4]);
    await page.key("7");
    await page.click('.mode[data-mode="warps"]');
    await page.click(await at(page, 0.5, 15.5));
    await page.waitForSelector(".arrival");
    await page.click('.arrival .item[data-id="levels/test_field/test_field.level.ron"]');
    await wait(1500);
    await page.click(".arrival .plan");
    await step("set where the warp leads", () => page.click(".arrival footer .primary"));
    const [warp] = await ask(page, (map) => map.warps);
    assert.equal(warp.to, "levels/test_field/test_field.level.ron");
    await page.key("7");
    await page.click('.mode[data-mode="lamps"]');
    await step("add a lamp", async () => page.click(await at(page, 3.5, 6.5)));
    await page.key("Escape");
    await shot("village-people");
  });

  const done = await textOf(page);
  await t.test("undoes everything and does it again", async () => {
    const count = await page.eval(() => {
      let n = 0;
      while (studioMap.doc.history.canUndo) studioMap.doc.history.undo(), n++;
      return n;
    });
    assert.ok(count >= steps.length, `${count} steps for ${steps.join(", ")}`);
    assert.equal(await textOf(page), start);
    await page.eval(() => {
      while (studioMap.doc.history.canRedo) studioMap.doc.history.redo();
    });
    assert.equal(await textOf(page), done);
  });

  await t.test("saves and builds, and the level is as it should be", async () => {
    await save(page);
    assert.equal(fs.readFileSync(file, "utf8"), done);
    assert.equal(await page.eval(() => studioMap.doc.built), true);
    assert.deepEqual(await page.eval(() => studioMap.checkNow().filter((p) => p.severity === "error")), []);
    const { problems } = await api("/api/check");
    assert.deepEqual(problems.filter((p) => JSON.stringify(p).includes("test_village") && p.severity === "error"), []);
    page.expectNoErrors();
  });

  await t.test("the game finds nothing wrong with it", { skip: !lendGame(app.root) && "the game isn't built" }, async () => {
    const { ok, problems, note } = await api("/api/validate", { method: "POST", headers: { "X-Studio": "1" } });
    if (ok === null) return t.diagnostic(`The game couldn't check: ${note}`);
    assert.deepEqual(problems.filter((p) => JSON.stringify(p).includes("test_village")), []);
  });

  await t.test("opened again, it's the same", async () => {
    const again = await openMap(app, "art/maps/test_village.map.json");
    assert.equal(await textOf(again), done);
    assert.equal(await again.eval(() => studioMap.doc.built), true);
    again.expectNoErrors();
    // The level opens its map.
    const level = await openMap(app, "assets/levels/test_village/test_village.level.ron");
    assert.equal(await level.eval(() => studioMap.doc.path), "art/maps/test_village.map.json");
  });
});
