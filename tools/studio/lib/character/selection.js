/**
 * Selections: which pixels of the canvas are chosen, as a `Uint8Array` of 0 and 1. No selection at all is `null`, which allows
 * everything; one with nothing in it becomes `null` too ({@link tidy}).
 */

import { line } from "./pixels.js";

/** @param {[number, number][]} points @returns {Uint8Array} */
export function fromPoints(points, w, h) {
  const mask = new Uint8Array(w * h);
  for (const [x, y] of points) if (x >= 0 && y >= 0 && x < w && y < h) mask[y * w + x] = 1;
  return mask;
}

/** Everything inside a line drawn by hand, and the line itself. @param {[number, number][]} path pixels @returns {Uint8Array} */
export function lasso(path, w, h) {
  // A quick hand leaves gaps between the points.
  const mask = fromPoints(path.flatMap((p, i) => line(...p, ...path[(i + 1) % path.length])), w, h);
  for (let y = 0; y < h; y++) {
    const crossings = [];
    path.forEach(([x0, y0], i) => {
      const [x1, y1] = path[(i + 1) % path.length];
      if (y0 <= y !== y1 <= y) crossings.push(x0 + ((y - y0) / (y1 - y0)) * (x1 - x0));
    });
    crossings.sort((a, b) => a - b);
    for (let i = 0; i + 1 < crossings.length; i += 2) {
      for (let x = Math.max(0, Math.ceil(crossings[i])); x <= Math.min(w - 1, Math.floor(crossings[i + 1])); x++) mask[y * w + x] = 1;
    }
  }
  return mask;
}

/** @param {Uint8Array | null} old @param {Uint8Array} added @param {"replace" | "add" | "subtract" | "intersect"} how @returns {Uint8Array | null} */
export function combined(old, added, how = "replace") {
  if (how === "replace" || (!old && how === "add")) return tidy(added);
  if (!old) return how === "subtract" ? tidy(added.map((v) => 1 - v)) : tidy(added);
  return tidy(old.map((v, i) => (how === "add" ? v | added[i] : how === "subtract" ? v & (1 - added[i]) : v & added[i])));
}

export const tidy = (mask) => (mask?.some(Boolean) ? mask : null);
export const inverted = (mask) => mask && tidy(mask.map((v) => 1 - v));

/** The smallest box around it. @returns {{x: number, y: number, w: number, h: number} | null} */
export function boundsOf(mask, w, h) {
  let [x0, y0, x1, y1] = [w, h, -1, -1];
  for (let y = 0, i = 0; y < h; y++) {
    for (let x = 0; x < w; x++, i++) {
      if (!mask[i]) continue;
      x0 = Math.min(x0, x);
      x1 = Math.max(x1, x);
      y0 = Math.min(y0, y);
      y1 = y;
    }
  }
  return x1 < 0 ? null : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}

/**
 * The edge of a selection as lines between pixels, `[x0, y0, x1, y1]`, to draw it with.
 * @returns {number[][]}
 */
export function edges(mask, w, h) {
  const out = [];
  const on = (x, y) => x >= 0 && y >= 0 && x < w && y < h && mask[y * w + x] === 1;
  for (let y = 0; y <= h; y++) {
    for (let x = 0; x < w; x++) {
      if (on(x, y) === on(x, y - 1)) continue;
      const from = x;
      const inside = on(x, y);
      while (x + 1 < w && on(x + 1, y) !== on(x + 1, y - 1) && on(x + 1, y) === inside) x++;
      out.push([from, y, x + 1, y]);
    }
  }
  for (let x = 0; x <= w; x++) {
    for (let y = 0; y < h; y++) {
      if (on(x, y) === on(x - 1, y)) continue;
      const from = y;
      const inside = on(x, y);
      while (y + 1 < h && on(x, y + 1) !== on(x - 1, y + 1) && on(x, y + 1) === inside) y++;
      out.push([x, from, x, y + 1]);
    }
  }
  return out;
}

/**
 * Lifts what's selected off a canvas.
 * @param {Uint32Array} px @param {Uint8Array | null} mask null: everything there is
 * @returns {{under: Uint32Array, piece: {x: number, y: number, w: number, h: number, px: Uint32Array, mask: Uint8Array}} | null} `under` is what's
 *   left; `piece` may have empty pixels
 */
export function lift(px, mask, w, h) {
  const chosen = mask ?? Uint8Array.from(px, (p) => (p ? 1 : 0));
  const box = boundsOf(chosen, w, h);
  if (!box) return null;
  const under = px.slice();
  const piece = { ...box, px: new Uint32Array(box.w * box.h), mask: new Uint8Array(box.w * box.h) };
  for (let y = 0; y < box.h; y++) {
    for (let x = 0; x < box.w; x++) {
      const i = (box.y + y) * w + box.x + x;
      if (!chosen[i]) continue;
      piece.px[y * box.w + x] = px[i];
      piece.mask[y * box.w + x] = 1;
      under[i] = 0;
    }
  }
  return { under, piece };
}

/** Puts a lifted piece down. @returns {{px: Uint32Array, mask: Uint8Array}} the picture, and the selection where it lies now */
export function drop(under, piece, w, h) {
  const px = under.slice();
  const mask = new Uint8Array(w * h);
  for (let y = 0; y < piece.h; y++) {
    for (let x = 0; x < piece.w; x++) {
      const [tx, ty] = [piece.x + x, piece.y + y];
      const i = y * piece.w + x;
      if (!piece.mask[i] || tx < 0 || ty < 0 || tx >= w || ty >= h) continue;
      if (piece.px[i]) px[ty * w + tx] = piece.px[i];
      mask[ty * w + tx] = 1;
    }
  }
  return { px, mask };
}
