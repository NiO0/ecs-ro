/**
 * The kit the Map Builder works with: `tools/studio/kit/catalog.json`, its models and the textures of its grounds.
 *
 *     const kit = await loadKit(async (path) => bytes);     // project paths, e.g. "tools/studio/kit/crate.glb"
 *     const kit = await loadKit(fetchFile);                 // in the browser
 *     kit.piece("crate")                                    // what the catalog says about it
 *     await kit.need(piecesOf(map));                        // loads their models
 *     kit.glb("crate"); kit.floors("bridge_wide_6");        // now they're here, without waiting
 */

import { eachNode, readAccessor, readGlb, transformPoint } from "../glb.js";
import { decodePng } from "../png.js";
import { dirty } from "./dirty.js";
import { bridgeIds } from "./drawnwater.js";
import { cellIndex, groundHeight } from "./model.js";
import { WALLS, feetOf, wallHeight } from "./resting.js";

export const KIT_FOLDER = "tools/studio/kit";

/**
 * The `readFile` for a page or worker of Studio: asks its server for a project file. (The kit is part of the app, so it
 * comes from there, whichever project is open.)
 * @param {string} path
 * @returns {Promise<Uint8Array>}
 */
export async function fetchFile(path) {
  const own = path.startsWith("tools/studio/");
  const address = (own ? path.slice("tools/studio".length) : `/files/${path}`).split("/").map(encodeURIComponent).join("/");
  // From a worker made of a blob, addresses need their origin.
  const reply = await fetch(new URL(address, globalThis.location?.origin));
  if (!reply.ok) throw new Error(`Couldn't read ${path} (${reply.status})`);
  return new Uint8Array(await reply.arrayBuffer());
}

/** Turns a direction or place on the ground: 90 turns south to east. @returns {[number, number]} */
export function turn(x, z, yaw) {
  const quarter = ((yaw % 360) + 360) % 360;
  if (quarter === 0) return [x, z];
  if (quarter === 90) return [z, -x];
  if (quarter === 180) return [-x, -z];
  if (quarter === 270) return [-z, x];
  const a = (yaw * Math.PI) / 180;
  return [x * Math.cos(a) + z * Math.sin(a), z * Math.cos(a) - x * Math.sin(a)];
}

/** Every kit piece a map uses, once each. @returns {string[]} */
export const piecesOf = (map) => [...new Set(map.pieces.map((p) => p.piece))];

/**
 * @param {(path: string) => Promise<Uint8Array>} readFile
 * @returns {Promise<Kit>}
 */
export async function loadKit(readFile) {
  const catalog = JSON.parse(new TextDecoder().decode(await readFile(`${KIT_FOLDER}/catalog.json`)));
  const kit = new Kit(catalog, readFile);
  await Promise.all(
    catalog.grounds.map(async (ground) => {
      kit.pictures.set(ground.id, await decodePng(await kit.bytes(ground.texture)));
    }),
  );
  latest = kit;
  // What drawn paths build of its pieces counts for the ground.
  dirty(0, 0, 0, 0, "raised");
  return kit;
}

let latest = null;
/** The kit that was loaded last, or `null`: for what follows from a map alone, but needs to know how long the bridges are. @returns {Kit | null} */
export const theKit = () => latest;

/**
 * What sort of thing a piece is: its category in the kit, "Castle" say. Variants made in Blender are all in the palette's "My pieces", and are of
 * the sort of what they were made from.
 */
export const sortOf = (info) => info?.kind ?? info?.category;

/** The id that tells what a piece looks like, where that matters ("rock_b", "dead_tree"): a variant goes by the one it was made from. */
export const modelOf = (info) => info.variantOf ?? info.id;

export class Kit {
  constructor(catalog, readFile) {
    this.catalog = catalog;
    this.readFile = readFile;
    this.pieces = new Map(catalog.pieces.map((p) => [p.id, p]));
    this.grounds = new Map(catalog.grounds.map((g) => [g.id, g]));
    this.cliffs = new Map(catalog.cliffs.map((c) => [c.id, c]));
    /** The grounds' textures as pixels: id → {width, height, data}. */
    this.pictures = new Map();
    this.files = new Map();
    this.models = new Map();
    this.walked = new Map();
    this.heads = new Map();
  }

  /** What the catalog says about a piece, or `undefined`. */
  piece(id) {
    return this.pieces.get(id);
  }

  /** A ground of the catalog. One it doesn't know counts as its first (grass). */
  ground(id) {
    return this.grounds.get(id) ?? this.catalog.grounds[0];
  }

  /** A rock of the catalog; `castle_stone:parapet` is the same rock as `castle_stone`. */
  cliff(id) {
    return this.cliffs.get(id?.split(":")[0]) ?? this.catalog.cliffs[0];
  }

  /** A project file's bytes, read once. */
  bytes(path) {
    if (!this.files.has(path)) this.files.set(path, this.readFile(path));
    return this.files.get(path);
  }

  /** Loads pieces' models, so that `glb` and `floors` have them. Unknown ones are skipped. @param {Iterable<string>} ids */
  async need(ids) {
    await Promise.all(
      [...new Set(ids)].map(async (id) => {
        const piece = this.pieces.get(id);
        if (!piece || this.models.has(id)) return;
        this.models.set(id, readGlb(await this.bytes(`${KIT_FOLDER}/${piece.file}`)));
      }),
    );
  }

  /**
   * Loads the models the walk grid and its checks can't do without: the ones people walk on, and the gates they walk through. On ground of its own
   * paths may be drawn over water at any moment, so the bridges for that are there from the start.
   */
  needFloors(map) {
    return this.need([...piecesOf(map).filter((id) => this.pieces.get(id)?.floor || this.isGate(id)), ...(map.terrain ? bridgeIds(this) : [])]);
  }

  /** Whether a piece has an opening with something solid on both sides. */
  isGate(id) {
    const info = this.pieces.get(id);
    return Boolean(info && WALLS.has(sortOf(info)) && info.blocks.length && feetOf(info).gate);
  }

  /**
   * How high a gate's opening is in its middle: to the arch, or to the sign that hangs in it. `null` for anything else, and
   * while its model isn't loaded.
   */
  headroom(id) {
    if (this.heads.has(id)) return this.heads.get(id);
    const glb = this.isGate(id) ? this.models.get(id) : null;
    if (!glb) return null;
    const head = lowestOver(glb, 0.6);
    this.heads.set(id, head);
    return head;
  }

  /** A piece's model, or `undefined` if it isn't loaded. */
  glb(id) {
    return this.models.get(id);
  }

  /**
   * The triangles of a piece that people walk on, around its own middle: 9 numbers each. `null` while its
   * model isn't loaded.
   * @returns {Float32Array | null}
   */
  floors(id) {
    if (!this.pieces.get(id)?.floor) return new Float32Array(0);
    const known = this.walked.get(id);
    if (known) return known;
    const glb = this.models.get(id);
    if (!glb) return null;
    const floors = floorTriangles(glb);
    this.walked.set(id, floors);
    return floors;
  }
}

/** The lowest thing over the middle of a model: everything less than `half` to its left and right counts. */
function lowestOver(glb, half) {
  let low = Infinity;
  eachNode(glb.json, (node, matrix) => {
    if (node.mesh === undefined) return;
    for (const { attributes, indices } of glb.json.meshes[node.mesh].primitives) {
      const points = readAccessor(glb, attributes.POSITION);
      const order = indices === undefined ? Uint32Array.from({ length: points.length / 3 }, (_, i) => i) : readAccessor(glb, indices);
      for (let t = 0; t < order.length; t += 3) {
        const at = [0, 1, 2].map((k) => transformPoint(matrix, points[order[t + k] * 3], points[order[t + k] * 3 + 1], points[order[t + k] * 3 + 2]));
        // Where the triangle's sides cross the two planes, and its corners between them.
        for (let k = 0; k < 3; k++) {
          const [a, b] = [at[k], at[(k + 1) % 3]];
          if (Math.abs(a[0]) <= half) low = Math.min(low, a[1]);
          for (const x of [-half, half]) if ((a[0] - x) * (b[0] - x) < 0) low = Math.min(low, a[1] + ((x - a[0]) / (b[0] - a[0])) * (b[1] - a[1]));
        }
      }
    }
  });
  return low;
}

/** The triangles of every `floor_*` object of a file, in its own space: 9 numbers each. */
export function floorTriangles(glb) {
  const out = [];
  eachNode(glb.json, (node, matrix) => {
    if (node.mesh === undefined || !(node.name ?? "").startsWith("floor_")) return;
    for (const { attributes, indices } of glb.json.meshes[node.mesh].primitives) {
      const points = readAccessor(glb, attributes.POSITION);
      const order = indices === undefined ? points.map((_, i) => i).subarray(0, points.length / 3) : readAccessor(glb, indices);
      for (const i of order) out.push(...transformPoint(matrix, points[i * 3], points[i * 3 + 1], points[i * 3 + 2]));
    }
  });
  return new Float32Array(out);
}

const CLIMBS = "Bridges and stairs";

/**
 * How high a piece stands. A `y` of its own is used as it is; otherwise it rests on the ground: at its middle,
 * or, for bridges and stairs, where it starts:
 * - flat bridges (they have `lay`) lie on the higher one of their two ends;
 * - stairs and climbing bridges stand on the ground in front of their low end, the south one before turning.
 *
 * Walls and gates rest on the ground under their solid parts, see `resting.js`.
 */
export function restHeight(map, kit, piece) {
  if (piece.y !== null && piece.y !== undefined) return piece.y;
  const info = kit.piece(piece.piece);
  if (WALLS.has(sortOf(info))) return wallHeight(map, info, piece);
  if (sortOf(info) !== CLIMBS || !info.floor) return groundHeight(map, piece.x, piece.z);
  const [w, d] = info.cells;
  const alongX = info.lay?.along === "x";
  /** The ground just outside an end, its highest over the piece's width. */
  const end = (way) => {
    let most = -Infinity;
    for (const across of [-0.25, 0, 0.25]) {
      const beyond = way * ((alongX ? w : d) / 2 + 0.3);
      const [dx, dz] = turn(alongX ? beyond : across * w, alongX ? across * d : beyond, piece.yaw);
      const [x, z] = [piece.x + dx * piece.scale, piece.z + dz * piece.scale];
      if (cellIndex(map, Math.floor(x), Math.floor(z)) >= 0) most = Math.max(most, groundHeight(map, x, z));
    }
    return most === -Infinity ? groundHeight(map, piece.x, piece.z) : most;
  };
  return info.lay ? Math.max(end(-1), end(1)) : end(1);
}

/**
 * Where a piece belongs when it snaps to the grid: its cells line up with the map's, whichever way it's turned.
 * @returns {{x: number, z: number}}
 */
export function snapped(kit, { piece, x, z, yaw = 0 }) {
  const [w, d] = kit.piece(piece)?.cells ?? [1, 1];
  const sideways = Math.round(yaw / 90) % 2 !== 0;
  const [cw, cd] = sideways ? [d, w] : [w, d];
  const to = (v, size) => (size % 2 ? Math.floor(v) + 0.5 : Math.round(v));
  return { x: to(x, cw), z: to(z, cd) };
}

/** Grounds in the order they lie on top of each other, lowest first. */
export function groundOrder(kit) {
  return [...kit.catalog.grounds].sort((a, b) => a.over.length - b.over.length || (a.id < b.id ? -1 : 1));
}
