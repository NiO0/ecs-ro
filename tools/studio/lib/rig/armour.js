// Armour, headgear, shields and held weapons.
import { add, apply, clamp, compose, euler, lerp, mad, mix, norm, smooth } from './vec.js';
import { blade, ellipsoid, KEEP, line, PATTERN, roundCone } from './raster.js';
import { drawHand, drawLimb, G, headPoint, limb, limbAt, SKULL } from './figure.js';
import { apart, choice, drawSleeves, drawTube, legPx, shoe, slider, torsoPx } from './cloth.js';

const SIDES = ['R', 'L'];

/** Rings of mail: a fixed pattern of pixels that moves with the chest, so it never crawls. */
function weave(gb, ctx, mat) {
  const [ox, oy] = [Math.round(ctx.J.chest[0]), Math.round(ctx.J.chest[1])];
  for (let y = gb.y0; y <= gb.y1; y++) {
    for (let x = gb.x0; x <= gb.x1; x++) {
      const i = y * gb.w + x;
      if (gb.mat[i] !== mat + 1) continue;
      const row = y - oy;
      const col = x - ox + (((row >> 1) & 1) ? 1 : 0);
      gb.flags[i] |= PATTERN;
      if ((row & 1) === 0 && (col & 1) === 0) gb.bias[i] -= 1;
      else if ((row & 1) && (col & 1)) gb.bias[i] += 1;
    }
  }
}

/** A plate over a shoulder: a dome with a second one peeping out below it. */
function shoulderPlate(gb, ctx, side, mats, { size = 1, lames = 1 } = {}) {
  const { m, skel, view } = ctx;
  const f = skel.frames['arm' + side];
  const s = skel.joints['shoulder' + side];
  const r = m.r.shoulder + 1.9 * size;
  const group = G.extra + (side === 'R' ? 0 : 4);
  const seen = view.frame(f);
  for (let i = lames; i >= 0; i--) {
    const c = view.point(add(s, apply(f, [0, 0.9 - i * 2.6 * size, 0])));
    ellipsoid(gb, c, seen, [r - i * 0.35, r * 0.82, r - i * 0.35], mats.main, group + i, {
      clip: (x, y) => y < -0.28,
      paint: (x, y) => (y < -0.02 ? mats.trim : mats.main),
    });
  }
}

export const ARMOUR = {
  leather: {
    name: 'Leather armour', slot: 'armour', rank: 50,
    params: { length: slider('Skirt length', 0, 0.45, 0.24), shoulders: choice('Shoulder caps', { yes: 'Yes', no: 'No' }) },
    colors: { main: { label: 'Leather', value: '#8c5a38', kind: 'leather' }, trim: { label: 'Edges', value: '#5a3a28', kind: 'leather' }, studs: { label: 'Studs, laces', value: '#d8c08a', kind: 'metal' } },
    draw(gb, ctx, p, c) {
      const edge = torsoPx(ctx, 1.8);
      drawTube(gb, ctx, {
        top: 0.965, bottom: 0.16, grow: () => 2, cols: 40,
        paint: (a, q) => {
          const front = apart(a, 0);
          if (q > 0.965 - 0.1 * Math.max(0, Math.cos(a)) ** 2) return -1;
          if (q > 0.965 - 0.1 * Math.max(0, Math.cos(a)) ** 2 - edge) return c.trim;
          // Laced down the front.
          if (front < 0.16) return Math.sin(q * 60) > 0.1 ? c.studs : c.trim;
          return c.main;
        },
        bias: (a) => (Math.abs(apart(a, 0) - 0.95) < 0.07 ? -1 : 0),
      });
      if (p.length > 0) {
        // Hanging straps.
        const n = 14;
        drawTube(gb, ctx, {
          top: 0.24, bottom: -p.length, grow: () => 2.1, flare: 2, cols: 56, group: G.extra + 9,
          paint: (a, q, inside, hem) => {
            const strap = ((a / (Math.PI * 2)) * n) % 1;
            if (q < 0.02 && strap < 0.16) return -1;
            return q > 0.15 || hem < 1.8 ? c.trim : c.main;
          },
          bias: (a) => (((a / (Math.PI * 2)) * n) % 1 > 0.82 ? -1 : 0),
        });
      }
      if (p.shoulders === 'yes') for (const s of SIDES) shoulderPlate(gb, ctx, s, c, { size: 0.75, lames: 0 });
    },
  },
  chainmail: {
    name: 'Chain mail', slot: 'armour', rank: 46,
    params: { length: slider('Skirt length', 0, 0.6, 0.3), sleeves: slider('Sleeves', 0, 0.94, 0.42) },
    colors: { main: { label: 'Rings', value: '#8d95a3', kind: 'metal' }, trim: { label: 'Edges', value: '#c2a45c', kind: 'metal' } },
    draw(gb, ctx, p, c) {
      const edge = torsoPx(ctx, 1.7);
      drawTube(gb, ctx, {
        top: 1.02, bottom: -p.length, grow: () => 1.7, flare: 2.5, folds: { n: 6, depth: 0.5 }, cols: 40,
        paint: (a, q, inside, hem) => {
          const top = 1 - 0.1 * Math.max(0, Math.cos(a)) ** 2;
          if (q > top) return -1;
          return q > top - edge || hem < 1.8 ? c.trim : c.main;
        },
      });
      drawSleeves(gb, ctx, { length: p.sleeves, grow: 1.4, cuff: 0.5, mat: c.main, trim: c.trim, trimPx: 1.7 });
      weave(gb, ctx, c.main);
    },
  },
  breastplate: {
    name: 'Breastplate', slot: 'armour', rank: 54,
    params: { length: slider('Hip plates', 0, 0.4, 0.2) },
    colors: { main: { label: 'Steel', value: '#a9b3c4', kind: 'metal' }, trim: { label: 'Rims', value: '#d0ab54', kind: 'metal' } },
    draw(gb, ctx, p, c) {
      const edge = torsoPx(ctx, 1.8);
      const top = (a) => 0.97 - 0.07 * Math.max(0, Math.cos(a)) ** 2;
      if (p.length > 0) {
        const n = 5; // overlapping plates round the hips
        drawTube(gb, ctx, {
          top: 0.3, bottom: -p.length, grow: (a, q) => 2.4 + 0.8 * ((clamp(0.3 - q, 0, 1) * n) % 1), flare: 2.5, cols: 46, group: G.extra + 9,
          paint: (a, q) => {
            const side = apart(a, 0);
            if (q < -p.length * lerp(0.45, 1, smooth(0.15, 0.7, side) * smooth(0.1, 0.6, Math.PI - side))) return -1;
            return c.main;
          },
          bias: (a, q) => ((clamp(0.3 - q, 0, 1) * n) % 1 > 0.7 ? -1 : 0),
        });
      }
      drawTube(gb, ctx, {
        top: 0.98, bottom: 0.3, cols: 44, grow: (a, q) => 2.3 + 0.9 * Math.max(0, Math.cos(a)) * smooth(0.4, 0.7, q),
        paint: (a, q) => (q > top(a) ? -1 : q > top(a) - edge || q < 0.3 + edge ? c.trim : c.main),
        // A ridge down the middle: bright on the lit side, dark on the other.
        bias: (a, q) => {
          const d = ((a + Math.PI) % (Math.PI * 2)) - Math.PI;
          return q < 0.86 && d > 0 && d < 0.2 ? -1 : q < 0.86 && d <= 0 && d > -0.2 ? 1 : 0;
        },
      });
      drawTube(gb, ctx, { top: 1.08, bottom: 0.97, cols: 26, grow: () => 1.7, group: G.extra + 10, mat: c.trim });
    },
  },
  pauldrons: {
    name: 'Pauldrons', slot: 'shoulders', rank: 58,
    params: { size: slider('Size', 0.6, 1.8, 1.05), lames: { label: 'Extra plates', min: 0, max: 2, step: 1, value: 1 } },
    colors: { main: { label: 'Steel', value: '#a9b3c4', kind: 'metal' }, trim: { label: 'Rims', value: '#d0ab54', kind: 'metal' } },
    draw(gb, ctx, p, c) {
      for (const s of SIDES) shoulderPlate(gb, ctx, s, c, p);
    },
  },
  gauntlets: {
    name: 'Gauntlets', slot: 'hands', rank: 56,
    params: { length: slider('Length', 0.15, 0.48, 0.36), flare: slider('Flare', 0, 1, 0.5) },
    colors: { main: { label: 'Steel', value: '#a9b3c4', kind: 'metal' }, trim: { label: 'Rims', value: '#d0ab54', kind: 'metal' }, glove: { label: 'Glove', value: '#6a5444', kind: 'leather' } },
    draw(gb, ctx, p, c) {
      const t0 = 1 - p.length;
      const rim = 2 / (ctx.m.arm / ctx.m.stretch);
      for (const s of SIDES) {
        const g = G['arm' + s];
        drawHand(gb, ctx, s, c.glove, g + 8, { grow: 0.6 });
        drawLimb(gb, limb(ctx, 'arm', s), g, {
          t0, round0: false, t1: 0.97, round1: false, cuts: [t0 + 0.12], grow: (t) => 1.7 + p.flare * 2 * smooth(t0 + 0.2, t0, t),
          paint: (t) => (t < t0 + rim ? c.trim : c.main),
        });
      }
    },
  },
  greaves: {
    name: 'Greaves', slot: 'feet', rank: 32,
    params: { height: slider('Height', 0.4, 1, 0.8), knees: choice('Knee plates', { yes: 'Yes', no: 'No' }) },
    colors: { main: { label: 'Steel', value: '#a9b3c4', kind: 'metal' }, trim: { label: 'Rims', value: '#d0ab54', kind: 'metal' }, sole: { label: 'Sole', value: '#4a4148', kind: 'leather' } },
    draw(gb, ctx, p, c) {
      const t0 = 1 - 0.5 * p.height;
      const rim = legPx(ctx, 1.8);
      for (const s of SIDES) {
        const g = G['leg' + s];
        const leg = limb(ctx, 'leg', s);
        drawLimb(gb, leg, g, { t0, round0: false, grow: () => 1.7, paint: (t) => (t < t0 + rim ? c.trim : c.main), bias: (t) => (t > 0.91 && t < 0.935 ? -1 : 0) });
        shoe(gb, ctx, s, g, c.main, c.sole, 1.1);
        if (p.knees === 'yes') {
          const { joints, frames } = ctx.skel;
          const fwd = norm(mix(frames['foot' + s][2], [0, 0.4, 0], 0.2));
          const k = ctx.view.point(mad(joints['knee' + s], fwd, 1.5));
          ellipsoid(gb, k, ctx.F['foot' + s], [ctx.m.r.knee + 1.1, ctx.m.r.knee + 1.2, ctx.m.r.knee + 1], c.main, g + 12, {
            clip: (x, y, z) => z < -0.1, paint: (x, y) => (x * x + y * y > 0.62 ? c.trim : c.main),
          });
        }
      }
    },
  },
};

/** Skull-shaped things: centre and radii in canvas pixels for a hat `grow` head heights larger. */
function headShell(ctx, grow, up = 0) {
  return { c: headPoint(ctx, [SKULL.at[0], SKULL.at[1] + up, SKULL.at[2]]), r: SKULL.r.map((v) => (v + grow) * ctx.m.head) };
}

/** < 1 inside the hole a face looks out of, in skull units. */
const hoodOpening = (x, y) => (x * x) / 0.5 + ((y + 0.28) * (y + 0.28)) / 0.62;

export const HEADGEAR = {
  hood: {
    name: 'Hood', slot: 'headgear', rank: 84, split: true,
    params: { point: slider('Point', 0, 1, 0.4), mantle: slider('Shoulder cape', 0, 1, 0.6) },
    colors: { main: { label: 'Cloth', value: '#5a5470' }, trim: { label: 'Edge', value: '#8a80a4' }, lining: { label: 'Lining', value: '#34304a' } },
    hides: () => (x, y, z) => z < 0.1 || hoodOpening(x, y) > 1.1,
    draw(gb, ctx, p, c) {
      const { c: at, r } = headShell(ctx, 0.11, -0.01);
      const face = hoodOpening;
      ellipsoid(gb, at, ctx.F.head, [r[0], r[1] * 1.03, r[2]], c.main, 30, {
        shell: true, clip: (x, y, z) => (z > 0.1 && face(x, y) < 1) || y < -0.93,
        paint: (x, y, z) => (z > 0 && face(x, y) < 1.42 ? c.trim : c.main),
        bias: (x, y, z) => (z < 0.3 && Math.abs(x) < 0.05 ? -1 : 0),
      });
      if (p.point > 0) {
        roundCone(gb, headPoint(ctx, [0, 0.34, -0.3]), headPoint(ctx, [0, 0.34 - 0.1 * p.point, -0.42 - 0.42 * p.point]), 0.2 * ctx.m.head, 0.05 * ctx.m.head, c.main, 30, { k: 3 });
      }
      // The neck of the hood, down onto the shoulders.
      drawTube(gb, ctx, { top: 1.16, bottom: lerp(0.97, 0.74, p.mantle), cols: 30, group: 31, grow: (a, q) => 2.7 + 2 * smooth(1.05, 0.8, q) + 1.2 * smooth(1.0, 1.15, q), mat: c.main,
        paint: (a, q) => (q < lerp(0.97, 0.74, p.mantle) + torsoPx(ctx, 1.8) ? c.trim : c.main) });
    },
  },
  helmet: {
    name: 'Helmet', slot: 'headgear', rank: 86, split: true,
    params: { style: choice('Style', { open: 'Open', winged: 'Winged', closed: 'Closed visor', crest: 'Crested' }) },
    colors: { main: { label: 'Steel', value: '#a4adbf', kind: 'metal' }, trim: { label: 'Rims', value: '#d0ab54', kind: 'metal' }, plume: { label: 'Plume', value: '#b03a40' }, wings: { label: 'Wings', value: '#e6ddcc' }, slit: { label: 'Visor slit', value: '#231f2e', kind: 'flat' } },
    hides: (ctx, p) => (p.style === 'closed' ? (x, y, z) => y > -0.75 || z > 0 : (x, y) => y > -0.12 || (y > -0.5 && Math.abs(x) > 0.9)),
    draw(gb, ctx, p, c) {
      const { c: at, r } = headShell(ctx, 0.1);
      const f = ctx.F.head;
      const closed = p.style === 'closed';
      const brow = 0.2;
      ellipsoid(gb, at, f, r, c.main, 30, {
        clip: (x, y, z) => (closed ? y < -0.86 : z > 0.05 ? y < brow : y < -0.55),
        paint: (x, y, z) => {
          if (closed) {
            const side = Math.abs(x);
            if (z > 0.2 && side > 0.09 && side < 0.74 && Math.abs(y + 0.1) < 0.09) return c.slit;
            // Breathing holes, and rims round the slit.
            if (z > 0.2 && side > 0.16 && side < 0.5 && y < -0.42 && y > -0.7 && Math.sin(x * 24) > 0.2) return c.slit;
            return (side < 0.08 && z > -0.2) || (z > 0.1 && Math.abs(y + 0.1) < 0.19) ? c.trim : c.main;
          }
          return (z > 0.05 ? y < brow + 0.17 : y < -0.4) || (Math.abs(x) < 0.09 && y > brow) ? c.trim : c.main;
        },
      });
      if (!closed) {
        for (const s of [-1, 1]) {
          // Cheek guards.
          roundCone(gb, headPoint(ctx, [s * 0.47, 0.06, 0.06]), headPoint(ctx, [s * 0.42, -0.26, 0.18]), 0.115 * ctx.m.head, 0.075 * ctx.m.head, c.main, 32 + s, { k: 1 });
        }
      }
      if (p.style === 'winged') {
        for (const s of [-1, 1]) {
          // Three feathers, the front one longest.
          for (let i = 2; i >= 0; i--) {
            const root = [s * 0.5, 0.06 + i * 0.03, -0.02 - i * 0.05];
            const tip = [s * (0.6 + i * 0.07), 0.74 - i * 0.2, -0.3 - i * 0.14];
            const bow = [s * (0.7 + i * 0.06), 0.4 - i * 0.12, -0.1 - i * 0.1];
            const h = ctx.m.head;
            roundCone(gb, headPoint(ctx, root), headPoint(ctx, bow), 0.09 * h, 0.12 * h, c.wings, 40 + i + (s > 0 ? 3 : 0), { k: 1 });
            roundCone(gb, headPoint(ctx, bow), headPoint(ctx, tip), 0.12 * h, 0.04 * h, c.wings, 40 + i + (s > 0 ? 3 : 0), { k: 1, flags: KEEP });
          }
        }
      } else if (p.style === 'crest') {
        const pts = [[0, 0.5, 0.36], [0, 0.72, 0.14], [0, 0.74, -0.16], [0, 0.56, -0.48], [0, 0.24, -0.68], [0, -0.1, -0.76]];
        for (let i = 0; i + 1 < pts.length; i++) roundCone(gb, headPoint(ctx, pts[i]), headPoint(ctx, pts[i + 1]), 0.1 * ctx.m.head, (i === pts.length - 2 ? 0.04 : 0.1) * ctx.m.head, c.plume, 40, { k: 1, bias: (t) => ((i + t) % 0.5 < 0.14 ? -1 : 0) });
      }
    },
  },
  hat: {
    name: 'Hat', slot: 'headgear', rank: 86, split: true,
    params: { style: choice('Style', { wizard: 'Pointed', wide: 'Wide brim', cap: 'Cap', beret: 'Beret' }), size: slider('Size', 0.7, 1.4, 1) },
    colors: { main: { label: 'Cloth', value: '#4a4488' }, trim: { label: 'Band', value: '#e0bc5a' }, feather: { label: 'Feather', value: '#e8e4dc' } },
    hides: (ctx, p) => (p.style === 'beret' ? (x, y) => y > 0.6 : (x, y) => y > 0.42),
    draw(gb, ctx, p, c) {
      const h = ctx.m.head;
      const f = ctx.F.head;
      const k = p.size;
      const at = (x, y, z) => headPoint(ctx, [x, y, z]);
      if (p.style === 'wizard' || p.style === 'wide') {
        const low = 0.3;
        const brim = (p.style === 'wide' ? 0.92 : 0.84) * k * h;
        // Tipped up in front, or from above it would hide the eyes.
        const tipped = ctx.view.frame(compose(ctx.skel.frames.head, euler(-13, 0, 0)));
        ellipsoid(gb, at(0, low, -0.06), tipped, [brim, 0.075 * h, brim * 0.94], c.main, 30, { paint: (x, y, z) => (x * x + z * z > 0.84 ? c.trim : c.main) });
        if (p.style === 'wizard') {
          // Leans back and folds over near the tip.
          const pts = [[0, low, -0.03, 0.46], [0, low + 0.24, -0.08, 0.36], [0, low + 0.5, -0.18, 0.23], [0.03, low + 0.68 * k, -0.38 * k, 0.13], [0.08, low + 0.7 * k, -0.68 * k, 0.05]];
          for (let i = 0; i + 1 < pts.length; i++) {
            const [a, b] = [pts[i], pts[i + 1]];
            roundCone(gb, at(a[0], a[1], a[2]), at(b[0], b[1], b[2]), a[3] * h, b[3] * h, c.main, 31, { k: 1.5, paint: i === 0 ? (t) => (t < 0.62 && t > 0.02 ? c.trim : c.main) : null, bias: (t) => (i > 0 && t < 0.12 ? -1 : 0) });
          }
        } else {
          ellipsoid(gb, at(0, low + 0.06, 0), f, [0.47 * h, 0.44 * h, 0.47 * h], c.main, 31, { clip: (x, y) => y < -0.05, paint: (x, y) => (y < 0.36 ? c.trim : c.main) });
          const quill = [[0.44, low + 0.16, 0.12], [0.56, low + 0.44, -0.14], [0.56, low + 0.6, -0.5], [0.46, low + 0.52, -0.84]];
          for (let i = 0; i < 3; i++) roundCone(gb, at(...quill[i]), at(...quill[i + 1]), (0.05 + 0.03 * i) * h, (i === 2 ? 0.03 : 0.08 + 0.03 * i) * h, c.feather, 32, { k: 1, flags: KEEP });
        }
      } else if (p.style === 'cap') {
        const { c: o, r } = headShell(ctx, 0.09 * k);
        ellipsoid(gb, o, f, [r[0], r[1] * 1.02, r[2]], c.main, 30, { clip: (x, y) => y < 0.3, paint: (x, y) => (y < 0.45 ? c.trim : c.main) });
        ellipsoid(gb, at(0, 0.18, 0.42), f, [0.36 * h, 0.05 * h, 0.26 * h], c.trim, 31, { clip: (x, y, z) => z < -0.2 });
      } else {
        ellipsoid(gb, at(-0.1, 0.36, -0.06), f, [0.62 * k * h, 0.21 * k * h, 0.58 * k * h], c.main, 31);
        const { c: o, r } = headShell(ctx, 0.07);
        ellipsoid(gb, o, f, r, c.trim, 30, { clip: (x, y) => y < 0.34 || y > 0.62 });
        roundCone(gb, at(-0.1, 0.55, -0.06), at(-0.1, 0.66, -0.08), 0.05 * h, 0.04 * h, c.trim, 32, { flags: KEEP });
      }
    },
  },
};

const HAND = choice('Hand', { R: 'Right', L: 'Left' });

/** The held end and direction of a weapon: `at(d)` = a point d px along it from the fist. */
function held(ctx, side, upright = false) {
  const c = ctx.J['hand' + side];
  const ease = upright && ctx.pose.carry;
  const out = side === 'R' ? -0.12 : 0.12;
  const axis = ease ? ctx.view.dir(norm(apply(ctx.skel.frames.pelvis, [out, 1, 0.16]))) : ctx.F['hand' + side][1];
  return { c, axis, at: (d) => mad(c, axis, d) };
}

/** A short bar across a weapon, seen side-on whatever the view. */
function crossbar(gb, h, d, half, r, mat, group) {
  const [x, y] = h.axis;
  const l = Math.hypot(x, y) || 1;
  const p = h.at(d);
  const s = [-y / l, x / l, 0.05];
  roundCone(gb, mad(p, s, -half), mad(p, s, half), r, r, mat, group, { flags: KEEP });
}

export const HELD = {
  sword: {
    name: 'Sword', slot: 'weapon', rank: 92, split: true,
    params: { hand: HAND, length: slider('Length (px)', 18, 44, 28, 1), width: slider('Width', 0.7, 1.8, 1) },
    colors: { main: { label: 'Blade', value: '#c3ccdc', kind: 'metal' }, guard: { label: 'Guard', value: '#d0a648', kind: 'metal' }, grip: { label: 'Grip', value: '#6a3e34', kind: 'leather' } },
    draw(gb, ctx, p, c) {
      const h = held(ctx, p.hand);
      blade(gb, h.at(4), h.at(4 + p.length), 2.3 * p.width, 1.9 * p.width, c.main, 30, { point: 6 });
      roundCone(gb, h.at(-3.6), h.at(3.6), 1.15, 1.15, c.grip, 31, { flags: KEEP });
      crossbar(gb, h, 4, 4.2, 1.15, c.guard, 32);
      ellipsoid(gb, h.at(-4.6), ctx.F.pelvis, [1.6, 1.6, 1.6], c.guard, 33, { flags: KEEP });
    },
  },
  dagger: {
    name: 'Dagger', slot: 'weapon', rank: 92, split: true,
    params: { hand: HAND, length: slider('Length (px)', 8, 20, 13, 1) },
    colors: { main: { label: 'Blade', value: '#c8d0de', kind: 'metal' }, guard: { label: 'Guard', value: '#8a8f9c', kind: 'metal' }, grip: { label: 'Grip', value: '#4a3a4e', kind: 'leather' } },
    draw(gb, ctx, p, c) {
      const h = held(ctx, p.hand);
      blade(gb, h.at(3.2), h.at(3.2 + p.length), 2, 1.6, c.main, 30, { point: 5 });
      roundCone(gb, h.at(-3), h.at(3), 1.1, 1.1, c.grip, 31, { flags: KEEP });
      crossbar(gb, h, 3.2, 2.6, 1, c.guard, 32);
    },
  },
  rod: {
    name: 'Rod', slot: 'weapon', rank: 92, split: true,
    params: { hand: HAND, length: slider('Length (px)', 24, 70, 46, 1), top: choice('Head', { crystal: 'Crystal', orb: 'Orb and ring', hook: 'Crook' }) },
    colors: { main: { label: 'Wood', value: '#8a6444', kind: 'leather' }, trim: { label: 'Fittings', value: '#d8b254', kind: 'metal' }, gem: { label: 'Gem', value: '#58b4d8', kind: 'metal' } },
    draw(gb, ctx, p, c) {
      const h = held(ctx, p.hand, true);
      const low = -p.length * 0.42;
      const high = p.length * 0.58;
      roundCone(gb, h.at(low), h.at(high), 1.2, 1.5, c.main, 30, { flags: KEEP, k: 1 });
      ellipsoid(gb, h.at(low), ctx.F.pelvis, [1.6, 1.6, 1.6], c.trim, 31, { flags: KEEP });
      const [x, y] = h.axis;
      const l = Math.hypot(x, y) || 1;
      const side = [-y / l, x / l, 0];
      if (p.top === 'crystal') {
        crossbar(gb, h, high, 2.6, 1.2, c.trim, 32);
        roundCone(gb, h.at(high + 2), h.at(high + 5), 2.2, 2.7, c.gem, 33, { k: 1, flags: KEEP });
        roundCone(gb, h.at(high + 5), h.at(high + 10), 2.7, 0.6, c.gem, 33, { k: 1, flags: KEEP });
      } else if (p.top === 'orb') {
        const o = h.at(high + 5.5);
        const n = 14;
        for (let i = 0; i < n; i++) {
          const point = (j) => {
            const a = (j / n) * Math.PI * 2;
            return add(o, add(side.map((v) => v * Math.sin(a) * 5.2), h.axis.map((v) => v * -Math.cos(a) * 5.2)));
          };
          roundCone(gb, point(i), point(i + 1), 1, 1, c.trim, 32, { flags: KEEP, k: 0.5 });
        }
        ellipsoid(gb, o, ctx.F.pelvis, [2.9, 2.9, 2.9], c.gem, 33);
      } else {
        let last = h.at(high);
        for (let i = 1; i <= 7; i++) {
          const a = (i / 7) * 4.4;
          const next = add(h.at(high + 4.2 * Math.sin(a)), side.map((v) => v * 4.2 * (1 - Math.cos(a))));
          roundCone(gb, last, next, 1.4, 1.3, c.main, 30, { flags: KEEP, k: 1 });
          last = next;
        }
      }
    },
  },
  bow: {
    name: 'Bow', slot: 'weapon', rank: 92, split: true,
    params: { hand: { ...HAND, value: 'L' }, length: slider('Length (px)', 26, 60, 42, 1) },
    colors: { main: { label: 'Wood', value: '#9a6a3c', kind: 'leather' }, grip: { label: 'Grip', value: '#5a3a34', kind: 'leather' }, string: { label: 'String', value: '#e8e0cc', kind: 'flat' }, arrow: { label: 'Arrow', value: '#d8c49a', kind: 'flat' } },
    draw(gb, ctx, p, c) {
      const h = held(ctx, p.hand, true);
      const other = p.hand === 'L' ? 'R' : 'L';
      const half = p.length / 2;
      // The bow opens towards the archer: back along the forearm.
      const back = ctx.pose.carry ? ctx.F.pelvis[2].map((v) => -v) : ctx.F['hand' + p.hand][2].map((v) => -v);
      const drawnBow = ctx.pose.nock;
      const bendBy = drawnBow ? 9 : 6;
      const curve = (t) => add(h.at(t * half), back.map((v) => v * (bendBy * t * t - (Math.abs(t) > 0.8 ? (Math.abs(t) - 0.8) * 9 : 0))));
      const n = 5;
      for (const s of [-1, 1]) {
        for (let i = 0; i < n; i++) {
          roundCone(gb, curve((s * i) / n), curve((s * (i + 1)) / n), lerp(1.7, 0.9, i / n), lerp(1.7, 0.9, (i + 1) / n), c.main, 30, { k: 1, flags: KEEP });
        }
      }
      roundCone(gb, h.at(-2.6), h.at(2.6), 1.9, 1.9, c.grip, 31, { flags: KEEP });
      const nock = drawnBow ? ctx.J['hand' + other] : mix(curve(-0.97), curve(0.97), 0.5);
      line(gb, curve(-0.97), nock, c.string, 32);
      line(gb, nock, curve(0.97), c.string, 32);
      if (drawnBow) {
        const tip = add(h.c, ctx.F['hand' + p.hand][2].map((v) => v * 8));
        line(gb, nock, tip, c.arrow, 33);
        line(gb, add(nock, [0, 1, 0]), add(tip, [0, 1, 0]), c.grip, 33);
      }
    },
  },
  shield: {
    name: 'Shield', slot: 'shield', rank: 94, split: true,
    params: { hand: { ...HAND, value: 'L' }, style: choice('Shape', { round: 'Round', kite: 'Kite' }), size: slider('Size', 0.6, 1.6, 1) },
    colors: { main: { label: 'Face', value: '#4a6aa8' }, trim: { label: 'Rim, boss', value: '#c8ccd8', kind: 'metal' } },
    draw(gb, ctx, p, c) {
      const { skel, view } = ctx;
      const sign = p.hand === 'L' ? 1 : -1;
      const arm = limb(ctx, 'arm', p.hand);
      const at = limbAt(arm, 0.86).w;
      // It faces out and forward, and hangs upright.
      const chest = skel.frames.chest;
      const fwd = norm(add(apply(chest, [sign * 0.75, 0, 0.8]), [0, 0.12, 0]));
      const up = norm(mad(chest[1], fwd, -(chest[1][0] * fwd[0] + chest[1][1] * fwd[1] + chest[1][2] * fwd[2])));
      const right = [up[1] * fwd[2] - up[2] * fwd[1], up[2] * fwd[0] - up[0] * fwd[2], up[0] * fwd[1] - up[1] * fwd[0]];
      const f = view.frame([right, up, fwd]);
      const o = view.point(mad(at, fwd, 3.4));
      const r = 10 * p.size;
      if (p.style === 'round') {
        ellipsoid(gb, o, f, [r, r, 2.6], c.main, 30, { paint: (x, y) => (Math.hypot(x, y) > 0.8 ? c.trim : c.main) });
      } else {
        // A shield narrowing to a point.
        const wide = (y) => (y > 0 ? 1 : Math.sqrt(Math.max(0, 1 - (y * y) / 1.0)));
        ellipsoid(gb, o, f, [r * 0.98, r * 1.42, 2.8], c.main, 30, {
          clip: (x, y) => y > 0.62 || Math.abs(x) > 0.82 * wide(y),
          paint: (x, y) => (y > 0.48 || Math.abs(x) > 0.82 * wide(y) - 0.17 || Math.abs(x) < 0.09 ? c.trim : c.main),
        });
      }
      ellipsoid(gb, mad(o, f[2], 2), f, [2.8 * p.size, 2.8 * p.size, 2], c.trim, 31);
    },
  },
};
