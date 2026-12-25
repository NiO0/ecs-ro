/**
 * Drawing on pixels. Everything works on a whole canvas of 32-bit pixels (`Uint32Array`, `w` x `h`) and on lists of points
 * `[x, y]`; nothing here knows about layers, frames or the page.
 *
 * A {@link Stroke} is what a drawing tool makes between pressing and letting go. It keeps the picture as it was, so a point can
 * be taken back (pixel-perfect lines, dragging out a shape) and every pixel is changed once, however often the pen passes.
 */

/** The points of a straight line, both ends included. */
export function line(x0, y0, x1, y1) {
  const points = [];
  const [dx, dy] = [Math.abs(x1 - x0), -Math.abs(y1 - y0)];
  const [sx, sy] = [x0 < x1 ? 1 : -1, y0 < y1 ? 1 : -1];
  for (let e = dx + dy; ; ) {
    points.push([x0, y0]);
    if (x0 === x1 && y0 === y1) return points;
    const e2 = 2 * e;
    if (e2 >= dy) (e += dy), (x0 += sx);
    if (e2 <= dx) (e += dx), (y0 += sy);
  }
}

/** A line near to that one in even steps, as pixel artists draw them: straight, diagonal, or in steps of 2, 3, ... pixels. */
export function evenLine(x0, y0, x1, y1) {
  const [dx, dy] = [x1 - x0, y1 - y0];
  const [long, short] = [Math.max(Math.abs(dx), Math.abs(dy)), Math.min(Math.abs(dx), Math.abs(dy))];
  let [step, count] = [long + 1, long + 1];
  if (short && long / short <= 6) {
    // Of the two steps that come near, the one that ends nearer to the point.
    let least = Infinity;
    for (const s of [Math.floor(long / short), Math.ceil(long / short)]) {
      const runs = Math.max(1, Math.round((long + 1) / s));
      const off = Math.hypot(runs * s - 1 - long, runs - 1 - short);
      if (off < least) [step, count, least] = [s, runs * s, off];
    }
  }
  const [sx, sy] = [Math.sign(dx), Math.sign(dy)];
  return Array.from({ length: count }, (_, i) => {
    const across = Math.floor(i / step);
    return Math.abs(dx) >= Math.abs(dy) ? [x0 + sx * i, y0 + sy * across] : [x0 + sx * across, y0 + sy * i];
  });
}

/** @param {boolean} filled */
export function rectangle(x0, y0, x1, y1, filled) {
  const [l, r] = [Math.min(x0, x1), Math.max(x0, x1)];
  const [t, b] = [Math.min(y0, y1), Math.max(y0, y1)];
  const points = [];
  for (let y = t; y <= b; y++) for (let x = l; x <= r; x++) if (filled || y === t || y === b || x === l || x === r) points.push([x, y]);
  return points;
}

/** An ellipse that fills the box between two corners; even and odd sizes both come out symmetric. */
export function ellipse(x0, y0, x1, y1, filled) {
  const [l, r] = [Math.min(x0, x1), Math.max(x0, x1)];
  const [t, b] = [Math.min(y0, y1), Math.max(y0, y1)];
  const [w, h] = [r - l + 1, b - t + 1];
  if (w < 3 || h < 3) return rectangle(l, t, r, b, true);
  const [cx, cy, rx, ry] = [(l + r) / 2, (t + b) / 2, w / 2, h / 2];
  const inside = (x, y) => ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 <= 1.0001;
  const points = [];
  for (let y = t; y <= b; y++) {
    for (let x = l; x <= r; x++) {
      if (!inside(x, y)) continue;
      // The rim is one pixel thin and joined at the corners.
      if (filled || !inside(x - 1, y) || !inside(x + 1, y) || !inside(x, y - 1) || !inside(x, y + 1)) points.push([x, y]);
    }
  }
  return points;
}

/** The pixels a brush covers around its point. @param {"round" | "square"} [shape] @returns {[number, number][]} */
export function brush(size, shape = "round") {
  const points = [];
  const from = -Math.floor((size - 1) / 2);
  const c = from + (size - 1) / 2;
  // How far from the middle, squared. By the sum alone, a brush of 3 would keep its corners and be a square.
  const reach = size === 3 ? 1 : size * size * 0.25 + (size < 5 ? 0 : 0.3);
  for (let y = from; y < from + size; y++) {
    for (let x = from; x < from + size; x++) if (shape === "square" || size < 3 || (x - c) ** 2 + (y - c) ** 2 <= reach) points.push([x, y]);
  }
  return points;
}

/**
 * The pixels of a colour that touch each other, from a point.
 * @param {Uint32Array} px @param {{all?: boolean, diagonal?: boolean, allowed?: Uint8Array | null}} [options] `all`: also those that
 *   don't touch; `allowed`: only where this isn't 0
 * @returns {[number, number][]}
 */
export function flood(px, w, h, x, y, { all = false, diagonal = false, allowed = null } = {}) {
  if (x < 0 || y < 0 || x >= w || y >= h) return [];
  const colour = px[y * w + x];
  const points = [];
  if (all) {
    for (let i = 0; i < px.length; i++) if (px[i] === colour && (!allowed || allowed[i])) points.push([i % w, Math.floor(i / w)]);
    return points;
  }
  const seen = new Uint8Array(w * h);
  const todo = [y * w + x];
  seen[todo[0]] = 1;
  while (todo.length) {
    const i = todo.pop();
    if (allowed && !allowed[i]) continue;
    const [px0, py0] = [i % w, Math.floor(i / w)];
    points.push([px0, py0]);
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        if ((!dx && !dy) || (!diagonal && dx && dy)) continue;
        const [nx, ny] = [px0 + dx, py0 + dy];
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
        const n = ny * w + nx;
        if (seen[n] || px[n] !== colour) continue;
        seen[n] = 1;
        todo.push(n);
      }
    }
  }
  return points;
}

/**
 * What a stroke does to a pixel: `(colour there, x, y) → new colour`.
 * @typedef {(before: number, x: number, y: number) => number} Ink
 */
export const INKS = {
  /** @returns {Ink} */
  paint: (colour) => () => colour,
  /** @returns {Ink} */
  erase: () => () => 0,
  /** Every second pixel, like a chess board; `other` goes on the pixels between, if given. @returns {Ink} */
  dither: (colour, other = null) => (before, x, y) => ((x + y) & 1 ? (other ?? before) : colour),
  /** Only pixels of one colour. @returns {Ink} */
  replace: (from, to) => (before) => (before === from ? to : before),
  /** One step along the ramps; colours that aren't in one stay. @param {Map<number, number>} steps @returns {Ink} */
  shade: (steps) => (before) => steps.get(before) ?? before,
};

export class Stroke {
  /**
   * @param {Uint32Array} before the canvas; it isn't changed
   * @param {object} o
   * @param {Ink} o.ink
   * @param {number} [o.size] @param {"round" | "square"} [o.shape]
   * @param {boolean} [o.perfect] takes out the corners of thin lines
   * @param {number | null} [o.mirror] also draws the mirror image; the line between two columns it's mirrored at
   * @param {Uint8Array | null} [o.allowed] only where this isn't 0 (a selection)
   */
  constructor(before, w, h, { ink, size = 1, shape = "round", perfect = false, mirror = null, allowed = null }) {
    Object.assign(this, { before, w, h, ink, mirror, allowed });
    this.px = before.slice();
    this.count = new Uint16Array(w * h);
    this.tip = brush(size, shape);
    this.perfect = perfect && size === 1;
    this.path = [];
  }

  /** @param {number} way 1 to draw, -1 to take back */
  dot(x, y, way = 1) {
    for (const [bx, by] of this.tip) {
      this.pixel(x + bx, y + by, way);
      if (this.mirror !== null) this.pixel(2 * this.mirror - 1 - x - bx, y + by, way);
    }
  }

  pixel(x, y, way) {
    if (x < 0 || y < 0 || x >= this.w || y >= this.h) return;
    const i = y * this.w + x;
    if (this.allowed && !this.allowed[i]) return;
    this.count[i] += way;
    this.px[i] = this.count[i] ? this.ink(this.before[i], x, y) : this.before[i];
  }

  /** Goes on to a point, freehand. */
  to(x, y) {
    const last = this.path.at(-1);
    if (last && last[0] === x && last[1] === y) return;
    const points = last ? line(last[0], last[1], x, y).slice(1) : [[x, y]];
    for (const p of points) {
      const [a, b] = [this.path.at(-2), this.path.at(-1)];
      // Three points round a corner: the middle one is what makes thin lines look jagged.
      if (this.perfect && a && (a[0] === b[0] || a[1] === b[1]) && (p[0] === b[0] || p[1] === b[1]) && a[0] !== p[0] && a[1] !== p[1]) {
        this.dot(b[0], b[1], -1);
        this.path.pop();
      }
      this.path.push(p);
      this.dot(p[0], p[1]);
    }
  }

  /** Draws these points in place of everything so far: a line or a shape that's being dragged out. */
  set(points) {
    this.px.set(this.before);
    this.count.fill(0);
    this.path = [];
    for (const [x, y] of points) this.dot(x, y);
  }
}

// ---- Turning pictures ---------------------------------------------------------------------------------

/** @typedef {{w: number, h: number, px: Uint32Array}} Picture */

/** @param {Picture} p @param {"x" | "y"} way "x" swaps left and right */
export function flipped({ w, h, px }, way) {
  const out = new Uint32Array(px.length);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) out[y * w + x] = way === "x" ? px[y * w + w - 1 - x] : px[(h - 1 - y) * w + x];
  return { w, h, px: out };
}

/** A quarter turn. @param {Picture} p @param {1 | -1} way 1 is clockwise */
export function turnedPicture({ w, h, px }, way) {
  const out = new Uint32Array(px.length);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) out[way > 0 ? x * h + h - 1 - y : (w - 1 - x) * h + y] = px[y * w + x];
  return { w: h, h: w, px: out };
}

/** Bigger or smaller, by the nearest pixel. @param {Picture} p */
export function scaled({ w, h, px }, nw, nh) {
  const out = new Uint32Array(nw * nh);
  for (let y = 0; y < nh; y++) for (let x = 0; x < nw; x++) out[y * nw + x] = px[Math.floor(((y + 0.5) * h) / nh) * w + Math.floor(((x + 0.5) * w) / nw)];
  return { w: nw, h: nh, px: out };
}

/** The empty pixels around a picture's shape, to draw an outline with. @returns {[number, number][]} */
export function outline(px, w, h, { diagonal = false } = {}) {
  const points = [];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (px[y * w + x]) continue;
      let near = false;
      for (let dy = -1; dy <= 1 && !near; dy++) {
        for (let dx = -1; dx <= 1 && !near; dx++) {
          if ((!diagonal && dx && dy) || x + dx < 0 || y + dy < 0 || x + dx >= w || y + dy >= h) continue;
          near = px[(y + dy) * w + x + dx] !== 0;
        }
      }
      if (near) points.push([x, y]);
    }
  }
  return points;
}
