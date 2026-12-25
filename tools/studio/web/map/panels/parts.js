/** Small parts the panels share. */

import { button, fill, h, icon, setPressed, thumb } from "/shared/ui.js";

/**
 * A few ways a tool works, as big buttons. @param {{value: string, label: string, icon: string, title?: string}[]} options
 * @param {() => string} get @param {(value: string) => void} set
 * @returns {{el: HTMLElement, refresh: () => void}}
 */
export function modes(options, get, set, { columns = 4, label } = {}) {
  const buttons = options.map((o) => h("button.mode", { type: "button", tip: o.title ?? o.label, dataset: { mode: o.value }, onclick: () => set(o.value) }, icon(o.icon), h("span", null, o.label)));
  const refresh = () => buttons.forEach((b, i) => setPressed(b, options[i].value === get()));
  refresh();
  return { el: h("div.modes", { role: "group", "aria-label": label, style: { "--columns": columns } }, buttons), refresh };
}

/** Pictures to choose from. @param {{id: string, name: string, thumb: any, tip?: string}[]} items */
export function cards(items, get, set, { size = 52, wide = size + 16, label, multiple = false } = {}) {
  const buttons = items.map((item) => h("button.card", { type: "button", tip: item.tip ?? item.name, dataset: { id: item.id }, onclick: () => set(item.id) }, thumb(item.thumb, { size }), h("span.name", null, item.name)));
  const refresh = () => buttons.forEach((b, i) => setPressed(b, multiple ? get().includes(items[i].id) : get() === items[i].id));
  refresh();
  return { el: h("div.cards", { role: "group", "aria-label": label, style: { "--card": `${wide}px` } }, buttons), refresh };
}

const WAYS = [["NW", "N", "NE"], ["W", null, "E"], ["SW", "S", "SE"]];
const NAMES = { N: "north", S: "south", E: "east", W: "west", NE: "north-east", NW: "north-west", SE: "south-east", SW: "south-west" };

/** Eight directions to look in. */
export function compass(get, set) {
  const all = [];
  const el = h("div.compass", { role: "group", "aria-label": "Looks to" }, WAYS.flat().map((way, i) => {
    if (!way) return h("span.compass-middle", null, icon("person"));
    const b = h("button.way", { type: "button", tip: `Looks ${NAMES[way]}`, dataset: { way }, onclick: () => set(way) }, icon("chevron-up"));
    b.firstChild.style.transform = `rotate(${[-45, 0, 45, -90, 0, 90, -135, 180, 135][i]}deg)`;
    all.push([way, b]);
    return b;
  }));
  const refresh = () => all.forEach(([way, b]) => setPressed(b, way === get()));
  refresh();
  return { el, refresh };
}

/** A line of small buttons. */
export const actions = (...list) => h("div.actions", null, list.filter(Boolean).map((a) => button({ kind: "", ...a })));

/** What's shown changes with the tool: built again when `sign` does, else only its values are refreshed. */
export function changing(make, sign) {
  const el = h("div.changing");
  let now;
  let made = null;
  const refresh = () => {
    const next = JSON.stringify(sign());
    if (next === now) return made?.refresh?.();
    now = next;
    made = make();
    fill(el, made?.el ?? made);
  };
  refresh();
  return { el, refresh };
}
