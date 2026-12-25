/**
 * The little moving pictures on the start page, made of the project's own content: pieces of the kit, the cast
 * with their words, and the classes' clothes. They're only decoration, so whatever is missing is left out.
 */

import { fileUrl } from "./shared/api.js";
import { drawCharacter, loadCharacter } from "./shared/spritepreview.js";
import { liveCanvas, loadImage } from "./shared/ui.js";

const STILL = matchMedia("(prefers-reduced-motion: reduce)").matches;
const orNull = (promise) => promise.catch(() => null);

/** Draws `paint(ctx, width, height, seconds)` over and over while it can be seen. */
function animate(canvas, paint, fps = 30) {
  let time = 0;
  const live = liveCanvas(canvas, (ctx, w, hh) => paint(ctx, w, hh, time));
  if (STILL) return;
  let seen = true;
  new IntersectionObserver(([e]) => (seen = e.isIntersecting)).observe(canvas);
  setInterval(() => {
    if (!seen || document.hidden) return;
    time += 1 / fps;
    live.redraw();
  }, 1000 / fps);
}

/** Covers the ground with a texture, darker towards the back and the corners. */
function ground(ctx, w, h, texture, { from = 0, zoom = 2 } = {}) {
  if (texture) {
    ctx.imageSmoothingEnabled = false;
    const pattern = ctx.createPattern(texture, "repeat");
    pattern.setTransform(new DOMMatrix().translate(0, from).scale(zoom));
    ctx.fillStyle = pattern;
    ctx.fillRect(0, from, w, h - from);
  }
  const dusk = ctx.createLinearGradient(0, from, 0, h);
  dusk.addColorStop(0, "rgb(38 31 56 / 88%)");
  dusk.addColorStop(0.55, "rgb(38 31 56 / 30%)");
  dusk.addColorStop(1, "rgb(28 24 40 / 45%)");
  ctx.fillStyle = dusk;
  ctx.fillRect(0, from, w, h - from);
}

function shadow(ctx, x, y, r) {
  ctx.fillStyle = "rgb(10 8 16 / 38%)";
  ctx.beginPath();
  ctx.ellipse(x, y, r, r * 0.32, 0, 0, Math.PI * 2);
  ctx.fill();
}

const texture = (catalog, id) => {
  const entry = catalog.textures.find((t) => t.id === id);
  return entry ? orNull(loadImage(fileUrl(entry.path))) : null;
};

/** A hamlet out of the kit. */
export async function mapScene(canvas, catalog) {
  // From back to front: piece, middle and foot as parts of the width and height, height in pixels.
  const wanted = [
    ["pine_l", 0.07, 0.72, 150], ["tree_gold_l", 0.9, 0.74, 150], ["pine_m", 0.2, 0.62, 104], ["tree_green_l", 0.72, 0.66, 132],
    ["cottage_red", 0.4, 0.9, 158], ["well", 0.69, 0.92, 74], ["lamp_post", 0.585, 0.95, 84], ["bush_rose", 0.13, 0.95, 46], ["barrels", 0.86, 0.98, 50],
  ];
  const [grass, ...pieces] = await Promise.all([texture(catalog, "grass"), ...wanted.map(([id]) => {
    const url = catalog.kit.find((k) => k.id === id)?.thumb;
    return url ? orNull(loadImage(url)) : null;
  })]);
  animate(canvas, (ctx, w, h, time) => {
    ground(ctx, w, h, grass);
    wanted.forEach(([id, x, y, size], i) => {
      if (!pieces[i]) return;
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = "high";
      ctx.save();
      ctx.translate(x * w, y * h);
      // The wind, a little different for each tree.
      if (/tree|pine|bush/.test(id)) ctx.transform(1, 0, Math.sin(time * 1.1 + x * 9) * 0.012, 1, 0, 0);
      ctx.drawImage(pieces[i], -size / 2, -size, size, size);
      ctx.restore();
    });
  }, 20);
}

/** Two of the cast, one of them saying the first line of their conversation. */
export async function storyScene(canvas, catalog) {
  const cast = catalog.cast.filter((c) => !c.error && c.sprite && catalog.sprites.some((s) => s.ref === c.sprite && !s.error));
  const loaded = await Promise.all(cast.slice(0, 2).map((c) => orNull(loadCharacter({ body: c.sprite, head: c.head, hair: c.hair }))));
  const people = loaded.map((character, i) => ({ character, ...cast[i] })).filter((p) => p.character);
  const lines = people.map((p) => ({ name: p.name, title: p.title, text: catalog.dialogues.find((d) => d.id === p.dialogue)?.preview })).filter((l) => l.text);
  if (!lines.length) lines.push({ name: "Someone", title: null, text: "What will they say?" });
  const cobble = await texture(catalog, "cobble");
  const LETTERS = 26;
  const REST = 2.6;
  const lengths = lines.map((l) => l.text.length / LETTERS + REST);
  const all = lengths.reduce((a, b) => a + b, 0);
  animate(canvas, (ctx, w, h, time) => {
    ground(ctx, w, h, cobble);
    let now = STILL ? REST * 9 : time % all;
    let who = 0;
    while (!STILL && now > lengths[who]) now -= lengths[who++];
    people.forEach((p, i) => {
      const x = w * (i ? 0.64 : 0.36);
      shadow(ctx, x, h - 75, 22);
      drawCharacter(ctx, p.character, { view: i ? "SW" : "SE", x, y: h - 74, scale: 1.25 });
    });

    const line = lines[who];
    const [left, top, width, height] = [14, h - 64, w - 28, 52];
    ctx.fillStyle = "rgb(20 17 26 / 90%)";
    ctx.strokeStyle = "rgb(229 172 78 / 60%)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(left + 0.5, top + 0.5, width, height, 6);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = "#f7c873";
    ctx.font = "600 12.5px 'Segoe UI', sans-serif";
    ctx.fillText(line.name, left + 12, top + 19);
    if (line.title) {
      const after = left + 12 + ctx.measureText(line.name).width + 8;
      ctx.fillStyle = "#91889a";
      ctx.font = "12px 'Segoe UI', sans-serif";
      ctx.fillText(line.title, after, top + 19);
    }
    ctx.fillStyle = "#f0e9db";
    ctx.font = "13px 'Segoe UI', sans-serif";
    // The end is cut off where the box ends.
    let shown = line.text;
    while (ctx.measureText(shown).width > width - 24) shown = `${shown.slice(0, -2).trimEnd()}\u2026`;
    ctx.fillText(shown.slice(0, Math.ceil(now * LETTERS)), left + 12, top + 39);
  });
}

/** One body after another in its own clothes, walking and turning. */
export async function characterScene(canvas, catalog) {
  const heads = catalog.heads.find((s) => !s.error)?.ref ?? null;
  const worn = catalog.looks.filter((l) => l.body).map((l) => ({ body: l.body, head: l.head }));
  const others = catalog.sprites.filter((s) => s.kind === "body" && !s.error && s.headless && s.animations.includes("walk") && /female/.test(s.id)).map((s) => ({ body: s.ref, head: heads }));
  const different = [...new Map([...worn, ...others].map((w) => [w.body, w])).values()].slice(0, 4);
  const loaded = (await Promise.all(different.map((who, i) => orNull(loadCharacter({ ...who, hair: [6, 2, 8, 11][i] }))))).filter(Boolean);
  const planks = await texture(catalog, "planks");
  const TURN = ["S", "SW", "W", "NW", "N", "NE", "E", "SE"];
  animate(canvas, (ctx, w, h, time) => {
    ground(ctx, w, h, planks);
    loaded.forEach((character, i) => {
      const x = (w * (i + 1)) / (loaded.length + 1);
      const animation = character.body.resolve("walk");
      shadow(ctx, x, h - 37, 26);
      drawCharacter(ctx, character, {
        animation: "walk",
        frame: Math.floor(time * (animation?.fps ?? 8)),
        view: TURN[Math.floor(time / 1.4 + 0.5) % 8],
        x,
        y: h - 36,
        scale: 1.5,
      });
    });
  });
}
