/** Ctrl+K: finds anything in the story while typing, and goes there. */

import { excerpt, indexOf, search } from "/lib/storybook/search.js";
import { dialog, fill, h, icon } from "/shared/ui.js";
import { app } from "./app.js";
import { story } from "./state.js";

const PAGES = [["cast", "Cast", "people"], ["talk", "Conversations", "speech"], ["quest", "Quests", "quest"], ["board", "Story board", "book"], ["flags", "Flags", "flag"], ["problems", "Check", "warning"]];
let last = "";

export function openSearch() {
  if (document.querySelector("dialog.search-dialog[open]")) return;
  const index = story.memo("index", () => indexOf(story.book, story.catalog));
  const box = h("input.input", { type: "text", placeholder: "A name, or some words that are said", "aria-label": "Search the story", value: last, autofocus: true, spellcheck: false });
  const list = h("div.search-hits", { role: "listbox" });
  let hits = [];
  let at = 0;
  let close = () => {};

  const go = (hit) => {
    if (!hit) return;
    close();
    if (hit.page) app.go(hit.page);
    else app.go(hit.go.kind, { ...hit.go });
  };
  const mark = (to) => {
    at = Math.max(0, Math.min(hits.length - 1, to));
    list.querySelectorAll(".hit").forEach((row, i) => row.setAttribute("aria-selected", i === at));
    list.querySelector("[aria-selected=true]")?.scrollIntoView({ block: "nearest" });
  };
  const draw = () => {
    const query = (last = box.value);
    const pages = PAGES.filter(([, name]) => name.toLowerCase().startsWith(query.trim().toLowerCase())).map(([page, title, sign]) => ({ page, title, icon: sign, detail: "Page", text: "", group: "Go to" }));
    const found = search(index, query, 60);
    // Kept together by their kind, in the order of the best of each.
    const groups = Map.groupBy([...found, ...pages], (hit) => hit.group);
    hits = [...groups.values()].flat();
    let group;
    fill(
      list,
      hits.map((hit, i) => {
        // The words weren't in the text but in a name: then it shows how the text begins.
        const [start] = hit.text.split("\n");
        const words = excerpt(hit.text, query) ?? (start ? [start.length > 100 ? `${start.slice(0, 98)}...` : start, "", ""] : null);
        const title = excerpt(hit.title, query, 400) ?? [hit.title, "", ""];
        const heading = hit.group !== group && h("div.item-group", null, hit.group);
        group = hit.group;
        return [
          heading,
          h(
            "div.hit",
            { role: "option", onclick: () => go(hit), onpointermove: () => at !== i && mark(i) },
            icon(hit.icon),
            h("div.grow", null, h("div.hit-title", null, h("b.cut", null, title[0], h("mark", null, title[1]), title[2]), h("span.faint.cut", null, hit.detail)), words && h("div.hit-text.cut", null, words[0], h("mark", null, words[1]), words[2])),
          ),
        ];
      }),
      !hits.length && h("p.dim.hit-none", null, "Nothing has these words."),
    );
    mark(0);
    list.scrollTop = 0;
  };
  box.addEventListener("input", draw);
  box.addEventListener("keydown", (e) => {
    const to = { ArrowDown: at + 1, ArrowUp: at - 1, PageDown: at + 8, PageUp: at - 8 }[e.key];
    if (to !== undefined) mark(to);
    else if (e.key === "Enter") go(hits[at]);
    else return;
    e.preventDefault();
    e.stopPropagation();
  });
  draw();
  void dialog({
    title: "Search", class: "search-dialog", width: 680,
    content: [h("div.search-box.big", null, icon("search"), box), list],
    buttons: [],
    onopen: (done) => {
      close = done;
      box.focus();
      box.select();
    },
  });
}
