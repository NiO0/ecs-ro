/**
 * What an edit changed. Every operation on a map gives one of these back, for `live.js` to rebuild just that.
 *
 *     {x0, z0, x1, z1, heights?: true, paint?: true, ...}     cells x0..x1 and z0..z1, the ends not included
 *
 * The flags say which kind of thing changed there: `heights`, `paint`, `rock`, `walk`, `cover`, `water` (also
 * waterfalls), `pieces`, `raised` (raised paths and stone ramps), `drawn` (drawn lines and paths; for paths `roads` too), `settings` (the whole map must
 * be looked at again). `null` means nothing changed.
 *
 * @typedef {{x0: number, z0: number, x1: number, z1: number, heights?: true, paint?: true, rock?: true,
 *   walk?: true, cover?: true, water?: true, pieces?: true, raised?: true, drawn?: true, roads?: true, settings?: true}} Dirty
 */

export const FLAGS = ["heights", "paint", "rock", "walk", "cover", "water", "pieces", "raised", "drawn", "roads", "settings"];

/**
 * How often any map has changed. `count`: its ground; `surface.js` works its shape out again when this has gone up. `land`: its ground without what
 * drawn paths make of it. `any`: anything at all, for what follows from drawn lines (`drawnrules.js`), and `high`: how high its ground is.
 */
export const changes = { count: 0, land: 0, any: 0, high: 0 };
const SHAPES = new Set(["heights", "paint", "rock", "raised", "roads", "water", "settings"]);
const HEIGHTS = new Set(["heights", "rock", "raised", "settings"]);

/** @returns {Dirty} */
export const dirty = (x0, z0, x1, z1, ...flags) => {
  changes.any++;
  if (flags.some((f) => SHAPES.has(f))) changes.count++;
  if (flags.some((f) => f !== "roads" && SHAPES.has(f))) changes.land++;
  if (flags.some((f) => HEIGHTS.has(f))) changes.high++;
  return { x0, z0, x1, z1, ...Object.fromEntries(flags.map((f) => [f, true])) };
};

/** Both changes as one: the box around them. `null`s are skipped. @param {...(Dirty | null | undefined)} parts @returns {Dirty | null} */
export function mergeDirty(...parts) {
  let out = null;
  for (const part of parts) {
    if (!part) continue;
    if (!out) out = { ...part };
    else {
      const box = { x0: Math.min(out.x0, part.x0), z0: Math.min(out.z0, part.z0), x1: Math.max(out.x1, part.x1), z1: Math.max(out.z1, part.z1) };
      out = { ...out, ...part, ...box };
    }
  }
  return out;
}

/** Collects the cells something touches. */
export class Touched {
  constructor() {
    this.x0 = this.z0 = Infinity;
    this.x1 = this.z1 = -Infinity;
  }
  cell(x, z) {
    if (x < this.x0) this.x0 = x;
    if (z < this.z0) this.z0 = z;
    if (x >= this.x1) this.x1 = x + 1;
    if (z >= this.z1) this.z1 = z + 1;
  }
  /** @returns {Dirty | null} */
  dirty(...flags) {
    return this.x1 > this.x0 ? dirty(this.x0, this.z0, this.x1, this.z1, ...flags) : null;
  }
}
