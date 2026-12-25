/**
 * The grips on drawn paths, fences, hedges and walls. They show on whatever the pointer is near, nothing has to be chosen first: dots where it bends, small
 * ones between them that make a new bend, arrows at the ends, one pair at the sides of a path for its width, and one over a wall for its height. They
 * work in the Select tool and in the Draw tool.
 */

import { DRAWN, ROAD, clamp, groundHeight, mergeDirty, updateDrawn, updateRoad } from "/lib/map/index.js";
import { courseFor } from "/lib/map/drawncourse.js";
import { menu } from "/shared/ui.js";
import { PLACES, goingFrom } from "../clearing.js";
import { drawnWay } from "../crossings.js";
import { find, isDrawn, kindOf, partsOfKey } from "../items.js";
import { halfOf } from "../strokes.js";
import { Trial } from "../trial.js";
import { HEIGHT, isDrawing, sized, wordFor } from "./pencil.js";

/** So many pixels off a grip its line is still meant. */
const NEAR = 30;
/** Two dots get one between them if they're so far apart. */
const ROOM = 3;
/** The grips for a path's width lie so far off its edge: on a narrow one they'd cover its dots. */
const BESIDE = 0.3;
/** How high over a wall the grip for its height floats, in pixels. */
const FLOATS = 30;
/** A dot that is dropped this near its neighbour is gone. */
const MERGES = 0.6;

const pointsOf = (knots) => knots.flatMap(({ x, z, sharp }) => (sharp ? [[x, z], [x, z]] : [[x, z]]));

export class Grips {
  constructor(editor) {
    this.editor = editor;
    /** The key of the thing the pointer is near. */
    this.near = null;
    /** Which part of it, between two dots: the one that has the grips for its size. */
    this.leg = 0;
    this.over = null;
    this.stroke = null;
    editor.view.labels.from("grips", () => this.labels());
  }

  /** Whether there are grips at all just now. */
  get usable() {
    const { tool, tools, walking, view, pencil, doc } = this.editor;
    if (walking || doc.isLevel || view.rig.mode === "game" || pencil.line || pencil.rubbing) return false;
    return tool === tools.select ? !tool.moving && !tool.box : tool === tools.paths && isDrawing(tool.mode);
  }
  /** What has grips now: what's near, or else what's chosen. */
  get key() {
    if (!this.usable) return null;
    if (this.stroke) return this.stroke.key;
    const { selection, map } = this.editor;
    if (this.near && find(map, this.near)) return this.near;
    const [key] = selection.size === 1 ? selection : [];
    return key && isDrawn(key) ? key : null;
  }

  /** How high over the ground its dots are. */
  tall(key, thing) {
    return kindOf(key) === "roads" ? 0.06 : DRAWN[thing.kind].tall * thing.height;
  }

  list() {
    const { key, editor: { map, view } } = this;
    const thing = key && find(map, key);
    if (!thing) return [];
    const course = courseFor(thing);
    const { knots, stops, closed, long } = course;
    const tall = this.tall(key, thing);
    const road = kindOf(key) === "roads";
    // Those of a path lie on its bridges, not under them.
    const ground = (x, z) => (road ? Math.max(groundHeight(map, x, z), view.heightAt(x, z)) : groundHeight(map, x, z));
    const place = (x, z, up = tall) => [x, ground(x, z) + up, z];
    const out = [];
    const ends = !closed && knots.length > 1;
    knots.forEach((k, index) => {
      const at = place(k.x, k.z);
      const end = ends && (index === 0 ? "start" : index === knots.length - 1 ? "end" : null);
      if (!end) return out.push({ kind: "point", index, at });
      const { dx, dz } = course.at(end === "start" ? 0 : long, end === "start" ? 1 : -1);
      const way = end === "start" ? -1 : 1;
      out.push({ kind: "end", end, index, at, to: place(k.x + dx * way, k.z + dz * way) });
    });
    const legs = closed ? knots.length : knots.length - 1;
    for (let i = 0; i < legs; i++) {
      const [from, to] = [stops[i], i + 1 < stops.length ? stops[i + 1] : long];
      const middle = course.at((from + to) / 2);
      if (to - from >= ROOM) out.push({ kind: "more", index: i + 1, at: place(middle.x, middle.z) });
      if (i !== Math.min(this.leg, legs - 1)) continue;
      if (road) {
        for (const side of [-1, 1]) {
          const [nx, nz] = [-middle.dz * side, middle.dx * side];
          const half = thing.width / 2 + BESIDE;
          out.push({ kind: "side", side, s: (from + to) / 2, at: place(middle.x + nx * half, middle.z + nz * half), to: place(middle.x + nx * (half + 1), middle.z + nz * (half + 1)) });
        }
      } else if (view.rig.mode === "build") out.push({ kind: "top", at: place(middle.x, middle.z), lift: FLOATS });
    }
    return out;
  }

  labels() {
    const { stroke, over } = this;
    const same = (a, b) => a && a.kind === b.kind && a.index === b.index && a.side === b.side;
    const held = stroke?.handle ?? over;
    const list = this.list().map((handle) => ({ at: handle.at, to: handle.to, lift: handle.lift, handle: Object.assign(handle, { grip: true }), strong: same(held, handle) }));
    if (stroke?.says) list.push({ at: stroke.says.at, text: stroke.says.text, strong: true, lift: stroke.handle.kind === "top" ? FLOATS + 26 : 34 });
    return list;
  }

  under(spot) {
    if (!this.key) return null;
    const handle = this.editor.view.labels.handleUnder(spot.x, spot.y);
    return handle?.grip ? handle : null;
  }

  /** Shows the grips of a thing, before the pointer moves again. */
  show(key) {
    this.near = key && find(this.editor.map, key) ? key : null;
    this.editor.view.stage.wake();
  }

  /** @returns {boolean} whether the pointer is on a grip. What it's near is `near` afterwards */
  move(spot) {
    const { editor } = this;
    const was = [this.near, this.leg, this.over];
    if (!this.usable) {
      this.leave();
      return false;
    }
    this.over = this.under(spot);
    if (!this.over) this.near = this.nearBy(spot);
    else this.near = this.key;
    if (this.near && !this.over) this.leg = this.legAt(spot);
    if (was[0] !== this.near || was[1] !== this.leg || was[2]?.kind !== this.over?.kind || was[2]?.index !== this.over?.index || was[2]?.side !== this.over?.side) editor.view.stage.wake();
    if (!this.over) return false;
    editor.setHover(null);
    editor.openings.leave();
    editor.view.host.dataset.cursor = this.over.kind === "top" ? "lift" : "move";
    const word = wordFor(kindOf(this.near), find(editor.map, this.near));
    // A dot can lie right in the middle of a gate.
    const opening = this.over.kind !== "end" && editor.openings.at(spot);
    if (opening) editor.say(`Drag it to bend the ${word}. A click changes the ${{ open: "gap", closed: "closed place" }[opening.opening.as] ?? opening.opening.as}.`, { brief: true });
    else editor.say({
      point: `Drag it to bend the ${word}. Del takes this bend away; a right click makes it a corner or round.`, more: `Drag it to bend the ${word} here.`,
      end: `Drag on to make the ${word} longer, or back along it to make it shorter.`, side: "Drag it to make the path wider or narrower.", top: `Drag up or down: how high the ${word} is.`,
    }[this.over.kind], { brief: true });
    return true;
  }
  leave() {
    if (!this.near && !this.over) return;
    this.near = null;
    this.over = null;
    this.editor.view.stage.wake();
  }

  /** What the pointer is near. What has its grips out keeps them while the pointer is close to one, or it would be a chase. */
  nearBy(spot) {
    const { editor, near } = this;
    const thing = spot.thing;
    if (thing && isDrawn(thing)) return thing;
    if (!near || !find(editor.map, near)) return null;
    if (editor.view.labels.nearHandle(spot.x, spot.y, NEAR, (h) => h.grip)) return near;
    if (thing && kindOf(thing) !== "water") return null;
    const { kind } = partsOfKey(near);
    return editor.pencil.on(spot, kind, find(editor.map, near)).distance < halfOf(kind, find(editor.map, near)) + 0.8 ? near : null;
  }
  legAt(spot) {
    const { editor, near } = this;
    // Whoever reaches for the grips of one part shouldn't see them run to another.
    if (editor.view.labels.nearHandle(spot.x, spot.y, NEAR, (h) => h.grip && ["side", "top"].includes(h.kind))) return this.leg;
    const { kind } = partsOfKey(near);
    const thing = find(editor.map, near);
    const { s } = editor.pencil.on(spot, kind, thing);
    const { stops } = courseFor(thing);
    return Math.max(0, stops.findLastIndex((stop) => stop <= s));
  }
  /** Whether what's near is a path, over which one draws other things. */
  onRoad() {
    return this.near !== null && kindOf(this.near) === "roads";
  }

  // ---------------------------------------------------------------- dragging

  down(spot) {
    const handle = this.under(spot);
    if (!handle || !this.editor.canBuild()) return false;
    const { editor, key } = this;
    const { kind, id } = partsOfKey(key);
    const thing = find(editor.map, key);
    const up = this.tall(key, thing);
    // Held where it was taken, so that it doesn't leap to the pointer.
    const [x, z] = editor.pencil.at(spot, up);
    this.stroke = { handle, key, kind, id, thing, up, from: [spot.x, spot.y], off: [handle.at[0] - x, handle.at[2] - z], size: {}, sign: "" };
    if (handle.kind === "top") {
      const { stage } = editor.view;
      const [tx, ty, tz] = handle.at;
      this.stroke.scale = Math.max(4, stage.toPage(tx, ty, tz).y - stage.toPage(tx, ty + 1, tz).y);
    }
    return true;
  }

  /** @returns {boolean} whether a grip is held */
  drag(spot) {
    const { stroke, editor } = this;
    if (!stroke) return false;
    const { handle, key, up, off } = stroke;
    if (!stroke.moved) {
      if (Math.hypot(spot.x - stroke.from[0], spot.y - stroke.from[1]) < 4) return true;
      stroke.moved = true;
      if (handle.kind === "end") editor.pencil.hold({ key, end: handle.end, up, off });
      else this.begin();
    }
    if (handle.kind === "end") editor.pencil.follow(spot);
    else this.pull(spot);
    return true;
  }

  begin() {
    const { stroke, editor } = this;
    const { handle, kind, thing } = stroke;
    const word = wordFor(kind, thing);
    stroke.trial = new Trial(editor, { side: "change the path's width", top: `change the ${word}'s height` }[handle.kind] ?? `bend the ${word}`);
    // What stood on it already was put there.
    stroke.stays = new Set(goingFrom(editor.map, editor.kit, PLACES.shape(drawnWay(kind, thing).clear)).map((p) => p.id));
  }

  pull(spot) {
    const { stroke, editor } = this;
    if (!stroke.trial.open) return void (this.stroke = null);
    stroke.spot = spot;
    const { handle, kind, thing } = stroke;
    let fields;
    if (handle.kind === "top") {
      const { tall } = DRAWN[thing.kind];
      const height = thing.height + (stroke.from[1] - spot.y) / stroke.scale / tall;
      fields = { height: clamp(Math.round(height * 20) / 20, HEIGHT.min, HEIGHT.max) };
    } else if (handle.kind === "side") {
      const course = courseFor(thing);
      const { x, z, dx, dz } = course.at(handle.s);
      const at = this.place(spot);
      const half = ((at[0] - x) * -dz + (at[1] - z) * dx) * handle.side - BESIDE;
      const step = spot.alt ? 0.1 : 0.5;
      fields = { width: clamp(Math.round((Math.round((half * 2) / step) * step) * 10) / 10, ROAD.min, ROAD.max) };
    } else fields = this.bent(spot);
    this.apply({ ...fields, ...(["top", "side"].includes(handle.kind) ? {} : stroke.size) });
  }
  place(spot) {
    const { up, off } = this.stroke;
    const [x, z] = this.editor.pencil.at(spot, up);
    return [x + off[0], z + off[1]];
  }

  /** The points with the one that's held where the pointer is. */
  bent(spot) {
    const { handle, thing, kind } = this.stroke;
    const { knots, closed } = courseFor(thing);
    let [x, z] = this.place(spot);
    if (spot.shift) {
      const crossings = kind === "drawn" && DRAWN[thing.kind].even;
      [x, z] = [x, z].map((v) => (crossings ? Math.round(v) : Math.floor(v) + 0.5));
    }
    const next = [...knots];
    if (handle.kind === "more") next.splice(handle.index, 0, { x, z, sharp: false });
    else next[handle.index] = { ...knots[handle.index], x, z };
    const n = next.length;
    const beside = [handle.index - 1, handle.index + 1].map((i) => next[closed ? (i + n) % n : i]).filter(Boolean);
    this.stroke.merges = n > (closed ? 3 : 2) && beside.some((k) => Math.hypot(k.x - x, k.z - z) < MERGES);
    if (this.stroke.merges) next.splice(handle.index, 1);
    return { points: pointsOf(next), closed };
  }

  /** The thing as it is while the hand holds it. */
  apply(fields) {
    const { stroke, editor } = this;
    const { kind, id, key, trial, stays, handle } = stroke;
    const sign = JSON.stringify(fields);
    if (sign === stroke.sign) return;
    stroke.sign = sign;
    const dirt = trial.redraw((map) => (kind === "roads" ? updateRoad : updateDrawn)(map, id, fields));
    const thing = find(editor.map, key);
    trial.apply(dirt, trial.lead(drawnWay(kind, thing), { open: kind === "roads", stays }));
    editor.say(trial.words() || (stroke.merges ? "Let go here, and this bend is gone." : ""), { brief: true });
    const grip = this.list().find((h) => h.kind === handle.kind && h.side === handle.side);
    const says = "width" in fields ? `${thing.width} wide` : "height" in fields ? `${Math.round(DRAWN[thing.kind].tall * thing.height * 10) / 10} high` : null;
    stroke.says = says && grip ? { at: grip.at, text: says } : null;
  }

  up(spot) {
    const { stroke, editor } = this;
    if (!stroke) return false;
    this.drag(spot);
    this.stroke = null;
    if (stroke.moved) {
      if (stroke.handle.kind === "end") editor.pencil.finish();
      else if (stroke.trial.open) {
        stroke.trial.done();
        editor.say(stroke.trial.words({ done: true }) || null, { time: 7000 });
      }
      this.show(stroke.key);
      // What was between two dots is a dot now, and the pointer is on it.
      const { kind, index } = stroke.handle;
      this.over = ["point", "more"].includes(kind) && !stroke.merges ? { kind: "point", index } : null;
      editor.showMarks();
      return true;
    }
    // A dot may lie in the middle of a gate: a click is for that.
    const opening = !spot.shift && !spot.ctrl && stroke.handle.kind !== "end" && editor.openings.at(spot);
    if (opening) editor.openings.show(opening);
    // A click on an end goes on from there, from corner to corner.
    else if (stroke.handle.kind === "end" && editor.tool === editor.tools.paths && !spot.shift) editor.pencil.hold({ key: stroke.key, end: stroke.handle.end }, true);
    else editor.select([stroke.key], { toggle: spot.shift || spot.ctrl });
    return true;
  }

  cancel() {
    const { stroke } = this;
    this.stroke = null;
    if (stroke?.trial?.open) stroke.trial.cancel();
  }

  /** The wheel while a grip is held, or while the button is down on the thing itself. @returns {boolean} */
  wheel(way) {
    const { stroke } = this;
    if (!stroke?.trial || ["side", "top"].includes(stroke.handle.kind)) return false;
    stroke.size = sized(stroke.kind, { ...stroke.thing, ...stroke.size }, way);
    this.pull(stroke.spot);
    return true;
  }

  // ---------------------------------------------------------------- one bend

  /** Changes the bends of the thing that's near, as one step. @param {(knots: object[]) => object[]} how */
  change(label, key, how) {
    const { kind, id } = partsOfKey(key);
    const { knots, closed } = courseFor(find(this.editor.map, key));
    this.editor.doc.change(label, (map) => mergeDirty((kind === "roads" ? updateRoad : updateDrawn)(map, id, { points: pointsOf(how([...knots])), closed })));
    this.over = null;
  }
  removePoint(key, index) {
    const { knots, closed } = courseFor(find(this.editor.map, key));
    if (knots.length <= (closed ? 3 : 2)) return false;
    this.change("take a bend away", key, (all) => all.filter((_, i) => i !== index));
    return true;
  }
  /** Delete was pressed: whether it was for a dot. */
  back() {
    // It may have moved from under the pointer, by undo or another key.
    const { spot } = this.editor;
    const over = spot && this.under(spot);
    if (!over || !["point", "end"].includes(over.kind)) return false;
    return this.removePoint(this.key, over.index);
  }

  /** The menu for a dot under the pointer. @returns {boolean} */
  context(spot, event) {
    const handle = this.under(spot);
    if (!handle || !["point", "end"].includes(handle.kind)) return false;
    const { key, editor } = this;
    const { index } = handle;
    const thing = find(editor.map, key);
    const { knots, closed } = courseFor(thing);
    const { sharp } = knots[index];
    const word = wordFor(kindOf(key), thing);
    menu(event, [
      { heading: handle.kind === "end" ? `End of the ${word}` : `Bend of the ${word}` },
      handle.kind === "point" && { label: sharp ? "Make it round" : "Make it a corner", icon: sharp ? "round-bend" : "corner", run: () => this.change(sharp ? "make a bend round" : "make a corner", key, (all) => all.with(index, { ...all[index], sharp: !sharp })) },
      !closed && knots.length > 2 && { label: "Close it all the way round", icon: "ring", run: () => editor.set(key, { closed: true }, `close the ${word}`) },
      knots.length > (closed ? 3 : 2) && { label: "Take this bend away", icon: "trash", keys: "Del", danger: true, run: () => this.removePoint(key, index) },
    ]);
    return true;
  }
}
