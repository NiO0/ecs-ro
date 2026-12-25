/** The panels of the Body and Dress modes: what the rig draws the character and its clothes from. */

import { BODY_PARAMS, EYES, PARTS, PRESETS } from "../../lib/rig/index.js";
import { attempt } from "../shared/api.js";
import { button, empty, fields, fill, h, icon, menu, pick, section, toast } from "../shared/ui.js";
import { GAME_ANIMATIONS, VIEW_LISTS, animationOf, costumeOf, pictures, splitKey } from "../../lib/character/model.js";
import { newPart } from "../../lib/character/rigdraw.js";
import { addAnimation } from "./guides.js";

const SKINS = ["#ffd9c0", "#f0b48c", "#dc9a6c", "#b8744a", "#8a5236", "#5c3626"];
const HAIRS = ["#2e2a36", "#5a3a2a", "#8a5a3c", "#c8823c", "#e8c468", "#b8322c", "#d8d4e0", "#4a6ab0", "#c878a8"];
const EYE_COLOURS = ["#4a78c8", "#3f8a5a", "#8a5a3c", "#7a4aa0", "#b8322c", "#5a5a6a"];

/** @param {import("./app.js").App} app @param {() => Promise<void>} draw */
export function bodyPanel(app, draw) {
  const el = h("div.panel.mode-panel");
  const name = h("div.name-field", null, fields.text({ label: "Name", tidy: (t) => t.trim() || app.model.name, bind: app.doc.bind("rename the character", (m) => m, "name", { write: (v) => (v.trim() ? v : app.model.name) }) }));
  if (!app.model.rig) return drawnPanel(app, el, name);
  const { doc } = app;
  const rig = (m) => m.rig;
  const preset = () => PRESETS[app.model.rig.preset];
  const slider = (key) => {
    const p = BODY_PARAMS[key];
    // What a preset says itself isn't written into the project.
    return fields.slider({ label: p.label, min: p.min, max: p.max, step: p.step, bind: bodyBind(key) });
  };
  const bodyBind = (key) => ({
    get: () => app.model.rig.body[key] ?? preset()[key],
    set: (value, live) => {
      doc.edit(`change the ${(BODY_PARAMS[key]?.label ?? key).toLowerCase().replace(/ \(px\)/, "")}`, (m) => {
        if (value === preset()[key]) delete m.rig.body[key];
        else m.rig.body[key] = value;
      }, { group: `body:${key}` });
      if (!live) doc.seal();
    },
    onchange: (listener) => doc.onchange(listener),
  });
  const colour = (key, label, swatches) => fields.colour({ label, swatches, bind: doc.bind(`change the ${label.toLowerCase()}`, (m) => m.rig?.palette, key) });

  const hairSection = h("div");
  let hairShown = "";
  const hairParts = () => app.model.rig.parts.filter((p) => PARTS[p.type]?.slot === "hair");
  const refresh = () => {
    const now = hairParts()[0];
    const sign = JSON.stringify([now?.id, now?.type]);
    if (sign === hairShown) return;
    hairShown = sign;
    fill(
      hairSection,
      fields.select({
        label: "Hairstyle",
        none: "None",
        options: Object.entries(PARTS).filter(([, p]) => p.slot === "hair").map(([value, p]) => ({ value, label: p.name })),
        value: now?.type ?? null,
        onchange: (type) => doc.edit("change the hairstyle", (m) => {
          const at = m.rig.parts.findIndex((p) => PARTS[p.type]?.slot === "hair");
          // It keeps its id, so its layer and what's painted on it stay.
          const next = type && { ...newPart(m, type), ...(at >= 0 ? { id: m.rig.parts[at].id } : {}) };
          if (at >= 0) m.rig.parts.splice(at, 1, ...(next ? [next] : []));
          else if (next) m.rig.parts.push(next);
        }),
      }),
      now && partFields(app, now.type, () => (m) => m.rig.parts.find((p) => p.id === now.id)),
    );
  };

  fill(
    el,
    name,
    h(
      "div.panel-body.flush",
      null,
      section("Body", [
        fields.select({
          label: "Begin with",
          options: Object.entries(PRESETS).map(([value, p]) => ({ value, label: p.name })),
          bind: { get: () => app.model.rig.preset, set: (value) => doc.edit("change the body", (m) => { m.rig.preset = value; m.rig.body = {}; }), onchange: (l) => doc.onchange(l) },
        }),
        ["height", "head", "shoulders", "hips", "legs", "arms"].map(slider),
      ], { key: "char.body", actions: button({ icon: "refresh", kind: "quiet", title: "Back to the preset's proportions", onclick: () => doc.edit("reset the proportions", (m) => void (m.rig.body = {})) }) }),
      section("Build", ["armSize", "legSize", "chest", "bust", "waist", "belly", "neck", "hands", "feet"].map(slider), { key: "char.build", folded: true }),
      section("Colours", [colour("skin", "Skin", SKINS), colour("hair", "Hair", HAIRS), colour("eyes", "Eyes", EYE_COLOURS), colour("underwear", "Underwear")], { key: "char.colours" }),
      section("Face and hair", [
        fields.select({ label: "Eyes", options: Object.entries(EYES).map(([value, e]) => ({ value, label: e.name })), bind: bodyBind("eyes") }),
        fields.slider({ label: "Jaw", min: 0.9, max: 1.2, step: 0.02, bind: bodyBind("jaw") }),
        fields.select({ label: "Underwear", options: [{ value: "top", label: "Top and shorts" }, { value: "shorts", label: "Shorts" }], bind: bodyBind("undergarment") }),
        hairSection,
      ], { key: "char.face" }),
    ),
  );
  refresh();
  return { el, refresh };
}

/** For a character drawn by hand: which of the game's animations are there, and what's still empty. */
function drawnPanel(app, el, name) {
  const { doc } = app;
  const list = h("div.need-list");
  const head = fields.checkbox({ text: "The game puts a head on it", help: "For a body drawn without one: it gets the player's hairstyle and headgear. Say where the neck is in Anchors.", bind: { get: () => Boolean(app.model.headless), set: (on) => doc.edit(on ? "leave the head to the game" : "give it its own head", (m) => { if (on) m.headless = true; else delete m.headless; }), onchange: (l) => doc.onchange(l) } });
  /** The first empty picture of an animation, and how many there are. */
  const gaps = (a) => {
    const empties = pictures(app.model, [a.id]).filter(({ key }) => !app.flat(key).cel);
    return { count: empties.length, all: a.frames.length * VIEW_LISTS[a.views].length, first: empties[0]?.key };
  };
  const goTo = (a, key) => {
    const [frame, view] = key ? splitKey(key) : [];
    app.go({ mode: "draw", animation: a.id, index: Math.max(0, a.frames.findIndex((f) => f.id === frame)), ...(view ? { view } : {}) });
  };
  let shown = "";
  const refresh = () => {
    const { model } = app;
    const ids = [...new Set([...Object.keys(GAME_ANIMATIONS), ...model.animations.map((a) => a.id)])];
    const rows = ids.map((id) => ({ id, a: animationOf(model, id) })).map((r) => ({ ...r, ...(r.a ? gaps(r.a) : {}) }));
    const sign = JSON.stringify([rows.map((r) => [r.id, r.count, r.all, r.first]), app.at.animation, app.at.costume]);
    if (sign === shown) return;
    shown = sign;
    fill(list, rows.map(({ id, a, count, all, first }) =>
      h("div.need", { class: a && id === app.at.animation && "active", onclick: a && (() => app.go({ animation: id })) },
        h("span.need-mark", { class: !a ? "missing" : count ? "begun" : "done" }, icon(!a ? "minus" : count ? "pencil" : "check")),
        h("span.grow", null, h("b", null, GAME_ANIMATIONS[id] ?? id), h("span.dim", null, !a ? "not there yet" : count === all ? `${all} empty pictures` : count ? `${all - count} of ${all} pictures drawn` : `all ${all} pictures drawn`)),
        !a ? button({ label: "Add", kind: "quiet", title: "Add its frames, empty", onclick: (e) => (e.stopPropagation(), void attempt(() => addAnimation(app, { id }))) })
          : count ? button({ label: "Draw", kind: "quiet", title: "Go to its first empty picture", onclick: (e) => (e.stopPropagation(), goTo(a, first)) }) : null)));
  };
  fill(el, name, h("div.panel-body.flush", null,
    section("What the game asks for", [h("p.hint", null, "It stands still wherever an animation is missing."), list], { key: "char.needs" }),
    section("Head", [head], { key: "char.ownhead" })));
  refresh();
  return { el, refresh };
}

/** Fields for a part's options and colours. @param {() => (m: object) => object} find finds the part in the project */
export function partFields(app, type, find) {
  const def = PARTS[type];
  const { doc } = app;
  const at = find();
  const group = (which) => (m) => {
    const part = at(m);
    return part && (part[which] ??= {});
  };
  return [
    Object.entries(def.params ?? {}).map(([key, p]) => {
      const bind = doc.bind(`change the ${def.name.toLowerCase()}`, group("params"), key, { read: (v) => v ?? p.value });
      if (typeof p.value === "boolean") return fields.checkbox({ text: p.label, bind });
      if (p.options) return fields.select({ label: p.label, options: Object.entries(p.options).map(([value, label]) => ({ value, label: label.name ?? label })), bind });
      return fields.slider({ label: p.label, min: p.min, max: p.max, step: p.step, bind });
    }),
    Object.entries(def.colors ?? {}).map(([key, c]) => {
      const usual = def.slot === "hair" && key === "main" ? null : c.value;
      return fields.colour({ label: c.label, bind: doc.bind(`change the ${def.name.toLowerCase()}'s colour`, group("colors"), key, { read: (v) => v ?? usual ?? app.model.rig.palette.hair }) });
    }),
  ];
}

const SLOTS = { legs: "Clothes", top: "Clothes", over: "Clothes", belt: "Clothes", back: "Clothes", feet: "Clothes", hands: "Clothes", armour: "Armour", shoulders: "Armour", headgear: "On the head", hair: "On the head", weapon: "In the hands", shield: "In the hands" };

/** What a costume is made of. @param {import("./app.js").App} app @param {{fromParts: () => Promise<void>, addEmpty: () => Promise<void>}} outfits */
export function dressPanel(app, outfits) {
  const el = h("div.panel.mode-panel");
  const { doc } = app;
  const open = new Set();
  let shown = "";

  const find = (id) => (m) => costumeOf(m, app.source?.id)?.parts.find((p) => p.id === id);
  async function addPart() {
    const { source } = app;
    const items = Object.entries(PARTS).map(([id, p]) => ({ id, name: p.name, group: SLOTS[p.slot] ?? "More", thumb: { icon: { "In the hands": "sword", Armour: "bag", "On the head": "person" }[SLOTS[p.slot]] ?? "shirt" } }));
    const type = await pick({ title: "Which part?", items, asList: true });
    if (!type) return;
    const id = doc.change(`put on ${PARTS[type].name.toLowerCase()}`, (tx) => {
      const part = newPart(tx.model, type);
      costumeOf(tx.model, source.id).parts.push(part);
      return part.id;
    });
    open.add(id);
    refresh();
  }
  const refresh = () => {
    const { costume, source, model } = app;
    const sign = JSON.stringify([costume?.id, costume?.of, costume?.detached, costume?.name, source?.name, model.costumes.length, source?.parts.map((p) => [p.id, p.type, p.name])]);
    if (sign === shown) return;
    shown = sign;
    if (!model.rig) return void fill(el, empty({ icon: "shirt", title: "No parts for this character", text: "It was made from pictures, and the ready parts only fit the posable body. Make an empty costume and draw it.", action: button({ label: "New empty costume", icon: "plus", kind: "primary", onclick: () => void outfits.addEmpty() }) }));
    if (!costume) return void fill(el, empty({ icon: "shirt", title: model.costumes.length ? "Choose a costume to dress" : "Dress the character", text: model.costumes.length ? "This is the bare body that all costumes share. Choose one of them on the left, or make a new one." : "Put ready clothes and armour on, or draw your own. The body underneath stays shared.", action: button({ label: "New costume", icon: "plus", kind: "primary", onclick: () => void outfits.fromParts() }) }));
    if (costume.of) return void fill(el, empty({ icon: "refresh", title: `${source.name} in other colours`, text: `Its parts are those of "${source.name}".`, action: button({ label: `Go to ${source.name}`, onclick: () => app.go({ costume: source.id }) }) }));
    if (costume.detached) return void fill(el, empty({ icon: "unlink", title: "This costume is independent", text: "It has its own drawings of everything, so the rig doesn't dress it any more. Draw on its layers." }));
    fill(
      el,
      h("header.panel-title", null, h("h3.cut", null, costume.name), button({ label: "Add a part", icon: "plus", onclick: () => void addPart() })),
      h(
        "div.panel-body.flush",
        null,
        costume.parts.map((part) => {
          const def = PARTS[part.type];
          if (!def) return null;
          const actions = button({ icon: "more", kind: "quiet", title: `More for ${def.name}`, onclick: (e) => menu(e.currentTarget, [
            { label: "Put another in its place...", icon: "refresh", run: () => void swap(part) },
            "-",
            { label: "Take it off", icon: "trash", danger: true, run: () => takeOff(part.id) },
          ]) });
          const s = section(def.name, partFields(app, part.type, () => find(part.id)), { actions, folded: !open.has(part.id) });
          s.querySelector(".fold").addEventListener("click", () => (s.classList.contains("folded") ? open.delete(part.id) : open.add(part.id)));
          s.querySelector(".fold").prepend(h("span.part-dot", { style: { background: Object.values(part.colors ?? {})[0] ?? "var(--line-strong)" } }));
          return s;
        }),
        !costume.parts.length && empty({ icon: "shirt", title: "Nothing on yet", text: "Add clothes, armour, a hat or something for the hands.", action: button({ label: "Add a part", icon: "plus", kind: "primary", onclick: () => void addPart() }) }),
      ),
    );
  };
  async function swap(part) {
    const { slot } = PARTS[part.type];
    const type = await pick({ title: `Instead of ${PARTS[part.type].name}`, asList: true, items: Object.entries(PARTS).filter(([id, p]) => p.slot === slot && id !== part.type).map(([id, p]) => ({ id, name: p.name, thumb: { icon: "shirt" } })) });
    if (!type) return;
    doc.change("swap a part", (tx) => {
      const { parts } = costumeOf(tx.model, app.source.id);
      parts.splice(parts.findIndex((p) => p.id === part.id), 1, newPart(tx.model, type));
    });
  }
  const takeOff = (id) => {
    doc.edit(`take off ${PARTS[find(id)(app.model).type].name.toLowerCase()}`, (m) => {
      const c = costumeOf(m, app.source.id);
      c.parts = c.parts.filter((p) => p.id !== id);
    });
    toast("Taken off. If you painted on it, that stays as a layer of its own once the frames are drawn.", { kind: "info" });
  };
  refresh();
  return { el, refresh };
}

