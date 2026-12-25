/** Reads the game's sprite sheets as models and pixels, to take them apart. */

import { api } from "../shared/api.js";
import { decodePng } from "../../lib/png.js";
import { openAttach, openFrames, openSprite, sidecars } from "../../lib/sprite.js";

/** @param {string} ref as content writes it @returns {Promise<{models: {sprite: object, frames: object, heads: object | null, weapons: object | null}, image: object}>} */
export async function readSheet(ref) {
  const path = ref.startsWith("assets/") ? ref : `assets/${ref}`;
  const beside = (name) => `${path.slice(0, path.lastIndexOf("/") + 1)}${name}`;
  const names = sidecars(path);
  const [text, heads, weapons] = await Promise.all([api.read(path), api.read(names.heads), api.read(names.weapons)]);
  if (!text) throw new Error(`There is no ${path}.`);
  const sprite = openSprite(text.text).model;
  const [frames, image] = await Promise.all([api.read(beside(sprite.frames)), api.readBytes(beside(sprite.image))]);
  if (!frames || !image) throw new Error(`${path} needs ${sprite.frames} and ${sprite.image}, and one of them is missing.`);
  return {
    models: { sprite, frames: openFrames(frames.text).model, heads: heads && openAttach(heads.text).model, weapons: weapons && openAttach(weapons.text).model },
    image: await decodePng(image.bytes),
  };
}

/** Lets the person choose a file from their computer. @returns {Promise<File | null>} */
export function chooseFile(accept) {
  return new Promise((resolve) => {
    const input = Object.assign(document.createElement("input"), { type: "file", accept });
    input.addEventListener("change", () => resolve(input.files[0] ?? null));
    input.addEventListener("cancel", () => resolve(null));
    // In the page, so that tests can find it.
    input.hidden = true;
    input.className = "file-choice";
    document.querySelector(".file-choice")?.remove();
    document.body.append(input);
    input.click();
  });
}

/** Gives the person a file to keep. */
export function download(name, content, type = "application/octet-stream") {
  const url = URL.createObjectURL(content instanceof Blob ? content : new Blob([content], { type }));
  const link = Object.assign(document.createElement("a"), { href: url, download: name });
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
