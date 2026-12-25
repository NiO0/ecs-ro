/**
 * From the rig to layers: which layers a body and its costumes need, drawing them, and putting new drawings under what a hand painted.
 *
 * Drawing is apart from the project so it can run in a worker: {@link rigSpec} says what to draw (plain data), {@link drawSpec} draws it, and
 * {@link applyDrawings} puts the result into the project.
 *
 * A costume is drawn together with the body's own parts (its hair), because they push each other aside: a helmet flattens the hair.
 * The hair layer itself stays the shared one, so painting on it reaches every costume; what a costume pushes aside is hidden by a mask of
 * its own ("Tucked in").
 */

import { PARTS, defaultPalette, jointPositions, makeBody, makePart, renderFrame } from "../rig/index.js";
import { cropCel, paintedOnly, redrawn } from "./cel.js";
import { MASK } from "./colour.js";
import { VIEW_LISTS, costumeOf, frameOf, freshLayerId, freshName, newLayer, pictures, splitKey } from "./model.js";

/** Parts of the head are left out where the game puts a head of its own; weapons where it draws them itself. */
export const groupOf = (type) => ({ hair: "head", headgear: "head", weapon: "weapon" })[PARTS[type]?.slot] ?? "body";

export const bodyOf = (rig) => makeBody({ preset: rig.preset, ...rig.body });
export const paletteOf = (rig) => defaultPalette(rig.palette);

/** The parts of the body that a costume leaves as they are: all but its hair, if the costume brings its own. */
function sharedParts(rig, costume) {
  const ownHair = costume.parts.some((p) => PARTS[p.type]?.slot === "hair");
  return rig.parts.filter((p) => !(ownHair && PARTS[p.type]?.slot === "hair"));
}

/**
 * What to draw, as plain data.
 * @param {object} model with a rig
 * @param {{keys?: string[] | null, costumes?: string[] | null, body?: boolean}} [o] which frames and costumes; everything by default
 */
export function rigSpec(model, { keys = null, costumes = null, body = true } = {}) {
  const { rig } = model;
  const wanted = keys && new Set(keys);
  return {
    canvas: model.canvas,
    body: bodyOf(rig),
    palette: rig.palette,
    parts: rig.parts,
    drawBody: body,
    whole: !keys,
    costumes: model.costumes.filter((c) => (c.parts.length || c.layers.some((l) => l.part)) && !c.detached && !c.of && (!costumes || costumes.includes(c.id))).map((c) => ({ id: c.id, parts: c.parts, shared: sharedParts(rig, c).map((p) => p.id) })),
    pictures: pictures(model)
      .filter((p) => !wanted || wanted.has(p.key))
      .map(({ key, frameId, view, animation }) => ({ key, view, pose: frameOf(model, frameId).frame.pose, east: model.animations.find((a) => a.id === animation).views === "Eight" }))
      .filter((p) => p.pose),
  };
}

const SHARED = "~"; // marks the body's own parts among a costume's

/** The layers one owner's drawings may need, before knowing which stay empty. */
function planned(parts, first) {
  const plan = first ? [{ part: "body", side: "front", name: "Body", z: 0, group: "body" }, { part: "head", side: "front", name: "Head", z: 10, group: "head" }] : [];
  if (parts.length) {
    plan.push({ part: "shade", side: "front", name: "Shadows on the skin", z: 20, group: "body" });
    plan.push({ part: "shade", side: "head", name: "Shadows on the face", z: 21, group: "head" });
  }
  parts.forEach((p, i) => {
    const def = PARTS[p.type];
    if (!def) return;
    const more = i * 0.01;
    const about = { part: p.id, name: p.name ?? def.name, group: groupOf(p.type) };
    if (def.split) plan.push({ ...about, side: "back", name: `${about.name} (behind)`, z: Number((-def.rank - more).toFixed(2)) });
    plan.push({ ...about, side: "front", z: Number((100 + def.rank + more).toFixed(2)) });
  });
  return plan;
}

/**
 * Draws what a spec asks for, frame by frame, so a page can show how far it is or stop.
 * @returns {Generator<{key: string, anchors: object, body: Record<string, object>, costumes: Record<string, Record<string, object>>}>} cels by
 *   "<part>/<side>"
 */
export function* drawSpec(spec) {
  const { width: w, height: h } = spec.canvas;
  const palette = defaultPalette(spec.palette);
  const sharedDefs = new Map(spec.parts.map((p) => [p.id, p]));
  for (const { key, view, pose, east } of spec.pictures) {
    const draw = (parts) => renderFrame({ body: spec.body, palette, canvas: spec.canvas, pose, view, trueEast: east, parts });
    const bare = draw(spec.parts);
    const base = byLayer(bare, w, h);
    const result = { key, anchors: anchorsOf(bare.anchors), body: spec.drawBody ? base : {}, costumes: {} };
    for (const { id, parts, shared } of spec.costumes) {
      if (!parts.length) continue;
      const worn = draw([...shared.map((s) => ({ ...sharedDefs.get(s), id: SHARED + s })), ...parts]);
      const cels = byLayer(worn, w, h);
      const own = {};
      for (const [name, cel] of Object.entries(cels)) if (!name.startsWith(SHARED) && !/^(body|head)\//.test(name)) own[name] = cel;
      for (const s of shared) {
        for (const side of ["front", "back"]) {
          const hidden = tucked(worn, base[`${s}/${side}`], SHARED + s, side === "back", w, h);
          if (hidden) own[`${s}/tuck-${side}`] = hidden;
        }
      }
      result.costumes[id] = own;
    }
    yield result;
  }
}

/** A rig frame's layers as cels, with the shadows on the face apart from those on the body. */
function byLayer(frame, w, h) {
  const out = {};
  const pixels = (layer) => new Uint32Array(layer.rgba.buffer, layer.rgba.byteOffset, w * h);
  const head = pixels(frame.layers.find((l) => l.id === "head"));
  for (const layer of frame.layers) {
    const px = pixels(layer);
    if (layer.id === "shade") {
      out["shade/front"] = cropCel(px.map((p, i) => (head[i] ? 0 : p)), w, h);
      out["shade/head"] = cropCel(px.map((p, i) => (head[i] ? p : 0)), w, h);
    } else out[`${layer.part ?? layer.id}/${layer.side}`] = cropCel(px, w, h);
  }
  return out;
}

/**
 * Which pixels of a shared part a costume pushes out of sight: those that would show in the costume's stack though the rig, drawing
 * all of it together, shows something else there.
 */
function tucked(worn, cel, part, back, w, h) {
  if (!cel) return null;
  const mine = worn.layers.find((l) => l.part === part && (l.side === "back") === back);
  const z = mine?.z ?? (back ? -80 : 180);
  const above = new Uint8Array(w * h);
  const shows = new Uint8Array(w * h);
  for (const layer of worn.layers) {
    if (layer.part && groupOf(typeOf(layer.part, worn)) === "weapon") continue;
    const px = new Uint32Array(layer.rgba.buffer, layer.rgba.byteOffset, w * h);
    const same = layer.part === part;
    for (let i = 0; i < px.length; i++) {
      if (!px[i]) continue;
      shows[i] = same ? 1 : 0;
      if (!same && layer.z > z) above[i] = 1;
    }
  }
  const out = new Uint32Array(w * h);
  for (let y = 0; y < cel.h; y++) {
    for (let x = 0; x < cel.w; x++) {
      const i = (cel.y + y) * w + cel.x + x;
      if (cel.px[y * cel.w + x] && !shows[i] && !above[i]) out[i] = MASK;
    }
  }
  return cropCel(out, w, h);
}

/** A part's id begins with its type ("sword", "sword_2"). */
const typeOf = (id) => {
  const name = id.replace(/^~/, "");
  return PARTS[name] ? name : name.replace(/_\d+$/, "");
};

/** Only what the project keeps of the rig's anchors. */
function anchorsOf({ neck, handR, handL }) {
  const hand = ({ x, y, angle, length, behind }) => ({ x, y, angle: Math.round(angle), ...(length < 0.995 ? { length: Math.round(length * 100) / 100 } : {}), ...(behind ? { behind } : {}) });
  return { neck: { x: neck.x, y: neck.y, ...(neck.behind ? { behind: true } : {}) }, handR: hand(handR), handL: hand(handL) };
}

/**
 * Puts drawings into the project. Hand paint stays where it is ({@link redrawn}), and so do anchors that were moved by hand.
 * @param {import("../../web/character/doc.js").Tx} tx @param {ReturnType<typeof rigSpec>} spec @param {object[]} drawings from {@link drawSpec}
 * @param {{rescue?: boolean, maps?: {body: Map<number, number> | null, costumes: Record<string, Map<number, number> | null>}}} [o] `rescue`: when a part
 *   is gone, what was painted on it moves to a layer of its own; `maps`: colours that hand paint changes along with the rig's
 */
export function applyDrawings(tx, spec, drawings, { rescue = true, maps = null } = {}) {
  const { model } = tx;
  const { width: w, height: h } = model.canvas;
  const put = (owner, layers, plan, celsOf) => {
    const map = owner ? maps?.costumes[owner] : maps?.body;
    for (const wanted of plan) {
      const name = `${wanted.part}/${wanted.side}`;
      let layer = layers.find((l) => l.part === wanted.part && l.side === wanted.side);
      const cels = drawings.map((d) => celsOf(d)[name] ?? null);
      if (!layer) {
        if (!cels.some(Boolean)) continue;
        const { part, side, name: title, z, group, ...rest } = wanted;
        const file = part + (side === "front" ? "" : `_${side.replace("-", "_")}`);
        layer = newLayer({ id: freshLayerId(model, owner, file), name: title, kind: "rig", z, group, part, side, ...rest });
        layers.push(layer);
      }
      drawings.forEach((d, i) => {
        const next = cels[i];
        const [drawn, shown] = [tx.drawn(layer.id, d.key), tx.cel(layer.id, d.key)];
        tx.setDrawn(layer.id, d.key, next);
        tx.set(layer.id, d.key, redrawn(drawn, shown, next, w, h, map));
      });
    }
    if (!spec.whole) return;
    // What the rig no longer draws goes.
    const planNames = new Set(plan.map((p) => `${p.part}/${p.side}`));
    for (const layer of layers.filter((l) => l.part && l.side && !planNames.has(`${l.part}/${l.side}`))) dropRigLayer(tx, layers, layer, owner, rescue && layer.kind === "rig");
  };

  if (spec.drawBody) put(null, model.layers, planned(spec.parts, true), (d) => d.body);
  for (const { id, parts, shared } of spec.costumes) {
    const costume = costumeOf(model, id);
    if (!costume) continue;
    const plan = planned(parts, false);
    for (const s of parts.length ? shared : []) {
      for (const side of ["front", "back"]) {
        const covered = model.layers.find((l) => l.part === s && l.side === side);
        if (covered) plan.push({ part: s, side: `tuck-${side}`, name: `Tucked in: ${covered.name}`, z: covered.z, group: "body", kind: "mask", covers: [covered.id] });
      }
    }
    put(id, costume.layers, plan, (d) => d.costumes[id] ?? {});
    // The costume's shadows on the skin take the place of the body's, which only know its hair.
    const ownShade = costume.layers.some((l) => l.part === "shade" && !l.hidden);
    const shades = model.layers.filter((l) => l.part === "shade").map((l) => l.id);
    const ownHair = parts.some((p) => PARTS[p.type]?.slot === "hair");
    const hair = model.layers.filter((l) => l.part && PARTS[typeOf(l.part)]?.slot === "hair").map((l) => l.id);
    costume.hide = ownShade ? [...new Set([...costume.hide, ...shades])] : costume.hide.filter((l) => !shades.includes(l));
    if (ownHair) costume.hide = [...new Set([...costume.hide, ...hair])];
    else if (costume.bald) costume.hide = costume.hide.filter((l) => !hair.includes(l));
    if (ownHair) costume.bald = true;
    else delete costume.bald;
  }
  for (const d of drawings) {
    const [frameId, view] = splitKey(d.key);
    const frame = frameOf(model, frameId)?.frame;
    if (!frame) continue;
    const old = frame.anchors?.[view] ?? {};
    const next = { ...old };
    for (const name of ["neck", "handR", "handL"]) if (!old.moved?.includes(name)) next[name] = d.anchors[name];
    frame.anchors = { ...frame.anchors, [view]: next };
  }
}

/** Takes a layer of the rig away. What was painted on it by hand can become a layer of its own. */
export function dropRigLayer(tx, layers, layer, owner, rescue) {
  const { model } = tx;
  const { width: w, height: h } = model.canvas;
  if (rescue) {
    const kept = pictures(model).map(({ key }) => [key, paintedOnly(tx.drawn(layer.id, key), tx.cel(layer.id, key), w, h)]).filter(([, cel]) => cel);
    if (kept.length) {
      const saved = newLayer({ id: freshLayerId(model, owner, "painted"), name: `Painted on: ${layer.name}`, z: layer.z, group: layer.group });
      layers.splice(layers.indexOf(layer), 0, saved);
      for (const [key, cel] of kept) tx.set(saved.id, key, cel);
    }
  }
  layers.splice(layers.indexOf(layer), 1);
}

/** A new part with its defaults, with an id nothing in the project's rig has yet. The id keeps the type in front. */
export function newPart(model, type, given = {}) {
  const taken = [...(model.rig?.parts ?? []), ...model.costumes.flatMap((c) => c.parts)].map((p) => p.id);
  const { params, colors } = makePart(type, given);
  return { type, id: freshName(type, taken), params, colors: PARTS[type].slot === "hair" ? { ...(given.colors ?? {}) } : colors };
}

/** Where the joints of a frame are on the canvas; null without a body. */
export function jointsOf(model, frame, view) {
  if (!model.rig || !frame.pose) return null;
  return jointPositions({ body: bodyOf(model.rig), pose: frame.pose, view: VIEW_LISTS.Eight.includes(view) ? view : "SW", canvas: model.canvas });
}

/** What drawings and stamps can follow from frame to frame, and where it is. */
export const FOLLOW = { chest: "Chest", neck: "Neck", head: "Head", hips: "Hips", handR: "Right hand", handL: "Left hand", ground: "Nothing (same place)" };
export function followPoint(model, frame, view, what) {
  const anchors = frame.anchors?.[view];
  const joints = ["chest", "head", "hips"].includes(what) ? jointsOf(model, frame, view) : null;
  const at = { chest: joints?.chest ?? anchors?.neck, head: joints?.head ?? anchors?.neck, hips: joints?.pelvis ?? anchors?.neck, neck: anchors?.neck, handR: anchors?.handR, handL: anchors?.handL }[what];
  return at ? [Math.round(at.x), Math.round(at.y)] : model.canvas.ground;
}
