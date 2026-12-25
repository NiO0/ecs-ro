/** What's chosen, on the right: its values to change, and what can be done with it. */

import { button, empty, fill, h, icon, pick, thumb } from "/shared/ui.js";
import { ROLES, newGuard } from "/lib/level.js";
import { groundHeight, mergeDirty, rampInfo, updatePiece, updateWater } from "/lib/map/index.js";
import { inShort, platformBox, steepWords } from "../built.js";
import { Form } from "../form.js";
import { NAMES, describe, find, kindOf, pieceThumb, put, placeOf } from "../items.js";
import { mobLook } from "../people.js";
import { connectWater } from "../waterways.js";
import { builtForm, raisedProperties, rampProperties } from "./builtpanel.js";
import { drawnProperties } from "./drawpanel.js";
import { blenderPart } from "./mypieces.js";
import { actions, compass } from "./parts.js";

const LIGHTS = ["#ffcc8c", "#ff9a4d", "#fff1d6", "#cfe2ff", "#8fd0ff", "#a8ffc2", "#d9a8ff"];

export function properties(editor) {
  const el = h("div.properties");
  let form = null;
  let shown = null;
  /** Blender's part, if it's about a piece. */
  let own = null;

  /** Name and picture of the one thing that's shown; both may change while it's chosen. */
  let head = null;
  const title = (d, detail) => {
    const name = h("h3");
    const picture = h("div.prop-picture");
    let was;
    const set = (now) => {
      const sign = JSON.stringify([now.name, now.thumb ?? now.icon]);
      if (sign === was) return;
      was = sign;
      name.textContent = now.name;
      fill(picture, thumb(now.thumb ?? { icon: now.icon }, { size: 48 }));
    };
    set(d);
    head = { set };
    return h("div.prop-title", null, picture, h("div.grow", null, name, h("div.faint", null, detail)));
  };
  const { doc, kit } = editor;
  const { map } = editor;

  const common = (key) => {
    const kind = kindOf(key);
    return actions(
      !["water", "player_spawn", "interiors"].includes(kind) && { icon: "rotate", title: "Turn", keys: "R", onclick: () => editor.turn(kind === "npcs" ? 45 : 90) },
      !["water", "player_spawn"].includes(kind) && { icon: "copy", title: "Duplicate", keys: "Ctrl+D", onclick: () => editor.duplicate() },
      { icon: "fit", title: "Look at it", keys: "F", onclick: () => editor.look() },
      kind !== "player_spawn" && { icon: "trash", title: "Delete", keys: "Del", kind: "danger", onclick: () => editor.remove() },
    );
  };

  /** Fields of one thing: `f("slider", "count", {...})` reads and writes its `count`. */
  const about = (key) => {
    const form = new Form();
    const thing = () => find(map, key);
    const f = (kind, name, options = {}, { get = (t) => t[name], put: write = (v) => ({ [name]: v }) } = {}) =>
      form.field(kind, () => (thing() ? get(thing()) : undefined), (v, live) => editor.set(key, write(v, thing()), `change ${options.label?.toLowerCase() || name}`, { live }), options);
    return { form, thing, f };
  };

  const KINDS = {
    pieces(key) {
      const { form, thing } = about(key);
      const info = kit.piece(thing().piece);
      const set = (label, fields, live) => {
        const p = thing();
        if (p) editor.set(key, typeof fields === "function" ? fields(p) : fields, label, { live });
      };
      const inside = Boolean(info?.interior);
      form.add(title(describe(map, kit, editor.catalog, key), info?.category ?? ""));
      if (thing().locked) form.add(h("div.row.note", null, icon("lock"), h("span.grow", null, "Locked"), button({ label: "Unlock", onclick: () => editor.lock() })));
      form.field("numbers", () => [thing()?.x, thing()?.z], ([x, z], live) => set("move", { x, z }, live), { label: "Place", names: ["x", "z"], step: inside ? 1 : 0.5 });
      form.field("checkbox", () => thing()?.y === null, (on) => set("change height", (p) => ({ y: on ? null : Math.round(editor.live.rest(p) * 100) / 100 })), { label: "Height", text: "Stands on the ground" });
      const height = form.field("number", () => (thing() ? Math.round(editor.live.rest(thing()) * 100) / 100 : undefined), (y, live) => set("change height", { y }, live), { label: "", step: 0.25 });
      height.el.classList.add("height-field");
      const extra = { refresh: () => (height.el.hidden = thing()?.y === null) };
      form.field("slider", () => thing()?.yaw, (yaw, live) => set("turn", { yaw: yaw % 360 }, live), { label: "Turned", min: 0, max: 359, step: inside ? 90 : 1, unit: "°" });
      if (!inside) form.field("slider", () => Math.round((thing()?.scale ?? 1) * 100), (s, live) => set("change size", { scale: s / 100 }, live), { label: "Size", min: 25, max: 300, step: 5, unit: "%" });
      else form.add(h("p.note", null, "People can walk into this building, so it stands on whole cells at its own size."));
      form.add(common(key));
      form.add(actions({ label: "Replace...", icon: "refresh", onclick: () => editor.replace() }, { label: "All like this", icon: "select", onclick: () => editor.selectAlike() }));
      if (info) form.add((own = blenderPart(editor, info, () => (thing() && !thing().locked ? [thing().id] : []))));
      const fresh = form.refresh.bind(form);
      form.refresh = () => (fresh(), extra.refresh());
      extra.refresh();
      return form;
    },

    npcs(key) {
      const { form, thing, f } = about(key);
      const { catalog } = editor;
      form.add(title(describe(map, kit, catalog, key), "Person"));
      f("text", "name", { label: "Name" });
      form.field("pick", () => null, (id) => {
        const c = editor.catalog.cast.find((m) => m.id === id);
        if (c) editor.set(key, { name: c.name, sprite: c.sprite, head: c.head ?? null, hair: c.hair ?? 0, dialogue: c.dialogue ?? thing().dialogue, role: c.role ?? null }, `make them ${c.name}`);
        shown = null;
        refresh();
      }, { label: "From the cast", none: "Choose...", title: "Who is it?", items: () => editor.catalog.cast.filter((c) => c.sprite).map((c) => ({ id: c.id, ref: c.id, name: c.name, detail: c.title, thumb: editor.catalog.sprites.find((s) => s.ref === c.sprite) })) });
      f("pick", "sprite", { label: "Body", title: "Which body?", items: () => editor.catalog.sprites });
      f("pick", "head", { label: "Head", title: "Which head?", none: "None: it's part of the body", items: () => editor.catalog.heads });
      const rows = catalog.heads.find((s) => s.ref === thing().head)?.rows ?? 1;
      if (rows > 1) f("slider", "hair", { label: "Hair colour", min: 0, max: rows - 1, step: 1 });
      const way = compass(() => thing()?.facing, (facing) => editor.set(key, { facing }, "turn them"));
      form.add(h("div.field", null, h("div.field-label", null, "Looks to"), way.el));
      f("pick", "dialogue", { label: "Conversation", title: "What do they say?", asList: true, thumbs: false, items: () => editor.catalog.dialogues.map((d) => ({ ...d, ref: d.ref ?? d.id, detail: d.preview })), onopen: (id) => editor.openDialogue(id) }, { get: (t) => t.dialogue || null, put: (v) => ({ dialogue: v ?? "" }) });
      f("select", "role", { label: "Sign", none: "No sign", options: ROLES, tip: "The bubble over their head tells what they do" });
      form.field("checkbox", () => Boolean(thing()?.guard), (on) => {
        editor.set(key, { guard: on ? newGuard() : null }, on ? "make them a guard" : "no guard any more");
        shown = null;
        refresh();
      }, { label: "Guard", text: "Fights monsters that come near" });
      if (thing().guard) {
        const g = (name, options, kind = "slider") => f(kind, name, options, { get: (t) => t.guard?.[name], put: (v, t) => ({ guard: { ...t.guard, [name]: v } }) });
        g("watch", { label: "Sees", min: 1, max: 20, step: 0.5, unit: "cells" });
        g("leash", { label: "Goes", min: 1, max: 40, step: 0.5, unit: "cells", tip: "How far from their place they follow" });
        g("atk", { label: "Damage", names: ["from", "to"].map((n) => n[0]), min: 1, step: 1 }, "numbers");
        g("attack_delay", { label: "Hits every", min: 0.3, max: 5, step: 0.1, unit: "s" });
        g("speed", { label: "Speed", min: 1, max: 12, step: 0.5 });
      }
      form.add(common(key));
      const fresh = form.refresh.bind(form);
      form.refresh = () => (fresh(), way.refresh());
      return form;
    },

    spawners(key) {
      const { form, thing, f } = about(key);
      form.add(title(describe(map, kit, editor.catalog, key), "They appear here and roam about"));
      f("pick", "mob", { label: "Monster", title: "Which monster?", items: () => editor.catalog.mobs.map((m) => ({ id: m.id, ref: m.ref ?? m.id, name: m.name, detail: m.level ? `level ${m.level}` : "", thumb: editor.catalog.sprites.find((s) => s.ref === m.sprite) })) });
      f("slider", "count", { label: "How many", min: 1, max: 30, step: 1 });
      f("slider", "radius", { label: "Roam", min: 0, max: 30, step: 1, unit: "cells" });
      f("slider", "respawn_secs", { label: "Back after", min: 1, max: 120, step: 1, unit: "s", tip: "How long after a defeat another one comes" });
      const look = mobLook(editor.catalog, thing().mob);
      if (!look) form.add(h("p.note", null, "Choose a monster that's in the game."));
      form.add(common(key));
      return form;
    },

    warps(key) {
      const { form, thing } = about(key);
      form.add(title(describe(map, kit, editor.catalog, key), "Takes people elsewhere"));
      const where = h("div.lead");
      const show = () => {
        const w = thing();
        if (w) fill(where, h("div.grow", null, w.to ? h("b", null, editor.levelName(w.to)) : h("b", null, "Nowhere yet"), w.to && h("div.faint", null, `arrives at ${w.spawn.join(", ")}`)), button({ label: w.to ? "Change..." : "Choose...", kind: w.to ? "" : "primary", onclick: () => editor.askWarp(key) }));
      };
      show();
      form.add(where);
      const back = button({ label: "Make the way back", icon: "arrow-right", title: "Puts a warp to here into that level", onclick: () => editor.addWayBack(key) });
      const go = button({ label: "Open that level", icon: "export", onclick: () => (location.href = `${location.pathname}?file=${encodeURIComponent(`assets/${thing().to}`)}`) });
      const own = () => !thing()?.to || thing().to === doc.ref;
      form.add(h("div.actions", null, back, go));
      form.add(common(key));
      const fresh = form.refresh.bind(form);
      const buttons = () => (back.hidden = go.hidden = own());
      buttons();
      form.refresh = () => (fresh(), show(), buttons());
      return form;
    },

    lamps(key) {
      const { form, f } = about(key);
      const floor = (t) => (map.terrain ? groundHeight(map, t.position[0], t.position[2]) : 0);
      form.add(title(describe(map, kit, editor.catalog, key), "A light by itself"));
      f("colour", "color", { label: "Colour", as: "unit", swatches: LIGHTS });
      f("slider", "intensity", { label: "Brightness", min: 5, max: 400, step: 5 }, { get: (t) => Math.round(t.intensity / 1000), put: (v) => ({ intensity: v * 1000 }) });
      f("slider", "range", { label: "Reaches", min: 2, max: 40, step: 1, unit: "cells" });
      f("slider", "position", { label: "Height", min: 0.5, max: 16, step: 0.1 }, { get: (t) => Math.round((t.position[1] - floor(t)) * 10) / 10, put: (v, t) => ({ position: [t.position[0], Math.round((floor(t) + v) * 100) / 100, t.position[2]] }) });
      f("checkbox", "shadows", { label: "Shadows", text: "Throws shadows", help: "Dear to draw: only for one or two big lights." });
      form.add(common(key));
      return form;
    },

    interiors(key) {
      const { form, f } = about(key);
      const level = editor.catalog.levels.find((l) => l.ref === doc.ref);
      // An object's name stands for all that begin with it.
      const names = [...new Set((level?.objects ?? []).map((n) => n.replace(/[._]\d+$/, "")).filter((n) => !/^(col|floor|walk)_/.test(n)))].sort();
      form.add(title(describe(map, kit, editor.catalog, key), "Opens up when someone goes in"));
      f("text", "name", { label: "Name" });
      f("numbers", "area", { label: "From", names: ["x", "z"], step: 1 }, { get: (t) => t.area.min, put: (v, t) => ({ area: { ...t.area, min: v } }) });
      f("numbers", "area", { label: "Cells", names: ["w", "d"], step: 1, min: 1 }, { get: (t) => t.area.size, put: (v, t) => ({ area: { ...t.area, size: v } }) });
      f("list", "cutaway", { label: "Goes away", wide: true, help: "The roof and the front wall: parts of the building that hide the room.", add: "Add a part", make: () => pick({ title: "Which part goes away?", asList: true, thumbs: false, items: names.map((n) => ({ id: n, name: n })) }) });
      f("slider", "height", { label: "Lit up to", min: 1, max: 12, step: 0.1 });
      const cam = (name, options) => f("slider", "camera", options, { get: (t) => t.camera[name], put: (v, t) => ({ camera: { ...t.camera, [name]: v } }) });
      cam("yaw", { label: "View from", min: -180, max: 180, step: 15, unit: "°" });
      cam("pitch", { label: "Tilt", min: 10, max: 80, step: 1, unit: "°" });
      cam("view_height", { label: "Shows", min: 3, max: 35, step: 0.5, tip: "How many units of the world are in view" });
      cam("follow", { label: "Follows", min: 0, max: 1, step: 0.05, tip: "0 stays on the room's middle, 1 follows the player" });
      f("slider", "sun", { label: "Sunlight", min: 0, max: 1, step: 0.01 });
      f("slider", "ambient", { label: "Room light", min: 0, max: 1, step: 0.01 });
      form.add(common(key));
      return form;
    },

    water(key) {
      const { form, thing, f } = about(key);
      const id = key.slice(6);
      form.add(title(describe(map, kit, editor.catalog, key), thing().flow ? "Running water" : "Still water"));
      f("text", "name", { label: "Name", placeholder: "Only for you" });
      form.field("number", () => thing()?.level, (level, live) => {
        doc.change("change the water's height", (m) => updateWater(m, id, { level }), { group: key });
        if (!live) doc.history.seal();
      }, { label: "Surface at", step: 0.05 });
      f("choice", "wade", { label: "People", options: [{ value: 0.15, label: "Stay out" }, { value: 0.6, label: "Can wade" }], tip: "Wading works where the bed isn't deep" });
      form.field("checkbox", () => Boolean(thing()?.flow), (on) => {
        const box = placeOf(map, key);
        doc.change(on ? "let the water run" : "still the water", (m) => updateWater(m, id, { flow: on ? { points: [[box.x, box.z - 6], [box.x, box.z + 6]], width: 6, speed: 1 } : null }));
        shown = null;
        refresh();
      }, { label: "Current", text: "It runs" });
      if (thing().flow) {
        f("slider", "flow", { label: "Speed", min: 0.1, max: 4, step: 0.1 }, { get: (t) => t.flow?.speed, put: (v, t) => ({ flow: { ...t.flow, speed: v } }) });
        form.add(actions({ label: "Run the other way", icon: "refresh", onclick: () => editor.set(key, { flow: { ...thing().flow, points: [...thing().flow.points].reverse() } }, "turn the current") }));
      }
      form.add(common(key));
      return form;
    },

    falls(key) {
      const { form, f } = about(key);
      form.add(title(describe(map, kit, editor.catalog, key), "From the water above to the water below"));
      form.field("numbers", () => [find(map, key)?.x, find(map, key)?.z], ([x, z], live) => {
        doc.change("move the waterfall", (m) => put(m, key, { x, z }), { group: key });
        if (!live) doc.history.seal();
      }, { label: "Place", names: ["x", "z"], step: 0.5 });
      f("slider", "width", { label: "Width", min: 1, max: 14, step: 0.5, unit: "cells" });
      f("slider", "yaw", { label: "Falls to", min: 0, max: 355, step: 5, unit: "°", tip: "0 is south, 90 east" });
      f("number", "top", { label: "Top", step: 0.25, optional: true, placeholder: "by itself" });
      f("number", "bottom", { label: "Bottom", step: 0.25, optional: true, placeholder: "by itself" });
      form.add(actions({ label: "Connect them", icon: "water", title: "Leads the pond or stream behind it to its edge, and the one below to its foot. Without one it gets a small pool.", onclick: () => connectWater(editor, key.slice(6)) }));
      form.add(common(key));
      return form;
    },

    roads: (key) => drawnProperties(editor, key, { thing: () => find(map, key), title: title(describe(map, kit, editor.catalog, key), "A path on the ground"), common: common(key) }),
    drawn: (key) => drawnProperties(editor, key, { thing: () => find(map, key), title: title(describe(map, kit, editor.catalog, key), "Drawn as one line"), common: common(key) }),

    raised(key) {
      return raisedProperties(editor, key, { form: builtForm(), thing: () => find(map, key), title: title(describe(map, kit, editor.catalog, key), platformBox(find(map, key)) ? "The chosen one. Drag its corners on the map" : "The chosen one. Drag its points on the map"), common: common(key), again: () => ((shown = null), refresh()) });
    },
    ramps(key) {
      const id = key.slice(6);
      const how = () => {
        const info = rampInfo(map, id);
        return info ? `${inShort(info.high - info.low)} up over ${Math.round(info.long)} cells. ${steepWords(info.steep, map.max_slope).says}` : "It has no length yet.";
      };
      return rampProperties(editor, key, {
        form: builtForm(), thing: () => find(map, key), title: title(describe(map, kit, editor.catalog, key), "Drag its ends on the map"), common: common(key), how,
        again: () => ((shown = null), refresh()),
      });
    },

    player_spawn(key) {
      const form = new Form();
      form.add(title(describe(map, kit, editor.catalog, key), "Where new players begin"));
      form.field("cell", () => map.player_spawn, (cell, live) => editor.set(key, { cell }, "move the player's start", { live }), { label: "Cell" });
      form.add(actions({ label: "Walk around from here", icon: "steps", onclick: () => editor.tell("walk", map.player_spawn) }, { icon: "fit", title: "Look at it", keys: "F", onclick: () => editor.look() }));
      return form;
    },
  };

  const several = () => {
    const form = new Form();
    const keys = [...editor.selection];
    const counts = Map.groupBy(keys, kindOf);
    const names = [...counts].map(([kind, list]) => `${list.length} ${list.length === 1 ? NAMES[kind][0].toLowerCase() : NAMES[kind][1]}`);
    form.add(h("div.prop-title", null, thumb({ icon: "layers" }, { size: 48 }), h("div.grow", null, h("h3", null, `${keys.length} things`), h("div.faint", null, names.join(", ")))));
    const pieces = editor.chosenPieces;
    form.add(actions(
      { icon: "rotate", title: "Turn them all together", keys: "R", onclick: () => editor.turn(90) }, { icon: "copy", title: "Duplicate", keys: "Ctrl+D", onclick: () => editor.duplicate() },
      { icon: "fit", title: "Look at them", keys: "F", onclick: () => editor.look() }, { icon: "trash", title: "Delete", keys: "Del", kind: "danger", onclick: () => editor.remove() },
    ));
    if (!pieces.length) return form;
    const grouped = pieces.every((p) => p.group && p.group === pieces[0].group);
    form.add(actions(
      grouped ? { label: "Ungroup", icon: "group", keys: "Ctrl+Shift+G", title: "Ungroup", onclick: () => editor.ungroup() } : { label: "Group", icon: "group", keys: "Ctrl+G", title: "Always choose and move them together", onclick: () => editor.group() },
      { label: "Replace...", icon: "refresh", onclick: () => editor.replace() },
    ));
    form.add(actions({ label: "Vary turn and size", icon: "dice", onclick: () => editor.vary() }, { label: "Put on the ground", icon: "flat", onclick: () => editor.toGround() }));
    form.add(actions({ label: "Lock", icon: "lock", keys: "L", title: "Lock or unlock", onclick: () => editor.lock() }, { label: "Hide", icon: "eye-off", keys: "H", title: "Hide or show in the editor", onclick: () => editor.hide() }));
    const line = (label, axis) => form.add(h("div.field", null, h("div.field-label", null, label), h("div.group", null, ["Least", "Middle", "Most"].map((name, i) => button({ label: [["West", "Middle", "East"], ["North", "Middle", "South"]][axis === "x" ? 0 : 1][i], title: `${name}`, onclick: () => {
      const values = pieces.map((p) => p[axis]);
      const to = [Math.min(...values), (Math.min(...values) + Math.max(...values)) / 2, Math.max(...values)][i];
      doc.change("line them up", (m) => mergeDirty(...editor.chosenPieces.filter((p) => !p.locked).map((p) => updatePiece(m, p.id, { [axis]: Math.round(to * 2) / 2 }))));
    } })))));
    line("Line up", "x");
    line("", "z");
    return form;
  };

  /** What the tool is about to place, while nothing is chosen. */
  const inHand = () => {
    const { tool, catalog } = editor;
    const { pieces, people } = editor.tools;
    if (tool === pieces && pieces.piece && pieces.mode === "place") {
      const info = kit.piece(pieces.piece);
      return { sign: `hand ${info.id}`, name: info.name, thumb: pieceThumb(info), detail: info.category, piece: info, facts: [`${info.cells.join(" x ")} cells${info.interior ? ". People can go inside." : info.lights.length ? ". Gives light." : "."}`], hint: "Click where it goes, as often as you like. R turns it, Alt frees it from the cells.", done: () => pieces.escape() };
    }
    if (tool === people && people.kind === "npcs" && people.npc) return { sign: `hand ${people.npc.sprite} ${people.npc.name}`, name: people.npc.name, thumb: catalog.sprites.find((s) => s.ref === people.npc.sprite), detail: "Person", facts: [], hint: "Click where they stand, and drag on to choose where they look." };
    if (tool === people && people.kind === "spawners") {
      const look = mobLook(catalog, people.mob);
      if (look) return { sign: `hand ${people.mob}`, name: look.name, thumb: catalog.sprites.find((s) => s.ref === look.who.body), detail: "Monsters", facts: [], hint: "Press in the middle of their place and drag out how far they roam. How many there are comes next." };
    }
    return null;
  };
  const handCard = (d) => h("div.pad.in-hand", null, h("h4.small", null, "Ready to place"), title({ name: d.name, thumb: d.thumb, icon: "house" }, d.detail), d.facts.map((f) => h("p.note", null, f)), h("p.note", null, d.hint), d.done && actions({ label: "Done", icon: "check", keys: "Esc", title: "Lets go of it. A right click on the map does the same", onclick: d.done }), d.piece && (own = blenderPart(editor, d.piece)).el);

  const refresh = () => {
    const keys = [...editor.selection].filter((k) => find(map, k));
    const hand = keys.length ? null : inHand();
    // Another piece in the same place has other fields: a house one can go into, one from Blender.
    const sign = hand?.sign ?? (keys.length === 1 ? `${keys[0]} ${find(map, keys[0]).piece ?? ""}` : keys.join());
    if (sign !== shown) {
      shown = sign;
      own = null;
      head = null;
      form = !keys.length ? null : keys.length === 1 ? KINDS[kindOf(keys[0])](keys[0]) : several();
      fill(el, form ? form.el : hand ? handCard(hand) : empty({ icon: "select", title: "Nothing chosen", text: "Click something on the map to change it here. Drag over empty ground to choose several." }));
      form?.refresh();
    } else form?.refresh();
    if (keys.length === 1) head?.set(describe(map, kit, editor.catalog, keys[0]));
  };
  editor.on("select", refresh);
  editor.on("tool", refresh);
  editor.on("point", refresh);
  for (const tool of [editor.tools.pieces, editor.tools.people]) tool.listeners.add(refresh);
  let due = 0;
  editor.on("edit", ({ how }) => {
    // The lock, a group or the head may have changed what there is to set.
    if (how === "undo" || how === "redo") shown = null;
    due ||= requestAnimationFrame(() => {
      due = 0;
      if (editor.chosenPieces.some((p) => p.locked) !== el.classList.contains("locked")) {
        el.classList.toggle("locked");
        shown = null;
      }
      refresh();
    });
  });
  editor.on("catalog", () => ((shown = null), refresh()));
  editor.on("blender", () => own?.refresh());
  // An own piece's name, size and picture may be others now.
  editor.on("kit", () => ((shown = null), refresh()));
  refresh();
  return el;
}
