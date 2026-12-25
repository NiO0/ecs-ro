/**
 * Opens and saves characters: `art/characters/<id>/character.json` with its layers (`lib/character/atlas.js`), the copy of unsaved work this browser
 * keeps, and what the files are told apart by.
 */

import { FileSet, api } from "../shared/api.js";
import { drawnPath, encodeLayer, decodeLayer, layerPath, layoutOf, printOf, readLayers, shareSame } from "../../lib/character/atlas.js";
import { flat, wornBy } from "../../lib/character/composite.js";
import { VIEW_LISTS, allLayers, keyOf, readProject, writeProject } from "../../lib/character/model.js";
import { encodePng } from "../../lib/png.js";
import { applyDrawings, drawSpec, rigSpec } from "../../lib/character/rigdraw.js";
import { CharacterDoc, sameState, stateOf } from "./doc.js";

export const CHARACTERS = "art/characters";
/** `preview.png`: for the gallery, walking to the front left. A row for the body and each costume, a column for each frame. */
export const PREVIEW = { w: 80, h: 112, ground: [40, 104] };
const previewPath = (folder) => `${folder}/preview.png`;
export const folderOf = (path) => path.slice(0, path.lastIndexOf("/"));
export const idOf = (path) => folderOf(path).split("/").at(-1);

/** An open character's files. */
export class CharacterFiles {
  /** @param {string} path of its `character.json` @param {(changes: {path: string, hash: string | null}[]) => void} onexternal */
  constructor(path, onexternal) {
    this.path = path;
    this.folder = folderOf(path);
    this.id = idOf(path);
    this.files = new FileSet({ onexternal });
  }

  /** @returns {Promise<{doc: CharacterDoc, notes: string[]}>} */
  async open() {
    const text = await this.files.read(this.path);
    if (text === null) throw new Error(`There is no ${this.path}. It may have been moved or deleted.`);
    const model = readProject(text);
    await this.files.readBytes(previewPath(this.folder));
    const { cels, drawn, notes } = await readLayers(model, this.folder, (path) => this.files.readBytes(path), drawAgain);
    const doc = new CharacterDoc(model, { cels, drawn });
    // A file that was lost or changed by another program counts as something to save again.
    doc.saveState = notes.length ? null : stateOf(doc);
    return { doc, notes };
  }

  /**
   * Saves what has changed, all or nothing.
   * @param {CharacterDoc} doc @param {{more?: Record<string, string | Uint8Array | null>, set?: FileSet}} [o] `more`: other files to write with it
   * @returns {Promise<{saved: boolean, reload: boolean, paths: string[]}>}
   */
  async save(doc, { more = {} } = {}) {
    const mark = doc.mark();
    const state = stateOf(doc);
    const { model } = doc;
    const layout = layoutOf(model);
    const contents = { ...more };
    const prints = new Map();
    const kept = new Set();
    const todo = [];
    for (const layer of allLayers(model)) {
      const now = state.get(layer.id);
      const painted = layer.kind === "rig" && now.cels.some((c, i) => c !== now.drawn[i]);
      if (layer.kind === "rig" && !painted) prints.set(layer.id, printOf(layout, (key) => doc.celOf(layer.id, key)));
      kept.add(layerPath(this.folder, layer.id));
      if (painted) kept.add(drawnPath(this.folder, layer.id));
      if (sameState(doc.saveState?.get(layer.id), now)) continue;
      todo.push([layerPath(this.folder, layer.id), layer.id, doc.celOf]);
      if (painted) todo.push([drawnPath(this.folder, layer.id), layer.id, doc.drawnOf]);
    }
    // The text is taken before anything is waited for, so that it fits the pictures.
    contents[this.path] = writeProject({ ...model, layers: withPrints(model.layers, prints), costumes: model.costumes.map((c) => ({ ...c, layers: withPrints(c.layers, prints) })) });
    // One after the other: a sheet takes sixteen megabytes while it's packed.
    for (const [path, id, celOf] of todo) contents[path] = await encodeLayer(layout, (key) => celOf(id, key));
    if (todo.length || !doc.saveState) contents[previewPath(this.folder)] = await encodePng(previewOf(doc), { fast: true });
    for (const path of this.files.versions.keys()) {
      if (path.startsWith(`${this.folder}/layers/`) && !kept.has(path) && this.files.versions.get(path)) contents[path] = null;
    }
    const outcome = await this.files.save(contents);
    if (outcome.saved) {
      for (const [path, content] of Object.entries(contents)) if (content === null) this.files.forget(path);
      doc.savedAs(state, mark);
    }
    return outcome;
  }

  /**
   * Another program changed a layer's picture: reads it, as one step that can be undone.
   * @param {CharacterDoc} doc @param {string[]} paths @returns {Promise<string[]>} notes for the person
   */
  async takeIn(doc, paths) {
    const notes = [];
    const layout = layoutOf(doc.model);
    const read = [];
    for (const layer of allLayers(doc.model)) {
      if (!paths.includes(layerPath(this.folder, layer.id))) continue;
      const bytes = await this.files.readBytes(layerPath(this.folder, layer.id));
      if (!bytes) continue;
      const { cels, softened } = await decodeLayer(layout, bytes, `the layer "${layer.name}"`);
      if (softened) notes.push(`${softened} half see-through pixels in "${layer.name}" were made solid or taken away: the game draws a pixel either fully or not at all.`);
      read.push([layer, new Map([...shareSame(cels, new Map(layout.cells.map((c) => [c.key, doc.celOf(layer.id, c.key)]).filter(([, cel]) => cel)))])]);
    }
    if (read.length) {
      doc.change(`take in ${read.map(([l]) => l.name).join(", ")} from the disk`, (tx) => {
        for (const [layer, cels] of read) for (const { key } of layout.cells) tx.set(layer.id, key, cels.get(key) ?? null);
      });
    }
    return notes;
  }

  close() {
    this.files.close();
  }
}

const withPrints = (layers, prints) => layers.map((l) => (l.kind === "rig" ? { ...l, print: prints.get(l.id) } : l));

/** Draws one layer of the rig again, to tell what another program painted on it. */
async function drawAgain(model, layer) {
  if (!model.rig) return new Map();
  const trial = new CharacterDoc(structuredClone(model));
  const spec = rigSpec(trial.model);
  trial.change("draw", (tx) => applyDrawings(tx, spec, [...drawSpec(spec)]));
  return trial.cels.get(layer.id) ?? new Map();
}

/** The picture for the gallery. */
export function previewOf(doc) {
  const { model } = doc;
  const { w, h, ground } = PREVIEW;
  const animation = model.animations.find((a) => a.id === "walk") ?? model.animations[0];
  const view = VIEW_LISTS[animation.views].includes("SW") ? "SW" : VIEW_LISTS[animation.views][0];
  const costumes = [null, ...model.costumes.map((c) => c.id)];
  const width = w * animation.frames.length;
  const out = new Uint32Array(width * h * costumes.length);
  const [cw, ch] = [model.canvas.width, model.canvas.height];
  const [left, top] = [model.canvas.ground[0] - ground[0], model.canvas.ground[1] - ground[1]];
  costumes.forEach((id, row) => {
    const stack = wornBy(model, id);
    animation.frames.forEach((frame, column) => {
      const px = flat(model, doc.celOf, stack, keyOf(frame.id, view));
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const [sx, sy] = [x + left, y + top];
          if (sx >= 0 && sy >= 0 && sx < cw && sy < ch) out[(row * h + y) * width + column * w + x] = px[sy * cw + sx];
        }
      }
    });
  });
  return { width, height: h * costumes.length, data: new Uint8ClampedArray(out.buffer) };
}

/** Writes a new character. @param {CharacterDoc} doc @returns {Promise<string>} the path of its file */
export async function createCharacter(id, doc) {
  const files = new CharacterFiles(`${CHARACTERS}/${id}/character.json`, () => {});
  try {
    const outcome = await files.save(doc);
    if (!outcome.saved) throw new Error("The new character wasn't saved.");
    return files.path;
  } finally {
    files.close();
  }
}

/** Gives a character that isn't open another name. Its folder and what was exported keep theirs. */
export async function renameCharacter(path, name) {
  const file = await api.read(path);
  if (!file) throw new Error(`There is no ${path}.`);
  await api.write(path, writeProject({ ...readProject(file.text), name }), { hash: file.hash });
}

/** Every file of a character's folder, to delete it. */
export async function removeCharacter(path) {
  const files = await api.list(folderOf(path), { deep: true, hash: true });
  await api.writeAll([], files.map(({ path: p, hash }) => ({ path: p, hash })));
}

// ---- The copy kept in the browser -------------------------------------------------------------------------

const DATABASE = "studio-characters";
function database() {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(DATABASE, 1);
    open.onupgradeneeded = () => open.result.createObjectStore("unsaved");
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
  });
}
async function withStore(mode, use) {
  const db = await database();
  try {
    return await new Promise((resolve, reject) => {
      const deal = db.transaction("unsaved", mode);
      const asked = use(deal.objectStore("unsaved"));
      deal.oncomplete = () => resolve(asked?.result);
      deal.onerror = deal.onabort = () => reject(deal.error);
    });
  } finally {
    db.close();
  }
}

/** Unsaved work of each character, in case the browser or the computer stops. */
export const recovery = {
  /** @param {string} key which project and character @param {CharacterDoc} doc */
  keep: (key, doc, base) => {
    const ids = new Set(allLayers(doc.model).map((l) => l.id));
    const only = (map) => new Map([...map].filter(([id]) => ids.has(id)));
    return withStore("readwrite", (s) => s.put({ time: Date.now(), base, model: doc.model, cels: only(doc.cels), drawn: only(doc.drawn) }, key));
  },
  /**
   * Looks for a copy from last time, and lays it aside: new work is kept beside it, and doesn't take its place before the person has decided.
   * @returns {Promise<{time: number, base: string, model: object, cels: Map<string, Map<string, object>>, drawn: Map<string, Map<string, object>>} | undefined>}
   */
  async find(key) {
    const last = await withStore("readonly", (s) => s.get(key));
    if (!last) return withStore("readonly", (s) => s.get(aside(key)));
    await withStore("readwrite", (s) => {
      s.put(last, aside(key));
      s.delete(key);
    });
    return last;
  },
  forget: (key) => withStore("readwrite", (s) => s.delete(key)),
  /** The person has decided about the copy that {@link recovery.find} laid aside. */
  decided: (key) => withStore("readwrite", (s) => s.delete(aside(key))),
};
const aside = (key) => `${key}|last time`;

/** Puts a kept copy in place of what's open, as one step. */
export function restore(doc, copy) {
  // Cels that were one and the same must be so again, or they'd count as painted.
  const drawn = new Map([...copy.drawn].map(([id, cels]) => [id, shareSame(cels, copy.cels.get(id) ?? new Map())]));
  doc.change("bring back unsaved work", (tx) => {
    for (const key of Object.keys(tx.model)) delete tx.model[key];
    Object.assign(tx.model, structuredClone(copy.model));
    for (const { id, kind } of allLayers(copy.model)) {
      const keys = new Set([...(doc.cels.get(id)?.keys() ?? []), ...(copy.cels.get(id)?.keys() ?? [])]);
      for (const key of keys) tx.set(id, key, copy.cels.get(id)?.get(key) ?? null);
      if (kind === "rig") for (const key of new Set([...(doc.drawn.get(id)?.keys() ?? []), ...(drawn.get(id)?.keys() ?? [])])) tx.setDrawn(id, key, drawn.get(id)?.get(key) ?? null);
    }
  });
}
