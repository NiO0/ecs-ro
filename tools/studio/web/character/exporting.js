/** Bringing a character into the game: the export dialog, using what came out, and pictures for elsewhere (a sheet, a GIF, a portrait). */

import { api, attempt } from "../shared/api.js";
import { button, confirm, dialog, drag, fields, fileId, fill, h, icon, liveCanvas, problemList, toast } from "../shared/ui.js";
import { sheetOf, spritePreview } from "../shared/spritepreview.js";
import { encodePng } from "../../lib/png.js";
import { newLook, openLooks } from "../../lib/sprite.js";
import { openCast } from "../../lib/story.js";
import { flat } from "../../lib/character/composite.js";
import { EXPORT_ENDINGS, compileSheet, defaultExport, exportConflicts, exportName, exportOf } from "../../lib/character/export.js";
import { layoutOf, packLayer } from "../../lib/character/atlas.js";
import { GAME_ANIMATIONS, VIEW_LISTS, VIEW_NAMES, animationOf, costumeOf, keyOf, pictures } from "../../lib/character/model.js";
import { encodeApng, encodeGif, trimmed } from "../../lib/character/moving.js";
import { canvasOf } from "./app.js";
import { paintBackground } from "./canvas.js";
import { ownWeapon, weaponPicture } from "./gamesheets.js";
import { download } from "./sheetfiles.js";

const FOLDER = "assets/sprites";

/** The version the server will give some content: the start of its SHA-256. */
async function versionOf(content) {
  const bytes = typeof content === "string" ? new TextEncoder().encode(content) : content;
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return [...hash].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 32);
}

const titleOf = (app, costumeId) => (costumeId ? costumeOf(app.model, costumeId).name : "The body");
const sheetOptions = (app, costumeId, settings) => ({ name: settings.name, headless: settings.headless, weapon: settings.weapon, animations: settings.animations, pictureOf: weaponPicture, note: `Made by Studio's Character Creator from art/characters/${app.files.id} (${titleOf(app, costumeId)}).\nExport it again from there rather than changing it here.` });

/**
 * Asks how to export a costume, writes its files, and shows what can be done with them.
 * @param {import("./app.js").App} app @param {string | null} costumeId @param {{outdated: () => boolean, draw: () => Promise<void>}} o
 */
export async function exportDialog(app, costumeId, { outdated, draw }) {
  if (outdated()) {
    const answer = await dialog({ title: "Draw the frames first?", message: "The body or its clothes were changed, but the frames still show the old look.", buttons: [{ label: "Cancel" }, { label: "Export the old frames", value: "old" }, { label: "Draw them, then export", value: "draw", kind: "primary" }] });
    if (!answer) return;
    if (answer === "draw") await draw();
  }
  const { model } = app;
  const last = exportOf(model, costumeId);
  const settings = { ...defaultExport(exportName(app.fileName, costumeId), Boolean(model.headless)), head: app.set.head, hair: app.set.hair, ...last };
  const hasWeapon = ownWeapon(app, costumeId);
  const preview = spritePreview({ height: 250, animation: "walk", view: "SW" });
  const notes = h("div.stack");
  const nameField = fields.text({ label: "Name", value: settings.name, mono: true, tidy: fileId, check: (v) => !fileId(v) && "It needs a name.", onchange: (v) => ((settings.name = fileId(v)), show()) });
  const headFields = h("div");
  // One that's still empty stays at home: whoever plays it couldn't be seen.
  const begun = model.animations.filter((a) => pictures(model, [a.id]).some(({ key }) => app.flat(key, costumeId).cel)).map((a) => a.id);
  // What was left out by hand is remembered, and not what was put in: whatever is drawn later comes along by itself.
  const skipped = new Set(settings.skipped ?? []);
  const chosen = new Set(settings.animations && !settings.skipped ? settings.animations : (begun.length ? begun : model.animations.map((a) => a.id)).filter((id) => !skipped.has(id)));
  let made = null;

  const show = () => {
    settings.animations = chosen.size === model.animations.length ? null : model.animations.map((a) => a.id).filter((id) => chosen.has(id));
    settings.skipped = begun.filter((id) => !chosen.has(id));
    fill(headFields, settings.headless && [
      fields.pick({ label: "Heads", items: app.catalog.heads.filter((x) => !x.error), value: settings.head, onchange: (v) => ((settings.head = v), show()) }),
      fields.number({ label: "Hairstyle", min: 0, max: 30, value: settings.hair, onchange: (v) => ((settings.hair = v), show()) }),
    ]);
    made = chosen.size ? compileSheet(model, app.doc.celOf, costumeId, sheetOptions(app, costumeId, settings)) : null;
    const problems = [];
    if (!chosen.has("idle")) problems.push({ severity: "error", message: `The game needs "idle", for standing still.${animationOf(model, "idle") ? "" : " Add an animation with that name, or rename one."}` });
    if (made) {
      if (made.missing.length) problems.push({ severity: "warning", message: `${made.missing.length === 1 ? "A picture is" : `${made.missing.length} pictures are`} still empty, and the character can't be seen there: ${made.missing.slice(0, 4).join(", ")}${made.missing.length > 4 ? "..." : ""}.` });
      if (made.cut.length) problems.push({ severity: "warning", message: `${made.cut.length} pictures touch the edge of the canvas, so something may be cut off: ${made.cut.slice(0, 3).join(", ")}. A bigger canvas helps.` });
      const without = ["walk", "sit", "attack", "hurt", "dead"].filter((id) => !chosen.has(id));
      if (without.length) problems.push({ severity: "info", message: `Not in it: ${without.join(", ")}. The game shows it standing instead.` });
      preview.show({ body: sheetFrom(made), head: settings.headless ? settings.head : null, hair: settings.hair });
    }
    fill(notes, h("p.dim", null, made ? `${FOLDER}/${settings.name}.sprite.ron and the files beside it: ${made.image.width} x ${made.image.height} pixels.` : ""), problems.length > 0 && problemList(problems));
  };
  const content = h(
    "div.export-dialog",
    null,
    h("div.grow", null,
      nameField,
      fields.choice({ label: "Head", value: settings.headless, options: [{ value: false, label: "Its own", title: "The body in one piece, as you see it" }, { value: true, label: "The game's heads", title: "Without its head and hair; the game puts a head sheet and hairstyle on the neck" }], onchange: (v) => ((settings.headless = v), show()) }),
      headFields,
      hasWeapon && fields.checkbox({ label: "Weapon", text: "Draw its own weapon into the sheet", value: settings.weapon, onchange: (v) => ((settings.weapon = v), show()) }),
      h("div.field", null, h("div.field-label", null, "Animations"), h("div.field-control.wrap", null, model.animations.map((a) => fields.checkbox({ text: a.id, value: chosen.has(a.id), onchange: (on) => (on ? chosen.add(a.id) : chosen.delete(a.id), show()) }).el.querySelector(".check")))),
      notes,
    ),
    h("div.export-preview", null, preview),
  );
  show();
  const answer = await dialog({ title: `Export ${titleOf(app, costumeId)} to the game`, width: 820, content, buttons: [{ label: "Cancel" }, { label: "Export", value: true, kind: "primary", check: () => Boolean(made && settings.name && chosen.has("idle")) }] });
  preview.close();
  if (!answer) return;
  await attempt(async () => {
    const paths = await writeExport(app, costumeId, settings, made);
    if (paths) await useDialog(app, costumeId);
  }, "The export didn't work");
}

/** A compiled sheet for the preview. */
const sheetFrom = (made) => {
  const canvas = canvasOf({ w: made.image.width, h: made.image.height, px: new Uint32Array(made.image.data.buffer) });
  return sheetOf({ ...made, image: canvas });
};

/**
 * Writes the files of an export with the project, all or nothing.
 * @returns {Promise<string[] | null>} what was written; null if the person said no
 */
export async function writeExport(app, costumeId, settings, made = compileSheet(app.model, app.doc.celOf, costumeId, sheetOptions(app, costumeId, settings)), { ask = true } = {}) {
  const set = app.files.files;
  const files = Object.fromEntries(Object.entries(made.write()).map(([name, text]) => [`${FOLDER}/${name}`, text]));
  files[`${FOLDER}/${settings.name}.png`] = await encodePng(made.image);
  const ours = exportOf(app.model, costumeId)?.files ?? {};
  const onDisk = {};
  for (const ending of EXPORT_ENDINGS) {
    const path = `${FOLDER}/${settings.name}${ending}`;
    await set.readBytes(path);
    onDisk[path] = set.versions.get(path);
  }
  const { edited, foreign } = exportConflicts(onDisk, ours);
  if (ask && (edited.length || foreign.length)) {
    const yes = await confirm({
      title: foreign.length ? "Replace files that weren't made here?" : "Replace your changes?",
      message: [
        foreign.length ? "These files are already there, and this character didn't make them:" : "Someone changed these files after the last export:",
        { list: [...foreign, ...edited] },
        "If you go on they're replaced; the old ones go to the backups (.studio/backups). To keep them, export under another name.",
      ],
      yes: "Replace them",
      danger: true,
    });
    if (!yes) return null;
  }
  // A body that has its head again needs no file for heads.
  for (const [path, version] of Object.entries(onDisk)) if (version !== null && !(path in files)) files[path] = null;
  const versions = {};
  for (const [path, content] of Object.entries(files)) if (content !== null) versions[path] = await versionOf(content);
  app.doc.edit("export", (m) => {
    const holder = costumeId ? costumeOf(m, costumeId) : m;
    holder.export = { ...settings, files: versions };
  });
  const outcome = await app.files.save(app.doc, { more: files });
  // They aren't this page's to watch.
  for (const path of Object.keys(files)) set.forget(path);
  if (!outcome.saved) {
    app.doc.undo();
    return null;
  }
  toast(`Exported as ${settings.name}.`);
  return Object.keys(versions);
}

/** What to do with a sheet that was exported. */
export async function useDialog(app, costumeId) {
  const settings = exportOf(app.model, costumeId);
  const ref = `sprites/${settings.name}.sprite.ron`;
  const head = settings.headless ? settings.head : null;
  const { catalog } = app;
  let job = "";
  let person = catalog.cast[0]?.id ?? null;
  const row = (iconName, title, text, ...controls) => h("div.use-row", null, icon(iconName), h("div.grow", null, h("b", null, title), h("p.dim", null, text), h("div.row.wrap", null, controls)));
  const level = catalog.levels.find((l) => l.id === "test_field") ?? catalog.levels[0];
  await dialog({
    title: "It's in the game's folder now",
    width: 600,
    content: h(
      "div.use",
      null,
      row("play", "See it in the game", "Starts the game with everyone in this look. Nothing is changed for real.", button({ label: "Walk around", icon: "play", kind: "primary", onclick: () => tryOn(app, costumeId, level) })),
      row("shirt", "Wear it as a class", "The class's look in assets/looks.ron changes.",
        fields.select({ options: [{ value: "", label: "Everyone else (the default)" }, ...catalog.jobs.map((j) => ({ value: j.id, label: j.name ?? j.id }))], value: job, onchange: (v) => (job = v) }),
        button({ label: "Wear it", onclick: () => attempt(() => wearAs(ref, head, job, catalog), "Couldn't change the look") })),
      row("person", "Give it to someone in the story", catalog.cast.length ? "Their body in the cast changes." : "There's nobody in the cast yet. Make someone in the Story tool.",
        catalog.cast.length > 0 && fields.select({ options: catalog.cast.map((c) => ({ value: c.id, label: c.name })), value: person, onchange: (v) => (person = v) }),
        catalog.cast.length > 0 && button({ label: "Give it", onclick: () => attempt(() => giveTo(ref, head, settings.hair, catalog.cast.find((c) => c.id === person)), "Couldn't change the cast") })),
      row("copy", "Use it elsewhere", "In a level or a monster's file, write this path.", h("code.mono", null, ref), button({ label: "Copy", onclick: () => attempt(async () => { await navigator.clipboard.writeText(ref); toast("Copied."); }) })),
    ),
    buttons: [{ label: "Done", kind: "primary" }],
  });
}

/** Starts the game in a look, without changing any file of the project. */
export const tryOn = (app, costumeId, level) =>
  attempt(async () => {
    const settings = exportOf(app.model, costumeId);
    if (!settings) return toast("Export it first.", { kind: "info" });
    const state = await api.play({ level: level.ref, mode: "built", args: ["--hair", String(settings.hair ?? 0)], wear: { body: `sprites/${settings.name}.sprite.ron`, head: settings.headless ? settings.head : null } });
    toast(state.note || "The game is starting.", { kind: "info" });
  }, "The game didn't start");

/** Changes a file that belongs to someone else's tool: read, change, write, and say so if it changed in between. */
async function changeFile(path, change) {
  const file = await api.read(path);
  if (!file) throw new Error(`There is no ${path}.`);
  const text = change(file.text);
  await api.write(path, text, { hash: file.hash });
}
async function wearAs(ref, head, job, catalog) {
  await changeFile("assets/looks.ron", (text) => {
    const file = openLooks(text);
    if (!job) Object.assign(file.model.default, { body: ref, head });
    else {
      const old = file.model.classes.find((c) => c.id === job);
      if (old) Object.assign(old, { body: ref, head });
      else file.model.classes.push(newLook({ id: job, body: ref, head }));
    }
    return file.write(file.model);
  });
  toast(`${job ? `A ${catalog.jobs.find((j) => j.id === job)?.name ?? job} wears` : "Everyone without a look of their class wears"} it now.`);
}
async function giveTo(ref, head, hair, who) {
  await changeFile(who.path, (text) => {
    const file = openCast(text);
    Object.assign(file.model, { sprite: ref, head, ...(head ? { hair: hair ?? 0 } : {}) });
    return file.write(file.model);
  });
  toast(`${who.name} wears it now. Placed people in levels that name their own sprite keep that.`);
}

// ---- Pictures for elsewhere --------------------------------------------------------------------------------

/** The frame as pixels, with a weapon it has. */
const pixelsOf = (app, costumeId, key) => flat(app.model, app.doc.celOf, app.stack(costumeId), key);

/** All frames in even cells, as other programs like them. */
export async function saveSheet(app) {
  const layout = layoutOf(app.model);
  const image = packLayer(layout, (key) => app.flat(key).cel);
  download(`${exportName(app.fileName, app.at.costume)}_sheet.png`, await encodePng(image), "image/png");
  toast(`${layout.columns} columns and ${layout.rows} rows of ${layout.w} x ${layout.h}. Each animation has a row for each direction.`, { kind: "info", time: 8000 });
}

/** An animation as a picture that moves. */
export async function movingDialog(app) {
  const now = { animation: app.at.animation, view: app.at.view, scale: 3, format: "gif", ground: false };
  const canvas = h("canvas.pixelated.moving-preview");
  const movie = () => {
    const a = animationOf(app.model, now.animation);
    const [w, hh] = app.size;
    const views = now.view === "all" ? VIEW_LISTS[a.views] : [VIEW_LISTS[a.views].includes(now.view) ? now.view : VIEW_LISTS[a.views][0]];
    const gap = Math.round(w * 0.55);
    const width = w + gap * (views.length - 1);
    const frames = a.frames.map((f) => {
      const out = new Uint32Array(width * hh);
      views.forEach((v, i) => {
        const px = pixelsOf(app, app.at.costume, keyOf(f.id, v));
        for (let y = 0; y < hh; y++) for (let x = 0; x < w; x++) if (px[y * w + x]) out[y * width + i * gap + x] = px[y * w + x];
      });
      return out;
    });
    return { width, height: hh, frames, delays: frames.map((_, i) => 1000 / a.fps + (!a.looping && i === frames.length - 1 ? 700 : 0)) };
  };
  let timer = 0;
  const show = () => {
    clearTimeout(timer);
    const m = trimmed(movie());
    let i = 0;
    const next = () => {
      canvasOf({ w: m.width, h: m.height, px: m.frames[i] }, canvas);
      Object.assign(canvas.style, { width: `${m.width * 2}px` });
      timer = setTimeout(next, m.delays[i]);
      i = (i + 1) % m.frames.length;
    };
    next();
  };
  const set = (key) => (v) => ((now[key] = v), show());
  show();
  const answer = await dialog({
    title: "Save a moving picture",
    width: 560,
    content: h("div", null, h("div.checker.moving-box", null, canvas),
      fields.select({ label: "Animation", options: app.model.animations.map((a) => ({ value: a.id, label: GAME_ANIMATIONS[a.id] ?? a.id })), value: now.animation, onchange: set("animation") }),
      fields.select({ label: "Direction", options: [{ value: "all", label: "All, side by side" }, ...app.views.map((v) => ({ value: v, label: VIEW_NAMES[v] }))], value: now.view, onchange: set("view") }),
      fields.slider({ label: "Size", min: 1, max: 8, value: now.scale, unit: "x", onchange: (v) => (now.scale = v) }),
      fields.choice({ label: "Kind", options: [{ value: "gif", label: "GIF" }, { value: "png", label: "APNG", title: "All colours, exactly" }], value: now.format, onchange: (v) => (now.format = v) })),
    buttons: [{ label: "Cancel" }, { label: "Save", value: true, kind: "primary" }],
  });
  clearTimeout(timer);
  if (!answer) return;
  await attempt(async () => {
    const big = trimmed(movie(), { scale: now.scale });
    const bytes = now.format === "gif" ? encodeGif(big) : await encodeApng(big);
    download(`${exportName(app.fileName, app.at.costume)}_${now.animation}.${now.format}`, bytes, now.format === "gif" ? "image/gif" : "image/png");
  }, "Couldn't make the picture");
}

/** A square of a frame, for the dialogue box. */
export async function portraitDialog(app) {
  const [w, hh] = app.size;
  const { key } = app;
  const px = pixelsOf(app, app.at.costume, key);
  const picture = canvasOf({ w, h: hh, px });
  const neck = app.frame.anchors?.[app.at.view]?.neck ?? { x: w / 2, y: hh / 3 };
  const now = { size: 56, x: 0, y: 0, ground: "", name: exportName(app.fileName, app.at.costume) };
  // The box shows it 112 pixels big: these sizes fit in whole steps.
  const centre = () => ([now.x, now.y] = [Math.round(neck.x - now.size / 2), Math.round(neck.y - now.size * 0.62)]);
  centre();
  const scale = 3;
  const canvas = h("canvas", { style: { width: `${w * scale}px`, height: `${hh * scale}px`, cursor: "move", touchAction: "none" } });
  const result = h("canvas.pixelated", { width: 112, height: 112, style: { width: "112px", height: "112px" } });
  const cut = () => {
    const out = new Uint32Array(112 * 112);
    const z = 112 / now.size;
    const back = now.ground ? Number(`0xff${now.ground.slice(5, 7)}${now.ground.slice(3, 5)}${now.ground.slice(1, 3)}`) : 0;
    for (let y = 0; y < 112; y++) {
      for (let x = 0; x < 112; x++) {
        const [sx, sy] = [now.x + Math.floor(x / z), now.y + Math.floor(y / z)];
        out[y * 112 + x] = (sx >= 0 && sy >= 0 && sx < w && sy < hh && px[sy * w + sx]) || back;
      }
    }
    return out;
  };
  const live = liveCanvas(canvas, (ctx, cw, ch, ratio) => {
    const z = scale * ratio;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    paintBackground(ctx, "checker", 0, 0, cw * ratio, ch * ratio, z);
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(picture, 0, 0, w * z, hh * z);
    ctx.fillStyle = "rgb(15 13 19 / 55%)";
    ctx.beginPath();
    ctx.rect(0, 0, w * z, hh * z);
    ctx.rect(now.x * z, now.y * z, now.size * z, now.size * z);
    ctx.fill("evenodd");
    ctx.strokeStyle = "#ffd88a";
    ctx.lineWidth = 2;
    ctx.strokeRect(now.x * z, now.y * z, now.size * z, now.size * z);
    canvasOf({ w: 112, h: 112, px: cut() }, result);
  });
  drag(canvas, { start: () => [now.x, now.y], move: (e, { dx, dy, data }) => (([now.x, now.y] = [Math.round(data[0] + dx / scale), Math.round(data[1] + dy / scale)]), live.redraw()) });
  const answer = await dialog({
    title: "Make a portrait",
    width: 760,
    message: "The dialogue box shows it beside what someone says. Drag the square over the face.",
    content: h("div.portrait-dialog", null, canvas, h("div.grow", null, h("div.checker.portrait-result", null, result),
      fields.choice({ label: "Size", options: [28, 56, 112].map((s) => ({ value: s, label: `${112 / s} times`, title: `${s} pixels of the drawing` })), value: now.size, onchange: (v) => ((now.size = v), centre(), live.redraw()) }),
      fields.select({ label: "Behind it", options: [{ value: "", label: "Nothing" }, { value: "#3a4a5c", label: "Dusk blue" }, { value: "#5a4636", label: "Warm brown" }, { value: "#3f5440", label: "Forest green" }], value: "", onchange: (v) => ((now.ground = v), live.redraw()) }),
      fields.text({ label: "Name", value: now.name, mono: true, tidy: fileId, onchange: (v) => (now.name = fileId(v)) }))),
    buttons: [{ label: "Cancel" }, { label: "Save the portrait", value: true, kind: "primary", check: () => Boolean(now.name) }],
  });
  if (!answer) return;
  await attempt(async () => {
    const path = `assets/ui/portraits/${now.name}.png`;
    const old = await api.readBytes(path);
    if (old && !(await confirm({ title: "Replace the portrait?", message: [`There is already a ${path}.`], yes: "Replace it", danger: true }))) return;
    await api.write(path, await encodePng({ width: 112, height: 112, data: new Uint8ClampedArray(cut().buffer) }), old ? { hash: old.hash } : { isNew: true });
    toast(`Saved as ui/portraits/${now.name}.png. Choose it for someone in the Story tool.`);
  }, "Couldn't save the portrait");
}

