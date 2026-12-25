/** Typing what's said: one row for each line. Enter makes the next one, Backspace at the start joins it to the one before. */

import { plainMarks } from "/lib/storybook/fit.js";
import { button, dragRow, fill, h, icon } from "/shared/ui.js";

/**
 * @param {object} o
 * @param {{get: () => string[] | undefined, set: (lines: string[], live: boolean) => void, onchange: (listener: () => void) => () => void}} o.bind
 * @param {string} [o.placeholder]
 * @returns {{el: HTMLElement, focus: (i?: number, end?: boolean) => void}}
 */
export function linesEditor({ bind, placeholder = "What do they say?" }) {
  let lines = bind.get() ?? [""];
  const rows = h("div.lines-editor");
  const texts = () => [...rows.querySelectorAll("textarea")];
  const tell = (next, live) => {
    lines = next;
    bind.set(next, live);
  };
  const focus = (i = 0, end = false, at) => {
    const box = texts()[Math.max(0, Math.min(i, lines.length - 1))];
    if (!box) return;
    box.focus();
    const place = at ?? (end ? box.value.length : 0);
    box.setSelectionRange(place, place);
  };
  const change = (next, i, at) => {
    tell(next, false);
    draw();
    focus(i, false, at);
  };

  const row = (text, i) => {
    const box = h("textarea.textarea.line", { value: text, rows: 1, placeholder: lines.length === 1 ? placeholder : "", "aria-label": `Line ${i + 1}`, spellcheck: true });
    let dash = -1; // where the text goes on after a long dash that became " - "
    box.addEventListener("input", (e) => {
      if (e.data === " " && dash >= 0 && box.selectionStart === dash + 1) {
        // The space that's typed after it is there already.
        box.value = box.value.slice(0, dash) + box.value.slice(dash + 1);
        box.setSelectionRange(dash, dash);
      }
      dash = -1;
      if (!e.isComposing) {
        // Quotes and dashes as a word processor makes them aren't in the game's font.
        const tidy = plainMarks(box.value);
        if (tidy !== box.value) {
          const at = plainMarks(box.value.slice(0, box.selectionStart)).length;
          box.value = tidy;
          box.setSelectionRange(at, at);
          if (e.data === "—") dash = at;
        }
      }
      const parts = box.value.split(/\r?\n/);
      if (parts.length > 1) return change(lines.toSpliced(i, 1, ...parts), i + parts.length - 1, parts.at(-1).length);
      tell(lines.with(i, box.value), true);
    });
    box.addEventListener("change", () => tell(lines, false));
    box.addEventListener("keydown", (e) => {
      if (e.isComposing) return;
      const { selectionStart: from, selectionEnd: to, value } = box;
      const empty = from === to;
      if (e.key === "Enter" && !e.ctrlKey) change(lines.toSpliced(i, 1, value.slice(0, from), value.slice(to)), i + 1, 0);
      else if (e.key === "Backspace" && empty && from === 0 && i > 0) change(lines.toSpliced(i - 1, 2, lines[i - 1] + value), i - 1, lines[i - 1].length);
      else if (e.key === "Delete" && empty && from === value.length && i < lines.length - 1) change(lines.toSpliced(i, 2, value + lines[i + 1]), i, value.length);
      else if (e.key === "ArrowUp" && e.altKey && i > 0) change(moved(i, i - 1), i - 1, from);
      else if (e.key === "ArrowDown" && e.altKey && i < lines.length - 1) change(moved(i, i + 1), i + 1, from);
      else if (e.key === "ArrowUp" && empty && from === 0 && i > 0) focus(i - 1, true);
      else if (e.key === "ArrowDown" && empty && from === value.length && i < lines.length - 1) focus(i + 1);
      else return;
      e.preventDefault();
    });
    const grip = h("button.grip", { type: "button", tabIndex: -1, tip: "Drag to move", "aria-label": `Move line ${i + 1}` }, icon("grip"));
    const line = h("div.list-row", null, lines.length > 1 && grip, h("div.content", null, box), lines.length > 1 && button({ icon: "close", kind: "quiet", title: "Take out", tabIndex: -1, onclick: () => change(lines.toSpliced(i, 1), Math.max(0, i - 1)) }));
    if (lines.length > 1) dragRow(grip, line, rows, (to) => to !== i && change(moved(i, to), to));
    return line;
  };
  const moved = (from, to) => {
    const next = [...lines];
    next.splice(to, 0, ...next.splice(from, 1));
    return next;
  };
  const draw = () => fill(rows, lines.map(row));
  draw();
  let seen = false;
  const stop = bind.onchange(() => {
    if (rows.isConnected) seen = true;
    else if (seen) return stop();
    const next = bind.get();
    if (!next || JSON.stringify(next) === JSON.stringify(lines)) return;
    lines = next;
    const at = texts().indexOf(document.activeElement);
    draw();
    if (at >= 0) focus(at, true);
  });
  return { el: rows, focus };
}
