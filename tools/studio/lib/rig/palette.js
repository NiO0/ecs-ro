// Colours: every material is a short ramp of tones, shadows leaning to blue-violet and lights to
// yellow, as pixel artists do, plus a dark tinted outline.
import { clamp } from './vec.js';

/** '#rrggbb' or [r, g, b] → [r, g, b] (0..255). */
export function toRgb(colour) {
  if (Array.isArray(colour)) return colour.slice(0, 3);
  let hex = String(colour).replace('#', '');
  if (hex.length === 3) hex = [...hex].map((c) => c + c).join('');
  const n = parseInt(hex, 16);
  if (!Number.isFinite(n) || hex.length !== 6) throw new Error(`not a colour: ${colour}`);
  return [n >> 16, (n >> 8) & 255, n & 255];
}

export const toHex = (rgb) => '#' + rgb.map((v) => clamp(Math.round(v), 0, 255).toString(16).padStart(2, '0')).join('');

// OKLCH: even steps in it look even to the eye, whatever the hue.
const toLinear = (v) => ((v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const fromLinear = (v) => 255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055);

export function rgbToLch(rgb) {
  const [r, g, b] = rgb.map(toLinear);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  return [L, Math.hypot(A, B), (Math.atan2(B, A) * 180) / Math.PI];
}

export function lchToRgb([L, C, H]) {
  const h = (H * Math.PI) / 180;
  for (let c = C; ; c *= 0.92) {
    const A = c * Math.cos(h);
    const B = c * Math.sin(h);
    const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3;
    const m = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3;
    const s = (L - 0.0894841775 * A - 1.291485548 * B) ** 3;
    const rgb = [
      4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
      -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
      -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
    ];
    // Too vivid for the screen: take colour out rather than clip a channel (which shifts the hue).
    if (c < 0.002 || rgb.every((v) => v > -0.002 && v < 1.002)) {
      return rgb.map((v) => clamp(Math.round(fromLinear(clamp(v, 0, 1))), 0, 255));
    }
  }
}

/** Moves a hue some degrees towards another, the short way round. */
function towards(h, target, amount) {
  const d = ((target - h + 540) % 360) - 180;
  return h + Math.sign(d) * Math.min(Math.abs(d), amount);
}

/**
 * A ramp around one colour: `{tones: [deep, shadow, base, light, shine], line, lineLit}`, each [r, g, b].
 * `tones[2]` is the colour given. `line` is the outline, `lineLit` the outline on the lit side.
 * `contrast` spreads the tones (metal ~1.4, matte cloth 1).
 */
export function makeRamp(baseColour, { contrast = 1, shift = 1, warm = false } = {}) {
  const base = toRgb(baseColour);
  const [L, C, H] = rgbToLch(base);
  // Skin shades to a warm red; everything else to a cool violet-blue. Near-grey colours have no
  // hue of their own, so their shadows are simply given a little blue.
  const cool = warm ? 22 : 285;
  const grey = C < 0.03;
  const shade = (dl, hueBy, chroma) => {
    const l = clamp(L + dl * contrast, 0.12, 0.985);
    const h = grey ? cool : towards(H, dl < 0 ? cool : 95, hueBy * shift);
    const c = grey ? Math.max(C, dl < 0 ? 0.014 : C) : C * chroma;
    return lchToRgb([l, c, h]);
  };
  // Dark colours need smaller steps down and bigger ones up to stay readable, light ones the reverse.
  const down = 0.55 + 0.45 * clamp((L - 0.2) / 0.5, 0, 1);
  const up = 0.55 + 0.45 * clamp((0.95 - L) / 0.35, 0, 1);
  const line = lchToRgb([clamp(L * 0.34, 0.16, 0.3), grey ? 0.03 : clamp(C * 0.62, 0.03, 0.09), grey ? cool : towards(H, cool, 26)]);
  const lineLit = lchToRgb([clamp(L * 0.52, 0.22, 0.46), grey ? 0.03 : clamp(C * 0.8, 0.03, 0.12), grey ? cool : towards(H, cool, 20)]);
  return {
    tones: [shade(-0.255 * down, 20, 1), shade(-0.13 * down, 11, 1.06), base, shade(0.075 * up, 9, 0.86), shade(0.15 * up, 16, 0.55)],
    line,
    lineLit,
  };
}

/** The base ramps a body needs. Pass colours to change some; ramps are accepted as they are. */
export function defaultPalette(colours = {}) {
  const c = { skin: '#f0b48c', hair: '#8a5a3c', eyes: '#4a78c8', underwear: '#d8d2c4', ...colours };
  const ramp = (v, options) => (v && v.tones ? v : makeRamp(v, options));
  return {
    skin: ramp(c.skin, { warm: true, shift: 0.8 }),
    hair: ramp(c.hair, { contrast: 1.1 }),
    eyes: ramp(c.eyes, { contrast: 1.15 }),
    underwear: ramp(c.underwear),
  };
}
