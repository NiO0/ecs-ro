/**
 * Random numbers that are the same every time: everything the builder scatters or roughens comes from a
 * seed and a place, so a map always builds the same way and an edit in one corner changes nothing elsewhere.
 */

/** A generator of numbers 0..1. @param {number} seed @returns {() => number} */
export function randomFrom(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A whole number 0..2^32 for a place. */
export function hash(x, z, seed = 0) {
  let h = Math.imul(x | 0, 0x27d4eb2d) ^ Math.imul(z | 0, 0x165667b1) ^ Math.imul(seed | 0, 0x9e3779b1);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}

/** A number 0..1 for a place. */
export const chance = (x, z, seed = 0) => hash(x, z, seed) / 4294967296;

const ease = (t) => t * t * (3 - 2 * t);

/** Smooth noise 0..1 with `bumps` × `bumps` bumps on a square of `size` pixels that tiles. */
export function noiseTile(size, bumps, random) {
  const grid = Float32Array.from({ length: bumps * bumps }, random);
  const at = new Int32Array(size);
  const next = new Int32Array(size);
  const part = new Float32Array(size);
  for (let i = 0; i < size; i++) {
    const p = (i * bumps) / size;
    at[i] = Math.floor(p) % bumps;
    next[i] = (at[i] + 1) % bumps;
    part[i] = ease(p - Math.floor(p));
  }
  const out = new Float32Array(size * size);
  for (let y = 0, o = 0; y < size; y++) {
    const a = at[y] * bumps;
    const b = next[y] * bumps;
    const f = part[y];
    for (let x = 0; x < size; x++, o++) {
      const top = grid[a + at[x]] + (grid[a + next[x]] - grid[a + at[x]]) * part[x];
      const low = grid[b + at[x]] + (grid[b + next[x]] - grid[b + at[x]]) * part[x];
      out[o] = top + (low - top) * f;
    }
  }
  return out;
}

/** Layered noise 0..1 that tiles; the biggest bumps are `cell` pixels wide. */
export function layeredTile(size, cell, random, octaves = 3) {
  const out = new Float32Array(size * size);
  let total = 0;
  for (let o = 0, gain = 1; o < octaves; o++, gain /= 2) {
    const layer = noiseTile(size, Math.max(1, Math.round((size / cell) * 2 ** o)), random);
    for (let i = 0; i < out.length; i++) out[i] += gain * layer[i];
    total += gain;
  }
  for (let i = 0; i < out.length; i++) out[i] /= total;
  return out;
}

const wanders = new Map();

/**
 * Slow wandering noise, about -1..1, over the whole world: what edges, cliffs and patches of grass follow.
 * @returns {(x: number, z: number) => number}
 */
export function wander(seed) {
  let f = wanders.get(seed);
  if (!f) {
    const random = randomFrom(seed + 900);
    const big = layeredTile(256, 64, random);
    const small = layeredTile(256, 20, random);
    f = (x, z) => {
      const i = ((Math.floor(z * 8) & 255) << 8) | (Math.floor(x * 8) & 255);
      return (big[i] - 0.5) * 2.4 + (small[i] - 0.5) * 1.3;
    };
    wanders.set(seed, f);
    if (wanders.size > 8) wanders.delete(wanders.keys().next().value);
  }
  return f;
}
