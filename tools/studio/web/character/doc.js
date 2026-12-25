/**
 * An open character: the project's data and its pictures, with one undo history over both.
 *
 *     doc.change("draw a line", (tx) => { tx.set("body", "walk3/SW", cel); });
 *     doc.change("rename the layer", (tx) => { layerOf(tx.model, id).name = "Belt"; });
 *
 * `tx.model` is changed in place, as in {@link ModelHistory}. Cels are replaced, never changed (see `lib/character/cel.js`), so a step only
 * remembers which cel stood where.
 */

import { ModelHistory } from "../shared/history.js";
import { layoutOf } from "../../lib/character/atlas.js";
import { allLayers } from "../../lib/character/model.js";

/** @typedef {import("../../lib/character/cel.js").Cel} Cel */

export class CharacterDoc extends ModelHistory {
  /** @param {object} model @param {{cels?: Map<string, Map<string, Cel>>, drawn?: Map<string, Map<string, Cel>>}} [pictures] */
  constructor(model, { cels = new Map(), drawn = new Map() } = {}) {
    super(model, { limit: 400 });
    /** What each layer shows, by layer and key. */
    this.cels = cels;
    /** What the rig drew on its layers. */
    this.drawn = drawn;
    /** Counts changes to each frame's pictures, so that whoever keeps one knows when it's old. @type {Map<string, number>} */
    this.stamps = new Map();
    /** A running number for all pictures. */
    this.stamp = 0;
    /** The frames whose pictures the last change touched. */
    this.touched = new Set();
    this.celOf = (layerId, key) => this.cels.get(layerId)?.get(key) ?? null;
    this.drawnOf = (layerId, key) => this.drawn.get(layerId)?.get(key) ?? null;
    this.saveState = null;
  }

  put(which, layerId, key, cel) {
    let layer = which.get(layerId);
    if (!layer) which.set(layerId, (layer = new Map()));
    if (cel) layer.set(key, cel);
    else layer.delete(key);
    this.stamps.set(key, ++this.stamp);
    this.touched.add(key);
  }

  /**
   * Does something to the character and adds the step.
   * @param {string} label @param {(tx: Tx) => T} run @param {{group?: string, also?: {undo: () => void, redo: () => void}}} [options] `also`: more to
   *   do with the step, such as moving the selection along
   * @returns {T} @template T
   */
  change(label, run, { group, also } = {}) {
    const changes = [];
    const tx = new Tx(this, changes);
    const outer = this.batch;
    const steps = [];
    let result;
    this.touched.clear();
    this.batch = steps;
    try {
      result = this.edit(label, () => run(tx));
    } catch (e) {
      for (const c of changes.reverse()) this.put(c.which, c.layerId, c.key, c.before);
      throw e;
    } finally {
      this.batch = outer;
    }
    const real = changes.filter((c) => c.before !== c.after);
    if (real.length) {
      steps.push({
        label,
        undo: () => real.forEach((c) => this.put(c.which, c.layerId, c.key, c.before)),
        redo: () => real.forEach((c) => this.put(c.which, c.layerId, c.key, c.after)),
      });
    }
    if (!steps.length) return result;
    if (also) steps.push({ label, ...also });
    if (outer) outer.push(...steps);
    else this.add(steps, label, group);
    return result;
  }

  undo() {
    this.touched.clear();
    return super.undo();
  }

  redo() {
    this.touched.clear();
    return super.redo();
  }

  /** Something that changes whenever how the layers lie, look or are worn does; compare with `===`. */
  get look() {
    const [a, b, c] = ["layers", "costumes", "canvas"].map((k) => this.state.get(k));
    if (!this.lastLook || this.lastLook[0] !== a || this.lastLook[1] !== b || this.lastLook[2] !== c) this.lastLook = [a, b, c];
    return this.lastLook;
  }

  /** Remembers that the disk has this now. @param {Map<string, object>} state from {@link stateOf} */
  savedAs(state, mark) {
    this.saveState = state;
    this.markSaved(mark);
  }
}

/** What each layer's files hold, to know later which have changed. @returns {Map<string, {layout: string, cels: (Cel | null)[], drawn: (Cel | null)[]}>} */
export function stateOf(doc) {
  const layout = layoutOf(doc.model);
  const place = `${layout.width}x${layout.height}/${layout.w}x${layout.h}/${layout.cells.map((c) => `${c.x},${c.y}`).join(";")}`;
  return new Map(allLayers(doc.model).map((l) => [l.id, { place, cels: layout.cells.map((c) => doc.celOf(l.id, c.key)), drawn: l.kind === "rig" ? layout.cells.map((c) => doc.drawnOf(l.id, c.key)) : [] }]));
}
export const sameState = (a, b) => Boolean(a && b) && a.place === b.place && a.cels.length === b.cels.length && a.cels.every((c, i) => c === b.cels[i]) && a.drawn.length === b.drawn.length && a.drawn.every((c, i) => c === b.drawn[i]);

/** What a change is made with. */
export class Tx {
  constructor(doc, changes) {
    this.doc = doc;
    this.changes = changes;
    this.model = doc.model;
  }

  cel(layerId, key) {
    return this.doc.celOf(layerId, key);
  }
  drawn(layerId, key) {
    return this.doc.drawnOf(layerId, key);
  }

  /** @param {Cel | null} cel what the layer shows on this frame */
  set(layerId, key, cel) {
    this.write(this.doc.cels, layerId, key, cel);
  }
  /** What the rig drew there. */
  setDrawn(layerId, key, cel) {
    this.write(this.doc.drawn, layerId, key, cel);
  }

  write(which, layerId, key, cel) {
    const before = which.get(layerId)?.get(key) ?? null;
    if (before === (cel ?? null)) return;
    this.doc.put(which, layerId, key, cel);
    this.changes.push({ which, layerId, key, before, after: cel ?? null });
  }
}
