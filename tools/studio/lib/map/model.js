/**
 * Maps: `art/maps/<id>.map.json`, what the Map Builder edits and `export.js` turns into a level.
 *
 *     const map = newMap({ id: "harbour", name: "Harbour", size: [48, 48] });
 *     const map = parseMap(text);        // throws a MapError that says what's wrong
 *     const text = stringifyMap(map);
 *
 * In memory a map is a plain object. Its big layers are typed arrays over the **whole painted area**: the
 * level's grid with `border` more cells on every side (scenery nobody can walk to). See {@link area}.
 *
 * | Layer | Per cell | What it says |
 * |---|---|---|
 * | `heights` | 4 | the ground's height at the cell's corners: NW, NE, SW, SE (the order of `walk_grid.rs`) |
 * | `paint` | 4 × 4 | which of `grounds` lies there, a quarter of a cell at a time ({@link SUB}) |
 * | `rock` | 1 | which of `cliffs` its faces are made of, where the ground drops beside it |
 * | `walk` | 1 | {@link WALK}: 0 = as the map says, 1 = blocked, 2 = open |
 * | `wet` | 1 | 0 = dry, n = under `water[n - 1]` |
 * | `cover.short`, `.tall`, `.flowers` | 1 | how thick grass and flowers grow, 0..9 |
 *
 * Over these lie the lists `raised` (paths on masonry, `raised.js`), `ramps` (`ramps.js`) and `roads` (`drawn.js`): things that change the ground
 * without touching the layers. `surface.js` says what comes out; {@link groundHeight} and {@link groundAt} ask it. `drawn` are the fences, walls
 * and hedges that are drawn as lines.
 *
 * Because every cell has corners of its own, soft hills (neighbours share their corners' heights) and cliffs
 * (they don't) are the same thing. Change the layers with `edit.js` and `water.js`; those say what changed.
 *
 * **In the file** every row of a layer is one line of text, north first, so a small edit is a small diff. Rows
 * are run-length packed: `a40b3` is forty `a` and three `b`; heights are written `0*12 1.5 1.5/2/1.5/2`,
 * meaning twelve flat cells at 0, a flat one at 1.5 and a slope (NW/NE/SW/SE). A layer that says nothing
 * anywhere is left out.
 */

import { tidyDrawn, tidyRoad, wrongWith } from "./drawn.js";
import { tidyRaised } from "./raised.js";
import { tidyRamp } from "./ramps.js";
import { surfaceOf } from "./surface.js";

export const VERSION = 1;
/** Paint samples along a cell's side. */
export const SUB = 4;
export const PX_PER_CELL = 32;
export const WALK = { auto: 0, blocked: 1, open: 2 };
/** A cell's corners, in the order of its four heights: [x, z] steps from its north-west corner. */
export const CORNERS = [[0, 0], [1, 0], [0, 1], [1, 1]];
/** The layers of plants that grow on grass by themselves. */
export const COVERS = ["short", "tall", "flowers"];
export const MAX_COVER = 9;
/** Cells along a side of the painted area, at most: more would make the ground's picture huge. */
export const MAX_SIDE = 256;

/** Something in a `.map.json` that can't be read. */
export class MapError extends Error {
  constructor(message) {
    super(message);
    this.name = "MapError";
  }
}

/**
 * @typedef {object} Piece a thing from the kit, standing on the map
 * @property {string} id its own, unique on the map
 * @property {string} piece the kit's id (`crate`)
 * @property {number} x its middle
 * @property {number} z
 * @property {number | null} y a fixed height, or `null`: it stands on the ground (see `kit.js` `restHeight`)
 * @property {number} yaw degrees; 90 turns its front from south to east
 * @property {number} scale
 */
/**
 * @typedef {object} Water a pond or stream; its cells are the layer `wet`
 * @property {string} id
 * @property {string} name
 * @property {number} level the surface's height
 * @property {number} wade cells whose ground lies deeper than this are blocked
 * @property {null | {points: [number, number][], width: number, speed: number}} flow how it runs, if it does
 */
/**
 * @typedef {object} Fall falling water: from the edge at (x, z), towards `yaw` (0 = south)
 * @property {string} id
 * @property {number} x
 * @property {number} z
 * @property {number} yaw
 * @property {number} width
 * @property {number | null} top `null`: the water (or ground) above it
 * @property {number | null} bottom `null`: the water (or ground) below it
 */

/** What a map says besides its layers, with the values a new one has. */
const SETTINGS = {
  terrain: true, scenery: null, edge: "drop", edge_depth: 10, seed: 1, max_step: 0.6, max_slope: 1.3,
};
const LISTS = ["water", "falls", "pieces", "spawners", "warps", "lamps", "npcs", "interiors"];
/** Lists that came later: left out of the file while they are empty. */
const LATER = ["raised", "ramps", "drawn", "roads"];
/** The level's own lists (`lib/level.js` describes what's in them). */
export const LEVEL_LISTS = ["spawners", "warps", "lamps", "npcs", "interiors"];

/**
 * Drops smaller than this are soft banks of the ground above. Bigger ones are rock: as a rule, what people can step up is a
 * bank. Where a drop grows along an edge, as beside a ramp, the rock comes out of the bank behind a few round stones.
 */
export const CLIFF = 0.65;

/** The painted area in cells: `{x0, z0, x1, z1, w, d}`; `x1` and `z1` are one past the last. */
export function area(map) {
  const [w, d] = [map.grid.size[0] + 2 * map.border, map.grid.size[1] + 2 * map.border];
  const [x0, z0] = [map.grid.min[0] - map.border, map.grid.min[1] - map.border];
  return { x0, z0, x1: x0 + w, z1: z0 + d, w, d };
}

/** A cell's place in the layers, or -1 outside the painted area. */
export function cellIndex(map, x, z) {
  const i = x - map.grid.min[0] + map.border;
  const j = z - map.grid.min[1] + map.border;
  const w = map.grid.size[0] + 2 * map.border;
  return i >= 0 && j >= 0 && i < w && j < map.grid.size[1] + 2 * map.border ? j * w + i : -1;
}

/** Whether a cell is on the grid the player can walk on (not the border). */
export function onGrid(map, x, z) {
  const i = x - map.grid.min[0];
  const j = z - map.grid.min[1];
  return i >= 0 && j >= 0 && i < map.grid.size[0] && j < map.grid.size[1];
}

/** The ground's height at a point, with the paths and ramps on it, blended across its cell as the game does; 0 outside the map. */
export function groundHeight(map, x, z) {
  const cx = Math.floor(x);
  const cz = Math.floor(z);
  const i = cellIndex(map, cx, cz);
  return i < 0 ? 0 : surfaceOf(map).heightIn(i, x - cx, z - cz);
}

/** The height of the map's own ground at a point, whatever lies on it: what brushes change. 0 outside the map. */
export function baseHeight(map, x, z) {
  const cx = Math.floor(x);
  const cz = Math.floor(z);
  const i = cellIndex(map, cx, cz) * 4;
  if (i < 0) return 0;
  const h = map.heights;
  const [fx, fz] = [x - cx, z - cz];
  const north = h[i] + (h[i + 1] - h[i]) * fx;
  const south = h[i + 2] + (h[i + 3] - h[i + 2]) * fx;
  return north + (south - north) * fz;
}

/** The id of the ground at a point: the paving of a path there, or what is painted. `null` outside the map. */
export const groundAt = (map, x, z) => surfaceOf(map).groundAt(x, z);

/** An id nothing else in a list has: `p1`, `p2`... */
export function freshId(list, prefix) {
  let most = 0;
  for (const { id } of list) if (id.startsWith(prefix)) most = Math.max(most, Number(id.slice(prefix.length)) || 0);
  return prefix + (most + 1);
}

function emptyLayers(map) {
  const { w, d } = area(map);
  const n = w * d;
  map.heights = new Float32Array(n * 4);
  map.paint = new Uint8Array(n * SUB * SUB);
  map.rock = new Uint8Array(n);
  map.walk = new Uint8Array(n);
  map.wet = new Uint8Array(n);
  map.cover = Object.fromEntries(COVERS.map((k) => [k, new Uint8Array(n)]));
}

/**
 * A flat, green map.
 * @param {object} options
 * @param {string} options.id also its file's and its level's name: small letters, numbers and _
 * @param {string} [options.name]
 * @param {[number, number]} [options.size] cells the player can walk on, east-west and north-south
 * @param {[number, number]} [options.min] its north-west cell; by default the map is centred on (0, 0)
 * @param {number} [options.border] cells of scenery around them
 * @param {string} [options.ground] what it's painted with
 */
export function newMap({ id, name = id, size = [48, 48], min, border = 8, ground = "grass", ...settings }) {
  const map = {
    version: VERSION,
    id,
    name,
    grid: { min: min ? [...min] : [-Math.floor(size[0] / 2), -Math.floor(size[1] / 2)], size: [...size] },
    border,
    ...SETTINGS,
    grounds: [ground],
    cliffs: ["cliff_rock"],
    music: null,
    indoor_music: null,
    player_spawn: [0, 0],
    ...settings,
  };
  map.player_spawn = settings.player_spawn ?? [map.grid.min[0] + (size[0] >> 1), map.grid.min[1] + (size[1] >> 1)];
  for (const list of [...LISTS, ...LATER]) map[list] = [];
  checkShape(map);
  emptyLayers(map);
  return map;
}

/** Whether something can be a map's id: it names files. */
export const goodId = (id) => typeof id === "string" && /^[a-z][a-z0-9_]{0,47}$/.test(id);

function checkShape(map) {
  const whole = (v) => Array.isArray(v) && v.length === 2 && v.every(Number.isInteger);
  if (!goodId(map.id)) throw new MapError(`a map's id is made of small letters, numbers and _, starting with a letter, not ${JSON.stringify(map.id)}`);
  if (!whole(map.grid?.min) || !whole(map.grid?.size)) throw new MapError("the map's grid needs a min and a size of two whole numbers");
  if (!Number.isInteger(map.border) || map.border < 0) throw new MapError("the map's border must be a whole number, 0 or more");
  const sides = map.grid.size.map((s) => s + 2 * map.border);
  if (Math.min(...map.grid.size) < 1 || Math.max(...sides) > MAX_SIDE) {
    throw new MapError(`a map can be 1 to ${MAX_SIDE} cells a side with its border, not ${sides[0]} x ${sides[1]}`);
  }
}

// ---------------------------------------------------------------- the file

const LETTERS = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";
/** How each layer's numbers are written. */
const PAINT_SIGNS = LETTERS;
const CELL_SIGNS = `.${LETTERS}`;
const WALK_SIGNS = ".#o";

function packRow(values, from, to, signs) {
  let out = "";
  for (let i = from; i < to; ) {
    let n = 1;
    while (i + n < to && values[i + n] === values[i]) n++;
    out += signs[values[i]] + (n > 1 ? n : "");
    i += n;
  }
  return out;
}

function packLayer(values, width, signs) {
  if (!values.some((v) => v !== 0)) return undefined;
  const rows = [];
  for (let i = 0; i < values.length; i += width) rows.push(packRow(values, i, i + width, signs));
  return rows;
}

function unpackLayer(rows, values, width, signs, what) {
  if (rows === undefined) return;
  if (!Array.isArray(rows) || rows.length * width !== values.length) {
    throw new MapError(`${what} has ${rows?.length ?? 0} rows instead of ${values.length / width}`);
  }
  rows.forEach((row, z) => {
    let at = z * width;
    const end = at + width;
    for (const [, sign, count] of String(row).matchAll(/([^\d])(\d*)/g)) {
      const value = signs.indexOf(sign);
      const n = count === "" ? 1 : Number(count);
      if (value < 0) throw new MapError(`${what}, row ${z + 1}: "${sign}" means nothing here`);
      if (at + n > end) throw new MapError(`${what}, row ${z + 1} is too long`);
      values.fill(value, at, at + n);
      at += n;
    }
    if (at !== end) throw new MapError(`${what}, row ${z + 1} is too short`);
  });
}

/** Heights are kept to a hundredth of a unit. */
export const round = (h) => Math.round(h * 100) / 100;
const text = (h) => String(round(h) || 0);

function packHeights(heights, width) {
  if (!heights.some((h) => h !== 0)) return undefined;
  const rows = [];
  for (let i = 0; i < heights.length; i += width * 4) {
    const cells = [];
    for (let c = i; c < i + width * 4; c += 4) {
      const [a, b, d, e] = [heights[c], heights[c + 1], heights[c + 2], heights[c + 3]];
      cells.push(a === b && a === d && a === e ? text(a) : `${text(a)}/${text(b)}/${text(d)}/${text(e)}`);
    }
    const out = [];
    for (let c = 0; c < cells.length; ) {
      let n = 1;
      while (cells[c + n] === cells[c]) n++;
      out.push(n > 1 ? `${cells[c]}*${n}` : cells[c]);
      c += n;
    }
    rows.push(out.join(" "));
  }
  return rows;
}

function unpackHeights(rows, heights, width) {
  if (rows === undefined) return;
  if (!Array.isArray(rows) || rows.length * width * 4 !== heights.length) {
    throw new MapError(`heights has ${rows?.length ?? 0} rows instead of ${heights.length / width / 4}`);
  }
  rows.forEach((row, z) => {
    let at = z * width * 4;
    const end = at + width * 4;
    for (const token of String(row).split(" ")) {
      const [cell, count = "1"] = token.split("*");
      const h = cell.split("/").map(Number);
      const n = Number(count);
      if ((h.length !== 1 && h.length !== 4) || !h.every(Number.isFinite) || !(n >= 1)) throw new MapError(`heights, row ${z + 1}: "${token}" isn't a height`);
      if (at + n * 4 > end) throw new MapError(`heights, row ${z + 1} is too long`);
      for (let i = 0; i < n; i++, at += 4) heights.set(h.length === 1 ? [h[0], h[0], h[0], h[0]] : h, at);
    }
    if (at !== end) throw new MapError(`heights, row ${z + 1} is too short`);
  });
}

/** The map as its file's text. Things take a line each, and so does a layer's row. */
export function stringifyMap(map) {
  const { w } = area(map);
  const out = {
    version: VERSION, id: map.id, name: map.name, ...(map.notes ? { notes: map.notes } : {}), grid: map.grid, border: map.border,
    ...Object.fromEntries(Object.keys(SETTINGS).map((k) => [k, map[k]])),
    music: map.music, indoor_music: map.indoor_music, player_spawn: map.player_spawn, grounds: map.grounds, cliffs: map.cliffs,
  };
  for (const list of LISTS) {
    // A `uid` only tells things apart while a tool has them open; an empty note says nothing.
    out[list] = map[list].map(({ uid, note, ...thing }) => (note ? { note, ...thing } : thing));
  }
  for (const list of LATER) if (map[list]?.length) out[list] = map[list];
  const layers = {
    heights: packHeights(map.heights, w),
    paint: packLayer(map.paint, w * SUB, PAINT_SIGNS),
    rock: packLayer(map.rock, w, CELL_SIGNS),
    walk: packLayer(map.walk, w, WALK_SIGNS),
    wet: packLayer(map.wet, w, CELL_SIGNS),
    ...Object.fromEntries(COVERS.map((k) => [`cover_${k}`, packLayer(map.cover[k], w, CELL_SIGNS)])),
  };
  for (const [key, rows] of Object.entries(layers)) if (rows) out[key] = rows;
  const lines = Object.entries(out).map(([key, value]) => {
    const isList = Array.isArray(value) && (LISTS.includes(key) || LATER.includes(key) || key in layers) && value.length > 0;
    const body = isList ? `[\n${value.map((v) => `    ${spaced(v)}`).join(",\n")}\n  ]` : spaced(value);
    return `  ${JSON.stringify(key)}: ${body}`;
  });
  return `{\n${lines.join(",\n")}\n}\n`;
}

/** JSON on one line, with room to read it. */
function spaced(value) {
  if (Array.isArray(value)) return `[${value.map(spaced).join(", ")}]`;
  if (value && typeof value === "object") {
    const parts = Object.entries(value).filter(([, v]) => v !== undefined).map(([k, v]) => `${JSON.stringify(k)}: ${spaced(v)}`);
    return `{${parts.join(", ")}}`;
  }
  return JSON.stringify(typeof value === "number" ? Math.round(value * 1e4) / 1e4 : value);
}

/**
 * Reads a `.map.json`.
 * @param {string} source
 */
export function parseMap(source) {
  let json;
  try {
    json = JSON.parse(source);
  } catch (e) {
    throw new MapError(`this isn't a map file: ${e.message}`);
  }
  if (!json || typeof json !== "object" || !json.grid) throw new MapError("this isn't a map file");
  if (json.version !== VERSION) throw new MapError(`this map was made by version ${json.version} of the builder, which this one (${VERSION}) can't read`);
  const map = {
    version: VERSION,
    id: json.id,
    name: json.name ?? json.id,
    ...(json.notes ? { notes: json.notes } : {}),
    grid: json.grid,
    border: json.border ?? 0,
    ...SETTINGS,
    ...Object.fromEntries(Object.keys(SETTINGS).filter((k) => json[k] !== undefined).map((k) => [k, json[k]])),
    grounds: json.grounds ?? ["grass"],
    cliffs: json.cliffs ?? ["cliff_rock"],
    music: json.music ?? null,
    indoor_music: json.indoor_music ?? null,
    player_spawn: json.player_spawn ?? [0, 0],
  };
  checkShape(map);
  for (const list of [...LISTS, ...LATER]) {
    if (json[list] !== undefined && !Array.isArray(json[list])) throw new MapError(`${list} should be a list`);
    map[list] = (json[list] ?? []).map((thing, i) => (LEVEL_LISTS.includes(list) ? { uid: `${list}:map-${i}`, note: "", ...thing } : { ...thing }));
  }
  for (const piece of map.pieces) Object.assign(piece, { y: piece.y ?? null, yaw: piece.yaw ?? 0, scale: piece.scale ?? 1 });
  for (const water of map.water) Object.assign(water, { name: water.name ?? "", wade: water.wade ?? DEFAULT_WADE, flow: water.flow ?? null });
  for (const fall of map.falls) Object.assign(fall, { yaw: fall.yaw ?? 0, width: fall.width ?? 3, top: fall.top ?? null, bottom: fall.bottom ?? null });
  const place = (p) => Array.isArray(p) && p.length >= 2 && p.slice(0, 2).every(Number.isFinite);
  for (const { id, points } of map.raised) {
    const good = Array.isArray(points) && points.length && points.every((p) => place(Array.isArray(p) ? p : [p?.x, p?.z]));
    if (!id || !good) throw new MapError(`the raised path ${JSON.stringify(id ?? null)} needs an id and points with x and z`);
  }
  for (const { id, from, to } of map.ramps) {
    if (!id || !place(from) || !place(to)) throw new MapError(`the ramp ${JSON.stringify(id ?? null)} needs an id, and from and to as [x, z]`);
  }
  for (const list of ["drawn", "roads"]) for (const thing of map[list]) {
    const wrong = wrongWith(list, thing);
    if (wrong) throw new MapError(wrong);
  }
  map.drawn = map.drawn.map(tidyDrawn);
  map.roads = map.roads.map(tidyRoad);
  map.raised = map.raised.map(tidyRaised);
  map.ramps = map.ramps.map(tidyRamp);
  emptyLayers(map);
  const { w } = area(map);
  unpackHeights(json.heights, map.heights, w);
  unpackLayer(json.paint, map.paint, w * SUB, PAINT_SIGNS.slice(0, map.grounds.length), "paint");
  unpackLayer(json.rock, map.rock, w, CELL_SIGNS.slice(0, map.cliffs.length), "rock");
  unpackLayer(json.walk, map.walk, w, WALK_SIGNS, "walk");
  unpackLayer(json.wet, map.wet, w, CELL_SIGNS.slice(0, map.water.length + 1), "wet");
  for (const k of COVERS) unpackLayer(json[`cover_${k}`], map.cover[k], w, CELL_SIGNS.slice(0, MAX_COVER + 1), `cover_${k}`);
  return map;
}

/** Deeper than this, water stops people. */
export const DEFAULT_WADE = 0.15;
