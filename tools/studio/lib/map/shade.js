/**
 * The soft shade painted into the ground: at the foot of cliffs, around houses and under trees. It is worked out four
 * times per cell and blended between, by a rule that only looks at what is near, so any part can be done alone.
 */

import { linesOf } from "./drawnrules.js";
import { modelOf, sortOf, turn } from "./kit.js";
import { SUB, area, cellIndex, groundHeight } from "./model.js";
import { wander } from "./noise.js";
import { clamp, smooth } from "./shapes.js";
import { surfaceOf } from "./surface.js";

const FOOT = { reach: 1.6, strength: 0.4, least: 0.7 };
const WALL = { reach: 1.25, strength: 0.26 };
const CROWN = 0.22;
/** A worn way: darker along its sides, and across it low steps that feet have trodden, one for each unit or so. */
const TRAIL = { side: 0.12, wide: 0.55, step: 0.15, each: 1.1 };
/** Things that throw no shade: they're thin, or hang on something, or carry people over water. */
const NONE = new Set(["Bridges and stairs", "Waterfalls"]);

/** What a piece shades: `{radius}` of a disc under it, or its blocks. */
export function pieceShade(info) {
  if (!info || NONE.has(sortOf(info))) return null;
  if (sortOf(info) === "Trees" && !modelOf(info).startsWith("dead_")) return info.blocks.length && info.size[1] > 2 ? { radius: Math.max(info.size[0], info.size[2]) * 0.46, strength: CROWN } : { boxes: info.blocks };
  if (sortOf(info) === "Plants and rocks") return info.blocks.length ? { radius: Math.max(info.blocks[0].w, info.blocks[0].d) * 0.95, strength: CROWN } : null;
  return info.blocks.length ? { boxes: info.blocks } : null;
}

/** How far from a piece's middle its shade can reach. */
export function shadeReach(info, scale = 1) {
  const shade = pieceShade(info);
  if (!shade) return 0;
  if (shade.radius) return shade.radius * 1.3 * scale;
  return Math.max(0, ...shade.boxes.map((b) => Math.hypot(Math.abs(b.x) + b.w / 2, Math.abs(b.z) + b.d / 2))) * scale + WALL.reach;
}

/**
 * The shade (0 = none, 1 = black) at the points of a lattice of quarter cells, from the box's north-west corner on:
 * `{w, d, values}` with (x1 - x0) * 4 + 1 values a row.
 * @param {{x0: number, z0: number, x1: number, z1: number}} box in cells
 */
export function shadeField(map, kit, box) {
  const w = (box.x1 - box.x0) * SUB + 1;
  const d = (box.z1 - box.z0) * SUB + 1;
  const values = new Float32Array(w * d);
  const mix = (i, s) => (values[i] = 1 - (1 - values[i]) * (1 - s));
  /** Calls `visit(index, x, z)` for the lattice points in a rectangle. */
  const points = (x0, z0, x1, z1, visit) => {
    const [i0, i1] = [Math.max(0, Math.ceil((x0 - box.x0) * SUB)), Math.min(w - 1, Math.floor((x1 - box.x0) * SUB))];
    const [j0, j1] = [Math.max(0, Math.ceil((z0 - box.z0) * SUB)), Math.min(d - 1, Math.floor((z1 - box.z0) * SUB))];
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) visit(j * w + i, box.x0 + i / SUB, box.z0 + j / SUB);
  };

  if (map.terrain) {
    const foot = new Float32Array(w * d);
    const a = area(map);
    const surface = surfaceOf(map);
    const h = surface.heights;
    const edge = (x0, z0, x1, z1, top, low, wall, far = null) => {
      if (top - low < FOOT.least) return;
      const strength = FOOT.strength * Math.min(1, (top - low) / 1.4);
      points(x0 - FOOT.reach, z0 - FOOT.reach, x1 + FOOT.reach, z1 + FOOT.reach, (i, x, z) => {
        const s = strength * smooth(1 - (far ? far(x, z) : Math.hypot(Math.max(x0 - x, x - x1, 0), Math.max(z0 - z, z - z1, 0))) / FOOT.reach);
        if (s <= foot[i]) return;
        // Only the low side lies in the shade. A point on the edge itself counts for the high side, or a dark line would run along
        // the top; the rock's foot covers the ground there anyway. Under a path's masonry it counts for the low side.
        let height = wall ? Infinity : -Infinity;
        for (const ex of [-0.05, 0.05]) {
          for (const ez of [-0.05, 0.05]) {
            if (cellIndex(map, Math.floor(x + ex), Math.floor(z + ez)) >= 0) height = Math[wall ? "min" : "max"](height, groundHeight(map, x + ex, z + ez));
          }
        }
        if (height < top - 0.5) foot[i] = s;
      });
    };
    const reach = Math.ceil(FOOT.reach);
    const cuts = surface.cuts.size > 0;
    /** Whether a path's masonry stands between a cell and the next one. (Built edges have a foot that covers the ground, like rock.) */
    const walled = (i, next) => Boolean(surface.owner?.[i] || surface.owner?.[next]);
    /** The height of the ground along one side of a cell. */
    const middle = (x, z, side) => {
      const { a: one, b: two } = surface.side(x, z, side);
      return (one + two) / 2;
    };
    for (let z = Math.max(a.z0, box.z0 - reach); z < Math.min(a.z1, box.z1 + reach); z++) {
      for (let x = Math.max(a.x0, box.x0 - reach); x < Math.min(a.x1, box.x1 + reach); x++) {
        const i = ((z - a.z0) * a.w + x - a.x0) * 4;
        if (x + 1 < a.x1) {
          const [mine, other] = cuts ? [middle(x, z, 1), middle(x + 1, z, 3)] : [(h[i + 1] + h[i + 3]) / 2, (h[i + 4] + h[i + 6]) / 2];
          edge(x + 1, z, x + 1, z + 1, Math.max(mine, other), Math.min(mine, other), walled(i / 4, i / 4 + 1));
        }
        if (z + 1 < a.z1) {
          const n = i + a.w * 4;
          const [mine, other] = cuts ? [middle(x, z, 0), middle(x, z + 1, 2)] : [(h[i + 2] + h[i + 3]) / 2, (h[n] + h[n + 1]) / 2];
          edge(x, z + 1, x + 1, z + 1, Math.max(mine, other), Math.min(mine, other), walled(i / 4, n / 4));
        }
        const cut = cuts ? surface.cuts.get(i / 4) : null;
        if (!cut) continue;
        const [one, two] = cut.halves.map(({ h: own }) => (cut.down ? own[0] + own[3] : own[1] + own[2]) / 2);
        const [ax, sx] = cut.down ? [x, 1] : [x + 1, -1];
        edge(x, z, x + 1, z + 1, Math.max(one, two), Math.min(one, two), true, (px, pz) => {
          const t = clamp(((px - ax) * sx + pz - z) / 2, 0, 1);
          return Math.hypot(px - ax - t * sx, pz - z - t);
        });
      }
    }
    for (let i = 0; i < values.length; i++) values[i] = foot[i];

    const noise = surface.trails.length ? wander(map.seed + 12) : null;
    for (const { x: ox, z: oz, ux, uz, long, half } of surface.trails) {
      const [ex, ez] = [ox + ux * long, oz + uz * long];
      points(Math.min(ox, ex) - half, Math.min(oz, ez) - half, Math.max(ox, ex) + half, Math.max(oz, ez) + half, (i, x, z) => {
        const [px, pz] = [x - ox, z - oz];
        const t = px * ux + pz * uz;
        const across = Math.abs(px * -uz + pz * ux);
        if (t < 0 || t > long || across > half) return;
        const ends = smooth(Math.min(t, long - t) / 0.8);
        mix(i, TRAIL.side * smooth((across - half + TRAIL.wide) / TRAIL.wide) * ends);
        // Steps bend a little and are broken off here and there.
        const way = (t + 0.5 * noise(x * 0.9 + 30, z * 0.9) - 0.18 * (across / half) ** 2) / TRAIL.each;
        const step = 1 - Math.abs(way - Math.floor(way) - 0.5) * (TRAIL.each / 0.3);
        if (step > 0) mix(i, TRAIL.step * step * ends * clamp(0.75 + 0.9 * noise(x * 1.3 + 70, z * 1.3 + 9), 0, 1));
      });
    }
  }

  // Drawn fences and walls shade as the kit's do.
  for (const line of linesOf(map, kit).values()) {
    const field = line.field();
    if (!field.w) continue;
    const [i0, j0] = [(field.x0 - box.x0) * SUB, (field.z0 - box.z0) * SUB];
    for (let j = Math.max(0, j0); j < Math.min(d, j0 + field.d); j++) {
      for (let i = Math.max(0, i0); i < Math.min(w, i0 + field.w); i++) {
        const near = field.values[(j - j0) * field.w + i - i0];
        if (near < WALL.reach) mix(j * w + i, WALL.strength * smooth(1 - near / WALL.reach));
      }
    }
  }

  for (const piece of map.pieces) {
    const info = kit.piece(piece.piece);
    const reach = shadeReach(info, piece.scale);
    if (!reach || piece.x + reach < box.x0 || piece.x - reach > box.x1 || piece.z + reach < box.z0 || piece.z - reach > box.z1) continue;
    // What stands on a table, a roof or a bridge doesn't shade the ground.
    if (piece.y !== null && Math.abs(piece.y - groundHeight(map, piece.x, piece.z)) > 1) continue;
    const { radius, strength, boxes } = pieceShade(info);
    if (radius) {
      const r = radius * piece.scale;
      points(piece.x - reach, piece.z - reach, piece.x + reach, piece.z + reach, (i, x, z) => mix(i, strength * smooth(1.25 - Math.hypot(x - piece.x, (z - piece.z) * 1.15) / r)));
      continue;
    }
    // A house's blocks together, so that they don't shade each other's corners twice.
    points(piece.x - reach, piece.z - reach, piece.x + reach, piece.z + reach, (i, x, z) => {
      const [lx, lz] = turn((x - piece.x) / piece.scale, (z - piece.z) / piece.scale, -piece.yaw);
      let near = Infinity;
      for (const b of boxes) near = Math.min(near, Math.hypot(Math.max(Math.abs(lx - b.x) - b.w / 2, 0), Math.max(Math.abs(lz - b.z) - b.d / 2, 0)));
      const s = WALL.strength * smooth(1 - (near * piece.scale) / WALL.reach);
      if (s > 0) mix(i, s);
    });
  }
  return { w, d, values };
}

