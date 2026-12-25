/** Where people can walk: shown as the game will see it, with a brush to block cells or open them by hand. */

import { mergeDirty, setWalk, strokePoints } from "/lib/map/index.js";
import { onCells } from "../brushes.js";

export class WalkTool {
  id = "walk";
  name = "Walking";
  icon = "steps";

  constructor(editor) {
    this.editor = editor;
    /** "blocked", "open" or "auto" */
    this.mode = "blocked";
    this.radius = 0.5;
    this.listeners = new Set();
  }

  get hint() {
    if (!this.editor.map.terrain) return "Where people can walk comes from the Blender file here. Look, or walk around.";
    return { blocked: "Drag to block cells by hand. Shift lets the map decide again. U cuts tall things off, to see the ground.", open: "Drag to open cells, whatever stands there. Shift lets the map decide again.", auto: "Drag to let the map decide again." }[this.mode];
  }

  set(fields) {
    Object.assign(this, fields);
    for (const listener of this.listeners) listener();
    this.editor.showHint();
    this.show(this.editor.spot);
  }

  stop() {
    this.cancel();
    this.editor.showBrush(null);
  }
  leave() {
    if (!this.stroke) this.editor.showBrush(null);
  }

  show(spot) {
    if (this.editor.tool !== this || !spot || !this.editor.map.terrain) return;
    this.editor.showBrush(onCells({ ...spot.earth, radius: this.radius }), { cells: true, tone: spot.shift ? "add" : this.mode === "blocked" ? "erase" : "add" });
  }
  move(spot) {
    this.show(spot);
    const why = this.editor.whyBlocked(spot.cell);
    if (why) this.editor.say(why, { brief: true });
  }

  down(spot) {
    if (!this.editor.canBuild()) return;
    this.stroke = { edit: this.editor.doc.begin({ blocked: "block cells", open: "open cells", auto: "let the map decide" }[this.mode]), last: null };
    this.drag(spot);
  }
  drag(spot) {
    const { stroke, editor } = this;
    if (!stroke) return;
    const { x, z } = spot.earth;
    const points = stroke.last ? strokePoints(stroke.last, [x, z], Math.max(0.5, this.radius)) : [[x, z]];
    stroke.last = [x, z];
    const dirty = mergeDirty(...points.map(([px, pz]) => setWalk(editor.map, onCells({ x: px, z: pz, radius: this.radius }), spot.shift ? "auto" : this.mode)));
    if (dirty) stroke.edit.apply(dirty);
    this.show(spot);
  }
  up() {
    this.stroke?.edit.done();
    this.stroke = null;
  }
  cancel() {
    this.stroke?.edit.cancel();
    this.stroke = null;
  }

  resize(way) {
    this.set({ radius: Math.min(12, Math.max(0.5, this.radius + way * 0.5)) });
    return true;
  }
}
