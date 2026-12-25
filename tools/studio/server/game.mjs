/**
 * Runs the game for Studio: `--validate` for checking content, and playing a level. Only ever stops a
 * process that it started itself.
 */

import { execFile, spawn } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { HttpError } from "./errors.mjs";
import { newLooks, openLooks } from "../lib/sprite.js";

const EXE = process.platform === "win32" ? "ecs_ro.exe" : "ecs_ro";
const KEEP_LINES = 300;
/** Flags the game knows that would write files, or that Studio sets itself. */
const NOT_ALLOWED = new Set(["--level", "--at", "--validate", "--screenshot", "--save-dir"]);

const stat = (file) => fs.stat(file).catch(() => null);

/** The newest change among the game's sources: `{file, mtime}`. */
async function newestSource(root) {
  let newest = { file: null, mtime: 0 };
  const look = async (rel) => {
    const info = await stat(path.join(root, rel));
    if (info?.isFile() && info.mtimeMs > newest.mtime) newest = { file: rel, mtime: info.mtimeMs };
  };
  await Promise.all(["Cargo.toml", "Cargo.lock"].map(look));
  const entries = await fs.readdir(path.join(root, "src"), { recursive: true }).catch(() => []);
  await Promise.all(entries.filter((e) => e.endsWith(".rs")).map((e) => look(`src/${e.replaceAll("\\", "/")}`)));
  return newest;
}

/**
 * The newest built game, or null.
 * @returns {Promise<{exe: string, profile: string, built: number, older: boolean, newerSource: string | null} | null>}
 *   `older`: the sources have changed since it was built
 */
export async function findGame(root) {
  const found = [];
  // The last one is a copy to share (`tools/package.mjs`), where the program lies beside everything else.
  for (const [profile, rel] of [["release", `target/release/${EXE}`], ["debug", `target/debug/${EXE}`], ["release", EXE]]) {
    const info = await stat(path.join(root, rel));
    if (info?.isFile()) found.push({ exe: rel, profile, built: info.mtimeMs, size: info.size });
  }
  if (!found.length) return null;
  const { size, ...newest } = found.reduce((a, b) => (b.built > a.built ? b : a));
  const source = await newestSource(root);
  const older = source.mtime > newest.built;
  return { ...newest, older, newerSource: older ? source.file : null };
}

const capture = (command, args, options) =>
  new Promise((resolve) => {
    execFile(command, args, { windowsHide: true, maxBuffer: 16 * 1024 * 1024, ...options }, (error, stdout, stderr) =>
      resolve({ error, stdout: String(stdout), stderr: String(stderr) }),
    );
  });

export class Game {
  /**
   * @param {string} root
   * @param {object} [options]
   * @param {(state: object) => void} [options.tell] called when the game being played starts, says something or ends
   * @param {{command: string, args: string[]}} [options.instead] a stand-in for the program, for tests
   */
  constructor(root, { tell = () => {}, instead = null } = {}) {
    this.root = root;
    this.tell = tell;
    this.instead = instead;
    this.playing = null;
    this.state = { running: false, lines: [] };
  }

  /** The program to run: the newest build, run from a copy so the next build can replace the original. */
  async program() {
    const game = await findGame(this.root);
    if (this.instead) return { ...this.instead, game: game ?? { exe: "(a stand-in)", built: 0, older: false, newerSource: null }, env: {} };
    if (!game) return null;
    const original = path.join(this.root, game.exe);
    const copy = path.join(this.root, ".studio", "run", game.profile, EXE);
    const [from, to] = [await stat(original), await stat(copy)];
    if (!to || to.size !== from.size || Math.abs(to.mtimeMs - from.mtimeMs) > 1) {
      await fs.mkdir(path.dirname(copy), { recursive: true });
      try {
        await fs.copyFile(original, copy);
        await fs.utimes(copy, from.atime, from.mtime);
      } catch {
        // Perhaps the last one is still being played: run the original.
        return { command: original, args: [], game, env: await this.libraries(game.profile) };
      }
    }
    return { command: copy, args: [], game, env: await this.libraries(game.profile) };
  }

  /** Where a development build (`cargo dev`) finds Bevy and Rust's own library, which it links to. */
  async libraries(profile) {
    if (profile !== "debug") return {};
    const folders = [path.join(this.root, "target/debug"), path.join(this.root, "target/debug/deps")];
    const { error, stdout } = await capture("rustc", ["--print", "sysroot"], { cwd: this.root, timeout: 10_000 });
    if (!error && stdout.trim()) folders.push(path.join(stdout.trim(), "bin"));
    return { PATH: [...folders, process.env.PATH].join(path.delimiter) };
  }

  /**
   * The game's own check of everything under `assets/`.
   * @returns {Promise<{ok: boolean | null, problems: {file: string, message: string}[], ranWith: object | null, note: string}>}
   *   `ok` is null when it couldn't be run
   */
  validate() {
    this.validating ??= this.validateNow().finally(() => (this.validating = null));
    return this.validating;
  }

  async validateNow() {
    const program = await this.program();
    if (!program) {
      return { ok: null, problems: [], ranWith: null, note: "The game hasn't been built yet, so it can't check its content. Build it with: cargo build --release" };
    }
    const { command, args, game, env } = program;
    const { error, stdout, stderr } = await capture(command, [...args, "--validate"], {
      cwd: this.root,
      env: { ...process.env, ...env, BEVY_ASSET_ROOT: this.root },
      timeout: 120_000,
    });
    const problems = [];
    let finished = false;
    for (const line of stdout.split(/\r?\n/).filter(Boolean)) {
      if (/^\d+ problem\(s\)$/.test(line) || line === "assets: no problems found") {
        finished = true;
        continue;
      }
      // "levels/meadow/meadow.level.ron: the message", over several lines if a parser says more.
      const found = /^([^:]+\.[a-z0-9]+): (.*)$/i.exec(line);
      if (found) problems.push({ file: `assets/${found[1]}`, message: found[2] });
      else if (problems.length) problems.at(-1).message += `\n${line}`;
    }
    const note = game.older ? `This game was built before ${game.newerSource} last changed, so it may refuse newer things. Build it again to be sure.` : "";
    if (!finished) {
      const why = (stderr.trim() || error?.message || "it said nothing").split("\n").slice(-3).join("\n");
      return { ok: null, problems, ranWith: game, note: `The game's check stopped early: ${why}` };
    }
    return { ok: problems.length === 0, problems, ranWith: game, note };
  }

  /**
   * Starts the game in a level, in place of the one Studio started before.
   * @param {{level: string, at?: [number, number], mode?: "built" | "live", args?: string[], wear?: {body: string, head?: string | null}}} request `level`
   *   is an asset path (`levels/meadow/meadow.level.ron`); a project path works too. `wear` dresses every class in this body (and head)
   *   for this game only: `assets/looks.ron` stays as it is
   */
  play(request) {
    // One after the other: pressing Play twice must not start two games.
    const run = (this.turn ?? Promise.resolve()).then(() => this.playNow(request));
    this.turn = run.catch(() => {});
    return run;
  }

  async playNow({ level, at, mode = "built", args = [], wear = null }) {
    if (typeof level !== "string" || !level.endsWith(".level.ron")) throw new HttpError(400, "Say which level to play.");
    const asset = level.replace(/^assets\//, "");
    if (!Array.isArray(args) || args.length > 40 || !args.every((a) => typeof a === "string" && a.length < 6000 && !/[\u0000-\u001f]/.test(a))) {
      throw new HttpError(400, "The game's flags must be a short list of words.");
    }
    const barred = args.find((a) => NOT_ALLOWED.has(a.split("=")[0]));
    if (barred) throw new HttpError(400, `${barred} can't be used here.`);
    const flags = ["--level", asset];
    if (at !== undefined && at !== null) {
      if (!Array.isArray(at) || at.length !== 2 || !at.every(Number.isFinite)) throw new HttpError(400, "The place to start must be two numbers: [x, z].");
      flags.push("--at", at.map((n) => Math.floor(n)).join(","));
    }
    flags.push(...args);
    const assets = wear ? await this.dressed(wear) : this.root;

    let command;
    let ranWith = null;
    let extra = {};
    if (mode === "live") {
      const cargo = this.instead ?? { command: "cargo", args: ["run", "--features", "dev", "--"] };
      command = [cargo.command, ...cargo.args, ...flags];
      // Without it several copies of the compiler's data fill the memory (see Cargo.toml).
      extra = { CARGO_INCREMENTAL: "0" };
    } else if (mode === "built") {
      const program = await this.program();
      if (!program) throw new HttpError(409, "The game hasn't been built yet. Build it with: cargo build --release, or play it live.");
      command = [program.command, ...program.args, ...flags];
      ranWith = program.game;
      extra = program.env;
    } else {
      throw new HttpError(400, 'The mode is "built" or "live".');
    }

    await this.stop();
    const state = {
      running: true,
      phase: mode === "live" ? "building" : "running",
      mode,
      level: asset,
      ranWith,
      note: ranWith?.older ? `This game was built before ${ranWith.newerSource} last changed.` : "",
      started: Date.now(),
      lines: [],
      code: null,
    };
    const child = spawn(command[0], command.slice(1), {
      cwd: this.root,
      env: { ...process.env, ...extra, BEVY_ASSET_ROOT: assets },
      stdio: ["ignore", "pipe", "pipe"],
    });
    this.playing = child;
    this.state = state;
    let rest = "";
    const hear = (data) => {
      const lines = (rest + data).split(/\r?\n/);
      rest = lines.pop();
      for (const line of lines) {
        const plain = line.replace(/\u001b\[[0-9;]*m/g, "").trimEnd();
        if (!plain) continue;
        state.lines.push(plain);
        if (/^\s*Running `/.test(plain)) state.phase = "running";
      }
      if (state.lines.length > KEEP_LINES) state.lines.splice(0, state.lines.length - KEEP_LINES);
      this.tellSoon(state);
    };
    child.stdout.setEncoding("utf8").on("data", hear);
    child.stderr.setEncoding("utf8").on("data", hear);
    child.ended = new Promise((resolve) => {
      const end = (code, message) => {
        if (!state.running) return resolve();
        if (rest) hear("\n");
        state.running = false;
        state.phase = "ended";
        state.code = code;
        if (message) state.lines.push(message);
        if (this.playing === child) this.playing = null;
        if (wear && !this.playing) this.undress().catch(() => {}); // the next one in a look clears it too
        this.tell(this.report(state));
        resolve();
      };
      child.on("error", (e) => end(-1, e.code === "ENOENT" ? `${command[0]} isn't installed, or can't be found.` : `The game couldn't start: ${e.message}`));
      child.on("close", (code) => end(code));
    });
    this.tell(this.report(state));
    return this.report(state);
  }

  /**
   * A stand-in for the project whose `assets/` is the real one but for `looks.ron`: folders are links to the real folders, and the few files beside
   * them are copies. So a look can be tried without changing what everybody wears.
   * @param {{body: string, head?: string | null}} wear @returns {Promise<string>} the folder to give the game as its root
   */
  async dressed({ body, head = null }) {
    const isSheet = (ref) => typeof ref === "string" && /^[\w./-]+\.sprite\.ron$/.test(ref) && !ref.split("/").includes("..");
    for (const ref of [body, head]) {
      if (ref === null) continue;
      if (!isSheet(ref) || !(await stat(path.join(this.root, "assets", ref)))) throw new HttpError(400, `There's no sheet ${ref} to wear.`);
    }
    const root = path.join(this.root, ".studio", "wear");
    const folder = path.join(root, "assets");
    await this.undress();
    await fs.mkdir(folder, { recursive: true });
    for (const entry of await fs.readdir(path.join(this.root, "assets"), { withFileTypes: true })) {
      const [from, to] = [path.join(this.root, "assets", entry.name), path.join(folder, entry.name)];
      if (entry.isDirectory()) await fs.symlink(from, to, "junction");
      else if (entry.isFile() && entry.name !== "looks.ron") await fs.copyFile(from, to);
    }
    const text = await fs.readFile(path.join(this.root, "assets/looks.ron"), "utf8").catch(() => null);
    const looks = text === null ? newLooks() : openLooks(text);
    looks.model.default = { ...looks.model.default, body, head };
    looks.model.classes = [];
    await fs.writeFile(path.join(folder, "looks.ron"), looks.write(looks.model));
    return root;
  }

  /** Takes the stand-in away. Only what's directly in it: `unlink` and `rmdir` remove a link, never what it leads to. */
  async undress() {
    const folder = path.join(this.root, ".studio", "wear", "assets");
    for (const entry of await fs.readdir(folder, { withFileTypes: true }).catch(() => [])) {
      const at = path.join(folder, entry.name);
      if (entry.isSymbolicLink()) await fs.unlink(at).catch(() => fs.rmdir(at));
      else if (entry.isFile()) await fs.unlink(at);
    }
  }

  /** What's told about the game being played: its state and last lines. */
  report(state = this.state) {
    return { ...state, lines: state.lines.slice(-60) };
  }

  tellSoon(state) {
    this.pending ??= setTimeout(() => {
      this.pending = null;
      this.tell(this.report(state));
    }, 200).unref();
  }

  /** Stops the game Studio started, if it still runs. */
  async stop() {
    const child = this.playing;
    if (!child || child.exitCode !== null || child.signalCode !== null) return false;
    // While we hold on to the child its number can't have gone to another program. Cargo runs the game
    // as a child of its own, so the whole family goes.
    if (process.platform === "win32") await capture("taskkill", ["/PID", String(child.pid), "/T", "/F"], {});
    else child.kill();
    await Promise.race([child.ended, new Promise((r) => setTimeout(r, 5000).unref())]);
    return true;
  }
}
