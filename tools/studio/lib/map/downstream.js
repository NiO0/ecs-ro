/**
 * A stream that is drawn over cliffs in one go: it runs up to each edge, falls, and goes on below.
 *
 *     const { dirty, waters, falls, edge } = digDown(map, points, { width: 3 });
 *
 * Without a cliff on its way it is what `digStream` digs. Uphill nothing falls: there it stays one of the low ground.
 */

import { aboveFoot, connectFall, fitFall } from "./connect.js";
import { mergeDirty } from "./dirty.js";
import { fallCourse, fallPlace, heading } from "./falls.js";
import { curve, stepsAlong } from "./shapes.js";
import { surfaceOf } from "./surface.js";
import { RAPID, addFall, digStream, removeWater, streamGround, waterAt } from "./water.js";

/** The ground is looked at after every such piece of the way. */
const STEP = 0.25;
/** The edge of a cliff: the ground drops by so much from one look to the next, and stays down for so many units. */
const DROP = 0.45;
const STAYS = 1.5;
/** A piece of a stream shorter than this isn't dug: the fall gets its pool. A line that ends so close behind an edge ends at the edge. */
const SHORT = 1.5;
/** Water comes down so far before the foot of the edge. */
const LANDS = 1;

/** The way in even steps: `{x, z, dx, dz, h}`, with the ground's height, or that of the shore of water that is there. */
function wayOf(map, points, under) {
  const surface = surfaceOf(map);
  const way = stepsAlong(curve(points), STEP).map(([x, z, dx, dz]) => ({ x, z, dx, dz }));
  for (const at of way) {
    const own = surface.ownHeight(at.x, at.z);
    const water = waterAt(map, at.x, at.z);
    at.h = water && own < water.level ? water.level + under : own;
  }
  return way;
}

/** The steps where the stream comes to an edge, as it lies lower than all the ground before it: `{at, falls}`. Down a low one it only runs faster. */
function edgesOf(way) {
  const out = [];
  const stays = Math.round(STAYS / STEP);
  let low = Infinity;
  for (let i = 0; i < way.length; i++) {
    if (i && way[i - 1].h - way[i].h > DROP) {
      const after = Math.max(...way.slice(i, i + stays).map((at) => at.h));
      if (low - after > DROP) {
        out.push({ at: i, falls: low - after > RAPID + 0.01 });
        low = Infinity;
      }
    }
    low = Math.min(low, way[i].h);
  }
  return out;
}

/** Points to draw a piece of the way through: few, as a curve goes through them. */
function thinned(way) {
  const every = Math.max(1, Math.round(2.5 / STEP));
  const n = Math.max(1, Math.round((way.length - 1) / every));
  return Array.from({ length: n + 1 }, (_, i) => way[Math.round((i * (way.length - 1)) / n)]).map(({ x, z }) => [x, z].map((v) => Math.round(v * 100) / 100));
}

/** The best place for a fall where a stream comes to an edge, facing the way it runs. */
function fallAt(map, { x, z, dx, dz }, width) {
  const turn = Math.round((Math.atan2(dx, dz) * 4) / Math.PI);
  let [best, most] = [null, 0];
  for (const yaw of [turn, turn + 1, turn - 1]) {
    const facing = (((yaw * 45) % 360) + 360) % 360;
    // A good place near there, or right where the stream comes to an uneven edge.
    for (const place of [fallPlace(map, x, z, { width, yaw: facing }), { x: Math.round(x * 4) / 4, z: Math.round(z * 4) / 4, yaw: facing }]) {
      if (!place) continue;
      const [wx, wz] = heading(place);
      // Aslant over an edge, a stream takes up more of it.
      const wide = Math.round((width / Math.max(0.7, wx * dx + wz * dz)) * 2) / 2;
      const spot = { x: place.x, z: place.z, yaw: place.yaw, width: wide };
      // All of it over the edge first of all, then where the stream runs to.
      const { share, falling } = fallCourse(map, { id: "", top: null, bottom: null, ...spot });
      const edges = falling.map((one) => one.edge);
      const good = share + 0.3 * (wx * dx + wz * dz) - 0.005 * (Math.max(...edges) - Math.min(...edges)) - 0.1 * Math.hypot(place.x - x, place.z - z);
      if (share > 0.6 && good > most) [best, most] = [spot, good];
    }
  }
  return best;
}

/**
 * Digs a stream, and lets it fall where it's drawn over the edge of a cliff. One that ends at an edge, or a little behind it, only runs up to it.
 * @param {[number, number][]} points @param {object} options as for `digStream`
 * @returns {{dirty: import("./dirty.js").Dirty, waters: object[], falls: object[], edge: object | null, uneven: boolean}} the waters from the
 *   spring on; `edge`: the edge it ends at, as `streamGround` gives it; `uneven`: it's cut deep into the ground somewhere
 */
export function digDown(map, points, { width = 3.2, under = 0.3, ...rest } = {}) {
  const out = { dirty: null, waters: [], falls: [], edge: null, uneven: false };
  const way = points.length > 1 ? wayOf(map, points, under) : [];
  let edges = edgesOf(way);
  // Steps right behind each other are one cliff.
  edges = edges.filter((one, n) => !n || (one.at - edges[n - 1].at) * STEP > LANDS + 0.5);
  if (edges.length && (way.length - 1 - edges.at(-1).at) * STEP < SHORT) edges.pop();
  const dig = (part, fall = null) => {
    const { low, high, edge } = streamGround(map, part, { width, under });
    if (high - low > 1.2) out.uneven = true;
    // At the foot of a cliff that stays as it is, with the water on it.
    const { water, dirty } = digStream(map, part, { width, under, ...rest, ...(fall ? { spared: aboveFoot(map, fallCourse(map, fall)) } : {}) });
    out.waters.push(water);
    out.dirty = mergeDirty(out.dirty, dirty);
    out.edge = edge;
  };
  if (!edges.length) {
    dig(points);
    return out;
  }
  const wide = Math.max(1, Math.round(width * 2) / 2);
  let from = 0;
  let last = null;
  for (const { at, falls } of [...edges, { at: way.length }]) {
    const part = way.slice(from, at);
    // The last piece before an edge runs right up to it.
    if ((part.length - 1) * STEP >= (at === way.length ? SHORT : 0.5)) dig(thinned(part), last);
    if (at === way.length) break;
    last = null;
    from = at;
    if (!falls) continue;
    from += Math.round(LANDS / STEP);
    const place = fallAt(map, way[at], wide);
    if (place) {
      const { fall, dirty } = addFall(map, fitFall(map, place, { least: place.width }));
      out.falls.push((last = fall));
      out.dirty = mergeDirty(out.dirty, dirty);
    }
  }
  // Last, as each may need what was dug above and below it.
  for (const fall of out.falls) {
    const joined = connectFall(map, fall.id);
    if (!joined) continue;
    out.dirty = mergeDirty(out.dirty, joined.dirty);
    if (joined.pool) out.waters.push(joined.pool);
  }
  // A piece on a narrow ledge may have been taken whole by the ones above and below.
  const used = new Set(map.wet);
  for (const water of out.waters.filter((one) => !used.has(map.water.indexOf(one) + 1))) {
    out.dirty = mergeDirty(out.dirty, removeWater(map, water.id));
    out.waters.splice(out.waters.indexOf(water), 1);
  }
  out.edge = null;
  return out;
}
