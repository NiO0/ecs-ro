/**
 * The open map or level: what it is, how it changes (with undo), and how it's saved.
 *
 * Both kinds are a map in memory. A **map** (`art/maps/<id>.map.json`) was made here; saving it also builds its level. A **level**
 * made in Blender stands on its finished scenery: its map has no ground of its own, only the level's people, warps and
 * the like, and saving it changes just those lines of its `.level.ron`.
 */

import { api, FileSet, onEvent, patiently } from "/shared/api.js";
import { History } from "/shared/history.js";
import { remember } from "/shared/ui.js";
import { check, newLevel, newLamp, newNpc, newSpawner, newWarp, newInterior, openLevel } from "/lib/level.js";
import {
  LEVEL_LISTS, beginEdit, checkMap, everything, fetchFile, isBuilt, levelFolder, levelGlbPath, levelPath, loadKit, mapPath, newMap, openLive, parseMap, stringifyMap,
} from "/lib/map/index.js";
import { isOwn } from "/lib/map/ownpieces.js";
import { build, forgetKit } from "./builder.js";
import { sameLevel } from "./samelevel.js";

/** What a level's file says that the builder can change, besides its lists. */
const LEVEL_FIELDS = ["name", "max_step", "music", "indoor_music", "player_spawn"];

let kitLoading = null;
/** The kit, once for the page. */
export const theKit = () => (kitLoading ??= loadKit(fetchFile));

let projectLoading = null;
/** The project's name: this browser may know maps of the same name from others. */
const theProject = () => (projectLoading ??= api.studio().then((s) => s.project ?? "", () => ""));

async function hashOf(content) {
  const bytes = typeof content === "string" ? new TextEncoder().encode(content) : content;
  const sum = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return [...sum].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 32);
}

/** Which of the person's own pieces a map's file has. They have versions of their own, which the built level depends on too. */
const ownIn = (text) => [...new Set((JSON.parse(text).pieces ?? []).map((p) => p.piece))].filter((id) => typeof id === "string" && isOwn(id)).sort();

/** `assets/levels/x/x.level.ron` → `x` */
export const idOf = (path) => path.split("/").at(-1).replace(/\.(level\.ron|map\.json)$/, "");
export const isLevelPath = (path) => path.endsWith(".level.ron");

export class MapDoc {
  /**
   * Opens a file. A level that was built from a map opens that map.
   * @param {string} path `art/maps/x.map.json` or `assets/levels/x/x.level.ron`
   */
  static async open(path) {
    const files = new FileSet();
    try {
      if (isLevelPath(path)) {
        const text = await files.read(path);
        if (text === null) throw new Error(`There is no ${path}.`);
        const map = mapPath(idOf(path));
        if (!isBuilt(text)) return await MapDoc.openLevelFile(path, text, files);
        if (!(await api.read(map))) throw new Error(`This level was built from ${map}, but that file is gone. Bring it back from the backups to edit the level.`);
        path = map;
      }
      const text = await files.read(path);
      if (text === null) throw new Error(`There is no ${path}.`);
      const doc = new MapDoc({ kind: "map", path, id: idOf(path), map: parseMap(text), files, text });
      await doc.start();
      await doc.lookAtLevel(text);
      return doc;
    } catch (e) {
      files.close();
      throw e;
    }
  }

  static async openLevelFile(path, text, files) {
    const file = openLevel(text);
    const { model } = file;
    const id = idOf(path);
    const glb = `${levelFolder(id)}/${model.source}`;
    const map = newMap({ id, name: model.name, min: model.grid.min, size: model.grid.size, border: 0, terrain: false, scenery: glb });
    Object.assign(map, structuredClone(Object.fromEntries([...LEVEL_FIELDS, ...LEVEL_LISTS].map((k) => [k, model[k]]))));
    const doc = new MapDoc({ kind: "level", path, id, map, files, text });
    doc.levelFile = file;
    await doc.start();
    return doc;
  }

  /** Opens a file only to look at it. @returns {Promise<MapDoc>} */
  static async glance(path) {
    const files = new FileSet();
    try {
      const text = await files.read(path);
      if (text === null) throw new Error(`There is no ${path}.`);
      if (isLevelPath(path)) return await MapDoc.openLevelFile(path, text, files);
      const doc = new MapDoc({ kind: "map", path, id: idOf(path), map: parseMap(text), files, text });
      await doc.start();
      return doc;
    } finally {
      files.close();
    }
  }

  /** A map that isn't a file yet. @param {object} map @param {{scenery?: Uint8Array | null}} [more] the file it stands on, which isn't written yet either */
  static async create(map, { scenery = null } = {}) {
    const doc = new MapDoc({ kind: "map", path: mapPath(map.id), id: map.id, map, files: new FileSet(), text: null });
    for (const path of [doc.path, levelPath(doc.id), levelGlbPath(doc.id), ...(scenery ? [map.scenery] : [])]) doc.files.expectNew(path);
    doc.scenery = scenery;
    /** Files to write with the next save. */
    if (scenery) doc.extra = { [map.scenery]: scenery };
    // Never saved, so there's something to save from the start.
    doc.history.saved = undefined;
    await doc.start();
    return doc;
  }

  constructor({ kind, path, id, map, files, text }) {
    Object.assign(this, { kind, path, id, map, files, savedText: text });
    this.history = new History({ limit: 300 });
    this.listeners = new Map();
    /** The scenery a map stands on, if it has any. @type {Uint8Array | null} */
    this.scenery = null;
    /** Whether the level in the game is of this map as it was last saved; null while that isn't known. */
    this.built = null;
    /** Not built any more only because the model of an own piece has changed since: see `rebuild`. */
    this.outdated = false;
    /** Goes up when the kit's models change. */
    this.kitTurn = 0;
    this.editing = null;
    files.onexternal = (changes) => void this.changedElsewhere(changes);
  }

  async start() {
    const { map } = this;
    this.project = await theProject();
    this.kit = await theKit();
    if (map.scenery) this.scenery ??= await fetchFile(map.scenery);
    this.live = await openLive(map, { kit: this.kit, readFile: async (path) => (path === map.scenery && this.scenery ? this.scenery : fetchFile(path)) });
  }

  close() {
    this.files.close();
    this.closed = true;
  }

  /** @param {"edit" | "saved" | "external" | "built"} what @param {(event: any) => void} listener @returns {() => void} stops it */
  on(what, listener) {
    if (!this.listeners.has(what)) this.listeners.set(what, new Set());
    this.listeners.get(what).add(listener);
    return () => this.listeners.get(what).delete(listener);
  }
  tell(what, event) {
    for (const listener of [...(this.listeners.get(what) ?? [])]) listener(event);
  }

  get isLevel() {
    return this.kind === "level";
  }

  // ---------------------------------------------------------------- changing it

  /**
   * Starts a change that takes a while, such as a stroke of a brush. `apply` what each operation gives back; `done` makes it one
   * step to undo, `cancel` takes it back.
   * @param {string} label finishes the words "Undo ..."
   */
  begin(label, { group } = {}) {
    this.editing?.done();
    const record = beginEdit(this.map);
    const edit = {
      apply: (dirty) => this.show(dirty),
      done: () => {
        if (this.editing !== edit) return false;
        this.editing = null;
        const step = record.finish();
        if (!step) return false;
        this.history.push({ label, group, undo: () => this.show(step.undo(), "undo"), redo: () => this.show(step.redo(), "redo") });
        this.tell("edit", { changes: null, dirty: null, how: "done" });
        return true;
      },
      cancel: () => {
        if (this.editing !== edit) return;
        this.editing = null;
        this.show(record.cancel(), "undo");
      },
    };
    this.editing = edit;
    return edit;
  }

  /**
   * One change, done at once.
   * @template T @param {string} label @param {(map: object) => T} run gives a Dirty, or `{dirty, ...}`
   * @returns {T}
   */
  change(label, run, options) {
    const edit = this.begin(label, options);
    let result;
    try {
      result = run(this.map);
    } catch (e) {
      edit.cancel();
      throw e;
    }
    edit.apply(result && "dirty" in result ? result.dirty : result ?? null);
    edit.done();
    return result;
  }

  show(dirty, how = "edit") {
    // The editor lays the shade a frame later, see its `frame`.
    const start = performance.now();
    const changes = this.live.apply(dirty ?? null, { lazy: true });
    this.tell("edit", { changes, dirty: dirty ?? null, how, took: performance.now() - start });
    return changes;
  }

  /** The whole map anew from a file's text, as one step: for bringing back unsaved work. */
  replaceWith(text, label) {
    let next;
    if (this.isLevel) {
      const { model } = openLevel(text);
      next = Object.fromEntries([...LEVEL_FIELDS, ...LEVEL_LISTS].map((k) => [k, model[k]]));
    } else next = parseMap(text);
    this.change(label, (map) => {
      if (!this.isLevel) for (const key of Object.keys(map)) delete map[key];
      Object.assign(map, next);
      return everything(map);
    });
    this.tell("replaced");
  }

  // ---------------------------------------------------------------- what's wrong with it

  /** The level this map makes, as far as `check` needs it. */
  level() {
    const { map } = this;
    const bare = (make) => ({ uid, ...thing }) => Object.assign(make(structuredClone(thing)), { uid });
    if (this.isLevel) return { ...this.levelFile.model, ...this.levelParts() };
    return newLevel({
      id: map.id, name: map.name, grid: map.grid, max_step: map.max_step, music: map.music, indoor_music: map.indoor_music, player_spawn: map.player_spawn,
      spawners: map.spawners.map(bare(newSpawner)), warps: map.warps.map(bare(newWarp)), lamps: map.lamps.map(bare(newLamp)), npcs: map.npcs.map(bare(newNpc)), interiors: map.interiors.map(bare(newInterior)),
    }).model;
  }
  levelParts() {
    return Object.fromEntries([...LEVEL_FIELDS, ...LEVEL_LISTS].map((k) => [k, this.map[k]]));
  }

  /** @returns {{severity: string, message: string, thing: string | null, cell?: [number, number], place?: {x: number, z: number, yaw: number}, fix?: string}[]} `thing`: as in `items.js`; `place`: where a waterfall would do; `fix`: what a button can do about it, see `waterways.js` */
  problems(catalog) {
    const { map } = this;
    const listed = (list, i) => (map[list]?.[i] ? `${list} ${map[list][i].uid}` : null);
    const known = { ...catalog, levels: withThis(catalog.levels, this) };
    const found = check(this.level(), known, { path: levelPath(this.id), ...(this.isLevel ? {} : { glb: true, objects: null }) }).map(({ severity, message, where }) => {
      const [list, i] = Array.isArray(where) ? where : [];
      return { severity, message, thing: list === "player_spawn" ? "player_spawn " : typeof i === "number" ? listed(list, i) : null };
    });
    for (const { severity, message, where, cell, place, fix } of checkMap(map, this.kit, this.live.grid)) {
      const [, list, i] = /^(\w+)(?:\[(\d+)\])?/.exec(where) ?? [];
      const thing = where === "player_spawn" ? "player_spawn " : /^(pieces|raised|ramps|falls|roads|drawn|water):/.test(where) ? where.replace(":", " ") : i !== undefined ? listed(list, Number(i)) : null;
      // Ids and numbers mean nothing on the page: a click goes there.
      const words = message.replace(/ \((?:f|r|p|w|ramp)\d+\)/g, "").replace(/\. The nearest good place is .*$/, "").replace(/, or move it to .*$/, ", or move it to where there is water");
      found.push({ severity, message: words[0].toUpperCase() + words.slice(1) + (/[.!?]$/.test(words) ? "" : "."), thing, cell, place, fix });
    }
    // Both checks say some of the same things in their own words.
    const seen = new Set();
    return found.filter((p) => {
      const key = p.thing && /outside/.test(p.message) ? `${p.thing} outside` : /^(falls|raised|ramps|roads|drawn|water) /.test(p.thing ?? "") ? `${p.thing} ${p.message}` : p.message;
      return !seen.has(key) && seen.add(key);
    });
  }

  // ---------------------------------------------------------------- saving

  text() {
    return this.isLevel ? this.levelFile.write({ ...this.levelFile.model, ...this.levelParts() }) : stringifyMap(this.map);
  }

  get memory() {
    return `map.built.${this.project ?? ""}.${this.id}`;
  }

  /** The versions of the own pieces in a map's file, as one line; "" without any. */
  ownVersions(text) {
    return ownIn(text).map((id) => `${id} ${this.kit.piece(id)?.made ?? "missing"}`).join(", ");
  }

  /** The level on the disk is what this map's file makes. @param {string} text that file @param {{level: string, glb: string}} files their versions */
  async nowBuilt(text, { level, glb }) {
    this.files.versions.set(levelPath(this.id), level);
    this.files.versions.set(levelGlbPath(this.id), glb);
    this.built = true;
    this.outdated = false;
    this.changedOutside = null;
    const own = this.ownVersions(text);
    remember.set(this.memory, { map: await hashOf(text), level, glb, ...(own ? { own } : {}) });
    this.tell("built", true);
  }

  /** Whether the level on the disk is what a map's file makes now. @returns {Promise<{level: string, glb: string} | null>} the level's versions if it is */
  async onDisk(text) {
    const [level, listed, made] = await Promise.all([api.read(levelPath(this.id)), api.list(levelFolder(this.id), { ext: [".glb"], hash: true }), build(text, null).catch(() => null)]);
    const glb = listed.find((f) => f.path === levelGlbPath(this.id));
    if (!level || !glb || !made || made.levelText.replaceAll("\r\n", "\n") !== level.text.replaceAll("\r\n", "\n")) return null;
    const same = (await hashOf(made.glb)) === glb.hash || (await sameLevel(made.glb, (await api.readBytes(levelGlbPath(this.id))).bytes).catch(() => false));
    return same ? { level: level.hash, glb: glb.hash } : null;
  }

  /**
   * Something else wrote files of this map. When the level is just what the map makes, there's nothing to ask: Studio itself
   * builds levels again after an own piece has changed, and so do other windows.
   */
  async changedElsewhere(changes) {
    const { savedText } = this;
    if (!this.isLevel && !this.foreign && savedText !== null && !changes.some((c) => c.path === this.path || !c.hash)) {
      const before = this.files.versions.get(levelGlbPath(this.id));
      const there = await this.onDisk(savedText).catch(() => null);
      // Saved in the meantime: that knows better.
      if (this.closed || this.savedText !== savedText || this.files.versions.get(levelGlbPath(this.id)) !== before) return;
      if (there) return void (await this.nowBuilt(savedText, there));
    }
    this.tell("external", changes);
  }

  /** The kit has other models now: a level that's being built just now still gets the old ones. */
  kitChanged() {
    this.kitTurn++;
    forgetKit();
  }

  /**
   * Own pieces are others now. What was drawn from their old models must have been forgotten already.
   * @param {string[]} ids @returns {boolean} whether any of them is on this map
   */
  piecesChanged(ids) {
    if (this.isLevel) return false;
    if (this.savedText !== null && ownIn(this.savedText).some((id) => ids.includes(id))) {
      this.outdated ||= this.built !== false;
      this.built = false;
      this.tell("built", false);
    }
    if (!this.map.pieces.some((p) => ids.includes(p.piece))) return false;
    const { min: [x, z], size: [w, d] } = this.map.grid;
    // Where people walk, the lights and the shade may be others too.
    this.show({ x0: x, z0: z, x1: x + w, z1: z + d, pieces: true });
    return true;
  }

  /**
   * Builds the level of the saved map again after own pieces on it have changed. Work that isn't saved stays as it is, and
   * out of the level. Nobody asked for it, so nothing is asked and nothing of anybody else is written over.
   * @param {object} catalog the studio's @returns {Promise<boolean>} whether the level has the new pieces now
   */
  async rebuild(catalog) {
    await this.comparing;
    if (!this.outdated || this.foreign || this.closed) return this.built === true;
    const { savedText: text, kitTurn } = this;
    const made = await build(text, { ...catalog, levels: withThis(catalog.levels, this) });
    if (this.closed || this.savedText !== text || this.kitTurn !== kitTurn || made.problems.some((p) => p.severity === "error")) return false;
    const [level, glb] = [levelPath(this.id), levelGlbPath(this.id)];
    const outcome = await this.files.save({ [level]: made.levelText, [glb]: made.glb }, { ask: async () => undefined });
    // Another window, or Studio itself, may have been faster.
    const there = outcome.saved ? { level: this.files.versions.get(level), glb: this.files.versions.get(glb) } : await this.onDisk(text).catch(() => null);
    if (!there || this.savedText !== text) return false;
    await this.nowBuilt(text, there);
    return true;
  }

  /** What's known of the level this map was built into, right after opening it. */
  async lookAtLevel(text) {
    const [level, listed] = await Promise.all([this.files.read(levelPath(this.id)), api.list(levelFolder(this.id), { ext: [".glb"], hash: true })]);
    const glb = listed.find((f) => f.path === levelGlbPath(this.id));
    this.files.versions.set(levelGlbPath(this.id), glb?.hash ?? null);
    /** A level of that name that wasn't built from a map: never to be written over. */
    this.foreign = level !== null && !isBuilt(level);
    /** Whether the game has a level of this map at all, be it an older one. */
    this.inGame = !this.foreign && level !== null && Boolean(glb);
    if (this.foreign || level === null || !glb) return void (this.built = false);
    const last = remember.get(this.memory);
    const now = { map: await hashOf(text), level: this.files.versions.get(levelPath(this.id)), glb: glb.hash };
    const asLast = last?.map === now.map;
    // Built by something else, such as another browser, or before an own piece changed: building it again tells.
    if (asLast && (last.own ?? "") === this.ownVersions(text)) {
      if (last.level === now.level && last.glb === now.glb) this.built = true;
      else {
        this.built = false;
        // Saving finds other versions than these on the disk, and asks.
        this.changedOutside = level;
        this.files.versions.set(levelPath(this.id), last.level);
        this.files.versions.set(levelGlbPath(this.id), last.glb);
      }
      return;
    }
    this.comparing = (async () => {
      const there = await this.onDisk(text).catch(() => null);
      // Saved in the meantime: that knows better.
      if (this.closed || this.built !== null) return;
      if (there) return void (await this.nowBuilt(text, there));
      this.built = false;
      // Only its own pieces are newer, as far as this browser knows.
      if (asLast && last.level === now.level) this.outdated = true;
      else if (asLast) {
        this.changedOutside = level;
        this.files.versions.set(levelPath(this.id), last.level);
        this.tell("external", [{ path: levelPath(this.id), hash: now.level }]);
      }
      this.tell("built", false);
    })();
  }

  /**
   * Saves; a map is built into its level too, all or nothing. A map with errors is saved without building it.
   * @param {object} catalog the studio's
   * @param {{whole?: boolean}} [o] `whole`: a map with errors isn't saved at all
   * @returns {Promise<{saved: boolean, reload?: boolean, built?: boolean, problems?: object[], stats?: object, paths?: string[]}>}
   */
  async save(catalog, { whole = false } = {}) {
    const text = this.text();
    const mark = this.history.mark();
    if (this.isLevel) {
      const outcome = await this.files.save({ [this.path]: text });
      if (outcome.saved) this.wasSaved(text, mark, true);
      return { ...outcome, built: true, problems: [] };
    }
    const known = { ...catalog, levels: withThis(catalog.levels, this) };
    const { kitTurn } = this;
    // Building may still have models to load.
    const made = await patiently(() => build(text, known, this.extra));
    const wrong = made.problems.filter((p) => p.severity === "error");
    const ready = !wrong.length && !this.foreign;
    if (whole && !ready) return { saved: false, reload: false, built: false, problems: made.problems };
    const contents = { ...this.extra, [this.path]: text, ...(ready ? { [levelPath(this.id)]: made.levelText, [levelGlbPath(this.id)]: made.glb } : {}) };
    const outcome = await this.files.save(contents);
    if (outcome.saved) {
      this.extra = null;
      // An own piece may have changed while it was being built.
      const fresh = kitTurn === this.kitTurn;
      if (ready && fresh) await this.nowBuilt(text, { level: this.files.versions.get(levelPath(this.id)), glb: this.files.versions.get(levelGlbPath(this.id)) });
      this.outdated = ready && !fresh;
      this.wasSaved(text, mark, ready && fresh);
    }
    return { ...outcome, built: ready, problems: made.problems, stats: made.stats };
  }

  wasSaved(text, mark, built) {
    this.savedText = text;
    this.built = built;
    this.inGame ||= built;
    this.history.markSaved(mark);
    this.tell("saved", { built });
  }

  /** How the game calls this level. */
  get ref() {
    return levelPath(this.id).replace(/^assets\//, "");
  }

  /** Takes people, warps and the like from the level's file, where something else changed them. */
  takeGameplay(levelText) {
    const { model } = openLevel(levelText);
    this.change("take over the level's people", (map) => {
      for (const list of ["spawners", "warps", "npcs"]) map[list] = model[list];
      for (const key of ["player_spawn", "music", "indoor_music", "name"]) map[key] = model[key];
      // Lamps and rooms of pieces are in the level's file too, but the pieces bring them.
      return null;
    });
    this.show(everything(this.map));
  }
}

/** The catalog's levels with the open one as it is now: a new map can lead back to itself. */
function withThis(levels, doc) {
  const { map, id } = doc;
  const own = { id, ref: doc.ref, path: levelPath(id), name: map.name, grid: map.grid, player_spawn: map.player_spawn, npcs: map.npcs, warps: map.warps };
  const at = levels.findIndex((l) => l.id === id);
  return at < 0 ? [...levels, own] : levels.with(at, { ...levels[at], ...own });
}

export { onEvent };
