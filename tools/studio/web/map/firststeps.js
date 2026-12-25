/** A small card over a new map that says what to do first, and ticks off what's done. */

import { button, h, icon, remember, setPressed } from "/shared/ui.js";
import { fromTemplate } from "./templates.js";
import { chooseShape } from "./newmap.js";
import { stringifyMap } from "/lib/map/index.js";

/** `done(editor)`: whether the change that was just made is this step's. */
const STEPS = [
  { id: "layout", tool: "ground", icon: "layout", name: "Block out the big shapes", how: "Drag a box: it stands a step higher. Page Up lifts it more.", start: ({ tools }) => tools.ground.set({ mode: "layout" }), done: ({ tool }) => tool.id === "ground" && tool.mode === "layout" },
  { id: "ground", icon: "raise", name: "Raise some hills", how: "Hold the mouse on the map and drag. Shift lowers the ground.", start: ({ tools }) => tools.ground.set({ mode: "raise" }), done: ({ tool }) => tool.id === "ground" && tool.mode !== "layout" },
  { id: "paint", tool: "paths", icon: "path", name: "Draw a path", how: "Drag where it goes, as with a pencil. The wheel makes it wider.", start: ({ tools }) => tools.paths.set({ mode: "road" }), done: ({ map }) => map.roads.length > 0 },
  { id: "fence", tool: "paths", icon: "fence", name: "Draw a fence across it", how: "Drag over the path: a gate goes in by itself.", start: ({ tools }) => tools.paths.set({ mode: "fence" }), done: ({ map }) => map.drawn.length > 0 },
  { id: "paths", icon: "raised", name: "Build a raised path", how: "Click where it begins, then along its way. Enter ends it.", start: ({ tools }) => tools.paths.set({ mode: "path" }), done: ({ tool }) => tool.id === "paths" && !tool.drawing && tool.mode !== "edge" },
  { id: "water", icon: "water", name: "Dig a pond", how: "Drag where the water should be.", start: ({ tools }) => tools.water.set({ mode: "pond" }), done: ({ tool }) => tool.id === "water" },
  { id: "house", tool: "pieces", icon: "house", name: "Put up a house", how: "Click where it goes. R turns it.", start: ({ tools }) => tools.pieces.set({ mode: "place", piece: "cottage_red" }), done: ({ tool }) => tool.id === "pieces" && tool.mode !== "scatter" },
  { id: "trees", tool: "pieces", icon: "tree", name: "Plant a wood", how: "Drag to scatter trees. Shift takes them away.", start: ({ tools }) => tools.pieces.set({ mode: "scatter" }), done: ({ tool }) => tool.id === "pieces" && tool.mode === "scatter" },
];

/** Whether nothing was made on this map yet. */
export const isUntouched = ({ map }) => map.terrain && !map.pieces.length && !map.water.length && map.heights.every((y) => y === 0);

/** Lets someone choose how a map begins that has nothing on it yet. */
async function beginWith(editor) {
  const { map, doc } = editor;
  const template = await chooseShape(map.grid.size);
  if (!template) return;
  const { id, name, music, indoor_music, notes, grid, grounds } = map;
  const size = grid.size.map((n, i) => Math.max(n, template.least[i]));
  const next = fromTemplate(template.id, { id, name, size, ground: grounds[0], music, indoor_music, notes }, editor.kit);
  doc.replaceWith(stringifyMap(next), `begin with ${template.name.toLowerCase()}`);
  editor.look([]);
}

/**
 * @param {import("./editor.js").Editor} editor @param {string} key what's remembered of it is kept under this name
 * @returns {{el: HTMLElement, show: () => void}}
 */
export function firstSteps(editor, key) {
  const { doc } = editor;
  const known = remember.get(key, null);
  const done = new Set(known?.done ?? []);
  const keep = (open) => remember.set(key, { done: [...done], open });
  let now = null;
  /** Whoever has seen it once knows what it is: then only its title is there at first, and not all of it over the map. */
  let small = Boolean(known) || remember.get("map.steps.seen", false);

  const rows = STEPS.map((step) => {
    const el = h("button.step", { type: "button", dataset: { step: step.id }, onclick: () => {
      now = step;
      small = false;
      editor.setTool(step.tool ?? step.id);
      step.start(editor);
      show();
    } }, h("span.step-icon", null, icon(step.icon)), h("span.step-words", null, h("b", null, step.name), h("span.how", null, step.how)));
    return { step, el };
  });
  const play = h("button.step", { type: "button", dataset: { step: "play" }, onclick: () => editor.tell("play", null) }, h("span.step-icon", null, icon("play")), h("span.step-words", null, h("b", null, "Walk through it in the game"), h("span.how", null, "")));
  const shape = button({ label: "Begin with a ready landscape...", icon: "mountain", onclick: () => void beginWith(editor) });
  const title = h("b.grow", null);
  const unfold = button({ icon: "chevron-up", kind: "quiet", title: "All steps", onclick: () => {
    small = false;
    show();
    el.classList.add("whole");
    unfold.hidden = true;
  } });
  const el = h("section.first-steps.over-map", { hidden: true, "aria-label": "First steps" },
    h("header", null, title, unfold, button({ icon: "close", kind: "quiet", title: "Close. It's under the map's name at the top", onclick: () => ((el.hidden = true), keep(false)) })),
    shape, rows.map((r) => r.el), play);

  const mark = (row, id) => {
    row.classList.toggle("done", done.has(id));
    row.querySelector(".step-icon").replaceChildren(icon(done.has(id) ? "check" : (STEPS.find((s) => s.id === id)?.icon ?? "play")));
  };
  const show = () => {
    title.textContent = done.size > STEPS.length ? "That's how it goes" : "First steps";
    shape.hidden = !isUntouched(editor);
    for (const { step, el: row } of rows) {
      setPressed(row, step === now && editor.tool.id === (step.tool ?? step.id));
      mark(row, step.id);
    }
    mark(play, "play");
    // While someone works on a step, only that one and the next are shown, so that the map isn't covered.
    const working = rows.some((r) => r.el.getAttribute("aria-pressed") === "true");
    const next = [...rows, { step: { id: "play" }, el: play }].find((r) => !done.has(r.step.id) && r.step !== now);
    for (const { el: row } of [...rows, { el: play }]) row.classList.toggle("next", row === next?.el);
    el.classList.toggle("working", working);
    el.classList.remove("whole");
    el.classList.toggle("small", small);
    unfold.hidden = !working && !small;
    title.textContent += done.size && done.size <= STEPS.length ? `: ${done.size} of ${STEPS.length + 1}` : "";
  };
  const tick = (id) => {
    if (done.has(id)) return;
    done.add(id);
    keep(!el.hidden);
    show();
  };
  doc.on("edit", ({ how }) => {
    if (el.hidden) return;
    if (how === "done") for (const step of STEPS) if (step.done(editor)) tick(step.id);
    if (how !== "edit") shape.hidden = !isUntouched(editor);
  });
  editor.on("tool", () => !el.hidden && show());
  // In another mode of the same tool it's another step, or none.
  editor.on("shown", () => {
    if (el.hidden || now?.tool !== "ground" && now?.id !== "ground" || editor.tool.id !== "ground") return;
    if ((now.id === "layout") !== (editor.tool.mode === "layout")) {
      now = null;
      show();
    }
  });
  editor.on("play", () => tick("play"));

  const open = () => {
    el.hidden = false;
    keep(true);
    show();
    remember.set("map.steps.seen", true);
  };
  // By itself on a map that was just made or has nothing on it, until it's closed.
  if (!doc.isLevel && (known ? known.open : isUntouched(editor))) open();
  return { el, show: () => ((small = false), open()) };
}
