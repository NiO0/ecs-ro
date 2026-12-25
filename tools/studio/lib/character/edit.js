/**
 * What can be done to a project besides drawing: frames, animations, layers, costumes, colours, the canvas. Each function takes `tx` from
 * `CharacterDoc.change` and so becomes one step to undo.
 */

import { fullPixels, cropCel, lay, mapCel, mirroredCel, movedCel, pixelAt } from "./cel.js";
import { wornBy, flatCel } from "./composite.js";
import { rampMap } from "./colour.js";
import {
  VIEW_LISTS, allLayers, animationOf, costumeOf, frameOf, freshFrameId, freshLayerId, freshName, keyOf, layerOf, listOf, newCostume, newLayer, pictures, zBetween,
} from "./model.js";

const copy = (value) => (value === undefined ? undefined : structuredClone(value));

// ---- Frames -------------------------------------------------------------------------------------------

/** Copies everything drawn on one frame in one view to another. @param {{mirror?: boolean, layers?: string[] | null, refs?: boolean}} [o] `refs`: also what's only there to draw over */
export function copyPicture(tx, from, to, { mirror = false, layers = null, refs = true } = {}) {
  const w = tx.model.canvas.width;
  const as = mirror ? (cel) => mirroredCel(cel, w) : (cel) => cel;
  for (const layer of allLayers(tx.model)) {
    if (layers ? !layers.includes(layer.id) : layer.kind === "ref" && !refs) continue;
    tx.set(layer.id, to, as(tx.cel(layer.id, from)));
    if (layer.kind === "rig" && !layers) tx.setDrawn(layer.id, to, as(tx.drawn(layer.id, from)));
  }
}

/** Anchors seen from the other side: the hands swap places too. */
export function mirroredAnchors(anchors, w) {
  if (!anchors) return anchors;
  const turn = (a) => a && { ...a, x: w - a.x, ...(a.angle !== undefined ? { angle: -a.angle } : {}) };
  const { neck, handR, handL, moved } = anchors;
  return { neck: turn(neck), handR: turn(handL), handL: turn(handR), ...(moved ? { moved: moved.map((m) => ({ handR: "handL", handL: "handR" })[m] ?? m) } : {}) };
}

/**
 * Puts a frame into an animation: a copy of the one at `index`, behind it. In an empty animation it's empty.
 * @returns {string} the new frame's id
 */
export function addFrame(tx, animationId, index, { blank = false } = {}) {
  const animation = animationOf(tx.model, animationId);
  const from = animation.frames[index];
  const id = freshFrameId(tx.model, animationId);
  animation.frames.splice(from ? index + 1 : 0, 0, { id, pose: copy(from?.pose) ?? null, anchors: copy(from?.anchors) ?? {} });
  if (from && !blank) for (const view of VIEW_LISTS[animation.views]) copyPicture(tx, keyOf(from.id, view), keyOf(id, view));
  if (animation.hit_frame !== null && animation.hit_frame > index) animation.hit_frame++;
  return id;
}

export function removeFrame(tx, frameId) {
  const { animation, index } = frameOf(tx.model, frameId);
  if (animation.frames.length === 1) throw new Error("An animation needs at least one frame. Delete the whole animation instead.");
  animation.frames.splice(index, 1);
  if (animation.hit_frame !== null) {
    if (animation.hit_frame > index) animation.hit_frame--;
    animation.hit_frame = Math.min(animation.hit_frame, animation.frames.length - 1);
  }
}

export function moveFrame(tx, animationId, from, to) {
  const animation = animationOf(tx.model, animationId);
  const hit = animation.hit_frame === null ? null : animation.frames[animation.hit_frame];
  animation.frames.splice(to, 0, ...animation.frames.splice(from, 1));
  if (hit) animation.hit_frame = animation.frames.indexOf(hit);
}

// ---- Animations ---------------------------------------------------------------------------------------

/**
 * A new animation, as a copy of another one or with one frame of its own.
 * @param {{id: string, views?: string, fps?: number, looping?: boolean, hit_frame?: number | null, like?: string | null}} o `like`: the animation to copy
 */
export function addAnimation(tx, { id, like = null, count = 1, ...o }) {
  const { model } = tx;
  if (animationOf(model, id)) throw new Error(`There is already an animation called ${id}.`);
  const source = like && animationOf(model, like);
  const animation = { id, views: "Five", fps: 8, looping: true, hit_frame: null, ...(source ? { views: source.views, fps: source.fps, looping: source.looping, hit_frame: source.hit_frame } : {}), ...o, frames: [] };
  model.animations.push(animation);
  for (const frame of source?.frames ?? Array(count).fill({ id: null })) {
    const newId = freshFrameId(model, id);
    animation.frames.push({ id: newId, pose: copy(frame.pose) ?? null, anchors: copy(frame.anchors) ?? {} });
    if (source) for (const view of VIEW_LISTS[source.views]) copyPicture(tx, keyOf(frame.id, view), keyOf(newId, view));
  }
  if (animation.hit_frame !== null) animation.hit_frame = Math.min(animation.hit_frame, animation.frames.length - 1);
  return animation;
}

export function removeAnimation(tx, id) {
  if (tx.model.animations.length === 1) throw new Error("A character needs at least one animation.");
  tx.model.animations.splice(tx.model.animations.findIndex((a) => a.id === id), 1);
}

/** The nearest drawn view to one that's missing. */
const NEAREST = { S: ["SW", "SE"], SW: ["S", "W"], W: ["SW", "NW"], NW: ["N", "W", "SW"], N: ["NW", "NE", "SW"], NE: ["NW", "E", "N"], E: ["W", "SE", "NE"], SE: ["SW", "E", "S"] };
const TWIN = { NE: "NW", E: "W", SE: "SW" };

/** Draws an animation in more or fewer views. New ones start as a copy of the nearest: the twin on the other side, mirrored, if there is one. */
export function setViews(tx, animationId, views) {
  const animation = animationOf(tx.model, animationId);
  const old = VIEW_LISTS[animation.views];
  animation.views = views;
  for (const view of VIEW_LISTS[views]) {
    if (old.includes(view)) continue;
    const mirror = old.includes(TWIN[view]);
    const from = mirror ? TWIN[view] : NEAREST[view].find((v) => old.includes(v)) ?? old[0];
    for (const frame of animation.frames) {
      copyPicture(tx, keyOf(frame.id, from), keyOf(frame.id, view), { mirror });
      frame.anchors = { ...frame.anchors, [view]: mirror ? mirroredAnchors(frame.anchors?.[from], tx.model.canvas.width) : copy(frame.anchors?.[from]) ?? {} };
    }
  }
}

// ---- Canvas -------------------------------------------------------------------------------------------

/** Another size, with the ground point somewhere else in it. The pictures move along; what's outside is only cut off when it's saved. */
export function resizeCanvas(tx, width, height, ground) {
  const { model } = tx;
  const [dx, dy] = [ground[0] - model.canvas.ground[0], ground[1] - model.canvas.ground[1]];
  model.canvas = { width, height, ground: [...ground] };
  const within = (cel) => {
    const moved = movedCel(cel, dx, dy);
    if (!moved || (moved.x >= 0 && moved.y >= 0 && moved.x + moved.w <= width && moved.y + moved.h <= height)) return moved;
    return cropCel(fullPixels(moved, width, height), width, height);
  };
  for (const layer of allLayers(model)) {
    for (const { key } of pictures(model)) {
      const [cel, drawn] = [tx.cel(layer.id, key), layer.kind === "rig" ? tx.drawn(layer.id, key) : null];
      const next = within(cel);
      tx.set(layer.id, key, next);
      if (layer.kind === "rig") tx.setDrawn(layer.id, key, drawn === cel ? next : within(drawn));
    }
  }
  for (const a of model.animations) {
    for (const f of a.frames) {
      for (const anchors of Object.values(f.anchors ?? {})) {
        for (const name of ["neck", "handR", "handL"]) if (anchors[name]) anchors[name] = { ...anchors[name], x: anchors[name].x + dx, y: anchors[name].y + dy };
      }
    }
  }
}

// ---- Layers -------------------------------------------------------------------------------------------

/** The layers someone sees in the list of a costume, back to front, masks at what they cover. */
export function listedLayers(model, costumeId) {
  const costume = costumeId ? costumeOf(model, costumeId) : null;
  const worn = wornBy(model, costumeId).map((w) => ({ ...w, mask: false }));
  for (const layer of costume?.layers ?? []) {
    if (layer.kind !== "mask") continue;
    const covered = worn.filter((w) => w.shared && (!layer.covers || layer.covers.includes(w.layer.id)));
    const at = covered.length ? worn.indexOf(covered.at(-1)) + 1 : worn.length;
    worn.splice(at, 0, { layer, shared: false, z: layer.z, hidden: Boolean(layer.hidden), masks: [], map: null, mask: true });
  }
  return worn;
}

/**
 * A new empty layer over another one (or on top).
 * @param {string | null} costumeId whose; null: the body's @param {{name?: string, kind?: string, over?: string | null, group?: string, covers?: string[]}} [o]
 */
export function addLayer(tx, costumeId, { name = "Paint", over = null, id = "paint", ...o } = {}) {
  const { model } = tx;
  const worn = wornBy(model, costumeId);
  const at = over ? worn.findIndex((w) => w.layer.id === over) + 1 : worn.length;
  const layer = newLayer({ name, ...o, id: freshLayerId(model, costumeId, id), z: zBetween(worn, at || worn.length) });
  if (!o.group && over) layer.group = layerOf(model, over)?.group ?? "body";
  (costumeId ? costumeOf(model, costumeId).layers : model.layers).push(layer);
  return layer;
}

/** Moves a layer to another place in a costume's order. The body's own layers only move for that costume. @param {number} to its index then */
export function moveLayer(tx, costumeId, layerId, to) {
  const worn = wornBy(tx.model, costumeId);
  const from = worn.findIndex((w) => w.layer.id === layerId);
  const [moved] = worn.splice(from, 1);
  const z = zBetween(worn, to);
  if (moved.shared && costumeId) costumeOf(tx.model, costumeId).z = { ...costumeOf(tx.model, costumeId).z, [layerId]: z };
  else layerOf(tx.model, layerId).z = z;
}

export function removeLayer(tx, layerId) {
  const list = listOf(tx.model, layerId);
  list.splice(list.findIndex((l) => l.id === layerId), 1);
}

export function duplicateLayer(tx, layerId, costumeId) {
  const { model } = tx;
  const layer = layerOf(model, layerId);
  const list = listOf(model, layerId);
  const { part, side, print, covers, ...rest } = layer;
  const worn = wornBy(model, costumeId);
  const copied = newLayer({ ...copy(rest), ...(covers ? { covers: [...covers] } : {}), kind: layer.kind === "rig" ? "paint" : layer.kind, name: `${layer.name} copy`, id: freshLayerId(model, list === model.layers ? null : ownerPart(layerId), "copy") });
  copied.z = zBetween(worn, worn.findIndex((w) => w.layer.id === layerId) + 1 || worn.length);
  list.push(copied);
  for (const { key } of pictures(model)) tx.set(copied.id, key, tx.cel(layerId, key));
  return copied;
}
const ownerPart = (layerId) => layerId.split(".")[0];

/** Joins a layer with the one below it, which keeps its name. */
export function mergeLayers(tx, upperId, lowerId) {
  const { model } = tx;
  const { width: w, height: h } = model.canvas;
  for (const { key } of pictures(model)) {
    const upper = tx.cel(upperId, key);
    if (!upper) continue;
    const px = fullPixels(tx.cel(lowerId, key), w, h);
    lay(px, w, h, upper);
    tx.set(lowerId, key, cropCel(px, w, h));
  }
  removeLayer(tx, upperId);
}

/** Makes a layer the rig drew an ordinary one: the rig leaves it alone from now on. */
export function freeLayer(tx, layerId) {
  const layer = layerOf(tx.model, layerId);
  layer.kind = layer.kind === "rig" ? "paint" : layer.kind;
  for (const { key } of pictures(tx.model)) tx.setDrawn(layerId, key, null);
  delete layer.part;
  delete layer.side;
  delete layer.print;
}

// ---- Costumes -----------------------------------------------------------------------------------------

const idFrom = (name) => name.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 32) || "costume";
// "layers" and "rig" are folders, and "body" is what the bare one is called.
const freshCostumeId = (model, name) => freshName(idFrom(name), [...model.costumes.map((c) => c.id), "body", "rig", "layers"]);

/** A new costume over the shared body, with nothing in it but one layer to draw on. */
export function addCostume(tx, name, { parts = [], layer = true } = {}) {
  const costume = newCostume({ id: freshCostumeId(tx.model, name), name, parts });
  tx.model.costumes.push(costume);
  if (layer) addLayer(tx, costume.id, { name: "Clothes", id: "clothes" });
  return costume;
}

/** A costume of its own, begun as a copy of another. */
export function copyCostume(tx, costumeId, name) {
  const { model } = tx;
  const from = costumeOf(model, costumeId);
  const costume = newCostume({ ...copy(from), id: freshCostumeId(model, name), name, layers: [], export: undefined });
  delete costume.export;
  model.costumes.splice(model.costumes.indexOf(from) + 1, 0, costume);
  for (const layer of from.layers) {
    const id = freshLayerId(model, costume.id, layer.id.slice(layer.id.indexOf(".") + 1));
    costume.layers.push({ ...copy(layer), id });
    for (const { key } of pictures(model)) {
      tx.set(id, key, tx.cel(layer.id, key));
      if (layer.kind === "rig") tx.setDrawn(id, key, tx.drawn(layer.id, key));
    }
  }
  return costume;
}

/** The same costume in other colours. It stays linked: drawing on the first one shows in both. @param {{from: string[], to: string[], body?: boolean}[]} recolour */
export function addVariant(tx, costumeId, name, recolour) {
  const { model } = tx;
  const from = costumeOf(model, costumeId);
  const costume = newCostume({ id: freshCostumeId(model, name), name, of: from.of ?? from.id, recolour });
  let at = model.costumes.indexOf(from) + 1;
  while (model.costumes[at]?.of === costume.of) at++;
  model.costumes.splice(at, 0, costume);
  return costume;
}

/**
 * Cuts a costume loose: a linked recolouring gets layers of its own, and any other costume its own copy of the body. A recolouring that
 * changes the body's colours gets both, or its skin would turn back.
 */
export function detach(tx, costumeId) {
  const { model } = tx;
  const costume = costumeOf(model, costumeId);
  let skin = null;
  if (costume.of) {
    const source = costumeOf(model, costume.of);
    skin = !source.detached && wornBy(model, costumeId).find((w) => w.shared && w.map)?.map;
    const map = new Map(costume.recolour.flatMap((r) => [...rampMap(r.from, r.to)]));
    const change = (p) => map.get(p) ?? p;
    for (const layer of source.layers) {
      const { part, side, print, ...rest } = layer;
      const id = freshLayerId(model, costume.id, layer.id.slice(layer.id.indexOf(".") + 1));
      costume.layers.push({ ...copy(rest), id, kind: layer.kind === "rig" ? "paint" : layer.kind });
      for (const { key } of pictures(model)) tx.set(id, key, layer.kind === "mask" ? tx.cel(layer.id, key) : mapCel(tx.cel(layer.id, key), change));
    }
    Object.assign(costume, { hide: [...source.hide], z: { ...source.z }, parts: [] });
    if (source.detached) costume.detached = true;
    delete costume.of;
    delete costume.recolour;
    if (!skin) return;
  }
  const worn = wornBy(model, costumeId).filter((w) => w.shared);
  for (const { layer, z, hidden, masks } of worn) {
    const { part, side, print, ...rest } = layer;
    const id = freshLayerId(model, costume.id, layer.id);
    costume.layers.push({ ...copy(rest), id, z, kind: layer.kind === "rig" ? "paint" : layer.kind, ...(hidden ? { hidden: true } : {}) });
    for (const { key } of pictures(model)) {
      // What a mask hid is gone from the copy, so the masks aren't needed any more.
      const hide = masks.map((m) => tx.cel(m, key)).filter(Boolean);
      const cel = skin ? mapCel(tx.cel(layer.id, key), (p) => skin.get(p) ?? p) : tx.cel(layer.id, key);
      tx.set(id, key, hide.length && cel ? cropCel(fullPixels(cel, model.canvas.width, model.canvas.height).map((p, i) => (p && hide.some((m) => pixelAt(m, i % model.canvas.width, Math.floor(i / model.canvas.width))) ? 0 : p)), model.canvas.width, model.canvas.height) : cel);
    }
  }
  costume.layers = costume.layers.filter((l) => l.kind !== "mask");
  for (const layer of costume.layers) if (layer.kind === "rig") freeLayer(tx, layer.id);
  Object.assign(costume, { detached: true, hide: [], z: {}, parts: [] });
}

export function removeCostume(tx, costumeId) {
  const { model } = tx;
  for (const variant of model.costumes.filter((c) => c.of === costumeId)) detach(tx, variant.id);
  model.costumes = model.costumes.filter((c) => c.id !== costumeId);
}

/**
 * Joins the layers of a costume that show, as far as they can be without looking different: what lies behind the body, or belongs to
 * the head, stays apart. The parts become plain drawings. Gives the front one.
 */
export function flattenTo(tx, costumeId, name) {
  const { model } = tx;
  const costume = costumeOf(model, costumeId);
  const runs = [];
  let last = null;
  for (const worn of wornBy(model, costumeId)) {
    const { layer, shared } = worn;
    // Hidden ones aren't in the picture, and don't keep the others apart. They stay as they are.
    if (layer.kind === "ref" || worn.hidden) continue;
    if (shared) last = null;
    else if (last?.group === layer.group) last.worn.push(worn);
    else runs.push((last = { group: layer.group, worn: [worn] }));
  }
  const made = runs.map(({ group, worn }, i) => {
    const cels = pictures(model).map(({ key }) => [key, flatCel(model, (l, k) => tx.cel(l, k), worn, key)]);
    const layer = newLayer({ name: worn.length === 1 ? worn[0].layer.name : runs.length > 1 && i === 0 && worn[0].z < 0 ? `${name} (behind)` : name, id: freshLayerId(model, costumeId, "flat"), z: worn.at(-1).z, group });
    costume.layers.push(layer);
    return { layer, cels, from: worn.map((w) => w.layer.id) };
  });
  const gone = new Set(made.flatMap((m) => m.from));
  costume.layers = costume.layers.filter((l) => !gone.has(l.id));
  for (const { layer, cels } of made) for (const [key, cel] of cels) tx.set(layer.id, key, cel);
  // The rig has nothing to do with it any more, or it would draw the parts a second time.
  for (const layer of costume.layers) if (layer.part) freeLayer(tx, layer.id);
  costume.parts = [];
  delete costume.drawn;
  return made.at(-1)?.layer ?? null;
}

// ---- Colours ------------------------------------------------------------------------------------------

/**
 * Changes colours on some layers in every frame. On layers of the rig its own drawing changes along, so nothing counts as painted by it.
 * @param {string[]} layerIds @param {Map<number, number>} map
 */
export function recolour(tx, layerIds, map) {
  const change = (p) => map.get(p) ?? p;
  for (const id of layerIds) {
    const rig = layerOf(tx.model, id)?.kind === "rig";
    for (const { key } of pictures(tx.model)) {
      const [cel, drawn] = [tx.cel(id, key), rig ? tx.drawn(id, key) : null];
      const next = mapCel(cel, change);
      tx.set(id, key, next);
      if (rig) tx.setDrawn(id, key, drawn === cel ? next : mapCel(drawn, change));
    }
  }
}

// ---- The same edit on several frames ---------------------------------------------------------------------

/** What an edit changed: the pixels that differ. @returns {{x: number, y: number, colour: number}[]} */
export function patchOf(before, after, w) {
  const patch = [];
  for (let i = 0; i < after.length; i++) if (before[i] !== after[i]) patch.push({ x: i % w, y: Math.floor(i / w), colour: after[i] });
  return patch;
}

/** Makes the same edit on another frame, moved by `dx`, `dy`. */
export function applyPatch(tx, layerId, key, patch, dx = 0, dy = 0) {
  const { width: w, height: h } = tx.model.canvas;
  const px = fullPixels(tx.cel(layerId, key), w, h);
  for (const { x, y, colour } of patch) {
    const [tx0, ty0] = [x + dx, y + dy];
    if (tx0 >= 0 && ty0 >= 0 && tx0 < w && ty0 < h) px[ty0 * w + tx0] = colour;
  }
  tx.set(layerId, key, cropCel(px, w, h));
}
