/**
 * The play test: the conversation in the game's box over the graph, and beside it what the game knows about the player. The same player
 * goes from one conversation to the next, as in the game.
 */

import { Play, newPlayer, settled } from "/lib/storybook/play.js";
import { nodeById } from "/lib/storybook/book.js";
import { sayWhen } from "/lib/storybook/words.js";
import { button, fields, fill, h, icon, keepFocus, pick, remember, section, shortcuts } from "/shared/ui.js";
import { speakerOf } from "./faces.js";
import { choicesOf } from "./forms.js";
import { fittedBox, gameBox } from "./gamebox.js";
import { story } from "./state.js";

const LOG_ICONS = { quest: "quest", loot: "bag", warn: "warning", mistake: "error", info: "info", quiet: "check", answer: "speech" };

/** @param {{graph: import("./graph.js").Graph, onopen: () => void, onclose: () => void}} o */
export function playTest({ graph, onopen, onclose }) {
  let id = null;
  let player = { ...newPlayer(), ...remember.get("story.player", {}) };
  /** The player as this run began. */
  let began = player;
  let at;
  let selected = 0;
  let running = false;
  const play = new Play({ talk: () => story.get("talk", id), world: () => story.world });
  const keep = (next) => {
    player = next;
    remember.set("story.player", player);
  };

  // ---- The box over the graph
  const box = fittedBox(() => {
    const { now } = play;
    const talk = story.get("talk", id);
    const node = nodeById(talk, now?.node);
    if (!node) return h("div.gb.gb-over", null, "");
    const who = speakerOf(id, talk, node);
    return gameBox({ ...who, say: node.say, menu: Boolean(node.then.choices), answers: now.answers.map((a) => a.label), selected, onchoose: choose, onhover: (i) => i !== selected && ((selected = i), box.refresh()) });
  });
  const stage = h("div.play-box");
  const back = button({ icon: "step-back", label: "Back", title: "One step back", keys: "Backspace", onclick: () => stepBack() });
  const overlay = h(
    "div.play-overlay",
    { hidden: true },
    h("div.play-bar", null, h("span.play-title.cut.grow", null), back, button({ icon: "refresh", label: "From the start", title: "Begin again, with the player as they were", onclick: () => run({ fresh: true }) }), button({ icon: "close", kind: "quiet", title: "Stop the test", keys: "Esc", onclick: () => stop() })),
    stage,
  );
  const title = overlay.querySelector(".play-title");

  // ---- The panel
  const log = h("div.play-log", { role: "log" });
  const state = h("div");
  const mainButton = button({ label: "Talk", icon: "speech", kind: "primary", onclick: () => run() });
  const el = h(
    "div.play-panel",
    null,
    h("div.play-actions", null, mainButton, button({ label: "New player", icon: "person", title: "Forget what this player did", onclick: () => reset() })),
    section("What happened", log, { key: "story.log" }),
    state,
  );

  const visited = () => new Set(play.moments.map((m) => nodeById(story.get("talk", id), m.node)?.uid).filter(Boolean));
  const show = () => {
    const { now } = play;
    overlay.hidden = !running;
    mainButton.querySelector("span").textContent = running ? "Talk again" : "Talk";
    if (running && now) {
      const talk = story.get("talk", id);
      selected = Math.min(selected, Math.max(0, now.answers.length - 1));
      const why = now.start === null ? "" : now.start < 0 ? "The usual start" : `Began here because ${sayWhen(talk.starts[now.start].when, story.names) || "it always does"}`;
      title.textContent = now.ended ? "" : why;
      back.disabled = !play.canGoBack;
      if (now.ended) {
        const words = { closed: "The talk is over.", warped: `The talk is over: the player is in ${story.names.level(now.warp?.level ?? now.player.place?.level)} now.`, missing: "The talk leads nowhere here, so it ends." }[now.ended];
        fill(stage, h("div.play-over", null, h("p", null, words), h("div.row", null, button({ label: "Talk again", icon: "speech", kind: "primary", title: "As the player is now", onclick: () => run() }), button({ label: "Stop", onclick: () => stop() }))));
      } else {
        if (!stage.contains(box.el)) fill(stage, box);
        box.refresh();
      }
      graph.cover = overlay.offsetHeight + 10;
      graph.play(nodeById(talk, now.node)?.uid ?? null, visited());
    } else {
      graph.cover = 0;
      graph.play(null);
    }
    drawLog();
  };
  const drawLog = () => {
    const lines = play.now?.log ?? [];
    fill(log, lines.length ? lines.map((l) => h("div.log-line", { class: l.kind }, icon(LOG_ICONS[l.kind] ?? "info"), h("span", null, l.text))) : h("p.faint", null, "Quests, items and flags show here as the game would tell them."));
    log.scrollTop = log.scrollHeight;
  };

  const run = ({ from, fresh = false } = {}) => {
    if (!story.get("talk", id)) return;
    at = fresh ? at : from;
    began = fresh ? began : player;
    keep(began);
    selected = 0;
    running = true;
    play.begin(player, { at });
    keep(play.now.player);
    onopen();
    show();
    drawState();
    graph.el.focus({ preventScroll: true });
  };
  const choose = (i) => {
    if (!running || play.now.ended) return;
    selected = 0;
    play.choose(i);
    keep(play.now.player);
    show();
    drawState();
  };
  const stepBack = () => {
    if (!play.canGoBack) return;
    play.back();
    keep(play.now.player);
    selected = 0;
    show();
    drawState();
  };
  const stop = () => {
    if (!running) return;
    running = false;
    show();
    onclose();
  };
  const reset = () => {
    keep(newPlayer());
    began = player;
    at = undefined;
    if (running) run();
    else play.moments = [];
    show();
    drawState();
  };

  /** The person changed something about the player. */
  const change = (edit) => {
    if (running && play.now) {
      play.change(edit);
      keep(play.now.player);
    } else keep(settled(story.world, edit, player));
    show();
    drawState();
  };

  let drawn = "";
  let drawing = false;
  /** An item that was put in the bag just now: its number is what one wants to change next. */
  let fresh = null;
  const addItem = async () => {
    const item = await pick({ title: "What's in the bag?", items: choicesOf("item").filter((i) => !player.items[i.id]) });
    if (!item) return;
    fresh = item;
    return { item, count: 1 };
  };
  const drawState = () => {
    // Taking away the field that's being typed in settles it, which comes back here.
    if (drawing) return void (drawn = "");
    if (!el.isConnected) return;
    const talk = id && story.get("talk", id);
    // Only when something about it changed, so a field that's being typed in stays.
    const key = JSON.stringify([id, player, story.catalog.flags.map((f) => f.id), story.catalog.quests, talk?.starts]);
    if (key === drawn) return;
    drawn = key;
    drawing = true;
    try {
      keepFocus(state, () => fillState(talk));
    } finally {
      drawing = false;
    }
    if (fresh) state.querySelector(`[data-item="${CSS.escape(fresh)}"] input`)?.focus();
    fresh = null;
    if (!drawn) drawState();
  };
  const fillState = (talk) => {
    const text = JSON.stringify(talk ?? {});
    const quests = story.all("quest").filter((q) => player.quests[q.id] || text.includes(`"${q.id}"`) || story.all("quest").length < 6);
    const flags = [...new Set([...story.catalog.flags.map((f) => f.id), ...player.flags])];
    fill(
      state,
      section(
        "Quests",
        quests.length
          ? quests.map(({ id: q, model }) => {
              const now = player.quests[q];
              const step = now && !now.done ? model.steps.find((s) => s.id === now.step) : null;
              return h(
                "div.state-quest",
                null,
                fields.select({
                  label: model.name || q,
                  value: !now ? "" : now.done ? "done" : `at ${now.step}`,
                  options: [{ value: "", label: "Not started" }, ...model.steps.map((s, i) => ({ value: `at ${s.id}`, label: `${i + 1}. ${s.text}` })), { value: "done", label: "Done" }],
                  onchange: (v) => change((p) => (v === "" ? delete p.quests[q] : (p.quests[q] = v === "done" ? { step: "", count: 0, done: true } : { step: v.slice(3), count: 0, done: false }))),
                }),
                step?.goal.kind === "Kill" && fields.number({ label: "Defeated", value: now.count, min: 0, max: step.goal.count, unit: `of ${step.goal.count}`, onchange: (n, live) => !live && change((p) => (p.quests[q].count = n)) }),
              );
            })
          : h("p.faint", null, "There is no quest yet."),
        { key: "story.play.quests" },
      ),
      section(
        "The story remembers",
        [
          flags.length ? h("div.flag-checks", null, flags.map((f) => fields.checkbox({ value: player.flags.includes(f), text: f, onchange: (on) => change((p) => (p.flags = on ? [...p.flags, f].sort() : p.flags.filter((x) => x !== f))) }))) : h("p.faint", null, "No flags yet. A node can set one."),
        ],
        { key: "story.play.flags" },
      ),
      section(
        "In the bag",
        fields.list({
          value: Object.entries(player.items).map(([item, count]) => ({ item, count })), add: "Item", nothing: "Nothing.",
          make: addItem,
          onchange: (list, live) => !live && change((p) => (p.items = Object.fromEntries(list.filter((i) => i.item && i.count > 0).map((i) => [i.item, i.count])))),
          row: (value, set) => h("div.row", { dataset: { item: value.item } }, fields.pick({ items: () => choicesOf("item"), value: value.item || null, onchange: (item) => set((value = { ...value, item })) }), h("div", { style: { flex: "0 0 62px" } }, fields.number({ value: value.count, min: 1, onchange: (count, live) => set((value = { ...value, count }), live) }))),
        }),
        { key: "story.play.items" },
      ),
      section(
        "The player",
        [
          fields.select({ label: "Class", value: player.job, options: story.catalog.jobs.map((j) => ({ value: j.id, label: j.name })), onchange: (job) => change((p) => (p.job = job)) }),
          fields.number({ label: "Base level", value: player.level, min: 1, max: 99, onchange: (n, live) => !live && change((p) => (p.level = n)) }),
          fields.number({ label: "Job level", value: player.jobLevel, min: 1, max: 50, onchange: (n, live) => !live && change((p) => (p.jobLevel = n)) }),
          fields.number({ label: "Basic Skill", value: player.basicSkill, min: 0, max: 9, tip: "A Novice needs job level 10 and Basic Skill 9 to change class", onchange: (n, live) => !live && change((p) => (p.basicSkill = n)) }),
          player.skills.length > 0 && fields.custom({ label: "Learned", control: h("span", null, player.skills.map((s) => story.names.skill(s)).join(", ")) }),
        ],
        { key: "story.play.player", folded: true },
      ),
    );
  };

  const active = () => running && !overlay.hidden && overlay.isConnected;
  const move = (by) => {
    if (play.now.ended) return;
    selected = (selected + by + play.now.answers.length) % play.now.answers.length;
    box.refresh();
  };
  shortcuts.add(
    { keys: "Down", label: "Next answer", group: "Play test", repeat: true, when: active, run: () => move(1) },
    { keys: "Up", label: "Answer before", group: "Play test", repeat: true, when: active, run: () => move(-1) },
    { keys: "Enter", label: "Give the answer", group: "Play test", when: active, run: () => (play.now.ended ? run() : choose(selected)) },
    { keys: "Backspace", label: "One step back", group: "Play test", when: active, run: stepBack },
    { keys: "Esc", label: "Stop the test", group: "Play test", when: active, run: stop },
  );

  return {
    el,
    overlay,
    get running() {
      return running;
    },
    get player() {
      return player;
    },
    /** @param {string} talkId */
    show(talkId) {
      if (id !== talkId) {
        stop();
        id = talkId;
        play.moments = [];
        drawLog();
      }
      drawState();
    },
    refresh() {
      if (running) {
        play.refresh();
        // The node may have been deleted.
        if (!play.now.ended && !nodeById(story.get("talk", id), play.now.node)) return stop();
        show();
      }
      drawState();
    },
    run,
    stop,
  };
}
