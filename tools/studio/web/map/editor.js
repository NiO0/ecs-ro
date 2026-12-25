/** The open map in the editor: what's chosen, which tool is in hand, and what the keys and menus do. The page around it is `app.js`. */

import { attempt } from "/shared/api.js";
import { menu, pick, remember, shortcuts } from "/shared/ui.js";
import { DIRECTIONS } from "/lib/level.js";
import { climbsOf, mergeDirty, moveDrawn, nearestDrawn, raisedAt, snapped, updatePiece } from "/lib/map/index.js";
import { liftPath, turnPath } from "./built.js";
import { allKeys, boxOf, canCopy, canMove, canRemove, copyOf, describe, find, freshGroup, isBuiltWay, isDrawn, isLocked, keyOf, kindOf, paste, pieceThumb, placeOf, put, remove, update, withGroups } from "./items.js";
import { moveGate, standsInWall } from "./gates.js";
import { Marking } from "./marking.js";
import { followPointer } from "./pointer.js";
import { PLACES, makeWay } from "./clearing.js";
import { drawnWay } from "./crossings.js";
import { paintedPlants } from "./takeaway.js";
import { Openings } from "./openings.js";
import { Reveal } from "./reveal.js";
import { EdgeBrush } from "./tools/edges.js";
import { GroundTool } from "./tools/ground.js";
import { Handles, groundOf } from "./tools/handles.js";
import { Grips } from "./tools/grips.js";
import { PaintTool } from "./tools/paint.js";
import { PathsTool } from "./tools/paths.js";
import { Pencil } from "./tools/pencil.js";
import { PeopleTool } from "./tools/people.js";
import { PiecesTool } from "./tools/pieces.js";
import { SelectTool, putGate, turnAbout, waterUnder } from "./tools/select.js";
import { WalkTool } from "./tools/walk.js";
import { WaterTool } from "./tools/water.js";
import { HEIGHTS } from "./people.js";
import { pickArrival } from "./warps.js";

/** What was copied, for any map of this page. */
let clipboard = null;

/** A thing longer than this isn't shown whole when a place on it is meant. */
const LONG = 12;
/** Milliseconds from which a change takes a good part of a frame. */
const HEAVY = 7;

export class Editor {
  /** @param {{doc: import("./document.js").MapDoc, catalog: object, view: import("./view/view.js").MapView, say: (text: string | null, o?: object) => void}} o */
  constructor({ doc, catalog, view }) {
    Object.assign(this, { doc, catalog, view });
    this.map = doc.map;
    this.live = doc.live;
    this.kit = doc.kit;
    /** Keys of what's chosen, see `items.js`. @type {Set<string>} */
    this.selection = new Set();
    this.hover = null;
    this.spot = null;
    this.walking = null;
    /** Pieces go on whole cells unless Alt is held. */
    this.snap = remember.get("map.snap", true);
    /** `clear`: what's in the way of new water, cliffs, paths and houses goes, see `clearing.js`. */
    this.options = { names: true, grid: false, walk: false, low: false, clear: true, open: true, heights: false, layoutHeights: true, ...remember.get("map.options", {}) };
    this.listeners = new Map();
    this.marking = new Marking(this);
    this.edges = new EdgeBrush(this);
    this.handles = new Handles(this);
    this.pencil = new Pencil(this);
    this.grips = new Grips(this);
    this.openings = new Openings(this);
    this.tools = Object.fromEntries([new SelectTool(this), new GroundTool(this), new PathsTool(this), new PaintTool(this), new WaterTool(this), new PiecesTool(this), new PeopleTool(this), new WalkTool(this)].map((t) => [t.id, t]));
    this.tool = this.tools.select;
    this.pointer = followPointer(this, view.host);
    // While something is being drawn, undo is about that and not about what was done before.
    const undo = doc.history.undo.bind(doc.history);
    doc.history.undo = () => {
      if (this.tool.unfinished || this.tool.points?.length) return Boolean(this.tool.back());
      return doc.editing && this.pointer.abort() ? true : undo();
    };
    this.off = [doc.on("edit", (event) => this.edited(event)), doc.on("replaced", () => this.select([])), view.stage.onFrame((dt) => this.frame(dt))];
    /** Whether this frame is for painting, and whether the hand's work took long in it. */
    this.painting = false;
    this.heavy = false;
    /** Whether a frame is being worked on, and whether something large was changed between two of them, as by a key. */
    this.within = false;
    this.between = false;
    this.first = false;
    this.due = new Set(["marks", "places", "problems", "lists"]);
    this.dueAt = { places: 0, problems: 0, lists: 0, minimap: 0, walk: 0 };
    this.found = [];
    this.reveal = new Reveal(this);
  }

  /** @param {"kit" | "blender" | "palette" | "select" | "tool" | "edit" | "problems" | "lists" | "minimap" | "say" | "options" | "mode" | "panel" | "catalog" | "spot" | "shown"} what `kit`: own pieces came, changed or went; `blender`: something about Blender and them (`blender.js`); `palette`: a kind of pieces is wanted there; `shown`: what's drawn over the map may have changed by itself */
  on(what, listener) {
    if (!this.listeners.has(what)) this.listeners.set(what, new Set());
    this.listeners.get(what).add(listener);
    return () => this.listeners.get(what).delete(listener);
  }
  tell(what, event) {
    for (const listener of [...(this.listeners.get(what) ?? [])]) listener(event);
  }

  /** A line for the status bar. `brief`: until the pointer moves on. */
  say(text, options = {}) {
    this.tell("say", { text, ...options });
  }
  showHint() {
    this.tell("say", { hint: this.tool.hint });
  }
  /** A few words beside the pointer, for some seconds. */
  noteAtPointer(text) {
    this.marking.note(text);
  }
  showPanel(id) {
    this.tell("panel", id);
  }

  // ---------------------------------------------------------------- keeping up with edits

  edited({ changes, dirty, how, took }) {
    if (!this.within && took > HEAVY) this.between = true;
    if (changes) {
      this.view.apply(changes, dirty);
      if (changes.rest || changes.all || changes.walk || !dirty) this.view.refreshLevel(this.catalog);
    }
    this.spot?.forget();
    if (how !== "edit") {
      for (const key of [...this.selection]) if (!find(this.map, key)) this.selection.delete(key);
      if (this.hover && !find(this.map, this.hover)) this.hover = null;
    }
    this.soon("marks", 0);
    this.soon("places", 0);
    this.soon("lists", 150);
    this.soon("problems", 500);
    if (changes && (dirty || how !== "edit")) this.soon("minimap", 250);
    if (changes?.walk || changes?.all || changes?.rest || how !== "edit") this.soon("walk", 120);
    if (changes?.rest || changes?.all) this.soon("heights", 60);
    this.tell("edit", { changes, how });
  }

  /** Asks for something to be worked out again, once however often it's asked for. */
  soon(what, wait) {
    if (this.due.has(what)) return;
    this.due.add(what);
    this.dueAt[what] = performance.now() + wait;
  }

  /** At the beginning of a frame: whether it's for painting what's still owed. See {@link work}. */
  begin() {
    this.within = true;
    this.painting = !this.between && this.heavy && Boolean(this.live.owes);
    // What a key has changed is shown first. It's painted in the frame after that, and what isn't on the map waits too.
    this.first = this.between;
    this.heavy = this.between;
    this.between = false;
  }
  /**
   * Does what the hand asks for. When that alone takes a good part of a frame, the painting it leaves for later waits for the next one, and the
   * hand for the one after that: both in one frame would be seen as a jerk. @param {() => void} run
   */
  work(run) {
    const start = performance.now();
    run();
    if (performance.now() - start > HEAVY) this.heavy = true;
  }

  frame() {
    const { live } = this;
    if (live.owes && !this.heavy) this.view.settle({ ms: this.painting ? 9 : 6, near: this.spot && [this.spot.earth.x, this.spot.earth.z] });
    const now = performance.now();
    const ready = (what) => this.due.has(what) && (!this.first || what === "marks" || what === "places") && now >= (this.dueAt[what] ?? 0) && this.due.delete(what);
    if (ready("marks")) this.marking.chosen();
    if (ready("places")) {
      this.marking.places();
      this.marking.grid();
    }
    if (ready("walk")) this.marking.walkable(this.walkShown);
    if (ready("heights") || this.heightsShown !== this.marking.heightsOn) this.marking.heights(this.heightsShown);
    if (ready("lists")) this.tell("lists");
    if (ready("minimap")) this.tell("minimap");
    // Not in the middle of a stroke: it takes a few milliseconds.
    if (!this.doc.editing && ready("problems")) this.checkNow();
    this.within = false;
  }

  checkNow() {
    this.found = this.doc.problems(this.catalog);
    this.tell("problems", this.found);
    return this.found;
  }

  setCatalog(catalog) {
    this.catalog = catalog;
    this.view.refreshLevel(catalog);
    this.soon("problems", 0);
    this.soon("lists", 0);
    this.tell("catalog");
  }

  levelName(ref) {
    if (ref === this.doc.ref) return this.map.name;
    return this.catalog.levels.find((l) => l.ref === ref)?.name ?? ref.split("/").at(-1).replace(".level.ron", "");
  }

  // ---------------------------------------------------------------- tools and ways of looking

  /** `pressing`: in the middle of a press, that the next tool goes on with. */
  setTool(id, { pressing = false } = {}) {
    const next = this.tools[id];
    if (!next || next === this.tool) return;
    const { walkShown } = this;
    if (!pressing) this.pointer.abort();
    this.say(null);
    this.tool.stop?.();
    this.tool = next;
    this.setHover(null);
    this.view.host.dataset.cursor = "";
    this.view.host.dataset.tool = id;
    // What was chosen isn't what this tool is about: Delete or R must not reach it.
    if (id !== "select") this.select([]);
    next.start?.();
    if (walkShown !== this.walkShown) this.showWalkable();
    this.tell("tool", id);
    this.tell("shown");
    this.showHint();
    if (this.spot) next.move?.(this.spot);
  }

  setMode(mode) {
    this.view.rig.setMode(mode);
    this.showLow();
    this.view.stage.wake();
    this.soon("places", 0);
    this.tell("mode", mode);
    this.tell("shown");
  }

  setOption(name, on) {
    this.options[name] = on;
    remember.set("map.options", this.options);
    if (name === "walk") this.showWalkable();
    this.showLow();
    this.soon("places", 0);
    this.view.stage.wake();
    this.tell("options");
  }
  setSnap(on) {
    this.snap = on;
    remember.set("map.snap", on);
    this.tell("options");
  }

  /** Tall things cut off, except where the view is to be as in the game. */
  showLow() {
    const on = Boolean(this.options.low) && !this.walking && this.view.rig.mode !== "game" && !this.doc.isLevel;
    if (on !== this.view.things.low) this.view.things.cut(on);
  }

  /** The ground coloured by its height, with numbers: by its switch, and while blocks are laid out unless that was switched off. */
  get heightsShown() {
    if (this.walking || this.doc.isLevel || this.view.rig.mode === "game") return false;
    return this.options.heights || (this.layingOut && this.options.layoutHeights);
  }
  get layingOut() {
    return this.tool.id === "ground" && this.tool.mode === "layout";
  }
  switchHeights() {
    const on = !this.heightsShown;
    if (this.view.rig.mode === "game") return this.say("The Game view shows the map as players see it. Heights are shown in Build and Top.");
    this.options.layoutHeights = on || !this.layingOut ? this.options.layoutHeights || on : false;
    this.setOption("heights", on && !this.layingOut);
  }

  get walkShown() {
    return !this.walking && (this.options.walk || this.tool.id === "walk");
  }
  showWalkable() {
    this.marking.walkable(this.walkShown);
    this.tell("options");
  }
  whyBlocked(cell) {
    return this.marking.why(cell);
  }

  showBrush(at, options) {
    this.marking.brush(at, options);
  }
  showBlocks(pieces, bad) {
    this.marking.blocks(pieces, bad);
  }
  showMarks() {
    this.soon("marks", 0);
    this.view.stage.wake();
  }

  /** Whether the ground and pieces can be changed: not in levels made in Blender. */
  canBuild() {
    if (!this.doc.isLevel) return true;
    this.say("The scenery of this level was made in Blender. Here you can change its people, monsters, warps and lamps.", { time: 7000 });
    return false;
  }

  // ---------------------------------------------------------------- choosing

  /** What's under the pointer, as a key. */
  thingAt(spot) {
    const { map, view } = this;
    const { x, y, hit } = spot;
    const label = view.labels.under(x, y);
    if (label) return keyOf(label);
    if (hit?.thing) return keyOf(hit.thing);
    // Someone chosen shows through what stands before them, and can be dragged out from behind it.
    for (const key of this.selection) {
      if (!["npcs", "player_spawn"].includes(kindOf(key))) continue;
      const place = placeOf(this.map, key);
      const at = [place.x, view.heightAt(place.x, place.z), place.z];
      const [feet, head] = [view.stage.toPage(...at), view.stage.toPage(at[0], at[1] + HEIGHTS.head, at[2])];
      if (feet && head && Math.abs(x - feet.x) < (feet.y - head.y) * 0.35 && y < feet.y && y > head.y) return key;
    }
    if (spot.off) return null;
    const { cell, earth } = spot;
    const warp = map.warps.find((w) => w.cell[0] === cell[0] && w.cell[1] === cell[1]);
    if (warp) return `warps ${warp.uid}`;
    const { ground } = spot;
    const way = raisedAt(map, ground.x, ground.z);
    if (way) return `${way.list} ${way.id}`;
    const water = waterUnder(map, earth);
    const ramp = !water && map.ramps.findLast((r) => {
      if (r.kind === "stone") return false;
      const [dx, dz] = [r.to[0] - r.from[0], r.to[1] - r.from[1]];
      const long = Math.hypot(dx, dz) || 1;
      const [px, pz] = [ground.x - r.from[0], ground.z - r.from[1]];
      const along = (px * dx + pz * dz) / long;
      return along > -0.3 && along < long + 0.3 && Math.abs(px * dz - pz * dx) / long < r.width / 2;
    });
    if (ramp) return `ramps ${ramp.id}`;
    const fence = this.pencil.through(spot);
    if (fence) return `drawn ${fence}`;
    const drawn = nearestDrawn(map, ground.x, ground.z, 0);
    if (drawn) return `${drawn.list} ${drawn.id}`;
    return water ? `water ${water.id}` : null;
  }

  wholeGroup(keys) {
    return withGroups(this.map, keys);
  }

  /** What a box can choose: what stands on the map. */
  selectable() {
    const { map } = this;
    return allKeys(map, ["pieces", "npcs", "spawners", "warps", "lamps", "roads", "drawn", "raised", "ramps", "falls", "player_spawn"]).filter((k) => !find(map, k).hidden && !isLocked(map, k));
  }

  /** @param {string[]} keys @param {{add?: boolean, toggle?: boolean, alone?: boolean, quiet?: boolean}} [o] `alone`: without the rest of its group */
  select(keys, { add = false, toggle = false, alone = false, quiet = false } = {}) {
    const all = (alone ? keys : this.wholeGroup(keys)).filter((k) => find(this.map, k));
    const next = add || toggle ? new Set(this.selection) : new Set();
    const gone = toggle && all.length > 0 && all.every((k) => next.has(k));
    for (const key of all) gone ? next.delete(key) : next.add(key);
    if (next.size === this.selection.size && [...next].every((k) => this.selection.has(k))) return;
    this.selection = next;
    this.showMarks();
    this.tell("select", { quiet });
  }

  setHover(key) {
    if (key === this.hover) return;
    this.hover = key;
    this.showMarks();
  }

  nameOf(keys) {
    if (keys.length !== 1) return `${keys.length} things`;
    return describe(this.map, this.kit, this.catalog, keys[0]).name;
  }

  showSpot(spot) {
    this.spot = spot ?? null;
    this.tell("spot", spot);
  }

  /** Brings something into view. */
  /**
   * Brings things into view, or everything. `cell`: the place on them that's meant. Of a long wall or path only what's about that place is shown.
   * @param {string[]} [keys] @param {{cell?: [number, number]}} [o]
   */
  look(keys = [...this.selection], { cell } = {}) {
    let boxes = keys.map((k) => boxOf(this.map, this.kit, k)).filter(Boolean);
    if (cell && boxes.every((b) => Math.max(b.x1 - b.x0, b.z1 - b.z0) > LONG)) boxes = [{ x0: cell[0] - LONG / 2, x1: cell[0] + 1 + LONG / 2, z0: cell[1] - LONG / 2, z1: cell[1] + 1 + LONG / 2 }];
    const { min: [x0, z0], size: [w, d] } = this.map.grid;
    if (!boxes.length) boxes.push({ x0, z0, x1: x0 + w, z1: z0 + d });
    this.view.rig.frame(boxes.reduce((a, b) => ({ x0: Math.min(a.x0, b.x0), z0: Math.min(a.z0, b.z0), x1: Math.max(a.x1, b.x1), z1: Math.max(a.z1, b.z1) })), keys.length ? { room: 2.2, least: 13 } : {});
    this.view.stage.wake();
  }

  // ---------------------------------------------------------------- what can be done with what's chosen

  get chosenPieces() {
    return [...this.selection].filter((k) => kindOf(k) === "pieces").map((k) => find(this.map, k)).filter(Boolean);
  }

  /** Changes every chosen piece. @param {(piece: object) => object | null} how gives its new fields */
  changePieces(label, how, options) {
    const pieces = this.chosenPieces.filter((p) => !p.locked);
    if (!pieces.length) return;
    this.doc.change(label, (map) => mergeDirty(...pieces.map((p) => {
      const fields = how(p);
      return fields && updatePiece(map, p.id, fields);
    })), options);
  }

  turn(by) {
    const { tool, map, selection } = this;
    if (tool.id === "pieces" && tool.piece) return tool.turn(by);
    const keys = [...selection].filter((k) => canMove(map, k));
    if (!keys.length) return false;
    // Across its wall it would only stand in the way.
    const inWall = keys.length === 1 && kindOf(keys[0]) === "pieces" && standsInWall(map, this.kit, find(map, keys[0]));
    if (inWall && Math.abs(by) === 90) by = 180;
    const places = keys.map((k) => placeOf(map, k));
    const middle = { x: (Math.min(...places.map((p) => p.x)) + Math.max(...places.map((p) => p.x))) / 2, z: (Math.min(...places.map((p) => p.z)) + Math.max(...places.map((p) => p.z))) / 2 };
    this.doc.change(`turn ${this.nameOf(keys)}`, () => mergeDirty(...keys.map((key, i) => {
      const thing = find(map, key);
      const kind = kindOf(key);
      const to = keys.length > 1 ? turnAbout(places[i], middle, by) : places[i];
      if (kind === "npcs") {
        const way = Math.sign(by) * (Math.abs(by) >= 90 ? 2 : 1);
        // The list goes round clockwise as seen from above, turns the other way.
        thing.facing = DIRECTIONS[(DIRECTIONS.indexOf(thing.facing) - way + 16) % 8];
        return keys.length > 1 ? put(map, key, to) : null;
      }
      if (isDrawn(key)) {
        const { x0, z0, x1, z1 } = boxOf(map, this.kit, key);
        const about = keys.length > 1 ? middle : { x: (x0 + x1) / 2, z: (z0 + z1) / 2 };
        return moveDrawn(map, kind, thing.id, ([x, z]) => {
          const next = turnAbout({ x, z }, about, by);
          return [next.x, next.z];
        });
      }
      if (isBuiltWay(key)) {
        // Only by quarters, about a place on its own grid.
        if (Math.abs(by) < 45) return null;
        const at = places[i];
        const [x, z] = keys.length > 1 ? [middle.x, middle.z] : ((box) => [(box.x0 + box.x1) / 2, (box.z0 + box.z1) / 2])(boxOf(map, this.kit, key));
        return turnPath(map, thing.id, { x: at.x + Math.round(x - at.x), z: at.z + Math.round(z - at.z) }, Math.round(by / 90) || Math.sign(by));
      }
      if (kind !== "pieces" && kind !== "falls") return keys.length > 1 ? put(map, key, to) : null;
      const yaw = (((thing.yaw + by) % 360) + 360) % 360;
      const fits = kind === "pieces" && this.snap && !inWall && keys.length === 1 && yaw % 90 === 0 && thing.scale === 1 ? snapped(this.kit, { piece: thing.piece, ...to, yaw }) : to;
      return put(map, key, { ...fits, yaw });
    })), { group: `turn ${keys.join()}` });
    return true;
  }

  /** Moves by cells, as seen from the camera. */
  nudge(right, away) {
    const keys = [...this.selection].filter((k) => canMove(this.map, k));
    if (!keys.length) return false;
    const a = (Math.round(this.view.rig.goal.yaw / 90) * Math.PI) / 2;
    const dx = Math.round(right * Math.cos(a) - away * Math.sin(a));
    const dz = Math.round(-right * Math.sin(a) - away * Math.cos(a));
    const gate = keys.length === 1 && this.snap && kindOf(keys[0]) === "pieces" ? find(this.map, keys[0]) : null;
    if (gate && standsInWall(this.map, this.kit, gate)) {
      // Along the wall it goes to the next place that fits.
      for (let n = 1; n <= 4; n++) {
        const into = moveGate(this.map, this.kit, gate, { x: gate.x + dx * n, z: gate.z + dz * n });
        if (!into || into.locked || (into.x === gate.x && into.z === gate.z)) continue;
        if (Math.sign(into.x - gate.x) !== dx || Math.sign(into.z - gate.z) !== dz) break;
        this.doc.change(`move ${this.nameOf(keys)}`, (map) => putGate(map, keys[0], into), { group: `nudge ${keys.join()}` });
        return true;
      }
    }
    this.doc.change(`move ${this.nameOf(keys)}`, (map) => mergeDirty(...keys.map((k) => {
      const at = placeOf(map, k);
      return put(map, k, { x: at.x + dx, z: at.z + dz });
    })), { group: `nudge ${keys.join()}` });
    return true;
  }

  /** What a path has built by itself under the pointer: "bridge", "jetty", "stairs", or null. The ramps of dirt paths are just the path. */
  builtAt(spot) {
    if (spot?.built) return /jetty/.test(spot.built.piece) ? "jetty" : "bridge";
    if (!spot || spot.off || !spot.thing?.startsWith("roads ")) return null;
    const { x, z } = spot.ground;
    const under = ({ from: [ax, az], to: [bx, bz], width }) => {
      const long = Math.hypot(bx - ax, bz - az) || 1;
      const [dx, dz] = [(bx - ax) / long, (bz - az) / long];
      const along = (x - ax) * dx + (z - az) * dz;
      return along >= 0 && along <= long && Math.abs((x - ax) * dz - (z - az) * dx) <= width / 2;
    };
    return climbsOf(this.map).some((c) => c.climb === "stairs" && `roads ${c.by}` === spot.thing && under(c)) ? "stairs" : null;
  }

  /**
   * Whether somebody wants to move or remove something that's built by itself, without what it belongs to. Says how it goes, then.
   * @param {import("./pointer.js").Spot | null} spot @param {"move" | "remove"} what
   */
  refuses(spot, what) {
    const it = this.builtAt(spot);
    if (!it) return false;
    const many = it === "stairs";
    this.say(what === "move" ? `${many ? "These stairs belong" : `This ${it} belongs`} to the path. Move the path, and ${many ? "they move" : "it moves"} too.`
      : `${many ? "These stairs belong" : `This ${it} belongs`} to the path, and only ${many ? "go" : "goes"} with it. To delete the path, point at it beside the ${it}.`, { time: 7000 });
    return true;
  }

  remove() {
    const keys = [...this.selection];
    const can = keys.filter((k) => canRemove(this.map, k));
    if (!keys.length) return false;
    if (!can.length) {
      this.say(kindOf(keys[0]) === "player_spawn" ? "Every map needs a place where the player starts. Drag it somewhere else." : "It's locked. Unlock it first (L).");
      return true;
    }
    this.doc.change(`delete ${this.nameOf(can)}`, (map) => remove(map, can));
    this.select([]);
    this.tell("select", {});
    return true;
  }

  copy() {
    const copies = copyOf(this.map, [...this.selection]);
    if (!copies.length) return false;
    const places = [...this.selection].filter(canCopy).map((k) => placeOf(this.map, k));
    clipboard = { copies, from: { x: Math.round(places.reduce((s, p) => s + p.x, 0) / places.length), z: Math.round(places.reduce((s, p) => s + p.z, 0) / places.length) } };
    this.say(copies.length === 1 ? "Copied. Ctrl+V puts it where the pointer is." : `Copied ${copies.length} things. Ctrl+V puts them where the pointer is.`);
    return true;
  }
  cut() {
    if (!this.copy()) return false;
    return this.remove();
  }
  get canPaste() {
    return Boolean(clipboard);
  }
  paste(at = this.spot?.ground) {
    if (!clipboard) return false;
    const to = at ?? { x: this.view.rig.goal.x, z: this.view.rig.goal.z };
    // Blender's levels take people and lamps, but no pieces.
    const copies = this.doc.isLevel ? clipboard.copies.filter((c) => !["pieces", "falls", "raised", "ramps", "roads", "drawn"].includes(c.kind)) : clipboard.copies;
    if (!copies.length) return this.canBuild();
    this.kit.need(copies.filter((c) => c.kind === "pieces").map((c) => c.thing.piece));
    const { keys } = this.doc.change(copies.length === 1 ? "paste" : `paste ${copies.length} things`, (map) => paste(map, copies, Math.round(to.x - clipboard.from.x), Math.round(to.z - clipboard.from.z)));
    this.setTool("select");
    this.select(keys);
    return true;
  }
  duplicate() {
    const copies = copyOf(this.map, [...this.selection]);
    if (!copies.length) return false;
    const { keys } = this.doc.change(`duplicate ${this.nameOf([...this.selection])}`, (map) => {
      const [only] = copies.length === 1 ? this.selection : [];
      if (only && (isBuiltWay(only) || isDrawn(only))) {
        // Beside it, not on it.
        const { x0, z0, x1, z1 } = boxOf(map, this.kit, only);
        return x1 - x0 < z1 - z0 ? paste(map, copies, Math.ceil(x1 - x0) + 2, 0) : paste(map, copies, 0, Math.ceil(z1 - z0) + 2);
      }
      const wide = Math.max(1, ...this.chosenPieces.map((p) => Math.ceil(this.kit.piece(p.piece).cells[0] * p.scale)));
      return paste(map, copies, copies.length === 1 ? wide : 2, copies.length === 1 ? 0 : 2);
    });
    this.select(keys);
    return true;
  }

  group() {
    const pieces = this.chosenPieces;
    if (pieces.length < 2) return this.say("Choose two or more pieces to group them.");
    const id = freshGroup(this.map);
    this.changePieces("group", () => ({ group: id }));
    this.say(`${pieces.length} pieces are one group now: they're chosen and moved together. A double click still chooses one alone.`, { time: 6000 });
  }
  ungroup() {
    this.changePieces("ungroup", (p) => (p.group ? { group: undefined } : null));
  }
  lock() {
    const pieces = this.chosenPieces;
    if (!pieces.length) return;
    const on = !pieces.every((p) => p.locked);
    this.doc.change(on ? "lock" : "unlock", (map) => mergeDirty(...pieces.map((p) => updatePiece(map, p.id, { locked: on || undefined }))));
    this.say(on ? "Locked: it can't be moved or deleted until you unlock it." : "Unlocked.");
  }
  hide() {
    const pieces = this.chosenPieces;
    if (!pieces.length) return;
    const on = !pieces.every((p) => p.hidden);
    this.doc.change(on ? "hide" : "show", (map) => mergeDirty(...pieces.map((p) => updatePiece(map, p.id, { hidden: on || undefined }))));
    this.say(on ? "Hidden here in the editor. The game still shows it; bring it back with the eye in the list of things." : null);
  }
  toGround() {
    this.changePieces("put on the ground", (p) => (p.y === null ? null : { y: null }));
  }
  vary() {
    this.changePieces("vary turn and size", () => ({ yaw: Math.floor(Math.random() * 72) * 5, scale: Math.round((0.85 + Math.random() * 0.35) * 100) / 100 }));
  }

  async replace() {
    const [first] = this.chosenPieces;
    if (!first) return;
    const id = await pick({ title: "Replace with", items: this.kit.catalog.pieces.filter((p) => !p.gone).map((p) => ({ id: p.id, name: p.name, group: p.category, tags: p.tags, thumb: pieceThumb(p) })), value: first.piece });
    if (!id || (this.chosenPieces.length === 1 && id === first.piece)) return;
    await this.kit.need([id]);
    this.changePieces(`replace with ${this.kit.piece(id).name.toLowerCase()}`, () => ({ piece: id }));
    this.used(id);
  }

  selectAlike() {
    const kinds = new Set([...this.selection].map((k) => (kindOf(k) === "pieces" ? find(this.map, k)?.piece : kindOf(k))));
    this.select(this.selectable().filter((k) => kinds.has(kindOf(k) === "pieces" ? find(this.map, k).piece : kindOf(k))), { alone: true });
  }

  /** Remembers which pieces are used, for the palette. */
  used(id) {
    const last = remember.get("map.recent", []);
    remember.set("map.recent", [id, ...last.filter((p) => p !== id)].slice(0, 16));
    this.tell("recent");
  }

  /** Changes fields of one thing. */
  set(key, fields, label, { live = false } = {}) {
    if (!find(this.map, key)) return;
    // A wider path may come to run through trees.
    const id = key.slice(key.indexOf(" ") + 1);
    const ground = isBuiltWay(key) ? groundOf(id) : isDrawn(key) ? (map, kit) => PLACES.shape(drawnWay(kindOf(key), find(map, key)).clear)(map, kit) : null;
    const clear = ground ? makeWay(this, ground, "in the way") : () => null;
    this.doc.change(label ?? `change ${this.nameOf([key])}`, (map) => mergeDirty(update(map, key, fields), clear()), { group: `${key} ${Object.keys(fields)}` });
    if (!live) this.doc.history.seal();
  }

  /** Lifts a raised path, with what branches off it. @returns {boolean} whether it moved */
  liftPath(key, amount, { live = false } = {}) {
    const made = this.doc.change(amount > 0 ? "lift the path" : "lower the path", (map) => liftPath(map, key.slice(7), amount), { group: `lift ${key}` });
    if (!live) this.doc.history.seal();
    return Boolean(made);
  }
  /** Brings its first point to a height over the ground there. */
  liftTo(key, height, options) {
    const { points: [p] } = find(this.map, key);
    return this.liftPath(key, Math.round((this.view.groundAt(p.x, p.z) + height - p.y) * 100) / 100, options);
  }

  // ---------------------------------------------------------------- warps

  /** Asks where a warp leads, and offers the way back. */
  async askWarp(key) {
    const warp = find(this.map, key);
    if (!warp) return;
    const found = await pickArrival(this, warp);
    if (!found || !find(this.map, key)) return;
    this.set(key, { to: found.to, spawn: found.spawn }, "set where the warp leads");
    if (found.back) await attempt(() => this.addWayBack(key), "Couldn't make the way back");
  }

  putWarp(cell) {
    return this.tools.people.warpAt(cell);
  }

  /** Puts a warp to this map into the level another one leads to. */
  async addWayBack(key) {
    const { makeWayBack } = await import("./warps.js");
    await makeWayBack(this, find(this.map, key));
  }

  // ---------------------------------------------------------------- the menu under the pointer

  context(spot, event) {
    if (this.walking) return;
    if (this.tool.id !== "select" && this.tool.escape?.()) return;
    this.openings.hide();
    if (this.handles.context(spot, event) || (spot.x !== undefined && this.grips.context(spot, event))) return;
    const key = spot.thing;
    if (key && !this.selection.has(key)) this.select([key]);
    const { selection, map, doc } = this;
    const pieces = key ? this.chosenPieces : [];
    // What they all are, if it's one model.
    const model = pieces.length > 0 && pieces.every((p) => p.piece === pieces[0].piece) ? this.kit.piece(pieces[0].piece) : null;
    const kinds = new Set([...selection].map(kindOf));
    const water = kinds.size === 1 && kinds.has("water");
    const { cell, ground } = spot;
    const inside = this.live.grid.index(...cell) >= 0;
    const path = selection.size === 1 && kinds.has("raised");
    const line = selection.size === 1 && key && isDrawn(key);
    if ((path || line) && this.tool.id !== "select" && this.tool.id !== "paths") this.setTool("select");
    menu(event, [
      key && { heading: this.nameOf([...selection]) },
      path && { label: "Make a platform here", icon: "platform", run: () => this.handles.platformAt(ground) },
      path && { label: "Add a point here", icon: "plus", run: () => this.handles.addPoint(ground) },
      key && !water && { label: "Turn", icon: "rotate", keys: "R", run: () => this.turn(kinds.has("npcs") ? 45 : 90) },
      key && [...selection].some(canCopy) && { label: "Duplicate", icon: "copy", keys: "Ctrl+D", run: () => this.duplicate() },
      key && [...selection].some(canCopy) && { label: "Copy", icon: "copy", keys: "Ctrl+C", run: () => this.copy() },
      pieces.length > 0 && { label: "Replace with...", icon: "refresh", run: () => void this.replace() },
      model?.own && !model.gone && { label: "Open in Blender", icon: "blender", run: () => void this.blender.open(model.source) },
      model && !model.gone && { label: "Make a variant in Blender...", icon: model.own ? "copy" : "blender", run: () => void this.blender.variant(model, { ids: pieces.filter((p) => !p.locked).map((p) => p.id) }) },
      pieces.length > 1 && { label: "Group", icon: "group", keys: "Ctrl+G", run: () => this.group() },
      pieces.some((p) => p.group) && { label: "Ungroup", icon: "group", keys: "Ctrl+Shift+G", run: () => this.ungroup() },
      pieces.some((p) => p.y !== null) && { label: "Put on the ground", icon: "flat", run: () => this.toGround() },
      pieces.length > 0 && { label: pieces.every((p) => p.locked) ? "Unlock" : "Lock", icon: pieces.every((p) => p.locked) ? "unlock" : "lock", keys: "L", run: () => this.lock() },
      pieces.length > 0 && { label: "Hide in the editor", icon: "eye-off", keys: "H", run: () => this.hide() },
      key && !water && { label: "Choose all like this", icon: "select", run: () => this.selectAlike() },
      kinds.has("npcs") && selection.size === 1 && find(map, key).dialogue && { label: "Open the conversation", icon: "speech", run: () => this.openDialogue(find(map, key).dialogue) },
      key && !kinds.has("player_spawn") && { label: "Delete", icon: "trash", keys: "Del", danger: true, run: () => this.remove() },
      key && "-",
      !key && inside && !doc.isLevel && paintedPlants(this, ground.x, ground.z, 1) && { label: "Take grass away...", icon: "eraser", run: () => this.takeGrass() },
      this.canPaste && { label: "Paste here", icon: "paste", keys: "Ctrl+V", run: () => this.paste(ground) },
      inside && { label: "The player starts here", icon: "target", run: () => doc.change("move the player's start", (m) => void (m.player_spawn = cell)) },
      inside && { label: "Walk around from here", icon: "steps", run: () => this.tell("walk", cell) },
      inside && { label: "Play from here", icon: "play", keys: "F5", run: () => this.tell("play", cell) },
    ]);
  }

  /** The brush that takes painted grass and flowers away. */
  takeGrass() {
    this.setTool("paint");
    this.tools.paint.set({ mode: "plants", plant: "meadow" });
    this.tools.paint.set({ away: true });
  }

  openDialogue(id) {
    open(`/story/?file=${encodeURIComponent(`assets/npcs/${id}.dialogue.ron`)}`, "studio-story");
  }

  takesArrows() {
    return ["select", "pieces"].includes(this.tool.id) && [...this.selection].some((k) => canMove(this.map, k));
  }

  // ---------------------------------------------------------------- keys

  addShortcuts() {
    const usable = () => !this.walking;
    const add = (keys, label, group, run, more = {}) => shortcuts.add({ keys, label, group, run, when: usable, ...more });
    const CHOSEN = "What's chosen";
    add(["R"], "Turn by a quarter", CHOSEN, () => this.turn(90));
    add(["Shift+R"], "Turn a little", CHOSEN, () => this.turn(15), { repeat: true });
    add(["Del", "Backspace"], "Delete", CHOSEN, () => this.tool.back?.() || this.remove());
    add("Ctrl+D", "Duplicate", CHOSEN, () => this.duplicate());
    add("Ctrl+C", "Copy", CHOSEN, () => this.copy());
    add("Ctrl+X", "Cut", CHOSEN, () => this.cut());
    add("Ctrl+V", "Paste at the pointer", CHOSEN, () => this.paste());
    add("Ctrl+G", "Group", CHOSEN, () => this.group());
    add("Ctrl+Shift+G", "Ungroup", CHOSEN, () => this.ungroup());
    add("Ctrl+A", "Choose everything", CHOSEN, () => (this.setTool("select"), this.select(this.selectable())));
    add("L", "Lock or unlock", CHOSEN, () => this.lock());
    add("H", "Hide in the editor", CHOSEN, () => this.hide());
    for (const [key, right, away] of [["Left", -1, 0], ["Right", 1, 0], ["Up", 0, 1], ["Down", 0, -1]]) {
      shortcuts.add({ keys: key, label: key === "Left" ? "Move by a cell (arrow keys)" : undefined, group: CHOSEN, repeat: true, when: () => usable() && this.takesArrows(), run: () => this.nudge(right, away) });
    }
    add("[", "Smaller brush", "Brushes", () => this.tool.resize?.(-1) ?? false, { repeat: true });
    add("]", "Bigger brush", "Brushes", () => this.tool.resize?.(1) ?? false, { repeat: true });
    add("Enter", "Finish a line, a path or a stream", "Brushes", () => this.tool.enter?.() || false);
    const DRAW = "Draw paths, fences and walls";
    shortcuts.describe(DRAW, "Drag", "Draw freely; or click from corner to corner");
    shortcuts.describe(DRAW, "Shift", "Straight runs, on the cells");
    shortcuts.describe(DRAW, "Wheel", "While the button is down: wider or narrower, higher or lower");
    shortcuts.describe(DRAW, "Alt drag", "Take a part away");
    shortcuts.describe(DRAW, "Del", "Take away the bend or the thing under the pointer");
    const GROUND = "Ground";
    const lift = (way, small) => (e) => {
      if (this.doc.isLevel || (e.key === "*" && e.code !== "BracketRight")) return false;
      const { ground } = this.tools;
      const path = this.pathToLift();
      if (path) return this.liftByKey(path, way * ground.layout.step);
      if (this.tool !== ground) return void this.say("Point at a raised path to lift it. For the ground, take the Ground tool (2).");
      ground.layout.lift(way, { small });
      // On some keyboards + needs Shift, so with these keys Shift can't mean anything.
      if (!small && e.shiftKey && !/^[+=]$/.test(e.key)) this.say("+ and − move the whole block. For only what's under the brush, press Shift and Page Up or Page Down.");
    };
    add(["Page Up", "+", "=", "*"], "Lift the block under the pointer by a step", GROUND, lift(1, false));
    add(["Page Down", "-", "_", "\u2212"], "Lower it by a step", GROUND, lift(-1, false));
    add(["Shift+Page Up"], "Lift only what's under the brush", GROUND, lift(1, true));
    add(["Shift+Page Down"], "Lower only what's under the brush", GROUND, lift(-1, true));
    const step = (way) => () => (this.doc.isLevel ? false : void this.tools.ground.layout.nextStep(way));
    add("J", "Next height of a step", GROUND, step(1));
    add("Shift+J", "The one before", GROUND, step(-1));
    shortcuts.describe("Brushes", "Shift", "The opposite: lower, take away, open");
    shortcuts.describe("Brushes", "Alt", "Takes plants and scattered pieces away too. Else: take the ground under the pointer, or leave the cells");
    shortcuts.add({
      keys: "Esc", run: () => {
        if (this.pointer.abort()) return true;
        if (this.walking) return void this.tell("walk", null);
        if (this.openings.hide()) return true;
        if (this.tool.escape?.()) return true;
        if (this.tool.id !== "select") return void this.setTool("select");
        if (this.selection.size) return void this.select([]);
        return false;
      },
    });
    const LOOK = "Looking around";
    // By its place, left of W: a French keyboard has an A there, and Q where A moves the view.
    const atQ = (e) => !e.code || e.code === "KeyQ";
    add("Q", "Turn the view to the left", LOOK, (e) => (atQ(e) ? this.step(-1) : false), { when: () => true });
    add("A", undefined, LOOK, (e) => (e.code === "KeyQ" ? this.step(-1) : false), { when: () => true });
    add("E", "Turn the view to the right", LOOK, () => this.step(1), { when: () => true });
    add("F", "Look at what's chosen, or at the whole map", LOOK, () => this.look());
    shortcuts.describe(LOOK, "Right drag", "Turn the view");
    shortcuts.describe(LOOK, "Middle drag", "Move over the map (or Space and drag)");
    shortcuts.describe(LOOK, "Wheel", "Closer and further");
    shortcuts.describe(LOOK, "W A S D", "Move over the map");
  }

  /** What Page Up lifts, if it isn't ground: the path being drawn, the one under the pointer, or the chosen one. */
  pathToLift() {
    const { tool, spot, selection, map } = this;
    if (tool.line) return "line";
    const [key] = selection.size === 1 ? selection : [];
    const chosen = key?.startsWith("raised ") ? key : null;
    if (chosen && this.liftedAt === `${spot?.x} ${spot?.y}`) return chosen;
    const at = spot && !spot.off && raisedAt(map, spot.ground.x, spot.ground.z);
    if (at?.list === "raised") return `raised ${at.id}`;
    return tool.id === "ground" ? null : chosen;
  }
  liftByKey(key, amount) {
    if (key === "line") return void this.tool.lift(amount);
    const { selection, spot } = this;
    const all = [...selection].filter((k) => k.startsWith("raised "));
    // Of several that are chosen, all go up together.
    const keys = all.length > 1 && all.includes(key) ? all : [key];
    if (!this.doc.change(amount > 0 ? "lift the path" : "lower the path", (map) => mergeDirty(...keys.map((k) => liftPath(map, k.slice(7), amount))))) return;
    // The path moves away under the pointer; the next press still means it.
    this.liftedAt = `${spot?.x} ${spot?.y}`;
    if (["select", "paths"].includes(this.tool.id)) this.select(keys, { quiet: true });
    const { points } = find(this.map, keys[0]);
    this.say(`The path is at height ${Math.round(points[0].y * 100) / 100} now.`);
  }

  step(way) {
    this.view.rig.step(way);
    this.view.stage.wake();
  }

  dispose() {
    this.off.forEach((stop) => stop());
  }
}

