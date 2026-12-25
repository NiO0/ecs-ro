/**
 * Blocking out a map: whole pieces of ground that stand a step higher or lower, before any details.
 *
 *     blockOut(map, boxCells(map, [2, 3], [9, 8]), 1.5, 1);     // a box of ground stands 1.5 high, with cliffs around it
 *     const block = blockAt(map, x, z);                         // the flat ground there, and what stands on it
 *     liftCells(map, block.cells, 1.5);                         // all of that a step higher
 *
 * Like every operation of `edit.js` these change the map in place and return a {@link import("./dirty.js").Dirty}. Cells are
 * given as their places in the map's layers (see `cellIndex`).
 *
 * What has a height of its own moves along where the ground below it does: things on a roof, lamps, ponds, and the points
 * of raised paths that are level with a block that is lifted. Everything else stands on the ground anyway.
 */

import { mergeDirty, Touched } from "./dirty.js";
import { eachCell, setCorners, updatePiece } from "./edit.js";
import { area, baseHeight, cellIndex, round } from "./model.js";
import { raisedInfo, updateRaised } from "./raised.js";
import { updateRamp } from "./ramps.js";
import { updateFall, updateWater } from "./water.js";

/** Heights this close are the same. */
const SAME = 0.02;
/** Ground can't go further up or down than this. */
const FURTHEST = 40;
/** A path or ramp this close to the ground beside it is level with it. */
const LEVEL = 0.3;
/** A block this much of the map isn't one: lifting nearly everything changes nothing. */
const NEARLY_ALL = 0.75;

/** How high a cell is if it is flat, else `NaN`. */
const flatHeight = (h, i) => {
  const y = h[i * 4];
  return Math.abs(h[i * 4 + 1] - y) < SAME && Math.abs(h[i * 4 + 2] - y) < SAME && Math.abs(h[i * 4 + 3] - y) < SAME ? y : NaN;
};

// ---------------------------------------------------------------- which cells

/** The cells of a box, from one cell to another, both included, as far as they are on the map. @returns {number[]} */
export function boxCells(map, [ax, az], [bx, bz]) {
  const a = area(map);
  const out = [];
  for (let z = Math.max(a.z0, Math.min(az, bz)); z <= Math.min(a.z1 - 1, Math.max(az, bz)); z++) {
    for (let x = Math.max(a.x0, Math.min(ax, bx)); x <= Math.min(a.x1 - 1, Math.max(ax, bx)); x++) out.push(cellIndex(map, x, z));
  }
  return out;
}

/** The cells a brush covers. @returns {number[]} */
export function brushCells(map, brush) {
  const out = [];
  eachCell(map, brush, (x, z, i) => out.push(i));
  return out;
}

/** Whether every dry cell of a hollow lies right beside water: then it is a pond with its shore, not a valley. */
function isPond(map, cells, w) {
  const REACH = 3;
  if (!cells.some((i) => map.wet[i])) return false;
  const own = new Set(cells);
  return cells.every((i) => {
    if (map.wet[i]) return true;
    for (let dz = -REACH; dz <= REACH; dz++) for (let dx = -REACH; dx <= REACH; dx++) if (own.has(i + dz * w + dx) && map.wet[i + dz * w + dx]) return true;
    return false;
  });
}

/**
 * The block of ground at a place: all cells of the same height that lie side by side there, and what stands on it: blocks that rise mostly
 * from it, ponds in it, soft hills and dips. A courtyard below it stays out.
 * @returns {null | {y: number, cells: number[], flat: number, whole: boolean}} `flat`: how many of them, the first ones, are the ground itself.
 *   `whole`: it is nearly all of the map. `null`: no flat ground, or beyond the map
 */
export function blockAt(map, x, z) {
  const start = cellIndex(map, Math.floor(x), Math.floor(z));
  if (start < 0) return null;
  const { w, d } = area(map);
  const h = map.heights;
  const y = flatHeight(h, start);
  if (Number.isNaN(y)) return null;
  const beside = (i, visit) => {
    const [cx, cz] = [i % w, Math.floor(i / w)];
    visit(cx > 0 ? i - 1 : -1, 0, 2);
    visit(cx < w - 1 ? i + 1 : -1, 1, 3);
    visit(cz > 0 ? i - w : -1, 0, 1);
    visit(cz < d - 1 ? i + w : -1, 2, 3);
  };
  const BLOCK = 1;
  const seen = new Uint8Array(w * d);
  /** Every cell connected to one for which `belongs`. */
  const spread = (from, belongs, mark) => {
    const cells = [from];
    seen[from] = mark;
    for (let k = 0; k < cells.length; k++) {
      beside(cells[k], (j) => {
        if (j < 0 || seen[j] || !belongs(j)) return;
        seen[j] = mark;
        cells.push(j);
      });
    }
    return cells;
  };
  const cells = spread(start, (i) => Math.abs(flatHeight(h, i) - y) < SAME, BLOCK);
  const flat = cells.length;

  const low = (i) => Math.min(h[i * 4], h[i * 4 + 1], h[i * 4 + 2], h[i * 4 + 3]) < y - SAME;
  const level = (i) => Math.abs(flatHeight(h, i) - y) < SAME;
  const goes = (part, lower) => {
    let [mine, all, cliff, rim] = [0, 0, false, false];
    const own = new Set(part);
    for (const i of part) {
      beside(i, (j, a, b) => {
        if (j < 0) rim = true;
        else if (!own.has(j)) {
          all++;
          if (seen[j] !== BLOCK) return;
          mine++;
          if (Math.min(h[i * 4 + a], h[i * 4 + b]) < y - 0.05) cliff = true;
        }
      });
    }
    // What is higher stands on the block if most of its foot does.
    if (!lower) return mine >= all / 2;
    return !rim && mine === all && (!cliff || isPond(map, part, w));
  };
  for (let k = 0; k < flat; k++) {
    beside(cells[k], (j) => {
      if (j < 0 || seen[j]) return;
      const lower = low(j);
      const part = spread(j, (i) => !level(i) && low(i) === lower, 2);
      if (!goes(part, lower)) return;
      for (const i of part) {
        seen[i] = 3;
        cells.push(i);
      }
    });
  }
  return { y: round(y), cells, flat, whole: cells.length >= w * d * NEARLY_ALL };
}

// ---------------------------------------------------------------- moving them

/** Lamps and the like change without anything to draw anew but the light, which follows the ground. */
function shiftLamps(map, shift) {
  map.lamps = map.lamps.map((lamp) => {
    const [x, y, z] = lamp.position;
    const by = shift(x, z);
    return by ? { ...lamp, position: [x, round(y + by), z] } : lamp;
  });
}

/** Pieces that stand at a height of their own, on a table or a roof. */
const shiftPieces = (map, shift, stays = () => false) =>
  mergeDirty(...map.pieces.filter((p) => p.y !== null && p.y !== undefined && !stays(p)).map((p) => {
    const by = shift(p.x, p.z);
    return by ? updatePiece(map, p.id, { y: round(p.y + by) }) : null;
  }));

/**
 * Lifts cells (or lowers them) by the same amount, with everything on them; their shape stays.
 * @param {number[]} cells @param {number} amount
 * @returns {import("./dirty.js").Dirty | null} `null` too if the ground can't go that far
 */
export function liftCells(map, cells, amount) {
  const h = map.heights;
  if (!amount || !cells.length) return null;
  for (const i of cells) for (let k = i * 4; k < i * 4 + 4; k++) if (Math.abs(h[k] + amount) > FURTHEST) return null;
  const a = area(map);
  const inside = new Uint8Array(a.w * a.d);
  for (const i of cells) inside[i] = 1;
  const on = (x, z) => inside[cellIndex(map, Math.floor(x), Math.floor(z))] === 1;
  const shift = (x, z) => (on(x, z) ? amount : 0);
  const levelAt = (x, z, y) => on(x, z) && Math.abs(y - baseHeight(map, x, z)) < LEVEL;

  // Looked at before the ground moves, done after.
  const after = [];
  for (const { id, points, start, end } of map.raised) {
    const all = points.every((p) => on(p.x, p.z));
    const info = raisedInfo(map, id);
    const joined = (which, side) => side.kind === "join" && info?.[which] && levelAt(info[which].x, info[which].z, info[which].y);
    const [head, tail] = [joined("start", start), joined("end", end)];
    const next = points.map((p, i) => (all || levelAt(p.x, p.z, p.y) || (head && i === 0) || (tail && i === points.length - 1) ? { ...p, y: round(p.y + amount) } : p));
    if (next.some((p, i) => p !== points[i])) after.push(() => updateRaised(map, id, { points: next }));
  }
  for (const { id, from, to, low, high } of map.ramps) {
    const fields = {};
    if (low !== null && levelAt(...from, low)) fields.low = round(low + amount);
    if (high !== null && levelAt(...to, high)) fields.high = round(high + amount);
    if (Object.keys(fields).length) after.push(() => updateRamp(map, id, fields));
  }
  for (const { id, x, z, top, bottom } of map.falls) {
    if (on(x, z) && (top !== null || bottom !== null)) after.push(() => updateFall(map, id, { top: top === null ? null : round(top + amount), bottom: bottom === null ? null : round(bottom + amount) }));
  }
  const [wet, dry] = [new Set(), new Set()];
  map.wet.forEach((n, i) => n && (inside[i] ? wet : dry).add(n));
  map.water.forEach(({ id, level }, i) => {
    if (wet.has(i + 1) && !dry.has(i + 1)) after.push(() => updateWater(map, id, { level: round(level + amount) }));
  });

  const touched = new Touched();
  for (const i of cells) {
    const k = i * 4;
    if (setCorners(map, i, h[k] + amount, h[k + 1] + amount, h[k + 2] + amount, h[k + 3] + amount)) touched.cell(a.x0 + (i % a.w), a.z0 + Math.floor(i / a.w));
  }
  shiftLamps(map, shift);
  return mergeDirty(touched.dirty("heights"), shiftPieces(map, shift), ...after.map((run) => run()));
}

/**
 * Those of some cells that {@link blockOut} would change. Blocks that already stand higher aren't cut down by one that is raised beside or
 * around them, nor are pits filled by digging.
 * @param {number} level @param {-1 | 0 | 1} [way] 1: raising, -1: digging, 0: all of them get this height
 */
export function changedCells(map, cells, level, way = 0) {
  return cells.filter((i) => {
    const y = flatHeight(map.heights, i);
    return Number.isNaN(y) || (way > 0 ? y < level - SAME / 2 : way < 0 ? y > level + SAME / 2 : Math.abs(y - level) > SAME / 2);
  });
}

/**
 * Makes cells flat at a height, with cliffs around them.
 * @param {{stays?: (piece: object) => boolean}} [options] `stays`: pieces with a height of their own that keep it, such as bridges
 * @returns {import("./dirty.js").Dirty | null}
 */
export function blockOut(map, cells, level, way = 0, { stays } = {}) {
  const a = area(map);
  const touched = new Touched();
  /** How far the middle of each cell came up. */
  const by = new Map();
  const h = map.heights;
  for (const i of changedCells(map, cells, level, way)) {
    const [x, z] = [a.x0 + (i % a.w), a.z0 + Math.floor(i / a.w)];
    const was = (h[i * 4] + h[i * 4 + 1] + h[i * 4 + 2] + h[i * 4 + 3]) / 4;
    if (!setCorners(map, i, level, level, level, level)) continue;
    touched.cell(x, z);
    by.set(i, h[i * 4] - was);
  }
  if (!by.size) return null;
  const shift = (x, z) => by.get(cellIndex(map, Math.floor(x), Math.floor(z))) ?? 0;
  shiftLamps(map, shift);
  return mergeDirty(touched.dirty("heights"), shiftPieces(map, shift, stays));
}

/**
 * The flat grounds of a map that are worth naming: `{y, cells, x, z}` with the middle of the place in it that is furthest from its edge.
 * @param {number} [least] in cells
 */
export function flatGrounds(map, least = 6) {
  const { w, d, x0, z0 } = area(map);
  const h = map.heights;
  const seen = new Uint8Array(w * d);
  const out = [];
  // How far each cell is from other ground, counted in cells: going there and back once is close enough.
  const far = new Uint16Array(w * d);
  const flat = new Float32Array(w * d);
  for (let i = 0; i < flat.length; i++) flat[i] = flatHeight(h, i);
  const same = (i, j) => Math.abs(flat[i] - flat[j]) < SAME;
  for (let z = 0; z < d; z++) {
    for (let x = 0; x < w; x++) {
      const i = z * w + x;
      if (Number.isNaN(flat[i])) continue;
      far[i] = 1 + Math.min(x > 0 && same(i, i - 1) ? far[i - 1] : 0, z > 0 && same(i, i - w) ? far[i - w] : 0, x > 0 && z > 0 && same(i, i - w - 1) ? far[i - w - 1] : 0, z > 0 && x < w - 1 && same(i, i - w + 1) ? far[i - w + 1] : 0);
    }
  }
  for (let z = d - 1; z >= 0; z--) {
    for (let x = w - 1; x >= 0; x--) {
      const i = z * w + x;
      if (!far[i]) continue;
      far[i] = Math.min(far[i], 1 + Math.min(x < w - 1 && same(i, i + 1) ? far[i + 1] : 0, z < d - 1 && same(i, i + w) ? far[i + w] : 0, x < w - 1 && z < d - 1 && same(i, i + w + 1) ? far[i + w + 1] : 0, z < d - 1 && x > 0 && same(i, i + w - 1) ? far[i + w - 1] : 0));
    }
  }
  for (let i = 0; i < flat.length; i++) {
    if (seen[i] || !far[i]) continue;
    const cells = [i];
    seen[i] = 1;
    let best = i;
    for (let k = 0; k < cells.length; k++) {
      const c = cells[k];
      if (far[c] > far[best]) best = c;
      const x = c % w;
      for (const [j, ok] of [[c - 1, x > 0], [c + 1, x < w - 1], [c - w, c >= w], [c + w, c < flat.length - w]]) {
        if (!ok || seen[j] || !same(c, j)) continue;
        seen[j] = 1;
        cells.push(j);
      }
    }
    if (cells.length >= least) out.push({ y: round(flat[i]), cells: cells.length, x: x0 + (best % w) + 0.5, z: z0 + Math.floor(best / w) + 0.5 });
  }
  return out;
}
