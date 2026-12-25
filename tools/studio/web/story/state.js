/**
 * What the Story tool has open: all of the story's files as one document with undo (see `lib/storybook/book.js`), loading,
 * saving, and following changes on the disk.
 */

import { FileSet, api, attempt, fileUrl, onEvent } from "/shared/api.js";
import { ModelHistory } from "/shared/history.js";
import { banner, button, confirm, h, toast } from "/shared/ui.js";
import { KINDS, LAYOUT_PATH, PORTRAIT_DIR, STORY_PATH, Sources, all, catalogOf, get, kindOf, openModel, pathOf, whyBroken, writeFile } from "/lib/storybook/book.js";
import { problemsOf, unreadParts } from "/lib/storybook/problems.js";
import { rename, renameChanges } from "/lib/storybook/refs.js";
import { namesOf } from "/lib/storybook/words.js";
import { emptyLayout, emptyNotes } from "/lib/storybook/notes.js";
import { worldOf } from "/lib/storybook/play.js";
import { openLooks } from "/lib/sprite.js";

/** The story's undo history. Words typed into a script that can't be read yet aren't in the document, but they aren't saved either. */
class StoryHistory extends ModelHistory {
  /** By conversation; `base` is the conversation as it was when the script couldn't be read any more. @type {Map<string, {text: string, base: string}>} */
  drafts = new Map();
  /** The conversations that have one. */
  get unread() {
    return [...this.drafts.keys()].filter((id) => this.state.has(pathOf("talk", id)));
  }
  get dirty() {
    return super.dirty || this.unread.length > 0;
  }
}

class Story {
  constructor() {
    this.sources = new Sources();
    this.history = new StoryHistory({});
    /** What's still on its way into the document, such as the last letters typed into a script. @type {Set<() => void>} */
    this.settling = new Set();
    this.files = new FileSet({ onexternal: (changes) => void this.follow(changes.map((c) => c.path)) });
    /** Files that can't be read: path → {message, line, text}. They're left as they are. */
    this.broken = new Map();
    /** What's on the disk, by path: the model's JSON and the text. */
    this.saved = new Map();
    /** The server's catalog, without what isn't saved. */
    this.disk = {};
    this.studio = { tools: {} };
    this.version = 0;
    this.memory = new Map();
    this.history.onchange(() => this.version++);
    this.problemListeners = new Set();
    this.banners = h("div");
    this.warned = new Set();
  }

  /** @returns {Record<string, any>} */
  get book() {
    return this.history.model;
  }
  get(kind, id) {
    return get(this.book, kind, id);
  }
  all(kind) {
    return all(this.book, kind);
  }

  /** What was worked out of the book, until it changes. */
  memo(name, make) {
    const known = this.memory.get(name);
    if (known?.version === this.version) return known.value;
    const value = make();
    this.memory.set(name, { version: this.version, value });
    return value;
  }
  /** Everything content can refer to, with what isn't saved yet. */
  get catalog() {
    return this.memo("catalog", () => catalogOf(this.disk, this.book, [...this.broken.keys()].filter(kindOf)));
  }
  get names() {
    return this.memo("names", () => namesOf(this.catalog));
  }
  get world() {
    return this.memo("world", () => worldOf(this.book, this.catalog));
  }
  get problems() {
    return this.memo("problems", () => {
      const broken = this.unreadable.map(({ path, message, line }) => ({ path, file: path, severity: "error", message: `This file can't be read: ${message}`, line, where: [], broken: true }));
      const found = problemsOf(this.book, this.catalog);
      return [...broken, ...found, ...unreadParts(this.book, this.sources, found)];
    });
  }
  /** The files that are there but can't be read, by name. Studio leaves them as they are. @returns {{path: string, message: string, line: number | null}[]} */
  get unreadable() {
    const found = [...this.broken].map(([path, why]) => ({ path, ...why }));
    // What the classes wear isn't part of the story, but everybody's head comes from there.
    for (const { path, error } of this.disk.looks ?? []) if (error) found.push({ path, message: error.replace(/^line \d+, column \d+: /, ""), line: Number(/^line (\d+)/.exec(error)?.[1]) || null });
    return found.sort((a, b) => (a.path < b.path ? -1 : 1));
  }

  /**
   * Changes the book, with undo.
   * @param {string} label finishes "Undo ..." @param {(book: object) => any} change
   * @param {{group?: string, only?: string[]}} [options]
   */
  edit(label, change, options) {
    return this.history.edit(label, change, options);
  }
  /** Changes one thing: `story.change("talk", "healer", "reword", (talk) => ...)`. */
  change(kind, id, label, change, options) {
    const path = pathOf(kind, id);
    return this.history.edit(label, (book) => change(book[path]), { ...options, only: [path] });
  }
  /** Ties a field to a value inside one file. `find(model)` gives the object it's in. */
  bind(path, label, find, key, as) {
    return this.history.bind(label, (book) => (book[path] ? find(book[path]) : undefined), key, { ...as, only: [path] });
  }

  /** The writers' notes and the places of nodes, made when first needed. Call these inside an `edit`. */
  notesOf(book) {
    return (book[STORY_PATH] ??= { ...emptyNotes(), src: "" });
  }
  layoutOf(book) {
    return (book[LAYOUT_PATH] ??= { ...emptyLayout(), src: "" });
  }

  // ---- Loading ------------------------------------------------------------------------------------

  async load() {
    const list = (kind, deep) => api.list(KINDS[kind].dir, { ext: [KINDS[kind].ext], deep });
    const [disk, studio, notes, ...lists] = await Promise.all([api.catalog(), api.studio(), api.list("art/story", { ext: [".json"] }), list("talk"), list("cast"), list("quest"), list("level", true), list("map")]);
    Object.assign(this, { disk, studio });
    const book = {};
    const paths = [...notes, ...lists.flat()].map((f) => f.path).filter(kindOf);
    await Promise.all(paths.map((path) => this.read(path, book)));
    for (const path of [STORY_PATH, LAYOUT_PATH]) this.files.expectNew(path);
    // In the order of their names, whichever came first.
    this.history.reset(Object.fromEntries(Object.entries(book).sort(([a], [b]) => (a < b ? -1 : 1))));
    this.keepSaved(Object.keys(book));
    onEvent("changed", ({ path, hash }) => this.hear(path, hash));
    onEvent("reset", () => this.refreshCatalog());
  }

  /** Reads a file from the disk into `book`. One that can't be read never keeps the others from opening. */
  async read(path, book) {
    try {
      this.open(path, await this.files.read(path), book);
    } catch (e) {
      this.broken.set(path, { message: e.message, line: null, text: "" });
    }
  }

  /** Puts what a file says into `book`, or remembers that it's broken. */
  open(path, text, book) {
    this.broken.delete(path);
    delete book[path];
    if (text === null) return;
    try {
      book[path] = openModel(path, text, this.sources);
    } catch (e) {
      this.broken.set(path, { ...whyBroken(e, text), text });
    }
  }

  /** What keeps a text from being read as the file `path`, if anything. @returns {{message: string, line: number | null} | null} */
  whatsWrong(path, text) {
    try {
      if (kindOf(path)) openModel(path, text, new Sources());
      else openLooks(text);
      return null;
    } catch (e) {
      return whyBroken(e, text);
    }
  }
  /** Writes a file that couldn't be read, now that it can be. Asks if it changed on the disk meanwhile. @returns {Promise<boolean>} */
  async repair(path, text) {
    const outcome = await attempt(() => this.files.save({ [path]: text }), "It couldn't be saved");
    if (!outcome?.saved && !outcome?.reload) return false;
    await this.follow([path], { force: true });
    return true;
  }

  /** The files are on the disk as they are in the book now. */
  keepSaved(paths, state = this.history.state, texts = {}) {
    for (const path of paths) {
      const part = state.get(path);
      if (part) this.saved.set(path, { json: part.text, text: texts[path] ?? writeFile(this.book, path, this.sources) });
      else this.saved.delete(path);
    }
  }

  // ---- Changes on the disk ------------------------------------------------------------------------

  hear(path, hash) {
    const what = kindOf(path);
    // A file nobody here knew, such as a new conversation.
    if (what && what.kind !== "portrait" && !this.files.has(path) && hash) void this.follow([path]);
    if (!what || what.kind === "portrait") {
      if (/^assets\/(items|mobs|sprites|ui)\/|^src\//.test(path)) this.refreshCatalog();
    }
  }

  refreshCatalog() {
    clearTimeout(this.catalogTimer);
    this.catalogTimer = setTimeout(async () => {
      this.disk = await api.catalog().catch(() => this.disk);
      this.history.changed();
    }, 400);
  }

  isDirty(path) {
    // What can't be read is never written over.
    if (this.broken.has(path)) return false;
    return (this.history.state.get(path)?.text ?? null) !== (this.saved.get(path)?.json ?? null);
  }

  /** Files changed on the disk: those without changes here are shown anew, the others are for the person to decide when saving. */
  async follow(paths, { force = false } = {}) {
    const mine = force ? [] : paths.filter((p) => this.isDirty(p));
    const fresh = paths.filter((p) => !mine.includes(p) && kindOf(p) && kindOf(p).kind !== "portrait");
    if (paths.some((p) => !kindOf(p))) this.refreshCatalog();
    const one = {};
    await Promise.all(fresh.map((path) => this.read(path, one)));
    for (const path of fresh) {
      this.history.absorb(path, one[path]);
      this.keepSaved([path]);
    }
    if (!fresh.length || force) return void mine.forEach((path) => this.warn(path));
    this.refreshCatalog();
    // Levels and maps are made elsewhere, and saved there all the time: that's no news here.
    const news = fresh.filter((p) => !["level", "map"].includes(kindOf(p).kind) && !this.broken.has(p));
    if (news.length) toast(news.length === 1 ? `${nameOfFile(news[0])} changed on the disk. This is the new version.` : `${news.length} files changed on the disk. These are the new versions.`, { kind: "info" });
    for (const path of mine) this.warn(path);
  }

  warn(path) {
    if (this.warned.has(path)) return;
    this.warned.add(path);
    const el = banner(`${nameOfFile(path)} was changed by something else, and you have unsaved changes in it.`, {
      actions: [
        button({
          label: "Open the one on the disk",
          onclick: async () => {
            if (!(await confirm({ title: "Lose your changes to this file?", message: `What you changed in ${nameOfFile(path)} since the last save is replaced by what's on the disk.`, yes: "Open the one on the disk", danger: true }))) return;
            await this.follow([path], { force: true });
            done();
          },
        }),
        button({ label: "Decide when saving", kind: "quiet", onclick: () => done() }),
      ],
    });
    const done = () => {
      el.remove();
      this.warned.delete(path);
    };
    this.banners.append(el);
    const stop = this.history.onchange(() => {
      if (this.isDirty(path)) return;
      done();
      stop();
    });
  }

  // ---- Saving -------------------------------------------------------------------------------------

  /** What's different from the disk: by path the text (or bytes) to write, null for a file to delete. */
  changes() {
    const contents = {};
    const { state } = this.history;
    for (const path of new Set([...state.keys(), ...this.saved.keys()])) {
      if (!this.isDirty(path)) continue;
      if (!state.has(path)) contents[path] = null;
      else {
        const text = writeFile(this.book, path, this.sources);
        if (text !== this.saved.get(path)?.text) contents[path] = text;
      }
    }
    return contents;
  }

  get dirty() {
    return this.history.dirty;
  }
  /** Takes in what was typed a moment ago. */
  settle() {
    for (const settle of this.settling) settle();
  }

  get drafts() {
    return this.history.drafts;
  }
  /** Remembers the text of a script that can't be read yet; null when it could, or isn't wanted any more. */
  setDraft(id, text) {
    const { drafts } = this;
    const known = drafts.get(id);
    if (text === null) drafts.delete(id);
    else drafts.set(id, { text, base: known?.base ?? this.history.state.get(pathOf("talk", id))?.text });
    if ((text === null) === Boolean(known)) this.history.changed();
  }
  /** Whether the conversation changed since its script couldn't be read any more. */
  isDraftOld(id) {
    const draft = this.drafts.get(id);
    return Boolean(draft) && draft.base !== this.history.state.get(pathOf("talk", id))?.text;
  }

  /** @returns {Promise<boolean>} whether everything is on the disk now */
  async save() {
    this.settle();
    let opened = 0;
    for (;;) {
      const contents = this.changes();
      const paths = Object.keys(contents);
      const mark = this.history.mark();
      const { state } = this.history;
      const jsons = [...state.keys()].filter((p) => this.isDirty(p));
      if (paths.length) {
        for (const path of paths) this.files.expectNew(path);
        const outcome = await attempt(() => this.files.save(contents), "It couldn't be saved");
        if (!outcome) return false;
        if (outcome.reload) {
          // The person wants what's on the disk for these; the rest is still theirs to save.
          await this.follow(outcome.paths, { force: true });
          opened = outcome.paths.length;
          continue;
        }
        if (!outcome.saved) return false;
      }
      this.keepSaved([...jsons, ...paths], state, contents);
      this.history.markSaved(mark);
      if (paths.some((p) => kindOf(p)?.kind === "portrait" || kindOf(p)?.kind === "level")) this.refreshCatalog();
      const { unread } = this.history;
      if (paths.length || !unread.length) toast(paths.length === 0 ? (opened ? `${opened === 1 ? "This is the version" : "These are the versions"} on the disk now.` : "Nothing had changed.") : paths.length === 1 ? `Saved ${nameOfFile(paths[0])}.` : `Saved ${paths.length} files.`);
      if (unread.length) toast(`There's a mistake in the script of ${unread.join(" and ")}. What you typed there is saved when it can be read.`, { kind: "warning", title: "Not everything is saved", time: 9000 });
      return true;
    }
  }

  // ---- Names and pictures ---------------------------------------------------------------------------

  /** Whether a file of that kind and id is there, readable or not. */
  isTaken(kind, id) {
    return Boolean(this.get(kind, id)) || this.broken.has(pathOf(kind, id));
  }

  /** Where a portrait (`ui/portraits/sandra.png`) can be shown from; it may not be saved yet. */
  portraitUrl(ref) {
    if (!ref) return null;
    const fresh = this.book[`assets/${ref}`];
    return fresh ? this.sources.get(fresh.src).url : fileUrl(`assets/${ref}`);
  }
  /** Adds a picture to the book. Call it inside an `edit`. @returns {string} what a cast file writes to refer to it */
  addPortrait(book, id, bytes) {
    const path = `${PORTRAIT_DIR}/${id}.png`;
    this.putPicture(book, path, bytes);
    return path.slice("assets/".length);
  }
  putPicture(book, path, bytes) {
    book[path] = { src: this.sources.add({ write: () => bytes, url: URL.createObjectURL(new Blob([bytes], { type: "image/png" })) }) };
  }

  renameChanges(kind, from, to, options) {
    return renameChanges(this.book, kind, from, to, options);
  }
  rename(kind, from, to, options) {
    this.edit(`rename ${from}`, (book) => rename(book, kind, from, to, options));
  }
}

/** "assets/npcs/healer.dialogue.ron" → "healer.dialogue.ron" */
export const nameOfFile = (path) => path.slice(path.lastIndexOf("/") + 1);

export const story = new Story();
