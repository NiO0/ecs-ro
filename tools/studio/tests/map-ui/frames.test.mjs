/** While something large is drawn or raised, following the hand and painting what that leaves for later take turns: both in one frame are seen as a jerk. */

import assert from "node:assert/strict";
import test from "node:test";
import { startApp } from "../browser.mjs";
import { at, lookAt, makeMap, wait } from "./kit.mjs";

/** As on a computer or a map where each step takes long; and writes down who does what in each frame. */
function slow(page) {
  return page.eval(() => {
    window.log = [];
    const { live, view } = studioMap;
    const [apply, settle] = [live.apply.bind(live), view.settle.bind(view)];
    // The first thing that's done in a frame.
    const begin = studioMap.begin.bind(studioMap);
    studioMap.begin = () => (log.push("|"), begin());
    live.apply = (...a) => {
      const until = performance.now() + 12;
      const made = apply(...a);
      while (performance.now() < until);
      log.push("hand");
      return made;
    };
    view.settle = (...a) => (log.push("paint"), settle(...a));
  });
}
const framesOf = (page) => page.eval(() => log.splice(0).join(" ").split("|").map((f) => f.trim()));

test("no frame does both when the hand's work takes long", { timeout: 90000 }, async (t) => {
  await using app = await startApp({ size: [1600, 900] });
  const page = await makeMap(app, { name: "Frames", template: "valley" });
  await lookAt(page, 0, 0, 24);
  await t.test("nothing is prepared anew from frame to frame", async () => {
    // The water is drawn in a pass of its own: with other lights in it than in the first, three.js would work out every material again, twice in each frame.
    const lit = () => page.eval(async () => {
      const { stage } = studioMap.view;
      for (let i = 0; i < 4; i++) await new Promise((done) => (stage.wake(), requestAnimationFrame(done)));
      const all = new Set();
      stage.scene.traverse((o) => o.visible && o.material && all.add(o.material));
      return [...all].map((m) => stage.renderer.properties.get(m).lightsStateVersion).filter((v) => v !== undefined);
    });
    await page.eval(() => studioMap.view.ready());
    const [one, two] = [await lit(), await lit()];
    assert.ok(one.length > 10, `${one.length} materials with light`);
    assert.deepEqual(two, one);
  });
  await slow(page);
  const frames = () => framesOf(page);
  const check = async (what) => {
    const all = await frames();
    const hand = all.filter((f) => f.includes("hand")).length;
    const paint = all.filter((f) => f.includes("paint")).length;
    const both = all.filter((f) => f.includes("hand") && f.includes("paint")).length;
    assert.ok(hand > 5, `${what}: ${hand} frames followed the hand`);
    assert.ok(paint > 3, `${what}: ${paint} frames painted meanwhile`);
    assert.equal(both, 0, `${what}: ${both} did both`);
  };

  await t.test("raising the ground", async () => {
    await page.key("2");
    await page.click('.mode[data-mode="raise"]');
    const [a, b] = [await at(page, -6, 0), await at(page, 6, 0)];
    await page.move(a);
    await frames();
    await page.down(a);
    for (let i = 1; i <= 30; i++) {
      await page.move([a[0] + ((b[0] - a[0]) * i) / 30, a[1] + ((b[1] - a[1]) * i) / 30]);
      await wait(20);
    }
    await check("raising");
    await page.up();
    // What's owed at the end is paid soon.
    await page.waitFor(() => !studioMap.live.owes);
  });

  await t.test("the ground rises as fast as before", async () => {
    const rise = async () => {
      const place = await at(page, 0, 8);
      const before = await page.eval(() => studioMap.view.groundAt(0, 8));
      await page.down(place);
      await wait(700);
      await page.up();
      return (await page.eval(() => studioMap.view.groundAt(0, 8))) - before;
    };
    const slow = await rise();
    await page.key("Ctrl+Z");
    // Never waiting for the paint: every frame is the hand's.
    await page.eval(() => void Object.defineProperty(studioMap, "painting", { get: () => false, set() {}, configurable: true }));
    const quick = await rise();
    await page.eval(() => delete studioMap.painting);
    assert.ok(Math.abs(slow - quick) < quick * 0.3, `${slow.toFixed(2)} and ${quick.toFixed(2)}`);
  });
  page.expectNoErrors();
});

test("what a key changes is seen first, and painted after that", { timeout: 60000 }, async () => {
  await using app = await startApp({ size: [1600, 900] });
  const page = await makeMap(app, { name: "Keys", template: "empty" });
  await lookAt(page, 0, 0, 24);
  await slow(page);
  await page.key("2");
  await page.click('.mode[data-mode="layout"]');
  await page.move(await at(page, 2, 2));
  // The first press begins a block, which is painted with it; the second one lifts that.
  await page.key("PageUp");
  await wait(900);
  await framesOf(page);
  await page.key("PageUp");
  await wait(400);
  assert.equal(await page.eval(() => studioMap.live.owes), false);
  const all = await framesOf(page);
  const pressed = all.findIndex((f) => f.includes("hand"));
  const painted = all.findIndex((f) => f.includes("paint"));
  assert.ok(pressed >= 0 && painted >= pressed + 2, `pressed in ${pressed}, painted in ${painted} of ${all.length}: ${all.slice(0, 6).join(" | ")}`);
  page.expectNoErrors();
});
