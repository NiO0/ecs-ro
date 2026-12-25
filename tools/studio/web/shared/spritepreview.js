/**
 * Draws characters as the game does: a body, the head and hairstyle that belong on it, and a weapon in the hand, for any
 * animation, frame and direction.
 *
 * ```js
 * const preview = spritePreview({ height: 260 });
 * panel.append(preview.el);
 * preview.show({ body: "sprites/mage_female_body.sprite.ron", head: "sprites/female_heads.sprite.ron", hair: 6 });
 * ```
 * To draw on a canvas of your own, use {@link loadCharacter} and {@link drawCharacter}. Sheets that aren't files yet (a
 * character being drawn) are made with {@link sheetOf}.
 */

import { DIRECTIONS, Sheet, compose, openAttach, openFrames, openSprite, sidecars } from "/lib/sprite.js";
import { api, fileUrl, onEvent } from "./api.js";
import { button, drag, fill, forgetImage, h, icon, liveCanvas, loadImage } from "./ui.js";

/** How long a finished animation, such as an attack, waits before it's shown again. */
const REST_MS = 700;
const ARROWS = { S: "↓", SW: "↙", W: "←", NW: "↖", N: "↑", NE: "↗", E: "→", SE: "↘" };

/** @typedef {Sheet & {image: CanvasImageSource, path: string}} DrawnSheet */

/** @type {Map<string, Promise<DrawnSheet>>} */
const sheets = new Map();
const files = new Map();
const listeners = new Set();
let watching = false;

const besides = (path, name) => `${path.slice(0, path.lastIndexOf("/") + 1)}${name}`;

/**
 * Loads a sprite sheet with everything that belongs to it, once for everyone.
 * @param {string} ref as content writes it (`sprites/mage.sprite.ron`), or its project path
 * @returns {Promise<DrawnSheet>}
 */
export function loadSheet(ref) {
  const path = ref.startsWith("assets/") ? ref : `assets/${ref}`;
  if (!sheets.has(path)) {
    const loading = loadSheetNow(path);
    loading.catch(() => sheets.get(path) === loading && sheets.delete(path));
    sheets.set(path, loading);
  }
  watch();
  return sheets.get(path);
}

async function loadSheetNow(path) {
  const beside = sidecars(path);
  const [text, heads, weapons] = await Promise.all([api.read(path), api.read(beside.heads), api.read(beside.weapons)]);
  if (!text) throw new Error(`There is no ${path}.`);
  const sprite = openSprite(text.text).model;
  const [framesPath, imagePath] = [besides(path, sprite.frames), besides(path, sprite.image)];
  const [frames, image] = await Promise.all([api.read(framesPath), loadImage(fileUrl(imagePath))]);
  if (!frames) throw new Error(`There is no ${framesPath}.`);
  for (const file of [path, beside.heads, beside.weapons, framesPath, imagePath]) files.set(file, [...new Set([...(files.get(file) ?? []), path])]);
  return Object.assign(
    sheetOf({
      sprite,
      frames: openFrames(frames.text).model,
      heads: heads && openAttach(heads.text).model,
      weapons: weapons && openAttach(weapons.text).model,
      image,
    }),
    { path },
  );
}

/**
 * A sheet from models in memory. `image` is anything a canvas can draw; when its pixels change, just draw again.
 * @param {{sprite: object, frames: object, image: CanvasImageSource, heads?: object | null, weapons?: object | null}} o models as from `lib/sprite.js`
 * @returns {DrawnSheet}
 */
export function sheetOf({ sprite, frames, image, heads = null, weapons = null }) {
  return Object.assign(new Sheet(sprite, frames, { heads, weapons }), { image, path: "" });
}

/** Loaded sheets are loaded again when their files change on the disk. */
function watch() {
  if (watching) return;
  watching = true;
  const changed = (paths) => {
    for (const path of paths) sheets.delete(path);
    if (paths.length) for (const listener of [...listeners]) listener(paths);
  };
  onEvent("changed", ({ path }) => {
    if (path.endsWith(".png")) forgetImage(fileUrl(path));
    changed(files.get(path) ?? []);
  });
  onEvent("reset", () => {
    forgetImage();
    changed([...sheets.keys()]);
  });
}

/**
 * Who to draw: sheets by reference or loaded ones, `hair` and `weaponRow` being rows of theirs.
 * @typedef {{body: string | DrawnSheet, head?: string | DrawnSheet | null, hair?: number, weapon?: string | DrawnSheet | null, weaponRow?: number}} Who
 */

/** Loads every sheet of a character. @param {Who} who @returns {Promise<{body: DrawnSheet, head: DrawnSheet | null, hair: number, weapon: DrawnSheet | null, weaponRow: number}>} */
export async function loadCharacter({ body, head = null, hair = 0, weapon = null, weaponRow = 0 }) {
  const load = (s) => (typeof s === "string" ? loadSheet(s) : (s ?? null));
  const [b, hd, w] = await Promise.all([load(body), load(head), load(weapon)]);
  return { body: b, head: hd, hair, weapon: w, weaponRow };
}

/**
 * Draws a character with the point between its feet at (`x`, `y`).
 * @param {CanvasRenderingContext2D} ctx
 * @param {Awaited<ReturnType<typeof loadCharacter>>} character
 * @param {{animation?: string, frame?: number, view?: string, x: number, y: number, scale?: number, only?: string[]}} o `view`: the
 *   direction as seen on the screen ("S" faces us, "E" is to the right); `scale`: canvas pixels for one of the body's
 *   pixels; `only`: just these parts ("body", "head", "weapon")
 * @returns {import("/lib/sprite.js").Layer[]} what was drawn, back to front
 */
export function drawCharacter(ctx, character, { animation = "idle", frame = 0, view = "S", x, y, scale = 1, only }) {
  const layers = compose({ ...character, animation, frame, view }).filter((l) => !only || only.includes(l.part));
  const unit = character.body.pixelsPerUnit * scale;
  const smooth = ctx.imageSmoothingEnabled;
  ctx.imageSmoothingEnabled = false;
  for (const { sheet, frame: f, mirrored, left, top, width, height } of layers) {
    // Whole pixels, so that nothing is cut in half.
    const [dx, dy, dw, dh] = [Math.round(x + left * unit), Math.round(y + top * unit), Math.round(width * unit), Math.round(height * unit)];
    ctx.save();
    ctx.translate(mirrored ? dx + dw : dx, dy);
    if (mirrored) ctx.scale(-1, 1);
    ctx.drawImage(sheet.image, f.x, f.y, f.w, f.h, 0, 0, dw, dh);
    ctx.restore();
  }
  ctx.imageSmoothingEnabled = smooth;
  return layers;
}

/**
 * How much room a character needs, in its own pixels from the point between the feet: over every direction and frame of an
 * animation, or of several.
 * @returns {{left: number, right: number, top: number, bottom: number}}
 */
export function boundsOf(character, animations = ["idle"]) {
  const box = { left: 0, right: 0, top: 0, bottom: 0 };
  const ppu = character.body.pixelsPerUnit;
  for (const animation of animations) {
    for (let frame = 0; frame < character.body.frameCount(animation); frame++) {
      for (const view of DIRECTIONS) {
        for (const l of compose({ ...character, animation, frame, view })) {
          box.left = Math.min(box.left, l.left * ppu);
          box.right = Math.max(box.right, (l.left + l.width) * ppu);
          box.top = Math.min(box.top, l.top * ppu);
          box.bottom = Math.max(box.bottom, (l.top + l.height) * ppu);
        }
      }
    }
  }
  return box;
}

/**
 * A character moving on a small stage. Drag sideways over it to turn it.
 * @param {object} [o]
 * @param {number} [o.height] of the stage, in pixels
 * @param {string} [o.animation] @param {string} [o.view] @param {boolean} [o.playing]
 * @param {number | "fit"} [o.scale] real pixels for each of the sheet's; "fit" takes the biggest whole number that fits
 * @param {boolean} [o.controls] `false`: only the stage
 * @param {boolean} [o.checker] `false`: nothing behind it
 * @param {(state: {animation: string, frame: number, view: string}) => void} [o.onframe] after every drawn frame
 * @param {(ctx: CanvasRenderingContext2D, place: {x: number, y: number, scale: number}) => void} [o.underlay] draws behind it
 * @returns {SpritePreview}
 */
export function spritePreview(options) {
  return new SpritePreview(options);
}

export class SpritePreview {
  constructor({ height = 220, animation = "idle", view = "S", playing = true, scale = "fit", controls = true, checker = true, onframe, underlay } = {}) {
    Object.assign(this, { animation, view, playing, scale, onframe, underlay });
    this.frame = 0;
    /** @type {Awaited<ReturnType<typeof loadCharacter>> | null} */
    this.character = null;
    this.who = null;
    this.canvas = h("canvas", { "aria-label": "Character preview", role: "img" });
    this.note = h("div.note", { hidden: true });
    this.stage = h("div.stage", { style: { height: `${height}px`, background: checker ? "" : "none" } }, this.canvas, this.note);
    this.live = liveCanvas(this.canvas, (ctx, w, hh, ratio) => this.draw(ctx, w, hh, ratio));

    if (controls) {
      this.select = h("select.select", { "aria-label": "Animation", onchange: () => this.set({ animation: this.select.value }) });
      this.playButton = button({ icon: "pause", kind: "quiet", title: "Pause", onclick: () => void (this.playing ? this.pause() : this.play()) });
      this.count = h("span.mono.faint", { style: { minWidth: "38px", textAlign: "right" } });
      this.compass = h("span.tag.facing", null);
      this.stage.append(this.compass);
      this.controls = h(
        "div.controls",
        null,
        this.playButton,
        button({ icon: "chevron-left", kind: "quiet", title: "Frame before", onclick: () => void this.step(-1) }),
        button({ icon: "chevron-right", kind: "quiet", title: "Next frame", onclick: () => void this.step(1) }),
        this.count,
        this.select,
        button({ icon: "rotate", kind: "quiet", title: "Turn", onclick: () => void this.turn(1) }),
      );
    }
    this.el = h("div.sprite-preview", null, this.stage, this.controls);
    drag(this.stage, {
      start: (e) => (e.preventDefault(), DIRECTIONS.indexOf(this.view)),
      move: (e, { dx, data }) => this.set({ view: DIRECTIONS[(((data - Math.round(dx / 28)) % 8) + 8) % 8] }),
    });
    listeners.add((this.reload = () => this.el.isConnected && this.who && this.show(this.who)));
    this.sync();
  }

  /**
   * Shows a character; null shows nothing. Sheets that change on the disk are shown anew by themselves.
   * @param {Who | null} who
   */
  async show(who) {
    this.who = who;
    let character = null;
    let problem = "";
    try {
      character = who?.body ? await loadCharacter(who) : null;
    } catch (e) {
      problem = e.message;
    }
    if (this.who !== who) return; // another was asked for meanwhile
    this.character = character;
    this.note.textContent = problem;
    this.note.hidden = !problem;
    this.box = null;
    if (this.select) {
      const names = character ? [...character.body.animations.keys()] : [];
      fill(this.select, names.map((name) => h("option", { value: name }, name)));
      this.select.disabled = !names.length;
    }
    this.sync();
    this.run();
  }

  /** @param {{animation?: string, view?: string, frame?: number, scale?: number | "fit"}} what */
  set(what) {
    if (what.animation !== undefined && what.animation !== this.animation) this.frame = 0;
    Object.assign(this, what);
    if ("animation" in what) this.box = null;
    this.sync();
    this.run();
  }

  turn(by) {
    this.set({ view: DIRECTIONS[(DIRECTIONS.indexOf(this.view) + by + 8) % 8] });
  }

  step(by) {
    this.pause();
    const count = this.frames;
    this.set({ frame: (this.frame + by + count) % count });
  }

  play() {
    this.playing = true;
    this.sync();
    this.run();
  }

  pause() {
    this.playing = false;
    this.sync();
  }

  get frames() {
    return this.character?.body.frameCount(this.animation) ?? 1;
  }

  sync() {
    this.live.redraw();
    if (!this.select) return;
    if (this.character) this.select.value = this.character.body.resolve(this.animation)?.id ?? "";
    this.compass.textContent = `${ARROWS[this.view]} ${this.view}`;
    this.count.textContent = `${this.frame + 1}/${this.frames}`;
    fill(this.playButton, icon(this.playing ? "pause" : "play"));
    this.playButton.dataset.tip = this.playing ? "Pause" : "Play";
    this.playButton.setAttribute("aria-label", this.playing ? "Pause" : "Play");
  }

  run() {
    if (this.running || !this.playing) return;
    this.running = true;
    let last = performance.now();
    const tick = (now) => {
      // It stops by itself once it's out of the page, and `show` or `set` start it again.
      if (!this.playing || !this.character || !this.canvas.isConnected) {
        this.running = false;
        return;
      }
      requestAnimationFrame(tick);
      const animation = this.character.body.resolve(this.animation);
      const count = this.frames;
      if (count < 2 || !(animation?.fps > 0)) return;
      const wait = 1000 / animation.fps + (!animation.looping && this.frame === count - 1 ? REST_MS : 0);
      if (now - last < wait) return;
      last = Math.max(last + wait, now - 100);
      this.frame = (this.frame + 1) % count;
      this.sync();
    };
    requestAnimationFrame(tick);
  }

  draw(ctx, width, height, ratio) {
    if (!this.character) return;
    this.frame %= this.frames;
    // Sized for idle and this animation, in every direction, so it doesn't jump about.
    this.box ??= boundsOf(this.character, [...new Set(["idle", this.animation])]);
    const { left, right, top, bottom } = this.box;
    const half = Math.max(-left, right);
    const room = Math.min((width - 12) / (half * 2 || 1), (height - 16) / (Math.max(bottom - top, 24)));
    // Counted in real pixels, so a sheet's pixels stay even on a scaled screen.
    const real = this.scale === "fit" ? Math.max(1, Math.floor(room * ratio)) : this.scale;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    const x = Math.round((width * ratio) / 2);
    const y = Math.round((height * ratio + (bottom - top) * real) / 2 - bottom * real);
    this.place = { x, y, scale: real };
    this.underlay?.(ctx, this.place);
    drawCharacter(ctx, this.character, { animation: this.animation, frame: this.frame, view: this.view, x, y, scale: real });
    this.onframe?.({ animation: this.animation, frame: this.frame, view: this.view });
  }

  /** Stops it for good. */
  close() {
    this.pause();
    this.live.stop();
    listeners.delete(this.reload);
  }
}
