/**
 * Where the player can walk: the very grid the game will bake from the exported level, worked out from the map.
 *
 *     const grid = new WalkGrid(map, kit);        // needs `await kit.needFloors(map)` first
 *     grid.update(dirty);                         // after an edit
 *     grid.why[grid.index(x, z)]                  // WHY.free, or what blocks that cell
 *     const steps = grid.reachable(...map.player_spawn);
 *     checkMap(map, kit, grid);                   // [{severity, message, where: "npcs[2]", cell: [x, z]}]
 *
 * It covers the level's grid, not the border. `heights` are four corners per cell, as the game reads them: the
 * highest floor there, be it the ground or a bridge.
 */

import { BLOCK_BAND, INSET, bakeGlb, cellHeight, raiseTo } from "./bake.js";
import { checkDrawn } from "./drawncheck.js";
import { linesOf } from "./drawnrules.js";
import { restHeight, turn } from "./kit.js";
import { WALK, area, cellIndex } from "./model.js";
import { badlyPlaced } from "./standing.js";
import { halfHeight, surfaceOf } from "./surface.js";
import { foldedHeight } from "./terrain.js";
import { checkFalls } from "./connect.js";
import { openShores } from "./shores.js";

/** What makes a cell unwalkable. */
export const WHY = { free: 0, thing: 1, water: 2, steep: 3, hand: 4, scenery: 5 };

/** A person's height: what is higher over the floor doesn't stop them. */
const [LOW, HIGH] = BLOCK_BAND;

/** The corners that each half of a cut cell has, for a cut that runs down to the right and one that runs up. */
const HALF_CORNERS = [[[0, 1, 3], [0, 2, 3]], [[0, 1, 2], [1, 2, 3]]];

/** What the game reads just inside the corners of a cut cell. On the cut itself it finds both halves and takes the higher one. */
function cutHeights({ down, halves }) {
  const out = [-Infinity, -Infinity, -Infinity, -Infinity];
  halves.forEach(({ region, h }, n) => {
    for (const k of HALF_CORNERS[down ? 0 : 1][n]) {
      const fx = k & 1 ? 1 - INSET : INSET;
      const fz = k & 2 ? 1 - INSET : INSET;
      const y = region?.kind === "stairs" ? h[k] : halfHeight(h, down, n, fx, fz);
      if (y > out[k]) out[k] = y;
    }
  });
  return out;
}

export class WalkGrid {
  /**
   * @param {import("./kit.js").Kit} kit
   * @param {import("../glb.js").Glb} [scenery] the level the map stands on, if it has `scenery`
   */
  constructor(map, kit, scenery) {
    this.map = map;
    this.kit = kit;
    this.scenery = scenery;
    this.update();
  }

  /** A cell's place in the arrays, or -1 outside the grid. */
  index(x, z) {
    const [i, j] = [x - this.x0, z - this.z0];
    return i >= 0 && j >= 0 && i < this.w && j < this.d ? j * this.w + i : -1;
  }

  /** The height of a cell's middle. */
  height(x, z) {
    return cellHeight(this.heights, this.index(x, z));
  }

  isFree(x, z) {
    const i = this.index(x, z);
    return i >= 0 && this.why[i] === WHY.free;
  }

  /**
   * Works the grid out again where something changed (or all of it).
   * @param {{x0: number, z0: number, x1: number, z1: number}} [box] in cells
   */
  update(box) {
    const { map } = this;
    const { min, size } = map.grid;
    if (min[0] !== this.x0 || min[1] !== this.z0 || size[0] !== this.w || size[1] !== this.d) {
      [this.x0, this.z0, this.w, this.d] = [...min, ...size];
      this.heights = new Float32Array(this.w * this.d * 4);
      this.why = new Uint8Array(this.w * this.d);
      this.base = this.scenery ? bakeGlb(this.scenery, map.grid) : null;
      box = undefined;
    }
    const [gx1, gz1] = [this.x0 + this.w, this.z0 + this.d];
    const part = box
      ? { x0: Math.max(this.x0, box.x0), z0: Math.max(this.z0, box.z0), x1: Math.min(gx1, box.x1), z1: Math.min(gz1, box.z1) }
      : { x0: this.x0, z0: this.z0, x1: gx1, z1: gz1 };
    if (part.x1 > part.x0 && part.z1 > part.z0) this.work(part);
  }

  work(box) {
    const { map, kit, base } = this;
    const surface = surfaceOf(map);
    const a = area(map);
    const w = box.x1 - box.x0;
    const n = w * (box.z1 - box.z0);
    const heights = new Float32Array(n * 4);
    const found = new Uint8Array(n * 4);
    const why = new Uint8Array(n);

    // ---- the ground, as its folded cells are read just inside their corners
    const [I, O] = [INSET, 1 - INSET];
    for (let z = box.z0, i = 0; z < box.z1; z++) {
      for (let x = box.x0; x < box.x1; x++, i++) {
        const own = this.index(x, z);
        if (base) {
          for (let k = 0; k < 4; k++) heights[i * 4 + k] = base.heights[own * 4 + k];
          found.fill(1, i * 4, i * 4 + 4);
          if (base.blocked[own]) why[i] = WHY.scenery;
        }
        if (!map.terrain) continue;
        const cell = ((z - a.z0) * a.w + x - a.x0) * 4;
        const [nw, ne, sw, se] = surface.heights.subarray(cell, cell + 4);
        // A stair's treads are as high as its slope line where cells meet.
        const flat = (nw === ne && nw === sw && nw === se) || !(surface.plain || this.sloped(surface, cell / 4));
        const cut = surface.cuts.get(cell / 4);
        const here = cut ? cutHeights(cut) : flat ? [nw, ne, sw, se] : [foldedHeight(nw, ne, sw, se, I, I), foldedHeight(nw, ne, sw, se, O, I), foldedHeight(nw, ne, sw, se, I, O), foldedHeight(nw, ne, sw, se, O, O)];
        for (let k = 0; k < 4; k++) heights[i * 4 + k] = found[i * 4 + k] ? Math.max(heights[i * 4 + k], here[k]) : here[k];
        found.fill(1, i * 4, i * 4 + 4);
      }
    }

    // ---- bridges, stairs and floors of the kit
    const things = [];
    const lines = linesOf(map, kit);
    for (const piece of [...map.pieces, ...lines.built]) {
      const info = kit.piece(piece.piece);
      if (!info) continue;
      const reach = Math.hypot(...info.cells) * piece.scale + 1;
      if (piece.x + reach < box.x0 || piece.x - reach > box.x1 || piece.z + reach < box.z0 || piece.z - reach > box.z1) continue;
      const y = restHeight(map, kit, piece);
      things.push({ piece, info, y });
      const local = kit.floors(piece.piece);
      if (!local?.length) continue;
      const placed = new Float32Array(local.length);
      for (let i = 0; i < local.length; i += 3) {
        const [dx, dz] = turn(local[i] * piece.scale, local[i + 2] * piece.scale, piece.yaw);
        placed[i] = piece.x + dx;
        placed[i + 1] = y + local[i + 1] * piece.scale;
        placed[i + 2] = piece.z + dz;
      }
      raiseTo(heights, found, box, placed);
    }

    // ---- what stops people
    for (let z = box.z0, i = 0; z < box.z1; z++) {
      for (let x = box.x0; x < box.x1; x++, i++) {
        const cell = (z - a.z0) * a.w + x - a.x0;
        const h = heights.subarray(i * 4, i * 4 + 4);
        const wet = map.wet[cell] ? map.water[map.wet[cell] - 1] : null;
        if (wet && cellHeight(heights, i) < wet.level - wet.wade) why[i] = WHY.water;
        // The game never looks at how steep a cell is itself; so that nobody walks up a wall, it's blocked.
        else if (surface.railed?.[cell] || surface.cuts.get(cell)?.drop > map.max_step) why[i] = WHY.thing;
        else if (map.terrain && !why[i] && Math.max(...h) - Math.min(...h) > map.max_slope * (1 - 2 * INSET) + 0.01) why[i] = WHY.steep;
      }
    }
    for (const { piece, info, y } of things) {
      for (const block of info.blocks) {
        const [mx, mz] = turn(block.x * piece.scale, block.z * piece.scale, piece.yaw);
        const reach = (Math.hypot(block.w, block.d) / 2) * piece.scale;
        const [cx, cz] = [piece.x + mx, piece.z + mz];
        for (let z = Math.max(box.z0, Math.floor(cz - reach)); z < Math.min(box.z1, cz + reach); z++) {
          for (let x = Math.max(box.x0, Math.floor(cx - reach)); x < Math.min(box.x1, cx + reach); x++) {
            const [lx, lz] = turn(x + 0.5 - cx, z + 0.5 - cz, -piece.yaw);
            if (Math.abs(lx) > (block.w / 2) * piece.scale + 1e-6 || Math.abs(lz) > (block.d / 2) * piece.scale + 1e-6) continue;
            const i = (z - box.z0) * w + x - box.x0;
            const floor = cellHeight(heights, i);
            // It stands on its lowest ground, and is as high as it is.
            if (y - 1 < floor + HIGH && y + Math.max(1, (info.min[1] + info.size[1]) * piece.scale) > floor + LOW) why[i] = WHY.thing;
          }
        }
      }
    }
    // Drawn fences and walls, but not where a path leads through them.
    for (const { cells } of lines.values()) {
      for (const [x, z] of cells) if (x >= box.x0 && x < box.x1 && z >= box.z0 && z < box.z1) why[(z - box.z0) * w + x - box.x0] ||= WHY.thing;
    }
    for (let z = box.z0, i = 0; z < box.z1; z++) {
      for (let x = box.x0; x < box.x1; x++, i++) {
        const hand = map.walk[(z - a.z0) * a.w + x - a.x0];
        if (hand === WALK.blocked) why[i] = WHY.hand;
        else if (hand === WALK.open) why[i] = WHY.free;
        const own = this.index(x, z);
        this.why[own] = why[i];
        for (let k = 0; k < 4; k++) this.heights[own * 4 + k] = heights[i * 4 + k];
      }
    }
  }

  /** Whether a cell's ground is folded, not cut or made of steps. */
  sloped(surface, cell) {
    const own = surface.owner[cell];
    return !surface.cuts.has(cell) && !(own && surface.regions[own - 1].kind === "stairs");
  }

  /** Whether someone on a cell can step onto one of its eight neighbours (`WalkGrid::can_step`, and not blocked). */
  passable(x, z, dx, dz) {
    if (!this.isFree(x + dx, z + dz)) return false;
    const [a, b] = [this.index(x, z) * 4, this.index(x + dx, z + dz) * 4];
    const { heights } = this;
    const { max_step } = this.map;
    if (dx && dz) {
      const mine = (dz > 0 ? 2 : 0) + (dx > 0 ? 1 : 0);
      return Math.abs(heights[a + mine] - heights[b + 3 - mine]) <= max_step;
    }
    const [m0, m1, step] = dx ? [dx > 0 ? 1 : 0, dx > 0 ? 3 : 2, dx > 0 ? -1 : 1] : [dz > 0 ? 2 : 0, dz > 0 ? 3 : 1, dz > 0 ? -2 : 2];
    return Math.abs(heights[a + m0] - heights[b + m0 + step]) <= max_step && Math.abs(heights[a + m1] - heights[b + m1 + step]) <= max_step;
  }

  /**
   * Whether someone can walk from around one cell to around another without going far.
   * @param {number} reach how far from the first cell the way may lead
   * @param {number} [wide] how far beside the cells they may start and arrive
   */
  leads(from, to, reach, wide = 1) {
    const near = ([x, z], [cx, cz]) => Math.max(Math.abs(x - cx), Math.abs(z - cz)) <= Math.max(1, wide);
    const seen = new Set();
    const queue = [];
    const add = (x, z) => {
      const i = this.index(x, z);
      if (seen.has(i) || !this.isFree(x, z)) return;
      seen.add(i);
      queue.push([x, z]);
    };
    // From the first cell itself, or if that is taken, from beside it.
    const r = Math.max(1, Math.floor(wide));
    add(...from);
    for (let dz = -r; dz <= r && !queue.length; dz++) for (let dx = -r; dx <= r && !queue.length; dx++) add(from[0] + dx, from[1] + dz);
    for (let q = 0; q < queue.length; q++) {
      const [x, z] = queue[q];
      if (near([x, z], to) && Math.hypot(x - to[0], z - to[1]) < Math.hypot(x - from[0], z - from[1])) return true;
      for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        if (Math.max(Math.abs(x + dx - from[0]), Math.abs(z + dz - from[1])) <= reach && this.passable(x, z, dx, dz)) add(x + dx, z + dz);
      }
    }
    return false;
  }

  /** The largest part of the grid one can walk about in: how many cells, and one of them. */
  mainland() {
    const { why, w } = this;
    const seen = new Uint8Array(why.length);
    let best = { size: 0, cell: [this.x0, this.z0] };
    for (let i = 0; i < why.length; i++) {
      if (seen[i] || why[i] !== WHY.free) continue;
      const queue = [i];
      seen[i] = 1;
      for (let q = 0; q < queue.length; q++) {
        const [x, z] = [this.x0 + (queue[q] % w), this.z0 + Math.floor(queue[q] / w)];
        for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const to = this.index(x + dx, z + dz);
          if (to < 0 || seen[to] || !this.passable(x, z, dx, dz)) continue;
          seen[to] = 1;
          queue.push(to);
        }
      }
      if (queue.length > best.size) best = { size: queue.length, cell: [this.x0 + (i % w), this.z0 + Math.floor(i / w)] };
    }
    return best;
  }

  /**
   * How many steps it takes to walk to each cell from one: -1 where you can't get.
   * @returns {Int32Array}
   */
  reachable(x, z) {
    const steps = new Int32Array(this.w * this.d).fill(-1);
    if (!this.isFree(x, z)) return steps;
    const queue = [[x, z]];
    steps[this.index(x, z)] = 0;
    for (let q = 0; q < queue.length; q++) {
      const [cx, cz] = queue[q];
      const next = steps[this.index(cx, cz)] + 1;
      for (let dz = -1; dz <= 1; dz++) {
        for (let dx = -1; dx <= 1; dx++) {
          const to = this.index(cx + dx, cz + dz);
          if (to < 0 || steps[to] >= 0 || !this.passable(cx, cz, dx, dz)) continue;
          // Diagonally only where both ways round are open.
          if (dx && dz && !(this.passable(cx, cz, dx, 0) && this.passable(cx, cz, 0, dz))) continue;
          steps[to] = next;
          queue.push([cx + dx, cz + dz]);
        }
      }
    }
    return steps;
  }
}

/** The water that is too deep to walk through on a good part of a ramp, or `null`. */
function pondOn(map, grid, { from, width }, long, [ux, uz]) {
  const met = new Map();
  let all = 0;
  for (let d = 0.25; d < long; d += 0.5) {
    for (let s = 0.25 - width / 2; s < width / 2; s += 0.5, all++) {
      const [x, z] = [Math.floor(from[0] + ux * d - uz * s), Math.floor(from[1] + uz * d + ux * s)];
      const i = cellIndex(map, x, z);
      if (i >= 0 && map.wet[i] && grid.why[grid.index(x, z)] === WHY.water) met.set(map.wet[i], (met.get(map.wet[i]) ?? 0) + 1);
    }
  }
  const [most] = [...met].sort((a, b) => b[1] - a[1]);
  return most && most[1] > all * 0.15 ? map.water[most[0] - 1] : null;
}

/**
 * Whether raised paths and ramps can be walked, and lead somewhere.
 * @param {Int32Array} steps how far each cell is from the player's start, or -1
 */
function checkPaths(map, grid, steps, say) {
  const surface = surfaceOf(map);
  const cellOf = ({ x, z }) => [Math.floor(x), Math.floor(z)];
  const onto = new Set();
  if (surface.owner) {
    const { x0, z0, w } = surface.area;
    surface.owner.forEach((number, i) => {
      if (number && steps[grid.index(x0 + (i % w), z0 + Math.floor(i / w))] >= 0) onto.add(surface.things[surface.regions[number - 1].owner].id);
    });
  }
  const list = [...(map.raised ?? []).map((r) => ["raised", r]), ...(map.ramps ?? []).map((r) => ["ramps", r])];
  for (const [kind, record] of list) {
    const info = surface.infos.get(record.id);
    if (!info) continue;
    const where = `${kind}:${record.id}`;
    const name = record.name || (kind === "ramps" ? "the ramp" : "the raised path");
    const warn = (message, at, more) => say("warning", where, message, cellOf(at), more);
    let fine = true;
    for (const stretch of info.stretches) {
      if (stretch.steep <= map.max_slope + 1e-6) continue;
      fine = false;
      warn(stretch.long ? `${name} is too steep to walk here: give it more length` : `${name} has no room to climb between these two points: move them apart`, stretch);
    }
    if (kind === "ramps" && record.kind !== "stone") {
      const [ux, uz] = [record.to[0] - record.from[0], record.to[1] - record.from[1]].map((v) => v / Math.hypot(record.to[0] - record.from[0], record.to[1] - record.from[1]));
      const [foot, top] = [{ x: record.from[0] - ux * 0.5, z: record.from[1] - uz * 0.5 }, { x: record.to[0] + ux * 0.5, z: record.to[1] + uz * 0.5 }];
      const long = Math.hypot(record.to[0] - record.from[0], record.to[1] - record.from[1]);
      if (!fine || grid.leads(cellOf(foot), cellOf(top), 8 + long)) continue;
      const pond = pondOn(map, grid, record, long, [ux, uz]);
      const why = pond ? `${pond.name || "water"} lies over it. Move one of them, or dry the water up there` : "something is in the way, or it doesn't meet the ground at an end";
      warn(`nobody can walk up ${name}: ${why}`, { x: record.from[0], z: record.from[1] }, pond ? { fix: "dry" } : {});
      continue;
    }
    for (const which of ["start", "end"]) {
      const foot = info.feet[which];
      const how = kind === "ramps" ? "join" : record[which].kind;
      if (!foot || how === "wall") continue;
      const [cx, cz] = cellOf(foot);
      const said = `the ${which} of ${name}`;
      if (grid.index(cx, cz) < 0) {
        warn(`${said} leads off the map`, foot);
        fine = false;
        continue;
      }
      if (foot.steep > map.max_slope + 1e-6) warn(`${said} is too steep to walk: give it more length`, foot);
      else {
        const inside = { x: foot.x - foot.ux * (foot.long + 1), z: foot.z - foot.uz * (foot.long + 1) };
        if (grid.leads(cellOf(inside), [cx, cz], foot.long + 4, record.width / 2)) continue;
        const step = foot.y - grid.height(cx, cz);
        if (how === "join" && Math.abs(step) > map.max_step) warn(`${said} is ${Math.abs(step).toFixed(2)} ${step > 0 ? "higher" : "lower"} than what it should join`, foot);
        else warn(`${said} leads nowhere: something is in the way`, foot);
      }
      fine = false;
    }
    if (fine && !onto.has(record.id)) warn(`the player can't get onto ${name}`, kind === "ramps" ? { x: record.from[0], z: record.from[1] } : record.points[0] ?? { x: 0, z: 0 });
  }
}

/** How close (in cells) someone must be to talk to an NPC: a little under the game's 2.5. */
const TALK = 2;

/** A start is cut off if so many times as much of the map can be walked elsewhere. */
const CUT_OFF = 8;
const count = (list, test) => {
  let n = 0;
  for (let i = 0; i < list.length; i++) if (test(list[i])) n++;
  return n;
};

/**
 * Looks for what would spoil a level for its players: people, warps and monsters nobody can get to, houses that stand in
 * each other or in water, and the like.
 * @returns {{severity: "error" | "warning", message: string, where: string, cell?: [number, number], place?: {x: number, z: number, yaw: number},
 *   fix?: "connect" | "dry" | "shore"}[]}
 *   `place`: where the thing would stand well, for waterfalls. `fix`: what puts it right, `connectFall`, `dryRamp` or `mendShore`
 */
export function checkMap(map, kit, grid) {
  const out = [];
  const say = (severity, where, message, cell, more = {}) => out.push({ severity, message, where, ...(cell ? { cell: [...cell] } : {}), ...more });
  const unknown = new Set(map.pieces.filter((p) => !kit.piece(p.piece)).map((p) => p.piece));
  for (const id of unknown) say("error", "pieces", `the kit has no piece called "${id}"`);

  const [sx, sz] = map.player_spawn;
  if (grid.index(sx, sz) < 0) say("error", "player_spawn", "the player starts outside the map", map.player_spawn);
  else if (!grid.isFree(sx, sz)) say("error", "player_spawn", "the player starts on a blocked cell", map.player_spawn);
  let steps = grid.reachable(sx, sz);
  const reached = count(steps, (n) => n >= 0);
  if (reached < count(grid.why, (why) => why === WHY.free) / CUT_OFF) {
    // What's wrong is the start alone. Everything else is looked at from where most of the map can be reached.
    const main = grid.mainland();
    if (reached && main.size > reached * CUT_OFF) {
      say("error", "player_spawn", `the player starts somewhere they can't get away from: there ${reached === 1 ? "is only this cell" : `are only ${reached} cells`} to walk on. Move the start, or make a way there`, map.player_spawn);
    }
    if (!reached || main.size > reached * CUT_OFF) steps = grid.reachable(...main.cell);
  }
  const near = (x, z, reach) => {
    for (let dz = -reach; dz <= reach; dz++) for (let dx = -reach; dx <= reach; dx++) if (dx * dx + dz * dz <= reach * reach + 0.3 && steps[grid.index(x + dx, z + dz)] >= 0) return true;
    return false;
  };
  for (const { piece, message } of badlyPlaced(map, kit)) say("warning", `pieces:${piece.id}`, message, [Math.floor(piece.x), Math.floor(piece.z)]);
  checkPaths(map, grid, steps, say);
  checkDrawn(map, kit, grid, say);
  for (const { fall, message, place, connect } of checkFalls(map)) {
    say("warning", `falls:${fall.id}`, message, [Math.floor(fall.x), Math.floor(fall.z)], { ...(place ? { place } : {}), ...(connect ? { fix: "connect" } : {}) });
  }
  for (const { water, cells } of openShores(map)) {
    say("warning", `water:${water.id}`, `${water.name || "this water"} has no shore here: the ground beside it is lower than its surface`, cells[0], { fix: "shore" });
  }
  map.npcs.forEach((npc, i) => {
    if (grid.index(...npc.cell) < 0) say("error", `npcs[${i}]`, `${npc.name} stands outside the map`, npc.cell);
    else if (!near(...npc.cell, TALK)) say("error", `npcs[${i}]`, `the player can't get to ${npc.name}`, npc.cell);
  });
  map.warps.forEach((warp, i) => {
    if (!(steps[grid.index(...warp.cell)] >= 0)) say("error", `warps[${i}]`, "the player can't get to this warp", warp.cell);
  });
  map.spawners.forEach((spawner, i) => {
    let [free, met, wet] = [0, 0, 0];
    const [cx, cz] = spawner.center;
    for (let z = cz - spawner.radius; z <= cz + spawner.radius; z++) {
      for (let x = cx - spawner.radius; x <= cx + spawner.radius; x++) {
        if (grid.index(x, z) >= 0 && grid.why[grid.index(x, z)] === WHY.water) wet++;
        if (!grid.isFree(x, z)) continue;
        free++;
        if (steps[grid.index(x, z)] >= 0) met++;
      }
    }
    const all = (2 * spawner.radius + 1) ** 2;
    const why = wet > (all - free) / 2 ? "deep water" : "blocked";
    if (!free) say("error", `spawners[${i}]`, `there is no free cell for ${spawner.mob} to appear on${wet > all / 2 ? ": it's all deep water" : ""}`, spawner.center);
    else if (!met) say("warning", `spawners[${i}]`, `the player can't get to where ${spawner.mob} appears`, spawner.center);
    else if (met < free / 2) say("warning", `spawners[${i}]`, `much of where ${spawner.mob} appears is out of the player's reach`, spawner.center);
    // The game looks for a free cell a few times and then gives up.
    else if (free < all / 3) say("warning", `spawners[${i}]`, `most of where ${spawner.mob} appears is ${why}: only ${free} of ${all} cells ${free === 1 ? "is" : "are"} free`, spawner.center);
  });
  for (const interior of insides(map, kit)) {
    const { min, size } = interior.area;
    let met = false;
    for (let z = min[1]; z < min[1] + size[1]; z++) for (let x = min[0]; x < min[0] + size[0]; x++) met ||= steps[grid.index(x, z)] >= 0;
    if (!met) say("warning", interior.where, `the player can't get into ${interior.name}`, min);
  }
  return out;
}

/** Rooms on the map: its own and those of its pieces, as `{name, area, where, piece?}`. */
export function insides(map, kit) {
  const out = map.interiors.map((i, n) => ({ name: i.name, area: i.area, where: `interiors[${n}]` }));
  for (const piece of map.pieces) {
    const { interior } = kit.piece(piece.piece) ?? {};
    if (interior) out.push({ name: interior.name, area: turnedArea(interior.area, piece), where: `pieces:${piece.id}`, piece });
  }
  return out;
}

/** A piece's own area of cells, where the piece stands. For turns by quarters. */
export function turnedArea({ min, size }, piece) {
  const corners = [turn(min[0], min[1], piece.yaw), turn(min[0] + size[0], min[1] + size[1], piece.yaw)];
  const [x0, x1] = [Math.min(corners[0][0], corners[1][0]), Math.max(corners[0][0], corners[1][0])];
  const [z0, z1] = [Math.min(corners[0][1], corners[1][1]), Math.max(corners[0][1], corners[1][1])];
  return { min: [Math.round(piece.x + x0), Math.round(piece.z + z0)], size: [Math.round(x1 - x0), Math.round(z1 - z0)] };
}
