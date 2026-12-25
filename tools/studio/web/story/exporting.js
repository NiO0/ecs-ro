/** The script as text for proof-reading: a preview to copy or to download, with how many words it has. */

import { countWords } from "/lib/storybook/words.js";
import { exportText } from "/lib/storybook/export.js";
import { STORY_PATH } from "/lib/storybook/book.js";
import { button, dialog, fields, h, toast } from "/shared/ui.js";
import { choicesOf } from "./forms.js";
import { story } from "./state.js";

const WHATS = [
  { value: "all", label: "Everything" },
  { value: "cast", label: "What somebody says" },
  { value: "talk", label: "A conversation" },
  { value: "quest", label: "A quest" },
  { value: "board", label: "The story board" },
];

/** @param {{what?: "all" | "cast" | "talk" | "quest" | "board", id?: string}} [start] */
export function exportDialog({ what = "all", id = null } = {}) {
  let plain = false;
  const text = h("pre.export-text", { tabIndex: 0 });
  const count = h("span.dim");
  const which = h("div");
  const idFor = { [what]: id };
  let shown = "";
  const draw = () => {
    const needs = ["cast", "talk", "quest"].includes(what);
    if (needs) idFor[what] ??= story.all(what)[0]?.id ?? null;
    const one = idFor[what];
    const ok = needs ? Boolean(one && story.get(what, one)) : what !== "board" || Boolean(story.book[STORY_PATH]);
    shown = ok ? exportText(story.book, story.catalog, { what, id: one ?? undefined, plain }) : "";
    text.textContent = shown || "There is nothing to read here yet.";
    text.scrollTop = 0;
    count.textContent = shown ? `${countWords([shown]).toLocaleString("en")} words in all` : "";
  };
  const drawWhich = () => {
    which.replaceChildren();
    if (!["cast", "talk", "quest"].includes(what)) return;
    which.append(fields.pick({ label: "Which", value: idFor[what] ?? story.all(what)[0]?.id ?? null, items: () => choicesOf(what), asList: what !== "cast", thumbs: what === "cast", onchange: (v) => ((idFor[what] = v), draw()) }).el);
  };
  const nameOf = () => [idFor[what] ?? { all: "script", board: "story_board" }[what] ?? what, what === "cast" ? "_lines" : ""].join("");
  const download = () => {
    const url = URL.createObjectURL(new Blob([shown], { type: "text/plain" }));
    h("a", { href: url, download: `${nameOf()}.${plain ? "txt" : "md"}` }).click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  };
  drawWhich();
  draw();
  return dialog({
    title: "Export the script",
    width: 820,
    class: "export-dialog",
    content: [
      h("div.export-options", null, fields.select({ label: "What", value: what, options: WHATS, onchange: (v) => ((what = v), drawWhich(), draw()) }), which, fields.choice({ label: "As", value: "md", options: [{ value: "md", label: "Markdown" }, { value: "txt", label: "Plain text" }], onchange: (v) => ((plain = v === "txt"), draw()) })),
      text,
      h("div.row", null, count, h("span.grow"), button({ label: "Copy", icon: "copy", onclick: async () => {
        await navigator.clipboard.writeText(shown);
        toast("Copied.");
      } }), button({ label: "Download", icon: "download", kind: "primary", onclick: download })),
    ],
    buttons: [],
  });
}
