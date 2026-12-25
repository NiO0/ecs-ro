/** The parts a tool's page is made of: top bar, toolbars, tabs, split panes, sections, lists, problems. */

import { button, drag, empty, fill, h, setPressed, thumb } from "./dom.js";
import { dragRow } from "./fields.js";
import { icon } from "./icons.js";
import { shortcuts } from "./shortcuts.js";

/** Keeps small things about the page, such as a pane's width, in this browser. */
export const remember = {
  get(key, fallback) {
    try {
      return JSON.parse(localStorage.getItem(`studio.${key}`)) ?? fallback;
    } catch {
      return fallback;
    }
  },
  set(key, value) {
    try {
      localStorage.setItem(`studio.${key}`, JSON.stringify(value));
    } catch {
      // Storage is full or off: it's only a convenience.
    }
  },
};

/**
 * A row of controls: elements, `"|"` for a line between groups and `"-"` for a space that pushes the rest to the end.
 * @param {(Node | {el: Node} | "|" | "-" | null | false)[]} items @param {{upright?: boolean, class?: string, label?: string}} [options]
 */
export function toolbar(items, { upright = false, class: className, label } = {}) {
  return h("div.toolbar", { class: [upright && "upright", className], role: "toolbar", "aria-label": label, "aria-orientation": upright ? "vertical" : null }, items.map((i) => (i === "|" ? h("span.divider") : i === "-" ? h("span.spacer") : i)));
}

/**
 * Tools of which one is chosen, as buttons with shortcuts.
 * @param {object} o
 * @param {{value: string, label?: string, icon?: string, title?: string, keys?: string}[]} o.options `keys` is registered as its shortcut
 * @param {string} o.value @param {(value: string) => void} o.onchange
 * @param {string} [o.group] the heading in the list of shortcuts @param {string} [o.label]
 * @returns {{el: HTMLElement, value: string}} set `value` to choose without telling `onchange`
 */
export function toolGroup({ options, value, onchange, group = "Tools", label }) {
  const buttons = options.map((o) => button({ kind: "quiet", ...o, title: o.title ?? o.label, value: undefined, onclick: () => choose(o.value) }));
  const show = () => buttons.forEach((b, i) => setPressed(b, options[i].value === value));
  const choose = (next) => {
    if (next === value) return;
    value = next;
    show();
    onchange(next);
  };
  for (const o of options) if (o.keys) shortcuts.add({ keys: o.keys, label: o.title ?? o.label, group, run: () => choose(o.value) });
  show();
  // `display: contents` lets the buttons sit in the toolbar as if they were its own.
  return {
    el: h("div", { role: "group", "aria-label": label, style: { display: "contents" } }, buttons),
    get value() {
      return value;
    },
    set value(next) {
      value = next;
      show();
    },
  };
}

/**
 * The bar along the top, the same in every tool: home, the open document, the tool's own controls, undo, redo, save. It
 * registers Ctrl+S, Ctrl+Z, Ctrl+Y and Ctrl+Shift+Z, and shows whether there's something to save.
 * @param {object} o
 * @param {string} o.tool the tool's name @param {string} [o.icon]
 * @param {import("../history.js").History} [o.history]
 * @param {() => any} [o.onsave] @param {() => any} [o.onfile] makes the document's name a button, to open another
 * @param {any} [o.middle] the tool's own controls @param {any} [o.right] more, before undo
 * @returns {{el: HTMLElement, file: (name: string, detail?: string) => void, setHistory: (history: object) => void}}
 */
export function topbar({ tool, icon: iconName = "studio", history, onsave, onfile, middle, right }) {
  const name = h("span.cut", null);
  const detail = h("span.detail.cut", null);
  const dot = h("span.unsaved", { hidden: true, tip: "Not saved yet", role: "img", "aria-label": "Not saved yet" });
  const fileBox = h(onfile ? "button.topbar-file" : "div.topbar-file", { type: onfile ? "button" : null, onclick: onfile && (() => onfile()), tip: onfile && "Open another", hidden: true }, dot, name, detail, onfile && icon("chevron-down", "faint"));
  const undo = button({ icon: "undo", kind: "quiet", title: "Undo", keys: "Ctrl+Z", onclick: () => void history?.undo() });
  const redo = button({ icon: "redo", kind: "quiet", title: "Redo", keys: "Ctrl+Y", onclick: () => void history?.redo() });
  const save = onsave && button({ label: "Save", icon: "save", title: "Save", keys: "Ctrl+S", onclick: () => onsave() });
  let stop = () => {};
  const refresh = () => {
    const dirty = Boolean(history?.dirty);
    dot.hidden = !dirty;
    save?.classList.toggle("primary", dirty);
    undo.disabled = !history?.canUndo;
    redo.disabled = !history?.canRedo;
    undo.dataset.tip = history?.undoLabel ? `Undo: ${history.undoLabel}` : "Undo";
    redo.dataset.tip = history?.redoLabel ? `Redo: ${history.redoLabel}` : "Redo";
    const file = name.textContent;
    document.title = `${dirty ? "* " : ""}${file ? `${file} - ` : ""}${tool} - Studio`;
  };
  const setHistory = (next) => {
    stop();
    history = next;
    stop = next?.onchange(refresh) ?? (() => {});
    refresh();
  };
  shortcuts.add(
    { keys: "Ctrl+Z", label: "Undo", repeat: true, run: () => void history?.undo() },
    { keys: ["Ctrl+Y", "Ctrl+Shift+Z"], label: "Redo", repeat: true, run: () => void history?.redo() },
  );
  if (onsave) {
    shortcuts.add({
      keys: "Ctrl+S",
      label: "Save",
      inFields: true,
      run: () => {
        // A field that's being typed in gives its last value first.
        document.activeElement?.dispatchEvent(new Event("change", { bubbles: true }));
        if (!save.disabled) save.click();
      },
    });
  }
  const el = h(
    "header.topbar",
    null,
    h("a.topbar-home", { href: "/", tip: "All tools" }, icon("studio", "mark"), h("span.topbar-tool", null, tool)),
    h("span.divider"),
    fileBox,
    h("div.topbar-middle", null, middle),
    right,
    history !== undefined || onsave ? [undo, redo] : null,
    save,
    button({ icon: "help", kind: "quiet", title: "Shortcuts", keys: "?", onclick: () => void shortcuts.show() }),
  );
  setHistory(history);
  return {
    el,
    setHistory,
    file(text, more = "") {
      name.textContent = text ?? "";
      detail.textContent = more;
      fileBox.hidden = !text;
      refresh();
    },
  };
}

/**
 * The line along the bottom. `status.set("cell", "12, -4")` fills the part with that name.
 * @param {string[]} parts names, from left to right; `"-"` is a space
 */
export function statusbar(parts) {
  const slots = new Map(parts.map((p) => [p, h(p === "-" ? "span.spacer" : "span")]));
  return { el: h("footer.statusbar", null, [...slots.values()]), set: (part, text) => fill(slots.get(part), text) };
}

/** A line across the page about something that's going on. @param {string} text @param {{kind?: "" | "bad" | "info", icon?: string, actions?: any}} [options] */
export const banner = (text, { kind = "", icon: iconName = "warning", actions } = {}) => h("div.banner", { class: kind, role: "status" }, icon(iconName), h("span.grow", null, text), actions);

/**
 * Tabs with what's under them.
 * @param {object} o
 * @param {{id: string, label: string, icon?: string, content: any | (() => any)}[]} o.tabs a function is called when the tab is first opened
 * @param {string} [o.selected] @param {(id: string) => void} [o.onchange]
 * @param {string} [o.key] remembers the chosen one in this browser by this name
 * @returns {{el: HTMLElement, selected: string, select: (id: string) => void, badge: (id: string, text: string | number | null, kind?: string) => void}}
 */
export function tabs({ tabs: all, selected, onchange, key }) {
  let now = null;
  const made = all.map(({ id, label, icon: iconName, content }) => {
    const badge = h("span.badge", { hidden: true });
    const panel = h("div.tabpanel", { role: "tabpanel", hidden: true, "aria-label": label });
    const tab = h("button.tab", { type: "button", role: "tab", onclick: () => select(id) }, iconName && icon(iconName), label, badge);
    if (typeof content !== "function") fill(panel, content);
    return { id, tab, panel, badge, content: typeof content === "function" ? content : null };
  });
  const select = (id, quiet = false) => {
    const next = made.find((m) => m.id === id) ?? made[0];
    if (next.id === now) return;
    now = next.id;
    for (const m of made) {
      m.tab.setAttribute("aria-selected", m === next);
      m.tab.tabIndex = m === next ? 0 : -1;
      m.panel.hidden = m !== next;
    }
    if (next.content) {
      const { content } = next;
      next.content = null;
      fill(next.panel, content());
    }
    if (key) remember.set(key, now);
    if (!quiet) onchange?.(now);
  };
  const list = h("div.tablist", { role: "tablist" }, made.map((m) => m.tab));
  list.addEventListener("keydown", (e) => {
    const way = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
    if (!way) return;
    e.preventDefault();
    const next = made[(made.findIndex((m) => m.id === now) + way + made.length) % made.length];
    select(next.id);
    next.tab.focus();
  });
  select((key && remember.get(key)) ?? selected ?? all[0].id, true);
  return {
    el: h("div.tabs", null, list, made.map((m) => m.panel)),
    get selected() {
      return now;
    },
    select,
    badge(id, text, kind = "") {
      const { badge } = made.find((m) => m.id === id);
      badge.textContent = text ?? "";
      badge.className = `badge ${kind}`;
      badge.hidden = text === null || text === undefined || text === 0 || text === "";
    },
  };
}

/**
 * Panes with a border between them that can be dragged. One pane has no `size` and takes what's left.
 * @param {object} o
 * @param {{content: any, size?: number, min?: number, max?: number, id?: string}[]} o.panes sizes in pixels
 * @param {"row" | "column"} [o.direction] @param {string} [o.key] remembers the sizes in this browser by this name
 * @returns {{el: HTMLElement, toggle: (id: string, open?: boolean) => boolean}} `toggle` folds a pane away or brings it back
 */
export function split({ panes, direction = "row", key }) {
  const column = direction === "column";
  const sizes = { ...Object.fromEntries(panes.map((p, i) => [i, p.size])), ...(key ? remember.get(key, {}) : {}) };
  const boxes = panes.map((p, i) => h("section.pane", { style: p.size ? { flex: `0 0 ${sizes[i]}px` } : { flex: "1 1 0", minWidth: column ? "" : `${p.min ?? 120}px`, minHeight: column ? `${p.min ?? 80}px` : "" } }, p.content));
  const resize = (i, to) => {
    const { min = 120, max = 2000 } = panes[i];
    sizes[i] = Math.round(Math.min(max, Math.max(min, to)));
    boxes[i].style.flexBasis = `${sizes[i]}px`;
  };
  const keep = () => key && remember.set(key, sizes);
  const el = h("div.split", { class: column && "column" });
  const bars = [];
  boxes.forEach((box, i) => {
    if (i > 0) {
      // The border moves the sized pane beside it, on either side.
      const [target, sign] = panes[i - 1].size ? [i - 1, 1] : [i, -1];
      const bar = h("div.splitter", { role: "separator", tabIndex: 0, "aria-orientation": column ? "horizontal" : "vertical", "aria-label": "Change the size", ondblclick: () => (resize(target, panes[target].size), keep()) });
      drag(bar, {
        start: (e) => (e.preventDefault(), bar.classList.add("dragging"), boxes[target].getBoundingClientRect()[column ? "height" : "width"]),
        move: (e, { dx, dy, data }) => resize(target, data + sign * (column ? dy : dx)),
        end: () => (bar.classList.remove("dragging"), keep()),
      });
      bar.addEventListener("keydown", (e) => {
        const way = { [column ? "ArrowDown" : "ArrowRight"]: 1, [column ? "ArrowUp" : "ArrowLeft"]: -1 }[e.key];
        if (!way) return;
        e.preventDefault();
        resize(target, sizes[target] + sign * way * 16);
        keep();
      });
      bars.push({ bar, target });
      el.append(bar);
    }
    el.append(box);
  });
  return {
    el,
    toggle(id, open = boxes[panes.findIndex((p) => p.id === id)].classList.contains("folded")) {
      const i = panes.findIndex((p) => p.id === id);
      boxes[i].classList.toggle("folded", !open);
      for (const b of bars) if (b.target === i) b.bar.hidden = !open;
      return open;
    },
  };
}

/**
 * A titled part of a side panel that can be folded.
 * @param {string} title @param {any} content
 * @param {{actions?: any, key?: string, folded?: boolean, fixed?: boolean}} [options] `key` remembers whether it's folded; `fixed`: it can't be
 */
export function section(title, content, { actions, key, folded = false, fixed = false } = {}) {
  const start = key ? remember.get(`fold.${key}`, folded) : folded;
  const el = h("section.section", { class: !fixed && start && "folded" });
  const fold = h("button.fold", { type: "button", "aria-expanded": String(!start) }, icon("chevron-down"), h("span.cut", null, title));
  fold.addEventListener("click", () => {
    const now = el.classList.toggle("folded");
    fold.setAttribute("aria-expanded", String(!now));
    if (key) remember.set(`fold.${key}`, now);
  });
  el.append(h("header", null, h("h3", { class: fixed && "plain" }, fixed ? title : fold), actions), h("div.section-body", null, content));
  return el;
}

/** A scrolling side panel holding `section`s. */
export const panel = (...content) => h("div.panel", null, h("div.panel-body.flush", null, content));

/**
 * A list down the side to choose from: levels, conversations, layers.
 * @param {object} o
 * @param {(item: any) => {id: string, name: string, detail?: string, icon?: string, thumb?: any, group?: string, error?: string, extra?: any}} [o.describe]
 *   how an item looks; by default the item itself says (catalog entries do)
 * @param {(id: string, item: any) => void} o.onselect
 * @param {(id: string, item: any) => void} [o.onopen] double click or Enter
 * @param {(event: MouseEvent, item: any) => void} [o.onmenu] right click
 * @param {(from: number, to: number) => void} [o.onmove] lets items be dragged into another order
 * @param {(item: any) => void} [o.ondelete] the Delete key
 * @param {boolean | string} [o.search] a search box, with this text in it
 * @param {any} [o.nothing] what's there while there are no items @param {string} [o.label]
 * @returns {{el: HTMLElement, items: any[], selected: string | null, refresh: () => void}} set `items` and `selected` to change them
 */
export function itemList({ describe = (i) => i, onselect, onopen, onmenu, onmove, ondelete, search, nothing, label }) {
  let items = [];
  let selected = null;
  let shown = [];
  const box = search && h("input.input", { type: "search", placeholder: typeof search === "string" ? search : "Search", "aria-label": "Search", oninput: () => draw() });
  const rows = h("div.items", { role: "listbox", tabIndex: 0, "aria-label": label });
  const el = h("div.item-list", null, box && h("div.search", null, h("div.search-box", null, icon("search"), box)), rows);

  const choose = (item) => {
    const { id } = describe(item);
    if (id !== selected) {
      selected = id;
      mark();
    }
    onselect?.(id, item);
  };
  const mark = () => {
    for (const row of rows.querySelectorAll(".item")) row.setAttribute("aria-selected", row.dataset.id === selected);
  };
  const draw = () => {
    const words = (box?.value ?? "").toLowerCase().split(/\s+/).filter(Boolean);
    shown = items.filter((item) => {
      const d = describe(item);
      const text = `${d.name} ${d.id} ${d.detail ?? ""}`.toLowerCase();
      return words.every((w) => text.includes(w));
    });
    let group;
    fill(
      rows,
      shown.map((item) => {
        const d = describe(item);
        const heading = d.group !== undefined && d.group !== group && h("div.item-group", null, d.group);
        group = d.group;
        const row = h(
          "div.item",
          {
            role: "option",
            dataset: { id: d.id },
            tip: d.error,
            onclick: () => choose(item),
            ondblclick: () => onopen?.(d.id, item),
            oncontextmenu: (e) => {
              if (!onmenu) return;
              choose(item);
              onmenu(e, item);
            },
          },
          d.thumb !== undefined ? thumb(d.thumb) : d.icon && !d.icon.includes("/") && icon(d.icon),
          h("span.name", null, d.name),
          d.detail && h("span.detail", null, d.detail),
          d.error && icon("warning"),
          d.extra,
        );
        if (onmove && !words.length) dragRow(row, row, rows, (to) => onmove(items.indexOf(item), to));
        return [heading, row];
      }),
      !items.length && nothing && (typeof nothing === "string" ? empty({ text: nothing }) : nothing),
      items.length > 0 && !shown.length && h("p.dim", { style: { padding: "8px" } }, "Nothing matches."),
    );
    mark();
  };
  rows.addEventListener("keydown", (e) => {
    if (e.target !== rows) return;
    const now = shown.findIndex((i) => describe(i).id === selected);
    const to = { ArrowDown: Math.min(shown.length - 1, now + 1), ArrowUp: Math.max(0, now - 1), Home: 0, End: shown.length - 1 }[e.key];
    if (e.altKey && onmove && ["ArrowDown", "ArrowUp"].includes(e.key) && to !== now && now >= 0) onmove(now, to);
    else if (to !== undefined && shown[to]) {
      choose(shown[to]);
      rows.querySelector("[aria-selected=true]")?.scrollIntoView({ block: "nearest" });
    } else if (e.key === "Enter" && shown[now] && onopen) onopen(selected, shown[now]);
    else if (e.key === "Delete" && shown[now] && ondelete) ondelete(shown[now]);
    else return;
    e.preventDefault();
    e.stopPropagation();
  });
  draw();
  return {
    el,
    get items() {
      return items;
    },
    set items(next) {
      items = next;
      draw();
    },
    get selected() {
      return selected;
    },
    set selected(id) {
      selected = id;
      mark();
      rows.querySelector("[aria-selected=true]")?.scrollIntoView({ block: "nearest" });
    },
    refresh: draw,
  };
}

/**
 * The result of a check, worst first.
 * @param {{message: string, severity?: "error" | "warning" | "info", file?: string, where?: any[], line?: number | null, uid?: string}[]} problems as the
 *   checks in `lib/` and the server give them
 * @param {{onopen?: (problem: any) => void, nothing?: string, byFile?: boolean, action?: (problem: any) => null | {label: string, run: () => void}}} [options]
 *   `byFile` puts each file's under its name; `action` gives a problem a button that solves it
 */
export function problemList(problems, { onopen, nothing = "No problems found.", byFile = false, action } = {}) {
  if (!problems.length) return empty({ icon: "check", title: nothing });
  const kindOf = (p) => (["warning", "info"].includes(p.severity) ? p.severity : "error");
  const rank = (p) => ["error", "warning", "info"].indexOf(kindOf(p));
  const sorted = problems.map((p, i) => [p, i]).sort(([a, i], [b, j]) => (byFile ? (a.file ?? "").localeCompare(b.file ?? "") : 0) || rank(a) - rank(b) || i - j).map(([p]) => p);
  let file;
  return h(
    "div",
    { role: "list" },
    sorted.map((p) => {
      const heading = byFile && p.file !== file && h("div.problem-file", null, p.file);
      file = p.file;
      const kind = kindOf(p);
      const place = [byFile ? null : p.file, p.line ? `line ${p.line}` : null].filter(Boolean).join(", ");
      const solve = action?.(p);
      const content = [icon(kind), h("span.text", null, p.message, place && h("span.where", null, place)), h("span.sr-only", null, kind)];
      return [heading, onopen ? h("button.problem", { type: "button", class: kind, role: "listitem", onclick: () => onopen(p) }, content) : h("div.problem", { class: kind, role: "listitem" }, content), solve && button({ label: solve.label, onclick: solve.run })];
    }),
  );
}
