/**
 * Blocking out a map before its details: boxes of ground that stand one step higher or lower, and the keys that lift the
 * block under the pointer. Part of the Ground tool; the keys work in all of its modes.
 */

import { area, baseHeight, blockAt, blockOut, boxCells, brushCells, liftCells, mergeDirty, round, sortOf, strokePoints } from "/lib/map/index.js";
import { remember } from "/shared/ui.js";
import { onCells } from "../brushes.js";
import { PLACES, makeWay } from "../clearing.js";

/** Heights on the big buttons. */
export const STEPS = [0.5, 1, 1.5, 3];
export const SHAPES = [{ value: "box", label: "Box" }, { value: "round", label: "Round" }, { value: "square", label: "Square" }];
/** How tall people are drawn, in cells. */
const PERSON = 1.6;
const UP = [0.62, 0.95, 1, 1];
const DOWN = [1, 0.55, 0.35, 1];
const BLOCK = [1, 0.82, 0.4, 0.9];
/** The mouse may tremble this many pixels in a click. */
const STILL = 4;

const tenth = (v) => `${Math.round(v * 10) / 10}`;
const inWords = (v) => `${Math.round(v * 100) / 100}`;

/** How high a step is for people, in words. */
export function stepWords(step, maxStep) {
  const people = step / PERSON;
  const high = people < 0.22 ? "Up to the ankles" : people < 0.45 ? "Up to the knees" : people < 0.8 ? "Up to the hips" : people < 1.2 ? "As high as a person" : `${tenth(people)} times a person`;
  return { high, walks: step <= maxStep + 1e-6, how: step <= maxStep + 1e-6 ? "people can step up." : "it needs a ramp or stairs." };
}

/** Bridges keep their height when the ground below them is dug or raised. */
const bridges = (kit) => (piece) => sortOf(kit.piece(piece.piece)) === "Bridges and stairs";

export class Layout {
  constructor(tool) {
    this.tool = tool;
    this.editor = tool.editor;
    this.step = remember.get("map.step", 1.5);
    this.shape = remember.get("map.layoutShape", "box");
    this.stroke = null;
    /** The place last lifted by a key: it stays the target while the mouse rests, though the ground moves away under the pointer. */
    this.held = null;
    /** The block under the pointer, as long as the ground is the same. */
    this.known = null;
    this.label = null;
    this.editor.doc.on("edit", () => (this.known = null));
    this.editor.view.labels.from("layout", () => (this.label ? [this.label] : []));
  }

  setStep(step) {
    if (!(step > 0)) return;
    this.step = round(Math.min(20, Math.max(0.05, step)));
    remember.set("map.step", this.step);
    this.tool.set({});
  }

  /** The next of the usual heights. */
  nextStep(way) {
    const next = way > 0 ? STEPS.find((s) => s > this.step + 0.01) ?? STEPS[0] : STEPS.findLast((s) => s < this.step - 0.01) ?? STEPS.at(-1);
    this.setStep(next);
    this.editor.say(`Steps of ${inWords(next)} now: ${stepWords(next, this.editor.map.max_step).how}`);
  }

  setShape(shape) {
    this.shape = shape;
    remember.set("map.layoutShape", shape);
    this.tool.set({});
  }

  // ---------------------------------------------------------------- where

  /** The place a spot means: pointing at the side of a block means the block, not the ground at its foot. */
  placeOf(spot) {
    const { map, view } = this.editor;
    const camera = view.rig.camera.position;
    const { x: gx, z: gz, height, yaw, pitch } = view.rig.goal;
    const seen = [spot.x, spot.y, view.rig.mode, gx, gz, height, yaw, pitch].join();
    if (this.held?.seen === seen) return this.held.place;
    this.held = null;
    let { x, y, z } = spot.earth;
    if (y - baseHeight(map, x, z) > 0.12) {
      const [dx, dz] = [x - camera.x, z - camera.z];
      const long = Math.hypot(dx, dz) || 1;
      x += (dx / long) * 0.03;
      z += (dz / long) * 0.03;
    }
    this.seen = seen;
    return { x, z };
  }

  blockAt({ x, z }) {
    const { map } = this.editor;
    const a = area(map);
    const cell = (Math.floor(z) - a.z0) * a.w + Math.floor(x) - a.x0;
    if (this.known && (this.known.cell === cell || this.known.flat?.has(cell))) return this.known.block;
    const block = blockAt(map, x, z);
    this.known = { cell, block, flat: block && new Set(block.cells.slice(0, block.flat)) };
    return block;
  }

  brushAt({ x, z }) {
    const { brush } = this.tool;
    return onCells({ x, z, radius: brush.radius, shape: this.shape === "round" ? "round" : "square" });
  }

  // ---------------------------------------------------------------- what would happen

  /** While nothing is pressed: what a click makes, and which block the keys would lift. */
  hover(spot, { block: showBlock = true } = {}) {
    const { editor } = this;
    const { marks } = editor.view;
    // A height was typed and the mouse is back at the map: + and Page Up are for the ground again.
    const typing = document.activeElement?.closest?.(".layout-form input");
    if (typing && performance.now() - (this.typed ?? 0) > 700) typing.blur();
    const place = this.placeOf(spot);
    editor.showBrush(this.brushAt(place), { cells: true, tone: spot.shift ? "erase" : "add" });
    const block = showBlock && !spot.shift ? this.blockAt(place) : null;
    marks.draw("block", block && !block.whole ? { lines: editor.marking.rim(block.cells, BLOCK), width: 2.5, behind: 0.45 } : null);
  }

  /** The block that a box would make, standing at its new height. */
  showBox({ x0, z0, x1, z1 }, here, level) {
    const { editor } = this;
    const { map, view } = editor;
    const colour = level < here ? DOWN : UP;
    const corners = [[x0, z0], [x1, z0], [x1, z1], [x0, z1]];
    const lines = [];
    const ground = ([x, z]) => {
      const heights = [[0.01, 0.01], [-0.01, 0.01], [0.01, -0.01], [-0.01, -0.01]].map(([dx, dz]) => baseHeight(map, x + dx, z + dz));
      return level < here ? Math.max(...heights) : Math.min(...heights);
    };
    corners.forEach((a, i) => {
      const b = corners[(i + 1) % 4];
      lines.push([[a[0], level + 0.04, a[1]], [b[0], level + 0.04, b[1]], colour], [[a[0], ground(a), a[1]], [a[0], level, a[1]], colour]);
    });
    lines.push(...view.marks.over(corners, [...colour.slice(0, 3), 0.5], { closed: true }));
    view.marks.draw("block", { lines, fills: [[corners.map(([x, z]) => [x, level + 0.02, z]), [...colour.slice(0, 3), 0.28]]], width: 2.5, behind: 0.75 });
    const [w, d] = [x1 - x0, z1 - z0];
    this.label = { at: [(x0 + x1) / 2, Math.max(level, here) + 0.2, (z0 + z1) / 2], strong: true, text: `${w} x ${d} cells, height ${inWords(here)} → ${inWords(level)}` };
    editor.showBrush(null);
  }

  hide() {
    this.label = null;
    this.editor.showBrush(null);
    this.editor.view.marks.draw("block", null);
  }

  // ---------------------------------------------------------------- with the mouse

  down(spot) {
    const { editor, shape } = this;
    const { map, doc } = editor;
    const place = this.placeOf(spot);
    const block = this.blockAt(place);
    // From soft ground, blocks still get tidy heights that fit each other.
    const here = block ? block.y : Math.round(baseHeight(map, place.x, place.z) * 2) / 2;
    const way = spot.alt ? 0 : spot.shift ? -1 : 1;
    this.held = null;
    editor.view.marks.draw("block", null);
    this.stroke = { place, here, way, from: [Math.floor(place.x), Math.floor(place.z)], at: [spot.x, spot.y], moved: false, last: null, box: null, clear: makeWay(editor, PLACES.cliff, "over the edge") };
    if (shape === "box") return;
    this.stroke.edit = doc.begin(way < 0 ? "dig a block" : "raise a block");
    this.brush(spot);
  }

  get level() {
    const { here, way } = this.stroke;
    return round(here + way * this.step);
  }

  drag(spot) {
    const { stroke, editor } = this;
    if (!stroke) return;
    if (stroke.edit) return this.brush(spot);
    stroke.moved ||= Math.hypot(spot.x - stroke.at[0], spot.y - stroke.at[1]) >= STILL;
    // One may change one's mind before letting go.
    stroke.way = spot.alt ? 0 : spot.shift ? -1 : 1;
    if (!stroke.moved) return;
    const a = area(editor.map);
    // On the plane it was started on: over a cliff the box doesn't jump.
    const at = editor.view.stage.planeUnder(spot.x, spot.y, stroke.here) ?? stroke.place;
    const clip = (v, low, high) => Math.min(high - 1, Math.max(low, Math.floor(v)));
    stroke.to = [clip(at.x, a.x0, a.x1), clip(at.z, a.z0, a.z1)];
    const [[ax, az], [bx, bz]] = [stroke.from, stroke.to];
    this.showBox({ x0: Math.min(ax, bx), z0: Math.min(az, bz), x1: Math.max(ax, bx) + 1, z1: Math.max(az, bz) + 1 }, stroke.here, this.level);
  }

  /** Round and square brushes work at once, and spread as they are drawn. */
  brush(spot) {
    const { stroke, editor } = this;
    const { map, kit } = editor;
    const { x, z } = spot.earth;
    const points = stroke.last ? strokePoints(stroke.last, [x, z], this.tool.brush.radius) : [[stroke.place.x, stroke.place.z]];
    stroke.last = [x, z];
    const cells = points.flatMap(([px, pz]) => brushCells(map, this.brushAt({ x: px, z: pz })));
    stroke.edit.apply(blockOut(map, cells, this.level, stroke.way, { stays: bridges(kit) }));
    editor.showBrush(this.brushAt({ x, z }), { cells: true, tone: stroke.way < 0 ? "erase" : "add" });
  }

  up(spot) {
    const { stroke, editor } = this;
    if (!stroke) return;
    const { doc, map, kit } = editor;
    if (stroke.edit) {
      this.stroke = null;
      const gone = stroke.clear();
      if (gone) stroke.edit.apply(gone);
      stroke.edit.done();
    } else {
      this.drag(spot);
      const { level } = this;
      const cells = stroke.moved ? boxCells(map, stroke.from, stroke.to) : brushCells(map, this.brushAt(stroke.place));
      this.stroke = null;
      this.hide();
      const words = stepWords(this.step, map.max_step);
      let made = null;
      doc.change(stroke.way < 0 ? "dig a block" : "raise a block", () => {
        made = blockOut(map, cells, level, stroke.way, { stays: bridges(kit) });
        return made && mergeDirty(made, stroke.clear());
      });
      if (!made) editor.say(stroke.way < 0 ? "The ground is already that low there." : "The ground is already that high there.");
      else if (stroke.way) editor.say(`${stroke.way < 0 ? "Dug down" : "Raised"} to ${inWords(level)}. ${words.walks ? "People can step up." : "People need a ramp or stairs to get up."}`);
    }
    this.hover(spot);
  }

  cancel() {
    this.stroke?.edit?.cancel();
    this.stroke = null;
    this.hide();
  }

  // ---------------------------------------------------------------- with the keys

  /**
   * One step up or down for the block under the pointer, as with a paint bucket; `small`: only for the cells under the brush.
   * Uneven ground goes up as it is, under the brush.
   */
  lift(way, { small = false } = {}) {
    const { editor, tool } = this;
    const { map, doc, spot, kit } = editor;
    if (!editor.canBuild() || tool.stroke || this.stroke) return;
    if (!spot) return editor.say("Point at the ground that should go up or down.");
    if (spot.off) return editor.say("That's beside the map. Its size can be changed under Level.");
    const place = this.placeOf(spot);
    const { seen } = this;
    const amount = way * this.step;
    const block = this.blockAt(place);
    const brush = brushCells(map, this.brushAt(place));
    const label = way > 0 ? "lift the ground" : "lower the ground";
    const away = makeWay(editor, PLACES.cliff, "over the edge");
    let said = "";
    let made = null;
    if (block && !block.whole && !small) {
      const slope = this.slopeTo(block);
      made = doc.change(label, () => liftCells(map, block.cells, amount));
      said = `Height ${inWords(block.y)} → ${inWords(block.y + amount)}.${slope ? " The slope that led to it ends beside it now: draw it again." : ""}`;
    } else if (block?.whole && !small) {
      // The land around everything: lifting all of it would change nothing. A new block begins instead.
      const level = round(block.y + amount);
      made = doc.change(label, () => {
        const dirty = blockOut(map, brush, level, way, { stays: bridges(kit) });
        return dirty && mergeDirty(dirty, away());
      });
      said = `A new block, height ${inWords(level)}.`;
    } else {
      made = doc.change(label, () => {
        const dirty = liftCells(map, brush, amount);
        return dirty && mergeDirty(dirty, away());
      });
      said = `${way > 0 ? "Up" : "Down"} by ${inWords(this.step)}, only under the brush.`;
    }
    editor.say(made ? said : "The ground can't go further than 40 up or down.");
    this.held = { seen, place };
    if (tool.mode === "layout") this.hover(spot);
    else if (made) this.flash(block && !block.whole && !small ? block.cells : brush);
  }

  /** Shows for a moment what a key lifted, in the modes that don't show it anyway. */
  flash(cells) {
    const { marks } = this.editor.view;
    marks.draw("block", { lines: this.editor.marking.rim(cells, BLOCK), width: 2.5, behind: 0.45 });
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.tool.mode !== "layout" && marks.draw("block", null), 900);
  }

  /** Whether a slope of the ground itself leads up or down to a block: it doesn't move along. */
  slopeTo(block) {
    const { map } = this.editor;
    const { w, d } = area(map);
    const h = map.heights;
    const inside = new Set(block.cells);
    const level = (v) => Math.abs(v - block.y) < 0.02;
    return block.cells.slice(0, block.flat).some((i) => {
      const [x, z] = [i % w, Math.floor(i / w)];
      return [[x > 0, i - 1, 1, 3], [x < w - 1, i + 1, 0, 2], [z > 0, i - w, 2, 3], [z < d - 1, i + w, 0, 1]].some(([there, j, a, b]) =>
        there && !inside.has(j) && level(h[j * 4 + a]) && level(h[j * 4 + b]) && ![0, 1, 2, 3].every((k) => level(h[j * 4 + k])));
    });
  }
}
