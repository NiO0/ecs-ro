/** The builder's page around an open map: bars, panels and what happens around the file (saving, playing, recovery). */

import { fromLevel, renameMap, saveAs } from "./newmap.js";
import { api, attempt, guardUnsaved, mayLeave, onEvent } from "/shared/api.js";
import { BlenderLink } from "./blender.js";
import { playControl } from "/shared/play.js";
import { banner, button, dialog, h, icon, menu, remember, setPressed, shortcuts, split, statusbar, tabs, toast, toolGroup, toolbar, topbar } from "/shared/ui.js";
import { MapDoc } from "./document.js";
import { Editor } from "./editor.js";
import { firstSteps } from "./firststeps.js";
import { minimap } from "./minimap.js";
import { levelPanel, problemPanel } from "./panels/levelpanel.js";
import { properties } from "./panels/properties.js";
import { PANELS } from "./panels/toolpanels.js";
import { recovery } from "./recovery.js";
import { MapView } from "./view/view.js";
import { Walkabout } from "./walkabout.js";
import "./icons.js";

/** Each with its name under the icon, what the tooltip says, and its key. */
const TOOLS = [
  ["select", "Select", "Choose, move and turn what's on the map", "1"], ["ground", "Ground", "Shape the ground: blocks with cliffs, and hills", "2"], ["paths", "Draw", "Draw paths, fences, hedges and walls; and raised paths, ramps and stone edges", "3"], ["paint", "Paint", "Paint grounds, cliffs and plants", "4"],
  ["water", "Water", "Ponds, streams and waterfalls", "5"], ["pieces", "Pieces", "Houses, trees, fences and everything else that stands", "6"], ["people", "People", "People, monsters, warps, lamps and where players start", "7"], ["walk", "Walking", "Where people can walk, and a walk around", "8"],
];
const TITLES = { select: "On the map", ground: "Shape the ground", paths: "Draw", paint: "Paint", water: "Water", pieces: "Pieces", people: "People and places", walk: "Walking" };
const MODES = [
  { value: "build", label: "Build", icon: "house", title: "Build: look from anywhere", keys: "B" },
  { value: "game", label: "Game", icon: "eye", title: "Game: exactly as players see it", keys: "G" },
  { value: "top", label: "Top", icon: "plan", title: "Top: the map as a plan", keys: "T" },
];

const count = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * Shows an open map. @param {MapDoc} doc @param {{catalog: object}} o
 * @returns {Promise<Editor>}
 */
export async function openApp(doc, { catalog }) {
  const { project } = doc;
  const host = h("div.viewport", { tabIndex: -1, "aria-label": "The map" });
  const view = new MapView(host);
  const editor = new Editor({ doc, catalog, view });
  globalThis.studioMap = editor; // for the browser tests, and for a look from the console
  const recoveryKey = `${project}|${doc.path}`;
  // Asked for before anything can change, which would be kept in its place.
  const lastTime = recovery.find(recoveryKey).catch(() => null);
  let leaving = false;
  const openAgain = async () => {
    leaving = true;
    await recovery.forget(recoveryKey).catch(() => {});
    location.reload();
  };

  // ---------------------------------------------------------------- saving

  const banners = h("div.banners");
  const hideBanner = (id) => banners.querySelector(`[data-id="${id}"]`)?.remove();
  const showBanner = (id, text, options) => {
    hideBanner(id);
    const el = banner(text, options);
    el.dataset.id = id;
    banners.append(el);
  };
  const later = (id) => button({ icon: "close", kind: "quiet", title: "Close", onclick: () => hideBanner(id) });

  /** Only what the last save said is still true. */
  let lastSaid = () => {};
  const tellSaved = (...words) => {
    lastSaid();
    lastSaid = toast(...words);
  };
  /** @returns {Promise<{saved: boolean, built: boolean}>} */
  const saveNow = async ({ quiet = false, toPlay = false } = {}) => {
    // A path that's still being drawn belongs to what's saved.
    if (editor.tool.unfinished || editor.tool.trial) editor.tool.enter();
    let result = { saved: false, built: false };
    status.set("state", "Saving...");
    await attempt(async () => {
      const outcome = await doc.save(editor.catalog);
      if (outcome.reload) return openAgain();
      if (!outcome.saved) return;
      lastSaid();
      result = { saved: true, built: outcome.built };
      await recovery.forget(recoveryKey).catch(() => {});
      hideBanner("outside");
      history.replaceState(null, "", `${location.pathname}?file=${encodeURIComponent(doc.path)}`);
      const wrong = (outcome.problems ?? []).filter((p) => p.severity === "error").length;
      const found = editor.checkNow();
      const more = found.length - wrong;
      const first = found.find((p) => p.severity === "error")?.message;
      if (doc.isLevel) !quiet && tellSaved("Saved.", { time: 1800 });
      else if (doc.foreign) tellSaved(`There is already a level called "${doc.id}" that wasn't made here, so only the map was saved. Save the map under another name to put it in the game.`, { kind: "warning", title: "Saved, but not in the game", time: 0 });
      else if (!outcome.built) tellSaved(`${first ?? "Something is wrong with it."}${wrong > 1 ? ` And ${count(wrong - 1, "more problem")}.` : ""}`, { kind: "warning", title: toPlay ? "This has to be fixed before it can be played" : "Saved, but the level in the game is still the old one", time: 12000, action: { label: "Show", run: () => editor.showPanel("problems") } });
      else if (!quiet) tellSaved(`The level is built: ${count(doc.map.pieces.length, "piece")}, ${(outcome.stats.triangles / 1000).toFixed(0)}k triangles, ${(outcome.stats.bytes / 1e6).toFixed(1)} MB.`, { title: "Saved", time: 3500, action: more > 0 ? { label: count(more, "thing to look at", "things to look at"), run: () => editor.showPanel("problems") } : undefined });
    }, "Couldn't save");
    showState();
    return result;
  };
  let saving = null;
  let rebuilding = null;
  const save = (options) => (saving ??= (rebuilding ?? Promise.resolve()).then(() => saveNow(options)).finally(() => (saving = null)));
  editor.save = save;
  /** Puts own pieces that changed into the saved level; never at the same time as a save. */
  const rebuild = () => (rebuilding ??= Promise.resolve(saving).then(() => doc.rebuild(editor.catalog)).catch((e) => console.warn(e)).finally(() => {
    rebuilding = null;
    showState();
  }));

  // ---------------------------------------------------------------- playing

  /** Where to start next time: a cell, or null for the player's start. */
  let playAt = null;
  const play = playControl({
    label: "Play",
    kind: "primary",
    keys: undefined,
    request: async () => {
      const at = playAt;
      playAt = null;
      // A warp may lead to a map that's just being built again with a changed piece.
      await Promise.race([editor.blender.building, new Promise((r) => setTimeout(r, 20_000))]);
      if (doc.history.dirty || !doc.built) {
        const { saved, built } = await save({ quiet: true, toPlay: true });
        if (!saved || !built) return null;
      }
      return { level: doc.ref, ...(at ? { at } : {}), args: globalThis.studioPlayArgs ?? [] };
    },
  });
  const playButton = play.querySelector("button");
  const playFrom = async (cell) => {
    playAt = cell;
    if ((await api.playing()).running) {
      await api.stop();
      // The button stops while a game runs: wait until it knows that it doesn't any more.
      for (let i = 0; i < 40 && (await api.playing()).running; i++) await new Promise((r) => setTimeout(r, 100));
      await new Promise((r) => setTimeout(r, 150));
    }
    playButton.click();
  };
  editor.on("play", (cell) => void attempt(() => playFrom(cell), "The game didn't start"));
  shortcuts.add({
    keys: "F5", label: "Play from where the pointer is", group: "General", inFields: true, run: () => {
      const cell = editor.walking?.cell ?? editor.spot?.cell;
      editor.tell("play", cell && editor.live.grid.isFree(...cell) ? cell : null);
    },
  });

  // ---------------------------------------------------------------- walking around

  const walkBar = h("div.walk-bar", { hidden: true }, icon("steps"), h("span", null, "Walking around"), h("span.faint", null, "W A S D, Q and E"), button({ label: "Stop", keys: "Esc", title: "Back to building", onclick: () => walk(null) }));
  const walk = (cell) => {
    if (editor.walking) {
      editor.walking.end();
      editor.walking = null;
    } else if (cell) {
      const free = editor.live.grid.isFree(...cell) ? cell : doc.map.player_spawn;
      if (!editor.live.grid.isFree(...free)) return editor.say("Nobody can stand there. Move the player's start to a free cell first.");
      editor.setTool("select");
      editor.select([]);
      editor.setHover(null);
      editor.walking = new Walkabout(editor, free);
      host.focus({ preventScroll: true });
    }
    const on = Boolean(editor.walking);
    walkBar.hidden = !on;
    document.body.classList.toggle("walking", on);
    modeGroup.value = view.rig.mode;
    editor.showWalkable();
    editor.showLow();
    editor.soon("places", 0);
    if (!on) {
      editor.say("");
      editor.showHint();
    }
  };
  editor.on("walk", walk);
  shortcuts.add({ keys: "P", label: "Walk around", group: "Looking around", run: () => walk(editor.walking ? null : editor.spot?.cell ?? doc.map.player_spawn) });

  // ---------------------------------------------------------------- the bars

  const modeGroup = toolGroup({ options: MODES, value: "build", group: "Looking around", label: "Ways to look", onchange: (mode) => (editor.walking ? walk(null) : editor.setMode(mode)) });
  const bar = topbar({
    tool: "Map Builder", icon: "map", history: doc.history, onsave: () => save(),
    onfile: () => menu(bar.el.querySelector(".topbar-file"), [
      ...(doc.isLevel ? [{ label: "Use as the start of a new map...", icon: "copy", run: () => fromLevel(doc) }] : [
        { label: "Rename...", icon: "edit", run: () => rename() }, { label: "Save as a new map...", icon: "copy", run: () => attempt(async () => goTo(await saveAs(doc, editor.catalog)), "Couldn't save it") }, "-",
        { label: "Open a copy in Blender...", icon: "blender", run: () => editor.blender.openCopy() }, "-",
        { label: "First steps", icon: "steps", run: () => steps.show() },
      ]), "-",
      { label: "All maps", icon: "folder", run: async () => (await mayLeave(() => !leaving && doc.history.dirty, saved)) && ((leaving = true), (location.href = location.pathname)) },
    ]),
    middle: h("div.mode-switch", null, modeGroup.el),
    right: play,
  });
  bar.el.querySelector(".topbar-file").dataset.tip = doc.isLevel ? "Other maps, and more" : "Rename, copy, other maps";
  /** Opens a file in place of this one, which needs nothing any more. */
  const goTo = async (path) => {
    if (!path) return;
    leaving = true;
    await recovery.forget(recoveryKey).catch(() => {});
    location.href = `${location.pathname}?file=${encodeURIComponent(path)}`;
  };
  const rename = () => attempt(async () => {
    const path = await renameMap(doc, editor.catalog);
    if (!path) return;
    // What this browser knows of it moves along.
    for (const what of ["view", "steps"]) remember.set(`map.${what}.${project}.${path}`, remember.get(`map.${what}.${project}.${doc.path}`, null));
    await goTo(path);
  }, "Couldn't rename it");
  editor.on("rename", rename);
  const saved = async () => (await save()).saved;
  guardUnsaved(() => !leaving && doc.history.dirty, saved);

  const status = statusbar(["hint", "-", "said", "cell", "state"]);
  let brief = false;
  /** Said for the place where the pointer is now, not for the one before. */
  let fresh = false;
  let clear = 0;
  editor.on("say", ({ text, hint, brief: short = false, time = 4500 }) => {
    if (hint !== undefined) return status.set("hint", hint);
    // Nothing to say about where the pointer is: what was just done may still be read.
    if (!text && short && !brief) return;
    clearTimeout(clear);
    brief = fresh = short;
    status.set("said", text ? h("span.said", null, text) : "");
    if (text && !short && time) clear = setTimeout(() => status.set("said", ""), time);
  });
  editor.on("spot", (spot) => {
    if (brief && !fresh && !editor.pointer.busy && !["people", "pieces", "walk", "ground"].includes(editor.tool.id)) {
      status.set("said", "");
      brief = false;
    }
    fresh = false;
    if (!spot) return status.set("cell", "");
    const { x, y, z } = spot.ground;
    status.set("cell", `${Math.floor(x)}, ${Math.floor(z)}  height ${(Math.round(y * 100) / 100).toFixed(2)}`);
  });
  const showState = () => {
    const { dirty } = doc.history;
    // Saved, but the game doesn't have it like this: with the way there.
    const behind = !doc.isLevel && !dirty && doc.built === false;
    const text = dirty ? "Not saved" : behind ? (doc.inGame ? "The game has an older version" : "Saved, but not in the game yet") : doc.built ? "Saved and in the game" : "Saved";
    const go = (label, tip, onclick) => h("button.state-do", { type: "button", tip, onclick }, label);
    const way = !behind ? null
      : doc.foreign ? go("Save as...", `The game has another level called "${doc.id}", which wasn't made here. Under another name this map can go into the game`, () => void attempt(async () => goTo(await saveAs(doc, editor.catalog)), "Couldn't save it"))
        : go(doc.inGame ? "Update it" : "Put it in", "Builds the level for the game, as Save and Play do", () => void save());
    status.set("state", [h("span.state", { class: (dirty || behind) && "waiting" }, text), way]);
  };
  doc.history.onchange(showState);
  doc.on("built", showState);

  // ---------------------------------------------------------------- the panels

  const toolButtons = TOOLS.map(([id, name, title, key]) => {
    const tool = editor.tools[id];
    const el = button({ icon: tool.icon, label: name, kind: "quiet big-tool", title, keys: key, pressed: id === "select", onclick: () => editor.setTool(id) });
    el.dataset.tool = id;
    shortcuts.add({ keys: id === "select" ? [key, "V"] : key, label: name, group: "Tools", when: () => !editor.walking, run: () => editor.setTool(id) });
    return el;
  });
  const rail = toolbar(toolButtons, { upright: true, class: "tool-rail", label: "Tools" });
  const panelTitle = h("h2", null, TITLES.select);
  const panelBody = h("div.tool-body");
  const made = new Map();
  const showTool = (id) => {
    toolButtons.forEach((b) => setPressed(b, b.dataset.tool === id));
    panelTitle.textContent = TITLES[id];
    if (!made.has(id)) made.set(id, PANELS[id](editor));
    panelBody.replaceChildren(made.get(id));
  };
  showTool("select");
  editor.on("tool", showTool);
  // Who has built here before looks for Paths, and finds something else in its place. Once is enough.
  if (["map.path", "map.recent", "map.options", "map.snap"].some((key) => remember.get(key, null) !== null)) {
    editor.on("tool", () => {
      if (editor.tool !== editor.tools.paths || remember.get("map.draw.known")) return;
      remember.set("map.draw.known", true);
      toast("Paths, fences, hedges and walls are drawn here now. Raised paths are the last picture.", { title: "Paths is now Draw", kind: "info", time: 12000 });
    });
  } else remember.set("map.draw.known", true);
  const left = h("div.panel.tool-panel", null, h("header.panel-head", null, panelTitle), panelBody);

  const right = tabs({
    tabs: [{ id: "properties", label: "Properties", content: () => properties(editor) }, { id: "level", label: "Level", content: () => levelPanel(editor) }, { id: "problems", label: "Problems", content: () => problemPanel(editor) }],
    selected: "level",
  });
  right.select("properties");
  right.select("level");
  editor.on("select", ({ quiet }) => !quiet && editor.selection.size && right.select("properties"));
  editor.on("panel", (id) => right.select(id));
  editor.on("problems", (found) => {
    const wrong = found.filter((p) => p.severity === "error").length;
    right.badge("problems", found.length || null, wrong ? "bad" : "warn");
  });

  // ---- over the map
  // Those that are on say what they are.
  const option = (name, iconName, short, title, keys) => {
    const el = button({ icon: iconName, label: short, kind: "quiet switch", title, keys, pressed: editor.options[name], onclick: () => (name === "heights" ? editor.switchHeights() : editor.setOption(name, !editor.options[name])) });
    shortcuts.add({ keys, label: title, group: "Looking around", run: () => el.click() });
    const shown = () => setPressed(el, name === "walk" ? editor.walkShown : name === "heights" ? editor.heightsShown : editor.options[name]);
    editor.on("options", shown);
    if (name === "heights") editor.on("shown", shown);
    return el;
  };
  const snap = button({ icon: "snap", label: "Snap", kind: "quiet switch", title: "Pieces keep to the cells. Hold Alt to free them for a moment", keys: "K", pressed: editor.snap, onclick: () => editor.setSnap(!editor.snap) });
  shortcuts.add({ keys: "K", label: "Keep to the cells", group: "Looking around", run: () => snap.click() });
  editor.on("options", () => setPressed(snap, editor.snap));
  const quick = h("div.view-controls.toolbar.floating", { role: "toolbar", "aria-label": "What's shown" },
    option("names", "tag", "Names", "Show names, and where monsters roam", "N"), option("grid", "grid", "Cells", "Show the cells", "C"), option("walk", "steps", "Walkable", "Show where people can walk", "X"), !doc.isLevel && option("heights", "heights", "Heights", "Colour the ground by its height", "M"), !doc.isLevel && option("low", "cutoff", "Cut off", "Cut tall things off, to see the ground behind them", "U"), h("span.divider"), snap);
  const turn = h("div.view-controls.turn-controls.toolbar.floating", { role: "toolbar", "aria-label": "Turn the view" },
    button({ icon: "turn-left", label: "Q", kind: "quiet turn", title: "Turn the view left", keys: "Q", onclick: () => editor.step(-1) }), button({ icon: "fit", kind: "quiet", title: "Look at what's chosen, or everything", keys: "F", onclick: () => editor.look() }), button({ icon: "turn-right", label: "E", kind: "quiet turn right", title: "Turn the view right", keys: "E", onclick: () => editor.step(1) }));
  const steps = firstSteps(editor, `map.steps.${project}.${doc.path}`);
  const pillWords = h("span");
  const pill = h("div.blender-pill", { hidden: true, role: "status" }, icon("refresh"), pillWords);
  editor.on("blender", () => {
    const { words } = editor.blender;
    pill.hidden = !words;
    if (words) pillWords.textContent = words;
  });
  host.append(quick, turn, minimap(editor), walkBar, pill, steps.el);
  editor.on("mode", (mode) => (modeGroup.value = mode));

  const middle = split({ key: "map.panes", panes: [{ id: "left", size: 272, min: 220, max: 420, content: left }, { min: 320, content: host }, { id: "right", size: 296, min: 240, max: 460, content: right.el }] });
  const workspace = h("main.workspace.map-workspace", null, rail, middle.el);
  document.body.replaceChildren(bar.el, banners, workspace, status.el);
  bar.file(doc.map.name, doc.isLevel ? "Blender level" : "");
  doc.on("edit", ({ how }) => how !== "edit" && bar.file(doc.map.name, doc.isLevel ? "Blender level" : ""));
  shortcuts.add({
    keys: "Tab", label: "Hide or show the panels", group: "Looking around", when: () => document.activeElement === document.body || host.contains(document.activeElement), run: () => {
      const open = !document.body.classList.toggle("wide");
      middle.toggle("left", open);
      middle.toggle("right", open);
    },
  });

  // ---------------------------------------------------------------- the map itself

  view.stage.dirty();
  view.open(doc.live, { scenery: doc.scenery });
  view.refreshLevel(catalog);
  const { min: [x0, z0], size: [w, d] } = doc.map.grid;
  const { rig } = view;
  rig.bounds = { x0: x0 - 6, z0: z0 - 6, x1: x0 + w + 6, z1: z0 + d + 6 };
  const place = `map.view.${project}.${doc.path}`;
  const before = remember.get(place);
  if (before) {
    rig.setMode(before.mode);
    Object.assign(rig.goal, before.goal);
    modeGroup.value = before.mode;
  } else editor.look([]);
  rig.jump();
  let last = "";
  setInterval(() => {
    const now = JSON.stringify({ mode: editor.walking ? editor.walking.before.mode : rig.mode, goal: editor.walking ? editor.walking.before.goal : rig.goal });
    if (now !== last && doc.savedText !== null) remember.set(place, JSON.parse(now));
    last = now;
  }, 1500);
  host.dataset.tool = "select";
  editor.addShortcuts();
  editor.showHint();
  showState();
  editor.showWalkable();
  editor.showLow();
  view.ready().then(() => {
    document.documentElement.dataset.ready = "true";
    editor.soon("marks", 0);
  });

  editor.blender = new BlenderLink(editor, { rebuild, save });

  // ---------------------------------------------------------------- around the file

  // A copy in the browser, in case it stops before anything was saved.
  let keeping = 0;
  doc.on("edit", ({ how }) => {
    if (how === "edit") return;
    clearTimeout(keeping);
    keeping = setTimeout(() => {
      if (leaving) return;
      if (doc.history.dirty) recovery.keep(recoveryKey, { text: doc.text(), base: doc.files.versions.get(doc.path) ?? null }).catch((e) => console.info(`No recovery copy: ${e.message}`));
      else recovery.forget(recoveryKey).catch(() => {});
    }, 1200);
  });
  void lastTime.then((copy) => {
    if (!copy || copy.text === doc.savedText || doc.closed) return;
    const opened = doc.text();
    const when = new Date(copy.time).toLocaleString([], { weekday: "long", hour: "2-digit", minute: "2-digit" });
    const decide = () => {
      hideBanner("recovery");
      void recovery.decided(recoveryKey).catch(() => {});
    };
    showBanner("recovery", `There is work on this map from ${when} that was never saved.${copy.base !== (doc.files.versions.get(doc.path) ?? null) ? " The file has changed since." : ""}`, {
      kind: "info", icon: "save",
      actions: [button({ label: "Bring it back", kind: "primary", onclick: () => attempt(async () => {
        if (doc.text() !== opened) {
          const yes = await dialog({
            title: "Bring the older work back?", width: 460,
            message: [`The map becomes what it was on ${when}. What you have done since you opened the map isn't in it and goes away.`, "Undo (Ctrl+Z) gives you the new work back, until you close the map."],
            buttons: [{ label: "Keep the new work" }, { label: "Bring the older work back", value: true, kind: "primary" }],
          });
          if (!yes || doc.closed) return;
        }
        doc.replaceWith(copy.text, "bring back unsaved work");
        decide();
        toast("It's back. Save to keep it.", { action: { label: "Undo", run: () => doc.history.undo() } });
      }, "Couldn't bring it back") }), button({ label: "Throw it away", onclick: decide })],
    });
  });

  doc.on("external", (changes) => {
    const own = changes.find((c) => c.path === doc.path);
    if (own) {
      // Nothing to lose: just show the new one.
      if (own.hash && !doc.history.dirty) {
        toast("Something else changed this file. Opening it again...", { kind: "info" });
        return setTimeout(openAgain, 500);
      }
      return showBanner("outside", own.hash ? "Something else changed this file on the disk, and you have changes of your own. Saving will ask which to keep." : "Something else deleted this file. Saving makes it again.", { actions: [own.hash && button({ label: "Open the one on the disk", onclick: openAgain }), later("outside")] });
    }
    doc.built = false;
    showState();
    showBanner("outside", "Something else changed the level this map is built into. Saving will ask before it's built over.", {
      actions: [button({ label: "Take over its people", title: "Its people, monsters, warps, music and player start come into this map", onclick: () => attempt(async () => {
        const { text } = (await api.read(`assets/${doc.ref}`)) ?? {};
        if (!text) throw new Error("The level's file is gone.");
        doc.takeGameplay(text);
        hideBanner("outside");
        toast("They're in the map now. Saving builds the level with them.", { action: { label: "Undo", run: () => doc.history.undo() } });
      }, "Couldn't take them over") }), later("outside")],
    });
  });
  if (doc.changedOutside) doc.tell("external", [{ path: `assets/${doc.ref}`, hash: "" }]);
  if (doc.isLevel && !remember.get("map.blender")) {
    showBanner("blender", "This level's scenery was made in Blender and stays as it is. People, monsters, warps, lamps and settings can be changed.", {
      kind: "info", icon: "info",
      actions: [button({ label: "Use as the start of a new map", title: "Copies its scenery into a new map. This level isn't touched.", onclick: () => fromLevel(doc) }), button({ icon: "close", kind: "quiet", title: "Close", onclick: () => (remember.set("map.blender", true), hideBanner("blender")) })],
    });
  }

  // People, conversations and other levels change in the other tools while this is open.
  let asking = 0;
  onEvent("changed", ({ path }) => {
    if (!/^assets\/(npcs|story|sprites|mobs|audio|levels|looks)/.test(path) || path === doc.path) return;
    clearTimeout(asking);
    asking = setTimeout(() => void api.catalog().then((next) => editor.setCatalog(next), () => {}), 400);
  });
  onEvent("reset", () => void api.catalog().then((next) => editor.setCatalog(next), () => {}));
  return editor;
}
