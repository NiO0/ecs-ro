/** The editor for one character: puts its parts together, saves, and notices what other programs do to its files. */

import { api, attempt, guardUnsaved, mayLeave } from "../shared/api.js";
import { ask, banner, button, confirm, dialog, fields, fileId, fill, h, menu, shortcuts, statusbar, takesText, toast, toolGroup, toolbar, topbar, split } from "../shared/ui.js";
import * as edit from "../../lib/character/edit.js";
import { VIEW_NAMES, allLayers } from "../../lib/character/model.js";
import { layerPath } from "../../lib/character/atlas.js";
import { anchoring } from "./anchorsmode.js";
import { App } from "./app.js";
import { bodyPanel, dressPanel } from "./bodypanel.js";
import { CanvasView } from "./canvas.js";
import { CharacterFiles, createCharacter, recovery, restore } from "./files.js";
import { CharacterDoc } from "./doc.js";
import { exportDialog, movingDialog, portraitDialog, saveSheet } from "./exporting.js";
import { loadWeapons } from "./gamesheets.js";
import { layersPanel } from "./layerspanel.js";
import { optionBar } from "./optionbar.js";
import { palettePanel } from "./palettepanel.js";
import { player } from "./player.js";
import { bringPicture, dropPictures } from "./pictures.js";
import { posing } from "./posemode.js";
import { drawFrames, handPaint, isOutOfDate, outOfDate } from "./rig.js";
import { chooseFile } from "./sheetfiles.js";
import { lineup, turnaround } from "./stage.js";
import { timeline } from "./timeline.js";
import { TOOLS, drawing } from "./tools.js";
import { wardrobe } from "./wardrobe.js";

const MODES = [
  { value: "body", label: "Body", icon: "person", title: "Body: proportions, colours, face and hair", keys: "Alt+1" },
  { value: "dress", label: "Dress", icon: "shirt", title: "Dress: put clothes and armour on a costume", keys: "Alt+2" },
  { value: "draw", label: "Draw", icon: "pencil", title: "Draw on the frames", keys: "Alt+3" },
  { value: "pose", label: "Pose", icon: "pose", title: "Pose: bend the body on a frame", keys: "Alt+4" },
  { value: "anchors", label: "Anchors", icon: "anchor", title: "Anchors: where the game's head and weapon go", keys: "Alt+5" },
];

/** A character drawn by hand has no body to set, dress or bend. */
const DRAWN_MODES = [
  MODES[2],
  { value: "body", label: "All sides", icon: "rotate", title: "All sides: the character from every direction, and what the game still needs", keys: "Alt+1" },
  MODES[4],
];

/** @param {string} path of a `character.json` @param {{mode?: string}} [o] */
export async function openEditor(path, { mode } = {}) {
  const [catalog, studio] = [await api.catalog(), await api.studio()];
  const files = new CharacterFiles(path, (changes) => heard(changes));
  const { doc, notes } = await files.open();
  const known = doc.model.rig ? MODES : DRAWN_MODES;
  const app = new App({ doc, files, catalog, mode: known.some((m) => m.value === mode) ? mode : undefined });
  if (app.at.mode !== "lineup" && !known.some((m) => m.value === app.at.mode)) app.at.mode = "draw";
  globalThis.studioCharacter = app; // for the browser tests, and for a look from the console
  const recoveryKey = `${studio.project ?? ""}|${path}`;
  // Asked for before anything can be drawn, which would be kept in its place.
  const lastTime = recovery.find(recoveryKey).catch(() => null);

  // ---- Saving ----------------------------------------------------------------------------------------

  const save = async () => {
    let saved = false;
    await attempt(async () => {
      const outcome = await files.save(doc);
      saved = outcome.saved;
      if (outcome.reload) return openAgain();
      if (!saved) return;
      await recovery.forget(recoveryKey).catch(() => {});
      hideBanner("outside");
      toast("Saved.", { time: 1500 });
    }, "Couldn't save");
    return saved;
  };
  let leaving = false;
  const openAgain = () => {
    leaving = true;
    void recovery.forget(recoveryKey).catch(() => {}).then(() => location.reload());
  };
  guardUnsaved(() => !leaving && doc.dirty, save);
  // A copy in the browser, in case it stops before anything was saved.
  let keeping = 0;
  doc.onchange(() => {
    clearTimeout(keeping);
    if (doc.dirty) keeping = setTimeout(() => recovery.keep(recoveryKey, doc, files.files.versions.get(path)).catch((e) => console.info(`No recovery copy: ${e.message}`)), 1500);
    else keeping = setTimeout(() => recovery.forget(recoveryKey).catch(() => {}), 300);
  });

  // ---- Banners ----------------------------------------------------------------------------------------

  const banners = h("div.banners");
  const showBanner = (id, el) => {
    hideBanner(id);
    el.dataset.id = id;
    banners.append(el);
  };
  const hideBanner = (id) => banners.querySelector(`[data-id="${id}"]`)?.remove();

  let drawingNow = null;
  /** Draws what's out of date. @returns {Promise<void>} */
  const draw = () =>
    (drawingNow ??= attempt(async () => {
      const bar = h("progress", { max: 1, value: 0 });
      showBanner("draw", banner("Drawing the frames...", { kind: "info", icon: "refresh", actions: bar }));
      await drawFrames(doc, { onprogress: (done, all) => (bar.value = done / all) });
    }, "Couldn't draw the frames").finally(() => {
      drawingNow = null;
      hideBanner("draw");
      staleShown = "";
      showStale();
    }));
  let staleShown = "";
  const showStale = () => {
    if (drawingNow) return;
    const old = isOutOfDate(app.model);
    const { body, costumes } = outOfDate(app.model);
    const sign = old ? JSON.stringify([body, costumes]) : "";
    if (sign === staleShown) return;
    staleShown = sign;
    if (!old) return hideBanner("draw");
    const painted = handPaint(doc, { body, costumes });
    const kept = painted.pixels ? ` The ${painted.pixels} pixels you painted on ${painted.frames} frame${painted.frames > 1 ? "s" : ""} stay on top, where they are.` : "";
    showBanner("draw", banner(`${body ? "The body has changed" : "This costume has changed"}, but the frames still show the old look.${kept}`, { kind: "info", icon: "brush", actions: button({ label: "Draw the frames", kind: "primary", keys: "Ctrl+Enter", title: "Draws them anew with the rig. Your own layers and what you painted aren't touched.", onclick: () => draw() }) }));
  };

  /** Something else changed files of this character. */
  function heard(changes) {
    const layers = new Map(allLayers(app.model).map((l) => [layerPath(files.folder, l.id), l]));
    const pictures = changes.filter((c) => c.hash && layers.has(c.path));
    const project = changes.some((c) => c.path === path);
    if (project) {
      showBanner("outside", banner("This character was changed on the disk by something else.", { actions: [button({ label: "Open it again", title: doc.dirty ? "Your unsaved changes are lost" : undefined, onclick: async () => { if (!doc.dirty || (await confirm({ title: "Open it again?", message: "What you haven't saved is lost.", yes: "Open it again", danger: true }))) openAgain(); } }), button({ icon: "close", kind: "quiet", title: "Not now", onclick: () => hideBanner("outside") })] }));
    } else if (pictures.length) {
      const names = pictures.map((c) => layers.get(c.path).name);
      showBanner("outside", banner(`Another program changed ${names.length === 1 ? `the layer "${names[0]}"` : `${names.length} layers: ${names.join(", ")}`}.`, {
        kind: "info",
        icon: "image",
        actions: [
          button({ label: "Take it in", kind: "primary", title: "Shows what the other program saved. You can undo it.", onclick: () => attempt(async () => {
            const said = await files.takeIn(doc, pictures.map((c) => c.path));
            hideBanner("outside");
            for (const note of said) toast(note, { kind: "info", time: 9000 });
          }, "Couldn't take in the picture") }),
          button({ icon: "close", kind: "quiet", title: "Not now", onclick: () => hideBanner("outside") }),
        ],
      }));
    }
  }

  // ---- The parts ----------------------------------------------------------------------------------------

  const tools = drawing(app);
  const pose = posing(app);
  const anchors = anchoring(app);
  const handlers = { draw: tools, pose, anchors };
  const view = new CanvasView(app, () => handlers[app.at.mode] ?? tools);
  const bar = optionBar(app, { actions: tools.actions, view });
  const strip = toolbar(
    TOOLS.reduce((rows, t) => (t === "|" ? [...rows, []] : (rows.at(-1).push(t), rows)), [[]]).flatMap((options, i) => {
      const group = toolGroup({ label: "Tools", group: "Tools", value: app.set.tool, options, onchange: (tool) => app.use({ tool }) });
      groups.push(group);
      return i ? ["|", group] : [group];
    }),
    { upright: true, label: "Tools" },
  );
  const line = timeline(app);
  const outfits = wardrobe(app, { draw, onexport: (id) => exportDialog(app, id, exporting) });
  const exporting = { outdated: () => isOutOfDate(app.model), draw };
  const showsAll = () => ["body", "dress"].includes(app.at.mode);
  const round = turnaround(app, showsAll);
  const everyone = lineup(app, () => app.at.mode === "lineup");
  const playing = player(app);
  const colours = palettePanel(app);
  const layers = layersPanel(app);
  const bodies = bodyPanel(app, draw);
  const clothes = dressPanel(app, outfits);

  const stageBar = h("div.toolbar.stage-bar", null);
  const paper = h("div.paper-area", null, strip, view.el);
  const centre = h("div.centre", null, banners, bar.el, stageBar, paper, round.el, everyone.el, line.el);
  const right = h("div.panel.right-dock", null, playing.el, colours.el, layers.el, bodies.el, clothes.el, pose.panel, anchors.panel);
  const status = statusbar(["where", "layer", "note", "-", "place", "colours", "canvas"]);
  const panes = split({ key: "character.panes", panes: [{ id: "left", content: outfits.el, size: 206, min: 150, max: 340 }, { content: centre, min: 420 }, { id: "right", content: right, size: 292, min: 240, max: 460 }] });

  const modes = toolGroup({ label: "What to do", group: "Modes", value: app.at.mode, options: known, onchange: (m) => app.go({ mode: m }) });
  const more = button({ icon: "menu", kind: "quiet", title: "More", onclick: () => menu(more, [
    { label: "Rename the character...", icon: "edit", run: () => void rename() },
    { label: "Canvas size...", icon: "scale", run: () => void canvasSize() },
    { label: "Bring in a picture...", icon: "upload", run: async () => { const file = await chooseFile("image/png,.png"); if (file) await bringPicture(app, file); } },
    app.model.rig && { label: "Draw all frames anew", icon: "refresh", run: () => attempt(() => drawFrames(doc, { everything: true }).then(() => toast("Drawn. What you painted is still there."))) },
    { label: "Save as a new character...", icon: "copy", run: () => void saveCopy() },
    "-",
    { label: "Save all frames as a PNG", icon: "download", run: () => attempt(() => saveSheet(app)) },
    { label: "Save a moving picture...", icon: "download", run: () => void movingDialog(app) },
    { label: "Make a portrait...", icon: "person", run: () => void portraitDialog(app) },
  ]) });
  const top = topbar({
    tool: "Character Creator",
    history: doc,
    onsave: save,
    onfile: () => menu(top.el.querySelector(".topbar-file"), [
      { label: "All characters", icon: "folder", run: () => void leave("/character/") },
      ...catalog.characters.filter((c) => c.path !== path).slice(0, 8).map((c) => ({ label: c.name, icon: "person", run: () => void leave(`/character/?file=${encodeURIComponent(c.path)}`) })),
      "-",
      { label: `Rename ${app.model.name}...`, icon: "edit", run: () => void rename() },
      { label: "Save as a new character...", icon: "copy", run: () => void saveCopy() },
    ]),
    middle: modes,
    right: [button({ label: "Export", icon: "export", title: "Bring what's chosen on the left into the game", keys: "Ctrl+E", onclick: () => exportDialog(app, app.at.costume, exporting) }), more],
  });
  document.body.replaceChildren(top.el, h("main.workspace", null, panes), status.el);
  // Messages come in the corner of the canvas: at the window's they would lie over the layers and their buttons.
  new ResizeObserver(() => {
    const [middle, frames] = [centre, line.el].map((el) => el.getBoundingClientRect());
    document.body.style.setProperty("--toast-right", `${Math.round(innerWidth - middle.right + 12)}px`);
    document.body.style.setProperty("--toast-bottom", `${Math.round(innerHeight - frames.top + 12)}px`);
  }).observe(paper.parentElement);
  // Dialogs and messages that opened while it was loading belong on the page too.
  if (notes.length) for (const note of notes) toast(note, { kind: "warning", time: 0 });

  async function leave(address) {
    if (!(await mayLeave(() => doc.dirty, save))) return;
    leaving = true;
    location.href = address;
  }
  async function rename() {
    const name = await ask({ title: "Rename the character", value: app.model.name, yes: "Rename", help: `Its folder stays ${files.folder}/, and what was exported keeps its name.` });
    if (name) doc.edit("rename the character", (m) => void (m.name = name));
  }
  async function canvasSize() {
    const { width, height, ground } = app.model.canvas;
    const now = { size: [width, height], ground: [...ground] };
    const answer = await dialog({
      title: "Canvas size",
      message: "Every frame has a canvas of this size. The pictures move with the ground point; what lies outside is cut off.",
      content: h("div", null,
        fields.numbers({ label: "Size", names: ["w", "h"], min: 16, max: 256, step: 1, value: now.size, onchange: (v) => (now.size = v) }),
        fields.numbers({ label: "Ground", names: ["x", "y"], min: 0, max: 256, step: 1, value: now.ground, help: "The point between the feet", onchange: (v) => (now.ground = v) })),
      buttons: [{ label: "Cancel" }, { label: "Change it", value: true, kind: "primary" }],
    });
    if (!answer) return;
    doc.change("change the canvas", (tx) => {
      edit.resizeCanvas(tx, now.size[0], now.size[1], now.ground);
    });
  }
  async function saveCopy() {
    const taken = new Set(catalog.characters.map((c) => c.path.split("/").at(-2)));
    const id = await ask({ title: "Save as a new character", label: "File name", value: `${files.id}_2`, tidy: fileId, yes: "Save", check: (t) => taken.has(t) && "There is one with this name." });
    if (!id) return;
    await attempt(async () => {
      const model = structuredClone(app.model);
      model.export = null;
      for (const c of model.costumes) delete c.export;
      const made = await createCharacter(id, new CharacterDoc(model, { cels: doc.cels, drawn: doc.drawn }));
      toast("Saved.", { action: { label: "Open it", run: () => (location.href = `/character/?file=${encodeURIComponent(made)}`) } });
    }, "Couldn't save the copy");
  }

  // ---- Showing what belongs to the mode ---------------------------------------------------------------------

  const animationName = () => app.animation.id;
  const refresh = (what) => {
    const { mode } = app.at;
    const all = showsAll();
    modes.value = mode;
    const show = (el, on) => (el.hidden = !on);
    show(paper, !all && mode !== "lineup");
    show(strip, mode === "draw");
    show(bar.el, mode === "draw");
    show(stageBar, mode !== "draw");
    show(round.el, all);
    show(everyone.el, mode === "lineup");
    show(playing.el, !all && mode !== "lineup");
    show(colours.el, mode === "draw" || mode === "lineup");
    show(layers.el, mode === "draw" || mode === "lineup");
    show(bodies.el, mode === "body");
    show(clothes.el, mode === "dress");
    show(pose.panel, mode === "pose");
    show(anchors.panel, mode === "anchors");
    if (all) round.redraw();
    if (mode === "lineup") everyone.redraw();
    if (mode === "body") bodies.refresh();
    if (mode === "dress") clothes.refresh();
    if (mode === "pose") pose.refresh();
    if (mode === "anchors") anchors.refresh();
    for (const g of groups) g.value = app.set.tool;
    if (what === "live") return;
    showStale();
    const text = {
      body: !app.model.rig ? `${app.costume ? `"${app.costume.name}"` : "The body"} from every side, as the game shows it.` : app.costume ? `The body in "${app.costume.name}". Changes here reach every costume.` : "The body that every costume shares.",
      dress: app.costume ? `"${app.costume.name}" from every side.` : "The bare body. Choose a costume on the left to dress it.",
      pose: app.model.rig ? "Drag the points to bend the body." : "",
      anchors: "As the game shows it: the body without its head, with the game's own head and weapon.",
      lineup: "All costumes. Click one to choose it, double click to draw on it.",
    }[mode];
    if (stageBar.dataset.text !== `${mode}${text}`) {
      stageBar.dataset.text = `${mode}${text}`;
      fill(stageBar, h("span.dim.cut", null, text), h("span.spacer"), mode === "lineup" && button({ label: "Back to drawing", onclick: () => app.go({ mode: "draw" }) }), !all && mode !== "lineup" && [button({ icon: "zoom-out", kind: "quiet", title: "Zoom out", onclick: () => view.zoomBy(-1) }), button({ icon: "fit", kind: "quiet", title: "Fit it in", onclick: () => view.fit() }), button({ icon: "zoom-in", kind: "quiet", title: "Zoom in", onclick: () => view.zoomBy(1) })],
        all && button({ icon: "pause", kind: "quiet", title: "Move or stand still", onclick: () => (round.playing = !round.playing) }));
    }
    top.file(app.model.name, app.costume ? app.costume.name : "the body");
    status.set("where", `${animationName()} ${app.at.index + 1}/${app.animation.frames.length}, ${VIEW_NAMES[app.at.view]}`);
    status.set("layer", mode === "draw" && app.layer ? `Layer: ${app.layer.name}` : "");
    const { obstacle } = app;
    status.set("note", mode === "draw" && obstacle ? h("span.warn-text", null, obstacle.text) : "");
    status.set("canvas", `${app.size.join(" x ")}`);
  };
  view.onplace = (p) => status.set("place", p && p.px >= 0 && p.py >= 0 && p.px < app.size[0] && p.py < app.size[1] ? `${p.px}, ${p.py}` : "");
  app.on(refresh);
  refresh();
  dropPictures((file) => void bringPicture(app, file));

  shortcuts.add(
    { keys: "Ctrl+Enter", label: "Draw the frames with the rig", group: "Modes", when: () => isOutOfDate(app.model), run: () => void draw() },
    { keys: "Ctrl+E", label: "Export to the game", group: "Modes", run: () => void exportDialog(app, app.at.costume, exporting) },
    { keys: "Shift+Tab", label: "All costumes side by side", group: "Modes", run: () => app.go({ mode: app.at.mode === "lineup" ? "draw" : "lineup" }) },
  );
  addEventListener("keydown", (e) => {
    if (e.key !== " " || document.querySelector("dialog[open], .menu:popover-open")) return;
    // Over the canvas it's for moving that, also right after a button was pressed with the mouse.
    if (view.pointer ? takesText(e.target) : e.target.closest?.("input, textarea, select, button, [role=tab]")) return;
    e.preventDefault();
    if (!view.space) ((view.space = true), view.point());
  });
  addEventListener("keyup", (e) => e.key === " " && ((view.space = false), view.point()));
  addEventListener("blur", () => ((view.space = false), view.point()));
  // The keys go on working on the drawing after a button beside it was pressed with the mouse, or a number typed in: Enter would press it again.
  const backToCanvas = () => handlers[app.at.mode] && view.canvas.focus({ preventScroll: true });
  const pressed = (e, which) => e.detail > 0 && document.activeElement?.matches(which) && e.composedPath().includes(document.activeElement);
  centre.addEventListener("click", (e) => pressed(e, "button") && backToCanvas());
  right.addEventListener("click", (e) => pressed(e, ".swatch, .player button") && backToCanvas());
  for (const el of [bar.el, colours.el]) el.addEventListener("keydown", (e) => e.key === "Enter" && takesText(e.target) && setTimeout(backToCanvas));

  void loadWeapons().then(() => app.tell("doc"));
  app.view = view;
  void lastTime.then((copy) => {
    if (!copy) return;
    const when = new Date(copy.time).toLocaleString([], { weekday: "long", hour: "2-digit", minute: "2-digit" });
    showBanner("recovery", banner(`There is work from ${when} that was never saved.${copy.base !== files.files.versions.get(path) ? " The files were changed since." : ""}`, { actions: [
      button({ label: "Bring it back", kind: "primary", onclick: () => (restore(doc, copy), hideBanner("recovery"), toast("It's back. Save it to keep it."), recovery.keep(recoveryKey, doc, copy.base).then(() => recovery.decided(recoveryKey)).catch(() => {})) }),
      button({ label: "Throw it away", kind: "quiet danger", onclick: () => (hideBanner("recovery"), recovery.decided(recoveryKey)) }),
    ] }));
  });
}

const groups = [];
