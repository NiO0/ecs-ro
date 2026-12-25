/** The kit's pieces to choose from: by kind, by name, and those used last or liked. */

import { button, drag, fill, h, icon, remember, setPressed, thumb } from "/shared/ui.js";
import { familyOf, sortOf } from "/lib/map/index.js";
import { clearField } from "../clearing.js";
import { openField } from "../crossings.js";
import { Form } from "../form.js";
import { gatesFor } from "../gates.js";
import { pieceThumb } from "../items.js";
import { isTower, lineFamily, originOf, takesTowers } from "../lines.js";
import { Spot } from "../pointer.js";
import { awayPair, keyList, pair } from "../takeaway.js";
import { OWN_CATEGORY } from "/lib/map/ownpieces.js";
import { myPieces } from "./mypieces.js";
import { cards, modes } from "./parts.js";

const MODES = [{ value: "place", label: "Place", icon: "house", title: "Put down one piece" }, { value: "line", label: "Line", icon: "fence", title: "Fences, walls, hedges and bridges as lines" }, { value: "scatter", label: "Scatter", icon: "scatter", title: "Strew woods and flowers with a brush" }];
/** Mixes to scatter that look good together. */
const MIXES = [
  { name: "Green wood", pieces: ["tree_green", "tree_olive", "bush"], gap: 3.2, density: 0.75 }, { name: "Autumn wood", pieces: ["tree_gold", "tree_olive", "bush"], gap: 3.2, density: 0.7 },
  { name: "Pines", pieces: ["pine", "rock"], gap: 3, density: 0.75 }, { name: "Blossom grove", pieces: ["tree_rose", "flowers"], gap: 3.4, density: 0.6 },
  { name: "Undergrowth", pieces: ["bush", "grass_tall", "flowers"], gap: 1.6, density: 0.6 }, { name: "Rocks", pieces: ["rock", "rocks"], gap: 2.6, density: 0.5 },
];

export function palette(editor) {
  const { pieces: tool } = editor.tools;
  const { kit } = editor;
  const { pieces, categories } = kit.catalog;
  const liked = () => remember.get("map.liked", []);
  let group = remember.get("map.palette", "Buildings");

  const make = awayPair(tool, "Scatter", "scatter");
  const pickMode = modes(MODES, () => tool.mode, (mode) => {
    // What was looked for to place is seldom a fence as well.
    if (mode !== tool.mode) search.value = "";
    tool.set({ mode });
  }, { columns: 3, label: "How to put pieces down" });
  const search = h("input.input", { type: "search", "aria-label": "Search pieces", spellcheck: false, oninput: () => draw() });
  const groups = h("select.select", { "aria-label": "Kind of pieces", onchange: (e) => choose(e.target.value) });
  const grid = h("div.cards.palette", { style: { "--card": "76px" }, role: "group", "aria-label": "Pieces" });
  const nothing = h("p.note", { hidden: true });
  const mine = myPieces(editor);
  const more = h("div");

  const has = (id) => (id === "Used last" ? remember.get("map.recent", []).length : id === "Liked" ? liked().length : true);
  const choose = (next) => {
    group = next;
    remember.set("map.palette", group);
    search.value = "";
    draw();
    grid.parentElement?.scrollTo?.(0, 0);
  };

  const cardsMade = new Map();
  const cardOf = (info) => {
    if (cardsMade.has(info.id)) return cardsMade.get(info.id);
    const star = h("button.star", { type: "button", tip: "Keep it under Liked", "aria-label": `Like ${info.name}`, onclick: (e) => {
      e.stopPropagation();
      const list = liked();
      remember.set("map.liked", list.includes(info.id) ? list.filter((i) => i !== info.id) : [...list, info.id]);
      draw();
    } }, icon("star"));
    const size = info.cells.join(" x ");
    const card = h("div.card", { role: "button", tabIndex: 0, tip: `${info.name}\n${size} cells${info.interior ? "\nPeople can go inside" : info.lights.length ? "\nGives light" : ""}`, dataset: { piece: info.id } }, thumb(pieceThumb(info), { size: 60 }), h("span.name", null, info.name), star, mine.corner(info));
    card.addEventListener("contextmenu", (e) => mine.menu(e, info));
    const take = () => {
      if (tool.mode === "scatter") {
        // In the mix or out of it, with its whole family.
        const id = info.family ?? info.id;
        tool.set({ takesAll: false, mix: tool.mix.includes(id) ? tool.mix.filter((m) => m !== id) : [...tool.mix, id] });
      } else tool.set({ piece: tool.piece === info.id ? null : info.id });
    };
    card.addEventListener("keydown", (e) => {
      if (e.target !== card || !["Enter", " "].includes(e.key)) return;
      e.preventDefault();
      take();
    });
    const { host } = editor.view;
    const over = (e) => {
      const box = host.getBoundingClientRect();
      return e.clientX > box.left && e.clientX < box.right && e.clientY > box.top && e.clientY < box.bottom;
    };
    // Dragged out of the palette onto the map, or just clicked.
    drag(card, {
      threshold: 6,
      start: (e) => (e.target.closest(".star, .to-blender") ? false : null),
      move: (e) => {
        if (tool.mode === "scatter") return;
        if (tool.piece !== info.id) tool.set({ piece: info.id, mode: "place" });
        tool.show(over(e) ? new Spot(editor, e) : null);
        editor.view.stage.wake();
      },
      end: (e, { moved, cancelled }) => {
        if (!moved) return cancelled ? undefined : take();
        if (tool.mode === "scatter") return;
        if (cancelled || !over(e)) tool.set({ piece: null });
        else tool.place(tool.at(new Spot(editor, e)), { once: !e.shiftKey, free: e.altKey });
      },
    });
    cardsMade.set(info.id, card);
    return card;
  };

  const shown = () => {
    const words = search.value.toLowerCase().split(/\s+/).filter(Boolean);
    // One whose Blender file is gone stays where it stands, but isn't there for new places.
    const there = pieces.filter((p) => !p.gone);
    let list = there;
    if (words.length) list = list.filter((p) => words.every((w) => `${p.name} ${p.id} ${p.category} ${p.kind ?? ""} ${p.tags.join(" ")} ${isTower(kit, p.id) ? "castle wall" : ""}`.toLowerCase().includes(w)));
    else if (group === "Used last") list = remember.get("map.recent", []).map((id) => kit.piece(id)).filter((p) => p && !p.gone);
    else if (group === "Liked") list = liked().map((id) => kit.piece(id)).filter((p) => p && !p.gone);
    else if (group !== "All") list = list.filter((p) => p.category === group || sortOf(p) === group);
    if (tool.mode === "line") list = (words.length ? list : there).filter((p) => lineFamily(kit, p.id));
    // A variant stands beside its original, but for the palette's own part for them.
    if (group !== OWN_CATEGORY && !["Used last", "Liked"].includes(group)) {
      const variants = list.filter((p) => p.variantOf && list.some((q) => q.id === originOf(kit, p.id)));
      if (variants.length) list = list.filter((p) => !variants.includes(p)).flatMap((p) => [p, ...variants.filter((v) => originOf(kit, v.id) === p.id)]);
    }
    // Lines are laid with every length a family has: one of each is enough.
    if (tool.mode === "line") list = list.filter((p, i) => !p.family || list.findIndex((q) => q.family === p.family) === i);
    return list;
  };

  const draw = () => {
    if (!has(group)) group = "Buildings";
    const list = shown();
    fill(groups, [["Used last", "Used last"], ["Liked", "Liked"], ["All", "All kinds"]].filter(([id]) => has(id)).map(([value, label]) => h("option", { value }, label)), [OWN_CATEGORY, ...categories.filter((c) => c !== OWN_CATEGORY)].map((c) => h("option", { value: c }, c)));
    search.placeholder = `Search ${pieces.filter((p) => !p.gone).length} pieces`;
    // Words are looked for everywhere, so that's what it says meanwhile.
    groups.value = search.value.trim() ? "All" : group;
    groups.hidden = tool.mode === "line";
    fill(grid, list.map(cardOf));
    // A line is as long as it's drawn, so its cards don't say how long.
    for (const card of grid.children) card.querySelector(".name").textContent = tool.mode === "line" ? kit.piece(card.dataset.piece).name.replace(/, \d+ long$/, "") : kit.piece(card.dataset.piece).name;
    const own = group === OWN_CATEGORY && !search.value && tool.mode !== "line";
    mine.el.hidden = mine.after.hidden = !own;
    nothing.hidden = list.length > 0 || own;
    nothing.textContent = group === "Liked" && !search.value ? "Point at a piece and click its star to keep it here." : "Nothing is called that.";
    mark();
  };
  const mark = () => {
    const likes = liked();
    for (const card of grid.children) {
      const { piece } = card.dataset;
      const info = kit.piece(piece);
      const same = tool.mode === "line" && info.family && info.family === kit.piece(tool.piece)?.family;
      setPressed(card, tool.mode === "scatter" ? tool.mix.includes(info.family ?? info.id) : same || tool.piece === piece);
      card.classList.toggle("liked", likes.includes(piece));
    }
  };

  const optionsFor = () => {
    const form = new Form();
    if (tool.mode === "scatter") {
      const mix = h("div.mix", null, tool.mix.length ? tool.mix.map((id) => h("button.tag", { type: "button", tip: "Take it out of the mix", onclick: () => tool.set({ mix: tool.mix.filter((m) => m !== id) }) }, kit.piece(familyOf(kit, id)[0])?.name.replace(/, .*/, "") ?? id, icon("close"))) : h("span.faint", null, "Nothing in the mix yet: click pieces above, or take a ready one."));
      if (tool.away) {
        const all = [{ label: "What's in the mix" }, { label: "All that grows", tip: "All trees, plants and rocks" }];
        form.add(h("h4.small", null, "What goes"));
        form.add(pair("all", "What goes", all, () => tool.takesAll || !tool.mix.length, (takesAll) => tool.set(takesAll || tool.mix.length ? { takesAll } : { mix: MIXES[0].pieces, takesAll })).el);
      }
      if (!tool.away || !(tool.takesAll || !tool.mix.length)) form.add(mix);
      form.add(h("div.row.wrap", null, MIXES.map((m) => button({ label: m.name, kind: "small", onclick: () => tool.set({ mix: m.pieces, takesAll: false, brush: { ...tool.brush, gap: m.gap, density: m.density } }) }))));
      form.field("slider", () => tool.brush.radius * 2, (d) => tool.set({ brush: { ...tool.brush, radius: d / 2 } }), { label: "Size", min: 2, max: 40, step: 1, unit: "cells", tip: "Also with [ and ]" });
      if (tool.away) {
        form.add(keyList([["Drag"], "Take away"], [["Shift", "drag"], "Scatter, for as long as you hold it. Also Alt"], [["[", "]"], "Smaller or bigger brush"], [["Esc"], "Back to scattering"]));
        return form;
      }
      form.field("slider", () => Math.round(tool.brush.density * 100), (d) => tool.set({ brush: { ...tool.brush, density: d / 100 } }), { label: "How many", min: 5, max: 100, step: 5, unit: "%" });
      form.field("slider", () => tool.brush.gap, (gap) => tool.set({ brush: { ...tool.brush, gap } }), { label: "Room between", min: 0.6, max: 10, step: 0.2, unit: "cells" });
      form.field("checkbox", () => tool.brush.turn, (turn) => tool.set({ brush: { ...tool.brush, turn } }), { label: "", text: "Turn each its own way" });
      form.field("checkbox", () => tool.brush.big[0] < 1, (on) => tool.set({ brush: { ...tool.brush, big: on ? [0.85, 1.15] : [1, 1] } }), { label: "", text: "Bigger and smaller ones" });
      form.add(keyList([["Drag"], "Scatter"], [["Shift", "drag"], "Take away. Also Alt"], [["[", "]"], "Smaller or bigger brush"]));
      return form;
    }
    if (tool.mode === "line") {
      form.field("checkbox", () => tool.round, (round) => tool.set({ round }), { label: "", text: "All the way round, corner to corner" });
      const gates = tool.piece ? gatesFor(kit, tool.piece) : [];
      const chosen = (piece) => tool.set({ mode: "place", piece, yaw: 0 });
      if (gates.length) {
        const cardsOfGates = gates.map((p) => ({ id: p.id, name: p.name.replace(/^(Castle wall|Fence) with (a|an open) /, "").replace(/^Palisade /, "").replace(/^./, (c) => c.toUpperCase()), thumb: pieceThumb(p), tip: `${p.name}\nClick it, and then the wall or fence it goes into. The wall opens for it` }));
        form.add(h("h4.small", null, "Gates to set into it"));
        form.add(cards(cardsOfGates, () => null, chosen, { size: 38, wide: 72, label: "Gates" }));
      }
      if (tool.piece && takesTowers(kit, tool.piece)) {
        const towers = pieces.filter((p) => !p.gone && isTower(kit, p.id)).map((p) => ({ id: p.id, name: p.name.replace(/^Tower, |^Tower with /, "").replace(/ tower/, "").replace("battlements", "open top").replace(/^./, (c) => c.toUpperCase()), thumb: pieceThumb(p), tip: `${p.name}\nClick it, and then the wall where it goes` }));
        form.add(h("h4.small", null, "Towers to set on the wall"));
        form.add(cards(towers, () => null, chosen, { size: 38, label: "Towers" }));
      }
      openField(form, editor);
      clearField(form, editor);
      return form;
    }
    form.field("slider", () => tool.yaw, (yaw) => tool.set({ yaw: yaw % 360, wild: false }), { label: "Turned", min: 0, max: 345, step: 15, unit: "°", tip: "R turns it by a quarter, Shift+R a little" });
    form.field("slider", () => Math.round(tool.scale * 100), (s) => tool.set({ scale: s / 100 }), { label: "Size", min: 50, max: 200, step: 5, unit: "%" });
    form.field("number", () => tool.lift, (lift) => tool.set({ lift: lift ?? 0 }), { label: "Above ground", step: 0.25, min: -5, max: 20 });
    form.field("checkbox", () => tool.wild, (wild) => {
      tool.wild = wild;
      tool.wildTurn();
      tool.set({});
    }, { label: "", text: "Turn each its own way" });
    clearField(form, editor);
    return form;
  };
  let form = null;
  let sign = "";
  const refresh = () => {
    pickMode.refresh();
    make.refresh();
    make.el.hidden = tool.mode !== "scatter";
    const next = JSON.stringify([tool.mode, tool.away, tool.takesAll, tool.mix, tool.mode === "line" && tool.piece && (kit.piece(tool.piece)?.family ?? tool.piece)]);
    if (next !== sign) {
      const mode = JSON.parse(sign || "[]")[0];
      sign = next;
      form = optionsFor();
      fill(more, form.el);
      if (mode !== tool.mode) {
        if (tool.mode === "scatter" && !["Trees", "Plants and rocks"].includes(group)) group = "Trees";
        draw();
      }
    } else form.refresh();
    mark();
  };
  tool.listeners.add(refresh);
  // Own pieces come, change and go while the page is open.
  editor.on("kit", ({ added, changed, removed }) => {
    for (const id of [...cardsMade.keys()]) if (!kit.piece(id) || kit.piece(id).own || [...added, ...changed, ...removed].includes(id)) cardsMade.delete(id);
    draw();
  });
  editor.on("palette", (kind) => {
    tool.set({ mode: "place", piece: null });
    choose(kind);
  });
  editor.on("recent", () => group === "Used last" && !search.value && draw());
  draw();
  refresh();
  return h("div.palette-panel", null, h("div.pad.palette-top", null, pickMode.el, make.el, h("div.search-box", null, icon("search"), search), groups), h("div.palette-scroll", null, mine.el, grid, mine.after, nothing), h("div.pad.palette-more", null, more));
}
