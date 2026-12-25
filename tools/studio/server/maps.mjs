/**
 * What Studio does with saved maps by itself: opening one in Blender, as a copy, and building levels anew whose pieces
 * have changed. The interface builds levels in the page; here it's done in a worker, so the server goes on answering.
 */

import fs from "node:fs/promises";
import path from "node:path";
import { Worker } from "node:worker_threads";
import { isBuilt, levelGlbPath, levelPath, mapPath } from "../lib/map/export.js";
import { HttpError } from "./errors.mjs";
import { resolveProjectPath } from "./paths.mjs";

/** Where copies of maps go that were opened in Blender. */
export const COPIES = "art/maps/blender";
const MINUTES = 2;

const orNull = (promise) => promise.catch(() => null);
const sameText = (a, b) => a.replaceAll("\r\n", "\n") === b.replaceAll("\r\n", "\n");

export class Maps {
  constructor({ store, blender, pieces, home }) {
    Object.assign(this, { store, blender, pieces, home });
  }

  /** A saved map's text. Its id is a plain name, so it can't lead anywhere else. */
  async text(id) {
    if (typeof id !== "string" || !/^[a-z0-9_-]{1,64}$/i.test(id)) throw new HttpError(400, "Say which map: its id, such as \"greenhollow\".");
    const file = await orNull(this.store.read(mapPath(id)));
    if (!file) throw new HttpError(404, `There is no saved map "${id}". Save it first.`);
    return file.bytes.toString("utf8");
  }

  /** @returns {Promise<{glb: Uint8Array, levelText: string, problems: object[], name: string, pieces: string[], missing: string[]}>} */
  build(text, number = false) {
    return new Promise((resolve, reject) => {
      const worker = new Worker(new URL("./buildworker.mjs", import.meta.url), { workerData: { root: this.store.root, home: this.home, text, number } });
      const timer = setTimeout(() => {
        void worker.terminate();
        reject(new HttpError(504, "Building the map took too long."));
      }, MINUTES * 60_000);
      const end = (act, value) => (clearTimeout(timer), act(value));
      worker.once("message", (made) => end(resolve, made));
      worker.once("error", (e) => end(reject, new HttpError(422, `The map can't be built: ${e.message}`)));
      worker.once("exit", () => end(reject, new HttpError(500, "Building the map stopped early.")));
    });
  }

  /**
   * Makes a Blender file of a saved map and opens it. Always a new file: nothing is ever written over.
   * @returns {Promise<{file: string, name: string, opened: boolean, note: string}>}
   */
  async open(id) {
    const text = await this.text(id);
    const { found, message } = await this.blender.find();
    if (!found) throw new HttpError(409, message, { needsBlender: true });
    let map;
    const bytes = await this.blender.run(
      "open_map.py",
      { doing: "opening a map", what: mapPath(id) },
      async (folder) => {
        map = await this.build(text, true);
        const [glb, level] = [path.join(folder, "map.glb"), path.join(folder, "map.level.ron")];
        await fs.writeFile(glb, map.glb);
        await fs.writeFile(level, map.levelText);
        return { map: id, name: map.name, project: this.store.root, glb, level, pieces: map.pieces };
      },
      (folder) => fs.readFile(path.join(folder, "copy.blend")),
    );
    const file = await this.keep(id, bytes);
    const { full } = await resolveProjectPath(this.store.root, file, "read");
    const note = `This is a copy, saved as ${file}. What you change in Blender does not change the map in the Map Builder.`;
    const missing = map.missing.length ? ` Left out, because the kit doesn't have them: ${map.missing.join(", ")}.` : "";
    return { file, name: map.name, opened: await this.blender.show(full), note: note + missing };
  }

  /** Saves a copy under the first name nobody uses: `greenhollow_copy.blend`, `greenhollow_copy_2.blend`... */
  async keep(id, bytes) {
    for (let n = 1; n < 1000; n++) {
      const file = `${COPIES}/${id}_copy${n > 1 ? `_${n}` : ""}.blend`;
      const { full } = await resolveProjectPath(this.store.root, file, "write");
      if (await orNull(fs.lstat(full))) continue;
      try {
        // "New" is checked again where it's written: somebody may have been faster.
        await this.store.change([{ path: file, bytes, isNew: true }]);
        return file;
      } catch (e) {
        if (e.status !== 409) throw e;
      }
    }
    throw new HttpError(409, `There are too many copies in ${COPIES}. Delete some.`);
  }

  /**
   * Builds the levels of maps anew after one of their own pieces has changed, so the game shows it too.
   * @param {string[]} [ids] by default every saved map with an own piece on it
   * @returns {Promise<{levels: {map: string, done: boolean, why?: string, glb?: string, level?: string}[]}>} `glb` and
   *   `level`: the hashes of the level's files as they are now
   */
  async rebuild(ids) {
    if (ids !== undefined && (!Array.isArray(ids) || ids.length > 200)) throw new HttpError(400, "maps must be a list of map ids.");
    ids ??= [...new Set(Object.values(await this.pieces.uses()).flat())];
    const levels = [];
    for (const map of new Set(ids)) levels.push({ map, ...(await this.rebuildOne(map)) });
    return { levels };
  }

  async rebuildOne(id) {
    const text = await this.text(id);
    const old = await orNull(this.store.read(levelPath(id)));
    if (!old) return { done: false, why: "It was never built. Save it in the Map Builder." };
    if (!isBuilt(old.bytes.toString("utf8"))) return { done: false, why: "Its level was made in Blender, not from this map." };
    const made = await orNull(this.build(text));
    if (!made || made.problems.some((p) => p.severity === "error")) return { done: false, why: "The map has something wrong. Open it in the Map Builder." };
    // People or lamps are others than this map makes: some other tool changed the level. The person decides.
    if (!sameText(made.levelText, old.bytes.toString("utf8"))) return { done: false, why: "Open it in the Map Builder and save it: more than the look of its pieces has changed." };
    const [glb] = await this.store.change([{ path: levelGlbPath(id), bytes: Buffer.from(made.glb), force: true }]);
    return { done: true, glb: glb.hash, level: old.hash };
  }
}
