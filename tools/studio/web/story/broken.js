/**
 * Files that can't be read, because somebody or some program made a mistake in them. The rest of the story opens without them, and they stay
 * as they are until the person puts them right: in the dialog here, or in any other editor.
 */

import { attempt } from "/shared/api.js";
import { banner, button, dialog, fill, h, icon, toast } from "/shared/ui.js";
import { kindOf } from "/lib/storybook/book.js";
import { app } from "./app.js";
import { nameOfFile, story } from "./state.js";

const LINE = 19; // pixels, as in story.css
const sentence = ({ line, message }) => `${line ? `Line ${line}: ` : ""}${message}.`;

/** Shows a file's text where reading stopped, to put it right. */
export async function repair(path) {
  const file = await attempt(() => story.files.read(path), "The file couldn't be opened");
  if (file == null) return;
  const box = h("textarea.textarea.repair-text", { value: file, wrap: "off", spellcheck: false, autofocus: true, "aria-label": nameOfFile(path) });
  const told = h("div.repair-told", { role: "status" });
  let why = null;
  let save = null;
  const goTo = (line) => {
    const lines = box.value.split("\n");
    const at = lines.slice(0, line - 1).join("\n").length + (line > 1 ? 1 : 0);
    box.focus();
    box.setSelectionRange(at, at + (lines[line - 1]?.length ?? 0));
    box.scrollTop = Math.max(0, (line - 5) * LINE);
    box.scrollLeft = 0;
  };
  const look = () => {
    why = story.whatsWrong(path, box.value);
    if (save) save.disabled = Boolean(why);
    told.className = `repair-told ${why ? "bad" : "good"}`;
    fill(told, icon(why ? "error" : "check"), h("span.grow", null, why ? sentence(why) : "It can be read now."), why?.line && button({ label: `Go to line ${why.line}`, onclick: () => goTo(why.line) }));
  };
  box.addEventListener("input", look);
  look();
  const text = await dialog({
    title: `${nameOfFile(path)} ${why ? "can't be read" : "can be read"}`,
    width: 760,
    icon: why ? "error" : undefined,
    message: "Studio found a mistake in this file and leaves it as it is until it's put right. Often a comma, a quote or a bracket is missing in the line below, or at the end of the one before it.",
    content: [box, told, h("p.faint", null, `${path}. Versions that Studio saved over are in .studio/backups.`)],
    buttons: [{ label: "Leave it" }, { label: "Save the file", kind: "primary", value: () => box.value, check: () => !why }],
    onopen: (_, el) => {
      save = el.querySelector("footer .primary");
      look();
      if (why?.line) goTo(why.line);
    },
  });
  if (typeof text === "string" && (await story.repair(path, text))) toast(`${nameOfFile(path)} is back in the story.`);
}

/** The files of a kind that can't be read, for a list; `describeBroken` says how they look there. */
export const brokenItems = (kind) => story.unreadable.filter(({ path }) => kindOf(path)?.kind === kind).map((broken) => ({ id: kindOf(broken.path).id, broken }));
export const describeBroken = ({ id, broken }) => ({ id: `${id} (broken)`, name: id, group: "Can't be read", thumb: { icon: "error" }, error: sentence(broken) });

/** A line above every page that names them. */
export function brokenBanner() {
  const el = h("div");
  let shown = "";
  return {
    el,
    refresh() {
      const files = story.unreadable;
      const key = JSON.stringify(files.map((f) => f.path));
      if (key === shown) return;
      shown = key;
      const names = files.map((f) => nameOfFile(f.path));
      const one = files.length === 1;
      fill(
        el,
        files.length > 0 &&
          banner(`${one ? names[0] : `${files.length} files`} can't be read, so ${one ? "it's" : "they're"} missing here${one ? "" : `: ${names.slice(0, 4).join(", ")}${names.length > 4 ? ` and ${names.length - 4} more` : ""}`}. Nothing is lost: Studio leaves ${one ? "it as it is until it's" : "them as they are until they're"} put right.`, {
            kind: "bad",
            actions: [button({ label: "See what's wrong", onclick: () => (one ? void repair(files[0].path) : app.go("problems")) })],
          }),
      );
    },
  };
}
