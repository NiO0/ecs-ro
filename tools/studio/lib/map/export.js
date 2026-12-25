/**
 * Turns a map into a level the game loads: `<id>.glb` with everything there is to see and walk on, and
 * the model of `<id>.level.ron`.
 *
 *     const { glb, level, levelText, problems } = await exportMap(map, { readFile });
 *
 * `level` is the model of `lib/level.js` and `levelText` the same as the file's text.
 *
 * What's in the file, by the names of its objects (PLAN.md 6.1):
 * - `floor_ground_<x>_<z>`, `cliff_<x>_<z>`: the terrain, chunk by chunk, with the masonry of raised paths; `floor_steps_<x>_<z>`: the
 *   steps of their stairs; `floor_outer`: land beyond the map;
 * - `water_<id>`, `waterfall_<id>`: the map's own water;
 * - `sway_grass_tall_<x>_<z>` and the like: what grows by itself;
 * - kit pieces under their own names, further copies as `crate_2`, `crate_3`... (a second inn becomes `inn2_...`, so that
 *   opening one roof leaves the other alone);
 * - the bridges that drawn paths need, in the same way;
 * - `drawn_<line>_<n>`: drawn fences, walls and hedges (`drawn.js`), a stretch or a gate each.
 * - `col_<n>`: boxes over exactly the cells {@link WalkGrid} shows as blocked.
 *
 * The lamps and rooms that belong to pieces are added to the level's own.
 */

import { GlbBuilder, readGlb, yawRotation } from "../glb.js";
import { check, newInterior, newLamp, newLevel, newNpc, newSpawner, newWarp } from "../level.js";
import { buildCover } from "./cover.js";
import { builtPieces, drawnParts } from "./drawn.js";
import { pilesOf } from "./drawnpiles.js";
import { bridgeIds } from "./drawnwater.js";
import { GroundPainter } from "./groundpaint.js";
import { loadKit, piecesOf, restHeight, turn } from "./kit.js";
import { WALK, area } from "./model.js";
import { buildChunk, buildFarLand, chunksOf } from "./terrain.js";
import { WHY, WalkGrid, checkMap, turnedArea } from "./walkgrid.js";
import { FALL_MATERIALS, fallParts, waterSurface } from "./water.js";

/** How the first line of a built level's file starts. Files without it are never overwritten. */
export const MADE_BY = "Made by the Map Builder";

/** Whether a `.level.ron` was built from a map (and may be built anew). */
export const isBuilt = (text) => text.replace(/^\uFEFF/, "").startsWith(`// ${MADE_BY}`);

/** What a built level's file says about itself. */
export const headerOf = (map) =>
  `${MADE_BY} (tools/studio) from art/maps/${map.id}.map.json.\nChange the map there: this file and ${map.id}.glb are written anew every time it's exported.` + (map.notes ? `\n\n${map.notes}` : "");

/** Texture files of the materials the builder makes itself, besides grounds and cliffs. */
const TEXTURES = "art/textures";
/** Clamped, so the picture's edges don't take on the colours of the opposite side. */
const PICTURE_SAMPLER = { magFilter: 9728, minFilter: 9984, wrapS: 33071, wrapT: 33071 };

/**
 * @param {object} map
 * @param {object} options
 * @param {(path: string) => Promise<Uint8Array>} options.readFile project files
 * @param {import("./kit.js").Kit} [options.kit] one that's already loaded
 * @param {object} [options.catalog] the server's catalog (`/api/catalog`), to check names of mobs, sprites and dialogues
 * @returns {Promise<{glb: Uint8Array, level: object, levelText: string, problems: {severity: string, message: string, where: string, cell?: number[]}[],
 *   stats: {triangles: number, objects: number, materials: number, bytes: number}}>}
 */
export async function exportMap(map, { readFile, kit, catalog }) {
  kit ??= await loadKit(readFile);
  await kit.need([...piecesOf(map), ...bridgeIds(kit)]);
  const problems = [];
  const scenery = map.scenery ? readGlb(await readFile(map.scenery)) : null;
  const grid = new WalkGrid(map, kit, scenery);
  const out = new GlbBuilder({ name: map.id, generator: "ECS RO Map Builder" });
  const materials = new Materials(out, kit);

  // ---- a level it stands on
  // Its own boxes stay, unless a cell they block was opened by hand: then all are made anew.
  const reopened = scenery && grid.base.blocked.some((b, i) => b && map.walk[mapCell(map, grid, i)] === WALK.open);
  if (scenery) out.merge(scenery, { only: (name) => !(reopened && name.startsWith("col_")) });

  // ---- the ground
  if (map.terrain) {
    const painter = new GroundPainter(map, kit);
    painter.paint();
    const pictures = [];
    for (let i = 0; i < painter.tiles.length; i++) {
      const name = `${map.id}_ground${i ? `_${i + 1}` : ""}`;
      pictures.push(out.texture(await painter.png(i), { name, sampler: PICTURE_SAMPLER }));
    }
    for (const { cx, cz } of chunksOf(map)) {
      const { tile, floor, cliff, steps } = buildChunk(map, kit, cx, cz);
      const at = `${cx}_${cz}`;
      const material = async (name) => (name.startsWith("ground_") ? materials.painted(name, pictures[tile]) : materials.plain(name));
      await addMesh(out, `floor_ground_${at}`, floor, material);
      await addMesh(out, `cliff_${at}`, cliff, material);
      await addMesh(out, `floor_steps_${at}`, steps, material);
    }
    await addMesh(out, "floor_outer", buildFarLand(map, kit), (name) => materials.tiled(name.slice(4)));
    for (const { cx, cz } of chunksOf(map)) {
      for (const part of buildCover(map, kit, cx, cz)) await addMesh(out, `${part.material}_${cx}_${cz}`, [part], (name) => materials.plain(name));
    }
  }

  // ---- water
  for (let i = 0; i < map.water.length; i++) {
    const surface = waterSurface(map, i);
    if (surface) await addMesh(out, surface.name, [surface], (name) => materials.plain(name));
  }
  for (const fall of map.falls) {
    const parts = fallParts(map, fall, kit);
    const at = { translation: [fall.x, 0, fall.z], ...(fall.yaw ? { rotation: yawRotation(fall.yaw) } : {}) };
    // Everything called `waterfall` runs down in the game: the stones of a spring are a thing of their own.
    const runs = ({ material }) => material in FALL_MATERIALS;
    await addMesh(out, `waterfall_${fall.id}`, parts.filter(runs), (name) => materials.plain(name), at);
    await addMesh(out, `spring_${fall.id}`, parts.filter((p) => !runs(p)), (name) => materials.plain(name), at);
  }

  // ---- drawn fences and walls: an object for each stretch, so that only what hides the player fades
  for (const { id } of map.drawn ?? []) {
    for (const [i, parts] of drawnParts(map, kit, id).entries()) await addMesh(out, `drawn_${id}_${i + 1}`, parts, (name) => materials.plain(name));
  }

  // ---- what the bridges of paths stand on in deep water
  for (const [id, parts] of pilesOf(map, kit)) await addMesh(out, `piles_${id}`, parts, (name) => materials.plain(name));

  // ---- things
  const lamps = map.lamps.map((l) => ({ ...l }));
  const interiors = map.interiors.map((i) => ({ ...i }));
  const copies = new Map();
  for (const piece of [...map.pieces, ...builtPieces(map, kit)]) {
    const info = kit.piece(piece.piece);
    if (!info) continue; // checkMap says so
    const n = (copies.get(piece.piece) ?? 0) + 1;
    copies.set(piece.piece, n);
    const y = restHeight(map, kit, piece);
    // Copies of a room get a name of their own from the start, for the names that open its roof.
    const prefix = info.interior && n > 1 ? `${info.id}${n}` : info.id;
    const rename = info.interior ? (name) => name.replace(info.id, prefix) : (name) => (n > 1 ? `${name}_${n}` : name);
    out.place(kit.glb(piece.piece), { translation: [piece.x, y, piece.z], rotation: yawRotation(piece.yaw), scale: [piece.scale, piece.scale, piece.scale], rename });
    const place = ([lx, ly, lz]) => {
      const [dx, dz] = turn(lx * piece.scale, lz * piece.scale, piece.yaw);
      return [piece.x + dx, y + ly * piece.scale, piece.z + dz].map((v) => Math.round(v * 100) / 100 + 0);
    };
    const lamp = ({ at, color, intensity, range }) => ({ position: place(at), color: [...color], intensity, range });
    lamps.push(...info.lights.map(lamp));
    if (!info.interior) continue;
    const { name, area: room, cutaway, camera, height, sun, ambient, lamps: inside } = info.interior;
    if (piece.yaw % 90 || piece.x % 1 || piece.z % 1 || piece.scale !== 1) {
      problems.push({ severity: "error", where: `pieces:${piece.id}`, message: `${info.name} must stand on whole cells, turned by a quarter, at its own size: its room is made of cells`, cell: [Math.floor(piece.x), Math.floor(piece.z)] });
    }
    const yaw = (((camera.yaw + piece.yaw + 180) % 360) + 360) % 360 - 180;
    interiors.push({ name: n > 1 ? `${name} ${n}` : name, area: turnedArea(room, piece), cutaway: cutaway.map((c) => c.replace(info.id, prefix)), camera: { ...camera, yaw }, height, sun, ambient });
    lamps.push(...inside.map(lamp));
  }

  // ---- where nobody walks
  const box = boxMesh(out);
  let count = 0;
  for (const { x, z, w, d, low, high } of blockBoxes(map, grid, reopened)) {
    out.node({ name: `col_${reopened || !scenery ? count : `map_${count}`}`, mesh: box(), translation: [x + w / 2, (low + high) / 2, z + d / 2].map(short), scale: [w, short(high - low), d] });
    count++;
  }

  // ---- the level
  const file = newLevel({
    id: map.id,
    note: headerOf(map),
    name: map.name,
    grid: { min: [...map.grid.min], size: [...map.grid.size] },
    max_step: map.max_step,
    music: map.music,
    indoor_music: map.indoor_music,
    player_spawn: [...map.player_spawn],
    spawners: map.spawners.map((s) => newSpawner(plain(s))),
    warps: map.warps.map((w) => newWarp(plain(w))),
    lamps: lamps.map((l) => newLamp(plain(l))),
    npcs: map.npcs.map((n) => newNpc(plain(n))),
    interiors: interiors.map((i) => newInterior(plain(i))),
  });
  const level = file.model;

  problems.push(...checkMap(map, kit, grid));
  const objects = out.json.nodes.map((n) => n.name ?? "");
  for (const { severity, message, where } of check(level, catalog, { path: levelPath(map.id), glb: true, objects })) problems.push({ severity, message, where: pathText(where) });
  const glb = out.write();
  const { json } = out;
  const drawn = (mesh) => json.meshes[mesh].primitives.reduce((sum, p) => sum + json.accessors[p.indices].count / 3, 0);
  const stats = { triangles: json.nodes.reduce((sum, n) => sum + (n.mesh === undefined || n.name?.startsWith("col_") ? 0 : drawn(n.mesh)), 0), objects: json.nodes.length, materials: json.materials.length, bytes: glb.length };
  return { glb, level, levelText: file.write(level), problems, stats };
}

export const levelFolder = (id) => `assets/levels/${id}`;
export const levelPath = (id) => `${levelFolder(id)}/${id}.level.ron`;
export const levelGlbPath = (id) => `${levelFolder(id)}/${id}.glb`;
export const mapPath = (id) => `art/maps/${id}.map.json`;

/** `["npcs", 2, "sprite"]` as `npcs[2].sprite`. */
const pathText = (where) => (Array.isArray(where) ? where.reduce((text, step) => (typeof step === "number" ? `${text}[${step}]` : text ? `${text}.${step}` : step), "") : String(where ?? ""));
const plain = ({ uid, ...thing }) => structuredClone(thing);
const short = (v) => Math.round(v * 1000) / 1000 + 0;

/** The place in the map's layers of a cell of the walk grid. */
function mapCell(map, grid, i) {
  const a = area(map);
  return (Math.floor(i / grid.w) + grid.z0 - a.z0) * a.w + (i % grid.w) + grid.x0 - a.x0;
}

async function addMesh(out, name, parts, material, place = {}) {
  if (!parts.length) return;
  const primitives = [];
  for (const { material: called, positions, normals, uvs, flow, colors, indices } of parts) {
    const attributes = { POSITION: positions, NORMAL: normals, TEXCOORD_0: uvs, ...(flow ? { TEXCOORD_1: flow } : {}), ...(colors ? { COLOR_0: colors } : {}) };
    primitives.push({ material: await material(called), attributes, indices });
  }
  out.node({ name, mesh: out.mesh(name, primitives), ...place });
}

/** Materials as the kit's own files say them, so that both share one. */
class Materials {
  constructor(out, kit) {
    this.out = out;
    this.kit = kit;
  }

  /** One of `art/textures`, or a cliff of the catalog; its name says how it is drawn. */
  async plain(name) {
    const cliff = this.kit.catalog.cliffs.find((c) => c.material === name);
    const path = cliff ? cliff.texture : `${TEXTURES}/${name}.png`;
    const file = path.split("/").pop().replace(/\.png$/, "");
    const index = this.out.texture(await this.kit.bytes(path), { name: file });
    const wet = name === "water" || name in FALL_MATERIALS;
    const cut = name.endsWith("_cut") || name.startsWith("sway_");
    return this.out.material({
      name, ...(cut ? { alphaMode: "MASK", doubleSided: true } : {}),
      pbrMetallicRoughness: { baseColorTexture: { index }, metallicFactor: 0, ...(wet ? { roughnessFactor: 0.25 } : {}) },
    });
  }

  /** Ground with the map's own picture on it. */
  painted(name, index) {
    return this.out.material({ name, pbrMetallicRoughness: { baseColorTexture: { index }, metallicFactor: 0 } });
  }

  /** Ground with its plain texture, for land far off. */
  async tiled(id) {
    const ground = this.kit.ground(id);
    const index = this.out.texture(await this.kit.bytes(ground.texture), { name: ground.texture.split("/").pop().replace(/\.png$/, "") });
    return this.out.material({ name: ground.material, pbrMetallicRoughness: { baseColorTexture: { index }, metallicFactor: 0 } });
  }
}

/** A box of size 1 for all `col_` objects. They're never drawn. */
function boxMesh(out) {
  let mesh;
  return () => {
    if (mesh !== undefined) return mesh;
    const [positions, normals, indices] = [[], [], []];
    for (const [axis, side] of [[0, 1], [0, -1], [1, 1], [1, -1], [2, 1], [2, -1]]) {
      const base = positions.length / 3;
      for (const [u, v] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
        const p = [0, 0, 0];
        p[axis] = side / 2;
        p[(axis + 1) % 3] = (u * side) / 2;
        p[(axis + 2) % 3] = v / 2;
        positions.push(...p);
        normals.push(...[0, 1, 2].map((k) => (k === axis ? side : 0)));
      }
      indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
    }
    const material = out.material({ name: "collision" });
    mesh = out.mesh("col_unit_box", [{ material, attributes: { POSITION: new Float32Array(positions), NORMAL: new Float32Array(normals), TEXCOORD_0: new Float32Array((positions.length / 3) * 2) }, indices }]);
    return mesh;
  };
}

/**
 * Boxes that block exactly the blocked cells of a grid, as few as is easily done.
 * @param {boolean} all also the cells the scenery blocks with boxes of its own
 * @returns {{x: number, z: number, w: number, d: number, low: number, high: number}[]}
 */
export function blockBoxes(map, grid, all = true) {
  const { w, d, why, x0, z0 } = grid;
  const open = new Uint8Array(w * d);
  for (let i = 0; i < open.length; i++) open[i] = why[i] !== WHY.free && (all || why[i] !== WHY.scenery) ? 1 : 0;
  const out = [];
  for (let z = 0; z < d; z++) {
    for (let x = 0; x < w; x++) {
      if (!open[z * w + x]) continue;
      let wide = 1;
      while (x + wide < w && open[z * w + x + wide]) wide++;
      let deep = 1;
      const full = (row) => {
        for (let i = 0; i < wide; i++) if (!open[row * w + x + i]) return false;
        return true;
      };
      while (z + deep < d && full(z + deep)) deep++;
      let [low, high] = [Infinity, -Infinity];
      for (let j = 0; j < deep; j++) {
        for (let i = 0; i < wide; i++) {
          open[(z + j) * w + x + i] = 0;
          const h = grid.height(x0 + x + i, z0 + z + j);
          low = Math.min(low, h);
          high = Math.max(high, h);
        }
      }
      out.push({ x: x0 + x, z: z0 + z, w: wide, d: deep, low: low - 0.3, high: high + 2 });
    }
  }
  return out;
}

