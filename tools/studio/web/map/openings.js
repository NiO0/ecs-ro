/**
 * Where paths lead through drawn fences and walls. What an opening looks like follows from the path; a click on it shows a small row beside it, with
 * everything else it can be.
 */

import { DRAWN, chooseOpening, openingsOf } from "/lib/map/index.js";
import { fill, h, icon, setPressed } from "/shared/ui.js";
import { isDrawing, wordFor } from "./tools/pencil.js";

const KINDS = {
  gate: { name: "Gate", icon: "gate", tip: "A gate that stands open" }, open: { name: "Gap", icon: "gap", tip: "Open, with a post or pillar on each side" },
  arch: { name: "Arch", icon: "arch", tip: "A stone arch over the path" }, closed: { name: "Closed", icon: "fence", tip: "No way through here" },
};
const TONE = [0.75, 0.95, 1, 0.9];
/** Of gates, arches and the like: "A gate" */
const words = (as) => ({ gate: "A gate", open: "A gap", arch: "An arch", closed: "Closed here" })[as];

export class Openings {
  constructor(editor) {
    this.editor = editor;
    /** What the pointer is on: `{id, opening}`. */
    this.over = null;
    /** What the row is about: the line's id, and where the opening is. */
    this.shown = null;
    this.buttons = h("div.opening-kinds", { role: "group", "aria-label": "What is here" });
    this.row = editor.view.host.appendChild(h("div.opening-row.over-map", { hidden: true }, this.buttons));
    editor.on("edit", () => this.shown && this.refresh());
    editor.on("tool", () => this.hide());
    editor.on("mode", () => this.hide());
    editor.view.stage.onFrame(() => this.shown && this.follow());
  }

  /** The openings of a line. */
  of(id) {
    return openingsOf(this.editor.map, this.editor.kit, id);
  }

  /** What's under the pointer: the gate itself, or the ground between its posts. @returns {{id: string, opening: object} | null} */
  at(spot) {
    const { map, tool, tools, walking, view, doc } = this.editor;
    if (walking || doc.isLevel || view.rig.mode === "game" || !map.drawn?.length || !(tool === tools.select || (tool === tools.paths && isDrawing(tool.mode)))) return null;
    const thing = spot.hit?.thing;
    if (thing?.kind === "drawn" && thing.opening) {
      const { x, z } = thing.opening;
      const opening = this.of(thing.id).toSorted((a, b) => Math.hypot(a.x - x, a.z - z) - Math.hypot(b.x - x, b.z - z))[0];
      if (opening) return { id: thing.id, opening };
    }
    const within = ([x, z], line, more = 0) => {
      const deep = DRAWN[line.kind].thick / 2 + 0.4;
      return this.of(line.id).find(({ x: ox, z: oz, dir: [ux, uz], width }) => Math.abs((x - ox) * ux + (z - oz) * uz) < width / 2 + more && Math.abs((x - ox) * -uz + (z - oz) * ux) < deep) ?? null;
    };
    // Where someone has closed one there is only wall.
    if (thing?.kind === "drawn") {
      const line = map.drawn.find((d) => d.id === thing.id);
      const opening = within(this.editor.pencil.on(spot, "drawn", line).at, line);
      return opening?.as === "closed" ? { id: line.id, opening } : null;
    }
    // Something else stands in front of it.
    if (thing) return null;
    const at = [spot.earth.x, spot.earth.z];
    for (const line of map.drawn) {
      const opening = within(at, line, 0.2);
      if (opening) return { id: line.id, opening };
    }
    return null;
  }

  /** @returns {boolean} whether the pointer is on one */
  move(spot) {
    const { editor } = this;
    const found = this.at(spot);
    if (found?.opening.x !== this.over?.opening.x || found?.opening.z !== this.over?.opening.z) this.mark(found);
    this.over = found;
    if (!found) return false;
    editor.setHover(null);
    editor.view.host.dataset.cursor = "press";
    editor.say(`${words(found.opening.as)} in the ${wordFor("drawn", editor.map.drawn.find((d) => d.id === found.id))}${found.opening.choice ? ", as you chose" : ", by itself"}. Click it for something else.`, { brief: true });
    return true;
  }
  leave() {
    if (this.over) this.mark(null);
    this.over = null;
  }
  mark(found) {
    const { marks } = this.editor.view;
    if (!found) return marks.draw("opening", null);
    const { opening: { x, z, dir: [ux, uz], width }, id } = found;
    const deep = DRAWN[this.editor.map.drawn.find((d) => d.id === id).kind].thick / 2 + 0.35;
    const corner = (a, b) => [x + ux * a * (width / 2) - uz * b * deep, z + uz * a * (width / 2) + ux * b * deep];
    marks.draw("opening", { lines: marks.over([corner(-1, -1), corner(1, -1), corner(1, 1), corner(-1, 1)], TONE, { closed: true, lift: 0.08 }), width: 3, behind: 0.6 });
  }

  // ---------------------------------------------------------------- the row

  /** @param {{id: string, opening: {x: number, z: number}}} found */
  show({ id, opening: { x, z, dir, width } }) {
    this.shown = { id, x, z, dir, width };
    this.sign = "";
    this.refresh();
  }
  /** @returns {boolean} whether it was there */
  hide() {
    if (!this.shown) return false;
    this.shown = null;
    this.row.hidden = true;
    return true;
  }

  /** The opening the row is about. It may have moved with its path, or be gone. */
  get opening() {
    const { id, x, z } = this.shown;
    const best = this.of(id).toSorted((a, b) => Math.hypot(a.x - x, a.z - z) - Math.hypot(b.x - x, b.z - z))[0];
    return best && Math.hypot(best.x - x, best.z - z) < 3 ? best : null;
  }

  refresh() {
    const { opening, editor } = this;
    if (!opening) return void this.hide();
    Object.assign(this.shown, { x: opening.x, z: opening.z, dir: opening.dir, width: opening.width });
    const sign = JSON.stringify([opening.can, opening.as, opening.choice]);
    this.row.hidden = false;
    this.follow();
    if (sign === this.sign) return;
    this.sign = sign;
    const choose = (as) => () => {
      const { id, x, z } = this.shown;
      editor.doc.change(as ? `make it ${as === "open" ? "a gap" : as === "closed" ? "closed" : `${as === "arch" ? "an" : "a"} ${as}`}` : "let the opening be", (map) => chooseOpening(map, id, { x, z }, as));
    };
    const one = (as) => {
      const { name, tip, icon: picture } = KINDS[as];
      const b = h("button.opening-kind", { type: "button", tip, dataset: { as }, onclick: choose(as) }, icon(picture), h("span", null, name));
      setPressed(b, as === opening.as);
      return b;
    };
    fill(this.buttons, opening.can.map(one), opening.choice && h("button.opening-kind.by-itself", { type: "button", tip: "Let the path decide again", dataset: { as: "" }, onclick: choose(null) }, icon("refresh"), h("span", null, "By itself")));
  }

  /** Keeps beside the opening while the view moves: in front of a fence that runs across the picture, else to its right or left. The fence itself stays in sight. */
  follow() {
    const { view, map } = this.editor;
    const { id, x, z, dir: [ux, uz], width } = this.shown;
    const line = map.drawn.find((d) => d.id === id);
    if (!line) return void this.hide();
    const { stage, host } = view;
    const box = host.getBoundingClientRect();
    const { offsetWidth: w, offsetHeight: d } = this.row;
    const ground = view.heightAt(x, z);
    const { tall, thick } = DRAWN[line.kind];
    const on = (a, up) => {
      const p = stage.toPage(x + ux * a, ground + up, z + uz * a);
      return [p.x - box.left, p.y - box.top];
    };
    const [a, b, over] = [on(-width / 2, 0), on(width / 2, 0), on(0, tall * line.height)];
    const cell = Math.hypot(b[0] - a[0], b[1] - a[1]) / width;
    const away = (thick / 2) * cell + 26;
    let [left, top] = [(a[0] + b[0]) / 2 - w / 2, Math.max(a[1], b[1]) + away];
    const across = Math.abs(b[0] - a[0]) > Math.abs(b[1] - a[1]);
    if (!across || top + d > box.height - 8) {
      const [low, high] = [Math.min(a[0], b[0], over[0]), Math.max(a[0], b[0], over[0])];
      left = high + away + w < box.width - 8 ? high + away : low - away - w;
      top = (a[1] + b[1]) / 2 - d / 2;
    }
    left = Math.min(box.width - w - 8, Math.max(8, left));
    top = Math.min(box.height - d - 8, Math.max(52, top));
    this.row.style.translate = `${Math.round(left)}px ${Math.round(top)}px`;
  }
}
