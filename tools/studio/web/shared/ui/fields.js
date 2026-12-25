/**
 * Fields to edit values with: `fields.text`, `number`, `slider`, `checkbox`, `select`, `colour`, `numbers`, `cell`, `list`,
 * `pick`, `custom`.
 *
 * Give each either `value` and `onchange(value, live)`, or `bind` (from `ModelHistory.bind`), which does undo and keeps the
 * field up to date by itself. `live` is true while the value is still being typed or dragged, and false when it's
 * settled: use it to end the undo step, or to put off heavy work.
 *
 * Each gives a {@link Field}. Put it (or its `el`) into the page; fields under each other line up.
 */

import { button, drag, fill, h, keepFocus, thumb } from "./dom.js";
import { icon } from "./icons.js";
import { pick as openPicker } from "./dialogs.js";

/**
 * What every field takes.
 * @typedef {object} FieldOptions
 * @property {string} [label] @property {string} [help] a line under it
 * @property {string} [tip] an explanation when pointing at the label
 * @property {any} [value] @property {(value: any, live: boolean) => void} [onchange]
 * @property {{get: () => any, set: (value: any, live: boolean) => void, onchange: (listener: () => void) => () => void}} [bind]
 * @property {boolean} [wide] the label above it rather than beside it
 * @property {boolean} [disabled]
 * @property {(value: any) => string | null | undefined | false} [check] what's wrong with a value, if anything
 */
/**
 * @typedef {object} Field
 * @property {HTMLElement} el
 * @property {any} value reading gives what it shows; writing shows another value without telling `onchange`
 * @property {(message: string | null) => void} error shows what's wrong under the field
 * @property {() => void} focus
 * @property {(on: boolean) => void} disable
 */

let ids = 0;
const same = (a, b) => a === b || (typeof a === "object" && typeof b === "object" && JSON.stringify(a) === JSON.stringify(b));

/**
 * Builds a field around a control.
 * @param {FieldOptions} o
 * @param {(tell: (value: any, live?: boolean) => void) => {control: any, show: (value: any) => void, focus?: HTMLElement, inline?: boolean, busy?: () => boolean}} make
 *   `show` puts a value into the control; `tell` says the person changed it; `focus` is what the label belongs to
 * @returns {Field}
 */
function field({ label, help, tip, value, onchange, bind, wide, disabled, check, class: className }, make) {
  let now = bind ? bind.get() : value;
  const tell = (next, live = false) => {
    now = next;
    if (check) error(check(next) || null);
    if (bind) bind.set(next, live);
    onchange?.(next, live);
  };
  const made = make(tell);
  const wrong = h("div.field-error", { role: "alert", hidden: true });
  const error = (message) => {
    wrong.textContent = message ?? "";
    wrong.hidden = !message;
    el.classList.toggle("invalid", Boolean(message));
  };
  const show = (next) => {
    now = next;
    if (next !== undefined) made.show(next);
    if (check && next !== undefined) error(check(next) || null);
  };
  const id = `field${++ids}`;
  if (made.focus) made.focus.id ||= id;
  const name = label && h("label.field-label", { htmlFor: made.focus?.id, tip }, label);
  const el = h(
    "div.field",
    { class: [className, (wide || !label) && "wide"] },
    name,
    h("div.field-control", null, made.control),
    help && h("div.field-help", null, help),
    wrong,
  );
  made.label?.(name);
  if (!label && tip) made.focus?.setAttribute("aria-label", tip);
  const disable = (on) => el.querySelectorAll("input, select, textarea, button").forEach((c) => (c.disabled = on));
  show(now);
  if (disabled) disable(true);

  if (bind) {
    let seen = false;
    const stop = bind.onchange(() => {
      // Fields that were taken out of the page don't need to follow any more.
      if (el.isConnected) seen = true;
      else if (seen) return stop();
      const next = bind.get();
      if (next !== undefined && !same(next, now) && !made.busy?.()) show(next);
    });
  }
  return {
    el,
    get value() {
      return now;
    },
    set value(next) {
      show(next);
    },
    error,
    disable,
    focus: () => made.focus?.focus(),
  };
}

// ------------------------------------------------------------------------------------------------
// Text
// ------------------------------------------------------------------------------------------------

/**
 * @param {FieldOptions & {placeholder?: string, multiline?: boolean, rows?: number, suggestions?: string[], tidy?: (text: string) => string, mono?: boolean, maxLength?: number}} o
 *   `tidy` changes what was typed once it's settled; `suggestions` are offered while typing
 */
function text({ placeholder, multiline, rows, suggestions, tidy = (t) => t, mono, maxLength, ...o }) {
  return field(o, (tell) => {
    const input = multiline
      ? h("textarea.textarea", { placeholder, rows: rows ?? 3, class: mono && "mono", maxLength })
      : h("input.input", { type: "text", placeholder, class: mono && "mono", spellcheck: !mono, autocomplete: "off", maxLength });
    let settled;
    const settle = () => {
      const next = tidy(input.value);
      if (next !== input.value) input.value = next;
      if (next !== settled) tell((settled = next), false);
    };
    input.addEventListener("input", () => tell(input.value, true));
    input.addEventListener("change", settle);
    if (!multiline) input.addEventListener("keydown", (e) => e.key === "Enter" && !e.isComposing && settle());
    let list = null;
    if (suggestions?.length) {
      list = h("datalist", { id: `list${++ids}` }, suggestions.map((s) => h("option", { value: s })));
      input.setAttribute("list", list.id);
    }
    return {
      control: list ? [input, list] : input,
      focus: input,
      show: (v) => {
        settled = v ?? "";
        if (input.value !== settled) input.value = settled;
      },
    };
  });
}

// ------------------------------------------------------------------------------------------------
// Numbers
// ------------------------------------------------------------------------------------------------

const tidyNumber = (n) => String(Number(n.toFixed(6)));

/** One box for a number: arrow keys step (Shift x10, Alt x0.1), and its name can be dragged sideways. */
function numberBox({ min = -Infinity, max = Infinity, step = 1, unit, axis, placeholder, optional }, tell) {
  const input = h("input.input", { type: "text", inputMode: "decimal", autocomplete: "off", spellcheck: false, placeholder });
  const digits = Math.max(0, (String(step).split(".")[1] ?? "").length);
  const whole = Number.isInteger(step);
  const limit = (n, by = step) => {
    const places = Math.max(digits, by < step ? digits + 1 : 0);
    const round = whole ? Math.round(n) : Number(n.toFixed(Math.max(places, 0)));
    return Math.min(max, Math.max(min, round));
  };
  let now = null;
  const show = (n) => {
    now = n ?? null;
    const next = n === null || n === undefined ? "" : tidyNumber(n);
    if (input.value !== next) input.value = next;
  };
  const read = () => {
    const typed = input.value.trim().replace(",", ".");
    if (!typed) return optional ? null : undefined;
    const n = Number(typed);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, whole ? Math.round(n) : n)) : undefined;
  };
  input.addEventListener("input", () => {
    const n = read();
    input.classList.toggle("bad", n === undefined);
    // While typing "-" or "12" on the way to "120", only what's already a good number counts.
    if (n !== undefined && n !== now) tell((now = n), true);
  });
  const settle = () => {
    const n = read();
    show(n === undefined ? now : n);
    tell(now, false);
  };
  input.addEventListener("change", settle);
  input.addEventListener("focus", () => input.select());
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") settle();
    const way = { ArrowUp: 1, ArrowDown: -1 }[e.key];
    if (!way || input.disabled) return;
    e.preventDefault();
    const by = e.shiftKey ? step * 10 : e.altKey && !whole ? step / 10 : step;
    show(limit((now ?? 0) + way * by, by));
    tell(now, true);
  });
  input.addEventListener("keyup", (e) => ["ArrowUp", "ArrowDown"].includes(e.key) && tell(now, false));

  const scrub = (handle) =>
    drag(handle, {
      threshold: 3,
      start: (e) => (input.disabled ? false : (e.preventDefault(), now ?? 0)),
      move: (e, { dx, data }) => {
        const n = limit(data + Math.round(dx / 4) * step * (e.shiftKey ? 10 : 1));
        if (n === now) return;
        show(n);
        tell(n, true);
      },
      end: (e, { moved, cancelled, data }) => {
        if (!moved) return cancelled ? undefined : input.focus();
        if (cancelled) show(data);
        tell(now, false);
      },
    });
  const letter = axis && h("span.axis", { "aria-hidden": "true" }, axis);
  if (letter) scrub(letter);
  const box = h("div.unit-box", { class: [axis && "has-axis", unit && "has-unit"], style: unit ? { "--unit": unit.length } : null }, letter, input, unit && h("span.unit", null, unit));
  return { box, input, show, scrub };
}

/**
 * A number. Its label can be dragged sideways to change it.
 * @param {FieldOptions & {min?: number, max?: number, step?: number, unit?: string, optional?: boolean, placeholder?: string}} o
 *   whole numbers if `step` is (the default is 1); `optional`: may be empty, which is null
 */
function number({ min, max, step, unit, optional, placeholder, ...o }) {
  return field(o, (tell) => {
    const { box, input, show, scrub } = numberBox({ min, max, step, unit, optional, placeholder }, tell);
    return {
      control: box,
      focus: input,
      show,
      label: (label) => {
        if (!label) return;
        label.classList.add("scrub");
        scrub(label);
      },
    };
  });
}

/** A number on a slider, with a box to type it. @param {FieldOptions & {min: number, max: number, step?: number, unit?: string}} o */
function slider({ min, max, step = 1, unit, ...o }) {
  return field(o, (tell) => {
    const paint = (v) => range.style.setProperty("--at", `${((v - min) / (max - min || 1)) * 100}%`);
    const range = h("input.slider", { type: "range", min, max, step });
    const box = numberBox({ min, max, step, unit }, (v, live) => {
      range.value = v;
      paint(v);
      tell(v, live);
    });
    const slide = (live) => () => {
      const v = Number(range.value);
      box.show(v);
      paint(v);
      tell(v, live);
    };
    range.addEventListener("input", slide(true));
    range.addEventListener("change", slide(false));
    box.input.setAttribute("aria-label", o.label ?? "");
    return {
      control: [range, box.box],
      focus: range,
      show: (v) => {
        range.value = v;
        paint(v);
        box.show(v);
      },
    };
  });
}

/**
 * Several numbers in a row, as a list: a size, a place.
 * @param {FieldOptions & {names: string[], min?: number | number[], max?: number | number[], step?: number, unit?: string, after?: any}} o
 *   `after` goes behind the boxes, such as a button to choose on the map
 */
function numbers({ names, min, max, step, unit, after, ...o }) {
  return field(o, (tell) => {
    let now = names.map(() => 0);
    const boxes = names.map((name, i) => {
      const box = numberBox({ min: [min].flat()[i] ?? [min].flat()[0], max: [max].flat()[i] ?? [max].flat()[0], step, unit, axis: name }, (v, live) => {
        now = now.with(i, v);
        tell(now, live);
      });
      box.input.setAttribute("aria-label", `${o.label ?? ""} ${name}`.trim());
      return box;
    });
    return {
      control: [boxes.map((b) => b.box), after],
      focus: boxes[0].input,
      show: (v) => {
        now = [...v];
        boxes.forEach((b, i) => b.show(v[i]));
      },
    };
  });
}

/**
 * A cell of the map, `[x, z]`.
 * @param {FieldOptions & {onpick?: () => any}} o `onpick` adds a button to choose the cell on the map
 */
const cell = ({ onpick, ...o }) =>
  numbers({ names: ["x", "z"], step: 1, after: onpick && button({ icon: "target", title: "Choose it on the map", onclick: () => void onpick() }), ...o });

// ------------------------------------------------------------------------------------------------
// Choices
// ------------------------------------------------------------------------------------------------

/** @param {FieldOptions & {text?: string}} o `text` stands beside the box; with a `label` too, that is on the left as usual */
function checkbox({ text: beside, ...o }) {
  return field({ ...o, wide: !o.label }, (tell) => {
    const input = h("input", { type: "checkbox", onchange: () => tell(input.checked, false) });
    return { control: h("label.check", null, input, beside ?? ""), focus: input, show: (v) => (input.checked = Boolean(v)) };
  });
}

/**
 * One of a few.
 * @param {FieldOptions & {options: (string | {value: any, label: string, group?: string, disabled?: boolean})[], none?: string}} o
 *   values may be anything; `none` offers null by that name. A value that isn't among them is shown as missing, and kept.
 */
function select({ options, none, ...o }) {
  return field(o, (tell) => {
    const all = [...(none === undefined ? [] : [{ value: null, label: none }]), ...options.map((x) => (typeof x === "object" && x !== null ? x : { value: x, label: String(x) }))];
    const box = h("select.select");
    const groups = new Map();
    all.forEach((option, i) => {
      const el = h("option", { value: i, disabled: option.disabled }, option.label);
      if (!option.group) return box.append(el);
      if (!groups.has(option.group)) box.append(groups.set(option.group, h("optgroup", { label: option.group })).get(option.group));
      groups.get(option.group).append(el);
    });
    box.addEventListener("change", () => {
      // Neither the missing value nor "nothing chosen" (an empty value) is one of the options.
      const option = all[box.value];
      if (option) tell(option.value, false);
    });
    return {
      control: box,
      focus: box,
      show: (v) => {
        box.querySelector("[value=missing]")?.remove();
        const i = all.findIndex((option) => same(option.value, v));
        if (i < 0) box.prepend(h("option", { value: "missing" }, `${v ?? "nothing"} (missing)`));
        box.value = i < 0 ? "missing" : String(i);
      },
    };
  });
}

/** Buttons side by side, of which one is chosen. @param {FieldOptions & {options: {value: any, label?: string, icon?: string, title?: string, keys?: string}[]}} o */
function choice({ options, ...o }) {
  return field(o, (tell) => {
    const buttons = options.map(({ value, ...rest }) => {
      const el = button({ ...rest, onclick: () => (show(value), tell(value, false)) });
      el.setAttribute("role", "radio");
      return el;
    });
    const show = (v) => buttons.forEach((b, i) => {
      const on = same(options[i].value, v);
      b.setAttribute("aria-checked", on);
      b.tabIndex = on ? 0 : -1;
    });
    const group = h("div.group", { role: "radiogroup", "aria-label": o.label }, buttons);
    group.addEventListener("keydown", (e) => {
      const way = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
      if (!way) return;
      e.preventDefault();
      const next = buttons[(buttons.indexOf(document.activeElement) + way + buttons.length) % buttons.length];
      next.focus();
      next.click();
    });
    return { control: group, focus: null, show };
  });
}

/**
 * One of many, chosen in a dialog with a search box and thumbnails (see `pick`).
 * @param {FieldOptions & {items: import("./dialogs.js").PickItem[] | (() => import("./dialogs.js").PickItem[] | Promise<import("./dialogs.js").PickItem[]>), none?: string, title?: string, asList?: boolean, thumbs?: boolean, detail?: (item: any) => string, extra?: object, onopen?: (value: any) => void}} o
 *   `none` allows nothing (null), by that name; `onopen` adds a button that goes to what's picked
 */
function pick({ items, none, title, asList, thumbs = true, detail, extra, onopen, ...o }) {
  return field(o, (tell) => {
    let now = null;
    const list = () => (typeof items === "function" ? items() : items);
    const main = h("button.pick-field", {
      type: "button",
      onclick: async () => {
        const chosen = await openPicker({ title: title ?? `Choose: ${o.label ?? ""}`.trim(), items: list(), value: now, none, asList, thumbs, detail, extra });
        if (chosen === undefined) return;
        show(chosen);
        tell(chosen, false);
      },
    });
    const go = onopen && button({ icon: "arrow-right", kind: "quiet", title: "Go to it", onclick: () => void onopen(now) });
    const show = async (v) => {
      now = v ?? null;
      const known = await list();
      if (now !== (v ?? null)) return;
      // Something else than the items (`extra`) goes by its own words, until whoever asked puts a value in its place.
      const item = extra && now === extra.value ? { name: extra.label, icon: "plus" } : known.find((i) => (i.ref ?? i.id) === now);
      main.classList.toggle("missing", now !== null && !item);
      if (go) go.disabled = !item || now === extra?.value;
      if (now === null) fill(main, h("span.none.grow", null, none ?? "Choose..."), icon("chevron-down"));
      else fill(main, thumbs && thumb(item ?? { icon: "warning" }), h("span.name.grow.cut", null, item ? (item.name ?? item.id) : `${now} (missing)`), icon("chevron-down"));
    };
    return { control: [main, go], focus: main, show };
  });
}

// ------------------------------------------------------------------------------------------------
// Colour
// ------------------------------------------------------------------------------------------------

const toHex = (rgb) => `#${rgb.map((c) => Math.round(Math.min(1, Math.max(0, c)) * 255).toString(16).padStart(2, "0")).join("")}`;
const fromHex = (hex) => [1, 3, 5].map((i) => Number((parseInt(hex.slice(i, i + 2), 16) / 255).toFixed(3)));

/**
 * @param {FieldOptions & {as?: "hex" | "unit", swatches?: string[]}} o `hex`: "#ffcc88" (the default); `unit`: three numbers from 0
 *   to 1, as the game's files have them. `swatches` (hex) are offered under it.
 */
function colour({ as = "hex", swatches, ...o }) {
  return field(o, (tell) => {
    const give = (hex, live) => tell(as === "unit" ? fromHex(hex) : hex, live);
    const well = h("input", { type: "color", "aria-label": `${o.label ?? "Colour"}: choose` });
    const code = h("input.input.mono", { type: "text", maxLength: 7, spellcheck: false });
    const show = (hex) => {
      well.value = hex;
      code.value = hex;
      chips?.forEach((c) => c.setAttribute("aria-pressed", c.dataset.colour === hex));
    };
    const chips = swatches?.map((s) => h("button.swatch", { type: "button", style: { background: s }, dataset: { colour: s }, tip: s, "aria-label": s, onclick: () => (show(s), give(s, false)) }));
    well.addEventListener("input", () => (show(well.value), give(well.value, true)));
    well.addEventListener("change", () => give(well.value, false));
    code.addEventListener("change", () => {
      const typed = code.value.trim().toLowerCase().replace(/^#?/, "#").replace(/^#(.)(.)(.)$/, "#$1$1$2$2$3$3");
      const good = /^#[0-9a-f]{6}$/.test(typed);
      show(good ? typed : well.value);
      if (good) give(typed, false);
    });
    return {
      control: h("div.stack", { style: { gap: "6px", width: "100%" } }, h("div.colour", null, well, code), chips && h("div.swatches", null, chips)),
      focus: code,
      show: (v) => show(as === "unit" ? toHex(v) : v),
    };
  });
}

// ------------------------------------------------------------------------------------------------
// Lists
// ------------------------------------------------------------------------------------------------

/**
 * A list whose rows can be added, taken out and dragged into another order.
 *
 * Without `row` it's a list of texts. With it, `row(value, change, index)` makes what's in a row: a field or an element. Call
 * `change(newValue, live)` when it's edited. Rows are made again only when something else changes the list.
 * @param {FieldOptions & {row?: (value: any, change: (value: any, live?: boolean) => void, index: number) => any, make?: () => any, add?: string, nothing?: string, cards?: boolean, max?: number, multiline?: boolean, placeholder?: string, first?: string}} o
 *   `make` gives a new row's value (a promise too; undefined adds none), `add` is the button's text (`""`: no button), `nothing`
 *   stands there while the list is empty, `cards` draws a frame around each row, `first` (a CSS selector) is what the keyboard goes to in a new row
 */
function list({ row, make = () => "", add = "Add", nothing, cards, max = Infinity, multiline, placeholder, first = ":is(input, textarea, select, button)", ...o }) {
  return field({ ...o, wide: o.wide ?? true }, (tell) => {
    let values = [];
    let mine = false; // the change came from a row, which shows it already
    const rows = h("div.list-field", null);
    const change = (next, live = false) => {
      mine = live || mine;
      values = next;
      tell(next, live);
      mine = false;
    };
    const textRow = (value, set, i) => {
      const input = multiline
        ? h("textarea.textarea", { rows: 2, placeholder, value, "aria-label": `${o.label ?? "Line"} ${i + 1}` })
        : h("input.input", { type: "text", placeholder, value, "aria-label": `${o.label ?? "Line"} ${i + 1}` });
      input.addEventListener("input", () => set(input.value, true));
      input.addEventListener("change", () => set(input.value, false));
      if (!multiline) {
        input.addEventListener("keydown", (e) => {
          if (e.key === "Enter" && add && values.length < max) insert(i + 1);
          else if (e.key === "Backspace" && !input.value && values.length > 1) take(i, Math.max(0, i - 1));
          else return;
          e.preventDefault();
        });
      }
      return input;
    };
    const focusRow = (i) => rows.children[i]?.querySelector(`.content ${first}`)?.focus();
    const insert = async (at) => {
      const value = await make();
      if (value === undefined) return;
      change(values.toSpliced(at, 0, value));
      draw();
      focusRow(at);
    };
    const take = (i, focus) => {
      change(values.toSpliced(i, 1));
      keepFocus(rows, draw);
      if (focus !== undefined) focusRow(focus);
    };
    const draw = () => {
      fill(
        rows,
        values.map((value, i) => {
          const set = (next, live = false) => change(values.with(i, next), live);
          const grip = h("button.grip", { type: "button", "aria-label": `Move row ${i + 1}: Alt and the arrow keys`, tip: "Drag to move" }, icon("grip"));
          const line = h(
            "div.list-row",
            { class: cards && "card" },
            values.length > 1 && grip,
            h("div.content", null, (row ?? textRow)(value, set, i)),
            button({ icon: "close", kind: "quiet", title: "Take out", onclick: () => take(i) }),
          );
          const moveTo = (to) => {
            const next = [...values];
            next.splice(to, 0, ...next.splice(i, 1));
            change(next);
            draw();
          };
          grip.addEventListener("keydown", (e) => {
            const to = i + ({ ArrowUp: -1, ArrowDown: 1 }[e.key] ?? 0);
            if (to === i || to < 0 || to >= values.length) return;
            e.preventDefault();
            moveTo(to);
            rows.children[to].querySelector(".grip").focus();
          });
          dragRow(grip, line, rows, (to) => to !== i && moveTo(to));
          return line;
        }),
        !values.length && nothing && h("div.nothing", null, nothing),
        add && values.length < max && button({ label: add, icon: "plus", kind: "quiet add", onclick: () => insert(values.length) }),
      );
    };
    return {
      control: rows,
      focus: null,
      busy: () => mine,
      show: (v) => {
        values = v ?? [];
        keepFocus(rows, draw);
      },
    };
  });
}

/** Drags a row among its neighbours; `drop(index)` says where it was let go. */
export function dragRow(grip, line, rows, drop) {
  drag(grip, {
    threshold: 3,
    start: (e) => {
      // A drag takes the pointer, and a button in the row would never hear of its click.
      const control = e.target.closest("button, input, select, textarea, a");
      if (control && control !== grip && grip.contains(control)) return false;
      const all = [...rows.children].filter((r) => r.classList.contains(line.classList[0]));
      return { all, from: all.indexOf(line), boxes: all.map((r) => r.getBoundingClientRect()), to: all.indexOf(line) };
    },
    move: (e, { dy, data }) => {
      line.classList.add("dragging");
      line.style.transform = `translateY(${dy}px)`;
      const { boxes, from } = data;
      const middle = boxes[from].top + boxes[from].height / 2 + dy;
      data.to = boxes.filter((b, i) => i !== from && b.top + b.height / 2 < middle).length;
      const gap = boxes[from].height + (boxes[1] ? Math.max(0, boxes[1].top - boxes[0].bottom) : 0);
      data.all.forEach((r, i) => {
        if (r === line) return;
        const shift = i > from && i <= data.to ? -gap : i < from && i >= data.to ? gap : 0;
        r.style.transform = shift ? `translateY(${shift}px)` : "";
      });
    },
    end: (e, { cancelled, moved, data }) => {
      line.classList.remove("dragging");
      data.all.forEach((r) => (r.style.transform = ""));
      if (moved && !cancelled) drop(data.to);
    },
  });
}

/** Any element as a field, so it gets a label and lines up. @param {FieldOptions & {control: any}} o */
const custom = ({ control, ...o }) => field(o, () => ({ control, show: () => {}, focus: null }));

export const fields = { text, number, slider, numbers, cell, checkbox, select, choice, pick, colour, list, custom };
