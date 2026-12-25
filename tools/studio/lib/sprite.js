/**
 * Sprites: `.sprite.ron`, `.frames.ron`, `.heads.ron`, `.weapons.ron` and `looks.ron` (PLAN.md 6.2,
 * `src/sprite3d/asset.rs`), and which picture the game shows when (`src/sprite3d/mod.rs`).
 *
 *     const file = openSprite(text);         // or newSprite(...); openFrames, openAttach, openLooks alike
 *     const text = file.write(file.model);
 *     checkSprite(model, catalog, { frames, heads, weapons });
 *
 * Models:
 * - sprite: `{note, image, frames, pixels_per_unit, pivot: {kind: "Feet" | "FromTop" | "Center" | "FromBottom", px?},
 *   head_anchor: [x, y] | null, animations: [{uid, note, id: "walk", views: "Five", fps, looping, hit_frame,
 *   strips: [[row, first_col, count]], head_anchor, head_anchors: [[x, y]]}]}`
 * - frames: `{note, size: [w, h], frames: [[row, col, x, y, w, h, cx]]}`
 * - heads and weapons: `{note, entries: [{uid, note, id: "attack", views: [[{x, y, frame, flip, behind}]]}]}`:
 *   for each animation, a list per view of a key per frame
 * - looks: `{note, default: {body, head}, classes: [{uid, note, id: "mage", body, head}]}`
 *
 * To draw a character, make a {@link Sheet} of each layer's files and ask {@link compose} for the
 * pictures, or let `web/shared/spritepreview.js` do all of it.
 */

import { DIRECTIONS } from "./level.js";
import { Findings, bool, choice, freshUid, known, listOf, newFile, num, openFile, opt, str, struct, table, tup, uint, union } from "./schema.js";

export { DIRECTIONS };

/** How many directions an animation is drawn in; the east side of `Two` and `Five` is mirrored. */
export const VIEWS = {
  One: { label: "One: the same from everywhere", strips: ["any"] },
  Two: { label: "Two: front and back diagonal", strips: ["SW", "NW"] },
  Five: { label: "Five: S, SW, W, NW, N", strips: ["S", "SW", "W", "NW", "N"] },
  Eight: { label: "Eight: every direction", strips: DIRECTIONS },
};
/** The animations the game asks for; a missing one falls back to `idle`. */
export const ANIMATIONS = ["idle", "walk", "sit", "stance", "attack", "attack_sword", "attack_rod", "attack_bow", "cast", "hurt", "dead"];

const point = (options) => tup([num(), num()], options);
const strip = () => tup([uint(), uint(), uint()]);

const ANIMATION = struct({
  views: choice(Object.keys(VIEWS)),
  fps: num({ def: 8 }),
  looping: bool({ def: true }),
  hit_frame: opt(uint()),
  strips: listOf(strip()),
  head_anchor: opt(point()),
  head_anchors: listOf(point(), { def: [] }),
});
const SPRITE = struct({
  image: str(),
  frames: str(),
  pixels_per_unit: num({ def: 32, always: true }),
  pivot: union({ Feet: {}, FromTop: { px: num() }, Center: {}, FromBottom: { px: num() } }),
  head_anchor: opt(point()),
  animations: table(ANIMATION, { keyed: "animations", layout: "block" }),
});
const FRAMES = struct({
  size: tup([uint(), uint()]),
  frames: listOf(tup([uint(), uint(), uint(), uint(), uint(), uint(), num()]), { layout: "block" }),
});
const KEY = struct({ x: num(), y: num(), frame: opt(uint()), flip: bool({ def: false }), behind: bool({ def: false }) });
const ATTACH = table(listOf(listOf(KEY, { layout: "block" }), { layout: "block" }), { keyed: "attach", as: "views", layout: "block" });
// Heads could once be written without Some(...), and still may be.
const LOOK = struct({ body: str(), head: opt(str(), { always: true, implicit: true }) });
const LOOKS = struct({ default: LOOK, classes: table(LOOK, { keyed: "classes", layout: "block", def: [], always: true }) });

/** Opens a `.sprite.ron`'s text. @returns {import("./schema.js").ContentFile<any>} */
export const openSprite = (text) => openFile(text, SPRITE);
/** A new sheet; `fields` overrides the model's. */
export const newSprite = (fields = {}) =>
  newFile({ note: "", image: "", frames: "", pixels_per_unit: 32, pivot: { kind: "Feet" }, head_anchor: null, animations: [], ...fields }, SPRITE);
/** A new animation, with a fresh `uid`. */
export const newAnimation = (fields = {}) => ({
  uid: freshUid("animations"),
  note: "",
  id: "idle",
  views: "Five",
  fps: 8,
  looping: true,
  hit_frame: null,
  strips: [],
  head_anchor: null,
  head_anchors: [],
  ...fields,
});

/** Opens a `.frames.ron`'s text. @returns {import("./schema.js").ContentFile<any>} */
export const openFrames = (text) => openFile(text, FRAMES);
/** A new frame list. */
export const newFrames = (fields = {}) => newFile({ note: "Frames are (row, col, x, y, w, h, cx).", size: [0, 0], frames: [], ...fields }, FRAMES);

/** Opens a `.heads.ron`'s or `.weapons.ron`'s text. @returns {import("./schema.js").ContentFile<any>} */
export const openAttach = (text) => openFile(text, ATTACH);
/** New placements: `{idle: [[key, ...], ...]}` by animation, view and frame. */
export const newAttach = (views = {}, note = "") =>
  newFile({ note, entries: Object.entries(views).map(([id, v]) => ({ uid: freshUid("attach"), note: "", id, views: v })) }, ATTACH);
/** One frame's placement. */
export const newKey = (fields = {}) => ({ x: 0, y: 0, frame: null, flip: false, behind: false, ...fields });

/** Opens `assets/looks.ron`'s text. @returns {import("./schema.js").ContentFile<any>} */
export const openLooks = (text) => openFile(text, LOOKS);
/** A new `looks.ron`. */
export const newLooks = (fields = {}) => newFile({ note: "", default: { body: "", head: null }, classes: [], ...fields }, LOOKS);
/** What a class wears, with a fresh `uid`. */
export const newLook = (fields = {}) => ({ uid: freshUid("classes"), note: "", id: "", body: "", head: null, ...fields });

/** The files that belong to a `.sprite.ron`: `{heads, weapons}` beside it (they may not exist). */
export const sidecars = (path) => ({ heads: path.replace(/\.sprite\.ron$/, ".heads.ron"), weapons: path.replace(/\.sprite\.ron$/, ".weapons.ron") });

// ------------------------------------------------------------------------------------------------
// Which picture shows when
// ------------------------------------------------------------------------------------------------

/**
 * The strip that shows someone seen as `view`, and whether it's mirrored (`Views::strip`).
 * @param {string} views "One", "Two", "Five" or "Eight"
 * @param {string} view a direction: "S" is facing the camera, "E" facing right on the screen
 * @returns {[strip: number, mirrored: boolean]}
 */
export function stripFor(views, view) {
  const i = DIRECTIONS.indexOf(view);
  if (views === "Two") return { S: [0, false], SW: [0, false], W: [0, false], SE: [0, true], E: [0, true], NW: [1, false], N: [1, false], NE: [1, true] }[view];
  if (views === "Five") return i <= 4 ? [i, false] : [8 - i, true];
  return views === "Eight" ? [i, false] : [0, false];
}

/** The direction the chosen strip really shows, for heads to match (`Views::shown`). */
export function shownDirection(views, view) {
  if (views !== "Two") return view;
  return { S: "SW", SW: "SW", W: "SW", SE: "SE", E: "SE", NW: "NW", N: "NW", NE: "NE" }[view];
}

/**
 * How someone facing `facing` in the world looks from a camera turned `yaw` degrees
 * (`view_direction`): one 45 degree turn of the camera is one direction further.
 */
export function viewDirection(facing, yaw = 0) {
  return DIRECTIONS[(((DIRECTIONS.indexOf(facing) + Math.round(yaw / 45)) % 8) + 8) % 8];
}

/**
 * How big the game draws people, monsters and dropped items: `SPRITE_SCALE` in `src/sprite3d/mod.rs`, which has to be the
 * same number (`tests/scale.test.mjs` compares them).
 */
export const SPRITE_SCALE = 0.75;

/** A sprite sheet with the frames and placements that go with it, as the game puts them together. */
export class Sheet {
  /**
   * Takes models from `openSprite`, `openFrames` and `openAttach`.
   * @param {object} sprite
   * @param {object} frames
   * @param {{heads?: object | null, weapons?: object | null}} [attach]
   */
  constructor(sprite, frames, { heads = null, weapons = null } = {}) {
    this.sprite = sprite;
    /** Of its pixels in one unit of the world, as the game draws it. */
    this.pixelsPerUnit = sprite.pixels_per_unit / SPRITE_SCALE;
    this.size = frames.size;
    const byId = (model) => new Map((model?.entries ?? []).map((e) => [e.id, e.views]));
    this.heads = byId(heads);
    this.weapons = byId(weapons);
    this.animations = new Map(sprite.animations.map((a) => [a.id, a]));
    const { kind, px } = sprite.pivot;
    /** @type {Map<string, Frame>} */
    this.frames = new Map(
      frames.frames.map(([row, col, x, y, w, h, cx]) => {
        const pivotY = { Feet: h, FromTop: px, Center: h / 2, FromBottom: h - px }[kind] ?? h;
        return [`${row}.${col}`, { row, col, x, y, w, h, pivot: [cx, pivotY] }];
      }),
    );
  }

  /** @returns {Frame | null} */
  frameAt(row, col) {
    return this.frames.get(`${row}.${col}`) ?? null;
  }

  /** How many rows there are, such as hairstyles on a head sheet. */
  get rows() {
    return Math.max(0, ...[...this.frames.values()].map((f) => f.row + 1));
  }

  /** The animation the game plays when asked for `name`: itself, else idle, else null. */
  resolve(name) {
    return this.animations.get(name) ?? this.animations.get("idle") ?? null;
  }

  /** How many frames an animation has: its shortest strip's. */
  frameCount(name) {
    const strips = this.resolve(name)?.strips ?? [];
    return Math.max(1, Math.min(...(strips.length ? strips.map((s) => s[2]) : [1])));
  }

  /**
   * Frame `index` of an animation seen as `view` (`SpriteSheet::shown`), or null if the sheet lacks it.
   * @param {number} [rowOffset] picks a block of rows, such as a hairstyle
   * @returns {{frame: Frame, mirrored: boolean, direction: string, head: object | null, weapon: object | null} | null}
   */
  shown(name, index, view, rowOffset = 0) {
    const anim = this.resolve(name);
    if (!anim) return null;
    const [strip, mirrored] = stripFor(anim.views, view);
    if (!anim.strips[strip]) return null;
    const [row, first, count] = anim.strips[strip];
    const at = index % Math.max(1, count);
    const frame = this.frameAt(row + rowOffset, first + at);
    if (!frame) return null;
    const weapon = this.weapons.get(anim.id)?.[strip]?.[at];
    return {
      frame,
      mirrored,
      direction: shownDirection(anim.views, view),
      head: this.heads.get(anim.id)?.[strip]?.[at] ?? this.defaultHead(anim, strip),
      weapon: weapon && weapon.frame !== null ? weapon : null,
    };
  }

  /** Where the head goes on frames without a key of their own. */
  defaultHead(anim, strip) {
    const anchor = anim.head_anchors[strip] ?? anim.head_anchor ?? this.sprite.head_anchor;
    return anchor ? newKey({ x: anchor[0], y: anchor[1] }) : null;
  }
}

/**
 * A frame's rectangle on its sheet, and its pivot from the rectangle's top left corner.
 * @typedef {{row: number, col: number, x: number, y: number, w: number, h: number, pivot: [number, number]}} Frame
 */
/**
 * One picture of a character. `left`, `top`, `width` and `height` are in world units from the point on the
 * ground between the feet, x to the right and y down; draw them in order.
 * @typedef {{part: "body" | "head" | "weapon", sheet: Sheet, frame: Frame, mirrored: boolean, left: number,
 *   top: number, width: number, height: number}} Layer
 */

/**
 * The pictures that make up a character, back to front, as `draw_sprite_layers` in
 * `src/sprite3d/mod.rs` puts them.
 * @param {object} o
 * @param {Sheet} o.body
 * @param {Sheet | null} [o.head] @param {number} [o.hair] the head sheet's row
 * @param {Sheet | null} [o.weapon] @param {number} [o.weaponRow] the weapon sheet's row
 * @param {string} o.animation @param {number} o.frame @param {string} o.view a direction, as seen
 * @returns {Layer[]}
 */
export function compose({ body, head = null, hair = 0, weapon = null, weaponRow = 0, animation, frame, view }) {
  const base = body.shown(animation, frame, view);
  if (!base) return [];
  const layers = [{ depth: 0, ...place("body", body, base.frame, base.mirrored, 0, 0) }];

  // Where a part's pivot goes, from the character's feet: right and up, in units.
  const origin = (key) => [((base.mirrored ? -1 : 1) * key.x) / body.pixelsPerUnit, (base.frame.pivot[1] - key.y) / body.pixelsPerUnit];
  const own = (sheet, key, row) => {
    const picture = sheet.frameAt(row, key.frame);
    return picture && { frame: picture, mirrored: base.mirrored !== key.flip };
  };
  if (head && base.head) {
    const shown = base.head.frame !== null ? own(head, base.head, hair) : head.shown(animation, frame, base.direction, hair);
    if (shown) layers.push({ depth: 2, ...place("head", head, shown.frame, shown.mirrored, ...origin(base.head)) });
  }
  if (weapon && base.weapon) {
    const shown = own(weapon, base.weapon, weaponRow);
    if (shown) layers.push({ depth: base.weapon.behind ? -2 : 3, ...place("weapon", weapon, shown.frame, shown.mirrored, ...origin(base.weapon)) });
  }
  return layers.sort((a, b) => a.depth - b.depth).map(({ depth, ...layer }) => layer);
}

function place(part, sheet, frame, mirrored, right, up) {
  const ppu = sheet.pixelsPerUnit;
  const left = mirrored ? -(frame.w - frame.pivot[0]) : -frame.pivot[0];
  return { part, sheet, frame, mirrored, left: right + left / ppu, top: -up - frame.pivot[1] / ppu, width: frame.w / ppu, height: frame.h / ppu };
}

// ------------------------------------------------------------------------------------------------
// Checking
// ------------------------------------------------------------------------------------------------

/**
 * Finds what the game would refuse (the rules of `validate` in `src/sprite3d/asset.rs`, as errors), and
 * what's probably a mistake (warnings).
 * @param {object} sprite a model
 * @param {object} [catalog] not used yet, for the same shape as the other checks
 * @param {object} [files] what's beside it, as far as known: models of `frames`, `heads` and `weapons`
 *   (null if the file is missing), and `image`, whether the picture is there or its `{width, height}`
 * @returns {import("./schema.js").Problem[]}
 */
export function checkSprite(sprite, catalog = {}, { frames, heads, weapons, image } = {}) {
  const found = new Findings();
  if (image === false || image === null) found.error(`The picture isn't there: ${sprite.image}.`, ["image"]);
  if (frames === null) found.error(`The frame list isn't there: ${sprite.frames}.`, ["frames"]);
  if (image?.width && frames && (image.width !== frames.size[0] || image.height !== frames.size[1])) {
    found.warn(`The picture is ${image.width} x ${image.height} pixels, but the frame list was made for ${frames.size[0]} x ${frames.size[1]}.`, ["frames"]);
  }
  const have = frames ? new Set(frames.frames.map(([row, col]) => `${row}.${col}`)) : null;
  if (!sprite.animations.some((a) => a.id === "idle")) {
    found.error('There is no "idle" animation, which the game shows when another one is missing.', ["animations"]);
  }
  for (const anim of sprite.animations) {
    const where = ["animations", anim.id];
    const who = `"${anim.id}"`;
    const need = VIEWS[anim.views]?.strips.length ?? 0;
    if (anim.strips.length !== need) {
      found.error(`${who} has ${anim.strips.length} strips, but ${anim.views} views need ${need}.`, [...where, "strips"], anim.uid);
    }
    anim.strips.forEach(([row, first, count], i) => {
      for (let col = first; have && col < first + count; col++) {
        if (have.has(`${row}.${col}`)) continue;
        found.error(`${who} uses frame ${row}.${col}, which isn't in the frame list.`, [...where, "strips", i], anim.uid);
        break;
      }
      if (!count) found.warn(`${who} has a strip without frames.`, [...where, "strips", i], anim.uid);
    });
    const shortest = anim.strips.length ? Math.min(...anim.strips.map((s) => s[2])) : 0;
    if (anim.hit_frame !== null && anim.hit_frame >= shortest) {
      found.error(`${who} hits on frame ${anim.hit_frame}, but its last frame is ${Math.max(0, shortest - 1)}.`, [...where, "hit_frame"], anim.uid);
    }
    if (anim.head_anchors.length && anim.head_anchors.length !== anim.strips.length) {
      found.error(`${who} has ${anim.head_anchors.length} head anchors for ${anim.strips.length} strips.`, [...where, "head_anchors"], anim.uid);
    }
    if (!(anim.fps > 0)) found.warn(`${who} plays at ${anim.fps} frames a second, so it stands still.`, [...where, "fps"], anim.uid);
  }
  for (const [what, model] of [["head", heads], ["weapon", weapons]]) {
    for (const { id, views } of model?.entries ?? []) {
      const anim = sprite.animations.find((a) => a.id === id);
      if (!anim) found.error(`The ${what} placements have "${id}", an animation this sheet doesn't have.`, [`${what}s`, id]);
      else if (views.length > anim.strips.length) {
        found.error(`The ${what} placements of "${id}" have ${views.length} views, but the animation has ${anim.strips.length} strips.`, [`${what}s`, id]);
      }
    }
  }
  return found.list;
}

/** Checks `looks.ron` (`src/looks.rs`). @returns {import("./schema.js").Problem[]} */
export function checkLooks(looks, catalog = {}) {
  const found = new Findings();
  const sprites = known(catalog, "sprites");
  const jobs = known(catalog, "jobs");
  const seen = new Set();
  const sheets = (look, who, where, uid) => {
    if (!look.body) found.error(`${who} has no body.`, [...where, "body"], uid);
    for (const part of ["body", "head"]) {
      if (look[part] && sprites && !sprites.has(look[part])) found.error(`${who}'s ${part} isn't there: ${look[part]}.`, [...where, part], uid);
    }
    if (sprites?.get(look.body)?.headless && !look.head) found.warn(`${who}'s body is drawn without a head: choose one.`, [...where, "head"], uid);
  };
  sheets(looks.default, "The default look", ["default"]);
  for (const look of looks.classes) {
    const where = ["classes", look.id];
    if (jobs && !jobs.has(look.id)) found.error(`There is no class called ${look.id || "nothing"}.`, where, look.uid);
    if (seen.has(look.id)) found.error(`${look.id} is here twice.`, where, look.uid);
    seen.add(look.id);
    sheets(look, look.id, where, look.uid);
  }
  return found.list;
}
