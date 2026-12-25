/** Drawing the posable body's frames into an open character: all of them (in a worker), or one at once. */

import { PARTS, makeRamp } from "../../lib/rig/index.js";
import { rampColours, rampMap } from "../../lib/character/colour.js";
import { paintedPixels } from "../../lib/character/cel.js";
import { costumeOf, pictures } from "../../lib/character/model.js";
import { applyDrawings, drawSpec, rigSpec } from "../../lib/character/rigdraw.js";

let worker = null;
let count = 0;
const waiting = new Map();

/** @param {object} spec from `rigSpec` @param {(done: number, all: number) => void} [onprogress] @returns {Promise<object[]>} */
export function drawInWorker(spec, onprogress = () => {}) {
  worker ??= Object.assign(new Worker("/character/rigworker.js", { type: "module" }), {
    onmessage: ({ data }) => waiting.get(data.id)?.(data),
    onerror: (e) => {
      for (const hear of [...waiting.values()]) hear({ error: e.message || "The drawing stopped." });
      worker = null;
    },
  });
  const id = ++count;
  const all = [];
  return new Promise((resolve, reject) => {
    waiting.set(id, ({ drawings = [], done, error }) => {
      all.push(...drawings);
      if (error) reject(new Error(error));
      else {
        onprogress(all.length, spec.pictures.length);
        if (done) resolve(all);
        else return;
      }
      waiting.delete(id);
    });
    worker.postMessage({ id, spec });
  });
}

const partRamp = (type, key, colour) => {
  const { kind = "cloth" } = PARTS[type].colors[key] ?? {};
  return rampColours(makeRamp(colour, { contrast: kind === "metal" ? 1.3 : kind === "hair" ? 1.1 : 1 }));
};
const PALETTE = { skin: ["Skin", { warm: true, shift: 0.8 }], hair: ["Hair", { contrast: 1.1 }], eyes: ["Eyes", { contrast: 1.15 }], underwear: ["Underwear", {}] };

/** The ramps the rig draws a character with: the body's, and those of some parts. @returns {{id: string, name: string, colours: string[], part?: string, key: string}[]} */
export function rigRamps(rig, parts = rig?.parts ?? []) {
  if (!rig) return [];
  const body = Object.entries(PALETTE).filter(([key]) => rig.palette[key]).map(([key, [name, options]]) => ({ id: `rig.${key}`, name, key, colours: rampColours(makeRamp(rig.palette[key], options)) }));
  return [...body, ...partRamps(parts)];
}
export const partRamps = (parts) =>
  parts.flatMap((p) => {
    const def = PARTS[p.type];
    return Object.entries(p.colors ?? {}).filter(([key]) => def?.colors[key]).map(([key, colour]) => ({ id: `rig.${p.id}.${key}`, name: `${p.name ?? def.name}: ${def.colors[key].label}`, part: p.id, key, colours: partRamp(p.type, key, colour) }));
  });

/** What the frames were last drawn from, kept in the project to see what has changed since. */
const drawnFrom = (rig) => ({ preset: rig.preset, body: rig.body, palette: rig.palette, parts: rig.parts });
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** Whether the frames still show an older body or costume. @returns {{body: boolean, costumes: string[]}} */
export function outOfDate(model) {
  if (!model.rig) return { body: false, costumes: [] };
  const body = !same(model.rig.drawn, drawnFrom(model.rig));
  return { body, costumes: model.costumes.filter((c) => !c.of && !c.detached && (c.parts.length || c.drawn) && (body || !same(c.drawn ?? { parts: [] }, { parts: c.parts }))).map((c) => c.id) };
}
export const isOutOfDate = (model) => {
  const old = outOfDate(model);
  return old.body || old.costumes.length > 0;
};

/** The pixels painted by hand on what the rig will draw again. @returns {{pixels: number, frames: number}} */
export function handPaint(doc, { body = true, costumes = null } = {}) {
  const { model } = doc;
  const { width, height } = model.canvas;
  const layers = [...(body ? model.layers : []), ...model.costumes.filter((c) => !costumes || costumes.includes(c.id)).flatMap((c) => c.layers)].filter((l) => l.kind === "rig");
  let pixels = 0;
  const frames = new Set();
  for (const layer of layers) {
    for (const { key } of pictures(model)) {
      const count = paintedPixels(doc.drawnOf(layer.id, key), doc.celOf(layer.id, key), width, height);
      if (count) frames.add(key);
      pixels += count;
    }
  }
  return { pixels, frames: frames.size };
}

/** Which old colours become which new ones on what was painted by hand, for every ramp whose colour was changed. */
function paintMaps(model) {
  const { rig } = model;
  const changed = (before, after) => {
    const map = new Map();
    const old = new Map(before.map((r) => [r.id, r]));
    for (const ramp of after) {
      const was = old.get(ramp.id);
      if (was && !same(was.colours, ramp.colours)) for (const [a, b] of rampMap(was.colours, ramp.colours)) map.set(a, b);
    }
    return map.size ? map : null;
  };
  const maps = { body: rig.drawn ? changed(rigRamps({ ...rig, ...rig.drawn }), rigRamps(rig)) : null, costumes: {} };
  for (const c of model.costumes) if (c.drawn) maps.costumes[c.id] = changed([...(rig.drawn ? rigRamps({ ...rig, ...rig.drawn }) : []), ...partRamps(c.drawn.parts)], [...rigRamps(rig), ...partRamps(c.parts)]);
  return maps;
}

/**
 * Draws every frame that's out of date, as one step. Hand paint stays (see `redrawn`), and paint in a colour the rig's changed gets the new one.
 * @param {import("./doc.js").CharacterDoc} doc @param {{everything?: boolean, onprogress?: (done: number, all: number) => void}} [o]
 */
export async function drawFrames(doc, { everything = false, onprogress } = {}) {
  const old = outOfDate(doc.model);
  const what = everything ? { body: true, costumes: null } : old;
  const spec = structuredClone(rigSpec(doc.model, what));
  // Everything a drawing depends on, to see whether it changed while the worker was busy.
  const before = JSON.stringify([doc.model.rig, doc.model.canvas, doc.model.animations.map((a) => [a.id, a.views, a.frames.map((f) => [f.id, f.pose])]), doc.model.costumes.map((c) => [c.id, c.parts])]);
  const drawings = await drawInWorker(spec, onprogress);
  const after = JSON.stringify([doc.model.rig, doc.model.canvas, doc.model.animations.map((a) => [a.id, a.views, a.frames.map((f) => [f.id, f.pose])]), doc.model.costumes.map((c) => [c.id, c.parts])]);
  if (before !== after) return drawFrames(doc, { everything, onprogress });
  doc.change("draw the frames", (tx) => {
    applyDrawings(tx, spec, drawings, { maps: paintMaps(doc.model) });
    markDrawn(tx.model, spec);
  });
}

/** Notes that the frames now show this body and these costumes. */
export function markDrawn(model, spec) {
  if (spec.drawBody) model.rig.drawn = structuredClone(drawnFrom(model.rig));
  for (const { id } of spec.costumes) {
    const costume = costumeOf(model, id);
    if (costume) costume.drawn = structuredClone({ parts: costume.parts });
  }
}

/** Draws a few frames at once, inside a change: after a pose was changed. @param {string[]} keys @param {{costumes?: string[] | null}} [o] */
export function drawKeys(tx, keys, { costumes = null } = {}) {
  const spec = rigSpec(tx.model, { keys, costumes });
  applyDrawings(tx, spec, [...drawSpec(spec)]);
}

/** Whether a hand has changed anything the rig drew on a frame. */
export const hasHandPaint = (doc, key) => [...doc.model.layers, ...doc.model.costumes.flatMap((c) => c.layers)].some((l) => l.kind === "rig" && doc.celOf(l.id, key) !== doc.drawnOf(l.id, key));
