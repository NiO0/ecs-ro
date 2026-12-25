/**
 * Two views that take the canvas's place: the turnaround (every direction of one costume at once, for the Body and Dress modes) and the line-up (every
 * costume side by side). Both move.
 */

import { h, liveCanvas } from "../shared/ui.js";
import { VIEW_NAMES, costumeOf, keyOf } from "../../lib/character/model.js";
import { bodyOf } from "../../lib/character/rigdraw.js";
import { PARTS, flatten, renderFrame } from "../../lib/rig/index.js";
import { canvasOf } from "./app.js";
import { paintBackground } from "./canvas.js";
import { guestsFor } from "./gamesheets.js";
import { outOfDate } from "./rig.js";
import { drawCharacter } from "../shared/spritepreview.js";

/** Runs through an animation's frames at its speed; `frame()` is the one to show now. */
function clock(app) {
  let start = performance.now();
  return {
    frame(playing) {
      const { frames, fps, looping } = app.animation;
      if (!playing || frames.length < 2) return app.at.index;
      const n = Math.floor(((performance.now() - start) / 1000) * fps);
      return looping ? n % frames.length : Math.min(frames.length - 1, n % (frames.length + Math.ceil(fps * 0.6)));
    },
    restart: () => (start = performance.now()),
  };
}

/** What the rig draws just now, without putting it into the project: for sliders that are being moved. */
export class RigPreview {
  constructor(app) {
    this.app = app;
    this.sign = "";
    this.frames = new Map();
  }

  /** Which body and parts would be drawn. */
  setup() {
    const { model, source } = this.app;
    const { rig } = model;
    const own = source && !source.detached ? source.parts : [];
    const hair = own.some((p) => PARTS[p.type]?.slot === "hair");
    const parts = [...rig.parts.filter((p) => !(hair && PARTS[p.type]?.slot === "hair")), ...own];
    const sign = JSON.stringify([rig.preset, rig.body, rig.palette, parts, model.canvas]);
    if (sign !== this.sign) {
      // The old pictures stay until there are new ones, so nothing flickers.
      this.sign = sign;
      this.about = { body: bodyOf(rig), palette: rig.palette, parts, canvas: model.canvas };
      for (const f of this.frames.values()) f.old = true;
    }
  }

  /** @returns {HTMLCanvasElement | null} an older picture if there's no time for a new one */
  get(frame, view, until) {
    const key = keyOf(frame.id, view);
    const have = this.frames.get(key);
    const pose = JSON.stringify(frame.pose);
    if (have && !have.old && have.pose === pose) return have.canvas;
    if (performance.now() > until || !frame.pose) {
      this.missing = Boolean(frame.pose);
      return have?.canvas ?? null;
    }
    const drawn = renderFrame({ ...this.about, pose: frame.pose, view, trueEast: this.app.animation.views === "Eight" });
    const px = new Uint32Array(flatten(drawn).buffer);
    const canvas = canvasOf({ w: drawn.width, h: drawn.height, px });
    this.frames.set(key, { canvas, pose, old: false });
    return canvas;
  }
}

/** Every direction at once. @param {import("./app.js").App} app @param {() => boolean} active */
export function turnaround(app, active) {
  const canvas = h("canvas.paper", { "aria-label": "The character from every side" });
  const time = clock(app);
  const rig = new RigPreview(app);
  const guests = guestsFor(app);
  let playing = true;
  let hot = [];
  const el = h("div.paper-box", null, canvas);

  const live = liveCanvas(canvas, (ctx, _w, _h, ratio) => {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    const { width: W, height: H } = canvas;
    const { model } = app;
    const old = outOfDate(model);
    const stale = Boolean(model.rig) && !app.costume?.detached && (old.body || old.costumes.includes(app.source?.id));
    if (stale) rig.setup();
    const [cw, ch] = app.size;
    const views = app.views;
    // The widest space around the feet that's needed.
    const half = Math.min(cw / 2, 38);
    const scale = Math.max(1, Math.min(Math.floor((W - 20) / (views.length * half * 2)), Math.floor((H - 40) / (ch * 0.86))));
    const index = time.frame(playing);
    const frame = app.animation.frames[index];
    const [gx, gy] = model.canvas.ground;
    paintBackground(ctx, app.set.checkBackground, 0, 0, W, H, scale, () => live.redraw());
    const step = Math.min(W / views.length, half * 2.4 * scale);
    const left = Math.round((W - step * views.length) / 2);
    const top = Math.round((H + ch * 0.8 * scale) / 2);
    ctx.imageSmoothingEnabled = false;
    const until = performance.now() + 14;
    rig.missing = false;
    hot = views.map((view, i) => {
      const x = Math.round(left + step * (i + 0.5));
      if (stale) {
        const picture = rig.get(frame, view, i ? until : Infinity);
        if (picture) ctx.drawImage(picture, x - gx * scale, top - gy * scale, cw * scale, ch * scale);
      } else if (model.headless) {
        drawCharacter(ctx, { ...guests(() => live.redraw(), { weapon: false }), body: app.sheet({ headless: true }) }, { animation: app.at.animation, frame: index, view, x, y: top, scale, only: app.flat(keyOf(frame.id, view)).cel ? ["body", "head"] : [] });
      } else {
        const { cel, canvas: picture } = app.flat(keyOf(frame.id, view));
        if (picture) ctx.drawImage(picture, x + (cel.x - gx) * scale, top + (cel.y - gy) * scale, cel.w * scale, cel.h * scale);
      }
      label(ctx, VIEW_NAMES[view], x, top + 16 * ratio, ratio, view === app.at.view);
      return { view, x0: (x - step / 2) / ratio, x1: (x + step / 2) / ratio };
    });
    if (active()) requestAnimationFrame(() => live.redraw());
  });
  canvas.addEventListener("click", (e) => {
    const x = e.offsetX;
    const hit = hot.find((r) => x >= r.x0 && x < r.x1);
    if (hit) app.go({ view: hit.view });
  });
  canvas.style.cursor = "pointer";
  app.on((what) => {
    if (what === "at") time.restart();
    live.redraw();
  });
  return { el, redraw: () => live.redraw(), get playing() { return playing; }, set playing(on) { playing = on; time.restart(); live.redraw(); } };
}

function label(ctx, text, x, y, ratio, strong) {
  ctx.font = `${strong ? "600 " : ""}${Math.round(12 * ratio)}px "Segoe UI", sans-serif`;
  ctx.textAlign = "center";
  ctx.lineWidth = 3 * ratio;
  ctx.strokeStyle = "rgb(15 13 19 / 75%)";
  ctx.strokeText(text, x, y);
  ctx.fillStyle = strong ? "#f7c873" : "#f0e9db";
  ctx.fillText(text, x, y);
}

/** Every costume at once, in one direction. */
export function lineup(app, active) {
  const canvas = h("canvas.paper", { "aria-label": "All costumes" });
  const time = clock(app);
  let hot = [];
  const el = h("div.paper-box", null, canvas);
  const live = liveCanvas(canvas, (ctx, _w, _h, ratio) => {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    const { width: W, height: H } = canvas;
    const { model } = app;
    const all = [null, ...model.costumes.map((c) => c.id)];
    const [cw, ch] = app.size;
    const [half, tall] = [Math.min(cw / 2, 42), ch * 0.88];
    // As many rows as let them be biggest.
    let best = { scale: 0 };
    for (let rows = 1; rows <= all.length; rows++) {
      const columns = Math.ceil(all.length / rows);
      const scale = Math.min(Math.floor((W - 20) / (columns * half * 2)), Math.floor((H - 20 - rows * 26 * ratio) / (rows * tall)));
      if (scale > best.scale) best = { scale, rows, columns };
    }
    const { scale, rows, columns } = best.scale ? best : { scale: 1, rows: Math.ceil(all.length / 4), columns: 4 };
    paintBackground(ctx, app.set.checkBackground, 0, 0, W, H, scale, () => live.redraw());
    ctx.imageSmoothingEnabled = false;
    const frame = app.animation.frames[time.frame(true)];
    const [gx, gy] = model.canvas.ground;
    const [sx, sy] = [Math.min(W / columns, half * 2.5 * scale), H / rows];
    const left = (W - sx * columns) / 2;
    hot = all.map((id, i) => {
      const x = Math.round(left + sx * ((i % columns) + 0.5));
      const y = Math.round(sy * (Math.floor(i / columns) + 0.5) + (tall * scale) / 2 - 14 * ratio);
      const { cel, canvas: picture } = app.flat(keyOf(frame.id, app.at.view), id);
      if (picture) ctx.drawImage(picture, x + (cel.x - gx) * scale, y + (cel.y - gy) * scale, cel.w * scale, cel.h * scale);
      label(ctx, id ? costumeOf(model, id).name : "The body", x, y + 18 * ratio, ratio, id === app.at.costume);
      return { id, x0: (x - sx / 2) / ratio, x1: (x + sx / 2) / ratio, y0: (y - tall * scale) / ratio, y1: y / ratio + 24 };
    });
    if (active()) requestAnimationFrame(() => live.redraw());
  });
  const at = (e) => hot.find((r) => e.offsetX >= r.x0 && e.offsetX < r.x1 && e.offsetY >= r.y0 && e.offsetY < r.y1);
  canvas.addEventListener("click", (e) => at(e) && app.go({ costume: at(e).id, layer: null }));
  canvas.addEventListener("dblclick", (e) => at(e) && app.go({ costume: at(e).id, layer: null, mode: "draw" }));
  app.on(() => live.redraw());
  return { el, redraw: () => live.redraw() };
}

