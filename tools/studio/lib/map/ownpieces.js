/**
 * The owner's own pieces: models saved in `art/pieces/` with Blender. Studio's server makes them into the same kind of
 * files the kit has and keeps a list of them (BLENDER.md says how to use all this from a page).
 *
 * They are part of the kit: `loadKit(fetchFile)` has them without asking, since the server puts them into the catalog it
 * serves. In Node, which reads the files itself, wrap the reader:
 *
 *     const kit = await loadKit(readingOwn(readFile));
 *
 * No DOM: it runs in pages, workers and Node.
 */

import { KIT_FOLDER } from "./kit.js";

/** Where the Blender files are, and what was made from them. */
export const OWN_FOLDER = "art/pieces";
export const OWN_BUILT = `${OWN_FOLDER}/built`;
export const OWN_LIST = `${OWN_BUILT}/pieces.json`;
export const OWN_CATEGORY = "My pieces";
/** How their files are called in the catalog, so nothing of the kit can have the same name. */
const OWN_START = "own/";
/** Every own piece's id starts so: the kit has none like it, and the game reads no meaning into it. */
export const isOwn = (id) => id.startsWith("my_");

/** A list with nothing in it. */
export const emptyList = () => ({ version: 1, pieces: [], files: {} });

/** @param {Uint8Array | null} bytes of `pieces.json` */
export function readList(bytes) {
  if (!bytes) return emptyList();
  const list = JSON.parse(new TextDecoder().decode(bytes));
  if (!Array.isArray(list.pieces) || typeof list.files !== "object" || list.files === null) throw new Error("it isn't a list of pieces");
  return list;
}

/** Whether the Blender file a piece came from is gone, or doesn't have it any more. Its last version stays in use. */
export const isGone = (list, piece) => !list.files[piece.source]?.pieces?.some((p) => p.id === piece.id);

/** The kit's catalog with the own pieces in it, in a category of their own that comes first. */
export function withOwnPieces(catalog, list) {
  if (!list.pieces.length) return catalog;
  const own = [...list.pieces]
    .sort((a, b) => a.name.localeCompare(b.name) || (a.id < b.id ? -1 : 1))
    .map((p, i) => ({ ...p, order: i - 10_000, category: OWN_CATEGORY, file: `${OWN_START}${p.id}.glb`, thumb: `${OWN_START}thumbs/${p.id}.png`, own: true, ...(isGone(list, p) ? { gone: true } : {}) }));
  return { ...catalog, categories: [OWN_CATEGORY, ...catalog.categories.filter((c) => c !== OWN_CATEGORY)], pieces: [...own, ...catalog.pieces.filter((p) => !isOwn(p.id))] };
}

/** The project file behind one of the kit's files, if it belongs to an own piece: `own/my_well.glb`. */
export const ownFile = (name) => (name.startsWith(OWN_START) ? `${OWN_BUILT}/${name.slice(OWN_START.length)}` : null);

/**
 * A reader of project files that also knows the own pieces, for `loadKit` and `exportMap` in Node.
 * @param {(path: string) => Promise<Uint8Array>} readFile
 */
export function readingOwn(readFile) {
  return async (path) => {
    if (path === `${KIT_FOLDER}/catalog.json`) {
      const catalog = JSON.parse(new TextDecoder().decode(await readFile(path)));
      const list = readList(await readFile(OWN_LIST).catch(() => null));
      return new TextEncoder().encode(JSON.stringify(withOwnPieces(catalog, list)));
    }
    return readFile((path.startsWith(`${KIT_FOLDER}/`) && ownFile(path.slice(KIT_FOLDER.length + 1))) || path);
  };
}

/**
 * Brings a kit that's in use up to date, after `art/pieces/built/pieces.json` has changed. The kit and the lists in its
 * catalog stay the same objects, so whoever holds them sees the new pieces; models that changed are read again when
 * they're needed next (`kit.need`).
 * @param {import("./kit.js").Kit} kit
 * @param {(path: string) => Promise<Uint8Array>} readFile `fetchFile` in a page
 * @returns {Promise<{added: string[], changed: string[], removed: string[]}>} ids; `changed`: the model is another one, so
 *   whatever was made from the old one must be made anew
 */
export async function refreshKit(kit, readFile) {
  const next = JSON.parse(new TextDecoder().decode(await readFile(`${KIT_FOLDER}/catalog.json`)));
  const before = new Map(kit.catalog.pieces.filter((p) => p.own).map((p) => [p.id, p]));
  const own = next.pieces.filter((p) => p.own);
  const added = own.filter((p) => !before.has(p.id)).map((p) => p.id);
  const changed = own.filter((p) => before.has(p.id) && before.get(p.id).made !== p.made).map((p) => p.id);
  const removed = [...before.keys()].filter((id) => !own.some((p) => p.id === id));
  for (const id of [...added, ...changed, ...removed]) {
    kit.files.delete(`${KIT_FOLDER}/${OWN_START}${id}.glb`);
    kit.models.delete(id);
    kit.walked.delete(id);
  }
  for (const id of removed) kit.pieces.delete(id);
  for (const piece of own) kit.pieces.set(piece.id, piece);
  kit.catalog.pieces.splice(0, kit.catalog.pieces.length, ...own, ...kit.catalog.pieces.filter((p) => !p.own));
  kit.catalog.categories.splice(0, kit.catalog.categories.length, ...next.categories);
  return { added, changed, removed };
}
