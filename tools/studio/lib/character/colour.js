/**
 * Colours, ramps and palettes. A pixel is a 32-bit number as an `ImageData` holds it (0xAABBGGRR), so whole pictures can be
 * compared and copied fast. In projects colours are written "#rrggbb".
 *
 * The game draws a pixel either fully or not at all, so there are no half see-through ones here ({@link harden}).
 */

import { lchToRgb, makeRamp, rgbToLch } from "../rig/palette.js";

export const toPixel = ([r, g, b]) => ((255 << 24) | (b << 16) | (g << 8) | r) >>> 0;
export const fromPixel = (p) => [p & 255, (p >> 8) & 255, (p >> 16) & 255];
const hexes = Array.from({ length: 256 }, (_, i) => i.toString(16).padStart(2, "0"));
export const pixelToHex = (p) => `#${hexes[p & 255]}${hexes[(p >> 8) & 255]}${hexes[(p >> 16) & 255]}`;
export function hexToPixel(hex) {
  const n = parseInt(hex.slice(1), 16);
  return (0xff000000 | ((n & 255) << 16) | (n & 0xff00) | (n >> 16)) >>> 0;
}

/** Makes half see-through pixels solid, or takes them away. @param {Uint32Array} px changed in place @returns {number} how many there were */
export function harden(px) {
  let count = 0;
  for (let i = 0; i < px.length; i++) {
    const alpha = px[i] >>> 24;
    if (alpha === 255 || px[i] === 0) continue;
    if (alpha) count++;
    px[i] = alpha >= 128 ? (px[i] | 0xff000000) >>> 0 : 0;
  }
  return count;
}

/** A colour that isn't one a layer may have by accident: how masks are drawn. */
export const MASK = toPixel([232, 64, 160]);

// ---- Ramps -----------------------------------------------------------------------------------------

/** @typedef {{id: string, name: string, colours: string[]}} Ramp colours from dark to light */

/** The rig's ramp of a colour as a row of seven: the two outlines, then its tones, dark to light. */
export function rampColours(colour, options) {
  const { tones, line, lineLit } = colour.tones ? colour : makeRamp(colour, options);
  return [line, lineLit, ...tones].map((c) => pixelToHex(toPixel(c)));
}

/** @param {string[]} colours @returns {number[]} how light each is, 0 to 1 */
const lightness = (colours) => colours.map((c) => rgbToLch(fromPixel(hexToPixel(c)))[0]);

/**
 * A new ramp of any length around a colour. `shift` turns the shadows' hue to blue-violet and the lights' to yellow, in degrees at
 * the ends.
 * @param {string} colour @param {{count?: number, contrast?: number, shift?: number, saturation?: number}} [options] @returns {string[]}
 */
export function hueRamp(colour, { count = 5, contrast = 1, shift = 24, saturation = 1 } = {}) {
  const [L, C, H] = rgbToLch(fromPixel(hexToPixel(colour)));
  const middle = Math.min(count - 1, Math.max(0, Math.round((count - 1) * Math.min(0.8, Math.max(0.2, L * 0.9)))));
  return Array.from({ length: count }, (_, i) => {
    if (i === middle) return colour.toLowerCase();
    const at = i < middle ? (i - middle) / Math.max(1, middle) : (i - middle) / Math.max(1, count - 1 - middle);
    // Half the way to black and most of the way to white is as far as a ramp should go.
    const light = at < 0 ? L + at * Math.min(L * 0.62, 0.42) * contrast : L + at * (0.97 - L) * 0.72 * contrast;
    const target = at < 0 ? 285 : 95;
    const way = ((target - H + 540) % 360) - 180;
    const hue = H + Math.sign(way) * Math.min(Math.abs(way), Math.abs(at) * shift);
    const chroma = C * saturation * (at < 0 ? 1 - at * -0.12 : 1 - at * 0.45);
    return pixelToHex(toPixel(lchToRgb([Math.min(0.985, Math.max(0.08, light)), chroma, hue])));
  });
}

/** Colours to begin with on an empty canvas, dark to light. They're the project's own, to change or throw away. @returns {Ramp[]} */
export const starterRamps = () =>
  [["Skin", "#dfa27e"], ["Hair", "#84563a"], ["Red", "#b0443f"], ["Leather", "#9a6638"], ["Gold", "#d3a13c"], ["Green", "#5d8f4e"], ["Blue", "#4872b0"], ["Violet", "#7a5aa6"], ["Metal", "#8e9bb2"]]
    .map(([name, colour]) => ({ id: name.toLowerCase(), name, colours: hueRamp(colour, { count: 6 }) }));

/**
 * Finds the ramps in a picture: its colours, sorted into families of a hue, dark to light.
 * @param {Map<number, number>} used colour → how many pixels @param {number} [most] colours looked at, the commonest first
 * @returns {Ramp[]}
 */
export function findRamps(used, most = 160) {
  const common = [...used].sort((a, b) => b[1] - a[1]).slice(0, most);
  const families = [];
  // Dark to light, each compared with the last of a family: within a ramp the hue wanders, but only a little from step to step.
  for (const [pixel, count, [l, c, hue]] of common.map(([p, n]) => [p, n, rgbToLch(fromPixel(p))]).sort((a, b) => a[2][0] - b[2][0])) {
    // Near greys have no hue worth sorting by.
    const grey = c < 0.028;
    let best = null;
    let nearest = 26;
    for (const f of families) {
      if (f.grey !== grey) continue;
      const d = grey ? 0 : Math.abs(((hue - f.hue + 540) % 360) - 180) + Math.abs(c - f.c) * 90;
      if (d < nearest) [best, nearest] = [f, d];
    }
    if (best) {
      best.members.push([l, pixel]);
      best.count += count;
      // The common colours say where the ramp goes, not the odd pixel between.
      const pull = best.members.length < 4 ? 1 : Math.min(1, (count / best.count) * 2);
      best.hue += (((hue - best.hue + 540) % 360) - 180) * pull;
      best.c += (c - best.c) * pull;
    } else families.push({ hue, c, grey, count, members: [[l, pixel]] });
  }
  return families
    .filter((f) => f.members.length > 1)
    .sort((a, b) => b.count - a.count)
    .map((f, i) => ({ id: `found${i}`, name: hueName(f), colours: f.members.sort((a, b) => a[0] - b[0]).map(([, p]) => pixelToHex(p)) }));
}

const HUES = [[20, "Rose"], [45, "Red"], [75, "Orange"], [110, "Yellow"], [160, "Green"], [205, "Teal"], [255, "Blue"], [310, "Violet"], [345, "Pink"], [361, "Rose"]];
const hueName = ({ hue, grey }) => (grey ? "Grey" : HUES.find(([to]) => (hue + 360) % 360 < to)[1]);

/**
 * Which colour becomes which when a ramp takes the place of another. Ramps of different lengths meet where they are as light in
 * their own range.
 * @param {string[]} from @param {string[]} to @returns {Map<number, number>}
 */
export function rampMap(from, to) {
  const map = new Map();
  if (from.length === to.length) from.forEach((c, i) => map.set(hexToPixel(c), hexToPixel(to[i])));
  else {
    const spread = (colours) => {
      const l = lightness(colours);
      const [low, high] = [Math.min(...l), Math.max(...l)];
      return l.map((v) => (v - low) / (high - low || 1));
    };
    const [a, b] = [spread(from), spread(to)];
    from.forEach((c, i) => {
      const nearest = b.reduce((best, v, k) => (Math.abs(v - a[i]) < Math.abs(b[best] - a[i]) ? k : best), 0);
      map.set(hexToPixel(c), hexToPixel(to[nearest]));
    });
  }
  return map;
}

/** Turns colours: hue in degrees, saturation and lightness as factors. @param {string[]} colours @returns {string[]} */
export function turned(colours, { hue = 0, saturation = 1, light = 1 }) {
  return colours.map((c) => {
    const [L, C, H] = rgbToLch(fromPixel(hexToPixel(c)));
    return pixelToHex(toPixel(lchToRgb([Math.min(0.99, Math.max(0.03, L * light)), C * saturation, H + hue])));
  });
}

/**
 * For the shading brush: each colour's darker and lighter neighbours in the ramps. A colour in several ramps goes by the first.
 * @param {{colours: string[]}[]} ramps @returns {{lighter: Map<number, number>, darker: Map<number, number>}}
 */
export function shadeSteps(ramps) {
  const lighter = new Map();
  const darker = new Map();
  for (const { colours } of ramps) {
    const px = colours.map(hexToPixel);
    px.forEach((p, i) => {
      if (i + 1 < px.length && !lighter.has(p)) lighter.set(p, px[i + 1]);
      if (i > 0 && !darker.has(p)) darker.set(p, px[i - 1]);
    });
  }
  return { lighter, darker };
}

// ---- Palettes --------------------------------------------------------------------------------------

/**
 * Reads a palette: a list of hex codes (`.hex`, as lospec.com gives) or a GIMP palette (`.gpl`, Aseprite and Krita too).
 * @returns {{name: string, colours: string[]}}
 */
export function readPalette(text, name = "") {
  const colours = [];
  if (/^\s*GIMP Palette/i.test(text)) {
    for (const line of text.split(/\r?\n/)) {
      const title = /^Name:\s*(.+)$/i.exec(line);
      if (title) name = title[1].trim();
      const rgb = /^\s*(\d{1,3})\s+(\d{1,3})\s+(\d{1,3})/.exec(line);
      if (rgb) colours.push(pixelToHex(toPixel(rgb.slice(1, 4).map((n) => Math.min(255, Number(n))))));
    }
  } else {
    for (const [, hex] of text.matchAll(/(?:^|[\s,;"'#])([0-9a-f]{8}|[0-9a-f]{6})(?=$|[\s,;"'])/gi)) colours.push(`#${hex.slice(-6).toLowerCase()}`);
  }
  if (!colours.length) throw new Error("There are no colours in this file. It should be a list of hex codes (.hex) or a GIMP palette (.gpl).");
  return { name, colours: [...new Set(colours)] };
}

/** Writes a GIMP palette. */
export const writeGpl = (name, colours) =>
  `GIMP Palette\nName: ${name}\nColumns: 8\n#\n${colours.map((c) => `${fromPixel(hexToPixel(c)).map((n) => String(n).padStart(3)).join(" ")}\t${c}`).join("\n")}\n`;

/**
 * Brings every colour to the nearest one of a palette, as the eye sees it.
 * @param {Iterable<number>} used @param {string[]} colours @returns {Map<number, number>}
 */
export function nearestMap(used, colours) {
  const lab = (p) => {
    const [l, c, h] = rgbToLch(fromPixel(p));
    return [l, c * Math.cos((h * Math.PI) / 180), c * Math.sin((h * Math.PI) / 180)];
  };
  const targets = colours.map((c) => [hexToPixel(c), lab(hexToPixel(c))]);
  const map = new Map();
  for (const p of used) {
    const at = lab(p);
    let best = null;
    let least = Infinity;
    for (const [pixel, t] of targets) {
      const d = (at[0] - t[0]) ** 2 + (at[1] - t[1]) ** 2 + (at[2] - t[2]) ** 2;
      if (d < least) [best, least] = [pixel, d];
    }
    if (best !== null && best !== p) map.set(p, best);
  }
  return map;
}

/** The `count` colours that stand best for a picture: the commonest, leaving out near twins of ones already taken. */
export function reducedPalette(used, count) {
  const sorted = [...used].sort((a, b) => b[1] - a[1]);
  const far = (p, chosen, least) => {
    const [r, g, b] = fromPixel(p);
    return chosen.every((q) => {
      const [x, y, z] = fromPixel(q);
      return Math.abs(r - x) * 0.3 + Math.abs(g - y) * 0.59 + Math.abs(b - z) * 0.11 >= least;
    });
  };
  const chosen = [];
  for (const least of [14, 9, 5, 2, 0]) {
    for (const [p] of sorted) {
      if (chosen.length >= count) break;
      if (!chosen.includes(p) && far(p, chosen, least)) chosen.push(p);
    }
  }
  return chosen.map(pixelToHex);
}

/** Counts the colours of some cels. @param {Iterable<import("./cel.js").Cel | null>} cels @returns {Map<number, number>} */
export function countColours(cels) {
  const used = new Map();
  for (const cel of cels) if (cel) for (const p of cel.px) if (p) used.set(p, (used.get(p) ?? 0) + 1);
  return used;
}
