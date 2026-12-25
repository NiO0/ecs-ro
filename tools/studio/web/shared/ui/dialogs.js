/** Dialogs, questions, messages, menus and the picker. */

import { button, fill, h, thumb } from "./dom.js";
import { icon } from "./icons.js";

/**
 * Shows a dialog and waits for the answer. Escape, the x and a button without `value` give undefined.
 * @param {object} o
 * @param {string} o.title
 * @param {string | (string | {list: string[]} | Node)[]} [o.message] paragraphs; `list` is for file names
 * @param {Node | Node[] | {el: Node}} [o.content] put your fields here
 * @param {{label: string, value?: any, kind?: string, title?: string, check?: () => any}[]} [o.buttons] from left to
 *   right; the `primary` one also answers Enter. `value` may be a function, asked when it's pressed. `check` can
 *   give `false` to keep the dialog open.
 * @param {"warning" | "error"} [o.icon]
 * @param {number} [o.width] in pixels
 * @param {string} [o.class]
 * @param {(close: (value?: any) => void, el: HTMLDialogElement) => void} [o.onopen]
 * @returns {Promise<any>}
 */
export function dialog({ title, message, content, buttons = [{ label: "OK", value: true, kind: "primary" }], icon: iconName, width, class: className, onopen }) {
  return new Promise((resolve) => {
    let answer;
    const close = (value) => {
      answer = value;
      el.close();
    };
    const press = ({ value, check }) => {
      if (check && check() === false) return;
      close(typeof value === "function" ? value() : value);
    };
    const main = buttons.find((b) => b.kind?.includes("primary"));
    const paragraphs = [message].flat().filter(Boolean).map((m) => (m instanceof Node ? m : typeof m === "string" ? h("p", null, m) : h("div.files", null, m.list.map((line) => h("div", null, line)))));
    const el = h(
      "dialog.dialog",
      { class: className, "aria-label": title, style: width ? { "--width": `${width}px` } : null },
      h("header", null, iconName && icon(iconName, iconName), h("h2", null, title), button({ icon: "close", title: "Close", keys: "Esc", kind: "quiet", tabIndex: -1, onclick: () => close() })),
      h("div.dialog-body", null, paragraphs, content),
      buttons.length > 0 && h("footer", null, buttons.map((b) => button({ label: b.label, title: b.title, kind: b.kind, onclick: () => press(b) }))),
    );
    el.addEventListener("keydown", (e) => {
      if (e.key !== "Enter" || !main || e.isComposing || e.defaultPrevented || e.target.closest("textarea, button, select, a")) return;
      e.preventDefault();
      e.target.blur?.(); // so a field gives its last value
      press(main);
    });
    // A press beside the dialog closes it, but not one that began inside, such as selecting text.
    let outside = false;
    el.addEventListener("pointerdown", (e) => (outside = e.target === el));
    el.addEventListener("click", (e) => outside && e.target === el && !el.querySelector(".input, .select, .textarea") && close());
    el.addEventListener("close", () => {
      el.remove();
      resolve(answer);
    });
    document.body.append(el);
    el.showModal();
    const first = el.querySelector("[autofocus], .dialog-body :is(input, textarea, select)") ?? el.querySelector("footer .primary") ?? el.querySelector("footer .button");
    first?.focus();
    first?.select?.();
    onopen?.(close, el);
  });
}

/**
 * Asks yes or no.
 * @param {{title: string, message?: string | any[], yes?: string, no?: string, danger?: boolean}} o `danger`: it can't be undone
 * @returns {Promise<boolean>}
 */
export const confirm = async ({ title, message, yes = "OK", no = "Cancel", danger = false }) =>
  (await dialog({ title, message, icon: danger ? "warning" : undefined, buttons: [{ label: no, value: false, kind: "" }, { label: yes, value: true, kind: danger ? "danger" : "primary" }] })) === true;

/**
 * Asks for a line of text, such as a name.
 * @param {object} o
 * @param {string} o.title @param {string} [o.label] @param {string} [o.value] @param {string} [o.yes] the button
 * @param {string} [o.placeholder] @param {string} [o.help]
 * @param {(text: string) => string | null | undefined | false} [o.check] what's wrong with it, if anything
 * @param {(text: string) => string} [o.tidy] changes what's typed, such as `fileId`
 * @returns {Promise<string | undefined>}
 */
export function ask({ title, label = "Name", value = "", yes = "OK", placeholder, help, check, tidy = (t) => t }) {
  const input = h("input.input", { value, placeholder, "aria-label": label, autofocus: true, spellcheck: false });
  const wrong = h("div.field-error", { role: "alert" });
  const problem = () => {
    const text = tidy(input.value.trim());
    return !text ? "Type something first." : check?.(text) || "";
  };
  input.addEventListener("input", () => (wrong.textContent = input.value ? problem() : ""));
  return dialog({
    title,
    width: 400,
    content: h("div", null, h("div.field.wide", null, h("div.field-label", null, label), h("div.field-control", null, input), help && h("div.field-help", null, help), wrong)),
    buttons: [
      { label: "Cancel" },
      {
        label: yes,
        kind: "primary",
        value: () => tidy(input.value.trim()),
        check() {
          wrong.textContent = problem();
          if (!wrong.textContent) return true;
          input.focus();
          return false;
        },
      },
    ],
  });
}

/** Makes a file name's id of what someone typed: "Old Mill!" → "old_mill". */
export const fileId = (text) =>
  text
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 48);

// ------------------------------------------------------------------------------------------------
// Messages
// ------------------------------------------------------------------------------------------------

let toasts = null;

/**
 * Shows a message in the corner for a while; errors stay until they're closed.
 * @param {string} text
 * @param {{kind?: "good" | "info" | "warning" | "error", title?: string, time?: number, action?: {label: string, run: () => void}}} [options]
 *   `time` in milliseconds, 0 to stay
 * @returns {() => void} closes it
 */
export function toast(text, { kind = "good", title, time = kind === "error" ? 0 : 4000, action } = {}) {
  toasts ??= document.body.appendChild(h("div.toasts", { popover: "manual", role: "status", "aria-live": "polite" }));
  const same = [...toasts.children].find((t) => t.dataset.text === `${title}|${text}`);
  same?.remove();
  const close = () => el.remove();
  const el = h(
    "div.toast",
    { class: kind, dataset: { text: `${title}|${text}` } },
    icon({ good: "check", info: "info", warning: "warning", error: "error" }[kind]),
    h("div.text", null, title && h("b", null, title), text),
    action && button({ label: action.label, onclick: () => (close(), action.run()) }),
    button({ icon: "close", kind: "quiet", "aria-label": "Close", onclick: close }),
  );
  toasts.append(el);
  while (toasts.children.length > 4) toasts.firstChild.remove();
  // Shown again, it comes in front of a dialog opened since.
  if (toasts.matches(":popover-open")) toasts.hidePopover();
  toasts.showPopover();
  if (time) {
    let left = setTimeout(close, time);
    el.addEventListener("pointerenter", () => clearTimeout(left));
    el.addEventListener("pointerleave", () => (left = setTimeout(close, 1500)));
  }
  return close;
}

// ------------------------------------------------------------------------------------------------
// Menus
// ------------------------------------------------------------------------------------------------

/**
 * @typedef {{label: string, icon?: string, keys?: string, run: () => void, disabled?: boolean, danger?: boolean, checked?: boolean}} MenuItem
 */

/**
 * Opens a menu: a context menu at the pointer (give the event) or one under a button (give the element).
 * @param {MouseEvent | HTMLElement | {x: number, y: number}} at
 * @param {(MenuItem | "-" | {heading: string} | null | false)[]} items "-" is a line; empty ones are left out
 */
export function menu(at, items) {
  at.preventDefault?.();
  document.querySelector(".menu:popover-open")?.hidePopover();
  const before = document.activeElement;
  const el = h(
    "div.menu",
    { popover: "auto", role: "menu" },
    items.filter(Boolean).map((item) => {
      if (item === "-") return h("hr", { role: "separator" });
      if (item.heading) return h("div.menu-heading", null, item.heading);
      const run = () => {
        el.hidePopover();
        item.run();
      };
      return h(
        "button.menu-item",
        { type: "button", role: item.checked === undefined ? "menuitem" : "menuitemcheckbox", "aria-checked": item.checked === undefined ? null : String(item.checked), class: item.danger && "danger", disabled: item.disabled, onclick: run },
        item.checked ? icon("check") : item.icon ? icon(item.icon) : h("span.icon"),
        h("span.label", null, item.label),
        item.keys && h("span.keys", null, item.keys.replaceAll("+", " + ")),
      );
    }),
  );
  el.addEventListener("toggle", (e) => {
    if (e.newState !== "closed") return;
    el.remove();
    if (document.activeElement === document.body || !document.activeElement) before?.focus?.();
    if (at instanceof HTMLElement) at.setAttribute("aria-expanded", "false");
  });
  el.addEventListener("keydown", (e) => {
    const all = [...el.querySelectorAll(".menu-item:not(:disabled)")];
    const now = all.indexOf(document.activeElement);
    const to = { ArrowDown: (now + 1) % all.length, ArrowUp: (now - 1 + all.length) % all.length, Home: 0, End: all.length - 1 }[e.key];
    if (to !== undefined) all[to]?.focus();
    else if (e.key === "Tab") el.hidePopover();
    else if (e.key.length === 1 && e.key !== " ") all.find((b, i) => i > now && b.textContent.toLowerCase().startsWith(e.key.toLowerCase()))?.focus();
    else return;
    e.preventDefault();
    e.stopPropagation();
  });
  el.addEventListener("contextmenu", (e) => e.preventDefault());
  // Everything outside an open dialog can't be pressed, so the menu goes inside.
  ([...document.querySelectorAll("dialog[open]:modal")].at(-1) ?? document.body).append(el);
  el.showPopover();
  const box = at instanceof HTMLElement ? at.getBoundingClientRect() : null;
  const own = el.getBoundingClientRect();
  let left = box ? box.left : (at.clientX ?? at.x);
  let top = box ? box.bottom + 4 : (at.clientY ?? at.y);
  if (box && left + own.width > innerWidth - 8) left = box.right - own.width;
  if (top + own.height > innerHeight - 8) top = Math.max(8, box ? box.top - own.height - 4 : innerHeight - 8 - own.height);
  Object.assign(el.style, { left: `${Math.max(8, Math.min(left, innerWidth - own.width - 8))}px`, top: `${top}px` });
  if (box) at.setAttribute("aria-expanded", "true");
  el.querySelector(".menu-item:not(:disabled)")?.focus();
}

// ------------------------------------------------------------------------------------------------
// Picker
// ------------------------------------------------------------------------------------------------

/**
 * Something to pick. Catalog entries work as they are: `ref` is given back, and their picture is found.
 * @typedef {object} PickItem
 * @property {string} id
 * @property {any} [ref] what picking it gives; `id` if missing
 * @property {string} [name] @property {string} [detail] a second line
 * @property {import("./dom.js").ThumbSource} [thumb]
 * @property {string} [group] a filter above the list @property {string[]} [tags] also found by searching
 * @property {string} [error]
 */

/**
 * Lets the person pick one of many, with a search box and thumbnails.
 * @param {object} o
 * @param {string} o.title
 * @param {PickItem[] | Promise<PickItem[]>} o.items
 * @param {any} [o.value] what's picked now
 * @param {string} [o.none] offers "nothing" by this name, which gives null
 * @param {boolean} [o.asList] rows instead of cards, for things without pictures
 * @param {boolean} [o.thumbs] `false`: no pictures at all
 * @param {number} [o.card] the least width of a card, in pixels
 * @param {(item: PickItem) => string} [o.detail] the second line, if items have none
 * @param {{label: string, icon?: string, value: any}} [o.extra] one more button, such as "New..."
 * @returns {Promise<any>} the item's `ref`, null for none, undefined if they changed their mind
 */
export async function pick({ title, items: given, value, none, asList = false, thumbs = true, card, detail, extra }) {
  const items = await given;
  const key = (item) => (item.ref !== undefined ? item.ref : item.id);
  const all = [...(none ? [{ id: "", ref: null, name: none, thumb: { icon: "close" }, always: true }] : []), ...items];
  const groups = [...new Set(items.map((i) => i.group).filter(Boolean))];
  let group = null;
  let active = Math.max(0, all.findIndex((i) => key(i) === (value ?? null)));
  let shown = [];

  return dialog({
    title,
    class: `picker ${asList ? "as-list" : ""}`,
    width: asList ? 520 : 760,
    buttons: [],
    onopen(close, el) {
      const search = h("input.input", { type: "search", placeholder: `Search ${items.length}`, "aria-label": "Search", spellcheck: false });
      const chips = h("div.picker-groups", null);
      const grid = h("div.picker-grid", { role: "listbox", "aria-label": title, style: card ? { "--card": `${card}px` } : null });
      const bar = h("div.picker-bar", null, h("div.row", null, h("div.search-box.grow", null, icon("search"), search), extra && button({ label: extra.label, icon: extra.icon ?? "plus", onclick: () => close(extra.value) })), groups.length > 1 && chips);
      const body = el.querySelector(".dialog-body");
      body.before(bar);

      const cards = new Map();
      const cardOf = (item) => {
        if (!cards.has(item)) {
          const line = item.error ? "Broken file" : (item.detail ?? detail?.(item) ?? "");
          cards.set(
            item,
            h(
              "div.picker-card",
              { role: "option", class: item.error && "broken", tip: item.error, "aria-selected": String(key(item) === (value ?? null)), onclick: () => close(key(item)) },
              thumbs && thumb(item),
              h("span.name", null, item.name ?? item.id),
              line && h("span.detail", null, line),
            ),
          );
        }
        return cards.get(item);
      };
      const mark = (to) => {
        cards.get(shown[active])?.classList.remove("active");
        active = Math.max(0, Math.min(to, shown.length - 1));
        cards.get(shown[active])?.classList.add("active");
        cards.get(shown[active])?.scrollIntoView({ block: "nearest" });
      };
      const show = () => {
        const words = search.value.toLowerCase().split(/\s+/).filter(Boolean);
        const matches = (item) => {
          const text = [item.name, item.id, item.detail, item.group, ...(item.tags ?? [])].join(" ").toLowerCase();
          return words.every((w) => text.includes(w));
        };
        const last = shown[active];
        shown = all.filter((i) => (item(i, words) || matches(i)) && (!group || i.group === group || i.always));
        // Enter takes the first, so whoever is called that comes before those who only have to do with it.
        const rank = (i) => {
          const name = (i.name ?? i.id).toLowerCase();
          return name.startsWith(words.join(" ")) ? 0 : words.every((w) => name.includes(w)) ? 1 : 2;
        };
        if (words.length) shown.sort((a, b) => rank(a) - rank(b));
        fill(grid, shown.map(cardOf));
        if (!shown.length) fill(grid, h("p.dim", { style: { padding: "20px 8px" } }, "Nothing matches."));
        const keep = shown.indexOf(last);
        mark(words.length ? shown.findIndex((i) => !i.always) : Math.max(0, keep));
      };
      const item = (i, words) => i.always && !words.length;
      const showGroups = () =>
        fill(chips, [null, ...groups].map((g) => button({ label: g ?? "All", pressed: g === group, onclick: () => ((group = g), showGroups(), show(), search.focus()) })));
      const columns = () => (asList ? 1 : getComputedStyle(grid).gridTemplateColumns.split(" ").length);

      search.addEventListener("input", show);
      el.addEventListener("keydown", (e) => {
        if (e.target !== search) return;
        const step = { ArrowDown: columns(), ArrowUp: -columns(), PageDown: columns() * 4, PageUp: -columns() * 4 }[e.key] ?? (asList || search.value ? undefined : { ArrowRight: 1, ArrowLeft: -1 }[e.key]);
        if (step !== undefined) mark(active + step);
        else if (e.key === "Enter" && shown[active]) close(key(shown[active]));
        else if (e.key === "Escape") close(); // a search box would only empty itself
        else return;
        e.preventDefault();
      });
      body.append(grid);
      showGroups();
      shown = all;
      const start = active;
      show();
      mark(start);
      search.focus();
    },
  });
}
