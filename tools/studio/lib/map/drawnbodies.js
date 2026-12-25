/**
 * What drawn lines run into: houses, towers and walls made of pieces, and stronger lines. Each is a body that tells how far a place is from its face, and a
 * line ends where its own way goes in.
 *
 *     const body = bodyOfLine(line);            // what stands there of a line: its runs, and what stands beside its openings
 *     body.far(x, z)                            // cells to its face, less than 0 inside
 *     bodiesOfPieces(map, kit)                  // those of the map's pieces
 *     bodyOfStairs(ramp)                        // that of stone stairs in the ground
 *     cutsIn(line, body)                        // [{from, to}]: the lengths of a line that lie in it
 */

import { boxesNear, nearOn, wayOf } from "./drawnways.js";
import { modelOf, sortOf, turn } from "./kit.js";
import { area, groundHeight } from "./model.js";
import { clamp } from "./shapes.js";

/** The stronger ones first: what comes later ends at them. */
export const FAMILIES = ["castle", "wall", "palisade", "hedge", "fence"];
const FAMILY = { castle_wall: "castle", castle_wall_low: "castle", low_wall: "wall", palisade: "palisade", hedge: "hedge", hedge_roses: "hedge", hedge_violet: "hedge", fence: "fence" };
export const familyOf = (kind) => FAMILY[kind];

/**
 * How far before (or, below 0, behind) a face each kind ends. A fence's last post stands against the wall, half a finger in it; walls, logs and leaves go in a
 * little, so that no gap is left where the face is worn or bends.
 */
const STOPS = { fence: 0.1, palisade: -0.05, hedge: -0.12, wall: -0.12, castle: -0.12 };
/** The same where the face isn't the whole of it: the stones on top of a garden wall stand out, a hedge is soft, and its leaves shall not lie on steps. */
const STOPS_AT = { "fence wall": 0.21, "fence hedge": -0.04, "hedge stairs": 0.32 };
/** What stands at its free ends reaches so far beyond them. */
const ENDS = { castle: 0, wall: 0.5, palisade: 0.4, hedge: 0.1, fence: 0.1 };

/**
 * @typedef {object} Body
 * @property {string} family what it's made of: one of {@link FAMILIES}, "house", "bridge" or "stairs"
 * @property {number} rank its place among {@link FAMILIES}: lines of its own or a later one end at it
 * @property {{x0: number, z0: number, x1: number, z1: number}} box
 * @property {(x: number, z: number) => number} far cells to its face; less than 0 inside
 * @property {{x: number, z: number}[]} [posts] the posts of a fence that is a piece: drawn ones share them
 */

/** @param {import("./drawnrules.js").Line} line @returns {Body} */
export function bodyOfLine(line) {
  const { half, family } = line;
  const ways = line.strands().map(({ places, free }) => ({ way: wayOf("", places.map(([x, z]) => ({ x, z })), half), free }));
  const box = { x0: Infinity, z0: Infinity, x1: -Infinity, z1: -Infinity };
  for (const { way: { box: b } } of ways) Object.assign(box, { x0: Math.min(box.x0, b.x0 - half), z0: Math.min(box.z0, b.z0 - half), x1: Math.max(box.x1, b.x1 + half), z1: Math.max(box.z1, b.z1 + half) });
  const beyond = ENDS[family];
  return {
    family, box, rank: FAMILIES.indexOf(family) + 0.5,
    far(x, z) {
      let best = Infinity;
      for (const { way, free } of ways) {
        if (!boxesNear(way.box, { x0: x, z0: z, x1: x, z1: z }, half + 3)) continue;
        const near = nearOn(way, x, z);
        if (!near) continue;
        let far = near.distance - half;
        // Its ends are flat.
        const long = way.ss.at(-1);
        for (const [i, sign] of [[0, -1], [1, 1]]) {
          if (Math.abs(near.s - (i ? long : 0)) > 1e-6) continue;
          const [rx, rz] = [x - near.x, z - near.z];
          const on = (rx * near.dx + rz * near.dz) * sign;
          if (on <= 0) continue;
          const [out, side] = [on - (free[i] ? beyond : 0), Math.abs(rx * near.dz - rz * near.dx) - half];
          far = out > 0 && side > 0 ? Math.hypot(out, side) : Math.max(out, side);
        }
        if (far < best) best = far;
      }
      return best;
    },
  };
}

// ---------------------------------------------------------------- pieces

/** Pieces of these sorts stand in the way however small they are, those of the last never: trees and bushes make way, and a room's things are in it. */
const SOLID = new Set(["Buildings", "Castle", "Walls and fences", "Ruins"]);
const NEVER = new Set(["Trees", "Plants and rocks", "Bridges and stairs", "Waterfalls", "Interior"]);
/** Of the others only those as large as this: a fence goes by a lamp or a crate, but not through a well. */
const LARGE = 2.2;
/** Nor what is lower than a garden wall, or stands so far over the ground. */
const LOW = 1.25;
const HIGH = 1.2;
/** Pieces that look like a drawn line, by how their names begin, corners and gates included. What isn't here is a house: every line ends at it. */
const LIKE = [["castle_wall", "castle"], ["low_wall", "wall"], ["pier", "wall"], ["stone_arch", "wall"], ["village_gate", "wall"], ["palisade", "palisade"], ["hedge", "hedge"], ["fence", "fence"]];
/** What many crossed blocks stand for is round, and a little smaller than the longest of them. */
const ROUND = 0.97;
/** Blocks are as large as a house's walls. For these they aren't: so much smaller the model is on each side, along x and z. */
const SLIMMER = {
  chapel: [0.33, 0], gatehouse: [0.05, 0.2], castle_hall: [0.1, 0.1], castle_hall_small: [0.1, 0.1], tent_blue: [0.39, 0], tent_red: [0.39, 0], tower_red: [0.08, 0.08], windmill: [0.12, 0.12],
  column: [0.17, 0.17], column_broken: [0.17, 0.17], column_stump: [0.17, 0.17],
};

/**
 * The outline of a kind of piece at the height of a fence, in its own space: rectangles, or a circle for what is round. `null`: it isn't in a line's way.
 * @returns {null | {family: string, rects: {x: number, z: number, w: number, d: number}[], round: number, posts?: number[]}} `posts`: where a fence has some, along x
 */
function outlineOf(info) {
  const sort = sortOf(info);
  // Nothing stands on a bridge: a line ends beside its railings, on both sides.
  if (/^(bridge|jetty)/.test(modelOf(info))) return { family: "bridge", round: 0, rects: [{ x: 0, z: 0, w: info.size[0], d: info.cells[1] }] };
  if (NEVER.has(sort) || !info.blocks?.length || info.min[1] + info.size[1] < LOW || (info.floor && !info.interior)) return null;
  const family = LIKE.find(([name]) => modelOf(info).startsWith(name))?.[1] ?? "house";
  // Seen from outside, a house one can go into is whole.
  if (info.interior) return { family, round: 0, rects: [{ x: 0, z: 0, w: info.cells[0] - 0.44, d: info.cells[1] - 0.44 }] };
  const [first] = info.blocks;
  const [slimX, slimZ] = SLIMMER[modelOf(info)] ?? [0, 0];
  const isRound = info.blocks.length > 2 && info.blocks.every((b) => b.x === first.x && b.z === first.z);
  if (isRound || modelOf(info).startsWith("column") && first.w === first.d) {
    const across = Math.min(Math.max(...info.blocks.map((b) => b.w)), info.size[0], info.size[2]) * (isRound ? ROUND : 1) - 2 * slimX;
    return across >= LARGE || SOLID.has(sort) ? { family, rects: [{ x: first.x, z: first.z, w: across, d: across }], round: across / 2 } : null;
  }
  // The blocks of a fence are a whole cell wide, itself it isn't.
  const rects = info.blocks.map((b) => {
    const side = (at, size, min, all) => [Math.max(at - size / 2, min), Math.min(at + size / 2, min + all)];
    const [[x0, x1], [z0, z1]] = [side(b.x, b.w - 2 * slimX, info.min[0], info.size[0]), side(b.z, b.d - 2 * slimZ, info.min[2], info.size[2])];
    return { x: (x0 + x1) / 2, z: (z0 + z1) / 2, w: x1 - x0, d: z1 - z0 };
  });
  if (!SOLID.has(sort) && !rects.some((r) => Math.min(r.w, r.d) >= LARGE)) return null;
  const long = info.lay?.length ?? 0;
  return { family, rects, round: 0, ...(family === "fence" ? { posts: Array.from({ length: long / 2 + 1 }, (_, i) => i * 2 - long / 2) } : {}) };
}

const outlines = new WeakMap();
const placedBodies = new WeakMap();

/** Everything made of pieces that stands in the way of lines. @param {object[]} [built] what the rules add to the map's own @returns {Body[]} */
export function bodiesOfPieces(map, kit, built = []) {
  const out = [];
  if (!kit) return out;
  for (const piece of [...map.pieces, ...built]) {
    const info = kit.piece(piece.piece);
    if (!info) continue;
    if (!outlines.has(info)) outlines.set(info, outlineOf(info));
    const outline = outlines.get(info);
    if (!outline) continue;
    if (piece.y !== null && piece.y !== undefined) {
      const a = area(map);
      if (piece.y + info.min[1] * piece.scale > groundHeight(map, clamp(piece.x, a.x0, a.x1 - 1e-3), clamp(piece.z, a.z0, a.z1 - 1e-3)) + HIGH) continue;
    }
    // A piece that is moved stays the same object.
    const sign = `${piece.piece} ${piece.x} ${piece.z} ${piece.yaw} ${piece.scale}`;
    let had = placedBodies.get(piece);
    if (had?.sign !== sign || had.outline !== outline) placedBodies.set(piece, (had = { sign, outline, body: bodyOfPiece(piece, outline) }));
    out.push(had.body);
  }
  return out;
}

/** @returns {Body} */
function bodyOfPiece({ x: px, z: pz, yaw, scale }, { family, rects, round, posts }) {
  const box = { x0: Infinity, z0: Infinity, x1: -Infinity, z1: -Infinity };
  for (const r of rects) for (const i of [-0.5, 0.5]) for (const k of [-0.5, 0.5]) {
    const [dx, dz] = turn((r.x + r.w * i) * scale, (r.z + r.d * k) * scale, yaw);
    Object.assign(box, { x0: Math.min(box.x0, px + dx), z0: Math.min(box.z0, pz + dz), x1: Math.max(box.x1, px + dx), z1: Math.max(box.z1, pz + dz) });
  }
  return {
    family, box, rank: FAMILIES.indexOf(family),
    posts: posts?.map((at) => turn(at * scale, 0, yaw)).map(([dx, dz]) => ({ x: px + dx, z: pz + dz })),
    far(x, z) {
      const [lx, lz] = turn(x - px, z - pz, -yaw).map((v) => v / scale);
      let best = Infinity;
      for (const r of rects) {
        if (round) best = Math.hypot(lx - r.x, lz - r.z) - round;
        else {
          const [ox, oz] = [Math.abs(lx - r.x) - r.w / 2, Math.abs(lz - r.z) - r.d / 2];
          best = Math.min(best, ox > 0 && oz > 0 ? Math.hypot(ox, oz) : Math.max(ox, oz));
        }
      }
      return best * scale;
    },
  };
}

// ---------------------------------------------------------------- stairs

/** Right before the first step and behind the last one a gate still stands well, a bit of it on them. */
const [FOOT, TOP] = [0.3, 0.2];
const stairs = new WeakMap();

/** Nothing is built across the steps of stone stairs: a line stops at the wall on their side. @param {import("./ramps.js").Ramp} ramp @returns {Body} */
export function bodyOfStairs(ramp) {
  if (stairs.has(ramp)) return stairs.get(ramp);
  const { from: [ax, az], to: [bx, bz], width } = ramp;
  const long = Math.hypot(bx - ax, bz - az) || 1;
  const [ux, uz] = [(bx - ax) / long, (bz - az) / long];
  const half = width / 2;
  const [rx, rz] = [Math.abs(uz) * half, Math.abs(ux) * half];
  const body = {
    family: "stairs", rank: 0,
    box: { x0: Math.min(ax, bx) - rx, z0: Math.min(az, bz) - rz, x1: Math.max(ax, bx) + rx, z1: Math.max(az, bz) + rz },
    far(x, z) {
      const t = (x - ax) * ux + (z - az) * uz;
      const [on, side] = [Math.max(FOOT - t, t - long + TOP), Math.abs((z - az) * ux - (x - ax) * uz) - half];
      return on > 0 && side > 0 ? Math.hypot(on, side) : Math.max(on, side);
    },
  };
  stairs.set(ramp, body);
  return body;
}

// ---------------------------------------------------------------- lines in them

/** How far before the face of a body a line ends. */
const stopAt = (family, body) => STOPS_AT[`${family} ${body.family}`] ?? STOPS[family];

const known = new WeakMap();

/**
 * Where a line lies in a body, as lengths along it; an open one goes on straight beyond its ends for `beyond` cells. What is thick goes in until both its
 * sides are, if it comes slanting or the face is round.
 * @returns {{from: number, to: number, faces: [number, number]}[]} `faces`: where its middle comes to the face and leaves it
 */
export function cutsIn(line, body, beyond) {
  let cuts = known.get(line.thing);
  if (!cuts) known.set(line.thing, (cuts = new WeakMap()));
  if (!cuts.has(body)) cuts.set(body, findCuts(line, body, beyond));
  return cuts.get(body);
}

function findCuts(line, body, beyond) {
  if (!boxesNear(line.course.box, body.box, beyond + 0.5)) return [];
  const margin = stopAt(line.family, body);
  const places = line.places(beyond);
  const { course } = line;
  const off = (s) => {
    const p = course.at(s);
    return body.far(p.x, p.z) - margin;
  };
  const out = [];
  let from = null;
  // Beyond its ends in steps too: there may be a thin wall.
  const stops = [];
  for (let i = 0; i + 1 < places.length; i++) {
    const [a, b] = [places[i].s, places[i + 1].s];
    const n = Math.max(1, Math.ceil((b - a) / 0.26));
    for (let k = 0; k < n; k++) stops.push(a + ((b - a) * k) / n);
  }
  stops.push(places.at(-1).s);
  const edge = (a, b, inA) => {
    for (let i = 0; i < 14; i++) {
      const mid = (a + b) / 2;
      if (off(mid) < 0 === inA) a = mid;
      else b = mid;
    }
    return (a + b) / 2;
  };
  let was = false;
  stops.forEach((s, i) => {
    const p = course.at(s);
    const is = p.x >= body.box.x0 - 0.5 && p.x <= body.box.x1 + 0.5 && p.z >= body.box.z0 - 0.5 && p.z <= body.box.z1 + 0.5 && off(s) < 0;
    if (is && !was) from = i ? edge(stops[i - 1], s, false) : s;
    if (!is && was) out.push({ from, to: edge(stops[i - 1], s, true) });
    was = is;
  });
  if (was) out.push({ from, to: stops.at(-1) });
  for (const cut of out) {
    const { from, to } = cut;
    cut.faces = [from + Math.min(0, margin), to - Math.min(0, margin)];
    if (line.family === "fence") continue;
    const whole = (s) => {
      const p = course.at(s);
      return Math.max(...[-line.half, line.half].map((o) => body.far(p.x - p.dz * o, p.z + p.dx * o))) - margin;
    };
    const deeper = (s, way, most) => {
      let [best, least] = [s, whole(s)];
      for (let d = 0.1; d <= most && least > 0.01; d += 0.1) {
        const here = whole(s + way * d);
        if (here < least) [best, least] = [s + way * d, here];
      }
      return best;
    };
    const most = Math.min((to - from) / 2, line.half * 3);
    [cut.from, cut.to] = [deeper(from, 1, most), deeper(to, -1, most)];
  }
  // One that goes round may begin inside.
  if (course.closed && out.length > 1 && out[0].from <= 0 && out.at(-1).to >= course.long) {
    const [first, last] = [out.shift(), out.pop()];
    out.push({ from: last.from, to: first.to + course.long, faces: [last.faces[0], first.faces[1] + course.long] });
  }
  return out;
}
