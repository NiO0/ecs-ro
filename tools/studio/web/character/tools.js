/** The tools for drawing: what a press, a drag and the keys do on the canvas while the mode is "draw". */

import { attempt } from "../shared/api.js";
import { shortcuts, toast } from "../shared/ui.js";
import { takesText } from "../shared/ui/shortcuts.js";
import { encodePng } from "../../lib/png.js";
import { pixelsOf } from "../../lib/character/create.js";
import { bringPicture, readPicture } from "./pictures.js";
import { hexToPixel, pixelToHex, shadeSteps } from "../../lib/character/colour.js";
import { cropCel, fullPixels, pixelAt } from "../../lib/character/cel.js";
import { flat } from "../../lib/character/composite.js";
import { INKS, Stroke, brush, ellipse, evenLine, flipped, flood, line, outline, rectangle, turnedPicture } from "../../lib/character/pixels.js";
import { boundsOf, combined, drop, fromPoints, inverted, lasso, lift, tidy } from "../../lib/character/selection.js";
import { tellObstacle } from "./app.js";
import { allRamps } from "./ramps.js";

/** Keys as in Aseprite, where it has the tool. */
export const TOOLS = [
  { value: "marquee", icon: "marquee", title: "Select a rectangle", keys: "M" },
  { value: "lasso", icon: "lasso", title: "Select freehand", keys: "Q" },
  { value: "wand", icon: "wand", title: "Select by colour", keys: "W" },
  { value: "move", icon: "move", title: "Move the selection or the layer", keys: "V" },
  "|",
  { value: "pencil", icon: "pencil", title: "Pencil", keys: "B" },
  { value: "eraser", icon: "eraser", title: "Eraser", keys: "E" },
  { value: "bucket", icon: "bucket", title: "Fill", keys: "G" },
  { value: "line", icon: "line", title: "Line", keys: "L" },
  { value: "rectangle", icon: "rectangle", title: "Rectangle", keys: "U" },
  { value: "ellipse", icon: "ellipse", title: "Ellipse", keys: "Shift+U" },
  "|",
  { value: "shade", icon: "shade", title: "Shading brush: lighter or darker along the ramps", keys: "S" },
  { value: "dither", icon: "dither", title: "Dither brush: every second pixel", keys: "D" },
  { value: "replace", icon: "replace", title: "Replace a colour with a brush", keys: "R" },
  { value: "dropper", icon: "dropper", title: "Pick a colour", keys: "I" },
];
export const BRUSHES = new Set(["pencil", "eraser", "shade", "dither", "replace"]);
export const SHAPES = new Set(["line", "rectangle", "ellipse"]);
const SELECTORS = new Set(["marquee", "lasso", "wand"]);
/** The button that a pen's eraser end is. */
const PEN_ERASER = 5;

/** @param {import("./app.js").App} app @returns {import("./canvas.js").Handler} */
export function drawing(app) {
  let work = null;
  let hover = null;
  /** The piece that was moved last: moving it on doesn't take along what it lies on. */
  let floating = null;

  const second = (e) => e.button === 2;
  const colourOf = (e) => hexToPixel(second(e) ? app.set.second : app.set.colour);
  const mirrorAt = () => (app.set.mirror ? app.model.canvas.ground[0] : null);
  const inside = (p) => p.px >= 0 && p.py >= 0 && p.px < app.size[0] && p.py < app.size[1];
  const chosenAt = (p) => inside(p) && app.selection?.[p.py * app.size[0] + p.px] === 1;

  const inkFor = (tool, e, at) => {
    const colour = colourOf(e);
    if (tool === "eraser") return second(e) ? INKS.replace(hexToPixel(app.set.colour), 0) : INKS.erase();
    if (tool === "dither") return INKS.dither(colour);
    if (tool === "replace") return INKS.replace(at, colour);
    if (tool === "shade") {
      const steps = shadeSteps(allRamps(app).map((r) => ({ colours: r.colours })));
      return INKS.shade((app.set.shade === "lighter") !== second(e) ? steps.lighter : steps.darker);
    }
    return INKS.paint(colour);
  };
  const strokeWith = (ink) => new Stroke(app.pixels(), ...app.size, { ink, size: app.set.size, shape: app.set.shape, perfect: app.set.perfect, mirror: mirrorAt(), allowed: app.selection });

  /** The colour that's seen at a place, or that of the chosen layer. */
  const seenAt = (p) => {
    const px = flat(app.model, app.doc.celOf, app.stack(), app.key);
    return inside(p) ? px[p.py * app.size[0] + p.px] : 0;
  };
  const pickAt = (p, other) => {
    const colour = seenAt(p) || (app.layer && pixelAt(app.doc.celOf(app.layer.id, app.key), p.px, p.py));
    if (colour) app.use({ [other ? "second" : "colour"]: pixelToHex(colour) });
  };

  // ---- Moving pieces -----------------------------------------------------------------------------------

  /** Takes up what's selected, or all of the layer's picture. */
  const takeUp = () => {
    const cel = app.doc.celOf(app.layer.id, app.key);
    if (floating && floating.cel === cel && floating.layer === app.layer.id && floating.key === app.key && floating.selection === app.selection) return floating;
    const lifted = lift(fullPixels(cel, ...app.size), app.selection, ...app.size);
    return lifted && { ...lifted, whole: !app.selection };
  };
  /** Puts a piece down and makes the step. */
  const putDown = (label, taken, piece, group) => {
    const { px, mask } = drop(taken.under, piece, ...app.size);
    const [before, after] = [app.selection, taken.whole ? null : tidy(mask)];
    const cel = app.paint(label, px, { group, also: { undo: () => (app.selection = before), redo: () => (app.selection = after) }, everywhere: false });
    app.selection = after;
    floating = { under: taken.under, piece, cel, layer: app.layer.id, key: app.key, selection: after, whole: taken.whole };
    app.tell("selection");
  };

  const ready = () => {
    const { obstacle } = app;
    if (obstacle) tellObstacle(obstacle);
    return !obstacle;
  };

  const shapeOf = (tool, a, b, e) => {
    let [x1, y1] = [b.px, b.py];
    let [x0, y0] = [a.px, a.py];
    if (tool === "line") {
      return (e.shiftKey ? evenLine : line)(x0, y0, x1, y1);
    }
    if (e.shiftKey) {
      const side = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0));
      [x1, y1] = [x0 + side * (x1 < x0 ? -1 : 1), y0 + side * (y1 < y0 ? -1 : 1)];
    }
    if (e.ctrlKey) [x0, y0] = [2 * a.px - x1, 2 * a.py - y1]; // from the middle
    return (tool === "rectangle" ? rectangle : ellipse)(x0, y0, x1, y1, app.set.filled);
  };

  const handler = {
    down(p, e) {
      const tool = e.button === PEN_ERASER ? "eraser" : app.set.tool;
      if (e.altKey || tool === "dropper") {
        work = { kind: "pick", other: second(e) };
        pickAt(p, work.other);
        return true;
      }
      if (tool === "move" || (SELECTORS.has(tool) && chosenAt(p) && !e.shiftKey && !second(e))) {
        if (!ready()) return false;
        const taken = takeUp();
        if (!taken) {
          toast(app.selection ? "There's nothing on this layer in the selection." : "There's nothing on this layer to move here.", { kind: "info" });
          return false;
        }
        work = { kind: "move", taken, from: p, dx: 0, dy: 0 };
        return true;
      }
      if (SELECTORS.has(tool)) {
        const how = e.shiftKey ? "add" : second(e) ? "subtract" : "replace";
        if (tool === "wand") {
          if (!inside(p)) return false;
          const px = app.layer && !e.ctrlKey ? app.pixels() : flat(app.model, app.doc.celOf, app.stack(), app.key);
          app.select(combined(app.selection, fromPoints(flood(px, ...app.size, p.px, p.py, { all: !app.set.contiguous, diagonal: app.set.diagonal }), ...app.size), how));
          return false;
        }
        work = { kind: "select", tool, from: p, path: [[p.px, p.py]], how, old: app.selection };
        return true;
      }
      if (!ready()) return false;
      if (tool === "bucket") {
        fill(p, e);
        return false;
      }
      if (SHAPES.has(tool)) {
        work = { kind: "shape", tool, from: p, stroke: strokeWith(INKS.paint(colourOf(e))) };
        // Lines drawn out aren't thinned: they're thin already.
        work.stroke.set(shapeOf(tool, p, p, e));
      } else {
        const at = inside(p) ? colourUnder(p) : 0;
        if (tool === "replace" && !at) {
          toast("Begin on the colour that you want to replace.", { kind: "info" });
          return false;
        }
        const stroke = strokeWith(inkFor(tool, e, at));
        // Shift goes on from where the last stroke ended, in a straight line.
        if (e.shiftKey && handler.last?.key === app.key) stroke.to(...handler.last.at);
        stroke.to(p.px, p.py);
        work = { kind: "brush", tool, stroke };
      }
      app.sketch(work.stroke.px);
      return true;
    },

    move(places, e) {
      const p = places.at(-1);
      hover = p;
      if (!work) return;
      if (work.kind === "pick") return pickAt(p, work.other);
      if (work.kind === "brush") {
        for (const q of places) work.stroke.to(q.px, q.py);
        app.sketch(work.stroke.px);
      } else if (work.kind === "shape") {
        work.to = p;
        work.stroke.set(shapeOf(work.tool, work.from, p, e));
        app.sketch(work.stroke.px);
      } else if (work.kind === "move") {
        [work.dx, work.dy] = [p.px - work.from.px, p.py - work.from.py];
        if (e.shiftKey) Math.abs(work.dx) > Math.abs(work.dy) ? (work.dy = 0) : (work.dx = 0);
        const piece = { ...work.taken.piece, x: work.taken.piece.x + work.dx, y: work.taken.piece.y + work.dy };
        const { px, mask } = drop(work.taken.under, piece, ...app.size);
        if (!work.taken.whole) work.shown = mask;
        app.sketch(px);
      } else if (work.kind === "select") {
        for (const q of places) work.path.push([q.px, q.py]);
        const clamp = (v, most) => Math.max(0, Math.min(most - 1, v));
        const [w, h] = app.size;
        const added =
          work.tool === "lasso"
            ? lasso(work.path, w, h)
            : fromPoints(rectangle(clamp(work.from.px, w), clamp(work.from.py, h), clamp(p.px, w), clamp(p.py, h), true), w, h);
        work.changed = true;
        app.select(combined(work.old, added, work.how));
      }
    },

    up(p) {
      const done = work;
      work = null;
      if (!done) return;
      if (!p) {
        app.sketch(null);
        if (done.kind === "select") app.select(done.old);
        return;
      }
      if (done.kind === "brush" || done.kind === "shape") {
        if (done.kind === "brush") handler.last = { key: app.key, at: done.stroke.path.at(-1) };
        const label = { pencil: "draw", eraser: "erase", shade: "shade", dither: "dither", replace: "replace a colour", line: "draw a line", rectangle: "draw a rectangle", ellipse: "draw an ellipse" }[done.tool];
        // Onto what's there now: the rig may have drawn the frame again meanwhile.
        const [{ before, px }, after] = [done.stroke, app.pixels()];
        for (let i = 0; i < px.length; i++) if (px[i] !== before[i]) after[i] = px[i];
        app.paint(label, after);
      } else if (done.kind === "move") {
        if (!done.dx && !done.dy) return app.sketch(null);
        const { piece } = done.taken;
        putDown("move", done.taken, { ...piece, x: piece.x + done.dx, y: piece.y + done.dy });
      } else if (done.kind === "select" && !done.changed) app.select(done.how === "replace" ? null : done.old); // a click beside it lets go
    },

    hover(p) {
      hover = p;
    },

    cursor(p) {
      const { tool } = app.set;
      if (tool === "move" || (SELECTORS.has(tool) && chosenAt(p))) return "move";
      return "crosshair";
    },

    draw(ctx, view) {
      if (work?.kind === "move" && work.shown) {
        const box = boundsOf(work.shown, ...app.size);
        if (box) {
          ctx.strokeStyle = "#fff";
          const [x, y] = view.toScreen(box.x, box.y);
          ctx.strokeRect(x + 0.5, y + 0.5, box.w * view.zoom, box.h * view.zoom);
        }
      }
      const { tool } = app.set;
      if (!hover || work?.kind === "move" || view.zoom < 2) return;
      // The pixels that the brush would touch.
      const tip = BRUSHES.has(tool) ? brush(app.set.size, app.set.shape) : SHAPES.has(tool) || tool === "bucket" || tool === "dropper" ? [[0, 0]] : null;
      if (!tip) return;
      const cells = new Set(tip.map(([x, y]) => `${x},${y}`));
      const paths = [];
      const at = [hover.px, ...(app.set.mirror && BRUSHES.has(tool) ? [2 * app.model.canvas.ground[0] - 1 - hover.px] : [])];
      at.forEach((cx, i) => {
        for (const [tx, ty] of tip) {
          const dx = i ? -tx : tx;
          const [x, y] = view.toScreen(cx + dx, hover.py + ty);
          const z = view.zoom;
          const none = (a, b) => !cells.has(`${i ? -(dx + a) : dx + a},${ty + b}`);
          if (none(-1, 0)) paths.push([x, y, x, y + z]);
          if (none(1, 0)) paths.push([x + z, y, x + z, y + z]);
          if (none(0, -1)) paths.push([x, y, x + z, y]);
          if (none(0, 1)) paths.push([x, y + z, x + z, y + z]);
        }
      });
      for (const [style, width] of [["rgb(0 0 0 / 80%)", 3], ["#fff", 1]]) {
        ctx.strokeStyle = style;
        ctx.lineWidth = width;
        ctx.beginPath();
        for (const [x0, y0, x1, y1] of paths) {
          ctx.moveTo(x0 + 0.5, y0 + 0.5);
          ctx.lineTo(x1 + 0.5, y1 + 0.5);
        }
        ctx.stroke();
      }
    },
  };

  /** The colour that "replace" begins on. */
  function colourUnder(p) {
    return pixelAt(app.doc.celOf(app.layer.id, app.key), p.px, p.py);
  }

  function fill(p, e) {
    if (!inside(p)) return;
    const [w, h] = app.size;
    const colour = second(e) ? hexToPixel(app.set.second) : app.ink;
    const px = app.pixels();
    const from = px[p.py * w + p.px];
    // On several frames the shapes differ, so the colour is what's filled there, not the place.
    const others = app.targets();
    if (others.length && !app.set.contiguous) {
      if (!from) return toast("Filling the empty parts of many frames isn't possible. Begin on a colour.", { kind: "info" });
      const { id } = app.layer;
      app.doc.change(`replace a colour on ${others.length + 1} frames`, (tx) => {
        for (const key of [app.key, ...others]) {
          const all = fullPixels(tx.cel(id, key), w, h);
          for (let i = 0; i < all.length; i++) if (all[i] === from) all[i] = colour;
          tx.set(id, key, cropCel(all, w, h));
        }
      });
      return;
    }
    const points = flood(px, w, h, p.px, p.py, { all: !app.set.contiguous, diagonal: app.set.diagonal, allowed: app.selection });
    for (const [x, y] of points) px[y * w + x] = colour;
    app.paint("fill", px);
  }

  // ---- What menus and keys do ----------------------------------------------------------------------------

  const actions = {
    all: () => app.select(new Uint8Array(app.size[0] * app.size[1]).fill(1)),
    none: () => app.select(null),
    invert: () => app.select(app.selection ? inverted(app.selection) : null),
    picture: () => app.layer && app.select(tidy(Uint8Array.from(app.pixels(), (p) => (p ? 1 : 0)))),
    copy() {
      if (!app.layer) return false;
      const lifted = lift(app.pixels(), app.selection, ...app.size);
      if (!lifted?.piece.px.some(Boolean)) {
        toast(`There's nothing on "${app.layer.name}" to copy${app.selection ? " in the selection" : " here"}.`, { kind: "info" });
        return false;
      }
      app.clipboard = lifted.piece;
      // Other programs can paste it too. Where that isn't allowed, it still works in here.
      const { w, h, px } = lifted.piece;
      app.copiedOut = false;
      app.leftSince = false;
      const file = encodePng({ width: w, height: h, data: new Uint8ClampedArray(px.slice().buffer) }).then((bytes) => new Blob([bytes], { type: "image/png" }));
      Promise.resolve()
        .then(() => navigator.clipboard.write([new ClipboardItem({ "image/png": file })]))
        .then(() => (app.copiedOut = true), () => {});
      toast("Copied.", { time: 1200 });
      return true;
    },
    cut() {
      if (ready() && actions.copy()) actions.clear("cut");
    },
    /** Pastes at the place it was copied from, so it lands right on other frames. */
    paste() {
      if (!app.clipboard) return toast("Copy something first (Ctrl+C), here or in another program.", { kind: "info" });
      if (!ready()) return;
      putDown("paste", { under: app.pixels(), whole: false }, { ...app.clipboard });
      app.use({ tool: "move" });
    },
    /** Pastes a picture from another program in the middle of what's drawn; one that's bigger than the canvas is a sheet to cut. @param {File} file */
    async pasteFile(file) {
      const image = await readPicture(file);
      const px = pixelsOf(image);
      const own = app.clipboard;
      // What was copied here comes back this way too, and still knows its place.
      const same = own && own.w === image.width && own.h === image.height && own.px.every((p, i) => p >>> 24 !== 255 || p === px[i]);
      if (same || (own && !app.copiedOut && !app.leftSince)) return actions.paste();
      const [w, h] = app.size;
      if (image.width > w || image.height > h) return bringPicture(app, new File([file], "Pasted picture.png", { type: "image/png" }));
      if (!ready()) return;
      const at = app.flat(app.key).cel ?? { x: 0, y: 0, w, h };
      const middle = (from, size, piece, all) => Math.min(all - piece, Math.max(0, Math.round(from + (size - piece) / 2)));
      putDown("paste", { under: app.pixels(), whole: false }, { x: middle(at.x, at.w, image.width, w), y: middle(at.y, at.h, image.height, h), w: image.width, h: image.height, px, mask: Uint8Array.from(px, (p) => (p ? 1 : 0)) });
      app.use({ tool: "move" });
    },
    clear(label = "clear") {
      if (!ready()) return;
      const px = app.pixels();
      for (let i = 0; i < px.length; i++) if (!app.selection || app.selection[i]) px[i] = 0;
      app.paint(label, px, { everywhere: label === "clear" });
    },
    /** @param {(p: object) => object} turn a picture into another */
    transform(label, turn) {
      if (!ready()) return;
      const taken = takeUp();
      if (!taken) return;
      const { piece } = taken;
      const mask = { w: piece.w, h: piece.h, px: Uint32Array.from(piece.mask) };
      const [now, shape] = [turn(piece), turn(mask)];
      // It turns about its middle. Half pixels are cut off, not rounded, so that four turns end where they began.
      const [x, y] = [piece.x + Math.trunc((piece.w - now.w) / 2), piece.y + Math.trunc((piece.h - now.h) / 2)];
      putDown(label, taken, { x, y, w: now.w, h: now.h, px: now.px, mask: Uint8Array.from(shape.px) });
    },
    flipX: () => actions.transform("flip", (p) => flipped(p, "x")),
    flipY: () => actions.transform("flip", (p) => flipped(p, "y")),
    turnRight: () => actions.transform("turn", (p) => turnedPicture(p, 1)),
    turnLeft: () => actions.transform("turn", (p) => turnedPicture(p, -1)),
    nudge(dx, dy) {
      if (!ready()) return;
      const taken = takeUp();
      if (taken) putDown("nudge", taken, { ...taken.piece, x: taken.piece.x + dx, y: taken.piece.y + dy }, `nudge:${app.key}`);
    },
    outline() {
      if (!ready()) return;
      const px = app.pixels();
      for (const [x, y] of outline(px, ...app.size)) if (!app.selection || app.selection[y * app.size[0] + x]) px[y * app.size[0] + x] = app.ink;
      app.paint("outline", px, { everywhere: false });
    },
  };

  const when = () => app.at.mode === "draw";
  let waiting = 0;
  addEventListener("paste", (e) => {
    if (!when() || takesText(e.target) || document.querySelector("dialog[open]")) return;
    clearTimeout(waiting);
    e.preventDefault();
    const file = [...(e.clipboardData?.files ?? [])].find((f) => f.type === "image/png");
    if (file) void attempt(() => actions.pasteFile(file), "Couldn't paste");
    else actions.paste();
  });
  addEventListener("blur", () => (app.leftSince = true));
  const moves = () => app.nudges;
  const arrows = { Left: [-1, 0], Right: [1, 0], Up: [0, -1], Down: [0, 1] };
  const nudges = Object.entries(arrows).flatMap(([key, [dx, dy]]) => [
    { keys: key, when: moves, repeat: true, run: () => actions.nudge(dx, dy) },
    { keys: `Shift+${key}`, when: moves, repeat: true, run: () => actions.nudge(dx * 8, dy * 8) },
  ]);
  shortcuts.add(
    ...nudges,
    { keys: "Ctrl+A", label: "Select everything", group: "Selection", when, run: actions.all },
    { keys: "Ctrl+D", label: "Select nothing", group: "Selection", when, run: actions.none },
    { keys: "Ctrl+Shift+I", label: "Select the rest instead", group: "Selection", when, run: actions.invert },
    { keys: "Ctrl+C", label: "Copy", group: "Selection", when, run: actions.copy },
    { keys: "Ctrl+X", label: "Cut", group: "Selection", when, run: actions.cut },
    // The browser's own paste event brings pictures from other programs without asking first. If none comes, it's what was copied here.
    { keys: "Ctrl+V", label: "Paste, from other programs too", group: "Selection", when, run: () => ((waiting = setTimeout(actions.paste, 100)), false) },
    { keys: ["Del", "Backspace"], label: "Clear", group: "Selection", when, run: () => actions.clear() },
    { keys: "Shift+H", label: "Flip left and right", group: "Selection", when, run: actions.flipX },
    { keys: "Shift+V", label: "Flip up and down", group: "Selection", when, run: actions.flipY },
    { keys: "Esc", when: () => when() && Boolean(app.selection), run: actions.none },
    { keys: "X", label: "Swap the two colours", group: "Drawing", when, run: () => app.use({ colour: app.set.second, second: app.set.colour }) },
    { keys: "[", label: "Smaller brush", group: "Drawing", when, repeat: true, run: () => app.use({ size: Math.max(1, app.set.size - 1) }) },
    { keys: "]", label: "Bigger brush", group: "Drawing", when, repeat: true, run: () => app.use({ size: Math.min(24, app.set.size + 1) }) },
  );
  shortcuts.describe("Selection", "Arrows", "Move it by a pixel (Shift: 8)");
  shortcuts.describe("Drawing", "Alt + click", "Pick a colour");
  shortcuts.describe("Drawing", "Right button", "Use the second colour");
  shortcuts.describe("Drawing", "Shift + click", "Draw a line from the last stroke");

  return Object.assign(handler, { actions, busy: () => Boolean(work) });
}
