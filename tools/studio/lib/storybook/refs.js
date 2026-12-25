/**
 * Who refers to what, and renaming: every place in the book that names a cast member, conversation, quest, step, flag, item or
 * level, and giving one of them another name everywhere at once.
 *
 *     findRefs(book, "cast", "sandra");         // [{path, kind, id, what, uid?, where?}]
 *     rename(book, "flag", "met", "met_sandra"); // changes the book
 */

import { PLAYER, renameNode } from "../dialogue.js";
import { LAYOUT_PATH, STORY_PATH, all, conditionsOf, effectsOf, goalsOf, kindOf, npcsOf, pathOf, whoIs } from "./book.js";

/**
 * A place that refers to something.
 * @typedef {object} Ref
 * @property {string} path the file @property {string} kind and @property {string} id what that file is
 * @property {string} what in words, such as 'the choice "Leave it to me."'
 * @property {string} [uid] the node or step it's in @property {any[]} [where] a path in the model
 * @property {string} [how] "says", "sets", "asks", "starts", "moves", "finishes", "gives", "takes", "links", ...
 */

const talkRef = (t) => ({ path: t.path, kind: "talk", id: t.id });
const nodeWords = (node) => `"${node.id}"`;
const conditionPlace = ({ start, node, choice }) =>
  start !== undefined ? { what: `start ${start + 1}`, where: ["starts", start] } : { what: `${nodeWords(node)}, the choice "${node.then.choices[choice].label}"`, uid: node.uid, where: ["nodes", node.id, "then", "choices", choice] };

/** Notes that link to something. */
function* noteLinks(book, kind, id) {
  const notes = book[STORY_PATH];
  for (const chapter of notes?.chapters ?? []) {
    for (const beat of chapter.beats) if (beat.links.some((l) => l.kind === kind && l.id === id)) yield { path: STORY_PATH, kind: "notes", id: beat.id, what: `the beat "${beat.title || "without a title"}"`, how: "links", uid: beat.id };
  }
  for (const lore of notes?.lore ?? []) if (lore.links.some((l) => l.kind === kind && l.id === id)) yield { path: STORY_PATH, kind: "notes", id: lore.id, what: `the lore entry "${lore.title || "without a title"}"`, how: "links", uid: lore.id };
}

/** What an effect does to a quest. */
const QUEST_HOW = { StartQuest: "starts", QuestStep: "moves", FinishQuest: "finishes" };

/**
 * Every place that refers to something.
 * @param {Record<string, object>} book
 * @param {"cast" | "talk" | "quest" | "step" | "flag" | "item" | "level" | "mob"} kind
 * @param {string} id for a level its asset path, as content writes it (its id works too)
 * @param {{quest?: string}} [options] the quest a step is of
 * @returns {Ref[]}
 */
export function findRefs(book, kind, id, { quest: ofQuest } = {}) {
  const found = [];
  const add = (ref) => found.push(ref);
  const levelRef = kind === "level" ? (id.endsWith(".level.ron") ? id : `levels/${id}/${id}.level.ron`) : null;

  for (const t of all(book, "talk")) {
    const at = talkRef(t);
    if (kind === "cast") {
      if (t.model.speaker === id) add({ ...at, what: "speaks in it", how: "says", where: ["speaker"] });
      for (const n of t.model.nodes) if (n.speaker === id) add({ ...at, what: `says ${nodeWords(n)}`, how: "says", uid: n.uid, where: ["nodes", n.id, "speaker"] });
    }
    for (const { node, effect, index } of effectsOf(t.model)) {
      const place = { ...at, uid: node.uid, where: ["nodes", node.id, "effects", index] };
      if (kind === "quest" && effect.quest === id) add({ ...place, what: nodeWords(node), how: QUEST_HOW[effect.kind], step: effect.step });
      if (kind === "step" && effect.quest === ofQuest && effect.step === id) add({ ...place, what: nodeWords(node), how: "moves" });
      if (kind === "flag" && effect.flag === id) add({ ...place, what: nodeWords(node), how: effect.kind === "SetFlag" ? "sets" : "clears" });
      if (kind === "item" && effect.item === id) add({ ...place, what: nodeWords(node), how: effect.kind === "Take" ? "takes" : "gives" });
      if (kind === "level" && effect.level === levelRef) add({ ...place, what: nodeWords(node), how: "warps" });
    }
    for (const c of conditionsOf(t.model)) {
      const { condition } = c;
      const hit =
        (kind === "quest" && condition.quest === id) || (kind === "step" && condition.quest === ofQuest && condition.step === id) ||
        (kind === "flag" && condition.flag === id) || (kind === "item" && condition.item === id);
      if (hit) add({ ...at, ...conditionPlace(c), how: "asks" });
    }
  }
  for (const q of all(book, "quest")) {
    const at = { path: q.path, kind: "quest", id: q.id };
    if (kind === "cast" && q.model.giver === id) add({ ...at, what: "gives it", how: "gives", where: ["giver"] });
    for (const { step, goal, index } of goalsOf(q.model)) {
      if ((kind === "item" && goal.item === id) || (kind === "mob" && goal.mob === id) || (kind === "level" && goal.level === levelRef)) add({ ...at, what: `the step "${step.text}"`, how: "asks", uid: step.uid, where: ["steps", index, "goal"] });
    }
    q.model.rewards.forEach((r, i) => kind === "item" && r.item === id && add({ ...at, what: "a reward", how: "gives", where: ["rewards", i] }));
  }
  if (kind === "talk") {
    for (const c of all(book, "cast")) if (c.model.dialogue === id) add({ path: c.path, kind: "cast", id: c.id, what: "has this conversation", how: "says", where: ["dialogue"] });
  }
  if (kind === "talk" || kind === "cast") {
    for (const { path, level, npc } of npcsOf(book)) {
      if (kind === "talk" ? npc.dialogue === id : whoIs(book, npc) === id) add({ path, kind: "level", id: level, what: `${npc.name} at (${npc.cell.join(", ")})`, how: "stands", uid: npc.uid });
    }
  }
  if (["cast", "talk", "quest", "level"].includes(kind)) for (const link of noteLinks(book, kind, id)) add(link);
  return found;
}

/** The references that stop working when it's gone: somebody who only stands in a level doesn't need their cast file. */
export const needs = (refs, kind) => refs.filter((r) => !(kind === "cast" && r.kind === "level"));

/** Conversations in which somebody's name is said: `[{path, id, uid, what}]`. */
export function mentions(book, name, except = null) {
  if (!name.trim()) return [];
  const word = new RegExp(`(?<![\\p{L}\\p{N}])${name.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}])`, "iu");
  const found = [];
  for (const t of all(book, "talk")) {
    if (t.id === except) continue;
    for (const n of t.model.nodes) {
      const line = [...n.say, ...(n.then.choices ?? []).map((c) => c.label)].find((l) => word.test(l));
      if (line) found.push({ ...talkRef(t), uid: n.uid, what: line, how: "mentions" });
    }
  }
  return found;
}

const swapLinks = (book, kind, from, to) => {
  const notes = book[STORY_PATH];
  for (const holder of [...(notes?.chapters ?? []).flatMap((c) => c.beats), ...(notes?.lore ?? [])]) {
    for (const link of holder.links) if (link.kind === kind && link.id === from) link.id = to;
  }
};

function moveFile(book, kind, from, to) {
  book[pathOf(kind, to)] = book[pathOf(kind, from)];
  delete book[pathOf(kind, from)];
}

/** Changes a field of every effect and condition of every conversation. */
function eachTalkPart(book, change) {
  for (const { model } of all(book, "talk")) {
    for (const { effect } of effectsOf(model)) change(effect);
    for (const { condition } of conditionsOf(model)) change(condition);
  }
}

/**
 * Gives something another id, in its file's name and everywhere it's referred to. Changes the book.
 * @param {"cast" | "talk" | "quest" | "step" | "flag" | "node"} kind
 * @param {{quest?: string, talk?: string}} [options] what a step or a node belongs to
 */
export function rename(book, kind, from, to, { quest, talk } = {}) {
  if (from === to) return;
  if (kind === "cast") {
    moveFile(book, "cast", from, to);
    for (const { model } of all(book, "talk")) {
      if (model.speaker === from) model.speaker = to;
      for (const n of model.nodes) if (n.speaker === from) n.speaker = to;
    }
    for (const { model } of all(book, "quest")) if (model.giver === from) model.giver = to;
    swapLinks(book, "cast", from, to);
  } else if (kind === "talk") {
    moveFile(book, "talk", from, to);
    for (const { model } of all(book, "cast")) if (model.dialogue === from) model.dialogue = to;
    for (const { npc } of npcsOf(book)) if (npc.dialogue === from) npc.dialogue = to;
    // The Map Builder's maps too, or the old name would come back with the next export.
    for (const { model } of all(book, "map")) for (const npc of model.npcs) if (npc.dialogue === from) npc.dialogue = to;
    const talks = book[LAYOUT_PATH]?.talks;
    if (talks?.[from]) {
      talks[to] = talks[from];
      delete talks[from];
    }
    swapLinks(book, "talk", from, to);
  } else if (kind === "quest") {
    moveFile(book, "quest", from, to);
    eachTalkPart(book, (part) => part.quest === from && (part.quest = to));
    swapLinks(book, "quest", from, to);
  } else if (kind === "step") {
    for (const step of book[pathOf("quest", quest)].steps) if (step.id === from) step.id = to;
    eachTalkPart(book, (part) => part.quest === quest && part.step === from && (part.step = to));
  } else if (kind === "flag") {
    eachTalkPart(book, (part) => part.flag === from && (part.flag = to));
  } else if (kind === "node") {
    renameNode(book[pathOf("talk", talk)], from, to);
    const places = book[LAYOUT_PATH]?.talks[talk];
    if (places?.[from]) {
      places[to] = places[from];
      delete places[from];
    }
  }
}

/** Gives somebody in a level another conversation, there and in the map the level is built from. Changes the book. @returns {string[]} the files that changed */
export function giveTalk(book, path, uid, talkId) {
  const npc = book[path]?.npcs.find((n) => n.uid === uid);
  if (!npc) return [];
  const map = pathOf("map", kindOf(path).id);
  const same = book[map]?.npcs.find((n) => n.name === npc.name && n.cell.join() === npc.cell.join() && n.dialogue === npc.dialogue);
  npc.dialogue = talkId;
  if (same) same.dialogue = talkId;
  return same ? [path, map] : [path];
}

/**
 * Takes out what refers to something that's being deleted, as if it had never been: a quest that isn't there was never started,
 * so choices that need it go, and those that need it not to be there lose that condition. Changes the book. A level's people
 * keep their conversation, which they can't be without.
 * @param {"cast" | "talk" | "quest"} kind
 */
export function forget(book, kind, id) {
  if (kind === "cast") {
    for (const { model } of all(book, "talk")) for (const holder of [model, ...model.nodes]) if (holder.speaker === id) holder.speaker = null;
    for (const { model } of all(book, "quest")) if (model.giver === id) model.giver = null;
  } else if (kind === "talk") {
    for (const { model } of all(book, "cast")) if (model.dialogue === id) model.dialogue = null;
    delete book[LAYOUT_PATH]?.talks[id];
  } else if (kind === "quest") {
    // Whether a condition is true without the quest; null if it isn't about it.
    const without = (c) => (c.kind === "Not" ? ((v) => (v === null ? null : !v))(without(c.condition)) : c.quest === id ? false : null);
    const keep = (holder) => {
      if (holder.when?.some((c) => without(c) === false)) return false;
      if (holder.when) holder.when = holder.when.filter((c) => without(c) === null);
      return true;
    };
    for (const { model } of all(book, "talk")) {
      model.starts = model.starts.filter(keep);
      for (const n of model.nodes) {
        n.effects = n.effects.filter((e) => e.quest !== id);
        if (!n.then.choices) continue;
        n.then.choices = n.then.choices.filter(keep);
        if (!n.then.choices.length) n.then = { kind: "End" };
      }
    }
  }
  const notes = book[STORY_PATH];
  for (const holder of [...(notes?.chapters ?? []).flatMap((c) => c.beats), ...(notes?.lore ?? [])]) {
    if (holder.links.some((l) => l.kind === kind && l.id === id)) holder.links = holder.links.filter((l) => l.kind !== kind || l.id !== id);
  }
}

/** The files a renaming would change, by path, without doing it: `[{path, isNew, isGone}]`. */
export function renameChanges(book, kind, from, to, options) {
  const copy = structuredClone(book);
  rename(copy, kind, from, to, options);
  const paths = [...new Set([...Object.keys(book), ...Object.keys(copy)])].sort();
  return paths
    .filter((p) => JSON.stringify(book[p]) !== JSON.stringify(copy[p]))
    .map((path) => ({ path, isNew: !(path in book), isGone: !(path in copy) }));
}

/** What's wrong with an id somebody typed for a file, a step or a flag; null if it's fine. */
export function badId(book, kind, id, { quest, except } = {}) {
  if (!id) return "It needs a name.";
  if (!/^[a-z0-9_]+$/.test(id)) return "Use small letters, digits and _ only.";
  if (id === except) return null;
  if (kind === "cast" && id === PLAYER) return '"player" always means the player. Choose another name.';
  if (["cast", "talk", "quest"].includes(kind) && book[pathOf(kind, id)]) return `There is already a "${id}".`;
  if (kind === "step" && book[pathOf("quest", quest)]?.steps.some((s) => s.id === id)) return `This quest already has a step "${id}".`;
  return null;
}

export { kindOf };
