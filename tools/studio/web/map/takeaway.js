/** Making or taking away: a pair of buttons that's the same for plants, for scattering and for what's drawn. */

import { eachCell, groundAt } from "/lib/map/index.js";
import { h, icon, remember, setPressed } from "/shared/ui.js";
import { originOf } from "./lines.js";

/** Whether a drag takes away: the button says so, and the key turns it round for as long as it's held. @param {boolean} held */
export const takesAway = (tool, held) => Boolean(tool.away) !== Boolean(held);

/** Whether a piece of grass or flowers stands within a brush. */
export const grassPiece = ({ map, kit }, x, z, radius) => map.pieces.some((p) => Math.hypot(p.x - x, p.z - z) < radius && /^(grass|flowers)/.test(originOf(kit, p.piece)));

/** Whether grass or flowers that were painted can be seen within a brush. */
export function paintedPlants({ map, kit }, x, z, radius) {
  let some = false;
  eachCell(map, { x, z, radius }, (cx, cz, i) => {
    some ||= Object.values(map.cover).some((kind) => kind[i]) && kit.ground(groundAt(map, cx + 0.5, cz + 0.5))?.material === "ground_grass";
  });
  return some;
}

/** Two buttons side by side, of which one is chosen. @param {string} name @param {{label: string, icon?: string, tip?: string}[]} two for `false` and for `true` */
export function pair(name, label, two, get, set) {
  const buttons = two.map((o, i) => h("button.away-choice", { type: "button", tip: o.tip ?? "", dataset: { [name]: String(Boolean(i)) }, onclick: () => set(Boolean(i)) }, o.icon && icon(o.icon), h("span", null, o.label)));
  const refresh = () => buttons.forEach((b, i) => setPressed(b, Boolean(i) === get()));
  refresh();
  return { el: h("div.away-pair", { role: "group", "aria-label": label }, buttons), refresh };
}

/** @param {{away: boolean, set: (fields: object) => void}} tool @param {string} label what the first of the pair is called @param {string} picture its icon */
export const awayPair = (tool, label, picture) =>
  pair("away", `${label} or take away`, [{ label, icon: picture }, { label: "Take away", icon: "eraser", tip: "Drag over what should go. Ctrl+Z brings it back" }], () => tool.away, (away) => tool.set({ away }));

/** What the keys do, folded where there's little room; folded or unfolded in one tool it is so in all. @param {[string[], string][]} lines */
export function keyList(...lines) {
  const list = h("ul.key-list", null, lines.filter(Boolean).map(([keys, text]) => h("li", null, h("span.keys", null, keys.map((k) => h("kbd", null, k))), h("span", null, text))));
  const fold = h("button.fold.key-fold", { type: "button" }, icon("chevron-down"), "Keys");
  const el = h("div.key-part", null, fold, list);
  const show = (open) => {
    el.classList.toggle("folded", !open);
    fold.setAttribute("aria-expanded", String(open));
  };
  fold.addEventListener("click", () => {
    const open = el.classList.contains("folded");
    show(open);
    remember.set("map.keys", open);
  });
  show(remember.get("map.keys", null) ?? innerHeight > 820);
  return el;
}
