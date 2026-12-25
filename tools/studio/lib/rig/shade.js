// Turns the volume buffers into pixel art: a few flat tones per material, dark tinted outlines,
// crease lines where one form passes in front of another, small contact shadows, and a clean-up of
// stray pixels. Nothing is ever half transparent.
import { FLAT, INSIDE, JOIN, KEEP, PATTERN, THIN } from './raster.js';

/** Where the light comes from in view space: upper left, a little in front. */
const LIGHT = [-0.4, -0.66, 0.635];

/** Tone codes: 0..4 are the ramp from deep shadow to shine. */
const LINE = 5;
const LINE_LIT = 6;

// For each kind of surface: how bright a point must be for tone 1, 2, 3, 4.
const STEPS = {
  skin: [-0.42, 0.16, 0.8, 1.1],
  cloth: [-0.32, 0.2, 0.76, 0.985],
  // Plain cloth without shine: undergarments.
  matte: [-0.32, 0.18, 0.84, 9],
  leather: [-0.25, 0.3, 0.74, 0.95],
  hair: [-0.35, 0.22, 0.66, 0.9],
  metal: [0.04, 0.46, 0.83, 0.955],
  flat: [-9, -9, 9, 9],
};

export class Shader {
  constructor(w, h) {
    this.w = w;
    this.h = h;
    this.light = new Float32Array(w * h);
    this.scratch = new Uint8Array(w * h);
    this.stack = new Int32Array(w * h);
    this.cluster = new Int32Array(w * h);
  }

  /** Removes one-pixel bumps and fills one-pixel notches in the outline. */
  tidy(gb) {
    const { w, mat, flags } = gb;
    const x0 = Math.max(1, gb.x0);
    const x1 = Math.min(w - 2, gb.x1);
    const y0 = Math.max(1, gb.y0);
    const y1 = Math.min(gb.h - 2, gb.y1);
    const change = [];
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const i = y * w + x;
        const n = (mat[i - 1] ? 1 : 0) + (mat[i + 1] ? 1 : 0) + (mat[i - w] ? 1 : 0) + (mat[i + w] ? 1 : 0);
        if (mat[i]) {
          if (n <= 1 && !(flags[i] & (THIN | KEEP))) change.push(i, -1);
        } else if (n >= 3) {
          const from = mat[i - 1] ? i - 1 : i + 1;
          if (!(flags[from] & (THIN | KEEP))) change.push(i, from);
        }
      }
    }
    for (let c = 0; c < change.length; c += 2) {
      const i = change[c];
      const from = change[c + 1];
      if (from < 0) {
        mat[i] = 0;
      } else if (mat[from]) {
        for (const key of ['z', 'nx', 'ny', 'nz', 'mat', 'group', 'flags', 'bias']) gb[key][i] = gb[key][from];
      }
    }
  }

  /**
   * Tones of one layer.
   * `materials[n]` = {kind, ramp}. `top` = {z, owner} of everything that will be seen (owner 0 =
   * empty), so the outline knows what lies next to it. `self` is this layer's owner number.
   */
  tones(gb, materials, top, self) {
    const { w, z, mat, group, flags, bias, nx, ny, nz } = gb;
    const n = w * gb.h;
    const tone = new Int8Array(n).fill(-1);
    const { light } = this;
    const { x0, x1, y0, y1 } = gb;
    if (x1 < x0) return tone;

    for (let y = y0; y <= y1; y++) {
      for (let i = y * w + x0, e = y * w + x1; i <= e; i++) {
        if (!mat[i]) continue;
        const l = Math.hypot(nx[i], ny[i], nz[i]) || 1;
        light[i] = (nx[i] * LIGHT[0] + ny[i] * LIGHT[1] + nz[i] * LIGHT[2]) / l;
      }
    }

    for (let y = y0; y <= y1; y++) {
      const up = y > 0 ? -1 : 0;
      const low = y < gb.h - 1 ? 1 : 0;
      for (let x = x0; x <= x1; x++) {
        const i = y * w + x;
        if (!mat[i]) continue;
        // Averaging the light over the neighbours first gives smooth-edged bands of tone.
        const g = group[i];
        const left = x > 0 ? -1 : 0;
        const right = x < w - 1 ? 1 : 0;
        let sum = light[i];
        let count = 1;
        for (let dy = up; dy <= low; dy++) {
          for (let j = i + dy * w + left, e = i + dy * w + right; j <= e; j++) {
            if (group[j] === g && mat[j]) {
              sum += light[j];
              count++;
            }
          }
        }
        const v = sum / count;
        const material = materials[mat[i] - 1];
        const steps = STEPS[material.kind] ?? STEPS.cloth;
        let t = v < steps[0] ? 0 : v < steps[1] ? 1 : v < steps[2] ? 2 : v < steps[3] ? 3 : 4;
        if (flags[i] & INSIDE) t = Math.min(t, 2) - 1;
        t += bias[i];
        if (!(flags[i] & FLAT) && this.shadowed(gb, top, self, x, y, i)) t -= 1;
        tone[i] = t < 0 ? 0 : t > 4 ? 4 : t;
      }
    }
    this.cleanClusters(gb, tone);
    this.outline(gb, tone, top);
    return tone;
  }

  /** Something clearly in front, just above or to the upper left, throws a small shadow. */
  shadowed(gb, top, self, x, y, i) {
    const { w } = gb;
    const g = gb.group[i];
    const z = gb.z[i];
    for (let s = 0; s < 3; s++) {
      const qx = x - (s === 1 ? 1 : 0);
      const qy = y - (s === 2 ? 2 : 1);
      if (qx < 0 || qy < 0) continue;
      const q = qy * w + qx;
      if (gb.mat[q] && gb.group[q] !== g && !(gb.flags[q] & JOIN) && gb.z[q] - z > 1.6) return true;
      if (top.owner[q] && top.owner[q] !== self && top.z[q] - z > 1.6) return true;
    }
    return false;
  }

  /** Repaints clusters of one tone smaller than 3 px like what surrounds them. */
  cleanClusters(gb, tone, smallest = 3) {
    const { w, mat, group, flags } = gb;
    const { scratch, stack, cluster } = this;
    scratch.fill(0);
    for (let y = gb.y0; y <= gb.y1; y++) {
      for (let x = gb.x0; x <= gb.x1; x++) {
        const start = y * w + x;
        if (!mat[start] || scratch[start] || flags[start] & (THIN | PATTERN)) continue;
        let size = 0;
        let sp = 0;
        stack[sp++] = start;
        scratch[start] = 1;
        const t = tone[start];
        const m = mat[start];
        while (sp) {
          const i = stack[--sp];
          cluster[size++] = i;
          for (const j of [i - 1, i + 1, i - w, i + w]) {
            if (j >= 0 && j < mat.length && !scratch[j] && tone[j] === t && mat[j] === m && group[j] === group[i]) {
              scratch[j] = 1;
              stack[sp++] = j;
            }
          }
        }
        if (size >= smallest) continue;
        const votes = [0, 0, 0, 0, 0];
        for (let c = 0; c < size; c++) {
          const i = cluster[c];
          for (const j of [i - 1, i + 1, i - w, i + w]) {
            if (mat[j] === m && tone[j] >= 0 && tone[j] < 5 && tone[j] !== t) votes[tone[j]] += group[j] === group[i] ? 2 : 1;
          }
        }
        let best = -1;
        for (let k = 0; k < 5; k++) if (votes[k] > 0 && (best < 0 || votes[k] > votes[best])) best = k;
        if (best >= 0) for (let c = 0; c < size; c++) tone[cluster[c]] = best;
      }
    }
  }

  outline(gb, tone, top) {
    const { w, h, z, mat, group, flags } = gb;
    const out = [];
    const DX = [-1, 1, 0, 0];
    const DY = [0, 0, -1, 1];
    for (let y = gb.y0; y <= gb.y1; y++) {
      for (let x = gb.x0; x <= gb.x1; x++) {
        const i = y * w + x;
        if (!mat[i] || flags[i] & THIN) continue;
        let outer = false;
        let lit = 0; // which way the open side faces: > 0 towards the light
        let inner = 0;
        let innerLit = 0;
        let seam = false;
        for (let d = 0; d < 4; d++) {
          const qx = x + DX[d];
          const qy = y + DY[d];
          const towardsLight = d === 0 ? 1 : d === 1 ? -1 : d === 2 ? 1.4 : -1.4;
          if (qx < 0 || qy < 0 || qx >= w || qy >= h) continue;
          const q = qy * w + qx;
          if (!mat[q]) {
            if (!top.owner[q]) {
              outer = true;
              lit += towardsLight;
            } else {
              inner = Math.max(inner, 2);
              innerLit += towardsLight;
            }
          } else if (!(flags[q] & THIN)) {
            const jump = z[i] - z[q];
            if (group[q] !== group[i]) {
              if (!((flags[q] | flags[i]) & JOIN) || jump > 3) {
                // Level with each other: the piece on the shadow side carries the line.
                if (jump > 0.6 || (jump > -0.6 && towardsLight > 0)) {
                  inner = Math.max(inner, jump > 2 ? 2 : 1);
                  innerLit += towardsLight;
                }
              }
            } else if (jump > 3.2) {
              inner = Math.max(inner, 2);
              innerLit += towardsLight;
            } else if (mat[q] !== mat[i] && towardsLight < 0) {
              seam = true;
            }
          }
        }
        if (outer) out.push(i, lit > 0.5 ? LINE_LIT : LINE);
        else if (inner === 2) out.push(i, innerLit > 0 ? 0 : LINE_LIT);
        else if (inner === 1) out.push(i, innerLit > 0 ? 1 : 0);
        else if (seam) out.push(i, Math.max(0, Math.min(tone[i], 2) - 1));
      }
    }
    for (let c = 0; c < out.length; c += 2) tone[out[c]] = out[c + 1];
  }

  /**
   * Tones → colours, only for the pixels `wanted(i)` lets through. `null` if nothing is left.
   */
  paint(gb, materials, tone, wanted = null) {
    const out = new Uint32Array(gb.w * gb.h);
    let any = false;
    for (let y = gb.y0; y <= gb.y1; y++) {
      for (let x = gb.x0; x <= gb.x1; x++) {
        const i = y * gb.w + x;
        if (tone[i] < 0 || (wanted && !wanted(i))) continue;
        out[i] = packed(materials[gb.mat[i] - 1].ramp)[tone[i]];
        any = true;
      }
    }
    return any ? new Uint8ClampedArray(out.buffer) : null;
  }
}

// A ramp's seven colours as whole pixels, worked out once.
const packedRamps = new WeakMap();
function packed(ramp) {
  let p = packedRamps.get(ramp);
  if (!p) {
    const bytes = new Uint8ClampedArray([0, 1, 2, 3, 4, LINE, LINE_LIT].flatMap((t) => [...toneColour(ramp, t), 255]));
    packedRamps.set(ramp, (p = new Uint32Array(bytes.buffer)));
  }
  return p;
}

export const toneColour = (ramp, tone) => (tone === LINE ? ramp.line : tone === LINE_LIT ? ramp.lineLit : ramp.tones[tone]);

export function setPixel(rgba, i, colour) {
  rgba[i * 4] = colour[0];
  rgba[i * 4 + 1] = colour[1];
  rgba[i * 4 + 2] = colour[2];
  rgba[i * 4 + 3] = 255;
}
