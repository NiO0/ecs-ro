// Whole characters: the list of frames to draw, and atlases with one cell per frame.
import { ANIMATIONS } from './animations.js';
import { asBody, makeBody } from './body.js';
import { defaultPalette } from './palette.js';
import { VIEW_SETS } from './poses.js';
import { DEFAULT_CANVAS, flatten, renderFrame } from './render.js';

/** Colours of a new character, as `#rrggbb`. */
export const DEFAULT_COLOURS = { skin: '#f0b48c', hair: '#8a5a3c', eyes: '#4a78c8', underwear: '#d8d2c4' };

/**
 * A new character: plain data to save as JSON.
 * `{version, preset, body, palette, canvas, parts, animations}`
 */
export function defaultCharacter(preset = 'woman') {
  return {
    version: 1,
    preset,
    body: makeBody(preset),
    palette: { ...DEFAULT_COLOURS },
    canvas: structuredClone(DEFAULT_CANVAS),
    parts: [],
    animations: structuredClone(ANIMATIONS),
  };
}

/**
 * Every frame a character needs, in atlas order: one row per animation and view, one column per
 * frame. `only` = animation names to include. Each entry: `{animation, view, strip, frame, row,
 * column, pose, key}`; `strip` is the view's place in the game's strip list.
 */
export function frameList(character = {}, only = null) {
  const animations = character.animations ?? ANIMATIONS;
  const list = [];
  let row = 0;
  for (const name of Object.keys(animations)) {
    if (only && !only.includes(name)) continue;
    const a = animations[name];
    VIEW_SETS[a.views].forEach((view, strip) => {
      a.frames.forEach((pose, frame) => list.push({ animation: name, view, strip, frame, row, column: frame, pose, key: `${name}/${view}/${frame}` }));
      row++;
    });
  }
  return list;
}

/** Draws a character's frames one by one, so a page can show progress or stop. */
export function* renderFrames(character, { only = null, parts = character.parts } = {}) {
  const body = asBody(character.body ?? character.preset);
  const palette = defaultPalette(character.palette);
  for (const entry of frameList(character, only)) {
    yield { ...entry, ...renderFrame({ body, palette, parts, canvas: character.canvas, pose: entry.pose, view: entry.view }) };
  }
}

/**
 * The whole character as atlases.
 *
 * @returns {{width, height, cell: {width, height}, columns, rows: Array<{animation, view, strip, frames}>,
 *   layers: Array<{id, z, part, side, rgba}>, anchors: Object}} one atlas per layer, back to front (or a
 *   single one, 'flat', with `flat: true`); `anchors[animation][strip][frame]` with positions inside the cell.
 */
export function renderSheet(character, { only = null, flat = false, skip = null, onFrame = null } = {}) {
  const list = frameList(character, only);
  const cell = { ...DEFAULT_CANVAS, ...character.canvas };
  const columns = Math.max(1, ...list.map((e) => e.column + 1));
  const rows = [];
  for (const e of list) (rows[e.row] ??= { animation: e.animation, view: e.view, strip: e.strip, frames: 0 }).frames++;
  const width = columns * cell.width;
  const height = rows.length * cell.height;
  const atlases = new Map();
  const anchors = {};
  let done = 0;
  for (const frame of renderFrames(character, { only })) {
    const layers = flat ? [{ id: 'flat', z: 0, rgba: flatten(frame, skip) }] : frame.layers.filter((l) => !skip?.(l));
    for (const layer of layers) {
      let atlas = atlases.get(layer.id);
      if (!atlas) atlases.set(layer.id, (atlas = { ...layer, rgba: new Uint8ClampedArray(width * height * 4) }));
      for (let y = 0; y < cell.height; y++) {
        const from = y * cell.width * 4;
        atlas.rgba.set(layer.rgba.subarray(from, from + cell.width * 4), ((frame.row * cell.height + y) * width + frame.column * cell.width) * 4);
      }
    }
    ((anchors[frame.animation] ??= [])[frame.strip] ??= [])[frame.frame] = frame.anchors;
    onFrame?.(++done, list.length, frame);
  }
  return {
    width, height, cell: { width: cell.width, height: cell.height }, columns, rows,
    layers: [...atlases.values()].sort((a, b) => a.z - b.z),
    anchors,
  };
}
