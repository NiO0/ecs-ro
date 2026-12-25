// Small vector and frame helpers. A vector is [x, y, z]; a frame is three axes [x, y, z].
//
// Character space, in pixels: +x is the character's LEFT, +y is up, +z is the way they face.
// The ground is y = 0.

export const DEG = Math.PI / 180;

export const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const mul = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
/** a + b·s */
export const mad = (a, b, s) => [a[0] + b[0] * s, a[1] + b[1] * s, a[2] + b[2] * s];
export const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a, b) => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
export const len = (a) => Math.hypot(a[0], a[1], a[2]);
export const mix = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
export const lerp = (a, b, t) => a + (b - a) * t;
export const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
export const smooth = (a, b, v) => {
  const t = clamp((v - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

export function norm(a) {
  const l = Math.hypot(a[0], a[1], a[2]);
  return l > 1e-9 ? [a[0] / l, a[1] / l, a[2] / l] : [0, 1, 0];
}

export const IDENTITY = [
  [1, 0, 0],
  [0, 1, 0],
  [0, 0, 1],
];

/** A direction or offset given in a frame's axes, in the space the frame lives in. */
export const apply = (f, v) => [
  f[0][0] * v[0] + f[1][0] * v[1] + f[2][0] * v[2],
  f[0][1] * v[0] + f[1][1] * v[1] + f[2][1] * v[2],
  f[0][2] * v[0] + f[1][2] * v[1] + f[2][2] * v[2],
];

/** The other way round: how a vector looks from inside a frame. */
export const unapply = (f, v) => [dot(f[0], v), dot(f[1], v), dot(f[2], v)];

/** Child frame `b` given inside frame `a`. */
export const compose = (a, b) => [apply(a, b[0]), apply(a, b[1]), apply(a, b[2])];

/**
 * A frame from angles in degrees. pitch: lean forward; yaw: turn to the character's left;
 * roll: lean to the character's left.
 */
export function euler(pitch = 0, yaw = 0, roll = 0) {
  const [cp, sp] = [Math.cos(pitch * DEG), Math.sin(pitch * DEG)];
  const [cy, sy] = [Math.cos(yaw * DEG), Math.sin(yaw * DEG)];
  const [cr, sr] = [Math.cos(-roll * DEG), Math.sin(-roll * DEG)];
  const ry = [[cy, 0, -sy], [0, 1, 0], [sy, 0, cy]];
  const rx = [[1, 0, 0], [0, cp, sp], [0, -sp, cp]];
  const rz = [[cr, sr, 0], [-sr, cr, 0], [0, 0, 1]];
  return compose(compose(ry, rx), rz);
}

/** Between two frames; good enough for the small turns between pelvis and chest. */
export function mixFrames(a, b, t) {
  const y = norm(mix(a[1], b[1], t));
  let z = mix(a[2], b[2], t);
  z = norm(mad(z, y, -dot(z, y)));
  return [cross(y, z), y, z];
}

/** A frame whose y axis is `up`, with z as near to `front` as it can be. */
export function frameFrom(up, front) {
  const y = norm(up);
  let z = mad(front, y, -dot(front, y));
  if (len(z) < 1e-4) z = Math.abs(y[2]) < 0.9 ? mad([0, 0, 1], y, -y[2]) : mad([0, 1, 0], y, -y[1]);
  z = norm(z);
  return [cross(y, z), y, z];
}

/** A number in 0..1 that is always the same for the same input: "random" without randomness. */
export function hash(n) {
  const s = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return s - Math.floor(s);
}
