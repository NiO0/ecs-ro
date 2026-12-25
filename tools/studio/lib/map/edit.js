/**
 * Changing a map: ground, paint, walkability, plants, pieces and size. (Water is in `water.js`.)
 *
 * Every operation changes the map in place and returns what it touched, a {@link import("./dirty.js").Dirty}
 * (or `null` when nothing changed). For undo, record around them:
 *
 *     const record = beginEdit(map);                     // pointer down
 *     dirty = sculpt(map, { x, z, radius: 3 }, 0.1);     // every move
 *     const step = record.finish();                      // pointer up: {dirty, undo(), redo()} or null
 *     history.push({ label: "raise ground", ...step });  // undo() and redo() return a Dirty too
 *
 * A **brush** is `{x, z, radius, shape: "round" | "square"}` in world units. The cell under its middle always
 * counts, so a radius of 0.5 is one cell.
 */

import { Touched, dirty, mergeDirty } from "./dirty.js";
import { reachOf } from "./drawn.js";
import { CORNERS, COVERS, MAX_COVER, SUB, WALK, area, cellIndex, freshId, groundHeight, round } from "./model.js";
import { chance, wander } from "./noise.js";
import { easeOf, easedClimb } from "./ramps.js";
import { clamp, curve, nearest, smooth } from "./shapes.js";
import { surfaceOf } from "./surface.js";

/** @typedef {import("./dirty.js").Dirty} Dirty */
/** @typedef {{x: number, z: number, radius: number, shape?: "round" | "square"}} Brush */

// ---------------------------------------------------------------- brushes

/** Calls `visit(x, z, index)` for every cell of the painted area a brush covers. */
export function eachCell(map, { x, z, radius, shape = "round" }, visit) {
  const [cx, cz] = [Math.floor(x), Math.floor(z)];
  for (let j = Math.floor(z - radius); j <= Math.floor(z + radius); j++) {
    for (let i = Math.floor(x - radius); i <= Math.floor(x + radius); i++) {
      const [dx, dz] = [i + 0.5 - x, j + 0.5 - z];
      const inside = shape === "square" ? Math.max(Math.abs(dx), Math.abs(dz)) <= radius : dx * dx + dz * dz <= radius * radius;
      if (!inside && (i !== cx || j !== cz)) continue;
      const index = cellIndex(map, i, j);
      if (index >= 0) visit(i, j, index);
    }
  }
}

/** Points along a drag, close enough for a brush to leave no gaps. The first one is left out. */
export function strokePoints([ax, az], [bx, bz], radius) {
  const long = Math.hypot(bx - ax, bz - az);
  const n = Math.max(1, Math.ceil(long / Math.max(0.25, radius / 2)));
  return Array.from({ length: n }, (_, i) => [ax + ((bx - ax) * (i + 1)) / n, az + ((bz - az) * (i + 1)) / n]);
}

// ---------------------------------------------------------------- heights

const LOWEST = -40;
const HIGHEST = 40;
const height = (h) => round(clamp(h, LOWEST, HIGHEST));

/** Sets a cell's four corners. Returns whether that changed anything. */
export function setCorners(map, index, nw, ne, sw, se) {
  const h = map.heights;
  const i = index * 4;
  const [a, b, c, d] = [Math.fround(height(nw)), Math.fround(height(ne)), Math.fround(height(sw)), Math.fround(height(se))];
  if (h[i] === a && h[i + 1] === b && h[i + 2] === c && h[i + 3] === d) return false;
  h[i] = a;
  h[i + 1] = b;
  h[i + 2] = c;
  h[i + 3] = d;
  return true;
}

/** Raises (or lowers) whole cells: a block of ground comes up, with cliffs around it. */
export function raiseCells(map, brush, amount) {
  const touched = new Touched();
  eachCell(map, brush, (x, z, i) => {
    const h = map.heights.subarray(i * 4, i * 4 + 4);
    if (setCorners(map, i, h[0] + amount, h[1] + amount, h[2] + amount, h[3] + amount)) touched.cell(x, z);
  });
  return touched.dirty("heights");
}

/** Makes cells flat at a height, with hard edges: for terraces, drawn with one height per stroke. */
export function setCells(map, brush, level) {
  const touched = new Touched();
  eachCell(map, brush, (x, z, i) => {
    if (setCorners(map, i, level, level, level, level)) touched.cell(x, z);
  });
  return touched.dirty("heights");
}

/** Makes every cell whose middle is inside a shape flat at a height. @param {import("./shapes.js").Shape} shape */
export function setWhere(map, shape, level) {
  const a = area(map);
  const touched = new Touched();
  for (let z = a.z0; z < a.z1; z++) {
    for (let x = a.x0; x < a.x1; x++) {
      if (shape(x + 0.5, z + 0.5) < 0 && setCorners(map, cellIndex(map, x, z), level, level, level, level)) touched.cell(x, z);
    }
  }
  return touched.dirty("heights");
}

/**
 * Moves the points where cells meet: `change(x, z, h)` gives the new height for a corner at (x, z) that is `h`
 * high. All corners that were together stay together, and cliffs stay cliffs.
 */
export function movePoints(map, x0, z0, x1, z1, change) {
  const touched = new Touched();
  for (let z = Math.floor(z0) - 1; z <= Math.ceil(z1); z++) {
    for (let x = Math.floor(x0) - 1; x <= Math.ceil(x1); x++) {
      const index = cellIndex(map, x, z);
      if (index < 0) continue;
      const h = map.heights.subarray(index * 4, index * 4 + 4);
      const next = CORNERS.map(([i, j], k) => change(x + i, z + j, h[k]));
      if (setCorners(map, index, ...next)) touched.cell(x, z);
    }
  }
  return touched.dirty("heights");
}

/** How strongly a brush works at a point, 1 in the middle to 0 at its edge. */
const falloff = ({ x, z, radius, shape }, px, pz) =>
  smooth(1 - (shape === "square" ? Math.max(Math.abs(px - x), Math.abs(pz - z)) : Math.hypot(px - x, pz - z)) / radius);

const boxOf = ({ x, z, radius }) => [x - radius, z - radius, x + radius, z + radius];

/** Pushes the ground up (or down) softly: hills and hollows. */
export function sculpt(map, brush, amount) {
  const soft = { ...brush, radius: Math.max(brush.radius, 1) };
  return movePoints(map, ...boxOf(soft), (x, z, h) => h + amount * falloff(soft, x, z));
}

/** Moves the ground towards a height, softly at the brush's edge. */
export function flatten(map, brush, level, strength = 0.5) {
  const soft = { ...brush, radius: Math.max(brush.radius, 1) };
  return movePoints(map, ...boxOf(soft), (x, z, h) => {
    const f = Math.min(1, falloff(soft, x, z) * 2) * strength;
    const next = h + (level - h) * f;
    return f > 0 && Math.abs(level - next) < 0.02 ? level : next;
  });
}

/** Roughens the ground with bumps up to `amount`. The same seed gives the same bumps. */
export function roughen(map, brush, amount, seed = map.seed) {
  const noise = wander(seed + 41);
  return movePoints(map, ...boxOf(brush), (x, z, h) => h + amount * falloff(brush, x, z) * noise(x * 2.3, z * 2.3));
}

/** How close two corners must be to count as joined. */
const JOINED = 0.02;

/**
 * Smooths the ground. Cliffs stay sharp unless `weld` is on: then they too melt into slopes.
 * @param {{weld?: boolean}} [options]
 */
export function smoothGround(map, brush, strength = 0.5, { weld = false } = {}) {
  const before = map.heights.slice();
  const at = (x, z, k) => {
    const i = cellIndex(map, x, z);
    return i < 0 ? null : before[i * 4 + k];
  };
  const soft = { ...brush, radius: Math.max(brush.radius, 1) };
  return movePoints(map, ...boxOf(soft), (x, z, h) => {
    const f = Math.min(1, falloff(soft, x, z) * 2) * strength;
    if (f <= 0) return h;
    // The four cells that meet here: those joined to this corner say what is next to it.
    let sum = 0;
    let n = 0;
    let own = 0;
    let owners = 0;
    for (let k = 0; k < 4; k++) {
      const [i, j] = CORNERS[k];
      const mine = at(x - i, z - j, k);
      if (mine === null || (!weld && Math.abs(mine - h) > JOINED)) continue;
      own += mine;
      owners++;
      sum += at(x - i, z - j, k ^ 1) + at(x - i, z - j, k ^ 2);
      n += 2;
    }
    const base = weld && owners ? own / owners : h;
    return n ? base + (sum / n - base) * f : h;
  });
}

/**
 * A straight slope from one point to another, `width` wide, for walking up a cliff. Its ends take the
 * ground's own heights unless `fromHeight` and `toHeight` say otherwise. Cells whose middle is inside
 * are changed; what's beside them stays, so the sides become walls.
 * @param {{from: [number, number], to: [number, number], width?: number, fromHeight?: number, toHeight?: number}} options
 */
export function ramp(map, { from, to, width = 3, fromHeight, toHeight }) {
  const long = Math.hypot(to[0] - from[0], to[1] - from[1]);
  if (long < 0.5) return null;
  const [ux, uz] = [(to[0] - from[0]) / long, (to[1] - from[1]) / long];
  const low = fromHeight ?? groundHeight(map, from[0] - ux * 0.25, from[1] - uz * 0.25);
  const high = toHeight ?? groundHeight(map, to[0] + ux * 0.25, to[1] + uz * 0.25);
  const along = (x, z) => (x - from[0]) * ux + (z - from[1]) * uz;
  // Its foot and top ease in and out, as far as its middle stays easy to walk.
  const ease = clamp(1 - Math.abs(high - low) / long / map.max_step, 0, easeOf(long));
  const level = (x, z) => low + (high - low) * easedClimb(along(x, z) / long, ease);
  const touched = new Touched();
  const reach = long / 2 + width;
  eachCell(map, { x: (from[0] + to[0]) / 2, z: (from[1] + to[1]) / 2, radius: reach, shape: "square" }, (x, z, i) => {
    const [mx, mz] = [x + 0.5, z + 0.5];
    const t = along(mx, mz);
    if (t < 0 || t > long || Math.abs((mx - from[0]) * -uz + (mz - from[1]) * ux) > width / 2) return;
    if (setCorners(map, i, level(x, z), level(x + 1, z), level(x, z + 1), level(x + 1, z + 1))) touched.cell(x, z);
  });
  return touched.dirty("heights");
}

/** How much a ramp climbs per cell, to compare with the map's `max_step` and `max_slope`. */
export const steepness = (map, { from, to }) =>
  Math.abs(groundHeight(map, ...to) - groundHeight(map, ...from)) / Math.max(1e-6, Math.hypot(to[0] - from[0], to[1] - from[1]));

// ---------------------------------------------------------------- paint and rock

/** The number of a ground (or cliff) in the map's own list, which grows when it's new. */
function numberOf(list, id) {
  const at = list.indexOf(id);
  return at >= 0 ? at : list.push(id) - 1;
}

/** Paints where `inside(x, z)` says so, sampling every quarter of a cell between the corners given. */
export function paintWhere(map, ground, inside, box = area(map)) {
  const a = area(map);
  const width = a.w * SUB;
  const value = numberOf(map.grounds, ground);
  const touched = new Touched();
  const [i0, i1] = [Math.max(0, Math.floor((box.x0 - a.x0) * SUB)), Math.min(width, Math.ceil((box.x1 - a.x0) * SUB))];
  const [j0, j1] = [Math.max(0, Math.floor((box.z0 - a.z0) * SUB)), Math.min(a.d * SUB, Math.ceil((box.z1 - a.z0) * SUB))];
  for (let j = j0; j < j1; j++) {
    for (let i = i0; i < i1; i++) {
      const at = j * width + i;
      if (map.paint[at] === value || !inside(a.x0 + (i + 0.5) / SUB, a.z0 + (j + 0.5) / SUB)) continue;
      map.paint[at] = value;
      touched.cell(a.x0 + (i >> 2), a.z0 + (j >> 2));
    }
  }
  return touched.dirty("paint");
}

/** Paints with a brush. Its size can go down to an eighth: one quarter-cell. */
export function paintGround(map, { x, z, radius, shape = "round" }, ground) {
  // The quarter under the brush's middle always counts.
  const [qx, qz] = [(Math.floor(x * SUB) + 0.5) / SUB, (Math.floor(z * SUB) + 0.5) / SUB];
  const inside = shape === "square"
    ? (px, pz) => Math.max(Math.abs(px - x), Math.abs(pz - z)) <= radius
    : (px, pz) => (px - x) ** 2 + (pz - z) ** 2 <= radius * radius;
  return paintWhere(map, ground, (px, pz) => inside(px, pz) || (px === qx && pz === qz), { x0: x - radius, z0: z - radius, x1: x + radius, z1: z + radius });
}

/** Paints a road along a smooth curve through points. */
export function paintPath(map, points, width, ground) {
  const line = curve(points);
  const r = width / 2;
  const box = {
    x0: Math.min(...line.map((p) => p[0])) - r, x1: Math.max(...line.map((p) => p[0])) + r,
    z0: Math.min(...line.map((p) => p[1])) - r, z1: Math.max(...line.map((p) => p[1])) + r,
  };
  return paintWhere(map, ground, line.length < 2 ? (x, z) => Math.hypot(x - line[0][0], z - line[0][1]) < r : (x, z) => nearest(line, x, z).distance < r, box);
}

/** Repaints everything of one ground that is connected to a point, as a paint bucket does. */
export function fillGround(map, x, z, ground) {
  const a = area(map);
  const width = a.w * SUB;
  const rows = a.d * SUB;
  const [i, j] = [Math.floor((x - a.x0) * SUB), Math.floor((z - a.z0) * SUB)];
  if (i < 0 || j < 0 || i >= width || j >= rows) return null;
  const old = map.paint[j * width + i];
  const value = numberOf(map.grounds, ground);
  if (old === value) return null;
  const touched = new Touched();
  const todo = [j * width + i];
  map.paint[todo[0]] = value;
  while (todo.length) {
    const at = todo.pop();
    const [px, pz] = [at % width, Math.floor(at / width)];
    touched.cell(a.x0 + (px >> 2), a.z0 + (pz >> 2));
    for (const [next, ok] of [[at - 1, px > 0], [at + 1, px < width - 1], [at - width, pz > 0], [at + width, pz < rows - 1]]) {
      if (ok && map.paint[next] === old) {
        map.paint[next] = value;
        todo.push(next);
      }
    }
  }
  return touched.dirty("paint");
}

/**
 * Chooses the rock for the cliffs that drop from these cells. The built ones (`BUILT` in `raised.js`) become walls with coping.
 * @param {string} cliff a cliff of the kit's catalog
 * @param {{rail?: "none" | "kerb" | "parapet" | "battlements"}} [options] what stands on the edge of a built one
 */
export function paintRock(map, brush, cliff, { rail = "none" } = {}) {
  const value = numberOf(map.cliffs, rail === "none" ? cliff : `${cliff}:${rail}`);
  const touched = new Touched();
  eachCell(map, brush, (x, z, i) => {
    if (map.rock[i] === value) return;
    map.rock[i] = value;
    touched.cell(x, z);
  });
  return touched.dirty("rock");
}

// ---------------------------------------------------------------- walking

/** Blocks cells, opens them (whatever stands there), or lets the map decide again. @param {"auto" | "blocked" | "open"} how */
export function setWalk(map, brush, how) {
  const touched = new Touched();
  eachCell(map, brush, (x, z, i) => {
    if (map.walk[i] === WALK[how]) return;
    map.walk[i] = WALK[how];
    touched.cell(x, z);
  });
  return touched.dirty("walk");
}

// ---------------------------------------------------------------- plants

/**
 * Sets how thick plants grow under a brush: 0 (none) to 9.
 * @param {"short" | "tall" | "flowers"} kind
 */
export function paintCover(map, brush, kind, amount) {
  const value = clamp(Math.round(amount), 0, MAX_COVER);
  const touched = new Touched();
  eachCell(map, brush, (x, z, i) => {
    if (map.cover[kind][i] === value) return;
    map.cover[kind][i] = value;
    touched.cell(x, z);
  });
  return touched.dirty("cover");
}

/** What {@link growCover} plants when nothing else is said: a meadow. */
export const MEADOW = { short: 0.55, tall: 0.35, flowers: 0.22 };

/**
 * Grows grass and flowers in natural patches inside a shape (or everywhere). The numbers say how much of
 * the ground each covers, 0..1. (They only show where the ground is painted with grass, so roads and
 * water stay clear by themselves.)
 * @param {{short?: number, tall?: number, flowers?: number}} [amounts]
 * @param {{shape?: import("./shapes.js").Shape, seed?: number}} [options]
 */
export function growCover(map, amounts = MEADOW, { shape, seed = map.seed } = {}) {
  const noise = wander(seed);
  const patch = (x, z, cover, shift) => clamp((0.5 + 0.55 * noise(x * 1.6 + 40 + shift, z * 1.6 + shift) - (1 - cover)) * 4, 0, 1);
  const a = area(map);
  const touched = new Touched();
  for (let z = a.z0; z < a.z1; z++) {
    for (let x = a.x0; x < a.x1; x++) {
      if (shape && shape(x + 0.5, z + 0.5) >= 0) continue;
      const i = cellIndex(map, x, z);
      COVERS.forEach((kind, n) => {
        const share = amounts[kind];
        if (share === undefined) return;
        // Where a patch is, tufts stand close; between patches a few still do.
        const few = kind === "short" ? 1.8 : kind === "tall" ? 0.4 : 0.15;
        const many = kind === "short" ? 3.2 : kind === "tall" ? 5 : 1.8;
        const want = share <= 0 ? 0 : few * Math.min(1, share * 2) + many * patch(x + 0.5, z + 0.5, share, n * 90);
        const value = clamp(Math.floor(want) + (chance(x, z, seed + n) < want % 1 ? 1 : 0), 0, MAX_COVER);
        if (map.cover[kind][i] !== value) {
          map.cover[kind][i] = value;
          touched.cell(x, z);
        }
      });
    }
  }
  return touched.dirty("cover");
}

// ---------------------------------------------------------------- pieces

/** Around a piece: the cells its shade, blocks and plants-free ground can touch. */
export function pieceRegion(map, piece, reach = 8) {
  const a = area(map);
  return dirty(
    clamp(Math.floor(piece.x - reach), a.x0, a.x1), clamp(Math.floor(piece.z - reach), a.z0, a.z1),
    clamp(Math.ceil(piece.x + reach), a.x0, a.x1), clamp(Math.ceil(piece.z + reach), a.z0, a.z1), "pieces",
  );
}

/**
 * Adds a piece of the kit.
 * @param {{piece: string, x: number, z: number, y?: number | null, yaw?: number, scale?: number}} fields
 * @returns {{piece: import("./model.js").Piece, dirty: Dirty}}
 */
export function addPiece(map, { piece, x, z, y = null, yaw = 0, scale = 1 }) {
  const added = { id: freshId(map.pieces, "p"), piece, x: tidy(x), z: tidy(z), y, yaw: turned(yaw), scale };
  map.pieces.push(added);
  return { piece: added, dirty: pieceRegion(map, added) };
}

const tidy = (v) => Math.round(v * 1000) / 1000;
const turned = (yaw) => tidy(((yaw % 360) + 360) % 360);

/** Moves, turns, scales or swaps a piece: any of its fields. @returns {Dirty | null} */
export function updatePiece(map, id, fields) {
  const piece = map.pieces.find((p) => p.id === id);
  if (!piece) return null;
  const before = pieceRegion(map, piece);
  const next = { ...piece, ...fields, id };
  Object.assign(piece, next, { x: tidy(next.x), z: tidy(next.z), yaw: turned(next.yaw) });
  return mergeDirty(before, pieceRegion(map, piece));
}

/** @param {string | string[]} ids @returns {Dirty | null} */
export function removePieces(map, ids) {
  const gone = new Set([ids].flat());
  const parts = map.pieces.filter((p) => gone.has(p.id)).map((p) => pieceRegion(map, p));
  map.pieces = map.pieces.filter((p) => !gone.has(p.id));
  return mergeDirty(...parts);
}

/** Copies pieces, moved by (dx, dz). @returns {{pieces: import("./model.js").Piece[], dirty: Dirty | null}} */
export function copyPieces(map, ids, dx = 1, dz = 1) {
  const wanted = new Set([ids].flat());
  const made = map.pieces.filter((p) => wanted.has(p.id)).map((p) => addPiece(map, { ...p, x: p.x + dx, z: p.z + dz }));
  return { pieces: made.map((m) => m.piece), dirty: mergeDirty(...made.map((m) => m.dirty)) };
}

// ---------------------------------------------------------------- the map as a whole

const LAYERS = [
  { get: (m) => m.heights, set: (m, v) => (m.heights = v), per: 4, sub: 1, flag: "heights" },
  { get: (m) => m.paint, set: (m, v) => (m.paint = v), per: 1, sub: SUB, flag: "paint" },
  { get: (m) => m.rock, set: (m, v) => (m.rock = v), per: 1, sub: 1, flag: "rock" },
  { get: (m) => m.walk, set: (m, v) => (m.walk = v), per: 1, sub: 1, flag: "walk" },
  { get: (m) => m.wet, set: (m, v) => (m.wet = v), per: 1, sub: 1, flag: "water" },
  ...COVERS.map((k) => ({ get: (m) => m.cover[k], set: (m, v) => (m.cover[k] = v), per: 1, sub: 1, flag: "cover" })),
];

/**
 * Changes the grid (and the border around it). What was there stays where it is in the world; new cells carry
 * on from the nearest old ones, so a cliff or a road at the edge goes on, but blocked cells, plants
 * and water don't. Things outside the new size stay in the map's lists, in case it grows again.
 * @param {{min?: [number, number], size?: [number, number], border?: number}} options
 * @returns {Dirty}
 */
export function resizeMap(map, { min = map.grid.min, size = map.grid.size, border = map.border }) {
  const old = area(map);
  const layers = LAYERS.map((layer) => ({ ...layer, values: layer.get(map) }));
  map.grid = { min: [...min], size: [...size] };
  map.border = border;
  const now = area(map);
  for (const { values, set, per, sub, flag } of layers) {
    const out = new values.constructor(now.w * now.d * sub * sub * per);
    const extend = flag === "heights" || flag === "paint" || flag === "rock";
    for (let j = 0; j < now.d * sub; j++) {
      const oj = j + (now.z0 - old.z0) * sub;
      const cj = clamp(oj, 0, old.d * sub - 1);
      if (!extend && cj !== oj) continue;
      for (let i = 0; i < now.w * sub; i++) {
        const oi = i + (now.x0 - old.x0) * sub;
        const ci = clamp(oi, 0, old.w * sub - 1);
        if (!extend && ci !== oi) continue;
        const from = (cj * old.w * sub + ci) * per;
        const to = (j * now.w * sub + i) * per;
        for (let k = 0; k < per; k++) out[to + k] = values[from + k];
        // A slope at the edge doesn't go on up for ever: new cells there are flat at its rim.
        if (flag === "heights" && (ci !== oi || cj !== oj)) {
          const at = (x, z) => values[from + z * 2 + x];
          for (let k = 0; k < 4; k++) out[to + k] = at(ci === oi ? CORNERS[k][0] : oi < 0 ? 0 : 1, cj === oj ? CORNERS[k][1] : oj < 0 ? 0 : 1);
        }
      }
    }
    set(map, out);
  }
  return everything(map);
}

/** A Dirty for the whole map, as when it was just opened. @returns {Dirty} */
export function everything(map) {
  const a = area(map);
  return dirty(a.x0, a.z0, a.x1, a.z1, "heights", "paint", "rock", "walk", "cover", "water", "pieces", "settings");
}

/** Changes the map's settings (`edge`, `seed`, `max_step`, `name`...). @returns {Dirty | null} */
export function setSettings(map, fields) {
  if (Object.entries(fields).every(([k, v]) => JSON.stringify(map[k]) === JSON.stringify(v))) return null;
  Object.assign(map, structuredClone(fields));
  return everything(map);
}

// ---------------------------------------------------------------- undo

/** What can change without everything having to be shown anew. */
const SMALL = new Set([
  "pieces", "water", "falls", "spawners", "warps", "lamps", "npcs", "interiors", "player_spawn", "grounds", "cliffs", "name", "notes", "music", "indoor_music", "max_step",
  "raised", "ramps", "drawn", "roads",
]);
const layerNames = new Set(["heights", "paint", "rock", "walk", "wet", "cover"]);
const plainText = (map) => new Map(Object.entries(map).filter(([k]) => !layerNames.has(k)).map(([k, v]) => [k, JSON.stringify(v)]));

/** The rows and columns in which two versions of a layer differ, and both versions of that part. */
function difference(before, after, width, per) {
  const row = width * per;
  let [x0, x1, z0, z1] = [width, -1, Infinity, -1];
  for (let i = 0; i < after.length; i++) {
    if (before[i] === after[i]) continue;
    const z = Math.floor(i / row);
    const x = Math.floor((i % row) / per);
    if (z < z0) z0 = z;
    z1 = z;
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
  }
  if (z1 < 0) return null;
  const part = (from) => {
    const out = new from.constructor((z1 - z0 + 1) * (x1 - x0 + 1) * per);
    for (let z = z0, at = 0; z <= z1; z++, at += (x1 - x0 + 1) * per) out.set(from.subarray(z * row + x0 * per, z * row + (x1 + 1) * per), at);
    return out;
  };
  return { x0, x1, z0, z1, before: part(before), after: part(after) };
}

/**
 * Remembers the map so that what follows can be undone as one step, however many operations it is.
 * @returns {{finish: () => null | {dirty: Dirty, undo: () => Dirty, redo: () => Dirty}, cancel: () => Dirty | null}}
 */
export function beginEdit(map) {
  const old = area(map);
  const layers = LAYERS.map((layer) => layer.get(map).slice());
  const plain = plainText(map);
  const covered = surfaceOf(map).boxes;
  const finish = () => {
    const now = area(map);
    const plainNow = plainText(map);
    const texts = [...new Set([...plain.keys(), ...plainNow.keys()])].filter((k) => plain.get(k) !== plainNow.get(k));
    const resized = old.w !== now.w || old.d !== now.d || old.x0 !== now.x0 || old.z0 !== now.z0;
    const patches = [];
    LAYERS.forEach((layer, n) => {
      const after = layer.get(map);
      if (resized) patches.push({ layer, whole: true, before: layers[n], after: after.slice() });
      else {
        const patch = difference(layers[n], after, now.w * layer.sub, layer.per);
        if (patch) patches.push({ layer, ...patch });
      }
    });
    if (!patches.length && !texts.length) return null;
    // The ground that paths and ramps covered before, and do now.
    const laid = [];
    for (const list of ["raised", "ramps"]) {
      if (!texts.includes(list)) continue;
      const [a, b] = [plain, plainNow].map((t) => new Map(JSON.parse(t.get(list) ?? "[]").map((r) => [r.id, JSON.stringify(r)])));
      for (const id of new Set([...a.keys(), ...b.keys()])) {
        if (a.get(id) === b.get(id)) continue;
        for (const box of [covered.get(id), surfaceOf(map).boxes.get(id)]) if (box && box.x1 > box.x0) laid.push(box);
      }
    }

    const apply = (which, words) => {
      for (const { layer, whole, x0, x1, z0, z1, [which]: values } of patches) {
        if (whole) {
          layer.set(map, values.slice());
          continue;
        }
        const target = layer.get(map);
        const row = now.w * layer.sub * layer.per;
        const wide = (x1 - x0 + 1) * layer.per;
        for (let z = z0; z <= z1; z++) target.set(values.subarray((z - z0) * wide, (z - z0 + 1) * wide), z * row + x0 * layer.per);
      }
      for (const key of texts) {
        if (words.has(key)) map[key] = JSON.parse(words.get(key));
        else delete map[key];
      }
      return changed();
    };
    const changed = () => {
      if (resized || texts.some((k) => !SMALL.has(k))) return everything(map);
      const parts = patches.map(({ layer, x0, x1, z0, z1 }) =>
        dirty(now.x0 + Math.floor(x0 / layer.sub), now.z0 + Math.floor(z0 / layer.sub), now.x0 + Math.floor(x1 / layer.sub) + 1, now.z0 + Math.floor(z1 / layer.sub) + 1, layer.flag));
      for (const { x0, z0, x1, z1 } of laid) parts.push(dirty(x0, z0, x1, z1, "raised"));
      if (texts.includes("raised") || texts.includes("ramps")) parts.push(dirty(now.x0, now.z0, now.x0, now.z0, "raised"));
      for (const list of ["drawn", "roads"]) {
        if (!texts.includes(list)) continue;
        const [a, b] = [plain, plainNow].map((t) => new Map(JSON.parse(t.get(list) ?? "[]").map((r) => [r.id, r])));
        for (const id of new Set([...a.keys(), ...b.keys()])) {
          if (JSON.stringify(a.get(id)) !== JSON.stringify(b.get(id))) parts.push(reachOf(list, a.get(id)), reachOf(list, b.get(id)));
        }
      }
      if (texts.includes("water") || texts.includes("falls")) parts.push(dirty(now.x0, now.z0, now.x1, now.z1, "water"));
      if (texts.includes("pieces")) {
        const [a, b] = [plain, plainNow].map((t) => new Map(JSON.parse(t.get("pieces")).map((p) => [p.id, p])));
        for (const id of new Set([...a.keys(), ...b.keys()])) {
          if (JSON.stringify(a.get(id)) === JSON.stringify(b.get(id))) continue;
          for (const p of [a.get(id), b.get(id)]) if (p) parts.push(pieceRegion(map, p));
        }
      }
      return mergeDirty(...parts) ?? dirty(now.x0, now.z0, now.x0, now.z0);
    };
    return { dirty: changed(), undo: () => apply("before", plain), redo: () => apply("after", plainNow) };
  };
  return { finish, cancel: () => finish()?.undo() ?? null };
}
