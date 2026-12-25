/** Writes animations as pictures that move: GIF (shown everywhere, 255 colours, no half see-through pixels) and APNG (exact). */

import { chunk, encodePng } from "../png.js";
import { fromPixel } from "./colour.js";

/** @typedef {{width: number, height: number, frames: Uint32Array[], delays: number[]}} Movie `delays` in milliseconds; 0 in a pixel is see-through */

/** Cuts all frames to what's drawn on any of them, and makes them bigger by whole steps. @param {Movie} movie @returns {Movie} */
export function trimmed({ width, height, frames, delays }, { scale = 1, margin = 1 } = {}) {
  let [x0, y0, x1, y1] = [width, height, -1, -1];
  for (const px of frames) {
    for (let i = 0; i < px.length; i++) {
      if (!px[i]) continue;
      const [x, y] = [i % width, Math.floor(i / width)];
      [x0, y0, x1, y1] = [Math.min(x0, x), Math.min(y0, y), Math.max(x1, x), Math.max(y1, y)];
    }
  }
  if (x1 < 0) [x0, y0, x1, y1] = [0, 0, 0, 0];
  [x0, y0, x1, y1] = [Math.max(0, x0 - margin), Math.max(0, y0 - margin), Math.min(width - 1, x1 + margin), Math.min(height - 1, y1 + margin)];
  const [w, h] = [(x1 - x0 + 1) * scale, (y1 - y0 + 1) * scale];
  return {
    width: w,
    height: h,
    delays,
    frames: frames.map((px) => {
      const out = new Uint32Array(w * h);
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) out[y * w + x] = px[(y0 + Math.floor(y / scale)) * width + x0 + Math.floor(x / scale)];
      return out;
    }),
  };
}

/** @param {Movie} movie @returns {Uint8Array} */
export function encodeGif({ width, height, frames, delays }) {
  // One list of colours for all frames; the first place is for see-through.
  const index = new Map([[0, 0]]);
  for (const px of frames) for (const p of px) if (!index.has(p)) index.set(p, index.size);
  if (index.size > 256) mergeNear(index);
  const bits = Math.max(2, Math.ceil(Math.log2(Math.max(2, Math.max(...index.values()) + 1))));
  const out = [];
  const word = (n) => out.push(n & 255, (n >> 8) & 255);
  const text = (s) => out.push(...[...s].map((c) => c.charCodeAt(0)));
  text("GIF89a");
  word(width);
  word(height);
  out.push(0xf0 | (bits - 1), 0, 0);
  const table = new Uint8Array(3 * 2 ** bits);
  for (const [p, i] of index) if (p) table.set(fromPixel(p), i * 3);
  out.push(...table);
  out.push(0x21, 0xff, 11);
  text("NETSCAPE2.0");
  out.push(3, 1, 0, 0, 0);
  frames.forEach((px, f) => {
    // "2" clears the frame before the next is drawn; the first colour is see-through. Times are in hundredths of a second.
    out.push(0x21, 0xf9, 4, (2 << 2) | 1);
    word(Math.max(2, Math.round(delays[f] / 10)));
    out.push(0, 0, 0x2c, 0, 0, 0, 0);
    word(width);
    word(height);
    out.push(0, bits);
    const packed = lzw(Uint8Array.from(px, (p) => index.get(p)), bits);
    for (let i = 0; i < packed.length; i += 255) {
      const block = packed.subarray(i, i + 255);
      out.push(block.length, ...block);
    }
    out.push(0);
  });
  out.push(0x3b);
  return Uint8Array.from(out);
}

/** More colours than a GIF has: the rare ones share the place of the common one that's nearest. */
function mergeNear(index) {
  const all = [...index.keys()].filter(Boolean);
  const kept = all.slice(0, 255);
  index.clear();
  index.set(0, 0);
  kept.forEach((p, i) => index.set(p, i + 1));
  for (const p of all.slice(255)) {
    const [r, g, b] = fromPixel(p);
    let best = 1;
    let least = Infinity;
    for (const q of kept) {
      const [x, y, z] = fromPixel(q);
      const d = (r - x) ** 2 + (g - y) ** 2 * 2 + (b - z) ** 2;
      if (d < least) [best, least] = [index.get(q), d];
    }
    index.set(p, best);
  }
}

/** GIF's compression. */
function lzw(data, bits) {
  const clear = 1 << bits;
  const out = [];
  let [hold, held, size] = [0, 0, bits + 1];
  const put = (code) => {
    hold |= code << held;
    held += size;
    while (held >= 8) {
      out.push(hold & 255);
      hold >>>= 8;
      held -= 8;
    }
  };
  let codes = new Map();
  let next = clear + 2;
  put(clear);
  let prefix = data[0];
  for (let i = 1; i < data.length; i++) {
    const k = data[i];
    const pair = prefix * 4096 + k;
    if (codes.has(pair)) {
      prefix = codes.get(pair);
      continue;
    }
    put(prefix);
    if (next === 4096) {
      put(clear);
      codes = new Map();
      next = clear + 2;
      size = bits + 1;
    } else {
      if (next === 1 << size) size++;
      codes.set(pair, next++);
    }
    prefix = k;
  }
  put(prefix);
  put(clear + 1);
  if (held) out.push(hold & 255);
  return Uint8Array.from(out);
}

/** @param {Movie} movie @returns {Promise<Uint8Array>} */
export async function encodeApng({ width, height, frames, delays }) {
  const stills = await Promise.all(frames.map((px) => encodePng({ width, height, data: new Uint8ClampedArray(px.buffer, px.byteOffset, px.byteLength) }, { fast: true })));
  const chunks = (png) => {
    const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
    const list = [];
    for (let at = 8; at < png.length; ) {
      const length = view.getUint32(at);
      list.push({ type: String.fromCharCode(...png.subarray(at + 4, at + 8)), body: png.subarray(at + 8, at + 8 + length) });
      at += 12 + length;
    }
    return list;
  };
  const numbers = (...pairs) => {
    const body = new Uint8Array(pairs.reduce((n, [, size]) => n + size, 0));
    const view = new DataView(body.buffer);
    let at = 0;
    for (const [value, size] of pairs) {
      if (size === 4) view.setUint32(at, value);
      else if (size === 2) view.setUint16(at, value);
      else view.setUint8(at, value);
      at += size;
    }
    return body;
  };
  const parts = [stills[0].subarray(0, 8), chunk("IHDR", chunks(stills[0])[0].body), chunk("acTL", numbers([frames.length, 4], [0, 4]))];
  let order = 0;
  stills.forEach((png, i) => {
    parts.push(chunk("fcTL", numbers([order++, 4], [width, 4], [height, 4], [0, 4], [0, 4], [Math.round(delays[i]), 2], [1000, 2], [1, 1], [0, 1])));
    for (const { type, body } of chunks(png)) {
      if (type !== "IDAT") continue;
      if (i === 0) parts.push(chunk("IDAT", body));
      else {
        const data = new Uint8Array(body.length + 4);
        new DataView(data.buffer).setUint32(0, order++);
        data.set(body, 4);
        parts.push(chunk("fdAT", data));
      }
    }
  });
  parts.push(chunk("IEND", new Uint8Array(0)));
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}
