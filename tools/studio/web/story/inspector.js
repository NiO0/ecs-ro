/** The side panel for what's chosen in the graph: a node, several, or the conversation itself. */

import { plainText, measure, COMFORTABLE_ROWS } from "/lib/storybook/fit.js";
import { LAYOUT_PATH, freeNodeId, nodeById, npcsOf, pathOf } from "/lib/storybook/book.js";
import { addAfter, addNode, choicesThen, setThen, waysTo } from "/lib/storybook/edits.js";
import { START_CARD } from "/lib/storybook/notes.js";
import { badId, findRefs, giveTalk, rename } from "/lib/storybook/refs.js";
import { many, wordsOf } from "/lib/storybook/words.js";
import { button, empty, fields, fileId, fill, h, icon, pick, section, toast } from "/shared/ui.js";
import { app, refLink } from "./app.js";
import { spriteFace, speakerOf } from "./faces.js";
import { conditionsField, effectsField, nodeField, speakerField } from "./forms.js";
import { fittedBox, gameBox } from "./gamebox.js";
import { linesEditor } from "./lines.js";
import { story } from "./state.js";

/** A text box that grows with its text, for the words of a choice. */
function growingText({ value, placeholder, label, onchange, onenter }) {
  const box = h("textarea.textarea.line", { value, rows: 1, placeholder, "aria-label": label });
  box.addEventListener("input", () => {
    if (box.value.includes("\n")) box.value = box.value.replace(/\s*\n\s*/g, " ");
    onchange(box.value, true);
  });
  box.addEventListener("change", () => onchange(box.value, false));
  box.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" || e.isComposing) return;
    e.preventDefault();
    onchange(box.value, false);
    onenter?.();
  });
  return box;
}

/**
 * One node's panel.
 * @param {string} talkId @param {string} uid
 * @returns {{el: HTMLElement, refresh: () => void, focus: (part?: {name: string, index: number}) => void}}
 */
export function nodePanel(talkId, uid) {
  const path = pathOf("talk", talkId);
  const talk = () => story.book[path];
  const node = () => talk()?.nodes.find((n) => n.uid === uid);
  const find = (t) => t.nodes.find((n) => n.uid === uid);
  const bind = (label, key, as) => story.bind(path, label, find, key, as);
  const change = (label, edit) => story.change("talk", talkId, label, (t) => edit(find(t), t));
  const make = (words) => () => story.change("talk", talkId, "make a node", (t) => addNode(t, { id: freeNodeId(t, words()) }, uid).id);

  const name = fields.text({
    label: "Name", mono: true, value: node().id, tip: "What other nodes call it",
    check: (v) => (fileId(v) === node()?.id ? null : badId(story.book, "node", fileId(v)) || (nodeById(talk(), fileId(v)) ? "Another node has this name." : null)),
    onchange: (v, live) => {
      const to = fileId(v);
      const from = node()?.id;
      if (live || !from || !to || to === from || nodeById(talk(), to)) return;
      story.edit(`rename ${from}`, (book) => rename(book, "node", from, to, { talk: talkId }), { only: [path, LAYOUT_PATH] });
    },
  });
  const speaker = speakerField({ label: "Who speaks", none: talk().speaker ? `${speakerOf(talkId, talk(), {}).name}, as usual` : "Whoever has this conversation", bind: bind("change who speaks", "speaker") });
  const lines = linesEditor({ bind: bind("change the words", "say") });
  const fit = h("p.fit-note");
  const box = fittedBox(() => {
    const n = node();
    const who = speakerOf(talkId, talk(), n);
    const choices = n.then.choices;
    return gameBox({ ...who, say: n.say, menu: Boolean(choices), answers: choices ? choices.map((c) => c.label || "...") : [n.then.kind === "Next" ? "Next" : "Close"] });
  });

  const effects = effectsField({ bind: bind("change what happens", "effects"), talk: talkId });
  const kind = fields.choice({
    label: "", options: [{ value: "Next", label: "Goes on", icon: "arrow-right" }, { value: "choices", label: "Choices", icon: "menu" }, { value: "End", label: "Ends", icon: "stop" }],
    value: null,
    onchange: (v) => change("change what follows", (n, t) => setThen(t, n, v)),
  });
  const follows = h("div.follows");
  let followsKind = null;
  const kindOf = (n) => (n.then.choices ? "choices" : n.then.kind);
  const drawFollows = () => {
    const n = node();
    const now = kindOf(n);
    kind.value = now;
    // Fields keep themselves up to date; only another kind needs other fields.
    const key = now === "Next" ? `Next ${n.then.to} ${Boolean(nodeById(talk(), n.then.to))}` : now;
    if (key === followsKind) return;
    followsKind = key;
    if (now === "Next") {
      fill(follows, nodeField({ label: "Goes on to", value: n.then.to, talk: talkId, make: make(() => `${node().id}_2`), onchange: (to) => change("change where it leads", (m) => (m.then = { kind: "Next", to })) }));
    } else if (now === "choices") {
      const choices = {
        get: () => node()?.then.choices?.map((c) => ({ label: c.label, to: c.to, when: c.when ?? [] })),
        set: (list, live) => {
          story.history.edit("change the choices", (book) => {
            const m = find(book[path]);
            m.then = choicesThen(list, m.then);
          }, { group: `choices ${uid}`, only: [path] });
          if (!live) story.history.seal();
        },
        onchange: (listener) => story.history.onchange(listener),
      };
      const list = fields.list({
        bind: choices, cards: true, add: "Add a choice", make: () => ({ label: "", to: "close", when: [] }), nothing: "Without choices, the player can only close the talk.",
        row: (value, set, i) => choiceRow(value, set, i, () => list.el.querySelector(":scope > .field-control > .list-field > .add").click()),
      });
      list.el.classList.add("choice-list");
      fill(follows, list);
    } else if (now === "?") fill(follows, h("div.unknown", null, icon("warning"), "The game doesn't know ", h("code", null, n.then.raw)));
    else fill(follows, h("p.faint", null, "The player closes the talk."));
  };
  const choiceRow = (value, set, i, more) => {
    const tell = (next, live) => set((value = { ...value, ...next }), live);
    return h(
      "div.choice-row",
      null,
      growingText({ value: value.label, placeholder: "What the player answers", label: `Choice ${i + 1}`, onchange: (label, live) => tell({ label }, live), onenter: more }),
      nodeField({ label: "", value: value.to, talk: talkId, end: true, make: make(() => value.label), onchange: (to) => tell({ to }, false) }),
      conditionsField({ value: value.when, add: value.when.length ? "And..." : "Only if...", onchange: (when, live) => tell({ when }, live) }),
      value.to === "close" && button({ label: "Write the reply", icon: "speech", kind: "quiet reply", title: "Makes a node for what's said next", onclick: () => reply(i) }),
    );
  };

  /** A node for what's said after a choice, and the caret in it. */
  const reply = (i) => {
    const made = change("write a reply", (n, t) => addAfter(t, uid, { kind: "choice", index: i }));
    app.editNode(made.id);
  };

  const note = fields.text({ multiline: true, rows: 2, placeholder: "A note for the writers, kept as a comment in the file", bind: bind("change the note", "note") });
  const problems = h("div");
  const from = h("div");
  const links = h("div.row.wrap.from-links");
  const el = h(
    "div.inspector",
    null,
    problems,
    section("Node", [name, speaker, links], { key: "story.node" }),
    section("What's said", [lines.el, fit, h("div.box-stage.small", null, box)], { key: "story.say" }),
    section("What happens", effects, { key: "story.effects" }),
    section("What follows", [kind, follows], { key: "story.follows" }),
    section("Note", note, { key: "story.note", folded: !node().note }),
    from,
  );

  const refresh = () => {
    const n = node();
    if (!n) return;
    if (document.activeElement !== name.el.querySelector("input")) name.value = n.id;
    box.refresh();
    const size = measure(n, { portrait: Boolean(speakerOf(talkId, talk(), n).portrait) });
    fit.className = `fit-note ${!size.fits || size.tooLong ? "bad" : size.count > COMFORTABLE_ROWS ? "warn" : ""}`;
    fit.textContent = size.tooLong
      ? `"${size.tooLong.slice(0, 20)}..." is wider than the box.`
      : !size.fits
        ? `${size.count} rows: too tall for the game's window. Split it in two nodes.`
        : `${size.count} ${size.count === 1 ? "row" : "rows"} in the game${size.count > COMFORTABLE_ROWS ? ", which is a lot to read at once" : ""}.`;
    drawFollows();
    const mine = story.problems.filter((p) => p.path === path && p.uid === uid);
    fill(problems, mine.length > 0 && h("div.node-problems", null, mine.map((p) => h("div.problem", { class: p.severity }, icon(p.severity), h("span.text", null, p.message), p.fix === "letters" && button({ label: "Write it plainly", onclick: () => change("write it plainly", plain) })))));
    const to = waysTo(talk(), n.id);
    const uids = [...new Set(to.map(({ node: other }) => other?.uid ?? START_CARD))];
    fill(links, h("span.faint", null, uids.length ? "Reached from" : "Nothing leads here"), uids.map((u) => h("button.tag.tag-button", { type: "button", onclick: () => app.showNode(u === START_CARD ? START_CARD : talk().nodes.find((x) => x.uid === u).id) }, u === START_CARD ? "the start" : talk().nodes.find((x) => x.uid === u).id)));
  };
  return {
    el,
    refresh,
    focus(part) {
      if (part?.name === "choice") follows.querySelectorAll(".choice-row > textarea")[part.index]?.focus();
      else if (part?.name === "effect") effects.el.querySelectorAll(".list-row.card")[part.index]?.querySelector("button, input, select")?.focus();
      else lines.focus(part?.index ?? 0, true);
    },
  };
}
/** Everything a node says, with only letters that the game's font has. */
const plain = (n) => {
  n.say = n.say.map(plainText);
  for (const c of n.then.choices ?? []) c.label = plainText(c.label);
};

/** The conversation's own panel: who speaks, who has it, and where it begins. */
export function talkPanel(talkId) {
  const path = pathOf("talk", talkId);
  const talk = () => story.book[path];
  const change = (label, edit) => story.change("talk", talkId, label, edit);
  const speaker = speakerField({ label: "Who speaks", none: "Whoever has it", tip: "Their name, title and portrait show in the box", bind: story.bind(path, "change who speaks", (t) => t, "speaker") });
  const make = (words) => () => story.change("talk", talkId, "make a node", (t) => addNode(t, { id: freeNodeId(t, words) }).id);

  const starts = fields.list({
    bind: story.bind(path, "change where it begins", (t) => t, "starts"),
    cards: true, add: "Begin elsewhere when...", make: () => ({ when: [], node: talk().start }),
    row: (value, set, i) => {
      const tell = (next, live) => set((value = { ...value, ...next }), live);
      return h(
        "div.start-row",
        null,
        h("div.card-head", null, h("b", null, i ? "Else, when" : "When")),
        conditionsField({ value: value.when, add: value.when.length ? "And..." : "Add a condition", nothing: "Always, so nothing under it is ever reached.", onchange: (when, live) => tell({ when }, live) }),
        nodeField({ label: "Begin at", value: value.node, talk: talkId, make: make("begin"), onchange: (node) => tell({ node }, false) }),
      );
    },
  });
  const usual = h("div");
  const who = h("div");
  const other = h("div");
  const facts = h("div.row.wrap.facts");
  const el = h(
    "div.inspector",
    null,
    section("Conversation", [facts, speaker], { key: "story.talk" }),
    section("Where it begins", [h("p.faint.lead", null, "The first of these that's true wins, from top to bottom."), starts, usual], { key: "story.starts" }),
    section("Who has it", who, { key: "story.who" }),
    section("What it's part of", other, { key: "story.part" }),
  );

  const give = async () => {
    const people = [...npcsOf(story.book)].map(({ npc, level, name, path: file }) => ({ id: `${file}|${npc.uid}`, name: npc.name, detail: `${name}, now says "${npc.dialogue}"`, group: name, thumb: spriteFace(npc, 64) }));
    const chosen = await pick({ title: "Who says this?", items: people, card: 150 });
    if (!chosen) return;
    const [file, npcUid] = chosen.split("|");
    let changed;
    story.edit("give somebody this conversation", (book) => (changed = giveTalk(book, file, npcUid, talkId)));
    toast(changed.length > 1 ? "Saving will change this one word in the level's file, and in its map." : "Saving will change this one word in the level's file.", { kind: "info" });
  };
  let shownStart = null;
  const refresh = () => {
    const t = talk();
    if (!t) return;
    const { said, answers } = wordsOf(t);
    fill(facts, h("button.tag.tag-button", { type: "button", tip: "Rename the file, and every reference to it", onclick: () => app.rename("talk", talkId) }, icon("edit"), talkId), h("span.tag", null, many(t.nodes.length, "node")), h("span.tag", { tip: "What's said, and the player's answers" }, `${many(said, "word")} said, ${answers} answered`));
    const key = `${t.start} ${Boolean(nodeById(t, t.start))}`;
    if (key !== shownStart) {
      shownStart = key;
      fill(usual, nodeField({ label: t.starts.length ? "Otherwise at" : "Begins at", value: t.start, talk: talkId, make: make("hello"), onchange: (id) => change("change where it begins", (m) => (m.start = id)) }));
    }
    const refs = findRefs(story.book, "talk", talkId);
    const people = refs.filter((r) => r.kind === "level" || r.kind === "cast");
    fill(who, people.map((r) => refLink(r)), !people.length && h("p.dim", null, "Nobody yet."), h("div", { style: { marginTop: "8px" } }, button({ label: "Give it to somebody in a level...", icon: "person", onclick: give })));
    const quests = [...new Set(t.nodes.flatMap((n) => n.effects).concat(t.starts.flatMap((s) => s.when), t.nodes.flatMap((n) => (n.then.choices ?? []).flatMap((c) => c.when ?? []))).map((e) => e.quest ?? e.condition?.quest).filter((q) => q && story.get("quest", q)))];
    const notes = refs.filter((r) => r.kind === "notes");
    fill(other, quests.map((id) => refLink({ kind: "quest", id, what: "is asked for or moved on here" })), notes.map((r) => refLink(r)), !quests.length && !notes.length && h("p.dim", null, "No quest, and nothing on the story board."));
  };
  return { el, refresh, focus() {} };
}

/** For several nodes at once. */
export const manyPanel = (count, actions) => ({
  el: empty({ icon: "layers", title: `${count} nodes`, text: "Drag them together, copy them to another conversation, or delete them.", action: h("div.row", null, actions) }),
  refresh() {},
  focus() {},
});
