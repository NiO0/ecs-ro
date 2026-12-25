/** Putting pieces of the kit on the map: one by one, in lines (fences, walls, hedges) or scattered (woods, flowers). */

import { addPiece, disc, dirty as cellsBox, familyOf, groundHeight, mergeDirty, removePieces, scatter, snapped, strokePoints } from "/lib/map/index.js";
import { openingWords, openingsFor, waysAcross } from "../crossings.js";
import { aroundGates, gateWords, intoWall, isGate, onWallAt } from "../gates.js";
import { isTower, lineFamily, lineOf, nextRun, ontoWall, roundOf, takesTowers } from "../lines.js";
import { PLACES, goingFrom, inWords, isNature, makeWay } from "../clearing.js";
import { paintedPlants, takesAway } from "../takeaway.js";
import { badOnes } from "./select.js";

export class PiecesTool {
  id = "pieces";
  name = "Pieces";
  icon = "house";
  needsGround = true;

  constructor(editor) {
    this.editor = editor;
    /** "place", "line" or "scatter" */
    this.mode = "place";
    this.piece = null;
    this.yaw = 0;
    this.scale = 1;
    this.lift = 0;
    this.wild = false;
    /** What the scatter brush throws. */
    this.mix = [];
    /** Whether the scatter brush takes away; and then whether only what's in the mix, or all that grows. */
    this.away = false;
    this.takesAll = false;
    this.brush = { radius: 5, density: 0.6, gap: 3, big: [0.85, 1.15], turn: true };
    /** The line being drawn: see `lines.js`. */
    this.line = null;
    /** Where the last one was put: another one isn't shown or put there before the pointer has moved on. */
    this.last = null;
    /** Lines go all the way round a place. */
    this.round = false;
    this.listeners = new Set();
  }

  get hint() {
    if (this.mode === "line") {
      if (!this.family) return "Choose a fence, wall, hedge or bridge on the left.";
      if (this.round) return "Drag from one corner to the opposite one: it goes all the way round.";
      return this.line ? "Click for the next corner. Enter or a double click ends the line, Esc takes it back." : "Drag from one end to the other. Or click where it starts, and then at each corner.";
    }
    if (this.mode === "scatter" && this.away) return `Drag over ${this.takesAll || !this.mix.length ? "trees, plants and rocks" : "what's in the mix"}: they go. Hold Shift to scatter instead.`;
    if (this.mode === "scatter") return this.mix.length ? "Drag to scatter. To remove them, choose Take away, or hold Shift. [ and ] change the size." : "Choose what to scatter on the left.";
    if (this.piece && isGate(this.editor.kit, this.piece)) return "Point at a wall or fence: the gate goes into it. R turns it round, Alt frees it.";
    return this.piece ? "Click to put it down, as often as you like. R turns it, Alt frees it from the cells. Esc or a right click when you're done." : "Choose a piece on the left, or drag it onto the map.";
  }

  tell() {
    for (const listener of this.listeners) listener();
    this.editor.showHint();
    this.show();
  }

  /** @param {Partial<PiecesTool>} fields */
  set(fields) {
    if ("mode" in fields) this.away = false;
    if ("mode" in fields || "away" in fields) this.editor.say(null);
    Object.assign(this, fields);
    if (this.editor.tool === this) this.editor.select([]);
    if ("piece" in fields || "mode" in fields) this.last = null;
    if ("piece" in fields && this.piece) {
      this.editor.kit.need([this.piece]);
      this.editor.view.models.load(this.piece).then(() => this.show());
      if (this.mode === "line" && !this.family) this.mode = "place";
      this.wildTurn();
    }
    if ("mode" in fields || "round" in fields) this.line = null;
    // Something to begin with, rather than a hint that nothing is chosen.
    if (fields.mode === "line" && !this.family) return this.set({ piece: "fence_4" });
    if (fields.mode === "scatter" && !this.mix.length) return this.set({ mix: ["tree_green", "tree_olive", "bush"] });
    this.tell();
  }

  stop() {
    this.cancel();
    this.showGoing([]);
    this.hideHand();
    this.last = this.told = null;
    this.away = false;
    for (const listener of this.listeners) listener();
    this.editor.noteAtPointer(null);
    this.editor.view.marks.draw("brush", null);
  }

  /** Takes the piece in hand off the map, and shows the wall again that it would have opened. */
  hideHand() {
    this.editor.view.ghosts.clear();
    this.editor.view.things.leaveOut([]);
  }

  /** Turns what's in hand. @param {number} by degrees */
  turn(by) {
    // In a wall a gate only looks one way or the other.
    if (Math.abs(by) === 90 && this.inWall) by = 180;
    this.yaw = (((this.yaw + by) % 360) + 360) % 360;
    this.tell();
  }

  wildTurn() {
    if (this.wild) this.yaw = Math.floor(Math.random() * 72) * 5;
  }

  /** Whether the pointer is still about where the last one was put. @param {ReturnType<PiecesTool["whyBad"]>} why */
  stays(piece, why) {
    const last = this.last && this.editor.map.pieces.find((p) => p.id === this.last);
    const there = last && (Math.hypot(piece.x - last.x, piece.z - last.z) < 0.7 || why?.other === last);
    if (!there) this.last = null;
    return Boolean(there);
  }

  /** The piece as it would stand at the pointer. `into`: the wall a gate goes into, see `gates.js`. */
  at(spot) {
    const { piece, yaw, scale, lift, editor } = this;
    const free = spot.alt || !editor.snap;
    const ground = (!free && (isGate(editor.kit, piece) ? onWallAt(editor, spot) : isTower(editor.kit, piece) && onWallAt(editor, spot, (id) => takesTowers(editor.kit, id)))) || spot.ground;
    const place = free || yaw % 90 ? { x: Math.round(ground.x * 20) / 20, z: Math.round(ground.z * 20) / 20 } : snapped(editor.kit, { piece, x: ground.x, z: ground.z, yaw });
    // A piece on trees' and rocks' free turn still sits on whole cells unless Alt is held.
    if (!free && yaw % 90) Object.assign(place, snapped(editor.kit, { piece, x: ground.x, z: ground.z, yaw: 0 }));
    if (!free && isTower(editor.kit, piece)) Object.assign(place, ontoWall(editor.map, editor.kit, place));
    const into = !free && scale === 1 && !lift && isGate(editor.kit, piece) ? intoWall(editor.map, editor.kit, { piece, x: ground.x, z: ground.z, yaw }) : null;
    if (into) return { piece, x: into.x, z: into.z, y: into.y, yaw: into.yaw, scale, into };
    const y = lift ? Math.round((groundHeight(editor.map, place.x, place.z) + lift) * 100) / 100 : null;
    return { piece, ...place, y, yaw, scale };
  }

  /** Trees and bushes that would go for these pieces. */
  makingWay(pieces) {
    const { map, kit, options } = this.editor;
    return options.clear && pieces.some((p) => !isNature(kit, p)) ? goingFrom(map, kit, PLACES.under(pieces)) : [];
  }
  /** Rings around those that would go. */
  showGoing(going) {
    const { marks } = this.editor.view;
    marks.draw("going", going.length ? { lines: going.slice(0, 60).flatMap((p) => marks.ring(p.x, p.z, 0.75, [1, 0.62, 0.3, 1])), width: 2.5, behind: 0.8 } : null);
  }

  show(spot = this.editor.spot) {
    const { editor } = this;
    const { view } = editor;
    if (editor.tool !== this) return;
    if (this.mode === "scatter") {
      this.hideHand();
      this.showGoing([]);
      editor.showBrush(spot && { ...spot.earth, radius: this.brush.radius }, { tone: spot && takesAway(this, spot.shift || spot.alt) ? "erase" : "add" });
      return;
    }
    editor.showBrush(null);
    if (!spot || !this.piece) {
      this.hideHand();
      this.inWall = false;
      view.marks.draw("blocks", null);
      this.showGoing([]);
      return;
    }
    if (this.mode === "line") return this.showLine(spot);
    const piece = this.at(spot);
    const going = this.makingWay([piece]);
    const { into } = piece;
    this.inWall = Boolean(into);
    const words = into && gateWords(editor.kit, into);
    const cut = into && !into.locked ? into.gone : [];
    const why = this.whyBad(piece, going, cut);
    if (this.stays(piece, why)) {
      this.hideHand();
      this.inWall = false;
      view.marks.draw("blocks", null);
      this.showGoing([]);
      return;
    }
    const bad = Boolean(words?.bad || why);
    view.things.leaveOut(cut.map((p) => p.id));
    view.ghosts.show([piece, ...(cut.length ? into.made : [])], { bad: (_, i) => bad && i === 0 });
    this.showGoing(going);
    if (words) editor.say(going.length ? `${words.text} ${inWords(going)} will make way.` : words.text, { brief: true });
    else editor.say(why ? `${why.message}.` : going.length ? `${inWords(going)} will make way.` : "", { brief: true });
    editor.showBlocks([piece], bad);
  }

  /** What's wrong with putting it there. @returns {{message: string, other?: object} | undefined} */
  whyBad(piece, going, cut = []) {
    const { map, kit } = this.editor;
    const why = badOnes(map, kit, [piece], new Set([...going, ...cut].map((p) => p.id))).get(0);
    return why?.other ? { ...why, message: `It doesn't fit here: ${kit.piece(why.other.piece).name} is in the way` } : why;
  }

  move(spot) {
    this.show(spot);
  }
  leave() {
    if (!this.line) this.hideHand();
    this.showGoing([]);
    this.editor.view.marks.draw("blocks", null);
    this.editor.showBrush(null);
  }

  down(spot) {
    if (this.mode === "scatter") return this.startScatter(spot);
    if (!this.piece) {
      // With nothing in hand, what's on the map can be taken as with the Select tool.
      if (!spot.thing) return this.editor.say("Choose a piece on the left first.");
      this.editor.setTool("select", { pressing: true });
      return this.editor.tool.down(spot);
    }
    if (this.mode === "line" && this.family) {
      this.lineDown = [spot.x, spot.y];
      const { x, z } = spot.ground;
      this.fresh = !this.line;
      this.line ??= { start: [x, z], runs: [] };
      this.show(spot);
    }
  }

  drag(spot) {
    if (this.mode === "scatter") this.scatterTo(spot);
    else this.show(spot);
  }

  up(spot) {
    if (this.mode === "scatter") return this.endScatter();
    if (!this.piece) return;
    if (this.mode === "line") {
      if (!this.line) return;
      const { x, z } = spot.ground;
      const dragged = Math.hypot(spot.x - this.lineDown[0], spot.y - this.lineDown[1]) > 12;
      // Dragged in one go: that's the whole line. Clicked: it goes on from here.
      if (dragged && (this.fresh || this.round)) return this.endLine([x, z]);
      if (!this.fresh && !this.round) {
        this.line = { ...this.line, runs: [...this.line.runs, nextRun(this.family, this.line, [x, z])] };
        if (!this.family.corner) return this.endLine();
      }
      return this.tell();
    }
    this.place(this.at(spot), { free: spot.alt });
  }

  /** @param {{free?: boolean, once?: boolean}} [o] `free`: wherever it is; `once`: it was dragged there from the list, so it isn't kept in hand */
  place(piece, { free = false, once = false } = {}) {
    const { editor } = this;
    if (!editor.canBuild()) return;
    const { into } = piece;
    // It stays in hand, so a click that was meant for something on the map must not put a house into another.
    const why = this.whyBad(piece, this.makingWay([piece]), into?.gone);
    if (!free && this.stays(piece, why)) return editor.say("There's one here already. Esc or a right click lets go of the piece in hand; then a click chooses what's on the map.", { brief: true });
    if (why?.other && !into && !free) return editor.say(`${why.message}. Alt and a click puts it there anyway. Esc or a right click lets go of it.`, { brief: true });
    editor.used(piece.piece);
    const opens = into && !into.locked && into.gone.length > 0;
    const { name } = editor.kit.piece(piece.piece);
    const made = this.add(opens ? `set ${name} into the wall` : `add ${name}`, [piece, ...(opens ? into.made : [])], opens ? into.gone : []);
    this.showGoing([]);
    if (once) {
      this.set({ piece: null });
      // The list stays open for the next one, and this one can be turned and changed on the right.
      editor.select([`pieces ${made[0].id}`]);
      return;
    }
    const first = this.told !== piece.piece;
    this.told = piece.piece;
    this.last = made[0].id;
    this.wildTurn();
    this.show();
    editor.noteAtPointer(first ? "Click for another one. Esc or right click: done" : null);
  }

  /** Puts pieces down, and what's in their way goes with it. @param {object[]} [instead] pieces they take the place of @returns {object[]} the new ones */
  add(label, pieces, instead = []) {
    const { editor } = this;
    const clear = pieces.some((p) => !isNature(editor.kit, p)) ? makeWay(editor, PLACES.under(pieces), "where it was put", { always: true }) : null;
    return editor.doc.change(label, (map) => {
      const gone = mergeDirty(clear?.(), removePieces(map, instead.map((p) => p.id)));
      const made = pieces.map((p) => {
        const one = addPiece(map, p);
        if (p.group) one.piece.group = p.group;
        return one;
      });
      return { dirty: mergeDirty(gone, ...made.map((m) => m.dirty)), made: made.map((m) => m.piece) };
    }).made;
  }

  double() {
    if (this.mode === "line") this.endLine();
  }
  enter() {
    if (this.mode !== "line" || !this.line) return false;
    this.endLine();
    return true;
  }

  /** @returns {boolean} whether there was something to give up */
  escape() {
    if (this.line) {
      this.line = null;
      this.tell();
      return true;
    }
    if (this.away) {
      this.set({ away: false });
      return true;
    }
    if (this.mode !== "scatter" && this.piece) {
      this.editor.noteAtPointer(null);
      this.set({ piece: null });
      return true;
    }
    return false;
  }

  cancel() {
    this.line = null;
    if (this.stroke) {
      this.stroke.edit.cancel();
      this.stroke = null;
    }
    this.editor.view.marks.draw("blocks", null);
    this.editor.showBrush(null);
  }

  // ---------------------------------------------------------------- lines

  get family() {
    return lineFamily(this.editor.kit, this.piece);
  }

  /** The pieces of the line as it would be with its next run going to `to`, or as it is settled. */
  piecesOf(to = null) {
    const { family, line } = this;
    if (!line || !family) return [];
    const pieces = this.round ? (to ? roundOf(family, line.start, to) : []) : lineOf(family, to ? { ...line, runs: [...line.runs, nextRun(family, line, to)] } : line);
    const { map, kit, options } = this.editor;
    const wall = aroundGates(map, kit, pieces);
    this.open = options.open ? openingsFor(map, kit, waysAcross(map, kit, wall), wall) : null;
    if (!this.open) return wall;
    const gone = new Set(this.open.gone);
    return [...wall.filter((p) => !gone.has(p)), ...this.open.made];
  }

  showLine(spot) {
    const { view, kit } = this.editor;
    const { x, z } = spot.ground;
    if (!this.line) {
      view.ghosts.clear();
      view.marks.draw("blocks", { lines: view.marks.ring(Math.floor(x) + 0.5, Math.floor(z) + 0.5, 0.35, [1, 0.85, 0.4, 1]), width: 2.5 });
      return;
    }
    const pieces = this.piecesOf([x, z]);
    kit.need(pieces.map((p) => p.piece));
    const going = this.makingWay(pieces);
    this.showGoing(going);
    const bad = badOnes(this.editor.map, kit, pieces.map((p) => ({ ...p, scale: 1 })), new Set(going.map((p) => p.id)));
    view.ghosts.show(pieces.map((p) => ({ ...p, scale: 1 })), { bad: (_, i) => bad.has(i) });
    this.editor.showBlocks(pieces.map((p) => ({ ...p, scale: 1 })), false);
    const cells = pieces.reduce((sum, p) => sum + (kit.piece(p.piece).lay?.length ?? 0), 0);
    const words = this.open?.openings.length ? openingWords(this.open).replace(/\.$/, "") : null;
    this.editor.say([`${cells} cells long`, words, going.length ? `${inWords(going)} will make way` : null].filter(Boolean).join(". "), { brief: true });
  }

  /** @param {[number, number] | null} to the last run ends here */
  endLine(to = null) {
    const { editor } = this;
    const pieces = this.piecesOf(to);
    this.line = null;
    editor.say((pieces.length && this.open && openingWords(this.open)) || "");
    editor.view.ghosts.clear();
    editor.view.marks.draw("blocks", null);
    this.showGoing([]);
    if (pieces.length && editor.canBuild()) {
      this.add(`draw ${editor.kit.piece(this.piece).name.replace(/, \d+ long$/, "").toLowerCase()}`, pieces);
      editor.used(this.piece);
    }
    this.tell();
  }

  // ---------------------------------------------------------------- scattering

  startScatter(spot) {
    const { editor } = this;
    const erase = takesAway(this, spot.shift || spot.alt);
    if (!erase && !this.mix.length) return editor.say("Choose what to scatter on the left first.");
    if (!editor.canBuild()) return;
    editor.say(null);
    const kinds = new Set(this.takesAll ? [] : this.mix.flatMap((id) => familyOf(editor.kit, id)));
    this.stroke = { edit: editor.doc.begin(erase ? "take plants and trees away" : "scatter pieces"), erase, kinds, seed: Math.floor(Math.random() * 1e9), last: null, n: 0 };
    this.scatterTo(spot);
  }

  scatterTo(spot) {
    const { stroke, editor, brush } = this;
    if (!stroke) return;
    const { x, z } = spot.earth;
    this.show(spot);
    if (stroke.last && Math.hypot(x - stroke.last[0], z - stroke.last[1]) < (stroke.erase ? 0.3 : brush.radius * 0.35)) return;
    const points = stroke.last ? strokePoints(stroke.last, [x, z], brush.radius) : [[x, z]];
    stroke.last = [x, z];
    const dirt = [];
    for (const [px, pz] of points) {
      if (stroke.erase) {
        const here = editor.map.pieces.filter((p) => !p.locked && (isNature(editor.kit, p) || stroke.kinds.has(p.piece)) && Math.hypot(p.x - px, p.z - pz) < brush.radius);
        const gone = stroke.kinds.size ? here.filter((p) => stroke.kinds.has(p.piece)) : here;
        stroke.took ||= gone.length > 0;
        stroke.others ||= here.length > gone.length;
        stroke.grown ||= paintedPlants(editor, px, pz, brush.radius);
        if (gone.length) dirt.push(removePieces(editor.map, gone.map((p) => p.id)));
        continue;
      }
      const pieces = this.mix.flatMap((id) => familyOf(editor.kit, id));
      const { dirty } = scatter(editor.map, {
        kit: editor.kit, pieces, shape: disc(px, pz, brush.radius), box: cellsBox(px - brush.radius, pz - brush.radius, px + brush.radius, pz + brush.radius), gap: brush.gap, keepOff: brush.gap * 0.85, density: brush.density * 0.5,
        scale: brush.big, turn: brush.turn, wet: pieces.every((id) => id.startsWith("reeds")), seed: stroke.seed + stroke.n++ * 7919,
      });
      dirt.push(dirty);
    }
    const all = mergeDirty(...dirt);
    if (all) stroke.edit.apply(all);
  }

  endScatter() {
    const { stroke, editor } = this;
    this.stroke = null;
    const done = stroke?.edit.done();
    if (done && !stroke.erase) this.mix.forEach((id) => editor.used(id));
    if (!stroke?.erase || stroke.took) return;
    // Nothing went: that has a reason, and a way.
    if (stroke.others) editor.say("None of these are in the mix, so they stay. Choose \"All that grows\" on the left to take them away too.", { time: 8000 });
    else if (stroke.grown) editor.say("This grass was painted. Take it away under Paint, Plants.", { time: 8000 });
  }

  /** `[` and `]` */
  resize(way) {
    if (this.mode !== "scatter") return false;
    this.brush.radius = Math.min(20, Math.max(1, this.brush.radius + way));
    this.tell();
    return true;
  }
}
