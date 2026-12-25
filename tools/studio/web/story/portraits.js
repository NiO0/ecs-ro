/** Making a portrait: cut out of the character's own sprite, or from a picture somebody drops here. */

import { DIRECTIONS } from "/lib/sprite.js";
import { encodePng, isPng, pngSize } from "/lib/png.js";
import { boundsOf, drawCharacter, loadCharacter } from "/shared/spritepreview.js";
import { button, dialog, drag, fields, h, toast } from "/shared/ui.js";
import { headOf, lookOf } from "./faces.js";

/** The size the game shows portraits in. Bigger ones would lose every few pixels there. */
export const PORTRAIT_SIZE = 112;
/** On the screen here, each of its pixels is this big. */
const ZOOM = 3;
const TONES = [null, "#3b3550", "#2f4a45", "#5a3a34", "#38506b", "#6a5836", "#e7dcc3"];

const bytesOf = (canvas) => encodePng({ width: canvas.width, height: canvas.height, data: canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height).data });

/**
 * Lets the person move and size what's in the frame.
 * @param {{title: string, note: string, paint: (ctx: OffscreenCanvasRenderingContext2D, x: number, y: number, scale: number) => void, scales: number[], start: {x: number, y: number, scale: number}, extra?: (redraw: () => void) => any}} o
 *   `paint` draws the picture with its own (0, 0) at (`x`, `y`)
 * @returns {Promise<Uint8Array | undefined>} a PNG
 */
async function frame({ title, note, paint, scales, start, extra }) {
  const place = { ...start };
  let tone = null;
  const small = new OffscreenCanvas(PORTRAIT_SIZE, PORTRAIT_SIZE);
  const ctx = small.getContext("2d");
  const side = PORTRAIT_SIZE * ZOOM;
  const canvas = h("canvas.portrait-frame", { width: side, height: side, tabIndex: 0, "aria-label": "Drag to move, turn the wheel to change the size" });
  const real = h("canvas", { width: PORTRAIT_SIZE, height: PORTRAIT_SIZE });
  const redraw = () => {
    ctx.clearRect(0, 0, PORTRAIT_SIZE, PORTRAIT_SIZE);
    if (tone) {
      // A little light from above.
      const light = ctx.createLinearGradient(0, 0, 0, PORTRAIT_SIZE);
      light.addColorStop(0, `color-mix(in srgb, ${tone} 82%, white)`);
      light.addColorStop(1, `color-mix(in srgb, ${tone} 88%, black)`);
      ctx.fillStyle = light;
      ctx.fillRect(0, 0, PORTRAIT_SIZE, PORTRAIT_SIZE);
    }
    paint(ctx, Math.round(place.x), Math.round(place.y), place.scale);
    for (const [target, size] of [[canvas, side], [real, PORTRAIT_SIZE]]) {
      const out = target.getContext("2d");
      out.imageSmoothingEnabled = false;
      out.clearRect(0, 0, size, size);
      out.drawImage(small, 0, 0, size, size);
    }
  };
  /** Another size, keeping the middle of the frame where it is. */
  const resize = (scale) => {
    const middle = PORTRAIT_SIZE / 2;
    const by = scale / place.scale;
    Object.assign(place, { x: middle + (place.x - middle) * by, y: middle + (place.y - middle) * by, scale });
    redraw();
    label.textContent = sizeText();
  };
  const step = (way) => {
    const now = scales.findIndex((s) => s >= place.scale - 1e-6);
    resize(scales[Math.min(scales.length - 1, Math.max(0, (now < 0 ? scales.length - 1 : now) + way))]);
  };
  const sizeText = () => (place.scale >= 1 ? `${Number(place.scale.toFixed(2))}x` : `${Math.round(place.scale * 100)}%`);
  const label = h("span.mono", { style: { minWidth: "38px", textAlign: "center" } }, sizeText());
  drag(canvas, {
    start: () => ({ ...place }),
    move: (e, { dx, dy, data }) => {
      place.x = data.x + dx / ZOOM;
      place.y = data.y + dy / ZOOM;
      redraw();
    },
  });
  canvas.addEventListener("wheel", (e) => (e.preventDefault(), step(e.deltaY < 0 ? 1 : -1)), { passive: false });
  canvas.addEventListener("keydown", (e) => {
    const way = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
    if (way) (place.x += way[0]), (place.y += way[1]), redraw();
    else if (e.key === "+" || e.key === "-") step(e.key === "+" ? 1 : -1);
    else return;
    e.preventDefault();
  });
  const tones = TONES.map((t) =>
    h("button.swatch", { type: "button", class: t === null && "none", style: t ? { background: t } : null, tip: t ? "This colour behind it" : "Nothing behind it", "aria-label": t ?? "Nothing behind it", "aria-pressed": String(t === tone), onclick: (e) => {
      tone = t;
      for (const el of e.currentTarget.parentElement.children) el.setAttribute("aria-pressed", el === e.currentTarget);
      redraw();
    } }),
  );
  redraw();
  return dialog({
    title,
    width: 560,
    content: h(
      "div.portrait-maker",
      null,
      canvas,
      h(
        "div.stack",
        { style: { gap: "14px" } },
        h("p.dim", null, note),
        fields.custom({ label: "Size", wide: true, control: h("div.row", null, button({ icon: "zoom-out", title: "Smaller", onclick: () => step(-1) }), label, button({ icon: "zoom-in", title: "Bigger", onclick: () => step(1) })) }),
        extra?.(redraw),
        fields.custom({ label: "Behind it", wide: true, control: h("div.swatches", null, tones) }),
        fields.custom({ label: "In the game", wide: true, control: h("div.portrait-real", null, real) }),
      ),
    ),
    buttons: [{ label: "Cancel" }, { label: "Use this", kind: "primary", value: () => bytesOf(small) }],
  });
}

/** A portrait cut out of a character's sprite. @param {object} who a cast model @returns {Promise<Uint8Array | undefined>} */
export async function portraitFromSprite(who) {
  const character = await loadCharacter(lookOf(who));
  let view = "S";
  let pose = 0;
  const placeFor = (scale) => {
    const head = headOf(character, view);
    // The face a little above the middle, with the shoulders under it.
    return { x: PORTRAIT_SIZE / 2 - head.x * scale, y: PORTRAIT_SIZE * 0.46 - (head.y + head.size * 0.12) * scale, scale };
  };
  const { size } = headOf(character);
  const best = Math.max(1, Math.min(5, Math.round((PORTRAIT_SIZE * 0.68) / size)));
  const box = boundsOf(character);
  const frames = character.body.frameCount("idle");
  return frame({
    title: `A portrait of ${who.name || "them"}`,
    note: "Drag to move it, and turn the wheel to change its size. Every pixel stays a clean square.",
    paint: (ctx, x, y, scale) => drawCharacter(ctx, character, { view, frame: pose, x, y, scale }),
    scales: [1, 2, 3, 4, 5, 6].filter((s) => (box.bottom - box.top) * s > PORTRAIT_SIZE * 0.5),
    start: placeFor(best),
    extra: (redraw) =>
      fields.custom({
        label: "Pose", wide: true,
        control: h("div.row", null,
          button({ icon: "rotate", label: "Turn", onclick: () => ((view = DIRECTIONS[(DIRECTIONS.indexOf(view) + 1) % 8]), redraw()) }),
          frames > 1 && button({ icon: "chevron-right", label: "Next frame", onclick: () => ((pose = (pose + 1) % frames), redraw()) })),
      }),
  });
}

/**
 * A portrait from a file somebody chose or dropped. A small PNG is taken as it is; anything else is framed first.
 * @param {File} file @returns {Promise<Uint8Array | undefined>}
 */
export async function portraitFromFile(file) {
  if (!/^image\//.test(file.type)) return void toast("Drop a picture, such as a PNG.", { kind: "warning", title: file.name });
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (isPng(bytes)) {
    const { width, height } = pngSize(bytes);
    if (width <= PORTRAIT_SIZE && height <= PORTRAIT_SIZE * 1.6) return bytes;
  }
  const image = await createImageBitmap(file).catch(() => null);
  if (!image) return void toast("The browser can't read this picture.", { kind: "error", title: file.name });
  const fit = PORTRAIT_SIZE / Math.min(image.width, image.height);
  const scales = Array.from({ length: 13 }, (_, i) => fit * 0.7 * 1.17 ** i);
  scales.push(fit);
  scales.sort((a, b) => a - b);
  let smooth = true;
  return frame({
    title: "Frame the portrait",
    note: `The picture is ${image.width} x ${image.height}. The game shows portraits ${PORTRAIT_SIZE} pixels wide, so it's made smaller here, where it can be done well.`,
    paint: (ctx, x, y, scale) => {
      ctx.imageSmoothingEnabled = smooth;
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(image, x, y, image.width * scale, image.height * scale);
    },
    scales,
    start: { x: (PORTRAIT_SIZE - image.width * fit) / 2, y: (PORTRAIT_SIZE - image.height * fit) / 2, scale: fit },
    extra: (redraw) => fields.checkbox({ value: true, text: "Smooth (off for pixel art)", onchange: (v) => ((smooth = v), redraw()) }),
  });
}

/** Asks for a picture file. @returns {Promise<File | undefined>} */
export const chooseFile = (accept = "image/*") =>
  new Promise((resolve) => {
    const input = h("input", { type: "file", accept, hidden: true, class: "file-input", onchange: () => (resolve(input.files[0]), input.remove()), oncancel: () => (resolve(undefined), input.remove()) });
    document.body.append(input);
    input.click();
  });
