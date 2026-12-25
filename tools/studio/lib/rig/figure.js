// The body itself, and the shapes clothes are cut from: limbs as chains of tapered capsules, the
// torso as a skin stretched over a stack of rings. Clothes use the same shapes, a little larger.
import { add, apply, clamp, lerp, mad, mix, mixFrames, norm, smooth, sub } from './vec.js';
import { ellipsoid, gridMesh, roundCone } from './raster.js';

/** Which piece a pixel belongs to; creases are drawn where two pieces meet. */
export const G = { torso: 1, armR: 2, armL: 3, legR: 4, legL: 5, head: 6, ear: 7, handR: 8, handL: 9, extra: 20 };

/**
 * Everything the shapes need for one frame.
 * `J` joints on the canvas [x, y, depth]; `F` frames as seen; `skel` the same in character space.
 */
export function makeContext(skel, view) {
  const J = {};
  for (const k in skel.joints) J[k] = view.point(skel.joints[k]);
  const F = {};
  for (const k in skel.frames) F[k] = view.frame(skel.frames[k]);
  return { m: skel.m, skel, view, J, F, pose: skel.pose };
}

/** Points along an arm or leg: {p: canvas point, w: character-space point, r, t} with t 0..1. */
export function limb(ctx, kind, side) {
  const { m, skel, view } = ctx;
  const j = skel.joints;
  const r = m.r;
  const at = (w, radius, t) => ({ p: view.point(w), w, r: radius, t });
  if (kind === 'arm') {
    const [a, b, c] = [j['shoulder' + side], j['elbow' + side], j['wrist' + side]];
    return [at(a, r.shoulder, 0), at(mix(a, b, 0.35), r.upperArm, 0.18), at(b, r.elbow, 0.5), at(mix(b, c, 0.3), r.foreArm, 0.65), at(c, r.wrist, 1)];
  }
  const [a, b, c] = [j['hip' + side], j['knee' + side], j['ankle' + side]];
  const back = skel.frames['foot' + side][2];
  return [
    at(a, r.hip, 0),
    at(mix(a, b, 0.35), r.thigh, 0.18),
    at(b, r.knee, 0.5),
    // The calf sits behind the bone; without it legs look like pipes.
    at(mad(mix(b, c, 0.32), back, -0.9), r.calf, 0.66),
    at(c, r.ankle, 1),
  ];
}

/** The limb's point and radius at t. */
export function limbAt(points, t) {
  let i = 0;
  while (i < points.length - 2 && t > points[i + 1].t) i++;
  const [a, b] = [points[i], points[i + 1]];
  const f = clamp((t - a.t) / (b.t - a.t), 0, 1);
  return { p: mix(a.p, b.p, f), w: mix(a.w, b.w, f), r: lerp(a.r, b.r, f), t };
}

/**
 * Draws a limb between t0 and t1, `grow(t)` px thicker. Cut flat where it doesn't reach the end.
 * `paint(t)` → material, `bias(t, nx, ny, nz)`, with t along the whole limb.
 */
export function drawLimb(gb, points, group, { t0 = 0, t1 = 1, grow = () => 0, mat = 0, paint = null, bias = null, k = 1.4, join = -1, joinTo = 0.3, joinK = 3, round0 = t0 <= 0, round1 = t1 >= 1, cuts = [] } = {}) {
  const stops = [t0, ...points.map((p) => p.t), ...cuts].filter((t) => t >= t0 && t < t1);
  stops.push(t1);
  stops.sort((a, b) => a - b);
  // Flat ends are cut off by a plane across the limb, whatever ball or joint lies near it.
  const planes = [];
  const plane = (at, inner) => {
    const [p, q] = [limbAt(points, at).p, limbAt(points, inner).p];
    planes.push([...p, ...norm(sub(p, q))]);
  };
  if (!round0) plane(t0, Math.min(t0 + 0.05, t1));
  if (!round1) plane(t1, Math.max(t1 - 0.05, t0));
  for (let i = 0; i + 1 < stops.length; i++) {
    const [s, e] = [stops[i], stops[i + 1]];
    if (e - s < 1e-6) continue;
    const [a, b] = [limbAt(points, s), limbAt(points, e)];
    const along = (t) => s + (e - s) * t;
    roundCone(gb, a.p, b.p, a.r + grow(s), b.r + grow(e), mat, group, {
      k,
      join,
      joinAt: join >= 0 ? (t) => joinK * (1 - smooth(joinTo * 0.4, joinTo, along(t))) : null,
      paint: paint ? (t, nx, ny, nz) => paint(along(t), nx, ny, nz) : null,
      bias: bias ? (t, nx, ny, nz) => bias(along(t), nx, ny, nz) : null,
      cuts: planes.length ? planes : null,
    });
  }
}

/** The torso's outline: [t, half width, front, back]; t is 0 at the hip joints and 1 at the neck. */
export function torsoSections(m) {
  const b = m.body;
  const c = b.chest;
  const w = b.waist;
  const s = m.shoulderHalf;
  return [
    [-0.18, b.hips * 0.27, 3.0, 3.4],
    [-0.04, b.hips * 0.49, 4.7, 6.0],
    [0.13, b.hips * 0.485, 5.0 + b.belly * 1.5, 5.7],
    [0.4, 6.15 * w, 4.3 * lerp(1, w, 0.6) + b.belly * 4.2, 4.1 * lerp(1, w, 0.5)],
    [0.6, 7.0 * lerp(w, c, 0.65), 4.9 * c + b.bust * 0.9 + b.belly * 1.8, 4.6 * c],
    [0.73, Math.max(7.3 * c, s * 0.82), 5.1 * c + b.bust * 2.5, 4.9 * c],
    [0.9, s * 0.8, 4.0 * c, 4.3 * c],
    [1.0, Math.max(3.4, s * 0.44), 3.0, 3.4],
  ];
}

export function sectionAt(sections, t) {
  let i = 0;
  while (i < sections.length - 2 && t > sections[i + 1][0]) i++;
  const [a, b] = [sections[i], sections[i + 1]];
  let f = clamp((t - a[0]) / (b[0] - a[0]), 0, 1);
  f = lerp(f, f * f * (3 - 2 * f), 0.6);
  return [lerp(a[1], b[1], f), lerp(a[2], b[2], f), lerp(a[3], b[3], f)];
}

/** The spine at t: its point and the frame there, in character space. */
export function spineAt(ctx, t) {
  const { joints: j, frames: f } = ctx.skel;
  const mid = mixFrames(f.pelvis, f.chest, 0.5);
  const stops = [
    [-0.2, add(j.pelvis, apply(f.pelvis, [0, -0.2 * ctx.m.torso, 0])), f.pelvis],
    [0, j.pelvis, f.pelvis],
    [0.4, j.waist, mid],
    [0.68, j.chest, f.chest],
    [1, j.neckBase, f.chest],
    [1.2, add(j.neckBase, apply(f.chest, [0, 0.2 * ctx.m.torso, 0])), f.chest],
  ];
  let i = 0;
  while (i < stops.length - 2 && t > stops[i + 1][0]) i++;
  const [a, b] = [stops[i], stops[i + 1]];
  const s = clamp((t - a[0]) / (b[0] - a[0]), 0, 1);
  return { p: mix(a[1], b[1], s), f: mixFrames(a[2], b[2], s) };
}

/**
 * Rings around the torso from t0 to t1 (top row = t1) as a grid for `gridMesh`, `grow(t, angle)` px
 * larger than the body. Angle 0 is the front, growing towards the character's left.
 */
export function torsoGrid(ctx, { t0 = -0.18, t1 = 1, rows = 15, cols = 26, grow = () => 0 } = {}) {
  const sections = torsoSections(ctx.m);
  const pts = new Float32Array(rows * cols * 3);
  for (let r = 0; r < rows; r++) {
    const t = lerp(t1, t0, r / (rows - 1));
    const { p, f } = spineAt(ctx, t);
    const [rx, front, back] = sectionAt(sections, t);
    for (let c = 0; c < cols; c++) {
      const a = (c / cols) * Math.PI * 2;
      const g = grow(t, a);
      const [sin, cos] = [Math.sin(a), Math.cos(a)];
      // Slightly squared: a chest is flatter in front than an oval.
      const q = (Math.abs(sin) ** 2.3 + Math.abs(cos) ** 2.3) ** (-1 / 2.3);
      const x = sin * q * (rx + g);
      const z = cos * q * ((cos > 0 ? front : back) + g);
      const v = ctx.view.point(add(p, apply(f, [x, 0, z])));
      pts.set(v, (r * cols + c) * 3);
    }
  }
  return { pts, rows, cols, tAt: (v) => lerp(t1, t0, v) };
}

export function drawTorso(gb, ctx, options) {
  const { mat = 0, group = G.torso, paint = null, bias = null, join, joinAt, k = 1.4, cull = false } = options;
  const grid = torsoGrid(ctx, options);
  gridMesh(gb, grid.pts, grid.rows, grid.cols, mat, group, {
    wrap: true,
    k,
    join,
    joinAt,
    cull,
    paint: paint ? (u, v, inside) => paint(u * Math.PI * 2, grid.tAt(v), inside) : null,
    bias: bias ? (u, v) => bias(u * Math.PI * 2, grid.tAt(v)) : null,
  });
}

/** Hand shapes, also used by gloves (`grow`). */
export function drawHand(gb, ctx, side, mat, group, { grow = 0, k = 1.6 } = {}) {
  const { m, J, F, pose } = ctx;
  const r = m.r.hand;
  const c = J['hand' + side];
  const wrist = J['wrist' + side];
  const f = F['hand' + side];
  // From the wrist along the forearm.
  const out = f[2];
  const sign = side === 'R' ? 1 : -1;
  if (pose['palm' + side] === 'open') {
    const tip = mad(c, out, r * 1.25);
    roundCone(gb, wrist, c, m.r.wrist + grow, r * 0.86 + grow, mat, group, { k });
    roundCone(gb, c, tip, r * 0.86 + grow, r * 0.55 + grow, mat, group, { k });
    // The thumb stands off, which is what makes a mitten read as a hand.
    roundCone(gb, mad(c, f[0], sign * r * 0.3), mad(mad(c, f[0], sign * r * 1.25), out, r * 0.45), r * 0.42 + grow * 0.6, r * 0.34 + grow * 0.6, mat, group, { k: 0.8 });
    return;
  }
  roundCone(gb, wrist, mad(c, out, -r * 0.2), m.r.wrist + grow, r * 0.8 + grow, mat, group, { k });
  ellipsoid(gb, c, f, [r * 0.92 + grow, r * 1.02 + grow, r * 0.98 + grow], mat, group, { k });
}

/** A bare foot (`grow` 0) or the shape a shoe is built on. */
export function drawFoot(gb, ctx, side, mat, group, { grow = 0, sole = 0, long = 0, k = 1.6, paint = null, bias = null } = {}) {
  const { m, J, F } = ctx;
  const s = m.body.feet;
  const f = F['foot' + side];
  const a = J['ankle' + side];
  const at = (x, y, z) => add(a, apply(f, [x, y, z]));
  const o = { k, paint, bias };
  // Heights are measured up from the sole, so thicker shoes still stand on the ground.
  const low = -m.ankle - sole;
  const heelR = 2.45 * s + grow;
  const ballR = 2.3 * s + grow;
  const heel = at(0, low + heelR, -1.3 * s);
  const ball = at(0, low + ballR, m.foot * 0.62 + long * 0.5);
  roundCone(gb, heel, ball, heelR, ballR, mat, group, o);
  roundCone(gb, at(0, 0.2, 0), mad(ball, f[1], 0.5 * s), m.r.ankle * 0.98 + grow, 1.7 * s + grow, mat, group, o);
  ellipsoid(gb, at(0, low + 1.75 * s + grow * 0.9, m.foot * 0.8 + long), f, [3.1 * s + grow, 1.75 * s + grow * 0.9, 2.7 * s + grow], mat, group, { k });
}

/** Lowest canvas row the feet reach, so every view can stand on the same line. */
export function soleReach(ctx) {
  let low = -Infinity;
  const s = ctx.m.body.feet;
  for (const side of ['R', 'L']) {
    const f = ctx.F['foot' + side];
    const a = ctx.J['ankle' + side];
    const spots = [[-1.3 * s, 2.45 * s, 2.45 * s], [ctx.m.foot * 0.62, 2.3 * s, 2.3 * s], [ctx.m.foot * 0.8, 1.75 * s, 2.05 * s]];
    for (const [z, up, r] of spots) low = Math.max(low, a[1] + apply(f, [0, up - ctx.m.ankle, z])[1] + r);
  }
  return low;
}

/** Head-space point (in head heights, from its middle: left, up, forward) on the canvas. */
export function headPoint(ctx, v) {
  const h = ctx.m.head;
  return add(ctx.J.head, apply(ctx.F.head, [v[0] * h, v[1] * h, v[2] * h]));
}

/** The skull's size, for hair and hats: centre (in head heights) and radii. */
export const SKULL = { at: [0, 0.045, -0.02], r: [0.445, 0.45, 0.455] };

/**
 * The bare body into `gb.body` and the head into `gb.head`.
 * Materials: 0 skin, 1 undergarment.
 */
export function drawBody(gbBody, gbHead, ctx, mats) {
  const { m, J, F } = ctx;
  const { skin, cloth } = mats;
  const top = m.body.undergarment === 'top';
  const shortsTop = 0.2;
  drawTorso(gbBody, ctx, {
    paint: (a, t) => {
      if (t < shortsTop) return cloth;
      if (!top) return skin;
      // A sleeveless top with a round neckline, lower in front.
      const front = Math.max(0, Math.cos(a));
      return t < 0.94 - 0.09 * front ? cloth : skin;
    },
    bias: (a, t) => {
      if (Math.abs(t - shortsTop) < 0.022) return -1;
      const side = Math.PI - Math.abs(Math.abs(a) - Math.PI); // 0 in front, π behind
      if (t > 0.915 && t < 0.945 && side > 0.3 && side < 0.95) return -1; // collarbones
      if (top) return 0;
      // A hint of chest, belly and shoulder blades: lines an artist would put in.
      if (t > 0.655 && t < 0.685 && side > 0.14 && side < 0.95) return -1;
      if (side < 0.07 && t > 0.42 && t < 0.82) return -1;
      if (side > Math.PI - 0.06 && t > 0.35 && t < 0.85) return -1;
      return 0;
    },
  });
  roundCone(gbBody, mad(J.neckBase, F.chest[1], -1.5), J.neck, m.r.neck * 1.12, m.r.neck, skin, G.torso, { k: 2 });
  for (const side of ['R', 'L']) {
    const g = G['leg' + side];
    const front = F['foot' + side][2][2]; // > 0 when the leg faces the viewer
    drawLimb(gbBody, limb(ctx, 'leg', side), g, {
      join: G.torso, joinTo: 0.34, joinK: 4,
      paint: (t) => (t < 0.27 ? cloth : skin),
      // Under the kneecap.
      bias: (t, nx, ny, nz) => (t > 0.525 && t < 0.56 && nz > 0.45 && nx > -0.35 && front > 0.2 ? -1 : 0),
    });
    drawFoot(gbBody, ctx, side, skin, g);
  }
  for (const side of ['R', 'L']) {
    const g = G['arm' + side];
    drawLimb(gbBody, limb(ctx, 'arm', side), g, { mat: skin, join: G.torso, joinTo: 0.3, joinK: 3.4 });
    drawHand(gbBody, ctx, side, skin, g);
  }
  drawHead(gbHead, ctx, skin);
}

export function drawHead(gb, ctx, skin) {
  const { m, F } = ctx;
  const h = m.head;
  const f = F.head;
  const o = { k: 3 };
  const size = (r) => r.map((v) => v * h);
  ellipsoid(gb, headPoint(ctx, SKULL.at), f, size(SKULL.r), skin, G.head, o);
  // Cheeks and chin: narrower than the skull and pushed forward.
  const jaw = m.body.jaw;
  ellipsoid(gb, headPoint(ctx, [0, -0.17, 0.08]), f, size([0.385 * jaw, 0.27, 0.35]), skin, G.head, o);
  ellipsoid(gb, headPoint(ctx, [0, -0.33, 0.19]), f, size([0.2 * jaw, 0.15, 0.19]), skin, G.head, o);
  ellipsoid(gb, headPoint(ctx, [0, -0.13, 0.43]), f, size([0.045, 0.06, 0.055]), skin, G.head, { k: 1.2 });
  for (const s of [-1, 1]) {
    ellipsoid(gb, headPoint(ctx, [s * 0.44, -0.08, -0.03]), f, size([0.075, 0.125, 0.095]), skin, G.ear);
  }
}
