/** Choosing a cell of a level on a map of it: the level from above, and who and what is there. */

import { api, onEvent } from "/shared/api.js";
import { dialog, h, liveCanvas } from "/shared/ui.js";
import { readGlb, viewBytes } from "/lib/glb.js";
import { decodePng, isPng } from "/lib/png.js";
import { topView } from "/lib/storybook/topview.js";
import { story } from "./state.js";

/** A level's grid: `{width, depth, x, z, walkable(x, z)}` with `x`, `z` its lowest cell. `walkable` gives null where only the game knows. */
export async function gridOf(ref) {
  const path = `assets/${ref}`;
  const level = story.book[path];
  if (!level) return null;
  const { min: [x0, z0], size: [width, depth] } = level.grid;
  let pixels = null;
  if (level.walkmap) {
    const file = await api.readBytes(`${path.slice(0, path.lastIndexOf("/"))}/${level.walkmap}`).catch(() => null);
    if (file && isPng(file.bytes)) pixels = await decodePng(file.bytes);
  }
  const inside = (x, z) => x >= x0 && z >= z0 && x < x0 + width && z < z0 + depth;
  return { level, width, depth, x: x0, z: z0, walkable: (x, z) => inside(x, z) && (pixels ? pixels.data[((z - z0) * pixels.width + (x - x0)) * 4] > 127 : null) };
}

/** Pictures of levels from above, by their path; kept until the level changes. */
const pictures = new Map();
onEvent("changed", ({ path }) => pictures.delete(path));

/** What a level looks like from above, `scale` pixels to a cell. @returns {Promise<HTMLCanvasElement | null>} */
function pictureOf(ref, level, scale) {
  const path = `assets/${ref.slice(0, ref.lastIndexOf("/"))}/${level.source}`;
  if (!pictures.has(path)) pictures.set(path, drawLevel(path, level, scale).catch((e) => (console.warn(path, e), null)));
  return pictures.get(path);
}
async function drawLevel(path, { grid, interiors }, scale) {
  const file = await api.readBytes(path);
  if (!file) return null;
  const glb = readGlb(file.bytes);
  const images = await Promise.all((glb.json.images ?? []).map((i) => (i.bufferView === undefined ? null : decodePng(viewBytes(glb, i.bufferView)).catch(() => null))));
  // Without their roofs the rooms can be seen, as when the player is inside.
  const { width, height, data } = topView(glb, { ...grid, scale, pictures: images, hidden: interiors.flatMap((i) => i.cutaway) });
  const canvas = h("canvas", { width, height });
  canvas.getContext("2d").putImageData(new ImageData(data, width, height), 0, 0);
  return canvas;
}

/**
 * Lets the person choose a cell. @param {{level: string, cell: [number, number], radius?: number, title?: string}} o
 * @returns {Promise<[number, number] | undefined>}
 */
export async function pickCell({ level: ref, cell, radius = 0, title = "Choose a cell" }) {
  const map = await gridOf(ref);
  if (!map) return void (await dialog({ title: "Choose the level first", message: "Then its cells can be shown here." }));
  const { level } = map;
  const colour = (name) => getComputedStyle(document.documentElement).getPropertyValue(name);
  const scale = Math.max(8, Math.min(14, Math.floor(Math.min(760 / map.width, (innerHeight - 230) / map.depth))));
  const canvas = h("canvas.cell-map", { style: { width: `${map.width * scale}px`, height: `${map.depth * scale}px` } });
  const note = h("div.row.dim", { style: { minHeight: "24px" } });
  let over = null;
  const at = (x, z) => [(x - map.x) * scale, (z - map.z) * scale];
  let picture = null;
  const draw = (ctx) => {
    ctx.fillStyle = colour("--sunken");
    ctx.fillRect(0, 0, map.width * scale, map.depth * scale);
    if (picture) ctx.drawImage(picture, 0, 0, map.width * scale, map.depth * scale);
    for (let z = 0; z < map.depth; z++) {
      for (let x = 0; x < map.width; x++) {
        const walkable = map.walkable(x + map.x, z + map.z) !== false;
        // On the picture only what's blocked is dimmed; without one the free cells are drawn.
        if (picture ? walkable : !walkable) continue;
        ctx.fillStyle = picture ? "rgb(20 10 15 / 45%)" : colour("--raised");
        ctx.fillRect(x * scale, z * scale, scale - (picture ? 0 : 0.5), scale - (picture ? 0 : 0.5));
      }
    }
    ctx.font = "600 11.5px Segoe UI";
    const mark = (x, z, tone, text) => {
      const [px, pz] = at(x, z);
      ctx.fillStyle = colour(tone);
      ctx.beginPath();
      ctx.arc(px + scale / 2, pz + scale / 2, Math.max(3, scale * 0.45), 0, 7);
      ctx.fill();
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = "rgb(10 8 14 / 85%)";
      ctx.stroke();
      // On the other side where it would leave the map, and with a dark edge to be read on anything.
      const wide = ctx.measureText(text).width;
      const left = px + scale + 4 + wide > map.width * scale ? px - wide - 5 : px + scale + 4;
      ctx.lineWidth = 3;
      ctx.lineJoin = "round";
      ctx.strokeText(text, left, pz + scale / 2 + 4);
      ctx.fillStyle = colour("--text");
      ctx.fillText(text, left, pz + scale / 2 + 4);
    };
    for (const w of level.warps) mark(...w.cell, "--info", "Warp");
    for (const s of level.spawners) mark(...s.center, "--bad", story.names.mob(s.mob));
    for (const n of level.npcs) mark(...n.cell, "--good", n.name);
    for (const [c, tone] of [[cell, "--accent"], [over, "--accent-bright"]]) {
      if (!c) continue;
      const [px, pz] = at(...c);
      ctx.lineWidth = 4;
      ctx.strokeStyle = "rgb(10 8 14 / 85%)";
      ctx.strokeRect(px, pz, scale, scale);
      ctx.strokeStyle = colour(tone);
      ctx.lineWidth = 2;
      ctx.strokeRect(px, pz, scale, scale);
      if (!radius) continue;
      ctx.beginPath();
      ctx.arc(px + scale / 2, pz + scale / 2, radius * scale, 0, 7);
      ctx.stroke();
    }
  };
  const live = liveCanvas(canvas, draw);
  void pictureOf(ref, level, scale).then((made) => ((picture = made), live.redraw()));
  const cellAt = (e) => {
    const box = canvas.getBoundingClientRect();
    return [Math.floor((e.clientX - box.left) / scale) + map.x, Math.floor((e.clientY - box.top) / scale) + map.z];
  };
  const chosen = await dialog({
    title,
    width: Math.max(420, map.width * scale + 60),
    content: [h("div.cell-map-box", null, canvas), note],
    buttons: [{ label: "Cancel" }],
    onopen(close) {
      note.textContent = "Click a cell.";
      const box = canvas.parentElement;
      box.scrollTo((cell[0] - map.x) * scale - box.clientWidth / 2, (cell[1] - map.z) * scale - box.clientHeight / 2);
      canvas.addEventListener("pointermove", (e) => {
        over = cellAt(e);
        note.textContent = `Cell ${over.join(", ")}${map.walkable(...over) === false ? ": nobody can walk there" : ""}`;
        live.redraw();
      });
      canvas.addEventListener("click", (e) => close(cellAt(e)));
    },
  });
  live.stop();
  return chosen;
}
