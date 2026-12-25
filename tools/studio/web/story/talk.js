/** Conversations: a list of them, the graph of the open one, and beside it its details, its script, the play test and its problems. */

import { LAYOUT_PATH, npcsOf, node as nodeOf, nodeById, pathOf } from "/lib/storybook/book.js";
import { addAfter, addNode, copyNodes, insertBetween, pasteNodes, pointTo, removeNodes, waysFrom } from "/lib/storybook/edits.js";
import { gameFlags } from "/lib/storybook/play.js";
import { button, empty, fill, h, icon, itemList, menu, problemList, remember, shortcuts, split, tabs, toast, toolGroup, toolbar } from "/shared/ui.js";
import { app } from "./app.js";
import { brokenItems, describeBroken, repair } from "./broken.js";
import { exportDialog } from "./exporting.js";
import { speakerFace } from "./faces.js";
import { NEW_NODE, pickNode } from "./forms.js";
import { Graph, START_CARD } from "./graph.js";
import { manyPanel, nodePanel, talkPanel } from "./inspector.js";
import { playTest } from "./playing.js";
import { scriptPane } from "./scriptpane.js";
import { story } from "./state.js";

const CLIPBOARD = "studio.story.nodes";
let current = null;

export function talkPage() {
  let id = null;
  /** Chosen cards, by uid. */
  let chosen = [];
  let panel = null;

  const talk = () => (id ? story.get("talk", id) : null);
  const change = (label, edit, options) => story.change("talk", id, label, edit, options);

  // ---- The graph ------------------------------------------------------------------------------------------

  const select = (uids, part, { reveal = false } = {}) => {
    chosen = uids;
    graph.select(uids);
    if (reveal && uids.length) graph.reveal(uids[0]);
    showDetails();
    if (uids.length === 1) script.select(uids[0]);
    if (part && side.selected === "details") panel?.focus && panelScroll(part);
    keepAddress();
  };
  /** Brings a part of a node into view in the panel, without taking the keyboard from the graph. */
  const panelScroll = (part) => {
    const rows = { choice: ".choice-list > .field-control > .list-field > .list-row", effect: ".effect", say: ".lines-editor > .list-row" }[part.name];
    const row = rows && panel.el.querySelectorAll(rows)[part.index];
    row?.scrollIntoView({ block: "nearest" });
    row?.classList.add("flash");
    setTimeout(() => row?.classList.remove("flash"), 700);
  };
  const edit = (uid, part) => {
    if (uid === START_CARD) return select([START_CARD]), side.select("details");
    if (chosen.length !== 1 || chosen[0] !== uid) select([uid]);
    openSide();
    side.select("details");
    // At once: the next key belongs to the text already.
    panel?.focus(part);
  };
  const create = (point, more) => {
    const node = change("make a node", (t) => addNode(t, { id: "node" }, chosen.length === 1 ? chosen[0] : null));
    if (point && places()) setPlaces({ ...graph.allPlaces(), [node.id]: point.map(Math.round) });
    more?.(node);
    select([node.uid], undefined, { reveal: true });
    edit(node.uid);
    return node;
  };
  const link = (uid, way, to, point) => {
    if (to) return change("connect", (t) => pointTo(t, uid, way, nodeOf(t, to).id));
    let node;
    story.history.join("make a node", () => {
      node = change("make a node", (t) => addAfter(t, uid, way));
      if (places()) setPlaces({ ...graph.allPlaces(), [node.id]: [Math.round(point[0]), Math.round(point[1] - 18)] });
    });
    select([node.uid], undefined, { reveal: true });
    edit(node.uid);
  };

  const graph = new Graph({
    select: (uids, part) => select(uids, part),
    open: edit,
    create: (point) => create(point),
    link,
    move: (all) => {
      const first = !places();
      setPlaces(all, "move nodes");
      if (story.broken.has(LAYOUT_PATH)) toast("Where you put the nodes can't be saved: layout.json can't be read.", { kind: "warning" });
      else if (first) toast("The nodes stay where you put them now. Tidy (T) lays them out by itself again.", { kind: "info", time: 6000 });
    },
    zoom: (z) => (zoomLabel.textContent = `${Math.round(z * 100)}%`),
    menu: (e, what) => menu(e, menuFor(what)),
  });

  const places = () => story.book[LAYOUT_PATH]?.talks[id] ?? null;
  const setPlaces = (all, label = "place nodes") =>
    story.edit(label, (book) => {
      const { talks } = story.layoutOf(book);
      if (all) talks[id] = all;
      else delete talks[id];
    }, { only: [LAYOUT_PATH] });
  const tidy = () => {
    if (places()) setPlaces(null, "tidy up");
    else toast("The nodes are laid out by themselves already. Drag one to place them yourself.", { kind: "info" });
    graph.fit();
  };

  // ---- What can be done with nodes ----------------------------------------------------------------------------

  const nodes = () => chosen.filter((u) => u !== START_CARD);
  const remove = () => {
    const uids = nodes();
    if (!uids.length) return;
    if (uids.length >= talk().nodes.length) return void toast("A conversation needs at least one node. Delete the conversation from the list instead.", { kind: "warning" });
    const what = uids.length === 1 ? nodeOf(talk(), uids[0]).id : `${uids.length} nodes`;
    story.edit(`delete ${what}`, (book) => {
      const t = book[pathOf("talk", id)];
      const gone = t.nodes.filter((n) => uids.includes(n.uid)).map((n) => n.id);
      removeNodes(t, uids);
      for (const name of gone) delete book[LAYOUT_PATH]?.talks[id]?.[name];
    });
    select([]);
  };
  const copy = () => {
    if (!nodes().length) return false;
    const copied = copyNodes(talk(), nodes());
    localStorage.setItem(CLIPBOARD, JSON.stringify(copied));
    toast(`Copied ${copied.length === 1 ? copied[0].id : `${copied.length} nodes`}.`, { time: 1800 });
  };
  const paste = (point) => {
    const copied = JSON.parse(localStorage.getItem(CLIPBOARD) ?? "[]");
    if (!copied.length) return void toast("Nothing was copied yet.", { kind: "info" });
    addCopies(copied, "paste", point);
  };
  const addCopies = (copied, label, point) => {
    const here = new Map(talk().nodes.map((n) => [n.uid, n.id]));
    let made = [];
    story.history.join(label, () => {
      made = change(label, (t) => pasteNodes(t, copied));
      if (!places()) return;
      const all = graph.allPlaces();
      const from = made.map((m) => all[here.get(m.from)]).filter(Boolean);
      const corner = from.length ? [Math.min(...from.map((p) => p[0])), Math.min(...from.map((p) => p[1]))] : [0, 0];
      made.forEach((m, i) => {
        const at = all[here.get(m.from)] ?? [corner[0], corner[1] + i * 140];
        const by = point ? [point[0] - corner[0], point[1] - corner[1]] : [40, 40];
        all[nodeOf(talk(), m.uid).id] = [Math.round(at[0] + by[0]), Math.round(at[1] + by[1])];
      });
      setPlaces(all);
    });
    select(made.map((m) => m.uid), undefined, { reveal: true });
  };
  const duplicate = () => nodes().length && addCopies(copyNodes(talk(), nodes()), "duplicate");

  const menuFor = ({ uid, way, edge, point }) => {
    const t = talk();
    if (!uid) {
      return [
        { label: "New node here", icon: "plus", keys: "N", run: () => create(point) },
        { label: "Paste", icon: "paste", keys: "Ctrl+V", run: () => paste(point) },
        "-",
        { label: "Select all", keys: "Ctrl+A", run: () => select(t.nodes.map((n) => n.uid)) },
        { label: "Tidy up", icon: "tidy", keys: "T", run: tidy },
        { label: "Show everything", icon: "fit", keys: "F", run: () => graph.fit() },
      ];
    }
    const wayItems = way && [
      { label: "Lead somewhere else...", icon: "link", run: async () => {
        const to = await pickNode(id, { value: waysFrom(t, uid).find((w) => w.kind === way.kind && w.index === way.index)?.to, end: way.kind === "choice" });
        if (to === NEW_NODE) link(uid, way, null, point);
        else if (to) change("connect", (m) => pointTo(m, uid, way, to));
      } },
      { label: "Put a node in between", icon: "plus", run: () => {
        const node = change("put a node in between", (m) => insertBetween(m, uid, way));
        select([node.uid], undefined, { reveal: true });
        edit(node.uid);
      } },
      way.kind === "choice" && { label: "End the talk here", icon: "stop", run: () => change("end the talk", (m) => pointTo(m, uid, way, "close")) },
      way.kind === "next" && { label: "End the talk here", icon: "stop", run: () => change("end the talk", (m) => (nodeOf(m, uid).then = { kind: "End" })) },
    ];
    if (edge || uid === START_CARD) return [{ heading: edge ? "This line" : "The start" }, ...(wayItems || [{ label: "Where it begins...", icon: "edit", run: () => edit(START_CARD) }])];
    const node = nodeOf(t, uid);
    return [
      { heading: chosen.length > 1 ? `${chosen.length} nodes` : node.id },
      chosen.length < 2 && { label: "Edit", icon: "edit", keys: "Enter", run: () => edit(uid) },
      chosen.length < 2 && { label: "Test from here", icon: "play", run: () => test.run({ from: node.id }) },
      chosen.length < 2 && t.start !== node.id && { label: "Begin here", icon: "target", run: () => change("change where it begins", (m) => (m.start = node.id)) },
      "-",
      { label: "Copy", icon: "copy", keys: "Ctrl+C", run: copy },
      { label: "Duplicate", keys: "Ctrl+D", run: duplicate },
      { label: "Delete", icon: "trash", keys: "Del", danger: true, run: remove },
      ...(chosen.length < 2 && wayItems ? ["-", { heading: way.kind === "choice" ? `"${node.then.choices[way.index].label}"` : "What follows" }, ...wayItems] : []),
    ];
  };

  // ---- The bar over the graph -------------------------------------------------------------------------------------

  const zoomLabel = h("button.zoom-label.mono", { type: "button", tip: "Back to 100%", onclick: () => graph.zoomTo(1) }, "100%");
  const own = h("button.tag.tag-button", { type: "button", hidden: true, tip: "You placed the nodes yourself. Click to lay them out again", onclick: tidy }, icon("lock"), "Own layout");
  const tool = toolGroup({
    label: "What dragging does", value: "move", group: "Conversation",
    options: [{ value: "move", icon: "hand", title: "Drag the ground to look around", keys: "H" }, { value: "select", icon: "marquee", title: "Drag a box to select (Shift does so too)", keys: "V" }],
    onchange: (v) => {
      graph.tool = v;
      graph.el.classList.toggle("selecting", v === "select");
    },
  });
  const testButton = button({ label: "Test", icon: "play", kind: "primary", title: "Try this conversation right here", keys: "P", onclick: () => (test.running ? test.stop() : test.run()) });
  const setTest = (label, name) => {
    fill(testButton, icon(name), h("span", null, label));
    testButton.dataset.tip = label === "Stop" ? "Back to writing" : "Try this conversation right here";
  };
  const listButton = button({ icon: "menu", kind: "quiet", title: "Show or hide the list", keys: "Ctrl+B", onclick: () => toggleList() });
  const bar = toolbar([
    listButton, "|",
    button({ icon: "plus", label: "Node", title: "New node", keys: "N", onclick: () => create() }), "|",
    tool, "|",
    button({ icon: "zoom-out", kind: "quiet", title: "Smaller", keys: "-", onclick: () => graph.zoomBy(-1) }), zoomLabel, button({ icon: "zoom-in", kind: "quiet", title: "Bigger", keys: "+", onclick: () => graph.zoomBy(1) }),
    button({ icon: "fit", kind: "quiet", title: "Show everything", keys: "F", onclick: () => graph.fit() }),
    button({ icon: "tidy", kind: "quiet", title: "Tidy up: lay the nodes out", keys: "T", onclick: tidy }), own,
    "-", testButton,
  ]);

  // ---- The side -------------------------------------------------------------------------------------------------------

  const details = h("div.details");
  const script = scriptPane({ onselect: (uid) => {
    chosen = [uid];
    graph.select(chosen);
    graph.reveal(uid);
    showDetails();
  } });
  const test = playTest({
    graph,
    onopen: () => {
      openSide();
      side.select("test");
      setTest("Stop", "stop");
    },
    onclose: () => {
      setTest("Test", "play");
    },
  });
  const problems = h("div.side-problems");
  const side = tabs({
    key: "story.side",
    selected: "details",
    tabs: [
      { id: "details", label: "Details", content: details },
      { id: "script", label: "Script", content: script.el },
      { id: "test", label: "Test", content: test.el },
      { id: "problems", label: "Problems", content: problems },
    ],
    onchange: (tab) => {
      if (tab === "script") script.refresh();
      if (tab === "test") test.refresh();
      if (tab === "details") showDetails(true);
    },
  });
  let detailsFor = null;
  const showDetails = (again = false) => {
    if (!talk()) return;
    const key = JSON.stringify([id, nodes().length > 1 ? nodes() : (nodes()[0] ?? "talk")]);
    if (key !== detailsFor || again === "new") {
      detailsFor = key;
      panel =
        nodes().length > 1
          ? manyPanel(nodes().length, [button({ label: "Copy", icon: "copy", onclick: copy }), button({ label: "Delete", icon: "trash", kind: "danger", onclick: remove })])
          : nodes().length
            ? nodePanel(id, nodes()[0])
            : talkPanel(id);
      fill(details, panel);
      details.parentElement && (details.parentElement.scrollTop = 0);
    }
    panel.refresh();
  };
  const openSide = () => panes.toggle("side", true);

  // ---- The list -----------------------------------------------------------------------------------------------------------

  const list = itemList({
    label: "Conversations", search: "Search conversations",
    nothing: "No conversations yet.",
    describe: (t) => t.broken ? describeBroken(t) : ({ id: t.id, name: t.name, group: t.group, thumb: speakerFace(t.speaker, 24, t.id), extra: t.mark && h("span.mark", { class: t.mark, tip: "It has problems" }, icon(t.mark)) }),
    onselect: (talkId, t) => (t.broken ? repair(t.broken.path).then(drawList) : app.go("talk", { id: talkId })),
    onmenu: (e, t) => !t.broken && menu(e, [
      { label: "Duplicate", icon: "copy", run: () => app.duplicate("talk", t.id) },
      { label: "Rename the file...", icon: "edit", run: () => app.rename("talk", t.id) },
      { label: "Export to read...", icon: "export", run: () => exportDialog({ what: "talk", id: t.id }) },
      "-",
      { label: "Delete...", icon: "trash", danger: true, run: () => app.remove("talk", t.id) },
    ]),
    ondelete: (t) => !t.broken && app.remove("talk", t.id),
  });
  const drawList = () => {
    const at = new Map();
    for (const { npc, name } of npcsOf(story.book)) if (!at.has(npc.dialogue)) at.set(npc.dialogue, name);
    const marks = new Map();
    for (const p of story.problems) if (p.severity !== "info" && marks.get(p.path) !== "error") marks.set(p.path, p.severity);
    const all = story.all("talk").map((t) => ({ id: t.id, name: story.get("cast", t.id)?.name || (story.catalog.dialogues.find((d) => d.id === t.id)?.name ?? t.id), speaker: t.model.speaker, group: at.get(t.id) ?? "In no level yet", mark: marks.get(t.path) }));
    const last = (g) => (g === "In no level yet" ? 1 : 0);
    all.sort((a, b) => last(a.group) - last(b.group) || a.group.localeCompare(b.group) || a.name.localeCompare(b.name));
    list.items = [...all, ...brokenItems("talk")];
    list.selected = id;
  };
  const listPane = h("div.panel", null, toolbar([h("b.grow", { style: { paddingLeft: "6px" } }, "Conversations"), button({ icon: "plus", kind: "quiet", title: "New conversation", onclick: () => app.create("talk", { open: true }) })]), list);

  const stage = h("div.graph-stage", null, bar, h("div.graph-holder", null, graph.el, test.overlay));
  const panes = split({
    key: "story.talk",
    panes: [
      { id: "list", size: 212, min: 150, max: 420, content: listPane },
      { content: stage, min: 320 },
      { id: "side", size: 384, min: 300, max: 1000, content: side },
    ],
  });
  let listOpen = remember.get("story.list", true);
  panes.toggle("list", listOpen);
  const toggleList = () => {
    remember.set("story.list", (listOpen = !listOpen));
    panes.toggle("list", listOpen);
  };

  const none = h("div.scroll");
  const el = h("div.page");

  // ---- Keys -----------------------------------------------------------------------------------------------------------------

  const here = () => app.page === "talk" && Boolean(id);
  const onGraph = () => here() && !test.running;
  const key = (keys, label, run, more = {}) => ({ keys, label, group: "Conversation", when: here, run, ...more });
  const walk = (arrow) => () => {
    const next = graph.neighbour(chosen[0] ?? START_CARD, arrow);
    if (next) select([next], undefined, { reveal: true });
  };
  shortcuts.add(
    key("N", "New node", () => create()),
    key("P", "Try it, or stop", () => testButton.click()),
    key("F", "Show everything", () => graph.fit()),
    key("T", "Tidy up", tidy),
    key(["+", "="], "Bigger", () => graph.zoomBy(1), { repeat: true }),
    key("-", "Smaller", () => graph.zoomBy(-1), { repeat: true }),
    key("Ctrl+B", "Show or hide the list", toggleList, { inFields: true }),
    key("Ctrl+A", "Select all nodes", () => select(talk().nodes.map((n) => n.uid))),
    key("Ctrl+C", "Copy nodes", () => (getSelection().toString() ? false : copy())),
    key("Ctrl+X", "Cut nodes", () => nodes().length && (copy(), remove())),
    key("Ctrl+V", "Paste nodes", () => paste()),
    key("Ctrl+D", "Duplicate nodes", duplicate),
    key("Del", "Delete nodes", remove),
    key("Enter", "Edit the node", () => (nodes().length === 1 ? edit(nodes()[0]) : false), { when: onGraph }),
    key("Esc", "Select nothing", () => (chosen.length ? select([]) : false), { when: onGraph }),
    ...["ArrowRight", "ArrowLeft", "ArrowUp", "ArrowDown"].map((a) => key(a.slice(5), a === "ArrowRight" ? "Go along the talk" : a === "ArrowLeft" ? "Go back along it" : "", walk(a), { when: onGraph, repeat: true })),
    key("Alt+E", "Details", () => (openSide(), side.select("details")), { inFields: true }),
    key("Alt+S", "Script", () => (openSide(), side.select("script"), script.focus()), { inFields: true }),
  );
  shortcuts.describe("Conversation", "Shift+Drag", "Select with a box");
  shortcuts.describe("Conversation", "Wheel", "Zoom");

  // --------------------------------------------------------------------------------------------------------------------------------

  const keepAddress = () => {
    if (app.page !== "talk" || !id) return;
    app.target = { id, uid: nodes()[0] };
    history.replaceState(null, "", app.address("talk", app.target));
  };
  const marksOf = () => {
    const marks = new Map();
    const path = pathOf("talk", id);
    for (const p of story.problems) {
      if (p.path !== path || p.severity === "info") continue;
      const uid = p.uid ?? (p.where[0] === "starts" || p.where[0] === "start" ? START_CARD : null);
      if (!uid) continue;
      const old = marks.get(uid);
      marks.set(uid, { severity: old?.severity === "error" ? "error" : p.severity, text: old ? `${old.text}\n${p.message}` : p.message });
    }
    return marks;
  };
  const drawProblems = () => {
    const path = pathOf("talk", id);
    const mine = story.problems.filter((p) => p.path === path);
    const count = mine.filter((p) => p.severity !== "info").length;
    side.badge("problems", count, mine.some((p) => p.severity === "error") ? "bad" : "warn");
    fill(problems, problemList(mine.map(({ file, ...p }) => p), { nothing: "Nothing wrong here.", onopen: (p) => (p.uid ? (select([p.uid], undefined, { reveal: true }), side.select("details")) : select([START_CARD])) }));
  };
  const refresh = () => {
    const t = talk();
    drawList();
    if (!t) return;
    chosen = chosen.filter((u) => u === START_CARD || nodeOf(t, u));
    graph.show(id, t, { places: places(), marks: marksOf() });
    graph.select(chosen);
    own.hidden = !places();
    if (side.selected === "script") script.refresh();
    if (side.selected === "details") showDetails();
    test.refresh();
    drawProblems();
  };

  current = { get id() { return id; }, test, script };
  app.showNode = (nodeId) => {
    const uid = nodeId === START_CARD ? START_CARD : nodeById(talk() ?? { nodes: [] }, nodeId)?.uid;
    if (uid) select([uid], undefined, { reveal: true });
  };

  app.editNode = (nodeId) => {
    const uid = nodeById(talk() ?? { nodes: [] }, nodeId)?.uid;
    if (uid) select([uid], undefined, { reveal: true }), edit(uid);
  };

  return {
    el,
    show({ id: next, uid, choice }) {
      if (!next || !story.get("talk", next)) {
        const talks = story.all("talk");
        const last = remember.get("story.last");
        const open = talks.find((t) => t.id === last) ?? talks[0];
        if (!next && open) return app.go("talk", { id: open.id }, { replace: true });
        id = null;
        fill(el, none);
        fill(none, empty({ icon: "speech", title: "No conversations yet", text: "A conversation is made of nodes: what's said, and the answers that lead to the next ones.", action: button({ label: "New conversation", icon: "plus", kind: "primary", onclick: () => app.create("talk", { open: true }) }) }));
        return;
      }
      fill(el, panes);
      const other = id !== next;
      id = next;
      remember.set("story.last", id);
      if (other) {
        chosen = [];
        detailsFor = null;
        script.show(id);
        test.show(id);
      }
      refresh();
      if (uid) {
        select([uid], choice === undefined ? undefined : { name: "choice", index: choice }, { reveal: true });
      } else showDetails();
      if (other) {
        graph.el.focus({ preventScroll: true });
        app.showStatus?.();
      }
    },
    refresh,
    onproblems: drawProblems,
  };
}

/** Where the game has to start for what's open here: saves first, and finds a level with somebody who has the conversation. */
export async function gameRequest() {
  const { page, target } = app;
  const cast = page === "cast" && target.id ? story.get("cast", target.id) : null;
  const giver = page === "quest" && target.id ? story.get("cast", story.get("quest", target.id)?.giver) : null;
  const talkId = page === "talk" ? target.id : (cast ?? giver)?.dialogue;
  const people = talkId ? [...npcsOf(story.book)].filter(({ npc }) => npc.dialogue === talkId) : [];
  if (page === "talk" && !people.length) {
    toast("Nobody in a level has this conversation yet. Give it to somebody in its details, under \"Who has it\".", { kind: "warning", title: "Nobody to talk to", time: 9000 });
    return null;
  }
  if (story.dirty && !(await story.save())) return null;
  const wanted = story.get("cast", story.get("talk", talkId)?.speaker)?.name ?? cast?.name;
  const there = people.find(({ npc }) => npc.name === wanted) ?? people[0];
  const level = there ? there.path.replace(/^assets\//, "") : (story.catalog.levels.find((l) => l.id === "test_field") ?? story.catalog.levels[0])?.ref;
  if (!level) return null;
  // Two steps in front of them.
  const step = { S: [0, 2], SW: [-1, 2], W: [-2, 0], NW: [-1, -2], N: [0, -2], NE: [1, -2], E: [2, 0], SE: [1, 2] }[there?.npc.facing] ?? [0, 2];
  return { level, at: there && [there.npc.cell[0] + step[0], there.npc.cell[1] + step[1]], args: [...(there ? ["--talk", there.npc.name] : []), ...gameFlags(current.test.player)] };
}
