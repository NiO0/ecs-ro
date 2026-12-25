/**
 * A character project as plain data: `art/characters/<id>/character.json` (DESIGN.md 7). The pictures are apart from it:
 * cels by layer and frame (see `cel.js`), kept in one PNG per layer (`atlas.js`).
 *
 * ```
 * { version, name,
 *   canvas: { width, height, ground: [x, y] },        // the point on the ground between the feet
 *   rig: { preset, body, palette, parts, drawn } | null, // what the posable body is drawn from; null: no body, only pictures.
 *                                                     // `drawn`: what the frames were last drawn from
 *   ramps: [{ id, name, colours: ["#rrggbb"] }],
 *   animations: [{ id, views, fps, looping, hit_frame, frames: [{ id, pose, anchors: { SW: Anchors } }] }],
 *   headless,                                         // true: drawn without a head, the game puts one of its own on. Left out otherwise
 *   layers: [Layer],                                  // the body everyone shares
 *   costumes: [Costume],
 *   export }                                          // see `export.js`; costumes have their own
 *
 * Layer:   { id, name, kind, z, group, hidden, locked, opacity, part, side, covers, guide, print }
 *   kind   "rig" (drawn by the rig, hand paint kept on top of it), "paint", "mask" (hides pixels of the body's
 *          layers it `covers`), "ref" (only to look at)
 *   z      the order, low is behind. The body is 0, the head 10, clothes from 100
 *   group  "body", "head" (left out where the game puts its own head) or "weapon" (left out where the game draws it)
 *   part, side   which of the rig's parts it shows, and which half: "front" or "back"
 *   guide  for "ref": what it shows, "rig" or a sheet of the game, so that new animations get its pictures too
 *   print  fingerprint of the rig's drawing: tells whether another program changed the file
 * Costume: { id, name, layers, parts, hide: [ids of the body's layers], z: { id: z }, bald, drawn, detached, of, recolour, export }
 *   A costume lies over the body's layers. `detached`: it has its own copy of them. `of`: it shows another costume
 *   in other colours (`recolour: [{ from: [...], to: [...], body }]`) and has no layers itself. `bald`: it brings its own
 *   hair, and the body's doesn't show.
 * Anchors: { neck: {x, y}, handR: {x, y, angle, behind}, handL, moved: ["neck"], held, head }
 *   on the canvas, between pixels. `moved` were put by hand: the rig leaves them. `held` and `head` say which picture
 *   of the weapon or head sheet to show, and how far from the hand or neck: { frame, flip, behind, dx, dy }
 * ```
 * A frame's picture in one view goes by the key `<frame id>/<view>`.
 */

import { DIRECTIONS } from "../level.js";

export { DIRECTIONS };

/** The views drawn for each set, in the game's strip order. The rig draws `One` from SW. */
export const VIEW_LISTS = { One: ["SW"], Two: ["SW", "NW"], Five: ["S", "SW", "W", "NW", "N"], Eight: DIRECTIONS };
export const VIEW_NAMES = { S: "Front", SW: "Front left", W: "Left", NW: "Back left", N: "Back", NE: "Back right", E: "Right", SE: "Front right" };

/** Animations the game asks for, with words for people. */
export const GAME_ANIMATIONS = {
  idle: "Standing",
  walk: "Walking",
  sit: "Sitting",
  stance: "Ready to fight",
  attack: "Attack: dagger or fist",
  attack_sword: "Attack: sword",
  attack_rod: "Attack: rod",
  attack_bow: "Attack: bow",
  cast: "Casting a spell",
  hurt: "Hurt",
  dead: "Defeated",
};

export const VERSION = 1;
export const keyOf = (frameId, view) => `${frameId}/${view}`;
export const splitKey = (key) => key.split("/");

/** A project with nothing in it. */
export const newProject = (fields = {}) => ({
  version: VERSION,
  name: "New character",
  canvas: { width: 128, height: 128, ground: [64, 116] },
  rig: null,
  ramps: [],
  animations: [],
  layers: [],
  costumes: [],
  export: null,
  ...fields,
});
export const newLayer = (fields) => ({ id: "", name: "Layer", kind: "paint", z: 100, group: "body", ...fields });
export const newCostume = (fields) => ({ id: "", name: "Costume", layers: [], parts: [], hide: [], z: {}, ...fields });

// ---- Reading and writing ------------------------------------------------------------------------------

/** Reads a `character.json`. What an older or hand-edited file lacks is filled in; what can't be understood is an error. */
export function readProject(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch (e) {
    throw new Error(`This character's file can't be read: ${e.message}`);
  }
  if (!data || typeof data !== "object" || !Array.isArray(data.animations)) throw new Error("This isn't a character made here: it has no animations.");
  if (data.version > VERSION) throw new Error("This character was made with a newer Studio.");
  const model = newProject(data);
  model.canvas = { ...newProject().canvas, ...data.canvas };
  if (model.rig) model.rig = { preset: "woman", body: {}, palette: {}, parts: [], ...model.rig };
  model.layers = model.layers.map(newLayer);
  model.costumes = model.costumes.map((c) => newCostume({ ...c, layers: (c.layers ?? []).map(newLayer) }));
  for (const a of model.animations) {
    a.views = VIEW_LISTS[a.views] ? a.views : "Five";
    a.fps ??= 8;
    a.looping ??= true;
    a.hit_frame ??= null;
    a.frames ??= [];
  }
  const seen = new Set();
  for (const id of [...allLayers(model).map((l) => l.id), ...model.costumes.map((c) => `costume ${c.id}`), ...model.animations.flatMap((a) => [`animation ${a.id}`, ...a.frames.map((f) => `frame ${f.id}`)])]) {
    if (!id || seen.has(id)) throw new Error(`This character's file has "${id}" twice.`);
    seen.add(id);
  }
  return model;
}

/** Writes it for people too: what fits on a line stays on one. */
export function writeProject(model) {
  const write = (value, indent) => {
    const flat = JSON.stringify(value);
    if (value === null || typeof value !== "object") return flat;
    if (flat.length + indent.length < 150) return flat.replace(/("(?:[^"\\]|\\.)*")|([,:])/g, (_, string, mark) => string ?? `${mark} `);
    const inner = `${indent} `;
    if (Array.isArray(value)) return `[\n${value.map((v) => inner + write(v, inner)).join(",\n")}\n${indent}]`;
    const lines = Object.entries(value).filter(([, v]) => v !== undefined).map(([k, v]) => `${inner}${JSON.stringify(k)}: ${write(v, inner)}`);
    return `{\n${lines.join(",\n")}\n${indent}}`;
  };
  return `${write(model, "")}\n`;
}

// ---- Finding things -----------------------------------------------------------------------------------

/** Every layer: the body's and the costumes'. */
export const allLayers = (model) => [...model.layers, ...model.costumes.flatMap((c) => c.layers)];
export const layerOf = (model, id) => allLayers(model).find((l) => l.id === id);
export const costumeOf = (model, id) => model.costumes.find((c) => c.id === id);
export const animationOf = (model, id) => model.animations.find((a) => a.id === id);
/** The costume a layer belongs to; null: the body. */
export const ownerOf = (model, layerId) => model.costumes.find((c) => c.layers.some((l) => l.id === layerId))?.id ?? null;
/** The list a layer stands in. */
export const listOf = (model, layerId) => model.costumes.find((c) => c.layers.some((l) => l.id === layerId))?.layers ?? model.layers;

export function frameOf(model, frameId) {
  for (const animation of model.animations) {
    const index = animation.frames.findIndex((f) => f.id === frameId);
    if (index >= 0) return { animation, index, frame: animation.frames[index] };
  }
  return null;
}

/**
 * Every picture of a character in the order of its atlases: a row for each animation and view, a column for each frame.
 * @returns {{key: string, frameId: string, view: string, animation: string, index: number, row: number, column: number}[]}
 */
export function pictures(model, only = null) {
  const list = [];
  let row = 0;
  for (const a of model.animations) {
    for (const view of VIEW_LISTS[a.views]) {
      if (!only || only.includes(a.id)) a.frames.forEach((f, index) => list.push({ key: keyOf(f.id, view), frameId: f.id, view, animation: a.id, index, row, column: index }));
      row++;
    }
  }
  return list;
}

/** A name for a new thing that nothing has yet: "tunic", "tunic_2", ... */
export function freshName(base, taken) {
  const set = taken instanceof Set ? taken : new Set(taken);
  if (!set.has(base)) return base;
  for (let n = 2; ; n++) if (!set.has(`${base}_${n}`)) return `${base}_${n}`;
}

/** A layer's id is also its file's name. The costume's stands in front, so its files are next to each other. */
export function freshLayerId(model, costumeId, base) {
  return freshName(costumeId ? `${costumeId}.${base}` : base, allLayers(model).map((l) => l.id));
}
export function freshFrameId(model, animationId) {
  const taken = new Set(model.animations.flatMap((a) => a.frames.map((f) => f.id)));
  for (let n = 0; ; n++) if (!taken.has(`${animationId}${n}`)) return `${animationId}${n}`;
}

// ---- What lies over what ------------------------------------------------------------------------------

/**
 * One layer as it's worn: `masks` hide parts of it, `map` changes its colours.
 * @typedef {{layer: object, shared: boolean, z: number, hidden: boolean, masks: string[], map: Map<number, number> | null}} Worn
 */

/**
 * The layers of a costume from back to front, the shared body's among them. Masks aren't in it, but with what they cover; hidden layers
 * are, marked.
 * @param {object} model @param {string | null} costumeId null: only the body
 * @param {(entry: {from: string[], to: string[]}) => Map<number, number>} [mapOf] turns a recolouring into a colour map
 * @returns {Worn[]}
 */
export function stackOf(model, costumeId, mapOf = null) {
  const costume = costumeId ? costumeOf(model, costumeId) : null;
  const source = costume?.of ? costumeOf(model, costume.of) : costume;
  const maps = { body: null, own: null };
  if (costume?.of && mapOf) {
    for (const entry of costume.recolour ?? []) {
      for (const [from, to] of mapOf(entry)) {
        (maps.own ??= new Map()).set(from, to);
        if (entry.body) (maps.body ??= new Map()).set(from, to);
      }
    }
  }
  const masks = (source?.layers ?? []).filter((l) => l.kind === "mask" && !l.hidden);
  const covering = (id) => masks.filter((m) => !m.covers || m.covers.includes(id)).map((m) => m.id);
  const worn = [];
  if (!source?.detached) {
    for (const layer of model.layers) {
      worn.push({ layer, shared: true, z: source?.z?.[layer.id] ?? layer.z, hidden: Boolean(layer.hidden) || Boolean(source?.hide.includes(layer.id)), masks: covering(layer.id), map: maps.body });
    }
  }
  for (const layer of source?.layers ?? []) {
    if (layer.kind !== "mask") worn.push({ layer, shared: false, z: layer.z, hidden: Boolean(layer.hidden), masks: [], map: maps.own });
  }
  return worn.map((w, i) => [w, i]).sort(([a, i], [b, k]) => a.z - b.z || i - k).map(([w]) => w);
}

/** Whether a worn layer goes into the game. @param {Worn} worn @param {{headless?: boolean, weapon?: boolean}} [o] */
export const isDrawn = ({ layer, hidden }, { headless = false, weapon = true } = {}) =>
  !hidden && layer.kind !== "ref" && !(headless && layer.group === "head") && !(!weapon && layer.group === "weapon");

/** A place in the order between two others. `list` is from back to front; `at` counts among it, without the layer that moves. */
export function zBetween(list, at) {
  const below = list[at - 1]?.z;
  const above = list[at]?.z;
  if (below === undefined) return above === undefined ? 100 : Math.floor(above) - 1;
  if (above === undefined) return Math.ceil(below) + 1;
  // Rounded only as far as they stay apart, so the file stays readable.
  for (let digits = 0; digits < 9; digits++) {
    const z = Number(((below + above) / 2).toFixed(digits));
    if (z > below && z < above) return z;
  }
  return (below + above) / 2;
}
