/**
 * The owner's own pieces: whenever a Blender file is saved in `art/pieces/`, Blender makes the Map Builder's files from it
 * in the background, and `art/pieces/built/pieces.json` says what came of it.
 *
 * A piece that can't be made, or whose file is gone, keeps the last version that worked, so no map ever misses one. The
 * list is part of the project like the models themselves: maps can be built without Blender.
 */

import fs from "node:fs/promises";
import path from "node:path";
import { readGlb } from "../lib/glb.js";
import { isPng } from "../lib/png.js";
import { OWN_BUILT, OWN_FOLDER, OWN_LIST, emptyList, isGone, ownFile, readList, withOwnPieces } from "../lib/map/ownpieces.js";
import { HttpError } from "./errors.mjs";
import { plainParts, resolveProjectPath } from "./paths.mjs";
import { hashOf } from "./store.mjs";

/** Goes up when `make_pieces.py` makes something else from the same file: then everything is made anew. */
const MAKER = 2;
const ID = /^my_[a-z0-9_]{1,80}$/;
const LONGEST_NAME = 40;
const KIT = new URL("../kit/catalog.json", import.meta.url);
/** Goes up when `kit_parts.py` makes something else from the same kit. */
const PARTS_MAKER = 1;
const PARTS = ".studio/blender-kit";
/**
 * Blender takes a folder with this file for a project, and shows a project's libraries while one of its files is open. So the
 * kit's parts are there in every piece, without any of the person's own settings being changed.
 */
const PROJECT_FILE = `${OWN_FOLDER}/.blender_project/project.toml`;
const PROJECT = `schema_version = 1
name = "Pieces for the Map Builder"

[[asset_libraries]]
name = "The kit"
import_method = "APPEND"
path = "{project_root}/../../${PARTS}"
use_relative_path = true
uuid = "0b7be5e2-6d5c-4b1e-9a55-1c7f0a3d92e4"
`;

const orNull = (promise) => promise.catch(() => null);
const isSource = (rel) => /\.blend$/i.test(rel) && rel.startsWith(`${OWN_FOLDER}/`) && !rel.toLowerCase().startsWith(`${OWN_BUILT}/`);

export class Pieces {
  /** @param {import("./store.mjs").Store} store @param {import("./blender.mjs").Blender} blender */
  constructor(store, blender) {
    this.store = store;
    this.blender = blender;
    this.list = emptyList();
    /** Files on their way: "waiting" or "making". */
    this.state = new Map();
    /** The hash of `pieces.json` when it was last read or written here. */
    this.savedAs = null;
    this.turn = Promise.resolve();
    this.closed = false;
    /** While the kit's parts are being made, and what went wrong with them last. */
    this.gettingParts = null;
    this.partsProblem = "";
  }

  /** Has everything made that isn't in the list as it is now. */
  async start() {
    await this.lookAtAll();
  }

  /**
   * One change of the list at a time, each made to the list as it's saved: another Studio on the same project may have
   * changed it, or git.
   */
  change(act = () => {}) {
    const run = this.turn.then(async () => {
      const file = await orNull(this.store.read(OWN_LIST));
      if ((file?.hash ?? null) !== this.savedAs) {
        this.savedAs = file?.hash ?? null;
        try {
          this.list = readList(file?.bytes ?? null);
        } catch (e) {
          this.list = emptyList();
          console.error(`${OWN_LIST} can't be read (${e.message}), so the pieces are made anew.`);
        }
      }
      return act();
    });
    this.turn = run.catch(() => {});
    return run;
  }

  async sources() {
    return (await orNull(this.store.list(OWN_FOLDER, { ext: [".blend"], deep: true, hash: true })) ?? []).filter((f) => isSource(f.path));
  }

  async lookAtAll() {
    const files = await this.sources();
    const there = new Set(files.map((f) => f.path));
    await this.change(async () => {
      // One whose model was deleted is made again.
      for (const known of Object.values(this.list.files)) for (const { id } of known.pieces) if (!(await orNull(this.store.stat(`${OWN_BUILT}/${id}.glb`)))) known.by = 0;
    });
    const gone = Object.keys(this.list.files).filter((rel) => !there.has(rel));
    if (gone.length) await this.forget(gone);
    for (const { path: rel, hash } of files) this.wants(rel, hash);
  }

  /** Something in the project changed (the watcher's event). */
  heard({ path: rel, hash }) {
    if (this.closed) return;
    if (rel === OWN_LIST && hash === null) void this.lookAtAll().catch((e) => console.error(e));
    if (!isSource(rel)) return;
    if (hash === null) void this.forget([rel]).catch((e) => console.error(e));
    else this.wants(rel, hash);
  }

  wants(rel, hash) {
    const known = this.list.files[rel];
    if ((known?.hash === hash && known.by === MAKER) || this.state.get(rel) === "waiting") return;
    this.state.set(rel, "waiting");
    void this.make(rel).catch((e) => !this.closed && console.error(`${rel}: ${e.message}`));
  }

  /** A file that isn't there any more. Its pieces stay. */
  forget(files) {
    return this.change(async () => {
      let any = false;
      for (const rel of files) {
        if (await orNull(this.store.stat(rel))) continue; // Blender puts a new file in the old one's place
        any ||= rel in this.list.files;
        delete this.list.files[rel];
      }
      if (any) await this.write([]);
    });
  }

  // ---------------------------------------------------------------- making

  async make(rel) {
    let hash = null;
    let done;
    try {
      done = await this.blender.run(
        "make_pieces.py",
        { doing: "making a piece", what: rel },
        async (folder) => {
          this.state.set(rel, "making");
          const file = await orNull(this.store.read(rel));
          if (!file) return null;
          hash = file.hash;
          await this.change();
          const known = this.list.files[rel];
          if (known?.hash === hash && known.by === MAKER) return null;
          if (!looksLikeBlend(file.bytes)) throw new HttpError(422, "This isn't a Blender file, or only half of one. Open it in Blender and save it again.");
          // A copy, since the person may save again while Blender reads.
          const copy = path.join(folder, "model.blend");
          await fs.writeFile(copy, file.bytes);
          const full = path.join(this.store.root, ...rel.split("/"));
          return { file: copy, folder: path.dirname(full), name: path.basename(rel).replace(/\.blend$/i, "") };
        },
        (folder) => this.read(folder),
      );
      if (done) await this.change(() => this.take(rel, hash, done));
    } catch (e) {
      if (this.closed) return;
      // Without Blender it's tried again as soon as there is one.
      if (e.details?.needsBlender) return;
      if (hash === null) throw e;
      await this.change(() => this.failed(rel, hash, e.message));
    } finally {
      if (this.state.get(rel) === "making") this.state.delete(rel);
      const now = this.closed ? null : await orNull(this.store.stat(rel));
      // Saved again in the meantime.
      if (now && hash && now.hash !== hash) this.wants(rel, now.hash);
    }
  }

  /** What the script made, checked: it read a file that may be from anywhere. */
  async read(folder) {
    const result = JSON.parse(await fs.readFile(path.join(folder, "result.json"), "utf8"));
    for (const piece of result.pieces) {
      if (!ID.test(piece.id)) throw new Error(`"${piece.id}" is no name for a piece`);
      piece.glb = await fs.readFile(path.join(folder, `${piece.id}.glb`));
      piece.png = await fs.readFile(path.join(folder, `${piece.id}.png`));
      readGlb(new Uint8Array(piece.glb));
      if (!isPng(piece.png)) throw new Error("the picture isn't one");
    }
    return result;
  }

  async take(rel, hash, { pieces, failed, notes, empty, error }) {
    if (error) return this.failed(rel, hash, error);
    const before = this.list.files[rel];
    const writes = [];
    const made = [];
    failed = [...failed];
    for (const { glb, png, notes: about, ...piece } of pieces) {
      const other = this.list.pieces.find((p) => p.id === piece.id && p.source !== rel);
      if (other && !isGone(this.list, other)) {
        failed.push({ name: piece.name, message: `There is already a piece called "${other.name}", from ${other.source}. Give this one another name.` });
        continue;
      }
      const entry = { ...piece, source: rel, made: hashOf(glb).slice(0, 12) };
      this.list.pieces = [...this.list.pieces.filter((p) => p.id !== piece.id), entry].sort((a, b) => (a.id < b.id ? -1 : 1));
      made.push({ id: piece.id, name: piece.name, notes: about });
      writes.push({ path: `${OWN_BUILT}/${piece.id}.glb`, bytes: glb, force: true }, { path: `${OWN_BUILT}/thumbs/${piece.id}.png`, bytes: png, force: true });
    }
    // One that can't be made this time is still in the file: its last version isn't left over from something deleted.
    for (const { name } of failed) {
      const old = before?.pieces.find((p) => p.name === name);
      if (old && !made.some((p) => p.id === old.id)) made.push(old);
    }
    this.list.files[rel] = { hash, by: MAKER, pieces: made, ...(failed.length ? { failed } : {}), ...(notes.length ? { notes } : {}), ...(empty ? { empty } : {}) };
    await this.write(writes);
  }

  async failed(rel, hash, message) {
    this.list.files[rel] = { hash, by: MAKER, pieces: this.list.files[rel]?.pieces ?? [], error: message };
    await this.write([]);
  }

  /** The list last: whoever hears of it finds the models. No backups: all of it can be made again. */
  async write(writes, deletes = []) {
    const files = Object.fromEntries(Object.entries(this.list.files).sort(([a], [b]) => (a < b ? -1 : 1)));
    const text = [
      "{",
      '  "version": 1,',
      `  "pieces": [${this.list.pieces.map((p) => `\n    ${JSON.stringify(p)}`).join(",")}${this.list.pieces.length ? "\n  " : ""}],`,
      `  "files": {${Object.entries(files).map(([k, v]) => `\n    ${JSON.stringify(k)}: ${JSON.stringify(v)}`).join(",")}${Object.keys(files).length ? "\n  " : ""}}`,
      "}\n",
    ].join("\n");
    const bytes = Buffer.from(text);
    await this.store.change([...writes, { path: OWN_LIST, bytes, force: true }], deletes, { backup: false });
    this.savedAs = hashOf(bytes);
  }

  // ---------------------------------------------------------------- what others ask

  /** The kit's catalog with the own pieces whose model can be read. @param {Buffer} bytes the kit's own `catalog.json` */
  async catalog(bytes) {
    await this.change();
    const there = [];
    for (const piece of this.list.pieces) if (await orNull(this.store.stat(`${OWN_BUILT}/${piece.id}.glb`))) there.push(piece);
    return there.length ? Buffer.from(JSON.stringify(withOwnPieces(JSON.parse(bytes.toString("utf8")), { ...this.list, pieces: there }))) : bytes;
  }

  /** One of the own pieces' files, by its name in the kit; null if it isn't one. */
  async file(name) {
    const rel = ownFile(name);
    return rel && (await orNull(this.store.read(rel)))?.bytes;
  }

  /** Which saved maps have a piece: `{my_well: ["greenhollow"]}`. */
  async uses() {
    const uses = {};
    for (const { path: rel } of await orNull(this.store.list("art/maps", { ext: [".map.json"] })) ?? []) {
      const map = await orNull(this.store.read(rel).then(({ bytes }) => JSON.parse(bytes.toString("utf8"))));
      if (!Array.isArray(map?.pieces)) continue;
      const id = path.posix.basename(rel).slice(0, -".map.json".length);
      for (const piece of new Set(map.pieces.map((p) => p?.piece))) if (typeof piece === "string" && ID.test(piece)) (uses[piece] ??= []).push(id);
    }
    return uses;
  }

  async report() {
    await this.change();
    const [uses, sources] = await Promise.all([this.uses(), this.sources()]);
    const files = sources.map(({ path: rel }) => {
      const known = this.list.files[rel];
      const state = this.state.get(rel) ?? (!known ? "waiting" : known.error || known.failed?.length ? "failed" : known.empty ? "empty" : "ready");
      return {
        path: rel, name: path.posix.basename(rel).replace(/\.blend$/i, ""), state,
        problems: [...(known?.error ? [known.error] : []), ...(known?.failed ?? []).map((f) => f.message)],
        notes: [...(known?.notes ?? []), ...(known?.pieces ?? []).flatMap((p) => p.notes ?? [])],
        pieces: (known?.pieces ?? []).map((p) => p.id),
      };
    });
    const pieces = this.list.pieces.map((p) => ({ id: p.id, name: p.name, thumb: `/kit/own/thumbs/${p.id}.png`, source: p.source, gone: isGone(this.list, p), maps: uses[p.id] ?? [] }));
    const parts = { ...(await this.partsReport()), problem: this.partsProblem };
    return { files, pieces, parts };
  }

  /** Makes files once more: one, or all that failed or still wait for Blender. */
  async again(rel) {
    const files = await this.sources();
    if (rel !== undefined && !files.some((f) => f.path === rel)) throw new HttpError(404, `There is no ${rel}.`);
    await this.change(() => {
      for (const { path: file, hash } of files) {
        const known = this.list.files[file];
        if (known && (file === rel || (rel === undefined && (known.error || known.failed)))) known.by = 0;
        this.wants(file, hash);
      }
    });
  }

  /** Takes away a piece whose Blender file is gone, once no map has it any more. */
  remove(id) {
    return this.change(() => this.removeNow(id));
  }

  async removeNow(id) {
    const piece = this.list.pieces.find((p) => p.id === id);
    if (!piece) throw new HttpError(404, "There is no such piece of your own.");
    if (!isGone(this.list, piece)) throw new HttpError(409, `"${piece.name}" is made from ${piece.source}. Delete that file, or the collection in it, and the piece can be removed.`);
    const maps = (await this.uses())[id] ?? [];
    if (maps.length) throw new HttpError(409, `"${piece.name}" still stands on ${maps.join(", ")}. Take it off there first.`, { maps });
    this.list.pieces = this.list.pieces.filter((p) => p !== piece);
    const files = [];
    for (const rel of [`${OWN_BUILT}/${id}.glb`, `${OWN_BUILT}/thumbs/${id}.png`]) if (await orNull(this.store.stat(rel))) files.push({ path: rel, force: true });
    await this.write([], files);
    return { removed: id };
  }

  /**
   * Makes the file a new piece starts from.
   * @param {string} name
   * @param {string} [from] the id of a piece it starts as, of the kit or an own one: the file then has a copy of its model,
   *   part by part. Without it the file is empty.
   * @returns {Promise<string>} its path
   */
  async create(name, from) {
    if (typeof name !== "string" || !name.trim() || name.trim().length > LONGEST_NAME || /[\u0000-\u001f\u007f]/.test(name)) throw new HttpError(400, `Give the piece a name of up to ${LONGEST_NAME} letters.`);
    name = name.trim().replace(/\s+/g, " ");
    const file = name.toLowerCase().replace(/[<>:"/\\|?*]+/g, " ").replace(/^[ .]+|[ .]+$/g, "").replace(/\s+/g, "_");
    const rel = `${OWN_FOLDER}/${file}.blend`;
    try {
      plainParts(rel);
      if (!file) throw new Error();
    } catch {
      throw new HttpError(400, `"${name}" can't be a file's name. Choose another.`);
    }
    const taken = () => new HttpError(409, `There is already a file ${rel}. Choose another name, or open that one.`, { file: rel });
    const { full } = await resolveProjectPath(this.store.root, rel, "write");
    if (await orNull(fs.lstat(full))) throw taken();
    const same = this.list.pieces.find((p) => p.name.toLowerCase() === name.toLowerCase() && !isGone(this.list, p));
    if (same) throw new HttpError(409, `There is already a piece called "${same.name}", from ${same.source}. Choose another name.`, { file: same.source });
    const original = from === undefined || from === null ? null : await this.original(from);
    const bytes = await this.blender.run("new_piece.py", { doing: original ? "making a variant" : "making a new file", what: rel }, async (folder) => {
      if (!original?.source) return { name, ...(original ? { from } : {}) };
      const file = await orNull(this.store.read(original.source));
      if (!file || !looksLikeBlend(file.bytes)) throw new HttpError(409, `${original.source} can't be read, so "${original.name}" can't be copied.`);
      const copy = path.join(folder, "model.blend");
      await fs.writeFile(copy, file.bytes);
      const { dir, name: called } = path.parse(path.join(this.store.root, ...original.source.split("/")));
      return { name, from, file: copy, folder: dir, called };
    }, async (folder) => {
      const { error } = JSON.parse(await fs.readFile(path.join(folder, "result.json"), "utf8"));
      if (error) throw new HttpError(422, original ? `No variant of "${original.name}" could be made. ${error}` : error);
      return fs.readFile(path.join(folder, "new.blend"));
    });
    const hash = hashOf(bytes);
    await this.change(async () => {
      try {
        await this.store.change([{ path: rel, bytes, isNew: true }]);
      } catch (e) {
        throw e.status === 409 ? taken() : e;
      }
      if (original) return;
      // An empty one has nothing to make until it's saved again.
      this.list.files[rel] = { hash, by: MAKER, pieces: [], empty: true };
      await this.write([]);
    });
    // A variant is a piece already, and stands on the shelf beside its original while it's being worked on.
    if (original) this.wants(rel, hash);
    return rel;
  }

  /** The piece a variant starts as. @returns {Promise<{name: string, source?: string}>} `source`: the Blender file of an own one */
  async original(id) {
    if (typeof id !== "string" || !/^[a-z0-9_]{1,90}$/.test(id)) throw new HttpError(400, "\"from\" is the id of a piece, such as house_red.");
    if (ID.test(id)) {
      await this.change();
      const piece = this.list.pieces.find((p) => p.id === id);
      if (!piece) throw new HttpError(404, "There is no such piece of your own.");
      if (isGone(this.list, piece)) throw new HttpError(409, `The Blender file of "${piece.name}" (${piece.source}) is gone, so it can't be copied.`);
      return piece;
    }
    const piece = JSON.parse(await fs.readFile(KIT, "utf8")).pieces.find((p) => p.id === id);
    if (!piece) throw new HttpError(404, `The kit has no piece "${id}".`);
    return { name: piece.name };
  }

  // ---------------------------------------------------------------- the kit's parts in Blender

  /** What there is of them: `state` is "none", "making", "ready" or "old" (the kit has changed since). */
  async partsReport() {
    const { categories, version } = await kitNow();
    const made = await this.partsMade();
    const done = made.version === version ? categories.filter((c) => made.categories.includes(c)).length : 0;
    const state = this.gettingParts ? "making" : done === categories.length ? "ready" : made.categories.length ? "old" : "none";
    return { state, done, of: categories.length };
  }

  async partsMade() {
    try {
      const { version, categories } = JSON.parse(await fs.readFile(path.join(this.store.root, PARTS, "made.json"), "utf8"));
      if (typeof version === "string" && Array.isArray(categories)) return { version, categories };
    } catch {
      // none yet, or something else is in there: made anew
    }
    return { version: "", categories: [] };
  }

  /** Has the kit's parts put where Blender's Asset Browser finds them, unless they're there. Goes on in the background. */
  async getParts() {
    const { found, message } = await this.blender.find();
    if (!found) throw new HttpError(409, message, { needsBlender: true });
    if (!(await orNull(this.store.stat(PROJECT_FILE)))) await this.store.change([{ path: PROJECT_FILE, bytes: Buffer.from(PROJECT), isNew: true }]);
    this.partsProblem = "";
    if (!this.gettingParts && (await this.partsReport()).state !== "ready") {
      this.gettingParts = this.makeParts()
        .catch((e) => {
          if (this.closed) return;
          this.partsProblem = e.message;
          console.error(`The kit's parts: ${e.message}`);
        })
        .finally(() => (this.gettingParts = null));
    }
    return this.partsReport();
  }

  async makeParts() {
    const { categories, version } = await kitNow();
    const folder = path.join(this.store.root, PARTS);
    let made = await this.partsMade();
    if (made.version !== version) made = { version, categories: [] };
    await fs.mkdir(folder, { recursive: true });
    // One category at a time: a piece that's saved meanwhile is made in between.
    for (const category of categories.filter((c) => !made.categories.includes(c))) {
      await this.blender.run("kit_parts.py", { doing: "getting the kit's parts ready", what: category }, async () => ({ category }), async (out) => {
        for (const [from, to] of [["parts.blend", `${category.toLowerCase().replace(/[^a-z0-9]+/g, "_")}.blend`], ["blender_assets.cats.txt", "blender_assets.cats.txt"]]) {
          await fs.copyFile(path.join(out, from), path.join(folder, `${to}.new`));
          await fs.rename(path.join(folder, `${to}.new`), path.join(folder, to));
        }
      });
      made.categories.push(category);
      await fs.writeFile(path.join(folder, "made.json"), JSON.stringify(made));
    }
  }

  /** Files that Blender hasn't seen yet, because there was none: now there is. */
  async catchUp() {
    if ((await this.sources()).some((f) => !this.list.files[f.path] && !this.state.has(f.path))) await this.lookAtAll();
  }

  close() {
    this.closed = true;
  }
}

/** The kit's kinds of pieces, and what its parts in Blender have to be made from. */
export async function kitNow() {
  const bytes = await fs.readFile(KIT);
  const { pieces } = JSON.parse(bytes.toString("utf8"));
  return { categories: [...new Set(pieces.map((p) => p.category))], version: `${PARTS_MAKER} ${hashOf(bytes)}` };
}

/** Plain, or packed in one of the two ways Blender does it. */
function looksLikeBlend(bytes) {
  if (bytes.length < 12) return false;
  return bytes.subarray(0, 7).toString("latin1") === "BLENDER" || bytes.readUInt32LE(0) === 0xfd2fb528 || (bytes[0] === 0x1f && bytes[1] === 0x8b);
}
