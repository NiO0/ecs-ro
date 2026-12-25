/** For the Map Builder's tests: opening maps in it, and pointing at places of the map. */

import fs from "node:fs";
import path from "node:path";
import { startApp } from "../browser.mjs";
import { makeProject } from "../helpers.mjs";

export const PAGE = process.env.STUDIO_MAP_PAGE ?? "/map/";
export const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * The app on a copy of the project without the pieces somebody has made there: Blender files aren't copied, so each of them would be one whose
 * file is gone. For tests about own pieces. @param {object} options see `startApp`
 */
export async function startWithoutPieces(options) {
  const { root, remove } = makeProject();
  fs.rmSync(path.join(root, "art/pieces"), { recursive: true, force: true });
  try {
    const app = await startApp({ ...options, root });
    const close = async () => {
      await app.close();
      remove();
    };
    return { ...app, close, [Symbol.asyncDispose]: close };
  } catch (e) {
    remove();
    throw e;
  }
}

/** The page has shown its map. */
export async function shown(page) {
  await page.waitFor(() => document.documentElement?.dataset.ready === "true" && Boolean(globalThis.studioMap));
  await wait(250);
  return page;
}

/** @param {{open(path: string): Promise<any>}} app @param {string} file */
export async function openMap(app, file) {
  return shown(await app.open(`${PAGE}?file=${encodeURIComponent(file)}`));
}

/** The point of the window over a place of the map, `up` above its ground. @returns {Promise<[number, number]>} */
export const at = (page, x, z, up = 0) =>
  page.eval((x, z, up) => {
    const { view } = globalThis.studioMap;
    const p = view.stage.toPage(x, view.heightAt(x, z) + up, z);
    const there = document.elementFromPoint(p.x, p.y);
    if (!there?.closest(".viewport") || there.closest(".view-controls, .minimap, .over-map")) throw new Error(`${x}, ${z} isn't in sight: there is ${there?.className || "nothing"} at ${p.x}, ${p.y}`);
    return [p.x, p.y];
  }, x, z, up);

/** What the map's file would be now. */
export const textOf = (page) => page.eval(() => studioMap.doc.text());
/** Facts of the open map: `run(map, editor)` in the page. */
export const ask = (page, run, ...args) => page.eval(`(${run})(studioMap.map, studioMap, ...${JSON.stringify(args)})`);

/** Makes a map with the New map dialog, as a person would, and closes the card with the first steps unless it's wanted. */
export async function makeMap(app, { name, template, steps = false }) {
  const page = await app.open(PAGE);
  await page.click(".map-card.new");
  await page.waitForSelector(".newmap .shape");
  if (template) await page.click(`.shape[data-id="${template}"]`);
  await page.fill(".newmap-body .input", name);
  await page.click(".newmap footer .primary");
  await shown(page);
  if (!steps && (await page.eval(() => document.querySelector(".first-steps")?.hidden === false))) await page.click(".first-steps header .button:last-child");
  return page;
}

/** Saves with the keyboard and waits until it's done. */
export async function save(page) {
  await page.key("Ctrl+S");
  await page.waitFor(() => !studioMap.doc.history.dirty);
  // The files are written before that; what's shown of it comes right after.
  await wait(150);
}

/** Puts the view over a place, without gliding there. */
export const lookAt = (page, x, z, height = 24) =>
  page.eval((x, z, height) => {
    const { rig, stage } = studioMap.view;
    rig.moveTo(x, z);
    rig.goal.height = height;
    rig.jump();
    stage.wake();
    return new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));
  }, x, z, height);
