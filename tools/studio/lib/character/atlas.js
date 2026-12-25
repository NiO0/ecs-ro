/**
 * How a character lies on the disk: `character.json`, and in `layers/` one PNG per layer with a cell for each frame, so any
 * paint program can open it. Each animation has a row per view and each frame a column ({@link layoutOf}); the cells are as big as the canvas.
 *
 * `layers/rig/<layer>.png` is what the rig drew on a layer. It's only there for layers that a hand has changed: without it, the layer's
 * picture is the rig's own, and `print` in the project proves it.
 */

import { decodePng, encodePng } from "../png.js";
import { cropCel, fingerprint } from "./cel.js";
import { harden } from "./colour.js";
import { allLayers, pictures } from "./model.js";

export const layerPath = (folder, id) => `${folder}/layers/${id}.png`;
export const drawnPath = (folder, id) => `${folder}/layers/rig/${id}.png`;

/** The size of every atlas and the cell of each picture: `{width, height, cells: [{key, x, y}]}`. */
export function layoutOf(model) {
  const { width: w, height: h } = model.canvas;
  const all = pictures(model);
  const columns = Math.max(1, ...all.map((p) => p.column + 1));
  const rows = Math.max(1, ...all.map((p) => p.row + 1));
  return { width: columns * w, height: rows * h, w, h, columns, rows, cells: all.map(({ key, row, column }) => ({ key, x: column * w, y: row * h })) };
}

/** Whether two layouts put every picture in the same place. */
export const sameLayout = (a, b) => a.width === b.width && a.height === b.height && a.w === b.w && a.h === b.h && a.cells.length === b.cells.length && a.cells.every((c, i) => c.key === b.cells[i].key && c.x === b.cells[i].x && c.y === b.cells[i].y);

/** One layer as a picture. @param {(key: string) => import("./cel.js").Cel | null} celOf */
export function packLayer(layout, celOf) {
  const out = new Uint32Array(layout.width * layout.height);
  for (const { key, x, y } of layout.cells) {
    const cel = celOf(key);
    if (!cel) continue;
    // A cel may reach over its canvas; the neighbour's cell isn't its own.
    const [x0, x1] = [Math.max(0, -cel.x), Math.min(cel.w, layout.w - cel.x)];
    if (x1 <= x0) continue;
    for (let row = Math.max(0, -cel.y); row < cel.h && cel.y + row < layout.h; row++) {
      out.set(cel.px.subarray(row * cel.w + x0, row * cel.w + x1), (y + cel.y + row) * layout.width + x + cel.x + x0);
    }
  }
  return { width: layout.width, height: layout.height, data: new Uint8ClampedArray(out.buffer) };
}

/**
 * Cuts a layer's picture into cels.
 * @param {{width: number, height: number, data: Uint8ClampedArray}} image
 * @returns {{cels: Map<string, import("./cel.js").Cel>, softened: number}} `softened`: how many half see-through pixels had to be made solid
 */
export function unpackLayer(layout, image) {
  const px = new Uint32Array(image.data.buffer, image.data.byteOffset, image.width * image.height);
  const softened = harden(px);
  const cels = new Map();
  const cell = new Uint32Array(layout.w * layout.h);
  for (const { key, x, y } of layout.cells) {
    cell.fill(0);
    for (let row = 0; row < layout.h && y + row < image.height; row++) {
      const from = (y + row) * image.width + x;
      cell.set(px.subarray(from, from + Math.max(0, Math.min(layout.w, image.width - x))), row * layout.w);
    }
    const cel = cropCel(cell, layout.w, layout.h);
    if (cel) cels.set(key, cel);
  }
  return { cels, softened };
}

/** The fingerprint of a layer's pictures as they lie in the atlas. */
export const printOf = (layout, celOf) => fingerprint(layout.cells.map((c) => celOf(c.key)));

export const encodeLayer = (layout, celOf) => encodePng(packLayer(layout, celOf), { fast: true });

/**
 * Reads a layer's file.
 * @param {Uint8Array} bytes @param {string} name for the message
 */
export async function decodeLayer(layout, bytes, name) {
  const image = await decodePng(bytes);
  if (image.width !== layout.width || image.height !== layout.height) {
    throw new Error(`The picture of ${name} is ${image.width} x ${image.height} pixels, but this character needs ${layout.width} x ${layout.height}. Keep the size when you edit it in another program.`);
  }
  return unpackLayer(layout, image);
}

/**
 * Reads every layer of a project.
 * @param {object} model from `readProject` @param {string} folder @param {(path: string) => Promise<Uint8Array | null>} readBytes
 * @param {(model: object, layer: object) => Promise<Map<string, import("./cel.js").Cel>>} [drawAgain] draws a rig layer that another program
 *   changed while there was no copy of the rig's drawing
 * @returns {Promise<{cels: Map<string, Map<string, object>>, drawn: Map<string, Map<string, object>>, notes: string[]}>} `drawn`: what the rig
 *   drew; `notes` for the person
 */
export async function readLayers(model, folder, readBytes, drawAgain = null) {
  const layout = layoutOf(model);
  const cels = new Map();
  const drawn = new Map();
  const notes = [];
  const missing = [];
  let softened = 0;
  const read = async (layer) => {
    const [bytes, original] = await Promise.all([readBytes(layerPath(folder, layer.id)), layer.kind === "rig" ? readBytes(drawnPath(folder, layer.id)) : null]);
    if (!bytes) missing.push(layer.name);
    const picture = bytes ? await decodeLayer(layout, bytes, `the layer "${layer.name}"`) : { cels: new Map(), softened: 0 };
    softened += picture.softened;
    cels.set(layer.id, picture.cels);
    if (layer.kind !== "rig") return;
    if (original) {
      const { cels: from } = await decodeLayer(layout, original, `the rig's "${layer.name}"`);
      drawn.set(layer.id, shareSame(from, picture.cels));
    } else if (!layer.print || layer.print === printOf(layout, (key) => picture.cels.get(key) ?? null)) {
      drawn.set(layer.id, new Map(picture.cels));
    } else {
      // Another program painted on it. What the rig would draw now tells the hand's pixels apart; should the rig have changed since,
      // more counts as painted than was, which loses nothing.
      drawn.set(layer.id, shareSame((await drawAgain?.(model, layer)) ?? new Map(), picture.cels));
    }
  };
  // A few at a time: each takes some megabytes while it's unpacked.
  const todo = [...allLayers(model)];
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (todo.length) await read(todo.shift());
  }));
  if (missing.length) notes.push(`${missing.length === 1 ? "The picture of a layer is" : "The pictures of some layers are"} missing: ${missing.join(", ")}. ${missing.length === 1 ? "It's" : "They're"} empty now.`);
  if (softened) notes.push(`${softened} half see-through pixels were made solid or taken away: the game draws a pixel either fully or not at all.`);
  return { cels, drawn, notes };
}

/** Uses the very cels of `shown` wherever they're the same, so "not painted" is quick to see. */
export function shareSame(drawn, shown) {
  const out = new Map();
  for (const [key, cel] of drawn) {
    const other = shown.get(key);
    out.set(key, other && fingerprint([cel]) === fingerprint([other]) ? other : cel);
  }
  return out;
}
