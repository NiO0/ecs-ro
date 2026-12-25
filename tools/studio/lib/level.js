/**
 * Levels: `assets/levels/<id>/<id>.level.ron` (PLAN.md 6.1, `src/level/def.rs`).
 *
 *     const file = openLevel(text);          // or newLevel({name: "Harbour", size: [48, 48]})
 *     const level = file.model;              // plain data; edit it, or edited copies of it
 *     level.npcs.push(newNpc({ name: "Ada", cell: [3, 4] }));
 *     const text = file.write(level);        // only the differences change; comments stay
 *     check(level, catalog, { path });       // [{severity, message, where, uid}]
 *
 * The model has the file's own field names, with everything optional filled in:
 *
 *     { note, name, source: "meadow.glb", grid: {min: [x, z], size: [w, h]}, max_step, walkmap, music,
 *       indoor_music, player_spawn: [x, z], spawners, warps, lamps, npcs, interiors }
 *
 * Things in the five lists also have a `uid` and a `note` (the comment above them); see schema.js.
 */

import {
  Findings, bool, cell, choice, freshUid, int, known, listOf, newFile, num, openFile, opt, str, struct, tup, uint, union,
} from "./schema.js";

/** Directions something can face, in the game's order: south first, clockwise on the screen. */
export const DIRECTIONS = ["S", "SW", "W", "NW", "N", "NE", "E", "SE"];
/** What an NPC does for the player, shown in a bubble (`src/npc/marker.rs`). */
export const ROLES = ["Talk", "Shop", "Heal", "Inn", "Warp", "Smith", "Quest", "Guard", "Weapons", "Job"];

const color = (options) => tup([num(), num(), num()], options);
const area = () => struct({ min: cell(), size: cell() });

const SPAWNER = struct({ mob: str(), count: uint(), center: cell(), radius: int(), respawn_secs: num() });
const WARP = struct({ cell: cell(), to: str(), spawn: cell() });
const LAMP = struct({
  position: tup([num(), num(), num()]),
  color: color({ def: [1, 0.8, 0.55], always: true }),
  intensity: num({ def: 60000, always: true }),
  range: num({ def: 14, always: true }),
  shadows: bool({ def: false, always: true }),
});
const GUARD = struct({
  watch: num({ def: 7, always: true }),
  leash: num({ def: 12, always: true }),
  atk: cell({ def: [30, 45], always: true }),
  attack_delay: num({ def: 1.2, always: true }),
  speed: num({ def: 5, always: true }),
});
const NPC = struct({
  name: str(),
  sprite: str(),
  head: opt(str()),
  hair: uint({ def: 0 }),
  cell: cell(),
  facing: choice(DIRECTIONS, { def: "S", always: true }),
  dialogue: str(),
  role: opt(choice(ROLES)),
  guard: opt(GUARD),
});
const VIEW = struct(
  {
    yaw: num({ def: 0, always: true }),
    pitch: num({ def: 38, always: true }),
    view_height: num({ def: 9, always: true }),
    follow: num({ def: 0.25, always: true }),
  },
  { def: { yaw: 0, pitch: 38, view_height: 9, follow: 0.25 }, always: true },
);
const INTERIOR = struct(
  {
    name: str(),
    area: area(),
    cutaway: listOf(str()),
    camera: VIEW,
    height: num({ def: 3.2, always: true }),
    sun: num({ def: 0.15, always: true }),
    ambient: num({ def: 0.5, always: true }),
  },
  { layout: "block" },
);
const things = (item, keyed, always = true) => listOf(item, { keyed, layout: "block", def: [], always });

const LEVEL = struct({
  name: str(),
  source: union({ Gltf: { file: str() } }),
  grid: area(),
  max_step: num({ def: 0.6, always: true }),
  walkmap: opt(str()),
  music: opt(str()),
  indoor_music: opt(str()),
  player_spawn: cell(),
  spawners: things(SPAWNER, "spawners"),
  warps: things(WARP, "warps"),
  lamps: things(LAMP, "lamps"),
  npcs: things(NPC, "npcs"),
  interiors: things(INTERIOR, "interiors", false),
});

/**
 * Opens a `.level.ron`'s text. Throws a RonError if it isn't RON.
 * @returns {import("./schema.js").ContentFile<any>}
 */
export function openLevel(text) {
  return flattenSource(openFile(text, LEVEL));
}

/** The source is always a glb, so the model just names its file. */
function flattenSource(file) {
  const { write } = file;
  const kind = file.model.source;
  file.model.source = kind.file ?? "";
  return {
    ...file,
    write: (model) => write({ ...model, source: kind.kind === "?" && !model.source ? kind : { kind: "Gltf", file: model.source } }),
  };
}

/**
 * A level that doesn't exist yet: an empty grid with the player in its middle.
 * @param {object} [options] any of the model's fields, and `id` (for the glb's name) and `size` ([w, h])
 */
export function newLevel({ id = "level", size = [32, 32], ...fields } = {}) {
  const model = {
    note: "",
    name: "New Level",
    source: { kind: "Gltf", file: `${id}.glb` },
    grid: { min: [-Math.floor(size[0] / 2), -Math.floor(size[1] / 2)], size: [...size] },
    max_step: 0.6,
    walkmap: null,
    music: null,
    indoor_music: null,
    player_spawn: [0, 0],
    spawners: [],
    warps: [],
    lamps: [],
    npcs: [],
    interiors: [],
    ...fields,
  };
  if (typeof model.source === "string") model.source = { kind: "Gltf", file: model.source };
  return flattenSource(newFile(model, LEVEL));
}

const maker = (type, prefix, defaults) => (fields = {}) => ({
  uid: freshUid(prefix),
  note: "",
  ...structuredClone({ ...type.empty(), ...defaults, ...fields }),
});

/** New things for a level's lists, with a fresh `uid`; `fields` overrides the defaults. */
export const newSpawner = maker(SPAWNER, "spawners", { count: 3, radius: 5, respawn_secs: 6 });
export const newWarp = maker(WARP, "warps", {});
export const newLamp = maker(LAMP, "lamps", { position: [0, 4, 0], range: 12 });
export const newNpc = maker(NPC, "npcs", {});
export const newInterior = maker(INTERIOR, "interiors", { area: { min: [0, 0], size: [4, 4] } });
/** What a guard is given when nothing else is said. */
export const newGuard = (fields = {}) => ({ ...GUARD.empty(), ...fields });

/** Whether a cell is on the level's grid. */
export function inside(level, [x, z]) {
  const { min, size } = level.grid;
  return x >= min[0] && z >= min[1] && x < min[0] + size[0] && z < min[1] + size[1];
}

const same = (a, b) => a[0] === b[0] && a[1] === b[1];
const at = ([x, z]) => `(${x}, ${z})`;

/**
 * Finds what the game would refuse (the rules of `validate` in `src/level/def.rs`, as errors), and
 * a few things that are probably mistakes (warnings).
 * @param {object} level a model
 * @param {object} [catalog] from `/api/catalog`; what it doesn't list isn't checked
 * @param {object} [context] what's known about the files next to the level. With `path` (the
 *   level's project path) it comes from the catalog.
 * @param {string} [context.path]
 * @param {boolean} [context.glb] whether the source file is there
 * @param {string[]} [context.objects] the names of the glb's objects
 * @param {{width: number, height: number} | null} [context.walkmap] the walkmap's size; null if missing
 * @returns {import("./schema.js").Problem[]}
 */
export function check(level, catalog = {}, context = {}) {
  const found = new Findings();
  const listed = catalog.levels?.find((l) => l.path === context.path);
  const sameSource = listed && listed.source?.split("/").pop() === level.source;
  const { glb = sameSource ? listed.glb : undefined, objects = sameSource ? listed.objects : undefined, walkmap = listed?.walkmap } = context;
  const levels = known(catalog, "levels");
  const mobs = known(catalog, "mobs");
  const sprites = known(catalog, "sprites");
  const dialogues = known(catalog, "dialogues");
  const music = known(catalog, "music");

  const { size } = level.grid;
  if (Math.min(...size) <= 0) found.error(`The grid must be at least 1 x 1 cells, not ${size[0]} x ${size[1]}.`, ["grid", "size"]);
  if (glb === false) found.error(`The scenery file ${level.source} isn't next to the level.`, ["source"]);
  if (level.walkmap) {
    if (walkmap === null) found.error(`The walkmap ${level.walkmap} isn't next to the level.`, ["walkmap"]);
    else if (walkmap && (walkmap.width !== size[0] || walkmap.height !== size[1])) {
      found.error(
        `The walkmap ${level.walkmap} is ${walkmap.width} x ${walkmap.height} pixels, but the grid has ${size[0]} x ${size[1]} cells; they must match.`,
        ["walkmap"],
      );
    }
  }
  if (!inside(level, level.player_spawn)) found.error(`The player starts outside the grid, at ${at(level.player_spawn)}.`, ["player_spawn"]);

  level.spawners.forEach((s, i) => {
    const where = ["spawners", i];
    const name = `The spawner of ${s.mob || "nothing"} at ${at(s.center)}`;
    if (!s.mob) found.error(`The spawner at ${at(s.center)} has no monster.`, [...where, "mob"], s.uid);
    else if (mobs && !mobs.has(s.mob)) found.error(`There is no monster called ${s.mob} (assets/mobs/${s.mob}.mob.ron).`, [...where, "mob"], s.uid);
    if (!inside(level, s.center)) found.error(`${name} is centred outside the grid.`, [...where, "center"], s.uid);
    if (s.count === 0) found.warn(`${name} spawns 0 monsters.`, [...where, "count"], s.uid);
    if (s.radius < 0) found.warn(`${name} has a radius below 0.`, [...where, "radius"], s.uid);
  });

  level.warps.forEach((w, i) => {
    const where = ["warps", i];
    const target = levels?.get(w.to);
    if (!w.to) found.error(`The warp at ${at(w.cell)} leads nowhere yet.`, [...where, "to"], w.uid);
    else if (levels && !target) found.error(`The warp at ${at(w.cell)} leads to a level that doesn't exist: ${w.to}.`, [...where, "to"], w.uid);
    if (!inside(level, w.cell)) found.error(`The warp at ${at(w.cell)} is outside the grid.`, [...where, "cell"], w.uid);
    if (same(w.cell, level.player_spawn)) found.error(`The warp at ${at(w.cell)} is on the player's starting cell.`, [...where, "cell"], w.uid);
    const grid = target && (target.path === context.path ? level.grid : target.grid);
    if (grid && !inside({ grid }, w.spawn)) {
      found.warn(`The warp at ${at(w.cell)} arrives at ${at(w.spawn)}, outside ${target.name ?? w.to}'s grid.`, [...where, "spawn"], w.uid);
    }
    if (level.warps.findIndex((o) => same(o.cell, w.cell)) !== i) found.warn(`Two warps are on cell ${at(w.cell)}.`, [...where, "cell"], w.uid);
  });

  level.npcs.forEach((n, i) => {
    const where = ["npcs", i];
    const who = n.name || `The NPC at ${at(n.cell)}`;
    for (const part of ["sprite", "head"]) {
      if (part === "sprite" && !n.sprite) found.error(`${who} has no sprite.`, [...where, part], n.uid);
      else if (n[part] !== null && sprites && !sprites.has(n[part])) found.error(`${who}'s ${part} isn't there: ${n[part]}.`, [...where, part], n.uid);
    }
    if (!n.dialogue) found.error(`${who} has nothing to say: choose a dialogue.`, [...where, "dialogue"], n.uid);
    else if (dialogues && !dialogues.has(n.dialogue)) {
      found.error(`${who}'s dialogue isn't there: ${n.dialogue} (assets/npcs/${n.dialogue}.dialogue.ron).`, [...where, "dialogue"], n.uid);
    }
    if (!inside(level, n.cell)) found.error(`${who} stands outside the grid, at ${at(n.cell)}.`, [...where, "cell"], n.uid);
    if (same(n.cell, level.player_spawn)) found.error(`${who} stands on the player's starting cell.`, [...where, "cell"], n.uid);
    if (n.guard && !(n.guard.watch > 0 && n.guard.watch <= n.guard.leash)) {
      found.error(
        `${who} guards ${n.guard.watch} cells around but gives up after ${n.guard.leash}: watch must be above 0 and no more than leash.`,
        [...where, "guard"],
        n.uid,
      );
    }
    if (level.npcs.findIndex((o) => same(o.cell, n.cell)) !== i) found.warn(`${who} shares cell ${at(n.cell)} with another NPC.`, [...where, "cell"], n.uid);
    if (level.warps.some((w) => same(w.cell, n.cell))) found.warn(`${who} stands on a warp.`, [...where, "cell"], n.uid);
    const body = sprites?.get(n.sprite);
    if (body?.headless && !n.head) found.warn(`${who}'s body is drawn without a head: choose one.`, [...where, "head"], n.uid);
  });

  for (const key of ["music", "indoor_music"]) {
    if (level[key] === null || level[key] === undefined) continue;
    if (!level[key].endsWith(".wav")) found.error(`The game only plays 16-bit .wav music, not ${level[key]}.`, [key]);
    else if (music && !music.has(level[key])) found.error(`The music isn't there: ${level[key]}.`, [key]);
  }

  level.interiors.forEach((room, i) => {
    const where = ["interiors", i];
    const error = (message, ...path) => found.error(`${room.name || "The interior"}: ${message}`, [...where, ...path], room.uid);
    const { min, size: cells } = room.area;
    if (Math.min(...cells) <= 0) error(`the room must be at least 1 x 1 cells, not ${cells[0]} x ${cells[1]}.`, "area", "size");
    else if (!inside(level, min) || !inside(level, [min[0] + cells[0] - 1, min[1] + cells[1] - 1])) {
      error("the room reaches outside the grid.", "area");
    }
    if (!room.cutaway.length) error("nothing is cut away, so the roof would hide the room.", "cutaway");
    room.cutaway.forEach((prefix, n) => {
      if (objects && !objects.some((name) => name.startsWith(prefix))) {
        error(`nothing in the scenery has a name that starts with ${JSON.stringify(prefix)}.`, "cutaway", n);
      }
    });
    const { pitch, view_height, follow } = room.camera;
    if (!(pitch >= 10 && pitch <= 80)) error(`the camera's pitch should be 10 to 80 degrees, not ${pitch}.`, "camera", "pitch");
    if (!(view_height >= 3 && view_height <= 35)) error(`the camera's view height should be 3 to 35, not ${view_height}.`, "camera", "view_height");
    for (const [what, share, ...path] of [
      ["sunlight", room.sun, "sun"],
      ["ambient light", room.ambient, "ambient"],
      ["camera's follow", follow, "camera", "follow"],
    ]) {
      if (!(share >= 0 && share <= 1)) error(`the ${what} should be 0 to 1, not ${share}.`, ...path);
    }
  });
  return found.list;
}
