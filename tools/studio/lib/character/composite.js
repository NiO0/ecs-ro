/** Puts the layers of a character together into one picture of a frame. */

import { rampMap } from "./colour.js";
import { cropCel, lay } from "./cel.js";
import { isDrawn, stackOf } from "./model.js";

const mapOf = ({ from, to }) => rampMap(from, to);

/** The layers of a costume, back to front, with the colour maps of a recoloured one. */
export const wornBy = (model, costumeId) => stackOf(model, costumeId, mapOf);

/**
 * @callback CelOf @param {string} layerId @param {string} key @returns {import("./cel.js").Cel | null}
 */

/** Lays one worn layer over a picture. */
export function layWorn(out, w, h, worn, celOf, key) {
  const cel = celOf(worn.layer.id, key);
  if (!cel) return;
  const masks = worn.masks.map((id) => celOf(id, key)).filter(Boolean);
  if (!masks.length && !worn.map) return lay(out, w, h, cel);
  const { map } = worn;
  for (let y = Math.max(0, -cel.y); y < cel.h && cel.y + y < h; y++) {
    for (let x = Math.max(0, -cel.x); x < cel.w && cel.x + x < w; x++) {
      const p = cel.px[y * cel.w + x];
      if (!p) continue;
      const [cx, cy] = [cel.x + x, cel.y + y];
      if (masks.some((m) => cx >= m.x && cy >= m.y && cx < m.x + m.w && cy < m.y + m.h && m.px[(cy - m.y) * m.w + cx - m.x])) continue;
      out[cy * w + cx] = map?.get(p) ?? p;
    }
  }
}

/**
 * A frame as the game would show it, before anything is hung on it.
 * @param {object} model @param {CelOf} celOf @param {import("./model.js").Worn[]} stack from {@link wornBy}
 * @param {{headless?: boolean, weapon?: boolean, out?: Uint32Array}} [o] @returns {Uint32Array}
 */
export function flat(model, celOf, stack, key, { out, ...o } = {}) {
  const { width: w, height: h } = model.canvas;
  out ??= new Uint32Array(w * h);
  for (const worn of stack) if (isDrawn(worn, o)) layWorn(out, w, h, worn, celOf, key);
  return out;
}

/** The same, cropped. */
export const flatCel = (model, celOf, stack, key, o) => cropCel(flat(model, celOf, stack, key, o), model.canvas.width, model.canvas.height);
