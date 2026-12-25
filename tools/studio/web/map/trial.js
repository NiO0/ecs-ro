/**
 * Drawing with what comes of it on the map at once. While the hand still moves, a tool says again and again what the map would be; each time that starts
 * from the map as it was, and only what's other than a moment ago is drawn anew. All of it is one step for undo.
 *
 * The map itself is always as it should be. Only the picture of its ground follows a few frames later (`live.settle`): that takes far longer than all
 * the rest, and the hand shouldn't have to wait for it.
 */

import { mergeDirty, removePieces } from "/lib/map/index.js";
import { PLACES, goingFrom, inWords } from "./clearing.js";
import { boxOf, openUp, openingWords, openingsFor } from "./crossings.js";

export class Trial {
  /** @param {import("./editor.js").Editor} editor @param {string} label of the step for undo */
  constructor(editor, label) {
    this.editor = editor;
    const { map } = editor;
    this.edit = editor.doc.begin(label);
    this.pieces = [...map.pieces];
    /** The lists of drawn things: they're never changed in place, so the old ones say how it was. */
    this.drawn = map.drawn;
    this.roads = map.roads;
    this.before = null;
    this.sign = "";
    this.last = null;
    this.found = null;
    this.going = [];
  }

  /** Whether it can still go on: something else that changed or saved the map has finished it. */
  get open() {
    return this.editor.doc.editing === this.edit;
  }

  /**
   * What the way does to the pieces: trees on it go, and walls open for it.
   * @param {import("./crossings.js").Way} way @param {{clear?: boolean, open?: boolean, stays?: Set<string>}} [o] `clear: false`: trees are somebody else's business;
   *   `open: false`: it's no way through walls; `stays`: ids of what may stand on it all the same
   * @returns {object | null} the `Dirty`
   */
  lead(way, { clear = true, open = true, stays } = {}) {
    const { map, kit, options } = this.editor;
    const shape = way.clear ?? ((x, z) => (way.inside(x, z) ? -1 : 1));
    const { x0, x1, z0, z1 } = boxOf(way);
    const near = this.pieces.filter((p) => p.x > x0 - 3 && p.x < x1 + 3 && p.z > z0 - 3 && p.z < z1 + 3);
    this.going = clear && options.clear ? goingFrom({ pieces: near }, kit, PLACES.shape(shape)).filter((p) => !stays?.has(p.id)) : [];
    this.found = open && options.open ? openingsFor(map, kit, [way], this.pieces) : null;
    const sign = JSON.stringify([this.going.map((p) => p.id), this.found?.gone.map((p) => p.id), this.found?.made]);
    if (sign === this.sign) return null;
    this.sign = sign;
    map.pieces = [...this.pieces];
    const now = mergeDirty(removePieces(map, this.going.map((p) => p.id)), this.found && openUp(map, this.found));
    const both = mergeDirty(this.last, now);
    this.last = now;
    return both;
  }

  /**
   * Changes drawn lines and paths, as they were at the beginning. @param {(map: object) => object | null} run gives the `Dirty`
   * @returns {object | null} the `Dirty` for what it was a moment ago and what it is now
   */
  redraw(run) {
    const { map } = this.editor;
    map.drawn = this.drawn;
    map.roads = this.roads;
    const now = run(map);
    const both = mergeDirty(this.before, now);
    this.before = now;
    return both;
  }

  apply(...dirt) {
    const all = mergeDirty(...dirt);
    if (all) this.edit.apply(all);
  }

  /** It stays on the map, as one step for undo. */
  done() {
    this.edit.done();
  }
  /** Nothing of it stays. */
  cancel() {
    this.edit.cancel();
  }

  /** What to say about it, or "". */
  words({ done = false } = {}) {
    return [this.found && openingWords(this.found), this.going.length && `${inWords(this.going)} ${done ? "made" : "will make"} way.`].filter(Boolean).join(" ");
  }
}
