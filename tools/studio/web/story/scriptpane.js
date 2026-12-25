/**
 * The conversation as a screenplay to type in (`lib/storybook/script.js`). What's typed goes into the conversation as soon as it can be
 * read; until then the text stays here with its mistakes marked, and nothing is lost.
 */

import { LAYOUT_PATH, nodeById, pathOf } from "/lib/storybook/book.js";
import { waysTo } from "/lib/storybook/edits.js";
import { rename } from "/lib/storybook/refs.js";
import { CONDITION_HELP, EFFECT_HELP, applyScript, canScript, parseScript, toScript } from "/lib/storybook/script.js";
import { button, dialog, empty, fill, h, icon, shortcuts } from "/shared/ui.js";
import { story } from "./state.js";

/** @param {{onselect: (uid: string) => void}} o told when the caret goes to another node */
export function scriptPane({ onselect }) {
  /** The names given to nodes without one, by conversation. */
  const named = new Map();
  /** Names that nodes lost when they were given another one here, by conversation: `Map<name, uid>`. */
  const lost = new Map();
  let id = null;
  let shown = null; // the conversation's JSON that the text stands for
  let read = null;
  let uids = [];
  let current = null;
  let timer = 0;
  let applying = false;
  /** Something's being typed right now, so what isn't finished isn't a mistake yet. */
  let typing = 0;
  /** How high the messages stand. */
  let room = 0;

  const code = h("pre.script-code", { "aria-hidden": "true" });
  const text = h("textarea.script-text", { spellcheck: false, "aria-label": "The conversation as a script", autocomplete: "off", autocapitalize: "off" });
  const sheet = h("div.script-sheet", null, code, text);
  const scroller = h("div.script-scroll", { onclick: (e) => e.target === scroller && text.focus() }, sheet);
  const errors = h("div.script-errors");
  const offer = h("div.script-offer", { hidden: true, role: "listbox" });
  const nothing = h("div");
  const el = h("div.script-pane", null, h("div.script-bar", null, h("span.faint.grow", null, "Type the conversation like a play."), button({ label: "How to write", icon: "help", kind: "quiet", onclick: help })), scroller, errors, nothing, offer);

  const talk = () => (id ? story.get("talk", id) : null);
  const put = (value) => {
    if (text.value === value) return paint();
    const { selectionStart, selectionEnd } = text;
    text.value = value;
    text.setSelectionRange(Math.min(selectionStart, value.length), Math.min(selectionEnd, value.length));
    paint();
  };

  const paint = () => {
    const now = typing ? lineAt(text.selectionEnd) : -1;
    const wrong = (read?.errors ?? []).filter((e) => e.line !== now);
    const bad = new Map(wrong.map((e) => [e.line, e.message]));
    const range = current === null ? null : rangeOf(current);
    const ids = new Set(read?.nodes.map((n) => n.id));
    for (const n of talk()?.nodes ?? []) ids.add(n.id);
    fill(
      code,
      text.value.split("\n").map((line, i) => h("span.script-line", { class: [bad.has(i) && "bad", range && i >= range[0] && i <= range[1] && "current"] }, colour(line, i, read, i === now ? null : ids), "\n")),
    );
    fill(
      errors,
      wrong.slice(0, 4).map((e) => h("button.problem.error", { type: "button", onclick: () => goTo(e.line) }, icon("error"), h("span.text", null, e.message, h("span.where", null, `line ${e.line + 1}`)))),
      (wrong.length > 0 || story.isDraftOld(id)) && story.drafts.has(id) &&
        h("div.script-note", null, h("span.grow", null, story.isDraftOld(id) ? "The conversation was changed outside of this script meanwhile. Once the script can be read, it takes the place of that." : "The conversation stays as it was until this can be read."), button({ label: "Take my changes back", onclick: () => (story.setDraft(id, null), (shown = null), refresh(), text.focus()) })),
      !typing && left().map(({ from, to, count }) =>
        h("div.script-note", null, h("span.grow", null, count === 1 ? "One place still leads to " : `${count} places still lead to `, h("b.mono", null, from), ", which is now ", h("b.mono", null, to), "."), button({ label: count === 1 ? "Change it too" : "Change them too", onclick: () => renameToo(from, to) })),
      ),
    );
    // A message below takes room: what's being typed mustn't end up behind it.
    if (errors.offsetHeight === room) return;
    room = errors.offsetHeight;
    if (document.activeElement !== text) return;
    const hidden = caretBox(text.selectionEnd).bottom + 10 - scroller.getBoundingClientRect().bottom;
    if (hidden > 0) scroller.scrollTop += hidden;
    placeOffer();
  };
  /** Where the talk still leads to a node by the name it had. */
  const left = () => {
    const model = talk();
    return [...(lost.get(id) ?? [])].flatMap(([from, uid]) => {
      const to = model?.nodes.find((n) => n.uid === uid)?.id;
      const count = to && !nodeById(model, from) ? waysTo(model, from).length : 0;
      return count ? [{ from, to, count }] : [];
    });
  };
  const renameToo = (from, to) => {
    if (timer) apply();
    story.edit(`rename ${from}`, (book) => rename(book, "node", from, to, { talk: id }), { only: [pathOf("talk", id), LAYOUT_PATH] });
    refresh();
    text.focus();
  };
  /** The lines a node was read from. */
  const rangeOf = (uid) => {
    const n = read?.nodes[uids.indexOf(uid)];
    return n ? [n.line, n.end] : null;
  };
  const lineAt = (offset) => text.value.slice(0, offset).split("\n").length - 1;
  const goTo = (line) => {
    const at = text.value.split("\n").slice(0, line).join("\n").length + (line ? 1 : 0);
    text.focus();
    text.setSelectionRange(at, at + (text.value.split("\n")[line] ?? "").length);
    code.children[line]?.scrollIntoView({ block: "center" });
  };

  const apply = () => {
    clearTimeout(timer);
    timer = 0;
    if (!talk()) return;
    read = parseScript(text.value);
    if (read.errors.length) story.setDraft(id, text.value);
    else {
      if (!named.has(id)) named.set(id, new Map());
      if (!lost.has(id)) lost.set(id, new Map());
      const before = new Map(talk().nodes.map((n) => [n.uid, n.id]));
      // What's typed stays as it was typed: only what's changed elsewhere is written here anew.
      applying = true;
      try {
        story.change("talk", id, "write the script", (t) => (uids = applyScript(t, read, named.get(id))), { group: `script ${id}` });
        story.setDraft(id, null);
      } finally {
        applying = false;
      }
      for (const n of talk().nodes) if (before.has(n.uid) && before.get(n.uid) !== n.id && waysTo(talk(), before.get(n.uid)).length) lost.get(id).set(before.get(n.uid), n.uid);
      shown = JSON.stringify(talk());
      follow();
    }
    paint();
  };
  const follow = () => {
    const line = lineAt(text.selectionStart);
    // The innermost node around the caret is the last one that begins before it and hasn't ended.
    let at = -1;
    read?.nodes.forEach((n, i) => n.line <= line && (n.end >= line || at < 0) && (at = i));
    const uid = uids[at];
    if (uid && uid !== current && !read.errors.length) {
      current = uid;
      onselect(uid);
      paint();
    }
  };

  const settled = () => {
    clearTimeout(typing);
    typing = 0;
    paint();
  };
  text.addEventListener("input", (e) => {
    clearTimeout(typing);
    typing = setTimeout(settled, 1200);
    paint();
    clearTimeout(timer);
    timer = setTimeout(apply, 220);
    if (!e.isComposing) suggest();
  });
  text.addEventListener("blur", () => {
    if (timer) apply();
    if (typing) settled();
    setTimeout(() => (offer.hidden = true), 120);
    story.history.seal();
  });
  for (const type of ["click", "keyup"]) text.addEventListener(type, (e) => (type === "click" || /^(Arrow|Page|Home|End)/.test(e.key)) && (follow(), type === "click" && (offer.hidden = true)));

  /** Types as the person would, so the browser's own undo knows about it. */
  const type = (from, to, value) => {
    text.setSelectionRange(from, to);
    if (value) document.execCommand("insertText", false, value);
    else document.execCommand("delete");
  };
  const lineStart = (at) => text.value.lastIndexOf("\n", at - 1) + 1;

  text.addEventListener("keydown", (e) => {
    if (e.isComposing) return;
    if (!offer.hidden && offer.children.length) {
      const all = [...offer.children];
      const now = all.findIndex((o) => o.classList.contains("active"));
      const to = { ArrowDown: (now + 1) % all.length, ArrowUp: (now - 1 + all.length) % all.length }[e.key];
      if (to !== undefined) {
        all[now]?.classList.remove("active");
        all[to].classList.add("active");
        all[to].scrollIntoView({ block: "nearest" });
        return e.preventDefault();
      }
      if (e.key === "Escape") return e.preventDefault(), (offer.hidden = true);
      if (e.key === "Tab" || (e.key === "Enter" && offer.dataset.typed)) return e.preventDefault(), all[Math.max(0, now)].click();
    }
    const { selectionStart: from, selectionEnd: to, value } = text;
    const start = lineStart(from);
    const line = value.slice(start, value.indexOf("\n", from) < 0 ? undefined : value.indexOf("\n", from));
    const indent = /^[ \t]*/.exec(line)[0];
    if (e.key === "Tab") {
      e.preventDefault();
      const first = lineStart(from);
      const last = Math.max(first, to - (to > from && value[to - 1] === "\n" ? 1 : 0));
      const end = value.indexOf("\n", last) < 0 ? value.length : value.indexOf("\n", last);
      const block = value.slice(first, end);
      const next = block.replace(/^/gm, "    ");
      const changed = e.shiftKey ? block.replace(/^( {1,4}|\t)/gm, "") : next;
      if (changed === block) return;
      type(first, end, changed);
      if (from === to) text.setSelectionRange(Math.max(first, from + changed.length - block.length), Math.max(first, from + changed.length - block.length));
      else text.setSelectionRange(first, first + changed.length);
    } else if (e.key === "Enter" && !e.ctrlKey && !e.shiftKey && !e.altKey && from === to) {
      e.preventDefault();
      // An empty line that's indented steps back out; a line after an answer goes under it.
      if (!line.trim() && indent) return type(start, start + line.length, indent.slice(4));
      const deeper = /^\s*>/.test(line) && !/->\s*\S+\s*$/.test(line) && from >= start + line.trimEnd().length;
      type(from, to, `\n${indent}${deeper ? "    " : ""}`);
    }
  });

  // ---- Finishing words ------------------------------------------------------------------------------------

  const suggest = () => {
    const at = text.selectionStart;
    const before = text.value.slice(lineStart(at), at);
    const { catalog } = story;
    const ids = (kind) => (catalog[kind] ?? []).map((e) => [e.id, e.name === e.id ? "" : e.name]);
    let list = null;
    let typed = "";
    const last = (re, make) => {
      if (list) return;
      const m = re.exec(before);
      if (m) [list, typed] = [make(m), m.at(-1)];
    };
    const inside = /[[{][^\]}]*$/.test(before);
    last(/(?:^\s*|\s)->\s*(\w*)$/, () => [...(talk()?.nodes ?? []).map((n) => [n.id, n.say[0] ?? ""]), ["end", "The talk ends"]]);
    last(/^\s*@(\w*)$/, () => [["player", "The player"], ...ids("cast")]);
    if (inside) {
      last(/\b(?:give|take|has)\s+(\w*)$/i, () => ids("items"));
      last(/\bequip\s+(\w*)$/i, () => catalog.items.filter((i) => i.weapon).map((i) => [i.id, i.name]));
      last(/\bquest\s+(\w+)\s+(?:to|at)\s+(\w*)$/i, (m) => (story.get("quest", m[1])?.steps ?? []).map((s) => [s.id, s.text]));
      last(/\bquest\s+\w+\s+(\w*)$/i, () => (before.lastIndexOf("{") > before.lastIndexOf("[") ? [["started", "Active or done"], ["active", "Started, but not done"], ["done", "Finished"], ["at", "At a step"]] : [["to", "Go to a step"]]));
      last(/\bquest\s+(\w*)$/i, () => ids("quests"));
      last(/\bflag\s+(\w*)$/i, () => catalog.flags.map((f) => [f.id, ""]));
      last(/\bclass\s+(\w*)$/i, () => ids("jobs"));
      last(/\b(?:teach|learn)\s+(\w*)$/i, () => ids("skills"));
      last(/\bwarp\s+(\w*)$/i, () => ids("levels"));
      last(/[[{,]\s*((?:not\s+)?[a-z ]*)$/i, (m) => {
        const not = /^not\s+/i.test(m[1]);
        const help = before.lastIndexOf("{") > before.lastIndexOf("[") ? CONDITION_HELP : EFFECT_HELP;
        return help.map(([example, words]) => [not ? `not ${example}` : example, words]);
      });
    }
    const low = typed.toLowerCase();
    const found = (list ?? []).filter(([word, words]) => word.toLowerCase().startsWith(low) || (low.length > 1 && `${word} ${words}`.toLowerCase().includes(low))).filter(([word]) => word !== typed).slice(0, 30);
    offer.hidden = !found.length;
    if (!found.length) return;
    offer.dataset.typed = typed ? "1" : "";
    fill(
      offer,
      found.map(([word, words], i) =>
        h("button.offer", { type: "button", role: "option", tabIndex: -1, class: i === 0 && "active", onpointerdown: (e) => e.preventDefault(), onclick: () => {
          offer.hidden = true;
          type(at - typed.length, at, word);
          text.focus();
          suggest();
        } }, h("b", null, word), h("span.cut", null, words)),
      ),
    );
    placeOffer();
  };
  /** Puts the list under the caret, or above it where there's no room below. */
  const placeOffer = () => {
    if (offer.hidden) return;
    const caret = caretBox(text.selectionEnd);
    const box = el.getBoundingClientRect();
    const own = offer.getBoundingClientRect();
    const top = caret.bottom + 4 + own.height > innerHeight - 30 ? caret.top - own.height - 4 : caret.bottom + 4;
    Object.assign(offer.style, { left: `${Math.max(4, Math.min(caret.left - box.left, box.width - own.width - 6))}px`, top: `${top - box.top}px` });
  };
  scroller.addEventListener("scroll", () => placeOffer());
  const caretBox = (at) => {
    const range = document.createRange();
    const walker = document.createTreeWalker(code, NodeFilter.SHOW_TEXT);
    let left = at;
    for (let n; (n = walker.nextNode()); left -= n.length) {
      if (left > n.length) continue;
      range.setStart(n, left);
      range.setEnd(n, left);
      return range.getBoundingClientRect();
    }
    return text.getBoundingClientRect();
  };

  // ------------------------------------------------------------------------------------------------------------

  const refresh = () => {
    const model = talk();
    if (!model) return;
    const can = canScript(model);
    scroller.hidden = !can;
    fill(nothing, !can && empty({ icon: "warning", title: "This one can't be written as a script", text: "It has something the game doesn't know, or a name with spaces. Mend that in the graph first." }));
    if (!can || timer || applying) return;
    const json = JSON.stringify(model);
    const draft = story.drafts.get(id);
    if (json === shown && !draft) return paint();
    put(draft ? draft.text : toScript(model).text);
    read = parseScript(text.value);
    shown = json;
    if (!draft) {
      const byId = new Map(model.nodes.map((n) => [n.id, n.uid]));
      uids = read.nodes.map((n) => byId.get(n.id));
    }
    paint();
  };

  story.settling.add(() => timer && apply());
  return {
    el,
    refresh,
    show(talkId) {
      if (id === talkId) return refresh();
      if (timer) apply();
      id = talkId;
      shown = null;
      current = null;
      uids = [];
      read = null;
      text.value = "";
      refresh();
    },
    /** Shows a node that was chosen in the graph. */
    select(uid) {
      if (uid === current) return;
      current = uid;
      paint();
      const range = uid && rangeOf(uid);
      if (range && document.activeElement !== text) code.children[range[0]]?.scrollIntoView({ block: "nearest" });
    },
    focus: () => text.focus(),
  };
}

/** One line in colours. `ids`: the nodes there are; a way to another is marked. */
function colour(line, i, read, ids) {
  const words = line.trim();
  const part = (kind, value) => h(`span.${kind}`, null, value);
  /** With the name at the end marked if it leads nowhere. */
  const way = (kind, value, name) => {
    if (!ids || !name || /^end$/i.test(name) || ids.has(name)) return part(kind, value);
    const at = value.lastIndexOf(name);
    return part(kind, [value.slice(0, at), h("span.s-lost", null, name), value.slice(at + name.length)]);
  };
  if (words.startsWith("//")) return part("s-note", line);
  if (words.startsWith("#")) return part("s-node", line);
  if (words.startsWith("@")) return part("s-who", line);
  if (words.startsWith("[")) return way("s-does", line, /^\[change class \S+ else (\S+)\]$/i.exec(words)?.[1]);
  if (words.startsWith("->") || /^end$/i.test(words)) return way("s-goto", line, /^->\s*(\S+)$/.exec(words)?.[1]);
  if (words.startsWith(">")) {
    const m = /^(\s*>\s*)(.*?)(\s*(?<!\\)\{[^{}]*\}?)?(\s*(?<!\\)->\s*\S*\s*)?$/.exec(line);
    return m ? [part("s-mark", m[1]), part("s-choice", m[2]), m[3] && part("s-when", m[3]), m[4] && way("s-goto", m[4], /->\s*(\S*)/.exec(m[4])[1])] : part("s-choice", line);
  }
  if (i < (read?.nodes[0]?.line ?? 0) && /^(spoken by|when|begin at)\b/i.test(words)) return way("s-head", line, /\b(?:begin at|->)\s*(\S+)$/i.exec(words)?.[1]);
  return line;
}

function help() {
  const row = ([example, words]) => h("li", null, h("code", null, example), h("span", null, words));
  return dialog({
    title: "Writing a script",
    width: 760,
    content: h(
      "div.script-help",
      null,
      h("pre.example", null, `# hello
You look tired.
> Yes, please.
    # heal
    There you go. Be careful out there!
    [heal]
    END
> Is something wrong? {not quest cold_forge started}
    I'd rather not say.
    -> hello
> I'm fine. -> end`),
      h(
        "div",
        null,
        h("ul", null, [
          ["# name", "Begins a node. An answer's reply doesn't need a name: it gets one."],
          ["Any words", "What's said, one line each"],
          ["@player", "Somebody else says it: @player, or @ and an id from the cast"],
          ["> Yes.", "An answer. Its reply stands indented under it (Tab), or -> says where it leads"],
          ["-> name", "Goes on to a node. -> end, or END, closes the talk"],
          ["// words", "A note for the writers, above a node"],
          ["\\# words", "Says a line that begins with one of these signs"],
          ["When {...} begin at name", "At the top: where the talk opens instead"],
        ].map(row)),
      ),
      h("div", null, h("h3", null, "[ What happens ]"), h("ul", null, EFFECT_HELP.map(row))),
      h("div", null, h("h3", null, "{ Only if }"), h("ul", null, CONDITION_HELP.map(row))),
    ),
    buttons: [{ label: "Close", kind: "primary" }],
  });
}
shortcuts.describe("Script", "Tab", "Indent under an answer, or finish the word");
shortcuts.describe("Script", "Shift+Tab", "Take the indent back");
