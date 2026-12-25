/** The whole map from above in a corner: click or drag to go there. */

import { drag, h, liveCanvas } from "/shared/ui.js";
import { DRAWN, SUB, area, courseOf, sortOf, surfaceOf } from "/lib/map/index.js";

const rgb = (css) => [1, 3, 5].map((i) => parseInt(css.slice(i, i + 2), 16));

/** Draws a map small: its grounds in the light, its water, trees and houses; a pixel per cell. `built`: bridges and such that aren't among its pieces. @returns {HTMLCanvasElement} */
export function drawPlan(map, kit, grid, built = []) {
  const a = area(map);
  const canvas = h("canvas", { width: a.w, height: a.d });
  const ctx = canvas.getContext("2d");
  const image = ctx.createImageData(a.w, a.d);
  // With its paths, and with its raised paths and ramps in the colour of what they are paved with.
  const surface = surfaceOf(map);
  const { heights, paint } = surface;
  const grounds = surface.grounds.map((id) => rgb(kit.ground(id).color));
  const things = [...map.raised, ...map.ramps];
  const paved = (i) => {
    const on = !surface.plain && surface.thingAt((i % a.w) + a.x0 + 0.5, Math.floor(i / a.w) + a.z0 + 0.5);
    const thing = on && things.find((t) => t.id === on.id);
    return thing ? rgb(kit.ground(thing.paving).color) : null;
  };
  for (let i = 0; i < a.w * a.d; i++) {
    let colour;
    if (map.terrain) {
      const sum = [0, 0, 0];
      let n = 0;
      // The paint is a picture of its own, `SUB` points to a cell: four of a cell's say enough.
      const corner = Math.floor(i / a.w) * SUB * a.w * SUB + (i % a.w) * SUB;
      for (let k = 0; k < SUB; k++, n++) grounds[paint[corner + k * a.w * SUB + ((k * 2 + 1) % SUB)]].forEach((v, c) => (sum[c] += v));
      const paving = paved(i);
      const slope = heights[i * 4] - heights[i * 4 + 3];
      const south = i + a.w < a.w * a.d ? heights[i * 4 + 2] - heights[(i + a.w) * 4] : 0;
      const east = (i + 1) % a.w ? heights[i * 4 + 1] - heights[(i + 1) * 4] : 0;
      const light = Math.max(0.35, Math.min(1.35, 1 - slope * 0.35 + (heights[i * 4] + heights[i * 4 + 3]) * 0.03 - (Math.max(0, south) + Math.max(0, east)) * 0.22));
      colour = map.wet[i] ? [66, 124, 152] : (paving ?? sum.map((v) => v / n)).map((v) => v * light);
    } else colour = grid.isFree((i % a.w) + a.x0, Math.floor(i / a.w) + a.z0) ? [112, 128, 98] : [58, 54, 66];
    image.data.set([...colour, 255], i * 4);
  }
  ctx.putImageData(image, 0, 0);
  for (const piece of [...map.pieces, ...built]) {
    const info = kit.piece(piece.piece);
    if (!info || piece.hidden) continue;
    const [px, pz] = [piece.x - a.x0, piece.z - a.z0];
    if (sortOf(info) === "Trees") {
      ctx.fillStyle = "rgb(46 82 44 / 80%)";
      ctx.beginPath();
      ctx.arc(px, pz, Math.max(1, info.size[0] * piece.scale * 0.35), 0, 7);
      ctx.fill();
      continue;
    }
    const roof = ["Buildings", "Castle"].includes(sortOf(info));
    if (!roof && Math.max(...info.cells) < 2 && !info.floor) continue;
    ctx.fillStyle = roof ? "#a4614f" : info.floor ? "#9a7a55" : "rgb(120 112 104 / 90%)";
    ctx.save();
    ctx.translate(px, pz);
    ctx.rotate((-piece.yaw * Math.PI) / 180);
    const [w, d] = info.cells.map((c) => c * piece.scale);
    ctx.fillRect(-w / 2, -d / 2, w, d);
    ctx.restore();
  }
  for (const line of map.drawn ?? []) {
    ctx.strokeStyle = /^hedge/.test(line.kind) ? "#3f6b35" : /^(fence|palisade)/.test(line.kind) ? "#6e4a2c" : "#a09a90";
    ctx.lineWidth = Math.max(0.8, DRAWN[line.kind].thick);
    ctx.beginPath();
    courseOf(line).forEach(({ x, z }, i) => ctx[i ? "lineTo" : "moveTo"](x - a.x0, z - a.z0));
    ctx.stroke();
  }
  return canvas;
}

export function minimap(editor) {
  const canvas = h("canvas.minimap-canvas");
  const el = h("div.minimap", { tip: "Click to go there" }, canvas);
  let plan = null;
  /** Where the plan lies in a box of this size. */
  const layout = (w, d) => {
    const a = area(editor.map);
    const s = Math.min(w / a.w, d / a.d);
    return { a, s, ox: (w - a.w * s) / 2, oz: (d - a.d * s) / 2 };
  };
  const live = liveCanvas(canvas, (ctx, w, d) => {
    const { map, view } = editor;
    plan ??= drawPlan(map, editor.kit, editor.live.grid, view.things.built);
    const { a, s, ox, oz } = layout(w, d);
    ctx.imageSmoothingEnabled = s < 1;
    ctx.drawImage(plan, ox, oz, a.w * s, a.d * s);
    const to = (x, z) => [ox + (x - a.x0) * s, oz + (z - a.z0) * s];
    const { min: [gx, gz], size: [gw, gd] } = map.grid;
    ctx.strokeStyle = "rgb(255 244 214 / 45%)";
    ctx.lineWidth = 1;
    ctx.strokeRect(...to(gx, gz), gw * s, gd * s);
    const dot = ([x, z], colour) => {
      ctx.fillStyle = colour;
      ctx.beginPath();
      ctx.arc(...to(x + 0.5, z + 0.5), 2.2, 0, 7);
      ctx.fill();
    };
    for (const spawner of map.spawners) dot(spawner.center, "#f2776b");
    for (const warp of map.warps) dot(warp.cell, "#7fbfe8");
    for (const npc of map.npcs) dot(npc.cell, "#a5e08f");
    dot(editor.walking ? editor.walking.cell : map.player_spawn, "#ffd166");
    // What's in view: the corners of the window, on the ground.
    ctx.strokeStyle = "#fff6da";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    view.stage.viewOnGround().forEach(([x, z], i) => ctx[i ? "lineTo" : "moveTo"](...to(x, z)));
    ctx.closePath();
    ctx.stroke();
  });
  const go = (e) => {
    const box = canvas.getBoundingClientRect();
    const { a, s, ox, oz } = layout(box.width, box.height);
    editor.view.rig.moveTo(a.x0 + (e.clientX - box.left - ox) / s, a.z0 + (e.clientY - box.top - oz) / s);
    editor.view.stage.wake();
  };
  drag(canvas, { start: (e) => void go(e), move: (e) => go(e) });
  editor.on("minimap", () => {
    plan = null;
    live.redraw();
  });
  editor.on("lists", live.redraw);
  let last = "";
  editor.view.stage.onFrame(() => {
    const { x, z, yaw, pitch, height } = editor.view.rig.now;
    const sign = [x, z, yaw, pitch, height, ...(editor.walking?.pos ?? [])].map((v) => v.toFixed(1)).join();
    if (sign === last) return;
    last = sign;
    live.redraw();
  });
  return el;
}
