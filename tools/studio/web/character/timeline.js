/** The frames along the bottom: which animation, which direction, and a strip of pictures to choose, move, copy and delete. */

import { attempt } from "../shared/api.js";
import { ask, button, confirm, dialog, drag, fields, fileId, fill, h, menu, setPressed, shortcuts, toast } from "../shared/ui.js";
import * as edit from "../../lib/character/edit.js";
import { GAME_ANIMATIONS, VIEW_LISTS, VIEW_NAMES, allLayers, animationOf, keyOf, pictures, splitKey } from "../../lib/character/model.js";
import { ANIMATIONS } from "../../lib/rig/index.js";
import { usual } from "../../lib/character/create.js";
import { change } from "./app.js";
import { addAnimation } from "./guides.js";
import { drawKeys } from "./rig.js";
import { inBetween } from "./posing.js";

const VIEW_SETS = [
  { value: "Five", label: "Five directions (the others are mirrored)" },
  { value: "Two", label: "Two: from the front and from the back" },
  { value: "One", label: "One" },
  { value: "Eight", label: "All eight" },
];

/** @param {import("./app.js").App} app */
export function timeline(app) {
  const chips = h("div.chips", { role: "tablist", "aria-label": "Animations" });
  const views = h("div.views", { role: "radiogroup", "aria-label": "Direction" });
  const strip = h("div.strip", { tabIndex: -1 });
  const info = h("div.timeline-info");
  const cards = new Map();
  let box = null;

  const drawThumb = (canvas, key) => {
    const { cel, canvas: picture } = app.flat(key);
    const ctx = canvas.getContext("2d");
    if (canvas.width !== box.w || canvas.height !== box.h) [canvas.width, canvas.height] = [box.w, box.h];
    ctx.clearRect(0, 0, box.w, box.h);
    if (picture) ctx.drawImage(picture, cel.x - box.x, cel.y - box.y);
  };
  /** What all frames of the animation fit in, so the thumbnails don't jump. */
  const boxOf = () => {
    let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
    for (const p of pictures(app.model, [app.at.animation])) {
      const { cel } = app.flat(p.key);
      if (cel) [x0, y0, x1, y1] = [Math.min(x0, cel.x), Math.min(y0, cel.y), Math.max(x1, cel.x + cel.w), Math.max(y1, cel.y + cel.h)];
    }
    if (x1 < 0) {
      const [w, hh] = app.size;
      return { x: Math.round(w / 4), y: Math.round(hh / 4), w: Math.round(w / 2), h: Math.round(hh / 2) };
    }
    return { x: x0 - 2, y: y0 - 2, w: x1 - x0 + 4, h: y1 - y0 + 4 };
  };

  // ---- What can be done with frames ----------------------------------------------------------------------

  const names = (id) => GAME_ANIMATIONS[id] ?? id;
  const markedFrames = () => {
    const ids = new Set([...app.marked].map((k) => splitKey(k)[0]));
    return app.animation.frames.filter((f) => ids.has(f.id));
  };
  const add = (blank) => {
    app.doc.change(blank ? "add an empty frame" : "add a frame", (tx) => edit.addFrame(tx, app.at.animation, app.at.index, { blank }));
    app.go({ index: app.at.index + 1 });
  };
  const remove = () => {
    const chosen = markedFrames().length > 1 && markedFrames().includes(app.frame) ? markedFrames() : [app.frame];
    change(app, chosen.length > 1 ? `delete ${chosen.length} frames` : "delete the frame", (tx) => chosen.forEach((f) => edit.removeFrame(tx, f.id)));
  };
  const shift = (by) => {
    const { index } = app.at;
    const to = index + by;
    if (to < 0 || to >= app.animation.frames.length) return;
    app.doc.change("move the frame", (tx) => edit.moveFrame(tx, app.at.animation, index, to));
    app.go({ index: to });
  };
  const between = async () => {
    const { frames, looping } = app.animation;
    const next = frames[app.at.index + 1] ?? (looping ? frames[0] : null);
    if (!app.model.rig || !app.frame.pose || !next?.pose) return toast("In-betweens are drawn from poses, so both this frame and the next need one.", { kind: "info" });
    let count = 1;
    if (!(await dialog({ title: "Frames in between", message: "The rig draws poses between this frame and the next. The animation gets longer: raise its speed if it should take the same time.", content: fields.number({ label: "How many", min: 1, max: 6, value: 1, onchange: (v) => (count = v) }), buttons: [{ label: "Cancel" }, { label: "Add them", value: true, kind: "primary" }] }))) return;
    app.doc.change("add in-betweens", (tx) => inBetween(tx, app.at.animation, app.at.index, count));
    app.go({ index: app.at.index + 1 });
  };
  /** Copies this frame's picture elsewhere, as it is or mirrored. */
  const copyTo = async () => {
    const { model, key } = app;
    const chosen = app.marked.size > 1;
    const alone = app.animation.frames.length === 1;
    // What's likely meant: the frames that were chosen, the next frame, or the other directions of the only one.
    const to = { animation: app.at.animation, view: alone ? "all" : "same", frame: chosen ? "chosen" : alone ? 0 : (app.at.index + 1) % app.animation.frames.length, mirror: false, layer: true };
    /** The frames it would go to; mirrored it may also go where it is. */
    const targets = () => {
      const { frames, views } = animationOf(model, to.animation);
      const keys = to.frame === "chosen" ? [...app.marked] : (to.frame === "all" ? frames : [frames[to.frame]]).flatMap((f) => VIEW_LISTS[views].filter((v) => to.view === "all" || v === (to.view === "same" ? app.at.view : to.view)).map((v) => keyOf(f.id, v)));
      return keys.filter((k) => k !== key || to.mirror);
    };
    const frame = h("div.field-slot");
    const says = h("p.hint");
    const showFrames = () => {
      const { frames } = animationOf(model, to.animation);
      if (typeof to.frame === "number") to.frame = Math.min(to.frame, frames.length - 1);
      fill(frame, fields.select({ label: "Frame", options: [...(chosen ? [{ value: "chosen", label: `The ${app.marked.size} that you chose` }] : []), ...(frames.length > 1 ? [{ value: "all", label: `All ${frames.length} frames` }] : []), ...frames.map((_, i) => ({ value: i, label: String(i + 1) }))], value: to.frame, onchange: (v) => ((to.frame = v), say()) }));
      say();
    };
    const say = () => {
      const keys = targets();
      const full = keys.filter((k) => (to.layer ? [app.layer] : allLayers(model).filter((l) => l.kind !== "ref")).some((l) => l && app.doc.celOf(l.id, k))).length;
      const elsewhere = !["same", "all"].includes(to.view) || !VIEW_LISTS[animationOf(model, to.animation).views].includes(app.at.view);
      says.textContent = !keys.length ? (elsewhere ? "That animation isn't drawn from this direction. Choose another." : "That's the picture itself. Choose another frame or direction.") : `It goes to ${keys.length} picture${keys.length > 1 ? "s" : ""}.${full ? ` What's drawn on ${full === keys.length ? (full > 1 ? "them" : "it") : `${full} of them`} is replaced.` : ""}`;
    };
    const set = (name) => (v) => ((to[name] = v), say());
    showFrames();
    const answer = await dialog({
      title: "Copy this picture to...",
      width: 460,
      content: h(
        "div",
        null,
        fields.select({ label: "Animation", options: model.animations.map((a) => ({ value: a.id, label: names(a.id) })), value: to.animation, onchange: (v) => ((to.animation = v), showFrames()) }),
        frame,
        fields.select({ label: "Direction", options: [{ value: "same", label: "This one" }, { value: "all", label: "Every direction" }, ...app.views.map((v) => ({ value: v, label: VIEW_NAMES[v] }))], value: to.view, onchange: set("view") }),
        fields.checkbox({ text: "Mirrored", value: false, onchange: set("mirror") }),
        fields.checkbox({ text: `Only the layer "${app.layer?.name}"`, value: true, onchange: set("layer") }),
        says,
      ),
      buttons: [{ label: "Cancel" }, { label: "Copy", value: true, kind: "primary", check: () => targets().length > 0 }],
    });
    if (!answer) return;
    const keys = targets();
    app.doc.change(`copy the picture to ${keys.length} frame${keys.length > 1 ? "s" : ""}`, (tx) => {
      // The one it's taken from goes last: mirrored, it changes too.
      for (const k of [...keys.filter((k) => k !== key), ...keys.filter((k) => k === key)]) edit.copyPicture(tx, key, k, { mirror: to.mirror, layers: to.layer ? [app.at.layer] : null, refs: false });
    });
    toast(keys.length > 1 ? `Copied to ${keys.length} pictures.` : "Copied.", { time: 2500 });
  };

  const frameMenu = (e) =>
    menu(e, [
      { label: "Add a copy behind it", icon: "copy", keys: "Alt+N", run: () => add(false) },
      { label: "Add an empty frame", icon: "plus", keys: "Alt+B", run: () => add(true) },
      { label: "Add in-betweens...", icon: "layers", disabled: !app.model.rig, run: () => void between() },
      { label: "Copy this picture to...", icon: "paste", run: () => void copyTo() },
      "-",
      { label: "Move it earlier", icon: "chevron-left", disabled: app.at.index === 0, run: () => shift(-1) },
      { label: "Move it later", icon: "chevron-right", disabled: app.at.index === app.animation.frames.length - 1, run: () => shift(1) },
      { label: "The hit lands here", icon: "target", checked: app.animation.hit_frame === app.at.index, run: () => app.doc.edit("choose the hit frame", (m) => { const a = animationOf(m, app.at.animation); a.hit_frame = a.hit_frame === app.at.index ? null : app.at.index; }) },
      "-",
      { label: markedFrames().length > 1 ? `Delete ${markedFrames().length} frames` : "Delete the frame", icon: "trash", keys: "Alt+C", danger: true, disabled: app.animation.frames.length < 2, run: remove },
    ]);

  // ---- What can be done with animations -------------------------------------------------------------------

  async function newAnimation() {
    const { model } = app;
    const missing = Object.keys(GAME_ANIMATIONS).filter((id) => !animationOf(model, id));
    const now = { id: missing[0] ?? "", from: "empty", views: null, count: usual(missing[0]).count };
    const name = fields.text({ label: "Name", value: now.id, tidy: fileId, suggestions: missing, help: missing.length ? `The game still looks for: ${missing.join(", ")}` : "The game has all it looks for. Others can be called by a script.", check: (v) => (!v ? "It needs a name." : animationOf(model, fileId(v)) && "There is one with this name."), onchange: (v) => ((now.id = fileId(v)), (now.count = usual(now.id).count), more()) });
    const count = h("div.field-slot");
    const from = h("div.field-slot");
    const more = () => {
      const posable = Boolean(model.rig && ANIMATIONS[now.id]);
      if (now.from === "posed" && !posable) now.from = "empty";
      fill(from, fields.select({ label: "Begin with", options: [{ value: "empty", label: "Empty frames" }, ...(posable ? [{ value: "posed", label: "The posable body's own" }] : []), ...model.animations.map((a) => ({ value: `like:${a.id}`, label: `A copy of ${names(a.id)}` }))], value: now.from, onchange: (v) => ((now.from = v), more()) }));
      fill(count, now.from === "empty" && fields.number({ label: "Frames", min: 1, max: 32, value: now.count, help: GAME_ANIMATIONS[now.id] ? "As many as the game's people usually have" : null, onchange: (v) => (now.count = v) }));
    };
    more();
    const answer = await dialog({
      title: "New animation",
      width: 480,
      content: h("div", null, name, from, count, fields.select({ label: "Drawn from", none: "As usual", options: VIEW_SETS, value: null, onchange: (v) => (now.views = v) })),
      buttons: [{ label: "Cancel" }, { label: "Add", value: true, kind: "primary", check: () => Boolean(now.id) && !animationOf(model, now.id) }],
    });
    if (!answer) return;
    await attempt(() => addAnimation(app, { id: now.id, like: now.from.startsWith("like:") ? now.from.slice(5) : null, posed: now.from === "posed", views: now.from === "posed" ? null : now.views, ...(now.from === "empty" ? { count: now.count } : {}) }));
  }
  async function animationSettings() {
    const { id } = app.animation;
    const find = (m) => animationOf(m, id);
    const setViews = fields.select({
      label: "Drawn from",
      options: VIEW_SETS,
      value: app.animation.views,
      help: "More directions begin as copies of the nearest one. Fewer hides the rest until you take them back in.",
      onchange: (views) => app.doc.change("change the directions", (tx) => {
        const old = animationOf(tx.model, id).views;
        edit.setViews(tx, id, views);
        // The rig can really draw the new ones.
        const added = VIEW_LISTS[views].filter((v) => !VIEW_LISTS[old].includes(v));
        if (tx.model.rig && added.length) drawKeys(tx, animationOf(tx.model, id).frames.filter((f) => f.pose).flatMap((f) => added.map((v) => keyOf(f.id, v))));
      }),
    });
    await dialog({
      title: names(id),
      width: 480,
      content: h(
        "div",
        null,
        fields.number({ label: "Speed", unit: "fps", min: 1, max: 30, bind: app.doc.bind("change the speed", find, "fps") }),
        fields.checkbox({ label: "Repeats", text: "Goes on and on", bind: app.doc.bind("change the looping", find, "looping") }),
        fields.number({ label: "Hit frame", optional: true, min: 1, max: app.animation.frames.length, placeholder: "none", help: "When a blow lands. Only attacks need it.", bind: app.doc.bind("choose the hit frame", find, "hit_frame", { read: (v) => (v === null ? null : v + 1), write: (v) => (v === null || v === undefined ? null : v - 1) }) }),
        setViews,
      ),
      buttons: [{ label: "Done", kind: "primary" }],
    });
  }
  async function renameAnimation() {
    const { id } = app.animation;
    const name = await ask({ title: "Rename the animation", value: id, tidy: fileId, yes: "Rename", help: "The game looks for: " + Object.keys(GAME_ANIMATIONS).join(", "), check: (t) => t !== id && animationOf(app.model, t) && "There is one with this name." });
    if (!name || name === id) return;
    app.doc.edit("rename the animation", (m) => void (animationOf(m, id).id = name));
    app.go({ animation: name });
  }
  async function deleteAnimation() {
    const { id, frames } = app.animation;
    if (await confirm({ title: `Delete ${names(id)}?`, message: `Its ${frames.length} frames go, in every costume. You can undo it.`, yes: "Delete", danger: true })) change(app, `delete the animation ${id}`, (tx) => edit.removeAnimation(tx, id));
  }
  const animationMenu = (e) =>
    menu(e, [
      { label: "Settings...", icon: "settings", run: () => void animationSettings() },
      { label: "Rename...", icon: "edit", run: () => void renameAnimation() },
      { label: "New animation...", icon: "plus", run: () => void newAnimation() },
      "-",
      { label: "Delete", icon: "trash", danger: true, disabled: app.model.animations.length < 2, run: () => void deleteAnimation() },
    ]);

  // ---- Drawing it ------------------------------------------------------------------------------------------

  const card = (frame, index, view) => {
    const key = keyOf(frame.id, view);
    const canvas = h("canvas");
    const el = h(
      "div.frame-card",
      {
        dataset: { key },
        role: "option",
        onclick: (e) => {
          const anchor = app.at.index;
          if (e.ctrlKey || e.metaKey) {
            if (!app.marked.size) app.marked.add(app.key);
            app.marked.has(key) ? app.marked.delete(key) : app.marked.add(key);
            if (!app.marked.has(app.key)) app.marked.add(app.key);
            mark();
            app.tell("marked");
          } else if (e.shiftKey) {
            const [a, b] = [Math.min(anchor, index), Math.max(anchor, index)];
            app.marked = new Set(app.animation.frames.slice(a, b + 1).map((f) => keyOf(f.id, view)));
            app.go({ index, view });
            mark();
            app.tell("marked");
          } else {
            app.marked.clear();
            app.go({ index, view });
            mark();
            app.tell("marked");
          }
        },
        oncontextmenu: (e) => (app.go({ index, view }), frameMenu(e)),
        ondblclick: () => app.go({ mode: "draw", index, view }),
      },
      canvas,
      h("span.number", null, String(index + 1)),
      app.animation.hit_frame === index && h("span.hit", { tip: "The hit lands here" }),
    );
    drag(el, {
      threshold: 6,
      start: (e) => (e.ctrlKey || e.shiftKey ? false : undefined),
      move: (e) => {
        el.classList.add("dragging");
        strip.dataset.drop = String(dropAt(e, view));
        showDrop(e, view);
      },
      end: (e, { moved, cancelled }) => {
        el.classList.remove("dragging");
        strip.querySelector(".drop-line")?.remove();
        if (!moved || cancelled) return;
        let to = dropAt(e, view);
        if (to > index) to--;
        if (to === index) return;
        app.doc.change("move the frame", (tx) => edit.moveFrame(tx, app.at.animation, index, to));
        app.go({ index: to });
      },
    });
    cards.set(key, { el, canvas, sign: null });
    return el;
  };
  const rowCards = (view) => app.animation.frames.map((f) => cards.get(keyOf(f.id, view))?.el).filter(Boolean);
  const dropAt = (e, view) => rowCards(view).filter((c) => { const b = c.getBoundingClientRect(); return e.clientX > b.left + b.width / 2; }).length;
  const showDrop = (e, view) => {
    const row = rowCards(view);
    const at = dropAt(e, view);
    const lineEl = strip.querySelector(".drop-line") ?? strip.appendChild(h("div.drop-line"));
    const ref = row[Math.min(at, row.length - 1)];
    Object.assign(lineEl.style, { left: `${(at < row.length ? ref.offsetLeft : ref.offsetLeft + ref.offsetWidth) - 3}px`, top: `${ref.offsetTop}px`, height: `${ref.offsetHeight}px` });
  };

  const mark = () => {
    for (const [key, { el }] of cards) {
      const on = key === app.key;
      el.setAttribute("aria-selected", on);
      el.classList.toggle("marked", app.marked.has(key));
    }
  };

  let shape = "";
  let thumbs = 0;
  const paint = () => {
    thumbs = 0;
    const next = boxOf();
    const moved = !box || ["x", "y", "w", "h"].some((k) => next[k] !== box[k]);
    box = next;
    strip.style.setProperty("--thumb", `${Math.round((box.w / box.h) * 100) / 100}`);
    for (const [key, c] of cards) {
      const flat = app.flat(key);
      if (!moved && c.sign === flat) continue;
      c.sign = flat;
      drawThumb(c.canvas, key);
    }
  };
  const later = () => (thumbs ||= requestAnimationFrame(paint));

  const refresh = () => {
    const a = app.animation;
    const sign = JSON.stringify([app.model.animations.map((x) => x.id), a.id, a.views, a.hit_frame, a.fps, a.looping, a.frames.map((f) => f.id), app.set.allViews, app.set.allViews ? "" : app.at.view]);
    if (sign !== shape) {
      shape = sign;
      cards.clear();
      fill(chips, app.model.animations.map((x) => h("button.chip", { type: "button", role: "tab", "aria-selected": String(x.id === a.id), tip: names(x.id), onclick: () => app.go({ animation: x.id, index: 0 }), oncontextmenu: (e) => (app.go({ animation: x.id }), animationMenu(e)) }, x.id)), button({ icon: "plus", kind: "quiet", title: "New animation", onclick: () => void newAnimation() }));
      fill(views, app.views.map((v) => button({ label: v, kind: "quiet", class: "view", title: VIEW_NAMES[v], pressed: v === app.at.view, dataset: { view: v }, onclick: () => app.go({ view: v }) })));
      const shownViews = app.set.allViews ? app.views : [app.at.view];
      strip.classList.toggle("all", app.set.allViews);
      fill(strip, shownViews.map((v) => h("div.frame-row", { role: "listbox", "aria-label": VIEW_NAMES[v] }, app.set.allViews && h("span.row-view", null, v), a.frames.map((f, i) => card(f, i, v)), v === shownViews[0] && !app.set.allViews && h("button.add-frame", { type: "button", tip: "Add a copy of this frame", onclick: () => add(false) }, "+"))));
      fill(info, h("span", null, `${a.frames.length} frame${a.frames.length === 1 ? "" : "s"}, ${a.fps} fps${a.looping ? ", repeats" : ""}`), button({ icon: "settings", kind: "quiet", title: "Speed, repeating, directions", onclick: () => void animationSettings() }));
    }
    for (const b of views.querySelectorAll("button")) setPressed(b, b.dataset.view === app.at.view);
    mark();
    cards.get(app.key)?.el.scrollIntoView({ block: "nearest", inline: "nearest" });
    later();
  };

  const all = button({ icon: "grid", kind: "quiet", title: "Show every direction", pressed: app.set.allViews, onclick: () => app.use({ allViews: !app.set.allViews }) });
  const el = h(
    "div.timeline",
    null,
    h(
      "div.timeline-bar",
      null,
      chips,
      h("span.spacer"),
      info,
      h("span.divider"),
      button({ icon: "copy", kind: "quiet", title: "Add a copy of this frame", keys: "Alt+N", onclick: () => add(false) }),
      button({ icon: "trash", kind: "quiet", title: "Delete the frame", keys: "Alt+C", onclick: remove }),
      button({ icon: "more", kind: "quiet", title: "More for this frame", onclick: (e) => frameMenu(e.currentTarget) }),
      h("span.divider"),
      all,
    ),
    h("div.timeline-body", null, views, strip),
  );

  const drawable = () => app.at.mode !== "lineup";
  const arrows = () => drawable() && !app.nudges;
  shortcuts.add(
    { keys: "Left", label: "Frame before", group: "Frames", repeat: true, when: arrows, run: () => app.step(-1) },
    { keys: "Right", label: "Next frame", group: "Frames", repeat: true, when: arrows, run: () => app.step(1) },
    { keys: ",", label: "Frame before", group: "Frames", repeat: true, when: drawable, run: () => app.step(-1) },
    { keys: ".", label: "Next frame", group: "Frames", repeat: true, when: drawable, run: () => app.step(1) },
    { keys: "Up", label: "Turn one way", group: "Frames", repeat: true, when: arrows, run: () => app.turn(-1) },
    { keys: "Down", label: "Turn the other way", group: "Frames", repeat: true, when: arrows, run: () => app.turn(1) },
    { keys: "Home", label: "First frame", group: "Frames", when: drawable, run: () => app.go({ index: 0 }) },
    { keys: "End", label: "Last frame", group: "Frames", when: drawable, run: () => app.go({ index: app.animation.frames.length - 1 }) },
    { keys: "Alt+N", label: "Add a copy of the frame", group: "Frames", when: drawable, run: () => add(false) },
    { keys: "Alt+B", label: "Add an empty frame", group: "Frames", when: drawable, run: () => add(true) },
    { keys: "Alt+C", label: "Delete the frame", group: "Frames", when: drawable, run: remove },
  );
  shortcuts.describe("Frames", "Ctrl + click", "Choose several frames");

  app.on((what) => {
    if (what === "live" || what === "selection") return;
    if (what === "settings") setPressed(all, app.set.allViews);
    refresh();
  });
  refresh();
  return { el };
}
