/**
 * Drawn lines and paths at water: a line stops at the shore and goes on at the other side, a path gets a bridge. Both follow the water as one sees it: where
 * the ground lies below its surface.
 *
 *     const deep = depthsOf(map);
 *     deep(x, z)                    // how far the ground lies below the water there; less than 0 where it's dry
 *     watersOn(line, deep)          // [{from, to}]: the lengths of a line where it can't stand
 *     bridgesOf(map, kit)           // the bridges that the paths need, made of the kit's pieces
 */

import { changes } from "./dirty.js";
import { courseFor } from "./drawncourse.js";
import { modelOf, sortOf, turn } from "./kit.js";
import { area } from "./model.js";
import { clamp } from "./shapes.js";
import { bareSurfaceOf, surfaceOf } from "./surface.js";

/** Water narrower than this doesn't stop a line, nor need a bridge. */
const NARROW = 0.4;

/** @returns {null | ((x: number, z: number) => number)} `null`: there is no water */
export function depthsOf(map, surface = surfaceOf(map)) {
  if (!map.water.length || !map.terrain) return null;
  const a = area(map);
  return (x, z) => {
    const [cx, cz] = [Math.floor(x), Math.floor(z)];
    if (cx < a.x0 || cz < a.z0 || cx >= a.x1 || cz >= a.z1) return -1;
    const i = (cz - a.z0) * a.w + cx - a.x0;
    const water = map.wet[i] && map.water[map.wet[i] - 1];
    return water ? water.level - surface.heightIn(i, x - cx, z - cz) : -1;
  };
}

/**
 * The parts of a course where something is under water, as lengths along it.
 * @param {(s: number) => number} off more than 0 under water
 * @returns {{from: number, to: number}[]} for one that goes round, `to` may be more than its length
 */
function stretches(course, off) {
  const out = [];
  const edge = (dry, wet) => {
    for (let i = 0; i < 12; i++) {
      const mid = (dry + wet) / 2;
      if (off(mid) > 0) wet = mid;
      else dry = mid;
    }
    return (dry + wet) / 2;
  };
  let from = null;
  let last = 0;
  for (const { s } of course.places(0.25)) {
    const wet = off(s) > 0;
    if (wet && from === null) from = s === 0 ? 0 : edge(last, s);
    else if (!wet && from !== null) {
      out.push({ from, to: edge(s, last) });
      from = null;
    }
    last = s;
  }
  if (from !== null) out.push({ from, to: course.long });
  // One that goes round may begin in water.
  if (course.closed && out.length > 1 && out[0].from === 0 && out.at(-1).to === course.long) {
    const first = out.shift();
    out.at(-1).to = first.to + course.long;
  }
  return out;
}

// ---------------------------------------------------------------- lines

/** So far from the water the end of a line stands: its last post is on dry ground. */
const BANK = { castle: 0.1, wall: 0.6, palisade: 0.45, hedge: 0.2, fence: 0.22 };

/** Where a line can't stand because water is there. @param {import("./drawnrules.js").Line} line */
export function watersOn(line, deep) {
  const { course, half } = line;
  const sides = half > 0.3 ? [-half, 0, half] : [0];
  const off = (s) => {
    const p = course.at(s);
    let most = -Infinity;
    for (const o of sides) most = Math.max(most, deep(p.x - p.dz * o, p.z + p.dx * o));
    return most;
  };
  const bank = BANK[line.family];
  return stretches(course, off).filter(({ from, to }) => to - from > NARROW).map(({ from, to }) => ({ from: from - bank, to: to + bank }));
}

// ---------------------------------------------------------------- bridges

/** Paths up to this wide have a footbridge. */
const FOOT = 3.4;
/** Grounds of paths that were built: they have stone bridges and stairs. */
export const PAVED = new Set(["cobble", "paving"]);
/** No bridge is longer. */
const LONGEST = 60;
/** Banks between two waters that are shorter than this need no bridge of their own. */
const ISLAND = 1.5;
/** So much of a bridge lies on dry ground at least, and so far its end is moved on to find some for all of its width. */
const ASHORE = 0.4;
const SEARCH = 8;
/**
 * The ground at its two ends may differ by so much. If it does by more, or if one would come to the foot of a step, it goes on to a better place, but not
 * farther than `ONWARD`: up on both sides of a gorge, or to where the lower bank rises.
 */
const EVEN = 0.35;
const ONWARD = 6;
const STEP = 0.45;
/** What a bridge pays for that, in cells it is longer. */
const PRICE = { uneven: 20, foot: 8 };
/** Wooden legs reach this far down; over a deeper gorge the bridge is of stone. */
const LEGS = 1.7;
/** A path that ends in the water, at least so far from the shore, has a jetty. */
const OUT = 2;
/** At the very end of a jetty nobody stands: the cells there hang over it. */
const INWARD = 0.8;
const CLIMBS = "Bridges and stairs";

const isStairs = (kit, piece) => modelOf(kit.piece(piece.piece) ?? {})?.startsWith("stairs");
/** Whether a piece is a bridge or stairs and lies over a place. @param {number} [more] so far beside it counts too */
export function isOver(kit, piece, x, z, more = 0) {
  const info = kit.piece(piece.piece);
  if (!info?.floor || sortOf(info) !== CLIMBS) return false;
  const [lx, lz] = turn(x - piece.x, z - piece.z, -piece.yaw);
  return Math.abs(lx) <= (info.cells[0] / 2) * piece.scale + more && Math.abs(lz) <= (info.cells[1] / 2) * piece.scale + more;
}

/** The kit's bridges that can be laid in a row, by kind: `{half, lengths: Map(length → id)}`. */
function kindsOf(kit) {
  let kinds = known.get(kit.catalog);
  if (kinds) return kinds;
  known.set(kit.catalog, (kinds = {}));
  for (const info of kit.catalog.pieces) {
    if (info.own || info.variantOf || !info.lay || sortOf(info) !== CLIMBS) continue;
    const kind = { bridge_narrow: "foot", bridge_wide: "wide", bridge_stone: "stone" }[info.family] ?? (info.id === "jetty" ? "jetty" : null);
    if (!kind) continue;
    kinds[kind] ??= { half: info.cells[0] / 2, post: POST[kind] ?? 0, lengths: new Map() };
    kinds[kind].lengths.set(info.lay.length, info.id);
  }
  return kinds;
}
const known = new WeakMap();

/** The pieces that rules may add: they must be loaded before a path is drawn over water, or nobody could walk on what comes. @returns {string[]} */
export const bridgeIds = (kit) => Object.values(kindsOf(kit)).flatMap(({ lengths }) => [...lengths.values()]);

/**
 * Bridges may be a little smaller or larger than the kit's, so that they end where the bank begins: nobody sees that. Of two that meet, the end posts of their
 * railings stand in the same place, or there would be a gap between them; `POST` is where those stand. So that the two don't flicker there, every other one is a
 * little smaller still and lies a little lower.
 */
const SIZES = { stone: [0.88, 1.12], wood: [0.9, 1.08] };
const POST = { foot: 0.3, wide: 0.3 };
const EVERY_OTHER = { size: 0.985, lower: 0.02 };
/** What one pays for more pieces, and for another size, in cells it is longer. */
const PLAIN = { piece: 0.5, size: 3 };

/** The rows that a kind can be laid in: the lengths, the longest in the middle, and how long all is at size 1. */
function rowsOf(kind) {
  if (kind.rows) return kind.rows;
  const lengths = [...kind.lengths.keys()].sort((a, b) => b - a);
  kind.rows = [];
  const add = (row, sum, first) => {
    if (row.length) {
      const mixed = [];
      row.forEach((long, i) => (i % 2 ? mixed.push(long) : mixed.unshift(long)));
      kind.rows.push({ row: mixed, places: placesIn(kind, mixed) });
    }
    // Few long ones rather than many short ones: no more than two of any but the longest.
    for (let i = first; i < lengths.length; i++) if (sum + lengths[i] <= LONGEST && (i === 0 || row.filter((long) => long === lengths[i]).length < 2)) add([...row, lengths[i]], sum + lengths[i], i);
  };
  add([], 0, 0);
  return kind.rows;
}

/** Where the middle of each piece of a row lies at size 1, and `long`, how long it is. */
function placesIn({ post }, row) {
  const sizes = row.map((_, i) => (post && i % 2 ? EVERY_OTHER.size : 1));
  let end = 0;
  const at = row.map((long, i) => {
    if (i) end -= post * (sizes[i - 1] + sizes[i]);
    end += long * sizes[i];
    return end - (long * sizes[i]) / 2;
  });
  return { at, sizes, long: end };
}

/** The row of a kind that is long enough with as little as possible over, and its size. @returns {null | {row: number[], places: ReturnType<typeof placesIn>, size: number, long: number}} */
function fitOf(kind, need) {
  let [best, least] = [null, Infinity];
  for (const { row, places } of rowsOf(kind)) {
    const size = clamp(Math.ceil((need / places.long) * 1000) / 1000, ...(kind.post ? SIZES.wood : SIZES.stone));
    const long = places.long * size;
    if (long < need - 1e-6) continue;
    const price = long - need + PLAIN.piece * row.length + PLAIN.size * Math.abs(size - 1);
    if (price < least - 1e-6) [best, least] = [{ row, places, size, long }, price];
  }
  return best;
}

const hundredth = (v) => Math.round(v * 100) / 100 + 0;

/** The ground and the water of a map, as bridges look at them. */
function landOf(map, deep) {
  const surface = bareSurfaceOf(map);
  const a = area(map);
  return {
    deep,
    /** The height of the ground; beyond the map it goes on as at its edge. */
    ground(x, z) {
      const [cx, cz] = [Math.floor(clamp(x, a.x0, a.x1 - 1)), Math.floor(clamp(z, a.z0, a.z1 - 1))];
      return surface.heightIn((cz - a.z0) * a.w + cx - a.x0, clamp(x - cx, 0, 1), clamp(z - cz, 0, 1));
    },
  };
}

/**
 * Lays bridges in a row over water, from one shore to the other.
 * @param {{half: number, lengths: Map<number, string>}} kind
 * @param {{p: {x: number, z: number}, ux: number, uz: number, span: number}} way the first shore, which way it goes and how far it is to the other
 * @returns {null | {start: number, end: number, row: number[], places: {at: number[], sizes: number[]}, size: number, y: number}} `start` and `end` along that way, 0
 *   being the first shore
 */
function lay(kind, { ground, deep }, { p, ux, uz, span }) {
  const at = (t, side) => [p.x + ux * t - uz * side, p.z + uz * t + ux * side];
  const across = [-1, -0.5, 0, 0.5, 1].map((k) => k * (kind.half - 0.1));
  const highest = (t) => Math.max(...across.map((o) => ground(...at(t, o))));
  const lowest = (t) => Math.min(...across.map((o) => ground(...at(t, o))));
  const dry = (t) => across.every((o) => deep(...at(t, o)) <= 0);
  /** Where an end may lie, and what each place costs: from the first one on that's dry over all its width. `way`: -1 the first shore, 1 the other. */
  const placesFor = (shore, way) => {
    let from = 0;
    while (from <= SEARCH && !dry(shore + way * from)) from += 0.2;
    from = (from > SEARCH ? 0 : from) + ASHORE;
    const high = Array.from({ length: (ONWARD + 2) * 4 + 1 }, (_, i) => highest(shore + way * (from + i / 4 + 0.3)));
    const found = [];
    for (let i = 0; i <= ONWARD * 4; i++) {
      const t = shore + way * (from + i / 4);
      if (i && !dry(t)) continue;
      // At the foot of a step, which is where the ground jumps up within two cells, or just before its edge.
      let poor = high[i] - lowest(t - way * 0.25) > EVEN;
      for (let k = i; k < i + 7; k++) poor ||= high[k + 1] - high[k] > STEP;
      found.push({ t, high: high[i], price: i / 4 + (poor ? PRICE.foot : 0) });
    }
    return found;
  };
  let [start, end, best] = [0, 0, Infinity];
  const [near, far] = [placesFor(0, -1), placesFor(span, 1)];
  for (const one of near) for (const other of far) {
    const price = one.price + other.price + (Math.abs(one.high - other.high) > EVEN ? PRICE.uneven : 0);
    if (price < best - 1e-6) [best, start, end] = [price, one.t, other.t];
  }
  const fit = fitOf(kind, end - start);
  if (!fit) return null;
  // What it's too long lies on both banks alike, if that suits their heights.
  const more = fit.long - (end - start);
  const uneven = (part) => Math.abs(highest(start - more * part - 0.3) - highest(end + more * (1 - part) + 0.3));
  const part = [0.5, 0.25, 0.75, 0, 1].reduce((one, k) => (uneven(one) > EVEN && uneven(k) < uneven(one) - 0.05 ? k : one), 0.5);
  [start, end] = [start - more * part, end + more * (1 - part)];
  // It lies on the higher one of its two ends, and over all ground between them.
  let y = Math.max(highest(start - 0.3), highest(end + 0.3));
  for (let t = start; t <= end; t += 0.5) for (const o of across) if (deep(...at(t, o)) <= 0) y = Math.max(y, ground(...at(t, o)));
  return { start, end, y, ...fit };
}

/**
 * Lays a jetty from the shore a path comes from: `way` 1 if that is the first one.
 * @returns {ReturnType<typeof lay>}
 */
function layJetty(kind, { ground, deep }, { p, ux, uz, span }, way) {
  const at = (t, side) => [p.x + ux * t - uz * side, p.z + uz * t + ux * side];
  const sides = [-1, 0, 1].map((k) => k * (kind.half - 0.1));
  const [each] = kind.lengths.keys();
  const row = Array(clamp(Math.round((span + 0.7) / each), 1, Math.floor(LONGEST / each))).fill(each);
  const shore = way > 0 ? 0 : span;
  let back = 0;
  while (back <= SEARCH && !sides.every((o) => deep(...at(shore - way * back, o)) <= 0)) back += 0.2;
  const foot = shore - way * ((back > SEARCH ? 0 : back) + ASHORE);
  const tip = foot + way * row.length * each;
  return { start: Math.min(foot, tip), end: Math.max(foot, tip), row, places: placesIn(kind, row), size: 1, y: Math.max(...sides.map((o) => ground(...at(foot - way * 0.3, o)))) };
}

/**
 * The bridges that paths need, as pieces like those in `map.pieces`, with `by`: the path they belong to.
 * @typedef {{id: string, by: string, piece: string, x: number, z: number, y: number, yaw: number, scale: number}} Built
 * @typedef {{from: number, to: number, a: [number, number], b: [number, number]}} Span between these lengths of a path one walks on its bridge, from `a` to `b`
 * @param {import("./kit.js").Kit} kit
 * @returns {Built[] & {spans: Map<string, Span[]>}} `spans`: by path. It stays the same list as long as nothing about it changes
 */
export function bridgesOf(map, kit) {
  const had = laidOnes.get(map);
  if (had && had.any === changes.any && had.roads === map.roads && had.kit === kit) return had.list;
  const list = workOut(map, kit);
  const sign = JSON.stringify([list, [...list.spans]]);
  const same = had?.sign === sign && had.kit === kit;
  laidOnes.set(map, { any: changes.any, roads: map.roads, kit, sign, list: same ? had.list : list });
  return same ? had.list : list;
}
const laidOnes = new WeakMap();

function workOut(map, kit) {
  const out = [];
  out.spans = new Map();
  // On the ground as it is without paths: the stairs of a path come to its bridge, not the other way round.
  const deep = map.roads?.length ? depthsOf(map, bareSurfaceOf(map)) : null;
  if (!deep) return out;
  const land = landOf(map, deep);
  /** Whether somebody put a bridge there already, or another path has one. */
  const spanned = ({ x, z }) => [...map.pieces, ...out].some((piece) => !isStairs(kit, piece) && isOver(kit, piece, x, z));
  const kinds = kindsOf(kit);
  for (const road of map.roads) {
    const course = courseFor(road);
    if (course.empty) continue;
    const { long, closed } = course;
    const waters = [];
    const depth = (s) => {
      const p = course.at(s);
      return deep(p.x, p.z);
    };
    for (const one of stretches(course, depth)) {
      const last = waters.at(-1);
      if (last && one.from - last.to < ISLAND) last.to = one.to;
      else waters.push({ ...one });
    }
    let n = 0;
    for (const { from, to } of waters) {
      if (to - from <= NARROW) continue;
      const [p, q] = [course.at(from), course.at(to)];
      const [begins, ends] = [closed || from > 0, closed || to < long];
      if ((!begins && !ends) || spanned({ x: (p.x + q.x) / 2, z: (p.z + q.z) / 2 }) || spanned(course.at((from + to) / 2))) continue;
      const span = Math.hypot(q.x - p.x, q.z - p.z);
      if (span < NARROW) continue;
      const way = { p, ux: (q.x - p.x) / span, uz: (q.z - p.z) / span, span };
      let kind = kinds[PAVED.has(road.ground) ? "stone" : road.width <= FOOT ? "foot" : "wide"];
      let laid = null;
      if (!begins || !ends) {
        kind = kinds.jetty;
        if (kind && span >= OUT) laid = layJetty(kind, land, way, begins ? 1 : -1);
      } else if (kind) {
        laid = lay(kind, land, way);
        const here = course.at(from + 0.1);
        if (laid && kinds.stone && laid.y - (land.ground(here.x, here.z) + deep(here.x, here.z)) > LEGS) laid = lay((kind = kinds.stone), land, way);
      }
      if (!laid) continue;
      const { start, end, row, places, size, y } = laid;
      const at = (t) => [p.x + way.ux * t, p.z + way.uz * t];
      if (!out.spans.has(road.id)) out.spans.set(road.id, []);
      out.spans.get(road.id).push({ from, to, a: at(Math.max(0, start + INWARD)), b: at(Math.min(span, end - INWARD)) });
      const yaw = (Math.atan2(way.ux, way.uz) * 180) / Math.PI;
      row.forEach((each, i) => {
        const [x, z] = at(start + places.at[i] * size);
        const lower = places.sizes[i] < 1 ? EVERY_OTHER.lower : 0;
        out.push({ id: `${road.id} bridge${++n}`, by: `roads ${road.id}`, piece: kind.lengths.get(each), x: hundredth(x), z: hundredth(z), y: hundredth(y - lower),
          yaw: hundredth(yaw < 0 ? yaw + 360 : yaw) % 360, scale: Math.round(places.sizes[i] * size * 1000) / 1000 });
      });
    }
  }
  return out;
}
