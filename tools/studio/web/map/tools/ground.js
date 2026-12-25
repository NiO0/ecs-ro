/** Shaping the ground: blocks with cliffs, and hills. Ways up are in `paths.js`. */

import { flatten, groundHeight, roughen, sculpt, smoothGround } from "/lib/map/index.js";

import { Layout } from "./layout.js";

export const GROUND_MODES = [
  { value: "layout", label: "Layout", icon: "layout", title: "Block out the big shapes: ground that stands a step higher, with cliffs", hint: "Drag a box: it stands one step higher. Shift digs. Page Up and Page Down lift or lower the block under the pointer." },
  { value: "raise", label: "Raise", icon: "raise", title: "Raise the ground", hint: "Hold and drag to raise the ground softly. Shift lowers it. [ and ] change the size." },
  { value: "lower", label: "Lower", icon: "lower", title: "Lower the ground", hint: "Hold and drag to lower the ground softly. Shift raises it." },
  { value: "flat", label: "Flatten", icon: "flat", title: "Flatten to a height", hint: "Drag to bring everything to the height where you pressed. Alt-click picks up a height to keep." },
  { value: "smooth", label: "Smooth", icon: "smooth", title: "Smooth", hint: "Drag to smooth the ground. Cliffs stay sharp unless Shift is held." },
  { value: "rough", label: "Roughen", icon: "rough", title: "Roughen", hint: "Drag to make the ground uneven." },
];

export class GroundTool {
  id = "ground";
  name = "Ground";
  icon = "mountain";
  needsGround = true;

  constructor(editor) {
    this.editor = editor;
    this.mode = "layout";
    this.brush = { radius: 3, shape: "round", strength: 0.5 };
    this.layout = new Layout(this);
    /** A height to flatten to; null: the one where the stroke starts. */
    this.level = null;
    this.listeners = new Set();
    this.stroke = null;
  }

  get hint() {
    return GROUND_MODES.find((m) => m.value === this.mode).hint;
  }

  set(fields) {
    if (fields.mode && fields.mode !== this.mode) this.layout.hide();
    Object.assign(this, fields);
    for (const listener of this.listeners) listener();
    this.editor.tell("shown");
    this.editor.showHint();
    this.show(this.editor.spot);
  }

  stop() {
    this.cancel();
    this.layout.hide();
    this.editor.view.marks.draw("blocks", null);
  }
  leave() {
    if (!this.stroke && !this.layout.stroke) this.layout.hide();
  }

  show(spot) {
    const { editor } = this;
    if (editor.tool !== this || !spot) return;
    if (this.mode === "layout") return this.layout.stroke ? undefined : this.layout.hover(spot);
    editor.showBrush({ ...spot.earth, radius: this.brush.radius, shape: this.brush.shape }, { tone: (this.mode === "lower") !== spot.shift && ["raise", "lower"].includes(this.mode) ? "erase" : "add" });
  }

  move(spot) {
    this.show(spot);
  }

  down(spot) {
    const { editor, mode } = this;
    const { map, doc } = editor;
    if (!editor.canBuild()) return;
    if (mode === "layout") return this.layout.down(spot);
    const { x, z } = spot.earth;
    const here = groundHeight(map, x, z);
    if (mode === "flat" && spot.alt) {
      this.set({ level: Math.round(here * 20) / 20 });
      return editor.say(`Flattens to ${this.level} now.`);
    }
    const [up, down] = ["raise the ground", "lower the ground"];
    const labels = { raise: spot.shift ? down : up, lower: spot.shift ? up : down, flat: "flatten the ground", smooth: "smooth the ground", rough: "roughen the ground" };
    this.stroke = {
      edit: doc.begin(labels[mode]), from: [x, z], here, seed: Math.floor(Math.random() * 1e6),
      level: this.level ?? here,
    };
    this.step1(spot, 1 / 60);
    this.since = 0;
  }

  drag(spot) {
    if (this.mode === "layout") return this.layout.drag(spot);
    this.show(spot);
  }

  /** Every frame while the button is down: holding still goes on working. */
  hold(dt) {
    const { editor, stroke } = this;
    if (!stroke) return;
    this.since += dt;
    if (!editor.spot || editor.painting) return;
    editor.work(() => this.step1(editor.spot, this.since));
    this.since = 0;
  }

  /** One step of the stroke; those that work over time count its seconds. */
  step1(spot, dt) {
    const { stroke, mode, brush, editor } = this;
    if (!stroke) return;
    const { map } = editor;
    const { x, z } = spot.earth;
    const at = { x, z, radius: brush.radius, shape: brush.shape };
    const power = brush.strength;
    let dirty = null;
    switch (mode) {
      case "raise": case "lower": dirty = sculpt(map, at, ((mode === "lower") !== spot.shift ? -1 : 1) * dt * (0.6 + power ** 1.5 * 8)); break;
      case "flat": dirty = flatten(map, at, stroke.level, Math.min(1, dt * (4 + power * 26))); break;
      case "smooth": dirty = smoothGround(map, at, Math.min(1, dt * (4 + power * 26)), { weld: spot.shift }); break;
      case "rough": dirty = roughen(map, at, dt * power * 5, stroke.seed); break;
    }
    if (dirty) stroke.edit.apply(dirty);
  }

  up(spot) {
    if (this.mode === "layout") return this.layout.up(spot);
    const { stroke } = this;
    if (!stroke) return;
    this.stroke = null;
    stroke.edit.done();
  }

  cancel() {
    this.layout.cancel();
    this.stroke?.edit?.cancel();
    this.stroke = null;
    this.editor.view.marks.draw("blocks", null);
  }

  resize(way) {
    this.set({ brush: { ...this.brush, radius: Math.min(24, Math.max(0.5, this.brush.radius + way * (this.brush.radius + way < 3 ? 0.5 : 1))) } });
    return true;
  }
}
