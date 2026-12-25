/** Where warps lead: the level, and the cell people arrive at, chosen on a small map of it; and the warp that leads back. */

import { api } from "/shared/api.js";
import { dialog, h, itemList, liveCanvas, toast } from "/shared/ui.js";
import { newWarp, openLevel } from "/lib/level.js";
import { readGlb, viewBytes } from "/lib/glb.js";
import { WalkGrid, area, fetchFile, isBuilt, levelGlbPath, mapPath, newMap, openLive, parseMap } from "/lib/map/index.js";
import { decodePng } from "/lib/png.js";
import { topView } from "/lib/storybook/topview.js";
import { drawPlan } from "./minimap.js";
import { theKit } from "./document.js";

const known = new Map();

/**
 * A level as a plan: a picture, and where people can walk. The open map comes as it is now.
 * @returns {Promise<{picture: HTMLCanvasElement, x0: number, z0: number, w: number, d: number, free: (x: number, z: number) => boolean, reach: (x: number, z: number) => boolean, level: object}>}
 */
async function planOf(editor, entry) {
  const own = entry.ref === editor.doc.ref;
  if (own && editor.map.terrain) return planOfMap(editor.live, editor.kit);
  if (!known.has(entry.ref)) known.set(entry.ref, load(entry));
  return known.get(entry.ref);
}
async function load(entry) {
  const kit = await theKit();
  const text = new TextDecoder().decode(await fetchFile(entry.path));
  const level = openLevel(text).model;
  const source = await api.read(mapPath(entry.id));
  if (isBuilt(text) && source) {
    const live = await openLive(parseMap(source.text), { kit, readFile: fetchFile });
    return planOfMap(live, kit);
  }
  const glb = readGlb(await fetchFile(`${entry.path.slice(0, entry.path.lastIndexOf("/"))}/${level.source}`));
  const images = await Promise.all((glb.json.images ?? []).map((i) => (i.bufferView === undefined ? null : decodePng(viewBytes(glb, i.bufferView)).catch(() => null))));
  const { width, height, data } = topView(glb, { ...level.grid, scale: 8, pictures: images, hidden: level.interiors.flatMap((i) => i.cutaway) });
  const picture = h("canvas", { width, height });
  picture.getContext("2d").putImageData(new ImageData(data, width, height), 0, 0);
  const map = newMap({ id: entry.id, min: level.grid.min, size: level.grid.size, border: 0, terrain: false, scenery: "x", max_step: level.max_step, player_spawn: level.player_spawn });
  const grid = new WalkGrid(map, kit, glb);
  return asPlan(picture, map, grid, level);
}
function planOfMap({ map, grid, built = [] }, kit) {
  const a = area(map);
  const whole = drawPlan(map, kit, grid, built);
  // Only the part people walk in.
  const [w, d] = map.grid.size;
  const picture = h("canvas", { width: w, height: d });
  picture.getContext("2d").drawImage(whole, map.grid.min[0] - a.x0, map.grid.min[1] - a.z0, w, d, 0, 0, w, d);
  return asPlan(picture, map, grid, map);
}
function asPlan(picture, map, grid, level) {
  const { min: [x0, z0], size: [w, d] } = map.grid;
  const steps = grid.reachable(...level.player_spawn);
  return { picture, x0, z0, w, d, level, free: (x, z) => grid.isFree(x, z), reach: (x, z) => steps[grid.index(x, z)] >= 0 };
}

/** A map of a level to choose a cell on. */
class Plan {
  constructor(onpick) {
    this.canvas = h("canvas.plan");
    this.note = h("div.plan-note.dim", { role: "status" });
    this.el = h("div.plan-box", null, this.canvas, this.note);
    this.plan = null;
    this.cell = null;
    this.over = null;
    this.live = liveCanvas(this.canvas, (ctx, w, d) => this.draw(ctx, w, d));
    this.canvas.addEventListener("pointermove", (e) => {
      this.over = this.at(e);
      this.tell();
    });
    this.canvas.addEventListener("pointerleave", () => {
      this.over = null;
      this.tell();
    });
    this.canvas.addEventListener("click", (e) => {
      const cell = this.at(e);
      if (!cell || !this.plan.free(...cell)) return;
      this.cell = cell;
      this.tell();
      onpick(cell);
    });
  }
  show(plan, cell) {
    this.plan = plan;
    this.cell = cell && plan.free(...cell) ? cell : null;
    this.tell();
  }
  layout() {
    const { plan, canvas } = this;
    const s = Math.min(canvas.clientWidth / plan.w, canvas.clientHeight / plan.d);
    return { s, ox: (canvas.clientWidth - plan.w * s) / 2, oz: (canvas.clientHeight - plan.d * s) / 2 };
  }
  at(e) {
    if (!this.plan) return null;
    const box = this.canvas.getBoundingClientRect();
    const { s, ox, oz } = this.layout();
    const [i, j] = [Math.floor((e.clientX - box.left - ox) / s), Math.floor((e.clientY - box.top - oz) / s)];
    return i >= 0 && j >= 0 && i < this.plan.w && j < this.plan.d ? [i + this.plan.x0, j + this.plan.z0] : null;
  }
  tell() {
    const { plan, over, cell } = this;
    const look = over ?? cell;
    this.note.textContent = !plan
      ? "Choose a level on the left."
      : !look ? "Click the cell where people arrive." : `Cell ${look.join(", ")}${!plan.free(...look) ? ": nobody can stand there." : !plan.reach(...look) ? ": there's no way from there to where players start." : look === cell ? " is where they arrive." : ""}`;
    this.live.redraw();
  }
  draw(ctx, w, d) {
    const { plan } = this;
    if (!plan) return;
    const { s, ox, oz } = this.layout();
    ctx.imageSmoothingEnabled = plan.picture.width > plan.w * s;
    ctx.drawImage(plan.picture, ox, oz, plan.w * s, plan.d * s);
    ctx.fillStyle = "rgb(20 10 15 / 50%)";
    for (let j = 0; j < plan.d; j++) for (let i = 0; i < plan.w; i++) if (!plan.free(i + plan.x0, j + plan.z0)) ctx.fillRect(ox + i * s, oz + j * s, s + 0.3, s + 0.3);
    const dot = ([x, z], colour, text) => {
      const [px, pz] = [ox + (x - plan.x0 + 0.5) * s, oz + (z - plan.z0 + 0.5) * s];
      ctx.fillStyle = colour;
      ctx.beginPath();
      ctx.arc(px, pz, Math.max(3.5, s * 0.4), 0, 7);
      ctx.fill();
      ctx.strokeStyle = "rgb(10 8 14 / 85%)";
      ctx.lineWidth = 1.5;
      ctx.stroke();
      if (!text) return;
      ctx.font = "600 11.5px Segoe UI";
      const right = px + ctx.measureText(text).width + 12 < w;
      ctx.textAlign = right ? "left" : "right";
      ctx.lineWidth = 3;
      ctx.lineJoin = "round";
      ctx.strokeText(text, px + (right ? 8 : -8), pz + 4);
      ctx.fillStyle = "#f0e9db";
      ctx.fillText(text, px + (right ? 8 : -8), pz + 4);
    };
    for (const n of plan.level.npcs) dot(n.cell, "#8bcf7f", n.name);
    for (const p of plan.level.warps) dot(p.cell, "#7fbfe8", "Warp");
    dot(plan.level.player_spawn, "#e5ac4e", "Start");
    for (const [cell, colour] of [[this.over, "#fff3d0"], [this.cell, "#f7c873"]]) {
      if (!cell) continue;
      const [px, pz] = [ox + (cell[0] - plan.x0) * s, oz + (cell[1] - plan.z0) * s];
      ctx.lineWidth = 4;
      ctx.strokeStyle = "rgb(10 8 14 / 85%)";
      ctx.strokeRect(px, pz, s, s);
      ctx.lineWidth = 2;
      ctx.strokeStyle = colour;
      ctx.strokeRect(px, pz, s, s);
    }
  }
}

/** The levels a warp can lead to, the open one among them. */
function levelsOf(editor) {
  const { catalog, doc, map } = editor;
  const list = catalog.levels.filter((l) => !l.error);
  if (!list.some((l) => l.ref === doc.ref)) list.push({ id: doc.id, ref: doc.ref, path: `assets/${doc.ref}`, name: map.name });
  return list;
}

/**
 * Asks where a warp leads. @param {import("./editor.js").Editor} editor @param {{to: string, spawn: [number, number], cell: [number, number]}} warp
 * @returns {Promise<{to: string, spawn: [number, number], back: boolean} | undefined>}
 */
export function pickArrival(editor, warp) {
  let to = warp.to || null;
  let spawn = warp.to ? warp.spawn : null;
  const plan = new Plan((cell) => {
    spawn = cell;
    ready();
  });
  const levels = levelsOf(editor);
  const back = h("input", { type: "checkbox", checked: false });
  const backLine = h("label.check", null, back, h("span", null, "Also make a warp there that leads back here"));
  const list = itemList({ describe: (l) => ({ id: l.ref, name: l.name, detail: l.ref === editor.doc.ref ? "this map" : l.id, icon: "door" }), onselect: (ref) => void choose(ref), search: levels.length > 8, label: "Levels" });
  list.items = levels;
  let go = null;
  const ready = () => {
    go.disabled = !(to && spawn);
    // A level with changes of its own that aren't saved could lose them.
    backLine.hidden = !to || to === editor.doc.ref;
  };
  const choose = async (ref, cell = null) => {
    to = ref;
    spawn = cell;
    ready();
    const entry = levels.find((l) => l.ref === ref);
    plan.show(null);
    try {
      const made = await planOf(editor, entry);
      if (to !== ref) return;
      plan.show(made, spawn);
      if (!plan.cell) spawn = null;
    } catch (e) {
      plan.note.textContent = `Its map can't be shown: ${e.message}`;
    }
    ready();
  };
  return dialog({
    title: "Where does it lead?",
    width: 860,
    class: "arrival",
    content: h("div.arrival-body", null, list.el, h("div.stack.grow", null, plan.el, backLine)),
    buttons: [{ label: "Cancel" }, { label: "Lead there", kind: "primary", value: () => ({ to, spawn, back: back.checked && !backLine.hidden }), check: () => Boolean(to && spawn) }],
    onopen: (_, el) => {
      go = el.querySelector("footer .primary");
      ready();
      plan.tell();
      if (to) {
        list.selected = to;
        void choose(to, spawn);
      }
    },
  });
}

/**
 * Puts a warp into the level another one leads to, beside where people arrive, that brings them back beside the first.
 * @param {import("./editor.js").Editor} editor
 */
export async function makeWayBack(editor, warp) {
  const { doc, live, map } = editor;
  const entry = editor.catalog.levels.find((l) => l.ref === warp.to);
  if (!entry) return toast("That level isn't saved yet, so there is no file to put the way back in.", { kind: "warning" });
  const plan = await planOf(editor, entry);
  const taken = (list, [x, z]) => list.some((w) => w.cell[0] === x && w.cell[1] === z);
  /** A free cell near another, but not beside it: people would be sent straight back. */
  const near = (free, [x, z], from) => {
    const cells = [];
    for (let dz = -4; dz <= 4; dz++) for (let dx = -4; dx <= 4; dx++) if (free(x + dx, z + dz) && Math.hypot(dx, dz) >= from) cells.push([Math.hypot(dx, dz), [x + dx, z + dz]]);
    return cells.sort((a, b) => a[0] - b[0])[0]?.[1];
  };
  const cell = near((x, z) => plan.reach(x, z) && !taken(plan.level.warps, [x, z]) && !taken(plan.level.npcs, [x, z]), warp.spawn, 2);
  const arrive = near((x, z) => live.grid.isFree(x, z) && !taken(map.warps, [x, z]), warp.cell, 2);
  if (!cell || !arrive) return toast("There's no free place for the way back.", { kind: "warning" });
  const back = newWarp({ cell, to: doc.ref, spawn: arrive });

  // A level built from a map would lose it at the next build, so it goes into the map.
  const source = mapPath(entry.id);
  const file = await api.read(source);
  const level = await api.read(entry.path);
  const writes = [];
  if (file && isBuilt(level.text)) {
    const { build } = await import("./builder.js");
    const { stringifyMap } = await import("/lib/map/index.js");
    const target = parseMap(file.text);
    target.warps.push(back);
    const text = stringifyMap(target);
    const made = await build(text, { ...editor.catalog, levels: levelsOf(editor).map((l) => ({ ...l, player_spawn: l.player_spawn ?? map.player_spawn, grid: l.grid ?? map.grid })) });
    const wrong = made.problems.find((p) => p.severity === "error" && !/isn't there|not found/.test(p.message));
    if (wrong) return toast(`${entry.name} has a problem of its own, so the way back wasn't made: ${wrong.message}`, { kind: "warning", time: 9000 });
    const glb = (await api.list(levelGlbPath(entry.id).replace(/\/[^/]+$/, ""), { ext: [".glb"], hash: true })).find((f) => f.path === levelGlbPath(entry.id));
    writes.push({ path: source, content: text, hash: file.hash }, { path: entry.path, content: made.levelText, hash: level.hash }, { path: levelGlbPath(entry.id), content: made.glb, ...(glb ? { hash: glb.hash } : { isNew: true }) });
  } else {
    const open = openLevel(level.text);
    open.model.warps.push(back);
    writes.push({ path: entry.path, content: open.write(open.model), hash: level.hash });
  }
  await api.writeAll(writes, []);
  known.delete(entry.ref);
  toast(`${entry.name} has a warp back at cell ${cell.join(", ")}. It brings people to ${arrive.join(", ")} here. Save this map too.`, { time: 9000, title: "The way back is made" });
}

