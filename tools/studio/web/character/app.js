/**
 * What the parts of the editor share: the open character, where someone is in it (costume, frame, direction, layer), the tools' settings, and
 * pictures made of it that several parts show. Parts listen with `app.on` and look for themselves whether what they show has changed.
 */

import { attempt } from "../shared/api.js";
import { fileId, remember, toast } from "../shared/ui.js";
import { sheetOf } from "../shared/spritepreview.js";
import { cropCel, fullPixels } from "../../lib/character/cel.js";
import { MASK, hexToPixel } from "../../lib/character/colour.js";
import { flat, wornBy } from "../../lib/character/composite.js";
import { applyPatch, patchOf } from "../../lib/character/edit.js";
import { compileSheet } from "../../lib/character/export.js";
import { VIEW_LISTS, animationOf, costumeOf, frameOf, keyOf, layerOf, pictures, splitKey } from "../../lib/character/model.js";
import { followPoint } from "../../lib/character/rigdraw.js";
import { weaponPicture } from "./gamesheets.js";

/** Settings kept in this browser, for all characters. */
const SETTINGS = {
  tool: "pencil", colour: "#e5ac4e", second: "#3a2a3c", size: 1, shape: "round", perfect: true, filled: false, contiguous: true, diagonal: false, shade: "lighter",
  mirror: false, onion: false, onionBefore: 1, onionAfter: 1, onionTint: true, grid: true, others: 1, background: "checker", follow: "chest", allViews: false,
  head: "sprites/female_heads.sprite.ron", hair: 6, showHead: true, showWeapon: true, checkBackground: "grass",
};

export class App {
  /** @param {{doc: import("./doc.js").CharacterDoc, files: import("./files.js").CharacterFiles, catalog: object, mode?: string}} o */
  constructor({ doc, files, catalog, mode }) {
    Object.assign(this, { doc, files, catalog });
    this.listeners = new Set();
    this.set = { ...SETTINGS, ...remember.get("character.settings", {}) };
    const last = remember.get(`character.at.${files.id}`, {});
    /** Where someone is. */
    this.at = { mode: mode ?? "draw", costume: null, animation: doc.model.animations[0]?.id, index: 0, view: "S", layer: null, ...last, ...(mode ? { mode } : {}) };
    /** Frames chosen in the timeline, by key. @type {Set<string>} */
    this.marked = new Set();
    this.also = "this";
    /** @type {Uint8Array | null} */
    this.selection = null;
    this.clipboard = null;
    /** What's being drawn right now, in place of a layer's cel. @type {{layer: string, key: string, cel: object} | null} */
    this.live = null;
    this.celOf = (layerId, key) => (this.live && this.live.layer === layerId && this.live.key === key ? this.live.cel : doc.celOf(layerId, key));
    this.kept = { flat: new Map(), sheets: new Map() };
    this.settle();
    doc.onchange(() => {
      this.settle();
      this.tell("doc");
    });
  }

  get model() {
    return this.doc.model;
  }
  get size() {
    return [this.model.canvas.width, this.model.canvas.height];
  }
  get animation() {
    return animationOf(this.model, this.at.animation);
  }
  get frame() {
    return this.animation.frames[this.at.index];
  }
  get key() {
    return keyOf(this.frame.id, this.at.view);
  }
  get views() {
    return VIEW_LISTS[this.animation.views];
  }
  get layer() {
    return layerOf(this.model, this.at.layer);
  }
  get costume() {
    return this.at.costume ? costumeOf(this.model, this.at.costume) : null;
  }
  /** The costume whose layers are shown: of a recolouring, the one it's made from. */
  get source() {
    return this.costume?.of ? costumeOf(this.model, this.costume.of) : this.costume;
  }

  /** The layers of a costume, back to front. */
  stack(costumeId = this.at.costume) {
    const { look } = this.doc;
    if (this.stacks?.look !== look) this.stacks = { look, by: new Map() };
    if (!this.stacks.by.has(costumeId)) this.stacks.by.set(costumeId, wornBy(this.model, costumeId));
    return this.stacks.by.get(costumeId);
  }

  // ---- Telling ---------------------------------------------------------------------------------------

  /** @param {(what: "doc" | "at" | "settings" | "live" | "selection") => void} listener */
  on(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  tell(what) {
    for (const listener of [...this.listeners]) listener(what);
  }

  /** Goes somewhere else. @param {Partial<App["at"]>} to */
  go(to) {
    const before = JSON.stringify(this.at);
    Object.assign(this.at, to);
    if (to.animation && to.index === undefined && before !== JSON.stringify(this.at)) this.at.index = 0;
    // On a costume one draws on the costume: a layer of the body stays in hand only if it was chosen there.
    if (to.costume !== undefined && to.layer === undefined && JSON.parse(before).costume !== to.costume) this.at.layer = null;
    this.settle();
    if (JSON.stringify(this.at) === before) return;
    remember.set(`character.at.${this.files.id}`, this.at);
    this.tell("at");
  }

  /** Changes settings of the tools. @param {Partial<typeof SETTINGS>} to */
  use(to) {
    Object.assign(this.set, to);
    remember.set("character.settings", this.set);
    this.tell("settings");
  }

  /** Makes sure that where someone is still exists, as after an undo. */
  settle() {
    const { at, model } = this;
    if (at.costume && !costumeOf(model, at.costume)) at.costume = null;
    if (!animationOf(model, at.animation)) at.animation = model.animations[0].id;
    at.index = Math.max(0, Math.min(at.index, this.animation.frames.length - 1));
    if (!this.views.includes(at.view)) at.view = { E: "W", SE: "SW", NE: "NW", S: "SW", N: "NW", W: "SW" }[at.view] ?? this.views[0];
    if (!this.views.includes(at.view)) at.view = this.views[0];
    const listed = [...this.stack().map((w) => w.layer), ...(this.source?.layers.filter((l) => l.kind === "mask") ?? [])];
    if (!listed.some((l) => l.id === at.layer)) at.layer = ((at.costume && listed.findLast((l) => this.source?.layers.includes(l) && l.kind !== "mask")) || listed.find((l) => l.part === "body") || listed.at(-1))?.id ?? null;
    if (this.marked.size) {
      const all = new Set(pictures(model).map((p) => p.key));
      for (const key of this.marked) if (!all.has(key)) this.marked.delete(key);
    }
    if (this.selection && this.selection.length !== model.canvas.width * model.canvas.height) this.selection = null;
  }

  select(mask) {
    this.selection = mask;
    this.tell("selection");
  }

  /** Steps through the frames of the animation, round and round. */
  step(by) {
    const n = this.animation.frames.length;
    this.go({ index: (this.at.index + by + n) % n });
  }
  turn(by) {
    this.go({ view: this.views[(this.views.indexOf(this.at.view) + by + this.views.length) % this.views.length] });
  }

  // ---- Painting --------------------------------------------------------------------------------------

  /** Why the chosen layer can't be drawn on now; null if it can. @returns {{text: string, label?: string, run?: () => void} | null} */
  get obstacle() {
    const { layer, costume } = this;
    if (!layer) return { text: "There's no layer to draw on yet. Add one in the Layers panel." };
    if (costume?.of) return { text: `"${costume.name}" is "${this.source.name}" in other colours. Draw on that one and both change.`, label: `Go to ${this.source.name}`, run: () => this.go({ costume: this.source.id }) };
    if (layer.locked) return { text: `"${layer.name}" is locked.`, label: "Unlock", run: () => this.doc.edit("unlock the layer", (m) => void delete layerOf(m, layer.id).locked) };
    const worn = this.stack().find((w) => w.layer.id === layer.id);
    if (worn?.hidden || (!worn && layer.hidden)) return { text: `"${layer.name}" is hidden, so you wouldn't see what you draw. Show it first.`, label: "Show it", run: () => this.show(layer.id, true) };
    return null;
  }

  /** Shows or hides a layer: one of the body's only for the costume that's worn. */
  show(layerId, on) {
    const { source } = this;
    const own = !source || source.layers.some((l) => l.id === layerId);
    this.doc.edit(on ? "show the layer" : "hide the layer", (m) => {
      const layer = layerOf(m, layerId);
      if (own || on) on ? delete layer.hidden : (layer.hidden = true);
      if (own) return;
      const costume = costumeOf(m, source.id);
      costume.hide = costume.hide.filter((id) => id !== layerId);
      if (!on) costume.hide.push(layerId);
    });
  }

  /** The pixels of the chosen layer on this frame. */
  pixels() {
    return fullPixels(this.layer && this.doc.celOf(this.layer.id, this.key), ...this.size);
  }

  /** The other frames that an edit is made on too. @returns {string[]} */
  targets() {
    const { at, key, model } = this;
    const all = pictures(model);
    const chosen = {
      this: () => [],
      marked: () => all.filter((p) => this.marked.has(p.key)),
      strip: () => all.filter((p) => p.animation === at.animation && p.view === at.view),
      view: () => all.filter((p) => p.view === at.view),
      animation: () => all.filter((p) => p.animation === at.animation),
      all: () => all,
    }[this.also]();
    return chosen.map((p) => p.key).filter((k) => k !== key);
  }

  /** How far an edit moves from this frame to another, following what it's meant to stick to. */
  offsetTo(key, follow = this.set.follow) {
    const at = (k) => {
      const [frameId, view] = splitKey(k);
      return followPoint(this.model, frameOf(this.model, frameId).frame, view, follow);
    };
    const [a, b] = [at(this.key), at(key)];
    return [b[0] - a[0], b[1] - a[1]];
  }

  /**
   * Puts new pixels on the chosen layer: one step, on every frame that's meant.
   * @param {string} label @param {Uint32Array} after @param {{group?: string, also?: object, everywhere?: boolean}} [o] `everywhere: false`: only on this frame
   * @returns {object | null} the cel it became
   */
  paint(label, after, { group, also, everywhere = true } = {}) {
    const { layer, key } = this;
    const [w, h] = this.size;
    this.live = null;
    if (layer.kind === "mask") for (let i = 0; i < after.length; i++) if (after[i]) after[i] = MASK;
    const before = this.pixels();
    const cel = cropCel(after, w, h);
    const others = everywhere ? this.targets() : [];
    const patch = patchOf(before, after, w);
    if (!patch.length) {
      this.tell("live");
      return this.doc.celOf(layer.id, key);
    }
    this.doc.change(others.length ? `${label} on ${others.length + 1} frames` : label, (tx) => {
      tx.set(layer.id, key, cel);
      for (const k of others) applyPatch(tx, layer.id, k, patch, ...this.offsetTo(k));
    }, { group, also });
    return cel;
  }

  /** Shows pixels on the chosen layer without changing it yet; null takes them away. @param {Uint32Array | null} px */
  sketch(px) {
    const [w, h] = this.size;
    this.live = px && { layer: this.layer.id, key: this.key, cel: { x: 0, y: 0, w, h, px } };
    this.tell("live");
  }

  /** What files made from this character begin with. */
  get fileName() {
    return fileId(this.model.name) || this.files.id;
  }

  /** Whether the arrow keys move what's drawn, instead of going to other frames and directions. */
  get nudges() {
    return this.at.mode === "draw" && Boolean(this.selection || this.set.tool === "move");
  }

  get ink() {
    return hexToPixel(this.set.colour);
  }

  // ---- Pictures --------------------------------------------------------------------------------------

  /**
   * A frame of a costume as one picture, kept until it changes.
   * @returns {{cel: object | null, canvas: HTMLCanvasElement | null}} the canvas is as big as the cel
   */
  flat(key, costumeId = this.at.costume) {
    const id = `${costumeId ?? ""}|${key}`;
    const { look } = this.doc;
    const stamp = this.doc.stamps.get(key) ?? 0;
    const old = this.kept.flat.get(id);
    if (old && old.look === look && old.stamp === stamp) return old;
    const cel = cropCel(flat(this.model, this.doc.celOf, this.stack(costumeId), key), ...this.size);
    const now = { look, stamp, cel, canvas: cel && canvasOf(cel) };
    this.kept.flat.set(id, now);
    return now;
  }

  /**
   * One animation of a costume as the sheet its export would be, to show it as the game does.
   * @param {{costume?: string | null, animation?: string, headless?: boolean}} [o] @returns {object} for `spritePreview` and `drawCharacter`
   */
  sheet({ costume = this.at.costume, animation = this.at.animation, headless = false, weapon = false } = {}) {
    const id = `${costume ?? ""}|${animation}|${headless}|${weapon}`;
    const { look, state } = this.doc;
    const frames = state.get("animations");
    const stamp = pictures(this.model, [animation]).reduce((n, p) => Math.max(n, this.doc.stamps.get(p.key) ?? 0), 0);
    const old = this.kept.sheets.get(id);
    if (old && old.look === look && old.stamp === stamp && old.frames === frames && old.known === weaponPicture.known) return old.sheet;
    const made = compileSheet(this.model, this.doc.celOf, costume, { headless, weapon, animations: [animation], pictureOf: weaponPicture });
    const sheet = sheetOf({ ...made, image: canvasOf({ w: made.image.width, h: made.image.height, px: new Uint32Array(made.image.data.buffer) }) });
    this.kept.sheets.set(id, { look, stamp, frames, sheet, known: weaponPicture.known });
    return sheet;
  }
}

/** Pixels as a canvas. @param {{w: number, h: number, px: Uint32Array}} picture */
export function canvasOf({ w, h, px }, canvas = document.createElement("canvas")) {
  if (canvas.width !== w || canvas.height !== h) [canvas.width, canvas.height] = [w, h];
  canvas.getContext("2d").putImageData(new ImageData(new Uint8ClampedArray(px.buffer, px.byteOffset, w * h * 4), w, h), 0, 0);
  return canvas;
}

/** Runs something that changes the character, and says so if it can't be done. */
export const change = (app, label, run, options) => attempt(async () => app.doc.change(label, run, options));
export const tellObstacle = ({ text, label, run }) => toast(text, { kind: "info", ...(run ? { action: { label, run } } : {}) });
