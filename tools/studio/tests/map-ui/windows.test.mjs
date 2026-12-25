/** Several Studio windows side by side: a browser opens only six connections to one server, and each window keeps one. */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { startApp } from "../browser.mjs";
import { makeMap, wait } from "./kit.mjs";

test("a save comes through with six windows open, and says so when it can't", { timeout: 120000 }, async (t) => {
  // The test browser shows every tab as if it were in front, as windows side by side are. Tabs behind others let go of
  // their connection by themselves.
  await using app = await startApp({ size: [1280, 720] });
  const page = await makeMap(app, { name: "Windows", template: "meadow" });
  assert.equal(await page.eval(() => document.hidden), false);
  const others = await app.open("/");
  /** Takes connections as further windows do. */
  const take = (count) => others.eval((count) => {
    globalThis.held ??= [];
    for (let i = 0; i < count; i++) held.push(new EventSource("/api/events"));
  }, count);
  const change = () => page.eval(() => void studioMap.doc.change("name", (map) => ((map.name += "!"), { x0: 0, z0: 0, x1: 1, z1: 1 })));
  const saved = () => page.waitFor(() => !studioMap.doc.history.dirty);

  await t.test("six", async () => {
    await take(4);
    await wait(500);
    await change();
    await page.key("Ctrl+S");
    await saved();
    // It listens again afterwards.
    await others.eval(() => held.pop().close());
    const file = path.join(app.root, "art/maps/windows.map.json");
    fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace(/"name": "Windows!"/, '"name": "From outside"'));
    await page.waitFor(() => document.documentElement.dataset.ready === "true" && globalThis.studioMap?.map.name === "From outside");
  });

  await t.test("when even that doesn't help, it says what may", async () => {
    await others.eval(() => held.push(new EventSource("/api/events"), new EventSource("/api/events"), new EventSource("/api/events")));
    await wait(500);
    await change();
    await page.key("Ctrl+S");
    await page.waitFor(() => [...document.querySelectorAll(".toast")].some((t) => /Still saving[^]*more than five/.test(t.textContent)));
    if (process.env.SHOTS) await page.screenshot(path.join(process.env.SHOTS, "windows.png"));
    await others.eval(() => held.splice(0).forEach((s) => s.close()));
    await saved();
    await wait(200);
    assert.equal(await page.eval(() => [...document.querySelectorAll(".toast")].filter((t) => /Still saving/.test(t.textContent)).length), 0);
  });
});
