/**
 * `/api/catalog`: everything content can refer to, with what a drop-down or a thumbnail needs, and
 * `/api/check`: Studio's own check of all content.
 *
 * Every entry has `id`, `ref` (what a file writes to refer to it), `path` (where it is in the project)
 * and `name`. A file that can't be read is listed all the same, with an `error`.
 */

import path from "node:path";
import { read } from "../lib/ron.js";
import { ROLES, check as checkLevel, openLevel } from "../lib/level.js";
import { check as checkDialogue, openDialogue } from "../lib/dialogue.js";
import { checkCast, checkQuest, openCast, openQuest } from "../lib/story.js";
import { Sheet, checkLooks, checkSprite, openAttach, openFrames, openLooks, openSprite, sidecars } from "../lib/sprite.js";
import { isPng, pngSize } from "../lib/png.js";
import { ownFile } from "../lib/map/ownpieces.js";

/** "job_master" → "Job Master" */
export const humanName = (id) => id.replace(/[_-]+/g, " ").replace(/(^|\s)\S/g, (c) => c.toUpperCase()).trim();

/** The folder a file is in, and a path from there. */
const beside = (file, name) => path.posix.join(path.posix.dirname(file), name);
const withoutAssets = (file) => file.replace(/^assets\//, "");

export class Catalog {
  /**
   * @param {import("./store.mjs").Store} store
   * @param {object} read how to read what isn't content; both give null for a missing file
   * @param {(name: string) => Promise<Buffer | null>} read.kit a file of the map builder's kit
   * @param {(file: string) => Promise<Buffer | null>} read.source a file of the game's source code
   */
  constructor(store, { kit, source }) {
    this.store = store;
    this.readKit = kit;
    this.readSource = source;
    /** What was made of a file, by path: {hash, value}. */
    this.made = new Map();
  }

  /** `make(bytes)` for a file, or what it gave last time if the file hasn't changed; null if missing. */
  async from(file, make, key = "") {
    const info = await this.store.stat(file).catch(() => null);
    if (!info) return null;
    const known = this.made.get(file + key);
    if (known?.hash === info.hash) return known.value;
    const { bytes, hash } = await this.store.read(file);
    const value = await make(bytes);
    this.made.set(file + key, { hash, value });
    return value;
  }

  async files(dir, ext) {
    return (await this.store.list(dir, { ext: [ext], deep: true })).map((f) => f.path);
  }

  /** One kind of content file, each turned into an entry by `describe(file model, path)`. */
  async entries(dir, ext, open, describe, ref) {
    const files = await this.files(dir, ext);
    return Promise.all(
      files.map(async (file) => {
        const id = path.posix.basename(file).slice(0, -ext.length);
        const base = { id, ref: ref ? ref(file, id) : id, path: file, name: humanName(id) };
        try {
          return { ...base, ...(await describe(await this.from(file, (bytes) => open(bytes.toString("utf8"))), file)) };
        } catch (e) {
          return { ...base, error: e.message };
        }
      }),
    );
  }

  async build() {
    const [levels, mobs, items, sprites, dialogues, cast, quests, music, portraits, textures, characters, maps, kit, rust, looks] = await Promise.all([
      this.entries("assets/levels", ".level.ron", openLevel, (f, file) => this.level(f, file), withoutAssets),
      this.entries("assets/mobs", ".mob.ron", read, (m) => ({ name: m.name, sprite: m.sprite, level: m.level, drops: (m.drops ?? []).map((d) => d.item) })),
      this.entries("assets/items", ".item.ron", read, (i) => ({
        name: i.name,
        icon: i.icon ? `assets/${i.icon}` : null,
        weight: i.weight ?? 0,
        description: i.description ?? "",
        weapon: i.weapon ? { kind: i.weapon.kind?.variant, sprite: i.weapon.sprite, row: i.weapon.row ?? 0 } : null,
      })),
      this.entries("assets/sprites", ".sprite.ron", openSprite, (f, file) => this.sprite(f, file), withoutAssets),
      this.entries("assets/npcs", ".dialogue.ron", openDialogue, (f) => ({
        speaker: f.model.speaker,
        start: f.model.start,
        nodes: f.model.nodes.map((n) => n.id),
        preview: f.model.nodes.find((n) => n.id === f.model.start)?.say[0] ?? "",
        ...firstError(f),
      })),
      this.entries("assets/story", ".cast.ron", openCast, ({ model, ...f }) => ({
        name: model.name,
        title: model.title,
        portrait: model.portrait ? `assets/${model.portrait}` : null,
        sprite: model.sprite,
        head: model.head,
        hair: model.hair,
        role: model.role,
        dialogue: model.dialogue,
        ...firstError(f),
      })),
      this.entries("assets/story", ".quest.ron", openQuest, ({ model, ...f }) => ({
        name: model.name,
        summary: model.summary,
        giver: model.giver,
        steps: model.steps.map(({ id, text }) => ({ id, text })),
        ...firstError(f),
      })),
      this.plain("assets/audio/bgm", ".wav", withoutAssets),
      this.plain("assets/ui/portraits", ".png", withoutAssets),
      this.plain("art/textures", ".png"),
      this.json("art/characters", "character.json", (file) => path.posix.basename(path.posix.dirname(file))),
      this.json("art/maps", ".map.json", (file) => path.posix.basename(file).slice(0, -".map.json".length)),
      this.kit(),
      this.rust(),
      this.looks(),
    ]);
    for (const dialogue of dialogues) {
      dialogue.usedBy = levels.flatMap((l) => (l.npcs ?? []).filter((n) => n.dialogue === dialogue.id).map((n) => ({ level: l.id, npc: n.name })));
    }
    return {
      levels, mobs, items, sprites,
      heads: sprites.filter((s) => s.kind === "heads"),
      weapons: sprites.filter((s) => s.kind === "weapon"),
      dialogues, cast, quests, flags: await this.flags(), looks, music, ...rust, kit, characters, maps, portraits, textures,
    };
  }

  /** What each class wears (`assets/looks.ron`): `default`, then the classes with their own. */
  async looks() {
    const file = "assets/looks.ron";
    try {
      const opened = await this.from(file, (bytes) => openLooks(bytes.toString("utf8")));
      if (!opened) return [];
      const looks = opened.model;
      const entry = (id, { body, head }) => ({ id, ref: id, path: file, name: humanName(id), body, head });
      return [entry("default", looks.default), ...looks.classes.map((c) => entry(c.id, c))];
    } catch (e) {
      return [{ id: "default", ref: "default", path: file, name: "Default", error: e.message }];
    }
  }

  /** The words the story remembers: which conversations set or clear each flag, and which ask for it. */
  async flags() {
    const flags = new Map();
    const note = (flag, kind, dialogue) => {
      if (!flag) return;
      if (!flags.has(flag)) flags.set(flag, { id: flag, ref: flag, path: "", name: humanName(flag), set_by: [], read_by: [] });
      const list = flags.get(flag)[kind];
      if (!list.includes(dialogue)) list.push(dialogue);
    };
    for (const file of await this.files("assets/npcs", ".dialogue.ron")) {
      const id = path.posix.basename(file, ".dialogue.ron");
      const talk = await this.from(file, (bytes) => openDialogue(bytes.toString("utf8"))).catch(() => null);
      if (!talk) continue;
      const read = (condition) => (condition.kind === "Not" ? read(condition.condition) : condition.kind === "Flag" && note(condition.flag, "read_by", id));
      talk.model.starts.forEach((s) => s.when.forEach(read));
      for (const node of talk.model.nodes) {
        for (const e of node.effects) if (e.kind === "SetFlag" || e.kind === "ClearFlag") note(e.flag, "set_by", id);
        for (const c of node.then.choices ?? []) c.when?.forEach(read);
      }
    }
    return [...flags.values()].sort((a, b) => (a.id < b.id ? -1 : 1));
  }

  async level(file, at) {
    const { model } = file;
    const source = beside(at, model.source);
    const glb = await this.from(source, glbNames);
    const walkmap = model.walkmap ? await this.from(beside(at, model.walkmap), (bytes) => (isPng(bytes) ? pngSize(bytes) : null)) : null;
    return {
      name: model.name,
      source,
      glb: glb !== null,
      objects: glb ?? [],
      walkmap,
      grid: model.grid,
      player_spawn: model.player_spawn,
      npcs: model.npcs.map(({ name, cell, dialogue, sprite }) => ({ name, cell, dialogue, sprite })),
      warps: model.warps.map(({ cell, to, spawn }) => ({ cell, to, spawn })),
      music: model.music,
      ...firstError(file),
    };
  }

  async sprite(file, at) {
    const { model } = file;
    const image = beside(at, model.image);
    const frames = await this.from(beside(at, model.frames), (bytes) => openFrames(bytes.toString("utf8")).model);
    if (!frames) throw new Error(`The frame list ${model.frames} isn't there.`);
    const sheet = new Sheet(model, frames);
    const idle = sheet.resolve("idle")?.strips[0];
    const first = idle ? sheet.frameAt(idle[0], idle[1]) : null;
    const kind = { FromTop: "heads", Center: "weapon" }[model.pivot.kind] ?? "body";
    const heads = sidecars(at).heads;
    return {
      kind,
      image,
      size: frames.size,
      rows: sheet.rows,
      // Bodies drawn without a head say where one goes.
      headless:
        kind === "body" &&
        (model.head_anchor !== null || model.animations.some((a) => a.head_anchor || a.head_anchors.length) || (await this.store.stat(heads)) !== null),
      animations: model.animations.map((a) => a.id),
      thumb: first ? { image, rect: [first.x, first.y, first.w, first.h] } : null,
      ...firstError(file),
    };
  }

  async plain(dir, ext, ref) {
    return (await this.files(dir, ext)).map((file) => {
      const id = path.posix.basename(file).slice(0, -ext.length);
      return { id, ref: ref ? ref(file) : id, path: file, name: humanName(id) };
    });
  }

  /** Studio's own projects: their name and size, if they say. */
  async json(dir, ext, idOf) {
    const files = (await this.files(dir, ext)).filter((f) => !ext.startsWith("character") || path.posix.basename(f) === ext);
    return Promise.all(
      files.map(async (file) => {
        const id = idOf(file);
        const base = { id, ref: id, path: file, name: humanName(id) };
        try {
          const { name, size, level } = await this.from(file, (bytes) => JSON.parse(bytes.toString("utf8")));
          return { ...base, ...(typeof name === "string" && name ? { name } : {}), ...(size ? { size } : {}), ...(level ? { level } : {}) };
        } catch (e) {
          return { ...base, error: `This isn't valid JSON: ${e.message}` };
        }
      }),
    );
  }

  async kit() {
    const bytes = await this.readKit("catalog.json");
    if (!bytes) return [];
    try {
      return JSON.parse(bytes.toString("utf8")).pieces.map((piece) => ({
        ...piece,
        ref: piece.id,
        path: ownFile(piece.file) ?? `tools/studio/kit/${piece.file}`,
        url: `/kit/${piece.file}`,
        thumb: piece.thumb ? `/kit/${piece.thumb}` : null,
      }));
    } catch (e) {
      return [{ id: "?", ref: "?", path: "tools/studio/kit/catalog.json", name: "The kit", error: e.message }];
    }
  }

  /** What only the game's source code says: skills, classes and roles. */
  async rust() {
    const source = async (file) => (await this.readSource(file))?.toString("utf8") ?? "";
    const [skillSource, jobSource, roleSource] = await Promise.all(["src/skills/defs.rs", "src/progression/tables.rs", "src/npc/marker.rs"].map(source));
    const notes = [];
    const orElse = (found, fallback, what) => {
      if (found.length) return found;
      notes.push(`Couldn't read the ${what} from the game's source code, so this is a list from when Studio was made.`);
      return fallback;
    };
    const jobs = orElse(readJobs(jobSource), FALLBACK_JOBS, "classes");
    const skills = orElse(readSkills(skillSource), FALLBACK_SKILLS, "skills");
    const roles = orElse(readRoles(roleSource), ROLES.map((id) => ({ id })), "roles");
    const exists = async (file) => ((await this.store.stat(file)) ? file : null);
    return {
      skills: await Promise.all(skills.map(async (s) => ({ ...s, ref: s.id, path: "src/skills/defs.rs", icon: await exists(`assets/ui/skills/${s.id}.png`) }))),
      jobs: jobs.map((j) => ({ ...j, ref: j.id, path: "src/progression/tables.rs" })),
      roles: await Promise.all(roles.map(async ({ id }) => ({ id, ref: id, path: "src/npc/marker.rs", name: id, icon: await exists(`assets/ui/npc_roles/${id.toLowerCase()}.png`) }))),
      notes,
    };
  }

  /**
   * Studio's own check of every content file: the game's rules, without needing a built game.
   * @returns {Promise<{file: string, severity: string, message: string, where: any[], line: number | null}[]>}
   */
  async checkAll() {
    const catalog = await this.build();
    const all = [];
    const run = async (dir, ext, open, check) => {
      for (const file of await this.files(dir, ext)) {
        const add = (problems, locate) => {
          for (const p of problems) all.push({ file, ...p, line: locate?.(p.where)?.line ?? null });
        };
        try {
          const opened = await this.from(file, (bytes) => open(bytes.toString("utf8")));
          add(opened.problems, opened.locate);
          add(await check(opened.model, file), opened.locate);
        } catch (e) {
          add([{ severity: "error", message: `This file can't be read: ${e.reason ?? e.message}`, where: [] }], () => ({ line: e.line ?? null }));
        }
      }
    };
    const optional = async (file, open) => (await this.from(file, (bytes) => open(bytes.toString("utf8")), "#model"))?.model ?? null;
    await run("assets/levels", ".level.ron", openLevel, (m, file) => checkLevel(m, catalog, { path: file }));
    await run("assets/npcs", ".dialogue.ron", openDialogue, (m) => checkDialogue(m, catalog));
    await run("assets/story", ".cast.ron", openCast, (m, file) => checkCast(m, catalog, { id: path.posix.basename(file, ".cast.ron") }));
    await run("assets/story", ".quest.ron", openQuest, (m) => checkQuest(m, catalog));
    await run("assets/sprites", ".sprite.ron", openSprite, async (m, file) => {
      const { heads, weapons } = sidecars(file);
      return checkSprite(m, catalog, {
        frames: await optional(beside(file, m.frames), openFrames),
        heads: await optional(heads, openAttach),
        weapons: await optional(weapons, openAttach),
        image: await this.from(beside(file, m.image), (bytes) => (isPng(bytes) ? pngSize(bytes) : true)),
      });
    });
    await run("assets", "looks.ron", openLooks, (m) => checkLooks(m, catalog));
    for (const kind of ["mobs", "items"]) {
      for (const { path: file, error } of catalog[kind]) if (error) all.push({ file, severity: "error", message: `This file can't be read: ${error}`, where: [], line: null });
    }
    return all;
  }
}

const firstError = ({ problems }) => (problems?.length ? { error: problems[0].message } : {});

/** The names of a glb's objects (its nodes and meshes), each once. */
export function glbNames(bytes) {
  if (bytes.length < 20 || bytes.readUInt32LE(0) !== 0x46546c67) return [];
  try {
    const json = JSON.parse(bytes.subarray(20, 20 + bytes.readUInt32LE(12)).toString("utf8"));
    return [...new Set([...(json.nodes ?? []), ...(json.meshes ?? [])].map((n) => n.name).filter(Boolean))];
  } catch {
    return [];
  }
}

const unquote = (text) => text.replace(/\\(.)/g, "$1");

/** The skill table in `src/skills/defs.rs`: `active(Id, "Name", "key", Job::Mage, 10, ..., "description")`. */
export function readSkills(source) {
  const table = source.slice(source.indexOf("pub const SKILLS"));
  const entry = /(?:Quest\s*\{\s*teacher:\s*"([^"]*)"\s*\}\s*,\s*\.\.\s*)?\b(active|passive)\(\s*\w+,\s*"((?:[^"\\]|\\.)*)",\s*"([a-z0-9_]+)",\s*Job::(\w+),\s*(\d+)\s*,[^"]*"((?:[^"\\]|\\.)*)"\s*\)/g;
  return [...table.matchAll(entry)].map(([, teacher, kind, name, id, job, level, description]) => ({
    id,
    name: unquote(name),
    job: job.toLowerCase(),
    kind,
    max_level: Number(level),
    teacher: teacher ?? null,
    description: unquote(description),
  }));
}

/** The classes in `src/progression/tables.rs`, from its `key` and `name` functions. */
export function readJobs(source) {
  const arms = (fn) => {
    const start = source.indexOf(`pub fn ${fn}(self)`);
    if (start < 0) return new Map();
    const body = source.slice(start, source.indexOf("\n    }\n", start));
    return new Map([...body.matchAll(/Job::(\w+)\s*=>\s*"([^"]*)"/g)].map(([, job, text]) => [job, text]));
  };
  const names = arms("name");
  return [...arms("key")].map(([job, id]) => ({ id, name: names.get(job) ?? job }));
}

/** The variants of `NpcRole` in `src/npc/marker.rs`. */
export function readRoles(source) {
  const body = /pub enum NpcRole\s*\{([^}]*)\}/.exec(source)?.[1] ?? "";
  return [...body.replace(/\/\/.*$/gm, "").matchAll(/\b([A-Z]\w*)\b/g)].map(([, id]) => ({ id }));
}

const FALLBACK_JOBS = ["novice", "swordman", "mage", "archer", "acolyte", "merchant", "thief"].map((id) => ({ id, name: humanName(id) }));
const FALLBACK_SKILLS = Object.entries({
  novice: "basic_skill first_aid play_dead",
  swordman: "sword_mastery increase_hp_recovery bash magnum_break",
  mage: "increase_sp_recovery fire_bolt cold_bolt lightning_bolt napalm_beat",
  archer: "owls_eye vultures_eye double_strafe arrow_shower",
  acolyte: "heal divine_protection blessing increase_agi",
  merchant: "enlarge_weight_limit mammonite loud_exclamation",
  thief: "double_attack improve_dodge steal envenom back_slide hiding shadow_step back_stab",
}).flatMap(([job, ids]) => ids.split(" ").map((id) => ({ id, name: humanName(id), job })));
