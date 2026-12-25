// The poses of every animation, as plain data. Numbers follow REST_POSE in skeleton.js: hands and
// feet are targets in arm and leg lengths, [out, up, forward].
import { fullPose } from './skeleton.js';

const W = 8;

/** A walk is one motion played twice, half a step apart, so it is written as a formula. */
function walkFrame(i) {
  const phase = i / W;
  const foot = (p) => {
    p = ((p % 1) + 1) % 1;
    const reach = 0.4;
    // On the ground the foot slides back at an even speed, exactly as the ground passes under it.
    if (p <= 0.5) {
      const toe = p < 0.06 ? -16 : p > 0.44 ? 30 : 0;
      return { at: [-0.1, 0, reach - reach * 4 * p], toe: [toe, -6] };
    }
    const t = (p - 0.5) / 0.5;
    const forward = -reach + 2 * reach * (t * t * (3 - 2 * t) * 0.75 + t * 0.25);
    return { at: [-0.1, 0.2 * Math.sin(Math.PI * Math.min(1, t * 1.08)) ** 0.9 || 0, forward], toe: [44 * (1 - t) ** 1.3 - 14 * t * t, -6] };
  };
  const r = foot(phase);
  const l = foot(phase + 0.5);
  const s = Math.cos(phase * 2 * Math.PI); // 1 when the right foot is in front
  const bob = -Math.cos(phase * 4 * Math.PI); // -1 with both feet down, 1 in passing
  const hand = (k) => [0.24, -0.9 + 0.06 * k * k, 0.06 + 0.42 * k];
  return {
    carry: true,
    root: [0, bob * 0.028 - 0.03, 0],
    pelvis: [2, 6 * s, 0],
    chest: [3, -13 * s, 0],
    head: [-3, 7 * s, 0],
    handR: hand(-s), handL: hand(s),
    elbowR: [0.35, -0.3, -1], elbowL: [0.35, -0.3, -1],
    footR: r.at, footL: l.at, toeR: r.toe, toeL: l.toe,
    kneeR: [0.12, 0, 1], kneeL: [0.12, 0, 1],
    swing: [0.35 * Math.sin(phase * 2 * Math.PI), -0.45 - 0.15 * bob],
  };
}

const breathe = (d) => ({ carry: true, root: [0, 0, 0], handR: [0.24, -0.93 + d, 0.1], handL: [0.24, -0.93 + d, 0.1] });

const READY = {
  root: [0, -0.08, 0.02], pelvis: [6, -14, 0], chest: [8, -8, 0], head: [-10, 20, 0],
  footR: [0.26, 0, -0.08], footL: [0.22, 0, 0.1], toeR: [0, 14], toeL: [0, 4],
  handR: [0.34, -0.55, 0.3], handL: [0.24, -0.34, 0.5],
  elbowR: [1, -0.4, -0.7], elbowL: [1, -0.6, -0.5],
  gripR: [0.15, 0.75, 0.7], gripL: [0, 0.4, 1],
};

const pose = (base, changes) => ({ ...base, ...changes });

function stanceFrame(i) {
  const d = [0, 0.012, 0.03, 0.03, 0.018, 0.006][i];
  return pose(READY, { root: [0, -0.08 - d, 0.02], handR: [0.34, -0.55 - d * 0.4, 0.3], handL: [0.24, -0.34 - d * 0.8, 0.5] });
}


// Feet of a strike: a long step, back heel up.
// The feet stand on one line, so the step is as wide seen from the front corner as from the back.
const LUNGE = { footR: [-0.1, 0, -0.6], footL: [-0.1, 0, 0.5], toeR: [30, 14], toeL: [0, -14], kneeL: [0.15, 0, 1], kneeR: [0.4, 0, 1] };
// Feet of a wind-up. Mostly apart sideways: one foot far behind the other hides it from the front corner.
const STEP = { footR: [0.3, 0, -0.12], footL: [0.22, 0, 0.12], toeR: [0, 16], toeL: [0, 0] };

// A quick stab or punch: coil, thrust, hold, back to ready.
const THRUST = [
  pose(READY, { pelvis: [4, -28, 0], chest: [4, -20, 0], head: [-6, 42, 0], handR: [0.3, -0.4, 0.1] }),
  pose(READY, { ...STEP, root: [0, -0.06, -0.08], pelvis: [0, -34, 0], chest: [0, -30, -4], head: [-2, 58, 0], handR: [0.42, -0.22, -0.3], handL: [0.1, -0.2, 0.62], gripR: [-0.1, 0.1, 1] }),
  pose(READY, { ...STEP, root: [0, -0.1, 0.04], pelvis: [6, -6, 0], chest: [8, 4, 0], head: [-8, 4, 0], handR: [0.1, -0.16, 0.6], handL: [0.3, -0.42, 0.3], gripR: [-0.1, 0.05, 1] }),
  pose(READY, { ...LUNGE, root: [0, -0.16, 0.14], pelvis: [10, 12, 0], chest: [10, 16, 0], head: [-12, -26, 0], handR: [0.4, 0.06, 0.9], handL: [0.5, -0.55, -0.2], gripR: [0.42, 0.08, 1] }),
  pose(READY, { ...LUNGE, root: [0, -0.17, 0.12], pelvis: [10, 10, 0], chest: [10, 14, 0], head: [-12, -22, 0], handR: [0.36, 0.02, 0.88], handL: [0.48, -0.58, -0.14], gripR: [0.38, 0.05, 1] }),
  pose(READY, { ...STEP, root: [0, -0.09, 0.05], pelvis: [6, -8, 0], chest: [8, 0, 0], head: [-10, 8, 0], handR: [0.16, -0.44, 0.56], handL: [0.2, -0.5, 0.4] }),
];

// A slash from over the right shoulder down to the left hip. The two frames before the hit are the
// wind-up, where the eye needs time; the cut itself is one frame.
const SLASH = [
  pose(READY, { ...STEP, root: [0, -0.05, -0.04], pelvis: [2, -28, 0], chest: [2, -20, -4], head: [-4, 42, 0], handR: [0.5, -0.04, 0.12], gripR: [0.4, 1, 0] }),
  pose(READY, { ...STEP, root: [0, -0.04, -0.1], pelvis: [-4, -34, 0], chest: [-6, -30, -8], head: [4, 58, 0], handR: [0.42, 0.52, -0.14], gripR: [0.3, 0.45, -0.9], handL: [0.1, -0.12, 0.66], elbowR: [1, 0, -0.3] }),
  pose(READY, { ...STEP, root: [0, -0.07, 0], pelvis: [2, -14, 0], chest: [4, -8, -2], head: [-4, 20, 0], handR: [0.44, 0.42, 0.35], gripR: [1, 0.36, 0.1], handL: [0.3, -0.3, 0.45], elbowR: [1, 0, -0.1] }),
  pose(READY, { ...LUNGE, root: [0, -0.17, 0.14], pelvis: [12, 8, 0], chest: [14, 12, 4], head: [-16, -18, 0], handR: [0.34, 0.02, 0.92], gripR: [0.3, 0.05, 1], handL: [0.5, -0.55, -0.2] }),
  pose(READY, { ...LUNGE, root: [0, -0.2, 0.15], pelvis: [14, 22, 0], chest: [16, 26, 6], head: [-18, -40, 0], handR: [-0.38, -0.5, 0.7], gripR: [-0.9, -0.5, 0.45], handL: [0.52, -0.55, -0.3] }),
  pose(READY, { ...STEP, root: [0, -0.12, 0.06], pelvis: [10, 10, 0], chest: [12, 14, 2], head: [-14, -16, 0], handR: [-0.24, -0.58, 0.58], gripR: [-0.8, -0.2, 0.7], handL: [0.34, -0.6, 0.1] }),
];

// Both hands over the head, then down hard: staffs and maces.
const OVERHEAD = [
  pose(READY, { ...STEP, root: [0, -0.05, -0.02], pelvis: [2, -12, 0], chest: [0, -4, 0], head: [-4, 14, 0], handR: [0.02, -0.05, 0.62], handL: [0, -0.2, 0.66], gripR: [-0.1, 1, 0.2], gripL: [-0.1, 1, 0.2] }),
  pose(READY, { ...STEP, root: [0, 0, -0.08], pelvis: [-6, -10, 0], chest: [-10, -4, 0], head: [6, 12, 0], handR: [-0.04, 0.72, -0.1], handL: [-0.12, 0.68, 0.02], gripR: [0.25, 0.1, -1], gripL: [0.25, 0.1, -1], elbowR: [1, 0.1, 0.1], elbowL: [1, 0.1, 0.1] }),
  pose(READY, { ...STEP, root: [0, 0.01, -0.04], pelvis: [-2, -8, 0], chest: [-6, -2, 0], head: [2, 10, 0], handR: [0.02, 0.58, 0.24], handL: [-0.12, 0.5, 0.34], gripR: [0.9, 0.16, -0.6], gripL: [0.9, 0.16, -0.6], elbowR: [1, 0.1, 0.1], elbowL: [1, 0.1, 0.1] }),
  pose(READY, { ...LUNGE, root: [0, -0.18, 0.12], pelvis: [16, 0, 0], chest: [18, 0, 0], head: [-22, 0, 0], handR: [-0.02, 0.06, 0.86], handL: [-0.26, -0.1, 0.8], gripR: [0.1, -0.1, 1], gripL: [-0.1, 0.12, 1] }),
  pose(READY, { ...LUNGE, root: [0, -0.21, 0.13], pelvis: [20, 0, 0], chest: [22, 0, 0], head: [-26, 0, 0], handR: [-0.12, -0.2, 0.86], handL: [-0.16, -0.36, 0.76], gripR: [0.35, -0.12, 1], gripL: [0.35, -0.12, 1] }),
  pose(READY, { ...STEP, root: [0, -0.1, 0.05], pelvis: [10, -8, 0], chest: [12, -2, 0], head: [-14, 10, 0], handR: [0.02, -0.4, 0.68], handL: [0, -0.5, 0.62], gripR: [0, 0.3, 1], gripL: [0, 0.3, 1] }),
];

// The bow is in the left hand; the archer stands side-on, so the chest turns to the right.
const SIDE_ON = { ...STEP, footR: [-0.08, 0, -0.34], footL: [-0.1, 0, 0.36], toeR: [0, 44], toeL: [0, -10], pelvis: [0, -42, 0], chest: [0, -26, 0], head: [-2, 66, 0], elbowL: [0.2, -1, -0.4], elbowR: [1, 0.15, -0.3] };
const SHOOT = [
  pose(READY, { ...SIDE_ON, pelvis: [2, -32, 0], chest: [4, -16, 0], head: [-4, 46, 0], root: [0, -0.06, 0], handL: [0.5, -0.5, 0.55], handR: [-0.1, -0.5, 0.6], gripL: [0, 1, 0.1] }),
  pose(READY, { ...SIDE_ON, root: [0, -0.05, 0], handL: [0.86, -0.06, 0.46], handR: [-0.42, -0.02, 0.74], gripL: [0, 1, 0], nock: true }),
  pose(READY, { ...SIDE_ON, root: [0, -0.05, -0.01], handL: [0.89, 0.02, 0.42], handR: [-0.3, 0.08, 0.5], gripL: [0, 1, 0], nock: true }),
  pose(READY, { ...SIDE_ON, root: [0, -0.05, -0.03], chest: [0, -28, -4], handL: [0.9, 0.05, 0.4], handR: [-0.06, 0.14, 0.36], gripL: [0, 1, 0], nock: true }),
  pose(READY, { ...SIDE_ON, root: [0, -0.05, -0.02], chest: [0, -30, -4], handL: [0.91, 0.04, 0.4], handR: [0.3, 0.14, 0.12], gripL: [0, 1, 0], palmR: 'open' }),
  pose(READY, { ...SIDE_ON, root: [0, -0.05, 0], handL: [0.88, -0.02, 0.44], handR: [0.4, 0.02, -0.02], gripL: [0, 1, 0.08], palmR: 'open' }),
  pose(READY, { ...SIDE_ON, pelvis: [2, -34, 0], chest: [4, -18, 0], head: [-4, 48, 0], root: [0, -0.06, 0], handL: [0.6, -0.42, 0.5], handR: [0.2, -0.45, 0.4], gripL: [0, 1, 0.15] }),
];

// The right hand stops at shoulder height: a staff held higher would leave the canvas.
const castFrame = (i) => {
  const s = Math.sin((i / 4) * Math.PI * 2);
  return pose(READY, {
    root: [0, -0.03 + 0.012 * s, 0], pelvis: [0, 0, 0], chest: [-6, 0, 0], head: [-8, 0, 0],
    footR: [0.26, 0, -0.05], footL: [0.24, 0, 0.05], toeR: [0, 6], toeL: [0, 0],
    handR: [0.6, 0.06 + 0.03 * s, 0.5], handL: [0.62, 0.5 + 0.03 * s, 0.3],
    elbowR: [1, -0.6, -0.2], elbowL: [1, -0.6, -0.2], palmR: 'open', palmL: 'open', gripR: [0.3, 1, 0.1], gripL: [0.9, 0.5, 0.1],
    swing: [0.2 * Math.cos((i / 4) * Math.PI * 2), 0.25 + 0.1 * s],
    byView: { NW: { handR: [0.7, -0.14 + 0.03 * s, 0.4], gripR: [0.6, 1, 0] } },
  });
};

const HURT = [
  pose(READY, { root: [0, -0.1, -0.14], pelvis: [-10, -8, 0], chest: [-14, -10, -6], head: [20, 10, -8], footR: [0.3, 0, -0.16], footL: [0.26, 0, 0.12], toeR: [0, 14], toeL: [-18, 0],
    handR: [0.62, -0.42, 0.34], handL: [0.6, -0.3, 0.42], elbowR: [1, -0.3, -0.5], elbowL: [1, -0.3, -0.5], palmR: 'open', palmL: 'open', face: 'hurt', swing: [0, 0.7] }),
  pose(READY, { root: [0, -0.14, -0.1], pelvis: [2, -10, 0], chest: [10, -8, -3], head: [16, 8, -4], footR: [0.3, 0, -0.14], footL: [0.26, 0, 0.1], toeR: [0, 14], toeL: [0, 0],
    handR: [0.34, -0.56, 0.4], handL: [0.3, -0.42, 0.56], elbowR: [1, -0.3, -0.7], elbowL: [1, -0.3, -0.7], face: 'hurt', swing: [0, 0.3] }),
];

// On the back, arms spread, one knee a little up. Turned so the body lies across the picture in both
// views, and rolled towards the viewer so more than its side shows.
const LYING = {
  root: [-0.8, 0.2, -0.4], tilt: [-90, -22, 0], pelvis: [0, 16, 0], chest: [0, 8, 4], head: [4, 26, 6],
  footR: [0.1, 0, 0.05], footL: [0.3, 0.05, 0.1], toeR: [34, 14], toeL: [26, 24], kneeL: [0.8, 0, 1],
  handR: [0.62, 0.45, -0.1], handL: [0.42, -0.78, -0.12], elbowR: [0.4, -0.5, 1], elbowL: [0.3, -0.6, 1], palmR: 'open', palmL: 'open', face: 'closed',
  gripR: [1, 0.25, 0], gripL: [0.2, -1, 0],
  byView: { NW: { tilt: [-90, 24, 0], root: [-0.9, 0.2, 1.2], gripR: [1, -0.3, 0] } },
};

const SITTING = {
  carry: true, root: [0, -0.86, -0.04], pelvis: [-8, 0, 0], chest: [12, 0, 0], head: [-4, 0, 0],
  footR: [-0.12, 0, 0.42], footL: [-0.12, 0, 0.42], toeR: [0, 30], toeL: [0, 30],
  kneeR: [1, 0.5, 0.3], kneeL: [1, 0.5, 0.3],
  handR: [0.3, -0.72, 0.42], handL: [0.3, -0.72, 0.42], elbowR: [1, -0.3, -0.6], elbowL: [1, -0.3, -0.6],
  gripR: [0.5, 0.3, 1], gripL: [0.5, 0.3, 1],
};

/**
 * Name → `{name, views, fps, looping, hit_frame, frames: [pose, ...]}`. Names, view sets and timing
 * are the ones the game asks for (`.sprite.ron`).
 */
export const ANIMATIONS = build({
  idle: { views: 'Five', fps: 4, looping: true, frames: [breathe(0), breathe(0.012), breathe(0.035), breathe(0.02)] },
  walk: { views: 'Five', fps: 12, looping: true, frames: Array.from({ length: W }, (_, i) => walkFrame(i)) },
  sit: { views: 'Five', fps: 4, looping: true, frames: [SITTING] },
  stance: { views: 'Two', fps: 6, looping: true, frames: Array.from({ length: 6 }, (_, i) => stanceFrame(i)) },
  attack: { views: 'Two', fps: 12, looping: false, hit_frame: 3, frames: THRUST },
  attack_sword: { views: 'Two', fps: 12, looping: false, hit_frame: 3, frames: SLASH },
  attack_rod: { views: 'Two', fps: 12, looping: false, hit_frame: 3, frames: OVERHEAD },
  attack_bow: { views: 'Two', fps: 10, looping: false, hit_frame: 4, frames: SHOOT },
  cast: { views: 'Two', fps: 6, looping: true, frames: [0, 1, 2, 3].map(castFrame) },
  hurt: { views: 'Two', fps: 8, looping: false, frames: HURT },
  dead: { views: 'Two', fps: 8, looping: false, frames: [LYING] },
});

function build(defs) {
  const out = {};
  for (const name in defs) {
    const d = defs[name];
    out[name] = { name, views: d.views, fps: d.fps, looping: d.looping, hit_frame: d.hit_frame ?? null, frames: d.frames.map(fullPose) };
  }
  return out;
}
