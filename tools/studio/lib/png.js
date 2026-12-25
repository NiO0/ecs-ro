/**
 * Reads and writes PNG files without a canvas, so exact pixels (also under see-through ones) survive.
 * Runs in the browser and in Node 20+.
 *
 *     const { width, height, data } = await decodePng(bytes);   // RGBA, 8 bits, row by row from the top
 *     const bytes = await encodePng({ width, height, data });
 *     pngSize(bytes);                                           // {width, height}, without decoding
 *
 * Reads every kind of PNG (palette, grey, RGB, 1-16 bits, transparency, interlaced); writes RGBA.
 * The result fits an `ImageData`: `new ImageData(data, width, height)`.
 */

const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
/** No image in the game comes near this; a broken header might claim to. */
const MAX_PIXELS = 16384 * 16384;

/** @typedef {{width: number, height: number, data: Uint8ClampedArray}} Pixels */

/** Whether these bytes start like a PNG. */
export function isPng(bytes) {
  return SIGNATURE.every((b, i) => bytes[i] === b);
}

/** The picture's size, without decoding it. @param {Uint8Array} bytes */
export function pngSize(bytes) {
  if (!isPng(bytes) || bytes.length < 24) throw new Error("not a PNG file");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { width: view.getUint32(16), height: view.getUint32(20) };
}

async function through(bytes, stream) {
  const reply = new Response(new Blob([bytes]).stream().pipeThrough(stream));
  return new Uint8Array(await reply.arrayBuffer());
}

/**
 * @param {Uint8Array | ArrayBuffer} input
 * @returns {Promise<Pixels>}
 */
export async function decodePng(input) {
  const bytes = input instanceof ArrayBuffer ? new Uint8Array(input) : input;
  const { width, height } = pngSize(bytes);
  if (!width || !height || width * height > MAX_PIXELS) throw new Error(`a PNG can't be ${width} x ${height}`);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const depth = bytes[24];
  const colorType = bytes[25];
  const interlaced = bytes[28] === 1;
  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[colorType];
  if (!channels || ![1, 2, 4, 8, 16].includes(depth)) throw new Error("this PNG has a colour type that doesn't exist");

  let palette = null;
  let transparency = null;
  const packed = [];
  for (let at = 8; at + 8 <= bytes.length; ) {
    const length = view.getUint32(at);
    const type = String.fromCharCode(...bytes.subarray(at + 4, at + 8));
    const body = bytes.subarray(at + 8, at + 8 + length);
    if (type === "PLTE") palette = body;
    else if (type === "tRNS") transparency = body;
    else if (type === "IDAT") packed.push(body);
    else if (type === "IEND") break;
    at += 12 + length;
  }
  if (!packed.length) throw new Error("this PNG has no picture in it");
  if (colorType === 3 && !palette) throw new Error("this PNG has no palette");
  let raw;
  try {
    raw = await through(packed.length === 1 ? packed[0] : new Uint8Array(await new Blob(packed).arrayBuffer()), new DecompressionStream("deflate"));
  } catch {
    throw new Error("this PNG is damaged");
  }

  const data = new Uint8ClampedArray(width * height * 4);
  // Interlaced pictures come in seven passes, each a coarser or finer grid of pixels.
  const passes = interlaced
    ? [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]]
    : [[0, 0, 1, 1]];
  const bits = channels * depth;
  const step = Math.max(1, bits >> 3);
  let offset = 0;
  for (const [x0, y0, dx, dy] of passes) {
    const w = Math.ceil((width - x0) / dx);
    const h = Math.ceil((height - y0) / dy);
    if (w <= 0 || h <= 0) continue;
    const stride = Math.ceil((w * bits) / 8);
    if (offset + h * (stride + 1) > raw.length) throw new Error("this PNG is cut short");
    let above = new Uint8Array(stride);
    for (let y = 0; y < h; y++) {
      const row = raw.subarray(offset + 1, offset + 1 + stride);
      unfilter(raw[offset], row, above, step);
      offset += stride + 1;
      if (depth === 8 && colorType === 6 && !interlaced) data.set(row, y * width * 4);
      else expand(row, w, depth, colorType, palette, transparency, (x, r, g, b, a) => {
        const to = ((y0 + y * dy) * width + x0 + x * dx) * 4;
        data[to] = r;
        data[to + 1] = g;
        data[to + 2] = b;
        data[to + 3] = a;
      });
      above = row;
    }
  }
  return { width, height, data };
}

/** Undoes a row's filter, in place. */
function unfilter(kind, row, above, step) {
  const n = row.length;
  switch (kind) {
    case 0:
      return;
    case 1:
      for (let i = step; i < n; i++) row[i] += row[i - step];
      return;
    case 2:
      for (let i = 0; i < n; i++) row[i] += above[i];
      return;
    case 3:
      for (let i = 0; i < n; i++) row[i] += ((i >= step ? row[i - step] : 0) + above[i]) >> 1;
      return;
    case 4:
      for (let i = 0; i < n; i++) {
        row[i] += paeth(i >= step ? row[i - step] : 0, above[i], i >= step ? above[i - step] : 0);
      }
      return;
    default:
      throw new Error("this PNG is damaged");
  }
}

function paeth(a, b, c) {
  const pa = Math.abs(b - c);
  const pb = Math.abs(a - c);
  const pc = Math.abs(a + b - 2 * c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

/** Calls `put(x, r, g, b, a)` for each pixel of a row. */
function expand(row, width, depth, colorType, palette, transparency, put) {
  if (depth === 8 && colorType === 6) {
    for (let x = 0, i = 0; x < width; x++, i += 4) put(x, row[i], row[i + 1], row[i + 2], row[i + 3]);
    return;
  }
  const max = 2 ** depth - 1;
  const sample =
    depth === 8
      ? (i) => row[i]
      : depth === 16
        ? (i) => (row[i * 2] << 8) | row[i * 2 + 1]
        : (i) => (row[(i * depth) >> 3] >> (8 - depth - ((i * depth) & 7))) & max;
  const to8 = depth === 8 ? (v) => v : (v) => Math.round((v * 255) / max);
  const key = transparency && colorType !== 3 ? Array.from({ length: transparency.length >> 1 }, (_, i) => (transparency[i * 2] << 8) | transparency[i * 2 + 1]) : null;
  for (let x = 0; x < width; x++) {
    if (colorType === 3) {
      const p = sample(x);
      put(x, palette[p * 3] ?? 0, palette[p * 3 + 1] ?? 0, palette[p * 3 + 2] ?? 0, transparency?.[p] ?? 255);
    } else if (colorType === 0) {
      const v = sample(x);
      put(x, to8(v), to8(v), to8(v), key && v === key[0] ? 0 : 255);
    } else if (colorType === 4) {
      const v = to8(sample(x * 2));
      put(x, v, v, v, to8(sample(x * 2 + 1)));
    } else {
      const n = colorType === 6 ? 4 : 3;
      const [r, g, b] = [sample(x * n), sample(x * n + 1), sample(x * n + 2)];
      const a = n === 4 ? to8(sample(x * n + 3)) : key && r === key[0] && g === key[1] && b === key[2] ? 0 : 255;
      put(x, to8(r), to8(g), to8(b), a);
    }
  }
}

let crcTable = null;

function crc(bytes) {
  crcTable ??= Uint32Array.from({ length: 256 }, (_, n) => {
    for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
    return n >>> 0;
  });
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = crcTable[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** One part of a PNG file: its length, name, content and checksum. */
export function chunk(type, body) {
  const out = new Uint8Array(12 + body.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, body.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(body, 8);
  view.setUint32(8 + body.length, crc(out.subarray(4, 8 + body.length)));
  return out;
}

/**
 * @param {{width: number, height: number, data: Uint8Array | Uint8ClampedArray}} image
 * @param {{fast?: boolean}} [options] `fast`: only tries what suits pixel art with few colours, for big sheets saved often
 * @returns {Promise<Uint8Array>}
 */
export async function encodePng({ width, height, data }, { fast = false } = {}) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) {
    throw new RangeError(`a picture can't be ${width} x ${height}`);
  }
  if (data.length !== width * height * 4) throw new RangeError("the pixels don't match the picture's size");
  const head = new Uint8Array(13);
  const view = new DataView(head.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  head.set([8, 6, 0, 0, 0], 8);

  // Pixel art with few colours packs better unfiltered, painted pictures filtered. Trying both is
  // quick for anything the size of a sprite sheet.
  const tries = fast ? [] : [filterRows(width, height, data, true)];
  if (fast || width * height <= 2_000_000) tries.push(filterRows(width, height, data, false));
  const packed = await Promise.all(tries.map((rows) => through(rows, new CompressionStream("deflate"))));
  const best = packed.reduce((a, b) => (b.length < a.length ? b : a));

  const parts = [Uint8Array.from(SIGNATURE), chunk("IHDR", head), chunk("IDAT", best), chunk("IEND", new Uint8Array(0))];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

function filterRows(width, height, data, adaptive) {
  const stride = width * 4;
  const out = new Uint8Array(height * (stride + 1));
  if (!adaptive) {
    for (let y = 0; y < height; y++) out.set(data.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
    return out;
  }
  const candidates = Array.from({ length: 5 }, () => new Uint8Array(stride));
  for (let y = 0; y < height; y++) {
    const row = y * stride;
    const up = row - stride;
    const cost = [0, 0, 0, 0, 0];
    for (let i = 0; i < stride; i++) {
      const v = data[row + i];
      const a = i >= 4 ? data[row + i - 4] : 0;
      const b = y > 0 ? data[up + i] : 0;
      const c = i >= 4 && y > 0 ? data[up + i - 4] : 0;
      const guesses = [0, a, b, (a + b) >> 1, paeth(a, b, c)];
      for (let f = 0; f < 5; f++) {
        const d = (v - guesses[f]) & 0xff;
        candidates[f][i] = d;
        cost[f] += d < 128 ? d : 256 - d;
      }
    }
    const best = cost.indexOf(Math.min(...cost));
    out[y * (stride + 1)] = best;
    out.set(candidates[best], y * (stride + 1) + 1);
  }
  return out;
}
