/** Every shared part in use, to copy from (see demo.html). It writes nothing to the project. */

import { ModelHistory } from "./history.js";
import { FileSet, api, attempt, guardUnsaved, mayLeave, onEvent } from "./api.js";
import { playControl } from "./play.js";
import { spritePreview } from "./spritepreview.js";
import {
  ICONS, ask, banner, button, confirm, dialog, empty, fields, fileId, h, icon, itemList, menu, panel, pick, problemList, section, setPressed, shortcuts, split,
  statusbar, tabs, thumb, toast, toolGroup, toolbar, topbar,
} from "./ui.js";

const catalog = await api.catalog();

// ---- A document with undo ------------------------------------------------------------------------

const doc = new ModelHistory({
  name: "Healer",
  title: null,
  hair: 6,
  body: "sprites/gm_female_body.sprite.ron",
  head: "sprites/female_heads.sprite.ron",
  music: null,
  role: "Heal",
  range: 6.5,
  volume: 40,
  cell: [12, -4],
  facing: "S",
  colour: [1, 0.72, 0.4],
  follows: true,
  say: ["Welcome, traveler.", "Rest here a while."],
  rewards: [{ item: "jellopy", count: 2 }],
});
/** A field tied to one value of the document: it does undo, and follows it. */
const bind = (key, label = `change ${key}`) => doc.bind(label, (m) => m, key);

// ---- The bar along the top -----------------------------------------------------------------------

const save = async () => {
  await new Promise((r) => setTimeout(r, 400)); // a real tool: await files.save({ [path]: text })
  doc.markSaved();
  toast("Saved.");
  return true;
};
const bar = topbar({
  tool: "Shared parts",
  history: doc,
  onsave: save,
  onfile: async () => {
    if (!(await mayLeave(() => doc.dirty, save))) return;
    const id = await pick({ title: "Open a conversation", items: catalog.dialogues, value: "healer", asList: true, thumbs: false, detail: (d) => d.preview });
    if (id) bar.file(id, "assets/npcs");
  },
  right: playControl({ request: () => ({ level: "levels/test_field/test_field.level.ron", args: ["--mute"] }), keys: "Ctrl+Enter" }),
});
bar.file("healer", "assets/npcs");
guardUnsaved(() => doc.dirty, save);

// ---- Toolbar: one tool of several, switches, a menu -------------------------------------------------

const status = statusbar(["tool", "cell", "-", "zoom"]);
status.set("cell", "Cell 12, -4");
status.set("zoom", "200%");
const tools = toolGroup({
  label: "Tools",
  value: "brush",
  onchange: (tool) => status.set("tool", `Tool: ${tool}`),
  options: [
    { value: "select", icon: "select", title: "Select", keys: "V" },
    { value: "brush", icon: "brush", title: "Brush", keys: "B" },
    { value: "eraser", icon: "eraser", title: "Eraser", keys: "E" },
    { value: "bucket", icon: "bucket", title: "Fill", keys: "G" },
  ],
});
status.set("tool", "Tool: brush");
const grid = button({ icon: "grid", kind: "quiet", title: "Show the grid", keys: "#", pressed: true, onclick: () => setPressed(grid, grid.getAttribute("aria-pressed") !== "true") });
shortcuts.add({ keys: "#", label: "Show the grid", group: "View", run: () => grid.click() });
shortcuts.describe("View", "Right drag", "Turn the view");
const more = button({
  label: "Menu",
  icon: "menu",
  kind: "quiet",
  onclick: () =>
    menu(more, [
      { label: "Duplicate", icon: "copy", keys: "Ctrl+D", run: () => toast("Duplicated.") },
      { label: "Rename...", icon: "edit", run: rename },
      { label: "Follow the camera", checked: true, run: () => {} },
      { label: "Not now", icon: "lock", disabled: true, run: () => {} },
      "-",
      { label: "Delete", icon: "trash", keys: "Del", danger: true, run: remove },
    ]),
});

async function rename() {
  const taken = new Set(catalog.dialogues.map((d) => d.id));
  const id = await ask({ title: "Rename the conversation", label: "File name", value: "healer", yes: "Rename", tidy: fileId, help: "Small letters, digits and _", check: (t) => taken.has(t) && t !== "healer" && `There is already a "${t}".` });
  if (id) toast(`It would now be called ${id}.`);
}
async function remove() {
  if (await confirm({ title: "Delete this node?", message: "Three choices lead to it. They will end the talk instead.", yes: "Delete", danger: true })) toast("Deleted.", { action: { label: "Undo", run: () => toast("It's back.", { kind: "info" }) } });
}

// ---- Left: a list to choose from ----------------------------------------------------------------

const list = itemList({
  label: "Sprites",
  search: "Search sprites",
  describe: (s) => ({ id: s.id, name: s.name, thumb: s, group: { body: "Bodies", heads: "Heads", weapon: "Weapons" }[s.kind], error: s.error, detail: s.headless ? "no head" : "" }),
  onselect: (id, sprite) => {
    if (sprite.kind === "body") preview.show({ body: sprite.ref, head: sprite.headless ? doc.model.head : null, hair: doc.model.hair });
  },
  onopen: (id) => toast(`Opened ${id}.`),
  onmenu: (e, sprite) => menu(e, [{ label: `Copy "${sprite.ref}"`, icon: "copy", run: () => attempt(() => navigator.clipboard.writeText(sprite.ref)) }]),
});
list.items = ["body", "heads", "weapon"].flatMap((kind) => catalog.sprites.filter((s) => s.kind === kind));
list.selected = "gm_female_body";

const layers = itemList({
  label: "Layers",
  onselect: () => {},
  onmove: (from, to) => {
    const next = [...layers.items];
    next.splice(to, 0, ...next.splice(from, 1));
    layers.items = next;
  },
  describe: (l) => ({ ...l, icon: "layers", extra: button({ icon: "eye", kind: "quiet", title: "Hide" }) }),
});
layers.items = ["Cape", "Armour", "Hair", "Body"].map((name) => ({ id: name.toLowerCase(), name }));
layers.selected = "armour";

// ---- Right: fields ------------------------------------------------------------------------------

const role = catalog.roles.map((r) => r.id);
const songs = catalog.music;
const inspector = panel(
  section(
    "Who it is",
    [
      fields.text({ label: "Name", bind: bind("name", "rename"), check: (v) => !v && "Everyone needs a name.", tip: "Shown over their head and in the dialogue box" }),
      fields.text({ label: "Title", placeholder: "Smith of the Test Field", bind: doc.bind("change the title", (m) => m, "title", { read: (v) => v ?? "", write: (v) => v || null }) }),
      fields.select({ label: "Role", options: role, none: "None", bind: bind("role") }),
      fields.pick({ label: "Body", items: catalog.sprites.filter((s) => s.kind === "body"), bind: bind("body", "change the body") }),
      fields.pick({ label: "Head", items: catalog.heads, none: "No head", bind: bind("head", "change the head") }),
      fields.number({ label: "Hair", min: 0, max: 18, bind: bind("hair", "change the hair"), help: "The head sheet's row. Drag the label, or use the arrow keys." }),
      fields.pick({ label: "Music", items: songs, none: "Silence", asList: true, bind: bind("music", "change the music") }),
    ],
    { key: "demo.who", actions: button({ icon: "more", kind: "quiet", title: "More", onclick: (e) => menu(e.currentTarget, [{ label: "Rename...", icon: "edit", run: rename }]) }) },
  ),
  section("Where it is", [
    fields.cell({ label: "Cell", bind: bind("cell", "move"), onpick: () => toast("A tool lets you click the map now.", { kind: "info" }) }),
    fields.choice({ label: "Facing", options: ["SW", "S", "SE"].map((value) => ({ value, label: value })), bind: bind("facing", "turn") }),
    fields.number({ label: "Range", step: 0.1, min: 0, unit: "cells", bind: bind("range") }),
    fields.slider({ label: "Volume", min: 0, max: 100, unit: "%", bind: bind("volume") }),
    fields.colour({ label: "Colour", as: "unit", bind: bind("colour"), swatches: ["#ffb866", "#ff8a4c", "#9fd0ff", "#b7f0a0"] }),
    fields.checkbox({ text: "Follows the player", bind: bind("follows") }),
  ]),
  section("What it says", [
    fields.list({ label: "Lines", bind: bind("say", "change the lines"), multiline: true, add: "Add a line", nothing: "Says nothing yet." }),
    fields.list({
      label: "Rewards",
      cards: true,
      add: "Add a reward",
      bind: bind("rewards", "change the rewards"),
      make: async () => {
        const item = await pick({ title: "Which item?", items: catalog.items });
        return item && { item, count: 1 };
      },
      row: (reward, change) =>
        h(
          "div",
          null,
          fields.pick({ label: "Item", items: catalog.items, value: reward.item, onchange: (item) => change({ ...reward, item }) }),
          fields.number({ label: "How many", min: 1, value: reward.count, onchange: (count, live) => change({ ...reward, count }, live) }),
        ),
    }),
  ]),
);

// ---- Middle: everything else ----------------------------------------------------------------------

const preview = spritePreview({ height: 260, animation: "walk" });
const showCharacter = () => preview.show({ body: doc.model.body, head: doc.model.head, hair: doc.model.hair });
doc.onchange(showCharacter);
showCharacter();
const attacker = spritePreview({ height: 260, animation: "attack_bow", view: "SW" });
attacker.show({ body: "sprites/archer_male_body.sprite.ron", head: "sprites/male_heads.sprite.ron", hair: 2, weapon: "sprites/archer_bows.sprite.ron", weaponRow: 1 });

const part = (title, ...content) => h("div", null, h("h2", null, title), content);
const colours = ["sunken", "ground", "panel", "raised", "lifted", "line", "line-strong", "text", "text-dim", "text-faint", "accent", "accent-bright", "good", "warn", "bad", "info"];

const samples = h(
  "div.samples",
  null,
  part("Characters", h("div.row", { style: { alignItems: "stretch", gap: "14px" } }, h("div.grow", null, preview), h("div.grow", null, attacker))),
  part(
    "Buttons",
    h(
      "div.row.wrap",
      null,
      button({ label: "Save", icon: "save", kind: "primary" }),
      button({ label: "Usual" }),
      button({ label: "Quiet", kind: "quiet" }),
      button({ label: "Delete", icon: "trash", kind: "danger" }),
      button({ label: "Off", disabled: true }),
      button({ label: "Takes a while", icon: "refresh", onclick: () => new Promise((r) => setTimeout(r, 1500)) }),
      button({ icon: "plus", title: "Add" }),
      button({ label: "Problems", badge: "3" }),
      h("span.tag", null, icon("quest"), "The Cold Forge"),
      h("span.badge.warn", null, "2"),
      h("kbd", null, "Ctrl + S"),
    ),
  ),
  part(
    "Asking and telling",
    h(
      "div.row.wrap",
      null,
      button({ label: "Dialog", onclick: () => void dialog({ title: "Export the level?", message: ["These files will be written:", { list: ["assets/levels/village/village.glb", "assets/levels/village/village.level.ron"] }], buttons: [{ label: "Cancel" }, { label: "Export", value: true, kind: "primary" }] }) }),
      button({ label: "Question", onclick: remove }),
      button({ label: "Name", onclick: rename }),
      button({ label: "Pick", onclick: async () => { const id = await pick({ title: "Choose a piece", items: catalog.kit.map((k) => ({ ...k, group: k.category })), none: "Nothing" }); if (id !== undefined) toast(`Picked ${id}.`); } }),
      button({ label: "Toast", onclick: () => toast("Saved.") }),
      button({ label: "Info", onclick: () => toast("The file changed on the disk.", { kind: "info", action: { label: "Open it", run: () => {} } }) }),
      button({ label: "Error", onclick: () => attempt(() => api.write("assets/../x", "", {}), "Couldn't save") }),
      button({ label: "Shortcuts", onclick: () => void shortcuts.show() }),
    ),
  ),
  part("Problems", problemList([
    { severity: "warning", message: 'Nothing leads to "kettle".', file: "assets/npcs/blacksmith.dialogue.ron", line: 88 },
    { severity: "error", message: 'The choice "I\'ll help" leads to "acept", which isn\'t there.', file: "assets/npcs/blacksmith.dialogue.ron", line: 41 },
  ], { onopen: (p) => toast(`Goes to line ${p.line}.`) })),
  part("Thumbnails", h("div.row.wrap", null, [...catalog.kit.slice(0, 5), ...catalog.items.slice(0, 5), catalog.heads[0], songs[0], { src: "assets/nothing.png" }].map((s) => thumb(s, { size: 64 })))),
  part("three.js", h("canvas#three")),
  part("Colours", h("div.colours", null, colours.map((c) => h("span", { style: { background: `var(--${c})`, color: /^(text|accent|good|warn|bad|info)/.test(c) ? "#15131a" : "" } }, `--${c}`)))),
  part("Icons", h("div.gallery", null, Object.keys(ICONS).map((name) => h("div", null, icon(name), name)))),
);

const center = h(
  "div",
  { style: { display: "flex", flexDirection: "column", height: "100%" } },
  banner("The file changed on the disk since you opened it.", { actions: [button({ label: "Open it again" }), button({ icon: "close", kind: "quiet", title: "Close", onclick: (e) => e.currentTarget.closest(".banner").remove() })] }),
  toolbar([tools, "|", grid, more, "-", button({ icon: "zoom-out", kind: "quiet", title: "Zoom out", keys: "-" }), button({ icon: "zoom-in", kind: "quiet", title: "Zoom in", keys: "+" })], { label: "Demo" }),
  h("div.scroll.grow", null, samples),
);

const side = tabs({
  key: "demo.tab",
  tabs: [
    { id: "details", label: "Details", content: inspector },
    { id: "layers", label: "Layers", icon: "layers", content: () => layers.el },
    { id: "empty", label: "Nothing", content: () => empty({ icon: "speech", title: "No conversation yet", text: "Give this person something to say.", action: button({ label: "Write one", icon: "plus", kind: "primary" }) }) },
  ],
});
side.badge("layers", 4);

const panes = split({ key: "demo.panes", panes: [{ id: "list", content: h("div.panel", null, list), size: 230, min: 160, max: 420 }, { content: center, min: 300 }, { id: "side", content: h("div.panel", null, side), size: 330, min: 260, max: 520 }] });
document.body.append(bar.el, h("main.workspace", null, panes), status.el);

// ---- Files: what a tool does with them (nothing is written here) -----------------------------------

const files = new FileSet({ onexternal: (changes) => toast(`Changed on the disk: ${changes.map((c) => c.path).join(", ")}`, { kind: "info" }) });
await files.read("assets/npcs/healer.dialogue.ron");
onEvent("connection", ({ ok }) => toast(ok ? "Studio's server is back." : "Studio's server has stopped.", { kind: ok ? "good" : "warning" }));

// ---- three.js, through the import map ---------------------------------------------------------------

const THREE = await import("three");
const { GLTFLoader } = await import("three/addons/loaders/GLTFLoader.js");
const { OrbitControls } = await import("three/addons/controls/OrbitControls.js");
const canvas = document.getElementById("three");
await attempt(async () => {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(30, 1, 0.1, 200);
  camera.position.set(14, 14, 20);
  scene.add(new THREE.HemisphereLight(0xfff2dd, 0x4a4660, 2.4));
  const sun = new THREE.DirectionalLight(0xffe0b0, 2.2);
  sun.position.set(6, 12, 8);
  scene.add(sun);
  const { scene: house } = await new GLTFLoader().loadAsync(catalog.kit.find((k) => k.id === "cottage_red")?.url ?? catalog.kit[0].url);
  scene.add(house);
  const controls = new OrbitControls(camera, canvas);
  controls.target.set(0, 2.5, 0);
  controls.update();
  const render = () => {
    const [w, hh] = [canvas.clientWidth, canvas.clientHeight];
    renderer.setPixelRatio(devicePixelRatio);
    renderer.setSize(w, hh, false);
    camera.aspect = w / hh;
    camera.updateProjectionMatrix();
    renderer.render(scene, camera);
  };
  controls.addEventListener("change", render);
  new ResizeObserver(render).observe(canvas);
  render();
}, "The 3D view doesn't work here");
document.documentElement.dataset.ready = "true"; // for the browser tests
