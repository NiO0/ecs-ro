/**
 * Lines and paths as rows of places close together, for finding what lies near what and where two of them cross.
 *
 *     const way = wayOf("roads path1", course.places(), 1.5);
 *     nearOn(way, x, z)              // {s, x, z, dx, dz, distance}: the nearest place on it
 *     crossingsOf(way, other)        // [{s: [own length, the other's], x, z}]
 */

import { clamp } from "./shapes.js";

const HAIR = 1e-6;
/** So many short lines have a box together, so that most of a way needn't be looked at. */
const FEW = 12;

/**
 * @typedef {object} Way
 * @property {string} by what it is, "roads path2"
 * @property {number[]} xs its places
 * @property {number[]} zs
 * @property {number[]} ss how far along it they are
 * @property {number} half half its width
 * @property {number} width
 * @property {boolean} lifted it stands higher than the ground beside it
 * @property {boolean} closed
 * @property {{x0: number, z0: number, x1: number, z1: number}} box
 * @property {{from: number, to: number, x0: number, z0: number, x1: number, z1: number}[]} blocks
 */

/** @param {{x: number, z: number}[]} places @param {{closed?: boolean, lifted?: boolean, beyond?: number}} [options] @returns {Way} */
export function wayOf(by, places, half, { closed = false, lifted = false, beyond = 0 } = {}) {
  const [xs, zs] = [places.map((p) => p.x), places.map((p) => p.z)];
  if (!closed && beyond && xs.length > 1) {
    // Its end counts as soon as its edge is there, not only its middle.
    const on = (i, j) => {
      const l = Math.hypot(xs[i] - xs[j], zs[i] - zs[j]) || 1;
      return [xs[i] + ((xs[i] - xs[j]) / l) * beyond, zs[i] + ((zs[i] - zs[j]) / l) * beyond];
    };
    const back = Math.min(3, xs.length - 1);
    const [first, last] = [on(0, back), on(xs.length - 1, xs.length - 1 - back)];
    xs.unshift(first[0]);
    zs.unshift(first[1]);
    xs.push(last[0]);
    zs.push(last[1]);
  }
  const ss = [0];
  for (let i = 1; i < xs.length; i++) ss.push(ss[i - 1] + Math.hypot(xs[i] - xs[i - 1], zs[i] - zs[i - 1]));
  const boxOf = (from, to) => {
    const box = { x0: Infinity, z0: Infinity, x1: -Infinity, z1: -Infinity };
    for (let i = from; i <= to; i++) {
      box.x0 = Math.min(box.x0, xs[i]);
      box.z0 = Math.min(box.z0, zs[i]);
      box.x1 = Math.max(box.x1, xs[i]);
      box.z1 = Math.max(box.z1, zs[i]);
    }
    return box;
  };
  const blocks = [];
  for (let from = 0; from + 1 < xs.length; from += FEW) {
    const to = Math.min(xs.length - 1, from + FEW);
    blocks.push({ from, to, ...boxOf(from, to) });
  }
  return { by, xs, zs, ss, half, width: half * 2, lifted, closed, box: boxOf(0, xs.length - 1), blocks };
}

/** Whether two boxes come as near as `far` to each other. */
export const boxesNear = (a, b, far = 0) => a.x0 <= b.x1 + far && a.x1 >= b.x0 - far && a.z0 <= b.z1 + far && a.z1 >= b.z0 - far;

/**
 * The nearest place on a way.
 * @param {number} [from] only between these two of its lengths @param {number} [to] @param {number} [most] what is farther off isn't looked for
 * @returns {null | {s: number, x: number, z: number, dx: number, dz: number, distance: number}} `dx`, `dz`: where it leads there
 */
export function nearOn(way, x, z, from = -Infinity, to = Infinity, most = Infinity) {
  const { xs, zs, ss, blocks } = way;
  let best = most * most;
  let found = null;
  for (const block of blocks) {
    if (ss[block.to] < from || ss[block.from] > to) continue;
    const [ox, oz] = [Math.max(block.x0 - x, 0, x - block.x1), Math.max(block.z0 - z, 0, z - block.z1)];
    if (ox * ox + oz * oz > best) continue;
    for (let i = block.from; i < block.to; i++) {
      if (ss[i + 1] < from || ss[i] > to) continue;
      const [rx, rz] = [xs[i + 1] - xs[i], zs[i + 1] - zs[i]];
      const l = rx * rx + rz * rz;
      const t = l > 1e-12 ? clamp(((x - xs[i]) * rx + (z - zs[i]) * rz) / l, 0, 1) : 0;
      const [px, pz] = [xs[i] + rx * t, zs[i] + rz * t];
      const d = (x - px) ** 2 + (z - pz) ** 2;
      if (d < best) [best, found] = [d, [i, t, px, pz]];
    }
  }
  if (!found) return null;
  const [i, t, px, pz] = found;
  const l = Math.hypot(xs[i + 1] - xs[i], zs[i + 1] - zs[i]) || 1;
  return { s: ss[i] + (ss[i + 1] - ss[i]) * t, x: px, z: pz, dx: (xs[i + 1] - xs[i]) / l, dz: (zs[i + 1] - zs[i]) / l, distance: Math.sqrt(best) };
}

/**
 * Where two ways cross, or one crosses itself.
 * @returns {{s: [number, number], x: number, z: number}[]} how far along each of them; for one with itself the first is the smaller
 */
export function crossingsOf(one, two) {
  const out = [];
  const same = one === two;
  for (const p of one.blocks) for (const q of two.blocks) {
    if ((same && q.from < p.from) || !boxesNear(p, q, HAIR)) continue;
    for (let i = p.from; i < p.to; i++) {
      const [ax, az, ux, uz] = [one.xs[i], one.zs[i], one.xs[i + 1] - one.xs[i], one.zs[i + 1] - one.zs[i]];
      if (!ux && !uz) continue;
      for (let k = same ? Math.max(q.from, i + 2) : q.from; k < q.to; k++) {
        const [vx, vz] = [two.xs[k + 1] - two.xs[k], two.zs[k + 1] - two.zs[k]];
        const down = ux * vz - uz * vx;
        if (Math.abs(down) < 1e-12) continue;
        const [ox, oz] = [two.xs[k] - ax, two.zs[k] - az];
        const t = (ox * vz - oz * vx) / down;
        const r = (ox * uz - oz * ux) / down;
        if (t < -HAIR || t > 1 + HAIR || r < -HAIR || r > 1 + HAIR) continue;
        const s = [one.ss[i] + (one.ss[i + 1] - one.ss[i]) * t, two.ss[k] + (two.ss[k + 1] - two.ss[k]) * r];
        // Right where two of the short lines meet it is found twice. One that goes round meets itself where it begins.
        if (same && (s[1] - s[0] < 1 || (one.closed && one.ss.at(-1) - s[1] + s[0] < 1))) continue;
        if (out.some((o) => Math.abs(o.s[0] - s[0]) < 0.05 && Math.abs(o.s[1] - s[1]) < 0.05)) continue;
        out.push({ s, x: ax + ux * t, z: az + uz * t });
      }
    }
  }
  return out.sort((a, b) => a.s[0] - b.s[0]);
}

/** How a square post stands where a line turns from one way into another: along both, as far as that goes. */
export function betweenWays([ax, az], [bx, bz]) {
  const a = Math.atan2(az, ax);
  let bend = Math.atan2(bz, bx) - a;
  bend -= Math.round(bend / (2 * Math.PI)) * 2 * Math.PI;
  const at = a + (bend - Math.round(bend / (Math.PI / 2)) * (Math.PI / 2)) / 2;
  return [Math.cos(at), Math.sin(at)];
}
