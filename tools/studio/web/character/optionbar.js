/** The bar over the canvas: how the tool in hand works, on which frames, and how the canvas looks. */

import { button, fields, fill, h, icon, menu, setPressed, shortcuts } from "../shared/ui.js";
import { FOLLOW } from "../../lib/character/rigdraw.js";
import { BACKGROUNDS } from "./canvas.js";
import { BRUSHES, SHAPES, TOOLS } from "./tools.js";

/** @param {import("./app.js").App} app @param {{actions: object, view: import("./canvas.js").CanvasView}} o */
export function optionBar(app, { actions, view }) {
  const { set } = app;
  const toggle = (key, o) => {
    const b = button({ kind: "quiet", ...o, pressed: Boolean(app.set[key]), onclick: () => app.use({ [key]: !app.set[key] }) });
    return Object.assign(b, { sync: () => setPressed(b, app.set[key]) });
  };
  const size = fields.number({ label: "Size", min: 1, max: 24, value: set.size, onchange: (v) => app.use({ size: v }) });
  size.el.classList.add("tight");
  const shape = fields.choice({ options: [{ value: "round", icon: "ellipse", title: "Round brush" }, { value: "square", icon: "rectangle", title: "Square brush" }], value: set.shape, onchange: (v) => app.use({ shape: v }) });
  const shade = fields.choice({ options: [{ value: "lighter", label: "Lighter" }, { value: "darker", label: "Darker" }], value: set.shade, onchange: (v) => app.use({ shade: v }) });
  const toggles = {
    perfect: toggle("perfect", { label: "Thin lines", title: "Takes the corners out of freehand lines, so they stay one pixel thin" }),
    filled: toggle("filled", { label: "Filled" }),
    contiguous: toggle("contiguous", { label: "Touching", title: "Only what touches the place you click. Off: that colour everywhere" }),
    diagonal: toggle("diagonal", { label: "Corners", title: "Pixels that only touch at a corner count too" }),
    mirror: toggle("mirror", { icon: "mirror", title: "Draw mirrored on the other side", keys: "Shift+M" }),
    onion: toggle("onion", { icon: "onion", title: "Onion skin: see the frames before and after", keys: "F3" }),
    grid: toggle("grid", { icon: "grid", title: "Pixel grid (from 8 times)", keys: "#" }),
  };

  const alsoNames = { this: "Only this frame", marked: "The frames I chose", strip: "All frames of this direction", animation: "The whole animation", view: "This direction in all animations", all: "Every frame there is" };
  const also = button({ kind: "quiet", icon: "stamp", label: "", title: "Where a stroke lands besides this frame", onclick: () => menu(also, [
    { heading: "Draw on" },
    ...Object.entries(alsoNames).map(([value, label]) => ({ label, checked: app.also === value, disabled: value === "marked" && app.marked.size < 2, run: () => ((app.also = value), app.tell("settings")) })),
    { heading: "On the other frames it moves along with" },
    ...Object.entries(FOLLOW).map(([value, label]) => ({ label, checked: app.set.follow === value, run: () => app.use({ follow: value }) })),
  ]) });

  const selection = h(
    "span.row.tight",
    null,
    button({ icon: "flip-x", kind: "quiet", title: "Flip left and right", keys: "Shift+H", onclick: actions.flipX }),
    button({ icon: "flip-y", kind: "quiet", title: "Flip up and down", keys: "Shift+V", onclick: actions.flipY }),
    button({ icon: "undo", kind: "quiet", title: "Turn left", onclick: actions.turnLeft }),
    button({ icon: "redo", kind: "quiet", title: "Turn right", onclick: actions.turnRight }),
    button({ icon: "outline", kind: "quiet", title: "Draw an outline around it, in the colour in hand", onclick: actions.outline }),
  );
  const onionMore = button({ icon: "chevron-down", kind: "quiet", class: "slim", title: "Onion skin settings", onclick: () => menu(onionMore, [
    { heading: "Frames before" },
    ...[0, 1, 2, 3].map((n) => ({ label: String(n), checked: app.set.onionBefore === n, run: () => app.use({ onionBefore: n, onion: true }) })),
    { heading: "Frames after" },
    ...[0, 1, 2, 3].map((n) => ({ label: String(n), checked: app.set.onionAfter === n, run: () => app.use({ onionAfter: n, onion: true }) })),
    "-",
    { label: "Red and blue", checked: app.set.onionTint, run: () => app.use({ onionTint: !app.set.onionTint }) },
  ]) });
  const look = button({ icon: "eye", kind: "quiet", title: "How the canvas looks", onclick: () => menu(look, [
    { heading: "Behind the character" },
    ...Object.entries(BACKGROUNDS).map(([id, b]) => ({ label: b.name, checked: app.set.background === id, run: () => app.use({ background: id }) })),
    { heading: "The other layers" },
    ...[[1, "Fully"], [0.5, "Half"], [0.2, "Faint"]].map(([v, label]) => ({ label, checked: app.set.others === v, run: () => app.use({ others: v }) })),
  ]) });
  const zoom = h("button.zoom.mono", { type: "button", tip: "Fit it in", onclick: () => view.fit() }, "");
  view.onzoom = (z) => (zoom.textContent = `${z}00%`);

  const parts = h("div.options");
  const el = h(
    "div.toolbar.option-bar",
    { role: "toolbar", "aria-label": "Tool options" },
    parts,
    h("span.spacer"),
    also,
    h("span.divider"),
    toggles.mirror,
    toggles.onion,
    onionMore,
    toggles.grid,
    look,
    h("span.divider"),
    button({ icon: "zoom-out", kind: "quiet", title: "Zoom out", keys: "-", onclick: () => view.zoomBy(-1) }),
    zoom,
    button({ icon: "zoom-in", kind: "quiet", title: "Zoom in", keys: "+", onclick: () => view.zoomBy(1) }),
  );

  let shown = null;
  const refresh = () => {
    const { tool } = app.set;
    if (tool !== shown) {
      shown = tool;
      const t = TOOLS.find((x) => x.value === tool);
      fill(
        parts,
        h("span.tool-name", null, icon(t.icon), h("b", null, t.title.split(":")[0])),
        BRUSHES.has(tool) && [size, shape],
        tool === "pencil" && toggles.perfect,
        tool === "shade" && shade,
        (tool === "rectangle" || tool === "ellipse") && toggles.filled,
        (tool === "bucket" || tool === "wand") && [toggles.contiguous, toggles.diagonal],
        ["marquee", "lasso", "wand", "move"].includes(tool) && selection,
        SHAPES.has(tool) && h("span.faint", null, tool === "line" ? "Shift: even steps" : "Shift: equal sides, Ctrl: from the middle"),
      );
    }
    size.value = app.set.size;
    shape.value = app.set.shape;
    shade.value = app.set.shade;
    for (const t of Object.values(toggles)) t.sync();
    if (app.also === "marked" && app.marked.size < 2) app.also = "this";
    const count = app.targets().length;
    also.querySelector("span").textContent = count ? `${count + 1} frames` : "This frame";
    also.setAttribute("aria-pressed", String(count > 0));
  };
  app.on((what) => what !== "live" && what !== "selection" && refresh());
  refresh();

  const draws = () => app.at.mode === "draw";
  shortcuts.add(
    { keys: "Shift+M", label: "Mirror while drawing", group: "Drawing", when: draws, run: () => app.use({ mirror: !app.set.mirror }) },
    { keys: "F3", label: "Onion skin", group: "View", run: () => app.use({ onion: !app.set.onion }) },
    { keys: "#", label: "Pixel grid", group: "View", run: () => app.use({ grid: !app.set.grid }) },
    { keys: ["+", "="], label: "Zoom in", group: "View", repeat: true, run: () => view.zoomBy(1, view.pointer ? view.toScreen(view.pointer.x, view.pointer.y) : null) },
    { keys: "-", label: "Zoom out", group: "View", repeat: true, run: () => view.zoomBy(-1, view.pointer ? view.toScreen(view.pointer.x, view.pointer.y) : null) },
    { keys: "0", label: "Fit it in", group: "View", run: () => view.fit() },
    ...[1, 2, 4, 8, 16, 32].map((z, i) => ({ keys: String(i + 1), run: () => view.zoomTo(z, view.pointer ? view.toScreen(view.pointer.x, view.pointer.y) : null) })),
  );
  shortcuts.describe("View", "1 to 6", "Zoom 100% to 3200%");
  shortcuts.describe("View", "Space + drag, or middle button", "Move the canvas");
  shortcuts.describe("View", "Wheel", "Zoom");
  return { el };
}
