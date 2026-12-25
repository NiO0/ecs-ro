/**
 * Keeps what the editor shows up to date while a map is edited.
 *
 *     const live = await openLive(map, { kit, readFile });
 *     show(live.everything());               // at the start: every mesh, the whole ground picture, the walk grid
 *     show(live.apply(dirty));               // after an edit: only what it changed
 *
 *     show(live.apply(dirty, { lazy: true }));          // while the hand moves: the ground's picture may follow ...
 *     if (live.owes) paint(live.settle({ ms: 6 }));     // ... in parts, one in each frame till nothing is owed
 *
 * {@link Changes} says what to put on the screen. Its meshes are plain arrays ({@link import("./mesh.js").Part}),
 * their positions already in the world. The grounds' `uvs` lie on `live.painter.tiles[tile]`; other materials are the
 * textures `art/textures/<material>.png` (or a cliff's of the catalog), tiled.
 *
 * Pieces aren't here: show `kit/<file>` at (x, `live.rest(piece)`, z), turned by `yaw` about the up axis
 * (counter-clockwise from above, as three.js turns by positive angles), scaled by `scale`.
 */

import { readGlb } from "../glb.js";
import { buildCover } from "./cover.js";
import { mergeDirty } from "./dirty.js";
import { builtPieces, drawnParts } from "./drawn.js";
import { pilesOf } from "./drawnpiles.js";
import { signOf } from "./drawnmesh.js";
import { changedAround, linesOf } from "./drawnrules.js";
import { everything } from "./edit.js";
import { GroundPainter } from "./groundpaint.js";
import { loadKit, restHeight } from "./kit.js";
import { SUB, area } from "./model.js";
import { shadeReach } from "./shade.js";
import { differences, surfaceOf } from "./surface.js";
import { fallBox } from "./falls.js";
import { buildCliffs, buildFarLand, buildFloor, chunkBox, chunksIn, chunksOf } from "./terrain.js";
import { WalkGrid, checkMap } from "./walkgrid.js";
import { fallParts, waterSurface } from "./water.js";

/** @typedef {{cx: number, cz: number, tile: number, parts: import("./mesh.js").Part[]}} Chunk */
/**
 * @typedef {object} Changes what to show anew. A chunk or surface replaces the one it had; one without parts is empty.
 * @property {boolean} all everything is new (the map's size may have changed): throw the old away first
 * @property {Chunk[]} floors the ground
 * @property {Chunk[]} cliffs rock and hanging turf. Also what the bridges of paths stand on in deep water: there `cx` is "piles" and `cz` the path's id
 * @property {Chunk[]} covers grass and flowers
 * @property {import("./groundpaint.js").Rect[]} pictures parts of the ground picture that were painted: `live.painter.rgba(rect)`
 * @property {null | {id: string, surface: object | null}[]} water every body of water, if any changed
 * @property {null | {id: string, x: number, z: number, yaw: number, parts: import("./mesh.js").Part[]}[]} falls every waterfall, if any changed
 * @property {null | {id: string, parts: import("./mesh.js").Part[]}[]} drawn the drawn lines that look another way now, which may be others than the one that
 *   was changed; one without parts is gone or has nothing to show. A part has `stretch`, the number of the object it belongs to, and `opening: {x, z}` if it's a gate, gap or arch
 * @property {null | object[]} built everything that the rules add as pieces, such as bridges, if any of it changed: `{id, by, piece, x, z, y, yaw, scale}`
 * @property {null | import("./mesh.js").Part[]} far land beyond the map, if it changed
 * @property {boolean} walk the walk grid changed: draw the overlay anew
 * @property {boolean} rest pieces may stand at other heights: ask `live.rest(piece)`
 */


const atRim = (map, box) => {
  const a = area(map);
  return box.x0 <= a.x0 || box.z0 <= a.z0 || box.x1 >= a.x1 || box.z1 >= a.z1;
};
/** The same for a change of paths: whether one of its cells does. */
const laidAtRim = (map, { cells }) => {
  const { w, d } = area(map);
  return cells.some((on, i) => on && (i < w || i >= w * (d - 1) || i % w === 0 || i % w === w - 1));
};

/** What `differences` in `surface.js` says of a cell: its shape, what is painted there, how deep the water is. */
const [SHAPE, PAINT, DEPTH] = [1, 2, 4];
/** What `movedLines` says of a cell: a line shades it another way, something else can grow there, or it blocks it no more or for the first time,
 * or a wall stands on the edge of its cliff. */
const [LINE, PLANTS, WALK, RIM] = [1, 2, 4, 8];

const NO_RIMS = new Set();

/**
 * The chunks that show a change of paths or lines.
 * @param {number} what which changes show up to `reach` cells off
 * @param {number} [here] those that show only in their own cell, and only if `matters(cell)`
 */
function laidChunks(map, { cells, x0, z0, x1, z1 }, what, reach, here = 0, matters = () => true) {
  const a = area(map);
  return chunksIn(map, { x0, z0, x1, z1 }, reach).filter(({ cx, cz }) => {
    const box = chunkBox(map, cx, cz);
    for (let z = Math.max(z0, box.z0 - reach); z < Math.min(z1, box.z1 + reach); z++) {
      for (let x = Math.max(x0, box.x0 - reach); x < Math.min(x1, box.x1 + reach); x++) {
        const i = (z - a.z0) * a.w + x - a.x0;
        if (cells[i] & what || (cells[i] & here && x >= box.x0 && z >= box.z0 && x < box.x1 && z < box.z1 && matters(i))) return true;
      }
    }
    return false;
  });
}

const grows = ({ cover }) => (i) => Boolean(cover.short[i] || cover.tall[i] || cover.flowers[i]);

/** Whether a cell lies at an edge, or where the map ends: the rock and turf there are of its ground. On a slope there are none. */
const atEdge = ({ area: { w, d }, heights: h, owner, cuts }) => (i) => {
  const [x, z] = [i % w, Math.floor(i / w)];
  if (!x || !z || x === w - 1 || z === d - 1) return true;
  /** Whether two cells meet without a step, by the corners they share. */
  const meets = (a, ka, b, kb) => h[a * 4 + ka] === h[b * 4 + kb];
  for (let v = i - w; v <= i + w; v += w) for (let c = v - 1; c <= v + 1; c++) if (owner?.[c] || cuts.has(c)) return true;
  return !(meets(i, 0, i - 1, 1) && meets(i, 2, i - 1, 3) && meets(i, 1, i + 1, 0) && meets(i, 3, i + 1, 2) && meets(i, 0, i - w, 2) && meets(i, 1, i - w, 3) && meets(i, 2, i + w, 0) && meets(i, 3, i + w, 1));
};

/** Marks the changed cells and `reach` around them. @param {number} what which changes */
function markAround(map, { cells, x0, z0, x1, z1 }, what, reach, marks) {
  const a = area(map);
  for (let z = z0; z < z1; z++) {
    for (let x = x0; x < x1; x++) {
      if (!(cells[(z - a.z0) * a.w + x - a.x0] & what)) continue;
      const [i0, i1] = [Math.max(a.x0, x - reach) - a.x0, Math.min(a.x1, x + reach + 1) - a.x0];
      for (let j = Math.max(a.z0, z - reach) - a.z0; j < Math.min(a.z1, z + reach + 1) - a.z0; j++) marks.fill(1, j * a.w + i0, j * a.w + i1);
    }
  }
}

/** Cells along a side of the blocks {@link blocksOf} works with. */
const BLOCK = 2;

/** The changed cells and `reach` around them as a few boxes. @param {number} what which changes */
function blocksOf(map, { cells, x0, z0, x1, z1 }, what, reach) {
  const a = area(map);
  const [w, d] = [Math.ceil(a.w / BLOCK), Math.ceil(a.d / BLOCK)];
  const marked = new Uint8Array(w * d);
  for (let z = z0; z < z1; z++) {
    for (let x = x0; x < x1; x++) {
      if (!(cells[(z - a.z0) * a.w + x - a.x0] & what)) continue;
      const [i0, i1] = [Math.max(0, x - a.x0 - reach) >> 1, Math.min(a.w - 1, x - a.x0 + reach) >> 1];
      const [j0, j1] = [Math.max(0, z - a.z0 - reach) >> 1, Math.min(a.d - 1, z - a.z0 + reach) >> 1];
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) marked[j * w + i] = 1;
    }
  }
  const out = [];
  for (let j = 0; j < d; j++) {
    for (let i = 0; i < w; i++) {
      if (!marked[j * w + i]) continue;
      let wide = 1;
      while (i + wide < w && marked[j * w + i + wide]) wide++;
      let deep = 1;
      while (j + deep < d && marked.subarray((j + deep) * w + i, (j + deep) * w + i + wide).every(Boolean)) deep++;
      for (let k = 0; k < deep; k++) marked.fill(0, (j + k) * w + i, (j + k) * w + i + wide);
      out.push({ x0: a.x0 + i * BLOCK, z0: a.z0 + j * BLOCK, x1: Math.min(a.x1, a.x0 + (i + wide) * BLOCK), z1: Math.min(a.z1, a.z0 + (j + deep) * BLOCK) });
    }
  }
  return out;
}

/**
 * The water in and right beside a box of cells and its shores, as a few boxes: only there the picture depends on how high the ground is.
 * Painting all of a large area anew for a stream that crosses it would take most of the time.
 */
function shoresOf(map, box) {
  const a = area(map);
  const cells = new Uint8Array(a.w * a.d);
  const near = { cells, x0: Math.max(a.x0, box.x0 - 1), z0: Math.max(a.z0, box.z0 - 1), x1: Math.min(a.x1, box.x1 + 1), z1: Math.min(a.z1, box.z1 + 1) };
  let any = false;
  for (let z = near.z0; z < near.z1; z++) {
    for (let x = near.x0; x < near.x1; x++) {
      const i = (z - a.z0) * a.w + x - a.x0;
      if (map.wet[i]) any = Boolean((cells[i] = 1));
    }
  }
  return any ? blocksOf(map, near, 1, 1) : [];
}

/** Cells that aren't as high as those to their east and south, or carry a path: beside them lies shade. */
function unevenCells(surface) {
  const { w, d } = surface.area;
  const { heights: h, owner, cuts } = surface;
  const out = new Uint8Array(w * d);
  for (let z = 0, i = 0; z < d; z++) {
    for (let x = 0; x < w; x++, i++) {
      const k = i * 4;
      const y = h[k];
      if (h[k + 1] !== y || h[k + 2] !== y || h[k + 3] !== y || (x + 1 < w && h[k + 4] !== y) || (z + 1 < d && h[k + w * 4] !== y) || owner?.[i] || cuts.has(i)) out[i] = 1;
    }
  }
  return out;
}

/** How far a change of the ground's shape can move the rock around it. */
const ROCK_REACH = 6;

/**
 * The cells where rock may look another way after stairs or ramps came, moved or went: right beside them, and farther off only along a cliff that goes straight on
 * from there, since its picture looks that far for a corner (`rockStart` in `terrain.js`). Where all is level before and after, there is no rock.
 * @param {Uint8Array[]} steps the cells that weren't as high as those beside them before, and those that aren't now
 */
function rockNear(map, { cells, x0, z0, x1, z1 }, steps) {
  const a = area(map);
  const out = new Uint8Array(cells.length);
  const mark = (x, z) => {
    if (x < a.x0 || z < a.z0 || x >= a.x1 || z >= a.z1) return false;
    const i = (z - a.z0) * a.w + x - a.x0;
    if (out[i]) return out[i] === 1;
    // A step is marked at the cell in the north or west of it.
    const [west, north, east, south] = [x > a.x0, z > a.z0, x + 1 < a.x1, z + 1 < a.z1];
    const at = steps.some((uneven) => uneven[i] || (west && uneven[i - 1]) || (north && uneven[i - a.w]));
    const near = at || !west || !north || !east || !south || steps.some((uneven) => uneven[i + 1] || uneven[i + a.w] || uneven[i - a.w - 1] || uneven[i - a.w + 1] || uneven[i + a.w - 1] || uneven[i + a.w + 1]);
    out[i] = at ? 1 : near ? 2 : 4;
    return at;
  };
  for (let z = z0; z < z1; z++) {
    for (let x = x0; x < x1; x++) {
      if (!(cells[(z - a.z0) * a.w + x - a.x0] & (SHAPE | DEPTH))) continue;
      for (let j = -2; j <= 2; j++) for (let i = -2; i <= 2; i++) mark(x + i, z + j);
      for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) for (const side of [-1, 0, 1]) {
        for (let k = 1; k <= ROCK_REACH && (mark(x + dx * k + dz * side, z + dz * k + dx * side) || k < 2); k++);
      }
    }
  }
  return { cells: out, x0: Math.max(a.x0, x0 - ROCK_REACH), z0: Math.max(a.z0, z0 - ROCK_REACH), x1: Math.min(a.x1, x1 + ROCK_REACH), z1: Math.min(a.z1, z1 + ROCK_REACH) };
}

/**
 * @param {object} map
 * @param {{kit?: import("./kit.js").Kit, readFile: (path: string) => Promise<Uint8Array>}} options
 */
export async function openLive(map, { kit, readFile }) {
  kit ??= await loadKit(readFile);
  await kit.needFloors(map);
  const scenery = map.scenery ? readGlb(await readFile(map.scenery)) : undefined;
  return new LiveMap(map, kit, scenery);
}

export class LiveMap {
  constructor(map, kit, scenery) {
    this.map = map;
    this.kit = kit;
    this.painter = new GroundPainter(map, kit);
    this.grid = new WalkGrid(map, kit, scenery);
    this.known = new Map();
    this.surface = surfaceOf(map);
    this.uneven = unevenCells(this.surface);
    /** How the drawn lines were shown last, by id: `{sign, field, cells}`. */
    this.lines = new Map();
    /** The bridges that the rules added, as they were last. */
    this.built = [];
    this.piles = new Map();
    /** The water and the waterfalls that were shown last. */
    [this.pools, this.poured] = [[], []];
    /** The waterfalls as they were last: see {@link movedFalls}. */
    this.falls = new Map();
    /** What {@link settle} has to paint after the ground rose or sank: a box of cells, and which cells were uneven before. */
    this.owed = null;
    /** ...and all the rest, and the middle of the last of it. */
    this.marks = this.painter.marks();
    this.marked = false;
    this.last = null;
  }

  /** The height a piece stands at. */
  rest(piece) {
    return restHeight(this.map, this.kit, piece);
  }

  /** What would spoil the level: see {@link checkMap}. */
  problems() {
    return checkMap(this.map, this.kit, this.grid);
  }

  /** @returns {Changes} */
  everything() {
    return this.apply(everything(this.map));
  }

  /**
   * Brings meshes, picture and grid up to date with an edit. Before adding a kind of bridge or stairs that wasn't on the
   * map yet, wait for `kit.need([id])`, or the grid won't know its floor.
   * @param {import("./dirty.js").Dirty | null} dirty
   * @param {{lazy?: boolean}} [options] `lazy`: where the ground's height changed, or paths and lines that are drawn, its picture may follow with
   *   {@link settle}, a few frames later: that is most of the work, and the rest is seen to move sooner
   * @returns {Changes}
   */
  apply(dirty, { lazy = false } = {}) {
    const { map, kit, painter, grid } = this;
    const out = { all: false, floors: [], cliffs: [], covers: [], pictures: [], water: null, falls: null, drawn: null, built: null, far: null, walk: false, rest: false };
    if (!dirty) return out;
    const { heights, paint, rock, walk, cover, water, pieces, settings } = dirty;
    const before = this.surface;
    const laid = settings ? null : this.movedPaths(dirty);
    if (settings) {
      this.surface = surfaceOf(map);
      this.owed = null;
    }
    const shape = heights || laid?.shape || settings;
    const { uneven } = this;
    if (shape) this.uneven = unevenCells(this.surface);
    out.all = Boolean(settings);
    out.rest = Boolean(shape);

    const poured = this.movedFalls();
    const moved = this.movedPieces(); // also remembers where they are now
    const fences = this.movedLines(out);
    const bridges = this.movedBuilt(out);
    /** `far`: how far off a raised path that moved shows, `null`: that is asked for elsewhere. `matters`: in which cells a drawn path does. */
    const chunks = (needed, reach, build, far, matters, box = dirty) => {
      const list = settings ? chunksOf(map) : needed ? chunksIn(map, box, reach) : [];
      if (laid) for (const c of laidChunks(map, laid, far === null ? 0 : SHAPE | DEPTH, far ?? 0, PAINT, matters)) if (!list.some(({ cx, cz }) => cx === c.cx && cz === c.cz)) list.push(c);
      return list.map(({ cx, cz }) => build(map, kit, cx, cz));
    };
    out.floors = chunks(heights || paint, heights ? 1 : 0, buildFloor, 1);
    out.cliffs = chunks(heights || paint || rock, heights ? ROCK_REACH : 1, buildCliffs, null, atEdge(this.surface));
    if (laid?.shape) for (const { cx, cz } of laidChunks(map, rockNear(map, laid, [uneven, this.uneven]), 1 | 2, 0)) if (!out.cliffs.some((c) => c.cx === cx && c.cz === cz)) out.cliffs.push(buildCliffs(map, kit, cx, cz));
    // No stones lie where water falls.
    for (const box of settings ? [] : poured) for (const { cx, cz } of chunksIn(map, box, 0)) if (!out.cliffs.some((c) => c.cx === cx && c.cz === cz)) out.cliffs.push(buildCliffs(map, kit, cx, cz));

    // Nor does grass hang over the rock under a wall.
    if (fences && !settings) for (const { cx, cz } of laidChunks(map, fences, 0, 0, RIM)) if (!out.cliffs.some((c) => c.cx === cx && c.cz === cz)) out.cliffs.push(buildCliffs(map, kit, cx, cz));

    const piles = pilesOf(map, kit);
    for (const id of new Set([...this.piles.keys(), ...piles.keys()])) if (out.all ? piles.has(id) : this.piles.get(id) !== piles.get(id)) out.cliffs.push({ cx: "piles", cz: id, tile: 0, parts: piles.get(id) ?? [] });
    this.piles = piles;

    if (map.terrain) {
      if (settings) {
        painter.reset();
        out.pictures = painter.paint();
        this.marks = painter.marks();
        this.marked = false;
      } else {
        // Dry ground that only rose or sank keeps its grass and stones; only the shade moves.
        if (paint) out.pictures = painter.paint(dirty, painter.reachOf(dirty));
        else if (water) out.pictures = painter.paintShore(dirty);
        else if (heights) this.owe(dirty, uneven);
        for (const box of moved) out.pictures.push(...painter.reshade(box, 0));
        if (laid || fences) this.marked = true;
        if (laid) {
          markAround(map, laid, SHAPE | DEPTH, 2, this.marks.cells);
          this.markShores(blocksOf(map, laid, DEPTH, 1));
          if (laid.paint) this.last = painter.markPaths(this.marks, before, this.surface, paint ? dirty : null) ?? this.last;
        }
        if (fences) markAround(map, fences, LINE, 0, this.marks.cells);
        if (!lazy) out.pictures.push(...this.settle());
      }
    }
    const around = pieces ? mergeDirty(dirty, ...moved) : dirty;
    // Nothing grows at the foot of a built edge, which may be the next cell's.
    out.covers = chunks(heights || paint || rock || cover || water || pieces, heights || rock ? 1 : 0, (...args) => ({ cx: args[2], cz: args[3], tile: 0, parts: buildCover(...args) }), 1, grows(map), around);

    if (fences && !settings) {
      for (const { cx, cz } of laidChunks(map, fences, 0, 0, PLANTS, grows(map))) if (!out.covers.some((c) => c.cx === cx && c.cz === cz)) out.covers.push({ cx, cz, tile: 0, parts: buildCover(map, kit, cx, cz) });
    }

    // Nor under a bridge.
    if (bridges && !settings) for (const { cx, cz } of laidChunks(map, { ...bridges, cells: new Uint8Array(map.wet.length).fill(1) }, 0, 0, 1, grows(map))) if (!out.covers.some((c) => c.cx === cx && c.cz === cz)) out.covers.push({ cx, cz, tile: 0, parts: buildCover(map, kit, cx, cz) });

    if (water || shape) {
      // Both give the same object again if nothing they depend on has changed.
      const { pools, poured } = this;
      const now = map.water.map((w, i) => {
        const surface = waterSurface(map, i);
        return pools[i]?.id === w.id && pools[i].surface === surface ? pools[i] : { id: w.id, surface };
      });
      const falls = map.falls.map((fall, i) => {
        const { id, x, z, yaw } = fall;
        const parts = fallParts(map, fall, kit);
        const was = poured[i];
        return was?.id === id && was.x === x && was.z === z && was.yaw === yaw && was.parts === parts ? was : { id, x, z, yaw, parts };
      });
      const other = (list, before) => list.length !== before.length || list.some((one, i) => one !== before[i]);
      if (water || settings || other(now, pools) || other(falls, poured)) [this.pools, this.poured] = [out.water, out.falls] = [now, falls];
    }
    // What lies beyond carries on from the map's outermost cells.
    if (settings || ((heights || paint) && atRim(map, dirty)) || (laid && laidAtRim(map, laid))) out.far = buildFarLand(map, kit);
    // What stands near may have come up or down with the ground, or carry people.
    const wide = (box) => ({ x0: box.x0 - 10, z0: box.z0 - 10, x1: box.x1 + 10, z1: box.z1 + 10 });
    if (settings) grid.update();
    else {
      if (heights || walk || water || pieces) grid.update(wide(around));
      if (laid?.shape) grid.update(wide(laid));
      if (fences) grid.update(fences);
      if (bridges) grid.update(bridges);
    }
    out.walk = Boolean(shape || walk || water || pieces || fences || bridges);
    return out;
  }

  /**
   * Finds the drawn lines that look another way than the last time, whatever the reason, and puts them into `out.drawn`.
   * @param {Changes} out
   * @returns {null | {cells: Uint8Array, x0: number, z0: number, x1: number, z1: number}} the cells around them where something changed
   */
  movedLines(out) {
    const { map, kit } = this;
    const lines = linesOf(map, kit);
    if (!lines.size && !this.lines.size) return null;
    const a = area(map);
    const near = { cells: new Uint8Array(a.w * a.d), x0: Infinity, z0: Infinity, x1: -Infinity, z1: -Infinity };
    const mark = (x, z, what) => {
      if (x < a.x0 || z < a.z0 || x >= a.x1 || z >= a.z1) return;
      near.cells[(z - a.z0) * a.w + x - a.x0] |= what;
      [near.x0, near.z0, near.x1, near.z1] = [Math.min(near.x0, x), Math.min(near.z0, z), Math.max(near.x1, x + 1), Math.max(near.z1, z + 1)];
    };
    const before = this.lines;
    this.lines = new Map();
    const drawn = [];
    const shaded = (x, z, taken) => mark(x, z, taken ? LINE | PLANTS : LINE);
    /** What is blocked by one of them but not by the other. */
    const walk = (was, is) => {
      const [p, q] = [was, is].map((cells) => new Set(cells.map(([x, z]) => `${x} ${z}`)));
      for (const [cells, other] of [[was, q], [is, p]]) for (const [x, z] of cells) if (!other.has(`${x} ${z}`)) mark(x, z, WALK);
    };
    /** The edges under one of them but not under the other. */
    const rims = (was, is) => {
      if (was === is) return;
      for (const [some, other] of [[was, is], [is, was]]) for (const rim of some) if (!other.has(rim)) mark(a.x0 + ((rim >> 2) % a.w), a.z0 + Math.floor((rim >> 2) / a.w), RIM);
    };
    for (const [id, line] of lines) {
      const sign = signOf(map, line);
      const had = before.get(id);
      const same = had?.sign === sign;
      const now = { sign, field: same ? had.field : line.field(), cells: line.cells, rims: line.rims(this.surface) };
      this.lines.set(id, now);
      if (!same) changedAround(had?.field ?? null, now.field, shaded);
      if (had?.cells !== now.cells) walk(had?.cells ?? [], now.cells);
      rims(had?.rims ?? NO_RIMS, now.rims);
      if (!same || out.all) drawn.push({ id, parts: drawnParts(map, kit, id).flat() });
    }
    for (const [id, { field, cells, rims: under }] of before) {
      if (lines.has(id)) continue;
      changedAround(field, null, shaded);
      walk(cells, []);
      rims(under, NO_RIMS);
      drawn.push({ id, parts: [] });
    }
    if (drawn.length || out.all) out.drawn = drawn;
    return near.x1 > near.x0 ? near : null;
  }

  /** Finds out whether the rules add other bridges than the last time, and puts all there are into `out.built` then. @returns {null | import("./dirty.js").Dirty} the cells around them */
  movedBuilt(out) {
    const [before, now] = [this.built, builtPieces(this.map, this.kit)];
    if (out.all || before !== now) out.built = [...now];
    if (before === now) return null;
    this.built = now;
    const signs = [before, now].map((list) => new Set(list.map((p) => JSON.stringify(p))));
    const others = [...before.filter((p) => !signs[1].has(JSON.stringify(p))), ...now.filter((p) => !signs[0].has(JSON.stringify(p)))];
    const a = area(this.map);
    return mergeDirty(...others.map((p) => {
      const reach = (Math.hypot(...this.kit.piece(p.piece).cells) / 2) * p.scale + 1;
      return { x0: Math.max(a.x0, Math.floor(p.x - reach)), z0: Math.max(a.z0, Math.floor(p.z - reach)), x1: Math.min(a.x1, Math.ceil(p.x + reach)), z1: Math.min(a.z1, Math.ceil(p.z + reach)) };
    }));
  }

  /** Where waterfalls came, went or moved since the last time, as boxes of cells. */
  movedFalls() {
    const before = this.falls;
    this.falls = new Map(this.map.falls.map((f) => [f.id, { sign: [f.x, f.z, f.yaw, f.width].join(), box: fallBox(f) }]));
    const out = [];
    for (const [id, { sign, box }] of this.falls) if (before.get(id)?.sign !== sign) out.push(box);
    for (const [id, { sign, box }] of before) if (this.falls.get(id)?.sign !== sign) out.push(box);
    return out;
  }

  /**
   * The cells that raised paths and ramps changed since the last time, or `null`. More than an edit says: their ends reach for the
   * ground, so digging at a foot, or moving the path it stands on, changes stairs further off.
   */
  movedPaths(dirty) {
    const [before, now] = [this.surface, surfaceOf(this.map)];
    this.surface = now;
    return before === now || (before.plain && now.plain && before.ground === now.ground && before.paint === now.paint) ? null : differences(before, now, dirty);
  }

  /** Whether {@link settle} has something to do. */
  get owes() {
    return this.owed !== null || this.marked;
  }

  owe({ x0, z0, x1, z1 }, uneven) {
    const { owed } = this;
    if (!owed) this.owed = { x0, z0, x1, z1, uneven };
    else this.owed = { x0: Math.min(owed.x0, x0), z0: Math.min(owed.z0, z0), x1: Math.max(owed.x1, x1), z1: Math.max(owed.z1, z1), uneven: uneven.map((on, i) => on | owed.uneven[i]) };
  }

  /** The whole ground of these cells is to be laid anew. @param {import("./dirty.js").Dirty[]} boxes */
  markShores(boxes) {
    const { surface: { area: a }, marks: { blocks } } = this;
    for (const { x0, z0, x1, z1 } of boxes) {
      for (let j = (z0 - a.z0) * SUB; j < (z1 - a.z0) * SUB; j++) blocks.fill(1, (j * a.w + x0 - a.x0) * SUB, (j * a.w + x1 - a.x0) * SUB);
    }
  }

  /**
   * Paints what lazy changes left for later: in the end the picture is the same as if all had been painted at once.
   * @param {{ms?: number, near?: [number, number]}} [options] `ms`: stops after about as long, and {@link owes} the rest. `near`: what lies around
   *   this place first (without it, where the last change was)
   * @returns {import("./groundpaint.js").Rect[]} what was painted
   */
  settle({ ms = Infinity, near = this.last } = {}) {
    const until = performance.now() + ms;
    const { owed, painter, map } = this;
    if (owed) {
      this.owed = null;
      this.markShores(shoresOf(map, owed));
      const { surface: { area: a }, marks: { cells } } = this;
      for (const { x0, z0, x1, z1 } of this.shaded(owed, owed.uneven)) for (let z = z0 - a.z0; z < z1 - a.z0; z++) cells.fill(1, z * a.w + x0 - a.x0, z * a.w + x1 - a.x0);
      this.marked = true;
    }
    if (!this.marked) return [];
    const { rects, done } = painter.touchUp(this.marks, { until, near });
    this.marked = !done;
    return rects;
  }

  /**
   * Where the shade changes after ground rose or sank: not in the middle of a large flat area, which had none and has none.
   * @param {Uint8Array} before which cells were uneven
   */
  shaded(box, before) {
    const { map, uneven, surface: { area: a } } = this;
    const REACH = 2;
    const cells = new Uint8Array(uneven.length);
    const near = { cells, x0: Math.max(a.x0, box.x0 - 1), z0: Math.max(a.z0, box.z0 - 1), x1: Math.min(a.x1, box.x1 + 1), z1: Math.min(a.z1, box.z1 + 1) };
    for (let z = near.z0; z < near.z1; z++) {
      for (let i = (z - a.z0) * a.w + near.x0 - a.x0, end = i + near.x1 - near.x0; i < end; i++) cells[i] = before[i] | uneven[i];
    }
    // Things with a height of their own throw their shade only on ground right below them.
    for (const p of map.pieces) {
      const reach = p.y === null ? 0 : shadeReach(this.kit.piece(p.piece), p.scale);
      if (!reach) continue;
      for (let z = Math.max(near.z0, Math.floor(p.z - reach)); z < Math.min(near.z1, p.z + reach); z++) {
        for (let x = Math.max(near.x0, Math.floor(p.x - reach)); x < Math.min(near.x1, p.x + reach); x++) cells[(z - a.z0) * a.w + x - a.x0] = 1;
      }
    }
    return blocksOf(map, near, 1, REACH);
  }

  /** The cells whose shade changes because pieces came, went, moved or turned since the last time. */
  movedPieces() {
    const now = new Map(this.map.pieces.map((p) => [p.id, { ...p }]));
    const boxes = [];
    const same = (a, b) => a && b && a.piece === b.piece && a.x === b.x && a.z === b.z && a.y === b.y && a.yaw === b.yaw && a.scale === b.scale;
    for (const id of new Set([...now.keys(), ...this.known.keys()])) {
      const [before, after] = [this.known.get(id), now.get(id)];
      if (same(before, after)) continue;
      const parts = [before, after].filter(Boolean).map((p) => {
        const reach = shadeReach(this.kit.piece(p.piece), p.scale);
        return reach ? { x0: Math.floor(p.x - reach), z0: Math.floor(p.z - reach), x1: Math.ceil(p.x + reach), z1: Math.ceil(p.z + reach) } : null;
      });
      const box = mergeDirty(...parts);
      if (!box) continue;
      // Near each other (a drag), they're one job.
      const size = (b) => (b.x1 - b.x0) * (b.z1 - b.z0);
      const other = boxes.findIndex((b) => size(mergeDirty(b, box)) <= size(b) + size(box));
      if (other >= 0) boxes[other] = mergeDirty(boxes[other], box);
      else boxes.push(box);
    }
    this.known = now;
    return boxes;
  }
}
