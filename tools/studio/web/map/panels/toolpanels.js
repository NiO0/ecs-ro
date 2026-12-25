/** The panel on the left: what the tool in hand can do. */

import { button, empty, fill, h, icon, pick as ask, setPressed } from "/shared/ui.js";
import { Form } from "../form.js";
import { clearField } from "../clearing.js";
import { GROUND_MODES } from "../tools/ground.js";
import { SHAPES, STEPS, stepWords } from "../tools/layout.js";
import { PAINT_MODES } from "../tools/paint.js";
import { PATH_MODES } from "../tools/paths.js";
import { WATER_MODES } from "../tools/water.js";
import { PATH_KEYS, PATH_OPTIONS, edgeForm } from "./builtpanel.js";
import { drawOptions, whatToDraw } from "./drawpanel.js";
import { outliner } from "./outliner.js";
import { palette } from "./palette.js";
import { isBuiltWay, isDrawn, kindOf } from "../items.js";
import { bodies } from "../people.js";
import { awayPair, keyList } from "../takeaway.js";
import { cards, changing, modes } from "./parts.js";

const HINT_NOTE = (text) => h("p.note", null, text);
const texture = (path) => ({ src: path.replace(/^tools\/studio\/kit\//, "/kit/"), rect: [0, 0, 64, 64] });

const noGround = () =>
  h("div.pad", null, empty({ icon: "lock", title: "Made in Blender", text: "The ground and buildings of this level come from its Blender file, so they stay as they are. You can change its people, monsters, warps, lamps and settings here." }));

/** How high a step is, as big buttons and in words, and what stands that high. */
function layoutOptions(editor) {
  const { ground: tool } = editor.tools;
  const { layout } = tool;
  const form = new Form();
  form.el.classList.add("layout-form");
  form.el.addEventListener("input", () => (layout.typed = performance.now()));
  const buttons = STEPS.map((step) => h("button.step-height", { type: "button", dataset: { step }, onclick: () => layout.setStep(step) }, h("b", null, `${step}`), h("span.step-bar", null, h("span", { style: { "--high": step / 3 } }))));
  const words = h("p.step-says", { "aria-live": "polite" });
  const show = () => {
    buttons.forEach((b, i) => setPressed(b, STEPS[i] === layout.step));
    const { high, how, walks } = stepWords(layout.step, editor.map.max_step);
    fill(words, h("span", { class: walks ? "easy" : "climb" }, icon(walks ? "steps" : "cliff")), `${high}: ${how}`);
  };
  form.add(h("div", { role: "group", "aria-label": "Height of a step" }, h("h4.small", null, "One step is this high", h("kbd", null, "J")), h("div.step-heights", null, buttons)));
  form.add(words);
  form.field("number", () => layout.step, (step) => layout.setStep(step), { label: "Other", min: 0.05, max: 20, step: 0.25, tip: "Any other height of a step" });
  form.field("choice", () => layout.shape, (shape) => layout.setShape(shape), { label: "Shape", options: SHAPES });
  form.field("slider", () => tool.brush.radius * 2, (d) => tool.set({ brush: { ...tool.brush, radius: d / 2 } }), { label: "Brush", min: 1, max: 48, step: 1, unit: "cells", tip: "What a click makes, without dragging. Also with [ and ]" });
  clearField(form, editor);
  form.add(keyList([["PgUp", "PgDn"], "Lift or lower the block under the pointer, with all that's on it. Also + and −"], [["Shift", "PgUp"], "Only what's under the brush"], [["Shift", "drag"], "Dig a box"], [["Alt", "drag"], "As high as where you begin"]));
  show();
  return { el: form.el, refresh: () => (form.refresh(), show()) };
}

/** Each makes its panel once: `PANELS.ground(editor)`. @type {Record<string, (editor: import("../editor.js").Editor) => HTMLElement>} */
export const PANELS = {
  select: (editor) => outliner(editor),

  ground(editor) {
    if (editor.doc.isLevel) return noGround();
    const { ground: tool } = editor.tools;
    const pick = modes(GROUND_MODES, () => tool.mode, (mode) => tool.set({ mode }), { columns: 4, label: "What to do" });
    const options = changing(() => {
      const form = new Form();
      const { mode } = tool;
      if (mode === "layout") return layoutOptions(editor);
      form.field("slider", () => tool.brush.radius * 2, (d) => tool.set({ brush: { ...tool.brush, radius: d / 2 } }), { label: "Size", min: 1, max: 48, step: 1, unit: "cells", tip: "Also with [ and ]" });
      form.field("slider", () => Math.round(tool.brush.strength * 100), (s) => tool.set({ brush: { ...tool.brush, strength: s / 100 } }), { label: "Strength", min: 5, max: 100, step: 5, unit: "%" });
      form.field("choice", () => tool.brush.shape, (shape) => tool.set({ brush: { ...tool.brush, shape } }), { label: "Shape", options: [{ value: "round", label: "Round" }, { value: "square", label: "Square" }] });
      if (mode === "flat") {
        form.field("number", () => tool.level, (level) => tool.set({ level }), { label: "Height", step: 0.25, optional: true, placeholder: "where you press" });
      }
      return form;
    }, () => tool.mode);
    tool.listeners.add(() => (pick.refresh(), options.refresh()));
    const ways = button({ label: "Ramps and stairs: under Draw", icon: "ramp", kind: "quiet", onclick: () => (editor.setTool("paths"), editor.tools.paths.set({ mode: "ramp" })) });
    return h("div.pad", null, pick.el, options.el, h("div.elsewhere", null, ways));
  },

  paths(editor) {
    if (editor.doc.isLevel) return noGround();
    const { paths: tool } = editor.tools;
    const what = whatToDraw(() => tool.mode, (mode) => tool.set({ mode }));
    const pick = modes(PATH_MODES, () => tool.mode, (mode) => tool.set({ mode }), { columns: 3, label: "What to build" });
    const pair = awayPair(editor.pencil, "Draw", "pencil");
    // Two panels with the same settings, one for the next path and one for the chosen path, would be taken for each other.
    let next = false;
    const chosen = () => {
      const [key] = editor.selection.size === 1 && tool.mode !== "edge" ? editor.selection : [];
      if (key && isDrawn(key)) return kindOf(key) === "roads" ? "path" : "one";
      return key && isBuiltWay(key) ? { raised: "path", ramps: "ramp" }[kindOf(key)] : null;
    };
    const one = () => ({ road: "path", hedge: "hedge", fence: "fence", wall: "wall", castle: "wall" })[tool.mode] ?? tool.mode;
    const own = () => (tool.drawing ? drawOptions(editor) : PATH_OPTIONS[tool.mode](editor));
    const options = changing(() => {
      const other = chosen();
      if (!other) return own();
      const says = `The settings on the right are for the chosen ${other}.`;
      if (!next) return h("div.stepped-back", null, h("p.note", null, says), button({ label: `Settings for the next ${one()}`, icon: "settings", kind: "small", onclick: () => ((next = true), refresh()) }), tool.mode === "path" && PATH_KEYS());
      const form = own();
      return { el: h("div", null, h("h4.small.next-one", null, `For the next ${one()}`), form.el), refresh: () => form.refresh() };
    }, () => [tool.mode, chosen(), next, editor.pencil.away, tool.mode === "ramp" && tool.ramp.kind, tool.mode === "edge" && [editor.edges.whole, editor.edges.built]]);
    const refresh = () => {
      what.refresh();
      pick.refresh();
      pair.refresh();
      pair.el.hidden = !tool.drawing;
      options.refresh();
    };
    refresh();
    tool.listeners.add(refresh);
    editor.pencil.listeners.add(refresh);
    editor.on("select", () => {
      next = false;
      refresh();
    });
    editor.edges.listeners.add(refresh);
    return h("div.pad.draw-panel", null, what.el, pick.el, pair.el, options.el);
  },

  paint(editor) {
    if (editor.doc.isLevel) return noGround();
    const { paint: tool } = editor.tools;
    const { grounds } = editor.kit.catalog;
    const pick = modes(PAINT_MODES, () => tool.mode, (mode) => tool.set({ mode }), { columns: 5, label: "What to paint" });
    const pair = awayPair(tool, "Grow", "grass");
    const options = changing(() => {
      const { mode } = tool;
      if (mode === "rock") return edgeForm(editor, false);
      const form = new Form();
      const size = (max) => form.field("slider", () => tool.brush.radius * 2, (d) => tool.set({ brush: { ...tool.brush, radius: d / 2 } }), { label: "Size", min: 0.5, max, step: 0.5, unit: "cells", tip: "Also with [ and ]" });
      let choose = null;
      if (["brush", "fill"].includes(mode)) choose = cards(grounds.map((g) => ({ id: g.id, name: g.name, thumb: texture(g.texture) })), () => tool.ground, (ground) => tool.set({ ground }), { label: "Grounds", size: 48 });
      else {
        choose = cards(
          [tool.away ? { id: "meadow", name: "Everything", tip: "Grass, tall grass and flowers" } : { id: "meadow", name: "Meadow mix", tip: "Grass, tall grass and flowers as they'd grow by themselves" }, { id: "short", name: "Short grass" }, { id: "tall", name: "Tall grass" }, { id: "flowers", name: "Flowers" }].map((p) => ({ ...p, thumb: { src: `/map/pictures/plant-${p.id}.webp`, rect: [0, 0, 128, 128] } })),
          () => tool.plant, (plant) => tool.set({ plant }), { label: "Plants", size: 48 },
        );
      }
      form.add(choose.el);
      if (mode !== "fill") size(40);
      if (mode === "brush") form.field("choice", () => tool.brush.shape, (shape) => tool.set({ brush: { ...tool.brush, shape } }), { label: "Shape", options: [{ value: "round", label: "Round" }, { value: "square", label: "Square" }] });
      if (mode === "plants" && tool.plant !== "meadow" && !tool.away) form.field("slider", () => tool.amount, (amount) => tool.set({ amount }), { label: "How thick", min: 1, max: 9, step: 1 });
      if (mode === "plants") form.add(tool.away ? keyList([["Drag"], "Take away"], [["Shift", "drag"], "Let grow, for as long as you hold it. Also Alt"], [["[", "]"], "Smaller or bigger brush"], [["Esc"], "Back to growing"]) : keyList([["Drag"], "Let grow"], [["Shift", "drag"], "Take away. Also Alt"], [["[", "]"], "Smaller or bigger brush"]));
      else if (mode === "brush") form.add(keyList([["Drag"], "Paint"], [["Shift", "drag"], `Back to ${editor.kit.ground(editor.map.grounds[0]).name.toLowerCase()}`], [["Alt", "click"], "Take the ground under the pointer"], [["[", "]"], "Smaller or bigger brush"]));
      else form.add(keyList([["Click"], "Fill the whole patch"], [["Alt", "click"], "Take the ground under the pointer"]));
      return { el: form.el, refresh: () => (form.refresh(), choose.refresh()) };
    }, () => [tool.mode, tool.away, editor.map.grounds[0], tool.plant === "meadow", tool.mode === "rock" && [editor.edges.whole, editor.edges.built]]);
    const refresh = () => {
      pick.refresh();
      pair.refresh();
      pair.el.hidden = tool.mode !== "plants";
      options.refresh();
    };
    refresh();
    tool.listeners.add(refresh);
    editor.edges.listeners.add(() => options.refresh());
    return h("div.pad", null, pick.el, pair.el, options.el);
  },

  water(editor) {
    if (editor.doc.isLevel) return noGround();
    const { water: tool } = editor.tools;
    const pick = modes(WATER_MODES, () => tool.mode, (mode) => tool.set({ mode }), { columns: 4, label: "What to do" });
    const options = changing(() => {
      const { mode } = tool;
      const form = new Form();
      if (mode === "pond" || mode === "dry") form.field("slider", () => tool.radius * 2, (d) => tool.set({ radius: d / 2 }), { label: "Size", min: 2, max: 40, step: 1, unit: "cells", tip: "Also with [ and ]" });
      if (mode === "stream") {
        form.field("slider", () => tool.width, (width) => tool.set({ width }), { label: "Width", min: 1.5, max: 14, step: 0.5, unit: "cells" });
        form.field("slider", () => tool.speed, (speed) => tool.set({ speed }), { label: "Current", min: 0.2, max: 4, step: 0.1 });
      }
      if (mode === "pond" || mode === "stream") {
        form.field("choice", () => tool.depth, (depth) => tool.set({ depth }), { label: "Depth", options: [{ value: 0.4, label: "To wade" }, { value: 1.6, label: "Deep" }] });
        form.field("slider", () => tool.under, (under) => tool.set({ under }), { label: "Below shore", min: 0.05, max: 2, step: 0.05, tip: "How far the surface lies under the ground around it" });
        clearField(form, editor);
        form.add(HINT_NOTE("Chosen water can be changed on the right: its height, its current, how deep people can wade."));
      }
      if (mode === "fall") {
        form.field("choice", () => tool.fits, (fits) => tool.set({ fits }), { label: "Width", options: [{ value: true, label: "Fitted", title: "As wide as the water that comes over the edge" }, { value: false, label: "By hand" }] });
        form.field("slider", () => tool.fallWidth, (fallWidth) => tool.set({ fallWidth, fits: false }), { label: "By hand", min: 1, max: 14, step: 1, unit: "cells" });
        form.add(HINT_NOTE("Click the edge of a cliff. Water near it is led to it, and without any at its foot it gets a small pool. A stream that is drawn over the edge falls there by itself."));
      }
      return form;
    }, () => tool.mode);
    tool.listeners.add(() => (pick.refresh(), options.refresh()));
    return h("div.pad", null, pick.el, options.el);
  },

  pieces: (editor) => (editor.doc.isLevel ? noGround() : palette(editor)),

  people(editor) {
    const { people: tool } = editor.tools;
    const kinds = [
      { value: "npcs", label: "People", icon: "person" }, { value: "spawners", label: "Monsters", icon: "monster" }, { value: "warps", label: "Warps", icon: "door" }, { value: "lamps", label: "Lamps", icon: "lamp" },
      { value: "start", label: "Start", icon: "target", title: "Where the player starts" }, ...(editor.doc.isLevel ? [{ value: "rooms", label: "Rooms", icon: "house" }] : []),
    ];
    const pick = modes(kinds, () => tool.kind, (kind) => tool.set({ kind }), { columns: 3, label: "What to place" });
    const body = changing(() => {
      switch (tool.kind) {
        case "npcs": {
          const cast = editor.catalog.cast.filter((c) => c.sprite);
          const from = (c) => ({ name: c.name, sprite: c.sprite, head: c.head ?? null, hair: c.hair ?? 0, dialogue: c.dialogue ?? "", role: c.role ?? null });
          /** Nobody can be in the game with nothing to say, so that's asked at once. */
          const speaking = async (npc) => {
            const { dialogues } = editor.catalog;
            if (npc.dialogue || !dialogues.length) return npc;
            const dialogue = await ask({ title: npc.cast ? `What does ${npc.name} say?` : "What do they say?", items: dialogues.map((d) => ({ ...d, ref: d.ref ?? d.id, detail: d.preview })), asList: true, thumbs: false });
            return dialogue ? { ...npc, dialogue } : null;
          };
          const take = async (npc) => {
            const whole = await speaking(npc);
            if (whole) tool.set({ npc: whole });
          };
          const spriteOf = (ref) => editor.catalog.sprites.find((s) => s.ref === ref) ?? { icon: "person" };
          const list = cards(cast.map((c) => ({ id: c.id, name: c.name, tip: c.title ? `${c.name}, ${c.title}` : c.name, thumb: spriteOf(c.sprite) })), () => tool.npc?.cast ?? "", (id) => void take({ ...from(cast.find((c) => c.id === id)), cast: id }), { label: "The cast", size: 56 });
          const byHand = button({
            label: "Somebody else...", icon: "plus", title: "Choose how they look and what they say",
            onclick: async () => {
              const sprite = await ask({ title: "What do they look like?", items: bodies(editor.catalog), card: 96 });
              if (!sprite) return;
              const heads = editor.catalog.sprites.find((s) => s.ref === sprite)?.headless ? editor.catalog.heads : [];
              await take({ name: "Somebody", sprite, head: heads[0]?.ref ?? null, hair: 0, dialogue: "", role: null, cast: "" });
            },
          });
          return {
            el: h("div.stack", null, cast.length > 0 ? [h("h4.small", null, "From the cast"), list.el] : HINT_NOTE("The cast is empty. Add people to it in the Story tool, or choose a sprite by hand."), byHand,
              h("a.quiet-link", { href: "/story/", target: "studio-story" }, "Change the cast in the Story tool")),
            refresh: list.refresh,
          };
        }
        case "spawners": {
          const list = cards(editor.catalog.mobs.map((m) => ({ id: m.id, name: m.name, tip: `${m.name}${m.level ? `, level ${m.level}` : ""}`, thumb: editor.catalog.sprites.find((s) => s.ref === m.sprite) ?? { icon: "monster" } })), () => tool.mob, (mob) => tool.set({ mob }), { label: "Monsters", size: 56 });
          return { el: list.el, refresh: list.refresh };
        }
        case "warps": return HINT_NOTE("Click a cell. Then you choose the level it leads to and where people arrive there. Studio can make the way back for you.");
        case "lamps": return HINT_NOTE("A light by itself, without a lamp post. Lanterns, fires and windows among the pieces bring their own light.");
        case "start": return HINT_NOTE("Where new players begin, and where people come back after a defeat, if this is their home.");
        default: return HINT_NOTE("Drag over the cells of the room's floor. Then choose on the right which parts of the building go away while someone is inside.");
      }
    }, () => [tool.kind, editor.catalog.cast.length, editor.catalog.mobs.length]);
    const refresh = () => (pick.refresh(), body.refresh());
    tool.listeners.add(refresh);
    editor.on("catalog", refresh);
    return h("div.pad", null, pick.el, body.el);
  },

  walk(editor) {
    const { walk: tool } = editor.tools;
    const legend = h("ul.legend", null, [["free", "People can walk here"], ["far", "Free, but there's no way there"], ["blocked", "Something stands there"], ["water", "Water, too deep"], ["steep", "Too steep, or the edge of a cliff"], ["hand", "Blocked by hand"]].map(([kind, text]) => h("li", null, h("span.swatch-box", { class: kind }), text)));
    const go = button({ label: "Walk around", icon: "steps", kind: "primary", title: "Try the map as the player: W A S D", keys: "P", onclick: () => editor.tell("walk", editor.map.player_spawn) });
    if (editor.doc.isLevel) return h("div.pad", null, legend, go);
    const pick = modes([{ value: "blocked", label: "Block", icon: "lock" }, { value: "open", label: "Open", icon: "unlock" }, { value: "auto", label: "Let it be", icon: "refresh", title: "Let the map decide again" }], () => tool.mode, (mode) => tool.set({ mode }), { columns: 3, label: "What to do" });
    const form = new Form();
    form.field("slider", () => tool.radius * 2, (d) => tool.set({ radius: d / 2 }), { label: "Size", min: 1, max: 24, step: 1, unit: "cells" });
    tool.listeners.add(() => (pick.refresh(), form.refresh()));
    return h("div.pad", null, pick.el, form.el, h("h4.small", null, "Colours"), legend, go);
  },
};

