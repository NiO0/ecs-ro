/**
 * The ground's picture: the painted grounds composed into pixel art, 32 pixels per cell.
 *
 *     const painter = new GroundPainter(map, kit);
 *     painter.paint();                          // all of it
 *     const rects = painter.paint(dirty);       // only what an edit can have changed: [{tile, x, y, w, h}]
 *     painter.rgba(rects[0]);                   // those pixels, for a texture
 *     await painter.png(0);                     // a tile as a file
 *
 * It comes in tiles (`terrain.js` `pictureTiles`); most maps have one. In memory a tile holds one byte per
 * pixel, a number in `painter.palette`: the grounds have few colours, and stay in them.
 *
 * How a pixel gets its colour:
 * 1. **Which ground**: the paint (four samples per cell) is blurred a little and looked up through wandering noise, so
 *    edges run ragged. Cobbles and paving end stone by stone, over a bed of dirt; planks end straight. Along
 *    the waterline grass turns to sand, in a strip that wanders but follows the line, whatever cells it crosses.
 * 2. **How light**: the ground's own texture says, as a step on its ramp of colours. Slow noise, the shade of `shade.js`,
 *    worn rims and wet shores move it up or down a step; every stone has a tone of its own.
 * 3. **Edges**: grass leans over whatever it meets, with blades and tufts.
 *
 * Everything depends only on the place, the seed and what is within {@link REACH} cells, so painting a part gives the
 * very pixels that painting everything would.
 */

import { PX_PER_CELL as PX, SUB, area } from "./model.js";
import { hash, layeredTile, randomFrom } from "./noise.js";
import { shadeField } from "./shade.js";
import { besideWater, surfaceOf } from "./surface.js";
import { pictureTiles } from "./terrain.js";

/** How far (in cells) a change shows in the picture around it. */
export const REACH = 2;

const BLOCK = PX / SUB;
/** Pixels worked out around a part, for what leans in from outside. */
const MARGIN = BLOCK;
/** Pixels across the room around a block in which the middles of its stones lie: `stones` lets them be 24 away at most. */
const ASKED = 64;
/** How far the edges wander, in pixels. */
const WANDER = 11;
const NOISE = 512;
/** Samples around one over which the water's edge is softened to find the strip of shore: it must stay within the next cell. */
const SOFT = [1, 3, 5, 6, 5, 3, 1].map((v) => v / 24);
/** How much of that water makes a shore, and how much the noise moves it: from a sixth of a cell to half of one off the line. */
const [SHORE, SHORE_WANDER] = [0.25, 0.012];
/** Ground this much above or below the water isn't its shore, but a bank or what lies under an edge. */
const [BANK, BELOW] = [0.5, -0.05];
/** Water whose level is so much higher or lower makes no shore here: it lies at the foot of a cliff, or on top of one. */
const OTHER = 0.75;
const MASK = NOISE - 1;

/** Tufts of grass on an edge, as `textures.py` draws them, and what their marks add to the lightness, in steps. */
const TUFTS = [["+..+.", ".+.+.", ".+++.", "-===-"], [".+..+", ".+.+.", "-+++.", ".===-"], ["+.+", "+.+", "-+-", "=-="], ["..+.", "+.+.", "+++.", "-=--"], [".+.", ".+.", "-=-"]];
const MARKS = { "+": 1.5, "-": -0.6, "=": -1 };

/** How a pixel's lightness is kept: in eighths of a step, from -4 on. */
const FINE = 8;
const LOWEST = 4 * FINE;

/** @typedef {{tile: number, x: number, y: number, w: number, h: number}} Rect pixels of a tile */
/** @typedef {{blocks: Uint8Array, cells: Uint8Array}} Marks what is to paint anew: the quarter cells with other grounds, and the cells with other shade */

export class GroundPainter {
  /** @param {import("./kit.js").Kit} kit */
  constructor(map, kit) {
    this.map = map;
    this.kit = kit;
    this.textures = kit.catalog.grounds.map((g) => prepare(g, kit.pictures.get(g.id)));
    this.number = new Map(kit.catalog.grounds.map((g, i) => [g.id, i]));
    const colors = [];
    for (const t of this.textures) {
      t.first = colors.length;
      colors.push(...t.colors);
    }
    /** RGBA per number. */
    this.palette = new Uint8Array(colors.flat());
    this.bed = this.number.get("dirt") ?? 0;
    this.shore = this.number.get("sand") ?? this.bed;
    this.straight = this.textures.map((t) => t.edge === "straight");
    /** How much of each ground lies around a pixel, while a block is worked out. */
    this.sums = new Float32Array(this.textures.length);
    this.asked = new Int32Array(this.textures.length * ASKED * ASKED);
    this.block = 0;
    this.reset();
  }

  /** Starts over, after the map's size or seed changed. */
  reset() {
    const { map } = this;
    this.area = area(map);
    /**
     * `[{x0, z0, x1, z1, width, height, data}]`: the cells of a tile, and its pixels as palette numbers. `kinds` and
     * `light` are the picture before the shade is laid over it: most edits only move shade, and then these still hold. `shade` is that shade, a
     * number for each corner of a quarter cell: it stays where only paths move.
     */
    this.tiles = pictureTiles(map).map((t) => {
      const [width, height] = [(t.x1 - t.x0) * PX, (t.z1 - t.z0) * PX];
      const layer = () => new Uint8Array(width * height);
      return { ...t, width, height, data: layer(), kinds: layer(), light: layer(), shade: new Float32Array(((t.x1 - t.x0) * SUB + 1) * ((t.z1 - t.z0) * SUB + 1)) };
    });
    if (this.seed === map.seed) return;
    this.seed = map.seed;
    const random = randomFrom(map.seed + 17);
    const warp = () => {
      const [big, small, fine] = [layeredTile(NOISE, 64, random, 2), layeredTile(NOISE, 14, random, 2), layeredTile(NOISE, 3, random, 1)];
      return big.map((b, i) => Math.max(-WANDER, Math.min(WANDER, (b - 0.5) * 26 + (small[i] - 0.5) * 9 + (fine[i] - 0.5) * 5)));
    };
    this.warpX = warp();
    this.warpZ = warp();
    /** For each block of the noise, how far off (in blocks) the paint lies that its pixels ask about: `west, east, north, south`. */
    this.middles = [];
    this.asks = new Int8Array((NOISE / BLOCK) ** 2 * 4);
    for (let n = 0; n < NOISE * NOISE; n++) {
      const [x, z] = [n & MASK, Math.floor(n / NOISE)];
      const at = (Math.floor(z / BLOCK) * (NOISE / BLOCK) + Math.floor(x / BLOCK)) * 4;
      const [u, v] = [Math.floor(((x % BLOCK) + 0.5 + this.warpX[n]) / BLOCK), Math.floor(((z % BLOCK) + 0.5 + this.warpZ[n]) / BLOCK)];
      this.asks[at] = Math.min(this.asks[at], u - 1);
      this.asks[at + 1] = Math.max(this.asks[at + 1], u + 1);
      this.asks[at + 2] = Math.min(this.asks[at + 2], v - 1);
      this.asks[at + 3] = Math.max(this.asks[at + 3], v + 1);
    }
    // One value for two pixels, and for four.
    this.tone = layeredTile(NOISE, 85, random, 3).map((v) => (v - 0.5) * 1.5);
    const [a, b] = [layeredTile(NOISE, 28, random, 3), layeredTile(NOISE, 28, random, 3)];
    this.zone = Uint8Array.from(a, (v, i) => (v > 0.5 ? 1 : 0) + (b[i] > 0.5 ? 2 : 0));
  }

  /**
   * Paints the part of the picture that a change to these cells can show in (or all of it).
   * @param {{x0: number, z0: number, x1: number, z1: number}} [box] in cells
   * @param {number} [reach] how far beyond it the change can show; 0 is enough where only shade changed
   * @returns {Rect[]} what was painted
   */
  paint(box, reach = REACH) {
    return this.over(box, reach, (tile, part) => {
      this.lay(tile, part);
      this.shade(tile, part);
    });
  }

  /** After ground beside water rose or sank, or water came or went: shores reach one cell far, shade two. @returns {Rect[]} */
  paintShore(box) {
    this.over(box, 1, (tile, part) => this.lay(tile, part));
    return this.reshade(box);
  }

  /** How far (in cells) paint shows that changed in a box, for {@link paint}: only whole stones reach further than one, other edges wander less. */
  reachOf({ x0, z0, x1, z1 }) {
    const { area: a, kit } = this;
    const { paint, grounds } = surfaceOf(this.map);
    const stony = grounds.map((id) => kit.ground(id).edge === "stones");
    if (!stony.some(Boolean)) return 1;
    const [i0, i1] = [Math.max(0, x0 - REACH - a.x0) * SUB, Math.min(a.w, x1 + REACH - a.x0) * SUB];
    for (let j = Math.max(0, z0 - REACH - a.z0) * SUB; j < Math.min(a.d, z1 + REACH - a.z0) * SUB; j++) {
      for (let i = i0; i < i1; i++) if (stony[paint[j * a.w * SUB + i]]) return REACH;
    }
    return 1;
  }

  /**
   * The quick way after a change that only moved shade: a piece, or dry ground that rose or sank.
   * @param {{x0: number, z0: number, x1: number, z1: number}} box in cells
   * @param {number} [reach] as for `paint`
   * @returns {Rect[]} what was painted
   */
  reshade(box, reach = REACH) {
    return this.over(box, reach, (tile, part) => this.shade(tile, part));
  }

  /** Calls `work(tile, box)` for the parts of the picture around a box, and returns them as pixels. */
  over(box, reach, work) {
    const a = this.area;
    if (this.map.seed !== this.seed || area(this.map).w !== a.w || area(this.map).d !== a.d || area(this.map).x0 !== a.x0 || area(this.map).z0 !== a.z0) {
      this.reset();
      return this.paint();
    }
    const around = box ? { x0: Math.max(a.x0, box.x0 - reach), z0: Math.max(a.z0, box.z0 - reach), x1: Math.min(a.x1, box.x1 + reach), z1: Math.min(a.z1, box.z1 + reach) } : a;
    const out = [];
    // In parts, so that the space needed stays small however big the map is.
    const STEP = 32;
    this.tiles.forEach((tile, n) => {
      const [x0, z0, x1, z1] = [Math.max(tile.x0, around.x0), Math.max(tile.z0, around.z0), Math.min(tile.x1, around.x1), Math.min(tile.z1, around.z1)];
      if (x1 <= x0 || z1 <= z0) return;
      for (let z = z0; z < z1; z += STEP) for (let x = x0; x < x1; x += STEP) work(tile, { x0: x, z0: z, x1: Math.min(x1, x + STEP), z1: Math.min(z1, z + STEP) });
      out.push({ tile: n, x: (x0 - tile.x0) * PX, y: (z0 - tile.z0) * PX, w: (x1 - x0) * PX, h: (z1 - z0) * PX });
    });
    return out;
  }

  /** Pixels as RGBA, row by row. @param {Rect} [rect] all of tile 0 by default */
  rgba({ tile = 0, x = 0, y = 0, w = this.tiles[tile].width, h = this.tiles[tile].height } = {}) {
    const { width, data } = this.tiles[tile];
    const colors = new Uint32Array(this.palette.buffer);
    const out = new Uint32Array(w * h);
    for (let j = 0, o = 0; j < h; j++) for (let i = (y + j) * width + x, end = i + w; i < end; i++, o++) out[o] = colors[data[i]];
    return new Uint8ClampedArray(out.buffer);
  }

  /** A tile as a PNG file with a palette. @returns {Promise<Uint8Array>} */
  png(tile = 0) {
    const { width, height, data } = this.tiles[tile];
    return palettePng(width, height, data, this.palette);
  }

  // -------------------------------------------------------------- the work

  /**
   * After paths that are drawn moved: marks the blocks (a quarter cell each) in `marks` that have other pixels now, for {@link touchUp}. Those are far
   * fewer than all around the paths: edges wander far in a few places only. So every block is asked which paint its pixels look at.
   * @param {Marks} marks
   * @param {import("./surface.js").Surface} before @param {import("./surface.js").Surface} now
   * @param {null | {x0: number, z0: number, x1: number, z1: number}} [done] cells that `paint` was called for
   * @returns {[number, number] | null} the middle of what changed
   */
  markPaths(marks, before, now, done = null) {
    const a = this.area;
    const [w, d] = [a.w * SUB, a.d * SUB];
    const numbers = [before, now].map((s) => Uint8Array.from(s.grounds, (id) => this.number.get(id) ?? 0));
    const stony = this.textures.reduce((bits, { edge }, k) => (edge === "stones" ? bits | (1 << k) : bits), 0);
    // So far off a block can ask: where stones lie, about the middle of one that reaches into it.
    const reach = numbers.some((list) => list.some((n) => (stony >> n) & 1)) ? 6 : 3;
    const list = [];
    let [x0, z0, x1, z1] = [Infinity, Infinity, -1, -1];
    // Every block of the map, each time something moves: nothing may be made in this loop.
    const [paintBefore, paintNow] = [before.paint, now.paint];
    const [numbersBefore, numbersNow] = numbers;
    for (let j = 0, k = 0; j < d; j++) {
      for (let i = 0; i < w; i++, k++) {
        if (numbersBefore[paintBefore[k]] === numbersNow[paintNow[k]]) continue;
        if (done && (i >> 2) + a.x0 >= done.x0 && (i >> 2) + a.x0 < done.x1 && (j >> 2) + a.z0 >= done.z0 && (j >> 2) + a.z0 < done.z1) continue;
        list.push(i, j);
        [x0, z0, x1, z1] = [Math.min(x0, i), Math.min(z0, j), Math.max(x1, i), Math.max(z1, j)];
      }
    }
    if (!list.length) return null;
    // All around there, before and after, with a rim. What lies at the map's edge goes on beyond it.
    const RIM = 14;
    [x0, z0] = [x0 - RIM, z0 - RIM];
    const [wide, deep] = [x1 + RIM + 1 - x0, z1 + RIM + 1 - z0];
    const [p, q] = [new Uint8Array(wide * deep), new Uint8Array(wide * deep)];
    const [moved, near] = [new Uint8Array(wide * deep), new Uint8Array(wide * deep)];
    for (let j = 0, k = 0; j < deep; j++) {
      const row = Math.min(d - 1, Math.max(0, z0 + j)) * w;
      for (let i = 0; i < wide; i++, k++) {
        const at = row + Math.min(w - 1, Math.max(0, x0 + i));
        p[k] = numbers[0][before.paint[at]];
        q[k] = numbers[1][now.paint[at]];
        moved[k] = p[k] === q[k] ? 0 : 1;
      }
    }
    for (let k = 0; k < list.length; k += 2) {
      const [i, j] = [list[k] - x0, list[k + 1] - z0];
      for (let v = j - reach; v <= j + reach; v++) near.fill(1, v * wide + i - reach, v * wide + i + reach + 1);
    }
    const [was, is] = [p, q].map((paint) => groundsAround(paint, wide, deep, stony));
    const { map } = this;
    const { blocks } = marks;
    /** The one ground of all of a block's pixels, or -1. */
    const only = (k) => {
      const [x, z] = [x0 + (k % wide), z0 + Math.floor(k / wide)];
      return x < 0 || z < 0 || x >= w || z >= d || besideWater(map, a, (z >> 2) * a.w + (x >> 2)) ? -1 : this.onlyGround(q, k, wide, is[k] & stony, x, z);
    };
    const single = (bits) => (bits & (bits - 1)) === 0;
    /** A block and those around it: what leans over an edge and the tufts on it reach a little further. */
    const mark = (x, z) => {
      for (let v = Math.max(0, z - 1); v <= Math.min(d - 1, z + 1); v++) blocks.fill(1, v * w + Math.max(0, x - 1), v * w + Math.min(w - 1, x + 1) + 1);
    };
    const maybe = [];
    for (let z = Math.max(0, z0 + RIM - reach); z <= Math.min(d - 1, z1 + reach); z++) {
      for (let x = Math.max(0, x0 + RIM - reach); x <= Math.min(w - 1, x1 + reach); x++) {
        const k = (z - z0) * wide + x - x0;
        if (!near[k]) continue;
        if (this.asksFor(moved, k, wide, (was[k] | is[k]) & stony, x, z)) mark(x, z);
        else if ((was[k] & stony) !== (is[k] & stony) || single(was[k]) !== single(is[k])) maybe.push(k);
      }
    }
    for (const k of maybe) {
      // It asks about nothing that changed. But `lay` only looks for stones and edges near other grounds, and these came or went.
      const mine = only(k);
      let same = mine >= 0;
      for (let v = -1; v <= 1 && same; v++) for (let u = -1; u <= 1; u++) if (only(k + v * wide + u) !== mine) same = false;
      if (!same) mark(x0 + (k % wide), z0 + Math.floor(k / wide));
    }
    let [sx, sz] = [0, 0];
    for (let k = 0; k < list.length; k += 2) [sx, sz] = [sx + list[k], sz + list[k + 1]];
    return [a.x0 + sx / (list.length / 2) / SUB, a.z0 + sz / (list.length / 2) / SUB];
  }

  /** Nothing marked yet. @returns {Marks} */
  marks() {
    const { w, d } = this.area;
    return { blocks: new Uint8Array(w * SUB * d * SUB), cells: new Uint8Array(w * d) };
  }

  /**
   * Paints what is marked, in parts of a few cells, and takes the marks away.
   * @param {Marks} marks
   * @param {{until?: number, near?: [number, number] | null}} [options] `until`: stops when this time comes, as `performance.now()` says it,
   *   but does one part at least. `near`: the parts around this place first
   * @returns {{rects: Rect[], done: boolean}}
   */
  touchUp({ blocks, cells }, { until = Infinity, near = null } = {}) {
    const a = this.area;
    const [w, PART] = [a.w * SUB, 8];
    const nothing = () => [Infinity, Infinity, 0, 0];
    const add = (box, i, j) => {
      [box[0], box[1], box[2], box[3]] = [Math.min(box[0], i), Math.min(box[1], j), Math.max(box[2], i + 1), Math.max(box[3], j + 1)];
    };
    const parts = [];
    for (let z = 0; z < a.d; z += PART) {
      for (let x = 0; x < a.w; x += PART) {
        const [x1, z1] = [Math.min(a.w, x + PART), Math.min(a.d, z + PART)];
        // The cells to paint, and those that have another shade.
        const [paint, shade] = [nothing(), nothing()];
        for (let j = z; j < z1; j++) for (let i = x; i < x1; i++) if (cells[j * a.w + i]) add(shade, i, j);
        for (let j = z * SUB; j < z1 * SUB; j++) for (let i = x * SUB; i < x1 * SUB; i++) if (blocks[j * w + i]) add(paint, i >> 2, j >> 2);
        if (paint[2] || shade[2]) parts.push({ x, z, x1, z1, paint, shade, far: near ? Math.hypot((x + x1) / 2 + a.x0 - near[0], (z + z1) / 2 + a.z0 - near[1]) : 0 });
      }
    }
    if (near) parts.sort((p, q) => p.far - q.far);
    const rects = [];
    let [began, took] = [performance.now(), 0];
    const on = ([x0, z0, x1, z1], work) => this.over({ x0: x0 + a.x0, z0: z0 + a.z0, x1: x1 + a.x0, z1: z1 + a.z0 }, 0, work);
    for (const [n, { x, z, x1, z1, paint, shade }] of parts.entries()) {
      // Another one takes about as long as the last.
      const now = performance.now();
      if (n) took = now - began;
      if (n && now + took > until) return { rects, done: false };
      began = now;
      if (paint[2]) on(paint, (tile, part) => this.lay(tile, part, blocks));
      if (shade[2]) on(shade, (tile, part) => this.shade(tile, part));
      // A path changes no shade: the one that is known is laid again.
      if (paint[2]) on(paint, (tile, part) => this.color(tile, part));
      rects.push(...on(paint.map((v, k) => (k < 2 ? Math.min(v, shade[k]) : Math.max(v, shade[k]))), () => {}));
      for (let j = z; j < z1; j++) cells.fill(0, j * a.w + x, j * a.w + x1);
      for (let j = z * SUB; j < z1 * SUB; j++) blocks.fill(0, j * w + x * SUB, j * w + x1 * SUB);
    }
    return { rects, done: true };
  }

  /** Where `asks` tells about a block of the map: counted from its corner. */
  asksAt(i, j) {
    const [x, z] = [(i + this.area.x0 * SUB) & (NOISE / BLOCK - 1), (j + this.area.z0 * SUB) & (NOISE / BLOCK - 1)];
    return (z * (NOISE / BLOCK) + x) * 4;
  }

  /**
   * Whether the pixels of a block ask about any marked quarter cell.
   * @param {Uint8Array} marked by quarter cell, `wide` in a row; `k`: the block's own
   * @param {number} stones the grounds of stones that may lie there, a bit for each
   */
  asksFor(marked, k, wide, stones, i, j) {
    const { asks } = this;
    const r = this.asksAt(i, j);
    for (let v = asks[r + 2]; v <= asks[r + 3]; v++) for (let at = k + v * wide + asks[r], end = k + v * wide + asks[r + 1]; at <= end; at++) if (marked[at]) return true;
    for (let s = 0; stones >> s; s++) {
      if (!((stones >> s) & 1)) continue;
      const middles = this.middlesAt(s, i, j);
      for (let m = 0; m < middles.length; m += 3) {
        const far = middles[m + 2];
        const at = k + middles[m + 1] * wide + middles[m];
        for (let v = -far; v <= far; v++) for (let u = -far; u <= far; u++) if (marked[at + v * wide + u]) return true;
      }
    }
    return false;
  }

  /** The one ground that all pixels of a block have, or -1. `stones`: see `asksFor`. */
  onlyGround(paint, k, wide, stones, i, j) {
    const { asks } = this;
    const first = paint[k];
    const r = this.asksAt(i, j);
    for (let v = asks[r + 2]; v <= asks[r + 3]; v++) for (let at = k + v * wide + asks[r], end = k + v * wide + asks[r + 1]; at <= end; at++) if (paint[at] !== first) return -1;
    for (let s = 0; stones >> s; s++) {
      if (!((stones >> s) & 1)) continue;
      // All of its stones lie there, or none.
      const middles = this.middlesAt(s, i, j);
      for (let m = 0; m < middles.length; m += 3) {
        const far = middles[m + 2];
        const at = k + middles[m + 1] * wide + middles[m];
        for (let v = -far; v <= far; v++) for (let u = -far; u <= far; u++) if ((paint[at + v * wide + u] === s) !== (first === s)) return -1;
      }
    }
    return first;
  }

  /** What the stones that reach into a block ask about, as `x, z, wide` counted from the block: the quarter cells around there. */
  middlesAt(s, i, j) {
    const { awayX, awayZ, width, height } = this.textures[s];
    const [wx, wz] = [(i + this.area.x0 * SUB) * BLOCK, (j + this.area.z0 * SUB) * BLOCK];
    const known = (this.middles[s] ??= NOISE % width || NOISE % height ? null : []);
    const place = this.asksAt(i, j) / 4;
    if (known?.[place]) return known[place];
    const found = new Set();
    const out = [];
    const add = (x, z, wide) => {
      const key = (x + 64) * 512 + (z + 64) * 2 + wide;
      if (!found.has(key)) out.push(x, z, wide);
      found.add(key);
    };
    for (let y = 0; y < BLOCK; y++) {
      for (let x = 0; x < BLOCK; x++) {
        const t = modulo(wz + y, height) * width + modulo(wx + x, width);
        const [mx, mz] = [x + awayX[t], y + awayZ[t]];
        const n = (((wz + mz) & MASK) * NOISE) | ((wx + mx) & MASK);
        add(mx >> 3, mz >> 3, 0);
        add(Math.floor((mx + 0.5 + this.warpX[n]) / BLOCK), Math.floor((mz + 0.5 + this.warpZ[n]) / BLOCK), 1);
      }
    }
    if (known) known[place] = out;
    return out;
  }

  /**
   * Works out which ground lies at each pixel of some cells, and how light it is.
   * @param {Uint8Array} [wanted] a mark for each quarter cell of the map that is needed; the others stay as they are
   */
  lay(tile, box, wanted) {
    const { map, textures } = this;
    const surface = surfaceOf(map);
    const a = this.area;
    // Pixels are counted from the painted area's corner; `ox`, `oz` make them world pixels for patterns.
    const [ox, oz] = [a.x0 * PX, a.z0 * PX];
    const [left, top] = [(box.x0 - a.x0) * PX - MARGIN, (box.z0 - a.z0) * PX - MARGIN];
    const W = (box.x1 - box.x0) * PX + 2 * MARGIN;
    const H = (box.z1 - box.z0) * PX + 2 * MARGIN;
    const kinds = new Uint8Array(W * H);
    const light = new Float32Array(W * H);
    const [blocksX, blocksZ] = [W / BLOCK, H / BLOCK];

    // The paint of the blocks around, as numbers of the catalog. Beyond the map's edge it goes on.
    const AROUND = 9;
    const [pw, ph] = [blocksX + 2 * AROUND, blocksZ + 2 * AROUND];
    const [pl, pt] = [left / BLOCK - AROUND, top / BLOCK - AROUND];
    const paint = new Uint8Array(pw * ph);
    const numbers = surface.grounds.map((id) => this.number.get(id) ?? 0);
    const [lw, lh] = [a.w * SUB, a.d * SUB];
    for (let j = 0; j < ph; j++) {
      const row = Math.min(lh - 1, Math.max(0, pt + j)) * lw;
      for (let i = 0; i < pw; i++) paint[j * pw + i] = numbers[surface.paint[row + Math.min(lw - 1, Math.max(0, pl + i))]];
    }

    const shores = this.shores(box);
    const mixed = new Uint8Array(blocksX * blocksZ);
    /** The ground of the blocks that have only one, plus one. */
    const whole = new Uint8Array(blocksX * blocksZ);
    const stony = textures.map((t) => t.edge === "stones");
    // Those that lie anywhere around here.
    const lies = new Uint8Array(textures.length);
    for (let i = 0; i < paint.length; i++) lies[paint[i]] = 1;
    const all = textures.map((_, k) => k).filter((k) => lies[k]);
    /** Whether a block of the part is needed, for itself or for what leans over it from there. */
    const needed = (li, lj) => {
      for (let j = Math.max(0, lj - 1); j <= Math.min(lh - 1, lj + 1); j++) for (let i = Math.max(0, li - 1); i <= Math.min(lw - 1, li + 1); i++) if (wanted[j * lw + i]) return true;
      return false;
    };
    const anyStone = stony.reduce((bits, s, k) => (s ? bits | (1 << k) : bits), 0);
    for (let bj = 0; bj < blocksZ; bj++) {
      for (let bi = 0; bi < blocksX; bi++) {
        const [li, lj] = [left / BLOCK + bi, top / BLOCK + bj];
        if (wanted && !needed(li, lj)) continue;
        const middle = (bj + AROUND) * pw + bi + AROUND;
        const first = paint[middle];
        let near = 0; // the grounds around a block, a bit for each
        for (let j = -4; j <= 4; j++) for (let i = middle + j * pw - 4, end = i + 9; i < end; i++) near |= 1 << paint[i];
        if (near !== 1 << first && !(near & anyStone)) {
          // Only whole stones reach that far. The other grounds' edges wander three quarters of a cell at most.
          near = 0;
          for (let j = -3; j <= 3; j++) for (let i = middle + j * pw - 3, end = i + 7; i < end; i++) near |= 1 << paint[i];
        }
        // Mostly they don't wander as far as to this block, and it has one ground after all.
        const one = near === 1 << first || this.onlyGround(paint, middle, pw, near & anyStone, li, lj) >= 0;
        const [ci, cj] = [li >> 2, lj >> 2];
        const o = bj * BLOCK * W + bi * BLOCK;
        if (near !== 1 << first) mixed[bj * blocksX + bi] = 1;
        if (one) this.plainBlock(kinds, light, o, W, li * BLOCK + ox, lj * BLOCK + oz, first);
        else {
          const stones = [];
          const here = [];
          for (let k = 0; k < textures.length; k++) {
            if (!((near >> k) & 1)) continue;
            here.push(k);
            if (stony[k]) stones.push(k);
          }
          // A stone may ask about its middle, which lies further off.
          this.mixedBlock(kinds, light, o, W, li * BLOCK, lj * BLOCK, ox, oz, paint, pw, pl, pt, stones, stones.length ? all : here);
        }
        const inside = ci >= 0 && cj >= 0 && ci < a.w && cj < a.d;
        if (shores && inside && this.wetBlock(kinds, light, o, W, li, lj, ox, oz, shores)) mixed[bj * blocksX + bi] = 1;
        else if (one && !(inside && map.wet[cj * a.w + ci])) whole[bj * blocksX + bi] = first + 1;
      }
    }
    // No edge where one ground lies all around.
    for (let bj = 1; bj < blocksZ - 1; bj++) {
      for (let bi = 1; bi < blocksX - 1; bi++) {
        const k = bj * blocksX + bi;
        const own = whole[k];
        if (!own || !mixed[k]) continue;
        let same = true;
        for (let v = -blocksX; v <= blocksX; v += blocksX) if (whole[k + v - 1] !== own || whole[k + v] !== own || whole[k + v + 1] !== own) same = false;
        if (same) mixed[k] = 0;
      }
    }
    this.edges(kinds, light, W, H, mixed, blocksX, left + ox, top + oz, textures.map((t) => t.edge === "tufts"));

    const [tx, tz] = [(box.x0 - tile.x0) * PX, (box.z0 - tile.z0) * PX];
    if (wanted) {
      for (let bj = 1; bj < blocksZ - 1; bj++) for (let bi = 1; bi < blocksX - 1; bi++) {
        if (!wanted[(top / BLOCK + bj) * lw + left / BLOCK + bi]) continue;
        for (let y = bj * BLOCK; y < (bj + 1) * BLOCK; y++) {
          const [from, to] = [y * W + bi * BLOCK, (tz + y - MARGIN) * tile.width + tx + (bi - 1) * BLOCK];
          for (let x = 0; x < BLOCK; x++) {
            tile.kinds[to + x] = kinds[from + x];
            const v = Math.round(light[from + x] * FINE) + LOWEST;
            tile.light[to + x] = v < 0 ? 0 : v > 255 ? 255 : v;
          }
        }
      }
      return;
    }
    for (let y = MARGIN; y < H - MARGIN; y++) {
      const from = y * W + MARGIN;
      const to = (tz + y - MARGIN) * tile.width + tx;
      const wide = W - 2 * MARGIN;
      tile.kinds.set(kinds.subarray(from, from + wide), to);
      for (let x = 0; x < wide; x++) {
        const v = Math.round(light[from + x] * FINE) + LOWEST;
        tile.light[to + x] = v < 0 ? 0 : v > 255 ? 255 : v;
      }
    }
  }

  /** Works out the shade of some cells and lays it over them. */
  shade(tile, box) {
    const { w, d, values } = shadeField(this.map, this.kit, box);
    const wide = (tile.x1 - tile.x0) * SUB + 1;
    for (let j = 0; j < d; j++) tile.shade.set(values.subarray(j * w, (j + 1) * w), ((box.z0 - tile.z0) * SUB + j) * wide + (box.x0 - tile.x0) * SUB);
    this.color(tile, box);
  }

  /** Lays the shade that is known over some cells, which gives the pixels their colours. */
  color(tile, box) {
    const { map, textures } = this;
    const { data, width, kinds, light, shade: s } = tile;
    const [tx, tz] = [(box.x0 - tile.x0) * PX, (box.z0 - tile.z0) * PX];
    const first = Int32Array.from(textures, (t) => t.first);
    const last = Int32Array.from(textures, (t) => t.first + t.colors.length - 1);
    const wide = (tile.x1 - tile.x0) * SUB + 1;
    for (let j = 0; j < (box.z1 - box.z0) * SUB; j++) {
      for (let i = 0; i < (box.x1 - box.x0) * SUB; i++) {
        const at0 = ((box.z0 - tile.z0) * SUB + j) * wide + (box.x0 - tile.x0) * SUB + i;
        const [nw, ne, sw, se] = [s[at0], s[at0 + 1], s[at0 + wide], s[at0 + wide + 1]];
        const slope = 6 / BLOCK;
        for (let y = 0; y < BLOCK; y++) {
          let o = (tz + j * BLOCK + y) * width + tx + i * BLOCK;
          const fz = (y + 0.5) / BLOCK;
          const west = nw + (sw - nw) * fz;
          const step = (ne + (se - ne) * fz - west) * slope;
          let dark = west * 6 + step * 0.5 - 0.5 + LOWEST / FINE;
          for (const end = o + BLOCK; o < end; o++, dark += step) {
            const kind = kinds[o];
            const lowest = first[kind];
            const color = lowest + Math.floor(light[o] / FINE - dark);
            data[o] = color < lowest ? lowest : color > last[kind] ? last[kind] : color;
          }
        }
      }
    }
    const surface = surfaceOf(map);
    if (!surface.plain) this.pave(surface, tile, box, s, wide, first, last);
  }

  /** Lays the paving of raised paths over the finished picture. Its edge is as sharp as the path's own. */
  pave(surface, tile, box, s, wide, first, last) {
    const { textures } = this;
    for (let z = box.z0; z < box.z1; z++) {
      for (let x = box.x0; x < box.x1; x++) {
        const i = surface.index(x, z);
        const cut = surface.cuts.get(i);
        const own = surface.owner[i];
        if (!own && !cut) continue;
        const numberOf = (r) => (r ? this.number.get(r.style.paving) ?? 0 : -1);
        const one = numberOf(cut ? cut.halves[0].region : surface.regions[own - 1]);
        const two = cut ? numberOf(cut.halves[1].region) : one;
        for (let py = 0; py < PX; py++) {
          const o = ((z - tile.z0) * PX + py) * tile.width + (x - tile.x0) * PX;
          const row = ((z - tile.z0) * SUB + (py >> 3)) * wide + (x - tile.x0) * SUB;
          const fz = ((py & 7) + 0.5) / BLOCK;
          for (let px = 0; px < PX; px++) {
            const kind = !cut || (cut.down ? px >= py : px + py < PX) ? one : two;
            if (kind < 0) continue;
            const at = row + (px >> 3);
            const fx = ((px & 7) + 0.5) / BLOCK;
            const north = s[at] + (s[at + 1] - s[at]) * fx;
            const dark = north + (s[at + wide] + (s[at + wide + 1] - s[at + wide]) * fx - north) * fz;
            const color = first[kind] + Math.round(this.lightAt(textures[kind], x * PX + px, z * PX + py) - dark * 6);
            tile.data[o + px] = color < first[kind] ? first[kind] : color > last[kind] ? last[kind] : color;
          }
        }
      }
    }
  }

  /** How light a ground's texture is at a world pixel, in steps of its ramp. */
  lightAt(texture, wx, wz) {
    const { width, height, value, stone, edge } = texture;
    if (stone) {
      // Every stone is a little lighter or darker than it was drawn, so no pattern shows.
      const t = modulo(wz, height) * width + modulo(wx, width);
      const tone = hash(wx + texture.awayX[t], wz + texture.awayZ[t], this.seed) & 7;
      return value[t] + (tone === 0 ? -1 : tone === 7 ? 1 : 0);
    }
    let [tx, tz] = [wx, wz];
    if (edge !== "straight") {
      // Shifted from patch to patch, for the same reason.
      const zone = this.zone[(((wz >> 2) & MASK) * NOISE) | ((wx >> 2) & MASK)];
      tx += (zone & 1) * 47 + (zone & 2) * 38;
      tz += (zone & 1) * 85 + (zone & 2) * 21;
    }
    return value[modulo(tz, height) * width + modulo(tx, width)] + this.tone[(((wz >> 1) & MASK) * NOISE) | ((wx >> 1) & MASK)];
  }

  /** A block that has one ground, also all around it. `o` is where it starts in `kinds` and `light`. */
  plainBlock(kinds, light, o, W, wx0, wz0, kind) {
    const texture = this.textures[kind];
    for (let y = 0; y < BLOCK; y++) kinds.fill(kind, o + y * W, o + y * W + BLOCK);
    const { width, height, value, stone, edge } = texture;
    const [mx, mz] = [width - 1, height - 1];
    if (stone || edge === "straight" || width & mx || height & mz) {
      for (let y = 0; y < BLOCK; y++) for (let x = 0; x < BLOCK; x++) light[o + y * W + x] = this.lightAt(texture, wx0 + x, wz0 + y);
      return;
    }
    // The same as `lightAt`, but quick: most of a map is this.
    const { zone, tone } = this;
    for (let y = 0; y < BLOCK; y++) {
      const wz = wz0 + y;
      const zoneRow = ((wz >> 2) & MASK) * NOISE;
      const toneRow = ((wz >> 1) & MASK) * NOISE;
      let i = o + y * W;
      for (let wx = wx0; wx < wx0 + BLOCK; wx += 4) {
        const z = zone[zoneRow | ((wx >> 2) & MASK)];
        const tx = wx + (z & 1) * 47 + (z & 2) * 38;
        const row = ((wz + (z & 1) * 85 + (z & 2) * 21) & mz) * width;
        const t0 = tone[toneRow | ((wx >> 1) & MASK)];
        const t1 = tone[toneRow | (((wx >> 1) + 1) & MASK)];
        light[i++] = value[row | (tx & mx)] + t0;
        light[i++] = value[row | ((tx + 1) & mx)] + t0;
        light[i++] = value[row | ((tx + 2) & mx)] + t1;
        light[i++] = value[row | ((tx + 3) & mx)] + t1;
      }
    }
  }

  /** A block near an edge between grounds. `here`: those that can lie in it. */
  mixedBlock(kinds, light, o, W, px0, pz0, ox, oz, paint, pw, pl, pt, stones, here) {
    const { textures, warpX, warpZ, straight, sums } = this;
    let share = 0;
    /** The ground at a pixel, through the wandering noise; `share` says how sure that is, 0.3..1. */
    const winner = (px, pz) => {
      const raw = paint[((pz >> 3) - pt) * pw + (px >> 3) - pl];
      if (straight[raw]) {
        share = 1;
        return raw;
      }
      const n = (((pz + oz) & MASK) * NOISE) | ((px + ox) & MASK);
      const u = (px + 0.5 + warpX[n]) / BLOCK - pl;
      const v = (pz + 0.5 + warpZ[n]) / BLOCK - pt;
      const iu = Math.floor(u);
      const iv = Math.floor(v);
      const fu = u - iu - 0.5;
      const fv = v - iv - 0.5;
      const middle = iv * pw + iu;
      const only = paint[middle];
      if (paint[middle - pw - 1] === only && paint[middle - pw] === only && paint[middle - pw + 1] === only && paint[middle - 1] === only && paint[middle + 1] === only
        && paint[middle + pw - 1] === only && paint[middle + pw] === only && paint[middle + pw + 1] === only && !straight[only]) {
        for (const k of here) sums[k] = 0;
        sums[only] = 1;
        share = 1;
        return only;
      }
      const [w0, w1, w2] = [0.5 * (0.5 - fu) ** 2, 0.75 - fu * fu, 0.5 * (0.5 + fu) ** 2];
      for (const k of here) sums[k] = 0;
      for (let j = -1; j <= 1; j++) {
        const wv = j < 0 ? 0.5 * (0.5 - fv) ** 2 : j > 0 ? 0.5 * (0.5 + fv) ** 2 : 0.75 - fv * fv;
        const row = middle + j * pw;
        sums[paint[row - 1]] += wv * w0;
        sums[paint[row]] += wv * w1;
        sums[paint[row + 1]] += wv * w2;
      }
      let best = -1;
      let total = 0;
      for (const k of here) {
        if (straight[k] || sums[k] === 0) continue;
        total += sums[k];
        if (best < 0 || sums[k] > sums[best]) best = k;
      }
      if (best < 0) return raw;
      share = sums[best] / total;
      return best;
    };
    // Every pixel of a stone asks about the same middle: what is known of it, by its place around the block. An own number says it's of this block.
    const { asked } = this;
    if (stones.length) this.block = (this.block + 1) & 0x3fffffff;
    const mark = this.block * 2;
    for (let y = 0; y < BLOCK; y++) {
      const pz = pz0 + y;
      for (let x = 0; x < BLOCK; x++) {
        const px = px0 + x;
        let kind = -1;
        let lift = 0;
        for (const s of stones) {
          // A stone lies where the ground under its middle is painted with it.
          const { width, height, awayX, awayZ } = textures[s];
          const t = modulo(pz + oz, height) * width + modulo(px + ox, width);
          const [mx, mz] = [px + awayX[t], pz + awayZ[t]];
          const at = (s * ASKED + mz - pz0 + 28) * ASKED + mx - px0 + 28;
          if (asked[at] >> 1 !== this.block) asked[at] = mark | (winner(mx, mz) === s ? 1 : 0);
          if (asked[at] & 1) kind = s;
        }
        if (kind < 0) {
          kind = winner(px, pz);
          const { edge } = textures[kind];
          let stone = 0;
          for (const s of stones) stone += sums[s];
          if (edge === "stones" || (stone > 0.06 && edge === "tufts")) {
            kind = this.bed; // bare earth between the last stones
            lift = -0.9;
          } else if (edge === "soft") lift = -1.7 * (1 - share); // a worn, darker rim
        }
        const i = o + y * W + x;
        kinds[i] = kind;
        light[i] = this.lightAt(textures[kind], px + ox, pz + oz) + lift;
      }
    }
  }

  /**
   * How near the water is, around some cells: 1 in it, 0 from about a cell away, four samples per cell; and for each cell the level of
   * the water whose shore it may be part of. Those are its own cells, and dry ones that go on from them without a step.
   * `fieldOf` counts only water about as high as that.
   * @returns {null | {field: Float32Array, fieldOf: (level: number) => Float32Array, w: number, i0: number, j0: number, levelOf: (cx: number, cz: number) => number | null}}
   */
  shores(box) {
    const { map } = this;
    if (!map.terrain || !map.water.length) return null;
    const a = this.area;
    const [cx0, cz0, cx1, cz1] = [box.x0 - a.x0 - 2, box.z0 - a.z0 - 2, box.x1 - a.x0 + 2, box.z1 - a.z0 + 2];
    const wetAt = (x, z) => (x < 0 || z < 0 || x >= a.w || z >= a.d ? 0 : map.wet[z * a.w + x]);
    let [lowest, highest] = [Infinity, -Infinity];
    for (let z = cz0; z < cz1; z++) {
      for (let x = cx0; x < cx1; x++) {
        const wet = wetAt(x, z);
        if (!wet) continue;
        lowest = Math.min(lowest, map.water[wet - 1].level);
        highest = Math.max(highest, map.water[wet - 1].level);
      }
    }
    if (lowest === Infinity) return null;

    const h = surfaceOf(map).ground;
    const [w, d] = [(cx1 - cx0) * SUB, (cz1 - cz0) * SUB];
    const nearness = (counts) => {
      const water = new Float32Array(w * d);
      for (let z = cz0; z < cz1; z++) {
        for (let x = cx0; x < cx1; x++) {
          // Water that leaves the map goes on behind its edge.
          const c = Math.min(a.d - 1, Math.max(0, z)) * a.w + Math.min(a.w - 1, Math.max(0, x));
          if (!map.wet[c]) continue;
          const { level } = map.water[map.wet[c] - 1];
          if (!counts(level)) continue;
          for (let j = 0; j < SUB; j++) {
            const fz = (j + 0.5) / SUB;
            const [west, east] = [h[c * 4] + (h[c * 4 + 2] - h[c * 4]) * fz, h[c * 4 + 1] + (h[c * 4 + 3] - h[c * 4 + 1]) * fz];
            for (let i = 0; i < SUB; i++) {
              const over = west + ((east - west) * (i + 0.5)) / SUB - level;
              water[((z - cz0) * SUB + j) * w + (x - cx0) * SUB + i] = Math.min(1, Math.max(0, 0.5 - over * 5));
            }
          }
        }
      }
      const [half, field, rows] = [(SOFT.length - 1) / 2, new Float32Array(w * d), new Float32Array(w * d)];
      for (let j = 0; j < d; j++) {
        for (let i = half; i < w - half; i++) {
          let sum = 0;
          for (let k = -half; k <= half; k++) sum += water[j * w + i + k] * SOFT[k + half];
          rows[j * w + i] = sum;
        }
      }
      for (let j = half; j < d - half; j++) {
        for (let i = half; i < w - half; i++) {
          let sum = 0;
          for (let k = -half; k <= half; k++) sum += rows[(j + k) * w + i] * SOFT[k + half];
          field[j * w + i] = sum;
        }
      }
      return field;
    };
    const field = nearness(() => true);
    const fields = new Map();
    const fieldOf = (level) => {
      if (highest - lowest <= OTHER) return field;
      if (!fields.has(level)) fields.set(level, nearness((other) => Math.abs(other - level) <= OTHER));
      return fields.get(level);
    };

    const known = new Map();
    const levelOf = (cx, cz) => {
      const c = cz * a.w + cx;
      if (map.wet[c]) return map.water[map.wet[c] - 1].level;
      if (known.has(c)) return known.get(c);
      let level = null;
      for (let dz = -1; dz <= 1; dz++) {
        for (let dx = -1; dx <= 1; dx++) {
          const wet = wetAt(cx + dx, cz + dz);
          if (!wet || level !== null) continue;
          const n = (c + dz * a.w + dx) * 4;
          for (let k = 0; k < 4; k++) {
            const [kx, kz] = [(k & 1) - dx, (k >> 1) - dz];
            if (kx >= 0 && kx <= 1 && kz >= 0 && kz <= 1 && Math.abs(h[c * 4 + k] - h[n + kz * 2 + kx]) < 0.05) level = map.water[wet - 1].level;
          }
        }
      }
      known.set(c, level);
      return level;
    };
    return { field, fieldOf, w, i0: cx0 * SUB, j0: cz0 * SUB, levelOf };
  }

  /** Shores: along the waterline grass gives way to sand, and what is wet is darker. Returns whether grounds changed. */
  wetBlock(kinds, light, o, W, li, lj, ox, oz, { field: all, fieldOf, w, i0, j0, levelOf }) {
    const at = (lj - j0) * w + li - i0;
    if (all[at] + all[at - 1] + all[at + 1] + all[at - w] + all[at + w] < 0.02) return false;
    const [cx, cz] = [li >> 2, lj >> 2];
    const level = levelOf(cx, cz);
    if (level === null) return false;
    const field = fieldOf(level);
    const { textures, warpX } = this;
    const h = surfaceOf(this.map).ground;
    const cell = cz * this.area.w + cx;
    const [c, wet] = [cell * 4, this.map.wet[cell] > 0];
    const [px0, pz0] = [li * BLOCK, lj * BLOCK];
    let changed = false;
    for (let y = 0; y < BLOCK; y++) {
      const fz = (((pz0 + y) & 31) + 0.5) / PX;
      const [west, east] = [h[c] + (h[c + 2] - h[c]) * fz, h[c + 1] + (h[c + 3] - h[c + 1]) * fz];
      // The samples lie in the middles of the blocks.
      const [row, ty] = y < BLOCK / 2 ? [at - w, (y + 0.5) / BLOCK + 0.5] : [at, (y + 0.5) / BLOCK - 0.5];
      for (let x = 0; x < BLOCK; x++) {
        const over = west + ((east - west) * (((px0 + x) & 31) + 0.5)) / PX - level;
        const [wx, wz] = [px0 + x + ox, pz0 + y + oz];
        if (!wet || over >= 0) {
          if (over > BANK || over < BELOW) continue;
          const [q, tx] = x < BLOCK / 2 ? [row - 1, (x + 0.5) / BLOCK + 0.5] : [row, (x + 0.5) / BLOCK - 0.5];
          const north = field[q] + (field[q + 1] - field[q]) * tx;
          const near = north + (field[q + w] + (field[q + w + 1] - field[q + w]) * tx - north) * ty;
          if (near < SHORE + warpX[((wz & MASK) * NOISE) | (wx & MASK)] * SHORE_WANDER) continue;
        }
        const i = o + y * W + x;
        const { edge } = textures[kinds[i]];
        if (edge === "tufts") {
          kinds[i] = this.shore;
          light[i] = this.lightAt(textures[this.shore], wx, wz);
          changed = true;
        }
        const damp = 0.07 - over - warpX[((wz & MASK) * NOISE) | (wx & MASK)] * 0.008;
        if (damp > 0 && edge !== "stones") light[i] -= Math.min(1.1, damp * 14);
      }
    }
    return changed;
  }

  /** Grass leans over what it meets: a lip of blades below it, a dark line under that, tufts and single blades. */
  edges(kinds, light, W, H, mixed, blocksX, wx, wz, grassy) {
    const before = kinds.slice();
    const was = light.slice();
    const blocksZ = H / BLOCK;
    const surface = surfaceOf(this.map);
    const { ground: h } = surface;
    const { wet } = this.map;
    /**
     * Whether the ground makes a step beside a shore, between the cell of row `y` and the one to its north: grass doesn't reach over that.
     * (Only there: the grounds of dry cells don't depend on heights, so that these can change without painting them again.)
     */
    const stepAt = (x, y, own) => {
      const [cx, cz] = [Math.floor((wx + x) / PX), Math.floor((wz + y) / PX)];
      const [n, s] = [surface.index(cx, cz - 1), surface.index(cx, cz)];
      return n >= 0 && s >= 0 && wet[own < 0 ? n : s] && Math.abs(h[n * 4 + 2] + h[n * 4 + 3] - h[s * 4] - h[s * 4 + 1]) > 0.5;
    };
    for (let bj = 0; bj < blocksZ; bj++) {
      for (let bi = 0; bi < blocksX; bi++) {
        if (!mixed[bj * blocksX + bi]) continue;
        for (let y = bj * BLOCK; y < (bj + 1) * BLOCK; y++) {
          for (let x = bi * BLOCK; x < (bi + 1) * BLOCK; x++) {
            const i = y * W + x;
            if (!grassy[before[i]]) {
              const row = (wz + y) & (PX - 1);
              if ((row < 3 && stepAt(x, y, 0)) || (row > PX - 3 && stepAt(x, y + 2, -1))) continue;
              if (y >= 2 && grassy[before[i - 2 * W]]) {
                if (hash(wx + x, wz + y, 5) % 100 < 55) {
                  kinds[i] = before[i - 2 * W];
                  light[i] += was[i - 2 * W] - 0.4 - was[i];
                } else light[i] -= 0.9;
              } else if (y >= 3 && x >= 1 && (grassy[before[i - 3 * W]] || grassy[before[i - 2 * W - 1]])) light[i] -= 0.9;
              else if (y + 2 < H) {
                // Blades that stand up in front of a path.
                const g = grassy[before[i + W]] ? 1 : grassy[before[i + 2 * W]] ? 2 : 0;
                const tall = g ? hash(wx + x, 7, wz + y + g) % 100 : 0; // by its foot, so both its pixels agree
                if ((g === 1 && tall < 45) || (g === 2 && tall < 16)) {
                  kinds[i] = before[i + g * W];
                  light[i] += was[i + g * W] + 0.7 - was[i];
                }
              }
            } else if (y + 2 < H && !grassy[before[i + 2 * W]]) {
              const pick = hash(wx + x, wz + y, 9);
              if (pick % 1000 >= 90) continue;
              const tuft = TUFTS[(pick >>> 12) % TUFTS.length];
              tuft.forEach((line, j) => {
                for (let k = 0; k < line.length; k++) {
                  const [sx, sy] = [x - 2 + k, y - 3 + j];
                  if (line[k] !== "." && sx >= 0 && sy >= 0 && sx < W && sy < H) light[sy * W + sx] += MARKS[line[k]];
                }
              });
            }
          }
        }
      }
    }
  }
}

/** For every quarter cell of a part, which grounds `lay` sees around it, a bit for each: stones from a little further off. */
function groundsAround(paint, wide, deep, stony) {
  const [rowNear, rowFar, out] = [new Uint32Array(paint.length), new Uint32Array(paint.length), new Uint32Array(paint.length)];
  for (let j = 0; j < deep; j++) {
    for (let k = j * wide + 4, end = (j + 1) * wide - 4; k < end; k++) {
      let bits = 0;
      for (let u = -3; u <= 3; u++) bits |= 1 << paint[k + u];
      rowNear[k] = bits;
      rowFar[k] = bits | (1 << paint[k - 4]) | (1 << paint[k + 4]);
    }
  }
  for (let j = 4; j < deep - 4; j++) {
    for (let k = j * wide + 4, end = (j + 1) * wide - 4; k < end; k++) {
      let near = 0;
      let far = rowFar[k - 4 * wide] | rowFar[k + 4 * wide];
      for (let at = k - 3 * wide, last = k + 3 * wide; at <= last; at += wide) {
        near |= rowNear[at];
        far |= rowFar[at];
      }
      out[k] = far & stony ? far : near;
    }
  }
  return out;
}

const modulo = (v, n) => {
  const m = v % n;
  return m < 0 ? m + n : m;
};

// ---------------------------------------------------------------- the textures

const prepared = new WeakMap();

/**
 * A texture as steps on its own ramp of colours. `value` has fractions too: how close a pixel is to the next step,
 * judged by what is around it. Moving everything by half a step then grows the light (or dark) blotches from their
 * edges, as if the texture had been drawn a little lighter.
 */
function prepare(ground, picture) {
  if (prepared.has(picture)) return { ...prepared.get(picture), edge: ground.edge };
  const { width, height, data } = picture;
  const pixels = new Uint32Array(data.buffer, data.byteOffset, width * height);
  const count = new Map();
  for (const p of pixels) count.set(p, (count.get(p) ?? 0) + 1);
  const rgba = (p) => [p & 255, (p >>> 8) & 255, (p >>> 16) & 255, 255];
  const bright = (p) => 0.3 * (p & 255) + 0.59 * ((p >>> 8) & 255) + 0.11 * ((p >>> 16) & 255);
  // The commonest colours; a texture that isn't drawn with a ramp keeps its 20 commonest.
  const ramp = [...count].sort((a, b) => b[1] - a[1]).slice(0, 20).map(([p]) => p).sort((a, b) => bright(a) - bright(b));
  const place = new Map(ramp.map((p, i) => [p, i]));
  const step = Uint8Array.from(pixels, (p) => place.get(p) ?? ramp.reduce((best, q, i) => (Math.abs(bright(q) - bright(p)) < Math.abs(bright(ramp[best]) - bright(p)) ? i : best), 0));

  // Around each pixel, how light it is: near ones count more. On plain stretches a little clumpy noise decides.
  const around = new Float32Array(step.length);
  const clumps = layeredTile(256, 6, randomFrom(4), 2);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let sum = 0;
      for (let j = -2; j <= 2; j++) for (let i = -2; i <= 2; i++) sum += step[modulo(y + j, height) * width + modulo(x + i, width)] / (1 + i * i + j * j);
      around[y * width + x] = sum + clumps[(y & 255) * 256 + (x & 255)] * 0.8;
    }
  }
  const value = new Float32Array(step.length);
  for (let s = 0; s < ramp.length; s++) {
    const all = [];
    for (let i = 0; i < step.length; i++) if (step[i] === s) all.push(i);
    all.sort((a, b) => around[a] - around[b]);
    all.forEach((i, rank) => (value[i] = s - 0.5 + (rank + 0.5) / all.length));
  }
  const out = { width, height, value, colors: ramp.map(rgba), ...(ground.edge === "stones" ? stones(step, width, height) : {}) };
  prepared.set(picture, out);
  return { ...out, edge: ground.edge };
}

/** Finds the stones in a texture of stones. For every pixel: how far away the middle of its stone is. */
function stones(step, width, height) {
  const n = width * height;
  const owner = new Int32Array(n).fill(-1);
  const awayX = new Int8Array(n);
  const awayZ = new Int8Array(n);
  const next = [[1, 0], [-1, 0], [0, 1], [0, -1]];
  // Patches of light pixels are the stones; the joints between them then go to the nearest one.
  const middles = [];
  const queue = [];
  for (let start = 0; start < n; start++) {
    if (owner[start] >= 0 || step[start] < 2) continue;
    const id = middles.length;
    const members = [[start, start % width, Math.floor(start / width)]];
    owner[start] = id;
    let [sx, sy] = [0, 0];
    for (let q = 0; q < members.length; q++) {
      const [, x, y] = members[q];
      sx += x;
      sy += y;
      for (const [i, j] of next) {
        const to = modulo(y + j, height) * width + modulo(x + i, width);
        if (owner[to] >= 0 || step[to] < 2) continue;
        owner[to] = id;
        members.push([to, x + i, y + j]);
      }
    }
    if (members.length < 12) {
      for (const [i] of members) owner[i] = -2; // a speck, not a stone
      continue;
    }
    middles.push([sx / members.length, sy / members.length]);
    for (const m of members) queue.push([...m, id]);
  }
  for (let i = 0; i < n; i++) if (owner[i] === -2) owner[i] = -1;
  for (let q = 0; q < queue.length; q++) {
    const [at, x, y, id] = queue[q];
    awayX[at] = Math.max(-24, Math.min(24, Math.round(middles[id][0] - x)));
    awayZ[at] = Math.max(-24, Math.min(24, Math.round(middles[id][1] - y)));
    for (const [i, j] of next) {
      const to = modulo(y + j, height) * width + modulo(x + i, width);
      if (owner[to] >= 0) continue;
      owner[to] = id;
      queue.push([to, x + i, y + j, id]);
    }
  }
  return { stone: true, awayX, awayZ, count: middles.length };
}

// ---------------------------------------------------------------- the file

let table = null;
function crc(bytes) {
  table ??= Uint32Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c;
  });
  let c = 0xffffffff;
  for (const b of bytes) c = table[(c ^ b) & 255] ^ (c >>> 8);
  return ~c >>> 0;
}

async function through(bytes, stream) {
  return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer());
}

/** Writes a picture of palette numbers as PNG. @param {Uint8Array} palette RGBA per number; opaque */
export async function palettePng(width, height, data, palette) {
  const chunk = (kind, body) => {
    const out = new Uint8Array(12 + body.length);
    const view = new DataView(out.buffer);
    view.setUint32(0, body.length);
    for (let i = 0; i < 4; i++) out[4 + i] = kind.charCodeAt(i);
    out.set(body, 8);
    view.setUint32(8 + body.length, crc(out.subarray(4, 8 + body.length)));
    return out;
  };
  const head = new Uint8Array(13);
  const view = new DataView(head.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  head.set([8, 3, 0, 0, 0], 8);
  const colors = new Uint8Array((palette.length / 4) * 3);
  for (let i = 0; i < palette.length / 4; i++) colors.set(palette.subarray(i * 4, i * 4 + 3), i * 3);
  // Rows start with their filter: none, which packs palette numbers best.
  const rows = new Uint8Array((width + 1) * height);
  for (let y = 0; y < height; y++) rows.set(data.subarray(y * width, (y + 1) * width), y * (width + 1) + 1);
  const parts = [
    new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", head), chunk("PLTE", colors),
    chunk("IDAT", await through(rows, new CompressionStream("deflate"))), chunk("IEND", new Uint8Array(0)),
  ];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}
