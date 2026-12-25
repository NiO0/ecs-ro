/**
 * Blender beside the open map (lib/map/BLENDER.md): the person's own pieces, which come and change by themselves whenever
 * their files are saved in Blender, and copies of the map to open there.
 *
 * `/api/events` only says that files changed; what to show comes from `GET /api/blender`, asked again once a second while
 * something is being made.
 */

import { api, attempt, onEvent } from "/shared/api.js";
import { ask, dialog, h, remember, toast } from "/shared/ui.js";
import { fetchFile, mergeDirty } from "/lib/map/index.js";
import { find, update } from "./items.js";
import { VARIANT_HINT, askVariant } from "./variants.js";
import { OWN_BUILT, OWN_CATEGORY, OWN_FOLDER, OWN_LIST, isOwn, refreshKit } from "/lib/map/ownpieces.js";

/** A Studio that was started before it knew Blender. */
export const RESTART = "Close Studio and start studio.cmd again to use Blender.";
/** One that knows Blender, but not variants and the kit's parts. */
export const RESTART_THIS = "Close Studio and start studio.cmd again to use this.";
export const NO_CHANGE = "What you change there doesn't change this map.";
export const SITE = "https://www.blender.org/download/";
/** What's wrong with Blender, without the address: there's a link beside it. */
export const inShort = (message) => message.replace(/ Get it from .*$/s, "");

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const list = (words) => (words.length < 2 ? words.join("") : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`);
/** `art/pieces/old_tower.blend` → `Old Tower` */
const nameOf = (path) => path.split("/").at(-1).replace(/\.blend$/i, "").replaceAll("_", " ").replace(/(^|\s)\S/g, (c) => c.toUpperCase());

export class BlenderLink {
  /** @param {import("./editor.js").Editor} editor @param {{rebuild: () => Promise<boolean>, save: (o?: object) => Promise<{saved: boolean}>}} o */
  constructor(editor, { rebuild, save }) {
    Object.assign(this, { editor, doc: editor.doc, rebuild, save });
    /** "asking" at first; "old": this Studio doesn't know Blender yet; "ready": \`now\` says how it is. @type {"asking" | "old" | "ready"} */
    this.state = "asking";
    /** What `GET /api/blender` said last. */
    this.now = { blender: { found: true, message: "" }, busy: null, files: [], pieces: [], parts: null };
    /** Said instead of what the server says it's doing. */
    this.doing = "";
    /** Files that were saved while this page is open and aren't done yet. */
    this.working = new Set();
    /** Pieces on the map that become a variant as soon as there is one. @type {{file: string, ids: string[]}[]} */
    this.waiting = [];
    /** The kit on the server may be newer than this page's. */
    this.stale = false;
    this.building = Promise.resolve();
    this.off = [
      onEvent("changed", ({ path, hash }) => this.heard(path, hash)),
      onEvent("reset", () => this.look({ stale: true })),
      // Perhaps it's a newer Studio now.
      onEvent("connection", ({ ok }) => ok && this.look({ stale: true })),
    ];
    this.look({ stale: false });
  }

  // ---------------------------------------------------------------- keeping up

  heard(path, hash) {
    if (path === OWN_LIST) return this.look({ stale: true });
    if (!path.startsWith(`${OWN_FOLDER}/`) || path.startsWith(`${OWN_BUILT}/`) || !/\.blend$/i.test(path)) return;
    if (hash) this.working.add(path);
    this.look();
  }

  /** Asks how things are; again right after if it's called while it asks. */
  look({ stale = false } = {}) {
    this.stale ||= stale;
    this.again = true;
    clearTimeout(this.timer);
    this.looking ??= (async () => {
      try {
        while (this.again && !this.doc.closed) {
          this.again = false;
          await this.lookOnce();
        }
      } catch (e) {
        // The server is away: it's heard when it's back.
        console.info(`Blender: ${e.message}`);
      } finally {
        this.looking = null;
      }
    })();
    return this.looking;
  }

  async lookOnce() {
    const first = this.state !== "ready";
    try {
      this.now = await api.blender.look();
    } catch (e) {
      if (e.status !== 404) throw e;
      this.state = "old";
      return this.editor.tell("blender");
    }
    this.state = "ready";
    const { blender, files, pieces } = this.now;
    const under = files.filter((f) => ["waiting", "making"].includes(f.state));
    if (blender.found) for (const { path } of under) this.working.add(path);
    const done = files.filter((f) => this.working.has(f.path) && !under.includes(f));
    for (const { path } of done) this.working.delete(path);
    // The list may have been written a moment before its event comes.
    const { kit } = this.doc;
    const other = pieces.some((p) => !kit.piece(p.id) || Boolean(kit.piece(p.id).gone) !== p.gone);
    if (this.stale || done.length || other || (first && pieces.length)) await this.takeIn();
    if (first) {
      this.lookForMissing();
      // Until it's known whether the level has the pieces as they are now.
      void this.doc.comparing?.then(() => this.settle());
    }
    this.editor.tell("blender");
    for (const file of done) this.sayDone(file);
    void this.settle();
    if (this.waiting.length) await this.putVariants();
    if (blender.found && (this.now.busy || under.length || this.doing)) this.timer = setTimeout(() => this.look(), 1000);
    else if (this.now.parts?.state === "making") this.timer = setTimeout(() => this.look(), 3000);
  }

  /** Brings the page's kit, and what's drawn from it, up to date. */
  async takeIn() {
    this.stale = false;
    const { doc, editor } = this;
    // Not under somebody's hands.
    while (doc.editing || editor.pointer.busy) await wait(80);
    // Its file may be gone, or its name another one, while the model is the same.
    const about = () => JSON.stringify(doc.kit.catalog.pieces.filter((p) => p.own).map((p) => [p.id, p.name, p.gone, p.source]));
    const before = about();
    const { added, changed, removed } = await refreshKit(doc.kit, fetchFile);
    if (!added.length && !changed.length && !removed.length) return before !== about() && editor.tell("kit", { added, changed, removed });
    doc.kitChanged();
    const others = [...added, ...changed];
    // The old model stays until the new one is here.
    await doc.kit.need(others.filter((id) => doc.map.pieces.some((p) => p.piece === id))).catch((e) => console.warn(e.message));
    editor.view.forget([...others, ...removed]);
    doc.piecesChanged([...others, ...removed]);
    const { pieces: tool } = editor.tools;
    if (removed.includes(tool.piece)) tool.set({ piece: null });
    else if (others.includes(tool.piece)) void editor.view.models.load(tool.piece).then(() => tool.show());
    editor.tell("kit", { added, changed, removed });
  }

  /** Own pieces on the map that aren't in the list at all: \`art/pieces/built\` is gone. Their files can make them anew. */
  lookForMissing() {
    const missing = this.doc.map.pieces.some((p) => isOwn(p.piece) && !this.doc.kit.piece(p.piece));
    if (missing && this.now.blender.found && this.now.files.length) void api.blender.again().then(() => this.look(), () => {});
  }

  sayDone({ path, state, problems, pieces }) {
    const name = this.nameOfFile(path);
    const map = this.doc.map;
    if (state === "failed") {
      return toast(`${problems[0]}${pieces.length ? " The last version that worked stays." : ""}`, { kind: "warning", title: `${name} couldn't be used`, time: 15000, action: { label: "Open in Blender", run: () => this.open(path) } });
    }
    if (state !== "ready") return;
    if (map.pieces.some((p) => pieces.includes(p.piece))) toast(`${name} is up to date on this map.`, { time: 4000 });
    else toast(`${name} is ready under "${OWN_CATEGORY}".`, { time: 8000, action: { label: "Show", run: () => this.showPieces() } });
  }

  showPieces() {
    this.editor.setTool("pieces");
    this.editor.tell("palette", OWN_CATEGORY);
  }

  // ---------------------------------------------------------------- the levels in the game

  /** Builds the levels again that have an older version of an own piece in them: this map's and others that were saved with it. */
  settle() {
    const { doc, editor } = this;
    const key = `map.pieces.${doc.project}`;
    const own = doc.kit.catalog.pieces.filter((p) => p.own);
    const known = remember.get(key, {});
    // At once, so that no other window does it too.
    remember.set(key, Object.fromEntries(own.map((p) => [p.id, p.made])));
    const changed = this.now.pieces.filter((p) => p.maps.length && own.some((o) => o.id === p.id && known[p.id] !== o.made));
    const others = [...new Set(changed.flatMap((p) => p.maps))].filter((id) => id !== doc.id && editor.catalog.levels.some((l) => l.id === id));
    if (!others.length && !doc.outdated) return this.building;
    const names = list(changed.map((p) => p.name)) || "your pieces";
    this.building = this.building.then(() => this.during(`Putting ${names} into the game...`, async () => {
      if (doc.outdated) await this.rebuild();
      if (!others.length) return;
      const { levels } = await api.blender.levels(others);
      const not = levels.filter((l) => !l.done);
      if (!not.length) return;
      toast(not.length === 1 ? not[0].why : "Open each of them in the Map Builder and save it.", { kind: "warning", title: `Still with the old ${names} in the game: ${list(not.map((l) => this.mapName(l.map)))}`, time: 15000 });
    })).catch((e) => {
      // Another time, then.
      remember.set(key, known);
      console.warn(`Levels with own pieces weren't built again: ${e.message}`);
    });
    return this.building;
  }

  /** Shows words while something takes a moment. */
  async during(words, run) {
    this.doing = words;
    this.editor.tell("blender");
    try {
      return await run();
    } finally {
      this.doing = "";
      this.editor.tell("blender");
    }
  }

  // ---------------------------------------------------------------- what to say

  /** What's going on, in a few words; "" if nothing is. */
  get words() {
    if (this.state !== "ready") return this.doing;
    const { busy, blender, files } = this.now;
    const next = blender.found && files.find((f) => ["making", "waiting"].includes(f.state));
    if (busy?.doing === "making a piece" || (!busy && next)) return `Blender is working on ${this.nameOfFile(busy?.what ?? next.path)}...`;
    return this.doing;
  }

  /** What a Blender file is called for the person: as its pieces, or as the file. */
  nameOfFile(path) {
    const names = this.now.pieces.filter((p) => p.source === path && !p.gone).map((p) => p.name);
    return names.length && names.length < 4 ? list(names) : nameOf(path);
  }
  mapName(id) {
    return this.editor.catalog.maps.find((m) => m.id === id)?.name ?? id;
  }
  /** The file an own piece is made from, with its state. */
  fileOf(piece) {
    return this.now.files.find((f) => f.path === piece.source) ?? null;
  }
  /** Whether the Studio that's running can make variants and get the kit's parts. An older one that knows Blender would make an empty piece instead. */
  get knowsVariants() {
    return this.state === "ready" && Boolean(this.now.parts);
  }

  /** Whether Blender can be used; says why not otherwise, with a way out. `more`: also for variants and the kit's parts. */
  async ready({ more = false } = {}) {
    if (this.state === "asking") await this.look();
    if (this.state === "old" || (more && this.state === "ready" && !this.knowsVariants)) {
      await dialog({ title: more ? "Studio has to be started again" : "Studio doesn't know Blender yet", message: ["This window is newer than the Studio that's running.", more ? `${RESTART_THIS} Save your map first.` : RESTART] });
      return false;
    }
    if (this.now.blender.found) return true;
    return this.choose();
  }

  /** Runs something that needs Blender. If there turns out to be none, offers to choose it. */
  async withBlender(run, words) {
    if (!(await this.ready())) return undefined;
    return attempt(async () => {
      try {
        return await run();
      } catch (e) {
        if (!e.details?.needsBlender) throw e;
        await this.look();
        if (await this.choose()) return run();
      }
    }, words);
  }

  // ---------------------------------------------------------------- what can be done

  /** Asks where Blender is. @returns {Promise<boolean>} whether it can be used now */
  async choose() {
    const { blender } = this.now;
    const input = h("input.input", { value: blender.chosen ?? blender.path ?? "", placeholder: "C:\\Program Files\\Blender Foundation\\Blender 4.5", "aria-label": "Where Blender is", spellcheck: false, autofocus: true });
    const wrong = h("div.field-error", { role: "alert" });
    input.addEventListener("input", () => (wrong.textContent = ""));
    let shut = () => {};
    const set = async (path) => {
      wrong.textContent = "";
      try {
        const { blender: found } = await api.blender.choose(path);
        if (!found.found) return void (wrong.textContent = found.message);
        shut(true);
      } catch (e) {
        wrong.textContent = e.message;
      }
    };
    const done = await dialog({
      title: "Where is Blender?", width: 520, class: "find-blender",
      message: [inShort(blender.message) || `Studio uses Blender ${blender.version} from ${blender.path}.`],
      content: h("div.stack", null, input, wrong, h("p.note", null, "Its folder or the program itself, blender.exe. In Windows: right-click Blender's file and choose \"Copy as path\", then paste it here."), !blender.found && h("p.note", null, "No Blender yet? It's free: ", h("a", { href: SITE, target: "_blank", rel: "noreferrer noopener" }, "blender.org"))),
      buttons: [{ label: "Cancel" }, blender.chosen && { label: "Find it by itself", check: () => (void set(null), false) }, { label: "Use this one", kind: "primary", check: () => (input.value.trim() ? void set(input.value.trim()) : (wrong.textContent = "Say where it is first."), false) }].filter(Boolean),
      onopen: (close) => (shut = close),
    });
    if (!done) return false;
    await this.look();
    toast(`Studio uses Blender ${this.now.blender.version}.`);
    return true;
  }

  /** Begins a piece of the person's own. */
  async create(name = "") {
    if (!(await this.ready())) return;
    name = await ask({ title: "New piece in Blender", label: "Name", value: name, placeholder: "Old Tower", yes: "Open Blender", help: "Blender opens with cells and a person to build beside. Save there, and the piece is here a few seconds later." });
    if (!name) return;
    let other = null;
    await this.withBlender(async () => {
      try {
        await this.during(`Blender is preparing ${name}...`, () => api.blender.create(name));
        toast(`Build ${name} in Blender and save it there with Ctrl+S. Then it appears under "${OWN_CATEGORY}".`, { title: "Blender is opening", kind: "info", time: 12000 });
      } catch (e) {
        if (!e.details?.file) throw e;
        other = e;
      }
      void this.look();
    }, "Couldn't make the piece");
    if (!other) return;
    const what = await dialog({ title: "That name is taken", message: other.message, buttons: [{ label: "Another name", value: "name" }, { label: "Open that one", value: "open", kind: "primary" }] });
    if (what === "name") return this.create(name);
    if (what === "open") return this.open(other.details.file);
  }

  /**
   * Makes a copy of a piece, and opens it in Blender to be changed.
   * @param {object} info any piece, own ones too @param {{ids?: string[], name?: string, from?: object}} [o] `ids`: pieces on the map that may become it;
   *   the others as for `askVariant`
   */
  async variant(info, { ids = [], name, from } = {}) {
    if (!(await this.ready({ more: true }))) return;
    const wanted = await askVariant(this.editor, info, { name, from, here: ids.length });
    if (!wanted) return;
    name = wanted.name;
    const again = () => this.variant(info, { ids, name, from: wanted.info });
    let refused = null;
    await this.withBlender(async () => {
      try {
        const { file } = await this.during(`Blender is copying ${wanted.info.name}...`, () => api.blender.create(name, wanted.info.id));
        this.working.add(file);
        if (wanted.here) this.waiting.push({ file, ids });
        toast(VARIANT_HINT, { title: `Blender is opening ${name}`, kind: "info", time: 14000 });
      } catch (e) {
        // What it says is about the name or the piece, and there's something to do about it.
        if (e.details?.needsBlender || ![400, 409, 422].includes(e.status)) throw e;
        refused = e;
      }
      void this.look();
    }, "Couldn't make the variant");
    if (!refused) return;
    const { file } = refused.details ?? {};
    const what = await dialog({
      title: file ? "That name is taken" : "No variant was made", message: refused.message,
      buttons: refused.status === 422 ? [{ label: "OK", kind: "primary" }] : [{ label: "Another name", value: "name", kind: file ? "" : "primary" }, file && { label: "Open that one", value: "open", kind: "primary" }].filter(Boolean),
    });
    if (what === "name") return again();
    if (what === "open") return this.open(file);
  }

  /** Puts variants that are there now where they were made for. */
  async putVariants() {
    const { doc, editor } = this;
    for (const { file, ids } of [...this.waiting]) {
      const state = this.now.files.find((f) => f.path === file)?.state;
      const info = doc.kit.catalog.pieces.find((p) => p.source === file && !p.gone);
      if (!info && state && state !== "failed") continue;
      this.waiting = this.waiting.filter((w) => w.file !== file);
      if (!info) continue;
      await doc.kit.need([info.id]);
      // Not under somebody's hands.
      while (doc.editing || editor.pointer.busy) await wait(80);
      const there = ids.map((id) => `pieces ${id}`).filter((key) => find(doc.map, key));
      if (!there.length) continue;
      doc.change(`use ${info.name}`, (map) => mergeDirty(...there.map((key) => update(map, key, { piece: info.id }))));
      doc.history.seal();
    }
  }

  /** Has the kit's doors, barrels and signs put into Blender, to build with. */
  async getParts() {
    if (!(await this.ready({ more: true }))) return;
    await this.withBlender(async () => {
      this.now.parts = (await api.blender.parts()).parts;
      this.editor.tell("blender");
      void this.look();
    }, "Couldn't get the kit's parts");
  }

  /** Opens the file of an own piece. */
  open(file) {
    return this.withBlender(async () => {
      const { opened } = await api.blender.open(file);
      const name = this.nameOfFile(file);
      toast(opened ? `Save ${name} there with Ctrl+S, and it changes here by itself.` : "It was opened a moment ago. Look for Blender's window.", { title: opened ? "Blender is opening" : undefined, kind: "info", time: 7000 });
    }, "Couldn't open it in Blender");
  }

  /** Makes a file's pieces once more. */
  retry(file) {
    return this.withBlender(async () => {
      this.working.add(file);
      await api.blender.again(file);
      await this.look();
    }, "Couldn't make it again");
  }

  /** Takes a piece out of the list whose file is gone. */
  async remove({ id, name }) {
    if (this.doc.map.pieces.some((p) => p.piece === id)) return void toast(`${name} still stands on this map. Delete it there first.`, { kind: "warning" });
    await attempt(async () => {
      await api.blender.remove(id);
      await this.look({ stale: true });
    }, `Couldn't take ${name} away`);
  }

  /** Opens a copy of the map. Nothing leads back from it. */
  async openCopy() {
    if (!(await this.ready())) return;
    const { doc } = this;
    const unsaved = doc.history.dirty || doc.savedText === null;
    const yes = await dialog({
      title: "Open a copy in Blender", width: 460,
      message: [`Blender opens a copy of ${doc.map.name}, to look around in it or to build pieces that fit. ${NO_CHANGE}`, unsaved && "The map is saved first: the copy is made from the saved one."].filter(Boolean),
      buttons: [{ label: "Cancel" }, { label: unsaved ? "Save and open" : "Open a copy", value: true, kind: "primary" }],
    });
    if (!yes) return;
    if (unsaved && !(await this.save({ quiet: true })).saved) return;
    await this.withBlender(async () => {
      const { note } = await this.during(`Blender is getting a copy of ${doc.map.name} ready...`, () => api.blender.copyOf(doc.id));
      toast(note, { title: "Blender is opening", kind: "info", time: 15000 });
    }, "Couldn't open it in Blender");
  }

  close() {
    clearTimeout(this.timer);
    this.off.forEach((off) => off());
  }
}
