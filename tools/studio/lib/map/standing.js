/**
 * Looks for pieces that stand where nothing can stand: inside another one, in water, or out over an edge. From the
 * camera such things are easily missed, since a roof or a tree hides them.
 */

import { modelOf, restHeight, sortOf, turn } from "./kit.js";
import { cellIndex, groundHeight } from "./model.js";
import { WALLS, feetOf, placeAt } from "./resting.js";
import { surfaceOf } from "./surface.js";
import { isUnder } from "./water.js";

const STEP = 0.25;
/** These belong together, or into each other: walls that join, rocks in a heap. */
const JOINS = [["Walls and fences", "Castle", "Ruins"], ["Trees", "Plants and rocks"]];
/** These may stand in water or lean over an edge. */
const ANYWHERE = new Set([...WALLS, "Bridges and stairs", "Waterfalls"]);
/** So much air under a wall is seen, and under so much of it. A fence may reach a little over a path's side. */
const AIR = 0.45;
const [SEEN, SEEN_FENCE] = [0.1, 0.26];
/** People are about 2 units tall. */
const PERSON = 2.1;
const isRock = (id) => id.startsWith("rock");

/** A piece's blocks, as places to look at, in the map: `[x, z]` every quarter of a cell. */
function spots(piece, blocks) {
  const out = [];
  for (const b of blocks) {
    const [nx, nz] = [Math.max(1, Math.round((b.w * piece.scale) / STEP)), Math.max(1, Math.round((b.d * piece.scale) / STEP))];
    for (let j = 0; j < nz; j++) {
      for (let i = 0; i < nx; i++) {
        const [dx, dz] = turn((b.x + ((i + 0.5) / nx - 0.5) * b.w) * piece.scale, (b.z + ((j + 0.5) / nz - 0.5) * b.d) * piece.scale, piece.yaw);
        out.push([piece.x + dx, piece.z + dz]);
      }
    }
  }
  return out;
}

/** Whether a place on the map lies in one of a piece's blocks. */
function within(piece, blocks, x, z) {
  const [px, pz] = turn(x - piece.x, z - piece.z, -piece.yaw);
  return blocks.some((b) => Math.abs(px / piece.scale - b.x) < b.w / 2 && Math.abs(pz / piece.scale - b.z) < b.d / 2);
}

/** What a piece covers near the ground: its blocks, or the middle of what's seen of it, for flowers and the like. */
function footOf(info) {
  if (info.blocks?.length) return info.blocks;
  const [w, d] = [(info.max[0] - info.min[0]) * 0.7, (info.max[2] - info.min[2]) * 0.7];
  return [{ x: (info.min[0] + info.max[0]) / 2, z: (info.min[2] + info.max[2]) / 2, w, d }];
}

/**
 * Whether plants, rocks and trees would have room among the houses, walls and other things of a part of the map.
 * @param {{x0: number, z0: number, x1: number, z1: number}} box the part
 * @returns {(piece: {piece: string, x: number, z: number, yaw: number, scale: number}) => boolean}
 */
export function roomAmong(map, kit, box) {
  const [AIR_AROUND, GREEN] = [0.15, JOINS[1]];
  const there = [];
  for (const piece of map.pieces) {
    const info = kit.piece(piece.piece);
    if (!info?.blocks?.length || GREEN.includes(sortOf(info))) continue;
    const reach = Math.max(...info.blocks.map((b) => Math.hypot(Math.abs(b.x) + b.w / 2, Math.abs(b.z) + b.d / 2))) * piece.scale + 3;
    if (piece.x + reach < box.x0 || piece.x - reach > box.x1 || piece.z + reach < box.z0 || piece.z - reach > box.z1) continue;
    const more = (2 * AIR_AROUND) / piece.scale;
    there.push({ piece, blocks: info.blocks.map((b) => ({ ...b, w: b.w + more, d: b.d + more })), reach });
  }
  return (piece) => {
    const near = there.filter((t) => Math.hypot(t.piece.x - piece.x, t.piece.z - piece.z) < t.reach);
    const info = near.length && kit.piece(piece.piece);
    if (!info) return true;
    const all = spots(piece, footOf(info));
    return !near.some((t) => all.some(([x, z]) => within(t.piece, t.blocks, x, z)));
  };
}

/**
 * @returns {{piece: import("./model.js").Piece, other?: import("./model.js").Piece, message: string}[]}
 */
export function badlyPlaced(map, kit) {
  const solid = [];
  for (const piece of map.pieces) {
    const info = kit.piece(piece.piece);
    if (!info?.blocks?.length) continue;
    const reach = Math.max(...info.blocks.map((b) => Math.hypot(Math.abs(b.x) + b.w / 2, Math.abs(b.z) + b.d / 2))) * piece.scale;
    solid.push({ piece, info, reach, spots: null });
  }
  const spotsOf = (s) => (s.spots ??= spots(s.piece, s.info.blocks));
  const out = [];
  for (let i = 0; i < solid.length; i++) {
    for (let j = i + 1; j < solid.length; j++) {
      const [a, b] = [solid[i], solid[j]];
      if (Math.hypot(a.piece.x - b.piece.x, a.piece.z - b.piece.z) > a.reach + b.reach) continue;
      if (JOINS.some((group) => group.includes(sortOf(a.info)) && group.includes(sortOf(b.info)))) continue;
      // One put on top of the other, by hand.
      if (Math.abs((a.piece.y ?? 0) - (b.piece.y ?? 0)) > 0.5) continue;
      const [small, large] = spotsOf(a).length <= spotsOf(b).length ? [a, b] : [b, a];
      const inside = small.spots.filter(([x, z]) => within(large.piece, large.info.blocks, x, z)).length;
      if (inside * STEP * STEP > 0.4 && inside > small.spots.length * 0.15) {
        out.push({ piece: small.piece, other: large.piece, message: `${small.info.name} stands partly inside ${large.info.name}` });
      }
    }
  }
  if (!map.terrain) return out;
  const surface = surfaceOf(map);
  out.push(...badWalls(map, kit, surface));
  for (const s of solid) {
    const { piece, info } = s;
    if (ANYWHERE.has(sortOf(info)) || isRock(modelOf(info)) || piece.y !== null) continue;
    const all = spotsOf(s).filter(([x, z]) => cellIndex(map, Math.floor(x), Math.floor(z)) >= 0);
    const foot = groundHeight(map, piece.x, piece.z) + Math.min(info.min[1], 0) * piece.scale - 0.3;
    // A path that was led through a house: it is higher there than the house stands.
    const path = surface.plain ? null : all.filter(([x, z]) => surface.thingAt(x, z) && groundHeight(map, x, z) > groundHeight(map, piece.x, piece.z) + 0.4);
    if (path?.length > all.length * 0.08) {
      const thing = surface.thingAt(...path[0]);
      out.push({ piece, message: `${info.name} stands in the way of ${thing.record.name || { ramps: "a ramp", roads: "the stairs of a path" }[thing.list] || "a raised path"}` });
      continue;
    }
    if (all.filter(([x, z]) => isUnder(map, x, z)).length > all.length * 0.1) out.push({ piece, message: `${info.name} stands in the water` });
    else if (all.filter(([x, z]) => groundHeight(map, x, z) < foot).length > all.length * 0.1) {
      const thing = surface.plain ? null : surface.thingAt(piece.x, piece.z);
      out.push({ piece, message: thing ? `${info.name} stands only half on ${thing.record.name || "a raised path"}` : `${info.name} hangs over an edge` });
    }
  }
  return out;
}

/** Walls and gates that hang in the air, and gates that a path goes through too high. */
function badWalls(map, kit, surface) {
  const out = [];
  const pathName = (thing) => thing.record.name || { ramps: "the ramp", roads: "the stairs of the path" }[thing.list] || "the raised path";
  for (const piece of map.pieces) {
    const info = kit.piece(piece.piece);
    if (!WALLS.has(sortOf(info))) continue;
    const y = restHeight(map, kit, piece);
    const byHand = piece.y !== null && piece.y !== undefined;

    // What people put higher or lower by hand is their own business; its arch isn't.
    if (!byHand && info.blocks.length) {
      const spots = feetOf(info).feet.flat().map(([x, z]) => placeAt(piece, x, z)).filter(([x, z]) => cellIndex(map, Math.floor(x), Math.floor(z)) >= 0);
      const foot = y + Math.min(info.min[1], 0) * piece.scale;
      const gaps = spots.map(([x, z]) => foot - groundHeight(map, x, z)).filter((gap) => gap > AIR);
      if (gaps.length > spots.length * (sortOf(info) === "Castle" ? SEEN : SEEN_FENCE)) {
        const [x, z] = spots.reduce((best, at) => (groundHeight(map, ...at) < groundHeight(map, ...best) ? at : best));
        const thing = surface.thingAt(piece.x, piece.z);
        const deep = Math.round(Math.max(...gaps) * 10) / 10;
        out.push({ piece, at: [x, z], message: thing ? `${info.name} reaches out over the side of ${pathName(thing)} and hangs in the air there` : `part of ${info.name} hangs in the air: the ground there is ${deep} lower` });
      }
    }

    const head = kit.headroom(piece.piece);
    if (head === null) continue;
    // Along the way through, from the front to the back.
    const half = Math.max(...info.blocks.map((b) => b.d / 2));
    let most = { floor: -Infinity };
    for (let z = -half; z <= half; z += 0.25) {
      const at = placeAt(piece, 0, z);
      if (cellIndex(map, Math.floor(at[0]), Math.floor(at[1])) < 0) continue;
      const floor = groundHeight(map, ...at);
      if (floor > most.floor) most = { floor, at };
    }
    const lower = most.floor + PERSON - (y + head * piece.scale);
    if (lower <= 0.02) continue;
    const thing = surface.thingAt(...most.at);
    out.push({ piece, at: most.at, message: `${thing ? pathName(thing) : "the ground"} is too high for ${info.name}: people would walk through its arch. Make ${thing ? "it" : "the ground"} ${Math.ceil(lower * 10) / 10} lower` });
  }
  return out;
}
