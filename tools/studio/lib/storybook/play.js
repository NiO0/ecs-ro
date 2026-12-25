/**
 * Plays a conversation as the game does (`src/npc/dialogue.rs`, `src/story/`; the exact rules are in DESIGN.md 5), without the
 * game. {@link newPlayer} is somebody who just started; everything here changes only what it's given.
 *
 *     const play = new Play({ talk: () => model, world });
 *     play.begin(player);
 *     play.now.answers;        // [{label, to}], as offered
 *     play.choose(0);
 *     play.back();
 *
 * The world: `{quests, items, jobs, skills, levels}`, each a Map of what's known by id: a quest's model, an item's
 * `{name, weight, weapon: {kind}}`, the others' `{name}`. {@link worldOf} makes it from a book and a catalog.
 */

import { CLOSE } from "../dialogue.js";
import { all, nodeById } from "./book.js";

/** Copied from `src/progression/tables.rs` (a test compares them): the EXP from each level to the next. */
export const BASE_EXP = [
  9, 16, 25, 36, 77, 112, 153, 200, 253, 320, 385, 490, 585, 700, 830, 970, 1120, 1260, 1420, 1620, 1860, 1990, 2240, 2504, 2950, 3426, 3934, 4474, 6889, 7995,
  9174, 10425, 11748, 13967, 15775, 17678, 19677, 21773, 30543, 34212, 38065, 42102, 46323, 53026, 58419, 64041, 69892, 75973, 102468, 115254, 128692, 142784,
  157528, 178184, 196300, 215198, 234879, 255341, 330188, 365914, 403224, 442116, 482590, 536948, 585191, 635278, 687211, 740988, 925400, 1473746, 1594058,
  1718928, 1848355, 1982340, 2230113, 2386162, 2547417, 2713878, 3206160, 3681024, 4022472, 4377024, 4744680, 5125440, 5767272, 6204000, 6655464, 7121664,
  7602600, 9738720, 11649960, 13643520, 18339300, 23836800, 35658000, 48687000, 58135000, 99999999,
];
export const NOVICE_JOB_EXP = [10, 18, 28, 40, 91, 151, 205, 268, 340];
export const FIRST_CLASS_JOB_EXP = [
  30, 43, 58, 76, 116, 180, 220, 272, 336, 520, 604, 699, 802, 948, 1125, 1668, 1937, 2226, 3040, 3988, 5564, 6272, 7021, 9114, 11473, 15290, 16891, 18570, 23229,
  28359, 36478, 39716, 43088, 52417, 62495, 78160, 84175, 90404, 107611, 125915, 153941, 191781, 204351, 248352, 286212, 386371, 409795, 482092, 509596,
];
/** The weapons a class can take in hand (`Job::can_use`). A Novice, or a class that isn't here, may use any. */
export const CAN_USE = {
  swordman: ["Dagger", "Sword"], mage: ["Dagger", "Rod"], archer: ["Dagger", "Bow"], acolyte: ["Rod"], merchant: ["Dagger", "Sword"], thief: ["Dagger", "Sword", "Bow"],
};
const JOB_CHANGE_LEVEL = 10;
const TRIAL_JOB_LEVEL = 40;
const NOVICE = "novice";

/**
 * What the game knows about the player.
 * @typedef {{flags: string[], quests: Record<string, {step: string, count: number, done: boolean}>, items: Record<string, number>, owed: [string, number][],
 *   job: string, jobLevel: number, jobExp: number, level: number, baseExp: number, basicSkill: number, str: number, skills: string[], weapon: string | null,
 *   place: {level: string, cell: [number, number]} | null}} Player
 */

/** A character that just began, with a knife. @returns {Player} */
export const newPlayer = (fields = {}) => ({
  flags: [], quests: {}, items: { knife: 1 }, owed: [], job: NOVICE, jobLevel: 1, jobExp: 0, level: 1, baseExp: 0, basicSkill: 0, str: 3, skills: [], weapon: "knife", place: null,
  ...structuredClone(fields),
});

/** Whether a condition holds. @param {object} c @param {Player} player */
export function holds(c, player) {
  const quest = player.quests[c.quest];
  switch (c.kind) {
    case "Flag": return player.flags.includes(c.flag);
    case "QuestStarted": return Boolean(quest);
    case "QuestActive": return Boolean(quest && !quest.done);
    case "QuestAt": return Boolean(quest && !quest.done && quest.step === c.step);
    case "QuestDone": return Boolean(quest?.done);
    case "HasItem": return (player.items[c.item] ?? 0) >= c.count;
    case "Job": return player.job === c.job;
    case "BaseLevel": return player.level >= c.level;
    case "Not": return !holds(c.condition, player);
    default: return false;
  }
}
export const allHold = (when, player) => (when ?? []).every((c) => holds(c, player));

/** The node a conversation opens at. `by` is the place in `starts` that won, or -1 for the usual start. */
export function opening(talk, player) {
  const by = talk.starts.findIndex((s) => allHold(s.when, player));
  return { node: by < 0 ? talk.start : talk.starts[by].node, by };
}

/** The buttons under a node: `[{label, to, choice}]`; `to` null closes the talk, `choice` is its place in the node's list. */
export function answersOf(talk, node, player) {
  const { then } = node;
  let answers = [];
  if (then.kind === "Next") answers = [{ label: "Next", to: then.to, choice: null }];
  else if (then.choices) {
    answers = then.choices
      .map((c, choice) => ({ label: c.label, to: c.to !== CLOSE || nodeById(talk, CLOSE) ? c.to : null, choice, when: c.when }))
      .filter((a) => allHold(a.when, player))
      .map(({ when, ...a }) => a);
  }
  return answers.length ? answers : [{ label: "Close", to: null, choice: null }];
}

/** @returns what {@link Play} needs to know, from the book and the catalog */
export function worldOf(book, catalog) {
  const map = (kind) => new Map((catalog[kind] ?? []).map((e) => [e.ref ?? e.id, e]));
  return { quests: new Map(all(book, "quest").map((q) => [q.id, q.model])), items: map("items"), jobs: map("jobs"), skills: map("skills"), levels: map("levels") };
}

/** The rules that change the player, one after another, with what the game would say in its log. */
class Turn {
  constructor(world, player, say) {
    Object.assign(this, { world, player, say, exp: [] });
    /** Rewards the player knows of already that they can't carry: that's told once. */
    this.told = new Set(player.owed.map(([item]) => item));
  }
  /** What the game doesn't know, it passes over without a word to the player. */
  known(kind, id, what) {
    if (this.world[kind].has(id)) return true;
    this.say(`There is no ${what} "${id}": nothing happens.`, "mistake");
    return false;
  }
  name(kind, id) {
    return this.world[kind].get(id)?.name ?? id;
  }
  weight(id) {
    return this.world.items.get(id)?.weight ?? 0;
  }
  get room() {
    const carried = Object.entries(this.player.items).reduce((sum, [id, n]) => sum + this.weight(id) * n, 0);
    return 2000 + 30 * this.player.str - carried;
  }
  add(item, count) {
    if (this.weight(item) * count > this.room) return false;
    this.player.items[item] = (this.player.items[item] ?? 0) + count;
    return true;
  }

  // Quests, as `Story` does them.
  goTo(id, step) {
    const { quests } = this.player;
    const now = quests[id];
    if (now && (now.done || now.step === step)) return;
    quests[id] = { step, count: 0, done: false };
    const quest = this.world.quests.get(id);
    const text = quest.steps.find((s) => s.id === step)?.text ?? "";
    this.say(now ? `${quest.name}: ${text}` : `New quest: ${quest.name} (quest log: J)`, "quest");
  }
  start(id) {
    const quest = this.quest(id);
    if (quest && !this.player.quests[id]) this.goTo(id, quest.steps[0].id);
  }
  step(id, step) {
    const quest = this.quest(id);
    if (!quest) return;
    if (quest.steps.some((s) => s.id === step)) this.goTo(id, step);
    else this.say(`The quest ${quest.name} has no step "${step}".`, "mistake");
  }
  finish(id) {
    const quest = this.quest(id);
    if (!quest || this.player.quests[id]?.done) return;
    this.player.quests[id] = { step: "", count: 0, done: true };
    this.say(`Quest complete: ${quest.name}!`, "quest");
    const exp = quest.rewards.filter((r) => r.kind === "Exp");
    const [base, job] = ["base", "job"].map((k) => exp.reduce((sum, r) => sum + r[k], 0));
    if (base || job) this.exp.push([base, job]);
    for (const { kind, item, count } of quest.rewards) {
      if (kind !== "Give") continue;
      const owed = this.player.owed.find((o) => o[0] === item);
      if (owed) owed[1] += count;
      else this.player.owed.push([item, count]);
    }
  }
  quest(id) {
    const quest = this.world.quests.get(id);
    if (!quest?.steps.length) {
      this.say(`There is no quest "${id}".`, "mistake");
      return null;
    }
    if (quest.steps.some((s) => s.goal.kind === "?") || quest.rewards.some((r) => r.kind === "?")) {
      this.say(`The game can't read the quest "${id}": it has something the game doesn't know.`, "mistake");
      return null;
    }
    return quest;
  }

  gain([base, job]) {
    const p = this.player;
    this.say(`+${base} base EXP, +${job} job EXP`, "info");
    const need = BASE_EXP[p.level - 1];
    if (need) {
      p.baseExp += base;
      if (p.baseExp >= need) {
        p.level++;
        p.baseExp = Math.min(p.baseExp - need, Math.max(0, (BASE_EXP[p.level - 1] ?? 0) - 1));
        this.say(`Base level up! Level ${p.level}`, "quest");
      }
    }
    const table = p.job === NOVICE ? NOVICE_JOB_EXP : FIRST_CLASS_JOB_EXP;
    const jobNeed = table[p.jobLevel - 1];
    if (jobNeed) {
      p.jobExp += job;
      if (p.jobExp >= jobNeed) {
        p.jobLevel++;
        p.jobExp = Math.min(p.jobExp - jobNeed, Math.max(0, (table[p.jobLevel - 1] ?? 0) - 1));
        this.say(`Job level up! ${this.name("jobs", p.job)} job level ${p.jobLevel}`, "quest");
      }
    }
  }

  meets(goal, count) {
    const { items, place } = this.player;
    if (goal.kind === "Kill") return count >= goal.count;
    if (goal.kind === "Collect") return (items[goal.item] ?? 0) >= goal.count;
    if (goal.kind === "Reach") return place?.level === goal.level && Math.hypot(place.cell[0] - goal.cell[0], place.cell[1] - goal.cell[1]) <= goal.radius;
    return false;
  }

  /** What the game does by itself after every frame: quests move on, rewards are handed over, EXP is counted. */
  settle() {
    for (const id of Object.keys(this.player.quests).sort()) {
      const quest = this.world.quests.get(id);
      for (let n = 0; quest && n < quest.steps.length; n++) {
        const now = this.player.quests[id];
        const at = quest.steps.findIndex((s) => s.id === now.step);
        if (now.done || at < 0 || !this.meets(quest.steps[at].goal, now.count)) break;
        if (quest.steps[at + 1]) this.goTo(id, quest.steps[at + 1].id);
        else this.finish(id);
      }
    }
    this.player.owed = this.player.owed.filter(([item, count]) => {
      const fits = this.world.items.has(item) && this.add(item, count);
      if (fits) {
        this.told.delete(item);
        this.say(`You got ${this.name("items", item)} x ${count}`, "loot");
      } else if (!this.told.has(item)) {
        this.told.add(item);
        if (this.known("items", item, "item")) this.say(`You can't carry your reward, ${this.name("items", item)} x ${count}: it's yours as soon as your bag has room.`, "warn");
      }
      return !fits;
    });
    this.exp.splice(0).forEach((e) => this.gain(e));
  }

  /** One effect. @returns {null | {goTo: string} | {warp: object}} whether the talk goes elsewhere */
  run(e) {
    const p = this.player;
    switch (e.kind) {
      case "Heal":
        this.say("HP and SP fully restored.", "info");
        break;
      case "Learn": {
        if (!this.known("skills", e.skill, "skill")) break;
        // Its level is counted, as changing class asks for it.
        const basic = e.skill === "basic_skill";
        if (basic ? p.basicSkill : p.skills.includes(e.skill)) this.say(`You already know ${this.name("skills", e.skill)}.`, "info");
        else {
          if (basic) p.basicSkill = 1;
          else p.skills.push(e.skill);
          this.say(`You learned ${this.name("skills", e.skill)}! It is on your hotbar.`, "quest");
        }
        break;
      }
      case "Give":
        if (!this.known("items", e.item, "item")) break;
        if (this.add(e.item, e.count)) this.say(`You got ${this.name("items", e.item)} x ${e.count}`, "loot");
        else this.say("You cannot carry more items because you are overweight.", "warn");
        break;
      case "Take": {
        const taken = Math.min(e.count, p.items[e.item] ?? 0);
        if (taken) {
          p.items[e.item] -= taken;
          if (!p.items[e.item]) delete p.items[e.item];
          this.say(`You hand over ${this.name("items", e.item)} x ${taken}.`, "info");
        }
        if (p.weapon === e.item && !p.items[e.item]) p.weapon = null;
        break;
      }
      case "Exp":
        this.exp.push([e.base, e.job]);
        break;
      case "SetFlag":
        if (!p.flags.includes(e.flag)) p.flags = [...p.flags, e.flag].sort();
        this.say(`The story remembers "${e.flag}".`, "quiet");
        break;
      case "ClearFlag":
        p.flags = p.flags.filter((f) => f !== e.flag);
        this.say(`The story forgets "${e.flag}".`, "quiet");
        break;
      case "StartQuest":
        this.start(e.quest);
        break;
      case "QuestStep":
        this.step(e.quest, e.step);
        break;
      case "FinishQuest":
        this.finish(e.quest);
        break;
      case "Equip": {
        if (!this.known("items", e.item, "item")) break;
        const kind = this.world.items.get(e.item)?.weapon?.kind;
        if (kind && CAN_USE[p.job] && !CAN_USE[p.job].includes(kind)) {
          this.say(`A ${this.name("jobs", p.job)} can't fight with a ${kind.toLowerCase()}.`, "warn");
          break;
        }
        if (!p.items[e.item] && !this.add(e.item, 1)) {
          this.say("You cannot carry more items because you are overweight.", "warn");
          break;
        }
        p.weapon = e.item;
        this.say(`You take the ${this.name("items", e.item)} in hand.`, "loot");
        break;
      }
      case "ChangeJob": {
        if (!this.known("jobs", e.job, "class")) break;
        const why = this.whyNot(e.job);
        if (why) {
          this.say(why, "warn");
          return { goTo: e.not_ready };
        }
        Object.assign(p, { job: e.job, jobLevel: 1, jobExp: 0 });
        this.say(`You are now a ${this.name("jobs", e.job)}! Learn its skills in the skill window (K).`, "quest");
        this.putAway();
        break;
      }
      case "TryJob":
        if (!this.known("jobs", e.job, "class")) break;
        p.skills = p.skills.filter((s) => (this.world.skills.get(s)?.job ?? NOVICE) === NOVICE);
        Object.assign(p, { job: e.job, jobExp: 0, basicSkill: 9, jobLevel: e.job === NOVICE ? JOB_CHANGE_LEVEL : TRIAL_JOB_LEVEL });
        this.say(`Class trial: you are a ${this.name("jobs", e.job)} (job level ${p.jobLevel}, ${e.job === NOVICE ? 0 : p.jobLevel - 1} skill points to spend in the skill window, K).`, "quest");
        this.putAway();
        break;
      case "Warp":
        return { warp: { level: e.level, cell: [...e.cell] } };
      default:
        this.say(`The game doesn't know ${e.raw ?? e.kind}.`, "mistake");
    }
    return null;
  }

  /** What `Progress::change_job` says, or null. */
  whyNot(job) {
    const p = this.player;
    if (job === NOVICE || job === p.job) return `You are already a ${this.name("jobs", p.job)}.`;
    if (p.job !== NOVICE) return `A ${this.name("jobs", p.job)} can't change class again (yet).`;
    if (p.jobLevel < JOB_CHANGE_LEVEL) return `You need Novice job level ${JOB_CHANGE_LEVEL} (you are ${p.jobLevel}).`;
    if (p.basicSkill < 9) return `You need Basic Skill level 9 (you have ${p.basicSkill}).`;
    return null;
  }
  putAway() {
    const p = this.player;
    const kind = this.world.items.get(p.weapon)?.weapon?.kind;
    if (!kind || !CAN_USE[p.job] || CAN_USE[p.job].includes(kind)) return;
    this.say(`A ${this.name("jobs", p.job)} can't use the ${this.name("items", p.weapon)}: you put it away.`, "info");
    p.weapon = null;
  }
}

/**
 * How things stand after one step of the talk.
 * @typedef {{node: string | null, answers: {label: string, to: string | null, choice: number | null}[], player: Player, log: {text: string, kind: string, node?: string}[],
 *   ended: null | "closed" | "warped" | "missing", start: number | null, warp?: object}} Moment
 */

/** One run through a conversation. */
export class Play {
  /** @param {{talk: () => object, world: () => object}} o functions, so what's being written is played as it is now */
  constructor({ talk, world }) {
    this.talk = talk;
    this.world = world;
    /** @type {Moment[]} */
    this.moments = [];
  }

  /** @returns {Moment | undefined} */
  get now() {
    return this.moments.at(-1);
  }
  get canGoBack() {
    return this.moments.length > 1;
  }

  /** Opens the talk with a player; at a node of its own with `at`. */
  begin(player, { at } = {}) {
    this.moments = [];
    const talk = this.talk();
    const first = at ? { node: at, by: null } : opening(talk, player);
    return this.enter(first.node, structuredClone(player), [], first.by);
  }

  /** Goes to a node: its effects run, its answers are found, and then the quests move on. */
  enter(id, player, log, start = null) {
    const world = this.world();
    const talk = this.talk();
    const say = (text, kind) => log.push({ text, kind, node: id });
    const turn = new Turn(world, player, say);
    let moment = null;
    // A class change that isn't possible goes to another node, which could do so again.
    for (let hops = 0; !moment; hops++) {
      const node = nodeById(talk, id);
      if (!node || hops > 50) {
        moment = { node: null, answers: [], ended: "missing" };
        if (id) say(`There is no node "${id}": the talk ends.`, "mistake");
        break;
      }
      let away = null;
      for (const effect of node.effects) if ((away = turn.run(effect))) break;
      if (away?.warp) {
        player.place = away.warp;
        say(`You arrive in ${turn.name("levels", away.warp.level)}.`, "quest");
        moment = { node: id, answers: [], ended: "warped" };
      } else if (!away) moment = { node: id, answers: answersOf(talk, node, player), ended: null };
      turn.settle();
      if (away?.goTo !== undefined) id = away.goTo;
    }
    this.moments.push({ ...moment, player, log, start });
    return this.now;
  }

  /** Picks an answer. */
  choose(i) {
    const { answers, player, log, ended, node } = this.now;
    const answer = answers[i];
    if (ended || !answer) return this.now;
    const next = [...log, { text: answer.label, kind: "answer", node }];
    if (answer.to === null) {
      this.moments.push({ node, answers: [], player: structuredClone(player), log: next, ended: "closed", start: null });
      return this.now;
    }
    return this.enter(answer.to, structuredClone(player), next);
  }

  /** Leaves in the middle (Esc). */
  close() {
    if (!this.now || this.now.ended) return;
    const { node, player, log } = this.now;
    this.moments.push({ node, answers: [], player: structuredClone(player), log: [...log, { text: "You leave.", kind: "answer", node }], ended: "closed", start: null });
  }

  back() {
    if (this.canGoBack) this.moments.pop();
    return this.now;
  }

  /** Something happened to the player outside the talk (the person changed it): quests move on by themselves. */
  change(change) {
    const { now } = this;
    const log = [...now.log];
    now.player = settled(this.world(), change, now.player, log);
    now.log = log;
    this.refresh();
  }

  /** Finds the answers anew, for when the conversation was edited or the player changed. The effects don't run again. */
  refresh() {
    const { now } = this;
    if (!now || now.ended) return;
    const node = nodeById(this.talk(), now.node);
    if (node) now.answers = answersOf(this.talk(), node, now.player);
  }
}

/** A player after a change, with the quests that move on because of it. @returns {Player} */
export function settled(world, change, player, log = []) {
  const next = structuredClone(player);
  change(next);
  new Turn(world, next, (text, kind) => log.push({ text, kind })).settle();
  return next;
}

/**
 * The game's flags to stand at the same moment: `["--quest", "a:hunt,b:done", "--flags", "x,y", "--base-level", "12"]`. Only what's in the bag can't be said.
 * @returns {string[]}
 */
export function gameFlags(player) {
  const quests = Object.entries(player.quests).map(([id, q]) => `${id}:${q.done ? "done" : q.step}`);
  // Starting as a class brings Basic Skill 9 and job level 40 with it.
  const novice = player.job === NOVICE;
  const learned = [...(novice && player.basicSkill ? [`basic_skill:${player.basicSkill}`] : []), ...player.skills.map((s) => `${s}:1`)];
  return [
    ...(quests.length ? ["--quest", quests.join(",")] : []),
    ...(player.flags.length ? ["--flags", player.flags.join(",")] : []),
    ...(novice ? [] : ["--job", player.job]),
    ...(novice && player.jobLevel === 1 ? [] : ["--job-level", String(player.jobLevel)]),
    ...(player.level === 1 ? [] : ["--base-level", String(player.level)]),
    ...(learned.length ? ["--learn", learned.join(",")] : []),
  ];
}
