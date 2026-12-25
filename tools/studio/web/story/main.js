/** The Story tool's window: the bar along the top, the pages down the side, and what's shared by them. */

import { guardUnsaved, onEvent } from "/shared/api.js";
import { playControl } from "/shared/play.js";
import { addIcons, banner, button, empty, fill, h, icon, shortcuts, statusbar, topbar } from "/shared/ui.js";
import { many, wordsOf } from "/lib/storybook/words.js";
import { app } from "./app.js";
import { boardPage } from "./board.js";
import { brokenBanner } from "./broken.js";
import { castPage } from "./cast.js";
import { exportDialog } from "./exporting.js";
import { flagsPage } from "./flags.js";
import { forgetCopy, keepCopy, offerLeftovers } from "./leftover.js";
import { problemsPage } from "./problems.js";
import { questPage } from "./quests.js";
import { openSearch } from "./searching.js";
import { story } from "./state.js";
import { gameRequest, talkPage } from "./talk.js";

addIcons({
  flag: '<path d="M6 3h12v18l-6-4.500-6 4.500z"/>',
  tidy: '<rect x="3" y="4" width="6" height="5" rx="1"/><rect x="15" y="3" width="6" height="5" rx="1"/><rect x="15" y="16" width="6" height="5" rx="1"/><path d="M9 6.5h6M12 6.5v12h3"/>',
  script: '<path d="M5 4h14M5 9h9M9 14h10M9 19h6"/>',
  turn: '<path d="M4 9a8 8 0 0 1 14-3M20 15a8 8 0 0 1-14 3"/><path d="M18 2v4h-4M6 22v-4h4"/>',
});

const RAIL = [
  { id: "cast", icon: "people", label: "Cast", title: "Everyone in the story", make: castPage },
  { id: "talk", icon: "speech", label: "Talks", title: "Conversations", make: talkPage },
  { id: "quest", icon: "quest", label: "Quests", title: "Quests", make: questPage },
  { id: "board", icon: "book", label: "Board", title: "The story board: chapters, beats and lore", make: boardPage },
  { id: "flags", icon: "flag", label: "Flags", title: "What the story remembers", make: flagsPage },
  { id: "problems", icon: "warning", label: "Check", title: "What's wrong, and what may be", make: problemsPage },
];

const status = statusbar(["words", "place", "-", "problems", "saved"]);
const bar = topbar({
  tool: "Story",
  icon: "book",
  history: story.history,
  onsave: () => story.save(),
  middle: h("button.search-button", { type: "button", onclick: () => openSearch(), keys: "Ctrl+K", tip: "Find anything" }, icon("search"), h("span.grow", null, "Search the story"), h("kbd", null, "Ctrl + K")),
  right: [button({ icon: "export", kind: "quiet", title: "Export the script to read", onclick: () => exportDialog() }), playControl({ label: "Play in the game", keys: "Ctrl+Enter", request: () => gameRequest() })],
});
const railButtons = new Map();
const rail = h(
  "nav.rail",
  { "aria-label": "Pages" },
  RAIL.map(({ id, icon: name, label, title }, i) => {
    const badge = h("span.badge", { hidden: true });
    const el = h("button.rail-button", { type: "button", tip: title, keys: `Alt+${i + 1}`, onclick: () => app.go(id) }, h("span.rail-icon", null, icon(name), badge), h("span", null, label));
    railButtons.set(id, { el, badge });
    shortcuts.add({ keys: `Alt+${i + 1}`, label: title, group: "Pages", inFields: true, run: () => app.go(id) });
    return el;
  }),
);
const stage = h("div.page-stage");
const offline = h("div");
const broken = brokenBanner();
document.body.append(bar.el, offline, broken.el, story.banners, h("main.workspace", null, rail, stage), status.el);
onEvent("connection", ({ ok }) => fill(offline, !ok && banner("Studio's server has stopped, so nothing can be saved now. Leave this page open and start studio.cmd again: your work is still here.", { kind: "bad" })));

shortcuts.add({ keys: "Ctrl+K", label: "Search everything", group: "Pages", inFields: true, run: () => openSearch() });

try {
  await story.load();
  for (const { id, make } of RAIL) app.pages[id] = make();
  app.onmove = (page, target) => {
    for (const [id, { el }] of railButtons) el.setAttribute("aria-current", id === page ? "page" : "false");
    fill(stage, app.pages[page].el);
    showFile(target);
    showNumbers();
  };
  story.history.onchange(() => refresh());
  addEventListener("popstate", () => app.openAddress());
  guardUnsaved(() => (story.settle(), story.dirty), async () => (await story.save()) && !story.dirty, { ondiscard: forgetCopy });
  app.openAddress();
  keepCopy();
  void offerLeftovers();
  showStatus();
} catch (e) {
  console.warn(e);
  fill(stage, empty({ icon: "warning", title: "The story didn't open", text: e.message, action: button({ label: "Try again", icon: "refresh", onclick: () => location.reload() }) }));
}
document.documentElement.dataset.ready = "true";

function showFile({ id } = {}) {
  const { page } = app;
  const model = ["cast", "talk", "quest"].includes(page) && id ? story.get(page, id) : null;
  const names = { cast: "The cast", talk: "Conversations", quest: "Quests", board: "Story board", flags: "Flags", problems: "Check" };
  bar.file(model ? model.name || id : names[page], model ? { cast: "character", talk: "conversation", quest: "quest" }[page] : "");
}

function refresh() {
  // What's open may have been deleted, or have got another name, by undoing.
  const { page, target } = app;
  if (["cast", "talk", "quest"].includes(page) && target.id && !story.get(page, target.id)) app.go(page, {}, { replace: true });
  else app.pages[page]?.refresh();
  showFile(app.target);
  showNumbers();
  // Looking for mistakes takes a moment, so it's done a few times a second at most, also while somebody types on and on.
  showStatus.timer ??= setTimeout(showStatus, 250);
}

/** How much is written, and whether it's saved. */
function showNumbers() {
  const talks = story.all("talk");
  const { page, target } = app;
  const one = page === "talk" && target.id ? story.get("talk", target.id) : null;
  status.set("words", one ? `${many(wordsOf(one).total, "word")}, ${many(one.nodes.length, "node")}` : `${many(talks.length, "conversation")}, ${many(talks.reduce((sum, t) => sum + wordsOf(t.model).total, 0), "word")}`);
  status.set("saved", story.dirty ? "Not saved yet" : "Saved");
}

function showStatus() {
  clearTimeout(showStatus.timer);
  showStatus.timer = null;
  showNumbers();
  broken.refresh();
  const { problems } = story;
  const count = (severity) => problems.filter((p) => p.severity === severity).length;
  const [errors, warnings] = [count("error"), count("warning")];
  status.set("problems", h("button.status-button", { type: "button", class: errors ? "bad" : warnings ? "warn" : "good", onclick: () => app.go("problems") }, icon(errors ? "error" : warnings ? "warning" : "check"), [errors && many(errors, "mistake"), warnings && many(warnings, "warning")].filter(Boolean).join(", ") || "No mistakes"));
  const { badge } = railButtons.get("problems");
  badge.hidden = !(errors + warnings);
  badge.textContent = errors + warnings;
  badge.className = `badge ${errors ? "bad" : "warn"}`;
  app.pages[app.page]?.onproblems?.(problems);
}
app.showStatus = showStatus;
