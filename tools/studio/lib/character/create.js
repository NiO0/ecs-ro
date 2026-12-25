/**
 * Beginning a character: with the posable body, from a sheet the game has, from a picture cut into a grid, or with nothing. Each gives
 * `{model, cels}` for a `CharacterDoc`; the files they come from are only read.
 */

import { ANIMATIONS, REST_POSE, defaultCharacter } from "../rig/index.js";
import { Sheet, VIEWS } from "../sprite.js";
import { cropCel } from "./cel.js";
import { harden, starterRamps } from "./colour.js";
import { addAnimation, addFrame, addLayer, resizeCanvas } from "./edit.js";
import { VIEW_LISTS, animationOf, keyOf, newLayer, newProject } from "./model.js";
import { newPart } from "./rigdraw.js";

/** A pose without what's the same as standing still, so a project's file says only what matters. */
export function slimPose(pose) {
  if (!pose) return null;
  return Object.fromEntries(Object.entries(pose).filter(([key, value]) => key in REST_POSE && JSON.stringify(value) !== JSON.stringify(REST_POSE[key])));
}

/** The rig's animations as a project has them. @param {string[] | null} [only] */
export function rigAnimations(only = null) {
  return Object.values(ANIMATIONS)
    .filter((a) => !only || only.includes(a.name))
    .map((a) => ({ id: a.name, views: a.views, fps: a.fps, looping: a.looping, hit_frame: a.hit_frame, frames: a.frames.map((pose, i) => ({ id: `${a.name}${i}`, pose: slimPose(pose), anchors: {} })) }));
}

/** A character with the posable body. Its layers come with the first drawing. @param {{name?: string, preset?: string, hair?: string | null}} [o] */
export function fromRig({ name = "New character", preset = "woman", hair = "hair_bob", body = {}, palette = {} } = {}) {
  const start = defaultCharacter(preset);
  const model = newProject({ name, rig: { preset, body, palette: { ...start.palette, ...palette }, parts: [] }, animations: rigAnimations() });
  if (hair) model.rig.parts.push(newPart(model, hair));
  return { model, cels: new Map() };
}

/** How the game's animations usually go: how many frames, how fast, from which sides. For others a plain one. */
export function usual(id) {
  const a = ANIMATIONS[id];
  return a ? { views: a.views, fps: a.fps, looping: a.looping, hit_frame: a.hit_frame, count: a.frames.length } : { views: "Five", fps: 8, looping: true, hit_frame: null, count: 1 };
}

/**
 * A character with nothing on it, to draw all by hand: empty frames for some animations, and a few ramps of colours to begin with.
 * @param {{name?: string, width?: number, height?: number, ground?: [number, number], views?: string | null, animations?: string[]}} [o] `views`: the same for
 *   every animation; null: as the game usually has them. `headless`: the game puts its own head on it
 */
export function blank({ name = "New character", width = 128, height = 128, ground = [Math.floor(width / 2), height - 12], views = null, animations = ["idle"], headless = false } = {}) {
  const model = newProject({ name, canvas: { width, height, ground }, ramps: starterRamps(), ...(headless ? { headless } : {}) });
  for (const id of animations) {
    const { count, ...how } = usual(id);
    // One frame is enough to stand still; copies of it can breathe later.
    const frames = Array.from({ length: id === "idle" ? 1 : count }, (_, i) => ({ id: `${id}${i}`, pose: null, anchors: {} }));
    model.animations.push({ id, ...how, views: views ?? how.views, frames });
  }
  model.layers.push(newLayer({ id: "body", name: "Body", z: 0 }));
  return { model, cels: new Map([["body", new Map()]]) };
}


/** One frame of a picture as a cel with the frame's pivot at `ground`. */
function cutFrame(px, imageWidth, frame, ground, w, h) {
  const out = new Uint32Array(w * h);
  const [left, top] = [Math.round(ground[0] - frame.pivot[0]), Math.round(ground[1] - frame.pivot[1])];
  for (let y = 0; y < frame.h; y++) {
    for (let x = 0; x < frame.w; x++) {
      const [tx, ty] = [left + x, top + y];
      if (tx >= 0 && ty >= 0 && tx < w && ty < h) out[ty * w + tx] = px[(frame.y + y) * imageWidth + frame.x + x] ?? 0;
    }
  }
  return cropCel(out, w, h);
}

export const pixelsOf = (image) => {
  const px = new Uint32Array(image.data.buffer.slice(image.data.byteOffset, image.data.byteOffset + image.data.byteLength));
  harden(px);
  return px;
};

/**
 * A character from a sheet of the game: every animation, frame and view it has, with the places of the head and the weapon.
 * @param {{sprite: object, frames: object, heads?: object | null, weapons?: object | null}} files models from `lib/sprite.js`
 * @param {{width: number, height: number, data: Uint8ClampedArray}} image @param {{name?: string}} [o]
 */
export function fromSheet({ sprite, frames, heads = null, weapons = null }, image, { name = "New character" } = {}) {
  const sheet = new Sheet(sprite, frames, { heads, weapons });
  const px = pixelsOf(image);
  // How far the frames reach from the point between the feet, over the whole sheet.
  const reach = { left: 0, right: 0, up: 0, down: 0 };
  const used = [];
  for (const a of sprite.animations) {
    const views = VIEW_LISTS[a.views];
    for (let i = 0; i < Math.min(...a.strips.map((s) => s[2])); i++) {
      views.forEach((view, strip) => {
        const [row, first] = a.strips[strip];
        const f = sheet.frameAt(row, first + i);
        if (!f) return;
        used.push({ a, i, view, strip, f });
        reach.left = Math.max(reach.left, f.pivot[0]);
        reach.right = Math.max(reach.right, f.w - f.pivot[0]);
        reach.up = Math.max(reach.up, f.pivot[1]);
        reach.down = Math.max(reach.down, f.h - f.pivot[1]);
      });
    }
  }
  const even = (n) => Math.ceil(n / 8) * 8;
  const half = even(Math.max(reach.left, reach.right) + 6);
  const ground = [half, even(reach.up + 8 + 28)]; // room for a head over a body drawn without one
  const [width, height] = [half * 2, ground[1] + even(reach.down + 6)];
  const model = newProject({ name, canvas: { width, height, ground } });
  const layer = newLayer({ id: "body", name: "Sheet", z: 0 });
  model.layers.push(layer);
  const cels = new Map([[layer.id, new Map()]]);
  for (const a of sprite.animations) {
    const count = Math.min(...a.strips.map((s) => s[2]));
    model.animations.push({ id: a.id, views: a.views, fps: a.fps, looping: a.looping, hit_frame: a.hit_frame, frames: Array.from({ length: count }, (_, i) => ({ id: `${a.id}${i}`, pose: null, anchors: {} })) });
  }
  for (const { a, i, view, f, strip } of used) {
    const frame = model.animations.find((m) => m.id === a.id).frames[i];
    const cel = cutFrame(px, image.width, f, ground, width, height);
    if (cel) cels.get(layer.id).set(keyOf(frame.id, view), cel);
    // Keys count from the frame's top edge and its middle.
    const place = (key) => ({ x: Math.round(ground[0] + key.x), y: Math.round(ground[1] - f.pivot[1] + key.y) });
    const anchors = {};
    const head = sheet.heads.get(a.id)?.[strip]?.[i] ?? sheet.defaultHead(a, strip);
    if (head) {
      model.headless = true;
      anchors.neck = place(head);
      if (head.frame !== null || head.flip) anchors.head = { frame: head.frame, flip: head.flip, dx: 0, dy: 0 };
    }
    const weapon = sheet.weapons.get(a.id)?.[strip]?.[i];
    if (weapon && weapon.frame !== null) {
      // A sheet says where the middle of the weapon's picture is; that stands in for the hand.
      anchors.handR = { ...place(weapon), angle: 0 };
      anchors.held = { frame: weapon.frame, flip: weapon.flip, behind: weapon.behind, dx: 0, dy: 0, middle: true };
    }
    frame.anchors[view] = anchors;
  }
  return { model, cels };
}

/**
 * A character from a picture with frames in even cells.
 * @param {{width: number, height: number, data: Uint8ClampedArray}} image
 * @param {{name?: string, cell: [number, number], ground?: [number, number], rows: {animation: string, views: string}[]}} o `rows`: which animations the
 *   picture's rows hold, from the top; each takes as many rows as its views. `ground`: between the feet, in a cell
 */
export function fromGrid(image, { name = "New character", cell: [w, h], ground = [Math.floor(w / 2), h], rows }) {
  const px = pixelsOf(image);
  const [columns, lines] = [Math.floor(image.width / w), Math.floor(image.height / h)];
  if (!columns || !lines) throw new Error(`The picture is ${image.width} x ${image.height} pixels: a cell of ${w} x ${h} doesn't fit in it.`);
  // Room around the cells, so there's space to draw a hat or a sword.
  const margin = Math.max(8, Math.round(w / 4));
  const canvas = { width: w + margin * 2, height: h + margin * 2, ground: [ground[0] + margin, ground[1] + margin] };
  const model = newProject({ name, canvas });
  const layer = newLayer({ id: "body", name: "Sheet", z: 0 });
  model.layers.push(layer);
  const cels = new Map([[layer.id, new Map()]]);
  for (const { animation, views, count, strips } of cutRows(px, image, { cell: [w, h], ground, rows }, canvas)) {
    const { fps, looping, hit_frame } = usual(animation);
    const frames = Array.from({ length: count }, (_, i) => ({ id: `${animation}${i}`, pose: null, anchors: {} }));
    model.animations.push({ id: animation, views, fps, looping, hit_frame: hit_frame === null ? null : Math.min(hit_frame, count - 1), frames });
    for (const { view, cells } of strips) frames.forEach((f, i) => cells[i] && cels.get(layer.id).set(keyOf(f.id, view), cells[i]));
  }
  if (!model.animations.length) throw new Error("There's nothing in those rows of the picture.");
  return { model, cels };
}

/** Cuts the rows of a picture into cels for a canvas. A row's `views` is a set of directions, or a single one such as "SW". Rows without a picture are left out. */
function cutRows(px, image, { cell: [w, h], ground, rows }, { width, height, ground: at }) {
  const [columns, lines] = [Math.floor(image.width / w), Math.floor(image.height / h)];
  let line = 0;
  return rows.flatMap(({ animation, views }) => {
    const strips = (VIEW_LISTS[views] ?? [views]).map((view, i) => ({ view, cells: Array.from({ length: columns }, (_, c) => (line + i < lines ? cutFrame(px, image.width, { x: c * w, y: (line + i) * h, w, h, pivot: ground }, at, width, height) : null)) }));
    line += strips.length;
    // Empty cells at the end of the rows aren't frames.
    const count = Math.max(...strips.map((s) => s.cells.findLastIndex(Boolean) + 1));
    return count ? [{ animation, views, count, strips }] : [];
  });
}

/**
 * Brings a picture with even cells into a character, on a layer of its own: each row's cells go on the frames of its animation, which is made, or made
 * longer, where it's needed. The canvas grows if the pictures don't fit.
 * @param {object} tx @param {{width: number, height: number, data: Uint8ClampedArray}} image
 * @param {{cell: [number, number], ground: [number, number], rows: {animation: string, views: string}[], costume?: string | null, name?: string}} o
 * @returns {{layer: object, pictures: number, grown: boolean}}
 */
export function bringIn(tx, image, { cell, ground, rows, costume = null, name = "Picture" }) {
  const { model } = tx;
  const px = pixelsOf(image);
  const [w, h] = cell;
  if (image.width < w || image.height < h) throw new Error(`The picture is ${image.width} x ${image.height} pixels: a cell of ${w} x ${h} doesn't fit in it.`);
  // Cut with room to spare first, to see how far the drawings reach from the ground point.
  const wide = { width: w * 2, height: h * 2, ground: [w, h] };
  const cut = cutRows(px, image, { cell, ground, rows }, wide);
  const cels = cut.flatMap((r) => r.strips.flatMap((s) => s.cells.filter(Boolean)));
  if (!cels.length) throw new Error("There's nothing in those rows of the picture.");
  const { width, height, ground: at } = model.canvas;
  const even = (n) => Math.ceil(Math.max(0, n) / 8) * 8;
  const over = {
    left: even(Math.max(...cels.map((c) => w - c.x)) - at[0]),
    right: even(Math.max(...cels.map((c) => c.x + c.w - w)) - (width - at[0])),
    up: even(Math.max(...cels.map((c) => h - c.y)) - at[1]),
    down: even(Math.max(...cels.map((c) => c.y + c.h - h)) - (height - at[1])),
  };
  const grown = Object.values(over).some(Boolean);
  if (grown) resizeCanvas(tx, width + over.left + over.right, height + over.up + over.down, [at[0] + over.left, at[1] + over.up]);
  const [dx, dy] = [model.canvas.ground[0] - w, model.canvas.ground[1] - h];

  const layer = addLayer(tx, costume, { name, id: "picture" });
  for (const { animation, views, count, strips } of cut) {
    const how = usual(animation);
    const a = animationOf(model, animation) ?? addAnimation(tx, { id: animation, ...how, count, views: VIEW_LISTS[views] ? views : how.views, hit_frame: how.hit_frame === null ? null : Math.min(how.hit_frame, count - 1) });
    while (a.frames.length < count) addFrame(tx, animation, a.frames.length - 1, { blank: true });
    for (const { view, cells } of strips) {
      if (!VIEW_LISTS[a.views].includes(view)) continue;
      cells.forEach((cel, i) => cel && tx.set(layer.id, keyOf(a.frames[i].id, view), { ...cel, x: cel.x + dx, y: cel.y + dy }));
    }
  }
  return { layer, pictures: cels.length, grown };
}

/** A guess at what the rows of a picture are. */
export function guessRows(lines) {
  const usual = [["idle", "Five"], ["walk", "Five"], ["sit", "Five"], ["stance", "Two"], ["attack", "Two"], ["cast", "Two"], ["hurt", "Two"], ["dead", "Two"]];
  const rows = [];
  for (const [animation, views] of usual) {
    const count = VIEWS[views].strips.length;
    if (lines < count) break;
    rows.push({ animation, views });
    lines -= count;
  }
  if (!rows.length) rows.push({ animation: "idle", views: lines >= 2 ? "Two" : "One" });
  return rows;
}

/**
 * Another sheet's pictures to draw from, fitted to a character's own frames: the same animation and view, the frame at the same moment, feet on the
 * same spot. @returns {Map<string, import("./cel.js").Cel>}
 */
export function asReference(model, { sprite, frames }, image) {
  const sheet = new Sheet(sprite, frames);
  const px = pixelsOf(image);
  const { width, height, ground } = model.canvas;
  const out = new Map();
  for (const a of model.animations) {
    a.frames.forEach((f, i) => {
      const count = sheet.frameCount(a.id);
      for (const view of VIEW_LISTS[a.views]) {
        const shown = sheet.shown(a.id, Math.floor((i / a.frames.length) * count), view);
        const cel = shown && !shown.mirrored && cutFrame(px, image.width, shown.frame, ground, width, height);
        if (cel) out.set(keyOf(f.id, view), cel);
      }
    });
  }
  return out;
}

