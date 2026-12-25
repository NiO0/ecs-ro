/** Everything on the map as a list, to find, choose, hide and lock things in. */

import { button, fill, h, icon, thumb } from "/shared/ui.js";
import { mergeDirty, updatePiece } from "/lib/map/index.js";
import { NAMES, allKeys, describe, find, kindOf } from "../items.js";

const GROUPS = [["player_spawn", "Player start"], ["npcs", "People"], ["spawners", "Monsters"], ["warps", "Warps"], ["lamps", "Lamps"], ["interiors", "Rooms"], ["roads", "Paths"], ["drawn", "Fences, hedges and walls"], ["raised", "Raised paths"], ["ramps", "Ramps"], ["water", "Water"], ["falls", "Waterfalls"]];

export function outliner(editor) {
  const { kit } = editor;
  const search = h("input.input", { type: "search", placeholder: "Search what's on the map", "aria-label": "Search what's on the map", spellcheck: false, oninput: () => draw() });
  const rows = h("div.items.outliner", { role: "listbox", tabIndex: 0, "aria-label": "Things on the map", "aria-multiselectable": "true" });
  const open = new Set();
  /** The keys in the order they're shown, for choosing a range. */
  let order = [];
  let anchor = null;

  const setPieces = (label, pieces, fields) => editor.doc.change(label, (map) => mergeDirty(...pieces.map((p) => updatePiece(map, p.id, fields))));
  const switches = (pieces) => {
    const [locked, hidden] = [pieces.every((p) => p.locked), pieces.every((p) => p.hidden)];
    const small = (name, on, title, run) => h("button.row-switch", { type: "button", class: on && "on", tip: title, "aria-label": title, onclick: (e) => (e.stopPropagation(), run()) }, icon(name));
    return [
      small(locked ? "lock" : "unlock", locked, locked ? "Unlock" : "Lock", () => setPieces(locked ? "unlock" : "lock", pieces, { locked: !locked || undefined })),
      small(hidden ? "eye-off" : "eye", hidden, hidden ? "Show" : "Hide in the editor", () => setPieces(hidden ? "show" : "hide", pieces, { hidden: !hidden || undefined })),
    ];
  };
  const press = (key) => (e) => {
    if (e.shiftKey && anchor && order.includes(anchor)) {
      const [a, b] = [order.indexOf(anchor), order.indexOf(key)].sort((x, y) => x - y);
      editor.select(order.slice(a, b + 1), { alone: true });
    } else {
      anchor = key;
      editor.select([key], { toggle: e.ctrlKey || e.metaKey, alone: true });
    }
  };
  const row = (key) => {
    const { map, catalog } = editor;
    const d = describe(map, kit, catalog, key);
    const thing = find(map, key);
    order.push(key);
    return h("div.item", {
      role: "option", dataset: { key }, "aria-selected": String(editor.selection.has(key)), class: thing.hidden && "is-hidden",
      onclick: press(key), ondblclick: () => editor.look([key]),
      oncontextmenu: (e) => {
        if (!editor.selection.has(key)) editor.select([key], { alone: true });
        editor.context({ thing: key, cell: [NaN, NaN], ground: null }, e);
      },
    }, d.thumb ? thumb(d.thumb) : icon(d.icon), h("span.name", null, d.name), h("span.detail", null, d.detail), kindOf(key) === "pieces" && switches([thing]));
  };

  const draw = () => {
    const { map, catalog } = editor;
    order = [];
    const words = search.value.toLowerCase().split(/\s+/).filter(Boolean);
    const fits = (key) => {
      if (!words.length) return true;
      const d = describe(map, kit, catalog, key);
      const kind = kindOf(key);
      const text = `${d.name} ${d.detail} ${NAMES[kind][1]} ${kind === "pieces" ? `${find(map, key).piece} ${kit.piece(find(map, key).piece)?.category} ${kit.piece(find(map, key).piece)?.kind ?? ""}` : ""}`.toLowerCase();
      return words.every((w) => text.includes(w));
    };
    const out = [];
    for (const [kind, title] of GROUPS) {
      const keys = allKeys(map, [kind]).filter(fits);
      if (keys.length) out.push(kind !== "player_spawn" && h("div.item-group", null, `${title} (${keys.length})`), keys.map(row));
    }
    const pieces = map.pieces.filter((p) => fits(`pieces ${p.id}`));
    if (pieces.length) out.push(h("div.item-group", null, `Pieces (${pieces.length})`));
    // Pieces of a kind lie together, folded up if there are several.
    const kinds = Map.groupBy(pieces, (p) => p.piece);
    const named = [...kinds].map(([id, list]) => [kit.piece(id)?.name ?? id, id, list]).sort((a, b) => a[0].localeCompare(b[0]));
    for (const [name, id, list] of named) {
      if (list.length === 1) {
        out.push(row(`pieces ${list[0].id}`));
        continue;
      }
      const shown = open.has(id) || (words.length > 0 && named.length <= 2);
      const keys = list.map((p) => `pieces ${p.id}`);
      const all = keys.every((k) => editor.selection.has(k));
      out.push(h("div.item.kind", {
        role: "option", "aria-selected": String(all), dataset: { kind: id }, class: list.every((p) => p.hidden) && "is-hidden", tip: "Click chooses them all",
        onclick: (e) => editor.select(keys, { toggle: e.ctrlKey || e.metaKey, alone: true }),
      }, h("button.unfold", { type: "button", "aria-expanded": String(shown), "aria-label": shown ? "Fold up" : "Show each", onclick: (e) => {
        e.stopPropagation();
        shown ? open.delete(id) : open.add(id);
        draw();
      } }, icon(shown ? "chevron-down" : "chevron-right")), h("span.name", null, name), h("span.detail", null, `${list.length}`), switches(list)));
      if (shown) out.push(h("div.unfolded", null, keys.map(row)));
    }
    if (!out.length) out.push(h("p.note.pad", null, words.length ? "Nothing on the map is called that." : "Nothing here yet."));
    fill(rows, out);
  };
  const mark = () => {
    for (const el of rows.querySelectorAll("[data-key]")) el.setAttribute("aria-selected", String(editor.selection.has(el.dataset.key)));
    for (const el of rows.querySelectorAll("[data-kind]")) el.setAttribute("aria-selected", String(editor.map.pieces.every((p) => p.piece !== el.dataset.kind || editor.selection.has(`pieces ${p.id}`))));
    if (editor.selection.size === 1 && !rows.contains(document.activeElement) && !rows.matches(":hover")) rows.querySelector('[data-key][aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
  };
  rows.addEventListener("keydown", (e) => {
    const way = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (!way) return;
    e.preventDefault();
    e.stopPropagation();
    const [first] = editor.selection;
    const next = order[Math.min(order.length - 1, Math.max(0, order.indexOf(first) + way))];
    if (next) editor.select([next], { alone: true });
    rows.querySelector('[data-key][aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
  });
  // Only while it's in sight: a big map has hundreds of rows.
  let stale = false;
  const el = h("div.outliner-panel", null, h("div.pad.search-line", null, h("div.search-box.grow", null, icon("search"), search), button({ icon: "fit", kind: "quiet", title: "Look at what's chosen", keys: "F", onclick: () => editor.look() })), rows);
  editor.on("lists", () => (el.isConnected && el.offsetParent ? draw() : (stale = true)));
  editor.on("tool", () => stale && ((stale = false), draw()));
  editor.on("select", mark);
  editor.on("catalog", draw);
  draw();
  return el;
}
