/**
 * Placing many pieces at once: woods, rocks, flower beds and fences. Every choice comes from a seed, so the same call
 * always gives the same map.
 */

import { mergeDirty } from "./dirty.js";
import { addPiece } from "./edit.js";
import { area, cellIndex, groundAt, groundHeight } from "./model.js";
import { randomFrom } from "./noise.js";
import { roomAmong } from "./standing.js";
import { isUnder } from "./water.js";

/** A tree's foot, and a little more. */
const AROUND = [[0, 0], [-0.8, 0], [0.8, 0], [0, -0.8], [0, 0.8], [-0.6, -0.6], [0.6, -0.6], [-0.6, 0.6], [0.6, 0.6]];

/** The pieces that are variants of one thing: `familyOf(kit, "tree_green")`. A piece's own id gives just that piece. */
export function familyOf(kit, name) {
  const all = kit.catalog.pieces.filter((p) => p.family === name).map((p) => p.id);
  return all.length ? all : kit.piece(name) ? [name] : [];
}

/**
 * Scatters pieces over a shape.
 * @param {object} options
 * @param {string[]} options.pieces kit ids to choose from; one that's listed twice comes twice as often
 * @param {import("./shapes.js").Shape} options.shape where (negative inside)
 * @param {{x0: number, z0: number, x1: number, z1: number}} [options.box] where to look; the whole map by default
 * @param {number} [options.gap] how far apart they stand at least, middle to middle
 * @param {number} [options.density] 0..1: how full it gets
 * @param {[number, number]} [options.scale] from, to
 * @param {boolean} [options.turn] turned at random (true) or all facing south
 * @param {string[]} [options.on] only on these grounds
 * @param {(x: number, z: number) => boolean} [options.where] another rule
 * @param {boolean} [options.wet] also in water (for reeds and rocks)
 * @param {number} [options.keepOff] how far to stay from pieces that are already there, middle to middle
 * @param {import("./kit.js").Kit} [options.kit] with it, nothing grows into the houses, walls and other things there
 * @returns {{pieces: import("./model.js").Piece[], dirty: import("./dirty.js").Dirty | null}}
 */
export function scatter(map, { pieces, shape, box = area(map), gap = 3, density = 1, scale = [1, 1], turn = true, on, where, wet = false, keepOff = 1.5, kit = null, seed = map.seed }) {
  const random = randomFrom(seed);
  const made = [];
  const size = gap / Math.SQRT2;
  const taken = new Map();
  const others = map.pieces.map((p) => [p.x, p.z]);
  const hasRoom = kit && roomAmong(map, kit, box);
  const tries = Math.ceil((((box.x1 - box.x0) * (box.z1 - box.z0)) / (gap * gap)) * 9 * density);
  for (let t = 0; t < tries; t++) {
    // Every try takes the same number of dice, whatever comes of it.
    const [x, z, which, angle, big] = [box.x0 + random() * (box.x1 - box.x0), box.z0 + random() * (box.z1 - box.z0), random(), random(), random()];
    if (shape(x, z) >= 0 || cellIndex(map, Math.floor(x), Math.floor(z)) < 0) continue;
    const [i, j] = [Math.floor(x / size), Math.floor(z / size)];
    let free = true;
    for (let dj = -2; dj <= 2 && free; dj++) {
      for (let di = -2; di <= 2 && free; di++) {
        const other = taken.get(`${i + di},${j + dj}`);
        if (other && Math.hypot(other[0] - x, other[1] - z) < gap) free = false;
      }
    }
    if (!free || others.some(([ox, oz]) => Math.hypot(ox - x, oz - z) < keepOff)) continue;
    if (on && !on.includes(groundAt(map, x, z))) continue;
    if (where && !where(x, z)) continue;
    // Not over the edge of a cliff, nor with a foot in the water.
    const h = groundHeight(map, x, z);
    if (AROUND.some(([dx, dz]) => Math.abs(groundHeight(map, x + dx, z + dz) - h) > 0.7 || (!wet && isUnder(map, x + dx, z + dz)))) continue;
    const piece = {
      piece: pieces[Math.floor(which * pieces.length)], x: Math.round(x * 100) / 100, z: Math.round(z * 100) / 100,
      yaw: turn ? Math.floor(angle * 72) * 5 : 0, scale: Math.round((scale[0] + big * (scale[1] - scale[0])) * 100) / 100,
    };
    if (hasRoom && !hasRoom(piece)) continue;
    taken.set(`${i},${j}`, [x, z]);
    made.push(addPiece(map, piece));
  }
  return { pieces: made.map((m) => m.piece), dirty: mergeDirty(...made.map((m) => m.dirty)) };
}

/**
 * Lays pieces that join end to end (fences, walls, hedges: those with `lay` in the catalog) from one point to another,
 * longest first. Lines run along x or z; a slanted one is snapped to the nearer.
 * @param {string} family `fence`, `low_wall`, `castle_wall`, `hedge`, `palisade`...
 * @returns {{pieces: import("./model.js").Piece[], dirty: import("./dirty.js").Dirty | null}}
 */
export function layLine(map, kit, family, [ax, az], [bx, bz]) {
  const parts = kit.catalog.pieces.filter((p) => p.lay && (p.family === family || p.id === family)).sort((a, b) => b.lay.length - a.lay.length);
  if (!parts.length) return { pieces: [], dirty: null };
  const alongX = Math.abs(bx - ax) >= Math.abs(bz - az);
  const [from, to] = alongX ? [Math.min(ax, bx), Math.max(ax, bx)] : [Math.min(az, bz), Math.max(az, bz)];
  const made = [];
  for (let at = Math.round(from), left = Math.round(to) - at; left > 0; ) {
    const part = parts.find((p) => p.lay.length <= left);
    if (!part) break;
    const middle = at + part.lay.length / 2;
    const yaw = (part.lay.along === "x") === alongX ? 0 : 90;
    made.push(addPiece(map, { piece: part.id, x: alongX ? middle : ax, z: alongX ? az : middle, yaw }));
    at += part.lay.length;
    left -= part.lay.length;
  }
  return { pieces: made.map((m) => m.piece), dirty: mergeDirty(...made.map((m) => m.dirty)) };
}
