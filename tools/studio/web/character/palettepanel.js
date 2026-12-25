/** Colours: the two in hand, the ramps to take them from, and changing colours in the drawing. */

import { attempt } from "../shared/api.js";
import { ask, button, dialog, fields, fill, h, menu, toast } from "../shared/ui.js";
import { hexToPixel, hueRamp, nearestMap, rampMap, readPalette, reducedPalette, turned, writeGpl } from "../../lib/character/colour.js";
import * as edit from "../../lib/character/edit.js";
import { allLayers, freshName, layerOf } from "../../lib/character/model.js";
import { chooseFile, download } from "./sheetfiles.js";
import { allRamps, usedColours } from "./ramps.js";

/** @param {import("./app.js").App} app */
export function palettePanel(app) {
  const [one, two] = ["colour", "second"].map((which) => {
    const input = h("input", { type: "color", "aria-label": which === "colour" ? "Colour" : "Second colour", oninput: () => app.use({ [which]: input.value }) });
    return h("label.hand", { class: which, tip: which === "colour" ? "The colour in hand" : "Second colour, for the right button" }, input);
  });
  const code = h("input.input.mono", { "aria-label": "Colour code", spellcheck: false, maxLength: 7, onchange: () => {
    const hex = /^#?([0-9a-f]{6}|[0-9a-f]{3})$/i.exec(code.value.trim())?.[1].toLowerCase();
    if (hex) app.use({ colour: `#${hex.length === 3 ? [...hex].map((c) => c + c).join("") : hex}` });
    else code.value = app.set.colour;
  } });
  const rows = h("div.ramps");
  const more = button({
    icon: "more",
    kind: "quiet",
    title: "More for colours",
    onclick: () =>
      menu(more, [
        { label: "Make a ramp...", icon: "plus", run: () => void makeRamp(app) },
        { label: "Bring in a palette...", icon: "upload", run: () => void bringIn() },
        { label: "Save the colours as a palette", icon: "download", run: saveAll },
        "-",
        { label: "Change the colours...", icon: "brush", run: () => void recolourDialog(app) },
        { label: "Use fewer colours...", icon: "grid", run: () => void limit() },
      ]),
  });
  const el = h(
    "section.dock.palette",
    null,
    h("header", null, h("h3", null, "Colours"), button({ icon: "plus", kind: "quiet", title: "Make a ramp", onclick: () => void makeRamp(app) }), more),
    h("div.palette-body", null, h("div.hands", null, h("div.hand-pair", null, one, two), code, button({ icon: "refresh", kind: "quiet", title: "Swap them", keys: "X", onclick: () => app.use({ colour: app.set.second, second: app.set.colour }) })), rows),
  );

  async function bringIn() {
    const file = await chooseFile(".hex,.gpl,.txt");
    if (!file) return;
    await attempt(async () => {
      const { name, colours } = readPalette(await file.text(), file.name.replace(/\.\w+$/, ""));
      app.doc.edit("bring in a palette", (m) => void m.ramps.push({ id: freshName("palette", m.ramps.map((r) => r.id)), name: name || "Palette", colours }));
      toast(`${colours.length} colours from ${file.name}.`);
    }, "Couldn't read the palette");
  }
  function saveAll() {
    const colours = [...new Set(allRamps(app).flatMap((r) => r.colours))];
    download(`${app.files.id}.gpl`, writeGpl(app.model.name, colours), "text/plain");
  }
  async function limit() {
    const used = usedColours(app);
    const count = { value: Math.min(48, used.size) };
    const palettes = app.model.ramps.filter((r) => r.colours.length > 7);
    let to = "best";
    const answer = await dialog({
      title: "Use fewer colours",
      message: `This character has ${used.size} colours. Every pixel gets the nearest one that's left, in all layers and frames.`,
      content: h("div", null, fields.select({ label: "Keep", options: [{ value: "best", label: "The most useful ones" }, ...palettes.map((p) => ({ value: p.id, label: `Those of "${p.name}"` }))], value: to, onchange: (v) => (to = v) }), fields.number({ label: "How many", min: 2, max: used.size, value: count.value, onchange: (v) => (count.value = v), help: "Only for the most useful ones" })),
      buttons: [{ label: "Cancel" }, { label: "Change the colours", value: true, kind: "primary" }],
    });
    if (!answer) return;
    const colours = to === "best" ? reducedPalette(used, count.value) : palettes.find((p) => p.id === to).colours;
    const map = nearestMap(used.keys(), colours);
    app.doc.change("use fewer colours", (tx) => edit.recolour(tx, allLayers(tx.model).filter((l) => l.kind !== "mask" && l.kind !== "ref").map((l) => l.id), map));
    toast(`${new Set(usedColours(app).keys()).size} colours now. If the rig draws the frames again, its own colours come back.`);
  }

  function rampMenu(e, ramp) {
    menu(e, [
      { heading: ramp.name },
      { label: "Change these colours in the drawing...", icon: "brush", run: () => void recolourDialog(app, ramp) },
      ramp.from !== "own" && { label: "Keep it as a ramp of the project", icon: "plus", run: () => app.doc.edit("keep a ramp", (m) => void m.ramps.push({ id: freshName("ramp", m.ramps.map((r) => r.id)), name: ramp.name, colours: [...ramp.colours] })) },
      ramp.from === "own" && { label: "Rename...", icon: "edit", run: async () => {
        const name = await ask({ title: "Rename the ramp", value: ramp.name, yes: "Rename" });
        if (name) app.doc.edit("rename the ramp", (m) => void (m.ramps.find((r) => r.id === ramp.id).name = name));
      } },
      ramp.from === "own" && { label: "Add the colour in hand", icon: "plus", run: () => app.doc.edit("add a colour", (m) => { const r = m.ramps.find((x) => x.id === ramp.id); if (!r.colours.includes(app.set.colour)) r.colours.push(app.set.colour); }) },
      { label: "Pick by it: select these colours", icon: "wand", run: () => selectColours(ramp) },
      ramp.from === "own" && "-",
      ramp.from === "own" && { label: "Delete", icon: "trash", danger: true, run: () => app.doc.edit("delete the ramp", (m) => void (m.ramps = m.ramps.filter((r) => r.id !== ramp.id))) },
    ]);
  }
  function selectColours(ramp) {
    const wanted = new Set(ramp.colours.map(hexToPixel));
    const mask = Uint8Array.from(app.pixels(), (p) => (wanted.has(p) ? 1 : 0));
    if (!mask.some(Boolean)) return toast("None of them is on this layer here.", { kind: "info" });
    app.select(mask);
  }

  let shown = "";
  const refresh = () => {
    one.firstChild.value = app.set.colour;
    two.firstChild.value = app.set.second;
    if (document.activeElement !== code) code.value = app.set.colour;
    const ramps = allRamps(app);
    const sign = JSON.stringify(ramps);
    if (sign !== shown) {
      shown = sign;
      fill(rows, ramps.map((ramp) =>
        h(
          "div.ramp",
          { oncontextmenu: (e) => !e.target.closest(".swatch") && rampMenu(e, ramp) },
          h("button.ramp-name.cut", { type: "button", tip: "What to do with this ramp", onclick: (e) => rampMenu(e.currentTarget, ramp) }, ramp.name),
          h(
            "div.ramp-colours",
            null,
            ramp.colours.map((hex) =>
              h("button.swatch", {
                type: "button",
                style: { background: hex },
                dataset: { hex },
                "aria-label": `${ramp.name} ${hex}`,
                onclick: () => app.use({ colour: hex }),
                oncontextmenu: (e) => (e.preventDefault(), app.use({ second: hex })),
              }),
            ),
          ),
        ),
      ));
    }
    for (const s of rows.querySelectorAll(".swatch")) s.setAttribute("aria-pressed", s.dataset.hex === app.set.colour);
  };
  app.on((what) => what !== "live" && what !== "selection" && refresh());
  refresh();
  return { el };
}

const swatches = (colours) => h("div.ramp-colours.big", null, colours.map((c) => h("span.swatch", { style: { background: c } })));

/** Makes a ramp whose shadows turn cool and whose lights turn warm. */
export async function makeRamp(app) {
  const now = { colour: app.set.colour, count: 6, contrast: 100, shift: 24, name: "" };
  const shown = h("div");
  const ramp = () => hueRamp(now.colour, { count: now.count, contrast: now.contrast / 100, shift: now.shift });
  const show = () => fill(shown, swatches(ramp()));
  const set = (key) => (v) => ((now[key] = v), show());
  show();
  const answer = await dialog({
    title: "Make a ramp",
    message: "A row of colours from shadow to light. Shadows turn a little towards blue and lights towards yellow, as in painted pixel art.",
    content: h(
      "div",
      null,
      shown,
      h("div", { style: { height: "10px" } }),
      fields.colour({ label: "Main colour", value: now.colour, onchange: set("colour") }),
      fields.slider({ label: "Steps", min: 3, max: 9, value: now.count, onchange: set("count") }),
      fields.slider({ label: "Contrast", min: 30, max: 160, unit: "%", value: now.contrast, onchange: set("contrast") }),
      fields.slider({ label: "Hue shift", min: 0, max: 60, unit: "°", value: now.shift, onchange: set("shift") }),
      fields.text({ label: "Name", placeholder: "Blue cloth", onchange: set("name") }),
    ),
    buttons: [{ label: "Cancel" }, { label: "Add the ramp", value: true, kind: "primary" }],
  });
  if (!answer) return null;
  const colours = ramp();
  app.doc.edit("make a ramp", (m) => void m.ramps.push({ id: freshName("ramp", m.ramps.map((r) => r.id)), name: now.name || "Ramp", colours }));
  app.use({ colour: colours[Math.floor(colours.length / 2)] });
  return colours;
}

/** A dialog's part to choose what ramps become: a new colour, or turned and lightened. Gives `{el, entries()}`. */
export function rampChanger(ramps, { onchange = () => {} } = {}) {
  const rows = ramps.map((ramp) => ({ ramp, on: ramps.length === 1, to: ramp.colours }));
  const draw = (row) => {
    const middle = row.ramp.colours[Math.floor(row.ramp.colours.length * 0.6)];
    const now = { hue: 0, saturation: 100, light: 100 };
    const after = h("div");
    const show = () => (fill(after, swatches(row.to)), onchange());
    const change = () => {
      row.to = turned(row.ramp.colours, { hue: now.hue, saturation: now.saturation / 100, light: now.light / 100 });
      touched();
    };
    const touched = () => {
      row.on = row.to.some((c, i) => c !== row.ramp.colours[i]);
      show();
    };
    const slide = (key, label, min, max, unit) => fields.slider({ label, min, max, unit, value: now[key], onchange: (v) => ((now[key] = v), change()) });
    show();
    const colour = fields.colour({ label: "New colour", value: middle, onchange: (c) => {
      row.to = hueRamp(c, { count: row.ramp.colours.length, shift: 20 });
      touched();
    } });
    return h("details.changer", { open: ramps.length === 1 }, h("summary", null, h("span.cut", null, row.ramp.name), after), h("div.changer-body", null, colour, slide("hue", "Turn the hue", -180, 180, "°"), slide("saturation", "Strength", 0, 200, "%"), slide("light", "Lightness", 50, 160, "%")));
  };
  return { el: h("div.changers", null, rows.map(draw)), entries: () => rows.filter((r) => r.on).map((r) => ({ from: [...r.ramp.colours], to: [...r.to], ramp: r.ramp })) };
}

/** Changes ramps in the drawing itself. */
export async function recolourDialog(app, only = null) {
  const ramps = only ? [only] : allRamps(app);
  if (!ramps.length) return toast("There are no colours here yet.", { kind: "info" });
  const changer = rampChanger(ramps);
  const scopes = [
    { value: "layer", label: `Only the layer "${app.layer?.name}"` },
    app.at.costume && { value: "costume", label: `The costume "${app.source.name}"` },
    { value: "all", label: "The whole character, with all costumes" },
  ].filter(Boolean);
  let scope = only ? "all" : app.at.costume ? "costume" : "all";
  const answer = await dialog({
    title: "Change the colours",
    width: 520,
    message: "In every frame of what you choose. To keep both, make a variant of the costume instead.",
    content: h("div", null, changer.el, h("div", { style: { height: "8px" } }), fields.select({ label: "Where", options: scopes, value: scope, onchange: (v) => (scope = v) })),
    buttons: [{ label: "Cancel" }, { label: "Change", value: true, kind: "primary" }],
  });
  if (!answer) return;
  const entries = changer.entries();
  if (!entries.length) return;
  const map = new Map(entries.flatMap((e) => [...rampMap(e.from, e.to)]));
  app.doc.change("change the colours", (tx) => {
    const { model } = tx;
    const ids = (scope === "layer" ? [layerOf(model, app.layer.id)] : scope === "costume" ? model.costumes.find((c) => c.id === app.source.id).layers : allLayers(model)).filter((l) => l.kind !== "mask").map((l) => l.id);
    edit.recolour(tx, ids, map);
    for (const { from, to, ramp } of entries) {
      const own = model.ramps.find((r) => r.id === ramp.id);
      if (own) own.colours = to;
      // The rig's own colour follows when all of it changed; its frames are drawn anew from it then.
      if (ramp.from === "rig" && scope !== "layer") followRig(model, ramp, to, from, scope === "costume" ? app.source.id : null);
    }
  });
}

/** Gives the rig the colour that a ramp of it was changed to, so that drawing the frames again doesn't bring the old one back. */
function followRig(model, ramp, to, from, costumeId) {
  const colour = to[Math.min(to.length - 1, 4)];
  if (!ramp.part) {
    if (costumeId) return; // the body's colours belong to everyone
    model.rig.palette[ramp.key] = colour;
    return;
  }
  for (const holder of [model.rig, ...model.costumes]) {
    const part = holder.parts.find((p) => p.id === ramp.part);
    if (part) part.colors = { ...part.colors, [ramp.key]: colour };
  }
}

