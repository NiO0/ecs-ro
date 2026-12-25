/** Choosing, moving, turning, copying and taking away whatever is on the map. */

import { addPiece, badlyPlaced, isUnder, mergeDirty, removePieces, waterAt } from "/lib/map/index.js";
import { PLACES, makeWay } from "../clearing.js";
import { gateWords, isGate, moveGate } from "../gates.js";
import { paintedPlants } from "../takeaway.js";
import { boxOf, canMove, find, isBuiltWay, kindOf, paste, copyOf, placeOf, placesOf, put, withGroups } from "../items.js";

/** Turns a place about a middle, as `yaw` does. */
export function turnAbout({ x, z }, middle, yaw) {
  const a = (yaw * Math.PI) / 180;
  const [dx, dz] = [x - middle.x, z - middle.z];
  return { x: middle.x + dx * Math.cos(a) + dz * Math.sin(a), z: middle.z + dz * Math.cos(a) - dx * Math.sin(a) };
}

/** Which of these pieces couldn't stand there, among the others. @param {object[]} moved @param {Set<string>} without ids that aren't there any more @returns {Map<number, {message: string, other?: object}>} by their place in `moved` */
export function badOnes(map, kit, moved, without = new Set()) {
  if (moved.length > 60) return new Map();
  const near = map.pieces.filter((p) => !without.has(p.id) && moved.some((m) => Math.hypot(m.x - p.x, m.z - p.z) < 24));
  const mine = moved.map((p, i) => ({ y: null, yaw: 0, scale: 1, ...p, id: `ghost ${i}` }));
  const ids = new Set(mine.map((p) => p.id));
  const bad = new Map();
  // What already stood badly without them isn't their doing.
  for (const { piece, other, message } of badlyPlaced({ ...map, pieces: [...near, ...mine] }, kit)) for (const p of [piece, other]) if (p && ids.has(p.id) && (!other || ids.has(piece.id) !== ids.has(other.id))) bad.set(Number(p.id.slice(6)), { message, other: other && (p === piece ? other : piece) });
  return bad;
}

/** Puts a gate that is on the map somewhere else, with what that does to walls. @param {ReturnType<typeof moveGate>} into */
export function putGate(map, key, into) {
  const gone = removePieces(map, into.gone.map((p) => p.id));
  const made = into.made.map((p) => {
    const { piece, dirty } = addPiece(map, p);
    if (p.group) piece.group = p.group;
    return dirty;
  });
  return mergeDirty(gone, ...made, put(map, key, { x: into.x, z: into.z, y: into.y, yaw: into.yaw }));
}

export class SelectTool {
  id = "select";
  name = "Select";
  icon = "select";
  picks = true;
  hint = "Click something to choose it, drag to move it. Drag over empty ground to choose several. Alt-drag makes a copy.";

  constructor(editor) {
    this.editor = editor;
    this.moving = null;
  }

  stop() {
    this.cancel();
    this.editor.grips.leave();
    this.editor.openings.leave();
    this.editor.setHover(null);
  }

  move(spot) {
    const { handles, grips, openings } = this.editor;
    if (handles.move(spot) || grips.move(spot) || openings.move(spot)) return;
    const key = spot.thing;
    this.editor.setHover(key);
    this.editor.view.host.dataset.cursor = key && canMove(this.editor.map, key) ? "move" : "";
  }
  leave() {
    this.editor.handles.leave();
    this.editor.grips.leave();
    this.editor.openings.leave();
    this.editor.setHover(null);
  }

  down(spot) {
    const { editor } = this;
    editor.openings.hide();
    if (editor.handles.down(spot) || editor.grips.down(spot)) return;
    const key = spot.thing;
    const opening = spot.shift || spot.ctrl ? null : editor.openings.at(spot);
    this.pressed = { x: spot.x, y: spot.y, key, ground: spot.ground, alt: spot.alt, shift: spot.shift || spot.ctrl, opening, stays: Boolean(opening), spot };
    if (!key || opening) return;
    if (this.pressed.shift) return;
    // A path is large, and one often begins a box on it: only a chosen one is dragged away.
    if ((isBuiltWay(key) || kindOf(key) === "roads") && !editor.selection.has(key)) this.pressed.stays = true;
    else if (!editor.selection.has(key)) editor.select([key]);
  }

  drag(spot) {
    const { pressed, editor } = this;
    if (editor.handles.drag(spot) || editor.grips.drag(spot) || !pressed) return;
    if (!this.moving && !this.box) {
      if (Math.hypot(spot.x - pressed.x, spot.y - pressed.y) < 5) return;
      // A path that isn't chosen stays where it is, but nobody begins a box on a bridge.
      if (pressed.stays && !pressed.shift && !pressed.opening && editor.refuses(pressed.spot, "move")) {
        editor.select([pressed.key]);
        pressed.refused = true;
      }
      if (pressed.refused) return;
      if (pressed.key && !pressed.shift && !pressed.stays) this.moving = this.begin(pressed);
      if (!this.moving) this.box = editor.view.host.appendChild(Object.assign(document.createElement("div"), { className: "select-box" }));
    }
    if (this.moving) this.moveTo(spot);
    else {
      const host = editor.view.host.getBoundingClientRect();
      const [x0, x1] = [Math.min(spot.x, pressed.x), Math.max(spot.x, pressed.x)];
      const [y0, y1] = [Math.min(spot.y, pressed.y), Math.max(spot.y, pressed.y)];
      Object.assign(this.box.style, { left: `${x0 - host.left}px`, top: `${y0 - host.top}px`, width: `${x1 - x0}px`, height: `${y1 - y0}px` });
      this.area = [x0, y0, x1, y1];
    }
  }

  up(spot) {
    const { editor, pressed } = this;
    if (editor.handles.up(spot) || editor.grips.up(spot)) return;
    this.drag(spot);
    if (pressed?.refused) return this.clear();
    if (this.moving) this.finish();
    else if (this.box) {
      const [x0, y0, x1, y1] = this.area;
      const inside = editor.selectable().filter((key) => placesOf(editor.map, key).every((at) => {
        const p = editor.view.stage.toPage(at.x, editor.view.heightAt(at.x, at.z) + 0.4, at.z);
        return p.x >= x0 && p.x <= x1 && p.y >= y0 && p.y <= y1;
      }));
      editor.select(withGroups(editor.map, inside), { add: pressed.shift });
    } else if (pressed?.opening) editor.openings.show(pressed.opening);
    else if (pressed?.key) {
      if (pressed.shift) editor.select([pressed.key], { toggle: true });
      else editor.select([pressed.key]);
    } else if (!pressed?.shift) editor.select([]);
    this.clear();
  }

  double(spot) {
    // One piece of a group alone.
    if (spot.thing) this.editor.select([spot.thing], { alone: true });
    this.editor.showPanel("properties");
  }

  clear() {
    this.box?.remove();
    this.box = null;
    this.area = null;
    this.pressed = null;
    this.moving = null;
  }

  /** Delete: a point of a path that's chosen, a bend under the pointer, or the drawn thing there if nothing is chosen. */
  back() {
    const { editor } = this;
    const { handles, grips, selection } = editor;
    if (handles.back() || grips.back() || editor.refuses(editor.spot, "remove")) return true;
    const { spot } = editor;
    // Painted grass isn't a thing that can be chosen; it looks like one, though.
    if (!selection.size && !grips.near && spot && !spot.thing && !editor.doc.isLevel && paintedPlants(editor, spot.ground.x, spot.ground.z, 0.8)) {
      editor.say("This grass is painted on. To remove it, right-click it and choose Take grass away.", { time: 8000 });
      return true;
    }
    if (selection.size || !grips.near) return false;
    editor.select([grips.near]);
    return editor.remove();
  }
  /** The wheel, while the button is down. */
  wheel(steps) {
    return this.editor.pencil.wheel(steps);
  }

  cancel() {
    const { editor, moving } = this;
    editor.handles.cancel();
    editor.pencil.cancel();
    if (moving) {
      editor.view.things.away.clear();
      moving.edit.cancel();
      editor.view.things.update();
      editor.view.ghosts.clear();
      if (moving.copied) editor.select(moving.before);
      editor.showMarks();
    }
    this.clear();
  }

  // ---- moving

  begin({ key, ground, alt }) {
    const { editor } = this;
    const { map, doc, view } = editor;
    let keys = editor.selection.has(key) ? [...editor.selection] : [key];
    const before = [...keys];
    keys = keys.filter((k) => canMove(map, k));
    if (!keys.length) {
      editor.say("It's locked. Unlock it in its properties to move it.");
      return null;
    }
    const edit = doc.begin(alt ? "copy" : `move ${editor.nameOf(keys)}`);
    if (alt) {
      const made = paste(map, copyOf(map, keys), 0, 0);
      keys = made.keys;
      edit.apply(made.dirty);
      editor.select(keys);
    }
    const start = keys.map((k) => {
      const thing = find(map, k);
      const at = placeOf(map, k);
      return { key: k, ...at, kind: kindOf(k), piece: kindOf(k) === "pieces" ? { ...thing } : null };
    });
    const pieces = start.filter((s) => s.piece);
    view.things.away = new Set(pieces.map((s) => s.piece.id));
    view.things.update();
    // The thing is held where it was grabbed, at that height: tall ones would jump otherwise.
    return { edit, start, pieces, from: ground, before, copied: alt, alt, dx: 0, dz: 0 };
  }

  moveTo(spot) {
    const { editor, moving } = this;
    const { map, view, kit } = editor;
    const at = view.stage.planeUnder(spot.x, spot.y, moving.from.y) ?? spot.ground;
    // Held from the start, Alt copies; pressed later it frees from the cells.
    if (!spot.alt) moving.alt = false;
    const free = (spot.alt && !moving.alt) || !editor.snap;
    const round = (v) => (free ? Math.round(v * 20) / 20 : Math.round(v));
    const [dx, dz] = [round(at.x - moving.from.x), round(at.z - moving.from.z)];
    if (dx === moving.dx && dz === moving.dz && moving.shown) return;
    Object.assign(moving, { dx, dz, shown: true });
    const others = moving.start.filter((s) => !s.piece);
    if (others.length) {
      moving.edit.apply(mergeDirty(...others.map((s) => put(map, s.key, { x: s.x + dx, z: s.z + dz }))));
    }
    const pieces = moving.pieces.map((s) => ({ ...s.piece, x: s.x + dx, z: s.z + dz }));
    const [only] = moving.pieces;
    const into = moving.start.length === 1 && only && !free && isGate(kit, only.piece.piece) && only.piece.scale === 1 ? moveGate(map, kit, find(map, only.key), { x: at.x - moving.from.x + only.x, z: at.z - moving.from.z + only.z }) : null;
    moving.into = into && !into.locked && (dx || dz) ? into : null;
    if (moving.into) {
      const words = gateWords(kit, into);
      view.things.leaveOut([only.piece.id, ...into.gone.map((p) => p.id)]);
      view.ghosts.show([{ ...only.piece, x: into.x, z: into.z, y: into.y, yaw: into.yaw }, ...into.made], { bad: (_, i) => i === 0 && words.bad });
      editor.showMarks();
      return editor.say(words.text, { brief: true });
    }
    view.things.leaveOut(moving.pieces.map((s) => s.piece.id));
    const bad = badOnes(map, kit, pieces, view.things.away);
    view.ghosts.show(pieces, { bad: (_, i) => bad.has(i) });
    editor.showMarks();
    editor.say(`${dx >= 0 ? "+" : ""}${dx}, ${dz >= 0 ? "+" : ""}${dz}${bad.size ? "  It stands in something there." : ""}`, { brief: true });
  }

  finish() {
    const { editor, moving } = this;
    const { map, view } = editor;
    view.things.away.clear();
    view.ghosts.clear();
    if (moving.into) moving.edit.apply(putGate(map, moving.pieces[0].key, moving.into));
    else if (moving.pieces.length) {
      moving.edit.apply(mergeDirty(...moving.pieces.map((s) => put(map, s.key, { x: s.x + moving.dx, z: s.z + moving.dz }))));
    }
    // Things are often moved on again, so what they came to stand on is only offered to be cleared.
    const clear = moving.pieces.length && moving.pieces.length <= 40 && (moving.dx || moving.dz) ? makeWay(editor, PLACES.under(moving.pieces.map((s) => find(map, s.key))), "where it was put", { always: true, offer: true }) : null;
    moving.edit.done();
    clear?.();
    view.things.update();
    editor.showMarks();
    editor.say(null);
  }
}

/** The body of water someone clicks on, if it's really there. */
export const waterUnder = (map, { x, z }) => (map.terrain && isUnder(map, x, z) ? waterAt(map, x, z) : null);
export { boxOf };
