/**
 * The ground as meshes: the tops of the cells, and rock wherever the ground drops beside one.
 *
 *     for (const { cx, cz } of chunksOf(map)) buildChunk(map, kit, cx, cz);      // the whole map
 *     for (const { cx, cz } of chunksIn(map, dirty)) ...                         // only what an edit changed
 *
 * A **chunk** is {@link CHUNK} × {@link CHUNK} cells of the painted area. It has two objects: the floor
 * (`floor_ground_<cx>_<cz>` in the game, walked on) and the rock (`cliff_<cx>_<cz>`, with the turf that hangs
 * over its top edge). What a chunk looks like depends only on the cells in and just around it, so chunks fit
 * together however few of them are rebuilt.
 *
 * Neighbouring cells whose corners have the same height share smooth normals there: that is a hill. Where
 * they differ there's an edge: exact walls close the gap (so the ground has no holes), and in front of them,
 * if the drop is big enough, stands a rough face of rock.
 */

import { rimsUnder } from "./drawnrules.js";
import { inFall } from "./falls.js";
import { buildSteps, buildWalls, levelParts, wallPoints } from "./masonry.js";
import { CLIFF, CORNERS, area, cellIndex, groundAt, groundHeight } from "./model.js";
import { MeshWriter } from "./mesh.js";
import { hash, wander } from "./noise.js";
import { clamp, smooth } from "./shapes.js";
import { surfaceOf } from "./surface.js";

export const CHUNK = 16;
/** Cells along a side of one ground picture, at most (4096 pixels). A multiple of CHUNK. */
export const PICTURE_CELLS = 128;

/** At the sides of a rock ramp there is rock from this drop on. */
const ROCKY = 0.12;
/** Along the side of a ramp, stones lie at the foot of the rock up to this drop. */
const STONES = 2.2;
/** How far a bank reaches out: a little, and more for each unit it drops. */
const BANK = [0.08, 0.72];
/** How the sod rolls over the rock's top edge: how far out and down its points are from there. */
const SOD = [[0.06, 0.012, 0.98], [0.12, 0.06, 0.9], [0.15, 0.17, 0.76]];
/** Corners closer than this are one corner. */
const JOINED = 0.02;

// ---------------------------------------------------------------- which chunks

/** Every chunk of a map: `[{cx, cz}]`. */
export function chunksOf(map) {
  const { w, d } = area(map);
  const out = [];
  for (let cz = 0; cz * CHUNK < d; cz++) for (let cx = 0; cx * CHUNK < w; cx++) out.push({ cx, cz });
  return out;
}

/** The chunks whose meshes a change to some cells can alter. @param {{x0: number, z0: number, x1: number, z1: number}} box */
export function chunksIn(map, box, reach = 1) {
  const a = area(map);
  const from = (v) => Math.max(0, Math.floor((v - reach) / CHUNK));
  const to = (v, size) => Math.min(Math.ceil(size / CHUNK), Math.floor((v - 1 + reach) / CHUNK) + 1);
  const out = [];
  if (box.x1 <= box.x0 || box.z1 <= box.z0) return out;
  for (let cz = from(box.z0 - a.z0); cz < to(box.z1 - a.z0, a.d); cz++) {
    for (let cx = from(box.x0 - a.x0); cx < to(box.x1 - a.x0, a.w); cx++) out.push({ cx, cz });
  }
  return out;
}

/** The cells of a chunk: `{x0, z0, x1, z1}`. */
export function chunkBox(map, cx, cz) {
  const a = area(map);
  return {
    x0: a.x0 + cx * CHUNK, z0: a.z0 + cz * CHUNK,
    x1: Math.min(a.x1, a.x0 + (cx + 1) * CHUNK), z1: Math.min(a.z1, a.z0 + (cz + 1) * CHUNK),
  };
}

/** The ground's picture is cut into tiles no bigger than {@link PICTURE_CELLS}: their cells, west to east, north first. */
export function pictureTiles(map) {
  const a = area(map);
  const out = [];
  for (let z = a.z0; z < a.z1; z += PICTURE_CELLS) {
    for (let x = a.x0; x < a.x1; x += PICTURE_CELLS) {
      out.push({ x0: x, z0: z, x1: Math.min(a.x1, x + PICTURE_CELLS), z1: Math.min(a.z1, z + PICTURE_CELLS) });
    }
  }
  return out;
}

/** Which picture tile a chunk uses. */
export function tileOfChunk(map, cx, cz) {
  const across = Math.ceil(area(map).w / PICTURE_CELLS);
  return Math.floor((cz * CHUNK) / PICTURE_CELLS) * across + Math.floor((cx * CHUNK) / PICTURE_CELLS);
}

// ---------------------------------------------------------------- the shape

/** Whether a cell is folded from its north-west to its south-east corner (else the other way): along the flatter fold. */
export const foldsDown = (nw, ne, sw, se) => Math.abs(nw - se) <= Math.abs(ne - sw);

/** The height of a cell's folded surface at (fx, fz) inside it, 0..1. */
export function foldedHeight(nw, ne, sw, se, fx, fz) {
  if (foldsDown(nw, ne, sw, se)) {
    return fx > fz ? nw + (ne - nw) * fx + (se - ne) * fz : nw + (sw - nw) * fz + (se - sw) * fx;
  }
  return fx + fz < 1 ? nw + (ne - nw) * fx + (sw - nw) * fz : se + (sw - se) * (1 - fx) + (ne - se) * (1 - fz);
}

/** What lies beyond the painted area where the map ends in a drop. */
const abyss = (map, h) => Math.min(-map.edge_depth, h - 2);

/**
 * The sides of a cell. Walking from `p` to `q` the cell is on the left and `out` points right, away from it.
 * `a` and `b` are this cell's corners there, `na` and `nb` the neighbour's.
 */
const SIDES = [
  { name: "S", out: [0, 1], p: [0, 1], q: [1, 1], a: 2, b: 3, na: 0, nb: 1 },
  { name: "E", out: [1, 0], p: [1, 1], q: [1, 0], a: 3, b: 1, na: 2, nb: 0 },
  { name: "N", out: [0, -1], p: [1, 0], q: [0, 0], a: 1, b: 0, na: 3, nb: 2 },
  { name: "W", out: [-1, 0], p: [0, 0], q: [0, 1], a: 0, b: 2, na: 1, nb: 3 },
];
const S = 0;
const E = 1;
const N = 2;
const W = 3;

/** Which half of a cut cell its sides belong to (`surface.js`). */
const DOWN = [1, 0, 0, 1];
const UP = [1, 1, 0, 0];

/** Looks at a map's heights, with what lies on it, also beyond its edge. */
class Heights {
  constructor(map) {
    this.map = map;
    this.surface = surfaceOf(map);
    this.all = this.surface.heights;
    this.a = area(map);
    this.ends = map.edge === "drop";
  }
  /** The height of corner `k` of a cell; `near` is a height beside it, for what lies beyond the map. */
  at(x, z, k, near = 0) {
    const { a } = this;
    if (x >= a.x0 && x < a.x1 && z >= a.z0 && z < a.z1) return this.all[((z - a.z0) * a.w + x - a.x0) * 4 + k];
    if (this.ends) return abyss(this.map, near);
    // Land goes on at the height of the nearest cell.
    const cx = clamp(x, a.x0, a.x1 - 1);
    const cz = clamp(z, a.z0, a.z1 - 1);
    const [i, j] = CORNERS[k];
    const ki = cx === x ? i : 1 - i;
    const kj = cz === z ? j : 1 - j;
    return this.all[((cz - a.z0) * a.w + cx - a.x0) * 4 + kj * 2 + ki];
  }
  /** The same for a cell seen from one of its sides: a cut cell isn't as high everywhere. */
  beside(x, z, side, k, near = 0) {
    const cut = this.surface.cuts.size ? this.surface.cuts.get(this.surface.index(x, z)) : null;
    return cut ? cut.halves[cut.down ? DOWN[side] : UP[side]].h[k] : this.at(x, z, k, near);
  }
  /**
   * How deep the foot of a bank or rock must go that stands out to a place: down to the ground there, or it would hang in the air where
   * that falls away before it. `low` is the ground right at the edge.
   */
  foot(x, z, low) {
    const [cx, cz] = [Math.floor(x), Math.floor(z)];
    const { a } = this;
    if (cx < a.x0 || cz < a.z0 || cx >= a.x1 || cz >= a.z1) return low;
    const y = foldedHeight(this.at(cx, cz, 0), this.at(cx, cz, 1), this.at(cx, cz, 2), this.at(cx, cz, 3), x - cx, z - cz);
    return clamp(y, low - 0.7, low);
  }
  /** The lowest ground under a stone that lies at a place, `low` in its middle: on a slope it would hang on one side otherwise. */
  under(x, z, wide, low) {
    let y = low;
    for (const [i, j] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) y = Math.min(y, this.foot(x + i * wide, z + j * wide, low));
    return y;
  }
  /** Whether a grid point lies at the side of a rock ramp. */
  rocky(px, pz) {
    const { rocky } = this.surface;
    if (!rocky) return false;
    for (const [i, j] of CORNERS) {
      const k = this.surface.index(px - i, pz - j);
      if (k >= 0 && rocky[k]) return true;
    }
    return false;
  }
  /** Whether the ground of a cell reaches over `y` at the grid point (px, pz), one of its corners. */
  solid(x, z, px, pz, y) {
    return this.at(x, z, (pz - z) * 2 + (px - x), y) > y;
  }
}

/**
 * Joins the slopes of the cells that meet at a corner: the normal there, as x and z leans. Paved ground only joins paved
 * ground (`built`), so that a path's foot throws no odd light on the grass beside it.
 */
function lean(heights, x, z, k, h, built = false) {
  const [i, j] = CORNERS[k];
  const [px, pz] = [x + i, z + j];
  const { surface } = heights;
  let [sx, sz, nx, nz] = [0, 0, 0, 0];
  for (let c = 0; c < 4; c++) {
    const [ci, cj] = CORNERS[c];
    const [cx, cz] = [px - ci, pz - cj];
    const { a } = heights;
    if (cx < a.x0 || cz < a.z0 || cx >= a.x1 || cz >= a.z1) continue;
    if (!surface.plain) {
      const i = surface.index(cx, cz);
      const cut = surface.cuts.get(i);
      if (cut) {
        for (const { region, h: own } of cut.halves) {
          if (Boolean(region) !== built || !(Math.abs(own[c] - h) <= JOINED)) continue;
          if (own[c ^ 1] === own[c ^ 1]) [sx, nx] = [sx + (own[c ^ 1] - own[c]) * (ci ? -1 : 1), nx + 1];
          if (own[c ^ 2] === own[c ^ 2]) [sz, nz] = [sz + (own[c ^ 2] - own[c]) * (cj ? -1 : 1), nz + 1];
        }
        continue;
      }
      if (Boolean(surface.owner[i]) !== built) continue;
    }
    const mine = heights.at(cx, cz, c);
    if (Math.abs(mine - h) > JOINED) continue;
    sx += (heights.at(cx, cz, c ^ 1) - mine) * (ci ? -1 : 1);
    sz += (heights.at(cx, cz, c ^ 2) - mine) * (cj ? -1 : 1);
    nx++;
    nz++;
  }
  return [nx ? sx / nx : 0, nz ? sz / nz : 0];
}

/** How much of a slope the light sees. Under 1, ramps don't stand out as flat bright boards. */
const LIT_SLOPE = 0.8;

/** The kit's ground that covers most of a cell. */
export function mainGround(map, x, z) {
  const surface = surfaceOf(map);
  const a = surface.area;
  if (surface.owner?.[(z - a.z0) * a.w + x - a.x0]) return surface.regions[surface.owner[(z - a.z0) * a.w + x - a.x0] - 1].style.paving;
  const width = a.w * 4;
  const from = (z - a.z0) * 4 * width + (x - a.x0) * 4;
  const { paint, grounds } = surface;
  const first = paint[from + width + 1];
  if (paint[from + width + 2] === first && paint[from + 2 * width + 1] === first && paint[from + 2 * width + 2] === first) return grounds[first];
  const count = new Array(grounds.length).fill(0);
  let best = 0;
  for (let j = 0; j < 4; j++) for (let i = 0; i < 4; i++) count[paint[from + j * width + i]]++;
  for (let i = 1; i < count.length; i++) if (count[i] > count[best]) best = i;
  return grounds[best];
}

// ---------------------------------------------------------------- a chunk

/**
 * The meshes of one chunk. Positions are in the world; `uvs` of the grounds lie on the picture tile
 * {@link tileOfChunk} says.
 * @param {import("./kit.js").Kit} kit
 * @returns {{cx: number, cz: number, tile: number, floor: import("./mesh.js").Part[], cliff: import("./mesh.js").Part[], steps: import("./mesh.js").Part[]}}
 */
export function buildChunk(map, kit, cx, cz) {
  const parts = buildCliffs(map, kit, cx, cz).parts;
  return {
    cx, cz, tile: tileOfChunk(map, cx, cz), floor: buildFloor(map, kit, cx, cz).parts,
    cliff: parts.filter((p) => !p.steps), steps: parts.filter((p) => p.steps),
  };
}

/** Only a chunk's floor. */
export const buildFloor = (map, kit, cx, cz) => half(map, kit, cx, cz, floorParts);
/** Only a chunk's rock and the turf over it, its masonry, and the steps of its stairs: those parts say `steps`. */
export const buildCliffs = (map, kit, cx, cz) => half(map, kit, cx, cz, cliffParts);

function half(map, kit, cx, cz, build) {
  const tile = tileOfChunk(map, cx, cz);
  const parts = map.terrain ? build(map, kit, chunkBox(map, cx, cz), pictureTiles(map)[tile], new Heights(map)) : [];
  return { cx, cz, tile, parts };
}

/** The triangles of a cut cell's halves, anticlockwise from above. */
const HALVES = [[[0, 3, 1], [0, 2, 3]], [[0, 2, 1], [1, 2, 3]]];

function floorParts(map, kit, box, picture, heights) {
  const out = new MeshWriter({ colors: false });
  const { point } = MeshWriter;
  const { surface } = heights;
  const [pw, pd] = [picture.x1 - picture.x0, picture.z1 - picture.z0];
  // Cells that share a corner share its slope: worked out once.
  const across = box.x1 - box.x0 + 1;
  const known = new Float64Array(across * (box.z1 - box.z0 + 1)).fill(NaN);
  const slope = new Array(known.length);
  const corner = (part, x, z, k, h, built) => {
    const [i, j] = CORNERS[k];
    const at = (z + j - box.z0) * across + x + i - box.x0;
    const same = built ? h + 1000 : h;
    if (known[at] !== same) {
      known[at] = same;
      slope[at] = lean(heights, x, z, k, h, built);
    }
    const [lx, lz] = slope[at];
    return point(part, x + i, h, z + j, -lx * LIT_SLOPE, 1, -lz * LIT_SLOPE, (x + i - picture.x0) / pw, (z + j - picture.z0) / pd);
  };
  const landing = (region, polygon) => {
    for (const points of levelParts(region, polygon)) {
      const part = out.part(kit.ground(region.style.paving).material);
      const base = part.positions.length / 3;
      for (const [px, pz] of points) point(part, px, region.y(px, pz), pz, 0, 1, 0, (px - picture.x0) / pw, (pz - picture.z0) / pd);
      for (let n = 1; n + 1 < points.length; n++) part.indices.push(base, base + n, base + n + 1);
    }
  };
  for (let z = box.z0; z < box.z1; z++) {
    for (let x = box.x0; x < box.x1; x++) {
      let built = false;
      if (!surface.plain) {
        const i = surface.index(x, z);
        const cut = surface.cuts.get(i);
        if (cut) {
          cut.halves.forEach(({ region, h }, n) => {
            const triangle = HALVES[cut.down ? 0 : 1][n];
            if (region?.kind === "stairs") {
              landing(region, triangle.map((k) => [x + CORNERS[k][0], z + CORNERS[k][1]]));
              return;
            }
            const part = out.part(kit.ground(region ? region.style.paving : mainGround(map, x, z)).material);
            part.indices.push(...triangle.map((k) => corner(part, x, z, k, h[k], Boolean(region))));
          });
          continue;
        }
        built = Boolean(surface.owner[i]);
        const region = built ? surface.regions[surface.owner[i] - 1] : null;
        if (region?.kind === "stairs") {
          landing(region, [[x, z], [x, z + 1], [x + 1, z + 1], [x + 1, z]]); // `buildSteps` does the rest
          continue;
        }
      }
      const part = out.part(kit.ground(mainGround(map, x, z)).material);
      const base = part.positions.length / 3;
      const h = [0, 1, 2, 3].map((k) => heights.at(x, z, k));
      for (let k = 0; k < 4; k++) corner(part, x, z, k, h[k], built);
      const [nw, ne, sw, se] = [base, base + 1, base + 2, base + 3];
      if (foldsDown(...h)) part.indices.push(nw, sw, se, nw, se, ne);
      else part.indices.push(nw, sw, ne, sw, se, ne);
    }
  }
  return out.parts();
}

// ---------------------------------------------------------------- rock

/** The next (`way` 1) or previous (-1) edge along a cliff, seen at height `y`: `{x, z, side, turned}`. */
function follow(heights, x, z, side, y, way) {
  const { p, q, out } = SIDES[side];
  const [ex, ez] = way > 0 ? q : p;
  const [px, pz] = [x + ex, z + ez];
  const [fx, fz] = [(q[0] - p[0]) * way, (q[1] - p[1]) * way];
  const ahead = heights.solid(x + fx, z + fz, px, pz, y);
  if (ahead && heights.solid(x + fx + out[0], z + fz + out[1], px, pz, y)) {
    return { x: x + fx + out[0], z: z + fz + out[1], side: (side + (way > 0 ? 3 : 1)) & 3, turned: true }; // an inner corner
  }
  if (ahead) return { x: x + fx, z: z + fz, side, turned: false };
  return { x, z, side: (side + (way > 0 ? 1 : 3)) & 3, turned: true }; // an outer corner
}

/** How far along a cliff its picture looks for a corner to line up with. */
const LOOK = 5;

/**
 * Where on the rock's picture an edge starts: it goes on for one unit. Along the two sides that make a corner
 * (or a whole diagonal of corners) the picture runs on without a break; the unavoidable breaks end up in the
 * middle of straight walls, where {@link cliffParts} puts a cleft.
 */
function rockStart(heights, x, z, side, y) {
  let other = side === S || side === E ? S + E - side : N + W - side;
  let ahead = { x, z, side };
  let behind = ahead;
  for (let i = 0; i < LOOK; i++) {
    ahead = follow(heights, ahead.x, ahead.z, side, y, 1);
    if (ahead.turned) {
      other = ahead.side;
      break;
    }
    behind = follow(heights, behind.x, behind.z, side, y, -1);
    if (behind.turned) {
      other = behind.side;
      break;
    }
  }
  const [px, pz] = [x + SIDES[side].p[0], z + SIDES[side].p[1]];
  const east = side === E || other === E;
  const south = side === S || other === S;
  return (south ? px : -px) + (east ? -pz : pz);
}

/** The ground around a grid point, by cell: north-west, north-east, south-west, south-east. Beyond a map's end is none. */
function groundAround(heights, px, pz, into) {
  const { a, ends } = heights;
  for (let k = 0; k < 4; k++) {
    const [x, z] = [px - 1 + (k & 1), pz - 1 + (k >> 1)];
    into[k] = ends && (x < a.x0 || z < a.z0 || x >= a.x1 || z >= a.z1) ? -Infinity : heights.at(x, z, 3 - k);
  }
  return into;
}

/**
 * Which way is out at a grid point, from the rock into the air, for ground that reaches over `y` there.
 * `around` is what {@link groundAround} says, `west` and `north` tell where the rock's own cell lies.
 */
function outAt(around, y, west, north, into) {
  const [nw, ne, sw, se] = [around[0] > y, around[1] > y, around[2] > y, around[3] > y];
  let ox = 2 * (nw + sw - ne - se);
  let oz = 2 * (nw + ne - sw - se);
  if (nw === se && ne === sw) {
    // Two rocks touch corner to corner (or nothing is here at all): this one keeps to itself.
    ox = west ? 1 : -1;
    oz = north ? 1 : -1;
  }
  const long = Math.hypot(ox, oz) || 1;
  into[0] = ox / long;
  into[1] = oz / long;
}

/** How far a bank reaches out that drops by `tall`, where no rock shows. */
export const bankOut = (tall) => (tall < 0.01 ? 0 : BANK[0] * smooth(tall / 0.2) + BANK[1] * tall);

/**
 * How far natural rock stands out from the edge at a height. It leans back, or one looking along it from above would see no rock
 * at all; but it stays short of the middle of the cells below, where people walk.
 * @param {(x: number, z: number) => number} noise of the map
 * @param {number} low the ground at its foot
 * @param {number} tall how far it drops
 * @param {boolean} [rocky] at the side of a rock ramp, where low drops are rock too
 */
export function rockOut(noise, x, y, z, low, tall, rocky = false) {
  if (tall < (rocky ? ROCKY : CLIFF) - 1e-6) return 0;
  // Under the sod it starts upright.
  const high = Math.min(tall, 3);
  const down = clamp((high - 0.2 - (y - low)) / Math.max(0.1, high - 0.2), 0, 1);
  const rough = clamp(noise(x * 1.7 + y * 5.3 + 40, z * 1.7 + y * 3.1), -1, 1);
  const out = 0.05 + 0.4 * down ** 0.7 + 0.16 * rough * Math.min(1, down * 4);
  return Math.max(0.03, Math.min(out, 0.5) * smooth(rocky ? (tall + 0.1) / 0.8 : (tall - 0.3) / 0.7) + 0.2 * Math.min(1, tall / 2) * down ** 14);
}

/**
 * A round stone, half in the ground: a ball of six by four faces, pushed about a little.
 * @param {import("./mesh.js").Part} part of a rock material whose texture covers `tw` x `th` cells
 */
export function roundStone(part, x, y, z, wide, high, seed, tw, th) {
  const AROUND = 7;
  const base = part.positions.length / 3;
  const turn = (seed & 63) / 10;
  const rings = [[1.02, -0.25, 0.5], [1, 0.3, 0.72], [0.72, 0.78, 0.92], [0.3, 0.98, 1]];
  // The picture is laid over the stone like a cloth: it shows as far out as the way from the top is long.
  const over = [0, 0, 0, rings[3][0] * wide];
  for (let r = 2; r >= 0; r--) over[r] = over[r + 1] + Math.hypot((rings[r][0] - rings[r + 1][0]) * wide, (rings[r][1] - rings[r + 1][1]) * high);
  rings.forEach(([out, up, light], r) => {
    for (let k = 0; k < AROUND; k++) {
      const angle = turn + (k / AROUND) * Math.PI * 2;
      const bump = 0.86 + ((hash(seed, k, r) & 255) / 255) * 0.28;
      const [nx, nz] = [Math.cos(angle), -Math.sin(angle)];
      MeshWriter.point(part, x + nx * wide * out * bump, y + high * up * (0.94 + 0.06 * bump), z + nz * wide * out * bump, nx * out, up + 0.35, nz * out, (x + y + nx * over[r]) / tw, (z + nz * over[r]) / th);
      MeshWriter.shade(part, light);
    }
  });
  for (let r = 0; r + 1 < rings.length; r++) {
    for (let k = 0; k < AROUND; k++) {
      const next = (k + 1) % AROUND;
      const [a, b, c, d] = [base + r * AROUND + k, base + r * AROUND + next, base + (r + 1) * AROUND + next, base + (r + 1) * AROUND + k];
      part.indices.push(a, b, c, a, c, d);
    }
  }
  const top = base + (rings.length - 1) * AROUND;
  for (let k = 1; k + 1 < AROUND; k++) part.indices.push(top, top + k, top + k + 1);
}

/** Stones that feet have pushed aside: they lie along both sides of a painted ramp, closer together at the edges of one cut into rock. */
function besideTrails(map, kit, box, heights, writer) {
  const { surface } = heights;
  const noise = wander(map.seed + 21);
  const pebble = kit.cliff("boulder_rock");
  for (const trail of surface.trails) {
    const { x: ox, z: oz, ux, uz, long, half, kind } = trail;
    const rock = kind === "rock";
    const each = rock ? 0.62 : 0.8;
    const count = Math.floor((long - 0.4) / each);
    for (const side of [-1, 1]) {
      for (let k = 0; k <= count; k++) {
        const seed = hash(Math.round((ox + ux * k) * 8), Math.round((oz + uz * k) * 8), side * 77 + map.seed);
        // Some are missing.
        if (seed % 100 < (rock ? 62 : 42)) continue;
        const t = 0.2 + (k + 0.15 + ((seed >>> 8) & 15) / 22) * each;
        const across = side * (half + (rock ? -0.06 : 0.02) + (((seed >>> 12) & 15) / 15 - 0.5) * (rock ? 0.14 : 0.32) + (rock ? 0 : 0.14 * noise(ox + ux * t + 90, oz + uz * t)));
        const [x, z] = [ox + ux * t - uz * across, oz + uz * t + ux * across];
        if (x < box.x0 || z < box.z0 || x >= box.x1 || z >= box.z1) continue;
        const i = surface.index(Math.floor(x), Math.floor(z));
        if (surface.owner[i] || surface.cuts.has(i) || map.wet[i]) continue;
        // Not in the middle of another one.
        if (surface.trails.some((o) => o !== trail && (x - o.x) * o.ux + (z - o.z) * o.uz > -0.5 && (x - o.x) * o.ux + (z - o.z) * o.uz < o.long + 0.5 && Math.abs((x - o.x) * -o.uz + (z - o.z) * o.ux) < o.half)) continue;
        const wide = 0.1 + ((seed >>> 16) & 15) / 120 + (seed % 7 === 0 ? 0.08 : 0);
        const low = groundHeight(map, x, z);
        const y = heights.under(x, z, wide, low) - 0.03;
        roundStone(writer.part(pebble.material), x, y, z, wide, wide * 0.8 + low - y, seed, ...pebble.tile);
      }
    }
  }
}

function cliffParts(map, kit, box, picture, heights) {
  const writer = new MeshWriter();
  const { point, shade } = MeshWriter;
  const noise = wander(map.seed);
  const [pw, pd] = [picture.x1 - picture.x0, picture.z1 - picture.z0];
  const way = [0, 0];
  const around = [0, 0, 0, 0];
  const { surface } = heights;
  const rims = rimsUnder(map);

  /** Heights of the ground around a grid point: the lowest and highest that count for the cliff there. */
  const span = (px, pz, y) => {
    let [lo, hi] = [Infinity, -Infinity];
    for (const [i, j] of CORNERS) {
      const h = heights.at(px - i, pz - j, j * 2 + i, y);
      if (h < lo) lo = h;
      if (h > hi) hi = h;
    }
    return [lo, hi];
  };

  for (let z = box.z0; z < box.z1; z++) {
    for (let x = box.x0; x < box.x1; x++) {
      const walled = surface.walled?.[cellIndex(map, x, z)] ?? 0;
      for (let side = 0; side < 4; side++) {
        if (walled >> side & 1) continue;
        const { p, q, out, a, b, na, nb } = SIDES[side];
        const [ta, tb] = [heights.beside(x, z, side, a), heights.beside(x, z, side, b)];
        const [la, lb] = [heights.beside(x + out[0], z + out[1], side ^ 2, na, ta), heights.beside(x + out[0], z + out[1], side ^ 2, nb, tb)];
        const [da, db] = [ta - la, tb - lb];
        if (da <= 1e-4 && db <= 1e-4) continue;
        const [ax, az, bx, bz] = [x + p[0], z + p[1], x + q[0], z + q[1]];
        const rock = kit.cliff(map.cliffs[map.rock[cellIndex(map, x, z)]]);
        const [tw, th] = rock.tile;
        const rockPart = writer.part(rock.material);
        const middle = (ta + tb + Math.max(la, Math.min(ta, lb)) + Math.max(lb, Math.min(tb, la))) / 4;
        const start = rockStart(heights, x, z, side, middle);

        // The exact wall. Where the two edges cross, it is only the part where this side is higher.
        const wall = (x0, z0, top0, low0, x1, z1, top1, low1, u0, u1) => {
          const base = rockPart.positions.length / 3;
          const add = (wx, y, wz, u) => {
            const s = 0.7 - 0.25 * clamp((top0 - y - 3) / 7, 0, 1);
            shade(rockPart, s);
            return point(rockPart, wx, y, wz, out[0], 0.15, out[1], u / tw, -y / th);
          };
          add(x0, low0, z0, u0);
          add(x1, low1, z1, u1);
          add(x1, top1, z1, u1);
          add(x0, top0, z0, u0);
          if (top1 - low1 > 1e-4) rockPart.indices.push(base, base + 1, base + 2);
          if (top0 - low0 > 1e-4) rockPart.indices.push(base, base + 2, base + 3);
        };
        if (da > -1e-4 && db > -1e-4) wall(ax, az, ta, Math.min(la, ta), bx, bz, tb, Math.min(lb, tb), start, start + 1);
        else {
          const t = da / (da - db);
          const [mx, mz, my] = [ax + (bx - ax) * t, az + (bz - az) * t, ta + (tb - ta) * t];
          if (da > 0) wall(ax, az, ta, la, mx, mz, my, my, start, start + t);
          else wall(mx, mz, my, my, bx, bz, tb, lb, start + t, start + 1);
        }

        const drop = Math.max(da, db);
        const least = Math.min(da, db);
        const natural = rock.fringe;
        // Under the face of a wall the rock ends bare.
        const bare = natural && rims.size > 0 && rims.has(cellIndex(map, x, z) * 4 + side);
        // At the sides of a rock ramp every drop is rock, however low.
        const beside = surface.rocky ? cellIndex(map, x + out[0], z + out[1]) : -1;
        const rocky = surface.rocky && natural ? Boolean(surface.rocky[cellIndex(map, x, z)] || (beside >= 0 && surface.rocky[beside])) : false;
        const rockFrom = rocky ? ROCKY : CLIFF;
        const ground = kit.ground(groundAt(map, x + 0.5 + out[0] * 0.4, z + 0.5 + out[1] * 0.4));
        const slopes = [a, b].map((k, n) => lean(heights, x, z, k, n ? tb : ta).map((v) => -v * LIT_SLOPE));
        // Where along the edge there is rock: all of it, or only as far as the drop is high enough for it. Lower than that a point of
        // rock would lie on the grass like a thorn.
        let [from0, to0] = [0, 1];
        if (natural && drop >= rockFrom && least < rockFrom) {
          const [px, pz, top, low] = da < db ? [ax, az, ta, la] : [bx, bz, tb, lb];
          const [lo, hi] = span(px, pz, Math.min(top, low));
          const t = (rockFrom - da) / (db - da);
          if (hi - lo < rockFrom) [from0, to0] = da < db ? [t, 1] : [0, t];
        }
        const between = (t) => {
          const top = ta + (tb - ta) * t;
          return [ax + (bx - ax) * t, az + (bz - az) * t, top, Math.min(top, la + (lb - la) * t)];
        };
        if (natural && least < rockFrom) {
          // A bank of the ground above, painted like the ground just inside the edge.
          const part = writer.part(ground.material);
          const first = part.positions.length / 3;
          // Where rock comes out of it, it goes on a little and draws in behind the rock.
          const along = from0 > 0 ? [0, from0 * 0.6, from0, Math.min(1, from0 + 0.3)] : to0 < 1 ? [Math.max(0, to0 - 0.3), to0, 1 - (1 - to0) * 0.6, 1] : [0, 1];
          along.forEach((t) => {
            const [px, pz, top, low] = between(t);
            const tall = top - low;
            if (t > 0 && t < 1) [way[0], way[1]] = out;
            else {
              groundAround(heights, px, pz, around);
              outAt(around, low + Math.max(0.001, tall / 2), px !== x, pz !== z, way);
            }
            const wide = tall > rockFrom + 0.01 ? 0.04 : Math.abs(t - from0) < 1e-6 && from0 > 0 || Math.abs(t - to0) < 1e-6 && to0 < 1 ? 0.12 : bankOut(tall);
            const down1 = top - heights.foot(px + way[0] * wide, pz + way[1] * wide, low);
            const lie = [0, 1].map((k) => slopes[0][k] + (slopes[1][k] - slopes[0][k]) * t);
            for (const [o, down, s, up] of [[0, 0, 1, 1], [0.3, 0.12, 0.99, 0.95], [0.75, 0.7, 0.92, 0.8], [1, 1, 0.86, 0.9]]) {
              const [gx, gz] = [px - way[0] * wide * o * 1.4, pz - way[1] * wide * o * 1.4];
              const over = o ? 0.6 * Math.min(1, tall / 0.4) : 0;
              point(part, px + way[0] * wide * o, top - down1 * down - (o === 1 ? 0.03 : 0), pz + way[1] * wide * o, lie[0] * up + way[0] * over, up, lie[1] * up + way[1] * over,
                (clamp(gx, x + 0.03, x + 0.97) - picture.x0) / pw, (clamp(gz, z + 0.03, z + 0.97) - picture.z0) / pd);
              shade(part, s);
            }
          });
          for (let k = 0; k + 1 < along.length; k++) {
            for (let r = 0; r < 3; r++) {
              const at = first + k * 4 + r;
              part.indices.push(at + 1, at + 5, at + 4, at + 1, at + 4, at);
            }
          }
        }
        if (drop < rockFrom) continue;

        // The rough face in front of it. Its points hang on the grid points at both ends, and where they
        // are depends only on the place and the height, so that neighbours always meet.
        const rows = natural ? 2 + clamp(Math.round(drop / 0.8), 2, 13) : 1 + clamp(Math.round(drop / 1.2), 1, 9);
        // In between, natural rock has a point more: with one for each cell it would look like a plank.
        const ends = (natural ? [[from0, -1], [(from0 + to0) / 2, 0], [to0, 1]] : [[0, -1], [1, 1]]).map(([along, dir]) => {
          const [px, pz, top, low] = between(along);
          const open = along > 0 && along < 1;
          const [lo, hi] = open ? [low, top] : span(px, pz, Math.min(top, low));
          const tall = hi - lo;
          const rough = rocky || (!open && heights.rocky(px, pz));
          // Where the picture doesn't run on, the rock has a cleft.
          const mid = (top + low) / 2;
          let cleft = false;
          if (natural && !open && top - low > rockFrom) {
            const next = follow(heights, x, z, side, mid, dir);
            if (!next.turned) {
              // Seen at the height of this point, so that both edges that meet here say the same.
              const [own, other] = [rockStart(heights, x, z, side, mid), rockStart(heights, next.x, next.z, next.side, mid) - dir];
              cleft = Math.abs((((other - own) % tw) + tw * 1.5) % tw - tw / 2) > 0.01;
            }
          }
          // Against masonry the rock ends flat.
          if (surface.walled && wallPoints(surface).has(px * 4096 + pz)) cleft = true;
          const column = [];
          if (!open) groundAround(heights, px, pz, around);
          let foot = low;
          if (natural) {
            if (open) [way[0], way[1]] = out;
            else outAt(around, low + 0.001, px !== x, pz !== z, way);
            foot = heights.foot(px + way[0] * 0.45, pz + way[1] * 0.45, low);
            const far = rockOut(noise, px, foot - 0.12, pz, lo, tall, rough) * (cleft ? 0.35 : 1) + 0.04;
            foot = Math.min(foot, heights.foot(px + way[0] * far, pz + way[1] * far, low));
          }
          for (let r = 0; r <= rows; r++) {
            // From the top down; the first strip is the narrow bright lip.
            const first = Math.min(0.07, 0.2 / Math.max(0.01, top - low));
            const t = r === 0 ? 1 : natural ? (1 - first) * (1 - (r - 1) / (rows - 1)) : 1 - r / rows;
            const y = foot - 0.12 + (top - foot + 0.12) * t - (r === 0 ? (natural ? 0.05 : 0) : 0);
            if (open) [way[0], way[1]] = out;
            else outAt(around, clamp(y, low + 0.001, Math.max(low + 0.001, top - 0.001)), px !== x, pz !== z, way);
            let push;
            if (natural) {
              push = rockOut(noise, px, y, pz, lo, tall, rough);
              if (r === 0) push = 0.03;
              if (cleft) push *= 0.35;
            } else push = 0.04;
            // Built walls keep square corners.
            const square = natural ? 1 : Math.abs(way[0] * way[1]) > 0.1 ? Math.SQRT2 : 1;
            const above = clamp((y - low) / Math.min(Math.max(top - low, 0.01), 4), 0, 1);
            let s = r === 0 ? 0.8 : r === 1 ? 0.7 : 0.62 + 0.36 * above;
            if (!natural) s = r === 0 ? 0.97 : 0.62 + 0.33 * above;
            if (low <= -map.edge_depth + 0.01) s = Math.min(s, 0.95 - 0.6 * clamp((top - y - 2) / 8, 0, 1)); // down into the haze
            if (cleft) s *= 0.8;
            const v = { x: px + way[0] * push * square, y, z: pz + way[1] * push * square, ox: way[0], oz: way[1], push, up: natural ? 0.12 + 0.2 * (1 - t) : 0.1, s, t, long: -top };
            // The picture is laid along the rock, not down through it: else it would smear over its ledges.
            if (r) v.long = column[r - 1].long + (natural ? Math.hypot(v.x - column[r - 1].x, v.y - column[r - 1].y, v.z - column[r - 1].z) : column[r - 1].y - v.y);
            column.push(v);
          }
          const reach = natural ? 1 + 0.5 * clamp(noise(px * 2.3 + 7, pz * 2.3 + 60), -1, 1) : 1;
          return { column, px, pz, top, cleft, low, along, reach, rough, lo, tall, lean: [0, 1].map((k) => slopes[0][k] + (slopes[1][k] - slopes[0][k]) * along) };
        });
        for (let r = 0; r < rows * (ends.length - 1); r++) {
          const [A, B] = [ends[Math.floor(r / rows)], ends[Math.floor(r / rows) + 1]];
          const row = r % rows;
          const [c, d, e, f] = [A.column[row + 1], B.column[row + 1], B.column[row], A.column[row]]; // anticlockwise from outside
          const [ux, uy, uz] = [d.x - c.x, d.y - c.y, d.z - c.z];
          const [vx, vy, vz] = [f.x - c.x, f.y - c.y, f.z - c.z];
          let [nx, ny, nz] = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
          const long = Math.hypot(nx, ny, nz) || 1;
          [nx, ny, nz] = [nx / long, ny / long, nz / long];
          const base = rockPart.positions.length / 3;
          for (const [v, u] of [[c, start + A.along], [d, start + B.along], [e, start + B.along], [f, start + A.along]]) {
            const m = 1 / Math.hypot(v.ox, v.up, v.oz);
            point(rockPart, v.x, v.y, v.z, 0.45 * v.ox * m + 0.55 * nx, 0.45 * v.up * m + 0.55 * ny, 0.45 * v.oz * m + 0.55 * nz, u / tw, v.long / th);
            shade(rockPart, v.s);
          }
          rockPart.indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
        }

        // Round stones lie where the rock comes out of the ground, along the side of a ramp, and here and there at the foot of any cliff.
        const starts = from0 > 0 || to0 < 1;
        const roll = hash(x * 4 + side, z, map.seed + 31);
        const stone = (at, wide, away, seed, share = 0.6) => {
          const here = da + (db - da) * at;
          const [sx, sz] = [ax + (bx - ax) * at + out[0] * away, az + (bz - az) * at + out[1] * away];
          if (inFall(map, sx, sz, wide)) return;
          const low = heights.foot(sx, sz, la + (lb - la) * at);
          const y = heights.under(sx, sz, wide, low) - 0.04;
          roundStone(rockPart, sx, y, sz, wide, Math.min(here * share + la + (lb - la) * at - low, wide * 1.3) + low - y, seed, tw, th);
        };
        if (natural && starts) {
          const at = clamp(from0 > 0 ? from0 + 0.04 : to0 - 0.04, 0.05, 0.95);
          stone(at, rocky ? 0.26 : 0.36, 0.14, roll, 0.95);
          // And one in front of it, or it would look put there.
          if (!rocky && drop > 1) stone(clamp(from0 > 0 ? at + 0.3 : at - 0.3, 0.05, 0.95), 0.2 + (roll >>> 5 & 7) / 60, 0.42, roll + 501, 0.5);
        } else if (natural && (Math.abs(ta - tb) > 0.15 && least < STONES ? roll % 5 < 3 : roll % 5 === 0)) {
          const [at, wide] = [0.2 + ((roll >>> 4) & 15) / 25, 0.22 + ((roll >>> 8) & 15) / 45];
          stone(at, wide, 0.3 + wide * 0.4, roll);
          // A small one leans against the large ones.
          if (wide > 0.36) stone(at > 0.5 ? at - wide - 0.06 : at + wide + 0.06, 0.17, 0.42, roll + 977);
        }

        if (rocky && surface.rocky[cellIndex(map, x, z)]) {
          // A way cut into rock ends in a rim of rock: a low ragged kerb that people step over.
          const base = rockPart.positions.length / 3;
          for (const end of ends) {
            const [v] = end.column;
            const jag = clamp(noise(end.px * 3.1 + 20, end.pz * 3.1 + 71), -1, 1);
            const wide = 0.3 + 0.16 * jag;
            const high = (0.1 + 0.05 * clamp(noise(end.px * 2.7 + 50, end.pz * 2.7 + 5), -1, 1)) * Math.min(1, (end.top - end.low) / 0.5);
            for (const [o, up, n, s] of [[-wide, -0.05, -0.7, 0.72], [-wide * 0.7, high, -0.25, 0.95], [0, high * 0.8, 0.3, 1], [v.push + 0.02, v.y - end.top - 0.02, 0.9, 0.82]]) {
              point(rockPart, end.px + v.ox * o, end.top + up, end.pz + v.oz * o, v.ox * n, 1, v.oz * n, (start + end.along) / tw, (o * 1.3 - end.top) / th);
              shade(rockPart, s);
            }
          }
          for (let k = 0; k + 1 < ends.length; k++) {
            for (let r = 0; r < 3; r++) {
              const at = base + k * 4 + r;
              rockPart.indices.push(at + 1, at + 5, at + 4, at + 1, at + 4, at);
            }
          }
          continue;
        }

        // Else the ground goes on to the top of the rough face, painted like the ground just inside the edge. On natural rock it rolls
        // over that, so that no rock is seen above it from behind.
        const lip = writer.part(ground.material);
        const base = lip.positions.length / 3;
        const rolls = natural && !bare ? [[0, 0, 0.99], ...SOD] : [[0, 0, 0.95]];
        for (const end of ends) {
          const [v] = end.column;
          const [gx, gz] = [2 * end.px - v.x, 2 * end.pz - v.z];
          const [nx, nz] = end.lean;
          const paint = (px, pz) => [(clamp(px, x + 0.03, x + 0.97) - picture.x0) / pw, (clamp(pz, z + 0.03, z + 0.97) - picture.z0) / pd];
          point(lip, end.px, end.top, end.pz, nx, 1, nz, ...paint(end.px, end.pz));
          shade(lip, 1);
          const small = Math.min(1, (end.top - end.low) / 0.7) * end.reach;
          for (const [o, down, s] of rolls) {
            const bend = o ? 0.35 + down * 3 : 0;
            point(lip, v.x + v.ox * o * small, v.y - down * small, v.z + v.oz * o * small, nx + v.ox * bend, 1, nz + v.oz * bend, ...paint(gx - v.ox * o * 0.6, gz - v.oz * o * 0.6));
            shade(lip, s);
          }
        }
        const each = rolls.length + 1;
        for (let k = 0; k + 1 < ends.length; k++) {
          for (let r = 0; r + 1 < each; r++) {
            const at = base + k * each + r;
            lip.indices.push(at + 1, at + each + 1, at + each, at + 1, at + each, at);
          }
        }
        if (!natural || bare || ground.edge !== "tufts") continue;
        const hang = writer.part("fringe_cut");
        const from = hang.positions.length / 3;
        for (const end of ends) {
          const [v] = end.column;
          // Where the rock gets lower it hangs down less far: the blades keep their size, their upper part is under the sod.
          const long = end.along > 0 && end.along < 1 && end !== ends[1] ? 0.15 : clamp((end.top - end.low) * 0.8, 0.15, 0.9);
          // It lies on the rock, which leans back under it.
          for (const low of [0, 0.5, 1]) {
            const o = Math.max(SOD[1][0] * end.reach + 0.03, low ? rockOut(noise, end.px, end.top - low * (long - 0.05), end.pz, end.lo, end.tall, end.rough) - v.push + 0.07 : 0);
            point(hang, v.x + v.ox * o, v.y + 0.02 - low * long, v.z + v.oz * o, v.ox * 0.5, 0.9, v.oz * 0.5, (start + end.along) / 4, 1 - (1 - low) * (long / 0.9));
            shade(hang, 1 - low * 0.15);
          }
        }
        for (const at of [0, 1, 3, 4]) hang.indices.push(from + at + 1, from + at + 4, from + at + 3, from + at + 1, from + at + 3, from + at);
      }
    }
  }
  if (surface.plain) return writer.parts();
  if (surface.trails.length) besideTrails(map, kit, box, heights, writer);
  buildWalls(surface, kit, box, writer);
  const steps = new MeshWriter();
  buildSteps(surface, box, steps);
  return [...writer.parts(), ...steps.parts().map((p) => ({ ...p, steps: true }))];
}

// ---------------------------------------------------------------- beyond the map

/**
 * What the haze makes of a valley far below: tints for its green texture, near the map and at its far end, where it
 * goes over into the empty sky's grey blue (`look.rs`).
 */
const HAZE = [[0.2, 0.38, 1.3], [0.8, 0.72, 5]];

/**
 * What lies around the painted area, `reach` units further on every side: for maps whose `edge` is `"land"` the ground
 * goes on at the height of the nearest cell; for `"drop"` there is a hazy valley at the cliffs' feet. It is drawn with a
 * ground's own tiling texture.
 * @returns {import("./mesh.js").Part[]} the material is `far:<ground id>`
 */
export function buildFarLand(map, kit, reach = 60) {
  if (!map.terrain) return [];
  const drop = map.edge === "drop";
  const a = area(map);
  const heights = new Heights(map);
  const out = new MeshWriter({ colors: drop });
  const noise = wander(map.seed + 9);
  // Next to the map as fine as its cells, further out coarser. The valley also goes on a little under the cliffs.
  const steps = (lo, hi) => {
    const list = [];
    for (let v = lo - reach; v < lo; v += 6) list.push(v);
    for (let v = lo; v < hi; v += drop ? 8 : 1) list.push(v);
    for (let v = hi; v < hi + reach; v += 6) list.push(v);
    list.push(hi + reach);
    return list;
  };
  const inset = drop ? 2 : 0;
  const [xs, zs] = [steps(a.x0 + inset, a.x1 - inset), steps(a.z0 + inset, a.z1 - inset)];
  const height = (x, z, i, j) => {
    if (drop) return -map.edge_depth + 0.6 * noise((x + (i ? 0.01 : 0)) * 0.7, z * 0.7);
    const cx = clamp(x < a.x0 ? a.x0 : x >= a.x1 ? a.x1 - 1 : x, a.x0, a.x1 - 1);
    const cz = clamp(z < a.z0 ? a.z0 : z >= a.z1 ? a.z1 - 1 : z, a.z0, a.z1 - 1);
    const ki = x < a.x0 ? 0 : x >= a.x1 ? 1 : i;
    const kj = z < a.z0 ? 0 : z >= a.z1 ? 1 : j;
    return heights.at(cx, cz, kj * 2 + ki);
  };
  const within = (x, z) => x >= a.x0 + inset && x < a.x1 - inset && z >= a.z0 + inset && z < a.z1 - inset;
  /** Where a cliff runs off the map, it goes on out there: an upright face between two heights along one line. */
  const face = (part, [px, pz], [qx, qz], high, low, th, tw) => {
    if (Math.max(high[0] - low[0], high[1] - low[1]) < 1e-4) return;
    const base = part.positions.length / 3;
    const [nx, nz] = [qz - pz, px - qx];
    const long = Math.hypot(qx - px, qz - pz);
    for (const [x, z, y, u] of [[px, pz, Math.min(low[0], high[0]), 0], [qx, qz, Math.min(low[1], high[1]), long], [qx, qz, high[1], long], [px, pz, high[0], 0]]) MeshWriter.point(part, x, y, z, -nx, 0.3 * long, -nz, u / tw, -y / th);
    part.indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  };
  for (let j = 0; j + 1 < zs.length; j++) {
    for (let i = 0; i + 1 < xs.length; i++) {
      const [x, z] = [xs[i], zs[j]];
      if (within(x, z)) continue;
      const ground = drop ? groundAt(map, a.x0 + 0.1, a.z0 + 0.1) : groundAt(map, clamp(x + 0.5, a.x0, a.x1 - 0.1), clamp(z + 0.5, a.z0, a.z1 - 0.1));
      const [tw, th] = kit.ground(ground).tile;
      const part = out.part(`far:${ground}`);
      const base = part.positions.length / 3;
      for (const [ci, cj] of CORNERS) {
        const [px, pz] = [xs[i + ci], zs[j + cj]];
        MeshWriter.point(part, px, drop ? height(px, pz, 0, 0) : height(x, z, ci, cj), pz, 0, 1, 0, px / tw, pz / th);
        if (!drop) continue;
        const far = clamp(Math.hypot(Math.max(a.x0 - px, px - a.x1, 0), Math.max(a.z0 - pz, pz - a.z1, 0)) / (reach * 0.8), 0, 1);
        part.colors.push(...HAZE[0].map((c, k) => c + (HAZE[1][k] - c) * far));
      }
      part.indices.push(base, base + 2, base + 3, base, base + 3, base + 1);
      if (drop) continue;
      for (const [ci, cj] of [[1, 0], [0, 1]]) {
        const [nx, nz] = [xs[i + ci], zs[j + cj]];
        if (i + ci + 1 >= xs.length || j + cj + 1 >= zs.length || within(nx, nz)) continue;
        // The ends of the line between the two, and how high each of them is there.
        const ends = [[nx, nz], [xs[i + 1], zs[j + 1]]];
        const mine = ci ? [height(x, z, 1, 0), height(x, z, 1, 1)] : [height(x, z, 0, 1), height(x, z, 1, 1)];
        const next = ci ? [height(nx, nz, 0, 0), height(nx, nz, 0, 1)] : [height(nx, nz, 0, 0), height(nx, nz, 1, 0)];
        const [p, q] = ci ? [1, 0] : [0, 1]; // the face looks away from the higher side
        const turned = ([one, two]) => [[one, two][p], [one, two][q]];
        face(part, ends[p], ends[q], turned(mine), turned(next), th, tw);
        face(part, ends[q], ends[p], turned(next).reverse(), turned(mine).reverse(), th, tw);
      }
    }
  }
  return out.parts();
}
