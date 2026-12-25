/** The colours to draw with: the rig's own ramps, those made for the project, and those found in the pictures. */

import { countColours, findRamps, hexToPixel } from "../../lib/character/colour.js";
import { VIEW_LISTS, allLayers, keyOf } from "../../lib/character/model.js";
import { partRamps, rigRamps } from "./rig.js";

/**
 * Every ramp to choose from now.
 * @returns {{id: string, name: string, colours: string[], from: "rig" | "own" | "found", part?: string, key?: string}[]}
 */
export function allRamps(app) {
  const { model, source } = app;
  const rig = model.rig ? [...rigRamps(model.rig), ...partRamps(source?.parts ?? [])].map((r) => ({ ...r, from: "rig" })) : [];
  const own = model.ramps.map((r) => ({ ...r, from: "own" }));
  return [...own, ...rig, ...found(app)];
}

/** Ramps in pictures that no rig drew. Looked for in a few frames, and only again when something else is shown. */
function found(app) {
  const { model, doc } = app;
  const painted = app.stack().filter((w) => w.layer.kind === "paint");
  if (!painted.length) return [];
  const sign = `${app.at.costume}|${painted.map((w) => w.layer.id)}|${app.at.animation}`;
  if (app.foundRamps?.sign === sign && performance.now() - app.foundRamps.time < 4000) return app.foundRamps.ramps;
  const known = new Set([...model.ramps, ...(model.rig ? rigRamps(model.rig) : []), ...partRamps(app.source?.parts ?? [])].flatMap((r) => r.colours));
  const a = app.animation;
  const cels = [];
  for (const { layer } of painted) for (const view of VIEW_LISTS[a.views]) for (const f of a.frames.slice(0, 2)) cels.push(doc.celOf(layer.id, keyOf(f.id, view)));
  const used = countColours(cels.filter(Boolean));
  const ramps = findRamps(used)
    .map((r, i) => ({ id: `found.${i}`, name: `Colours ${i + 1}`, colours: r.colours, from: "found" }))
    .filter((r) => r.colours.some((c) => !known.has(c)));
  app.foundRamps = { sign, time: performance.now(), ramps };
  return ramps;
}

/**
 * The ramps to choose from for a recoloured copy of a costume, only those that show on it. `body`: it's the body that changes; colours the
 * clothes and the body both have are listed for each.
 */
export function rampsWorn(app, source) {
  const { model } = app;
  const own = usedColours(app, source.layers.map((l) => l.id));
  const body = source.detached ? new Map() : usedColours(app, model.layers.map((l) => l.id));
  const shows = (used, r) => r.colours.some((c) => used.has(hexToPixel(c)));
  const parts = partRamps(source.parts).map((r) => ({ ...r, body: false }));
  const rig = model.rig ? rigRamps(model.rig).map((r) => ({ ...r, body: true })) : [];
  const others = allRamps(app).filter((r) => r.from !== "rig");
  const clothes = others.filter((r) => !own.size || shows(own, r)).map((r) => ({ ...r, body: false }));
  const skin = others.filter((r) => shows(body, r)).map((r) => ({ ...r, body: true, name: clothes.some((o) => o.id === r.id) ? `${r.name}, on the body` : r.name }));
  return [...parts, ...clothes, ...rig, ...skin];
}

/** How many pixels of each colour some layers have. @param {string[] | null} [layerIds] null: all @returns {Map<number, number>} */
export function usedColours(app, layerIds = null) {
  const cels = [];
  for (const layer of allLayers(app.model)) {
    if (layer.kind === "mask" || layer.kind === "ref" || (layerIds && !layerIds.includes(layer.id))) continue;
    cels.push(...(app.doc.cels.get(layer.id)?.values() ?? []));
  }
  return countColours(cels);
}

