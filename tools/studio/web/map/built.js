/**
 * How raised paths and ramps fit the map they're drawn on: which height a path takes, whether its ends climb or join what is there, and where the
 * foot and the top of a ramp belong. The shapes themselves are the core's, see `RAISED.md` in `lib/map`.
 */

import { area, clamp, groundHeight, joinAt, mergeDirty, raisedAt, routeOf, round, snapRaised, updateRaised, updateRamp } from "/lib/map/index.js";

/** Heights closer than this are the same place to a foot. */
const SAME = 0.06;
/** Ground that is at least this much higher than the other end is a place to join, not one to start stairs from. */
const HIGHER = 0.4;

/** The map as it is without some of its paths and ramps: what they stand on, and lead to. */
export const without = (map, ...ids) => ({ ...map, raised: map.raised.filter((r) => !ids.includes(r.id)), ramps: map.ramps.filter((r) => !ids.includes(r.id)) });

/** Whether the ground of a cell is level. */
function isLevel(map, x, z) {
  const [cx, cz] = [Math.floor(x), Math.floor(z)];
  const all = [[0.05, 0.05], [0.95, 0.05], [0.05, 0.95], [0.95, 0.95]].map(([dx, dz]) => groundHeight(map, cx + dx, cz + dz));
  return Math.max(...all) - Math.min(...all) < 0.05;
}

/**
 * What is at a place where a path may begin or end. @param {object} there the map without that path @param {number} [width] of the path
 * @returns {{x: number, z: number, y: number, on: {list: string, id: string} | null, level: boolean}} `on`: another path or ramp
 */
export function landing(there, x, z, width = 1) {
  const join = joinAt(there, x, z, width);
  if (join) return { ...join, level: true };
  return { x, z, y: round(groundHeight(there, x, z)), on: raisedAt(there, x, z), level: isLevel(there, x, z) };
}

const meets = (land, y) => land.level && Math.abs(land.y - y) < SAME;

/**
 * Heights and ends for a path through some places. By itself it starts with stairs, runs level, and comes down again; an end on higher ground or on another
 * path joins that, and gives the path its height.
 * @param {object} there the map without it @param {{x: number, z: number, pad?: [number, number]}[]} places
 * @param {{height: number, width?: number, start?: string, end?: string}} wish `start`, `end`: one of `ENDS`, or "auto"
 * @returns {{points: object[], start: {kind: string}, end: {kind: string}, joins: {start: boolean, end: boolean}}}
 */
export function planPath(there, places, { height, width = 1, start = "auto", end = "auto" }) {
  const [s, e] = [places[0], places.at(-1)].map(({ x, z }) => landing(there, x, z, width));
  const alone = places.length === 1;
  const joins = (land, other, kind) => (kind === "auto" || kind === "join") && !alone && (Boolean(land.on) || (land.level && land.y > other.y + HIGHER));
  const [head, tail] = [joins(s, e, start), joins(e, s, end)];
  const level = head ? s.y : tail ? e.y : round(Math.max(s.y, e.y) + height);
  const last = places.length - 1;
  // Between two heights it climbs on its longest run.
  let climb = 0;
  if (head && tail) for (let i = 1; i < last; i++) if (Math.hypot(places[i + 1].x - places[i].x, places[i + 1].z - places[i].z) > Math.hypot(places[climb + 1].x - places[climb].x, places[climb + 1].z - places[climb].z)) climb = i;
  const points = places.map((p, i) => {
    const land = i === 0 && head ? s : i === last && tail ? e : p;
    return { x: land.x, z: land.z, y: head && tail && i > climb ? e.y : level, ...(p.pad ? { pad: p.pad } : {}) };
  });
  const kindOf = (land, y, kind, joined) => (joined || (kind === "auto" && meets(land, y)) ? "join" : kind === "auto" ? "stairs" : kind);
  return {
    points,
    start: { kind: kindOf(s, points[0].y, start, head) }, end: { kind: kindOf(e, points[last].y, end, tail) },
    joins: { start: head, end: tail },
  };
}

/** Which end of a path a point is: "start", "end" or null. */
const endOfPoint = ({ points }, i) => (points.length < 2 ? null : i === 0 ? "start" : i === points.length - 1 ? "end" : null);

/** The fields of a path when one of its points is put elsewhere. An end that comes to higher ground or another path joins it; one that leaves it gets stairs. */
export function withPoint(there, raised, i, x, z) {
  const points = raised.points.map((p) => ({ ...p }));
  const which = endOfPoint(raised, i);
  Object.assign(points[i], { x, z });
  if (!which || raised[which].kind === "wall") return { points };
  const land = landing(there, x, z, raised.width);
  const next = points[i === 0 ? 1 : i - 1];
  const joined = raised[which].kind === "join";
  if (land.on || (land.level && land.y > next.y - SAME)) {
    Object.assign(points[i], { x: land.x, z: land.z, y: land.y });
    return { points, [which]: { kind: "join" } };
  }
  if (!joined) return { points };
  points[i].y = next.y;
  return { points, [which]: { kind: "stairs" } };
}

/** The fields of a path as they fit after it was moved or lifted: ends that no longer meet what they joined get stairs, and the other way round. */
export function settled(there, raised) {
  const fields = {};
  for (const i of [0, raised.points.length - 1]) {
    const which = endOfPoint(raised, i);
    if (!which || !["join", "stairs"].includes(raised[which].kind)) continue;
    const { x, z, y } = raised.points[i];
    const kind = meets(landing(there, x, z, raised.width), y) ? "join" : "stairs";
    if (kind !== raised[which].kind) fields[which] = { kind };
  }
  return fields;
}

/** The ends of other paths and ramps that join one: they go along when it's lifted. */
function joinedTo(map, id) {
  const out = [];
  for (const r of map.raised) {
    if (r.id === id || r.points.length < 2) continue;
    const there = without(map, r.id);
    for (const [which, i] of [["start", 0], ["end", r.points.length - 1]]) {
      const { x, z, y } = r.points[i];
      if (r[which].kind === "join" && raisedAt(there, x, z)?.id === id && Math.abs(groundHeight(there, x, z) - y) < SAME) out.push({ id: r.id, i });
    }
  }
  for (const r of map.ramps) {
    const there = without(map, r.id);
    for (const [height, [x, z]] of [["low", r.from], ["high", r.to]]) if (r[height] !== null && raisedAt(there, x, z)?.id === id && Math.abs(groundHeight(there, x, z) - r[height]) < SAME) out.push({ id: r.id, height });
  }
  return out;
}

/** Lifts a whole path, with what branches off it. @returns {import("/lib/map/dirty.js").Dirty | null} */
export function liftPath(map, id, amount) {
  const raised = map.raised.find((r) => r.id === id);
  if (!raised || !amount || raised.points.some((p) => Math.abs(p.y + amount) > 40)) return null;
  const others = joinedTo(map, id);
  const up = (p) => ({ ...p, y: round(p.y + amount) });
  const dirt = [updateRaised(map, id, { points: raised.points.map(up) })];
  const now = map.raised.find((r) => r.id === id);
  dirt.push(updateRaised(map, id, settled(without(map, id), now)));
  for (const { id: other, i, height } of others) {
    if (height) dirt.push(updateRamp(map, other, { [height]: round(map.ramps.find((r) => r.id === other)[height] + amount) }));
    else dirt.push(updateRaised(map, other, { points: map.raised.find((r) => r.id === other).points.map((p, n) => (n === i ? up(p) : p)) }));
  }
  return mergeDirty(...dirt);
}

/** Moves a whole path or ramp over the map. */
export function movePath(map, id, dx, dz) {
  const raised = map.raised.find((r) => r.id === id);
  if (!raised) {
    const { from, to } = map.ramps.find((r) => r.id === id);
    const by = ([x, z]) => [x + dx, z + dz];
    return updateRamp(map, id, { from: by(from), to: by(to) });
  }
  const first = updateRaised(map, id, { points: raised.points.map((p) => ({ ...p, x: p.x + dx, z: p.z + dz })) });
  return mergeDirty(first, updateRaised(map, id, settled(without(map, id), map.raised.find((r) => r.id === id))));
}

/** Turns one by quarters about a place, which must lie on the same grid as its points. */
export function turnPath(map, id, middle, quarters) {
  const turned = (x, z) => {
    let [dx, dz] = [x - middle.x, z - middle.z];
    for (let i = 0; i < (((quarters % 4) + 4) % 4); i++) [dx, dz] = [dz, -dx];
    return [middle.x + dx, middle.z + dz];
  };
  const raised = map.raised.find((r) => r.id === id);
  if (!raised) {
    const { from, to } = map.ramps.find((r) => r.id === id);
    return updateRamp(map, id, { from: turned(...from), to: turned(...to) });
  }
  const points = raised.points.map((p) => {
    const [x, z] = turned(p.x, p.z);
    return { ...p, x, z, ...(p.pad && quarters % 2 ? { pad: [p.pad[1], p.pad[0]] } : {}) };
  });
  return mergeDirty(updateRaised(map, id, { points }), updateRaised(map, id, settled(without(map, id), { ...raised, points })));
}

/**
 * A place that lines up with the last one, if it nearly does: one cell beside would put a kink into the path.
 * @param {{x: number, z: number} | null} from
 */
export function inLine(from, x, z) {
  if (!from) return { x, z };
  const [dx, dz] = [x - from.x, z - from.z];
  const [ax, az] = [Math.abs(dx), Math.abs(dz)];
  if (Math.max(ax, az) < 3) return { x, z };
  if (Math.min(ax, az) < 1.5) return ax < az ? { x: from.x, z } : { x, z: from.z };
  if (Math.abs(ax - az) < 1.5) {
    const long = (ax + az) / 2;
    return { x: from.x + Math.sign(dx) * long, z: from.z + Math.sign(dz) * long };
  }
  return { x, z };
}

// ---------------------------------------------------------------- platforms

/** Which way the stairs of a platform lead away from it. */
const SIDES = { S: [0, 1], E: [1, 0], N: [0, -1], W: [-1, 0] };

/**
 * A platform that stands by itself: a very short path between two platforms that lie on each other, as only a path has ends.
 * @param {{x0: number, z0: number, x1: number, z1: number}} box whole cells @param {number} y @param {"S"|"E"|"N"|"W"} [side] where its stairs are
 * @param {number} [wide] how wide its stairs are
 */
export function platformFields({ x0, z0, x1, z1 }, y, side = "S", wide = 4) {
  const [sx, sz] = SIDES[side];
  const [across, along] = sx ? [z1 - z0, x1 - x0] : [x1 - x0, z1 - z0];
  // Both sides of a platform are odd or even as the path is wide.
  const n = (across - along) % 2 ? 1 : 2;
  const width = Math.min(across, across % 2 ? Math.max(1, wide - 1 + (wide % 2)) : wide + (wide % 2));
  const pad = sx ? [along - n, across] : [across, along - n];
  const point = (way) => ({ x: (x0 + x1) / 2 + (sx * n * way) / 2, z: (z0 + z1) / 2 + (sz * n * way) / 2, y, pad: [...pad] });
  return { points: [point(-1), point(1)], width, start: { kind: "wall" }, end: { kind: "stairs" } };
}

/** The box and the stairs' side of a platform that stands by itself, or null for any other path. */
export function platformBox(raised) {
  const { points, start } = raised;
  if (points?.length !== 2 || start.kind !== "wall") return null;
  const [a, b] = points;
  if (!a.pad || !b.pad || a.pad[0] !== b.pad[0] || a.pad[1] !== b.pad[1] || a.y !== b.y) return null;
  const [dx, dz] = [b.x - a.x, b.z - a.z];
  if ((dx && dz) || Math.abs(dx + dz) > 2) return null;
  const [w, d] = a.pad;
  const box = { x0: Math.min(a.x, b.x) - w / 2, z0: Math.min(a.z, b.z) - d / 2, x1: Math.max(a.x, b.x) + w / 2, z1: Math.max(a.z, b.z) + d / 2 };
  return { ...box, y: a.y, side: dx > 0 ? "E" : dx < 0 ? "W" : dz < 0 ? "N" : "S" };
}

/** The least cells a platform has, from west to east and from north to south, with its stairs on that side. */
export const leastBox = (side) => (SIDES[side][0] ? [3, 2] : [2, 3]);

/** A platform with another box or its stairs on another side; the rest of it stays. */
export function reshaped(raised, change) {
  const now = { wide: raised.width, ...platformBox(raised), ...change };
  const { points, width } = platformFields(now, now.y, now.side, now.wide);
  return { points, width };
}

/** Puts a platform on a path: at its nearest point, or at a new one between two. @returns {{fields: object, index: number}} */
export function withPlatform(raised, x, z, size = raised.width + 4) {
  const at = nearestOn(raised, x, z);
  const points = raised.points.map((p) => ({ ...p }));
  const near = points.findIndex((p) => Math.hypot(p.x - at.x, p.z - at.z) < Math.max(2, raised.width));
  const index = near >= 0 ? near : at.after + 1;
  if (near < 0) points.splice(index, 0, { x: at.x, z: at.z, y: at.y });
  points[index].pad = [size, size];
  return { fields: { points }, index };
}

/** The nearest place on a path's middle line, and after which of its points that is. */
export function nearestOn(raised, x, z) {
  const route = routeOf(raised);
  let best = null;
  let after = 0;
  route.forEach((a, i) => {
    if (a.own >= 0) after = a.own;
    const b = route[i + 1] ?? a;
    const [dx, dz] = [b.x - a.x, b.z - a.z];
    const t = clamp(((x - a.x) * dx + (z - a.z) * dz) / (dx * dx + dz * dz || 1), 0, 1);
    const [px, pz] = snapRaised(raised.width, a.x + dx * t, a.z + dz * t);
    const far = Math.hypot(px - x, pz - z);
    if (!best || far < best.far - 1e-6) best = { x: px, z: pz, y: t < 0.5 ? a.y : b.y, after: Math.min(after, raised.points.length - 2), far };
  });
  return best;
}

// ---------------------------------------------------------------- ramps

/**
 * Where a ramp that is drawn from one place to another really goes. It runs upwards; its top comes to the edge of the cliff and not somewhere on
 * the hill, where it would cut a trench; and it runs straight when it nearly does.
 * @param {object} there the map without it @param {[number, number]} a @param {[number, number]} b
 * @param {{kind: string, free?: boolean}} o `free`: exactly from there to there
 * @returns {{from: [number, number], to: [number, number], low: number | null, high: number | null, rise: number}}
 */
export function placeRamp(there, a, b, { kind, free = false, most = Infinity }) {
  const height = ([x, z]) => groundHeight(there, x, z);
  let [from, to] = height(a) > height(b) + 0.1 ? [b, a] : [a, b];
  const stone = kind === "stone";
  let [dx, dz] = [to[0] - from[0], to[1] - from[1]];
  let long = Math.hypot(dx, dz);
  if (long < 0.01) return { from, to, low: null, high: null, rise: 0 };
  const angle = Math.atan2(dx, dz);
  const whole = Math.round(angle / (Math.PI / 4)) * (Math.PI / 4);
  // Masonry only runs along the cells or slanting across them.
  if (stone || (!free && Math.abs(angle - whole) < 0.16)) {
    const straight = long * Math.cos(angle - whole);
    [dx, dz] = [Math.sin(whole) * straight, Math.cos(whole) * straight].map((v) => (Math.abs(v) < 1e-9 ? 0 : v));
    if (stone) {
      const [fx, fz] = [Math.floor(from[0]) + 0.5, Math.floor(from[1]) + 0.5];
      const cells = Math.round(Math.max(Math.abs(dx), Math.abs(dz)));
      from = [fx, fz];
      [dx, dz] = [Math.sign(dx) * cells, Math.sign(dz) * cells];
    }
    to = [from[0] + dx, from[1] + dz];
    long = Math.hypot(dx, dz);
    if (!long) return { from, to, low: null, high: null, rise: 0 };
  }
  const [ux, uz] = [dx / long, dz / long];
  const top = height(to);
  if (!free) {
    // Back from its top to where the hill begins.
    let back = 0;
    while (back < long && Math.abs(height([to[0] - ux * back, to[1] - uz * back]) - top) < 0.12) back += 0.1;
    if (stone) {
      // Its last cell lies on the hill, so that the climb ends at the edge.
      const step = Math.hypot(Math.sign(ux), Math.sign(uz));
      const extra = Math.floor((back - 0.1) / step);
      if (back < long && extra <= 3) to = [to[0] - ux * step * extra, to[1] - uz * step * extra];
    } else if (back < long && back <= 3.6) to = [to[0] - ux * (back - 0.05), to[1] - uz * (back - 0.05)];
  }
  // Begun right at the foot of a cliff there's no room for a way up: it begins further out then, where it's easy to walk.
  let eased = false;
  const now = Math.hypot(to[0] - from[0], to[1] - from[1]);
  if (now < SHORT && Math.abs(top - height(from)) > Math.max(0.35, most * now)) {
    const out = footOf(there, to, [-ux, -uz], top, stone ? Math.hypot(Math.sign(ux), Math.sign(uz)) : 0.5);
    if (out) [from, eased] = [out, true];
  }
  // The stairs that a drawn path makes by itself go when it moves, so no height is kept from them.
  const onPath = ([x, z]) => (["raised", "ramps"].includes(raisedAt(there, x, z)?.list) ? round(height([x, z])) : null);
  return { from, to, low: onPath(from), high: onPath(to), rise: top - height(from), eased };
}

/** Ramps that are drawn shorter than this look for a better foot by themselves. */
const SHORT = 1.7;
/** How steep a ramp is that finds its own length. */
const EASY = 0.36;

/** Where an easy ramp down from `top` reaches the ground, going the way `d` in steps; null if it never does. */
function footOf(there, to, [dx, dz], top, step) {
  const a = area(there);
  for (let long = 1; long * step < 60; long++) {
    const [x, z] = [to[0] + dx * step * long, to[1] + dz * step * long];
    if (x < a.x0 || z < a.z0 || x > a.x1 || z > a.z1) return null;
    if (top - groundHeight(there, x, z) <= long * step * EASY) return [round(x), round(z)];
  }
  return null;
}

/** A ramp up the cliff nearest to a place, as long as is easy to walk; null if there is none. */
export function rampNear(there, x, z, { kind }) {
  const a = area(there);
  let best = null;
  for (let j = Math.floor(z) - 3; j <= Math.floor(z) + 3; j++) {
    for (let i = Math.floor(x) - 3; i <= Math.floor(x) + 3; i++) {
      const own = groundHeight(there, i + 0.5, j + 0.5);
      for (const [dx, dz] of [[0, 1], [1, 0], [0, -1], [-1, 0]]) {
        const drop = own - groundHeight(there, i + 0.5 + dx, j + 0.5 + dz);
        if (drop < 0.35) continue;
        const [ex, ez] = [i + 0.5 + dx * 0.5, j + 0.5 + dz * 0.5];
        const far = Math.hypot(ex - x, ez - z);
        if (!best || far < best.far) best = { far, i, j, dx, dz, own, ex, ez };
      }
    }
  }
  if (!best || best.far > 3) return null;
  const { i, j, dx, dz, own } = best;
  let long = 1;
  for (; long < 60; long++) {
    const [px, pz] = [i + 0.5 + dx * (long + 0.5), j + 0.5 + dz * (long + 0.5)];
    if (px < a.x0 || pz < a.z0 || px > a.x1 || pz > a.z1) return null;
    if (own - groundHeight(there, px, pz) <= long * EASY) break;
  }
  return placeRamp(there, [i + 0.5 + dx * (long + 0.5), j + 0.5 + dz * (long + 0.5)], [i + 0.5, j + 0.5], { kind });
}

/**
 * How steep a way is, in words. @param {number} steep rise per cell @param {number} most the steepest that people can walk on this map
 * @returns {{word: string, says: string, walks: boolean}}
 */
export function steepWords(steep, most) {
  if (steep > most + 1e-6) return { word: "too steep", says: "Too steep to walk. Make it longer.", walks: false };
  if (steep <= 0.22) return { word: "gentle", says: "A gentle way up.", walks: true };
  if (steep <= 0.5) return { word: "easy", says: "Easy to walk up.", walks: true };
  if (steep <= Math.max(0.8, most * 0.65)) return { word: "steep", says: "Steep, but people can walk up.", walks: true };
  return { word: "very steep", says: "Very steep. People can just walk up.", walks: true };
}

/** How wide paths and ramps can be made here. */
export const WIDEST = 12;
/** A number as short as it can be written. */
export const inShort = (v) => `${Math.round(v * 100) / 100}`;
/** How long a path is, all runs together. */
export const lengthOf = (raised) => routeOf(raised).reduce((sum, p, i, all) => (i ? sum + Math.hypot(p.x - all[i - 1].x, p.z - all[i - 1].z) : 0), 0);
