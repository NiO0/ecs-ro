/**
 * Names, speech bubbles and handles over the 3D view, drawn on a canvas of their own: crisp, and cheap for hundreds. Where names
 * would cover each other, the nearer one keeps its place; others step up a little, or become a dot that can still be clicked.
 */

import { fileUrl } from "/shared/api.js";
import { loadImage } from "/shared/ui.js";

const BUBBLE = [22, 20];
const fontOf = (label, size) => `${label.strong ? 600 : 500} ${size}px "Segoe UI Variable Text", "Segoe UI", system-ui, sans-serif`;

export class Labels {
  /** @param {import("./stage.js").Stage} stage */
  constructor(stage) {
    this.stage = stage;
    this.canvas = document.createElement("canvas");
    this.canvas.className = "stage-labels";
    stage.canvas.after(this.canvas);
    this.pictures = new Map();
    /** Who draws: functions that return a list of labels. */
    this.sources = new Map();
    /** Where labels were last drawn, for clicks on them: `{box, thing}`. */
    this.spots = [];
    this.stop = stage.onFrame(() => this.draw());
  }

  dispose() {
    this.stop();
    this.canvas.remove();
  }

  /**
   * @param {string} name @param {null | (() => Label[])} list called for every frame
   * `tall`: over the head of someone who stands `at` a place, measured along the figure
   * @typedef {{at: [number, number, number], text?: string, bubble?: string, dot?: string, tone?: string, strong?: boolean, thing?: any, lift?: number, tall?: number, size?: number, weak?: boolean, handle?: {kind: "point" | "more" | "lift" | "corner" | "end" | "side" | "top"}, to?: [number, number, number], chosen?: boolean}} Label
   *   `weak`: stands on its place, and is left out where there's no room; `handle`: a grip to drag, `chosen` or not; `to`: a place it points to
   */
  from(name, list) {
    if (list) this.sources.set(name, list);
    else this.sources.delete(name);
    this.stage.wake();
  }

  picture(path) {
    if (!this.pictures.has(path)) {
      this.pictures.set(path, null);
      loadImage(fileUrl(path)).then((image) => (this.pictures.set(path, image), this.stage.wake()), () => {});
    }
    return this.pictures.get(path);
  }

  draw() {
    const { stage, canvas } = this;
    const ratio = Math.min(2, devicePixelRatio || 1);
    const [w, h] = stage.size.css;
    if (canvas.width !== Math.round(w * ratio) || canvas.height !== Math.round(h * ratio)) Object.assign(canvas, { width: Math.round(w * ratio), height: Math.round(h * ratio) });
    const ctx = canvas.getContext("2d");
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, w, h);
    ctx.imageSmoothingEnabled = false;
    this.spots = [];
    this.handles = [];
    const box = stage.canvas.getBoundingClientRect();
    const list = [];
    const up = stage.figureUp();
    for (const source of this.sources.values()) for (const label of source()) {
      const p = stage.toPage(...label.at.map((v, i) => v + up[i] * (label.tall ?? 0)));
      if (!p.seen) continue;
      const to = label.to && stage.toPage(...label.to);
      list.push({ ...label, x: p.x - box.left, y: p.y - box.top - (label.lift ?? 0), scale: p.scale, way: to && Math.atan2(to.y - p.y, to.x - p.x) });
    }
    // What's chosen comes first, then what's nearest.
    const rank = (l) => (l.strong ? 2 : l.weak ? 0 : 1);
    list.sort((a, b) => rank(b) - rank(a) || b.y - a.y || a.x - b.x);
    const taken = [];
    const clear = (x0, y0, x1, y1) => taken.every((t) => x1 + 2 <= t[0] || x0 - 2 >= t[2] || y1 + 1 <= t[1] || y0 - 1 >= t[3]);
    // Dots and bubbles stay where they are; names find room between them.
    for (const label of list) {
      let top = label.y;
      if (label.dot) {
        ctx.beginPath();
        ctx.arc(label.x, label.y, label.strong ? 8 : 6, 0, 7);
        ctx.fillStyle = label.dot;
        ctx.fill();
        ctx.lineWidth = 2;
        ctx.strokeStyle = label.strong ? "#ffd166" : "rgba(18, 20, 28, 0.85)";
        ctx.stroke();
        this.spots.push({ box: [label.x - 9, label.y - 9, label.x + 9, label.y + 9], thing: label.thing });
        taken.push([label.x - 7, label.y - 7, label.x + 7, label.y + 7]);
        top -= 10;
      }
      if (label.bubble) {
        const image = this.picture(`assets/ui/npc_roles/${label.bubble.toLowerCase()}.png`);
        const by = label.scale > 34 ? 2 : 1;
        const [bw, bh] = [BUBBLE[0] * by, BUBBLE[1] * by];
        top -= bh;
        if (image) ctx.drawImage(image, 0, 0, ...BUBBLE, Math.round(label.x - bw / 2), Math.round(top), bw, bh);
        taken.push([label.x - bw / 2, top, label.x + bw / 2, top + bh]);
      }
      label.top = top;
    }
    const names = [];
    for (const label of list) {
      if (!label.text) continue;
      const { top } = label;
      const size = label.size ?? (label.strong ? 12.5 : 11.5);
      ctx.font = fontOf(label, size);
      const wide = ctx.measureText(label.text).width + 14;
      const high = size + 8;
      const x = Math.round(label.x - wide / 2);
      const home = Math.round(label.weak ? top - high / 2 : top - high - 3);
      if (label.weak && !clear(x, home, x + wide, home + high)) continue;
      const y = [0, 1, 2].map((n) => home - n * (high + 3)).find((y) => clear(x, y, x + wide, y + high));
      if (y === undefined && !label.strong) {
        ctx.beginPath();
        ctx.arc(label.x, home + high / 2, 4.5, 0, 7);
        ctx.fillStyle = label.tone ?? "#f4efe4";
        ctx.fill();
        ctx.lineWidth = 2;
        ctx.strokeStyle = "rgba(18, 20, 28, 0.85)";
        ctx.stroke();
        this.spots.push({ box: [label.x - 7, home + high / 2 - 7, label.x + 7, home + high / 2 + 7], thing: label.thing });
        continue;
      }
      names.push([label, x, y ?? home, wide, high, size]);
      taken.push([x, y ?? home, x + wide, (y ?? home) + high]);
      if (y < home) {
        ctx.fillStyle = "rgba(18, 20, 28, 0.6)";
        ctx.fillRect(Math.round(label.x), y + high, 1.5, home - y);
      }
    }
    for (const name of names) this.name(ctx, ...name);
    for (const label of list) if (label.handle) this.handle(ctx, label);
    // A click finds the last one: that should be the most important one.
    this.spots.reverse();
  }

  /** A grip: a round one on a point, a small one between two, and arrows for up and down or to where it can be pulled. */
  handle(ctx, { handle, strong, chosen, x, y, way }) {
    const { kind } = handle;
    if (way !== undefined && (kind === "end" || kind === "side")) return this.arrow(ctx, { handle, strong, x, y, way });
    const r = (kind === "lift" ? 12 : kind === "top" ? 10 : kind === "more" ? 5.5 : 8) + (strong ? 2 : 0);
    ctx.beginPath();
    if (kind === "lift" || kind === "top") ctx.roundRect(x - r * 0.8, y - r, r * 1.6, r * 2, 6);
    else if (kind === "corner") ctx.roundRect(x - r * 0.8, y - r * 0.8, r * 1.6, r * 1.6, 3);
    else ctx.arc(x, y, r, 0, 7);
    ctx.fillStyle = strong || chosen ? "#ffd166" : kind === "more" ? "rgba(255, 250, 235, 0.72)" : "#fffaeb";
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = "rgba(18, 20, 28, 0.9)";
    ctx.stroke();
    ctx.beginPath();
    if (kind === "lift" || kind === "top") {
      for (const way of [-1, 1]) {
        ctx.moveTo(x - r * 0.38, y + way * r * 0.3);
        ctx.lineTo(x, y + way * r * 0.68);
        ctx.lineTo(x + r * 0.38, y + way * r * 0.3);
      }
      ctx.moveTo(x, y - r * 0.6);
      ctx.lineTo(x, y + r * 0.6);
    } else if (kind === "more") {
      ctx.moveTo(x - 3, y);
      ctx.lineTo(x + 3, y);
      ctx.moveTo(x, y - 3);
      ctx.lineTo(x, y + 3);
    }
    ctx.lineWidth = kind === "more" ? 1.5 : 2;
    ctx.stroke();
    this.handles.push({ handle, x, y, r: Math.max(r, 9) + 3 });
  }

  /** The end of a line, which is pulled on; or the side of a path, which is pulled out and in. */
  arrow(ctx, { handle, strong, x, y, way }) {
    const end = handle.kind === "end";
    const r = (end ? 9 : 7) + (strong ? 2 : 0);
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(way);
    ctx.beginPath();
    if (end) {
      ctx.arc(0, 0, r, 0.6, Math.PI * 2 - 0.6);
      ctx.lineTo(r * 1.75, 0);
      ctx.closePath();
    } else ctx.roundRect(-r * 1.25, -r * 0.8, r * 2.5, r * 1.6, 5);
    ctx.fillStyle = strong ? "#ffd166" : "#fffaeb";
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = "rgba(18, 20, 28, 0.9)";
    ctx.stroke();
    ctx.beginPath();
    if (end) ctx.arc(0, 0, 2.2, 0, 7);
    else {
      for (const side of [-1, 1]) {
        ctx.moveTo(side * r * 0.35, -r * 0.4);
        ctx.lineTo(side * r * 0.8, 0);
        ctx.lineTo(side * r * 0.35, r * 0.4);
      }
    }
    ctx.lineWidth = 1.75;
    ctx.stroke();
    ctx.restore();
    this.handles.push({ handle, x, y, r: r + 4 });
  }

  /** Whether a place on the page is within so many pixels of a grip that `which` takes. */
  nearHandle(pageX, pageY, far, which) {
    const box = this.stage.canvas.getBoundingClientRect();
    const [px, py] = [pageX - box.left, pageY - box.top];
    return (this.handles ?? []).some(({ handle, x, y, r }) => which(handle) && Math.hypot(x - px, y - py) <= r + far);
  }

  /** The grip at a place on the page: the nearest, if they are close together. */
  handleUnder(pageX, pageY) {
    const box = this.stage.canvas.getBoundingClientRect();
    const [px, py] = [pageX - box.left, pageY - box.top];
    let best = null;
    for (const { handle, x, y, r } of this.handles ?? []) {
      const far = Math.hypot(x - px, y - py);
      if (far <= r && (!best || far < best.far)) best = { handle, far };
    }
    return best?.handle ?? null;
  }

  name(ctx, label, x, y, wide, high, size) {
    ctx.font = fontOf(label, size);
    ctx.fillStyle = label.strong ? "#ffd166" : "rgba(18, 20, 28, 0.78)";
    ctx.beginPath();
    ctx.roundRect(x, y, wide, high, 5);
    ctx.fill();
    if (label.tone && !label.strong) {
      ctx.fillStyle = label.tone;
      ctx.fillRect(x, y + 4, 3, high - 8);
    }
    ctx.fillStyle = label.strong ? "#241a05" : "#f4efe4";
    ctx.textBaseline = "middle";
    ctx.fillText(label.text, x + 7, y + high / 2 + 0.5);
    if (label.thing) this.spots.push({ box: [x, y, x + wide, y + high], thing: label.thing });
  }

  /** The thing whose label is at a place on the page. */
  under(pageX, pageY) {
    const box = this.stage.canvas.getBoundingClientRect();
    const [x, y] = [pageX - box.left, pageY - box.top];
    return this.spots.findLast(({ box: [x0, y0, x1, y1] }) => x >= x0 && x <= x1 && y >= y0 && y <= y1)?.thing ?? null;
  }
}
