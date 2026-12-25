/**
 * Keyboard shortcuts and tooltips.
 *
 * ```js
 * shortcuts.add({ keys: "B", label: "Brush", group: "Tools", run: () => choose("brush") });
 * ```
 * Shortcuts don't run while a dialog is open. Those without Ctrl or Alt don't run while typing in a field; those
 * with one do, except where the field has its own meaning for them (Ctrl+Z, Ctrl+C, ...). "?" shows them all.
 */

import { h } from "./dom.js";
import { dialog } from "./dialogs.js";

const IS_MAC = /Mac/.test(globalThis.navigator?.platform ?? "");
const NAMES = { " ": "Space", ArrowUp: "Up", ArrowDown: "Down", ArrowLeft: "Left", ArrowRight: "Right", Escape: "Esc", Delete: "Del", PageUp: "Page Up", PageDown: "Page Down" };
/** What a key's place means on a keyboard whose letters aren't Latin. */
const PLACES = { BracketLeft: "[", BracketRight: "]", Slash: "/", Comma: ",", Period: ".", Minus: "-", Equal: "=" };
/** What a text field does itself with Ctrl held. */
const TEXT_KEYS = new Set(["A", "C", "V", "X", "Z", "Y", "Left", "Right", "Up", "Down", "Home", "End", "Backspace", "Del"]);

/**
 * The name of a key event, as shortcuts are written: "Ctrl+Shift+Z", "Del", "1", "[", "?". Letters are
 * capitals. Shift is only named if it isn't what makes the character ("?" rather than "Shift+?").
 *
 * A key counts by what's printed on it. Only where that can't be written like this, its place counts: "R" is the key right of
 * E on an Arabic keyboard too, and the digits are in the top row even if a French keyboard only makes them with Shift.
 */
export function keyName(e) {
  let key = NAMES[e.key] ?? e.key;
  const code = e.code ?? "";
  const digit = /^Digit(\d)$/.exec(code)?.[1];
  // AltGr makes characters, as Shift does: "[" on a German keyboard.
  if (key.length === 1 && e.getModifierState?.("AltGraph") && !/[\p{L}\d]/u.test(key)) return key;
  if (/^[^\u0000-\u024f]+$/u.test(key)) key = digit ?? /^Key([A-Z])$/.exec(code)?.[1] ?? (code === "Slash" && e.shiftKey ? "?" : PLACES[code]) ?? key;
  // Digits by their place, so Shift+1 is that on every keyboard.
  const shiftMakesIt = digit && e.key === digit && e.shiftKey;
  if (digit && (e.shiftKey || e.altKey || e.ctrlKey || (key.length === 1 && !/[\d+_-]/.test(key)))) key = digit;
  const isLetter = key.length === 1 && key.toLowerCase() !== key.toUpperCase();
  if (isLetter) key = key.toUpperCase();
  const makesCharacter = key.length === 1 && !isLetter && !digit;
  const parts = [];
  if (e.ctrlKey || e.metaKey) parts.push("Ctrl");
  if (e.altKey) parts.push("Alt");
  if (e.shiftKey && !makesCharacter && !shiftMakesIt) parts.push("Shift");
  return [...parts, key].join("+");
}

/** Whether an element takes typed text. */
export function takesText(el) {
  if (!el || el.disabled || el.readOnly) return false;
  if (el.isContentEditable) return true;
  if (el.tagName === "TEXTAREA") return true;
  return el.tagName === "INPUT" && !["checkbox", "radio", "range", "button", "color", "file", "submit"].includes(el.type);
}

const usesKeys = (el) => el && (el.tagName === "SELECT" || el.type === "range");

/**
 * @typedef {object} Shortcut
 * @property {string | string[]} keys one or more ways to press it; the first is shown
 * @property {string} label what it does, for the list of shortcuts; without one it isn't listed
 * @property {string} [group] a heading in that list
 * @property {(e: KeyboardEvent) => any} run give `false` to say it didn't apply, so the key does its usual thing
 * @property {() => boolean} [when] whether it applies now
 * @property {boolean} [repeat] run again while the key is held
 * @property {boolean} [inFields] also while typing in a field
 */
class Shortcuts {
  constructor() {
    /** @type {Shortcut[]} */
    this.all = [];
    this.notes = [];
    globalThis.addEventListener?.("keydown", (e) => this.press(e));
    this.add({ keys: "?", label: "Show the shortcuts", group: "General", run: () => this.show() });
  }

  /** Adds shortcuts. A later one wins over an earlier one with the same keys. @param {...Shortcut} added @returns {() => void} takes them away again */
  add(...added) {
    this.all.push(...added);
    return () => (this.all = this.all.filter((s) => !added.includes(s)));
  }

  /** Adds a line to the list for something that isn't a key: `describe("Mouse", "Right drag", "Turn the view")`. */
  describe(group, keys, label) {
    this.notes.push({ group, keys, label });
  }

  press(e) {
    if (e.defaultPrevented || e.isComposing || ["Control", "Shift", "Alt", "Meta"].includes(e.key)) return;
    if (document.querySelector("dialog[open]:modal") || document.querySelector(".menu:popover-open")) return;
    const name = keyName(e);
    const target = e.target;
    const typing = takesText(target);
    const base = name.split("+").at(-1) || "+";
    const control = /^(Ctrl|Alt)\+/.test(name);
    for (const s of [...this.all].reverse()) {
      if (![s.keys].flat().includes(name)) continue;
      if (e.repeat && !s.repeat) {
        e.preventDefault();
        return;
      }
      if (typing && !s.inFields && (!control || TEXT_KEYS.has(base))) continue;
      if (!typing && usesKeys(target) && !control) continue;
      // Space and Enter press the button that has the focus.
      if (["Space", "Enter"].includes(name) && target.closest?.("button, a, summary, [role=tab], input")) continue;
      if (s.when && !s.when()) continue;
      if (s.run(e) === false) continue;
      e.preventDefault();
      return;
    }
  }

  /** Shows the list of shortcuts. */
  show() {
    const groups = new Map();
    for (const { keys, label, group = "General" } of [...this.notes, ...this.all]) {
      if (!label) continue;
      if (!groups.has(group)) groups.set(group, new Map());
      if (!groups.get(group).has(label)) groups.get(group).set(label, [keys].flat());
    }
    // General last: what the tool does itself matters more.
    const order = [...groups].sort((a, b) => (a[0] === "General") - (b[0] === "General"));
    return dialog({
      title: "Shortcuts",
      width: 620,
      content: h(
        "div.shortcut-sheet",
        null,
        order.map(([group, lines]) =>
          h("section", null, h("h3", null, group), h("ul", null, [...lines].map(([label, keys]) => h("li", null, h("span", null, label), h("span", null, keys.slice(0, 2).map(keysToElement)))))),
        ),
      ),
      buttons: [{ label: "Close", value: undefined, kind: "primary" }],
    });
  }
}

export const shortcuts = new Shortcuts();

/** "Ctrl+S" as `<kbd>`s. */
export function keysToElement(keys) {
  const parts = keys === "+" ? ["+"] : keys.endsWith("++") ? [...keys.slice(0, -2).split("+"), "+"] : keys.split("+");
  return h("kbd", null, parts.map((p) => (IS_MAC && p === "Ctrl" ? "Cmd" : p)).join(" + "));
}

// ------------------------------------------------------------------------------------------------
// Tooltips: elements with data-tip and data-keys (see `h`)
// ------------------------------------------------------------------------------------------------

let bubble = null;
let timer = 0;
let shownFor = null;
let lastHidden = 0;

function showTip(el) {
  if (!el.isConnected) return;
  const { tip, keys } = el.dataset;
  bubble ??= document.body.appendChild(h("div.tooltip", { popover: "manual", role: "tooltip" }));
  bubble.replaceChildren(...[tip, keys && keysToElement(keys)].filter(Boolean));
  bubble.showPopover();
  shownFor = el;
  const box = el.getBoundingClientRect();
  const own = bubble.getBoundingClientRect();
  const beside = el.closest(".upright");
  let left = beside ? box.right + 8 : box.left + box.width / 2 - own.width / 2;
  let top = beside ? box.top + box.height / 2 - own.height / 2 : box.bottom + 6;
  if (top + own.height > innerHeight - 4) top = box.top - own.height - 6;
  left = Math.min(Math.max(4, left), innerWidth - own.width - 4);
  Object.assign(bubble.style, { left: `${left}px`, top: `${Math.max(4, top)}px` });
}

function hideTip() {
  clearTimeout(timer);
  if (!shownFor) return;
  shownFor = null;
  lastHidden = Date.now();
  if (bubble?.matches(":popover-open")) bubble.hidePopover();
}

if (globalThis.document) {
  const find = (target) => target.closest?.("[data-tip], [data-keys]");
  // Something new that appears under a mouse at rest isn't pointed at, until the mouse moves.
  let rest = "";
  let under = null;
  const soon = (el) => {
    // Going along a row of buttons, the next one's comes at once.
    timer = setTimeout(showTip, Date.now() - lastHidden < 300 ? 60 : 450, el);
  };
  document.addEventListener("pointerover", (e) => {
    const el = find(e.target);
    if (el === shownFor) return;
    hideTip();
    under = null;
    if (!el || e.pointerType === "touch" || e.buttons) return;
    if (`${e.screenX} ${e.screenY}` === rest) under = el;
    else soon(el);
  });
  document.addEventListener("pointermove", (e) => {
    rest = `${e.screenX} ${e.screenY}`;
    if (!under) return;
    soon(under);
    under = null;
  }, { passive: true });
  document.addEventListener("focusin", (e) => {
    hideTip();
    const el = find(e.target);
    if (el === e.target && el?.matches("button:focus-visible")) timer = setTimeout(showTip, 450, el);
  });
  for (const type of ["pointerdown", "keydown", "focusout", "wheel"]) document.addEventListener(type, hideTip, { capture: true, passive: true });
}
