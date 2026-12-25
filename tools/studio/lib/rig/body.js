// Body shapes: a handful of measures a slider can change, and the presets.
import { DEG } from './vec.js';

/** How steeply the figure is seen from above, in degrees. Sprites are drawn for one angle. */
export const PITCH = 27;

/**
 * What can be changed on a body: `{key: {label, min, max, step}}`, for the tool's sliders.
 * Sizes are pixels on the finished sprite; the rest are factors around 1 or shares.
 */
export const BODY_PARAMS = {
  height: { label: 'Height (px)', min: 56, max: 108, step: 1 },
  head: { label: 'Head size (px)', min: 16, max: 28, step: 0.5 },
  neck: { label: 'Neck length (px)', min: 1, max: 6, step: 0.5 },
  shoulders: { label: 'Shoulder width (px)', min: 10, max: 26, step: 0.5 },
  hips: { label: 'Hip width (px)', min: 10, max: 26, step: 0.5 },
  legs: { label: 'Leg length', min: 0.42, max: 0.62, step: 0.01 },
  arms: { label: 'Arm length', min: 0.36, max: 0.52, step: 0.01 },
  armSize: { label: 'Arm thickness', min: 0.6, max: 1.8, step: 0.05 },
  legSize: { label: 'Leg thickness', min: 0.6, max: 1.6, step: 0.05 },
  chest: { label: 'Chest', min: 0.7, max: 1.5, step: 0.05 },
  bust: { label: 'Bust', min: 0, max: 1, step: 0.05 },
  waist: { label: 'Waist', min: 0.7, max: 1.6, step: 0.05 },
  belly: { label: 'Belly', min: 0, max: 1, step: 0.05 },
  hands: { label: 'Hand size', min: 0.7, max: 1.5, step: 0.05 },
  feet: { label: 'Foot size', min: 0.7, max: 1.5, step: 0.05 },
};

const WOMAN = {
  height: 93, head: 22, neck: 2.5, shoulders: 16.5, hips: 19, legs: 0.525, arms: 0.42,
  armSize: 1.12, legSize: 1.16, chest: 1.1, bust: 0.7, waist: 1.1, belly: 0, hands: 1.25, feet: 1.2,
  jaw: 1, undergarment: 'top', eyes: 'round',
};

export const PRESETS = {
  woman: { name: 'Woman', ...WOMAN },
  man: {
    name: 'Man', ...WOMAN,
    height: 95, head: 21.5, neck: 3, shoulders: 21.5, hips: 17, legs: 0.52, arms: 0.43,
    armSize: 1.42, legSize: 1.22, chest: 1.42, bust: 0, waist: 1.42, hands: 1.45, feet: 1.24,
    jaw: 1.1, undergarment: 'shorts', eyes: 'sharp',
  },
  child: {
    name: 'Child', ...WOMAN,
    height: 70, head: 21, neck: 1.5, shoulders: 13, hips: 14, legs: 0.49, arms: 0.43,
    armSize: 0.95, legSize: 0.92, chest: 0.9, bust: 0, waist: 1.12, hands: 1, feet: 0.95,
    jaw: 0.96, undergarment: 'top', eyes: 'round',
  },
  stocky: {
    name: 'Stocky', ...WOMAN,
    height: 84, head: 22.5, neck: 1.5, shoulders: 22.5, hips: 20, legs: 0.46, arms: 0.47,
    armSize: 1.5, legSize: 1.28, chest: 1.32, bust: 0, waist: 1.55, belly: 0.55, hands: 1.3, feet: 1.25,
    jaw: 1.12, undergarment: 'shorts', eyes: 'sharp',
  },
  tall: {
    name: 'Tall', ...WOMAN,
    height: 99, head: 21, neck: 3.5, shoulders: 21, hips: 17.5, legs: 0.545, arms: 0.44,
    armSize: 1.25, legSize: 1.16, chest: 1.3, bust: 0, waist: 1.25, hands: 1.35, feet: 1.25,
    jaw: 0.98, undergarment: 'shorts', eyes: 'gentle',
  },
};

/** A body from a preset name or an object of changes (`{preset: 'man', height: 90}`). */
export function makeBody(preset = 'woman') {
  const changes = typeof preset === 'string' ? { preset } : preset;
  const base = PRESETS[changes.preset ?? 'woman'];
  if (!base) throw new Error(`no body preset ${JSON.stringify(changes.preset)}`);
  return { preset: 'woman', ...base, ...changes };
}

/** Accepts what callers have: nothing, a preset name, changes, or a whole body. */
export const asBody = (body) => (body && typeof body === 'object' && 'undergarment' in body ? body : makeBody(body ?? 'woman'));

/**
 * The measures the drawing needs, in character space. Upright lengths look shorter from above, so
 * they are stretched here: a body of height 93 is 93 px tall on the sprite.
 */
export function measure(body) {
  const stretch = 1 / Math.cos(PITCH * DEG);
  const h = body.head;
  const chin = body.height - 2 - h; // the toes reach about 2 px below the ground point
  const neckBase = chin - body.neck + 1.5;
  const hip = neckBase * body.legs;
  const ankle = 4.4 * body.feet;
  const leg = (hip - ankle) * stretch * 1.006; // a hair longer than needed: knees never lock
  const arm = neckBase * body.arms * stretch;
  const s = body.legSize;
  const a = body.armSize;
  return {
    body,
    stretch,
    head: h,
    neckBase: neckBase * stretch,
    torso: (neckBase - hip) * stretch,
    neck: (body.neck + h * 0.16) * stretch,
    hipY: hip * stretch,
    hipHalf: body.hips * 0.27,
    shoulderHalf: body.shoulders / 2,
    shoulderDrop: (3.55 * a + 0.5) * stretch,
    thigh: leg * 0.5,
    shin: leg * 0.5,
    leg,
    upperArm: arm * 0.5,
    foreArm: arm * 0.5,
    arm,
    ankle,
    foot: 7.6 * body.feet,
    heel: 3.4 * body.feet,
    // Radii along the limbs.
    r: {
      shoulder: 3.55 * a, upperArm: 3.35 * a, elbow: 2.75 * a, foreArm: 2.95 * a, wrist: 2.2 * a,
      hip: 5.5 * s, thigh: 5.1 * s, knee: 3.85 * s, calf: 4.05 * s, ankle: 2.75 * s,
      hand: 2.75 * body.hands, neck: 2.9 * (0.6 + 0.4 * a),
    },
    // Rest place of the feet: a little apart, toes out.
    footOut: body.hips * 0.27 + 1.3,
    toesOut: 11,
  };
}
