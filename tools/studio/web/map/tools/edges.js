/** What a cliff's edge is made of: rock, or masonry with coping and a rail. One brush for the Paint tool and the Paths tool. */

import { BUILT, brushCells, cliffKind, mergeDirty, paintRock, area, strokePoints } from "/lib/map/index.js";
import { remember } from "/shared/ui.js";
import { onCells } from "../brushes.js";

const EDGE = [1, 0.82, 0.4, 0.95];

export class EdgeBrush {
  constructor(editor) {
    this.editor = editor;
    /** `whole`: a click is for the whole block, not only for what's under the brush. */
    Object.assign(this, { cliff: "castle_stone", rail: "none", whole: true, radius: 1.5, ...remember.get("map.edges", {}) });
    this.stroke = null;
    this.listeners = new Set();
  }

  get built() {
    return BUILT.includes(this.cliff);
  }
  get hint() {
    return this.whole ? "Click a block of ground: all its cliffs get this edge. With the brush, only a part of them." : "Drag along the top of a cliff to give it this edge.";
  }

  set(fields) {
    Object.assign(this, fields);
    const { cliff, rail, whole, radius } = this;
    remember.set("map.edges", { cliff, rail, whole, radius });
    for (const listener of this.listeners) listener();
    this.editor.showHint();
    if (this.editor.spot) this.show(this.editor.spot);
  }

  /** The block someone points at, its side included. */
  blockAt(spot) {
    const { layout } = this.editor.tools.ground;
    const block = layout.blockAt(layout.placeOf(spot));
    return block && !block.whole ? block : null;
  }

  show(spot) {
    const { editor } = this;
    const { marks } = editor.view;
    if (this.whole && !this.stroke) {
      const block = this.blockAt(spot);
      editor.showBrush(null);
      return marks.draw("block", block ? { lines: editor.marking.rim(block.cells, EDGE), width: 3, behind: 0.5 } : null);
    }
    marks.draw("block", null);
    editor.showBrush(onCells({ ...spot.earth, radius: this.radius, shape: "round" }), { cells: true });
  }
  hide() {
    this.editor.showBrush(null);
    this.editor.view.marks.draw("block", null);
  }

  paint(cells) {
    const { map } = this.editor;
    const a = area(map);
    const options = { rail: this.built ? this.rail : "none" };
    return mergeDirty(...cells.map((i) => paintRock(map, { x: a.x0 + (i % a.w) + 0.5, z: a.z0 + Math.floor(i / a.w) + 0.5, radius: 0.5, shape: "square" }, this.cliff, options)));
  }

  down(spot) {
    const { editor } = this;
    const { doc, map, kit } = editor;
    const label = `edge of ${kit.catalog.cliffs.find((c) => c.id === this.cliff).name.toLowerCase()}`;
    if (this.whole) {
      const block = this.blockAt(spot);
      if (!block) return editor.say("There is no block here. Click ground that stands higher than what's around it, or take the brush.", { time: 6000 });
      const dirty = doc.change(label, () => this.paint(block.cells));
      return editor.say(dirty ? null : "Its edge is like that already.");
    }
    this.stroke = { edit: doc.begin(label), last: null, map };
    this.drag(spot);
  }

  drag(spot) {
    const { stroke, editor } = this;
    if (!stroke) return;
    const { x, z } = spot.earth;
    const points = stroke.last ? strokePoints(stroke.last, [x, z], Math.max(this.radius, 0.5)) : [[x, z]];
    stroke.last = [x, z];
    const cells = new Set(points.flatMap(([px, pz]) => brushCells(editor.map, onCells({ x: px, z: pz, radius: this.radius }))));
    const dirty = this.paint([...cells]);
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
    this.hide();
  }

  resize(way) {
    this.set({ whole: false, radius: Math.min(20, Math.max(0.5, this.radius + way * (this.radius + way * 0.5 < 3 ? 0.5 : 1))) });
    return true;
  }

  /** Takes the edge someone points at. */
  take(spot) {
    const { map } = this.editor;
    const [i] = brushCells(map, { ...spot.earth, radius: 0.5, shape: "square" });
    const { rock, rail } = cliffKind(map.cliffs[map.rock[i]]);
    if (rock) this.set({ cliff: rock, rail });
  }
}
