/** The layers of what's worn, front first: the costume's own, and the body's that it lies on. */

import { ask, button, dialog, fields, h, itemList, menu, pick, shortcuts, toast } from "../shared/ui.js";
import { asReference } from "../../lib/character/create.js";
import * as edit from "../../lib/character/edit.js";
import { layerOf, ownerOf, pictures } from "../../lib/character/model.js";
import { paintedPixels } from "../../lib/character/cel.js";
import { attempt } from "../shared/api.js";
import { change } from "./app.js";
import { readSheet } from "./sheetfiles.js";

const ICON = { rig: "person", paint: "brush", mask: "eye-off", ref: "image" };
const KIND = { rig: "Drawn by the rig. What you paint on it stays when it's drawn again.", paint: "Yours alone", mask: "Hides what it covers of the body, in this costume", ref: "Only to look at: it isn't exported" };

/** @param {import("./app.js").App} app */
export function layersPanel(app) {
  const list = itemList({
    label: "Layers",
    onselect: (id) => app.go({ layer: id }),
    onopen: (id) => rename(id),
    onmenu: (e, row) => layerMenu(e, row),
    ondelete: (row) => remove(row.layer.id),
    onmove: (from, to) => move(from, to),
    describe: ({ layer, shared, hidden, mask }) => ({
      id: layer.id,
      name: layer.name,
      icon: ICON[layer.kind],
      detail: [layer.opacity !== undefined && layer.opacity < 1 && `${Math.round(layer.opacity * 100)}%`, shared && app.at.costume && "body"].filter(Boolean).join(" · "),
      extra: h(
        "span.layer-buttons",
        null,
        button({ icon: layer.locked ? "lock" : "unlock", kind: "quiet", class: layer.locked ? "" : "rare", title: layer.locked ? "Unlock" : "Lock", onclick: (e) => (e.stopPropagation(), toggleLock(layer.id)) }),
        button({ icon: hidden ? "eye-off" : "eye", kind: "quiet", class: hidden ? "off" : "", title: hidden ? "Show" : shared && app.at.costume ? "Hide under this costume" : mask ? "Don't hide with it" : "Hide", onclick: (e) => (e.stopPropagation(), app.show(layer.id, hidden)) }),
      ),
    }),
    nothing: "No layers yet. Draw the frames, or add a layer.",
  });

  const editable = () => {
    if (!app.costume?.of) return true;
    toast(`"${app.costume.name}" only changes the colours of "${app.source.name}". Its layers are there.`, { kind: "info", action: { label: "Go there", run: () => app.go({ costume: app.source.id }) } });
    return false;
  };
  const toggleLock = (id) => app.doc.edit("lock the layer", (m) => {
    const layer = layerOf(m, id);
    layer.locked ? delete layer.locked : (layer.locked = true);
  });

  async function rename(id) {
    const name = await ask({ title: "Rename the layer", value: layerOf(app.model, id).name, yes: "Rename" });
    if (name) app.doc.edit("rename the layer", (m) => void (layerOf(m, id).name = name));
  }
  function add(kind = "paint") {
    if (!editable()) return;
    const { costume } = app.at;
    const over = app.layer && app.layer.kind !== "mask" ? app.layer.id : null;
    // Over the body's layers a costume's own begin above the clothes that are there.
    const layer = app.doc.change("add a layer", (tx) => edit.addLayer(tx, costume, kind === "mask" ? { name: "Hide parts", kind: "mask", id: "hide" } : { name: "Paint", over: over && ownerOf(app.model, over) === costume ? over : null }));
    app.go({ layer: layer.id });
  }
  function remove(id) {
    if (!editable()) return;
    const layer = layerOf(app.model, id);
    if (app.at.costume && !ownerOf(app.model, id)) return toast("This layer is the body's, which every costume shares. Hide it here with the eye, or delete it at the bare body.", { kind: "info" });
    if (layer.part) toast(`"${layer.name}" comes back when the frames are drawn again. To take it off for good, remove it in the Dress mode.`, { kind: "info" });
    change(app, "delete the layer", (tx) => edit.removeLayer(tx, id));
  }
  function duplicate(id) {
    if (!editable()) return;
    const layer = app.doc.change("duplicate the layer", (tx) => edit.duplicateLayer(tx, id, app.at.costume));
    app.go({ layer: layer.id });
  }
  function below(id) {
    const own = app.stack().filter((w) => w.layer.kind !== "ref" && ownerOf(app.model, w.layer.id) === ownerOf(app.model, id));
    return own[own.findIndex((w) => w.layer.id === id) - 1]?.layer;
  }
  async function mergeDown(id) {
    if (!editable()) return;
    const [upper, lower] = [layerOf(app.model, id), below(id)];
    if (!lower) return toast("There's nothing below to join it with.", { kind: "info" });
    app.doc.change(`join ${upper.name} with ${lower.name}`, (tx) => edit.mergeLayers(tx, id, lower.id));
    app.go({ layer: lower.id });
  }
  function move(from, to) {
    if (!editable()) return;
    // The list is front first and has masks in it, which have no place of their own.
    const rows = list.items;
    const row = rows[from];
    if (row.mask) return list.refresh();
    const next = rows.filter((r) => r !== row);
    next.splice(to, 0, row);
    const order = next.filter((r) => !r.mask).reverse();
    app.doc.change("move the layer", (tx) => edit.moveLayer(tx, app.source?.id ?? null, row.layer.id, order.indexOf(row)));
  }

  async function settings(id) {
    const layer = layerOf(app.model, id);
    const find = (m) => layerOf(m, id);
    await dialog({
      title: layer.name,
      width: 420,
      content: h(
        "div",
        null,
        fields.text({ label: "Name", bind: app.doc.bind("rename the layer", find, "name") }),
        fields.slider({ label: "See-through", min: 10, max: 100, step: 5, unit: "%", tip: "Only while you draw: the game always shows it solid", bind: app.doc.bind("change how it's seen", find, "opacity", { read: (v) => Math.round((v ?? 1) * 100), write: (v) => (v >= 100 ? undefined : v / 100) }) }),
        layer.kind !== "mask" && fields.select({
          label: "Belongs to",
          help: "The head's layers are left out of a body that wears the game's heads, and the weapon's where the game shows its own.",
          options: [{ value: "body", label: "The body" }, { value: "head", label: "The head" }, { value: "weapon", label: "The weapon" }],
          bind: app.doc.bind("change what it belongs to", find, "group"),
        }),
      ),
      buttons: [{ label: "Done", kind: "primary" }],
    });
  }

  async function reference() {
    const sheet = await pick({ title: "Which sheet do you want to draw from?", items: app.catalog.sprites.filter((s) => s.kind === "body" && !s.error) });
    if (!sheet) return;
    await attempt(async () => {
      const { models, image } = await readSheet(sheet);
      const cels = asReference(app.model, models, image);
      if (!cels.size) return toast("That sheet has none of this character's animations.", { kind: "info" });
      const name = app.catalog.sprites.find((s) => s.ref === sheet)?.name ?? sheet;
      const layer = app.doc.change("add a picture to draw from", (tx) => {
        const made = edit.addLayer(tx, app.source?.id ?? null, { name: `Look at: ${name}`, kind: "ref", id: "look", opacity: 0.5, locked: true, guide: sheet });
        for (const [key, cel] of cels) tx.set(made.id, key, cel);
        return made;
      });
      app.go({ layer: layer.id });
      toast("It lies on top, half see-through and locked. It won't be exported.", { kind: "info" });
    });
  }

  function layerMenu(e, { layer, mask }) {
    const painted = layer.kind === "rig" ? pictures(app.model).reduce((n, { key }) => n + paintedPixels(app.doc.drawnOf(layer.id, key), app.doc.celOf(layer.id, key), ...app.size), 0) : 0;
    menu(e, [
      { heading: painted ? `${KIND.rig} ${painted} pixels painted.` : KIND[layer.kind] },
      { label: "Rename...", icon: "edit", run: () => void rename(layer.id) },
      { label: "Settings...", icon: "settings", run: () => void settings(layer.id) },
      { label: "Duplicate", icon: "copy", run: () => duplicate(layer.id) },
      !mask && { label: "Join with the one below", icon: "chevron-down", disabled: !below(layer.id), run: () => void mergeDown(layer.id) },
      layer.kind === "rig" && { label: "Take back what was painted on this frame", icon: "undo", disabled: app.doc.celOf(layer.id, app.key) === app.doc.drawnOf(layer.id, app.key), run: () => app.doc.change("take back the paint", (tx) => tx.set(layer.id, app.key, tx.drawn(layer.id, app.key))) },
      layer.kind === "rig" && layer.part && { label: "Keep it as my own drawing", icon: "unlink", run: () => void free(layer) },
      "-",
      { label: "Delete", icon: "trash", keys: "Del", danger: true, run: () => remove(layer.id) },
    ]);
  }
  function joinAll() {
    const made = app.doc.change("join the costume", (tx) => edit.flattenTo(tx, app.at.costume, app.source.name));
    if (!made) return toast("This costume has no layers to join.", { kind: "info" });
    app.go({ layer: made.id });
    toast("Joined. What lies behind the body or belongs to the head stays apart. The rig leaves this costume alone from now on.", { kind: "info" });
  }
  /** The part goes from the rig along with it, or it would be drawn twice. */
  async function free(layer) {
    app.doc.change("make the layer my own", (tx) => {
      const owner = ownerOf(tx.model, layer.id);
      const costume = tx.model.costumes.find((c) => c.id === owner);
      const { layers } = costume ?? tx.model;
      const mine = layers.filter((l) => l.kind === "rig" && l.part === layer.part);
      for (const l of mine) edit.freeLayer(tx, l.id);
      const parts = costume ? costume.parts : tx.model.rig.parts;
      const at = parts.findIndex((p) => p.id === layer.part);
      if (at >= 0) {
        parts.splice(at, 1);
        // So the frames don't count as out of date: they show just what they did.
        const drawn = costume ? costume.drawn : tx.model.rig.drawn;
        if (drawn) drawn.parts = drawn.parts.filter((p) => p.id !== layer.part);
      }
    });
    toast("The rig leaves this layer alone from now on.");
  }

  const more = button({
    icon: "more",
    kind: "quiet",
    title: "More kinds of layers",
    onclick: () =>
      menu(more, [
        { label: "Layer to paint on", icon: "brush", keys: "Shift+N", run: () => add() },
        { label: "Mask: hide parts of the body", icon: "eye-off", disabled: !app.at.costume || Boolean(app.costume?.of), run: () => (add("mask"), toast("Draw where the body should be hidden under this costume.", { kind: "info" })) },
        { label: "Picture to draw from...", icon: "image", run: () => void reference() },
        "-",
        { label: "Join the costume's layers", icon: "layers", disabled: !app.at.costume || Boolean(app.costume?.of), run: joinAll },
      ]),
  });
  shortcuts.add({ keys: "Shift+N", label: "New layer", group: "Layers", when: () => app.at.mode === "draw", run: () => add() });

  const el = h(
    "section.dock.layers",
    null,
    h("header", null, h("h3", null, "Layers"), button({ icon: "plus", kind: "quiet", title: "New layer to paint on", keys: "Shift+N", onclick: () => add() }), more),
    list,
  );

  let shown = null;
  const refresh = () => {
    const sign = [app.doc.look, app.at.costume];
    if (!shown || sign.some((s, i) => s !== shown[i])) {
      shown = sign;
      list.items = edit.listedLayers(app.model, app.source?.id ?? null).reverse();
    }
    if (list.selected !== app.at.layer) list.selected = app.at.layer;
  };
  app.on((what) => (what === "doc" || what === "at") && refresh());
  refresh();
  return { el };
}
