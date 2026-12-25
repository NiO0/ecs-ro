/**
 * Shapes on the ground, as functions `(x, z) → distance`: how far a point is from the shape's edge in units,
 * negative inside. For digging water, painting and planting.
 */

/** @typedef {(x: number, z: number) => number} Shape */

export const smooth = (t) => {
  const c = t < 0 ? 0 : t > 1 ? 1 : t;
  return c * c * (3 - 2 * c);
};
export const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

/** A disc; `stretch` over 1 makes it wider from west to east. @returns {Shape} */
export const disc = (cx, cz, radius, stretch = 1) => (x, z) => Math.hypot((x - cx) / stretch, z - cz) - radius;

/** @returns {Shape} */
export const rect = (x0, z0, x1, z1) => (x, z) => {
  const dx = Math.max(x0 - x, x - x1);
  const dz = Math.max(z0 - z, z - z1);
  return dx < 0 && dz < 0 ? Math.max(dx, dz) : Math.hypot(Math.max(dx, 0), Math.max(dz, 0));
};

/** @returns {Shape} */
export const union = (...shapes) => (x, z) => Math.min(...shapes.map((s) => s(x, z)));

/** What is inside the first but not the second. @returns {Shape} */
export const without = (shape, hole) => (x, z) => Math.max(shape(x, z), -hole(x, z));

/** A smooth curve through points (Catmull-Rom), as many short lines. @param {[number, number][]} points */
export function curve(points, steps = 14) {
  if (points.length < 3) return points.map((p) => [...p]);
  const first = points[0];
  const last = points.at(-1);
  const p = [
    [2 * first[0] - points[1][0], 2 * first[1] - points[1][1]],
    ...points,
    [2 * last[0] - points.at(-2)[0], 2 * last[1] - points.at(-2)[1]],
  ];
  const out = [];
  for (let i = 1; i < p.length - 2; i++) {
    for (let k = 0; k < steps; k++) {
      const t = k / steps;
      out.push(
        [0, 1].map(
          (a) =>
            0.5 *
            (2 * p[i][a] +
              (p[i + 1][a] - p[i - 1][a]) * t +
              (2 * p[i - 1][a] - 5 * p[i][a] + 4 * p[i + 1][a] - p[i + 2][a]) * t * t +
              (3 * p[i][a] - p[i - 1][a] - 3 * p[i + 1][a] + p[i + 2][a]) * t ** 3),
        ),
      );
    }
  }
  out.push([...last]);
  return out;
}

/** A band along a smooth curve through `points`, `width` wide. @returns {Shape} */
export function band(points, width) {
  const line = curve(points);
  if (line.length === 1) return disc(line[0][0], line[0][1], width / 2);
  return (x, z) => nearest(line, x, z).distance - width / 2;
}

/** The nearest point on a line of points: `{distance, dx, dz}`, with the way the line runs there. */
export function nearest(line, x, z) {
  let distance = Infinity;
  let dx = 0;
  let dz = 0;
  for (let i = 0; i + 1 < line.length; i++) {
    const [ax, az] = line[i];
    const rx = line[i + 1][0] - ax;
    const rz = line[i + 1][1] - az;
    const t = clamp(((x - ax) * rx + (z - az) * rz) / (rx * rx + rz * rz + 1e-12), 0, 1);
    const d = Math.hypot(x - ax - t * rx, z - az - t * rz);
    if (d < distance) [distance, dx, dz] = [d, rx, rz];
  }
  return { distance, dx, dz };
}

/**
 * Water running along a curve at up to `speed` units per second: fastest in the middle, slower towards the
 * edges, gone a little beyond them. `(x, z) → [vx, vz]`
 */
export function current(points, width, speed, fade = 0.8) {
  const line = curve(points);
  const half = width / 2;
  const runs = line.slice(1).map((p, i) => [p[0] - line[i][0], p[1] - line[i][1]]);
  const d = new Float64Array(runs.length);
  return (x, z) => {
    let near = Infinity;
    for (let i = 0; i < runs.length; i++) {
      const [rx, rz] = runs[i];
      const ox = x - line[i][0];
      const oz = z - line[i][1];
      const t = clamp((ox * rx + oz * rz) / (rx * rx + rz * rz + 1e-12), 0, 1);
      d[i] = Math.hypot(ox - t * rx, oz - t * rz);
      if (d[i] < near) near = d[i];
    }
    if (near > half + fade) return [0, 0];
    // The directions of all the stretches near by, so bends turn the water smoothly.
    let wx = 0;
    let wz = 0;
    for (let i = 0; i < runs.length; i++) {
      const w = Math.exp(-(((d[i] - near) / 0.5) ** 2));
      wx += runs[i][0] * w;
      wz += runs[i][1] * w;
    }
    const v = (speed * (1 - 0.45 * smooth(near / half)) * (1 - smooth((near - half) / fade))) / (Math.hypot(wx, wz) || 1);
    return [wx * v, wz * v];
  };
}

/** Places in even steps along a line of points, its end included: `[x, z, dx, dz]`, with the direction it runs there. */
export function stepsAlong(line, step) {
  const out = [];
  let left = 0;
  for (let i = 0; i + 1 < line.length; i++) {
    const [[ax, az], [bx, bz]] = [line[i], line[i + 1]];
    const long = Math.hypot(bx - ax, bz - az);
    if (long < 1e-6) continue;
    const [dx, dz] = [(bx - ax) / long, (bz - az) / long];
    for (; left < long; left += step) out.push([ax + dx * left, az + dz * left, dx, dz]);
    left -= long;
  }
  const [x, z] = line.at(-1);
  if (!out.length || Math.hypot(x - out.at(-1)[0], z - out.at(-1)[1]) > step * 0.2) out.push([x, z, ...(out.at(-1)?.slice(2) ?? [0, 0])]);
  return out;
}
