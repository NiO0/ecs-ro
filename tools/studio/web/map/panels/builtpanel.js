/** What raised paths, ramps and stone edges can look like, as pictures to choose from. For the panels of the tools and for the properties. */

import { h, setPressed } from "/shared/ui.js";
import { Form } from "../form.js";
import { WIDEST, inShort, landing, leastBox, platformBox, reshaped, without } from "../built.js";
import { clearField } from "../clearing.js";
import { openField } from "../crossings.js";
import { stepWords } from "../tools/layout.js";
import { keyList } from "../takeaway.js";
import { actions, cards } from "./parts.js";

const picture = (name) => `/map/pictures/${name}.webp`;
export const RAILS = [
  { id: "none", name: "None", tip: "Only the coping along the edge" }, { id: "kerb", name: "Kerb", tip: "Low: people can step over it" },
  { id: "parapet", name: "Parapet", tip: "As high as the hips: nobody falls off" }, { id: "battlements", name: "Castle", tip: "Battlements, as on a castle's wall" },
].map((o) => ({ ...o, picture: picture(`rail-${o.id}`) }));
export const STONES = [{ id: "castle_stone", name: "Stone blocks", tip: "Cut stone, as castles have it" }, { id: "rubble_stone", name: "Field stones", tip: "Rough stones, for villages and old places" }].map((o) => ({ ...o, picture: picture(`edge-${o.id}`) }));
export const ENDS = [
  { id: "stairs", name: "Stairs", tip: "Stairs, as far as it takes to reach the ground" }, { id: "ramp", name: "Ramp", tip: "A paved slope to the ground" },
  { id: "wall", name: "Wall", tip: "It just ends, high up: a lookout" }, { id: "join", name: "Joins", tip: "What is there has the same height: a hill, or another path" },
].map((o) => ({ ...o, picture: picture(`end-${o.id}`) }));
export const RAMPS = [
  { id: "earth", name: "Earth", tip: "Soft banks, in any direction: for hills and meadows" }, { id: "rock", name: "Rock", tip: "Rock at its sides: for a way cut into a cliff" },
  { id: "stone", name: "Stone", tip: "Paved, with walls: goes with raised paths and castles" },
].map((o) => ({ ...o, picture: picture(`ramp-${o.id}`) }));

/** Pictures with names to choose one from, two or more in a row. @returns {{el: HTMLElement, refresh: () => void}} */
export function pictures(items, get, set, { label, columns = 2 } = {}) {
  const buttons = items.map((item) => h("button.picture-card", { type: "button", tip: item.tip ?? item.name, dataset: { id: item.id }, onclick: () => set(item.id) }, h("img", { src: item.picture, alt: "", draggable: false }), h("span.name", null, item.name)));
  const refresh = () => buttons.forEach((b, i) => setPressed(b, items[i].id === get()));
  refresh();
  return { el: h("div.pictures", { role: "group", "aria-label": label, style: { "--columns": columns } }, buttons), refresh };
}

const texture = (path) => ({ src: path.replace(/^tools\/studio\/kit\//, "/kit/"), rect: [0, 0, 64, 64] });
/** Grounds that look right between walls: those with a hard edge first. */
const pavings = (kit) => [...kit.catalog.grounds].sort((a, b) => ["stones", "straight"].includes(b.edge) - ["stones", "straight"].includes(a.edge)).map((g) => ({ id: g.id, name: g.name, thumb: texture(g.texture) }));

/** A form that also refreshes the pictures in it. */
export function builtForm() {
  const form = new Form();
  const parts = [];
  const own = form.refresh.bind(form);
  form.refresh = () => (own(), parts.forEach((p) => p.refresh()));
  form.choose = (title, part) => {
    parts.push(part);
    form.add(h("div.choice-block", null, title && h("h4.small", null, title), part.el));
    return part;
  };
  return form;
}

/** Stone, paving, rail and width: what paths and stone ramps share. */
export function stoneFields(form, { kit }, get, set, { rails = true } = {}) {
  form.choose("Stone", pictures(STONES, () => get().edge, (edge) => set({ edge }), { label: "Stone" }));
  if (rails) form.choose("Rail", pictures(RAILS, () => get().rail, (rail) => set({ rail }), { label: "Rail", columns: 4 }));
  form.choose("Paved with", cards(pavings(kit).slice(0, 3), () => get().paving, (paving) => set({ paving }), { label: "Paving", size: 40 }));
}
export const widthField = (form, get, set) => form.field("slider", () => get().width, (width, live) => set({ width }, { live }), { label: "Width", min: 1, max: WIDEST, step: 1, unit: "cells", tip: "Also with [ and ]" });

/** The options of the Paths tool. */
export const PATH_OPTIONS = {
  path(editor) {
    const { paths: tool } = editor.tools;
    const form = builtForm();
    const get = () => tool.path;
    const set = (fields, o) => tool.setPath(fields, o);
    const words = h("p.step-says", { "aria-live": "polite" });
    form.field("slider", () => tool.path.height, (height, live) => set({ height }, { live }), { label: "Height", min: 0.25, max: 6, step: 0.25, tip: "Over the ground where it begins. Page Up and Page Down change it while you draw" });
    form.add(words);
    widthField(form, get, set);
    stoneFields(form, editor, get, set);
    const ends = [{ value: "auto", label: "By itself" }, { value: "stairs", label: "Stairs" }, { value: "ramp", label: "Ramp" }, { value: "wall", label: "Wall" }];
    form.field("select", () => tool.path.start, (start) => set({ start }), { label: "Begins with", options: ends, tip: "By itself: stairs from the ground, and none where it joins a hill or another path" });
    form.field("select", () => tool.path.end, (end) => set({ end }), { label: "Ends with", options: ends });
    openField(form, editor);
    clearField(form, editor);
    form.add(PATH_KEYS());
    const own = form.refresh;
    form.refresh = () => {
      own();
      const { joined } = tool;
      words.textContent = joined === "both" ? "This one joins what's there at both ends, so its height comes from that."
        : joined !== null && Math.abs(joined - tool.path.height) > 0.05 ? `This one is ${inShort(joined)} high, as it joins what's there.` : `${stepWords(tool.path.height, editor.map.max_step).high}.`;
    };
    form.refresh();
    return form;
  },

  platform(editor) {
    const { paths: tool } = editor.tools;
    const form = builtForm();
    const set = (fields, o) => tool.setPath(fields, o);
    form.field("slider", () => tool.path.height, (height, live) => set({ height }, { live }), { label: "Height", min: 0.25, max: 6, step: 0.25 });
    stoneFields(form, editor, () => tool.path, set);
    clearField(form, editor);
    form.add(h("p.note", null, "On a raised path, a click makes a platform of the path's own stone."));
    return form;
  },

  ramp(editor) {
    const { paths: tool } = editor.tools;
    const form = builtForm();
    const get = () => tool.ramp;
    const set = (fields, o) => tool.setRamp(fields, o);
    form.choose(null, pictures(RAMPS, () => tool.ramp.kind, (kind) => set({ kind }), { label: "Kind of ramp", columns: 3 }));
    rampFields(form, editor, get, set);
    clearField(form, editor);
    return form;
  },

  edge: (editor) => edgeForm(editor, true),
};

export const PATH_KEYS = () => keyList([["Click"], "The next bend"], [["Shift", "click"], "A platform at this point"], [["PgUp", "PgDn"], "Higher and lower, while you draw"], [["Alt"], "Not in line with the last point"]);

/** What can be set for a ramp, depending on its kind. */
export function rampFields(form, editor, get, set) {
  widthField(form, get, set);
  if (get().kind === "stone") {
    form.field("choice", () => get().climb, (climb) => set({ climb }), { label: "Goes up by", options: [{ value: "ramp", label: "A slope" }, { value: "stairs", label: "Stairs" }] });
    stoneFields(form, editor, get, set);
  } else {
    const grounds = editor.kit.catalog.grounds.filter((g) => !g.id.startsWith("grass_")).map((g) => ({ value: g.id, label: g.name }));
    form.field("select", () => get().ground ?? "", (ground) => set({ ground: ground || null }), { label: "Painted with", options: [{ value: "", label: "Nothing" }, ...grounds] });
  }
}

/** Rock or stone for the edges of cliffs. @param {boolean} stone only masonry, and rock to take it away again */
export function edgeForm(editor, stone) {
  const { edges } = editor;
  const form = builtForm();
  form.field("choice", () => edges.whole, (whole) => edges.set({ whole }), { label: "Edge of", options: [{ value: true, label: "Whole block" }, { value: false, label: "Brush" }] });
  if (!edges.whole) form.field("slider", () => edges.radius * 2, (d) => edges.set({ radius: d / 2 }), { label: "Size", min: 1, max: 40, step: 1, unit: "cells", tip: "Also with [ and ]" });
  form.choose("Stone walls", pictures(STONES, () => edges.cliff, (cliff) => edges.set({ cliff }), { label: "Stone walls" }));
  if (edges.built) form.choose("Rail", pictures(RAILS, () => edges.rail, (rail) => edges.set({ rail }), { label: "Rail", columns: 4 }));
  const { cliffs } = editor.kit.catalog;
  const natural = cliffs.filter((c) => !STONES.some((s) => s.id === c.id)).slice(0, stone ? 1 : undefined);
  form.choose("Natural", cards(natural.map((c) => ({ id: c.id, name: c.name, thumb: texture(c.texture) })), () => edges.cliff, (cliff) => edges.set({ cliff }), { label: "Rocks", size: 48 }));
  form.add(h("p.note", null, "The edge belongs to the higher ground. Alt-click takes the one that is there."));
  return form;
}

/** Properties of a raised path. */
export function raisedProperties(editor, key, { form, thing, title, common, again }) {
  const set = (fields, { live = false } = {}) => editor.set(key, fields, "change the path", { live });
  const { handles } = editor;
  const ground = (p) => editor.view.groundAt(p.x, p.z);
  const round = (v) => Math.round(v * 100) / 100;
  form.add(title);
  form.field("text", () => thing()?.name, (name) => set({ name }), { label: "Name", placeholder: "Only for you" });
  form.field("number", () => (thing() ? round(thing().points[0].y - ground(thing().points[0])) : undefined), (v, live) => editor.liftTo(key, v, { live }), { label: "Height", step: 0.25, tip: "Over the ground where it begins. All of it goes up. Also Page Up and Page Down" });
  if (platformBox(thing())) return platformProperties(editor, key, { form, thing, set, common, again });
  widthField(form, thing, set);
  stoneFields(form, editor, thing, set);
  /** An end that joins gets the height of what is there; the path climbs to it. */
  const setEnd = (which, kind) => {
    const { points } = thing();
    const i = which === "start" ? 0 : points.length - 1;
    const y = kind === "join" ? landing(without(editor.map, thing().id), points[i].x, points[i].z, thing().width).y : points[i].y;
    set({ [which]: { kind }, ...(Math.abs(y - points[i].y) > 0.01 ? { points: points.map((p, n) => (n === i ? { ...p, y } : p)) } : {}) });
  };
  const kinds = (which) => pictures(ENDS, () => thing()?.[which].kind, (kind) => setEnd(which, kind), { label: which === "start" ? "Its first end" : "Its last end", columns: 4 });
  form.choose("Begins with", kinds("start"));
  form.choose("Ends with", kinds("end"));
  const climbs = () => new Set(thing()?.points.map((p) => p.y)).size > 1;
  const climb = form.field("choice", () => thing()?.climb, (v) => set({ climb: v }), { label: "In between", options: [{ value: "stairs", label: "Stairs" }, { value: "ramp", label: "A slope" }], tip: "How it gets from one height to another" });
  form.field("select", () => `${thing()?.steep ?? ""}`, (steep) => set({ steep: Number(steep) || null }), { label: "Climbs", options: [{ value: "0.34", label: "Gently, with more room" }, { value: "", label: "As usual" }, { value: "1", label: "Steeply, in little room" }], tip: "How steep its stairs and ramps are" });

  // ---- the point that was clicked
  const point = h("div.point-box");
  const point_ = () => thing()?.points[handles.active];
  let sign = "";
  let own = null;
  const drawPoint = () => {
    const p = point_();
    const next = p ? `${handles.active} ${Boolean(p.pad)} ${thing().points.length > 2}` : "none";
    if (next !== sign) {
      sign = next;
      own = null;
      if (!p) point.replaceChildren(h("p.note", null, "Click one of its points on the map: it can become a platform, or have a height of its own."));
      else {
        const index = handles.active;
        own = new Form();
        const change = (label, fields) => handles.change(label, (raised) => ({ points: raised.points.map((q, i) => (i === index ? { ...q, ...fields } : q)) }));
        own.field("number", () => (point_() ? round(point_().y - ground(point_())) : undefined), (v) => change("lift a point", { y: round(ground(point_()) + v) }), { label: "Height", step: 0.25, tip: "Of this point alone: the path climbs to it" });
        own.field("checkbox", () => Boolean(point_()?.pad), (on) => handles.setPlatform(index, on ? [thing().width + 4, thing().width + 4] : null), { label: "Platform", text: "A wide place here" });
        if (p.pad) own.field("numbers", () => point_()?.pad, (pad) => change("change the platform", { pad }), { label: "Cells", names: ["w", "d"], step: 2, min: 1 });
        point.replaceChildren(h("h4.small", null, `Point ${index + 1} of ${thing().points.length}`), own.el, ...(thing().points.length > 2 ? [actions({ label: "Take this point away", icon: "trash", keys: "Del", onclick: () => handles.removePoint(index) })] : []));
      }
    }
    own?.refresh();
  };
  form.add(point);
  form.add(common);
  const refresh = form.refresh;
  form.refresh = () => {
    if (!thing()) return;
    if (platformBox(thing())) return again();
    refresh();
    climb.el.hidden = !climbs();
    drawPoint();
  };
  return form;
}

/** What a platform that stands by itself has instead of ends and points: a size, and one way up. */
function platformProperties(editor, key, { form, thing, set, common, again }) {
  const box = () => thing() && platformBox(thing());
  const change = (label, fields) => editor.handles.change(label, (raised) => reshaped(raised, fields));
  form.field("numbers", () => box() && [box().x1 - box().x0, box().z1 - box().z0], ([w, d]) => {
    const { x0, z0, side } = box();
    const [least, deep] = leastBox(side);
    change("change the platform's size", { x1: x0 + Math.max(least, Math.round(w)), z1: z0 + Math.max(deep, Math.round(d)) });
  }, { label: "Size", names: ["w", "d"], step: 1, min: 2 });
  stoneFields(form, editor, thing, set);
  form.choose("The way up", pictures(ENDS.filter((e) => e.id !== "join").map((e) => (e.id === "wall" ? { ...e, name: "None", tip: "Only paths and ramps that join it lead up" } : e)), () => thing()?.end.kind, (kind) => set({ end: { kind } }), { label: "The way up", columns: 4 }));
  const side = form.field("choice", () => box()?.side, (to) => change("turn the stairs", { side: to }), { label: "On the side", options: [["S", "South"], ["E", "East"], ["N", "North"], ["W", "West"]].map(([value, label]) => ({ value, label: value, tip: label })) });
  const wide = form.field("number", () => thing()?.width, (wide) => change("change the stairs", { wide }), { label: "Its width", step: 2, min: 1, max: WIDEST });
  form.add(common);
  const refresh = form.refresh;
  form.refresh = () => {
    if (!thing()) return;
    if (!box()) return again();
    refresh();
    side.el.hidden = wide.el.hidden = thing().end.kind === "wall";
  };
  return form;
}

/** Properties of a ramp. @param {() => string} how how steep it is, in words */
export function rampProperties(editor, key, { form, thing, title, common, how, again }) {
  const set = (fields, { live = false } = {}) => {
    editor.set(key, fields, "change the ramp", { live });
    if (fields.kind) again();
  };
  form.add(title);
  const says = h("p.step-says");
  form.add(says);
  form.choose(null, pictures(RAMPS, () => thing()?.kind, (kind) => set({ kind, ...(kind === "stone" ? { ground: null } : {}) }), { label: "Kind of ramp", columns: 3 }));
  rampFields(form, editor, () => thing() ?? {}, set);
  form.field("number", () => thing()?.low, (low, live) => set({ low }, { live }), { label: "Foot at", step: 0.25, optional: true, placeholder: "the ground there" });
  form.field("number", () => thing()?.high, (high, live) => set({ high }, { live }), { label: "Top at", step: 0.25, optional: true, placeholder: "the ground there" });
  form.add(common);
  const refresh = form.refresh;
  form.refresh = () => {
    if (!thing()) return;
    refresh();
    says.textContent = how();
  };
  return form;
}
