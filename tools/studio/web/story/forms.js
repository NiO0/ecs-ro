/** Forms for what content is made of: effects, conditions, goals and rewards, with pickers for everything they refer to. */

import { CONDITIONS, EFFECTS, GOALS, newOf } from "/lib/dialogue.js";
import { REWARDS } from "/lib/story.js";
import { bare, conditionsOf, effectsOf, nodeById } from "/lib/storybook/book.js";
import { EFFECT_ICONS, GOAL_ICONS, sayWhen } from "/lib/storybook/words.js";
import { button, fields, fileId, fill, h, icon, keepFocus, pick } from "/shared/ui.js";
import { pickCell } from "./cellpicker.js";
import { face } from "./faces.js";
import { story } from "./state.js";
import { app } from "./app.js";

// ---- Things to pick ---------------------------------------------------------------------------------

/** Everything of a kind, as the picker wants it. */
export function choicesOf(kind) {
  const { catalog } = story;
  switch (kind) {
    case "cast": return story.all("cast").map(({ id, model }) => ({ id, name: model.name || id, detail: model.title ?? id, thumb: face(model, 64) }));
    case "talk": return catalog.dialogues.map((d) => ({ id: d.id, name: d.name, detail: d.preview, tags: d.usedBy.map((u) => u.npc), thumb: { icon: "speech" } }));
    case "quest": return catalog.quests.map((q) => ({ id: q.id, name: q.name, detail: q.summary, thumb: { icon: "quest" } }));
    case "level": return catalog.levels.map((l) => ({ id: l.id, ref: l.ref, name: l.name, detail: l.id, thumb: { icon: "map" } }));
    case "item": return catalog.items.map((i) => ({ ...i, detail: i.weapon ? i.weapon.kind : undefined, group: i.weapon ? "Weapons" : "Other", tags: [i.id] }));
    case "weapon": return catalog.items.filter((i) => i.weapon).map((i) => ({ ...i, detail: i.weapon.kind }));
    case "mob": return catalog.mobs.map((m) => ({ ...m, thumb: catalog.sprites.find((s) => s.ref === m.sprite)?.thumb, detail: `level ${m.level}` }));
    case "skill": return catalog.skills.map((s) => ({ id: s.id, name: s.name, detail: s.description, group: story.names.job(s.job) }));
    case "job": return catalog.jobs.map((j) => ({ id: j.id, name: j.name }));
    case "body": return catalog.sprites.filter((s) => s.kind === "body");
    case "heads": return catalog.heads;
    case "portrait": return catalog.portraits.map((p) => ({ ...p, thumb: story.portraitUrl(p.ref) }));
    default: return [];
  }
}
const LABELS = { item: "Item", weapon: "Weapon", level: "Level", mob: "Monster", skill: "Skill", job: "Class", quest: "Quest", step: "Step", node: "Node", flag: "Flag", cell: "Cell", place: "Place", count: "How many", amount: "Amount", radius: "Within" };
const AS_LIST = new Set(["talk", "quest", "level", "skill", "job", "node"]);

/** The cast member who speaks: `none` is for whoever has the conversation. */
export const speakerField = (o) =>
  fields.pick({
    items: () => [{ id: "player", name: "The player", detail: "You", thumb: { icon: "star" } }, ...choicesOf("cast")],
    onopen: (id) => id !== "player" && app.go("cast", { id }),
    ...o,
  });

/**
 * A field for one argument of an effect, a condition or a goal.
 * @param {import("/lib/dialogue.js").ArgKind} arg
 * @param {{label?: string, value: any, onchange: (value: any, live?: boolean) => void, quest?: string, level?: string, talk?: string, radius?: number}} o `quest`, `level`: what's
 *   chosen beside it; `talk`: the conversation it's in
 */
export function argField(arg, { label = LABELS[arg], value, onchange, quest, level, talk, radius }) {
  switch (arg) {
    case "count": return fields.number({ label, value, min: 1, onchange });
    case "amount": return fields.number({ label, value, min: 0, onchange });
    case "radius": return fields.number({ label, value, min: 0, step: 0.5, unit: "cells", onchange });
    case "cell":
    case "place": {
      const field = fields.cell({
        label, value, step: arg === "place" ? 0.5 : 1, onchange,
        onpick: async () => {
          const cell = await pickCell({ level, cell: field.value.map(Math.floor), radius: radius ?? 0 });
          if (cell) onchange((field.value = cell), false);
        },
      });
      return field;
    }
    case "flag": return flagField({ label, value, onchange });
    case "step": {
      const steps = story.get("quest", quest)?.steps ?? [];
      return fields.select({ label, value: value || null, none: value ? undefined : "Choose...", options: steps.map((s, i) => ({ value: s.id, label: `${i + 1}. ${s.text || s.id}` })), onchange: (v) => onchange(v ?? "") });
    }
    case "node": return nodeField({ label, value, onchange, talk });
    case "quest":
      return fields.pick({
        label, value: value || null, items: () => choicesOf("quest"), asList: true, thumbs: false,
        onopen: (id) => app.go("quest", { id }),
        extra: { label: "New quest...", value: NEW },
        onchange: async (id) => {
          if (id !== NEW) return onchange(id ?? "");
          // Whoever speaks here will be the one who gives it.
          const made = await app.create("quest", { speaker: speakerHere() });
          onchange(made ?? value);
        },
      });
    default: return fields.pick({ label, value: value || null, items: () => choicesOf(arg), asList: AS_LIST.has(arg), thumbs: !AS_LIST.has(arg), onchange: (v) => onchange(v ?? "") });
  }
}
const NEW = Symbol("new");

/** A word the story remembers, with the known ones offered while typing. */
export function flagField({ label = "Flag", value, onchange }) {
  const known = story.catalog.flags.map((f) => f.id);
  const hint = h("span.tag.good-tag", { hidden: true, tip: "No conversation used this flag before" }, "new");
  const look = (v) => (hint.hidden = !v || known.includes(v));
  const field = fields.text({
    label, value, placeholder: "met_the_smith", suggestions: known, tidy: fileId, mono: true,
    onchange: (v, live) => {
      look(v);
      // Half a name would be a flag of its own while it's typed.
      onchange(live ? v : fileId(v), live);
    },
  });
  look(value);
  field.el.querySelector(".field-control").append(hint);
  return field;
}

/** What a node says first, to recognise it by. */
export const firstWords = (node) => node.say.find((l) => l.trim()) ?? "";

/** Lets the person choose a node of a conversation. Gives its id, "close" to end the talk, `NEW_NODE`, or undefined. */
export const NEW_NODE = Symbol("new node");
export async function pickNode(talkId, { value, title = "Where does it lead?", end = false, fresh = true } = {}) {
  const talk = story.get("talk", talkId);
  const chosen = await pick({
    title,
    items: talk.nodes.map((n) => ({ id: n.id, name: n.id, detail: firstWords(n) })),
    value: value === "close" && !nodeById(talk, "close") ? null : value,
    none: end ? "The talk ends" : undefined,
    asList: true, thumbs: false,
    extra: fresh ? { label: "New node", value: NEW_NODE } : undefined,
  });
  return chosen === null ? "close" : chosen;
}

/** A field for a node: its name, with a button that goes there. */
export function nodeField({ label = "Node", value, onchange, talk, end = false, make }) {
  const main = h("button.pick-field.node-pick", { type: "button", "aria-label": label });
  const show = (id) => {
    const model = story.get("talk", talk);
    const node = model && nodeById(model, id);
    const ends = end && id === "close" && !node;
    main.classList.toggle("missing", !node && !ends);
    fill(main, icon(ends ? "stop" : node ? "arrow-right" : "warning"), h("span.name.grow.cut", null, ends ? "The talk ends" : id ? (node ? id : `${id} (missing)`) : "Choose..."), node && h("span.faint.cut.words", null, firstWords(node)));
  };
  main.addEventListener("click", async () => {
    let id = await pickNode(talk, { value, end, title: label, fresh: Boolean(make) });
    if (id === NEW_NODE) {
      // Making it and leading there are one step.
      return void story.history.join("make a node", () => {
        id = make();
        show((value = id));
        onchange(id);
      });
    }
    if (id === undefined) return;
    show((value = id));
    onchange(id);
  });
  show(value);
  return fields.custom({ label, control: [main, button({ icon: "arrow-right", kind: "quiet", title: "Go to it", onclick: () => app.showNode?.(value) })] });
}

// ---- Effects, rewards, goals --------------------------------------------------------------------------

const GROUPS = { Give: "Items", Take: "Items", Equip: "Items", StartQuest: "Quests", QuestStep: "Quests", FinishQuest: "Quests", SetFlag: "The story remembers", ClearFlag: "The story remembers", Heal: "The player", Exp: "The player", Learn: "The player", ChangeJob: "The player", TryJob: "The player", Warp: "The player" };
const ORDER = ["StartQuest", "QuestStep", "FinishQuest", "SetFlag", "ClearFlag", "Give", "Take", "Equip", "Exp", "Heal", "Learn", "Warp", "ChangeJob", "TryJob"];

const talkHere = () => (app.page === "talk" ? app.target.id : null);
/** Who has the conversation that's open, if they're in the cast. */
const speakerHere = (id = talkHere()) => (id ? (story.get("talk", id)?.speaker ?? story.all("cast").find((c) => c.model.dialogue === id)?.id ?? null) : null);

/** The quest that's probably meant: the one this conversation speaks of already. Any other would be easy to overlook. */
function likelyQuest(talkId = talkHere()) {
  const talk = story.get("talk", talkId);
  const quests = story.all("quest").map((q) => q.id);
  const named = talk ? [...effectsOf(talk)].map((e) => e.effect.quest).concat([...conditionsOf(talk)].map((c) => c.condition.quest)).filter((q) => quests.includes(q)) : [];
  return named.at(-1) ?? "";
}
/** Something new that's about a quest begins with the likely one. */
function withQuest(value) {
  if ("quest" in value) value.quest = likelyQuest();
  if ("step" in value) value.step = story.get("quest", value.quest)?.steps[0]?.id ?? "";
  return value;
}

/** Asks which effect to add. @returns {Promise<object | undefined>} */
export async function pickEffect() {
  const kind = await pick({
    title: "What happens?",
    items: ORDER.map((id) => ({ id, name: EFFECTS[id].label, detail: EFFECTS[id].help, group: GROUPS[id], thumb: { icon: EFFECT_ICONS[id] } })),
    asList: true,
  });
  return kind && withQuest(newOf(EFFECTS, kind));
}
async function pickReward() {
  const kind = await pick({ title: "What do they get?", items: ["Exp", "Give"].map((id) => ({ id, name: REWARDS[id].label, detail: REWARDS[id].help, thumb: { icon: EFFECT_ICONS[id] } })), asList: true });
  return kind && newOf(REWARDS, kind);
}

/** The arguments of an effect, a goal or a reward. `change(newValue, live)` */
function argsForm(sorts, value, change, context) {
  const box = h("div.args");
  const draw = () => {
    fill(
      box,
      Object.entries(sorts[value.kind].args).map(([name, arg]) =>
        argField(arg, {
          ...context,
          label: arg === "amount" ? { base: "Base EXP", job: "Job EXP" }[name] : name === "not_ready" ? "If not ready" : LABELS[arg],
          value: value[name],
          quest: value.quest,
          level: value.level,
          radius: value.radius,
          onchange: (v, live = false) => {
            value = { ...value, [name]: v };
            // Another quest has other steps, another level other cells.
            if (arg === "quest" && "step" in value) value.step = story.get("quest", v)?.steps[0]?.id ?? "";
            change(value, live);
            if (arg === "quest" || arg === "level") keepFocus(box, draw);
          },
        }),
      ),
    );
  };
  draw();
  return box;
}

const unknown = (value) => h("div.unknown", null, icon("warning"), h("span", null, "The game doesn't know ", h("code", null, value.raw), "."));

/** The list of effects of a node. @param {{bind: object, talk: string}} o */
export const effectsField = ({ bind, talk }) =>
  fields.list({
    bind, cards: true, add: "Something happens", make: pickEffect,
    row: (value, change) =>
      value.kind === "?" ? unknown(value) : h("div.effect", null, h("div.card-head", { tip: EFFECTS[value.kind].help }, icon(EFFECT_ICONS[value.kind]), h("b", null, EFFECTS[value.kind].label)), argsForm(EFFECTS, value, change, { talk })),
  });

export const rewardsField = ({ bind, ...o }) =>
  fields.list({
    bind, cards: true, add: "Reward", make: pickReward, ...o,
    row: (value, change) => (value.kind === "?" ? unknown(value) : h("div.effect", null, h("div.card-head", { tip: REWARDS[value.kind].help }, icon(EFFECT_ICONS[value.kind]), h("b", null, REWARDS[value.kind].label)), argsForm(REWARDS, value, change, {}))),
  });

/** What a quest step asks for: its kind and what goes with it. */
export function goalForm(value, change) {
  if (value.kind === "?") return unknown(value);
  const box = h("div");
  const draw = () =>
    fill(
      box,
      fields.select({
        label: "Goal", value: value.kind, tip: GOALS[value.kind].help,
        options: Object.entries(GOALS).map(([kind, g]) => ({ value: kind, label: g.label })),
        onchange: (kind) => {
          change((value = newOf(GOALS, kind)), false);
          keepFocus(box, draw);
        },
      }),
      argsForm(GOALS, value, (v, live) => change((value = v), live), {}),
    );
  draw();
  return box;
}
export { GOAL_ICONS };

// ---- Conditions ---------------------------------------------------------------------------------------

/** What can be asked, grouped as the person thinks of it: the subject first, then what about it. */
const SUBJECTS = {
  quest: { label: "Quest", icon: "quest", ways: [["QuestStarted", false, "was started"], ["QuestStarted", true, "wasn't started"], ["QuestActive", false, "is active"], ["QuestActive", true, "isn't active"], ["QuestAt", false, "is at the step"], ["QuestAt", true, "isn't at the step"], ["QuestDone", false, "is done"], ["QuestDone", true, "isn't done"]] },
  flag: { label: "Remembers", icon: "check", ways: [["Flag", false, "remembers"], ["Flag", true, "doesn't remember"]] },
  item: { label: "Item", icon: "bag", ways: [["HasItem", false, "has at least"], ["HasItem", true, "has fewer than"]] },
  job: { label: "Class", icon: "shirt", ways: [["Job", false, "is a"], ["Job", true, "isn't a"]] },
  level: { label: "Level", icon: "star", ways: [["BaseLevel", false, "is at least level"], ["BaseLevel", true, "is below level"]] },
};
const subjectOf = (kind) => Object.keys(SUBJECTS).find((s) => SUBJECTS[s].ways.some(([k]) => k === kind));

async function pickCondition() {
  const items = [
    { id: "quest", name: "A quest", detail: "It was started, is at a step, is done, or isn't" },
    { id: "flag", name: "Something the story remembers", detail: "A flag that a conversation set" },
    { id: "item", name: "An item in the bag", detail: "At least so many, or fewer" },
    { id: "job", name: "The player's class", detail: "Novice, Mage, ..." },
    { id: "level", name: "The player's level", detail: "At least, or below" },
  ];
  const subject = await pick({ title: "What does it depend on?", items: items.map((i) => ({ ...i, thumb: { icon: SUBJECTS[i.id].icon } })), asList: true });
  return subject && withQuest(newOf(CONDITIONS, { quest: "QuestDone", flag: "Flag", item: "HasItem", job: "Job", level: "BaseLevel" }[subject]));
}

/** One condition: "Quest [The Cold Forge] [isn't done]". */
function conditionForm(whole, change) {
  const inner = bare(whole);
  if (inner.kind === "?") return unknown(inner);
  let not = false;
  for (let c = whole; c.kind === "Not"; c = c.condition) not = !not;
  let value = inner;
  const subject = subjectOf(value.kind);
  const box = h("div.condition");
  const tell = (live) => change(not ? { kind: "Not", condition: value } : value, live);
  const draw = () => {
    const way = fields.select({
      value: `${value.kind}${not ? "!" : ""}`,
      options: SUBJECTS[subject].ways.map(([kind, no, label]) => ({ value: `${kind}${no ? "!" : ""}`, label })),
      onchange: (v) => {
        const kind = v.replace("!", "");
        not = v.endsWith("!");
        if (kind !== value.kind) value = { kind, quest: value.quest, ...(kind === "QuestAt" ? { step: story.get("quest", value.quest)?.steps[0]?.id ?? "" } : {}) };
        tell(false);
        keepFocus(box, draw);
      },
    });
    const arg = (name, kind) =>
      argField(kind, {
        label: "",
        value: value[name],
        quest: value.quest,
        onchange: (v, live = false) => {
          value = { ...value, [name]: v };
          if (name === "quest" && "step" in value) value.step = story.get("quest", v)?.steps[0]?.id ?? "";
          tell(live);
          if (name === "quest") keepFocus(box, draw);
        },
      });
    const { args } = CONDITIONS[value.kind];
    const parts = Object.entries(args).map(([name, kind]) => arg(name, kind));
    fill(box, h("span.subject", { tip: CONDITIONS[value.kind].help }, icon(SUBJECTS[subject].icon)), h("div.condition-parts", null, subject === "quest" ? [parts[0], way, parts[1]] : subject === "item" ? [way, h("div.row", null, parts[1], parts[0])] : [way, parts]));
  };
  draw();
  return box;
}

/** A list of conditions that all have to hold. @param {object} o as for `fields.list` */
export const conditionsField = (o) =>
  fields.list({ cards: true, add: "Add a condition", make: pickCondition, row: (value, change) => conditionForm(value, change), ...o });

/** "if The Cold Forge is done", as a small sign. */
export const whenTag = (when, { text = "if" } = {}) => (when.length ? h("span.when", { tip: "Only then" }, icon("lock"), h("span", null, `${text} ${sayWhen(when, story.names)}`)) : null);

