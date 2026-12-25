/** The outfits down the left side: the bare body and every costume over it, with all that can be done with them. */

import { ask, button, confirm, dialog, empty, fields, fill, h, icon, menu, toast } from "../shared/ui.js";
import * as edit from "../../lib/character/edit.js";
import { costumeOf, keyOf } from "../../lib/character/model.js";
import { newPart } from "../../lib/character/rigdraw.js";
import { change } from "./app.js";
import { OUTFITS } from "./outfits.js";
import { rampChanger } from "./palettepanel.js";
import { rampsWorn } from "./ramps.js";

/**
 * What was chosen for each ramp, as a costume's recolouring. A ramp that had other colours before knows its `first` ones.
 * @param {object[]} ramps from {@link rampsWorn} @param {{ramp: object, to: string[]}[]} changed
 */
function recolouring(ramps, changed) {
  const to = new Map(changed.map((c) => [c.ramp, c.to]));
  const all = ramps.map((r) => ({ from: r.first ?? r.colours, to: to.get(r) ?? r.colours, ...(r.body ? { body: true } : {}) }));
  const differs = (e) => String(e.from) !== String(e.to);
  // The body's changes reach the clothes as well, so clothes that keep these colours have to say so, after it.
  const keeps = (e) => !e.body && all.some((b) => b.body && differs(b) && String(b.from) === String(e.from));
  return all.filter((e) => differs(e) || keeps(e)).sort((a, b) => Boolean(b.body) - Boolean(a.body));
}

/** @param {import("./app.js").App} app @param {{onexport: (costumeId: string | null) => void, draw: () => Promise<void>}} o */
export function wardrobe(app, { onexport, draw }) {
  const rows = h("div.outfits", { role: "listbox", "aria-label": "Costumes", tabIndex: 0 });
  const add = button({ label: "New costume", icon: "plus", class: "grow", onclick: () => menu(add, [
    { heading: "Over the body everyone shares" },
    app.model.rig && { label: "From ready parts...", icon: "shirt", run: () => void fromParts() },
    { label: "Empty, to draw myself", icon: "brush", run: () => void addEmpty() },
    // Both start from the chosen costume: on the bare body there's nothing to copy.
    app.source && { label: `Copy of "${app.source.name}"...`, icon: "copy", run: () => void copyOf(app.source.id) },
    app.source && { label: "The same in other colours...", icon: "refresh", run: () => void variantOf(app.at.costume) },
  ]) });
  const side = button({ icon: "people", title: "All costumes side by side", keys: "Shift+Tab", onclick: () => app.go({ mode: app.at.mode === "lineup" ? "draw" : "lineup" }) });
  const el = h("div.panel.wardrobe", null, h("header.panel-title", null, h("h3", null, "Costumes")), rows, h("div.wardrobe-foot", null, add, side));

  const nameIt = (title, value) => ask({ title, label: "Name", value, yes: "Make it", placeholder: "Mage robe" });

  async function addEmpty() {
    const name = await nameIt("New empty costume", "");
    if (!name) return;
    const costume = app.doc.change(`make the costume ${name}`, (tx) => edit.addCostume(tx, name));
    app.go({ costume: costume.id, layer: costume.layers[0].id, mode: "draw" });
    toast("Draw the clothes on its layer. The body shows through, and stays as it is.", { kind: "info" });
  }
  async function copyOf(id) {
    const name = await nameIt(`Copy of ${costumeOf(app.model, id).name}`, `${costumeOf(app.model, id).name} 2`);
    if (!name) return;
    const costume = app.doc.change(`copy the costume ${name}`, (tx) => {
      const made = edit.copyCostume(tx, id, name);
      if (tx.model.costumes.find((c) => c.id === id).drawn) made.drawn = structuredClone(costumeOf(tx.model, id).drawn);
      return made;
    });
    app.go({ costume: costume.id });
  }
  async function fromParts() {
    let chosen = OUTFITS[0].id;
    const name = fields.text({ label: "Name", placeholder: OUTFITS[0].name, onchange: () => {} });
    const cards = h("div.outfit-cards", { role: "radiogroup", "aria-label": "Begin with" }, OUTFITS.map((o) =>
      h("button.outfit-card", { type: "button", role: "radio", "aria-checked": String(o.id === chosen), dataset: { id: o.id }, onclick: (e) => {
        chosen = o.id;
        for (const c of cards.children) c.setAttribute("aria-checked", String(c.dataset.id === chosen));
        name.el.querySelector("input").placeholder = o.name;
      } }, icon(o.icon), h("b", null, o.name), h("span", null, o.text)),
    ));
    const answer = await dialog({
      title: "New costume from ready parts",
      width: 620,
      message: "The rig fits the parts to the body and draws them on every frame. Change, add or take off parts afterwards, and paint over them.",
      content: h("div", null, cards, name),
      buttons: [{ label: "Cancel" }, { label: "Make it", value: true, kind: "primary" }],
    });
    if (!answer) return;
    const outfit = OUTFITS.find((o) => o.id === chosen);
    const title = name.el.querySelector("input").value.trim() || outfit.name;
    const costume = app.doc.change(`make the costume ${title}`, (tx) => {
      const made = edit.addCostume(tx, title, { layer: false });
      for (const part of outfit.parts) made.parts.push(newPart(tx.model, part.type, part));
      return made;
    });
    app.go({ costume: costume.id, mode: "dress" });
    await draw();
  }

  /** A recolouring that stays linked to its costume. */
  async function variantOf(id) {
    const { model } = app;
    const of = costumeOf(model, id);
    const source = of.of ? costumeOf(model, of.of) : of;
    app.go({ costume: source.id });
    const ramps = rampsWorn(app, source);
    const changer = rampChanger(ramps);
    let name = "";
    const answer = await dialog({
      title: `${source.name} in other colours`,
      width: 540,
      message: `It stays linked: what you draw on "${source.name}" shows in it too.`,
      content: h("div", null, fields.text({ label: "Name", placeholder: `${source.name} 2`, onchange: (v) => (name = v) }), h("div", { style: { height: "8px" } }), changer.el),
      buttons: [{ label: "Cancel" }, { label: "Make it", value: true, kind: "primary" }],
    });
    if (!answer) return;
    const costume = app.doc.change("make a variant", (tx) => edit.addVariant(tx, source.id, name.trim() || `${source.name} 2`, recolouring(ramps, changer.entries())));
    app.go({ costume: costume.id });
  }
  async function recolourVariant(id) {
    const costume = costumeOf(app.model, id);
    const left = new Set(costume.recolour);
    const ramps = rampsWorn(app, costumeOf(app.model, costume.of)).map((r) => {
      const has = [...left].find((e) => Boolean(e.body) === r.body && String(e.from) === String(r.colours));
      left.delete(has);
      return has ? { ...r, first: has.from, colours: has.to } : r;
    });
    ramps.push(...[...left].map((e, i) => ({ id: `left.${i}`, name: "Other colours", first: e.from, colours: e.to, body: Boolean(e.body) })));
    const changer = rampChanger(ramps);
    if (!(await dialog({ title: `Colours of ${costume.name}`, width: 540, content: changer.el, buttons: [{ label: "Cancel" }, { label: "Change", value: true, kind: "primary" }] }))) return;
    app.doc.edit("change the variant's colours", (m) => void (costumeOf(m, id).recolour = recolouring(ramps, changer.entries())));
  }

  async function detach(id) {
    const costume = costumeOf(app.model, id);
    const message = costume.of
      ? `It gets layers of its own. Drawing on "${costumeOf(app.model, costume.of).name}" won't change it any more.${costume.recolour.some((r) => r.body) ? " Nor will changes to the body, because it has other colours here." : ""}`
      : "It gets its own copy of the body. Changes to the body won't reach it any more, and the rig leaves it as it is.";
    if (!(await confirm({ title: `Make ${costume.name} independent?`, message, yes: "Make it independent" }))) return;
    app.doc.change(`make ${costume.name} independent`, (tx) => edit.detach(tx, id));
    toast(`${costume.name} stands on its own now.`);
  }
  async function remove(id) {
    const costume = costumeOf(app.model, id);
    const variants = app.model.costumes.filter((c) => c.of === id);
    const message = [`Its layers go.${variants.length ? ` ${variants.map((v) => v.name).join(", ")} will stand on ${variants.length > 1 ? "their" : "its"} own.` : ""} Sheets that were exported stay in the game. You can undo it.`];
    if (await confirm({ title: `Delete ${costume.name}?`, message, yes: "Delete", danger: true })) change(app, `delete the costume ${costume.name}`, (tx) => edit.removeCostume(tx, id));
  }

  const costumeMenu = (e, id) => {
    const costume = id && costumeOf(app.model, id);
    menu(e, [
      costume && { label: "Rename...", icon: "edit", run: async () => { const name = await ask({ title: "Rename the costume", value: costume.name, yes: "Rename" }); if (name) app.doc.edit("rename the costume", (m) => void (costumeOf(m, id).name = name)); } },
      costume && { label: "Copy...", icon: "copy", disabled: Boolean(costume.of), run: () => void copyOf(id) },
      costume && { label: "The same in other colours...", icon: "refresh", run: () => void variantOf(id) },
      costume?.of && { label: "Change its colours...", icon: "brush", run: () => void recolourVariant(id) },
      costume && { label: "Make it independent...", icon: "unlink", disabled: Boolean(costume.detached), run: () => void detach(id) },
      { label: "Export to the game...", icon: "export", run: () => onexport(id) },
      costume && "-",
      costume && { label: "Move up", icon: "chevron-up", disabled: app.model.costumes[0] === costume, run: () => shift(id, -1) },
      costume && { label: "Move down", icon: "chevron-down", disabled: app.model.costumes.at(-1) === costume, run: () => shift(id, 1) },
      costume && "-",
      costume && { label: "Delete...", icon: "trash", danger: true, run: () => void remove(id) },
    ]);
  };
  const shift = (id, by) => app.doc.edit("move the costume", (m) => {
    const at = m.costumes.findIndex((c) => c.id === id);
    m.costumes.splice(at + by, 0, ...m.costumes.splice(at, 1));
  });

  // The picture beside each name: the first frame of standing, seen from the front left.
  const thumbs = new Map();
  const drawThumb = (canvas, id) => {
    const a = app.model.animations.find((x) => x.id === "idle") ?? app.model.animations[0];
    const view = a.views === "Two" || a.views === "One" ? "SW" : "S";
    const flat = app.flat(keyOf(a.frames[0].id, view), id);
    if (thumbs.get(canvas) === flat) return;
    thumbs.set(canvas, flat);
    const { cel, canvas: picture } = flat;
    const [w, hh] = [cel?.w ?? 1, cel?.h ?? 1];
    [canvas.width, canvas.height] = [w, hh];
    if (picture) canvas.getContext("2d").drawImage(picture, 0, 0);
  };

  let shape = "";
  const refresh = () => {
    const sign = JSON.stringify([app.at.costume, app.model.costumes.map((c) => [c.id, c.name, c.of, c.detached, c.export?.name]), app.model.name]);
    if (sign !== shape) {
      shape = sign;
      const row = (id, name, detail, tip) =>
        h(
          "div.outfit",
          { role: "option", "aria-selected": String(id === app.at.costume), dataset: { id: id ?? "" }, class: detail === "colours" && "variant", onclick: () => app.go({ costume: id, layer: null }), ondblclick: () => app.go({ costume: id, mode: app.model.rig ? (id ? "dress" : "body") : "draw" }), oncontextmenu: (e) => (app.go({ costume: id }), costumeMenu(e, id)) },
          h("span.outfit-thumb", null, h("canvas")),
          h("span.outfit-name", null, h("span.cut", null, name), h("span.faint", null, tip)),
          button({ icon: "more", kind: "quiet", title: `More for ${name}`, onclick: (e) => (e.stopPropagation(), app.go({ costume: id }), costumeMenu(e.currentTarget, id)) }),
        );
      fill(
        rows,
        row(null, "The body", "", "shared by all"),
        app.model.costumes.map((c) => row(c.id, c.name, c.of ? "colours" : "", c.of ? `colours of ${costumeOf(app.model, c.of)?.name}` : c.detached ? "independent" : c.parts.length ? `${c.parts.length} part${c.parts.length > 1 ? "s" : ""}` : "drawn")),
        !app.model.costumes.length && empty({ icon: "shirt", title: "No costumes yet", text: "A costume lies over this body. Whatever you change on the body shows in all of them." }),
      );
    }
    for (const r of rows.querySelectorAll(".outfit")) drawThumb(r.querySelector("canvas"), r.dataset.id || null);
    side.setAttribute("aria-pressed", app.at.mode === "lineup");
  };
  rows.addEventListener("keydown", (e) => {
    const way = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (!way) return;
    e.preventDefault();
    e.stopPropagation();
    const all = [null, ...app.model.costumes.map((c) => c.id)];
    app.go({ costume: all[Math.max(0, Math.min(all.length - 1, all.indexOf(app.at.costume) + way))], layer: null });
  });
  let asked = 0;
  app.on((what) => {
    if (what === "live" || what === "selection" || what === "settings") return;
    asked ||= requestAnimationFrame(() => ((asked = 0), refresh()));
  });
  refresh();
  return { el, fromParts, addEmpty };
}

