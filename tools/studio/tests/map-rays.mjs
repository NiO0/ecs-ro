/**
 * Looks at a map as an eye does, for the tests: which surface a ray meets first.
 *
 *     const see = eyeOn(m, map, kit);
 *     see.down(x, z)                       // {kind: "water" | "fall" | "ground" | "rock", y} from right above
 *     see.first([x, y, z], [dx, dy, dz])   // the same along any line, with `far`
 */

/** @param {object} m the Map Builder's modules @returns what a ray meets, or `null` */
export function eyeOn(m, map, kit) {
  const live = new m.LiveMap(map, kit).everything();
  const all = [];
  const add = (kind, { positions: p, indices }, place = (x, y, z) => [x, y, z], id = null) => {
    for (let i = 0; i < indices.length; i += 3) {
      const [a, b, c] = [0, 1, 2].map((k) => place(...p.subarray(indices[i + k] * 3, indices[i + k] * 3 + 3)));
      all.push({ kind, id, a, b, c, x0: Math.min(a[0], b[0], c[0]), x1: Math.max(a[0], b[0], c[0]), z0: Math.min(a[2], b[2], c[2]), z1: Math.max(a[2], b[2], c[2]) });
    }
  };
  for (const { parts } of live.floors) for (const part of parts) add("ground", part);
  for (const { parts } of live.cliffs) for (const part of parts) add("rock", part);
  for (const { id, surface } of live.water ?? []) if (surface) add("water", surface, undefined, id);
  for (const { id, x, z, yaw, parts } of live.falls ?? []) {
    const [s, c] = [Math.sin((yaw * Math.PI) / 180), Math.cos((yaw * Math.PI) / 180)];
    for (const part of parts) if (part.material === "waterfall_sheet") add("fall", part, (px, py, pz) => [x + px * c + pz * s, py, z - px * s + pz * c], id);
  }
  const buckets = new Map();
  for (const t of all) {
    for (let j = Math.floor(t.z0); j <= Math.floor(t.z1); j++) {
      for (let i = Math.floor(t.x0); i <= Math.floor(t.x1); i++) {
        const key = `${i},${j}`;
        if (!buckets.has(key)) buckets.set(key, []);
        buckets.get(key).push(t);
      }
    }
  }
  const sub = (p, q) => [p[0] - q[0], p[1] - q[1], p[2] - q[2]];
  const cross = (p, q) => [p[1] * q[2] - p[2] * q[1], p[2] * q[0] - p[0] * q[2], p[0] * q[1] - p[1] * q[0]];
  const dot = (p, q) => p[0] * q[0] + p[1] * q[1] + p[2] * q[2];
  /** How far along the ray the triangle is, or Infinity. */
  const hit = ({ a, b, c }, from, way) => {
    const [e, f] = [sub(b, a), sub(c, a)];
    const p = cross(way, f);
    const det = dot(e, p);
    if (Math.abs(det) < 1e-12) return Infinity;
    const t = sub(from, a);
    const u = dot(t, p) / det;
    if (u < -1e-6 || u > 1 + 1e-6) return Infinity;
    const q = cross(t, e);
    const v = dot(way, q) / det;
    if (v < -1e-6 || u + v > 1 + 1e-6) return Infinity;
    const far = dot(f, q) / det;
    return far > 1e-6 ? far : Infinity;
  };
  const first = (from, way, { reach = 12, kinds = null } = {}) => {
    const seen = new Set();
    let best = null;
    const steps = Math.ceil(reach * 4 * Math.hypot(way[0], way[2])) + 1;
    for (let s = 0; s <= steps; s++) {
      const [x, z] = [from[0] + (way[0] * reach * s) / steps, from[2] + (way[2] * reach * s) / steps];
      for (const t of buckets.get(`${Math.floor(x)},${Math.floor(z)}`) ?? []) {
        if (seen.has(t) || (kinds && !kinds.includes(t.kind))) continue;
        seen.add(t);
        const far = hit(t, from, way);
        if (far <= reach && (!best || far < best.far)) best = { kind: t.kind, id: t.id, far, y: from[1] + way[1] * far };
      }
    }
    return best;
  };
  return { first, down: (x, z, options) => first([x, 60, z], [0, -1, 0], { reach: 120, ...options }), triangles: all };
}
