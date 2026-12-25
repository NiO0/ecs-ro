/**
 * Cels: what one layer shows on one frame. A cel is a cropped picture, `{x, y, w, h, px}`, with its place on
 * the canvas; an empty one is `null`. Pixels are 32-bit numbers (see `colour.js`), 0 being nothing.
 *
 * Cels are never changed, only replaced. So undo is putting the old one back, a drawing that wasn't touched is the
 * same object, and a character of a hundred frames and thirty layers takes a few megabytes.
 *
 * The hand-painted pixels of a layer the rig drew are where its cel differs from the rig's own ({@link redrawn}).
 */

/** @typedef {{x: number, y: number, w: number, h: number, px: Uint32Array}} Cel */

/**
 * Crops a whole canvas of pixels to a cel.
 * @param {Uint32Array} px `w` x `h` of them @param {number} w @param {number} h @returns {Cel | null}
 */
export function cropCel(px, w, h) {
  let [x0, y0, x1, y1] = [w, h, -1, -1];
  for (let y = 0, i = 0; y < h; y++) {
    for (let x = 0; x < w; x++, i++) {
      if (!px[i]) continue;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      y1 = y;
    }
  }
  if (x1 < 0) return null;
  const [cw, ch] = [x1 - x0 + 1, y1 - y0 + 1];
  const out = new Uint32Array(cw * ch);
  for (let y = 0; y < ch; y++) out.set(px.subarray((y0 + y) * w + x0, (y0 + y) * w + x1 + 1), y * cw);
  return { x: x0, y: y0, w: cw, h: ch, px: out };
}

/** A cel on a whole canvas again; what's outside the canvas is lost. @param {Cel | null} cel @returns {Uint32Array} */
export function fullPixels(cel, w, h, out = new Uint32Array(w * h)) {
  if (cel) lay(out, w, h, cel);
  return out;
}

/** Lays a cel over a canvas of pixels. @param {number} [dx] @param {number} [dy] moved by this much */
export function lay(out, w, h, cel, dx = 0, dy = 0) {
  const [left, top] = [cel.x + dx, cel.y + dy];
  const from = Math.max(0, -left);
  const to = Math.min(cel.w, w - left);
  for (let y = Math.max(0, -top); y < cel.h && top + y < h; y++) {
    for (let x = from, i = y * cel.w + from, o = (top + y) * w + left + from; x < to; x++, i++, o++) {
      if (cel.px[i]) out[o] = cel.px[i];
    }
  }
}

/** The colour at a canvas point, 0 where there's nothing. */
export function pixelAt(cel, x, y) {
  if (!cel || x < cel.x || y < cel.y || x >= cel.x + cel.w || y >= cel.y + cel.h) return 0;
  return cel.px[(y - cel.y) * cel.w + x - cel.x];
}

export function sameCel(a, b) {
  if (a === b) return true;
  if (!a || !b || a.x !== b.x || a.y !== b.y || a.w !== b.w || a.h !== b.h) return false;
  for (let i = 0; i < a.px.length; i++) if (a.px[i] !== b.px[i]) return false;
  return true;
}

/** @returns {Cel | null} a cel in another place; its pixels are shared */
export const movedCel = (cel, dx, dy) => cel && (dx || dy ? { ...cel, x: cel.x + dx, y: cel.y + dy } : cel);

/** @returns {Cel | null} the mirror image on a canvas `w` wide */
export function mirroredCel(cel, w) {
  if (!cel) return null;
  const px = new Uint32Array(cel.px.length);
  for (let y = 0; y < cel.h; y++) for (let x = 0; x < cel.w; x++) px[y * cel.w + x] = cel.px[y * cel.w + cel.w - 1 - x];
  return { ...cel, x: w - cel.x - cel.w, px };
}

/** Changes the colour of every pixel. @param {(colour: number) => number} change @returns {Cel | null} the same cel if nothing changed */
export function mapCel(cel, change) {
  if (!cel) return null;
  let px = null;
  for (let i = 0; i < cel.px.length; i++) {
    if (!cel.px[i]) continue;
    const next = change(cel.px[i]);
    if (next === cel.px[i]) continue;
    px ??= cel.px.slice();
    px[i] = next;
  }
  if (!px) return cel;
  return px.every(Boolean) || px.some((p, i) => p && !cel.px[i]) ? { ...cel, px } : cropAgain({ ...cel, px });
}

/** Crops a cel that may have empty edges now. */
function cropAgain(cel) {
  const inner = cropCel(cel.px, cel.w, cel.h);
  return inner && { ...inner, x: inner.x + cel.x, y: inner.y + cel.y };
}

/**
 * The rig drew a frame again: what the layer shows then. Wherever a hand had changed the old drawing (painted or
 * rubbed out), the hand's pixel stays; everywhere else the new drawing shows. This is the promise that a redraw
 * never loses painted pixels, so nothing else may put rig drawings into a layer.
 * @param {Cel | null} drawn what the rig drew before @param {Cel | null} shown what the layer shows @param {Cel | null} next the rig's new drawing
 * @param {Map<number, number> | null} [map] colours the hand's pixels change, when the rig's changed too
 */
export function redrawn(drawn, shown, next, w, h, map = null) {
  if (drawn === shown || sameCel(drawn, shown)) return next;
  const [before, now, out] = [fullPixels(drawn, w, h), fullPixels(shown, w, h), fullPixels(next, w, h)];
  for (let i = 0; i < out.length; i++) if (before[i] !== now[i]) out[i] = map?.get(now[i]) ?? now[i];
  return cropCel(out, w, h);
}

/** How many pixels a hand changed. */
export function paintedPixels(drawn, shown, w, h) {
  if (drawn === shown) return 0;
  const [a, b] = [fullPixels(drawn, w, h), fullPixels(shown, w, h)];
  let count = 0;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) count++;
  return count;
}

/** Only what a hand painted (not what it rubbed out). @returns {Cel | null} */
export function paintedOnly(drawn, shown, w, h) {
  if (drawn === shown) return null;
  const [a, b] = [fullPixels(drawn, w, h), fullPixels(shown, w, h)];
  for (let i = 0; i < a.length; i++) if (a[i] === b[i]) b[i] = 0;
  return cropCel(b, w, h);
}

/** A short fingerprint of a layer's pictures, in a fixed order. @param {(Cel | null)[]} cels */
export function fingerprint(cels) {
  let [a, b] = [0x811c9dc5, 0x1000193];
  const add = (n) => {
    a = Math.imul(a ^ n, 0x01000193) >>> 0;
    b = (Math.imul(b ^ (n >>> 7), 0x5bd1e995) + a) >>> 0;
  };
  cels.forEach((cel, i) => {
    if (!cel) return;
    for (const n of [i, cel.x, cel.y, cel.w, cel.h]) add(n);
    for (let k = 0; k < cel.px.length; k++) add(cel.px[k]);
  });
  return a.toString(16).padStart(8, "0") + b.toString(16).padStart(8, "0");
}
