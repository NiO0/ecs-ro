/**
 * Talks to Studio's server (DESIGN.md §3).
 *
 * - {@link api}: one function per request.
 * - {@link FileSet}: the files a tool has open. It remembers the version of each, saves several at once, asks the
 *   person when one was changed by something else, and says when that happens.
 * - {@link onEvent}: what changes on the disk, and how a played game is doing.
 * - {@link guardUnsaved}: asks before a page with unsaved work is left.
 */

import { dialog, toast } from "./ui.js";

/** The server said no. `status` 409: the disk has another version; `details` is the answer's body. */
export class ApiError extends Error {
  constructor(status, message, details = {}) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.details = details;
  }
}

async function request(method, address, { headers = {}, body, json } = {}) {
  if (json !== undefined) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(json);
  }
  let answer;
  try {
    answer = await fetch(address, { method, headers, body, cache: "no-cache" });
  } catch {
    throw new ApiError(0, "Studio's server doesn't answer. Is its window still open?");
  }
  if (!answer.ok) {
    const details = await answer.json().catch(() => ({}));
    throw new ApiError(answer.status, details.error ?? `${answer.status} ${answer.statusText}`, details);
  }
  return answer;
}

const getJson = async (address) => (await request("GET", address)).json();
const query = (values) => new URLSearchParams(Object.entries(values).filter(([, v]) => v !== undefined && v !== false).map(([k, v]) => [k, v === true ? "1" : v]));

function versionHeaders({ hash, isNew } = {}) {
  return { ...(hash ? { "If-Match": `"${hash}"` } : {}), ...(isNew ? { "If-None-Match": "*" } : {}) };
}

/** The address of a project file, for `img.src`, `fetch` or a loader: `/files/assets/...`. */
export const fileUrl = (path) => `/files/${path.split("/").map(encodeURIComponent).join("/")}`;

/**
 * A version of a file: its `hash`, `isNew` if there must be none yet, or `force` to write whatever is there.
 * @typedef {{hash?: string, isNew?: boolean, force?: boolean}} Version
 */

export const api = {
  /** @returns {Promise<{app: string, name: string, project: string, tools: {map: boolean, story: boolean, character: boolean}}>} */
  studio: () => getJson("/api/studio"),

  /**
   * The files in a folder, by path; none if there is no such folder.
   * @param {string} dir @param {{ext?: string[], deep?: boolean, hash?: boolean}} [options]
   * @returns {Promise<{path: string, size: number, mtime: number, hash?: string}[]>}
   */
  list: async (dir, { ext = [], deep, hash } = {}) => (await getJson(`/api/list?${query({ dir, ext: ext.join(",") || undefined, deep, hash })}`)).files,

  /** A text file, or null if there is none. @returns {Promise<{path: string, text: string, hash: string} | null>} */
  async read(path) {
    const file = await getJson(`/api/file?${query({ path, optional: true })}`);
    return file.hash === null ? null : file;
  },

  /** Any file's bytes, or null if there is none. @returns {Promise<{path: string, bytes: Uint8Array, hash: string} | null>} */
  async readBytes(path) {
    const answer = await request("GET", `${fileUrl(path)}?optional=1`);
    if (answer.status === 204) return null;
    return { path, bytes: new Uint8Array(await answer.arrayBuffer()), hash: answer.headers.get("etag").replace(/"/g, "") };
  },

  /**
   * Writes one file. Throws an ApiError with status 409 if the disk has another version. Tools should rather
   * save through a {@link FileSet}, which asks the person then.
   * @param {string} path @param {string | Uint8Array | Blob} content @param {Version} version
   * @returns {Promise<{path: string, hash: string, changed: boolean}>}
   */
  write: async (path, content, version) =>
    (await request("PUT", `/api/file?${query({ path, force: version?.force })}`, { headers: versionHeaders(version), body: content })).json(),

  /** Deletes a file (a copy goes to the backups). @param {string} path @param {Version} version */
  remove: async (path, version) => (await request("DELETE", `/api/file?${query({ path, force: version?.force })}`, { headers: versionHeaders(version) })).json(),

  /**
   * Writes and deletes several files, all or none.
   * @param {({path: string, content: string | Uint8Array | Blob} & Version)[]} writes
   * @param {({path: string} & Version)[]} [deletes]
   * @returns {Promise<{path: string, hash: string | null, changed: boolean}[]>}
   */
  async writeAll(writes, deletes = []) {
    const items = await Promise.all(writes.map(async ({ content, ...rest }) => ({ ...rest, ...(typeof content === "string" ? { text: content } : { base64: await toBase64(content) }) })));
    return (await (await request("POST", "/api/files", { json: { writes: items, deletes } })).json()).results;
  },

  /**
   * Everything content can refer to: `{levels, mobs, items, sprites, heads, weapons, dialogues, cast, quests, flags, looks,
   * music, skills, jobs, roles, kit, characters, maps, portraits, textures, notes}`. Each entry has `id`, `ref` (what a
   * file writes to refer to it), `path`, `name`, and `error` if its file is broken. See DESIGN.md §3.
   */
  catalog: () => getJson("/api/catalog"),

  /**
   * Studio's own check of all content; needs no built game.
   * @returns {Promise<{ok: boolean, problems: {file: string, severity: "error" | "warning", message: string, where: any[], line: number | null}[]}>}
   */
  check: () => getJson("/api/check"),

  /**
   * The game's own check. `ok` is null if it couldn't run; `note` says why, or that the build is old.
   * @returns {Promise<{ok: boolean | null, problems: {file: string, message: string}[], ranWith: object | null, note: string}>}
   */
  validate: async () => (await request("POST", "/api/validate")).json(),

  /**
   * Starts the game in a level, in place of the one Studio started before.
   * @param {{level: string, at?: [number, number], mode?: "built" | "live", args?: string[]}} options `live` builds the
   *   sources first, and takes in changes to content while it runs
   */
  play: async (options) => (await request("POST", "/api/play", { json: options })).json(),
  /** @returns {Promise<{running: boolean, phase?: "building" | "running" | "ended", level?: string, lines: string[], code?: number, note?: string}>} */
  playing: () => getJson("/api/play"),
  stop: async () => (await request("DELETE", "/api/play")).json(),

  /**
   * Blender: own pieces for maps, and copies of maps (lib/map/BLENDER.md). A Studio that was started before it learned
   * this answers 404. Refusals are in plain words; `details.needsBlender` means that there's no Blender.
   */
  blender: {
    look: () => getJson("/api/blender"),
    /** Which program to use; null: found by itself. */
    choose: async (path) => (await request("PUT", "/api/blender", { json: { path } })).json(),
    /** `from`: the id of a piece it starts as; without it the file is empty. */
    create: async (name, from) => (await request("POST", "/api/blender/new", { json: { name, from } })).json(),
    /** Has the kit's parts put into Blender's Asset Browser. It goes on in the background: `parts` in `look()` says how far. */
    parts: async () => (await request("POST", "/api/blender/parts", { json: {} })).json(),
    open: async (file) => (await request("POST", "/api/blender/open", { json: { file } })).json(),
    copyOf: async (map) => (await request("POST", "/api/blender/map", { json: { map } })).json(),
    again: async (file) => (await request("POST", "/api/blender/again", { json: { file } })).json(),
    remove: async (piece) => (await request("POST", "/api/blender/remove", { json: { piece } })).json(),
    levels: async (maps) => (await request("POST", "/api/blender/levels", { json: { maps } })).json(),
  },
};

export async function toBase64(content) {
  const bytes = content instanceof Blob ? new Uint8Array(await content.arrayBuffer()) : content;
  let text = "";
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(text);
}

// ------------------------------------------------------------------------------------------------
// Events
// ------------------------------------------------------------------------------------------------

const listeners = { changed: new Set(), play: new Set(), reset: new Set(), connection: new Set() };
let source = null;
let lastEvent = "";
let connected = null;
/**
 * Listens to the server.
 * - `"changed"` `{path, hash}`: a file is different now (`hash` null: gone), whoever changed it.
 * - `"play"` `{state}`: the game Studio started did something; `state` is as from `api.playing()`.
 * - `"reset"`: some changes were missed; look at everything again. (A {@link FileSet} does so itself.)
 * - `"connection"` `{ok}`: the server went away or is back.
 * @param {"changed" | "play" | "reset" | "connection"} type @param {(event: object) => void} listener
 * @returns {() => void} stops listening
 */
export function onEvent(type, listener) {
  listeners[type].add(listener);
  connect();
  return () => listeners[type].delete(listener);
}

function tell(type, event) {
  for (const listener of [...listeners[type]]) listener(event);
}

function setConnected(ok) {
  if (connected === ok) return;
  const first = connected === null;
  connected = ok;
  if (!first || !ok) tell("connection", { type: "connection", ok });
}

function connect() {
  if (source || document.hidden || waiting) return;
  source = new EventSource(`/api/events?${query({ since: lastEvent || undefined })}`);
  source.onmessage = (message) => {
    if (message.lastEventId) lastEvent = message.lastEventId;
    const event = JSON.parse(message.data);
    if (event.type === "hello") setConnected(true);
    else tell(event.type, event);
  };
  source.onerror = () => {
    setConnected(false);
    // The browser tries again by itself, unless it was turned away.
    if (source?.readyState === EventSource.CLOSED) {
      source = null;
      setTimeout(connect, 2000);
    }
  };
}

// A browser opens only six connections to one server, for all tabs together, so hidden tabs let go of theirs.
// They hear what they missed when they come back.
globalThis.document?.addEventListener("visibilitychange", () => {
  if (document.hidden) {
    source?.close();
    source = null;
  } else if (Object.values(listeners).some((set) => set.size)) connect();
});

/** How many saves have been waiting for long. */
let waiting = 0;

/**
 * For a save. With six Studio windows side by side their live connections are all that the browser opens, and a save would
 * wait for ever: after a few seconds this window lets go of its own until the save is through. If that doesn't help, it
 * says what may.
 * @template T @param {() => Promise<T>} run @returns {Promise<T>}
 */
export async function patiently(run) {
  let close = null;
  let long = false;
  const letGo = setTimeout(() => {
    long = true;
    waiting++;
    source?.close();
    source = null;
  }, 2500);
  const say = setTimeout(() => (close = toast("If more than five Studio windows are open, close one of them: the browser doesn't let more of them talk to Studio at the same time.", { title: "Still saving...", kind: "info", time: 0 })), 7000);
  try {
    return await run();
  } finally {
    clearTimeout(letGo);
    clearTimeout(say);
    close?.();
    if (long && !--waiting) connect();
  }
}

// ------------------------------------------------------------------------------------------------
// Open files
// ------------------------------------------------------------------------------------------------

/**
 * The files a tool has open, with the version of each.
 *
 * ```js
 * const files = new FileSet({ onexternal: (changes) => ... });
 * const text = await files.read("assets/npcs/healer.dialogue.ron");     // null if missing
 * const outcome = await files.save({ "assets/npcs/healer.dialogue.ron": newText });
 * if (outcome.saved) history.markSaved(); else if (outcome.reload) openAgain();
 * ```
 */
export class FileSet {
  /**
   * @param {{onexternal?: (changes: {path: string, hash: string | null}[]) => void}} [options] `onexternal` is told
   *   when something else changed files of this set on the disk. Saving still asks, so it may just show a note.
   */
  constructor({ onexternal = () => {} } = {}) {
    /** The version of each file as this page knows it; null: it wasn't there. @type {Map<string, string | null>} */
    this.versions = new Map();
    this.onexternal = onexternal;
    this.saving = 0;
    this.heard = new Map();
    this.stop = [
      onEvent("changed", ({ path, hash }) => this.versions.has(path) && this.hear(path, hash)),
      onEvent("reset", () => this.lookAgain()),
    ];
  }

  /** Stops listening. */
  close() {
    this.stop.forEach((stop) => stop());
  }

  /** Opens a text file. @returns {Promise<string | null>} null if there is none; saving then makes it */
  async read(path) {
    const file = await api.read(path);
    this.versions.set(path, file?.hash ?? null);
    return file?.text ?? null;
  }

  /** @returns {Promise<Uint8Array | null>} */
  async readBytes(path) {
    const file = await api.readBytes(path);
    this.versions.set(path, file?.hash ?? null);
    return file?.bytes ?? null;
  }

  /** Says that a file isn't there yet, so that saving asks if it turns out to be. */
  expectNew(path) {
    if (!this.versions.has(path)) this.versions.set(path, null);
  }

  has(path) {
    return this.versions.has(path);
  }

  forget(path) {
    this.versions.delete(path);
  }

  /**
   * Saves files, all or none. If the disk has other versions, the person chooses what to do.
   * @param {Record<string, string | Uint8Array | Blob | null>} contents by path; null deletes the file
   * @param {{ask?: (conflicts: {path: string, hash: string | null}[], total: number) => Promise<"mine" | "theirs" | undefined>}} [options]
   *   `ask`: who decides instead of the person, for a save they didn't ask for
   * @returns {Promise<{saved: boolean, reload: boolean, paths: string[]}>} `reload`: the person wants the versions on
   *   the disk instead, so open `paths` again. Neither: they cancelled. Other failures are thrown.
   */
  async save(contents, { ask = askConflict } = {}) {
    const entries = Object.entries(contents);
    const version = (path, force) => {
      const hash = this.versions.get(path);
      return { path, ...(force ? { force: true } : hash ? { hash } : { isNew: true }) };
    };
    this.saving++;
    try {
      for (let force = new Set(); ; ) {
        try {
          const writes = entries.filter(([, content]) => content !== null).map(([path, content]) => ({ ...version(path, force.has(path)), content }));
          // What's already gone needn't be deleted.
          const deletes = entries.filter(([path, content]) => content === null && (this.versions.get(path) || force.has(path))).map(([path]) => version(path, force.has(path)));
          const results = await patiently(() => api.writeAll(writes, deletes));
          for (const { path, hash } of results) this.versions.set(path, hash);
          return { saved: true, reload: false, paths: results.filter((r) => r.changed).map((r) => r.path) };
        } catch (e) {
          if (e.status !== 409) throw e;
          const { conflicts } = e.details;
          const choice = await ask(conflicts, entries.length);
          if (choice !== "mine") return { saved: false, reload: choice === "theirs", paths: conflicts.map((c) => c.path) };
          // Only what the person was asked about: the rest is checked again.
          for (const { path, hash } of conflicts) {
            this.versions.set(path, hash);
            if (hash === null && contents[path] === null) entries.splice(entries.findIndex(([p]) => p === path), 1);
          }
        }
      }
    } finally {
      this.saving--;
      this.flush();
    }
  }

  hear(path, hash) {
    this.heard.set(path, hash);
    // A moment later: a save of our own is heard about before its answer arrives, and changes come in bunches.
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flush(), 80);
  }

  flush() {
    if (this.saving) return;
    const changes = [...this.heard].filter(([path, hash]) => this.versions.has(path) && this.versions.get(path) !== hash).map(([path, hash]) => ({ path, hash }));
    this.heard.clear();
    if (changes.length) this.onexternal(changes);
  }

  async lookAgain() {
    for (const path of this.versions.keys()) {
      const answer = await fetch(`${fileUrl(path)}?optional=1`, { method: "HEAD", cache: "no-store" }).catch(() => null);
      if (answer?.ok) this.hear(path, answer.status === 204 ? null : answer.headers.get("etag").replace(/"/g, ""));
    }
  }
}

/** @returns {Promise<"mine" | "theirs" | undefined>} */
function askConflict(conflicts, total) {
  const gone = conflicts.every((c) => c.hash === null);
  const one = conflicts.length === 1;
  const names = conflicts.map((c) => c.path);
  return dialog({
    title: gone ? (one ? "This file was deleted" : "These files were deleted") : one ? "This file has changed" : "These files have changed",
    icon: "warning",
    message: [
      gone ? "Something else deleted it since you opened it." : `Something else changed ${one ? "it" : "them"} on the disk since you opened ${one ? "it" : "them"}:`,
      { list: names },
      total > conflicts.length ? "Nothing has been saved yet." : "",
      gone ? "" : "If you keep yours, the version on the disk goes to the backups (.studio/backups).",
    ],
    buttons: [
      { label: "Cancel", value: undefined },
      ...(gone ? [] : [{ label: "Open the one on the disk", value: "theirs", title: "Your unsaved changes are lost" }]),
      { label: gone ? "Save it again" : "Keep mine", value: "mine", kind: "primary" },
    ],
  });
}

// ------------------------------------------------------------------------------------------------
// Leaving, and small helpers
// ------------------------------------------------------------------------------------------------

/**
 * Asks before the page is left with unsaved work: closing the tab, reloading, or following a link.
 * @param {() => boolean} isDirty @param {() => Promise<boolean>} [save] offers "Save"; gives whether it worked
 * @param {{ondiscard?: () => void}} [options] `ondiscard` is told when the person said "Don't save"
 */
export function guardUnsaved(isDirty, save, { ondiscard } = {}) {
  let leaving = false;
  addEventListener("beforeunload", (e) => {
    if (!leaving && isDirty()) e.preventDefault();
  });
  document.addEventListener("click", async (e) => {
    const link = e.target.closest?.("a[href]");
    if (!link || link.target || e.defaultPrevented || e.button || e.ctrlKey || e.metaKey || e.shiftKey || !isDirty()) return;
    if (link.hash && link.pathname === location.pathname) return;
    e.preventDefault();
    if (await mayLeave(isDirty, save)) {
      leaving = true;
      if (isDirty()) ondiscard?.();
      location.href = link.href;
    }
  });
}

/**
 * Asks what to do with unsaved work before opening another document.
 * @returns {Promise<boolean>} whether to go on
 */
export async function mayLeave(isDirty, save) {
  if (!isDirty()) return true;
  const choice = await dialog({
    title: "Save your changes?",
    message: "You have changes that aren't saved yet.",
    buttons: [
      { label: "Cancel", value: undefined },
      { label: "Don't save", value: "discard", kind: "danger" },
      ...(save ? [{ label: "Save", value: "save", kind: "primary" }] : []),
    ],
  });
  return choice === "discard" || (choice === "save" && (await save()));
}

/** Runs something async and shows its failure to the person. Gives undefined then. */
export async function attempt(run, what = "That didn't work") {
  try {
    return await run();
  } catch (e) {
    console.warn(e);
    toast(e.message, { kind: "error", title: what });
  }
}
