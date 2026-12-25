/**
 * The Draw tool. Paths, fences, hedges and walls are the pencil's business (`pencil.js`); this file has the rest: raised paths, platforms and ramps, drawn where
 * they go. What is shown while drawing is the real thing already: it is built into the map with every move of the mouse, as one change that isn't finished yet.
 */

import { addRaised, addRamp, area, clamp, groundHeight, raisedInfo, rampInfo, snapRaised, updateRaised, updateRamp } from "/lib/map/index.js";
import { remember } from "/shared/ui.js";
import { WIDEST, inLine, inShort, landing, lengthOf, placeRamp, planPath, platformFields, rampNear, steepWords, without } from "../built.js";
import { goingFrom, makeWay } from "../clearing.js";
import { raisedWay } from "../crossings.js";
import { Trial } from "../trial.js";
import { groundOf } from "./handles.js";
import { isDrawing } from "./pencil.js";

/** What it does besides drawing lines, see `panels/drawpanel.js` for those. */
export const PATH_MODES = [
  { value: "platform", label: "Platform", icon: "platform", title: "A square of stone: on a raised path, or by itself with stairs" },
  { value: "ramp", label: "Ramp", icon: "ramp", title: "A way up a cliff: of earth, cut into the rock, or paved" },
  { value: "edge", label: "Stone edge", icon: "castle", title: "Stone edges: walls with a coping in place of a cliff's rock" },
];

const WATER = [0.62, 0.95, 1, 1];
const BAD = [1, 0.42, 0.3, 1];
/** Clicks this close together are one, though the hand trembled. */
const TWICE = 350;
/** So far the mouse goes in a click, and not in a drag. */
const STILL = 12;

const PATH = { edge: "castle_stone", paving: "paving", rail: "none", width: 3, height: 1.5, climb: "stairs", start: "auto", end: "auto" };
const RAMP = { kind: "earth", width: 3, ground: "dirt", edge: "castle_stone", paving: "paving", rail: "kerb", climb: "ramp" };

export class PathsTool {
  id = "paths";
  name = "Draw";
  icon = "pencil";
  needsGround = true;

  constructor(editor) {
    this.editor = editor;
    /** One of the pencil's families, or "path" (a raised one), "platform", "ramp" or "edge". */
    this.mode = "road";
    this.path = { ...PATH, ...remember.get("map.path", {}) };
    this.ramp = { ...RAMP, ...remember.get("map.ramp", {}) };
    this.listeners = new Set();
    /** The path that's being drawn: `{edit, there, places, over, id}`. */
    this.line = null;
    /** What the pressed button does: a ramp or a platform that's drawn, or a click on the way of a path. */
    this.stroke = null;
    this.label = null;
    /** How high the path being drawn is by what it joins: a number, "both" if it does at both ends, or null. */
    this.joined = null;
    this.clicked = { time: 0, x: 0, y: 0 };
    editor.view.labels.from("paths", () => (this.label ? [this.label] : []));
  }

  get handles() {
    return this.editor.handles;
  }
  get edges() {
    return this.editor.edges;
  }
  get pencil() {
    return this.editor.pencil;
  }
  /** Whether lines are drawn: the pencil has the word then. */
  get drawing() {
    return isDrawing(this.mode);
  }
  /** Whether something is only half drawn, with no button held. */
  get unfinished() {
    return Boolean(this.line) || this.pencil.waiting;
  }

  get hint() {
    if (this.drawing) return this.pencil.hint;
    if (this.mode === "edge") return this.edges.hint;
    if (this.mode === "ramp") return "Drag from the foot of a cliff to its top. Or click a cliff: the ramp finds its own length.";
    if (this.mode === "platform") return "Click a raised path to widen it there. Or drag a box: a platform by itself, with stairs.";
    if (!this.line) return "Click where the path begins. On a hill or on another raised path it joins that.";
    return "Click on for bends. Enter or a click on the last point finishes it, Backspace takes a point back, Esc lets it be.";
  }

  tell() {
    for (const listener of this.listeners) listener();
    this.editor.showHint();
  }

  set(fields) {
    // Whoever chooses what to draw wants to draw it.
    if (fields.mode) this.pencil.away = false;
    if (fields.mode && fields.mode !== this.mode) {
      // Words about a hedge aren't for the fence that comes next.
      this.editor.say(null);
      this.finish();
      this.pencil.stop();
      this.hide();
      this.editor.select([]);
      if (isDrawing(fields.mode)) this.pencil.family = fields.mode;
    }
    Object.assign(this, fields);
    this.tell();
    this.show(this.editor.spot);
  }

  /** Settings of the next path, and of the one being drawn. One that's finished is changed under Properties. */
  setPath(fields) {
    Object.assign(this.path, fields);
    remember.set("map.path", { ...this.path, start: "auto", end: "auto" });
    if (this.line) this.draw();
    this.tell();
    this.sayNext("raised");
  }
  setRamp(fields) {
    Object.assign(this.ramp, fields);
    remember.set("map.ramp", this.ramp);
    this.tell();
    this.sayNext("ramps");
  }
  sayNext(kind) {
    const [key] = this.editor.selection;
    if (!this.line && key?.startsWith(`${kind} `)) this.editor.say("That's for the next one. The one that is chosen is changed on the right, under Properties.", { time: 6000 });
  }

  // ---------------------------------------------------------------- where the pointer is

  /** The place under the pointer, on the ground without what is being drawn: else that would run from under the pointer. */
  at(spot, there = this.editor.map) {
    const { map, view } = this.editor;
    const at = view.stage.groundUnder(spot.x, spot.y, (x, z) => groundHeight(there, x, z)) ?? spot.earth;
    const a = area(map);
    return { x: clamp(at.x, a.x0 + 0.5, a.x1 - 0.5), z: clamp(at.z, a.z0 + 0.5, a.z1 - 0.5) };
  }

  /** A place for the next point of a path: on another path its middle, else in line with the last point if it nearly is. Alt leaves it alone. */
  placeOn(spot, there, from) {
    const at = this.at(spot, there);
    const land = landing(there, at.x, at.z, this.path.width);
    const place = land.on ? land : spot.alt ? at : inLine(from, at.x, at.z);
    const [x, z] = snapRaised(this.path.width, place.x, place.z);
    return { x, z };
  }

  // ---------------------------------------------------------------- while nothing is pressed

  move(spot) {
    if (!this.unfinished && this.mode !== "edge" && this.handles.move(spot)) {
      this.editor.showBrush(null);
      this.label = null;
      return;
    }
    this.editor.view.host.dataset.cursor = "";
    this.show(spot);
  }

  show(spot) {
    const { editor, line, mode } = this;
    if (editor.tool !== this || !spot) return;
    if (this.drawing) return this.pencil.move(spot);
    if (mode === "edge") return this.edges.show(spot);
    if (this.stroke?.kind === "ramp" || this.stroke?.kind === "platform") return;
    if (line) {
      const over = this.placeOn(spot, line.there, line.places.at(-1));
      if (line.over && over.x === line.over.x && over.z === line.over.z) return;
      line.over = over;
      return this.draw();
    }
    const { map } = editor;
    if (mode === "ramp") {
      const at = this.at(spot);
      const ramp = rampNear(map, at.x, at.z, this.ramp);
      this.label = null;
      editor.showBrush(ramp ? null : { ...at, radius: this.ramp.width / 2 });
      return this.outlineRamp(ramp, WATER);
    }
    const place = this.placeOn(spot, map, null);
    const land = landing(map, place.x, place.z, this.path.width);
    const { width } = this.path;
    const size = mode === "platform" && land.on?.list === "raised" ? width + 4 : mode === "platform" ? 5 : width;
    editor.showBrush({ ...place, radius: size / 2, shape: "square" }, { tone: "add" });
    editor.view.marks.draw("blocks", null);
    this.label = land.on ? { at: [place.x, land.y + 0.2, place.z], text: mode === "platform" ? "A platform here" : "It branches off here", strong: true, lift: 10 } : null;
  }

  leave() {
    const { line } = this;
    this.handles.leave();
    if (this.drawing) return this.pencil.leave();
    if (this.mode === "edge") return this.edges.stroke ? undefined : this.edges.hide();
    if (this.stroke) return;
    if (line) {
      line.over = null;
      return this.draw();
    }
    this.hide();
  }

  hide() {
    this.label = null;
    this.joined = null;
    this.editor.showBrush(null);
    this.editor.view.marks.draw("blocks", null);
    this.edges.hide();
  }

  outlineRamp(ramp, tone) {
    const { marks } = this.editor.view;
    if (!ramp) return marks.draw("blocks", null);
    const { from: [ax, az], to: [bx, bz] } = ramp;
    const long = Math.hypot(bx - ax, bz - az) || 1;
    const [ux, uz] = [((bz - az) / long) * (this.ramp.width / 2), (-(bx - ax) / long) * (this.ramp.width / 2)];
    marks.draw("blocks", { lines: marks.over([[ax + ux, az + uz], [bx + ux, bz + uz], [bx - ux, bz - uz], [ax - ux, az - uz]], tone, { closed: true }), width: 2.5, behind: 0.7 });
  }

  // ---------------------------------------------------------------- the mouse

  down(spot) {
    const { editor, mode } = this;
    if (!editor.canBuild()) return;
    if (mode === "edge") return spot.alt ? this.edges.take(spot) : this.edges.down(spot);
    if (!this.unfinished && this.handles.down(spot)) return;
    if (this.drawing) return this.pencil.down(spot);
    if (mode === "path") {
      const now = performance.now();
      const twice = this.line && now - this.clicked.time < TWICE && Math.hypot(spot.x - this.clicked.x, spot.y - this.clicked.y) < 8;
      this.clicked = { time: now, x: spot.x, y: spot.y };
      this.stroke = { kind: "click", from: [spot.x, spot.y], first: !this.line, twice, pad: spot.shift };
      if (!this.line) this.begin(spot);
      return;
    }
    editor.select([]);
    const there = without(editor.map);
    const { x, z } = this.at(spot);
    this.stroke = { kind: mode, there, from: [spot.x, spot.y], start: [x, z], here: groundHeight(there, x, z), moved: false, last: "" };
  }

  drag(spot) {
    const { stroke, editor } = this;
    if (this.mode === "edge") return this.edges.drag(spot);
    if (this.handles.drag(spot)) return;
    if (this.drawing) return this.pencil.drag(spot);
    if (!stroke) return;
    stroke.moved ||= Math.hypot(spot.x - stroke.from[0], spot.y - stroke.from[1]) > STILL;
    if (stroke.kind === "click") return stroke.moved || !stroke.first ? this.show(spot) : undefined;
    if (!stroke.moved) return;
    editor.showBrush(null);
    if (stroke.kind === "ramp") this.drawRamp(spot);
    else this.drawPlatform(spot);
  }

  up(spot) {
    const { stroke, editor, line } = this;
    if (this.mode === "edge") return this.edges.up();
    const grip = this.handles.stroke;
    if (this.handles.up(spot)) {
      // A click on the small grips means the path there: another one branches off.
      if (grip.handle.kind === "more" && !grip.edit && this.mode === "path") this.begin(spot);
      return;
    }
    if (this.drawing) return this.pencil.up(spot);
    this.stroke = null;
    if (!stroke) return;
    if (stroke.kind === "ramp") return this.endRamp(stroke, spot);
    if (stroke.kind === "platform") return this.endPlatform(stroke, spot);
    if (!line) return;
    const last = line.places.at(-1);
    if (stroke.first) {
      // Pressed, led to another place and let go: that is a whole path.
      if (!stroke.moved) return;
      const to = this.placeOn(spot, line.there, last);
      if (Math.hypot(to.x - last.x, to.z - last.z) < 2) return;
      line.places.push(to);
      return this.finish();
    }
    const to = this.placeOn(spot, line.there, last);
    if (stroke.twice || (to.x === last.x && to.z === last.z)) return line.places.length > 1 ? this.finish() : undefined;
    line.places.push({ ...to, ...(stroke.pad ? { pad: this.padSize } : {}) });
    line.over = null;
    this.draw();
    this.tell();
    // On another path there's nowhere to go on to.
    if (line.plan.joins.end && landing(line.there, to.x, to.z, this.path.width).on) this.finish();
  }

  get padSize() {
    return [this.path.width + 4, this.path.width + 4];
  }

  // ---------------------------------------------------------------- drawing a path

  begin(spot) {
    const { editor } = this;
    editor.select([]);
    const there = without(editor.map);
    const first = this.placeOn(spot, there, null);
    this.line = { there, places: [{ ...first, ...(spot.shift ? { pad: this.padSize } : {}) }], over: null, id: null, sign: "", trial: new Trial(editor, "build a raised path") };
    editor.showBrush(null);
    this.draw();
    this.tell();
  }

  /** Builds the path as it is now, up to the pointer. */
  draw() {
    const { line, editor, path } = this;
    if (!line) return;
    // Something else was changed or saved meanwhile, which finished this.
    if (!line.trial.open) return void (this.line = null);
    const { map } = editor;
    const last = line.places.at(-1);
    const places = line.over && (line.over.x !== last.x || line.over.z !== last.z) ? [...line.places, line.over] : line.places;
    const plan = planPath(line.there, places, path);
    line.plan = plan;
    const { width, edge, paving, rail, climb } = path;
    const fields = { points: plan.points, start: plan.start, end: plan.end, width, edge, paving, rail, climb };
    const sign = JSON.stringify(fields);
    if (sign !== line.sign) {
      line.sign = sign;
      let dirty;
      if (!line.id) {
        const made = addRaised(map, fields);
        line.id = made.raised.id;
        dirty = made.dirty;
      } else dirty = updateRaised(map, line.id, fields);
      line.trial.apply(dirty, line.trial.lead(raisedWay(map, map.raised.find((r) => r.id === line.id))));
      editor.say(line.trial.words(), { brief: true });
    }
    this.sayPath(plan);
    const { marks } = editor.view;
    marks.draw("blocks", { lines: line.places.flatMap(({ x, z }) => marks.ring(x, z, 0.28, [1, 0.95, 0.7, 1], { lift: 0.08 })), width: 3, behind: 0.7 });
  }

  /** Trees that the finished platform or ramp will take away aren't shown standing on it meanwhile. */
  hideInTheWay(id) {
    const { map, kit, options, view } = this.editor;
    view.things.leaveOut(options.clear && id ? goingFrom(map, kit, groundOf(id)).map((p) => p.id) : []);
  }

  sayPath({ points, joins }) {
    const { line, editor } = this;
    const { map } = editor;
    const raised = map.raised.find((r) => r.id === line.id);
    const info = raisedInfo(map, line.id);
    // Where it joins something it's as high as that, whatever the panel is set to.
    const over = (p) => p.y - groundHeight(line.there, p.x, p.z);
    const joined = !joins.start && !joins.end ? null : joins.start && joins.end ? "both" : Math.round(over(joins.start ? points.at(-1) : points[0]) * 100) / 100;
    if (joined !== this.joined) {
      this.joined = joined;
      for (const listener of this.listeners) listener();
    }
    const end = points.at(-1);
    const steepest = Math.max(0, ...(info?.climbs ?? []).map((c) => c.steep), info?.start?.steep ?? 0, info?.end?.steep ?? 0);
    const bad = steepest > map.max_slope;
    const words = [`${inShort(end.y - (joins.end ? 0 : groundHeight(line.there, end.x, end.z)))} high`, `${Math.round(lengthOf(raised))} long`];
    if (joins.end) words[0] = `joins at height ${inShort(end.y)}`;
    if (bad) words.push("no room to climb: go further");
    this.label = points.length > 1 ? { at: [end.x, end.y + 0.4, end.z], text: words.join(", "), strong: true, lift: 14 } : null;
  }

  /** The path is as it should be. @returns {boolean} whether there was one */
  finish() {
    const { line, editor } = this;
    if (!line) return false;
    this.stroke = null;
    if (!line.trial.open) {
      this.line = null;
      return false;
    }
    if (line.places.length === 1 && line.over) line.places.push(line.over);
    if (line.places.length === 1 && !line.places[0].pad) return this.giveUp();
    line.over = null;
    this.draw();
    const { id, trial } = line;
    if (!editor.options.clear) this.clearWay(id, "on the path");
    if (trial.words()) editor.say(trial.words({ done: true }), { time: 8000 });
    else editor.say("Drag its points to lead it elsewhere. Its stone, rail and ends can be changed at any time.", { time: 8000 });
    this.line = null;
    trial.edit.done();
    this.hide();
    editor.select([`raised ${id}`]);
    this.tell();
    this.sayWrong(`raised ${id}`);
    return true;
  }

  /** What is wrong with a path or ramp is said right when it's made, not only counted at the Problems tab. @returns {boolean} whether something is */
  sayWrong(key) {
    const wrong = this.editor.checkNow().find((p) => p.thing === key);
    if (wrong) this.editor.say(wrong.message, { time: 9000 });
    return Boolean(wrong);
  }

  clearWay(id, where) {
    const { editor } = this;
    editor.view.things.leaveOut([]);
    return makeWay(editor, groundOf(id), where, { always: true })();
  }

  giveUp() {
    const { line, editor } = this;
    if (!line) return false;
    this.line = null;
    this.stroke = null;
    line.trial.edit.cancel();
    this.hide();
    this.tell();
    return true;
  }

  // ---------------------------------------------------------------- platforms

  drawPlatform(spot) {
    const { stroke, editor, path } = this;
    const a = area(editor.map);
    const at = editor.view.stage.planeUnder(spot.x, spot.y, stroke.here);
    if (!at) return;
    const cell = ([x, z]) => [clamp(Math.floor(x), a.x0, a.x1 - 1), clamp(Math.floor(z), a.z0, a.z1 - 1)];
    const [[ax, az], [bx, bz]] = [cell(stroke.start), cell([at.x, at.z])];
    const box = { x0: Math.min(ax, bx), z0: Math.min(az, bz), x1: Math.max(ax, bx) + 1, z1: Math.max(az, bz) + 1 };
    if (box.x1 - box.x0 < 2 || box.z1 - box.z0 < 3) return;
    this.buildPlatform(box, path);
  }

  buildPlatform(box, { height, edge, paving, rail, climb }) {
    const { stroke, editor } = this;
    const { map, doc } = editor;
    const fields = { ...platformFields(box, Math.round((stroke.here + height) * 100) / 100), edge, paving, rail, climb };
    const sign = JSON.stringify(fields);
    if (sign === stroke.last) return;
    stroke.last = sign;
    stroke.edit ??= doc.begin("build a platform");
    if (!stroke.id) {
      const { raised, dirty } = addRaised(map, fields);
      stroke.id = raised.id;
      stroke.edit.apply(dirty);
    } else stroke.edit.apply(updateRaised(map, stroke.id, fields));
    this.hideInTheWay(stroke.id);
    this.label = { at: [(box.x0 + box.x1) / 2, fields.points[0].y + 0.3, (box.z0 + box.z1) / 2], text: `${box.x1 - box.x0} x ${box.z1 - box.z0} cells, ${inShort(height)} high`, strong: true };
  }

  endPlatform(stroke, spot) {
    const { editor } = this;
    if (!stroke.edit) {
      const { x, z } = this.at(spot);
      const land = landing(stroke.there, x, z);
      if (land.on?.list === "raised") {
        editor.select([`raised ${land.on.id}`]);
        this.handles.platformAt({ x, z });
        return;
      }
      if (stroke.moved) return editor.say("Drag further: a platform is at least 2 x 3 cells.");
      this.stroke = stroke;
      const [cx, cz] = [Math.floor(x), Math.floor(z)];
      this.buildPlatform({ x0: cx - 2, z0: cz - 2, x1: cx + 3, z1: cz + 3 }, this.path);
      this.stroke = null;
    }
    if (this.close(stroke, `raised ${stroke.id}`, "on the platform")) editor.say("Raised paths and ramps that lead to it join it by themselves.", { time: 7000 });
  }

  /** @returns {boolean} whether nothing is wrong with it */
  close({ edit, id }, key, where) {
    const gone = this.clearWay(id, where);
    if (gone) edit.apply(gone);
    edit.done();
    this.hide();
    this.editor.select([key]);
    return !this.sayWrong(key);
  }

  // ---------------------------------------------------------------- ramps

  drawRamp(spot) {
    const { stroke, editor } = this;
    const at = this.at(spot, stroke.there);
    this.buildRamp(placeRamp(stroke.there, stroke.start, [at.x, at.z], { kind: this.ramp.kind, free: spot.alt, most: editor.map.max_slope }));
  }

  buildRamp({ from, to, low, high, rise, eased }) {
    const { stroke, editor } = this;
    const { map, doc } = editor;
    stroke.rise = rise;
    stroke.eased = eased;
    if (Math.hypot(to[0] - from[0], to[1] - from[1]) < 1) return;
    const { kind, width, ground, edge, paving, rail, climb } = this.ramp;
    const fields = { from, to, low, high, kind, width, ground: kind === "stone" ? null : ground, edge, paving, rail, climb };
    const sign = JSON.stringify(fields);
    if (sign === stroke.last) return;
    stroke.last = sign;
    stroke.edit ??= doc.begin("build a ramp");
    if (!stroke.id) {
      const { ramp, dirty } = addRamp(map, fields);
      stroke.id = ramp.id;
      stroke.edit.apply(dirty);
    } else stroke.edit.apply(updateRamp(map, stroke.id, fields));
    this.hideInTheWay(stroke.id);
    const info = rampInfo(map, stroke.id);
    const words = steepWords(info?.steep ?? 0, map.max_slope);
    const flat = Math.abs(rise) < 0.15;
    this.outlineRamp({ from, to }, flat || words.walks ? WATER : BAD);
    const [x, z] = [(from[0] + to[0]) / 2, (from[1] + to[1]) / 2];
    this.label = { at: [x, groundHeight(map, x, z) + 0.5, z], text: flat ? "level: drag on to the top of a cliff" : `${inShort(rise)} up, ${Math.round(info?.long ?? 0)} long: ${words.word}`, strong: true, lift: 14 };
    editor.say(flat ? "The ground is level from here to there. Drag from the foot of a cliff to its top." : words.says, { brief: true });
  }

  endRamp(stroke, spot) {
    const { editor } = this;
    const { map } = editor;
    if (!stroke.moved) {
      const { x, z } = this.at(spot);
      const found = rampNear(stroke.there, x, z, this.ramp);
      if (!found) return editor.say("There is no cliff here. Drag from the foot of one to its top, or make one with Ground, Layout.", { time: 6000 });
      this.stroke = stroke;
      this.buildRamp(found);
      this.stroke = null;
    }
    if (!stroke.edit) return editor.say("That's too short for a ramp. Drag from the foot of a cliff to its top.", { time: 6000 });
    if (Math.abs(stroke.rise) < 0.15) {
      stroke.edit.cancel();
      editor.view.things.leaveOut([]);
      this.hide();
      return editor.say("That would be a ramp on level ground. Drag from the foot of a cliff to its top.", { time: 6000 });
    }
    const info = rampInfo(map, stroke.id);
    const words = steepWords(info?.steep ?? 0, map.max_slope);
    const good = this.close(stroke, `ramps ${stroke.id}`, "on the ramp");
    if (!good && words.walks) return;
    if (stroke.eased) editor.say("It needs more room than that, so it begins further out. Drag its ends to change it.", { time: 7000 });
    else editor.say(`${words.says} ${words.walks ? "Drag its ends to change it." : "Drag its foot further away."}`, { time: 7000 });
  }

  // ---------------------------------------------------------------- keys

  /** The path that's drawn goes a step higher or lower. @returns {boolean} whether there was one */
  lift(amount) {
    if (!this.line) return false;
    this.setPath({ height: Math.round(clamp(this.path.height + amount, 0.25, 20) * 100) / 100 });
    return true;
  }

  enter() {
    return this.drawing ? this.pencil.enter() : this.finish();
  }
  back() {
    const { line } = this;
    if (this.drawing) return this.pencil.waiting ? this.pencil.back() : this.handles.back() || this.pencil.back();
    if (!line) return this.handles.back();
    if (line.places.length === 1) return this.giveUp();
    line.places.pop();
    this.draw();
    this.tell();
    return true;
  }
  escape() {
    if (this.pencil.escape() || this.giveUp()) return true;
    if (!this.editor.selection.size) return false;
    this.editor.select([]);
    return true;
  }
  cancel() {
    this.handles.cancel();
    this.pencil.cancel();
    this.edges.cancel();
    this.giveUp();
    if (this.stroke?.edit) {
      this.stroke.edit.cancel();
      this.editor.view.things.leaveOut([]);
    }
    this.stroke = null;
    this.hide();
  }
  /** Another tool is taken: what was drawn stays. */
  stop() {
    if ((this.line?.places.length ?? 0) > 1) this.finish();
    this.pencil.stop();
    this.cancel();
    this.editor.view.host.dataset.cursor = "";
  }

  /** The wheel, while the button is down. @returns {boolean} whether it was for what's being drawn */
  wheel(steps) {
    return this.drawing && this.pencil.wheel(steps);
  }
  resize(way) {
    if (this.drawing) return this.pencil.resize(way);
    if (this.mode === "edge") return this.edges.resize(way);
    const next = (v) => clamp(v + way, 1, WIDEST);
    if (this.mode === "ramp") this.setRamp({ width: next(this.ramp.width) });
    else this.setPath({ width: next(this.path.width) });
    return true;
  }
}
