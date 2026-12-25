/** Painting: what lies on the ground, what cliffs are made of, and plants that grow by themselves. Paths are drawn, see `pencil.js`. */

import { MEADOW, eachCell, fillGround, groundAt, growCover, mergeDirty, paintCover, paintGround, strokePoints } from "/lib/map/index.js";
import { onCells } from "../brushes.js";
import { grassPiece, takesAway } from "../takeaway.js";

export const PAINT_MODES = [
  { value: "brush", label: "Brush", icon: "brush", title: "Paint the ground" },
  { value: "path", label: "Path", icon: "path", title: "Paths are drawn with the Draw tool: this leads there" },
  { value: "fill", label: "Fill", icon: "bucket", title: "Fill a patch" },
  { value: "rock", label: "Cliffs", icon: "cliff", title: "What cliffs are made of: rock, or stone walls with a rail" },
  { value: "plants", label: "Plants", icon: "grass", title: "Grass and flowers" },
];

export class PaintTool {
  id = "paint";
  name = "Paint";
  icon = "brush";
  needsGround = true;

  constructor(editor) {
    this.editor = editor;
    this.mode = "brush";
    this.ground = "dirt";
    this.brush = { radius: 1.5, shape: "round" };
    this.plant = "tall";
    this.amount = 5;
    /** Whether a drag takes plants away. */
    this.away = false;
    this.listeners = new Set();
    this.stroke = null;
  }

  get hint() {
    return {
      brush: "Drag to paint. Shift paints the map's first ground (grass) back. Alt-click takes the ground under the pointer.",
      fill: "Click to repaint the whole patch of ground there.",
      rock: this.editor.edges.hint,
      plants: this.away ? `Drag over ${{ meadow: "the plants", short: "the short grass", tall: "the tall grass", flowers: "the flowers" }[this.plant]} that should go. Hold Shift to let them grow instead.` : "Drag to let them grow. They only show where the ground is grass. To remove them, choose Take away, or hold Shift.",
    }[this.mode];
  }

  set(fields) {
    if (fields.mode === "path") {
      this.editor.setTool("paths");
      return this.editor.tools.paths.set({ mode: "road" });
    }
    // Whoever comes here again expects something to grow.
    if ("mode" in fields) this.away = false;
    if ("mode" in fields || "away" in fields) this.editor.say(null);
    Object.assign(this, fields);
    if ("mode" in fields) this.editor.edges.hide();
    for (const listener of this.listeners) listener();
    this.editor.showHint();
    this.show(this.editor.spot);
  }

  stop() {
    this.cancel();
    this.away = false;
    for (const listener of this.listeners) listener();
    this.editor.showBrush(null);
  }
  /** Out of taking away first. */
  escape() {
    if (!this.away) return false;
    this.set({ away: false });
    return true;
  }
  /** Whether a drag takes something away here. */
  takes(spot) {
    return this.mode === "plants" ? takesAway(this, spot.shift || spot.alt) : spot.shift;
  }
  leave() {
    if (this.mode === "rock" && !this.editor.edges.stroke) return this.editor.edges.hide();
    if (!this.stroke) this.editor.showBrush(null);
  }

  show(spot) {
    const { editor } = this;
    if (editor.tool !== this || !spot) return;
    if (this.mode === "rock") return editor.edges.show(spot);
    if (this.mode === "fill") return editor.showBrush({ ...spot.earth, radius: 0.4 });
    const cells = this.mode === "plants";
    const at = { ...spot.earth, ...this.brush };
    editor.showBrush(cells ? onCells({ ...at, shape: "round" }) : at, { cells, tone: this.takes(spot) ? "erase" : "add" });
  }

  move(spot) {
    this.show(spot);
  }

  down(spot) {
    const { editor, mode } = this;
    const { x, z } = spot.earth;
    if (!editor.canBuild()) return;
    if (mode === "rock") return spot.alt ? editor.edges.take(spot) : editor.edges.down(spot);
    if (spot.alt && ["brush", "fill"].includes(mode)) {
      const ground = groundAt(editor.map, x, z);
      if (ground) this.set({ ground });
      return;
    }
    if (mode === "fill") {
      editor.doc.change(`fill with ${editor.kit.ground(this.ground).name.toLowerCase()}`, (map) => fillGround(map, x, z, this.ground));
      return;
    }
    const names = { brush: `paint ${editor.kit.ground(this.ground).name.toLowerCase()}`, plants: this.takes(spot) ? "take plants away" : "grow plants" };
    editor.say(null);
    this.stroke = { edit: editor.doc.begin(names[mode]), last: null };
    this.strokeTo(spot);
  }

  drag(spot) {
    if (this.mode === "rock") return this.editor.edges.drag(spot);
    this.strokeTo(spot);
    this.show(spot);
  }

  strokeTo(spot) {
    const { stroke, editor, brush, mode } = this;
    if (!stroke?.edit) return;
    const { map } = editor;
    const { x, z } = spot.earth;
    if (stroke.last && stroke.last[0] === x && stroke.last[1] === z) return;
    const points = stroke.last ? strokePoints(stroke.last, [x, z], Math.max(brush.radius, 0.5)) : [[x, z]];
    stroke.last = [x, z];
    const away = this.takes(spot);
    const one = ([px, pz]) => {
      let at = { x: px, z: pz, ...brush };
      if (mode !== "brush") at = onCells({ x: px, z: pz, radius: brush.radius });
      if (mode === "brush") return paintGround(map, at, away ? map.grounds[0] : this.ground);
      return this.plant === "meadow" ? this.growMeadow(map, at, away) : paintCover(map, at, this.plant, away ? 0 : this.amount);
    };
    const dirty = mergeDirty(...points.map(one));
    if (dirty) stroke.edit.apply(dirty);
    stroke.took ||= Boolean(dirty);
    if (mode === "plants" && away) stroke.piece ||= grassPiece(editor, x, z, brush.radius);
    if (mode === "plants" && !away && groundAt(map, x, z) && editor.kit.ground(groundAt(map, x, z)).material !== "ground_grass") editor.say("Plants only grow on grassy ground. Paint grass here first.", { time: 5000 });
  }

  /** Grass, tall grass and flowers mixed as they'd grow by themselves. */
  growMeadow(map, at, away) {
    if (away) return mergeDirty(...["short", "tall", "flowers"].map((kind) => paintCover(map, at, kind, 0)));
    const inside = new Set();
    eachCell(map, at, (x, z) => inside.add(`${x},${z}`));
    return growCover(map, MEADOW, { shape: (x, z) => (inside.has(`${Math.floor(x)},${Math.floor(z)}`) ? -1 : 1) });
  }

  up() {
    if (this.mode === "rock") return this.editor.edges.up();
    const { stroke } = this;
    this.stroke = null;
    stroke?.edit?.done();
    // Grass and flowers are also there as pieces, and look nearly the same.
    if (stroke?.piece && !stroke.took) this.editor.say("What grows here are pieces. Take them away under Pieces, Scatter; or click one with Select and press Delete.", { time: 8000 });
  }

  cancel() {
    this.editor.edges.cancel();
    this.stroke?.edit?.cancel();
    this.stroke = null;
  }

  resize(way) {
    if (this.mode === "rock") return this.editor.edges.resize(way);
    this.set({ brush: { ...this.brush, radius: Math.min(20, Math.max(0.25, this.brush.radius + way * (this.brush.radius + way * 0.25 < 1 ? 0.25 : this.brush.radius < 3 ? 0.5 : 1))) } });
    return true;
  }
}
