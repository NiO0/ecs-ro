/**
 * The cast and quests: `assets/story/<id>.cast.ron` and `assets/story/<id>.quest.ron` (DESIGN.md 5).
 *
 *     const file = openCast(text);           // or newCast({name: "Sandra"}); openQuest, newQuest alike
 *     const text = file.write(file.model);
 *     checkCast(model, catalog); checkQuest(model, catalog);   // [{severity, message, where, uid}]
 *
 * Someone in the cast: `{note, name, title, portrait, sprite, head, hair, role, dialogue, notes}`; all but `name`, `hair` and
 * `notes` can be null.
 *
 * A quest: `{note, name, summary, giver, steps: [{uid, note, id, text, goal}], rewards: [effect]}`, where a
 * goal is `{kind: "Talk"}`, `{kind: "Kill", mob, count}`, `{kind: "Collect", item, count}` or
 * `{kind: "Reach", level, cell, radius}` ({@link GOALS}), and a reward `{kind: "Give", item, count}` or `{kind: "Exp", base, job}`
 * ({@link REWARDS}).
 */

import { CONDITIONS, EFFECTS, GOALS, PLAYER, checkArgs, newOf, sortType } from "./dialogue.js";
import { ROLES } from "./level.js";
import { Findings, choice, freshUid, known, listOf, newFile, openFile, opt, str, struct, uint } from "./schema.js";

export { CONDITIONS, EFFECTS, GOALS, newOf };

/** What a quest can give. @type {Record<string, import("./dialogue.js").Sort>} */
export const REWARDS = {
  Give: { ...EFFECTS.Give, help: "Puts items in the player's bag. They wait until there is room for them." },
  Exp: EFFECTS.Exp,
};

const CAST = struct({
  name: str(),
  title: opt(str(), { implicit: true }),
  portrait: opt(str(), { implicit: true }),
  // The game reads this file with or without Some(...); the sprite is written without, as in a level.
  sprite: opt(str(), { implicit: true, plain: true }),
  head: opt(str(), { always: true, implicit: true }),
  hair: uint({ def: 0, always: true }),
  role: opt(choice(ROLES), { implicit: true }),
  dialogue: opt(str(), { implicit: true }),
  notes: str({ def: "" }),
});

const STEP = struct({ id: str(), text: str(), goal: sortType(GOALS) });
const QUEST = struct({
  name: str(),
  summary: str({ def: "", always: true }),
  giver: opt(str()),
  steps: listOf(STEP, { keyed: "steps", layout: "block" }),
  rewards: listOf(sortType(REWARDS), { def: [] }),
});

/** Opens a `.cast.ron`'s text. @returns {import("./schema.js").ContentFile<any>} */
export const openCast = (text) => openFile(text, CAST);
/** Someone new; `fields` overrides the model's. */
export const newCast = (fields = {}) =>
  newFile({ note: "", name: "", title: null, portrait: null, sprite: null, head: null, hair: 0, role: null, dialogue: null, notes: "", ...fields }, CAST);

/** Opens a `.quest.ron`'s text. @returns {import("./schema.js").ContentFile<any>} */
export const openQuest = (text) => openFile(text, QUEST);
/** A new quest, with one step; `fields` overrides the model's. */
export const newQuest = (fields = {}) =>
  newFile({ note: "", name: "New Quest", summary: "", giver: null, steps: [newStep({ id: "step_1", text: "" })], rewards: [], ...fields }, QUEST);
/** A new quest step, with a fresh `uid`. */
export const newStep = (fields = {}) => ({ uid: freshUid("steps"), note: "", id: "step", text: "", goal: { kind: "Talk" }, ...fields });

/**
 * @param {object} who a model @param {object} [catalog] @param {{id?: string}} [file] its id, from the file's name
 * @returns {import("./schema.js").Problem[]}
 */
export function checkCast(who, catalog = {}, { id } = {}) {
  const found = new Findings();
  if (id === PLAYER) found.error('"player" always means the player: give the file another name.', []);
  const name = who.name || "This person";
  if (!who.name.trim()) found.error("The name is missing.", ["name"]);
  const sprites = known(catalog, "sprites");
  if (!who.sprite) found.warn(`${name} has no sprite, so the tools can't place them in a level.`, ["sprite"]);
  for (const part of ["sprite", "head"]) {
    if (who[part] && sprites && !sprites.has(who[part])) found.error(`${name}'s ${part} isn't there: ${who[part]}.`, [part]);
  }
  if (sprites?.get(who.sprite)?.headless && !who.head) found.warn(`${name}'s body is drawn without a head: choose one.`, ["head"]);
  if (who.portrait && catalog.portraits && !known(catalog, "portraits").has(who.portrait)) {
    found.error(`${name}'s portrait isn't there: ${who.portrait}.`, ["portrait"]);
  }
  if (who.dialogue && known(catalog, "dialogues") && !known(catalog, "dialogues").has(who.dialogue)) {
    found.error(`${name}'s dialogue isn't there: ${who.dialogue}.`, ["dialogue"]);
  }
  return found.list;
}

/** @returns {import("./schema.js").Problem[]} */
export function checkQuest(quest, catalog = {}) {
  const found = new Findings();
  if (!quest.name.trim()) found.error("The quest has no name.", ["name"]);
  const cast = known(catalog, "cast");
  if (quest.giver !== null && cast && !cast.has(quest.giver)) found.error(`There is nobody called ${quest.giver || "nothing"} in the cast.`, ["giver"]);
  if (!quest.steps.length) found.error("The quest has no steps.", ["steps"]);
  const seen = new Set();
  quest.steps.forEach((step, i) => {
    const where = ["steps", i];
    const who = `Step ${i + 1}`;
    if (!step.id) found.error(`${who} has no id.`, [...where, "id"], step.uid);
    else if (seen.has(step.id)) found.error(`Two steps are called "${step.id}".`, [...where, "id"], step.uid);
    seen.add(step.id);
    if (!step.text.trim()) found.error(`${who} doesn't tell the player what to do.`, [...where, "text"], step.uid);
    checkArgs(GOALS, step.goal, { catalog, found, where: [...where, "goal"], uid: step.uid, who });
  });
  quest.rewards.forEach((reward, i) => {
    const where = ["rewards", i];
    const who = `Reward ${i + 1}`;
    checkArgs(REWARDS, reward, { catalog, found, where, who });
    if (reward.kind === "Give" && !(reward.count >= 1)) found.error(`${who} gives nothing.`, [...where, "count"]);
  });
  return found.list;
}
