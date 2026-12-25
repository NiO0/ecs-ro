/** Check: everything that's wrong or may be, as the story is now; and the game's own check of what's saved. */

import { attempt } from "/shared/api.js";
import { checkContent, checkResult } from "/shared/play.js";
import { button, empty, fields, fill, h, problemList, remember } from "/shared/ui.js";
import { STORY_PATH, kindOf } from "/lib/storybook/book.js";
import { app } from "./app.js";
import { repair } from "./broken.js";
import { story } from "./state.js";

/** Opens where a problem is. */
function open(problem) {
  const path = problem.path ?? problem.file;
  const what = path && kindOf(path);
  if (problem.broken) return void repair(path);
  if (!what) return;
  if (path === STORY_PATH) return app.go("board", {});
  const model = story.get(what.kind, what.id);
  const uid = problem.uid ?? (problem.where?.[0] === "nodes" ? model?.nodes?.find((n) => n.id === problem.where[1])?.uid : undefined);
  app.go(what.kind, { id: what.id, uid });
}

export function problemsPage() {
  let quiet = remember.get("story.info", true);
  const list = h("div");
  const game = h("div");
  const gameButton = button({
    label: "Ask the game", icon: "play", title: "The game loads every file and says what it doesn't like",
    onclick: async () => {
      if (story.dirty && !(await story.save())) return;
      fill(game, h("p.dim", null, "The game is reading everything..."));
      const result = await attempt(() => checkContent(), "The check didn't work");
      fill(game, result && checkResult(result, { onopen: open }));
    },
  });
  const el = h(
    "div.gallery-page.scroll",
    null,
    h("header.page-head", null, h("div.grow", null, h("h1", null, "Check"), h("p.dim", null, "What's wrong with the story, and what may be. It's looked at while you write.")), fields.checkbox({ value: quiet, text: "Show hints too", onchange: (v) => (remember.set("story.info", (quiet = v)), draw()) })),
    h("div.check-columns", null, h("section.check-box", null, list), h("section.check-box", null, h("header.row", null, h("div.grow", null, h("h2", null, "The game's own check"), h("p.dim", null, "Saves first, then the game itself reads all files.")), gameButton), game)),
  );
  const draw = () => {
    const shown = story.problems.filter((p) => quiet || p.severity !== "info");
    fill(list, shown.length ? problemList(shown, { byFile: true, onopen: open }) : empty({ icon: "check", title: "Everything fits together", text: "Every link leads somewhere, every quest can be finished, and every word fits in the box." }));
  };
  return { el, show: draw, refresh() {}, onproblems: draw };
}
