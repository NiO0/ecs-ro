/**
 * Everything that's wrong, or probably wrong, with the story: the rules of `check`, `checkCast` and `checkQuest`, and what only shows when
 * all files are looked at together. Severity "info" is for things that may well be meant.
 *
 *     problemsOf(book, catalog);     // [{path, file, severity, message, where, uid?, fix?}]
 */

import { check } from "../dialogue.js";
import { checkCast, checkQuest } from "../story.js";
import { KINDS, all, conditionsOf, effectsOf, get, npcsOf, writeFile } from "./book.js";
import { COMFORTABLE_ROWS, measure, plainText, unknownLetters } from "./fit.js";
import { findRefs } from "./refs.js";

/**
 * @typedef {{path: string, file: string, severity: "error" | "warning" | "info", message: string, where: any[], uid?: string, fix?: string}} StoryProblem
 *   `fix` names a remedy the editor offers: "letters", "cast"
 */

/** Whether there's a level that can't be read: nobody knows who stands in it. */
const unseen = (catalog) => Boolean(catalog.levels?.some((l) => l.broken));

/** Which cast member's picture stands in the box. */
export const portraitOf = (book, talk, node) => {
  const who = node.speaker ?? talk.speaker;
  return who && who !== "player" ? (get(book, "cast", who)?.portrait ?? null) : null;
};

/**
 * What the files say that the game can't read, though the rest of the file is fine: a field it doesn't know, a number where there should be
 * text. Studio leaves such things in the file as they are.
 * @param {import("./book.js").Sources} sources @param {StoryProblem[]} known problems that needn't be told again
 * @returns {StoryProblem[]}
 */
export function unreadParts(book, sources, known) {
  const told = new Set(known.filter((p) => p.severity === "error").map((p) => JSON.stringify([p.path, p.where])));
  return ["talk", "cast", "quest"].flatMap((kind) =>
    all(book, kind)
      .filter(({ model }) => sources.get(model.src).problems.length > 0)
      // They may have been put right since the file was opened.
      .flatMap(({ path }) => KINDS[kind].open(writeFile(book, path, sources)).problems.map((p) => ({ ...p, path, file: path })))
      .filter((p) => !told.has(JSON.stringify([p.path, p.where]))),
  );
}

/** @returns {StoryProblem[]} */
export function problemsOf(book, catalog) {
  const found = [];
  const setFlags = new Set();
  const talks = all(book, "talk");
  for (const { model } of talks) for (const { effect } of effectsOf(model)) if (effect.kind === "SetFlag") setFlags.add(effect.flag);
  const standing = new Set([...npcsOf(book)].map(({ npc }) => npc.dialogue));

  for (const { path, id, model } of talks) found.push(...talkProblems(book, catalog, { path, id, model, setFlags, standing }));
  for (const { path, id, model } of all(book, "cast")) found.push(...checkCast(model, catalog, { id }).map((p) => ({ ...p, path, file: path })), ...letters(path, [[model.name, ["name"], "The name"], [model.title ?? "", ["title"], "The title"]]));
  for (const { path, id, model } of all(book, "quest")) {
    found.push(...checkQuest(model, catalog).map((p) => ({ ...p, path, file: path })));
    found.push(...letters(path, [[model.name, ["name"], "The name"], [model.summary, ["summary"], "The summary"], ...model.steps.map((s, i) => [s.text, ["steps", i, "text"], `Step ${i + 1}`, s.uid])]));
    for (const c of questChecks(book, id, catalog)) if (!c.ok) found.push({ path, file: path, severity: "warning", message: c.text, where: c.where ?? [], uid: c.uid });
  }
  return found;
}

const letters = (path, texts) =>
  texts.flatMap(([text, where, what, uid]) => {
    const odd = unknownLetters(text);
    if (!odd.length) return [];
    const plain = plainText(text) !== text;
    return [{ path, file: path, severity: "warning", message: `${what}: the game's font has no ${odd.join(" ")}, so an empty box shows there.${plain ? "" : " It only has English letters, digits and signs."}`, where, uid, ...(plain && { fix: "letters" }) }];
  });

function talkProblems(book, catalog, { path, id, model, setFlags, standing }) {
  const found = check(model, catalog).map((p) => ({ ...p, path, file: path }));
  const add = (severity, message, where, uid, fix) => found.push({ path, file: path, severity, message, where, uid, ...(fix ? { fix } : {}) });

  // A conversation that can't be read may be the one that sets it.
  const allRead = !catalog.dialogues.some((d) => d.broken);
  for (const { condition, start, node, choice } of allRead ? conditionsOf(model) : []) {
    if (condition.kind !== "Flag" || !condition.flag || setFlags.has(condition.flag)) continue;
    const place = node ? ["nodes", node.id, "then", "choices", choice] : ["starts", start];
    add("warning", `${node ? `"${node.id}"` : `Start ${start + 1}`} asks for "${condition.flag}", but nothing ever sets that flag.`, place, node?.uid);
  }
  for (const node of model.nodes) {
    const where = ["nodes", node.id];
    const who = `"${node.id}"`;
    const portrait = Boolean(portraitOf(book, model, node));
    const size = measure(node, { portrait });
    if (size.tooLong) add("warning", `${who}: "${size.tooLong.slice(0, 24)}..." is one word that's wider than the box.`, [...where, "say"], node.uid);
    else if (!size.fits) add("warning", `${who} is too tall for the game's window: split it in two.`, [...where, "say"], node.uid);
    else if (size.count > COMFORTABLE_ROWS) add("info", `${who} fills ${size.count} rows, which is a lot to read at once.`, [...where, "say"], node.uid);
    const texts = [...node.say.map((t, i) => [t, [...where, "say", i], who, node.uid]), ...(node.then.choices ?? []).map((c, i) => [c.label, [...where, "then", "choices", i, "label"], `${who}, choice ${i + 1}`, node.uid])];
    found.push(...letters(path, texts));
    const warp = node.effects.findIndex((e) => e.kind === "Warp");
    if (warp >= 0 && warp < node.effects.length - 1) add("warning", `${who}: what comes after the warp never happens, because the talk ends there.`, [...where, "effects", warp + 1], node.uid);
  }
  if (!standing.has(id) && !unseen(catalog)) add("info", "Nobody in a level has this conversation yet. Place somebody with the Map Builder, or choose it for one of a level's people.", []);
  return found;
}

/**
 * Whether a quest can really be started and finished: `[{ok, text, where?, uid?, refs}]`, one line for each thing that must happen.
 * @returns {{ok: boolean, text: string, where?: any[], uid?: string, refs: import("./refs.js").Ref[], missing?: "start" | "finish" | "move"}[]}
 */
export function questChecks(book, id, catalog = {}) {
  const quest = get(book, "quest", id);
  if (!quest) return [];
  const checks = [];
  const refs = findRefs(book, "quest", id);
  const how = (kind) => refs.filter((r) => r.how === kind);
  const step = (id_) => quest.steps.findIndex((s) => s.id === id_);
  const starts = [...how("starts"), ...how("moves"), ...how("finishes")];
  checks.push(
    how("starts").length
      ? { ok: true, text: "It can be started", refs: how("starts") }
      : starts.length
        ? { ok: true, text: "It starts by jumping to a step", refs: starts }
        : { ok: false, missing: "start", text: "Nobody starts this quest yet: a conversation has to.", refs: [], where: [] },
  );
  const standing = new Set([...npcsOf(book)].map(({ npc }) => npc.dialogue));
  const heard = starts.filter((r) => standing.has(r.id));
  if (starts.length && !heard.length && !unseen(catalog)) checks.push({ ok: false, text: `Nobody in a level has the conversation that starts it (${[...new Set(starts.map((r) => r.id))].join(", ")}).`, refs: starts, where: [] });

  quest.steps.forEach((s, i) => {
    const where = ["steps", i, "goal"];
    const last = i === quest.steps.length - 1;
    const line = (ok, text, more = {}) => checks.push({ ok, text, where, uid: s.uid, refs: [], ...more });
    const name = `Step ${i + 1}`;
    if (s.goal.kind === "Talk") {
      const on = refs.filter((r) => r.how === "finishes" || (r.how === "moves" && step(r.step) > i));
      if (on.length && heard.length && !on.some((r) => standing.has(r.id))) line(false, `${name}: nobody in a level has the conversation that moves it on (${[...new Set(on.map((r) => r.id))].join(", ")}).`, { refs: on });
      else if (on.length) line(true, `${name} is moved on by talking`, { refs: on });
      else line(false, last ? `${name} is a talk, but no conversation finishes the quest.` : `${name} is a talk, but no conversation moves the quest on from it.`, { missing: last ? "finish" : "move" });
    } else if (s.goal.kind === "Kill") {
      const where_ = all(book, "level").filter((l) => l.model.spawners.some((p) => p.mob === s.goal.mob && p.count > 0));
      const mob = catalog.mobs?.find((m) => m.id === s.goal.mob)?.name ?? s.goal.mob;
      if (!s.goal.mob) return line(false, `${name}: no monster is chosen yet.`);
      line(where_.length > 0, where_.length ? `${name}: ${mob} can be found in ${where_.map((l) => l.model.name).join(", ")}` : `${name}: no level has any ${mob}.`);
    } else if (s.goal.kind === "Collect") {
      const { item } = s.goal;
      if (!item) return line(false, `${name}: no item is chosen yet.`);
      const givers = findRefs(book, "item", item).filter((r) => r.how === "gives" && r.path !== `assets/story/${id}.quest.ron`);
      const drops = (catalog.mobs ?? []).filter((m) => m.drops?.includes(item));
      const thing = catalog.items?.find((e) => e.id === item)?.name ?? item;
      // Who gives it, by name if the conversation says who speaks.
      const who = (r) => get(book, "cast", get(book, "talk", r.id)?.speaker)?.name ?? `"${r.id}"`;
      const from = [...drops.map((m) => m.name), ...new Set(givers.map(who))];
      line(from.length > 0, from.length ? `${name}: ${thing} comes from ${from.join(", ")}` : `${name}: nothing drops or gives ${thing}.`, { refs: givers });
    } else if (s.goal.kind === "Reach") {
      line(Boolean(s.goal.level), s.goal.level ? `${name}: a place in ${catalog.levels?.find((l) => l.ref === s.goal.level)?.name ?? s.goal.level}` : `${name} has no level yet.`);
    }
  });
  return checks;
}

/** Every flag, with who sets, clears and asks for it: `[{id, sets, clears, asks}]`, each a list of references. */
export function flagsOf(book) {
  const ids = new Set();
  for (const { model } of all(book, "talk")) {
    for (const { effect } of effectsOf(model)) if (effect.flag) ids.add(effect.flag);
    for (const { condition } of conditionsOf(model)) if (condition.flag) ids.add(condition.flag);
  }
  return [...ids].sort().map((id) => {
    const refs = findRefs(book, "flag", id);
    return { id, sets: refs.filter((r) => r.how === "sets"), clears: refs.filter((r) => r.how === "clears"), asks: refs.filter((r) => r.how === "asks") };
  });
}

