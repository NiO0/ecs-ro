/**
 * The hand that draws paths, fences, hedges and walls: freely with a drag, or from corner to corner with clicks. What it draws is on the map at once, with
 * everything that comes of it (gates, gaps, trees that make way), as one change that isn't finished yet.
 *
 * It's the Paths tool's for its first five things, and the grips' (`grips.js`) when somebody pulls the end of a line, whatever tool is in hand.
 */

import { DRAWN, ROAD, addDrawn, addRoad, area, clamp, groundHeight, joinDrawn, joinRoads, mergeDirty, nearestDrawn, simplify, updateDrawn, updateRoad } from "/lib/map/index.js";
import { courseFor } from "/lib/map/drawncourse.js";
import { remember } from "/shared/ui.js";
import { PLACES, goingFrom, makeWay } from "../clearing.js";
import { drawnWay } from "../crossings.js";
import { find, isDrawn, partsOfKey } from "../items.js";
import { Pull, Rubber, Trail, goingOn, halfOf, straightOn } from "../strokes.js";
import { takesAway } from "../takeaway.js";
import { Trial } from "../trial.js";
import { tellWayOut } from "../wayout.js";

/** What can be drawn, and what each can look like. */
export const FAMILIES = {
  road: { list: "roads", name: "path" },
  fence: { list: "drawn", name: "fence", kinds: ["fence", "palisade"] },
  hedge: { list: "drawn", name: "hedge", kinds: ["hedge", "hedge_roses", "hedge_violet"] },
  wall: { list: "drawn", name: "wall", kinds: ["low_wall"] },
  castle: { list: "drawn", name: "wall", kinds: ["castle_wall", "castle_wall_low"] },
};
export const isDrawing = (mode) => mode in FAMILIES;
export const familyOfKind = (kind) => Object.keys(FAMILIES).find((id) => FAMILIES[id].kinds?.includes(kind));
/** "fence", for a drawn thing. */
export const wordFor = (list, thing) => (list === "roads" ? "path" : FAMILIES[familyOfKind(thing.kind)].name);
export const HEIGHT = { min: 0.6, max: 2 };

/** So far the mouse goes in a click, and not in a drag. */
const STILL = 12;
/** Clicks this close together are one. */
const TWICE = 350;
/** So near an end is taken for that end. */
const CATCH = 1;
/** So near another line's side it ends right at it. */
const TOUCH = 0.6;
/** Shorter than this it was no line. */
const LEAST = 0.8;
const far = ([ax, az], [bx, bz]) => Math.hypot(bx - ax, bz - az);
const tenth = (v) => Math.round(v * 10) / 10;

export class Pencil {
  constructor(editor) {
    this.editor = editor;
    /** One of {@link FAMILIES}. */
    this.family = "road";
    this.settings = { width: ROAD.width, ground: ROAD.ground, heights: {}, ...remember.get("map.draw", {}) };
    this.settings.kinds = { fence: "fence", hedge: "hedge", wall: "low_wall", castle: "castle_wall", ...this.settings.kinds };
    /** What's being drawn, see {@link begin}. */
    this.line = null;
    /** Whether a drag takes away what's drawn. */
    this.away = false;
    /** What's being rubbed out. */
    this.rubbing = null;
    this.pressed = null;
    this.label = null;
    this.clicked = { time: 0, x: 0, y: 0 };
    this.listeners = new Set();
    editor.view.labels.from("pencil", () => (this.label ? [this.label] : []));
  }

  get list() {
    return FAMILIES[this.family].list;
  }
  get kind() {
    return this.settings.kinds[this.family];
  }
  /** How the next one looks. */
  get fields() {
    const { width, ground, heights } = this.settings;
    return this.list === "roads" ? { width, ground } : { kind: this.kind, height: heights[this.kind] ?? 1 };
  }
  /** Whether it goes on from corner to corner, with no button held. */
  get waiting() {
    return Boolean(this.line && !this.line.trail && !this.line.held);
  }

  get hint() {
    if (this.line) return "Click on for corners. Enter or a double click ends it, Backspace takes a corner back, Esc lets it be.";
    if (this.away) return "Drag along a path, fence, hedge or wall: that part goes. Del takes away the whole one under the pointer.";
    const name = FAMILIES[this.family].name;
    return `Drag to draw a ${name}, or click from corner to corner. Shift keeps it straight; the wheel makes it ${this.list === "roads" ? "wider" : "higher"} while you draw. To remove a part, choose Take away, or hold Alt.`;
  }

  tell() {
    for (const listener of this.listeners) listener();
    this.editor.showHint();
  }
  /** Settings of the next one, and of the one being drawn. @param {{kind?: string, height?: number, width?: number, ground?: string, away?: boolean}} fields */
  set({ kind, height, away, ...rest }) {
    const { settings, editor } = this;
    // What was said about the last one isn't about this one.
    if (kind || away !== undefined) editor.say(null);
    if (away !== undefined && away !== this.away) {
      this.finish({ leaving: true });
      this.away = away;
      editor.grips.leave();
      editor.openings.hide();
      editor.openings.leave();
      if (away) editor.select([]);
      if (editor.spot && editor.tool === editor.tools.paths) this.move(editor.spot);
    }
    Object.assign(settings, rest);
    if (kind) settings.kinds[this.family] = kind;
    if (height) settings.heights[this.kind] = height;
    remember.set("map.draw", settings);
    if (this.line && !this.line.pull) {
      this.line.fields = this.fields;
      this.draw();
    }
    this.tell();
  }

  // ---------------------------------------------------------------- where the hand is

  /** The place under the pointer, on the ground or `up` over it. @returns {[number, number]} */
  at(spot, up = 0) {
    const { map, view } = this.editor;
    const { x, z } = view.stage.groundUnder(spot.x, spot.y, (a, b) => groundHeight(map, a, b) + up) ?? spot.earth;
    const a = area(map);
    return [clamp(x, a.x0 + 0.5, a.x1 - 0.5), clamp(z, a.z0 + 0.5, a.z1 - 0.5)];
  }

  /** Where a line begins that's drawn from here: on the wall that someone points at, and not on the ground behind it. @returns {[number, number]} */
  from(spot) {
    const { hit } = spot;
    const line = hit?.thing?.kind === "drawn" && this.list === "drawn" && this.editor.map.drawn.find((d) => d.id === hit.thing.id);
    return line ? this.on(spot, "drawn", line).at : this.at(spot);
  }

  /** The place on a line that someone points at, on whatever height of it. @returns {{at: [number, number], s: number, distance: number}} */
  on(spot, list, thing) {
    const course = courseFor(thing);
    // On a bridge it's the place on the bridge, and not that on the water's bed behind it.
    if (list === "roads" && spot.built) return (({ x, z, s, distance }) => ({ at: [x, z], s, distance }))(course.near(spot.ground.x, spot.ground.z));
    const tall = list === "roads" ? 0 : DRAWN[thing.kind].tall * thing.height;
    let best = null;
    for (const up of tall ? [0, 0.25, 0.5, 0.75, 1].map((v) => v * tall) : [0]) {
      const near = course.near(...this.at(spot, up));
      if (!best || near.distance < best.distance) best = { at: [near.x, near.z], s: near.s, distance: near.distance };
    }
    return best;
  }

  /** The line that the pointer goes right through, as between the rails of a fence: that's meant too, and not the ground behind it. @returns {string | null} its id */
  through(spot) {
    const [x, z] = [spot.ground.x, spot.ground.z];
    for (const line of this.editor.map.drawn ?? []) {
      const { x0, z0, x1, z1 } = courseFor(line).box;
      const far = DRAWN[line.kind].tall * line.height * 2 + 1;
      if (x < x0 - far || x > x1 + far || z < z0 - far || z > z1 + far) continue;
      if (this.on(spot, "drawn", line).distance < DRAWN[line.kind].thick / 2 + 0.12) return line.id;
    }
    return null;
  }

  /** The drawn thing that would be rubbed out here. @returns {{key: string, at: [number, number]} | null} */
  underRubber(spot) {
    const { map } = this.editor;
    const key = isDrawn(spot.thing ?? " ") ? spot.thing : ((near) => near && `${near.list} ${near.id}`)(nearestDrawn(map, ...this.at(spot), 0.7));
    if (!key) return null;
    return { key, at: this.on(spot, partsOfKey(key).kind, find(map, key)).at };
  }

  // ---------------------------------------------------------------- while nothing is pressed

  move(spot) {
    const { editor } = this;
    const { grips, openings, view } = editor;
    if (this.line) return this.draw(spot);
    view.host.dataset.cursor = "";
    if (takesAway(this, spot.alt)) {
      grips.leave();
      openings.leave();
      const under = this.underRubber(spot);
      editor.setHover(under?.key ?? null);
      return editor.showBrush(under ? { x: under.at[0], z: under.at[1], radius: Math.max(0.7, halfOf(partsOfKey(under.key).kind, find(editor.map, under.key))) } : { x: spot.earth.x, z: spot.earth.z, radius: 0.7 }, { tone: "erase" });
    }
    if (grips.move(spot) || openings.move(spot)) return editor.showBrush(null);
    editor.setHover(grips.near);
    const [x, z] = this.at(spot);
    editor.showBrush(grips.near && !grips.onRoad(spot) ? null : { x, z, radius: Math.max(0.2, this.list === "roads" ? this.settings.width / 2 : DRAWN[this.kind].thick / 2) });
  }
  leave() {
    const { editor } = this;
    if (this.waiting) this.draw(null);
    if (this.line || this.rubbing) return;
    editor.grips.leave();
    editor.openings.leave();
    editor.setHover(null);
    editor.showBrush(null);
  }

  // ---------------------------------------------------------------- the mouse

  down(spot) {
    const { editor, clicked } = this;
    const now = performance.now();
    const twice = this.waiting && now - clicked.time < TWICE && Math.hypot(spot.x - clicked.x, spot.y - clicked.y) < 8;
    this.clicked = { time: now, x: spot.x, y: spot.y };
    editor.openings.hide();
    if (this.line) {
      this.pressed = { spot, twice };
      return this.draw(spot);
    }
    if (takesAway(this, spot.alt)) return this.rub(spot);
    if (editor.grips.down(spot)) return;
    this.pressed = { spot, place: this.from(spot), opening: editor.openings.at(spot) };
  }

  drag(spot) {
    const { pressed, editor } = this;
    if (this.rubbing) return this.rubTo(spot);
    if (editor.grips.drag(spot) || !pressed) return;
    pressed.moved ||= Math.hypot(spot.x - pressed.spot.x, spot.y - pressed.spot.y) > STILL;
    if (!pressed.moved) return this.line && this.draw(spot);
    if (!this.line) this.begin(pressed.place);
    else if (!this.line.trail && !this.line.held) {
      // From the corner that was just set it goes on freely.
      this.corner(pressed.spot);
      if (this.line) this.line.trail = new Trail(this.line.before.at(-1));
    }
    this.follow(spot);
  }

  up(spot) {
    const { pressed, editor } = this;
    this.pressed = null;
    if (this.rubbing) return this.endRub(spot);
    if (editor.grips.up(spot) || !pressed) return;
    const { line } = this;
    if (pressed.moved) {
      if (!line) return;
      this.follow(spot);
      if (line.free || line.ends) return this.finish();
      line.steps.push(line.before);
      line.before = line.now;
      line.trail = null;
      return this.tell();
    }
    if (line) {
      const last = line.before.at(-1);
      if (pressed.twice || far(this.aim(this.at(spot), spot).at, last) < 0.25) return line.before.length > 1 ? this.finish() : undefined;
      this.corner(spot);
      return this.line?.ends ? this.finish() : undefined;
    }
    if (pressed.opening) return editor.openings.show(pressed.opening);
    const key = pressed.spot.thing;
    if (key && isDrawn(key)) return editor.select([key], { toggle: spot.shift || spot.ctrl });
    this.begin(this.first(pressed.place, spot), { corners: true });
    this.draw(spot);
    this.tell();
  }

  // ---------------------------------------------------------------- drawing

  /** The ends of lines that this one could go on with or meet. */
  endsNear(place, { list, fields, but }) {
    const like = (t) => (list === "roads" ? t.ground === fields.ground : t.kind === fields.kind);
    let best = null;
    for (const thing of this.line?.trial[list] ?? this.editor.map[list]) {
      if (thing.id === but || !like(thing) || courseFor(thing).closed) continue;
      for (const [end, p] of [["start", thing.points[0]], ["end", thing.points.at(-1)]]) {
        const off = far(p, place);
        if (off < CATCH && (!best || off < best.off)) best = { off, thing, end, at: p };
      }
    }
    return best;
  }
  /** Right at the side of another line, if it's that near. */
  touching(place, but) {
    let best = null;
    for (const thing of this.line?.trial.drawn ?? this.editor.map.drawn) {
      if (thing.id === but) continue;
      const { distance, x, z } = courseFor(thing).near(...place);
      if (distance < halfOf("drawn", thing) + TOUCH && (!best || distance < best.distance)) best = { distance, at: [x, z] };
    }
    return best?.at ?? null;
  }
  /** Where a line begins. */
  first(place, { shift } = {}) {
    if (shift) return simplify([place], { straight: true, crossings: this.crossings(this.list, this.fields) })[0];
    return (this.list === "drawn" && this.touching(place)) || place;
  }
  crossings(list, { kind }) {
    return list === "drawn" && DRAWN[kind].even;
  }

  /**
   * @param {[number, number]} place
   * @param {{corners?: boolean, pull?: Pull, up?: number, off?: [number, number]}} [o] `corners`: from click to click; `pull`: goes on with a line that is there;
   *   `up`: the hand holds it so far over the ground; `off`: and this far beside its end
   */
  begin(place, { corners = false, pull = null, up = 0, off = [0, 0] } = {}) {
    const { editor } = this;
    const { map, kit } = editor;
    let { list, fields } = this;
    if (!pull) {
      const end = this.endsNear(place, { list, fields });
      if (end) {
        pull = new Pull(list, end.thing, end.end);
        if (!corners) off = [end.at[0] - place[0], end.at[1] - place[1]];
      } else {
        if (!corners) place = this.first(place);
        editor.select([]);
      }
    }
    let stays;
    if (pull) {
      ({ list } = pull);
      const { thing } = pull;
      fields = list === "roads" ? { width: thing.width, ground: thing.ground } : { kind: thing.kind, height: thing.height };
      // What stood on it already was put there.
      stays = new Set(goingFrom(map, kit, PLACES.shape(drawnWay(list, thing).clear)).map((p) => p.id));
    }
    const name = list === "roads" ? "path" : FAMILIES[familyOfKind(fields.kind)].name;
    this.line = {
      list, fields, pull, up, off, stays,
      /** What's settled, as points; the end that's drawn is the last. `null`: the hand still holds the old line's end. */
      before: corners ? (pull ? pull.rest : [place]) : pull ? null : [],
      heading: pull && corners ? pull.heading : null,
      trail: corners || pull ? null : new Trail(place),
      /** Drawn in one go: it's finished when the button is let go. */
      free: !corners,
      /** The hand holds the old line's end. */
      held: Boolean(pull) && !corners,
      root: pull ? pull.root : place,
      steps: [], now: [], sign: "", long: 0, key: null, ends: false,
      trial: new Trial(editor, pull ? `change the ${name}` : `draw a ${name}`),
    };
    editor.showBrush(null);
    editor.setHover(null);
    editor.grips.leave();
    editor.say(null);
  }

  /** The hand has moved with the button down. */
  follow(spot) {
    const { line } = this;
    if (!line) return;
    const place = this.placeOf(spot);
    if (line.held) line.pull.to(place);
    else line.trail?.to(place);
    this.draw(spot);
  }
  placeOf(spot) {
    const { up, off } = this.line;
    const [x, z] = this.at(spot, up);
    return [x + off[0], z + off[1]];
  }

  /** Where the end goes: to its beginning or to another line's end or side if that's near, else where the hand is. */
  aim(place, { shift } = {}) {
    const { line } = this;
    const but = line.pull?.thing.id;
    if (line.long > 5 && far(place, line.root) < CATCH) return { at: line.root, closes: true };
    const other = this.endsNear(place, { ...line, but });
    if (other) return { at: other.at, joins: other.thing.id };
    if (shift || line.list === "roads") return { at: place };
    const at = this.touching(place, but);
    // Not at the very place where it began itself.
    return { at: at && far(at, line.root) > 1 ? at : place };
  }

  /** The points up to where the hand is. @returns {{points: [number, number][], closes?: boolean, joins?: string}} */
  compose(spot) {
    const { line } = this;
    const { list, fields, pull, trail, before, held } = line;
    if (!spot) return { points: before ?? pull.points(null) };
    const o = { straight: spot.shift, crossings: this.crossings(list, fields) };
    if (held) {
      const aimed = this.aim(pull.hand ?? pull.tip, spot);
      const snapped = aimed.closes || aimed.joins || aimed.at !== pull.hand;
      return { ...aimed, points: pull.points(pull.along && !snapped ? null : aimed.at, o) };
    }
    const place = this.placeOf(spot);
    const aimed = this.aim(place, spot);
    if (trail) {
      const all = trail.upTo(aimed.at);
      const more = o.straight ? (before.length ? straightOn(all, before.at(-1), o.crossings) : simplify(all, o)) : simplify(all);
      return { ...aimed, points: goingOn(before, more, list === "drawn", headingOf(before) ?? line.heading) };
    }
    const from = before.at(-1);
    let { at } = aimed;
    if (at === place) at = o.straight ? straightOn([from, place], from, o.crossings).at(-1) : inLine(from, place);
    if (far(from, at) < 0.05) return { points: before };
    // A clicked bend is a corner for fences and walls, and a curve for paths.
    const corner = list === "drawn" && before.length > 1 && (line.steps.length > 0 || turns(line.heading, from, at));
    return { ...aimed, points: [...before, ...(corner ? [[...from]] : []), at] };
  }

  /** Sets a corner where the pointer is. */
  corner(spot) {
    this.draw(spot);
    const { line } = this;
    if (!line) return;
    line.steps.push(line.before);
    line.before = line.now;
    this.tell();
  }

  /** Puts it on the map as it is now. @param {import("../pointer.js").Spot | null} [spot] null: only what's settled */
  draw(spot = this.line?.spot) {
    const { line, editor } = this;
    if (!line) return;
    // Something else has changed or saved the map, which finished this.
    if (!line.trial.open) return this.drop();
    line.spot = spot;
    const { list, pull, trial, fields } = line;
    const made = this.compose(spot);
    line.now = made.points;
    line.ends = Boolean(made.closes || made.joins);
    // The beginning is there already, and is the end too.
    let points = made.closes ? made.points.slice(0, -1) : made.points;
    if (pull) points = pull.ordered(points);
    const next = { ...fields, points, closed: Boolean(made.closes) };
    const sign = JSON.stringify([next, made.joins]);
    if (sign !== line.sign) {
      line.sign = sign;
      let id = pull?.thing.id;
      const dirt = trial.redraw((map) => {
        const roads = list === "roads";
        let dirty;
        if (pull) dirty = (roads ? updateRoad : updateDrawn)(map, id, next);
        else {
          const added = (roads ? addRoad : addDrawn)(map, next);
          ({ id } = added.road ?? added.drawn);
          ({ dirty } = added);
        }
        if (!made.joins) return dirty;
        // The one that was there first stays what it is.
        const [first, second] = pull ? [id, made.joins] : [made.joins, id];
        const both = (roads ? joinRoads : joinDrawn)(map, first, second);
        id = first;
        return mergeDirty(dirty, both?.dirty);
      });
      line.key = `${list} ${id}`;
      const thing = find(editor.map, line.key);
      line.long = courseFor(thing).long;
      trial.apply(dirt, trial.lead(drawnWay(list, thing), { open: list === "roads", stays: line.stays }));
      editor.say(trial.words(), { brief: true });
    }
    this.mark(made);
  }

  /** What is said and shown beside the line itself. */
  mark({ closes, joins, points }) {
    const { line, editor } = this;
    const { marks } = editor.view;
    const [x, z] = points.at(-1);
    const sized = performance.now() < (line.sized ?? 0) ? this.sizeWords(line) : null;
    const text = sized ?? (closes ? "all the way round" : joins ? "joins it" : null);
    this.label = text && { at: [x, groundHeight(editor.map, x, z) + 0.4 + (line.list === "drawn" ? DRAWN[line.fields.kind].tall * line.fields.height : 0), z], text, strong: true, lift: 16 };
    if (line.free) return;
    marks.draw("blocks", { lines: line.before.flatMap(([a, b]) => marks.ring(a, b, 0.24, [1, 0.95, 0.7, 1], { lift: 0.08 })), width: 2.5, behind: 0.7 });
  }
  sizeWords({ list, fields }) {
    return list === "roads" ? `${fields.width} wide` : `${tenth(DRAWN[fields.kind].tall * fields.height)} high`;
  }

  /** It is as it should be. @returns {boolean} whether there was a line */
  finish({ leaving = false } = {}) {
    const { line, editor } = this;
    if (!line) return false;
    if (!line.trial.open) return this.drop(), true;
    // Only what was clicked, not where the pointer happens to be; after a single click that's meant.
    if (!line.free && !line.ends) {
      if (line.before.length === 1 && line.spot) this.corner(line.spot);
      this.draw(null);
    }
    const { trial, key, list, long, pull } = line;
    if (long < LEAST) {
      this.giveUp();
      editor.say("That was too short. Drag along the way it should go, or click from corner to corner.", { time: 5000 });
      return true;
    }
    this.drop();
    trial.done();
    editor.say(null);
    const wrong = editor.checkNow().find((p) => p.thing === key && !pull);
    const words = trial.words({ done: true });
    if (wrong || words) editor.say(wrong?.message ?? words, { time: 8000 });
    else if (!pull && !leaving) editor.say(`Point at the ${wordFor(list, find(editor.map, key))} to bend it, make it longer or ${list === "roads" ? "wider" : "higher"}.`, { time: 6000 });
    // With clearing off, what stands on it is offered to be cleared.
    if (!editor.options.clear && list === "roads" && !pull) makeWay(editor, PLACES.shape(drawnWay(list, find(editor.map, key)).clear), "on the path", { always: true, offer: true })();
    if (list === "roads") tellWayOut(editor, find(editor.map, key));
    editor.grips.show(key);
    this.tell();
    return true;
  }

  /** Nothing of it stays. @returns {boolean} whether there was something */
  giveUp() {
    const { line } = this;
    if (!line) return false;
    this.drop();
    line.trial.cancel();
    this.tell();
    return true;
  }
  /** The hand is empty again; what's on the map stays. */
  drop() {
    this.line = null;
    this.pressed = null;
    this.label = null;
    this.editor.view.marks.draw("blocks", null);
  }

  // ---------------------------------------------------------------- the end of a line that is there

  /** The grips have been pressed at an end. @param {{key: string, end: "start" | "end", up: number, off: [number, number]}} grip */
  hold({ key, end, up, off }, corners = false) {
    const { kind, id } = partsOfKey(key);
    const pull = new Pull(kind, this.editor.map[kind].find((t) => t.id === id), end);
    this.begin(pull.tip, { pull, up: corners ? 0 : up, off: corners ? [0, 0] : off, corners });
    if (corners) this.tell();
  }

  // ---------------------------------------------------------------- sizes

  /** The wheel, while the button is down. @param {number} steps down is more, as for zooming @returns {boolean} whether it did something */
  wheel(steps) {
    const { grips } = this.editor;
    if (!this.line && !grips.stroke?.trial) return false;
    // A touchpad gives many small steps.
    this.turned = (Math.sign(this.turned ?? 0) === Math.sign(steps) ? this.turned : 0) + steps;
    if (Math.abs(this.turned) < 0.99) return true;
    const way = -Math.sign(this.turned);
    this.turned = 0;
    return this.line ? this.resize(way) : grips.wheel(way);
  }
  resize(way) {
    const { line } = this;
    const { list, fields } = line ?? this;
    const next = sized(list, fields, way);
    if (line) {
      line.fields = { ...fields, ...next };
      line.sized = performance.now() + 1200;
    }
    // A new one's size is that of the next one too.
    if (!line?.pull) this.set(next);
    else this.draw();
    return true;
  }

  // ---------------------------------------------------------------- rubbing out

  rub(spot) {
    const { editor } = this;
    editor.grips.leave();
    editor.select([]);
    this.rubbing = { rubber: null };
    this.rubTo(spot);
  }
  rubTo(spot) {
    const { rubbing, editor } = this;
    if (!rubbing.rubber) {
      // What the hand meets first is what's rubbed out: a fence, and not the path that it stands on.
      const under = this.underRubber(spot);
      if (!under) return editor.showBrush({ x: spot.earth.x, z: spot.earth.z, radius: 0.7 }, { tone: "erase" });
      const { kind } = partsOfKey(under.key);
      const thing = find(editor.map, under.key);
      Object.assign(rubbing, { kind, thing, rubber: new Rubber(editor.map, kind), trial: new Trial(editor, `rub out part of the ${wordFor(kind, thing)}`), sign: "" });
      rubbing.rubber.to(under.at);
    }
    const { rubber, trial, thing, kind } = rubbing;
    if (!trial.open) return void (this.rubbing = null);
    // On the wall one began with, else where the pointer is on the ground.
    const on = this.on(spot, kind, thing);
    const at = on.distance < 1.5 ? on.at : this.at(spot);
    rubber.to(at);
    editor.showBrush({ x: at[0], z: at[1], radius: Math.max(0.7, halfOf(kind, thing)) }, { tone: "erase" });
    const sign = JSON.stringify([...rubber.gone]);
    if (sign === rubbing.sign) return;
    rubbing.sign = sign;
    trial.apply(trial.redraw((map) => mergeDirty(...rubber.apply(map))));
  }
  endRub(spot) {
    this.rubTo(spot);
    const { rubbing, editor } = this;
    this.rubbing = null;
    rubbing?.trial?.done();
    editor.showBrush(null);
    this.move(spot);
  }

  // ---------------------------------------------------------------- keys

  enter() {
    return this.finish();
  }
  /** Delete: the last corner, the dot under the pointer, or the thing under it. */
  back() {
    const { line, editor } = this;
    if (line) {
      if (!line.steps.length) return this.giveUp();
      line.before = line.steps.pop();
      this.draw();
      this.tell();
      return true;
    }
    if ((!this.away && editor.grips.back()) || editor.refuses(editor.spot, "remove")) return true;
    const key = this.away ? editor.spot && this.underRubber(editor.spot)?.key : editor.grips.near;
    if (!key) return false;
    editor.select([key]);
    return editor.remove();
  }
  escape() {
    if (this.editor.openings.hide() || this.giveUp()) return true;
    if (!this.away) return false;
    this.set({ away: false });
    return true;
  }
  cancel() {
    const { rubbing } = this;
    this.rubbing = null;
    if (rubbing?.trial?.open) rubbing.trial.cancel();
    this.editor.grips.cancel();
    this.giveUp();
    this.pressed = null;
  }
  /** Something else is taken in hand: what was drawn stays. */
  stop() {
    this.away = false;
    for (const listener of this.listeners) listener();
    if (this.waiting && this.line.before.length > 1) this.finish({ leaving: true });
    this.cancel();
    this.editor.grips.leave();
    this.editor.openings.hide();
    this.editor.openings.leave();
    this.editor.showBrush(null);
  }
}

/** The next size: how wide a path is, how high a fence. @param {number} way 1 or -1 */
export const sized = (list, { width, height }, way) =>
  list === "roads" ? { width: clamp((way > 0 ? Math.floor(width * 2 + 1.001) : Math.ceil(width * 2 - 1.001)) / 2, ROAD.min, ROAD.max) } : { height: clamp(tenth(height + way * 0.1), HEIGHT.min, HEIGHT.max) };

/** Which way points go at their end. */
function headingOf(points) {
  const last = points.at(-1);
  const other = points.findLast((p) => far(p, last) > 0.2);
  if (!other) return null;
  const long = far(other, last);
  return [(last[0] - other[0]) / long, (last[1] - other[1]) / long];
}
const turns = (heading, from, at) => {
  const long = far(from, at) || 1;
  return Boolean(heading) && ((at[0] - from[0]) * heading[0] + (at[1] - from[1]) * heading[1]) / long < 0.7;
};
/** Nearly along x, z or at 45 degrees is meant to be. */
function inLine([ax, az], [bx, bz]) {
  const long = Math.hypot(bx - ax, bz - az);
  if (long < 2) return [bx, bz];
  const angle = Math.round(Math.atan2(bz - az, bx - ax) / (Math.PI / 4)) * (Math.PI / 4);
  const [ux, uz] = [Math.cos(angle), Math.sin(angle)];
  const along = (bx - ax) * ux + (bz - az) * uz;
  if (Math.abs((bx - ax) * uz - (bz - az) * ux) > 0.3) return [bx, bz];
  return [ax + ux * along, az + uz * along];
}
