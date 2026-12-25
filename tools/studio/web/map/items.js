/**
 * Everything on a map that can be chosen, moved, copied and taken away: pieces, people, monster areas, warps, lamps, rooms, water,
 * waterfalls, paths, drawn fences and walls, and where the player starts. Each has a **key**: its kind and its id, `"pieces p12"`.
 */

import {
  DRAWN, addDrawn, addFall, addPiece, addRaised, addRamp, addRoad, dirty as dirtyBox, everything, familyOf, freshId, groundHeight, mergeDirty, moveDrawn, onGrid, pieceRegion, removeDrawn, removeFall, removePieces,
  removeRaised, removeRamp, removeRoad, removeWater, routeOf, turnedArea, updateDrawn, updateFall, updatePiece, updateRaised, updateRamp, updateRoad,
} from "/lib/map/index.js";
import { courseFor } from "/lib/map/drawncourse.js";
import { lengthOf, movePath, platformBox } from "./built.js";
import { freshUid } from "/lib/schema.js";
import { mobLook } from "./people.js";

export const keyOf = ({ kind, id }) => `${kind} ${id}`;
export const partsOfKey = (key) => {
  const at = key.indexOf(" ");
  return { kind: key.slice(0, at), id: key.slice(at + 1) };
};
export const kindOf = (key) => key.slice(0, key.indexOf(" "));
/** Whether two waterfalls fall through each other: the same way down, and not beside each other. */
export function inEachOther(a, b) {
  if (Math.abs(((((a.yaw - b.yaw) % 360) + 540) % 360) - 180) > 50) return false;
  const yaw = (a.yaw * Math.PI) / 180;
  const [dx, dz] = [b.x - a.x, b.z - a.z];
  const [along, across] = [dx * Math.cos(yaw) - dz * Math.sin(yaw), dx * Math.sin(yaw) + dz * Math.cos(yaw)];
  return Math.abs(along) < (a.width + b.width) / 2 - 0.25 && Math.abs(across) < 1.2;
}
/** The level's own lists: their things have a `uid`, the map's an `id`. */
const LEVEL_KINDS = new Set(["npcs", "spawners", "warps", "lamps", "interiors"]);
export const START = "player_spawn ";

export const NAMES = {
  pieces: ["Piece", "pieces", "house"], npcs: ["Person", "people", "person"], spawners: ["Monsters", "monster areas", "monster"], warps: ["Warp", "warps", "door"], lamps: ["Lamp", "lamps", "lamp"],
  interiors: ["Room", "rooms", "house"], water: ["Water", "waters", "water"], falls: ["Waterfall", "waterfalls", "water"], roads: ["Path", "paths", "path"], drawn: ["Fence or wall", "fences and walls", "fence"], raised: ["Raised path", "raised paths", "raised"], ramps: ["Ramp", "ramps", "ramp"], player_spawn: ["Player start", "player starts", "target"],
};

/** The thing itself, or undefined if it's gone. */
export function find(map, key) {
  const { kind, id } = partsOfKey(key);
  if (kind === "player_spawn") return { cell: map.player_spawn };
  const list = map[kind];
  return LEVEL_KINDS.has(kind) ? list?.find((t) => t.uid === id) : list?.find((t) => t.id === id);
}

/** Every key there is, or those of some kinds. */
export function allKeys(map, kinds = ["pieces", "npcs", "spawners", "warps", "lamps", "interiors", "roads", "drawn", "raised", "ramps", "water", "falls", "player_spawn"]) {
  return kinds.flatMap((kind) => (kind === "player_spawn" ? [START] : (map[kind] ?? []).map((t) => `${kind} ${LEVEL_KINDS.has(kind) ? t.uid : t.id}`)));
}

/** Its middle on the ground. @returns {{x: number, z: number} | null} */
export function placeOf(map, key) {
  const thing = find(map, key);
  if (!thing) return null;
  switch (kindOf(key)) {
    case "npcs": case "warps": case "player_spawn": return { x: thing.cell[0] + 0.5, z: thing.cell[1] + 0.5 };
    case "spawners": return { x: thing.center[0] + 0.5, z: thing.center[1] + 0.5 };
    case "lamps": return { x: thing.position[0], z: thing.position[2] };
    case "interiors": return { x: thing.area.min[0] + thing.area.size[0] / 2, z: thing.area.min[1] + thing.area.size[1] / 2 };
    case "water": return waterMiddle(map, thing);
    // Its first point: on the grid of its cells, whatever its width.
    case "raised": return { x: thing.points[0].x, z: thing.points[0].z };
    case "roads": case "drawn": return { x: thing.points[0][0], z: thing.points[0][1] };
    case "ramps": return { x: thing.from[0], z: thing.from[1] };
    default: return { x: thing.x, z: thing.z };
  }
}

/** Whether something is a path or ramp, which is made of points. */
export const isBuiltWay = (key) => ["raised", "ramps"].includes(kindOf(key));
/** Whether something is a line that was drawn: a path on the ground, a fence, hedge or wall. */
export const isDrawn = (key) => ["roads", "drawn"].includes(kindOf(key));
/** The places that say where something lies: one, or a path's points. */
export function placesOf(map, key) {
  const thing = find(map, key);
  if (isDrawn(key)) return thing.points.map(([x, z]) => ({ x, z }));
  if (!isBuiltWay(key)) return [placeOf(map, key)];
  return thing.from ? [thing.from, thing.to].map(([x, z]) => ({ x, z })) : thing.points;
}

function waterMiddle(map, water) {
  const box = waterBox(map, water);
  return box ? { x: (box.x0 + box.x1) / 2, z: (box.z0 + box.z1) / 2 } : null;
}
/** The cells a body of water covers, as a box. */
export function waterBox(map, water) {
  const n = map.water.indexOf(water) + 1;
  const w = map.grid.size[0] + 2 * map.border;
  let box = null;
  map.wet.forEach((v, i) => {
    if (v !== n) return;
    const [x, z] = [(i % w) + map.grid.min[0] - map.border, Math.floor(i / w) + map.grid.min[1] - map.border];
    if (!box) box = { x0: x, z0: z, x1: x + 1, z1: z + 1 };
    else Object.assign(box, { x0: Math.min(box.x0, x), z0: Math.min(box.z0, z), x1: Math.max(box.x1, x + 1), z1: Math.max(box.z1, z + 1) });
  });
  return box;
}

/** The box around something, to look at it. */
export function boxOf(map, kit, key) {
  const thing = find(map, key);
  if (!thing) return null;
  const kind = kindOf(key);
  if (kind === "water") return waterBox(map, thing);
  if (kind === "interiors") return { x0: thing.area.min[0], z0: thing.area.min[1], x1: thing.area.min[0] + thing.area.size[0], z1: thing.area.min[1] + thing.area.size[1] };
  if (isDrawn(key)) {
    const { box } = courseFor(thing);
    const half = (kind === "roads" ? thing.width : DRAWN[thing.kind].thick) / 2;
    return { x0: box.x0 - half, z0: box.z0 - half, x1: box.x1 + half, z1: box.z1 + half };
  }
  if (isBuiltWay(key)) {
    const all = thing.from ? placesOf(map, key) : routeOf(thing);
    const wide = (p, i) => (p.pad?.[i] ?? thing.width) / 2;
    return { x0: Math.min(...all.map((p) => p.x - wide(p, 0))), z0: Math.min(...all.map((p) => p.z - wide(p, 1))), x1: Math.max(...all.map((p) => p.x + wide(p, 0))), z1: Math.max(...all.map((p) => p.z + wide(p, 1))) };
  }
  const { x, z } = placeOf(map, key);
  const reach = kind === "pieces" ? (Math.max(kit.piece(thing.piece)?.size[0] ?? 1, kit.piece(thing.piece)?.size[2] ?? 1) / 2) * thing.scale : kind === "spawners" ? thing.radius + 0.5 : 1;
  return { x0: x - reach, z0: z - reach, x1: x + reach, z1: z + reach };
}

/** How to call it and what it looks like. @returns {{name: string, detail: string, icon: string, thumb?: any}} */
export function describe(map, kit, catalog, key) {
  const kind = kindOf(key);
  const thing = find(map, key);
  const [name, , icon] = NAMES[kind];
  if (!thing) return { name: `${name} (gone)`, detail: "", icon };
  const cell = (c) => c.join(", ");
  const levelName = (ref) => catalog.levels.find((l) => l.ref === ref)?.name ?? (ref || "nowhere yet");
  switch (kind) {
    case "pieces": {
      const info = kit.piece(thing.piece);
      return { name: info?.name ?? thing.piece, detail: `${Math.round(thing.x * 10) / 10}, ${Math.round(thing.z * 10) / 10}`, icon, thumb: info ? pieceThumb(info) : { icon: "warning" } };
    }
    case "npcs": return { name: thing.name || "Nobody yet", detail: cell(thing.cell), icon, thumb: catalog.sprites.find((s) => s.ref === thing.sprite) ?? { icon } };
    case "spawners": return { name: `${thing.count} x ${mobLook(catalog, thing.mob)?.name ?? (thing.mob || "no monster yet")}`, detail: cell(thing.center), icon, thumb: catalog.sprites.find((s) => s.ref === mobLook(catalog, thing.mob)?.who.body) ?? { icon } };
    case "warps": return { name: `Warp to ${levelName(thing.to)}`, detail: cell(thing.cell), icon };
    case "lamps": return { name, detail: `${Math.round(thing.position[0] * 10) / 10}, ${Math.round(thing.position[2] * 10) / 10}`, icon };
    case "interiors": return { name: thing.name || name, detail: thing.area.size.join(" x "), icon };
    case "water": return { name: thing.name || name, detail: thing.flow ? "runs" : "still", icon };
    case "falls": return { name, detail: `${Math.round(thing.x)}, ${Math.round(thing.z)}`, icon };
    case "roads": return { name: thing.name || name, detail: `${Math.round(courseFor(thing).long)} long`, icon, thumb: groundThumb(kit.ground(thing.ground)) };
    case "drawn": {
      const { name: kindName, piece } = DRAWN[thing.kind];
      const info = kit.piece(piece);
      return { name: thing.name || kindName, detail: `${Math.round(courseFor(thing).long)} long`, icon, thumb: info ? pieceThumb(info) : { icon } };
    }
    case "raised": {
      const box = platformBox(thing);
      return box ? { name: thing.name || "Platform", detail: `${box.x1 - box.x0} x ${box.z1 - box.z0}`, icon: "platform" } : { name: thing.name || name, detail: `${Math.round(lengthOf(thing))} long`, icon };
    }
    case "ramps": return { name: thing.name || { earth: "Earth ramp", rock: "Rock ramp", stone: thing.climb === "stairs" ? "Stone stairs" : "Stone ramp" }[thing.kind], detail: `${Math.round(thing.to[0])}, ${Math.round(thing.to[1])}`, icon };
    default: return { name, detail: cell(thing.cell), icon };
  }
}

/** An own piece has another picture whenever its model changes, and the browser would go on showing the one it has. */
export const pieceThumb = (info) => ({ src: `/kit/${info.thumb.replace(/^\/kit\//, "")}${info.made ? `?${info.made}` : ""}` });

/** A bit of a ground's texture. */
export const groundThumb = (ground) => ({ src: ground.texture.replace(/^tools\/studio\/kit\//, "/kit/"), rect: [0, 0, 64, 64] });

/** Pieces that belong together as one: those with the same `group`. */
export function withGroups(map, keys) {
  const groups = new Set([...keys].filter((k) => kindOf(k) === "pieces").map((k) => find(map, k)?.group).filter(Boolean));
  if (!groups.size) return [...new Set(keys)];
  return [...new Set([...keys, ...map.pieces.filter((p) => groups.has(p.group)).map((p) => `pieces ${p.id}`)])];
}

export const isLocked = (map, key) => Boolean(find(map, key)?.locked);

// ---------------------------------------------------------------- changing them

/**
 * Puts something at another place. @param {{x: number, z: number, yaw?: number, y?: number | null}} to
 * @returns {import("/lib/map/dirty.js").Dirty | null}
 */
export function put(map, key, to) {
  const thing = find(map, key);
  if (!thing) return null;
  const { kind, id } = partsOfKey(key);
  const cell = [Math.floor(to.x), Math.floor(to.z)];
  switch (kind) {
    case "pieces": return updatePiece(map, id, { x: to.x, z: to.z, ...(to.yaw === undefined ? {} : { yaw: to.yaw }), ...(to.y === undefined ? {} : { y: to.y }) });
    case "falls": return updateFall(map, id, { x: to.x, z: to.z, ...(to.yaw === undefined ? {} : { yaw: to.yaw }) });
    case "raised": case "ramps": {
      const at = placeOf(map, key);
      return movePath(map, id, to.x - at.x, to.z - at.z);
    }
    case "roads": case "drawn": {
      const at = placeOf(map, key);
      return moveDrawn(map, kind, id, ([x, z]) => [x + to.x - at.x, z + to.z - at.z]);
    }
    case "npcs": case "warps": thing.cell = cell; return null;
    case "player_spawn": map.player_spawn = cell; return null;
    case "spawners": thing.center = cell; return null;
    case "interiors": thing.area = { ...thing.area, min: [Math.round(to.x - thing.area.size[0] / 2), Math.round(to.z - thing.area.size[1] / 2)] }; return null;
    case "lamps": {
      const [x, y, z] = thing.position;
      const up = y - (map.terrain ? groundHeight(map, x, z) : 0);
      const round = (v) => Math.round(v * 100) / 100;
      thing.position = [round(to.x), round((map.terrain ? groundHeight(map, to.x, to.z) : 0) + up), round(to.z)];
      return null;
    }
    default: return null;
  }
}

/** Water can't be moved; its cells are part of the ground. */
export const canMove = (map, key) => kindOf(key) !== "water" && !isLocked(map, key);
export const canCopy = (key) => !["water", "player_spawn"].includes(kindOf(key));
export const canRemove = (map, key) => kindOf(key) !== "player_spawn" && !isLocked(map, key);

/** Takes things away. */
export function remove(map, keys) {
  const dirt = [];
  const pieces = [];
  for (const key of keys) {
    const { kind, id } = partsOfKey(key);
    if (!canRemove(map, key)) continue;
    if (kind === "pieces") pieces.push(id);
    else if (kind === "falls") dirt.push(removeFall(map, id));
    else if (kind === "raised") dirt.push(removeRaised(map, id));
    else if (kind === "ramps") dirt.push(removeRamp(map, id));
    else if (kind === "roads") dirt.push(removeRoad(map, id));
    else if (kind === "drawn") dirt.push(removeDrawn(map, id));
    else if (kind === "water") dirt.push(removeWater(map, id));
    else map[kind] = map[kind].filter((t) => t.uid !== id);
  }
  if (pieces.length) dirt.push(removePieces(map, pieces));
  return mergeDirty(...dirt);
}

/** Copies of things, to put down later or elsewhere: plain data. */
export const copyOf = (map, keys) => keys.filter(canCopy).map((key) => ({ kind: kindOf(key), thing: structuredClone(find(map, key)) })).filter((c) => c.thing);

/**
 * Puts copies down, moved by (dx, dz).
 * @param {{kind: string, thing: object}[]} copies
 * @returns {{keys: string[], dirty: import("/lib/map/dirty.js").Dirty | null}}
 */
export function paste(map, copies, dx, dz) {
  const keys = [];
  const dirt = [];
  const groups = new Map();
  for (const { kind, thing } of copies) {
    if (kind === "pieces") {
      const { piece, dirty } = addPiece(map, { ...thing, x: thing.x + dx, z: thing.z + dz });
      if (thing.group) {
        if (!groups.has(thing.group)) groups.set(thing.group, freshGroup(map, groups.size));
        piece.group = groups.get(thing.group);
      }
      keys.push(`pieces ${piece.id}`);
      dirt.push(dirty);
    } else if (kind === "falls") {
      const { fall, dirty } = addFall(map, { ...thing, x: thing.x + dx, z: thing.z + dz });
      keys.push(`falls ${fall.id}`);
      dirt.push(dirty);
    } else if (kind === "raised" || kind === "ramps") {
      const made = kind === "raised" ? addRaised(map, structuredClone(thing)) : addRamp(map, structuredClone(thing));
      const { id } = made.raised ?? made.ramp;
      keys.push(`${kind} ${id}`);
      dirt.push(made.dirty, movePath(map, id, dx, dz));
    } else if (kind === "roads" || kind === "drawn") {
      const made = (kind === "roads" ? addRoad : addDrawn)(map, structuredClone(thing));
      const { id } = made.road ?? made.drawn;
      keys.push(`${kind} ${id}`);
      dirt.push(made.dirty, moveDrawn(map, kind, id, ([x, z]) => [x + dx, z + dz]));
    } else {
      const made = { ...structuredClone(thing), uid: freshUid(kind) };
      map[kind] = [...map[kind], made];
      const key = `${kind} ${made.uid}`;
      const at = placeOf(map, key);
      put(map, key, { x: at.x + dx, z: at.z + dz });
      keys.push(key);
    }
  }
  return { keys, dirty: mergeDirty(...dirt) };
}

export const freshGroup = (map, more = 0) => {
  let most = 0;
  for (const { group } of map.pieces) if (group) most = Math.max(most, Number(group.slice(1)) || 0);
  return `g${most + 1 + more}`;
};

/** Adds something to one of the level's lists. @returns {string} its key */
export function addToLevel(map, kind, thing) {
  map[kind] = [...map[kind], thing];
  return `${kind} ${thing.uid}`;
}

/** Changes fields of anything. @returns {import("/lib/map/dirty.js").Dirty | null} */
export function update(map, key, fields) {
  const { kind, id } = partsOfKey(key);
  if (kind === "pieces") return updatePiece(map, id, fields);
  if (kind === "falls") return updateFall(map, id, fields);
  if (kind === "raised") return updateRaised(map, id, fields);
  if (kind === "ramps") return updateRamp(map, id, fields);
  if (kind === "roads") return updateRoad(map, id, fields);
  if (kind === "drawn") return updateDrawn(map, id, fields);
  if (kind === "player_spawn") {
    map.player_spawn = fields.cell;
    return null;
  }
  Object.assign(find(map, key), structuredClone(fields));
  if (kind !== "water") return null;
  const { x0, z0, x1, z1 } = everything(map);
  return dirtyBox(x0, z0, x1, z1, "water");
}

/** The room a piece brings, in the map's cells. */
export const roomOf = (kit, piece) => (kit.piece(piece.piece)?.interior ? turnedArea(kit.piece(piece.piece).interior.area, piece) : null);

export { familyOf, freshId, onGrid, pieceRegion };
