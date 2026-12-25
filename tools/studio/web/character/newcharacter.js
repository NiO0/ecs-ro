/** Beginning a character: choosing where it comes from, and making its project. */

import { attempt } from "../shared/api.js";
import { dialog, fields, fileId, fill, h, pick } from "../shared/ui.js";
import { PARTS, PRESETS, defaultCharacter, flatten, renderFrame } from "../../lib/rig/index.js";
import { blank, fromGrid, fromRig, fromSheet } from "../../lib/character/create.js";
import { GAME_ANIMATIONS, VIEW_LISTS, keyOf, newLayer } from "../../lib/character/model.js";
import { canvasOf } from "./app.js";
import { CharacterDoc } from "./doc.js";
import { createCharacter, idOf } from "./files.js";
import { guideFor, guideItems } from "./guides.js";
import { cuts, readPicture } from "./pictures.js";
import { drawFrames } from "./rig.js";
import { chooseFile, readSheet } from "./sheetfiles.js";

/** The name of a new character with what its folder will be called. */
function nameFields(catalog, suggestion = "") {
  const taken = new Set(catalog.characters.map((c) => idOf(c.path)));
  const free = (base) => {
    for (let n = 1; ; n++) if (!taken.has(n === 1 ? base : `${base}_${n}`)) return n === 1 ? base : `${base}_${n}`;
  };
  const now = { name: suggestion };
  const where = h("div.field-help");
  const id = () => fileId(now.name);
  const show = () => (where.textContent = id() ? (taken.has(id()) ? `There is already an art/characters/${id()}.` : `Kept in art/characters/${id()}/`) : "Its files are called after it.");
  now.name = suggestion && fileId(suggestion) !== free(fileId(suggestion)) ? `${suggestion} ${free(fileId(suggestion)).split("_").at(-1)}` : suggestion;
  const input = fields.text({ label: "Name", placeholder: "What are they called?", value: now.name, onchange: (v) => ((now.name = v), input.error(null), show()) });
  input.el.append(where);
  show();
  return {
    el: input,
    check: () => {
      if (id() && !taken.has(id())) return true;
      input.error(id() ? "Choose another name." : "Give them a name first.");
      input.el.querySelector("input").focus();
      return false;
    },
    get name() {
      return now.name;
    },
    get id() {
      return id();
    },
  };
}

/**
 * @param {object} catalog @param {{sheet?: string, file?: File}} [o] "sheet", "grid" or "blank", or the path of a sheet; nothing: the posable body.
 *   `file`: the picture for "grid", if there is one already
 * @returns {Promise<string | null>} the path of the new project
 */
export async function newCharacter(catalog, { sheet, file } = {}) {
  if (sheet === "blank") return newBlank(catalog);
  if (sheet === "grid") return newFromGrid(catalog, file);
  if (sheet) return newFromSheet(catalog, sheet === "sheet" ? null : sheet);
  return newFromRig(catalog);
}

async function newFromRig(catalog) {
  const now = { preset: "woman", hair: "hair_bob", palette: { skin: "#f0b48c", hair: "#8a5a3c", eyes: "#4a78c8" } };
  const names = nameFields(catalog);
  const standing = defaultCharacter("woman").animations.idle.frames[0];
  const stage = h("canvas.pixelated.new-stage");
  const cards = h("div.preset-cards", { role: "radiogroup", "aria-label": "Build" });
  const parts = () => (now.hair ? [{ type: now.hair, id: now.hair }] : []);
  const picture = (preset, view, canvas) => {
    const frame = renderFrame({ body: preset, view, pose: standing, palette: now.palette, parts: parts() });
    return canvasOf({ w: frame.width, h: frame.height, px: new Uint32Array(flatten(frame).buffer) }, canvas);
  };
  const show = () => {
    const views = ["S", "SW", "W", "NW", "N"];
    [stage.width, stage.height] = [views.length * 62, 112];
    const ctx = stage.getContext("2d");
    views.forEach((v, i) => ctx.drawImage(picture(now.preset, v), 33, 10, 62, 112, i * 62, 0, 62, 112));
    for (const c of cards.children) {
      c.setAttribute("aria-checked", String(c.dataset.preset === now.preset));
      picture(c.dataset.preset, "SW", c.querySelector("canvas"));
    }
  };
  fill(cards, Object.entries(PRESETS).map(([id, p]) => h("button.preset-card", { type: "button", role: "radio", dataset: { preset: id }, onclick: () => ((now.preset = id), show()) }, h("canvas.pixelated"), h("span", null, p.name))));
  show();
  const set = (key) => (v) => ((now.palette[key] = v), show());
  const answer = await dialog({
    title: "New character",
    width: 720,
    content: h("div", null, names.el, cards, h("div.checker.new-stage-box", null, stage),
      fields.select({ label: "Hairstyle", none: "None", options: Object.entries(PARTS).filter(([, p]) => p.slot === "hair").map(([value, p]) => ({ value, label: p.name })), value: now.hair, onchange: (v) => ((now.hair = v), show()) }),
      h("div.three", null, fields.colour({ label: "Skin", value: now.palette.skin, onchange: set("skin") }), fields.colour({ label: "Hair", value: now.palette.hair, onchange: set("hair") }), fields.colour({ label: "Eyes", value: now.palette.eyes, onchange: set("eyes") })),
      h("p.hint", null, "Proportions, face and everything else can be changed at any time.")),
    buttons: [{ label: "Cancel" }, { label: "Make the character", value: true, kind: "primary", check: names.check }],
  });
  if (!answer) return null;
  return making("Drawing every frame...", async (progress) => {
    const doc = new CharacterDoc(fromRig({ name: names.name, preset: now.preset, hair: now.hair, palette: now.palette }).model);
    await drawFrames(doc, { onprogress: progress });
    return `${await createCharacter(names.id, doc)}`;
  });
}

async function newFromSheet(catalog, given) {
  const sheet = given ?? (await pick({ title: "Which sheet?", items: catalog.sprites.filter((s) => s.kind === "body" && !s.error) }));
  if (!sheet) return null;
  const ref = sheet.replace(/^assets\//, "");
  const entry = catalog.sprites.find((s) => s.ref === ref || s.path === sheet);
  const names = nameFields(catalog, entry?.name ? `My ${entry.name}` : "");
  const answer = await dialog({
    title: "New character from a sheet",
    message: [`Every frame of ${entry?.name ?? ref} is copied into a project of its own, with the places of heads and weapons. The sheet itself always stays as it is.`],
    content: h("div", null, names.el),
    buttons: [{ label: "Cancel" }, { label: "Make the character", value: true, kind: "primary", check: names.check }],
  });
  if (!answer) return null;
  return making("Taking the sheet apart...", async () => {
    const { models, image } = await readSheet(ref);
    const { model, cels } = fromSheet(models, image, { name: names.name });
    model.madeFrom = ref;
    return createCharacter(names.id, new CharacterDoc(model, { cels }));
  });
}

const BEGINNINGS = [
  { value: "stand", label: "Standing", animations: ["idle"] },
  { value: "walk", label: "Standing and walking", animations: ["idle", "walk"] },
  { value: "all", label: "Everything the game asks for", animations: Object.keys(GAME_ANIMATIONS) },
];

async function newBlank(catalog) {
  const names = nameFields(catalog);
  const now = { size: [128, 128], views: null, begin: "walk", guide: null, headless: false };
  const answer = await dialog({
    title: "New blank character",
    width: 520,
    content: h("div", null, names.el,
      fields.select({ label: "Begin with", options: BEGINNINGS, value: now.begin, help: "Empty frames, as many as the game's people usually have. Add, copy and delete them as you like.", onchange: (v) => (now.begin = v) }),
      fields.select({ label: "Drawn from", none: "As the game's people: five sides, fights from two", options: [{ value: "Five", label: "Always five sides (the others are mirrored)" }, { value: "Eight", label: "All eight sides" }, { value: "Two", label: "Two: from the front and from the back" }, { value: "One", label: "One" }], value: now.views, onchange: (v) => (now.views = v) }),
      fields.choice({ label: "Head", value: false, options: [{ value: false, label: "I draw it", title: "The character in one piece" }, { value: true, label: "The game's heads", title: "A body without head and hair: the game puts the player's own on it" }], onchange: (v) => (now.headless = v) }),
      fields.pick({ label: "Draw over", items: guideItems(catalog), value: now.guide, none: "Nothing", help: "Shows faintly under your drawing, to get the size and the movement right. It never gets into the game.", onchange: (v) => (now.guide = v) }),
      fields.numbers({ label: "Canvas", names: ["w", "h"], min: 16, max: 256, step: 1, value: now.size, onchange: (v) => (now.size = v), help: "The game's people are about 90 pixels tall. The rest is room for hats, wings and swords." })),
    buttons: [{ label: "Cancel" }, { label: "Make the character", value: true, kind: "primary", check: names.check }],
  });
  if (!answer) return null;
  const { model, cels } = blank({ name: names.name, width: now.size[0], height: now.size[1], views: now.views, headless: now.headless, animations: BEGINNINGS.find((b) => b.value === now.begin).animations });
  if (!now.guide) return createCharacter(names.id, new CharacterDoc(model, { cels }));
  return making("Laying the guide under it...", async (progress) => {
    const guide = await guideFor(model, now.guide, null, progress);
    model.layers.unshift(newLayer({ id: "guide", name: "To draw over", kind: "ref", z: -1000, opacity: 0.4, locked: true, guide: now.guide }));
    cels.set("guide", guide.cels);
    // Whoever draws over the body has its neck and hands in the same places.
    for (const a of model.animations) for (const f of a.frames) for (const v of VIEW_LISTS[a.views]) if (guide.anchors.has(keyOf(f.id, v))) f.anchors[v] = guide.anchors.get(keyOf(f.id, v));
    return createCharacter(names.id, new CharacterDoc(model, { cels }));
  });
}

async function newFromGrid(catalog, given) {
  const file = given ?? (await chooseFile("image/png,.png"));
  if (!file) return null;
  const image = await readPicture(file);
  const cut = cuts(image);
  const names = nameFields(catalog, file.name.replace(/\.\w+$/, "").replace(/_/g, " "));
  const answer = await dialog({
    title: "New character from a picture",
    width: 860,
    content: h("div.grid-dialog", null, cut.picture, h("div.grow", null, names.el, cut.fields)),
    buttons: [{ label: "Cancel" }, { label: "Make the character", value: true, kind: "primary", check: names.check }],
  });
  if (!answer) return null;
  const { model, cels } = fromGrid(image, { name: names.name, ...cut.value });
  return createCharacter(names.id, new CharacterDoc(model, { cels }));
}

/** Shows that something takes a moment. @template T @param {(progress: (done: number, all: number) => void) => Promise<T>} run @returns {Promise<T | null>} */
export async function making(title, run) {
  const bar = h("progress", { max: 1 });
  let close;
  void dialog({ title, content: h("div.making", null, bar), buttons: [], width: 360, onopen: (c) => (close = c) });
  try {
    return (await attempt(() => run((done, all) => (bar.value = done / all)), "That didn't work")) ?? null;
  } finally {
    close();
  }
}

