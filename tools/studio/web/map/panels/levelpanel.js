/** What's true for the whole level: its name, music, size and rules; and the list of problems. */

import { fileUrl } from "/shared/api.js";
import { button, dialog, fill, h, problemList, section } from "/shared/ui.js";
import { resizeMap, setSettings, sortOf, updateFall } from "/lib/map/index.js";
import { Form } from "../form.js";
import { WATER_FIXES } from "../waterways.js";

/** Settings nothing on the map looks different with. */
const LIGHT = new Set(["name", "notes", "music", "indoor_music", "max_step"]);

/** A field to choose music with a button to hear it. */
function musicField(form, editor, name, label, none) {
  const { doc, map } = editor;
  const field = form.field("pick", () => map[name], (value) => {
    stop();
    doc.change(`change ${label.toLowerCase()}`, (m) => void (m[name] = value));
  }, { label, none, title: "Which music?", asList: true, thumbs: false, items: () => editor.catalog.music.map((m) => ({ id: m.id, ref: m.ref, name: m.name ?? m.id })) });
  let sound = null;
  const play = button({ icon: "play", kind: "quiet", title: "Listen", onclick: () => (sound ? stop() : start()) });
  const show = () => {
    fill(play, button({ icon: sound ? "stop" : "play" }).firstChild);
    play.dataset.tip = sound ? "Stop" : "Listen";
  };
  const stop = () => {
    sound?.pause();
    sound = null;
    show();
  };
  const start = () => {
    const track = editor.catalog.music.find((m) => m.ref === map[name]);
    if (!track) return;
    document.dispatchEvent(new CustomEvent("map-music", { detail: field }));
    sound = new Audio(fileUrl(track.path));
    sound.volume = 0.6;
    sound.onended = stop;
    sound.play().catch(stop);
    show();
  };
  // One at a time.
  document.addEventListener("map-music", (e) => e.detail !== field && stop());
  field.el.querySelector(".field-control")?.append(play);
  return field;
}

export function levelPanel(editor) {
  const { doc, map, kit } = editor;
  const main = new Form();
  const set = (label, fields, live = false) => {
    doc.change(label, (m) => (LIGHT.has(Object.keys(fields)[0]) ? void Object.assign(m, fields) : setSettings(m, fields)), { group: `level ${Object.keys(fields)}` });
    if (!live) doc.history.seal();
  };
  main.field("text", () => map.name, (name, live) => set("rename the level", { name }, live), { label: "Name", help: `File: ${doc.id}` });
  if (!doc.isLevel) main.add(button({ label: "Rename its files too...", kind: "small quiet file-name", title: `The files are called ${doc.id}`, onclick: () => editor.tell("rename") }));
  musicField(main, editor, "music", "Music", "Silence");
  musicField(main, editor, "indoor_music", "In rooms", "The same as outside");
  main.field("slider", () => map.max_step, (max_step, live) => set("change the highest step", { max_step }, live), { label: "Highest step", min: 0.1, max: 1.5, step: 0.05, tip: "How high an edge people can step up without a ramp or stairs" });

  const size = new Form();
  if (doc.isLevel) size.add(h("p.note", null, `${map.grid.size.join(" x ")} cells. The size comes from the Blender file.`));
  else {
    const line = h("div.row", null, h("span.grow", null), button({ label: "Change size...", icon: "scale", onclick: () => resize(editor) }));
    const show = () => (line.firstChild.textContent = `${map.grid.size.join(" x ")} cells, ${map.border} more around`);
    show();
    size.add(line);
    size.field("choice", () => map.edge, (edge) => set("change the edge", { edge }), { label: "Beyond it", options: [{ value: "land", label: "More land", title: "The ground goes on to the horizon" }, { value: "drop", label: "A drop", title: "It ends with a cliff, like an island in the sky" }] });
    size.field("slider", () => map.edge_depth, (edge_depth, live) => set("change the drop", { edge_depth }, live), { label: "Drop", min: 1, max: 30, step: 1 });
    size.field("slider", () => map.max_slope, (max_slope, live) => set("change the steepest slope", { max_slope }, live), { label: "Steepest way", min: 0.3, max: 3, step: 0.05, tip: "Ground steeper than this blocks people. 1 rises as much as it goes forward." });
    const fresh = size.refresh.bind(size);
    size.refresh = () => (fresh(), show());
  }

  const notes = new Form();
  if (!doc.isLevel) notes.field("text", () => map.notes ?? "", (text, live) => set("change the notes", { notes: text }, live), { label: "", wide: true, multiline: true, rows: 3, placeholder: "Ideas and to-dos. The game never shows them." });

  const facts = h("div.facts");
  const count = () => {
    const trees = map.pieces.filter((p) => sortOf(kit.piece(p.piece)) === "Trees").length;
    fill(facts, [...(doc.isLevel ? [] : [[map.pieces.length, "pieces"], [trees, "trees"]]), [map.npcs.length, "people"], [map.spawners.reduce((n, s) => n + s.count, 0), "monsters"], [map.warps.length, "warps"]].map(([n, what]) => h("div", null, h("b", null, String(n)), h("span", null, what))));
  };
  count();
  editor.on("lists", count);
  editor.on("edit", () => requestAnimationFrame(() => [main, size, notes].forEach((f) => f.refresh())));
  const start = doc.isLevel && h("div.pad", null, button({ label: "Use as the start of a new map...", icon: "copy", title: "Copies its scenery into a new map. This level isn't touched.", onclick: async () => (await import("../newmap.js")).fromLevel(doc) }));
  return h("div", null, h("div.pad", null, main.el), start, section("Size and edge", size.el, { key: "map.size" }), section("On the map", facts, { key: "map.facts" }), !doc.isLevel && section("Notes", notes.el, { key: "map.notes", folded: !map.notes }));
}

async function resize(editor) {
  const { map, doc } = editor;
  const { min: [x0, z0], size: [w, d] } = map.grid;
  const grow = { west: 0, east: 0, north: 0, south: 0 };
  let border = map.border;
  const said = h("p.dim");
  const wrong = h("p.field-error", { role: "alert" });
  const next = () => ({ min: [x0 - grow.west, z0 - grow.north], size: [w + grow.west + grow.east, d + grow.north + grow.south] });
  const problem = () => {
    const { size } = next();
    if (Math.min(...size) < 8) return "It must be at least 8 cells wide and deep.";
    if (Math.max(...size) + 2 * border > 256) return "It can't be bigger than 256 cells with what's around it.";
    return "";
  };
  const tell = () => {
    said.textContent = `Now ${w} x ${d} cells, then ${next().size.join(" x ")}.`;
    wrong.textContent = problem();
  };
  const form = new Form();
  for (const [side, label] of [["north", "North"], ["south", "South"], ["west", "West"], ["east", "East"]]) form.field("number", () => grow[side], (v) => ((grow[side] = v ?? 0), tell()), { label, min: -200, max: 200, unit: "cells", step: 1 });
  form.field("slider", () => border, (v) => ((border = v), tell()), { label: "Around it", min: 0, max: 24, step: 1, unit: "cells", tip: "Scenery people see but can't walk on" });
  tell();
  const go = await dialog({
    title: "Change the size", width: 420,
    message: "Cells to add on each side; fewer than 0 takes some away. What stands on the map stays where it is.",
    content: h("div.stack", null, form.el, said, wrong),
    buttons: [{ label: "Cancel" }, { label: "Change", kind: "primary", value: true, check: () => !problem() }],
  });
  if (!go) return;
  doc.change("change the size", (m) => resizeMap(m, { ...next(), border }));
}

/** What would spoil the level. Each line leads to its place. */
export function problemPanel(editor) {
  const el = h("div.problem-panel");
  const go = (p) => {
    if (p.thing) {
      editor.setTool("select");
      editor.select([p.thing], { quiet: true });
      editor.look([p.thing], { cell: p.cell });
      editor.reveal.show(p.thing, p.cell);
    } else if (p.cell) {
      editor.view.rig.moveTo(p.cell[0] + 0.5, p.cell[1] + 0.5);
      editor.view.stage.wake();
    } else editor.showPanel("level");
  };
  /** Water gets what it lacks, and a waterfall that stands badly can go where it would stand well. */
  const solve = ({ thing, place, fix }) => {
    const known = WATER_FIXES[fix] ?? (place && thing?.startsWith("falls ") ? {
      label: "Move it to a good place",
      run: (_, id) => editor.doc.change("move the waterfall", (map) => updateFall(map, id, place)),
    } : null);
    return known && thing ? {
      label: known.label,
      run: () => {
        known.run(editor, thing.split(" ")[1]);
        go({ thing });
      },
    } : null;
  };
  let sign = "";
  const draw = () => {
    // They're looked for after every change: a line that's the same stays, or a click on it would get lost.
    const next = JSON.stringify(editor.found);
    if (next === sign) return;
    sign = next;
    fill(el, problemList(editor.found, { onopen: go, action: solve, nothing: "No problems. This map can be played." }));
  };
  editor.on("problems", draw);
  draw();
  return el;
}

