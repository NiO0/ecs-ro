/**
 * Grass and flowers that grow by themselves: the layers `cover.short`, `cover.tall` and `cover.flowers` as crossed cards,
 * chunk by chunk like the terrain. They stand only where grass is painted, and never in water, under things or on bridges.
 */

import { BARE, linesOf } from "./drawnrules.js";
import { underFalls } from "./falls.js";
import { sortOf, turn } from "./kit.js";
import { atPaving, atWall } from "./masonry.js";
import { MeshWriter } from "./mesh.js";
import { SUB, area, groundAt, groundHeight } from "./model.js";
import { hash, wander } from "./noise.js";
import { surfaceOf } from "./surface.js";
import { chunkBox } from "./terrain.js";

/** Plants on a cell for each step of its layer. */
const PER_STEP = 0.4;

/**
 * The textures hold several drawings side by side. `wide` and `tall` are a card's size; the material's name
 * makes it sway, and `sway_grass_tall` hides who stands in it.
 */
const KINDS = {
  short: { material: "sway_grass_short", drawings: 4, wide: 1, tall: 0.625, lean: 28, size: [0.85, 1.15], up: [0, 1, 0.18], foot: 0.62 },
  tall: { material: "sway_grass_tall", drawings: 4, wide: 1.5, tall: 1.5, lean: 28, size: [0.85, 1.15], up: [0, 1, 0.18], foot: 0.62 },
  flowers: { material: "sway_flowers", drawings: 4, wide: 1, tall: 1, lean: 25, size: [0.9, 1.15], up: [0, 1, 0.25], foot: 0.75 },
};
export const COVER_MATERIALS = Object.values(KINDS).map((k) => k.material);

/** Where nothing grows because something stands there: `(x, z) → boolean`. */
function taken(map, kit, box) {
  const rects = [];
  const drawn = linesOf(map, kit);
  for (const piece of [...map.pieces, ...drawn.built]) {
    const info = kit.piece(piece.piece);
    if (!info) continue;
    const reach = Math.hypot(...info.cells) * piece.scale + 1;
    if (piece.x + reach < box.x0 || piece.x - reach > box.x1 || piece.z + reach < box.z0 || piece.z - reach > box.z1) continue;
    // Houses and bridges cover all their cells; a tree only its trunk.
    const whole = info.floor || sortOf(info) === "Buildings";
    for (const b of whole ? [{ x: 0, z: 0, w: info.cells[0], d: info.cells[1] }] : info.blocks) rects.push({ piece, b });
  }
  const lines = [...drawn.values()].map((line) => line.field()).filter((f) => f.w && f.x0 < box.x1 && f.z0 < box.z1 && f.x0 + f.w / SUB > box.x0 && f.z0 + f.d / SUB > box.z0);
  const underLine = (x, z) => lines.some(({ x0, z0, w, d, values }) => {
    const [i, j] = [Math.round((x - x0) * SUB), Math.round((z - z0) * SUB)];
    return i >= 0 && j >= 0 && i < w && j < d && values[j * w + i] < BARE;
  });
  const falling = underFalls(map);
  return (x, z) => underLine(x, z) || falling(x, z) || rects.some(({ piece, b }) => {
    const [lx, lz] = turn((x - piece.x) / piece.scale, (z - piece.z) / piece.scale, -piece.yaw);
    return Math.abs(lx - b.x) < b.w / 2 + 0.1 && Math.abs(lz - b.z) < b.d / 2 + 0.1;
  });
}

/**
 * The plants of one chunk.
 * @returns {import("./mesh.js").Part[]} `flow` is the height over the foot, which is how far the wind bends a point
 */
export function buildCover(map, kit, cx, cz) {
  const box = chunkBox(map, cx, cz);
  const out = new MeshWriter({ flow: true });
  const a = area(map);
  const noise = wander(map.seed + 5);
  const { cover, seed } = map;
  const surface = surfaceOf(map);
  const kinds = Object.entries(KINDS);
  const layers = kinds.map(([kind]) => cover[kind]);
  const grown = surface.grounds.map((id) => kit.ground(id).edge === "tufts");
  let isTaken = null;
  for (let z = box.z0; z < box.z1; z++) {
    for (let x = box.x0; x < box.x1; x++) {
      const cell = (z - a.z0) * a.w + x - a.x0;
      if (!cover.short[cell] && !cover.tall[cell] && !cover.flowers[cell]) continue;
      const water = map.wet[cell] ? map.water[map.wet[cell] - 1].level : -Infinity;
      // Bare all over, as under a path: nothing to look at closer.
      if (surface.plain && !grownIn(surface, grown, cell)) continue;
      kinds.forEach(([kind, look], k) => {
        const want = layers[k][cell] * PER_STEP;
        if (!want) return;
        const count = Math.floor(want) + (dice(x, z, seed + 60 + k) < want % 1 ? 1 : 0);
        for (let n = 0; n < count; n++) {
          const roll = (what) => dice(x * 16 + n, z * 16 + what, seed + 70 + k);
          const [px, pz] = [x + roll(1), z + roll(2)];
          if (kit.ground(groundAt(map, px, pz)).edge !== "tufts" || atWall(surface, px, pz)) continue;
          const y = groundHeight(map, px, pz);
          if (y < water + 0.12 || atPaving(surface, px, pz, y)) continue;
          isTaken ??= taken(map, kit, box);
          if (isTaken(px, pz)) continue;
          // Flowers of a colour stand together.
          const drawing = kind === "flowers" && roll(3) < 0.75 ? Math.floor((noise(px, pz) + 1.2) * 1.7) & 3 : Math.floor(roll(4) * look.drawings);
          tuft(out.part(look.material), look, px, y - 0.03, pz, look.size[0] + roll(5) * (look.size[1] - look.size[0]), [roll(6) * 2 - 1, roll(7) * 2 - 1], drawing);
        }
      });
    }
  }
  return out.parts();
}

/** Whether a cell has a quarter where plants grow. */
function grownIn({ area: { w }, paint }, grown, cell) {
  const from = Math.floor(cell / w) * SUB * w * SUB + (cell % w) * SUB;
  for (let j = 0; j < SUB; j++) for (let i = 0; i < SUB; i++) if (grown[paint[from + j * w * SUB + i]]) return true;
  return false;
}

const dice = (x, z, seed) => hash(x, z, seed) / 4294967296;

/** Two crossed cards, each turned a little: `turns` says how far of `lean`, -1..1. */
function tuft(part, { wide, tall, lean, up, foot, drawings }, x, y, z, size, turns, drawing) {
  const [half, high] = [(wide * size) / 2, tall * size];
  const [u0, u1] = [drawing / drawings, (drawing + 1) / drawings];
  const card = (angle) => {
    const [dx, dz] = turn(half, 0, angle);
    const base = part.positions.length / 3;
    const corner = (side, h, u) => {
      MeshWriter.point(part, x + dx * side, y + h, z + dz * side, up[0], up[1], up[2], u, h ? 0 : 1);
      part.flow.push(h, 0);
      MeshWriter.shade(part, h ? 1 : foot);
    };
    corner(-1, 0, u0);
    corner(1, 0, u1);
    corner(1, high, u1);
    corner(-1, high, u0);
    part.indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  };
  card(turns[0] * lean);
  card(90 + turns[1] * lean);
}

