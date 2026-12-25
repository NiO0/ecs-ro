/**
 * The big canvas: shows the frame with everything around it (onion skin, grid, selection), zooms and pans, and gives pointers on to the
 * tool, the pose or the anchors, whichever is at work.
 */

import { fileUrl } from "../shared/api.js";
import { deviceBox, h, liveCanvas, loadImage } from "../shared/ui.js";
import { fromPixel } from "../../lib/character/colour.js";
import { layWorn } from "../../lib/character/composite.js";
import { keyOf } from "../../lib/character/model.js";
import { edges } from "../../lib/character/selection.js";
import { canvasOf } from "./app.js";

/** How far the game's heads reach above the neck, with room for a hat. */
const HEAD = 40;
export const ZOOMS = [1, 2, 3, 4, 5, 6, 8, 10, 12, 16, 20, 24, 32];

/** What can lie behind a character: the game's ground, seen at the size its pixels have there. */
export const BACKGROUNDS = {
  checker: { name: "Nothing", icon: "grid" },
  grass: { name: "Grass", image: "art/textures/grass.png" },
  cobble: { name: "Stone", image: "art/textures/cobble.png" },
  dark: { name: "Dark", colour: "#17141f" },
  light: { name: "Light", colour: "#d9d3c4" },
};

/** Fills a rectangle with a background. @param {number} scale screen pixels for one of the character's */
export function paintBackground(ctx, name, x, y, w, h, scale, ready = () => {}) {
  const { image, colour } = BACKGROUNDS[name] ?? BACKGROUNDS.checker;
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, w, h);
  ctx.clip();
  if (image) {
    const loaded = pictures.get(image);
    if (!loaded) {
      pictures.set(image, "loading");
      loadImage(fileUrl(image)).then((i) => (pictures.set(image, i), ready()), () => pictures.set(image, "missing"));
    }
    if (loaded instanceof Image) {
      const [tw, th] = [loaded.width * scale, loaded.height * scale];
      ctx.imageSmoothingEnabled = false;
      for (let ty = y; ty < y + h; ty += th) for (let tx = x; tx < x + w; tx += tw) ctx.drawImage(loaded, tx, ty, tw, th);
    } else {
      ctx.fillStyle = name === "grass" ? "#5c8a48" : "#77716c";
      ctx.fillRect(x, y, w, h);
    }
  } else if (colour) {
    ctx.fillStyle = colour;
    ctx.fillRect(x, y, w, h);
  } else {
    const size = 8 * scale;
    ctx.fillStyle = "#2a2733";
    ctx.fillRect(x, y, w, h);
    ctx.fillStyle = "#211f29";
    for (let r = 0; r * size < h; r++) for (let c = r % 2; c * size < w; c += 2) ctx.fillRect(x + c * size, y + r * size, size, size);
  }
  ctx.restore();
}
const pictures = new Map();

/**
 * What works on the canvas. All places are pixels of the character: `x`, `y` with fractions, `px`, `py` whole.
 * @typedef {object} Handler
 * @property {(p: Place, e: PointerEvent) => boolean | void} down `false` to leave it
 * @property {(ps: Place[], e: PointerEvent) => void} move while pressed; all places since the last call
 * @property {(p: Place | null, e: Event) => void} up null: it was called off
 * @property {(p: Place | null, e?: Event) => void} [hover] @property {(ctx: CanvasRenderingContext2D, view: CanvasView) => void} [draw] over everything
 * @property {(p: Place) => string} [cursor] @property {boolean} [headless] show the body without head, as the game's would be on it
 * @typedef {{x: number, y: number, px: number, py: number}} Place
 */

export class CanvasView {
  /** @param {import("./app.js").App} app @param {() => Handler} handler */
  constructor(app, handler) {
    this.app = app;
    this.handler = handler;
    this.zoom = 0;
    this.canvas = h("canvas.paper", { tabIndex: 0, "aria-label": "The frame", role: "img" });
    this.el = h("div.paper-box", null, this.canvas);
    this.live = liveCanvas(this.canvas, (ctx) => this.draw(ctx, this.canvas.width, this.canvas.height));
    this.scratch = [document.createElement("canvas"), document.createElement("canvas")];
    this.space = false;
    this.pointers();
    app.on((what) => {
      // Another size of canvas: look at all of it again.
      const size = app.size.join();
      if (this.shownSize && this.shownSize !== size) this.fit();
      this.shownSize = size;
      this.live.redraw();
      if (what === "settings" || what === "at") this.point();
    });
  }

  // ---- Where things are ------------------------------------------------------------------------------

  /** Where the pointer is on the canvas: the middle of the device pixel under it. @returns {[number, number]} */
  under(e) {
    const { left, top, ratio } = deviceBox(this.canvas);
    return [Math.floor(e.clientX * ratio + 0.01) - left + 0.5, Math.floor(e.clientY * ratio + 0.01) - top + 0.5];
  }
  /** @returns {Place} */
  place(e) {
    const [sx, sy] = this.under(e);
    const [x, y] = [(sx - this.x) / this.zoom, (sy - this.y) / this.zoom];
    return { x, y, px: Math.floor(x), py: Math.floor(y) };
  }
  /** From the character's pixels to the canvas's. */
  toScreen(x, y) {
    return [this.x + x * this.zoom, this.y + y * this.zoom];
  }

  /** What {@link CanvasView.fit} brings into sight, `[x0, y0, x1, y1]`: all that's drawn in this animation, as the canvas has a lot of room round it. */
  drawnBox() {
    const { app } = this;
    const [cw, ch] = app.size;
    let [x0, y0, x1, y1] = [cw, ch, 0, 0];
    // The game's head hangs on the neck there, or on top of the drawing.
    const headroom = app.at.mode === "anchors" && app.set.showHead;
    for (const f of app.animation.frames) {
      const { cel } = app.flat(keyOf(f.id, app.at.view));
      if (!cel) continue;
      [x0, y0, x1, y1] = [Math.min(x0, cel.x), Math.min(y0, cel.y), Math.max(x1, cel.x + cel.w), Math.max(y1, cel.y + cel.h)];
      if (headroom) y0 = Math.min(y0, (f.anchors?.[app.at.view]?.neck?.y ?? cel.y) - HEAD);
    }
    if (x1 <= x0) return [0, 0, cw, ch];
    // With the first few pixels on a frame, there's still room for the rest of it.
    const [wide, tall] = [Math.max(0, cw * 0.45 - (x1 - x0)) / 2, Math.max(0, ch * 0.6 - (y1 - y0)) / 2];
    return [Math.max(0, x0 - wide), Math.max(0, y0 - tall), Math.min(cw, x1 + wide), Math.min(ch, y1 + tall)];
  }
  /** Shows what's drawn as big as it fits. @param {number[]} [box] or this part */
  fit(box = this.drawnBox()) {
    const { width: w, height: hh } = deviceBox(this.canvas);
    if (!w || !hh) return;
    const [x0, y0, x1, y1] = box;
    this.zoom = ZOOMS.findLast((z) => z <= Math.min((w - 24) / (x1 - x0 + 4), (hh - 16) / (y1 - y0 + 4))) ?? 1;
    this.x = Math.round(w / 2 - ((x0 + x1) / 2) * this.zoom);
    this.y = Math.round(hh / 2 - ((y0 + y1) / 2) * this.zoom);
    this.moved();
    this.fitted = [this.zoom, this.x, this.y].join();
    this.fittedBox = box;
    this.fittedFor = this.app.at.mode;
  }
  /**
   * The place for the canvas grew or shrank (the timeline, the window): fits the same part again if nobody has zoomed since, or keeps the middle.
   * Not what's drawn by now: the view would jump to the first strokes on an empty frame.
   */
  resized(w, hh) {
    const [ow, oh] = this.room ?? [w, hh];
    this.room = [w, hh];
    if (!this.zoom || (ow === w && oh === hh)) return;
    if (this.fitted === [this.zoom, this.x, this.y].join()) return this.fit(this.fittedBox);
    this.x += Math.round((w - ow) / 2);
    this.y += Math.round((hh - oh) / 2);
    this.moved();
  }
  /** @param {number} zoom @param {[number, number] | null} [about] a point on the canvas that stays where it is; by default the middle */
  zoomTo(zoom, about = null) {
    const { width: w, height: hh } = deviceBox(this.canvas);
    const [ax, ay] = about ?? [w / 2, hh / 2];
    const [x, y] = [(ax - this.x) / this.zoom, (ay - this.y) / this.zoom];
    this.zoom = zoom;
    this.x = Math.round(ax - x * zoom);
    this.y = Math.round(ay - y * zoom);
    this.moved();
  }
  zoomBy(steps, about) {
    const now = ZOOMS.findIndex((z) => z >= this.zoom);
    this.zoomTo(ZOOMS[Math.max(0, Math.min(ZOOMS.length - 1, now + steps))], about);
  }
  moved() {
    // Some of it always stays in sight.
    const [cw, ch] = this.app.size;
    const { width: w, height: hh } = deviceBox(this.canvas);
    this.x = Math.max(40 - cw * this.zoom, Math.min(w - 40, this.x));
    this.y = Math.max(40 - ch * this.zoom, Math.min(hh - 40, this.y));
    this.live.redraw();
    this.onzoom?.(this.zoom);
  }

  // ---- Pointers --------------------------------------------------------------------------------------

  pointers() {
    const { canvas } = this;
    canvas.addEventListener("contextmenu", (e) => e.preventDefault());
    canvas.addEventListener("wheel", (e) => {
      e.preventDefault();
      const ratio = devicePixelRatio || 1;
      if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
        this.x -= Math.round((e.deltaX || e.deltaY) * ratio);
        this.moved();
        return;
      }
      // Touchpads send many small steps.
      this.turned = (this.turned ?? 0) + (e.deltaMode === 1 ? e.deltaY * 33 : e.deltaY);
      if (Math.abs(this.turned) < 40) return;
      this.zoomBy(this.turned > 0 ? -1 : 1, this.under(e));
      this.turned = 0;
    }, { passive: false });

    let busy = null;
    canvas.addEventListener("pointerdown", (e) => {
      if (busy) return;
      canvas.focus({ preventScroll: true });
      e.preventDefault();
      const pan = e.button === 1 || this.space;
      const place = this.place(e);
      if (!pan && this.handler().down(place, e) === false) return;
      busy = { id: e.pointerId, pan, from: [e.clientX, e.clientY, this.x, this.y], handler: this.handler(), last: place };
      canvas.setPointerCapture(e.pointerId);
      this.point();
    });
    canvas.addEventListener("pointermove", (e) => {
      const place = this.place(e);
      this.pointer = place;
      if (!busy) {
        this.handler().hover?.(place, e);
        this.point();
        this.live.redraw();
        this.onplace?.(place);
        return;
      }
      if (e.pointerId !== busy.id) return;
      // The button went up where nobody told: over another window, or while a message of the system lay over this one.
      if (!e.buttons) return finish(e, false);
      if (busy.pan) {
        const ratio = devicePixelRatio || 1;
        this.x = Math.round(busy.from[2] + (e.clientX - busy.from[0]) * ratio);
        this.y = Math.round(busy.from[3] + (e.clientY - busy.from[1]) * ratio);
        this.moved();
        return;
      }
      // A pen or a fast mouse gives more places than there are frames.
      const all = e.getCoalescedEvents?.() ?? [];
      busy.handler.move((all.length ? all : [e]).map((c) => this.place(c)), e);
      busy.last = this.place(all.at(-1) ?? e);
      this.onplace?.(place);
      this.live.redraw();
    });
    const finish = (e, off) => {
      if (!busy || (e.pointerId !== undefined && e.pointerId !== busy.id)) return;
      const { handler, pan, last } = busy;
      if (canvas.hasPointerCapture(busy.id)) canvas.releasePointerCapture(busy.id);
      busy = null;
      if (!pan) {
        const place = off ? null : this.place(e);
        // The button may go up further on than the last move that was told: without this a quick stroke ends too soon.
        if (place && (place.px !== last.px || place.py !== last.py)) handler.move([place], e);
        handler.up(place, e);
      }
      this.point();
      this.live.redraw();
    };
    canvas.addEventListener("pointerup", (e) => finish(e, false));
    canvas.addEventListener("pointercancel", (e) => finish(e, true));
    canvas.addEventListener("pointerleave", () => {
      if (busy) return;
      this.pointer = null;
      this.handler().hover?.(null);
      this.onplace?.(null);
      this.live.redraw();
    });
    // Until the button goes up, the keys belong to what it draws: Esc calls it off, and no other goes to another frame or undoes what's under it.
    addEventListener("keydown", (e) => {
      if (!busy || busy.pan || ["Shift", "Control", "Alt", "Meta"].includes(e.key)) return;
      e.stopImmediatePropagation();
      e.preventDefault();
      if (e.key === "Escape") finish({}, true);
    }, true);
    this.busy = () => Boolean(busy);
    this.panning = () => Boolean(busy?.pan);
  }

  /** Shows what a press would do by the pointer's shape. */
  point() {
    this.canvas.style.cursor = this.panning() ? "grabbing" : this.space ? "grab" : (this.pointer && this.handler().cursor?.(this.pointer)) || "crosshair";
  }

  // ---- Drawing --------------------------------------------------------------------------------------

  draw(ctx, w, hh) {
    const { app } = this;
    const [cw, ch] = app.size;
    this.resized(w, hh);
    if (!this.zoom || (this.fittedFor !== this.app.at.mode && this.fitted === [this.zoom, this.x, this.y].join())) this.fit();
    if (!this.zoom) return;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.imageSmoothingEnabled = false;
    const { zoom } = this;
    const handler = this.handler();
    paintBackground(ctx, app.set.background, this.x, this.y, cw * zoom, ch * zoom, zoom, () => this.live.redraw());
    if (app.set.onion && !handler.plain) this.onion(ctx);
    if (handler.paper) handler.paper(ctx, this);
    else this.layers(ctx);
    if (app.set.grid && zoom >= 8) this.grid(ctx, w, hh);
    this.guides(ctx, w, hh);
    if (app.selection && app.at.mode === "draw") this.ants(ctx);
    handler.draw?.(ctx, this);
  }

  /** Puts pixels as big as the character's canvas on the screen. */
  put(ctx, px, alpha = 1, which = 0) {
    const [cw, ch] = this.app.size;
    ctx.globalAlpha = alpha;
    ctx.drawImage(canvasOf({ w: cw, h: ch, px }, this.scratch[which]), this.x, this.y, cw * this.zoom, ch * this.zoom);
    ctx.globalAlpha = 1;
  }

  /** The frame itself. Layers next to each other that are equally see-through are put down together. */
  layers(ctx) {
    const { app } = this;
    const [cw, ch] = app.size;
    const own = app.at.layer;
    const alphaOf = (worn) => (worn.layer.opacity ?? 1) * (worn.layer.id === own ? 1 : app.set.others);
    let px = null;
    let alpha = 1;
    const flush = () => {
      if (px) this.put(ctx, px, alpha);
      px = null;
    };
    for (const worn of app.stack()) {
      if (worn.hidden) continue;
      const a = alphaOf(worn);
      if (px && a !== alpha) flush();
      alpha = a;
      px ??= new Uint32Array(cw * ch);
      layWorn(px, cw, ch, worn, app.celOf, app.key);
    }
    flush();
    // A mask shows where it hides, but only while it's being drawn.
    if (app.layer?.kind === "mask") {
      const mask = new Uint32Array(cw * ch);
      layWorn(mask, cw, ch, { layer: app.layer, masks: [], map: null }, app.celOf, app.key);
      this.put(ctx, mask, 0.6);
    }
  }

  /** The frames before and after, faint and coloured, to see how it moves. */
  onion(ctx) {
    const { app } = this;
    const { frames, looping } = app.animation;
    const [cw, ch] = app.size;
    const show = (offset, tint) => {
      let i = app.at.index + offset;
      if (looping) i = ((i % frames.length) + frames.length) % frames.length;
      if (!frames[i] || i === app.at.index) return;
      const { cel } = app.flat(keyOf(frames[i].id, app.at.view));
      if (!cel) return;
      const px = new Uint32Array(cw * ch);
      for (let y = 0; y < cel.h; y++) {
        for (let x = 0; x < cel.w; x++) {
          const p = cel.px[y * cel.w + x];
          if (!p) continue;
          let [r, g, b] = fromPixel(p);
          if (app.set.onionTint) [r, g, b] = [r, g, b].map((v, k) => (v * 0.35 + tint[k] * 0.65) | 0);
          px[(cel.y + y) * cw + cel.x + x] = ((255 << 24) | (b << 16) | (g << 8) | r) >>> 0;
        }
      }
      this.put(ctx, px, 0.42 / Math.abs(offset) ** 0.7);
    };
    for (let n = app.set.onionBefore; n > 0; n--) show(-n, [235, 90, 90]);
    for (let n = app.set.onionAfter; n > 0; n--) show(n, [90, 140, 240]);
  }

  grid(ctx, w, hh) {
    const [cw, ch] = this.app.size;
    const { x, y, zoom } = this;
    const [x0, x1] = [Math.max(0, Math.floor(-x / zoom)), Math.min(cw, Math.ceil((w - x) / zoom))];
    const [y0, y1] = [Math.max(0, Math.floor(-y / zoom)), Math.min(ch, Math.ceil((hh - y) / zoom))];
    for (const [step, style] of [[1, "rgb(255 255 255 / 5.5%)"], [8, "rgb(255 255 255 / 9%)"]]) {
      ctx.fillStyle = style;
      for (let c = Math.ceil(x0 / step) * step; c <= x1; c += step) ctx.fillRect(x + c * zoom, y + y0 * zoom, 1, (y1 - y0) * zoom);
      for (let r = Math.ceil(y0 / step) * step; r <= y1; r += step) ctx.fillRect(x + x0 * zoom, y + r * zoom, (x1 - x0) * zoom, 1);
    }
  }

  /** The ground point, the canvas's edge, and the line that drawing is mirrored at. */
  guides(ctx) {
    const { app, x, y, zoom } = this;
    const [cw, ch] = app.size;
    const [gx, gy] = app.model.canvas.ground;
    ctx.strokeStyle = "rgb(229 172 78 / 45%)";
    ctx.lineWidth = 1;
    ctx.strokeRect(x - 0.5, y - 0.5, cw * zoom + 1, ch * zoom + 1);
    ctx.fillStyle = "rgb(229 172 78 / 60%)";
    const [sx, sy] = this.toScreen(gx, gy);
    ctx.fillRect(sx - zoom * 6, sy, zoom * 4, 1);
    ctx.fillRect(sx + zoom * 2, sy, zoom * 4, 1);
    ctx.fillRect(sx, sy + 2, 1, zoom * 2);
    if (app.set.mirror && app.at.mode === "draw") {
      ctx.fillStyle = "rgb(127 191 232 / 75%)";
      for (let r = 0; r < ch * zoom; r += 8) ctx.fillRect(x + gx * zoom, y + r, 1, 4);
    }
  }

  /** The selection's edge, in light and dark so it's seen on everything. */
  ants(ctx) {
    const { app } = this;
    if (this.antsOf !== app.selection) {
      this.antsOf = app.selection;
      this.antLines = edges(app.selection, ...app.size);
    }
    ctx.lineWidth = 1;
    for (const [style, dash, shift] of [["rgb(0 0 0 / 85%)", [], 0], ["#fff", [4, 4], (performance.now() / 90) % 8]]) {
      ctx.strokeStyle = style;
      ctx.setLineDash(dash);
      ctx.lineDashOffset = -shift;
      ctx.beginPath();
      for (const [x0, y0, x1, y1] of this.antLines) {
        const [ax, ay] = this.toScreen(x0, y0);
        const [bx, by] = this.toScreen(x1, y1);
        ctx.moveTo(ax + 0.5, ay + 0.5);
        ctx.lineTo(bx + 0.5, by + 0.5);
      }
      ctx.stroke();
    }
    ctx.setLineDash([]);
    if (!this.antTimer) this.antTimer = setTimeout(() => ((this.antTimer = 0), this.app.selection && this.live.redraw()), 90);
  }
}

