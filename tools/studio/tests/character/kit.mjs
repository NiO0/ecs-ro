/** For the Character Creator's tests: sheets as the game reads them, and pictures as the game puts them together. */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { decodePng } from "../../lib/png.js";
import { Sheet, compose, openAttach, openFrames, openSprite, sidecars } from "../../lib/sprite.js";
import { ROOT } from "../helpers.mjs";

/** Reads a sheet with its side files and picture. @param {string} ref from `assets/` @param {string} [root] a project */
export async function gameSheet(ref, root = ROOT) {
  const file = path.join(root, "assets", ref);
  const text = (p) => (fs.existsSync(p) ? fs.readFileSync(p, "utf8") : null);
  const beside = sidecars(file.replaceAll("\\", "/"));
  const sprite = openSprite(text(file)).model;
  const attach = (p) => (text(p) ? openAttach(text(p)).model : null);
  const models = { sprite, frames: openFrames(text(path.join(path.dirname(file), sprite.frames))).model, heads: attach(beside.heads), weapons: attach(beside.weapons) };
  return Object.assign(new Sheet(models.sprite, models.frames, models), { models, image: await decodePng(new Uint8Array(fs.readFileSync(path.join(path.dirname(file), sprite.image)))) });
}
/** Draws what the game would, on a canvas of a project's size. */
export function played(sheets, { width: w, height: h, ground }, { between = false } = {}) {
  const out = new Uint32Array(w * h);
  for (const { sheet, frame: f, mirrored, left, top } of compose(sheets)) {
    const u = sheets.body.pixelsPerUnit;
    const [x0, y0] = [ground[0] + left * u, ground[1] + top * u];
    assert.ok(between || (Math.abs(x0 - Math.round(x0)) < 1e-6 && Math.abs(y0 - Math.round(y0)) < 1e-6), `whole pixels: ${x0}, ${y0}`);
    const px = new Uint32Array(sheet.image.data.buffer, sheet.image.data.byteOffset, sheet.image.width * sheet.image.height);
    for (let y = 0; y < f.h; y++) {
      for (let x = 0; x < f.w; x++) {
        const p = px[(f.y + y) * sheet.image.width + f.x + (mirrored ? f.w - 1 - x : x)];
        const [tx, ty] = [Math.round(x0) + x, Math.round(y0) + y];
        if (p >>> 24 > 127 && tx >= 0 && ty >= 0 && tx < w && ty < h) out[ty * w + tx] = p;
      }
    }
  }
  return out;
}

/**
 * Lets a copy of the project use the game that was built for the real one, so that `/api/validate` and Play work there: a second name for the
 * program, and where a development build finds its libraries. It's the newest build, as in Studio itself.
 * @returns {string | null} the program in the copy, or null if the game isn't built
 */
export function lendGame(root) {
  const built = ["release", "debug"]
    .map((profile) => `target/${profile}/ecs_ro${process.platform === "win32" ? ".exe" : ""}`)
    .filter((name) => fs.existsSync(path.join(ROOT, name)))
    .map((name) => ({ name, time: fs.statSync(path.join(ROOT, name)).mtimeMs }))
    .sort((a, b) => b.time - a.time);
  if (!built.length) return null;
  const { name } = built[0];
  const there = path.join(root, name);
  fs.mkdirSync(path.dirname(there), { recursive: true });
  if (!fs.existsSync(there)) fs.linkSync(path.join(ROOT, name), there);
  process.env.PATH = [path.join(ROOT, "target/debug"), path.join(ROOT, "target/debug/deps"), process.env.PATH].join(path.delimiter);
  return there;
}
