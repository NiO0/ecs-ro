/** What can be drawn, as pictures; how the next one looks; and the properties of one that's there: paths, fences, hedges and walls. */

import { DRAWN, ROAD } from "/lib/map/index.js";
import { h, setPressed } from "/shared/ui.js";
import { clearField } from "../clearing.js";
import { openField } from "../crossings.js";
import { groundThumb, kindOf, pieceThumb } from "../items.js";
import { keyList } from "../takeaway.js";
import { FAMILIES, HEIGHT, familyOfKind } from "../tools/pencil.js";
import { builtForm } from "./builtpanel.js";
import { cards } from "./parts.js";

const WHAT = [
  { id: "road", name: "Path", tip: "A path on the ground. Fences and walls open where it leads through" }, { id: "fence", name: "Fence", tip: "Fences and palisades: a path through one gives it a gate" },
  { id: "hedge", name: "Hedge", tip: "Hedges, with roses or violets if you like" }, { id: "wall", name: "Garden wall", tip: "Low walls of field stones" },
  { id: "castle", name: "Castle wall", tip: "High walls with battlements; a path through one gives it a gatehouse" }, { id: "path", name: "Raised path", tip: "A paved way on stone, with stairs up to it" },
].map((o) => ({ ...o, picture: `/map/pictures/draw-${o.id}.webp` }));

/** The pictures on top of the Draw panel. @param {() => string} get @param {(id: string) => void} set */
export function whatToDraw(get, set) {
  const buttons = WHAT.map((o) => h("button.picture-card", { type: "button", tip: o.tip, dataset: { mode: o.id }, onclick: () => set(o.id) }, h("img", { src: o.picture, alt: "", draggable: false }), h("span.name", null, o.name)));
  const refresh = () => buttons.forEach((b, i) => setPressed(b, WHAT[i].id === get()));
  refresh();
  return { el: h("div.pictures.what-to-draw", { role: "group", "aria-label": "What to draw", style: { "--columns": 3 } }, buttons), refresh };
}

/** What a path or a wall is made of, and its size. */
function lookFields(form, { kit }, list, family, get, set) {
  if (list === "roads") {
    form.choose("Made of", cards(ROAD.grounds.map((id) => kit.ground(id)).map((g) => ({ id: g.id, name: g.name, thumb: groundThumb(g) })), () => get()?.ground, (ground) => set({ ground }), { label: "What the path is made of", size: 40 }));
    form.field("slider", () => get()?.width, (width, live) => set({ width }, { live }), { label: "Width", min: ROAD.min, max: ROAD.max, step: 0.5, unit: "cells", tip: "Also the wheel while you draw, or [ and ]" });
    return;
  }
  const { kinds } = FAMILIES[family];
  if (kinds.length > 1) form.choose("Kind", cards(kinds.map((id) => ({ id, name: DRAWN[id].name, thumb: pieceThumb(kit.piece(DRAWN[id].piece)) })), () => get()?.kind, (kind) => set({ kind }), { label: "Kind", size: 56, wide: 84 }));
  form.field("slider", () => Math.round((get()?.height ?? 1) * 100), (v, live) => set({ height: v / 100 }, { live }), { label: "Height", min: HEIGHT.min * 100, max: HEIGHT.max * 100, step: 5, unit: "%", tip: "Of its usual height. Also the wheel while you draw, or [ and ]" });
}

/** The options of what is drawn next. */
export function drawOptions(editor) {
  const { pencil } = editor;
  const { family, list } = pencil;
  const form = builtForm();
  if (pencil.away) {
    form.add(h("p.note", null, "Drag along a path, a fence, a hedge or a wall. The part you drag over goes, and the rest stays."));
    form.add(keyList([["Drag"], "Take a part away"], [["Del"], "Take away the whole one you point at"], [["Alt", "drag"], "Draw, for as long as you hold it"], [["Esc"], "Back to drawing"]));
    return form;
  }
  lookFields(form, editor, list, family, () => pencil.fields, (fields) => pencil.set(fields));
  if (list === "roads") openField(form, editor);
  clearField(form, editor);
  form.add(keyList([["Drag"], "Draw freely"], [["Click"], "From corner to corner; Enter ends it"], [["Shift"], "Straight, on the cells"], [["Wheel"], `${list === "roads" ? "Wider or narrower" : "Higher or lower"}, while you draw`], [["Alt", "drag"], "Take a part away"], [["Del"], "Take away what you point at"]));
  form.refresh();
  return form;
}

/** Properties of a path, fence, hedge or wall. */
export function drawnProperties(editor, key, { thing, title, common }) {
  const form = builtForm();
  const list = kindOf(key);
  const word = list === "roads" ? "path" : FAMILIES[familyOfKind(thing().kind)].name;
  const set = (fields, { live = false } = {}) => editor.set(key, fields, `change the ${word}`, { live });
  form.add(title);
  form.field("text", () => thing()?.name, (name) => set({ name }), { label: "Name", placeholder: "Only for you" });
  if (list === "roads") lookFields(form, editor, list, null, thing, set);
  else {
    // One can become any other: what was drawn is only its way.
    const all = Object.values(FAMILIES).flatMap(({ kinds }) => kinds ?? []);
    form.choose("Kind", cards(all.map((id) => ({ id, name: DRAWN[id].name, thumb: pieceThumb(editor.kit.piece(DRAWN[id].piece)) })), () => thing()?.kind, (kind) => set({ kind }), { label: "Kind", size: 48, wide: 66 }));
    lookFields(form, editor, list, "wall", thing, set);
  }
  form.field("checkbox", () => Boolean(thing()?.closed), (closed) => set({ closed }), { label: "", text: "All the way round", tip: "Its end is joined to its beginning" });
  form.add(h("p.note", null, list === "roads" ? "Drag its dots to bend it, its ends to make it longer, its sides to make it wider." : "Drag its dots to bend it, its ends to make it longer. Click a gate to make it something else."));
  form.add(common);
  form.refresh();
  return form;
}
