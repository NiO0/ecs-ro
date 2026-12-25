/**
 * From a project to the files the game loads (`src/sprite3d/asset.rs`): `<name>.png`, `.frames.ron`, `.sprite.ron`, `.weapons.ron`, and for a body
 * without a head `.heads.ron`.
 *
 * Every frame is cropped left, right and at the top, but all end at the same line below, so one `pivot` fits them all: `Feet`
 * if nothing is drawn below the ground point, else `FromBottom`. A frame's `cx` is the ground point too, so characters don't sway. The places
 * of heads and weapons count from there: x from `cx`, y from the frame's top edge.
 *
 * The preview in Studio shows what {@link compileSheet} gives, through the same `compose` that the rest of Studio and (in Rust) the game use, so what's
 * seen there is what the game will show.
 */

import { newAnimation, newAttach, newFrames, newKey, newSprite } from "../sprite.js";
import { flat, wornBy } from "./composite.js";
import { cropCel } from "./cel.js";
import { VIEW_LISTS, costumeOf, keyOf } from "./model.js";
import { WEAPON_ANIMATIONS, heldOn } from "./weapons.js";

/** How a costume is exported when nothing was chosen yet. */
export const defaultExport = (fileName, headless = false) => ({ name: fileName, headless, head: null, hair: 0, weapon: false, animations: null, files: {} });

/** What a costume's export is called: "adventurer_mage"; the bare body only by the character's own name. */
export const exportName = (characterId, costumeId) => (costumeId ? `${characterId}_${costumeId}` : characterId);

/** Room between frames on the sheet. */
const GAP = 2;
/** Rows of frames are put beside each other while they fit in this. */
const WIDEST = 1024;

/**
 * Builds a sheet in memory.
 * @param {object} model @param {import("./composite.js").CelOf} celOf @param {string | null} costumeId null: the bare body
 * @param {object} o
 * @param {string} [o.name] names the picture and the frames in the `.sprite.ron`
 * @param {boolean} [o.headless] leaves the head, hair and headgear out and says where the game's go
 * @param {boolean} [o.weapon] also draws the weapon layers; else the game shows its own in the hand
 * @param {string[] | null} [o.animations] only these
 * @param {(sheet: string, row: number, frame: number) => object | null} [o.pictureOf] looks up a weapon's picture, to put its grip in the hand
 * @param {string} [o.note] a comment over the `.sprite.ron`
 * @param {(cel: object) => void} [o.onframe]
 * @returns {{image: {width: number, height: number, data: Uint8ClampedArray}, sprite: object, frames: object, heads: object | null, weapons: object | null,
 *   write: () => Record<string, string>, missing: string[], cut: string[]}} models as from `lib/sprite.js`, and `write` their texts; `missing`: pictures without
 *   anything drawn, `cut`: those that reach the edge of the canvas
 */
export function compileSheet(model, celOf, costumeId, { name = "sheet", headless = false, weapon = false, animations = null, pictureOf = () => null, note = "" } = {}) {
  const { width: w, height: h, ground } = model.canvas;
  const stack = wornBy(model, costumeId);
  const chosen = model.animations.filter((a) => !animations || animations.includes(a.id));
  const [missing, cut] = [[], []];

  // First what's on every frame, then where the common lower edge is.
  const strips = [];
  let bottom = ground[1];
  const scratch = new Uint32Array(w * h);
  for (const a of chosen) {
    VIEW_LISTS[a.views].forEach((view, strip) => {
      const cels = a.frames.map((frame, i) => {
        const key = keyOf(frame.id, view);
        scratch.fill(0);
        const cel = cropCel(flat(model, celOf, stack, key, { headless, weapon, out: scratch }), w, h);
        if (!cel) missing.push(`${a.id} ${view} ${i + 1}`);
        else {
          bottom = Math.max(bottom, cel.y + cel.h);
          if (cel.x === 0 || cel.y === 0 || cel.x + cel.w === w || cel.y + cel.h === h) cut.push(`${a.id} ${view} ${i + 1}`);
        }
        return cel;
      });
      strips.push({ animation: a, view, strip, cels });
    });
  }

  // Each strip is a row of frames; short ones share a line of the picture.
  const placed = [];
  let [x, y, tall, width] = [GAP, GAP, 0, 1];
  strips.forEach((s, row) => {
    // An empty frame still needs a rectangle: one see-through pixel on the ground.
    s.boxes = s.cels.map((c) => (c ? { x: c.x, y: c.y, w: c.w, h: bottom - c.y } : { x: ground[0], y: bottom - 1, w: 1, h: 1 }));
    const long = s.boxes.reduce((n, b) => n + b.w + GAP, 0);
    if (x > GAP && x + long > WIDEST) [x, y, tall] = [GAP, y + tall + GAP, 0];
    s.boxes.forEach((box, column) => {
      placed.push({ row, column, left: x, top: y, box, cel: s.cels[column] });
      x += box.w + GAP;
    });
    width = Math.max(width, x);
    tall = Math.max(tall, ...s.boxes.map((b) => b.h), 0);
  });
  const height = y + tall + GAP;
  const px = new Uint32Array(width * height);
  for (const { left, top, box, cel } of placed) {
    if (cel) for (let r = 0; r < cel.h; r++) px.set(cel.px.subarray(r * cel.w, (r + 1) * cel.w), (top + cel.y - box.y + r) * width + left);
  }

  const frames = newFrames({
    note: `Written by Studio's Character Creator; frames are (row, col, x, y, w, h, cx), cx being the point between the feet.`,
    size: [width, height],
    frames: placed.map(({ row, column, left, top, box }) => [row, column, left, top, box.w, box.h, ground[0] - box.x]),
  });
  const sprite = newSprite({
    note,
    image: `${name}.png`,
    frames: `${name}.frames.ron`,
    pivot: bottom === ground[1] ? { kind: "Feet" } : { kind: "FromBottom", px: bottom - ground[1] },
    animations: chosen.map((a) =>
      newAnimation({
        id: a.id,
        views: a.views,
        fps: a.fps,
        looping: a.looping,
        hit_frame: a.hit_frame,
        strips: strips.map((s, row) => [s, row]).filter(([s]) => s.animation === a).map(([s, row]) => [row, 0, s.cels.length]),
      }),
    ),
  });

  const heads = {};
  const weapons = {};
  for (const { animation: a, view, boxes } of strips) {
    const anchorsAt = (i) => a.frames[i].anchors?.[view] ?? {};
    const local = ({ x: ax, y: ay }, box) => ({ x: round(ax - ground[0]), y: round(ay - box.y) });
    if (headless) {
      (heads[a.id] ??= []).push(
        boxes.map((box, i) => {
          const { neck = { x: ground[0], y: box.y }, head } = anchorsAt(i);
          const key = local({ x: neck.x + (head?.dx ?? 0), y: neck.y + (head?.dy ?? 0) }, box);
          return newKey({ ...key, frame: head?.frame ?? null, flip: Boolean(head?.flip) });
        }),
      );
    }
    if (WEAPON_ANIMATIONS[a.id] && !weapon) {
      (weapons[a.id] ??= []).push(
        boxes.map((box, i) => {
          const held = heldOn(a.id, anchorsAt(i), pictureOf);
          return held ? newKey({ ...local(held, box), frame: held.frame, flip: held.flip, behind: held.behind }) : newKey();
        }),
      );
    }
  }
  const shown = Object.values(weapons).some((views) => views.some((v) => v.some((k) => k.frame !== null)));
  const headFile = headless ? newAttach(heads, "Where the head goes on every frame: x from the point between the feet, y from the frame's top edge. Written by Studio.") : null;
  const weaponFile = shown ? newAttach(weapons, "Which picture of the weapon shows on every frame, and where. Written by Studio.") : null;

  return {
    image: { width, height, data: new Uint8ClampedArray(px.buffer) },
    sprite: sprite.model,
    frames: frames.model,
    heads: headFile?.model ?? null,
    weapons: weaponFile?.model ?? null,
    write: () => ({
      [`${name}.sprite.ron`]: sprite.write(sprite.model),
      [`${name}.frames.ron`]: frames.write(frames.model),
      ...(headFile ? { [`${name}.heads.ron`]: headFile.write(headFile.model) } : {}),
      ...(weaponFile ? { [`${name}.weapons.ron`]: weaponFile.write(weaponFile.model) } : {}),
    }),
    missing,
    cut,
  };
}

const round = (n) => Math.round(n * 100) / 100;

/** Every file an export may write, by their endings; a sheet that has no heads any more takes its old file away. */
export const EXPORT_ENDINGS = [".png", ".frames.ron", ".sprite.ron", ".heads.ron", ".weapons.ron"];

/**
 * What stands in the way of an export.
 * @param {Record<string, string | null>} onDisk the version (hash) of each file there now, null if there's none
 * @param {Record<string, string>} ours the versions the last export wrote
 * @returns {{edited: string[], foreign: string[]}} files someone changed since, and files Studio didn't make
 */
export function exportConflicts(onDisk, ours = {}) {
  const edited = [];
  const foreign = [];
  for (const [path, hash] of Object.entries(onDisk)) {
    if (hash === null || hash === ours[path]) continue;
    (ours[path] ? edited : foreign).push(path);
  }
  return { edited, foreign };
}

/** The settings a costume (or the bare body, null) was last exported with. */
export const exportOf = (model, costumeId) => (costumeId ? costumeOf(model, costumeId)?.export : model.export) ?? null;
