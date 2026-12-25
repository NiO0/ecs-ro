/**
 * Reading and writing the project's files safely:
 *
 * - a write says which version it replaces (a hash), and is refused if the disk has another;
 * - the new file is written whole in `.studio/tmp/` and then takes the old one's place, so nobody ever sees
 *   half a file. (Not beside the old one: the running game only reloads a file that arrives from
 *   outside `assets/`; one renamed inside it is taken for a rename.)
 * - the old file is copied to `.studio/backups/<time>/<path>` first;
 * - several files are written all or not at all.
 */

import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { HttpError } from "./errors.mjs";
import { resolveProjectPath } from "./paths.mjs";

/** How much the backups may hold; the newest `keep` sets always stay. */
export const LIMITS = { sets: 500, bytes: 400 * 1024 * 1024, keep: 20 };
const SET_NAME = /^\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}-\d{3}(-\d+)?$/;

export const hashOf = (bytes) => crypto.createHash("sha256").update(bytes).digest("hex").slice(0, 32);

const missing = (e) => e.code === "ENOENT" || e.code === "ENOTDIR";
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

/** Windows refuses to replace a file for a moment while another program looks at it. */
async function patiently(action) {
  for (let wait = 20; ; wait *= 2) {
    try {
      return await action();
    } catch (e) {
      if (!["EPERM", "EACCES", "EBUSY"].includes(e.code) || wait > 700) throw e;
      await pause(wait);
    }
  }
}

export class Store {
  /** @param {string} root the project's real path */
  constructor(root, limits = LIMITS) {
    this.root = root;
    this.limits = limits;
    this.private = path.join(root, ".studio");
    /** Hashes of files that haven't changed since: path → {mtime, size, hash}. */
    this.hashes = new Map();
    this.queue = Promise.resolve();
    this.pruned = 0;
    this.lastSet = "";
  }

  /** Clears what a crash may have left half written. */
  async tidy() {
    const temp = path.join(this.private, "tmp");
    for (const name of await fs.readdir(temp).catch(() => [])) {
      const file = path.join(temp, name);
      const info = await fs.stat(file).catch(() => null);
      if (info && Date.now() - info.mtimeMs > 3_600_000) await fs.rm(file, { force: true }).catch(() => {});
    }
  }

  /** @returns {Promise<{rel: string, bytes: Buffer, hash: string}>} */
  async read(given) {
    const { rel, full } = await resolveProjectPath(this.root, given, "read");
    let bytes;
    try {
      bytes = await fs.readFile(full);
    } catch (e) {
      if (missing(e)) throw new HttpError(404, `There is no file ${rel}.`);
      if (e.code === "EISDIR") throw new HttpError(404, `${rel} is a folder.`);
      throw e;
    }
    return { rel, bytes, hash: hashOf(bytes) };
  }

  /** A file's size, time and hash, without reading it again if it hasn't changed; null if missing. */
  async stat(rel, full = path.join(this.root, rel)) {
    let info;
    try {
      info = await fs.stat(full, { bigint: true });
    } catch (e) {
      if (missing(e)) return null;
      throw e;
    }
    if (!info.isFile()) return null;
    const known = this.hashes.get(rel);
    const size = Number(info.size);
    const mtime = Number(info.mtimeNs / 1_000_000n);
    if (known && known.time === info.mtimeNs && known.size === size) return { ...known, mtime };
    const hash = hashOf(await fs.readFile(full));
    this.hashes.set(rel, { time: info.mtimeNs, size, hash });
    return { size, mtime, hash };
  }

  /**
   * Files in a folder. A folder that isn't there has none.
   * @param {{ext?: string[], deep?: boolean, hash?: boolean}} [options]
   */
  async list(given, { ext = [], deep = false, hash = false } = {}) {
    const { rel, full } = await resolveProjectPath(this.root, given.replace(/\/$/, ""), "read");
    const files = [];
    const walk = async (dir, name) => {
      let entries;
      try {
        entries = await fs.readdir(dir, { withFileTypes: true });
      } catch (e) {
        if (missing(e)) return;
        throw e;
      }
      for (const entry of entries) {
        const child = `${name}/${entry.name}`;
        // isFile and isDirectory are false for links, so those are passed over.
        if (entry.isDirectory() && deep) await walk(path.join(dir, entry.name), child);
        if (!entry.isFile() || (ext.length && !ext.some((e) => entry.name.toLowerCase().endsWith(e)))) continue;
        const info = await fs.stat(path.join(dir, entry.name)).catch(() => null);
        if (!info) continue;
        const file = { path: child, size: info.size, mtime: info.mtimeMs };
        if (hash) file.hash = (await this.stat(child))?.hash;
        files.push(file);
      }
    };
    await walk(full, rel);
    return files.sort((a, b) => (a.path < b.path ? -1 : 1));
  }

  /**
   * Writes and deletes files, all of them or none.
   * @param {{path: string, bytes: Buffer, hash?: string, isNew?: boolean, force?: boolean}[]} writes
   * @param {{path: string, hash?: string, force?: boolean}[]} deletes
   * @param {{backup?: boolean}} [options] `backup: false` for files that can be made again at any time
   * @returns {Promise<{path: string, hash: string | null, changed: boolean}[]>}
   */
  change(writes, deletes = [], { backup = true } = {}) {
    // One at a time, so two saves can't mix.
    const run = this.queue.then(() => this.changeNow(writes, deletes, backup));
    this.queue = run.catch(() => {});
    return run;
  }

  async changeNow(writes, deletes, backup) {
    const jobs = [];
    const conflicts = [];
    const taken = new Set();
    for (const item of [...writes, ...deletes]) {
      const { rel, full } = await resolveProjectPath(this.root, item.path, "write");
      if (taken.has(rel.toLowerCase())) throw new HttpError(400, `${rel} is in the list twice.`);
      taken.add(rel.toLowerCase());
      const old = await fs.readFile(full).catch((e) => {
        if (missing(e)) return null;
        if (e.code === "EISDIR") throw new HttpError(403, `${rel} is a folder.`);
        throw e;
      });
      const hash = old && hashOf(old);
      const isDelete = item.bytes === undefined;
      const same = !isDelete && old !== null && old.equals(item.bytes);
      if (isDelete && old === null) throw new HttpError(404, `There is no file ${rel}.`);
      if (!item.force && !same) {
        if (!item.isNew && item.hash === undefined) {
          throw new HttpError(428, `Say which version of ${rel} this replaces (If-Match), or that it's new (If-None-Match: *).`);
        }
        if (hash !== (item.isNew ? null : item.hash)) {
          conflicts.push({ path: rel, hash });
          continue;
        }
      }
      jobs.push({ rel, full, old, bytes: item.bytes, isDelete, same });
    }
    if (conflicts.length) {
      const names = conflicts.map((c) => c.path).join(", ");
      throw new HttpError(409, `Changed on disk since it was opened: ${names}.`, { conflicts });
    }

    const todo = jobs.filter((job) => !job.same);
    if (todo.length) await this.apply(todo, backup);
    return jobs.map((job) => ({ path: job.rel, hash: job.isDelete ? null : hashOf(job.bytes), changed: !job.same }));
  }

  async apply(jobs, backup) {
    const set = this.newSet();
    const temp = path.join(this.private, "tmp");
    await fs.mkdir(temp, { recursive: true });
    const done = [];
    const folders = [];
    try {
      // Everything that can fail without touching the project goes first.
      for (const job of jobs) {
        if (job.old !== null && backup) {
          job.backup = path.join(this.private, "backups", set, job.rel);
          await fs.mkdir(path.dirname(job.backup), { recursive: true });
          await fs.writeFile(job.backup, job.old);
        }
        if (job.isDelete) continue;
        job.temp = path.join(temp, crypto.randomUUID());
        await writeWhole(job.temp, job.bytes);
        const made = await fs.mkdir(path.dirname(job.full), { recursive: true });
        // Windows gives the first folder made in its long form, \\?\C:\...
        if (made) folders.push({ first: made.replace(/^\\\\\?\\/, ""), last: path.dirname(job.full) });
      }
      for (const job of jobs) {
        if (job.isDelete) await patiently(() => fs.unlink(job.full));
        else await patiently(() => fs.rename(job.temp, job.full));
        done.push(job);
      }
    } catch (e) {
      const stuck = [];
      for (const job of done.reverse()) {
        await this.putBack(job, temp).catch(() => stuck.push(job));
      }
      for (const { first, last } of folders.reverse()) await removeEmpty(first, last);
      const why = e.code ? `${e.code}: ${path.basename(e.dest ?? e.path ?? "")}` : e.message;
      throw new HttpError(
        500,
        stuck.length
          ? `Saving failed (${why}), and these files couldn't be put back: ${stuck.map((j) => j.rel).join(", ")}. Their old versions are in .studio/backups/${set}/.`
          : `Saving failed, so nothing was changed (${why}). Is a file open in another program?`,
      );
    } finally {
      for (const job of jobs) if (job.temp) await fs.rm(job.temp, { force: true }).catch(() => {});
    }
    for (const { rel, full, isDelete } of done) if (isDelete && LEVEL_FILE.test(rel)) await fs.rmdir(path.dirname(full)).catch(() => {});
    this.pruneSoon();
  }

  async putBack(job, temp) {
    if (job.old === null) return patiently(() => fs.unlink(job.full));
    const file = path.join(temp, crypto.randomUUID());
    await writeWhole(file, job.old);
    return patiently(() => fs.rename(file, job.full));
  }

  /** A folder name for one save's backups: the time, made unique. */
  newSet() {
    const stamp = new Date();
    const local = new Date(stamp.getTime() - stamp.getTimezoneOffset() * 60_000).toISOString();
    const time = local.slice(0, 23).replace("T", "_").replace(/[:.]/g, "-");
    let set = time;
    for (let n = 2; set <= this.lastSet; n++) set = `${this.lastSet.slice(0, 23)}-${n}`;
    this.lastSet = set;
    return set;
  }

  pruneSoon() {
    if (Date.now() - this.pruned < 60_000) return;
    this.pruned = Date.now();
    this.pruning = this.prune().catch((e) => console.error(`Couldn't tidy the backups: ${e.message}`));
  }

  /** Throws the oldest backups away once there are too many. */
  async prune() {
    const folder = path.join(this.private, "backups");
    const entries = await fs.readdir(folder, { withFileTypes: true }).catch(() => []);
    // Only folders Studio made; the person may keep others there.
    const sets = entries.filter((e) => e.isDirectory() && SET_NAME.test(e.name)).map((e) => e.name).sort().reverse();
    let bytes = 0;
    for (const [i, set] of sets.entries()) {
      const full = path.join(folder, set);
      bytes += await folderSize(full);
      if (i >= this.limits.keep && (i >= this.limits.sets || bytes > this.limits.bytes)) await fs.rm(full, { recursive: true, force: true });
    }
  }
}

/** A file right in a level's own folder. The folder goes with the last of them; `rmdir` leaves one alone that has anything in it. */
const LEVEL_FILE = /^assets\/levels\/[^/]+\/[^/]+$/;

async function writeWhole(file, bytes) {
  const handle = await fs.open(file, "wx");
  try {
    await handle.writeFile(bytes);
    await handle.sync();
  } finally {
    await handle.close();
  }
}

/** Removes the folders a failed save made, from `last` up to `first`, unless something is in them. */
async function removeEmpty(first, last) {
  for (let dir = last; dir.length >= first.length; dir = path.dirname(dir)) {
    if (!(await fs.rmdir(dir).then(() => true, () => false))) return;
  }
}

async function folderSize(dir) {
  let total = 0;
  for (const entry of await fs.readdir(dir, { withFileTypes: true, recursive: true })) {
    if (entry.isFile()) total += (await fs.stat(path.join(entry.parentPath ?? entry.path, entry.name)).catch(() => ({ size: 0 }))).size;
  }
  return total;
}
