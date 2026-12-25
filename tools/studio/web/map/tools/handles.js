/**
 * The grips on the raised path or ramp that's chosen: its points to drag, small ones between them that become new points, and one that lifts all
 * of it. They work in the Select tool and in the Paths tool.
 */

import { area, band, clamp, groundHeight, mergeDirty, raisedShape, routeOf, snapRaised, updateRaised, updateRamp } from "/lib/map/index.js";
import { menu } from "/shared/ui.js";
import { inShort, leastBox, liftPath, nearestOn, placeRamp, platformBox, reshaped, settled, withPlatform, withPoint, without } from "../built.js";
import { PLACES, makeWay } from "../clearing.js";
import { raisedWay } from "../crossings.js";
import { Trial } from "../trial.js";
import { find, kindOf, partsOfKey } from "../items.js";

/** How far above a path the grip floats that lifts it. */
const FLOATS = 1.7;

/** The ground a path or ramp takes, for finding out what stands in its way. */
export const groundOf = (id) => (map, kit) => {
  const ramp = map.ramps.find((r) => r.id === id);
  return PLACES.shape(ramp && ramp.kind !== "stone" ? band([ramp.from, ramp.to], ramp.width) : raisedShape(map, id))(map, kit);
};

export class Handles {
  constructor(editor) {
    this.editor = editor;
    this.stroke = null;
    this.over = null;
    /** The point that was clicked last. `picked`: Delete is for it, not for the whole path. */
    this.active = -1;
    this.picked = false;
    editor.view.labels.from("handles", () => this.labels());
    editor.on("select", () => {
      this.active = -1;
      this.picked = false;
    });
  }

  /** The path or ramp whose grips are shown. */
  get key() {
    const { editor } = this;
    if (editor.selection.size !== 1 || editor.walking || editor.view.rig.mode === "game") return null;
    if (!["select", "paths"].includes(editor.tool.id) || editor.tool.line) return null;
    const [key] = editor.selection;
    return ["raised", "ramps"].includes(kindOf(key)) ? key : null;
  }
  get thing() {
    return this.key && find(this.editor.map, this.key);
  }

  list() {
    const { thing, editor } = this;
    if (!thing) return [];
    const { map } = editor;
    if (thing.from) return ["from", "to"].map((end) => ({ kind: "point", end, at: [thing[end][0], groundHeight(map, ...thing[end]) + 0.12, thing[end][1]] }));
    // A platform by itself is a box: its corners are what one wants to drag, not the two points it's made of.
    const box = platformBox(thing);
    if (box) {
      const { x0, z0, x1, z1, y } = box;
      const out = [[x0, z0], [x1, z0], [x1, z1], [x0, z1]].map(([x, z], index) => ({ kind: "corner", index, at: [x, y + 0.12, z] }));
      if (editor.view.rig.mode === "build") out.push({ kind: "lift", at: [(x0 + x1) / 2, y + FLOATS, (z0 + z1) / 2] });
      return out;
    }
    const out = thing.points.map((p, index) => ({ kind: "point", index, at: [p.x, p.y + 0.12, p.z] }));
    const route = routeOf(thing);
    let after = 0;
    let longest = null;
    route.forEach((a, i) => {
      if (a.own >= 0) after = a.own;
      const b = route[i + 1];
      if (!b) return;
      const long = Math.hypot(b.x - a.x, b.z - a.z);
      const at = [(a.x + b.x) / 2, (a.y + b.y) / 2 + 0.12, (a.z + b.z) / 2];
      if (!longest || long > longest.long) longest = { long, at };
      if (long >= Math.max(4, thing.width)) out.push({ kind: "more", index: after + 1, at });
    });
    // From straight above it would lie on the others.
    if (editor.view.rig.mode === "build") {
      const [x, y, z] = longest?.at ?? out[0].at;
      out.push({ kind: "lift", at: [x, y + FLOATS, z] });
    }
    return out;
  }

  labels() {
    const { stroke, over } = this;
    const same = (a, b) => a && a.kind === b.kind && a.index === b.index && a.end === b.end;
    const held = stroke?.handle ?? over;
    const list = this.list().map((handle) => ({ at: handle.at, handle, strong: same(held, handle), chosen: handle.kind === "point" && handle.index === this.active }));
    if (stroke?.says) list.push({ at: stroke.says.at, text: stroke.says.text, strong: true, lift: 16 });
    return list;
  }

  under(spot) {
    const handle = this.key ? this.editor.view.labels.handleUnder(spot.x, spot.y) : null;
    // Those of drawn lines are `grips.js`'s business.
    return handle?.grip ? null : handle;
  }

  /** @returns {boolean} whether the pointer is over a grip */
  move(spot) {
    const handle = this.under(spot);
    if (handle?.kind !== this.over?.kind || handle?.index !== this.over?.index || handle?.end !== this.over?.end) {
      this.over = handle;
      this.editor.view.stage.wake();
    }
    if (!handle) return false;
    this.editor.setHover(null);
    this.editor.view.host.dataset.cursor = handle.kind === "lift" ? "lift" : "move";
    this.editor.say({
      point: this.thing.from ? "Drag this end of the ramp." : "Drag it to lead the path elsewhere. Right click: a platform, or take the point away.",
      more: "Drag it to bend the path here.", corner: "Drag it to make the platform larger or smaller.", lift: "Drag up or down to lift all of it. Page Up and Page Down do that too.",
    }[handle.kind], { brief: true });
    return true;
  }
  leave() {
    this.over = null;
  }

  // ---------------------------------------------------------------- dragging

  down(spot) {
    const handle = this.under(spot);
    if (!handle || !this.editor.canBuild()) return false;
    const { editor, key } = this;
    const { id } = partsOfKey(key);
    this.stroke = { handle, key, id, from: [spot.x, spot.y], thing: structuredClone(this.thing), there: without(editor.map, id), lifted: 0, last: "" };
    if (handle.kind === "lift") {
      const { stage } = editor.view;
      const [x, y, z] = handle.at;
      this.stroke.scale = Math.max(4, stage.toPage(x, y, z).y - stage.toPage(x, y + 1, z).y);
    }
    return true;
  }

  drag(spot) {
    const { stroke, editor } = this;
    if (!stroke) return false;
    if (!stroke.edit) {
      if (Math.hypot(spot.x - stroke.from[0], spot.y - stroke.from[1]) < 4) return true;
      const { handle, id } = stroke;
      const ramp = handle.end !== undefined;
      stroke.clear = makeWay(editor, groundOf(id), ramp ? "on the ramp" : "on the path");
      stroke.trial = new Trial(editor, handle.kind === "lift" ? "lift the path" : handle.kind === "corner" ? "change the platform's size" : handle.kind === "more" ? "add a point" : ramp ? "move the ramp" : "move a point");
      stroke.edit = stroke.trial.edit;
    }
    const { map } = editor;
    const { handle, thing, id, there } = stroke;
    if (handle.kind === "lift") {
      const step = spot.alt ? 0.05 : 0.25;
      const y = thing.points[0].y;
      const amount = Math.round((y + (stroke.from[1] - spot.y) / stroke.scale) / step) * step - y;
      const dirty = liftPath(map, id, Math.round((amount - stroke.lifted) * 100) / 100);
      if (!dirty) return true;
      stroke.lifted = amount;
      stroke.edit.apply(dirty);
      const now = map.raised.find((r) => r.id === id).points[0].y;
      const grip = this.list().find((h) => h.kind === "lift");
      stroke.says = { at: grip?.at ?? handle.at, text: `height ${inShort(now)}` };
      return true;
    }
    if (handle.kind === "corner") {
      const { x0, z0, x1, z1, y, side } = platformBox(thing);
      const at = editor.view.stage.planeUnder(spot.x, spot.y, y);
      if (!at) return true;
      const a = area(map);
      const [w, d] = leastBox(side);
      const [west, north] = [handle.index === 0 || handle.index === 3, handle.index < 2];
      const box = { x0, z0, x1, z1 };
      if (west) box.x0 = clamp(Math.round(at.x), a.x0, x1 - w);
      else box.x1 = clamp(Math.round(at.x), x0 + w, a.x1);
      if (north) box.z0 = clamp(Math.round(at.z), a.z0, z1 - d);
      else box.z1 = clamp(Math.round(at.z), z0 + d, a.z1);
      const sign = JSON.stringify(box);
      if (sign === stroke.last) return true;
      stroke.last = sign;
      stroke.edit.apply(updateRaised(map, id, reshaped(thing, box)));
      stroke.says = { at: [west ? box.x0 : box.x1, y + 0.12, north ? box.z0 : box.z1], text: `${box.x1 - box.x0} x ${box.z1 - box.z0} cells` };
      return true;
    }
    // Over the ground without it: else it would run from under the pointer.
    const at = editor.view.stage.groundUnder(spot.x, spot.y, (x, z) => groundHeight(there, x, z));
    if (!at) return true;
    if (handle.end) {
      const other = handle.end === "from" ? thing.to : thing.from;
      const { from, to, low, high } = placeRamp(there, other, [at.x, at.z], { kind: thing.kind, free: spot.alt });
      const sign = JSON.stringify([from, to]);
      if (sign === stroke.last || Math.hypot(to[0] - from[0], to[1] - from[1]) < 1) return true;
      stroke.last = sign;
      stroke.edit.apply(updateRamp(map, id, { from, to, low, high }));
      return true;
    }
    const [x, z] = snapRaised(thing.width, at.x, at.z);
    if (stroke.last === `${x} ${z}`) return true;
    stroke.last = `${x} ${z}`;
    let base = thing;
    if (handle.kind === "more") {
      const points = [...thing.points];
      points.splice(handle.index, 0, { x, z, y: nearestOn(thing, x, z).y });
      base = { ...thing, points };
      this.active = handle.index;
    } else this.active = handle.index;
    const { trial } = stroke;
    const moved = updateRaised(map, id, withPoint(there, base, handle.index, x, z));
    trial.apply(moved, trial.lead(raisedWay(map, map.raised.find((r) => r.id === id)), { clear: false }));
    editor.say(trial.words(), { brief: true });
    return true;
  }

  up(spot) {
    const { stroke, editor } = this;
    if (!stroke) return false;
    this.drag(spot);
    this.stroke = null;
    if (stroke.edit) {
      const gone = stroke.clear();
      if (gone) stroke.edit.apply(gone);

      stroke.edit.done();
      this.picked = false;
    } else if (stroke.handle.kind === "point" && stroke.handle.index !== undefined) {
      this.active = stroke.handle.index;
      this.picked = true;
      editor.say("This point is chosen: Del takes it away, and under Properties it can have a platform and a height of its own.", { time: 7000 });
    }
    editor.showMarks();
    editor.tell("point");
    return true;
  }

  cancel() {
    this.stroke?.edit?.cancel();
    this.stroke = null;
  }

  // ---------------------------------------------------------------- what can be done with a point

  /** Changes the chosen path as one step. @param {(raised: object, map: object, id: string) => object | null} how gives its new fields */
  change(label, how) {
    const { editor, key } = this;
    if (!key) return;
    const { id } = partsOfKey(key);
    const clear = makeWay(editor, groundOf(id), "on the path");
    editor.doc.change(label, (map) => {
      const dirty = updateRaised(map, id, how(find(map, key), map, id));
      return dirty && mergeDirty(dirty, clear());
    });
  }

  removePoint(index = this.active) {
    const { thing } = this;
    if (!thing?.points || thing.points.length < 3 || !thing.points[index]) return false;
    this.change("take a point away", (raised, map, id) => {
      const next = { ...raised, points: raised.points.filter((_, i) => i !== index) };
      return { points: next.points, ...settled(without(map, id), next) };
    });
    this.active = -1;
    this.picked = false;
    this.editor.tell("point");
    return true;
  }

  /** Delete was pressed: whether it was for a point. */
  back() {
    return this.key !== null && this.picked && this.removePoint();
  }

  /** Makes or takes away a platform at a point. @param {[number, number] | null} size */
  setPlatform(index, size) {
    this.change(size ? "make a platform" : "take the platform away", (raised) => ({ points: raised.points.map((p, i) => {
      if (i !== index) return p;
      const { pad, ...bare } = p;
      return size ? { ...bare, pad: size } : bare;
    }) }));
    this.active = index;
    this.editor.tell("point");
  }
  platformAt({ x, z }) {
    let made = -1;
    this.change("make a platform", (raised) => {
      const { fields, index } = withPlatform(raised, x, z);
      made = index;
      return fields;
    });
    this.active = made;
    this.editor.tell("point");
  }
  addPoint({ x, z }) {
    this.change("add a point", (raised) => {
      const at = nearestOn(raised, x, z);
      const points = [...raised.points];
      points.splice(at.after + 1, 0, { x: at.x, z: at.z, y: at.y });
      this.active = at.after + 1;
      return { points };
    });
    this.editor.tell("point");
  }

  /** The menu for a point under the pointer. @returns {boolean} */
  context(spot, event) {
    const handle = this.under(spot);
    if (handle?.kind !== "point" || handle.index === undefined) return false;
    const { index } = handle;
    const { thing } = this;
    const { pad } = thing.points[index];
    this.active = index;
    this.editor.tell("point");
    menu(event, [
      { heading: `Point ${index + 1} of the path` },
      pad ? { label: "Take the platform away", icon: "platform", run: () => this.setPlatform(index, null) } : { label: "Make a platform here", icon: "platform", run: () => this.setPlatform(index, [thing.width + 4, thing.width + 4]) },
      thing.points.length > 2 && { label: "Take this point away", icon: "trash", keys: "Del", danger: true, run: () => this.removePoint(index) },
    ]);
    return true;
  }
}
