// Hair is built from locks: tapered strands that start on the crown, follow the skull and then hang.
// Each lock is its own piece, so the dark lines between locks come out by themselves.
import { add, apply, clamp, DEG, hash, lerp, mad, mix, norm, sub } from './vec.js';
import { ellipsoid, KEEP, roundCone } from './raster.js';
import { SKULL } from './figure.js';

/** A point just outside the skull, in character space. `az` 0 = front, 90 = the character's left. */
function onSkull(ctx, az, el, lift = 0) {
  const { at, r } = SKULL;
  const h = ctx.m.head;
  const [ca, sa] = [Math.cos(az * DEG), Math.sin(az * DEG)];
  const [ce, se] = [Math.cos(el * DEG), Math.sin(el * DEG)];
  const v = [(at[0] + r[0] * (1 + lift) * ce * sa) * h, (at[1] + r[1] * (1 + lift) * se) * h, (at[2] + r[2] * (1 + lift) * ce * ca) * h];
  return add(ctx.skel.joints.head, apply(ctx.skel.frames.head, v));
}

/**
 * One lock's points in character space: over the skull from `from` to `to` degrees of height, then
 * `hang` px down. `drift` turns it sideways on the way (degrees), `flare` pushes the hanging end out.
 */
function strand(ctx, { az, from = 84, to = 0, drift = 0, lift = 0.06, end = 0.12, r0 = 2.6, r1 = 0.7, fat = 0, hang = 0, flare = 0, steps = 4, wave = 0, curl = 0 }) {
  const pts = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    pts.push(onSkull(ctx, az + drift * t * t, lerp(from, to, t), lerp(lift, end, t)));
  }
  if (hang > 0) {
    const { skel } = ctx;
    const [left, forward] = skel.pose.swing;
    const headDown = apply(skel.frames.head, [0, -1, 0]);
    const n = Math.max(2, Math.round(hang / 6));
    const step = hang / n;
    const outward = apply(skel.frames.head, [Math.sin(az * DEG), 0, Math.cos(az * DEG)]);
    let p = pts[pts.length - 1];
    for (let i = 1; i <= n; i++) {
      const t = i / n;
      // It leaves the head the way the head points and ends up hanging straight down.
      let d = mix(headDown, [0, -1, 0], clamp(t * 1.4, 0, 1));
      const sway = Math.sin(t * 7 + az) * wave;
      d = add(d, [left * t * 0.5 + outward[0] * flare + sway * outward[2], 0, forward * t * 0.7 + outward[2] * flare - sway * outward[0]]);
      if (curl) d = mad(d, outward, curl * (t - 0.35));
      let next = mad(p, norm(d), step);
      if (next[1] < 1.2) {
        // On the floor it spreads out flat.
        const flat = norm([outward[0], 0, outward[2]]);
        next = [p[0] + flat[0] * step * 0.8, 1.2, p[2] + flat[2] * step * 0.8];
      }
      pts.push(next);
      p = next;
    }
  }
  const n = pts.length - 1;
  return pts.map((w, i) => {
    const t = i / n;
    // Fullest a third of the way down, pointed at the end.
    const r = lerp(r0, r1, t ** 1.5) + fat * Math.sin(Math.PI * Math.min(1, t * 1.15));
    return { w, r: Math.max(0.45, r) };
  });
}

function drawLock(gb, ctx, points, mat, group, { shine = true, k = 1 } = {}) {
  const scale = ctx.m.head / 22;
  const n = points.length - 1;
  const view = points.map((q) => ctx.view.point(q.w));
  for (let i = 0; i < n; i++) {
    const tip = i >= n - 1;
    roundCone(gb, view[i], view[i + 1], points[i].r * scale, points[i + 1].r * scale, mat, group, {
      k,
      flags: tip ? KEEP : 0,
      // Ends get darker, which gives the mass depth.
      bias: (t) => {
        const along = (i + t) / n;
        return shine && along > 0.86 ? -1 : 0;
      },
    });
  }
}

/** The mass under the locks: a skull-cap with an opening for the face. */
function cap(gb, ctx, mat, { grow = 0.09, hairline = 0.42, ears = 0.12, nape = -0.5 } = {}) {
  const h = ctx.m.head;
  const { at, r } = SKULL;
  const c = add(ctx.J.head, apply(ctx.F.head, at.map((v) => v * h)));
  const [rx, ry, rz] = r.map((v) => v * (1 + grow) * h);
  ellipsoid(gb, c, ctx.F.head, [rx, ry, rz], mat, 30, {
    clip: (x, y, z) => (z > ears ? y < hairline : y < (z > -0.15 ? -0.12 : nape)),
    // A soft ring of light over the crown.
    bias: (x, y, z) => (y > 0.62 && y < 0.82 && z > -0.2 && x < 0.35 ? 1 : 0),
  });
}

/** Many locks side by side; group numbers follow the order so neighbours get a line between them. */
function fan(gb, ctx, mat, list, first) {
  list.forEach((spec, i) => drawLock(gb, ctx, strand(ctx, spec), mat, first + i, spec));
}

const range = (n, f) => Array.from({ length: n }, (_, i) => f(i, n > 1 ? i / (n - 1) : 0.5));

/** A fringe between two angles; `ends` gives each lock's end height in degrees. */
function fringe({ a = -52, b = 52, n = 6, to = 24, drift = 0, uneven = 7, seed = 1, r0 = 2.5, fat = 0.5 }) {
  return range(n, (i, t) => ({
    az: lerp(a, b, t), from: 80, to: to + (hash(seed + i) - 0.5) * uneven * 2, drift, lift: 0.07, end: 0.16, r0, r1: 0.6, fat, steps: 4,
  }));
}

/** Locks round the sides and back, from ear to ear. */
function curtain({ a = 72, n = 9, to = -20, hang = 0, r0 = 3, r1 = 1, fat = 0.5, uneven = 0, seed = 3, flare = 0, end = 0.12, wave = 0, curl = 0 }) {
  return range(n, (i, t) => ({
    az: lerp(a, 360 - a, t), from: 82, to: to + (hash(seed + i * 3) - 0.5) * uneven, lift: 0.05, end, r0, r1, fat, hang: hang * (1 + (hash(seed + i) - 0.5) * 0.18), flare, wave, curl,
  }));
}

const len = (max, value, label = 'Length') => ({ length: { label, min: 0.4, max, step: 0.05, value } });

/** Style id → {name, params, draw(gb, ctx, params, mats)}. mats: {main, tie}. */
export const HAIR = {
  short: {
    name: 'Short, side parting', params: len(1.6, 1),
    draw(gb, ctx, p, c) {
      cap(gb, ctx, c.main, { nape: -0.55 });
      fan(gb, ctx, c.main, curtain({ a: 66, n: 9, to: -14 - 14 * p.length, uneven: 10, r1: 0.8 }), 40);
      fan(gb, ctx, c.main, fringe({ a: 34, b: -56, n: 6, to: 25, drift: -16 }), 60);
    },
  },
  crop: {
    name: 'Cropped', params: {},
    draw(gb, ctx, p, c) {
      cap(gb, ctx, c.main, { grow: 0.07, hairline: 0.5, nape: -0.35 });
      // Short tufts all over keep it from looking like a bathing cap.
      fan(gb, ctx, c.main, curtain({ a: 70, n: 9, to: 6, uneven: 8, r0: 2.6, r1: 0.7, fat: 0, end: 0.08 }), 40);
      fan(gb, ctx, c.main, fringe({ a: -58, b: 58, n: 8, to: 40, uneven: 5, r0: 2, fat: 0.2, drift: 8 }), 60);
    },
  },
  bob: {
    name: 'Bob', params: len(1.5, 1),
    draw(gb, ctx, p, c) {
      cap(gb, ctx, c.main);
      fan(gb, ctx, c.main, curtain({ a: 58, n: 11, to: -8, hang: 6 * p.length, r0: 3.2, r1: 1.8, fat: 0.8, end: 0.16, curl: -0.5 }), 40);
      fan(gb, ctx, c.main, fringe({ n: 7, to: 24, uneven: 3 }), 60);
    },
  },
  long: {
    name: 'Long, straight', params: len(1.6, 1),
    draw(gb, ctx, p, c) {
      cap(gb, ctx, c.main);
      fan(gb, ctx, c.main, curtain({ a: 96, n: 9, to: -6, hang: 26 * p.length, r0: 3.2, r1: 1.2, fat: 1, end: 0.12 }), 40);
      // Two locks in front of the ears frame the face.
      fan(gb, ctx, c.main, [-1, 1].map((s) => ({ az: 68 * s, from: 62, to: -4, hang: 12 * p.length, r0: 2.6, r1: 0.7, fat: 0.4, lift: 0.06, end: 0.15 })), 56);
      fan(gb, ctx, c.main, fringe({ n: 6, to: 25, drift: 0, uneven: 6 }), 60);
    },
  },
  wavy: {
    name: 'Long, wavy', params: len(1.5, 1),
    draw(gb, ctx, p, c) {
      cap(gb, ctx, c.main, { grow: 0.12 });
      fan(gb, ctx, c.main, curtain({ a: 78, n: 9, to: -4, hang: 22 * p.length, r0: 3.4, r1: 1.4, fat: 1.4, end: 0.2, wave: 0.55, flare: 0.12 }), 40);
      fan(gb, ctx, c.main, [...fringe({ a: 8, b: 60, n: 3, to: 14, drift: 22, uneven: 4 }), ...fringe({ a: -8, b: -60, n: 3, to: 14, drift: -22, uneven: 4, seed: 9 })], 60);
    },
  },
  ponytail: {
    name: 'Ponytail', params: len(1.5, 1), colors: { tie: '#b8443c' },
    draw(gb, ctx, p, c) {
      cap(gb, ctx, c.main, { nape: -0.62, ears: 0.05 });
      const knot = onSkull(ctx, 180, 38, 0.22);
      const tail = { az: 180, from: 38, to: 18, lift: 0.3, end: 0.66, steps: 2, hang: 26 * p.length, r0: 2.6, r1: 1, fat: 2.9, flare: 0.1 };
      drawLock(gb, ctx, strand(ctx, tail), c.main, 50);
      ellipsoid(gb, ctx.view.point(knot), ctx.F.head, [2.5, 2.2, 1.6], c.tie, 52);
      fan(gb, ctx, c.main, [-1, 1].map((s) => ({ az: 62 * s, from: 58, to: -16, r0: 2, r1: 0.6, lift: 0.06, end: 0.14 })), 56);
      fan(gb, ctx, c.main, fringe({ a: -44, b: 50, n: 6, to: 25, drift: 10 }), 60);
    },
  },
  twintails: {
    name: 'Twin tails', params: len(1.6, 1), colors: { tie: '#c8506a' },
    draw(gb, ctx, p, c) {
      cap(gb, ctx, c.main, { nape: -0.62, ears: 0.05 });
      for (const s of [-1, 1]) {
        const az = 118 * s;
        drawLock(gb, ctx, strand(ctx, { az, from: 40, to: 22, lift: 0.22, end: 0.6, steps: 2, hang: 24 * p.length, r0: 2, r1: 0.7, fat: 2, flare: 0.16 }), c.main, 50 + s);
        ellipsoid(gb, ctx.view.point(onSkull(ctx, az, 38, 0.16)), ctx.F.head, [2.1, 2.1, 2.1], c.tie, 53 + s);
      }
      fan(gb, ctx, c.main, [-1, 1].map((s) => ({ az: 62 * s, from: 58, to: -22, r0: 2, r1: 0.6, lift: 0.06, end: 0.14 })), 56);
      fan(gb, ctx, c.main, fringe({ n: 7, to: 24, uneven: 4 }), 60);
    },
  },
  spiky: {
    name: 'Spiky', params: { length: { label: 'Spike length', min: 0.5, max: 1.6, step: 0.05, value: 1 } },
    draw(gb, ctx, p, c) {
      cap(gb, ctx, c.main, { grow: 0.1 });
      // Spikes leave the skull instead of following it, swept up and back.
      const spike = (az, el, l, r, lean) => {
        const from = onSkull(ctx, az, el, -0.05);
        const h = ctx.skel.frames.head;
        const dir = norm(add(sub(from, ctx.skel.joints.head), apply(h, [0, lean[0], lean[1]])));
        const mid = mad(from, dir, l * 0.55);
        const tip = add(mad(from, dir, l), apply(h, [0, 0.6, -1.4]));
        return [{ w: from, r }, { w: mid, r: r * 0.72 }, { w: tip, r: 0.5 }];
      };
      let g = 40;
      for (const [el, n, l, off] of [[8, 9, 6.5, 0], [34, 8, 7.5, 20], [60, 5, 7.5, 0]]) {
        for (let i = 0; i < n; i++) {
          const az = off + (i / n) * 360;
          const front = Math.abs(((az + 180) % 360) - 180) < 55;
          if (front && el < 30) continue;
          drawLock(gb, ctx, spike(az, el, l * p.length * (0.85 + 0.35 * hash(g)), 3.5, [el > 50 ? 5 : 0, front ? 0 : -4]), c.main, g++);
        }
      }
      fan(gb, ctx, c.main, fringe({ n: 5, to: 20, uneven: 9, r0: 2.9, seed: 5 }), 70);
      fan(gb, ctx, c.main, [-1, 1].map((s) => ({ az: 70 * s, from: 50, to: -20, r0: 2.2, r1: 0.6, lift: 0.08, end: 0.18 })), 76);
    },
  },
  shaggy: {
    name: 'Shaggy', params: len(1.6, 1),
    draw(gb, ctx, p, c) {
      cap(gb, ctx, c.main, { grow: 0.13 });
      fan(gb, ctx, c.main, curtain({ a: 60, n: 11, to: -10, hang: 7 * p.length, uneven: 20, r0: 3.1, r1: 0.6, end: 0.24, flare: 0.35, seed: 8 }), 40);
      fan(gb, ctx, c.main, fringe({ n: 6, to: 16, uneven: 12, drift: -8, seed: 21, r0: 2.8 }), 60);
    },
  },
  slick: {
    name: 'Swept back', params: len(1.5, 1),
    draw(gb, ctx, p, c) {
      cap(gb, ctx, c.main, { grow: 0.1, hairline: 0.52, ears: 0.02 });
      // Locks run from the forehead over the crown to the neck.
      const h = ctx.skel.frames.head;
      range(5, (i, t) => {
        const side = lerp(-0.8, 0.8, t);
        const pts = range(6, (j, u) => {
          const a = lerp(48, 205, u) * DEG;
          const x = side * lerp(0.75, 1, Math.sin(u * Math.PI)) * SKULL.r[0];
          const ring = Math.sqrt(Math.max(0.1, 1 - side * side * 0.8));
          const v = [x, SKULL.at[1] + Math.sin(a) * ring * SKULL.r[1] * 1.1, SKULL.at[2] + Math.cos(a) * ring * SKULL.r[2] * 1.12];
          return { w: add(ctx.skel.joints.head, apply(h, v.map((q) => q * ctx.m.head))), r: lerp(2, 3.3, Math.sin(u * 3)) * (u > 0.9 ? 0.5 : 1) };
        });
        drawLock(gb, ctx, pts, c.main, 40 + i);
      });
      fan(gb, ctx, c.main, curtain({ a: 110, n: 6, to: -20, hang: 5 * p.length, r0: 2.6, r1: 0.7, uneven: 8 }), 50);
    },
  },
  bun: {
    name: 'Bun', params: { length: { label: 'Bun size', min: 0.6, max: 1.5, step: 0.05, value: 1 } }, colors: { tie: '#d8b04a' },
    draw(gb, ctx, p, c) {
      cap(gb, ctx, c.main, { nape: -0.6, ears: 0.05 });
      const r = 4.6 * p.length;
      const knot = ctx.view.point(onSkull(ctx, 180, 52, 0.12 + r * 0.045));
      ellipsoid(gb, knot, ctx.F.head, [r, r * 0.92, r], c.main, 50, { bias: (x, y, z) => (Math.abs(Math.sin(x * 4 + y * 5)) > 0.93 ? -1 : 0) });
      ellipsoid(gb, ctx.view.point(onSkull(ctx, 180, 50, 0.06)), ctx.F.head, [r * 0.75, r * 0.6, r * 0.62], c.tie, 52);
      fan(gb, ctx, c.main, [-1, 1].map((s) => ({ az: 60 * s, from: 58, to: -26, r0: 1.8, r1: 0.5, lift: 0.06, end: 0.14 })), 56);
      fan(gb, ctx, c.main, [...fringe({ a: 6, b: 50, n: 3, to: 24, drift: 16, uneven: 4 }), ...fringe({ a: -6, b: -50, n: 3, to: 24, drift: -16, uneven: 4, seed: 9 })], 60);
    },
  },
  braid: {
    name: 'Braid', params: len(1.5, 1), colors: { tie: '#4a7ab0' },
    draw(gb, ctx, p, c) {
      cap(gb, ctx, c.main, { nape: -0.7, ears: 0.05 });
      const line = strand(ctx, { az: 180, from: 10, to: -28, lift: 0.1, end: 0.16, steps: 2, hang: 26 * p.length, r0: 2.4, r1: 1.4 });
      // Beads of hair, left and right in turn.
      const side = apply(ctx.skel.frames.head, [1, 0, 0]);
      const dense = [];
      for (let i = 0; i < line.length - 1; i++) for (let s = 0; s < 2; s++) dense.push(mix(line[i].w, line[i + 1].w, s / 2));
      dense.forEach((w, i) => {
        const r = lerp(2.7, 1.7, i / dense.length);
        const q = ctx.view.point(mad(w, side, (i % 2 ? 1 : -1) * 0.8));
        ellipsoid(gb, q, ctx.F.head, [r, r * 0.95, r * 0.9], c.main, 40 + (i % 12));
      });
      const e = line[line.length - 1].w;
      ellipsoid(gb, ctx.view.point(e), ctx.F.head, [1.7, 1.5, 1.7], c.tie, 53);
      drawLock(gb, ctx, [{ w: e, r: 1.5 }, { w: add(e, [0, -3.6, 0]), r: 0.6 }], c.main, 54);
      fan(gb, ctx, c.main, [-1, 1].map((s) => ({ az: 64 * s, from: 58, to: -18, r0: 2, r1: 0.6, lift: 0.06, end: 0.14 })), 56);
      fan(gb, ctx, c.main, fringe({ a: 40, b: -52, n: 6, to: 24, drift: -14 }), 60);
    },
  },
  curly: {
    name: 'Curly', params: { length: { label: 'Volume', min: 0.6, max: 1.5, step: 0.05, value: 1 } },
    draw(gb, ctx, p, c) {
      cap(gb, ctx, c.main, { grow: 0.16 });
      let g = 0;
      for (const [el, n] of [[78, 3], [48, 8], [18, 11], [-12, 10]]) {
        for (let i = 0; i < n; i++) {
          const az = (i / n) * 360 + el * 1.7;
          const front = Math.abs(((az + 540) % 360) - 180) < 58;
          if (front && el < 40) continue;
          const r = (3.1 + 0.9 * hash(g * 2)) * (0.8 + 0.2 * p.length);
          ellipsoid(gb, ctx.view.point(onSkull(ctx, az, el, 0.1 * p.length + 0.06 * hash(g))), ctx.F.head, [r, r, r], c.main, 40 + (g++ % 30));
        }
      }
      for (let i = 0; i < 5; i++) {
        const r = 2.4 + 0.5 * hash(i);
        ellipsoid(gb, ctx.view.point(onSkull(ctx, lerp(-52, 52, i / 4), 42 - 6 * (i % 2), 0.14)), ctx.F.head, [r, r, r], c.main, 75 + i);
      }
    },
  },
};
