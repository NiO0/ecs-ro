/**
 * The game's dialogue box, drawn as `spawn_box` in `src/npc/dialogue.rs` does, with the game's own font. Its rows are broken by
 * `wrap` (`lib/storybook/fit.js`), not by the browser, so what's seen here is what the game shows.
 */

import { fill, h } from "/shared/ui.js";
import { BOX, columns, unknownLetters, wrap } from "/lib/storybook/fit.js";

/** A row as the game shows it: an empty box for each letter that its font doesn't have. */
const shown = (text) => (unknownLetters(text).length ? [...text].map((c) => (unknownLetters(c).length ? h("span.gb-missing", { tip: "The game's font doesn't have this letter" }) : c)) : text);

/**
 * @param {object} o
 * @param {string} o.name @param {string | null} [o.title] @param {string | null} [o.portrait] a picture's address
 * @param {string[]} o.say @param {string[]} o.answers @param {boolean} [o.menu] answers under each other, rather than one button
 * @param {number} [o.selected] @param {(i: number) => void} [o.onchoose] @param {(i: number) => void} [o.onhover]
 * @returns {HTMLElement}
 */
export function gameBox({ name, title, portrait, say, answers, menu = false, selected = 0, onchoose, onhover }) {
  const fit = columns(Boolean(portrait));
  const rows = (text, width) => wrap(text, width).rows.map((row) => h("div.gb-row", null, shown(row) || "\u00a0"));
  return h(
    "div.gb",
    { role: "group", "aria-label": `${name} says` },
    portrait && h("img.gb-portrait", { src: portrait, alt: "" }),
    h(
      "div.gb-text",
      null,
      h("div.gb-name", null, h("span.gb-who", null, shown(`[${name}]`)), title && h("span.gb-title", null, shown(title))),
      h("div.gb-say", null, (say.length ? say : [""]).map((line) => rows(line, fit.text))),
      h(
        "div.gb-answers",
        { class: menu && "listed" },
        answers.map((label, i) =>
          h(
            onchoose ? "button.gb-answer" : "div.gb-answer",
            { type: onchoose ? "button" : null, tabIndex: onchoose ? -1 : null, class: i === selected && "selected", onclick: onchoose && (() => onchoose(i)), onpointermove: onhover && (() => onhover(i)) },
            rows(label, fit.answer),
          ),
        ),
      ),
      h("div.gb-hint", null, menu ? "Up / Down: choose   Enter: confirm   Esc: close" : "Enter: continue   Esc: close"),
    ),
  );
}

/** A box that's as wide as its place: smaller if it has to be, never bigger than in the game. @param {() => HTMLElement} make */
export function fittedBox(make) {
  const inner = h("div.gb-fit-inner");
  const el = h("div.gb-fit", null, inner);
  const fit = () => {
    const scale = Math.min(1, el.clientWidth / BOX.width) || 1;
    inner.style.transform = `scale(${scale})`;
    el.style.height = `${Math.ceil(inner.offsetHeight * scale)}px`;
  };
  new ResizeObserver(fit).observe(el);
  return {
    el,
    refresh() {
      fill(inner, make());
      fit();
      // Its height changes when the portrait has loaded.
      inner.querySelector("img")?.addEventListener("load", fit, { once: true });
    },
  };
}
