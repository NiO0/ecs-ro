/** Looking around in the Map Builder, and moving what's on a map by hand. */

import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { startApp } from "../browser.mjs";
import { ask, at, lookAt, makeMap, openMap, save, textOf, wait } from "./kit.mjs";

test("looking around and moving things", { timeout: 200000 }, async (t) => {
  await using app = await startApp({ size: [1600, 900] });
  const page = await makeMap(app, { name: "Lookout", template: "empty" });
  const shot = (name) => (process.env.SHOTS ? page.screenshot(path.join(process.env.SHOTS, `${name}.png`)) : null);
  const goal = () => page.eval(() => ({ mode: studioMap.view.rig.mode, ...studioMap.view.rig.goal }));
  const done = () => page.eval(() => studioMap.doc.history.undoLabel);

  await t.test("the mouse and the keys move the view", async () => {
    await lookAt(page, 0, 0, 26);
    const middle = await at(page, 0, 0);
    const start = await goal();
    await page.drag(middle, [middle[0] + 180, middle[1] + 40], { button: "right" });
    const turned = await goal();
    assert.notEqual(turned.yaw, start.yaw);
    assert.notEqual(turned.pitch, start.pitch);
    assert.equal(await page.eval(() => document.querySelectorAll("[role=menuitem]").length), 0, "turning opens no menu");
    await page.drag(middle, [middle[0] + 200, middle[1]], { button: "middle" });
    const moved = await goal();
    assert.ok(Math.hypot(moved.x - turned.x, moved.z - turned.z) > 2);
    await page.wheel(middle, -400);
    await wait(100);
    assert.ok((await goal()).height < moved.height, "the wheel goes closer");
    await page.key("F");
    await wait(700);
    await page.key("D", { hold: () => wait(500) });
    const walked = await goal();
    await page.key("A", { hold: () => wait(500) });
    assert.notEqual((await goal()).x, walked.x);
    assert.equal(await page.eval(() => studioMap.doc.history.canUndo), false, "looking changes nothing");
  });

  await t.test("the game's view turns by its own steps", async () => {
    await page.key("G");
    await wait(400);
    const { mode, yaw } = await goal();
    assert.equal(mode, "game");
    await page.key("E");
    const next = (await goal()).yaw;
    assert.equal(Math.abs(next - yaw), 45);
    await page.key("Q");
    assert.equal((await goal()).yaw, yaw);
    await page.key("T");
    assert.equal((await goal()).mode, "top");
    await page.key("B");
    assert.equal((await goal()).mode, "build");
  });

  await t.test("someone made by hand", async () => {
    await lookAt(page, 0, 2, 30);
    await page.key("7");
    await page.click('.mode[data-mode="npcs"]');
    await page.eval(() => [...document.querySelectorAll(".tool-body button")].find((b) => b.textContent.includes("Somebody else")).click());
    await page.waitForSelector(".dialog");
    await shot("view-somebody");
    await page.key("Enter");
    await page.waitFor(() => /say/.test(document.querySelector(".dialog h2, .dialog header")?.textContent ?? ""));
    await wait(200);
    await shot("view-somebody-says");
    await page.key("Enter");
    await page.waitFor(() => !document.querySelector(".dialog"));
    await page.drag(await at(page, -8.5, 4.5), await at(page, -8.5, 8.5));
    const [npc] = await ask(page, (map) => map.npcs);
    assert.deepEqual([npc.cell, npc.facing], [[-9, 4], "S"]);
    assert.match(npc.sprite, /\.sprite\.ron$/);
    assert.ok(npc.dialogue, "they have something to say, or the level couldn't be built");
  });

  await t.test("everything can be dragged where it belongs", async () => {
    await page.key("7");
    await page.click('.mode[data-mode="spawners"]');
    await page.click('.card[data-id="drops"]');
    await page.drag(await at(page, 6.5, 6.5), await at(page, 9.5, 6.5));
    await page.key("7");
    await page.click('.mode[data-mode="lamps"]');
    await page.click(await at(page, 3.5, -4.5));
    await page.key("1");
    await page.key("Escape");
    /** Drags a thing by its label. */
    const drag = async (key, dx, dz) => {
      const [x, y] = await page.eval((key) => {
        const [kind, id = ""] = key.split(" ");
        for (let py = 60; py < 860; py += 6) for (let px = 330; px < 1290; px += 6) {
          const under = studioMap.view.labels.under(px, py);
          if (under && under.kind === kind && String(under.id) === id) return [px + 8, py + 4];
        }
        return [NaN, NaN];
      }, key);
      assert.ok(x > 0, `${key} has a label`);
      const [a, b] = await page.eval((dx, dz) => {
        const { stage } = studioMap.view;
        const [p, q] = [stage.toPage(0, 0, 0), stage.toPage(dx, 0, dz)];
        return [q.x - p.x, q.y - p.y];
      }, dx, dz);
      await page.drag([x, y], [x + a, y + b], { steps: 10 });
    };
    const places = () => ask(page, (map) => ({ spawn: map.player_spawn, area: map.spawners[0].center, lamp: map.lamps[0].position, npc: map.npcs[0].cell }));
    const before = await places();
    for (const [key, dx, dz] of await ask(page, (map) => [["player_spawn", -3, 2], [`spawners ${map.spawners[0].uid}`, 2, 3], [`lamps ${map.lamps[0].uid}`, 2, 0], [`npcs ${map.npcs[0].uid}`, 2, -2]])) {
      await page.key("Escape");
      await drag(key, dx, dz);
    }
    const after = await places();
    const near = (a, b, what) => assert.ok(Math.abs(a - b) <= 1, `${what}: ${a} for ${b}`);
    near(after.spawn[0], before.spawn[0] - 3, "the start");
    near(after.spawn[1], before.spawn[1] + 2, "the start");
    near(after.area[0], before.area[0] + 2, "monsters");
    near(after.area[1], before.area[1] + 3, "monsters");
    near(after.lamp[0], before.lamp[0] + 2, "the lamp");
    near(after.npc[0], before.npc[0] + 2, "the person");
    near(after.npc[1], before.npc[1] - 2, "the person");
    await shot("view-moved");
  });

  await t.test("names, clicks and shadows fit the size people are drawn at", async () => {
    const { SPRITE_SCALE } = await import("../../lib/sprite.js");
    await page.key("Escape");
    const [x, z] = await ask(page, (map) => map.player_spawn);
    await lookAt(page, x, z, 12);
    await wait(300);
    await shot("view-size");
    const found = await page.eval((x, z) => {
      const { view } = studioMap;
      const page = view.stage.canvas.getBoundingClientRect();
      const feet = view.stage.toPage(x + 0.5, view.heightAt(x + 0.5, z + 0.5), z + 0.5);
      // The highest point where the figure is hit; it has gaps, between the legs for one.
      let top = feet.y;
      for (let up = 0; up < 4 * feet.scale; up++) if (view.stage.pick(feet.x, feet.y - up)?.thing?.kind === "player_spawn") top = feet.y - up;
      // How high up that is: not by the pixels, as a head is nearer to the camera than the feet. Figures are stretched to look as tall from any height.
      let tall = 0;
      while (tall < 6 && view.stage.toPage(x + 0.5, view.heightAt(x + 0.5, z + 0.5) + tall * view.stage.figureUp()[1], z + 0.5).y > top) tall += 0.01;
      const pictures = [...view.actors.batches.values()].flatMap((b) => b.quads).filter((q) => q.thing?.kind === "player_spawn");
      const name = view.labels.spots.find((s) => s.thing.kind === "player_spawn").box;
      const { shadows } = view.actors;
      const widths = Array.from({ length: shadows.count }, (_, i) => shadows.instanceMatrix.array[i * 16]);
      return { tall, full: Math.max(...pictures.map((q) => q.top)), gap: top - (name[3] + page.top), widths };
    }, x, z);
    // A person fills their pictures but for a few empty rows over the hair.
    assert.ok(found.tall > 0.85 * found.full && found.tall < 1.03 * found.full, `they stand ${found.tall} units tall, and their pictures ${found.full}`);
    assert.ok(found.full > 2.8 * SPRITE_SCALE && found.full < 3.6 * SPRITE_SCALE, `their pictures are ${found.full} units tall`);
    t.diagnostic(`${found.tall.toFixed(2)} of ${found.full.toFixed(2)} units`);
    assert.ok(found.gap >= 0 && found.gap < 30, `the name is ${found.gap} pixels over the head`);
    assert.ok(found.widths.some((w) => Math.abs(w - 0.45 * SPRITE_SCALE) < 0.02), `shadows: ${found.widths}`);
  });

  await t.test("a bigger map keeps everything where it is", async () => {
    const before = await ask(page, (map) => ({ size: map.grid.size, npc: map.npcs[0].cell }));
    const text = await textOf(page);
    await page.eval(() => studioMap.showPanel("level"));
    await page.eval(() => [...document.querySelectorAll("button")].find((b) => b.textContent.includes("Change size")).click());
    await page.waitForSelector(".dialog .input");
    await page.fill(".dialog .input", "10"); // to the north
    await page.click(".dialog footer .primary");
    await page.waitFor((d) => studioMap.map.grid.size[1] === d, before.size[1] + 10);
    assert.deepEqual(await ask(page, (map) => map.npcs[0].cell), before.npc);
    assert.match(await done(), /size/);
    await page.key("Ctrl+Z");
    assert.equal(await textOf(page), text);
    await page.key("Ctrl+Y");
    await save(page);
    const wrong = await page.eval(() => studioMap.checkNow().filter((p) => p.severity === "error").map((p) => p.message));
    assert.deepEqual(wrong, []);
    assert.equal(await page.eval(() => studioMap.doc.built), true);
  });

  await t.test("a map with a problem is saved but never played as it was before", async () => {
    await page.key("Escape");
    const words = await ask(page, (map) => map.npcs[0].dialogue);
    await ask(page, (map, editor) => editor.set(`npcs ${map.npcs[0].uid}`, { dialogue: "" }, "say nothing"));
    await save(page);
    assert.equal(await page.eval(() => studioMap.doc.built), false);
    assert.match(await page.text(".statusbar .state"), /The game has an older version/);
    assert.match(await page.eval(() => [...document.querySelectorAll(".toast")].map((t) => t.textContent).join()), /still the old one.*nothing to say/);
    await page.click(".topbar .button.primary"); // Play
    await page.waitFor(() => [...document.querySelectorAll(".toast")].some((t) => /has to be fixed before it can be played/.test(t.textContent)));
    await wait(500);
    assert.equal((await (await fetch(new URL("/api/play", app.url))).json()).running, false);
    await shot("view-not-built");
    await ask(page, (map, editor, dialogue) => editor.set(`npcs ${map.npcs[0].uid}`, { dialogue }, "say it again"), words);
    await save(page);
    assert.equal(await page.eval(() => studioMap.doc.built), true);
  });

  await t.test("a click beside the map does nothing", async () => {
    await page.key("6");
    await page.eval(() => studioMap.tools.pieces.set({ mode: "place", piece: "well" }));
    const count = await ask(page, (map) => map.pieces.length);
    await page.eval(() => {
      const { rig } = studioMap.view;
      rig.moveTo(0, -20);
      rig.goal.height = 60;
      rig.jump();
    });
    await wait(200);
    await page.click([800, 60]);
    assert.equal(await ask(page, (map) => map.pieces.length), count);
    assert.ok(await page.exists(".said"), "and it says why");
    await page.key("Escape");
  });

  await t.test("a Blender level's ground can't be changed, and says so", async () => {
    const level = await openMap(app, "assets/levels/test_field/test_field.level.ron");
    await level.key("2");
    const spawn = await ask(level, (map) => map.player_spawn);
    await lookAt(level, ...spawn, 20);
    await level.drag(await at(level, ...spawn), await at(level, spawn[0] + 2, spawn[1]));
    assert.equal(await level.eval(() => studioMap.doc.history.dirty), false);
    assert.match(await level.text(".said"), /Blender/);
    level.expectNoErrors();
  });
  page.expectNoErrors();
});

test("what hides the player turns see-through, as in the game", { timeout: 120000 }, async (t) => {
  await using app = await startApp({ size: [1600, 900] });
  const page = await openMap(app, "art/maps/greenhollow.map.json");
  await page.eval(() => studioMap.view.ready());
  const faded = () => page.eval(() => [...studioMap.walking.seeThrough.fading.values()].map((one) => [one.piece.piece, Math.round(one.alpha * 1000) / 1000]));
  const walkTo = async (x, z) => {
    await page.eval((cell) => studioMap.tell("walk", cell), [x, z]);
    await page.waitFor(() => Boolean(studioMap.walking));
    await wait(1200);
  };
  const stop = () => page.eval(() => studioMap.tell("walk", null));

  await t.test("a house one walks behind, whole, and counted with its block", async () => {
    await walkTo(-14, 13);
    assert.deepEqual(await faded(), [["cottage_red", 0.225]]);
    // It is drawn once: by itself, and no longer among the others.
    assert.equal(await page.eval(() => studioMap.view.things.faded.size), 1);
  });

  await t.test("and comes back when one steps out, or stops walking", async () => {
    await stop();
    assert.equal(await page.eval(() => studioMap.view.things.faded.size), 0);
    await walkTo(-1, 5);
    assert.deepEqual(await faded(), [], "nothing is in the way on the square");
    await stop();
  });

  await t.test("changes nothing on the map", async () => {
    assert.equal(await page.eval(() => studioMap.doc.history.canUndo), false);
  });

  await t.test("a drawn wall fades where it hides them, and only there", async () => {
    await page.eval(async () => {
      const { addDrawn } = await import("/lib/map/index.js");
      studioMap.doc.change("wall", (map) => addDrawn(map, { kind: "castle_wall", points: [[-12, 8], [12, 8]] }).dirty);
    });
    await walkTo(-1, 5);
    const parts = await page.eval(() => [...studioMap.walking.seeThrough.fading.values()].filter((one) => one.stretch).map((one) => one.alpha));
    const all = await page.eval(() => studioMap.walking.seeThrough.stretches.length);
    assert.ok(parts.length > 0 && parts.length < all, `${parts.length} of ${all}`);
    assert.ok(parts.every((a) => a < 0.5));
    if (process.env.SHOTS) await page.screenshot(`${process.env.SHOTS}/draw-faded.png`);
    await stop();
    assert.equal(await page.eval(() => studioMap.view.land.shown.get("drawn line1").every((m) => m.visible)), true);
    page.expectNoErrors();
  });
});
