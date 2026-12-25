/**
 * How high walls, fences and gates stand where a raised path, a stone ramp or a bank of earth meets them. They rest on the ground
 * under their solid parts, not on what runs through or under them:
 * - a gate stands with its feet on the ground, and the path runs through its opening as high as it is;
 * - a wall that a path crosses keeps its height, so that its top stays level, and the path ends at it;
 * - what stands wholly on a path or platform belongs up there, and so does a fence or garden wall that would vanish in the path;
 * - a gate that people look over (a garden gate) stands on the path that leads through it.
 */

import { turn } from "./kit.js";
import { cellIndex, groundHeight } from "./model.js";
import { surfaceOf } from "./surface.js";

export const WALLS = new Set(["Walls and fences", "Castle", "Ruins"]);
/** Heights closer than this need no care: walls go a little into the ground. */
const NEAR = 0.3;
/** Below this a gate has nothing over people's heads. */
const LOW_GATE = 3;
/** How much of its foot has to lie on a path for a piece to stand up there: nearly all of it, or half if it would vanish in the path. */
const [WHOLLY, HALF] = [0.9, 0.5];
/** A high wall whose top should go on level: how high it is, how much of it may go into a path, and how wide a path it still crosses. */
const HIGH = { tall: 4, sunk: 0.4, across: 6 };
const STEP = 0.5;

const known = new WeakMap();

/**
 * Where a piece touches the ground, round its own middle: `feet`, each a list of `[x, z]`. A gate has two or more with its opening
 * between them (`gate`), anything else has one.
 */
export function feetOf(info) {
  if (known.has(info)) return known.get(info);
  // Its block may be wider than the thing itself: a fence takes a whole cell.
  const thin = info.lay ? (info.lay.along === "x" ? [Infinity, info.size[2]] : [info.size[0], Infinity]) : [Infinity, Infinity];
  const boxes = info.blocks.length ? info.blocks : info.lay ? [-1, 1].map((way) => ({ x: way * (info.cells[0] / 2 - 0.1), z: 0, w: 0.2, d: 0.2 })) : [{ x: 0, z: 0, w: 0.2, d: 0.2 }];
  const spots = boxes.map((b) => {
    const [bw, bd] = [Math.min(b.w, thin[0]), Math.min(b.d, thin[1])];
    const [nx, nz] = [bw, bd].map((v) => Math.max(1, Math.round(v / STEP)));
    return Array.from({ length: nx * nz }, (_, i) => [b.x + (((i % nx) + 0.5) / nx - 0.5) * bw, b.z + ((Math.floor(i / nx) + 0.5) / nz - 0.5) * bd]);
  });
  // Something to the left, something to the right, and nothing between. (Towers and corners are made of several blocks as well.)
  const gate = boxes.some((b) => b.x < 0) && boxes.some((b) => b.x > 0) && !boxes.some((b) => Math.abs(b.x) < b.w / 2);
  const feet = { gate, feet: gate ? spots : [spots.flat()] };
  known.set(info, feet);
  return feet;
}

/** A place of a piece, in the map. */
export function placeAt(piece, x, z) {
  const [dx, dz] = turn(x * piece.scale, z * piece.scale, piece.yaw);
  return [piece.x + dx, piece.z + dz];
}

const middleOf = (list) => list.sort((a, b) => a - b)[list.length >> 1];

/** Whether a raised path or stone ramp comes near a piece at all. */
function pathNear(surface, info, piece) {
  if (surface.plain) return false;
  const reach = (Math.hypot(...info.cells) / 2 + 1) * piece.scale;
  for (const { box } of surface.things) if (box && piece.x > box.x0 - reach && piece.x < box.x1 + reach && piece.z > box.z0 - reach && piece.z < box.z1 + reach) return true;
  return false;
}

/** @param {object} info what the catalog says about the piece */
export function wallHeight(map, info, piece) {
  const middle = groundHeight(map, piece.x, piece.z);
  if (!map.terrain) return middle;
  const surface = surfaceOf(map);
  const { gate, feet } = feetOf(info);
  const near = pathNear(surface, info, piece);
  const tall = info.size[1] * piece.scale;
  if ((!gate && !near) || (gate && tall < LOW_GATE)) return middle;

  /** The ground without paths. */
  const own = near ? surface.ownHeight(piece.x, piece.z) : middle;
  const heights = [];
  let [all, on] = [0, 0];
  for (const foot of feet) {
    const list = [];
    for (const [lx, lz] of foot) {
      const [x, z] = placeAt(piece, lx, lz);
      if (cellIndex(map, Math.floor(x), Math.floor(z)) < 0) continue;
      all++;
      if (near && surface.regionAt(x, z)) on++;
      list.push(near ? surface.ownHeight(x, z) : groundHeight(map, x, z));
    }
    if (list.length) heights.push(middleOf(list));
  }
  if (!all) return middle;

  if (gate) {
    if (on >= all * WHOLLY) return middle;
    const [low, high] = [Math.min(...heights), Math.max(...heights)];
    // On a slope its middle is as good as ever.
    return own > low - NEAR && own < high + NEAR && high - low < 1 ? own : low;
  }
  const sunk = middle - own;
  // Beside a path, or on one that is hardly higher.
  if (!on || Math.abs(sunk) < NEAR) return middle;
  if (on < all * (sunk > tall * 0.5 ? HALF : WHOLLY)) return own;
  return tall >= HIGH.tall && sunk < tall * HIGH.sunk && info.lay && across(surface, info, piece) < HIGH.across ? own : middle;
}

/** How far the path under a wall reaches along the wall's line. */
function across(surface, info, piece) {
  let long = 0;
  for (const way of [-1, 1]) {
    for (let s = 0.25; s < HIGH.across; s += 0.5) {
      const [dx, dz] = info.lay.along === "x" ? turn(way * s, 0, piece.yaw) : turn(0, way * s, piece.yaw);
      if (!surface.regionAt(piece.x + dx, piece.z + dz)) break;
      long += 0.5;
    }
  }
  return long;
}
