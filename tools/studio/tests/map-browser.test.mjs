// The Map Builder's modules in a real browser's worker must do exactly what they do here.
import assert from "node:assert/strict";
import test from "node:test";
import * as m from "../lib/map/index.js";
import { browserPath, startApp } from "./browser.mjs";
import { ROOT } from "./helpers.mjs";
import { readFile, smallMap, theKit } from "./map-kit.mjs";

/** Opens a map, edits it and exports it. Runs here and, as text, in the worker: it may only use what it is given. */
async function work(m, readFile, text) {
  const map = m.parseMap(text);
  const kit = await m.loadKit(readFile);
  await kit.need(m.piecesOf(map));
  const live = await m.openLive(map, { kit, readFile });
  const seen = [];
  const note = (changes) => {
    for (const kind of ["floors", "cliffs", "covers"]) for (const { parts } of changes[kind]) for (const p of parts) seen.push(p.positions, p.normals, p.uvs, p.colors ?? [], p.indices);
    for (const w of changes.water ?? []) if (w.surface) seen.push(w.surface.positions, w.surface.flow);
  };
  note(live.everything());
  const times = [];
  for (let i = 0; i < 40; i++) {
    const at = { x: -12 + i * 0.5, z: 10 };
    const start = performance.now();
    note(live.apply(m.sculpt(map, { ...at, radius: 2.5 }, 0.1)));
    if (i % 4 === 0) note(live.apply(m.paintGround(map, { ...at, radius: 1 }, "dirt")));
    times.push(performance.now() - start);
  }
  seen.push(live.grid.why, live.grid.heights, ...live.painter.tiles.map((t) => t.data));
  const all = new Blob(seen.filter((a) => a.length).map((a) => new Uint8Array(a.buffer, a.byteOffset, a.byteLength)));
  const digest = async (bytes) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))].map((b) => b.toString(16).padStart(2, "0")).join("");
  const start = performance.now();
  const { glb, levelText, problems } = await m.exportMap(map, { readFile, kit });
  return {
    shown: await digest(await all.arrayBuffer()), map: m.stringifyMap(map), levelText, problems, size: glb.length,
    stroke: times.sort((a, b) => a - b)[20], built: performance.now() - start,
  };
}

test("a worker in the browser shows and builds the same", { skip: !browserPath() }, async () => {
  const text = m.stringifyMap(smallMap(await theKit()));
  // The real project, but only to read from.
  await using app = await startApp({ root: ROOT });
  const page = await app.open("/shared/demo.html");
  const there = await page.eval(async (work, text) => {
    const source = `import * as m from "${location.origin}/lib/map/index.js";
      onmessage = async ({ data }) => {
        try { postMessage({ done: await (${work})(m, m.fetchFile, data) }); } catch (e) { postMessage({ error: String(e?.stack ?? e) }); }
      };`;
    const worker = new Worker(URL.createObjectURL(new Blob([source], { type: "text/javascript" })), { type: "module" });
    return new Promise((resolve) => {
      worker.onmessage = ({ data }) => resolve(data);
      worker.onerror = (e) => resolve({ error: e.message || "the worker didn't start" });
      worker.postMessage(text);
    });
  }, work.toString(), text);
  assert.equal(there.error, undefined);
  const here = await work(m, readFile, text);
  console.log(`# in the browser: ${there.done.stroke.toFixed(1)} ms a stroke, ${Math.round(there.done.built)} ms to build`);
  for (const what of ["map", "levelText", "problems", "shown"]) assert.deepEqual(there.done[what], here[what], what);
  // Only how the pictures are packed may differ from Node's.
  assert.ok(Math.abs(there.done.size / here.size - 1) < 0.02, `${there.done.size} and ${here.size} bytes`);
  assert.ok(there.done.stroke < 60, `${there.done.stroke} ms`);
});
