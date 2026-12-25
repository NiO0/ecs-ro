/**
 * The whole story as one document: every cast member, conversation, quest and level, and the writers' notes.
 *
 * The **book** is a plain object, `{[path]: model}`, so one undo history covers everything, also changes that touch many
 * files at once (renaming someone). A model is as from `dialogue.js`, `story.js` and `level.js`, plus `src`: which opened
 * file it's written back through (see {@link Sources}). A path that's missing is a file that doesn't exist (any more).
 *
 *     const sources = new Sources();
 *     const { book, broken } = openBook([{ path, text }], sources);
 *     book["assets/npcs/healer.dialogue.ron"].start = "hi";
 *     const text = writeFile(book, "assets/npcs/healer.dialogue.ron", sources);
 */

import { newDialogue, openDialogue } from "../dialogue.js";
import { openLevel } from "../level.js";
import { RonError } from "../ron.js";
import { newCast, newQuest, openCast, openQuest } from "../story.js";
import { openMapPeople } from "./mappeople.js";
import { STORY_PATH, LAYOUT_PATH, openLayout, openNotes, writeLayout, writeNotes } from "./notes.js";

export { STORY_PATH, LAYOUT_PATH };

/** The kinds of files the game reads. `one` and `many` are what the person sees. */
export const KINDS = {
  talk: { dir: "assets/npcs", ext: ".dialogue.ron", one: "conversation", many: "conversations", icon: "speech", open: openDialogue, create: newDialogue },
  cast: { dir: "assets/story", ext: ".cast.ron", one: "character", many: "characters", icon: "person", open: openCast, create: newCast },
  quest: { dir: "assets/story", ext: ".quest.ron", one: "quest", many: "quests", icon: "quest", open: openQuest, create: newQuest },
  level: { dir: "assets/levels", ext: ".level.ron", one: "level", many: "levels", icon: "map", open: openLevel },
  /** The Map Builder's side of a level: only its people, to keep them the same as the level's. */
  map: { dir: "art/maps", ext: ".map.json", one: "map", many: "maps", icon: "map", open: openMapPeople },
};
/** Portraits, which are part of the book only while they're new: `{src}`, with a source that has the PNG's bytes. */
export const PORTRAIT_DIR = "assets/ui/portraits";
/** Files Studio alone reads. */
const OWN = {
  [STORY_PATH]: { kind: "notes", open: openNotes, write: writeNotes },
  [LAYOUT_PATH]: { kind: "layout", open: openLayout, write: writeLayout },
};

/** The project path of something: `pathOf("talk", "healer")`. Levels sit in a folder of their own. */
export const pathOf = (kind, id) => (kind === "level" ? `${KINDS.level.dir}/${id}/${id}.level.ron` : `${KINDS[kind].dir}/${id}${KINDS[kind].ext}`);

/** What a path is: `{kind, id}` (the kinds of KINDS, "notes", "layout" and "portrait"), or null if the story has nothing to do with it. */
export function kindOf(path) {
  if (OWN[path]) return { kind: OWN[path].kind, id: "" };
  const name = path.slice(path.lastIndexOf("/") + 1);
  if (path === `${PORTRAIT_DIR}/${name}` && name.endsWith(".png")) return { kind: "portrait", id: name.slice(0, -4) };
  for (const [kind, { dir, ext }] of Object.entries(KINDS)) {
    // Only levels have folders of their own.
    if (path.startsWith(`${dir}/`) && path.endsWith(ext) && (kind === "level" || path === `${dir}/${name}`)) return { kind, id: name.slice(0, -ext.length) };
  }
  return null;
}

/** The opened files behind the models. A model finds its own by `src`, whatever its path has become since. */
export class Sources {
  constructor() {
    this.files = new Map();
    this.next = 1;
  }
  /** Keeps a file and gives the `src` for its model. */
  add(file) {
    const src = `f${this.next++}`;
    this.files.set(src, file);
    return src;
  }
  get(src) {
    return this.files.get(src);
  }
}

/**
 * Opens one file's text as a model for the book. Throws an error if it can't be read, or is so wrong that it couldn't be written back: such a
 * file is left alone. {@link whyBroken} tells what's wrong with it.
 */
export function openModel(path, text, sources) {
  const what = kindOf(path);
  const file = (OWN[path] ?? KINDS[what.kind]).open(text);
  if (file.problems?.length) {
    // Two nodes with one name can't be told apart.
    const twice = file.problems.find((p) => p.message.endsWith(" is here twice"));
    if (twice) {
      const name = `${JSON.stringify(twice.where.at(-1))}:`;
      const second = text.indexOf(name, text.indexOf(name) + 1);
      throw new RonError(`two entries are called ${name.slice(0, -1)}. Give one of them another name`, text, Math.max(0, second));
    }
    try {
      file.write(file.model);
    } catch {
      const { message, where } = file.problems.find((p) => / should be /.test(p.message)) ?? file.problems[0];
      throw Object.assign(new Error(message), { line: file.locate(where)?.line });
    }
  }
  return { ...file.model, src: sources.add(file) };
}


/** A new file's model; `fields` as for `newDialogue`, `newCast` and `newQuest`. */
export function newModel(kind, fields, sources) {
  const file = KINDS[kind].create(fields);
  return { ...file.model, src: sources.add(file) };
}

/** A copy of a model for another file, comments included. */
export function copyModel(book, path, sources) {
  return openModel(path, writeFile(book, path, sources), sources);
}

/**
 * What's wrong with a text that `openModel` threw an error for.
 * @returns {{message: string, line: number | null}} the line where reading stopped, if it's known
 */
export function whyBroken(error, text = "") {
  if (!(error instanceof SyntaxError)) {
    // What was found is quoted as programs do it: "\"Healer\"".
    const reason = (error.reason ?? error.message).replace(/found ("(?:[^"\\]|\\.)*")$/, (_, found) => `found ${JSON.parse(found)}`);
    return { message: reason, line: error.line ?? null };
  }
  // JSON's own errors name the place in many ways, or only quote what's around it.
  const { message } = error;
  const around = /"((?:[^"]|"(?! is not))*)"(?:\.\.\.)? is not valid JSON/.exec(message)?.[1];
  const at = around ? text.indexOf(around) : /end of JSON|Unterminated/.test(message) ? text.trimEnd().length : Number(/at position (\d+)/.exec(message)?.[1] ?? NaN);
  const found = /^Unexpected token '(.+?)'/.exec(message)?.[1];
  const line = Number(/\(line (\d+)/.exec(message)?.[1]) || (at >= 0 ? text.slice(0, at + (around && found ? Math.max(0, around.indexOf(found)) : 0)).split("\n").length : null);
  return { message: JSON_MISTAKES.find(([sign]) => sign.test(message))?.[1] ?? message, line };
}
/** What `JSON.parse` complains about, in words for people. */
const JSON_MISTAKES = [
  [/end of JSON|Unterminated/, "the file ends too early"],
  [/Expected ',' or '(.)'/, "a comma or a closing bracket is missing"],
  [/control character/, 'a closing quote (") is missing'],
  [/property name/, "there's a comma too many, or a name without quotes"],
  [/non-whitespace character after/, "there's more after the last bracket"],
  [/Expected ':'/, "a colon (:) is missing after a name"],
  [/Unexpected token/, "something is missing, or is there that doesn't belong"],
];

/**
 * Opens files. What can't be read is told in `broken` and left alone.
 * @param {{path: string, text: string}[]} files @param {Sources} sources
 * @returns {{book: Record<string, object>, broken: Map<string, {message: string, line: number | null}>}}
 */
export function openBook(files, sources) {
  const book = {};
  const broken = new Map();
  for (const { path, text } of files) {
    try {
      book[path] = openModel(path, text, sources);
    } catch (e) {
      broken.set(path, whyBroken(e, text));
    }
  }
  return { book, broken };
}

/** A file's text with the model's content: only the differences to the text it was opened from change. */
export function writeFile(book, path, sources) {
  const { src, ...model } = book[path];
  if (OWN[path]) return OWN[path].write(model);
  return sources.get(src).write(model);
}

/** Every file of a kind, by id: `[{id, path, model}]`. */
export function all(book, kind) {
  const found = [];
  for (const path of Object.keys(book)) {
    const what = kindOf(path);
    if (what?.kind === kind) found.push({ id: what.id, path, model: book[path] });
  }
  return found.sort((a, b) => (a.id < b.id ? -1 : 1));
}

export const get = (book, kind, id) => book[pathOf(kind, id)];
export const node = (talk, uid) => talk?.nodes.find((n) => n.uid === uid);
export const nodeById = (talk, id) => talk?.nodes.find((n) => n.id === id);

// ------------------------------------------------------------------------------------------------
// Walking through everything
// ------------------------------------------------------------------------------------------------

/** What's inside any number of `Not(...)`. */
export function bare(condition) {
  while (condition.kind === "Not") condition = condition.condition;
  return condition;
}

/** Every effect of a conversation: `{node, effect, index}`. */
export function* effectsOf(talk) {
  for (const n of talk.nodes) for (const [index, effect] of n.effects.entries()) yield { node: n, effect, index };
}

/** Every condition of a conversation, freed of its `Not`s: `{condition, whole, start?, node?, choice?}` (`start` and `choice` are places in their lists). */
export function* conditionsOf(talk) {
  for (const [start, s] of talk.starts.entries()) for (const c of s.when) yield { condition: bare(c), whole: c, start };
  for (const n of talk.nodes) {
    for (const [choice, c] of (n.then.choices ?? []).entries()) for (const w of c.when ?? []) yield { condition: bare(w), whole: w, node: n, choice };
  }
}

/** Every goal of a quest: `{step, goal, index}`. */
export function* goalsOf(quest) {
  for (const [index, step] of quest.steps.entries()) yield { step, goal: step.goal, index };
}

/** Everyone standing in a level: `{level: id, name, path, npc}`. */
export function* npcsOf(book) {
  for (const { id, path, model } of all(book, "level")) for (const npc of model.npcs) yield { level: id, name: model.name, path, npc };
}

/**
 * Which cast member someone in a level is: the one of that name, else the one who speaks in their conversation (the game shows them as that
 * one), else the one who looks the same and has the same conversation, as after changing a name. Null for a stranger.
 */
export function whoIs(book, npc) {
  const cast = all(book, "cast");
  const name = npc.name.toLowerCase();
  const speaker = get(book, "talk", npc.dialogue)?.speaker;
  const looks = (c) => c.dialogue === npc.dialogue && c.sprite === npc.sprite && (c.head ?? null) === (npc.head ?? null) && (c.hair ?? 0) === (npc.hair ?? 0);
  return (cast.find((c) => c.model.name.toLowerCase() === name) ?? cast.find((c) => c.id === speaker) ?? cast.find((c) => looks(c.model)))?.id ?? null;
}

/**
 * People in levels who aren't in the cast by their name, once for each name and conversation: `{npc, level, name, count, like}`.
 * `like` is the cast member they are to the game all the same (see {@link whoIs}), such as a second healer; those come last.
 */
export function strangers(book) {
  const known = new Set(all(book, "cast").map((c) => c.model.name.toLowerCase()));
  const found = new Map();
  for (const { npc, level, name } of npcsOf(book)) {
    if (known.has(npc.name.toLowerCase())) continue;
    const key = `${npc.name}|${npc.dialogue}`;
    if (found.has(key)) found.get(key).count++;
    else found.set(key, { npc, level, name, count: 1, like: whoIs(book, npc) });
  }
  return [...found.values()].sort((a, b) => Boolean(a.like) - Boolean(b.like));
}

/** An id for something new, made of its name, that no file of that kind has: "sandra", "sandra_2". */
export function freeId(book, kind, wanted) {
  const taken = (id) => Boolean(get(book, kind, id)) || (kind === "cast" && id === "player");
  for (let n = 1; ; n++) {
    const id = n === 1 ? wanted : `${wanted}_${n}`;
    if (!taken(id)) return id;
  }
}

/** A node name that's free in a conversation, made of some words: "Your fire looks weak." → "your_fire_looks". */
export function freeNodeId(talk, words, { fallback = "node", except } = {}) {
  const base =
    words
      .normalize("NFKD")
      .replace(/[\u0300-\u036f']/g, "")
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter(Boolean)
      .slice(0, 3)
      .join("_")
      .slice(0, 28)
      .replace(/_+$/, "") || fallback;
  const taken = new Set(talk.nodes.filter((n) => n.uid !== except).map((n) => n.id));
  // "close" is what a choice says to end the talk.
  taken.add("close");
  for (let n = 1; ; n++) {
    const id = n === 1 ? base : `${base}_${n}`;
    if (!taken.has(id)) return id;
  }
}

// ------------------------------------------------------------------------------------------------
// The catalog, with what isn't saved yet
// ------------------------------------------------------------------------------------------------

const humanName = (id) => id.replace(/[_-]+/g, " ").replace(/(^|\s)\S/g, (c) => c.toUpperCase()).trim();

/**
 * The server's catalog with the book's own content in place of what's on the disk, so checks and pickers know about
 * unsaved work.
 * @param {object} catalog from `/api/catalog` @param {Record<string, object>} book
 * @param {Iterable<string>} [broken] files that are there but can't be read: what refers to them isn't wrong
 */
export function catalogOf(catalog, book, broken = []) {
  const entry = ({ id, path }) => ({ id, ref: id, path, name: humanName(id) });
  const usedBy = new Map();
  for (const { npc, level } of npcsOf(book)) usedBy.set(npc.dialogue, [...(usedBy.get(npc.dialogue) ?? []), { level, npc: npc.name }]);
  const flags = new Map();
  const note = (flag, how, id) => {
    if (!flag) return;
    if (!flags.has(flag)) flags.set(flag, { id: flag, ref: flag, path: "", name: humanName(flag), set_by: [], read_by: [] });
    const list = flags.get(flag)[how];
    if (!list.includes(id)) list.push(id);
  };
  const dialogues = all(book, "talk").map((t) => {
    for (const { effect } of effectsOf(t.model)) if (effect.kind === "SetFlag" || effect.kind === "ClearFlag") note(effect.flag, "set_by", t.id);
    for (const { condition } of conditionsOf(t.model)) if (condition.kind === "Flag") note(condition.flag, "read_by", t.id);
    return {
      ...entry(t),
      speaker: t.model.speaker,
      start: t.model.start,
      nodes: t.model.nodes.map((n) => n.id),
      preview: nodeById(t.model, t.model.start)?.say[0] ?? "",
      usedBy: usedBy.get(t.id) ?? [],
    };
  });
  const cast = all(book, "cast").map((c) => {
    const { name, title, portrait, sprite, head, hair, role, dialogue } = c.model;
    return { ...entry(c), name, title, portrait: portrait ? `assets/${portrait}` : null, sprite, head, hair, role, dialogue };
  });
  const quests = all(book, "quest").map((q) => {
    const { name, summary, giver, steps } = q.model;
    return { ...entry(q), name, summary, giver, steps: steps.map(({ id, text }) => ({ id, text })) };
  });
  const portraits = [...(catalog.portraits ?? [])];
  for (const { id, path } of all(book, "portrait")) {
    if (!portraits.some((p) => p.path === path)) portraits.push({ id, ref: path.slice("assets/".length), path, name: humanName(id) });
  }
  const isBroken = new Set(broken);
  const levels = catalog.levels?.map((l) => (isBroken.has(l.path) ? { ...l, broken: true } : l));
  for (const path of isBroken) {
    const what = kindOf(path);
    const one = entry({ id: what.id, path });
    if (what.kind === "talk") dialogues.push({ ...one, speaker: null, start: "", nodes: [], preview: "", usedBy: usedBy.get(what.id) ?? [], broken: true });
    if (what.kind === "cast") cast.push({ ...one, title: null, portrait: null, sprite: "", head: null, hair: 0, role: "Talk", dialogue: "", broken: true });
    if (what.kind === "quest") quests.push({ ...one, summary: "", giver: null, steps: [], broken: true });
  }
  return { ...catalog, levels, dialogues, cast, quests, portraits, flags: [...flags.values()].sort((a, b) => (a.id < b.id ? -1 : 1)) };
}
