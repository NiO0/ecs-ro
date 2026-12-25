// Cut and sewn things: shirts, tunics, robes, dresses, trousers, skirts, capes, belts, footwear and gloves.
//
// Everything on the trunk is one tube, from the neck down over the torso and on round both legs. A
// place on it is (a, q): a = angle round the body (0 front, growing to the character's left), and q
// = 1 at the neck, 0.4 at the waist, 0 at the hip joints, then down to -1 at the ankles.
import { add, apply, clamp, cross, dot, lerp, mad, mix, norm, smooth, sub } from './vec.js';
import { ellipsoid, gridMesh } from './raster.js';
import { drawFoot, drawHand, drawLimb, G, limb, limbAt, sectionAt, spineAt, torsoSections } from './figure.js';

const TAU = Math.PI * 2;
const SIDES = ['R', 'L'];

/**
 * The tube's points. `top`, `bottom` in q. `grow(a, q)` px outside the body; `flare` px wider at the
 * hem; `folds` {n, depth} pleats that deepen downwards; `swing` how much it follows the pose's swing;
 * `from`, `to` angles for open shapes (capes, coats); `hang`: true = falls straight down from the
 * hips instead of following the legs (capes).
 */
export function tubeGrid(ctx, { top = 0.95, bottom = -0.4, grow = () => 1, flare = 0, folds = null, swing = 1, from = 0, to = TAU, cols = 30, hang = false, foldTop = 0.12 }) {
  const { m, skel, view } = ctx;
  const wrap = to - from > TAU - 0.01;
  const sections = torsoSections(m);
  const qs = [];
  const torsoRows = Math.max(2, Math.round((top - Math.max(0.02, bottom)) * 13));
  for (let i = 0; i <= torsoRows; i++) qs.push(lerp(top, Math.max(0.02, bottom), i / torsoRows));
  if (bottom < 0) {
    const n = Math.max(2, Math.round(-bottom * 11));
    for (let i = 1; i <= n; i++) qs.push((bottom * i) / n);
  }
  const rows = qs.length;
  const pts = new Float32Array(rows * cols * 3);
  const legs = SIDES.map((s) => limb(ctx, 'leg', s));
  const [swingLeft, swingForward] = skel.pose.swing;
  const fp = skel.frames.pelvis;
  const down = skel.lying ? apply(fp, [0, -1, 0]) : [0, -1, 0];
  const hem = -bottom;
  const angle = (c) => from + (to - from) * (c / (wrap ? cols : cols - 1));
  const world = new Float32Array(rows * cols * 3); // the points again, in character space
  const sins = Float32Array.from({ length: cols }, (_, c) => Math.sin(angle(c)));
  const coss = Float32Array.from({ length: cols }, (_, c) => Math.cos(angle(c)));
  // Rounds the oval off to a slightly square shape, like a chest.
  const square = sins.map((s, c) => (Math.abs(s) ** 2.3 + Math.abs(coss[c]) ** 2.3) ** (-1 / 2.3));
  let last = null; // radii of the row above: cloth never tucks in under itself
  let floorBack = 0;
  // Standing cloth hangs down from a lifted knee instead of following the shin back under it.
  const drapes = !hang && !skel.lying && skel.pose.root[1] > -0.5;
  const left0 = norm([fp[0][0], 0, fp[0][2]]);
  const ahead0 = [-left0[2], 0, left0[0]];
  const [px, , pz] = skel.joints.pelvis;
  const outs = new Float32Array(cols); // how far out the row above reached
  for (let r = 0; r < rows; r++) {
    const q = qs[r];
    const q0 = r ? qs[r - 1] : q; // the row above
    const radii = new Float32Array(cols);
    let centre;
    let X;
    let Z;
    if (q > 0) {
      const { p, f } = spineAt(ctx, q);
      const [rx, front, back] = sectionAt(sections, q);
      centre = p;
      X = f[0];
      Z = f[2];
      // Towards the hips the trunk widens into the thighs.
      const thigh = smooth(0.22, 0, q) * 1.4;
      for (let c = 0; c < cols; c++) {
        const a = angle(c);
        const cos = coss[c];
        const ex = sins[c] * (rx + thigh);
        const ez = cos * ((cos > 0 ? front : back) + thigh * 0.4);
        radii[c] = Math.sqrt(ex * ex + ez * ez) * square[c] + grow(a, q);
      }
    } else {
      const s = -q;
      const at = legs.map((l) => limbAt(l, Math.max(0.02, s)));
      const ahead = legs.map((l) => limbAt(l, Math.min(1, s + 0.12)));
      if (hang) {
        centre = mad(skel.joints.pelvis, down, s * m.leg);
        X = norm(sub(fp[0], [0, fp[0][1], 0]));
        Z = skel.lying ? fp[2] : norm(cross(X, [0, 1, 0]));
        if (skel.lying) X = fp[0];
      } else {
        centre = mix(at[0].w, at[1].w, 0.5);
        const d = norm(mix(sub(ahead[0].w, at[0].w), sub(ahead[1].w, at[1].w), 0.5));
        // Hanging cloth keeps its rings nearly level; only trouser-like cloth would tilt with the shins.
        const axis = s > 0.9 ? [0, -1, 0] : drapes ? norm(mix(d, [0, -1, 0], 0.75)) : d;
        X = norm(mad(fp[0], axis, -dot(fp[0], axis)));
        Z = norm(cross(X, axis.map((v) => -v)));
      }
      const fall = hem > 0 ? s / hem : 0;
      // Each leg as seen in the ring's own axes: [left, forward, thickness].
      const holds = [];
      for (const l of at) {
        const off = sub(l.w, centre);
        // A raised or folded leg doesn't hold a cape out.
        if (!hang || Math.abs(off[1]) <= 8) holds.push([dot(X, off), dot(Z, off), l.r]);
      }
      for (let c = 0; c < cols; c++) {
        let reach = 0;
        for (const [left, ahead, r] of holds) reach = Math.max(reach, sins[c] * left + coss[c] * ahead + r);
        radii[c] = reach + grow(angle(c), q) + flare * fall;
      }
      if (last) for (let c = 0; c < cols; c++) radii[c] = Math.max(radii[c], last[c] * 0.975 + (flare > 0 ? flare / 12 : 0));
      const k = swing * fall * fall * hem * 11;
      centre = add(centre, [swingLeft * k, 0, 0]);
      centre = mad(centre, Z, swingForward * k);
    }
    // Neighbouring points share their pull, like cloth does.
    const soft = radii.slice();
    for (let c = 0; c < cols; c++) {
      const l = wrap ? (c + cols - 1) % cols : Math.max(0, c - 1);
      const n = wrap ? (c + 1) % cols : Math.min(cols - 1, c + 1);
      soft[c] = Math.max(radii[c] * 0.96, radii[c] * 0.5 + (radii[l] + radii[n]) * 0.25);
    }
    last = soft;
    const start = foldTop;
    const fall = clamp((start - q) / (start + Math.max(0.25, hem)), 0, 1);
    for (let c = 0; c < cols; c++) {
      const a = angle(c);
      const pleat = folds ? folds.depth * fall * Math.cos(a * folds.n + (folds.turn ?? 0)) : 0;
      const d = soft[c] + pleat;
      const [left, ahead] = [sins[c] * d, coss[c] * d];
      let w = [centre[0] + X[0] * left + Z[0] * ahead, centre[1] + X[1] * left + Z[1] * ahead, centre[2] + X[2] * left + Z[2] * ahead];
      if (drapes && q < 0) {
        const [ox, oz] = [sins[c] * left0[0] + coss[c] * ahead0[0], sins[c] * left0[2] + coss[c] * ahead0[2]];
        const out = (w[0] - px) * ox + (w[2] - pz) * oz;
        const least = outs[c] - 0.22 * (q0 - q) * m.leg;
        if (q0 <= 0 && out < least) w = [w[0] + ox * (least - out), w[1], w[2] + oz * (least - out)];
        outs[c] = q0 <= 0 ? Math.max(out, least) : out;
      }
      if (w[1] < 0.8) {
        floorBack = Math.min(9, (0.8 - w[1]) * 0.7);
        w = hang ? [w[0], 0.8, w[2] - (skel.lying ? 0 : floorBack)] : [w[0], 0.8, w[2]];
      }
      world.set(w, (r * cols + c) * 3);
      pts.set(view.point(w), (r * cols + c) * 3);
    }
  }
  // How far each point is from the lower edge, along the cloth: trims keep their width however it falls.
  const toHem = new Float32Array(rows * cols);
  for (let i = (rows - 1) * cols - 1; i >= 0; i--) {
    const [a, b] = [i * 3, (i + cols) * 3];
    toHem[i] = toHem[i + cols] + Math.hypot(world[a] - world[b], world[a + 1] - world[b + 1], world[a + 2] - world[b + 2]);
  }
  const hemAt = (u, v) => {
    const y = clamp(v, 0, 1) * (rows - 1);
    const r = Math.min(rows - 2, Math.floor(y));
    const c = Math.min(cols - 1, Math.round(u * (wrap ? cols : cols - 1)) % cols);
    return lerp(toHem[r * cols + c], toHem[(r + 1) * cols + c], y - r);
  };
  return { pts, rows, cols, wrap, hemAt, angle: (u) => from + (to - from) * u, qAt: (v) => {
    const f = clamp(v, 0, 1) * (rows - 1);
    const i = Math.min(rows - 2, Math.floor(f));
    return lerp(qs[i], qs[i + 1], f - i);
  } };
}

/** Draws a tube; `paint(a, q, inside, hem)` → material (hem = px above the lower edge), `bias(a, q)`. */
export function drawTube(gb, ctx, options) {
  const { mat = 0, group = G.torso, paint = null, bias = null, k = 1 } = options;
  const g = tubeGrid(ctx, options);
  gridMesh(gb, g.pts, g.rows, g.cols, mat, group, {
    wrap: g.wrap,
    k,
    paint: paint ? (u, v, inside) => paint(g.angle(u), g.qAt(v), inside, g.hemAt(u, v)) : null,
    bias: bias ? (u, v) => bias(g.angle(u), g.qAt(v)) : null,
  });
}

/** Difference between two angles, 0..π. */
const apart = (a, b) => Math.abs(((a - b + Math.PI * 3) % TAU) - Math.PI);

/** A height in pixels as a share of the leg or the torso, for trims of an even width. */
const legPx = (ctx, px) => px / (ctx.m.leg / ctx.m.stretch);
const torsoPx = (ctx, px) => px / (ctx.m.torso / ctx.m.stretch);

/** Soft wrinkles at the waist and under the arms, where cloth bunches. */
const wrinkles = (a, q) => (q > 0.24 && q < 0.62 && Math.sin(a * 5 + q * 26) > 0.86 && apart(a, 0) > 0.5 ? -1 : 0);

export function drawSleeves(gb, ctx, { length, grow = 1, cuff = 0, puff = 0, mat, trim = -1, trimPx = 2, join = true }) {
  if (length <= 0) return;
  const armPx = trimPx / (ctx.m.arm / ctx.m.stretch);
  for (const s of SIDES) {
    const g = G['arm' + s];
    const swell = (t) => grow + cuff * smooth(length * 0.45, length, t) + puff * Math.sin(Math.PI * clamp(t / Math.min(length, 0.42), 0, 1));
    drawLimb(gb, limb(ctx, 'arm', s), g, {
      t1: length, round1: false, grow: swell, mat, join: join ? G.torso : -1, joinTo: 0.26, joinK: 3.6,
      cuts: [length * 0.45, length * 0.75, 0.1, 0.3].filter((t) => t < length),
      paint: trim >= 0 ? (t) => (t > length - armPx ? trim : mat) : null,
      // The crook of the elbow and a bunched cuff.
      bias: (t, nx, ny) => (length > 0.62 && t > 0.47 && t < 0.52 && ny > 0 ? -1 : 0),
    });
  }
}

const slider = (label, min, max, value, step = 0.05) => ({ label, min, max, step, value });
const choice = (label, options, value = Object.keys(options)[0]) => ({ label, options, value });
const SLEEVES = choice('Sleeves', { none: 'None', short: 'Short', long: 'Long' }, 'long');
const sleeveLength = (v) => (v === 'none' ? 0 : v === 'short' ? 0.36 : typeof v === 'number' ? v : 0.94);

/** True above the edge of a round neckline, `depth` lower in front. */
function neckline(a, q, depth) {
  return q > 1.0 - depth * Math.max(0, Math.cos(a)) ** 2;
}

export const CLOTHES = {
  trousers: {
    name: 'Trousers', slot: 'legs', rank: 20,
    params: { length: slider('Length', 0.4, 1, 0.94), loose: slider('Looseness', 0, 1, 0.35) },
    colors: { main: { label: 'Cloth', value: '#6a6f92' }, trim: { label: 'Waistband', value: '#4d4438', kind: 'leather' } },
    draw(gb, ctx, p, c) {
      const wide = 0.7 + p.loose * 1.6;
      drawTube(gb, ctx, { top: 0.36, bottom: 0.02, grow: () => 0.8, cols: 26, paint: (a, q) => (q > 0.36 - torsoPx(ctx, 2.2) ? c.trim : c.main) });
      for (const s of SIDES) {
        drawLimb(gb, limb(ctx, 'leg', s), G['leg' + s], {
          t1: p.length, round1: false, mat: c.main, join: G.torso, joinTo: 0.3, joinK: 5,
          grow: (t) => 0.8 + (wide - 0.7) * smooth(0.1, 0.45, t) + (p.length > 0.8 ? 0.5 * smooth(0.8, 0.95, t) : 0),
          cuts: [0.3, 0.8, 0.88],
          bias: (t, nx, ny) => (t > 0.5 && t < 0.54 && ny > -0.2 ? -1 : t > 0.86 && t < 0.89 ? -1 : 0),
        });
      }
    },
  },
  shirt: {
    name: 'Shirt', slot: 'top', rank: 24,
    params: { sleeves: SLEEVES, neck: slider('Neckline', 0, 0.3, 0.12, 0.01) },
    colors: { main: { label: 'Cloth', value: '#e8e0d0' }, trim: { label: 'Edges', value: '#b9a888' } },
    draw(gb, ctx, p, c) {
      const edge = torsoPx(ctx, 1.6);
      drawTube(gb, ctx, {
        top: 1.02, bottom: 0.08, grow: (a, q) => 0.75 + 0.5 * smooth(0.55, 0.35, q),
        paint: (a, q) => (neckline(a, q, p.neck) ? -1 : neckline(a, q + edge, p.neck) ? c.trim : c.main),
        bias: wrinkles,
      });
      drawSleeves(gb, ctx, { length: sleeveLength(p.sleeves), grow: 0.8, cuff: p.sleeves === 'long' ? 0.5 : 0.7, mat: c.main, trim: c.trim });
    },
  },
  skirt: {
    name: 'Skirt', slot: 'legs', rank: 34,
    params: { length: slider('Length', 0.2, 1, 0.42), flare: slider('Flare', 0, 1, 0.45), pleats: slider('Pleats', 0, 1, 0.5) },
    colors: { main: { label: 'Cloth', value: '#a8485a' }, trim: { label: 'Hem', value: '#e6cf9a' } },
    draw(gb, ctx, p, c) {
      drawTube(gb, ctx, {
        top: 0.42, bottom: -p.length, flare: 7 * p.flare, folds: { n: 9, depth: 1.4 * p.pleats },
        grow: () => 1.2, cols: 54, paint: (a, q, inside, hem) => (hem < 2.8 || q > 0.42 - torsoPx(ctx, 1.8) ? c.trim : c.main),
      });
    },
  },
  tunic: {
    name: 'Tunic', slot: 'top', rank: 36,
    params: { sleeves: { ...SLEEVES, value: 'short' }, length: slider('Length', 0.05, 0.7, 0.3), flare: slider('Flare', 0, 1, 0.3), neck: slider('Neckline', 0, 0.3, 0.14, 0.01) },
    colors: { main: { label: 'Cloth', value: '#4f7d5c' }, trim: { label: 'Trim', value: '#e2c47a' } },
    draw(gb, ctx, p, c) {
      const edge = torsoPx(ctx, 1.9);
      drawTube(gb, ctx, {
        top: 1.02, bottom: -p.length, flare: 6 * p.flare, folds: { n: 7, depth: 0.8 }, cols: 42,
        grow: (a, q) => 1.35 + 0.4 * smooth(0.6, 0.3, q),
        paint: (a, q, inside, hem) => {
          if (neckline(a, q, p.neck)) return -1;
          if (neckline(a, q + edge, p.neck) || hem < 2.2) return c.trim;
          return c.main;
        },
        bias: wrinkles,
      });
      drawSleeves(gb, ctx, { length: sleeveLength(p.sleeves), grow: 1.2, cuff: 0.7, mat: c.main, trim: c.trim });
    },
  },
  dress: {
    name: 'Dress', slot: 'top', rank: 36,
    params: { sleeves: { ...SLEEVES, value: 'short' }, length: slider('Length', 0.3, 1.05, 0.62), flare: slider('Flare', 0, 1, 0.6), pleats: slider('Pleats', 0, 1, 0.6), neck: slider('Neckline', 0, 0.3, 0.14, 0.01) },
    colors: { main: { label: 'Cloth', value: '#7a5a9c' }, skirt: { label: 'Skirt', value: '#8e6cb4' }, trim: { label: 'Trim', value: '#f0e6d2' }, sash: { label: 'Sash', value: '#d8a84e' } },
    draw(gb, ctx, p, c) {
      const edge = torsoPx(ctx, 1.8);
      drawTube(gb, ctx, {
        top: 1.02, bottom: -p.length, flare: 9 * p.flare, folds: { n: 9, depth: 1.5 * p.pleats }, cols: 56,
        grow: () => 1.1,
        paint: (a, q, inside, hem) => {
          if (neckline(a, q, p.neck)) return -1;
          if (neckline(a, q + edge, p.neck) || hem < 3.3) return c.trim;
          if (Math.abs(q - 0.4) < torsoPx(ctx, 1.7)) return c.sash;
          return q > 0.4 ? c.main : c.skirt;
        },
      });
      drawSleeves(gb, ctx, { length: sleeveLength(p.sleeves), grow: 1, cuff: 0.5, puff: p.sleeves === 'short' ? 1.7 : 1.1, mat: c.main, trim: c.trim });
    },
  },
  robe: {
    name: 'Robe', slot: 'over', rank: 44,
    params: { length: slider('Length', 0.5, 1.08, 0.98), flare: slider('Flare', 0, 1, 0.35), cuffs: slider('Wide sleeves', 0, 1, 0.6) },
    colors: { main: { label: 'Cloth', value: '#3f5a9a' }, trim: { label: 'Trim', value: '#e0c070' }, inner: { label: 'Front panel', value: '#d9d6e6' } },
    draw(gb, ctx, p, c) {
      const edge = torsoPx(ctx, 2.4);
      drawTube(gb, ctx, {
        top: 1.05, bottom: -p.length, flare: 7 * p.flare, folds: { n: 8, depth: 1.3 }, cols: 56,
        grow: (a, q) => 1.9 + 0.4 * smooth(0.6, 0.2, q),
        paint: (a, q, inside, hem) => {
          // A long panel down the front, edged on both sides.
          const width = lerp(0.24, 0.34, clamp(-q, 0, 1));
          const d = apart(a, 0);
          if (neckline(a, q, 0.12)) return -1;
          if (inside) return c.main;
          if (hem < 3.3 || neckline(a, q + edge, 0.12)) return c.trim;
          if (d < width) return c.inner;
          return d < width + 0.17 ? c.trim : c.main;
        },
      });
      drawSleeves(gb, ctx, { length: 0.95, grow: 1.7, cuff: 1 + 3 * p.cuffs, mat: c.main, trim: c.trim, trimPx: 2.4 });
    },
  },
  coat: {
    name: 'Long coat', slot: 'over', rank: 45, split: true,
    params: { length: slider('Length', 0.3, 1, 0.8), flare: slider('Flare', 0, 1, 0.45), open: slider('Open front', 0.1, 1, 0.45), sleeves: SLEEVES },
    colors: { main: { label: 'Cloth', value: '#7c3f3c' }, trim: { label: 'Edges', value: '#d6b36a' }, lining: { label: 'Lining', value: '#4a3a44' } },
    draw(gb, ctx, p, c) {
      const gap = (q) => p.open * (0.3 + 0.75 * smooth(0.45, -0.7, q) + 0.5 * smooth(0.7, 1, q));
      drawTube(gb, ctx, {
        top: 1.02, bottom: -p.length, flare: 9 * p.flare, folds: { n: 7, depth: 1.1, turn: 1.5 }, cols: 56, swing: 1.4,
        grow: (a, q) => 2 + 0.4 * smooth(0.6, 0.2, q),
        paint: (a, q, inside, hem) => {
          const d = apart(a, 0) - gap(q);
          if (d < 0) return -1;
          if (inside) return c.lining;
          return d < 0.2 || hem < 2.8 || q > 0.93 ? c.trim : c.main;
        },
      });
      drawSleeves(gb, ctx, { length: sleeveLength(p.sleeves), grow: 1.8, cuff: 1, mat: c.main, trim: c.trim, trimPx: 2.6 });
    },
  },
  belt: {
    name: 'Belt', slot: 'belt', rank: 48,
    params: { height: slider('Height', 0.1, 0.5, 0.34, 0.01), width: slider('Width (px)', 1.5, 5, 2.8, 0.1), pouch: choice('Pouch', { yes: 'Yes', no: 'No' }, 'yes') },
    colors: { main: { label: 'Leather', value: '#6b4630', kind: 'leather' }, buckle: { label: 'Buckle', value: '#d9b54a', kind: 'metal' } },
    draw(gb, ctx, p, c, all) {
      // Over whatever is worn, however thick.
      const over = beltRoom(all);
      const half = torsoPx(ctx, p.width / 2);
      drawTube(gb, ctx, {
        top: p.height + half, bottom: Math.max(0.03, p.height - half), grow: () => over, cols: 36,
        paint: (a) => (apart(a, 0) < 0.22 ? c.buckle : c.main),
      });
      if (p.pouch === 'yes') {
        const { p: w, f } = spineAt(ctx, p.height - half * 1.4);
        const [rx] = sectionAt(torsoSections(ctx.m), p.height);
        const at = ctx.view.point(add(w, apply(f, [(rx + over) * 0.86, -0.6, 3.4])));
        ellipsoid(gb, at, ctx.view.frame(f), [1.9, 2.7, 2.5], c.main, G.extra);
      }
    },
  },
  cape: {
    name: 'Cape', slot: 'back', rank: 64, split: true,
    params: { length: slider('Length', 0.1, 1, 0.8), width: slider('Width', 0.5, 1.3, 1), flare: slider('Flare', 0, 1, 0.5) },
    colors: { main: { label: 'Cloth', value: '#9c3038' }, lining: { label: 'Lining', value: '#5a2434' }, trim: { label: 'Hem', value: '#e0bf6a' }, clasp: { label: 'Clasp', value: '#e8c85a', kind: 'metal' } },
    draw(gb, ctx, p, c) {
      const half = 1.75 * p.width;
      drawTube(gb, ctx, {
        top: 0.99, bottom: -p.length, hang: true, from: Math.PI - half, to: Math.PI + half, cols: 40, swing: 1.7,
        flare: 7 * p.flare, folds: { n: 9, depth: 1.9, turn: 0.6 }, foldTop: 0.85,
        grow: (a, q) => 3 + 1.2 * smooth(0.9, 0.3, q),
        paint: (a, q, inside, hem) => (inside ? c.lining : hem < 2.8 ? c.trim : c.main),
      });
      // A collar round the neck, closed with a clasp.
      drawTube(gb, ctx, { top: 1.09, bottom: 0.93, grow: (a, q) => 2.6 - 6 * (q - 0.93), cols: 30, group: G.extra, mat: c.main });
      const { p: w, f } = spineAt(ctx, 0.93);
      const front = sectionAt(torsoSections(ctx.m), 0.93)[1];
      ellipsoid(gb, ctx.view.point(add(w, apply(f, [0, 0, front + 2.4]))), ctx.view.frame(f), [1.7, 1.7, 1.2], c.clasp, G.extra + 1);
    },
  },
  boots: {
    name: 'Boots', slot: 'feet', rank: 30,
    params: { height: slider('Height', 0.1, 0.95, 0.82), cuff: slider('Cuff', 0, 1, 0.5) },
    colors: { main: { label: 'Leather', value: '#7a4e34', kind: 'leather' }, trim: { label: 'Cuff', value: '#b58a5a', kind: 'leather' }, sole: { label: 'Sole', value: '#4a3630', kind: 'leather' } },
    draw(gb, ctx, p, c) {
      const t0 = 1 - 0.5 * p.height;
      const band = legPx(ctx, 3.4);
      for (const s of SIDES) {
        const g = G['leg' + s];
        const leg = limb(ctx, 'leg', s);
        drawLimb(gb, leg, g, { t0, grow: () => 1.7, mat: c.main, bias: (t) => (t > 0.9 && t < 0.925 ? -1 : 0) });
        if (p.cuff > 0) drawLimb(gb, leg, g + 10, { t0: t0 - 0.01, t1: t0 + band, round0: false, round1: false, grow: () => 1.9 + p.cuff * 0.8, mat: c.trim });
        shoe(gb, ctx, s, g, c.main, c.sole, 1.15);
      }
    },
  },
  shoes: {
    name: 'Shoes', slot: 'feet', rank: 30, params: { socks: choice('Socks', { no: 'No', yes: 'Yes' }) },
    colors: { main: { label: 'Leather', value: '#5a4034', kind: 'leather' }, sole: { label: 'Sole', value: '#8a6a4c', kind: 'leather' }, socks: { label: 'Socks', value: '#e8e4da' } },
    draw(gb, ctx, p, c) {
      for (const s of SIDES) {
        const g = G['leg' + s];
        const leg = limb(ctx, 'leg', s);
        if (p.socks === 'yes') drawLimb(gb, leg, g, { t0: 0.62, round0: false, grow: () => 0.7, mat: c.socks, k: 0 });
        drawLimb(gb, leg, g, { t0: 0.945, round0: false, grow: () => 1.15, mat: c.main, k: 0.5 });
        shoe(gb, ctx, s, g, c.main, c.sole, 0.95);
      }
    },
  },
  gloves: {
    name: 'Gloves', slot: 'hands', rank: 40, params: { length: slider('Length', 0.05, 0.45, 0.2), cuff: slider('Cuff', 0, 1, 0.4) },
    colors: { main: { label: 'Leather', value: '#8a6a4a', kind: 'leather' }, trim: { label: 'Cuff', value: '#5e4634', kind: 'leather' } },
    draw(gb, ctx, p, c) {
      const t0 = 1 - p.length;
      for (const s of SIDES) {
        const g = G['arm' + s];
        drawLimb(gb, limb(ctx, 'arm', s), g, {
          t0, round0: false, grow: (t) => 0.9 + p.cuff * 1.6 * smooth(t0 + 0.14, t0, t), cuts: [t0 + 0.07],
          paint: (t) => (t < t0 + 0.075 ? c.trim : c.main),
        });
        drawHand(gb, ctx, s, c.main, g, { grow: 0.6 });
      }
    },
  },
};

/** How far out a belt must sit to go round what is worn under it. */
function beltRoom(all) {
  const thick = { tunic: 2.4, dress: 1.8, robe: 2.8, coat: 2.9, shirt: 1.8, leather: 2.9, chainmail: 2.7, skirt: 1.9 };
  return Math.max(1.5, ...all.map((q) => thick[q.type] ?? 0));
}

/** A shoe with a sole: the sole is the same shape, pushed down a pixel and a little wider. */
export function shoe(gb, ctx, side, group, mat, sole, grow) {
  drawFoot(gb, ctx, side, mat, group, { grow, long: 0.7 });
  const { m, J, F } = ctx;
  const s = m.body.feet;
  const at = (z) => add(J['ankle' + side], apply(F['foot' + side], [0, -m.ankle + 0.75, z]));
  const flat = F['foot' + side];
  ellipsoid(gb, at(-1 * s), flat, [2.35 * s + grow, 0.9, 2.5 * s + grow], sole, group + 20);
  ellipsoid(gb, at(m.foot * 0.62 + 0.5), flat, [2.95 * s + grow, 0.9, 4 * s + grow], sole, group + 20);
}

export { apart, choice, legPx, slider, torsoPx };
