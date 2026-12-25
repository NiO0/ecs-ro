/** Pictures with even cells: saying what's where on them, and bringing them into a character that's open. */

import { attempt } from "../shared/api.js";
import { dialog, fields, fileId, h, toast } from "../shared/ui.js";
import { decodePng } from "../../lib/png.js";
import { bringIn, guessRows } from "../../lib/character/create.js";
import { GAME_ANIMATIONS, VIEW_LISTS, VIEW_NAMES, animationOf } from "../../lib/character/model.js";
import { canvasOf } from "./app.js";

const SETS = [{ value: "Five", label: "5 rows: front to back" }, { value: "Two", label: "2 rows: front left, back left" }, { value: "Eight", label: "8 rows: all directions" }];

/** @param {Blob} file @returns {Promise<{width: number, height: number, data: Uint8ClampedArray}>} */
export async function readPicture(file) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes[0] !== 0x89 || bytes[1] !== 0x50) throw new Error(`${file.name || "This"} isn't a PNG. Save it as one first: other kinds blur the pixels.`);
  return decodePng(bytes);
}

/** A likely size of a cell: the biggest square that fits both ways. */
function likelyCell({ width, height }) {
  const gcd = (a, b) => (b ? gcd(b, a % b) : a);
  let side = gcd(width, height);
  while (side > 160 && side % 2 === 0) side /= 2;
  return side < 16 || side > 256 ? 32 : side;
}

/**
 * Fields that say how a picture is cut, with the cuts shown on it.
 * @param {object} image @param {{cell?: [number, number], ground?: [number, number], rows?: object[], single?: boolean}} [o] `single`: rows may also be of one direction
 * @returns {{picture: HTMLElement, fields: any[], value: {cell: [number, number], ground: [number, number], rows: {animation: string, views: string}[]}}}
 */
export function cuts(image, { cell, ground, rows, single = false } = {}) {
  const side = likelyCell(image);
  cell ??= [side, side];
  const guess = ([w, hh]) => ({ ground: ground ?? [Math.floor(w / 2), hh - Math.round(hh / 16)], rows: rows ?? guessRows(Math.floor(image.height / hh)) });
  const now = { cell, ...guess(cell) };
  /** What someone has set stays; the rest follows the size of the cells. */
  const set = { ground: Boolean(ground), rows: Boolean(rows) };
  const picture = canvasOf({ w: image.width, h: image.height, px: new Uint32Array(image.data.slice().buffer) });
  const canvas = h("canvas.pixelated.grid-preview");
  const scale = Math.max(1, Math.min(4, Math.floor(420 / image.width)));
  const note = h("p.hint");
  const draw = () => {
    [canvas.width, canvas.height] = [image.width * scale, image.height * scale];
    const ctx = canvas.getContext("2d");
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(picture, 0, 0, canvas.width, canvas.height);
    const [w, hh] = now.cell;
    ctx.fillStyle = "rgb(229 172 78 / 70%)";
    for (let x = 0; x <= image.width; x += w) ctx.fillRect(x * scale, 0, 1, canvas.height);
    for (let y = 0; y <= image.height; y += hh) ctx.fillRect(0, y * scale, canvas.width, 1);
    ctx.fillStyle = "#7fbfe8";
    for (let y = 0; y + hh <= image.height; y += hh) for (let x = 0; x + w <= image.width; x += w) ctx.fillRect((x + now.ground[0] - 2) * scale, (y + now.ground[1]) * scale, 4 * scale, 1);
    const [columns, lines] = [Math.floor(image.width / w), Math.floor(image.height / hh)];
    const used = now.rows.reduce((n, r) => n + (VIEW_LISTS[r.views]?.length ?? 1), 0);
    note.textContent = `${columns} x ${lines} cells. ${used > lines ? `The rows below ask for ${used}, so the last ones stay empty.` : used < lines ? `The lowest ${lines - used} aren't used yet.` : "Every row is used."}`;
  };
  const views = [...SETS, ...(single ? Object.keys(VIEW_NAMES).map((v) => ({ value: v, label: `1 row: ${VIEW_NAMES[v].toLowerCase()}` })) : [{ value: "One", label: "1 row, for every direction" }])];
  const list = fields.list({
    label: "Rows from the top",
    wide: true,
    cards: true,
    add: "Add an animation",
    value: now.rows,
    make: () => ({ animation: "walk", views: "Five" }),
    onchange: (next) => ((now.rows = next), (set.rows = true), draw()),
    row: (r, change) => h("div.row", null,
      fields.text({ value: r.animation, tidy: fileId, suggestions: Object.keys(GAME_ANIMATIONS), tip: "Animation", onchange: (animation, live) => change({ ...r, animation }, live) }),
      fields.select({ options: views, value: r.views, onchange: (v) => change({ ...r, views: v }) })),
  });
  const feet = fields.numbers({ label: "Ground", names: ["x", "y"], step: 1, value: now.ground, help: "The point between the feet, in a cell (blue)", onchange: (v) => ((now.ground = v), (set.ground = true), draw()) });
  const resize = (size) => {
    now.cell = size;
    const next = guess(size);
    if (!set.ground) feet.value = now.ground = next.ground;
    if (!set.rows) list.value = now.rows = next.rows;
    draw();
  };
  draw();
  return {
    picture: h("div.checker.grid-box", null, canvas),
    fields: [
      fields.numbers({ label: "Cell", names: ["w", "h"], min: 8, max: 256, step: 1, value: now.cell, onchange: resize }),
      feet,
      note,
      list,
    ],
    get value() {
      return { cell: now.cell, ground: now.ground, rows: now.rows.filter((r) => r.animation) };
    },
  };
}

/** Puts a picture's cells on the frames of the open character, as a new layer of what's worn. @param {import("./app.js").App} app @param {Blob} file */
export const bringPicture = (app, file) =>
  attempt(async () => {
    const image = await readPicture(file);
    const { width, height, ground } = app.model.canvas;
    // One that was saved from here, or drawn on the same canvas, has the same cells.
    const same = image.width % width === 0 && image.height % height === 0;
    const lines = same ? image.height / height : 0;
    const { animation, view } = app.at;
    const set = lines === app.views.length ? app.animation.views : null;
    const cut = cuts(image, { ...(same ? { cell: [width, height], ground: [...ground] } : {}), rows: same || image.height <= 256 ? [{ animation, views: set ?? view }] : undefined, single: true });
    const costume = app.source ? `the costume "${app.source.name}"` : "the body";
    const answer = await dialog({
      title: "Bring in a picture",
      width: 860,
      message: `Its cells go on the frames, on a new layer of ${costume}. What's there already stays.`,
      content: h("div.grid-dialog", null, cut.picture, h("div.grow", null, cut.fields)),
      buttons: [{ label: "Cancel" }, { label: "Bring it in", value: true, kind: "primary" }],
    });
    if (!answer) return;
    const { rows } = cut.value;
    const made = app.doc.change("bring in a picture", (tx) => bringIn(tx, image, { ...cut.value, costume: app.source?.id ?? null, name: (file.name ?? "").replace(/\.\w+$/, "").replace(/_/g, " ") || "Picture" }));
    app.go({ mode: "draw", layer: made.layer.id, ...(animationOf(app.model, rows[0].animation) ? { animation: rows[0].animation, index: 0 } : {}) });
    toast(`${made.pictures} picture${made.pictures > 1 ? "s" : ""} brought in.${made.grown ? " The canvas grew to hold them." : ""}`);
  }, "Couldn't bring the picture in");

/** Lets PNGs be dropped on the page. @param {(file: File) => void} ondrop */
export function dropPictures(ondrop) {
  const over = h("div.drop-here", { hidden: true }, h("b", null, "Drop the picture here"));
  document.body.append(over);
  const has = (e) => [...(e.dataTransfer?.items ?? [])].some((i) => i.kind === "file") && !document.querySelector("dialog[open]");
  addEventListener("dragover", (e) => {
    if (!has(e)) return;
    e.preventDefault();
    over.hidden = false;
  });
  addEventListener("dragleave", (e) => { if (!e.relatedTarget) over.hidden = true; });
  addEventListener("drop", (e) => {
    over.hidden = true;
    if (!has(e)) return;
    e.preventDefault();
    const [file] = e.dataTransfer.files;
    if (file) ondrop(file);
  });
}
