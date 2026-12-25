/**
 * Finds Blender and runs it for Studio, one at a time and in the background, or opens its window for the person.
 *
 * It is only ever started with the arguments written here, never through a shell, and never lets a Blender file run
 * scripts of its own (`--disable-autoexec`): a file may come from the internet. In the background it also goes without
 * the owner's settings and add-ons, and without the internet. Only a Blender started here is ever stopped.
 */

import crypto from "node:crypto";
import { execFile, spawn } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { HttpError } from "./errors.mjs";

const SCRIPTS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../blender/studio");
const EXE = process.platform === "win32" ? "blender.exe" : "blender";
/** The first Blender the scripts work with (as the add-on's manifest says). */
const OLDEST = [4, 2];
export const GET_IT = "Blender isn't installed on this computer, or Studio can't find it. Get it from https://www.blender.org/download/ (it's free), or tell Studio where it is.";

const orNull = (promise) => promise.catch(() => null);
const asNumbers = (version) => version.split(".").map(Number);
const newer = (a, b) => a[0] - b[0] || (a[1] ?? 0) - (b[1] ?? 0) || (a[2] ?? 0) - (b[2] ?? 0);

/** The folders Blender is usually installed in, each with one or more versions in it. */
function usualPlaces() {
  const { ProgramFiles, ProgramW6432, LOCALAPPDATA } = process.env;
  const x86 = process.env["ProgramFiles(x86)"];
  if (process.platform !== "win32") return ["/usr/bin", "/usr/local/bin", "/snap/bin", "/Applications/Blender.app/Contents/MacOS"];
  return [
    ...[ProgramW6432, ProgramFiles, x86].filter(Boolean).map((f) => path.join(f, "Blender Foundation")),
    ...(LOCALAPPDATA ? [path.join(LOCALAPPDATA, "Programs", "Blender Foundation")] : []),
    ...(x86 ? [path.join(x86, "Steam", "steamapps", "common", "Blender")] : []),
  ];
}

export class Blender {
  /**
   * @param {string} root the project's real path
   * @param {object} [options] for tests
   * @param {string[]} [options.places] where to look for it, instead of the usual folders
   * @param {number} [options.minutes] how long it may work on one thing
   * @param {(exe: string, args: string[]) => Promise<void>} [options.window] opens the window
   * @param {(busy: object | null) => void} [options.tell] called when it starts on something and when it's done
   */
  constructor(root, { places = usualPlaces(), minutes = 3, window = openWindow, tell = () => {} } = {}) {
    this.root = root;
    this.places = places;
    this.limit = minutes * 60_000;
    this.window = window;
    this.tell = tell;
    this.folder = path.join(root, ".studio", "blender");
    this.settings = path.join(root, ".studio", "blender.json");
    /** What `--version` said, by program and when that was changed. */
    this.known = new Map();
    this.queue = Promise.resolve();
    this.waiting = [];
    this.now = null;
    this.child = null;
    this.closed = false;
    this.shown = new Map();
  }

  /** Clears what a crash may have left; not what's new, since another Studio may be at work on the same project. */
  async tidy() {
    for (const name of (await orNull(fs.readdir(this.folder))) ?? []) {
      const full = path.join(this.folder, name);
      const info = await orNull(fs.stat(full));
      if (info && Date.now() - info.mtimeMs > 2 * this.limit) await fs.rm(full, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
    }
  }

  // ---------------------------------------------------------------- finding it

  /** Says whether a program is a Blender that works for Studio. */
  async look(exe) {
    const info = await orNull(fs.stat(exe));
    if (!info?.isFile()) return { path: exe, version: null, problem: `There is no ${exe}.` };
    const key = `${exe}|${info.mtimeMs}|${info.size}`;
    if (!this.known.has(key)) this.known.set(key, await this.ask(exe));
    return { path: exe, ...this.known.get(key) };
  }

  async ask(exe) {
    const said = await new Promise((resolve) => {
      execFile(exe, ["--version"], { windowsHide: true, timeout: 20_000, cwd: path.dirname(exe), env: cleanEnv() }, (_, stdout) => resolve(String(stdout)));
    });
    const version = /^Blender (\d+\.\d+(?:\.\d+)?)/m.exec(said)?.[1] ?? null;
    if (!version) return { version, problem: "That program doesn't answer as Blender does." };
    if (newer(asNumbers(version), OLDEST) < 0) return { version, problem: `Blender ${version} is too old for Studio, which needs ${OLDEST.join(".")} or newer.` };
    return { version, problem: null };
  }

  /**
   * @returns {Promise<{found: boolean, path: string | null, version: string | null, chosen: string | null, message: string}>}
   *   `chosen`: the place set by the person, if any; `message`: what's wrong, in plain words
   */
  async find() {
    const chosen = await this.setting();
    let message = "";
    if (chosen) {
      const { problem, ...it } = await this.look(chosen);
      if (!problem) return { found: true, ...it, chosen, message };
      message = `The Blender that was chosen can't be used. ${problem}`;
    }
    const best = await this.search();
    if (best && !best.problem) return { found: true, path: best.path, version: best.version, chosen, message: message && `${message} Studio uses ${best.path} instead.` };
    return { found: false, path: null, version: null, chosen, message: message || best?.problem || GET_IT };
  }

  /** The newest one in the usual places. */
  async search() {
    const programs = [];
    for (const place of this.places) {
      programs.push(path.join(place, EXE));
      for (const entry of (await orNull(fs.readdir(place, { withFileTypes: true }))) ?? []) if (entry.isDirectory()) programs.push(path.join(place, entry.name, EXE));
    }
    let best = null;
    for (const exe of new Set(programs)) {
      if (!(await orNull(fs.stat(exe)))?.isFile()) continue;
      const it = await this.look(exe);
      if (!best || (best.problem && !it.problem) || (!it.problem && newer(asNumbers(it.version), asNumbers(best.version)) > 0)) best = it;
    }
    return best;
  }

  async setting() {
    const text = await orNull(fs.readFile(this.settings, "utf8"));
    try {
      const { path: chosen } = JSON.parse(text ?? "{}");
      return typeof chosen === "string" && chosen ? chosen : null;
    } catch {
      return null;
    }
  }

  /** Sets which Blender to use; null goes back to finding it. It has to be a program file of that name on this computer. */
  async choose(chosen) {
    if (chosen !== null) {
      const plain = typeof chosen === "string" ? chosen.trim().replace(/^"(.*)"$/, "$1") : "";
      if (!path.isAbsolute(plain) || /^[\\/]{2}/.test(plain) || /[\u0000-\u001f]/.test(plain)) throw new HttpError(400, `Give the whole path, such as C:\\Program Files\\Blender Foundation\\Blender 5.3\\${EXE}.`);
      let full = path.normalize(plain);
      // The folder it's in will do as well.
      if ((await orNull(fs.stat(full)))?.isDirectory()) full = path.join(full, EXE);
      if (path.basename(full).toLowerCase() !== EXE) throw new HttpError(400, `The program is called ${EXE}. Choose that file.`);
      const real = await orNull(fs.realpath(full));
      if (!real) throw new HttpError(400, `There is no ${full}.`);
      // Pages can write into the project, so nothing in there is ever started.
      if (path.basename(real).toLowerCase() !== EXE || /^[\\/]{2}/.test(real) || !path.relative(this.root, real).startsWith("..") && !path.isAbsolute(path.relative(this.root, real))) {
        throw new HttpError(400, "Studio doesn't start programs from the game's own folder.");
      }
      const { problem } = await this.look(real);
      if (problem) throw new HttpError(400, problem);
      chosen = real;
    }
    await fs.mkdir(path.dirname(this.settings), { recursive: true });
    if (chosen === null) await fs.rm(this.settings, { force: true });
    else await fs.writeFile(this.settings, `${JSON.stringify({ path: chosen }, null, 2)}\n`);
    return this.find();
  }

  // ---------------------------------------------------------------- working in the background

  /** What it's doing: `{doing, what, seconds, waiting}`, or null. */
  busy() {
    return this.now && { doing: this.now.doing, what: this.now.what, seconds: Math.round((Date.now() - this.now.since) / 1000), waiting: this.waiting.length };
  }

  /**
   * Runs one of the scripts of `tools/blender/studio/`, after those that wait already.
   * @template T
   * @param {string} script its file name
   * @param {{doing: string, what: string}} about for {@link busy}
   * @param {(folder: string) => Promise<object | null>} prepare puts what the script needs into a new, empty folder and gives
   *   the job for it (which gets `out`, that folder), or null if there's nothing to do any more
   * @param {(folder: string) => Promise<T>} take reads what the script made, before the folder is thrown away
   * @returns {Promise<T | null>}
   */
  run(script, about, prepare, take) {
    const task = { ...about };
    this.waiting.push(task);
    const run = this.queue.then(async () => {
      this.waiting.splice(this.waiting.indexOf(task), 1);
      if (this.closed) throw new HttpError(503, "Studio is closing.");
      const folder = path.join(this.folder, crypto.randomUUID());
      this.now = { ...task, since: Date.now() };
      try {
        await fs.mkdir(folder, { recursive: true });
        await fs.writeFile(path.join(this.folder, "working.json"), JSON.stringify(about));
        this.tell(this.busy());
        const job = await prepare(folder);
        if (!job) return null;
        await fs.writeFile(path.join(folder, "job.json"), JSON.stringify({ ...job, out: folder }));
        const { found, path: exe, message } = await this.find();
        if (!found) throw new HttpError(409, message, { needsBlender: true });
        await this.work(exe, path.join(SCRIPTS, script), folder);
        return await take(folder);
      } finally {
        this.now = null;
        await fs.rm(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => {});
        if (!this.waiting.length) await fs.rm(path.join(this.folder, "working.json"), { force: true }).catch(() => {});
        this.tell(this.busy());
      }
    });
    this.queue = run.catch(() => {});
    return run;
  }

  async work(exe, script, folder) {
    const args = ["--background", "--factory-startup", "--disable-autoexec", "--offline-mode", "--python-exit-code", "1", "--python", script, "--", path.join(folder, "job.json")];
    // Its temporary files go where they're cleared away with everything else.
    const env = { ...cleanEnv(), TEMP: folder, TMP: folder, TMPDIR: folder, BLENDER_USER_RESOURCES: path.join(folder, "user") };
    const child = spawn(exe, args, { cwd: path.dirname(exe), env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    this.child = child;
    let said = "";
    const hear = (data) => (said = (said + data).slice(-8000));
    child.stdout.setEncoding("utf8").on("data", hear);
    child.stderr.setEncoding("utf8").on("data", hear);
    let late = false;
    const timer = setTimeout(() => {
      late = true;
      child.kill();
    }, this.limit);
    const { code, error } = await new Promise((resolve) => {
      child.on("error", (e) => resolve({ code: -1, error: e }));
      child.on("close", (c) => resolve({ code: c }));
    });
    clearTimeout(timer);
    this.child = null;
    if (this.closed) throw new HttpError(503, "Studio is closing.");
    if (late) throw new HttpError(504, `Blender needed more than ${Math.round(this.limit / 6000) / 10} minutes, so it was stopped. Is the model very heavy?`);
    if (error) throw new HttpError(500, `Blender couldn't be started (${error.code ?? error.message}).`);
    if (code !== 0) {
      console.error(`Blender ended with ${code}:\n${said}`);
      throw new HttpError(500, "Blender stopped while it was working on this. Studio's window says more.");
    }
  }

  // ---------------------------------------------------------------- its window

  /**
   * Opens a file of the project in Blender's window. @param {string} file its full path
   * @returns {Promise<boolean>} false if it was opened a moment ago, as by a double click
   */
  async show(file) {
    const { found, path: exe, message } = await this.find();
    if (!found) throw new HttpError(409, message, { needsBlender: true });
    if (Date.now() - (this.shown.get(file) ?? 0) < 8000) return false;
    this.shown.set(file, Date.now());
    try {
      await this.window(exe, ["--disable-autoexec", file, "--python", path.join(SCRIPTS, "window.py")]);
    } catch (e) {
      this.shown.delete(file);
      throw new HttpError(500, `Blender couldn't be opened (${e.code ?? e.message}).`);
    }
    return true;
  }

  /** Stops the one working in the background. Windows stay: they're the person's. */
  async close() {
    this.closed = true;
    this.child?.kill();
    await this.queue;
  }
}

/** The environment without what would lead Blender to other scripts or another Python. */
function cleanEnv() {
  return Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(BLENDER_|PYTHON)/i.test(k)));
}

/** On its own, so that it stays when Studio is closed. */
function openWindow(exe, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(exe, args, { cwd: path.dirname(exe), env: cleanEnv(), detached: true, stdio: "ignore" });
    child.once("error", reject);
    child.once("spawn", () => {
      child.unref();
      resolve();
    });
  });
}
