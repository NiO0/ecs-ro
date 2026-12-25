/**
 * Gates in walls and fences. A gate that is put on a wall takes the place of the part it covers: it stands on the wall's line, turned
 * along it, and what's left of the wall is laid anew so that it ends at the gate. Everything here only says what would change.
 */

import { sortOf, turn } from "/lib/map/index.js";
import { lengthsFor, lineFamily, originOf } from "./lines.js";

/** These have a way through, or look like it: a closed gatehouse needs no wall behind its doors either. */
export const isGate = (kit, id) => /(_gate|_arch)$|^gatehouse/.test(originOf(kit, id));
/** What looks right in which wall, for the cards under Line. */
const FITTING = {
  castle_wall: ["castle_wall_gate", "gatehouse_open", "gatehouse"], castle_wall_low: ["castle_wall_gate", "gatehouse_open", "gatehouse"], fence: ["fence_gate", "village_gate"], palisade: ["palisade_gate", "village_gate"],
  low_wall: ["stone_arch", "village_gate", "fence_gate"], hedge: ["stone_arch", "fence_gate", "village_gate"], hedge_roses_4: ["stone_arch", "fence_gate"], hedge_violet_4: ["stone_arch", "fence_gate"],
};
/** Each with the person's own variants of it. */
export const gatesFor = (kit, id) => (FITTING[lineFamily(kit, id)?.like] ?? []).flatMap((g) => [kit.piece(g), ...kit.catalog.pieces.filter((p) => p.variantOf && !p.gone && originOf(kit, p.id) === g)]).filter(Boolean);

const WALLS = new Set(["Castle", "Walls and fences"]);
/** How far a gate goes along a wall for a place where everything fits. */
const SLIDE = 3;
/** Things on the same line, or at the same height, up to this. */
const SAME = 0.05;

const infoOf = (kit, piece) => kit.piece(piece.piece);
/** Where a piece of a wall lies: `axis` it runs along, `line` it stands on, from `s` to `e`. Null for anything else. */
export function layOf(kit, piece) {
  const info = infoOf(kit, piece);
  if (!info?.lay || !WALLS.has(sortOf(info)) || isGate(kit, piece.piece) || piece.yaw % 90 || (piece.scale ?? 1) !== 1) return null;
  const axis = (info.lay.along === "x") === (piece.yaw % 180 === 0) ? "x" : "z";
  return { piece, axis, line: piece[axis === "x" ? "z" : "x"], s: piece[axis] - info.lay.length / 2, e: piece[axis] + info.lay.length / 2, thick: info.size[2] };
}

/**
 * Where somebody means who points at the stones of a wall: the ground they see past them lies far behind it.
 * @param {import("./editor.js").Editor} editor @param {import("./pointer.js").Spot} spot @param {(id: string) => boolean} [which] walls that count
 * @returns {{x: number, z: number} | null} a place on the wall's line; null if the pointer isn't on a wall
 */
export function onWallAt({ map, live, kit, view }, spot, which = () => true) {
  const { ground } = spot;
  const high = view.stage.planeUnder(spot.x, spot.y, ground.y + 6);
  if (!high) return null;
  let best = null;
  for (const piece of map.pieces) {
    if (piece.hidden || Math.abs(piece.x - ground.x) > 24 || Math.abs(piece.z - ground.z) > 24 || !which(piece.piece)) continue;
    const wall = layOf(kit, piece);
    if (!wall) continue;
    const [across, along] = wall.axis === "x" ? ["z", "x"] : ["x", "z"];
    const slope = high[across] - ground[across];
    // Seen from its end, one looks along it.
    if (Math.abs(slope) < 1) continue;
    const t = (wall.line - ground[across]) / slope;
    const up = ground.y + t * 6 - live.rest(piece);
    const at = ground[along] + t * (high[along] - ground[along]);
    if (t <= 0 || up < 0 || up > infoOf(kit, piece).size[1] || at < wall.s || at > wall.e || (best && best.t > t)) continue;
    best = { t, [across]: wall.line, [along]: at };
  }
  return best && { x: best.x, z: best.z };
}

/** A gate's measures along itself: how long, and where its opening is. */
export function openingOf(kit, id) {
  const info = kit.piece(id);
  const long = info.cells[0];
  const { blocks } = info;
  const all = { long, deep: info.size[2], from: -long / 2, to: long / 2 };
  if (!blocks.length) return all;
  // The closed one is a single block, but its doors are where the open one has none.
  if (blocks.length === 1) return { ...all, from: -2, to: 2 };
  const edges = [...blocks].sort((a, b) => a.x - b.x);
  return { ...all, from: edges[0].x + edges[0].w / 2, to: edges.at(-1).x - edges.at(-1).w / 2 };
}

/** The lengths that make up `length`, or up to `over` more; else as much of it as goes. */
function fillUp(kit, name, length, over) {
  const parts = lengthsFor(kit, name);
  const lay = (long) => {
    const out = [];
    for (const part of parts) while (part.lay.length <= long) {
      out.push(part);
      long -= part.lay.length;
    }
    return { parts: out, rest: long };
  };
  for (let more = 0; more <= over; more++) {
    const { parts: found, rest } = lay(length + more);
    if (!rest) return { parts: found, over: more, open: 0 };
  }
  const { parts: found, rest } = lay(length);
  return { parts: found, over: 0, open: rest };
}

/** Cuts the place from `a` to `b` out of pieces of a wall. @returns {{gone: object[], made: object[], over: number, open: number}} */
function cut(kit, row, gate, a, b) {
  const out = { gone: [], made: [], over: 0, open: 0 };
  for (const wall of row) {
    if (wall.s >= b - SAME || wall.e <= a + SAME) continue;
    out.gone.push(wall.piece);
    // Into the gate's own thick sides a wall may go: it isn't seen there.
    const hidden = gate.deep > wall.thick + 0.8;
    for (const [from, length, way, side] of [[wall.s, a - wall.s, 1, gate.from + gate.long / 2], [wall.e, wall.e - b, -1, gate.long / 2 - gate.to]]) {
      if (length < SAME) continue;
      const { parts, over, open } = fillUp(kit, wall.piece.piece, Math.round(length), hidden ? Math.floor(side + SAME) : 0);
      out.over += over;
      out.open += open;
      let at = from;
      for (const part of parts) {
        const middle = at + (way * part.lay.length) / 2;
        at += way * part.lay.length;
        const { yaw, y = null, group } = wall.piece;
        out.made.push({ piece: part.id, x: wall.axis === "x" ? middle : wall.line, z: wall.axis === "x" ? wall.line : middle, yaw, y, scale: 1, ...(group && { group }) });
      }
    }
  }
  return out;
}

/** Whether something else of a wall (a corner, a tower, a wall from the side) stands where one walks through. */
export function inTheWay(map, kit, axis, line, gate, middle, skip) {
  const reach = gate.deep / 2 - 0.3;
  return map.pieces.find((piece) => {
    const info = infoOf(kit, piece);
    if (skip.has(piece) || !WALLS.has(sortOf(info)) || !info.blocks.length) return false;
    const turned = piece.yaw % 180 !== 0;
    return info.blocks.some((b) => {
      const [w, d] = turned ? [b.d, b.w] : [b.w, b.d];
      const [half, thick] = axis === "x" ? [w / 2, d / 2] : [d / 2, w / 2];
      const [dx, dz] = turn(b.x, b.z, piece.yaw);
      const [at, beside] = axis === "x" ? [piece.x + dx, piece.z + dz] : [piece.z + dz, piece.x + dx];
      return at + half > middle + gate.from + 0.1 && at - half < middle + gate.to - 0.1 && Math.abs(beside - line) < thick + reach;
    });
  });
}

/**
 * Where a gate would go if it's put down here, and what becomes of the wall there.
 * @param {object} map @param {{piece: string, x: number, z: number, yaw: number}} gate
 * @returns {null | {x: number, z: number, y: number | null, yaw: number, gone: object[], made: object[], open: number, blocked: object | null, locked: boolean, wall: object}}
 *   null: no wall is near. `gone`: pieces of the map that make way. `made`: what's left of them, laid anew. `open`: cells beside the gate that no
 *   piece is short enough for. `blocked`: what stands in its way through
 */
export function intoWall(map, kit, { piece, x, z, yaw = 0 }) {
  const gate = openingOf(kit, piece);
  const reach = Math.max(1.8, gate.deep / 2);
  const walls = map.pieces.filter((p) => Math.abs(p.x - x) < 20 && Math.abs(p.z - z) < 20 && !p.hidden).map((p) => layOf(kit, p)).filter(Boolean);
  const at = { x, z };
  let best = null;
  for (const wall of walls) {
    const far = Math.abs(at[wall.axis === "x" ? "z" : "x"] - wall.line);
    if (far > reach || at[wall.axis] + gate.long / 2 < wall.s + 0.5 || at[wall.axis] - gate.long / 2 > wall.e - 0.5) continue;
    // Where two walls meet, the one it's turned along; of several pieces the one it's nearest to.
    const beside = Math.max(0, wall.s - at[wall.axis], at[wall.axis] - wall.e);
    const cost = far + beside * 0.1 + ((yaw % 180 === 0) === (wall.axis === "x") ? 0 : 0.6);
    if (!best || cost < best.cost) best = { cost, wall };
  }
  if (!best) return null;
  const { wall } = best;
  const { axis, line } = wall;
  const height = wall.piece.y ?? null;
  const row = walls.filter((w) => w.axis === axis && Math.abs(w.line - line) < SAME && Math.abs((w.piece.y ?? 0) - (height ?? 0)) < SAME);
  const skip = new Set(row.map((w) => w.piece));
  const wanted = at[axis] - gate.long / 2;
  let found = null;
  for (let a = wall.s + Math.ceil(wanted - SLIDE - wall.s); a <= wanted + SLIDE; a++) {
    const taken = cut(kit, row, gate, a, a + gate.long);
    const blocked = inTheWay(map, kit, axis, line, gate, a + gate.long / 2, skip) ?? null;
    const cost = Math.abs(a - wanted) + taken.over * 0.3 + taken.open * 3 + (blocked ? 40 : 0) + (taken.gone.length ? 0 : 1);
    if (!found || cost < found.cost - 1e-6) found = { cost, a, blocked, ...taken };
  }
  const middle = found.a + gate.long / 2;
  const along = (yaw % 180 === 0) === (axis === "x");
  const { gone, made, open, blocked } = found;
  return { x: axis === "x" ? middle : line, z: axis === "x" ? line : middle, y: height, yaw: along ? yaw : (yaw + 90) % 360, gone, made, open, blocked, locked: gone.some((p) => p.locked), wall: wall.piece };
}

/** The wall a gate stands in: its pieces that end at the gate's sides, on its line. @returns {{before?: object, after?: object, lay: object}} */
function sidesOf(map, kit, piece) {
  const gate = openingOf(kit, piece.piece);
  const axis = piece.yaw % 180 === 0 ? "x" : "z";
  const line = piece[axis === "x" ? "z" : "x"];
  const [a, b] = [piece[axis] - gate.long / 2, piece[axis] + gate.long / 2];
  const out = { axis, line, a, b };
  for (const other of map.pieces) {
    const wall = Math.abs(other.x - piece.x) < 20 && Math.abs(other.z - piece.z) < 20 ? layOf(kit, other) : null;
    if (!wall || wall.axis !== axis || Math.abs(wall.line - line) > SAME) continue;
    if (wall.e > a - SAME && wall.e < piece[axis] + gate.from + SAME) out.before = wall;
    if (wall.s < b + SAME && wall.s > piece[axis] + gate.to - SAME) out.after = wall;
  }
  return out;
}
export const standsInWall = (map, kit, piece) => {
  if (!isGate(kit, piece.piece) || piece.yaw % 90 || (piece.scale ?? 1) !== 1) return false;
  const { before, after } = sidesOf(map, kit, piece);
  return Boolean(before || after);
};

/**
 * Moves a gate that is on the map. Along the wall it stands in, its opening goes with it: the old one is closed.
 * @returns {ReturnType<typeof intoWall>} as for a new one; `gone` are pieces of the map
 */
export function moveGate(map, kit, piece, to) {
  const others = map.pieces.filter((p) => p !== piece);
  const plain = intoWall({ ...map, pieces: others }, kit, { ...piece, ...to });
  if (!plain) return null;
  const { before, after, axis, line } = sidesOf(map, kit, piece);
  const same = before && after && lineFamily(kit, before.piece.piece).name === lineFamily(kit, after.piece.piece).name && (axis === "x" ? plain.z : plain.x) === line && (plain.yaw - piece.yaw) % 180 === 0;
  if (!same) return plain;
  const { parts, open } = fillUp(kit, before.piece.piece, Math.round(after.s - before.e), 0);
  if (open) return plain;
  let at = before.e;
  const closing = parts.map((part) => {
    const middle = at + part.lay.length / 2;
    at += part.lay.length;
    const { yaw, y = null, group } = before.piece;
    return { piece: part.id, x: axis === "x" ? middle : line, z: axis === "x" ? line : middle, yaw, y, scale: 1, ...(group && { group }) };
  });
  const found = intoWall({ ...map, pieces: [...others, ...closing] }, kit, { ...piece, ...to });
  const fresh = new Set(closing);
  return { ...found, gone: found.gone.filter((p) => !fresh.has(p)), made: [...closing.filter((p) => !found.gone.includes(p)), ...found.made] };
}

/** A wall that is drawn over gates leaves them open. @param {object[]} pieces of the wall @returns {object[]} */
export function aroundGates(map, kit, pieces) {
  let left = pieces;
  for (const piece of map.pieces) {
    if (!isGate(kit, piece.piece) || piece.yaw % 90 || (piece.scale ?? 1) !== 1 || !left.some((p) => Math.hypot(p.x - piece.x, p.z - piece.z) < 12)) continue;
    const gate = openingOf(kit, piece.piece);
    const axis = piece.yaw % 180 === 0 ? "x" : "z";
    const line = piece[axis === "x" ? "z" : "x"];
    // Their middles may be half a cell apart: some have an odd number of cells.
    const row = left.map((p) => layOf(kit, p)).filter((w) => w && w.axis === axis && Math.abs(w.line - line) <= 1);
    const { gone, made } = cut(kit, row, gate, Math.round(piece[axis] - gate.long / 2), Math.round(piece[axis] + gate.long / 2));
    if (gone.length) left = [...left.filter((p) => !gone.includes(p)), ...made];
  }
  return left;
}

/** What to say about a place in a wall. */
export function gateWords(kit, place) {
  const wall = /fence/.test(place.wall.piece) ? "fence" : /hedge/.test(place.wall.piece) ? "hedge" : /palisade/.test(place.wall.piece) ? "palisade" : "wall";
  if (place.locked) return { bad: true, text: `This ${wall} is locked, so it can't be opened. Unlock it first (L).` };
  if (place.blocked) return { bad: true, text: `It doesn't fit here: ${infoOf(kit, place.blocked).name.toLowerCase()} would stand in the way through. Go further along the ${wall}.` };
  if (place.open) return { bad: false, text: `It goes into the ${wall}, but ${place.open === 1 ? "one cell stays" : `${place.open} cells stay`} open beside it: no piece is that short.` };
  return { bad: false, text: place.gone.length ? `It goes into the ${wall} here. R turns it round.` : `It goes on the end of the ${wall}.` };
}
