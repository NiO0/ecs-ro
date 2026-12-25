/** Quests: a gallery, and a page for each with its steps, its rewards, and whether it can be started and finished. */

import { newOf, GOALS } from "/lib/dialogue.js";
import { newStep } from "/lib/story.js";
import { npcsOf, pathOf } from "/lib/storybook/book.js";
import { addQuestTalk, addStepTalk } from "/lib/storybook/edits.js";
import { questChecks } from "/lib/storybook/problems.js";
import { findRefs } from "/lib/storybook/refs.js";
import { GOAL_ICONS, sayEffect } from "/lib/storybook/words.js";
import { button, dialog, empty, fields, fill, h, icon, itemList, menu, section, split, toast, toolbar } from "/shared/ui.js";
import { app, refLink } from "./app.js";
import { brokenItems, describeBroken, repair } from "./broken.js";
import { exportDialog } from "./exporting.js";
import { face } from "./faces.js";
import { choicesOf, goalForm, rewardsField, speakerField } from "./forms.js";
import { story } from "./state.js";

const checksOf = (id) => questChecks(story.book, id, story.catalog);

export function questPage() {
  const gallery = h("div.gallery-page.scroll");
  const actions = (id) => [
    { label: "Open", icon: "quest", run: () => app.go("quest", { id }) },
    { label: "Duplicate", icon: "copy", run: () => app.duplicate("quest", id) },
    { label: "Rename the file...", icon: "edit", run: () => app.rename("quest", id) },
    { label: "Export to read...", icon: "export", run: () => exportDialog({ what: "quest", id }) },
    "-",
    { label: "Delete...", icon: "trash", danger: true, run: () => app.remove("quest", id) },
  ];
  const list = itemList({
    label: "Quests", search: "Search quests",
    describe: ({ id, model, broken }) => broken ? describeBroken({ id, broken }) : ({ id, name: model.name || id, thumb: model.giver && story.get("cast", model.giver) ? face(story.get("cast", model.giver), 24) : { icon: "quest" }, extra: checksOf(id).some((c) => !c.ok) && h("span.mark.warning", { tip: "It can't be started or finished yet" }, icon("warning")) }),
    onselect: (id, { broken }) => (broken ? repair(broken.path).then(drawList) : app.go("quest", { id })),
    onmenu: (e, { id, broken }) => !broken && menu(e, actions(id)),
    ondelete: ({ id, broken }) => !broken && app.remove("quest", id),
  });
  const main = h("div.scroll.sheet-pane");
  const create = () => app.create("quest", { open: true });
  const panes = split({
    key: "story.quests",
    panes: [
      { id: "list", size: 232, min: 160, max: 420, content: h("div.panel", null, toolbar([button({ icon: "chevron-left", label: "All quests", kind: "quiet", onclick: () => app.go("quest") }), "-", button({ icon: "plus", title: "New quest", kind: "quiet", onclick: create })]), list) },
      { content: main },
    ],
  });
  const el = h("div.page");
  let shown = null;
  let sheet = null;
  const drawList = () => {
    list.items = [...story.all("quest"), ...brokenItems("quest")];
    list.selected = shown;
  };

  const card = ({ id, model }) => {
    const missing = checksOf(id).filter((c) => !c.ok);
    const giver = story.get("cast", model.giver);
    return h(
      "button.quest-card",
      { type: "button", onclick: () => app.go("quest", { id }), oncontextmenu: (e) => menu(e, actions(id)) },
      h("header", null, giver ? face(giver, 40) : h("span.face", { style: { "--size": "40px" } }, icon("quest")), h("div.grow", null, h("b", null, model.name || id), h("span.dim", null, giver ? `From ${giver.name}` : "Nobody gives it yet"))),
      h("p", null, model.summary || "No summary yet."),
      h("ol", null, model.steps.map((s) => h("li", null, icon(GOAL_ICONS[s.goal.kind] ?? "warning"), h("span.cut", null, s.text || "A step without words")))),
      h("footer", { class: missing.length ? "warn" : "good" }, icon(missing.length ? "warning" : "check"), missing.length ? (missing.length === 1 ? "One thing is missing" : `${missing.length} things are missing`) : "Can be started and finished"),
    );
  };
  const drawGallery = () => {
    const quests = story.all("quest");
    fill(
      gallery,
      h("header.page-head", null, h("div.grow", null, h("h1", null, "Quests"), h("p.dim", null, "What the player is asked to do, step by step, and what they get for it.")), button({ icon: "plus", label: "New quest", kind: "primary big", onclick: create })),
      quests.length
        ? h("div.quest-grid", null, quests.map(card))
        : empty({ icon: "quest", title: "No quests yet", text: "A quest has steps, such as defeating or bringing something, and a reward. Conversations start it, move it on and finish it: this page helps to add them.", action: button({ label: "New quest", icon: "plus", kind: "primary", onclick: create }) }),
    );
  };

  return {
    el,
    show({ id, uid }) {
      if (!id) {
        shown = null;
        fill(el, gallery);
        return drawGallery();
      }
      if (shown !== id) {
        shown = id;
        sheet = questSheet(id);
        fill(main, sheet.el);
        main.scrollTop = 0;
      }
      fill(el, panes);
      drawList();
      sheet.refresh();
      if (uid) sheet.reveal(uid);
    },
    refresh() {
      if (!shown) return drawGallery();
      drawList();
      sheet?.refresh();
    },
  };
}

/** One quest's page. */
function questSheet(id) {
  const path = pathOf("quest", id);
  const model = () => story.book[path];
  const bind = (label, key, as) => story.bind(path, label, (q) => q, key, as);

  const nameBox = fields.text({ bind: bind("rename the quest", "name"), placeholder: "The quest's name", tip: "Name", check: (v) => !v.trim() && "The player sees it by its name." });
  nameBox.el.classList.add("big-name");
  const facts = h("div.row.wrap.facts");
  const giverFace = h("div.portrait-drop.quest-giver");

  const steps = fields.list({
    bind: bind("change the steps", "steps"),
    cards: true, add: "Add a step", nothing: "A quest needs at least one step.", first: "textarea",
    make: () => {
      const taken = new Set(model().steps.map((s) => s.id));
      let n = model().steps.length + 1;
      while (taken.has(`step_${n}`)) n++;
      return newStep({ id: `step_${n}`, text: "", goal: newOf(GOALS, "Talk") });
    },
    row: (value, set, i) => {
      const tell = (next, live) => set((value = { ...value, ...next }), live);
      const sign = h("span.step-sign");
      const showSign = () => fill(sign, icon(GOAL_ICONS[value.goal.kind] ?? "warning"));
      showSign();
      return h(
        "div.quest-step",
        { dataset: { uid: value.uid } },
        h("div.card-head", null, sign, h("b.grow", null, `Step ${i + 1}`), h("button.tag.tag-button.mono", { type: "button", tip: "Rename it. Conversations refer to the step by this", onclick: () => app.rename("step", value.id, { quest: id }) }, icon("edit"), value.id)),
        fields.text({ label: "Tells the player", value: value.text, multiline: true, rows: 1, placeholder: "Bring the jellopy to the Blacksmith", onchange: (text, live) => tell({ text }, live) }),
        goalForm(value.goal, (goal, live) => (tell({ goal }, live), showSign())),
        h("div.step-refs"),
      );
    },
  });
  const checks = h("div.checks");
  const more = h("div", { style: { marginTop: "10px" } }, button({ label: "Add it to a conversation...", icon: "speech", onclick: () => addTalk() }));
  const where = h("div");

  const el = h(
    "div.sheet",
    null,
    h(
      "header.sheet-head",
      null,
      giverFace,
      h("div.grow", null, nameBox, facts),
      h("div.row", { style: { alignSelf: "flex-start" } }, button({ icon: "copy", title: "Duplicate", kind: "quiet", onclick: () => app.duplicate("quest", id) }), button({ icon: "export", title: "Export to read", kind: "quiet", onclick: () => exportDialog({ what: "quest", id }) }), button({ icon: "trash", title: "Delete", kind: "quiet danger", onclick: () => app.remove("quest", id) })),
    ),
    h(
      "div.sheet-columns.main-left",
      null,
      h(
        "div",
        null,
        section("The quest", [fields.text({ label: "Summary", multiline: true, rows: 2, placeholder: "What it's about, as the player reads it", bind: bind("change the summary", "summary") }), speakerField({ label: "Who gives it", none: "Nobody yet", items: () => choicesOf("cast"), bind: bind("change who gives it", "giver") })], { fixed: true }),
        section("Steps", [h("p.faint.lead", null, "One after another. Defeating, bringing and going somewhere are noticed by the game; a talk is moved on by a conversation."), steps], { fixed: true }),
        section("Rewards", rewardsField({ bind: bind("change the rewards", "rewards"), nothing: "Nothing yet." }), { fixed: true }),
        section("Writers' notes", fields.text({ multiline: true, rows: 3, placeholder: "A note for the writers, kept as a comment in the file", bind: bind("change the note", "note") }), { fixed: true }),
      ),
      h("div", null, section("Does it work?", [checks, more], { fixed: true }), section("In the conversations", where, { fixed: true })),
    ),
  );

  /** Whose conversation comes to mind first: the giver's. */
  const likelyTalk = () => {
    const giver = model().giver;
    return story.get("cast", giver)?.dialogue ?? [...npcsOf(story.book)].find(({ npc }) => npc.name === story.get("cast", giver)?.name)?.npc.dialogue ?? null;
  };
  const addTalk = async () => {
    const refs = findRefs(story.book, "quest", id);
    let talk = refs.find((r) => r.how === "starts")?.id ?? likelyTalk();
    let offer = !refs.some((r) => r.how === "starts");
    let handIn = !refs.some((r) => r.how === "finishes");
    const last = model().steps.at(-1);
    const asks = last?.goal.kind === "Talk" || last?.goal.kind === "Collect";
    const talkBox = fields.pick({ label: "Conversation", value: talk, items: () => choicesOf("talk"), asList: true, thumbs: false, onchange: (v) => (talk = v), extra: { label: "New conversation...", value: "\0new" } });
    const ok = await dialog({
      title: `Add "${model().name}" to a conversation`,
      width: 520,
      content: [
        talkBox.el,
        h("div", { style: { height: "6px" } }),
        fields.checkbox({ value: offer, text: "Offer it: a new answer asks for the quest, and accepting starts it", onchange: (v) => (offer = v) }).el,
        fields.checkbox({ value: handIn, text: `Hand it in: ${asks ? "when only the last step is left, the talk opens by asking for it, and finishes it" : "the talk opens differently when it's done"}`, onchange: (v) => (handIn = v) }).el,
        h("p.faint", null, "The words are only a beginning: change them in the conversation."),
      ],
      buttons: [{ label: "Cancel" }, { label: "Add", kind: "primary", value: true, check: () => (!talk ? (talkBox.error("Choose one."), false) : offer || handIn) }],
    });
    if (!ok) return;
    if (talk === "\0new") talk = await app.create("talk", { name: model().name, speaker: model().giver });
    if (!talk) return;
    const made = story.edit(`add ${model().name} to ${talk}`, (book) => addQuestTalk(book[pathOf("talk", talk)], { id, model: book[path] }, { offer, handIn }), { only: [pathOf("talk", talk)] });
    app.go("talk", { id: talk, uid: made[0] });
    toast(`Added ${made.length} nodes. Write what's really said.`, { action: { label: "Back to the quest", run: () => app.go("quest", { id }) } });
  };
  const addStep = async (index) => {
    const step = model().steps[index];
    let talk = null;
    const talkBox = fields.pick({ label: "Conversation", value: null, items: () => choicesOf("talk"), asList: true, thumbs: false, onchange: (v) => (talk = v) });
    const ok = await dialog({
      title: `Who moves "${step.text || step.id}" on?`, width: 480, message: "The conversation gets a node that opens while the quest is at this step.", content: talkBox,
      buttons: [{ label: "Cancel" }, { label: "Add", kind: "primary", value: true, check: () => Boolean(talk) || (talkBox.error("Choose one."), false) }],
    });
    if (!ok) return;
    const [uid] = story.edit(`add a step to ${talk}`, (book) => addStepTalk(book[pathOf("talk", talk)], { id, model: book[path] }, index), { only: [pathOf("talk", talk)] });
    app.go("talk", { id: talk, uid });
  };

  const drawChecks = () => {
    const all = checksOf(id);
    const fix = (c) =>
      c.missing === "start" ? button({ label: "Add it to a conversation...", onclick: () => addTalk() })
      : c.missing === "finish" ? button({ label: "Add the hand-in...", onclick: () => addTalk() })
      : c.missing === "move" ? button({ label: "Add a node for it...", onclick: () => addStep(c.where[1]) })
      : null;
    more.hidden = all.some((c) => c.missing === "start");
    fill(checks, all.map((c) => h("div.check-line", { class: c.ok ? "good" : "warn" }, icon(c.ok ? "check" : "warning"), h("div.grow", null, h("span", null, c.text), !c.ok && fix(c)))));
  };
  const HOW = [["starts", "Starts it"], ["moves", "Moves it on"], ["finishes", "Finishes it"], ["asks", "Asks about it"]];
  const refresh = () => {
    const q = model();
    if (!q) return;
    const giver = story.get("cast", q.giver);
    fill(giverFace, giver ? face(giver, 112) : h("span.portrait-none", null, icon("quest")));
    fill(facts, h("button.tag.tag-button", { type: "button", tip: "Rename the file, and every reference to it", onclick: () => app.rename("quest", id) }, icon("edit"), id), h("span.tag", null, `${q.steps.length} ${q.steps.length === 1 ? "step" : "steps"}`), q.rewards.map((r) => h("span.tag", null, sayEffect(r, story.names))));
    const refs = findRefs(story.book, "quest", id);
    drawChecks();
    const groups = HOW.map(([how, title]) => [title, refs.filter((r) => r.how === how)]).filter(([, list]) => list.length);
    const notes = refs.filter((r) => r.kind === "notes");
    if (notes.length) groups.push(["Story board", notes]);
    fill(where, groups.length ? groups.map(([title, list]) => h("div.ref-group", null, h("h4", null, title), list.map((r) => refLink(r)))) : h("p.dim", null, "No conversation knows it yet."));
    for (const row of steps.el.querySelectorAll(".quest-step")) {
      const step = q.steps.find((s) => s.uid === row.dataset.uid);
      const at = step && findRefs(story.book, "step", step.id, { quest: id }).filter((r) => r.how === "moves");
      fill(row.querySelector(".step-refs"), at?.length > 0 && [h("span.faint", null, "Comes after"), at.map((r) => h("button.tag.tag-button", { type: "button", onclick: () => app.goTo(r) }, `${r.id}, ${r.what}`))]);
    }
  };
  return {
    el,
    refresh,
    reveal(uid) {
      const row = el.querySelector(`[data-uid="${CSS.escape(uid)}"]`);
      row?.scrollIntoView({ block: "center" });
      row?.querySelector("textarea")?.focus({ preventScroll: true });
    },
  };
}
