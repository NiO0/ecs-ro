// Turns a pose (plain data) into joint positions for a body.
//
// A pose stores hands and feet as targets, not angles, measured in arm and leg lengths. So the same
// pose fits a child and a giant, feet stay on the ground, and mirroring is a swap of R and L.
import { add, apply, clamp, compose, dot, euler, frameFrom, IDENTITY, len, mad, mixFrames, mul, norm, smooth, sub, DEG } from './vec.js';
import { measure, PITCH } from './body.js';

/** Every field a pose may have, with its value when left out. "out" is away from the body's middle. */
export const REST_POSE = {
  /** Pelvis shift from standing, in leg lengths: [to the character's left, up, forward]. */
  root: [0, 0, 0],
  /** Turns the whole figure, feet included, in degrees (to the character's left). */
  turn: 0,
  /** Lays the whole body over: [pitch, yaw, roll] in degrees; `root` then places the pelvis. */
  tilt: null,
  /** Lean and turn in degrees, [forward, to the left, sideways to the left]. */
  pelvis: [0, 0, 0],
  chest: [0, 0, 0],
  head: [0, 0, 0],
  /** Wrist from the shoulder, in arm lengths and the chest's axes: [out, up, forward]. */
  handR: [0.24, -0.93, 0.1],
  handL: [0.24, -0.93, 0.1],
  /** Which way the elbow points: [out, up, forward]. */
  elbowR: [0.5, -0.2, -1],
  elbowL: [0.5, -0.2, -1],
  /** Which way a held weapon points: [out, up, forward]. */
  gripR: [0.25, -0.35, 1],
  gripL: [0.25, -0.35, 1],
  /** 'fist' or 'open'. */
  palmR: 'fist',
  palmL: 'fist',
  /** Foot from its rest place, in leg lengths: [out, up, forward]. */
  footR: [0, 0, 0],
  footL: [0, 0, 0],
  /** Foot angle: [toes down, toes out from rest] in degrees. */
  toeR: [0, 0],
  toeL: [0, 0],
  /** Which way the knee points: [out, up, forward]. */
  kneeR: [0.28, 0, 1],
  kneeL: [0.28, 0, 1],
  /** At ease: staffs and bows are carried upright instead of along `grip`. */
  carry: false,
  /** An arrow is on the string: the bow is drawn to the other hand. */
  nock: false,
  /** 'open', 'closed', 'hurt' or 'shout'. */
  face: 'open',
  /** How loose cloth and hair hang: [to the left, forward], about -1..1. */
  swing: [0, 0],
  /** Changes for single views, `{NW: {handR: [...]}}`: some poses need a cheat to read from behind. */
  byView: null,
};

export const SIDES = ['R', 'L'];
const SIGN = { R: -1, L: 1 };

/** A pose with every field filled in (a fresh copy). */
export function fullPose(pose = {}) {
  const out = {};
  for (const key in REST_POSE) {
    const v = pose[key] ?? REST_POSE[key];
    out[key] = v && typeof v === 'object' ? structuredClone(v) : v;
  }
  return out;
}

/** Where a two-part limb bends. Returns the joint and the end it can really reach. */
export function bend(from, to, a, b, hint) {
  const d = sub(to, from);
  const reach = clamp(len(d), Math.abs(a - b) + 0.5, (a + b) * 0.9995);
  const dir = norm(d);
  const cos = clamp((a * a + reach * reach - b * b) / (2 * a * reach), -1, 1);
  let side = mad(hint, dir, -dot(hint, dir));
  if (len(side) < 1e-3) side = mad([0, 0, 1], dir, -dir[2]);
  side = norm(side);
  const joint = add(from, add(mul(dir, a * cos), mul(side, a * Math.sqrt(1 - cos * cos))));
  return { joint, end: mad(from, dir, reach) };
}

/**
 * Joint positions and frames of a posed body, in character space (pixels).
 * `joints`: pelvis, waist, chest, neckBase, neck, head, and shoulder/elbow/wrist/hand/hip/knee/
 * ankle/toe with R or L. `frames`: pelvis, chest, head, handR/L, footR/L.
 */
export function solve(body, pose) {
  const m = body.torso ? body : measure(body);
  const p = fullPose(pose);
  const lying = !!p.tilt;
  const joints = {};
  const frames = {};

  // Feet first: they decide how high the pelvis can be.
  const feet = {};
  for (const s of SIDES) {
    const f = p['foot' + s];
    const [down, out] = p['toe' + s];
    const yaw = (m.toesOut + out) * SIGN[s];
    const frame = euler(down, yaw, 0);
    // The foot rolls over its toes or heel, so tilting it lifts the ankle, never sinks it.
    const a = Math.abs(down) * DEG;
    const lift = m.ankle * (Math.cos(a) - 1) + (down > 0 ? m.foot * 0.8 : m.heel * 0.8) * Math.sin(a);
    const ankle = [
      SIGN[s] * (m.footOut + f[0] * m.leg),
      m.ankle + f[1] * m.leg + lift,
      f[2] * m.leg + (down > 0 ? 1 : -1) * Math.sin(a) * m.ankle * 0.5,
    ];
    feet[s] = { ankle, frame };
  }

  const fp = euler(...p.pelvis);
  const pelvis = lying ? [0, m.hipY, 0] : add([0, m.hipY, 0], mul(p.root, m.leg));
  const hipOf = (s) => add(pelvis, apply(fp, [SIGN[s] * m.hipHalf, 0, 0]));
  if (!lying) {
    // Never let a planted foot float: sink the pelvis until both legs reach.
    for (let i = 0; i < 4; i++) {
      for (const s of SIDES) {
        const d = sub(hipOf(s), feet[s].ankle);
        const flat = d[0] * d[0] + d[2] * d[2];
        const top = Math.sqrt(Math.max(1, (m.leg * 0.998) ** 2 - flat));
        if (d[1] > top) pelvis[1] -= d[1] - top;
      }
    }
  }

  const fc = compose(fp, euler(...p.chest));
  const waist = mad(pelvis, fp[1], m.torso * 0.4);
  const mid = mixFrames(fp, fc, 0.6);
  const chest = mad(waist, mid[1], m.torso * 0.28);
  const neckBase = mad(chest, fc[1], m.torso * 0.32);
  const fh = compose(fc, euler(...p.head));
  const neck = mad(neckBase, mixFrames(fc, fh, 0.4)[1], m.neck * 0.45);
  const head = add(neck, apply(fh, [0, m.head * 0.5, m.head * 0.045]));
  Object.assign(joints, { pelvis, waist, chest, neckBase, neck, head });
  Object.assign(frames, { pelvis: fp, chest: fc, head: fh });

  for (const s of SIDES) {
    const sign = SIGN[s];
    const out = (v) => [v[0] * sign, v[1], v[2]];
    const h = p['hand' + s];
    // Shoulders follow a reaching arm a little; stiff ones make puppets.
    const up = smooth(-0.3, 1, h[1]) * 3.4 * m.stretch;
    const shoulder = add(neckBase, apply(fc, [
      sign * (m.shoulderHalf - smooth(0.2, 1, h[1]) * 1.2 - smooth(0.4, 1, -h[0]) * 1.5),
      -m.shoulderDrop + up,
      clamp(h[2], -0.6, 1) * 1.6,
    ]));
    const target = add(shoulder, mul(apply(fc, out(h)), m.arm));
    const arm = bend(shoulder, target, m.upperArm, m.foreArm, apply(fc, out(p['elbow' + s])));
    const along = norm(sub(arm.end, arm.joint));
    const grip = norm(apply(fc, out(p['grip' + s])));
    joints['shoulder' + s] = shoulder;
    joints['elbow' + s] = arm.joint;
    joints['wrist' + s] = arm.end;
    joints['hand' + s] = mad(arm.end, along, m.r.hand * 1.05);
    // The hand's y axis runs along the fingers' knuckles (the weapon), z along the forearm.
    frames['hand' + s] = frameFrom(grip, along);
    frames['arm' + s] = frameFrom(mul(along, -1), apply(fc, [0, 0, 1]));

    const hip = hipOf(s);
    const leg = bend(hip, feet[s].ankle, m.thigh, m.shin, out(p['knee' + s]));
    joints['hip' + s] = hip;
    joints['knee' + s] = leg.joint;
    joints['ankle' + s] = leg.end;
    joints['toe' + s] = add(leg.end, apply(feet[s].frame, [0, -m.ankle * 0.55, m.foot]));
    frames['foot' + s] = feet[s].frame;
  }

  // Lying down or turned: move everything at once.
  let whole = null;
  let pivot = [0, 0, 0];
  let place = [0, 0, 0];
  if (lying) {
    whole = compose(euler(0, p.turn, 0), euler(...p.tilt));
    pivot = pelvis.slice();
    place = mul(p.root, m.leg);
  } else if (p.turn) {
    whole = euler(0, p.turn, 0);
  }
  if (whole) {
    for (const k in joints) joints[k] = add(place, apply(whole, sub(joints[k], pivot)));
    for (const k in frames) frames[k] = compose(whole, frames[k]);
  }
  return { m, pose: p, joints, frames, lying, whole: whole ?? IDENTITY };
}

/** The game's directions and how far the figure turns for each, in degrees. */
export const VIEW_YAW = { S: 0, SW: -45, W: -90, NW: -135, N: 180, NE: 135, E: 90, SE: 45 };

/**
 * From character space to the canvas. `point(v)` gives [x, y, depth] with y down and depth towards
 * the viewer; `dir(v)` the same for directions; `back(v)` undoes `point`.
 */
export function makeView(view, ground, pitch = PITCH) {
  if (!(view in VIEW_YAW)) throw new Error(`no view ${JSON.stringify(view)}`);
  const [cy, sy] = [Math.cos(VIEW_YAW[view] * DEG), Math.sin(VIEW_YAW[view] * DEG)];
  const [cp, sp] = [Math.cos(pitch * DEG), Math.sin(pitch * DEG)];
  const dir = (v) => {
    const x = cy * v[0] + sy * v[2];
    const z = -sy * v[0] + cy * v[2];
    return [x, z * sp - v[1] * cp, v[1] * sp + z * cp];
  };
  const undir = (v) => {
    const y = -v[1] * cp + v[2] * sp;
    const z = v[1] * sp + v[2] * cp;
    return [cy * v[0] - sy * z, y, sy * v[0] + cy * z];
  };
  return {
    view,
    ground,
    dir,
    undir,
    point: (v) => {
      const d = dir(v);
      return [d[0] + ground[0], d[1] + ground[1], d[2]];
    },
    back: (v) => undir([v[0] - ground[0], v[1] - ground[1], v[2]]),
    frame: (f) => [dir(f[0]), dir(f[1]), dir(f[2])],
    sinPitch: sp,
    cosPitch: cp,
  };
}

// Rounds the same way left and right of the middle, so a symmetric pose stays symmetric.
const snap = (v) => Math.sign(v) * Math.floor(Math.abs(v) + 0.5);

/**
 * Moves every joint onto whole pixels as seen in this view. A joint then stays still or moves a
 * full pixel, never a fraction, so shapes don't crawl and flicker from frame to frame.
 */
export function snapToPixels(skeleton, view) {
  const [gx, gy] = view.ground;
  const joints = {};
  for (const k in skeleton.joints) {
    const v = view.point(skeleton.joints[k]);
    joints[k] = view.back([gx + snap(v[0] - gx), gy + Math.round(v[1] - gy), v[2]]);
  }
  return { ...skeleton, joints };
}
