/**
 * Conversations: `assets/npcs/<id>.dialogue.ron` (DESIGN.md 5, `src/npc/dialogue.rs`), and what they and
 * quests share: effects, conditions and goals.
 *
 *     const file = openDialogue(text);       // or newDialogue({speaker: "sandra"})
 *     const talk = file.model;
 *     talk.nodes.push(newNode({ id: "bye", say: ["Bye!"] }));
 *     const text = file.write(talk);
 *     check(talk, catalog);                  // [{severity, message, where, uid}]
 *
 * The model:
 *
 *     { note, speaker: null | "cast id", start: "hello",
 *       starts: [{when: [condition], node: "thanks"}],
 *       nodes: [{ uid, note, id: "hello", speaker, say: ["line"], effects: [effect], then }] }
 *
 * `then` is `{kind: "Next", to}`, `{kind: "Menu", choices: [{label, to}]}`,
 * `{kind: "Choices", choices: [{label, to, when: [condition]}]}` or `{kind: "End"}`.
 * Effects and conditions are `{kind: "Give", item: "sword", count: 1}`: a kind with its arguments by
 * name, as listed in {@link EFFECTS} and {@link CONDITIONS}, which also say what to call them and how
 * to edit each argument.
 */

import { Findings, cell, freshUid, known, listOf, newFile, num, openFile, opt, str, struct, table, tup, uint, union } from "./schema.js";

/** A choice leading here ends the conversation (when no node has this name). */
export const CLOSE = "close";
/** The speaker id that means the player. */
export const PLAYER = "player";

/**
 * What an argument is, which decides how it's edited and checked:
 * `item`, `weapon`, `level`, `mob`, `skill`, `job`, `quest`: something in the catalog (by its `ref`);
 * `step`: a step of the quest beside it; `node`: a node of this dialogue; `flag`: a word the story remembers;
 * `cell`: `[x, z]`, whole numbers; `place`: `[x, z]` with decimals; `count`: a whole number from 1; `amount`: from 0; `radius`: a number; `condition`: one more.
 * @typedef {"item" | "weapon" | "level" | "mob" | "skill" | "job" | "quest" | "step" | "node" | "flag" |
 *   "cell" | "place" | "count" | "amount" | "radius" | "condition"} ArgKind
 */
/** @typedef {{label: string, help: string, args: Record<string, ArgKind>}} Sort */

/** What a node can do when it's shown. @type {Record<string, Sort>} */
export const EFFECTS = {
  Heal: { label: "Heal", help: "Restores the player's HP and SP.", args: {} },
  Give: { label: "Give an item", help: "Puts items in the player's bag. They are lost if the bag is too heavy.", args: { item: "item", count: "count" } },
  Take: { label: "Take an item", help: "Takes items out of the player's bag, as many as there are up to this.", args: { item: "item", count: "count" } },
  Exp: { label: "Give EXP", help: "Base and job experience.", args: { base: "amount", job: "amount" } },
  StartQuest: { label: "Start a quest", help: "Puts the quest in the player's log, at its first step. Does nothing if it was ever started.", args: { quest: "quest" } },
  QuestStep: { label: "Go to a quest step", help: "Moves a quest on (or back) to a step, starting it if needed. Does nothing once it's done.", args: { quest: "quest", step: "step" } },
  FinishQuest: { label: "Finish a quest", help: "Ends the quest and gives its rewards, once. Works even if it was never started.", args: { quest: "quest" } },
  SetFlag: { label: "Remember", help: "Sets a flag, saved with the character.", args: { flag: "flag" } },
  ClearFlag: { label: "Forget", help: "Clears a flag.", args: { flag: "flag" } },
  Learn: { label: "Teach a skill", help: "The player learns a skill.", args: { skill: "skill" } },
  Equip: { label: "Hand over a weapon", help: "Puts a weapon in the player's hand, giving them one first if they have none.", args: { item: "weapon" } },
  ChangeJob: {
    label: "Change class",
    help: "A Novice takes up a class for good. If they aren't ready, the talk goes to another node instead.",
    args: { job: "job", not_ready: "node" },
  },
  TryJob: { label: "Try a class", help: "The class trial: become this class at once.", args: { job: "job" } },
  Warp: { label: "Warp", help: "Closes the talk and takes the player to a level.", args: { level: "level", cell: "cell" } },
};

/** What a choice, or a start, can depend on. @type {Record<string, Sort>} */
export const CONDITIONS = {
  Flag: { label: "Remembers", help: "A flag is set.", args: { flag: "flag" } },
  QuestStarted: { label: "Quest started", help: "The quest is active or done.", args: { quest: "quest" } },
  QuestActive: { label: "Quest active", help: "The quest is started and not done yet.", args: { quest: "quest" } },
  QuestAt: { label: "Quest at step", help: "The quest is at this step.", args: { quest: "quest", step: "step" } },
  QuestDone: { label: "Quest done", help: "The quest is finished.", args: { quest: "quest" } },
  HasItem: { label: "Has an item", help: "At least this many are in the bag.", args: { item: "item", count: "count" } },
  Job: { label: "Class is", help: "The player's class.", args: { job: "job" } },
  BaseLevel: { label: "Base level at least", help: "The player's base level is this or higher.", args: { level: "count" } },
  Not: { label: "Not", help: "Turns a condition round.", args: { condition: "condition" } },
};

/** What a quest step asks for (used by story.js). @type {Record<string, Sort>} */
export const GOALS = {
  Talk: { label: "Talk", help: "A dialogue's effect moves the quest on.", args: {} },
  Kill: { label: "Defeat monsters", help: "Counts the monsters the player gets EXP for.", args: { mob: "mob", count: "count" } },
  Collect: { label: "Collect items", help: "While this many are in the bag.", args: { item: "item", count: "count" } },
  Reach: { label: "Reach a place", help: "Being this near to the middle of a cell.", args: { level: "level", cell: "place", radius: "radius" } },
};

const ARG_TYPES = {
  cell: () => cell(),
  place: () => tup([num({ short: true }), num({ short: true })]),
  count: () => uint(),
  amount: () => uint(),
  radius: () => num(),
  condition: () => CONDITION,
};
const START_VALUES = { cell: () => [0, 0], place: () => [0, 0], count: () => 1, amount: () => 0, radius: () => 2, condition: () => newOf(CONDITIONS, "Flag") };

/** The file type for one of the tables above. */
export function sortType(sorts, options) {
  const variants = Object.entries(sorts).map(([kind, { args }]) => [
    kind,
    Object.fromEntries(Object.entries(args).map(([name, arg]) => [name, ARG_TYPES[arg] ?? (() => str())])),
  ]);
  return union(Object.fromEntries(variants), options);
}

/** A new one of `kind` with empty arguments: `newOf(EFFECTS, "Give")` is `{kind: "Give", item: "", count: 1}`. */
export function newOf(sorts, kind) {
  const args = Object.entries(sorts[kind].args).map(([name, arg]) => [name, START_VALUES[arg]?.() ?? ""]);
  return { kind, ...Object.fromEntries(args) };
}

export const EFFECT = sortType(EFFECTS);
const CONDITION = sortType(CONDITIONS);
/** `when: [...]`: all must hold. */
export const WHEN = listOf(CONDITION, { def: [] });

const THEN = union({
  Next: { to: str() },
  Menu: { choices: listOf(tup([str(), str()], { names: ["label", "to"] }), { layout: "block" }) },
  Choices: { choices: listOf(struct({ label: str(), to: str(), when: WHEN }), { layout: "block" }) },
  End: {},
});

const NODE = struct(
  {
    speaker: opt(str()),
    say: listOf(str(), { layout: (lines) => (lines.length > 1 ? "block" : "auto") }),
    effects: listOf(EFFECT, { def: [] }),
    then: THEN,
  },
  { layout: "block" },
);

const DIALOGUE = struct({
  speaker: opt(str()),
  start: str(),
  starts: listOf(struct({ when: WHEN, node: str() }), { def: [], layout: "block" }),
  nodes: table(NODE, { keyed: "nodes", layout: "block" }),
});

/**
 * Opens a `.dialogue.ron`'s text. Throws a RonError if it isn't RON.
 * @returns {import("./schema.js").ContentFile<any>}
 */
export const openDialogue = (text) => openFile(text, DIALOGUE);

/** A conversation that doesn't exist yet, with one node. `fields` overrides the model's. */
export function newDialogue(fields = {}) {
  const nodes = [newNode({ id: "hello", say: ["Hello!"] })];
  return newFile({ note: "", speaker: null, start: fields.nodes?.[0]?.id ?? "hello", starts: [], nodes, ...fields }, DIALOGUE);
}

/** A new node, with a fresh `uid`. */
export const newNode = (fields = {}) => ({
  uid: freshUid("nodes"),
  note: "",
  id: "node",
  speaker: null,
  say: [""],
  effects: [],
  then: { kind: "End" },
  ...fields,
});

/** The ids of the nodes `node` can lead to: its button or choices, and a class change that isn't possible. */
export function linksOf(node) {
  const { then } = node;
  const links = then.kind === "Next" ? [then.to] : (then.choices ?? []).map((c) => c.to);
  for (const effect of node.effects) if (effect.kind === "ChangeJob") links.push(effect.not_ready);
  return links;
}

/** Gives a node another id, and every link to it. Changes `dialogue`. */
export function renameNode(dialogue, from, to) {
  const swap = (id) => (id === from ? to : id);
  dialogue.start = swap(dialogue.start);
  for (const start of dialogue.starts) start.node = swap(start.node);
  for (const node of dialogue.nodes) {
    node.id = swap(node.id);
    if (node.then.kind === "Next") node.then.to = swap(node.then.to);
    for (const c of node.then.choices ?? []) c.to = swap(c.to);
    for (const e of node.effects) if (e.kind === "ChangeJob") e.not_ready = swap(e.not_ready);
  }
}

const CATALOG_OF = { item: "items", weapon: "items", level: "levels", mob: "mobs", skill: "skills", job: "jobs", quest: "quests" };
const WORDS = { item: "item", weapon: "item", level: "level", mob: "monster", skill: "skill", job: "class", quest: "quest" };

/**
 * Checks the arguments of an effect, condition or goal.
 * @param {Record<string, Sort>} sorts the table it's from
 * @param {any} value
 * @param {{catalog: object, nodes?: Set<string>, found: Findings, where: any[], uid?: string, who: string}} o
 *   `who`: whose it is, to start messages with
 */
export function checkArgs(sorts, value, { catalog, nodes, found, where, uid, who }) {
  const error = (message, name) => found.error(`${who}: ${message}`, name ? [...where, name] : where, uid);
  if (value.kind === "?") return error(`the game doesn't know ${value.raw}.`);
  const sort = sorts[value.kind];
  if (!sort) return error(`the game doesn't know ${value.kind}.`);
  for (const [name, arg] of Object.entries(sort.args)) {
    const v = value[name];
    const label = `"${sort.label}"`;
    if (CATALOG_OF[arg]) {
      const list = known(catalog, CATALOG_OF[arg]);
      if (!v) error(`${label} needs ${/^[aeiou]/.test(WORDS[arg]) ? "an" : "a"} ${WORDS[arg]}.`, name);
      else if (list && !list.has(v)) error(`there is no ${WORDS[arg]} called ${v}.`, name);
      else if (arg === "weapon" && list && !list.get(v).weapon) error(`${v} isn't a weapon.`, name);
    } else if (arg === "step") {
      const quest = known(catalog, "quests")?.get(value.quest);
      if (!v) error(`${label} needs a step.`, name);
      else if (quest?.steps && !quest.broken && !quest.steps.some((s) => s.id === v)) error(`the quest ${quest.name ?? value.quest} has no step called ${v}.`, name);
    } else if (arg === "node") {
      if (!v) error(`${label} needs a node.`, name);
      else if (nodes && !nodes.has(v)) error(`${label} goes to ${v}, which doesn't exist.`, name);
    } else if (arg === "flag") {
      if (!v) error(`${label} needs a flag's name.`, name);
    } else if (arg === "count") {
      // The game takes 0 where it only does nothing, but not where it could never be done or always holds.
      const strict = !(value.kind in EFFECTS) && value.kind !== "BaseLevel";
      if (!(v >= 1)) found[strict ? "error" : "warn"](`${who}: ${label} needs a number of at least 1.`, [...where, name], uid);
    } else if (arg === "radius") {
      if (!(v > 0)) error(`${label} needs a radius above 0.`, name);
    } else if (arg === "condition") {
      checkArgs(CONDITIONS, v, { catalog, nodes, found, where: [...where, name], uid, who });
    }
  }
  if (value.kind === "Reach" || value.kind === "Warp") {
    const level = known(catalog, "levels")?.get(value.level);
    const { min, size } = level?.grid ?? {};
    const [x, z] = value.cell;
    if (min && !(x >= min[0] && z >= min[1] && x < min[0] + size[0] && z < min[1] + size[1])) {
      found.warn(`${who}: (${x}, ${z}) is outside ${level.name}'s grid.`, [...where, "cell"], uid);
    }
  }
}

/**
 * Finds what the game would refuse (the rules of `validate` in `src/npc/dialogue.rs`, as errors),
 * and what's probably a mistake (warnings).
 * @param {object} dialogue a model
 * @param {object} [catalog] from `/api/catalog`; what it doesn't list isn't checked
 * @returns {import("./schema.js").Problem[]}
 */
export function check(dialogue, catalog = {}) {
  const found = new Findings();
  const nodes = new Set(dialogue.nodes.map((n) => n.id));
  const cast = known(catalog, "cast");
  const speaker = (id, where, uid) => {
    if (id !== null && id !== undefined && id !== PLAYER && cast && !cast.has(id)) {
      found.error(`There is nobody called ${id || "nothing"} in the cast.`, where, uid);
    }
  };
  speaker(dialogue.speaker, ["speaker"]);
  if (!nodes.has(dialogue.start)) found.error(`The talk starts at ${dialogue.start || "nothing"}, which doesn't exist.`, ["start"]);
  dialogue.starts.forEach((start, i) => {
    const who = `Start ${i + 1}`;
    if (!nodes.has(start.node)) found.error(`${who} goes to ${start.node || "nothing"}, which doesn't exist.`, ["starts", i, "node"]);
    start.when.forEach((c, n) => checkArgs(CONDITIONS, c, { catalog, nodes, found, where: ["starts", i, "when", n], who }));
    if (!start.when.length && i < dialogue.starts.length - 1) {
      found.warn(`${who} has no conditions, so the ones after it are never used.`, ["starts", i]);
    }
  });

  const seen = new Set();
  for (const node of dialogue.nodes) {
    const where = ["nodes", node.id];
    const who = `"${node.id}"`;
    const { then, uid } = node;
    if (seen.has(node.id)) found.error(`Two nodes are called ${who}.`, where, uid);
    seen.add(node.id);
    if (!node.id) found.error("A node has no name.", where, uid);
    speaker(node.speaker, [...where, "speaker"], uid);
    if (!node.say.some((line) => line.trim())) found.warn(`${who} says nothing.`, [...where, "say"], uid);
    node.effects.forEach((e, i) => checkArgs(EFFECTS, e, { catalog, nodes, found, where: [...where, "effects", i], uid, who }));

    if (then.kind === "Next" && !nodes.has(then.to)) found.error(`${who} goes on to ${then.to || "nothing"}, which doesn't exist.`, [...where, "then", "to"], uid);
    if (then.choices) {
      if (!then.choices.length) found.error(`${who} has no choices.`, [...where, "then"], uid);
      then.choices.forEach((choice, i) => {
        const place = [...where, "then", "choices", i];
        if (!nodes.has(choice.to) && choice.to !== CLOSE) {
          found.error(`${who}: the choice "${choice.label}" leads to ${choice.to || "nothing"}, which doesn't exist.`, [...place, "to"], uid);
        }
        if (!choice.label.trim()) found.warn(`${who}: a choice has no words.`, [...place, "label"], uid);
        (choice.when ?? []).forEach((c, n) => checkArgs(CONDITIONS, c, { catalog, nodes, found, where: [...place, "when", n], uid, who }));
      });
    }
    if (then.kind === "?") found.error(`${who}: the game doesn't know ${then.raw}.`, [...where, "then"], uid);
  }

  const reached = new Set();
  const visit = [dialogue.start, ...dialogue.starts.map((s) => s.node)];
  while (visit.length) {
    const id = visit.pop();
    if (reached.has(id)) continue;
    reached.add(id);
    const node = dialogue.nodes.find((n) => n.id === id);
    if (node) visit.push(...linksOf(node));
  }
  for (const node of dialogue.nodes) {
    if (!reached.has(node.id)) found.warn(`Nothing leads to "${node.id}".`, ["nodes", node.id], node.uid);
  }
  return found.list;
}
