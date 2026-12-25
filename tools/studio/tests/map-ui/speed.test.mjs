/** How long a frame takes on Greenhollow, the biggest map there is, while the view moves and while the ground is shaped. */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { startApp } from "../browser.mjs";
import { ROOT } from "../helpers.mjs";
import { ask, at, lookAt, openMap, wait } from "./kit.mjs";

const FILE = "art/maps/greenhollow.map.json";

test("frame times on Greenhollow", { timeout: 120000, skip: !fs.existsSync(path.join(ROOT, FILE)) && "there is no Greenhollow" }, async (t) => {
  await using app = await startApp({ size: [1600, 900], gpu: true });
  const from = Date.now();
  const page = await openMap(app, FILE);
  t.diagnostic(`opened after ${((Date.now() - from) / 1000).toFixed(1)} s`);
  t.diagnostic(`drawn by ${await page.eval(() => {
    const gl = studioMap.view.stage.renderer.getContext();
    return gl.getParameter(gl.getExtension("WEBGL_debug_renderer_info")?.UNMASKED_RENDERER_WEBGL ?? gl.RENDERER);
  })}`);

  /** Runs frames for a while. @returns how long they took to prepare, and the time between them */
  const measure = (name, moving) => page.eval(async (moving) => {
    const { view } = studioMap;
    const { stage, rig } = view;
    const { renderer } = stage;
    const work = [];
    const gaps = [];
    let drawn = 0;
    let last = 0;
    const start = performance.now();
    const goal = { ...rig.goal };
    const off = stage.onFrame(() => {
      const now = performance.now();
      if (last) gaps.push(now - last);
      last = now;
      const t = (now - start) / 1000;
      if (moving) Object.assign(rig.goal, { x: goal.x + Math.sin(t * 2) * 9, z: goal.z + Math.cos(t * 1.7) * 6, yaw: goal.yaw + t * 40 });
      stage.wake();
    });
    const { render } = renderer;
    let spent = 0;
    renderer.render = (...args) => {
      const a = performance.now();
      render.apply(renderer, args);
      spent += performance.now() - a;
      drawn++;
    };
    const each = stage.onFrame(() => {
      if (spent) work.push(spent);
      spent = 0;
    });
    await new Promise((r) => setTimeout(r, 4000));
    off();
    each();
    renderer.render = render;
    Object.assign(rig.goal, goal);
    const at = (list, part) => Math.round([...list].sort((a, b) => a - b)[Math.floor(list.length * part)] * 100) / 100;
    return { frames: gaps.length, drawn, gap: at(gaps, 0.5), gap95: at(gaps, 0.95), work: at(work, 0.5), work95: at(work, 0.95), calls: renderer.info.render.calls };
  }, moving).then((found) => {
    t.diagnostic(`${name}: ${found.gap} ms between frames (95%: ${found.gap95}), drawing calls ${found.work} ms (95%: ${found.work95}), ${found.frames} frames`);
    return found;
  });

  for (const mode of ["build", "game", "top"]) {
    await page.eval((mode) => studioMap.setMode(mode), mode);
    await wait(600);
    const found = await measure(mode, true);
    assert.ok(found.gap < 25, `${mode}: ${found.gap} ms a frame`);
  }
  await page.eval(() => studioMap.setMode("build"));
  await lookAt(page, 0, 8, 26);
  await page.key("2");
  const spot = await ask(page, (map) => [map.player_spawn[0], map.player_spawn[1]]);
  await page.move(await at(page, spot[0], spot[1]));
  await page.eval(() => studioMap.tools.ground.set({ mode: "raise" }));
  await page.down();
  const shaping = await measure("raising the ground", false);
  await page.up();
  assert.ok(shaping.gap < 34, `${shaping.gap} ms a frame`);
  await page.key("Ctrl+Z");

  // From the key to the finished picture, for a block of 40 by 30 cells with a stream through it.
  await page.eval(() => {
    const { tools, view } = studioMap;
    tools.ground.set({ mode: "layout", brush: { ...tools.ground.brush, radius: 18 } });
    globalThis.took = [];
    addEventListener("keydown", (e) => {
      if (!e.key.startsWith("Page")) return;
      requestAnimationFrame(() => {
        view.stage.renderer.getContext().finish();
        took.push(Math.round(performance.now() - e.timeStamp));
      });
    }, true);
  });
  for (let i = 0; i < 8; i++) {
    await page.key(i % 2 ? "Shift+PageDown" : "Shift+PageUp");
    await wait(400);
  }
  const took = (await page.eval(() => took)).sort((a, b) => a - b);
  t.diagnostic(`lifting 36 x 36 cells with a key: ${took.join(" ")} ms until it's seen`);
  assert.ok(took[4] < 100, `${took} ms`);
  page.expectNoErrors();
});
