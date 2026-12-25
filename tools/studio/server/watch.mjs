/**
 * Tells when the project's files change on disk, whoever changed them.
 *
 * Windows reports several events for one save, sometimes before the file is whole, so a path is only looked
 * at once it has been quiet for a moment. What's told is the file's new hash, so nobody reacts to an event
 * without a change.
 */

import fs from "node:fs";
import path from "node:path";

const QUIET_MS = 120;
/** Folders worth watching, from the project's root. */
const FOLDERS = ["assets", "art", "tools/studio/kit"];

export class Watcher {
  /**
   * @param {import("./store.mjs").Store} store
   * @param {(event: {type: "changed", path: string, hash: string | null}) => void} tell `hash` is null when the
   *   file is gone
   */
  constructor(store, tell) {
    this.store = store;
    this.tell = tell;
    this.timers = new Map();
    this.last = new Map();
    this.watchers = [];
    this.closed = false;
    for (const folder of FOLDERS) this.watch(folder);
  }

  watch(folder) {
    if (this.closed) return;
    const full = path.join(this.store.root, folder);
    try {
      const watcher = fs.watch(full, { recursive: true }, (_, name) => {
        if (name) this.touched(`${folder}/${String(name).replaceAll("\\", "/")}`);
      });
      watcher.on("error", () => {
        watcher.close();
        this.later(folder);
      });
      this.watchers.push(watcher);
    } catch {
      this.later(folder); // not there (yet)
    }
  }

  later(folder) {
    if (!this.closed) setTimeout(() => this.watch(folder), 3000).unref();
  }

  touched(rel) {
    clearTimeout(this.timers.get(rel));
    this.timers.set(rel, setTimeout(() => this.look(rel), QUIET_MS));
  }

  async look(rel, tries = 0) {
    this.timers.delete(rel);
    if (this.closed) return;
    try {
      const full = path.join(this.store.root, rel);
      const info = await fs.promises.lstat(full).catch(() => null);
      if (info?.isDirectory()) return this.lookInside(rel, full);
      const hash = info?.isFile() ? (await this.store.stat(rel))?.hash ?? null : null;
      if (hash === null) {
        // A folder that went away takes its files with it, without an event for each.
        for (const known of [...this.last.keys()]) if (known.startsWith(`${rel}/`)) this.report(known, null);
        this.store.hashes.delete(rel);
        // Something that was never a file here, such as another program's temporary one.
        if (!this.last.has(rel) && path.extname(rel) === "") return;
      }
      this.report(rel, hash);
    } catch {
      // Still being written: look again.
      if (tries < 5) this.timers.set(rel, setTimeout(() => this.look(rel, tries + 1), QUIET_MS * 2 ** tries));
    }
  }

  /** A folder appeared or changed: its files may have come with it. */
  async lookInside(rel, full) {
    const entries = await fs.promises.readdir(full, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      const child = `${rel}/${entry.name}`;
      if (this.timers.has(child) || (entry.isFile() && this.last.has(child))) continue;
      if (entry.isDirectory()) await this.lookInside(child, path.join(full, entry.name));
      else if (entry.isFile() && Date.now() - (await fs.promises.stat(path.join(full, entry.name)).catch(() => ({ ctimeMs: 0 }))).ctimeMs < 5000) this.touched(child);
    }
  }

  report(rel, hash) {
    if (this.last.get(rel) === hash) return;
    if (hash === null) this.last.delete(rel);
    else this.last.set(rel, hash);
    this.tell({ type: "changed", path: rel, hash });
  }

  close() {
    this.closed = true;
    for (const watcher of this.watchers) watcher.close();
    for (const timer of this.timers.values()) clearTimeout(timer);
  }
}
