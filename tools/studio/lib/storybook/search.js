/**
 * Finding anything in the story: names, titles, what's said, answers, quests, steps, flags, chapters, beats and lore.
 *
 *     search(indexOf(book, catalog), "jelly");  // [{kind, icon, title, detail, text, group, go}]
 *
 * `go` says where the hit is: `{kind: "talk", id, uid?}`, `{kind: "notes", id}`, `{kind: "flag", id}`, ...
 */

import { STORY_PATH, all } from "./book.js";
import { flagsOf } from "./problems.js";

const plain = (s) => s.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[’‘]/g, "'");

/**
 * Everything that can be found. `weight` puts names before what's said.
 * @returns {{group: string, icon: string, title: string, detail: string, text: string, weight: number, go: object, found: string}[]}
 */
export function indexOf(book, catalog) {
  const list = [];
  const add = (group, icon, title, detail, text, weight, go) => list.push({ group, icon, title, detail, text, weight, go, found: plain(`${title}\n${detail}\n${text}`) });
  const cast = new Map(all(book, "cast").map((c) => [c.id, c.model.name]));
  for (const { id, model } of all(book, "cast")) {
    add("Cast", "person", model.name, [model.title, id].filter(Boolean).join(" · "), "", 3, { kind: "cast", id });
    if (model.notes) add("Cast", "person", model.name, "Notes", model.notes, 1, { kind: "cast", id });
  }
  for (const { id, model } of all(book, "talk")) {
    const who = cast.get(model.speaker) ?? "";
    add("Conversations", "speech", id, who, "", 3, { kind: "talk", id });
    for (const n of model.nodes) {
      const go = { kind: "talk", id, uid: n.uid };
      const speaker = n.speaker === "player" ? "The player" : (cast.get(n.speaker) ?? n.speaker);
      add("What's said", "speech", n.id, [id, speaker].filter(Boolean).join(" · "), [...n.say, n.note].filter(Boolean).join("\n"), 1.5, go);
      (n.then.choices ?? []).forEach((c, i) => c.label && add("Answers", "chevron-right", c.label, `${id} · ${n.id}`, "", 1.4, { ...go, choice: i }));
    }
  }
  for (const { id, model } of all(book, "quest")) {
    add("Quests", "quest", model.name, id, model.summary, 3, { kind: "quest", id });
    model.steps.forEach((s, i) => add("Quests", "quest", s.text, `${model.name} · step ${i + 1}, ${s.id}`, "", 1.4, { kind: "quest", id, uid: s.uid }));
  }
  const notes = book[STORY_PATH];
  for (const c of notes?.chapters ?? []) {
    add("Story board", "book", c.title || "A chapter without a title", "Chapter", c.synopsis, 2, { kind: "notes", id: c.id });
    for (const b of c.beats) add("Story board", "book", b.title || "A beat without a title", c.title, b.text, 1.5, { kind: "notes", id: b.id });
  }
  for (const l of notes?.lore ?? []) add("Story board", "star", l.title || "Lore without a title", ["Lore", ...l.tags].join(" · "), l.text, 1.8, { kind: "notes", id: l.id });
  for (const f of flagsOf(book)) add("Flags", "check", f.id, `set ${f.sets.length}x, asked ${f.asks.length}x`, "", 1.3, { kind: "flag", id: f.id });
  for (const l of all(book, "level")) add("Levels", "map", l.model.name, l.id, l.model.npcs.map((n) => n.name).join(", "), 1.2, { kind: "level", id: l.id });
  return list;
}

/** The hits for some words, best first. All words have to be there, in any order. */
export function search(index, query, limit = 60) {
  const words = plain(query).split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const whole = plain(query.trim());
  const hits = [];
  for (const entry of index) {
    if (!words.every((w) => entry.found.includes(w))) continue;
    const title = plain(entry.title);
    let score = entry.weight;
    if (title === whole) score += 8;
    else if (title.startsWith(whole)) score += 5;
    else if (title.includes(whole)) score += 3;
    else if (entry.found.includes(whole)) score += 1.5;
    hits.push({ ...entry, score });
  }
  return hits.sort((a, b) => b.score - a.score).slice(0, limit);
}

/** The line of a text with the words in it, cut to what's around them: `[before, hit, after]`; null if none is there. */
export function excerpt(text, query, around = 46) {
  const words = plain(query).split(/\s+/).filter(Boolean);
  for (const line of text.split("\n")) {
    const low = plain(line);
    // Only if taking off the accents moved nothing.
    if (low.length !== line.length) continue;
    const word = [plain(query.trim()), ...words].find((w) => w && low.includes(w));
    if (!word) continue;
    const at = low.indexOf(word);
    const from = Math.max(0, at - around);
    const to = Math.min(line.length, at + word.length + around);
    return [(from ? "..." : "") + line.slice(from, at), line.slice(at, at + word.length), line.slice(at + word.length, to) + (to < line.length ? "..." : "")];
  }
  return null;
}
