/**
 * The script as text to read: Markdown (or the same without its marks) of a character's lines, a quest, a conversation, or everything.
 *
 *     exportText(book, catalog, { what: "talk", id: "healer" });
 */

import { CLOSE } from "../dialogue.js";
import { STORY_PATH, all, get, nodeById } from "./book.js";
import { STATUSES } from "./notes.js";
import { findRefs } from "./refs.js";
import { countWords, namesOf, sayEffect, sayGoal, sayWhen, wordsOf } from "./words.js";

/** The nodes in the order they're read: each with what leads to it right after it. */
export function readingOrder(talk) {
  const order = [];
  const seen = new Set();
  const visit = (id) => {
    const node = nodeById(talk, id);
    if (!node || seen.has(node)) return;
    seen.add(node);
    order.push(node);
    if (node.then.kind === "Next") visit(node.then.to);
    for (const c of node.then.choices ?? []) visit(c.to);
  };
  visit(talk.start);
  for (const s of talk.starts) visit(s.node);
  for (const n of talk.nodes) visit(n.id);
  return order;
}

const speakerName = (names, who) => (who ? names.cast(who) : "Whoever has this conversation");
const ucfirst = (s) => s[0].toUpperCase() + s.slice(1);

function talkText(book, names, id, level = 2) {
  const talk = get(book, "talk", id);
  const mark = "#".repeat(level);
  const out = [`${mark} ${ucfirst(id.replaceAll("_", " "))}`, ""];
  const { total } = wordsOf(talk);
  out.push(`*${speakerName(names, talk.speaker)}, ${total} words*`, "");
  for (const s of talk.starts) out.push(`- When ${sayWhen(s.when, names) || "always"}: begins at **${s.node}**`);
  if (talk.starts.length) out.push(`- Otherwise: begins at **${talk.start}**`, "");
  const order = readingOrder(talk);
  order.forEach((n, i) => {
    out.push(`${mark}# ${n.id}`, "");
    out.push(`**${speakerName(names, n.speaker ?? talk.speaker)}:** ${n.say.map((l) => l.replaceAll("\n", " ")).join("  \n")}`, "");
    if (n.effects.length) out.push(`*(${n.effects.map((e) => sayEffect(e, names)).join("; ")})*`, "");
    const to = (id_) => (id_ === CLOSE && !nodeById(talk, CLOSE) ? "the talk ends" : `**${id_ || "?"}**`);
    if (n.then.kind === "Next" && order[i + 1]?.id !== n.then.to) out.push(`Goes on at ${to(n.then.to)}`, "");
    if (n.then.kind === "End") out.push("*The talk ends.*", "");
    for (const c of n.then.choices ?? []) out.push(`- "${c.label}"${c.when?.length ? ` *(if ${sayWhen(c.when, names)})*` : ""}: ${to(c.to)}`);
    if (n.then.choices) out.push("");
  });
  return out;
}

function questText(book, names, id, level = 2) {
  const quest = get(book, "quest", id);
  const mark = "#".repeat(level);
  const out = [`${mark} Quest: ${quest.name}`, "", quest.summary, ""];
  if (quest.giver) out.push(`Given by ${names.cast(quest.giver)}.`, "");
  quest.steps.forEach((s, i) => out.push(`${i + 1}. ${s.text} *(${sayGoal(s.goal, names)})*`));
  if (quest.rewards.length) out.push("", `Reward: ${quest.rewards.map((r) => sayEffect(r, names)).join(", ")}.`);
  out.push("");
  return out;
}

function castText(book, names, id) {
  const cast = get(book, "cast", id);
  const out = [`# ${cast.name}${cast.title ? `, ${cast.title}` : ""}`, ""];
  if (cast.notes) out.push(...cast.notes.split("\n").map((l) => `> ${l}`), "");
  let lines = 0;
  let words = 0;
  const body = [];
  for (const t of all(book, "talk")) {
    // A conversation without a speaker is said by whoever has it.
    const main = t.model.speaker ? t.model.speaker === id : cast.dialogue === t.id;
    const said = readingOrder(t.model).filter((n) => (n.speaker ? n.speaker === id : main));
    if (!said.length) continue;
    body.push(`## ${ucfirst(t.id.replaceAll("_", " "))}`, "");
    for (const n of said) {
      lines += n.say.length;
      words += countWords(n.say);
      body.push(`${n.say.map((l) => l.replaceAll("\n", " ")).join("  \n")}  `, `*(${n.id})*`, "");
    }
  }
  if (!body.length) body.push("*Doesn't say anything yet.*", "");
  return [...out, `*${lines} lines, ${words} words*`, "", ...body];
}

function boardText(book, names) {
  const notes = book[STORY_PATH];
  if (!notes) return [];
  const out = [];
  const link = (l) => ({ cast: names.cast, quest: names.quest, talk: (id) => `the conversation ${id}`, level: (id) => get(book, "level", id)?.name ?? id })[l.kind](l.id);
  for (const [i, c] of notes.chapters.entries()) {
    out.push(`## Chapter ${i + 1}: ${c.title}`, "", ...(c.synopsis ? [c.synopsis, ""] : []));
    for (const b of c.beats) out.push(`- **${b.title}** (${STATUSES.find((s) => s.id === b.status).name.toLowerCase()})${b.text ? `: ${b.text.replaceAll("\n", " ")}` : ""}${b.links.length ? ` [${b.links.map(link).join(", ")}]` : ""}`);
    out.push("");
  }
  if (notes.lore.length) {
    out.push("## Lore", "");
    for (const l of notes.lore) out.push(`### ${l.title}`, "", ...(l.tags.length ? [`*${l.tags.join(", ")}*`, ""] : []), l.text, "");
  }
  return out;
}

/** Markdown without its marks. */
export const plainOf = (markdown) =>
  markdown
    .replace(/^#+ (.*)$/gm, (_, title) => `${title}\n${"-".repeat(title.length)}`)
    .replace(/\*\*(.+?)\*\*/g, "$1")
    .replace(/(^|[\s(-])\*(.+?)\*(?=\s|$|:)/gm, "$1$2")
    .replace(/ {2}$/gm, "")
    .replace(/^> /gm, "");

/**
 * @param {Record<string, object>} book @param {object} catalog
 * @param {{what: "all" | "cast" | "talk" | "quest" | "board", id?: string, plain?: boolean}} options
 * @returns {string}
 */
export function exportText(book, catalog, { what, id, plain = false }) {
  const names = namesOf(catalog);
  let out;
  if (what === "talk") out = talkText(book, names, id, 1);
  else if (what === "cast") out = castText(book, names, id);
  else if (what === "quest") {
    out = questText(book, names, id, 1);
    // With the conversations it goes through.
    for (const talk of new Set(findRefs(book, "quest", id).filter((r) => r.kind === "talk").map((r) => r.id))) out.push(...talkText(book, names, talk, 2));
  } else if (what === "board") out = [`# ${book[STORY_PATH]?.title || "The story"}`, "", ...boardText(book, names)];
  else {
    const talks = all(book, "talk");
    out = [`# ${book[STORY_PATH]?.title || "The script"}`, "", `*${talks.length} conversations, ${talks.reduce((sum, t) => sum + wordsOf(t.model).total, 0)} words*`, "", ...boardText(book, names)];
    const cast = all(book, "cast");
    if (cast.length) out.push("## Cast", "", ...cast.map(({ model: c }) => `- **${c.name}**${c.title ? `, ${c.title}` : ""}${c.notes ? `: ${c.notes.replaceAll("\n", " ")}` : ""}`), "");
    for (const q of all(book, "quest")) out.push(...questText(book, names, q.id));
    for (const t of talks) out.push(...talkText(book, names, t.id));
  }
  const text = `${out.join("\n").replace(/\n{3,}/g, "\n\n").trim()}\n`;
  return plain ? plainOf(text) : text;
}

