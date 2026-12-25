// Contact sheets for judging the look by eye (Node only):
//   node dev/sheet.mjs out.png '{"scale":3,"bg":"grey","rows":[{"anim":"walk","view":"SW"}]}'
import fs from 'node:fs';
import { encodePng } from './png.mjs';
import { ANIMATIONS } from '../animations.js';
import { flatten, renderFrame } from '../render.js';

export const BACKGROUNDS = { grey: [122, 124, 128], green: [96, 142, 74], dark: [40, 41, 48] };

/** Lays cells (`{rgba, width, height}`) out in rows. `crop` = [x, y, w, h] of each cell. */
export function contactSheet(rows, { scale = 1, bg = 'grey', crop = null, gap = 2 } = {}) {
  const first = rows.flat()[0];
  const [cx, cy, cw, ch] = crop ?? [0, 0, first.width, first.height];
  const cols = Math.max(...rows.map((r) => r.length));
  const W = cols * (cw * scale + gap) + gap;
  const H = rows.length * (ch * scale + gap) + gap;
  const out = new Uint8ClampedArray(W * H * 4);
  const back = BACKGROUNDS[bg] ?? BACKGROUNDS.grey;
  for (let i = 0; i < W * H; i++) out.set([...back, 255], i * 4);
  rows.forEach((row, r) => row.forEach((cell, c) => {
    if (!cell) return;
    const ox = gap + c * (cw * scale + gap);
    const oy = gap + r * (ch * scale + gap);
    for (let y = 0; y < ch * scale; y++) {
      for (let x = 0; x < cw * scale; x++) {
        const s = ((cy + Math.floor(y / scale)) * cell.width + cx + Math.floor(x / scale)) * 4;
        if (cell.rgba[s + 3]) out.set(cell.rgba.subarray(s, s + 4), ((oy + y) * W + ox + x) * 4);
      }
    }
  }));
  return { width: W, height: H, rgba: out };
}

export function savePng(path, image) {
  fs.writeFileSync(path, encodePng(image.width, image.height, image.rgba));
}

/** `spec.rows`: {anim, view, frames?, ...anything renderFrame takes}. */
export function sheetFrom(spec) {
  const rows = spec.rows.map((row) => {
    const views = row.views ?? [row.view ?? 'S'];
    const cells = [];
    for (const view of views) {
      const anim = ANIMATIONS[row.anim ?? 'idle'];
      const frames = row.frames ?? anim.frames.map((_, i) => i);
      for (const f of frames) {
        const frame = renderFrame({ ...spec.common, ...row, view, pose: { ...anim.frames[f], ...row.pose } });
        cells.push({ ...frame, rgba: flatten(frame) });
      }
    }
    return cells;
  });
  return contactSheet(rows, spec);
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split(/[\\/]/).pop())) {
  const [, , out, json] = process.argv;
  savePng(out, sheetFrom(JSON.parse(json.startsWith('@') ? fs.readFileSync(json.slice(1), 'utf8') : json)));
}
