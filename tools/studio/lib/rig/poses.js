// Working with poses and animations as data: in-between frames, mirroring, dragging a joint.
import { add, dot, lerp, mad, mix, norm, sub, unapply, DEG } from './vec.js';
import { fullPose, REST_POSE, solve } from './skeleton.js';
import { asBody, measure } from './body.js';
import { DEFAULT_CANVAS, placeBody, poseFor } from './render.js';
import { sectionAt, spineAt, torsoSections } from './figure.js';

/** The views drawn for each view set, in the game's strip order. The east side is mirrored. */
export const VIEW_SETS = { Five: ['S', 'SW', 'W', 'NW', 'N'], Two: ['SW', 'NW'], One: ['SW'] };

/** Lines between joints, for drawing the skeleton over a frame. */
export const BONES = [
  ['pelvis', 'waist'], ['waist', 'chest'], ['chest', 'neckBase'], ['neckBase', 'neck'], ['neck', 'head'],
  ...['R', 'L'].flatMap((s) => [
    ['neckBase', 'shoulder' + s], ['shoulder' + s, 'elbow' + s], ['elbow' + s, 'wrist' + s], ['wrist' + s, 'hand' + s],
    ['pelvis', 'hip' + s], ['hip' + s, 'knee' + s], ['knee' + s, 'ankle' + s], ['ankle' + s, 'toe' + s],
  ]),
];

/** What `moveJoint` can drag. `gripR/L` is the point 20 px along a held weapon. */
export const HANDLES = ['pelvis', 'neckBase', 'head', 'wristR', 'wristL', 'elbowR', 'elbowL', 'ankleR', 'ankleL', 'kneeR', 'kneeL', 'gripR', 'gripL'];

const EAST = { SE: 'SW', E: 'W', NE: 'NW' };

/** A pose part of the way from one to another. Words (face, palms) switch half way. */
export function lerpPose(a, b, t) {
  const [p, q] = [fullPose(a), fullPose(b)];
  const out = {};
  for (const key in REST_POSE) {
    const [u, v] = [p[key], q[key]];
    if (key === 'byView') {
      const views = new Set([...Object.keys(u ?? {}), ...Object.keys(v ?? {})]);
      out.byView = null;
      for (const view of views) {
        // Compare the poses as that view sees them, or a cheat on one side would jump.
        const [from, to] = [fullPose({ ...p, ...u?.[view], byView: null }), fullPose({ ...q, ...v?.[view], byView: null })];
        const mid = lerpPose(from, to, t);
        out.byView ??= {};
        out.byView[view] = Object.fromEntries(Object.keys({ ...u?.[view], ...v?.[view] }).map((k) => [k, mid[k]]));
      }
    } else if (typeof u === 'number') out[key] = lerp(u, v, t);
    else if (Array.isArray(u) && Array.isArray(v)) out[key] = u.map((x, i) => lerp(x, v[i], t));
    else out[key] = structuredClone(t < 0.5 ? u : v);
  }
  return out;
}

/** The same pose with left and right swapped. */
export function mirrorPose(pose) {
  const p = fullPose(pose);
  const out = {};
  const flip = {
    root: ([x, y, z]) => [-x, y, z],
    turn: (v) => -v,
    tilt: (v) => v && [v[0], -v[1], -v[2]],
    pelvis: ([a, b, c]) => [a, -b, -c],
    chest: ([a, b, c]) => [a, -b, -c],
    head: ([a, b, c]) => [a, -b, -c],
    swing: ([x, z]) => [-x, z],
  };
  const swapped = (key) => (/[RL]$/.test(key) ? key.slice(0, -1) + (key.endsWith('R') ? 'L' : 'R') : key);
  const one = (from) => Object.fromEntries(Object.entries(from).map(([k, v]) => [swapped(k), flip[k] ? flip[k](v) : v]));
  Object.assign(out, one({ ...p, byView: null }));
  out.byView = p.byView && Object.fromEntries(Object.entries(p.byView).map(([view, own]) => [view, one(own)]));
  // No "-0" in saved files.
  return JSON.parse(JSON.stringify(out, (k, v) => (v === 0 ? 0 : v)));
}

/** A copy of an animation with `count` in-between frames after frame `index` (wraps when looping). */
export function addInBetweens(animation, index, count = 1) {
  const { frames } = animation;
  const next = index + 1 < frames.length ? frames[index + 1] : animation.looping ? frames[0] : frames[index];
  const extra = Array.from({ length: count }, (_, i) => lerpPose(frames[index], next, (i + 1) / (count + 1)));
  const hit = animation.hit_frame;
  return {
    ...animation,
    hit_frame: hit !== null && hit !== undefined && hit > index ? hit + count : hit ?? null,
    frames: [...frames.slice(0, index + 1), ...extra, ...frames.slice(index + 1)].map(fullPose),
  };
}

/** An animation from key poses, evenly filled up to `count` frames. */
export function makeAnimation(name, keys, { count = keys.length, views = 'Two', fps = 8, looping = false, hit_frame = null } = {}) {
  const spans = looping ? keys.length : keys.length - 1;
  const frames = Array.from({ length: count }, (_, i) => {
    const at = looping ? (i / count) * spans : count > 1 ? (i / (count - 1)) * spans : 0;
    const k = Math.min(Math.floor(at + 1e-9), keys.length - 1);
    return lerpPose(keys[k], keys[(k + 1) % keys.length], Math.max(0, at - k));
  });
  return { name, views, fps, looping, hit_frame, frames };
}

function placed({ body, pose, view = 'S', canvas }) {
  const c = { ...DEFAULT_CANVAS, ...canvas };
  const west = EAST[view] ?? view;
  const ground = west === view ? c.ground : [c.width - c.ground[0], c.ground[1]];
  const m = measure(asBody(body));
  return { c, west, flipped: west !== view, m, ctx: placeBody(m, poseFor(pose, west), west, ground) };
}

/** Every joint on the canvas, `{name: {x, y, depth}}`, plus the grip handles: for drawing over a frame. */
export function jointPositions(options) {
  const { c, flipped, ctx } = placed(options);
  const out = {};
  const put = (k, [x, y, depth]) => (out[k] = { x: flipped ? c.width - x : x, y, depth });
  for (const k in ctx.J) put(k, ctx.J[k]);
  for (const s of ['R', 'L']) put('grip' + s, add(ctx.J['hand' + s], ctx.F['hand' + s][1].map((v) => v * 20)));
  return out;
}

/**
 * Where the line of sight through a point is inside the trunk, with room for a hand: [far, near] as steps towards the viewer, or null.
 */
function trunkAlong(m, skel, point, sight) {
  const sections = torsoSections(m);
  const { pelvis, neckBase } = skel.joints;
  const up = norm(sub(neckBase, pelvis));
  const room = m.r.hand + 1;
  let far = null;
  let near = null;
  for (let s = -60; s <= 60; s += 0.5) {
    const p = mad(point, sight, s);
    const t = dot(sub(p, pelvis), up) / m.torso;
    if (t < -0.18 || t > 1.05) continue;
    const { p: middle, f } = spineAt({ skel, m }, t);
    const [half, front, back] = sectionAt(sections, t);
    const [x, , z] = unapply(f, sub(p, middle));
    if ((x / (half + room)) ** 2 + (z / ((z > 0 ? front : back) + room)) ** 2 >= 1) continue;
    far ??= s;
    near = s;
  }
  return far === null ? null : [far, near];
}

/**
 * The place for a dragged hand among all that lie under the mouse. It rises straight up, though the view looks down on it; over the
 * trunk it's in front of it, or behind if that's where it was; and it's nearer or farther if the arm wouldn't reach.
 */
function handPlace(m, skel, eye, side, from, goal, behind) {
  const [x, y] = eye.point(from);
  const sight = eye.undir([0, 0, 1]);
  const rise = y - goal[1];
  let to = add(from, eye.undir([goal[0] - x, -rise, (rise * eye.sinPitch) / eye.cosPitch]));
  const trunk = trunkAlong(m, skel, to, sight);
  if (trunk) to = mad(to, sight, behind ? Math.min(0, trunk[0]) : Math.max(0, trunk[1]));
  const arm = sub(to, skel.joints['shoulder' + side]);
  const middle = -dot(arm, sight);
  const reach = Math.sqrt(Math.max(0, (m.arm * 0.995) ** 2 - dot(arm, arm) + middle * middle));
  return mad(to, sight, Math.max(middle - reach, Math.min(middle + reach, 0)));
}

/**
 * Drags a joint (see `HANDLES`) to canvas point `to` = [x, y] and returns the changed pose. The rest
 * follows: a hand bends its elbow, the pelvis takes the body along while the feet stay put. What the
 * pose has for this view alone (`byView`) is changed only there.
 */
export function moveJoint({ joint, to, ...options }) {
  const west = EAST[options.view] ?? options.view ?? 'S';
  const side = joint.slice(-1);
  const sign = side === 'R' ? -1 : 1;
  const out = (v) => [v[0] * sign, v[1], v[2]];
  const tidy = (v) => v.map((x) => Math.round(x * 1000) / 1000);
  let pose = fullPose(options.pose);
  const put = (key, value) => {
    const own = pose.byView?.[west];
    pose = own && key in own ? { ...pose, byView: { ...pose.byView, [west]: { ...own, [key]: tidy(value) } } } : { ...pose, [key]: tidy(value) };
  };
  let best = pose;
  let nearest = Infinity;
  let vain = 0; // steps that brought it no nearer
  let behind = false; // whether a hand began on the far side of the trunk
  for (let round = 0; round < 7; round++) {
    const { c, flipped, m, ctx } = placed({ ...options, pose });
    const seen = poseFor(pose, west);
    // Unsnapped joints, or small drags would be lost in the rounding.
    const free = solve(m, seen);
    const eye = ctx.view;
    const goal = flipped ? [c.width - to[0], to[1]] : to;
    const here = joint.startsWith('grip') ? add(free.joints['hand' + side], free.frames['hand' + side][1].map((v) => v * 20)) : free.joints[joint];
    const now = eye.point(here);
    const off = Math.hypot(goal[0] - now[0], goal[1] - now[1]);
    // With a limb at its end it gets no nearer, and going on would throw the body about.
    if (off < nearest - 0.3) [best, nearest, vain] = [pose, off, 0];
    else if (++vain > 1) break;
    if (off < 0.05) break;
    const target = eye.back([goal[0], goal[1], now[2]]);
    const d = sub(target, here);
    const { chest, pelvis } = free.frames;
    if (joint.startsWith('wrist')) {
      if (!round) {
        const trunk = trunkAlong(m, free, here, eye.undir([0, 0, 1]));
        behind = Boolean(trunk) && trunk[0] + trunk[1] > 0;
      }
      const step = out(unapply(chest, sub(handPlace(m, free, eye, side, here, goal, behind), here))).map((v) => v / m.arm);
      const next = add(seen['hand' + side], step);
      const l = Math.hypot(...next);
      put('hand' + side, l > 1 ? next.map((v) => v / l) : next);
    } else if (joint.startsWith('ankle')) {
      const next = add(seen['foot' + side], out(unapply(free.whole, d)).map((v) => v / m.leg));
      next[1] = Math.max(0, next[1]);
      put('foot' + side, next);
    } else if (joint.startsWith('elbow') || joint.startsWith('knee')) {
      const arm = joint.startsWith('elbow');
      const [a, b] = arm ? ['shoulder', 'wrist'] : ['hip', 'ankle'];
      const middle = mix(free.joints[a + side], free.joints[b + side], 0.5);
      const axis = norm(sub(free.joints[b + side], free.joints[a + side]));
      const across = sub(target, middle);
      const hint = norm(sub(across, axis.map((v) => v * dot(axis, across))));
      put(joint, out(unapply(arm ? chest : free.whole, hint)));
    } else if (joint.startsWith('grip')) {
      put(joint, out(unapply(chest, norm(sub(target, free.joints['hand' + side])))));
    } else if (joint === 'pelvis') {
      put('root', add(seen.root, (seen.tilt ? d : unapply(free.whole, d)).map((v) => v / m.leg)));
    } else {
      // Head and chest turn round the joint below them.
      const head = joint === 'head';
      const base = free.joints[head ? 'neck' : 'waist'];
      const frame = head ? chest : pelvis;
      const [from, goalV] = [unapply(frame, sub(here, base)), unapply(frame, sub(target, base))];
      const pitch = (Math.atan2(goalV[2], goalV[1]) - Math.atan2(from[2], from[1])) / DEG;
      const roll = (Math.atan2(goalV[0], goalV[1]) - Math.atan2(from[0], from[1])) / DEG;
      const key = head ? 'head' : 'chest';
      const [p, y, r] = seen[key];
      const limit = (v) => Math.max(-80, Math.min(80, v));
      put(key, [limit(p + pitch), y, limit(r + roll)]);
    }
  }
  return best;
}
