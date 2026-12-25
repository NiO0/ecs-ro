/**
 * Where a path goes through a fence, hedge or wall made of pieces, that opens: a gate goes in, or a gap that ends in posts. This only says what
 * would change; {@link openUp} does it. Lines that are drawn (`DRAWN.md` in lib/map) have rules of their own, in the core.
 */

import { DRAWN, addPiece, area, baseHeight, courseOf, groundAt, groundHeight, mergeDirty, nearest, raisedAt, raisedInfo, raisedShape, removePieces } from "/lib/map/index.js";
import { inTheWay, isGate, layOf, openingOf } from "./gates.js";
import { CORNERS, lengthsFor, lineFamily, originOf } from "./lines.js";

/** What goes into which wall. `gate`: for paths up to `most` wide; `post`: what a gap ends in; `filler`: closes a cell that no piece is short enough for. */
const OPENINGS = {
  fence: { word: "fence", gate: "fence_gate", most: 3.1, filler: "fence_corner" },
  palisade: { word: "palisade", gate: "palisade_gate", most: 3.1, post: "palisade_corner", filler: "palisade_corner" },
  low_wall: { word: "garden wall", post: "low_wall_pillar", filler: "low_wall_pillar" },
  hedge: { word: "hedge", post: "pier" },
  castle_wall: { word: "castle wall", gate: "castle_wall_gate", most: 4.5, post: "castle_wall_corner", filler: "castle_wall_corner" },
  castle_wall_low: { word: "castle wall", gate: "castle_wall_gate", most: 4.5, post: "castle_wall_low_corner", filler: "castle_wall_low_corner" },
};
const CORNER_OF = Object.fromEntries(Object.entries(CORNERS).filter(([name]) => OPENINGS[name]).map(([name, id]) => [id, name]));
/** The cells of a wall are looked at this closely. */
const STEP = 0.25;
/** So much of a path has to come out behind a wall: one that ends at it doesn't open it. */
const BEYOND = 0.45;
/** A gate goes this far along the wall for a place where whole pieces fit beside it. */
const SLIDE = 1.1;
/** Under an arch there's room for a path that is this high at most. */
const ARCH = 2;

/**
 * A path as this file sees it.
 * @typedef {{points: [number, number][], width: number, inside: (x: number, z: number) => boolean, clear?: (x: number, z: number) => number, raised?: boolean}} Way `points`: its middle;
 *   `clear`: the shape that trees make way for, if it isn't all of it
 */

/** A line that goes on at both ends, as far as the paint does. */
function withEnds(points, more) {
  const on = (from, back) => {
    const other = back.find((p) => Math.hypot(p[0] - from[0], p[1] - from[1]) > 0.2) ?? from;
    const [dx, dz] = [from[0] - other[0], from[1] - other[1]];
    const far = Math.hypot(dx, dz) || 1;
    return [from[0] + (dx / far) * more, from[1] + (dz / far) * more];
  };
  return points.length < 2 ? points : [on(points[0], points), ...points, on(points.at(-1), [...points].reverse())];
}

/** How far a point is from a line; where that's plainly too far, only that it is. */
function quickly(line, width) {
  // Stretches with the box each lies in: most points are far from nearly all of them.
  const parts = [];
  for (let i = 0; i + 1 < line.length || i === 0; i += 8) {
    const part = line.slice(i, i + 9);
    const [xs, zs] = [0, 1].map((a) => part.map((p) => p[a]));
    parts.push({ part, x0: Math.min(...xs) - width, x1: Math.max(...xs) + width, z0: Math.min(...zs) - width, z1: Math.max(...zs) + width });
  }
  return (x, z) => {
    let far = Infinity;
    for (const p of parts) if (x > p.x0 && x < p.x1 && z > p.z0 && z < p.z1) far = Math.min(far, nearest(p.part, x, z).distance);
    return far;
  };
}

/** A path or line that is drawn, as it lies on the map. @param {"drawn" | "roads"} list @returns {Way} */
export function drawnWay(list, thing) {
  const line = courseOf(thing).map(({ x, z }) => [x, z]);
  const road = list === "roads";
  const width = road ? thing.width : DRAWN[thing.kind].thick;
  if (line.length < 2) return { points: line, width, inside: () => false, clear: () => 1 };
  const far = quickly(line, width);
  const half = road ? Math.max(0.6, width - 0.4) / 2 : width / 2 + 0.05;
  return { points: thing.closed ? line : withEnds(line, road ? width / 2 : 0.05), width, inside: (x, z) => far(x, z) < width / 2, clear: (x, z) => far(x, z) - half };
}
/** A raised path, with the stairs at its ends. @returns {Way} */
export function raisedWay(map, { id, points, width }) {
  const shape = raisedShape(map, id);
  const { start, end } = raisedInfo(map, id) ?? {};
  const line = points.map((p) => [p.x, p.z]);
  // On, a little past the last step: a fence that stands there would close it.
  const on = (foot, from) => {
    if (!foot) return [];
    const [dx, dz] = [foot.x - from[0], foot.z - from[1]];
    const far = Math.hypot(dx, dz) || 1;
    return [[foot.x + dx / far, foot.z + dz / far]];
  };
  return { points: [...on(start, line[0]), ...line, ...on(end, line.at(-1))], width, inside: (x, z) => shape(x, z) < 0, raised: true };
}

/** Variants open as what they were made from does. */
const familyOf = (kit, id) => (/^hedge/.test(originOf(kit, id)) ? "hedge" : lineFamily(kit, id)?.like);

/** A piece as a part of a wall; a corner belongs to a wall along x and to one along z. */
function partsOf(kit, piece) {
  const family = CORNER_OF[originOf(kit, piece.piece)];
  if (family) {
    if (piece.yaw % 90 || (piece.scale ?? 1) !== 1) return [];
    const half = kit.piece(piece.piece).cells[0] / 2;
    return ["x", "z"].map((axis) => ({ piece, family, axis, corner: true, line: piece[axis === "x" ? "z" : "x"], s: piece[axis] - half, e: piece[axis] + half, deep: half * 2 }));
  }
  const lay = layOf(kit, piece);
  const name = lay && familyOf(kit, piece.piece);
  return OPENINGS[name] ? [{ ...lay, family: name, deep: kit.piece(piece.piece).blocks[0]?.d ?? 1 }] : [];
}

/** Walls without a gap, from one end to the other. @returns {{axis: "x" | "z", family: string, line: number, s: number, e: number, deep: number, parts: object[]}[]} */
function wallsIn(kit, pieces, box) {
  const rows = new Map();
  for (const piece of pieces) {
    if (piece.hidden || piece.x < box.x0 - 8 || piece.x > box.x1 + 8 || piece.z < box.z0 - 8 || piece.z > box.z1 + 8) continue;
    for (const part of partsOf(kit, piece)) {
      const key = `${part.axis} ${part.family} ${Math.round(part.line * 10)} ${piece.y === null || piece.y === undefined ? "" : Math.round(piece.y * 4)}`;
      if (!rows.has(key)) rows.set(key, []);
      rows.get(key).push(part);
    }
  }
  const out = [];
  for (const parts of rows.values()) {
    parts.sort((a, b) => a.s - b.s);
    let wall = null;
    for (const part of parts) {
      if (!wall || part.s > wall.e + 0.1) out.push((wall = { axis: part.axis, family: part.family, line: part.line, s: part.s, e: part.e, deep: part.deep, parts: [] }));
      wall.parts.push(part);
      wall.e = Math.max(wall.e, part.e);
    }
  }
  // A corner by itself is part of the walls it joins.
  return out.filter((w) => w.parts.some((p) => !p.corner));
}

/** Where a path goes through the line of a wall, from well before it to well behind it. @returns {number[]} places along the wall */
function crossings({ points }, { axis, line, deep }) {
  const out = [];
  const far = deep / 2 + BEYOND;
  let side = 0;
  let at = null;
  for (let i = 0; i < points.length; i++) {
    const [along, across] = axis === "x" ? points[i] : [points[i][1], points[i][0]];
    const u = across - line;
    if (i > 0) {
      const [a0, c0] = axis === "x" ? points[i - 1] : [points[i - 1][1], points[i - 1][0]];
      const u0 = c0 - line;
      if (u0 <= 0 !== u <= 0) at = a0 + ((along - a0) * u0) / (u0 - u);
    }
    if (Math.abs(u) < far) continue;
    const now = Math.sign(u);
    if (side && now !== side && at !== null) out.push(at);
    side = now;
    at = null;
  }
  return out;
}

/** The part of a wall a path covers about a crossing, or null if it runs along the wall there. */
function covered(way, wall, s) {
  const at = (v, off) => (wall.axis === "x" ? [v, wall.line + off] : [wall.line + off, v]);
  const offs = [-0.4, 0, 0.4].map((k) => k * wall.deep);
  const on = (v) => offs.some((off) => way.inside(...at(v, off)));
  const most = Math.max(way.width * 2.6, way.width + 4);
  let [a, b] = [s, s];
  while (s - a < most && on(a - STEP)) a -= STEP;
  while (b - s < most && on(b + STEP)) b += STEP;
  if (b - a > most) return null;
  // To the edge itself, or a gate comes to stand beside the middle.
  for (let d = STEP / 2; d > 0.005; d /= 2) {
    if (on(a - d)) a -= d;
    if (on(b + d)) b += d;
  }
  return { a, b };
}

const sameLine = (a, b) => a.axis === b.axis && Math.abs(a.line - b.line) < 0.1;
const placeOf = ({ axis, line }, s) => (axis === "x" ? { x: s, z: line } : { x: line, z: s });

/** A wall's own ground beside a path that's higher. */
const footOf = (map, wall, s) => {
  const { y } = wall.parts.find((p) => p.s <= s && p.e >= s)?.piece ?? wall.parts[0].piece;
  const { x, z } = placeOf(wall, s);
  return y ?? baseHeight(map, x, z);
};

/** How a corner piece is turned so that its short arm points along the wall it ends. */
const armTo = (axis, way) => (axis === "x" ? (way < 0 ? 0 : 90) : way < 0 ? 180 : 0);

/**
 * Takes the place from `a` to `b` out of a wall and lays the rest of its pieces anew.
 * @returns {{gone: object[], made: object[], odd: number, open: number}} `odd`: cells that a post had to fill
 */
function cutOut(kit, wall, a, b, { posts = false } = {}) {
  const { post, filler } = OPENINGS[wall.family];
  const out = { gone: new Set(), made: [], odd: 0, open: 0 };
  const wide = posts && post ? kit.piece(post).cells[0] : 0;
  const { y = null, group } = wall.parts.find((p) => !p.corner).piece;
  const put = (id, s, yaw, more = {}) => out.made.push({ piece: id, ...placeOf(wall, s), yaw, y, scale: 1, ...(group && { group }), ...more });
  // The posts take the last cells beside the gap. Where the wall already ends, or in a corner, there's none.
  const left = { at: a, way: -1 };
  const right = { at: b, way: 1 };
  for (const side of [left, right]) {
    const room = side.way < 0 ? a - wall.s : wall.e - b;
    side.ends = side.at;
    if (!wide || room < 0.1) continue;
    const beyond = side.at + side.way * wide;
    const corner = wall.parts.some((p) => p.corner && p.s < Math.max(side.at, beyond) - 0.1 && p.e > Math.min(side.at, beyond) + 0.1);
    if (corner) continue;
    if (room >= wide - 0.1) put(post, side.at + (side.way * wide) / 2, armTo(wall.axis, side.way));
    side.ends = beyond;
  }
  for (const part of wall.parts) {
    if (part.s >= right.ends - 0.05 || part.e <= left.ends + 0.05) continue;
    out.gone.add(part.piece);
    if (part.corner) continue;
    for (const { ends, way } of [left, right]) {
      let rest = Math.round(way < 0 ? ends - part.s : part.e - ends);
      if (rest <= 0) continue;
      const far = way < 0 ? part.s : part.e;
      let at = far;
      const lay = (id, length, yaw) => {
        put(id, at - (way * length) / 2, yaw, { y: part.piece.y ?? null });
        at -= way * length;
        rest -= length;
      };
      const lengths = lengthsFor(kit, part.piece.piece);
      const odd = lengths.reduce((left, p) => left % p.lay.length, rest);
      const fill = filler ? kit.piece(filler).cells[0] : Infinity;
      const closing = () => {
        if (fill > odd) return void (out.open += odd);
        out.odd += odd;
        lay(filler, fill, armTo(wall.axis, way));
      };
      // Away from the post beside the gap; a fence has only this one.
      if (odd && post) closing();
      for (const p of lengths) while (p.lay.length <= rest) lay(p.id, p.lay.length, part.piece.yaw);
      if (odd && !post) closing();
    }
  }
  return { ...out, gone: [...out.gone] };
}

/** A gate for this place in a wall, if one fits. */
function gateFor(kit, way, wall, { a, b }, pieces) {
  const { gate, most } = OPENINGS[wall.family];
  // A path that slants through a wall takes more of it than it's wide.
  if (!gate || way.width > most || b - a > most + 0.8 || !kit.piece(gate)) return null;
  const form = openingOf(kit, gate);
  const grid = wall.parts.find((p) => !p.corner).s;
  const wanted = (a + b) / 2 - form.long / 2;
  let best = null;
  for (let from = grid + Math.ceil(wanted - SLIDE - grid); from <= wanted + SLIDE; from++) {
    const to = from + form.long;
    // At the end of a fence a gate would lead nowhere: the end goes instead.
    const ends = [from - wall.s, wall.e - to].map((rest) => rest < 0.9 && !/^castle/.test(wall.family));
    if (from < wall.s - 0.05 || to > wall.e + 0.05 || ends[0] || ends[1]) continue;
    if (wall.parts.some((p) => p.corner && p.s < to - 0.1 && p.e > from + 0.1)) continue;
    const taken = cutOut(kit, wall, from, to);
    const middle = from + form.long / 2;
    if (inTheWay({ pieces }, kit, wall.axis, wall.line, form, middle, new Set(wall.parts.map((p) => p.piece)))) continue;
    // In the middle of the path is best, even if that takes a post on each side.
    const cost = Math.abs(from - wanted) * 1.2 + taken.odd * 0.5 + taken.open * 3;
    if (!best || cost < best.cost - 1e-6) best = { cost, middle, ...taken };
  }
  if (!best || best.open) return null;
  const sample = wall.parts.find((p) => !p.corner).piece;
  const along = (kit.piece(sample.piece).lay.along === "x") === (sample.yaw % 180 === 0) ? "x" : "z";
  return { as: "gate", ...best, gate: { piece: gate, ...placeOf(wall, best.middle), yaw: along === "x" ? 0 : 90, y: sample.y ?? null, scale: 1, ...(sample.group && { group: sample.group }) } };
}

/** A gap with a post at each side, as wide as the path. */
function gapFor(kit, wall, { a, b }, { posts = true, soft = 0.3 } = {}) {
  const grid = wall.parts[0].s;
  const from = Math.max(wall.s, grid + Math.floor(a - grid + soft));
  const to = Math.min(wall.e, grid + Math.ceil(b - grid - soft));
  return { as: "gap", middle: (from + to) / 2, ...cutOut(kit, wall, from, Math.max(to, from + 1), { posts }) };
}

/** What a path makes of a wall at a crossing. */
function openAt(map, kit, way, wall, s, place, pieces) {
  if (!way.raised) return gateFor(kit, way, wall, place, pieces) ?? gapFor(kit, wall, place);
  const { x, z } = placeOf(wall, s);
  const foot = footOf(map, wall, s);
  const up = groundHeight(map, x, z) - foot;
  const slope = Math.max(...[-0.8, 0.8].map((d) => Math.abs(groundHeight(map, x + (wall.axis === "z" ? d : 0), z + (wall.axis === "x" ? d : 0)) - up - foot)));
  if (up < 0.1 && slope < 0.1) return gateFor(kit, way, wall, place, pieces) ?? gapFor(kit, wall, place);
  // The path goes through the arch of a castle wall. The gate stands on the wall's own ground, not on the path.
  if (/^castle/.test(wall.family) && up <= ARCH) {
    const found = gateFor(kit, way, wall, place, pieces);
    if (found) return { ...found, gate: { ...found.gate, y: Math.round(foot * 100) / 100 } };
  }
  const gap = gapFor(kit, wall, place, { posts: false, soft: 0.05 });
  // What's left of the wall ends at the path's own walls. A fence goes on over it as a gate.
  if (wall.family !== "fence" || way.width > 3.1 || place.b - place.a > 4 || slope > 0.1) return gap;
  const middle = Math.round((place.a + place.b)) / 2;
  const { group } = wall.parts[0].piece;
  return { ...gap, as: "gate", middle, gate: { piece: "fence_gate", ...placeOf(wall, middle), yaw: wall.axis === "x" ? 0 : 90, y: null, scale: 1, ...(group && { group }) } };
}

export const boxOf = ({ points, width }) => ({
  x0: Math.min(...points.map((p) => p[0])) - width, x1: Math.max(...points.map((p) => p[0])) + width,
  z0: Math.min(...points.map((p) => p[1])) - width, z1: Math.max(...points.map((p) => p[1])) + width,
});

/**
 * What paths make of the walls they go through.
 * @param {object} map @param {object} kit @param {Way[]} ways
 * @param {object[]} [walls] the walls that can open; else those of the map. Pieces of a line that is only being drawn have no id yet
 * @returns {{gone: object[], made: object[], openings: {x: number, z: number, word: string, as: "gate" | "gap"}[], locked: string | null, along: string | null}}
 *   `gone`: pieces that make way; `made`: gates, posts and what's left of the walls; `locked`, `along`: a wall that stays closed, as it's locked or
 *   the path runs along it
 */
export function openingsFor(map, kit, ways, walls = map.pieces) {
  const out = { gone: [], made: [], openings: [], locked: null, along: null };
  let pieces = walls;
  for (const way of ways) {
    if (way.points.length < 2) continue;
    const done = [];
    const box = boxOf(way);
    // Each opening leaves other walls behind, so they're looked at anew after it.
    for (let turn = 0; turn < 40; turn++) {
      const next = nextOpening(map, kit, way, wallsIn(kit, pieces, box), pieces, done, out);
      if (!next) break;
      const { wall, s, found } = next;
      done.push({ axis: wall.axis, line: wall.line, s, reach: found.reach });
      const fresh = [...found.made, ...(found.gate ? [found.gate] : [])];
      const gone = new Set(found.gone);
      pieces = [...pieces.filter((p) => !gone.has(p)), ...fresh];
      out.gone.push(...found.gone.filter((p) => !out.made.includes(p)));
      out.made = [...out.made.filter((p) => !gone.has(p)), ...fresh];
      out.openings.push({ ...placeOf(wall, found.middle), word: OPENINGS[wall.family].word, as: found.as });
    }
  }
  return out;
}

function nextOpening(map, kit, way, walls, pieces, done, out) {
  for (const wall of walls) {
    for (const s of crossings(way, wall)) {
      if (s < wall.s - way.width || s > wall.e + way.width || done.some((d) => sameLine(d, wall) && Math.abs(d.s - s) < d.reach)) continue;
      const word = OPENINGS[wall.family].word;
      const place = covered(way, wall, s);
      if (!place) {
        if (s > wall.s && s < wall.e) out.along = word;
        continue;
      }
      // Past its end, though the path is wide enough to take some of it along.
      if (Math.min(place.b, wall.e) - Math.max(place.a, wall.s) < 0.5) continue;
      // Through a gate that's there already, a little beside its middle.
      const open = pieces.some((p) => {
        if (!isGate(kit, p.piece) || p.yaw % 90 || (p.yaw % 180 === 0) !== (wall.axis === "x") || Math.abs(p[wall.axis === "x" ? "z" : "x"] - wall.line) > 0.6) return false;
        const form = openingOf(kit, p.piece);
        return Math.min(place.b, p[wall.axis] + form.long / 2) - Math.max(place.a, p[wall.axis] - form.long / 2) > (place.b - place.a) * 0.4;
      });
      if (open) continue;
      const found = openAt(map, kit, way, wall, s, place, pieces);
      if (found.gone.some((p) => p.locked)) {
        out.locked = word;
        continue;
      }
      return { wall, s, found: { ...found, reach: (place.b - place.a) / 2 + 0.6 } };
    }
  }
  return null;
}

/** Puts it on the map. @param {ReturnType<typeof openingsFor>} openings @returns {object | null} the `Dirty` */
export function openUp(map, { gone, made }) {
  if (!gone.length && !made.length) return null;
  const dirty = removePieces(map, gone.map((p) => p.id));
  return mergeDirty(dirty, ...made.map((p) => {
    const { piece, dirty: one } = addPiece(map, p);
    if (p.group) piece.group = p.group;
    return one;
  }));
}

/** "A gate goes into the fence", or null. */
export function openingWords({ openings, locked, along }) {
  if (!openings.length) return locked ? `The ${locked} is locked, so it stays closed.` : along ? `The path runs along the ${along}, so that stays closed.` : null;
  const [gates, gaps] = ["gate", "gap"].map((as) => openings.filter((o) => o.as === as));
  const said = [
    gates.length === 1 ? `a gate goes into the ${gates[0].word}` : gates.length ? `${gates.length} gates go in` : null,
    gaps.length === 1 ? `the ${gaps[0].word} opens` : gaps.length ? `${gaps.length} walls open` : null,
  ].filter(Boolean).join(", and ");
  return `${said[0].toUpperCase()}${said.slice(1)}.`;
}

/** The checkbox for it. */
export const openField = (form, editor) =>
  form.field("checkbox", () => editor.options.open, (on) => editor.setOption("open", on), { label: "", text: "Open fences and walls for paths", tip: "Where a path and a fence, hedge or wall cross, a gate or a gap goes in by itself." });

// ---------------------------------------------------------------- paths that are there already

/** Grounds that paths are made of. Grass, straw and tilled soil lie about in patches. */
const PAVED = /^(dirt|cobble|paving|mud|sand|planks)$/;
/** A path is painted at most this wide, and goes on at least so far at both sides of a wall. */
const WIDEST = 8;
const GOES_ON = 3;

/** Paths of the map that lie across a wall that's being drawn. @param {object[]} pieces of the wall @returns {Way[]} */
export function waysAcross(map, kit, pieces) {
  if (!pieces.length) return [];
  const box = { x0: Math.min(...pieces.map((p) => p.x)), x1: Math.max(...pieces.map((p) => p.x)), z0: Math.min(...pieces.map((p) => p.z)), z1: Math.max(...pieces.map((p) => p.z)) };
  const near = ({ points }) => points.some((p, i) => i > 0 && Math.max(p.x, points[i - 1].x) > box.x0 - 6 && Math.min(p.x, points[i - 1].x) < box.x1 + 6 && Math.max(p.z, points[i - 1].z) > box.z0 - 6 && Math.min(p.z, points[i - 1].z) < box.z1 + 6);
  return [...map.raised.filter(near).map((r) => raisedWay(map, r)), ...wallsIn(kit, pieces, box).flatMap((wall) => paintedAcross(map, wall))];
}

function paintedAcross(map, wall) {
  const { x0, z0, w, d } = area(map);
  const at = (s, off) => {
    const { x, z } = placeOf({ axis: wall.axis, line: wall.line + off }, s);
    if (x < x0 || z < z0 || x >= x0 + w || z >= z0 + d || raisedAt(map, x, z)) return null;
    const ground = groundAt(map, x, z);
    return PAVED.test(ground ?? "") ? ground : null;
  };
  /** How far the same ground goes about a place. */
  const reach = (ground, s, off) => {
    let [a, b] = [s, s];
    while (b - a < WIDEST * 2 && at(a - STEP, off) === ground) a -= STEP;
    while (b - a < WIDEST * 2 && at(b + STEP, off) === ground) b += STEP;
    return [a, b];
  };
  /** Follows it away from the wall. @returns {[number, number][] | null} its middles, or null if it ends too soon */
  const follow = (ground, start, way) => {
    const out = [];
    let [a, b] = start;
    // One that's wide has to go on further, else it's a yard.
    const far = Math.max(GOES_ON, (b - a) * 0.8) + wall.deep / 2;
    for (let off = 0.5; off <= far; off += 0.5) {
      let found = null;
      for (let s = a - 0.5; s <= b + 0.5 && !found; s += STEP) if (at(s, off * way) === ground) found = reach(ground, s, off * way);
      if (!found) return null;
      // Into a square: that's as good as going on.
      if (found[1] - found[0] > WIDEST * 1.5) break;
      [a, b] = found;
      out.push([(a + b) / 2, wall.line + off * way]);
    }
    return out;
  };
  const ways = [];
  for (let s = wall.s + STEP / 2; s < wall.e; s += STEP) {
    const ground = at(s, 0);
    if (!ground) continue;
    const [a, b] = reach(ground, s, 0);
    s = b;
    if (b - a < 0.7 || b - a > WIDEST) continue;
    const [before, behind] = [follow(ground, [a, b], -1), follow(ground, [a, b], 1)];
    if (!before || !behind) continue;
    const middle = [(a + b) / 2, wall.line];
    const points = [...before.reverse(), middle, ...behind].map(([along, across]) => (wall.axis === "x" ? [along, across] : [across, along]));
    ways.push({ points, width: b - a + STEP, inside: (x, z) => groundAt(map, x, z) === ground });
  }
  return ways;
}
