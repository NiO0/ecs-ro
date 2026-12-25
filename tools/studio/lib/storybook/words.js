/** Effects, conditions, goals and rewards in plain English, and counting words. */

import { CONDITIONS, EFFECTS } from "../dialogue.js";

/** @typedef {{item: (id: string) => string, quest: (id: string) => string, step: (quest: string, step: string) => string, skill: Function, job: Function, mob: Function, level: Function, cast: Function}} Names */

/** What to call things, from a catalog: `namesOf(catalog).item("jellopy")` is "Jellopy". What isn't there keeps its id. @returns {Names} */
export function namesOf(catalog) {
  const from = (kind) => {
    const known = new Map((catalog?.[kind] ?? []).map((e) => [e.ref ?? e.id, e.name ?? e.id]));
    return (id) => known.get(id) ?? (id || "...");
  };
  const quests = new Map((catalog?.quests ?? []).map((q) => [q.id, q]));
  return {
    item: from("items"),
    quest: from("quests"),
    step: (quest, step) => quests.get(quest)?.steps?.find((s) => s.id === step)?.text || step || "a step",
    skill: from("skills"),
    job: from("jobs"),
    mob: from("mobs"),
    level: from("levels"),
    cast: (id) => (id === "player" ? "The player" : from("cast")(id)),
  };
}

const times = (n, name) => (n === 1 ? name : `${n} ${name}`);
const quoted = (text) => `"${text}"`;

/** The icon that stands for an effect, a condition or a goal. */
export const EFFECT_ICONS = {
  Heal: "star", Give: "bag", Take: "bag", Exp: "star", StartQuest: "quest", QuestStep: "quest", FinishQuest: "quest",
  SetFlag: "check", ClearFlag: "minus", Learn: "book", Equip: "sword", ChangeJob: "shirt", TryJob: "shirt", Warp: "door",
};
export const GOAL_ICONS = { Talk: "speech", Kill: "monster", Collect: "bag", Reach: "target" };

/** "Gives 2 Jellopy". @param {object} e an effect @param {Names} names */
export function sayEffect(e, names) {
  switch (e.kind) {
    case "Heal": return "Restores HP and SP";
    case "Give": return `Gives ${times(e.count, names.item(e.item))}`;
    case "Take": return `Takes ${times(e.count, names.item(e.item))}`;
    case "Exp": return `Gives ${e.base} base and ${e.job} job EXP`;
    case "StartQuest": return `Starts ${names.quest(e.quest)}`;
    case "QuestStep": return `${names.quest(e.quest)}: goes to ${quoted(names.step(e.quest, e.step))}`;
    case "FinishQuest": return `Finishes ${names.quest(e.quest)}`;
    case "SetFlag": return `Remembers ${e.flag || "..."}`;
    case "ClearFlag": return `Forgets ${e.flag || "..."}`;
    case "Learn": return `Teaches ${names.skill(e.skill)}`;
    case "Equip": return `Hands over the ${names.item(e.item)}`;
    case "ChangeJob": return `Makes the player a ${names.job(e.job)}`;
    case "TryJob": return `Lends the ${names.job(e.job)} class`;
    case "Warp": return `Takes the player to ${names.level(e.level)}`;
    default: return e.raw ?? EFFECTS[e.kind]?.label ?? e.kind;
  }
}

/** What follows "When ..." or "Only if ...": "The Cold Forge is done", "you have 2 Jellopy". `not` turns it round. @param {object} c a condition @param {Names} names */
export function sayCondition(c, names, not = false) {
  const is = not ? "isn't" : "is";
  switch (c.kind) {
    case "Not": return sayCondition(c.condition, names, !not);
    case "Flag": return `the story ${not ? "doesn't remember" : "remembers"} ${c.flag || "..."}`;
    case "QuestStarted": return `${names.quest(c.quest)} ${not ? "wasn't started" : "was started"}`;
    case "QuestActive": return `${names.quest(c.quest)} ${is} active`;
    case "QuestAt": return `${names.quest(c.quest)} ${is} at ${quoted(names.step(c.quest, c.step))}`;
    case "QuestDone": return `${names.quest(c.quest)} ${is} done`;
    case "HasItem": return `the player has ${not ? "fewer than " : ""}${c.count === 1 && not ? "1 " : ""}${times(c.count, names.item(c.item))}`;
    case "Job": return `the player ${is} a ${names.job(c.job)}`;
    case "BaseLevel": return `the player is ${not ? "below " : ""}level ${c.level}${not ? "" : " or higher"}`;
    default: return c.raw ?? CONDITIONS[c.kind]?.label ?? c.kind;
  }
}

/** All of them: "The Cold Forge is done and the player has 2 Jellopy". */
export const sayWhen = (when, names) => when.map((c) => sayCondition(c, names)).join(" and ");

/** "Defeat 3 Drops". @param {object} g a goal @param {Names} names */
export function sayGoal(g, names) {
  switch (g.kind) {
    case "Talk": return "Talk to someone";
    case "Kill": return `Defeat ${times(g.count, names.mob(g.mob))}`;
    case "Collect": return `Collect ${times(g.count, names.item(g.item))}`;
    case "Reach": return `Reach a place in ${names.level(g.level)}`;
    default: return g.raw ?? g.kind;
  }
}

/** How many words there are in a text, or in several. */
export const countWords = (...texts) => texts.flat().reduce((sum, t) => sum + (t.match(/[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu)?.length ?? 0), 0);

/** The words of a conversation: what's said, and what the player can answer. @returns {{said: number, answers: number, total: number}} */
export function wordsOf(talk) {
  const said = countWords(talk.nodes.flatMap((n) => n.say));
  const answers = countWords(talk.nodes.flatMap((n) => (n.then.choices ?? []).map((c) => c.label)));
  return { said, answers, total: said + answers };
}

/** "1 node", "3 nodes", "3 entries" */
export const many = (n, one, more = `${one}s`) => `${n} ${n === 1 ? one : more}`;
