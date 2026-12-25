/** The first page: every character made here, walking, and ways to begin a new one. */

import { api, attempt, fileUrl, onEvent } from "../shared/api.js";
import { button, confirm, empty, fileId, fill, ask, h, loadImage, forgetImage, menu, statusbar, toast, topbar } from "../shared/ui.js";
import { readProject } from "../../lib/character/model.js";
import { CHARACTERS, PREVIEW, folderOf, idOf, removeCharacter, renameCharacter } from "./files.js";
import { newCharacter } from "./newcharacter.js";
import { dropPictures } from "./pictures.js";

/** How many pixels of the drawings are beside each other in a card, which shows them twice as big. */
const WIDE = 184;

/** @param {{sheet?: string | null}} [o] `sheet`: begin a new character from this one */
export async function openGallery({ sheet = null } = {}) {
  document.title = "Character Creator - Studio";
  let catalog = await api.catalog();
  const cards = h("div.character-cards");
  const status = statusbar(["count", "-", "where"]);
  status.set("where", `Kept in ${CHARACTERS}/`);
  const open = (path) => (location.href = `/character/?file=${encodeURIComponent(path)}`);
  const begin = (from, file) => attempt(async () => {
    const path = await newCharacter(catalog, { sheet: from, file });
    if (path) location.href = `/character/?file=${encodeURIComponent(path)}${from ? "" : "&mode=body"}`;
  }, "Couldn't make the character");

  const walkers = new Set();
  let tick = 0;
  const walk = (now) => {
    requestAnimationFrame(walk);
    const frame = Math.floor(now / 90);
    if (frame === tick) return;
    tick = frame;
    for (const w of walkers) w(frame);
  };
  requestAnimationFrame(walk);

  const card = (c) => {
    const canvas = h("canvas", { role: "img", "aria-label": `${c.name} walking` });
    const names = h("span.faint");
    const { w, h: hh } = PREVIEW;
    void loadImage(fileUrl(`${folderOf(c.path)}/preview.png`)).then((image) => {
      const [frames, rows] = [Math.floor(image.width / w), Math.floor(image.height / hh)];
      // The bare body only shows while there's nothing to wear. Many stand closer together, so that all are in the picture.
      const first = rows > 1 ? 1 : 0;
      const shown = Math.min(rows - first, 6);
      const apart = Math.min(w - 20, Math.floor((WIDE - w) / Math.max(1, shown - 1)));
      [canvas.width, canvas.height] = [w + (shown - 1) * apart, hh];
      const ctx = canvas.getContext("2d");
      const step = (frame) => {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        for (let r = shown - 1; r >= 0; r--) ctx.drawImage(image, ((frame + r * 2) % frames) * w, (first + r) * hh, w, hh, r * apart, 0, w, hh);
      };
      step(0);
      walkers.add(step);
    }, () => canvas.replaceWith(empty({ icon: "person", text: "Open it and save it once to see it here." })));
    void api.read(c.path).then((file) => {
      const model = readProject(file.text);
      names.textContent = model.costumes.length ? model.costumes.map((x) => x.name).join(", ") : "No costumes yet";
    }).catch((e) => (names.textContent = e.message));
    return h(
      "article.character-card",
      { tabIndex: 0, role: "link", "aria-label": `Open ${c.name}`, onclick: () => open(c.path), onkeydown: (e) => e.key === "Enter" && e.target === e.currentTarget && open(c.path), oncontextmenu: (e) => cardMenu(e, c) },
      h("div.character-scene", null, canvas),
      h("div.row", null, h("div.grow", null, h("h3.cut", null, c.name), h("div.cut", null, names)), button({ icon: "more", kind: "quiet", title: `More for ${c.name}`, onclick: (e) => (e.stopPropagation(), cardMenu(e.currentTarget, c)) })),
    );
  };
  const cardMenu = (e, c) => menu(e, [
    { label: "Open", icon: "folder", run: () => open(c.path) },
    { label: "Rename...", icon: "edit", run: () => attempt(() => rename(c), "Couldn't rename it") },
    { label: "Copy to a new character...", icon: "copy", run: () => attempt(() => copy(c), "Couldn't copy it") },
    "-",
    { label: "Delete...", icon: "trash", danger: true, run: () => attempt(() => remove(c), "Couldn't delete it") },
  ]);
  async function copy(c) {
    const taken = new Set(catalog.characters.map((x) => idOf(x.path)));
    const id = await ask({ title: `Copy ${c.name}`, label: "File name", value: `${idOf(c.path)}_2`, yes: "Copy", tidy: fileId, check: (t) => taken.has(t) && "There is one with this name." });
    if (!id) return;
    const files = await api.list(folderOf(c.path), { deep: true });
    const writes = [];
    for (const { path } of files) {
      let { bytes } = await api.readBytes(path);
      if (path.endsWith("/character.json")) {
        // Its exports are the other one's files.
        const data = JSON.parse(new TextDecoder().decode(bytes));
        data.name = `${data.name} 2`;
        data.export = null;
        for (const x of data.costumes ?? []) delete x.export;
        bytes = new TextEncoder().encode(`${JSON.stringify(data, null, 1)}\n`);
      }
      writes.push({ path: path.replace(folderOf(c.path), `${CHARACTERS}/${id}`), content: bytes, isNew: true });
    }
    await api.writeAll(writes);
    toast("Copied.");
    await again();
  }
  async function rename(c) {
    const name = await ask({ title: `Rename ${c.name}`, label: "Name", value: c.name, yes: "Rename", help: `Its folder stays ${folderOf(c.path)}/.` });
    if (!name || name === c.name) return;
    await renameCharacter(c.path, name);
    await again();
  }
  async function remove(c) {
    if (!(await confirm({ title: `Delete ${c.name}?`, message: ["The whole folder goes, with every costume:", { list: [folderOf(c.path)] }, "A copy goes to the backups (.studio/backups). Sheets you exported stay in the game."], yes: "Delete", danger: true }))) return;
    await removeCharacter(c.path);
    toast(`${c.name} is deleted.`);
    await again();
  }

  const again = async () => {
    catalog = await api.catalog();
    draw();
  };
  const ways = [
    { icon: "pencil", title: "Blank", text: "Draw it all yourself. The frames the game asks for are ready, with a faint figure to draw over if you like.", from: "blank" },
    { icon: "image", title: "From a sheet of the game", text: "Take a copy of any sprite sheet apart, to change it or dress it.", from: "sheet" },
    { icon: "grid", title: "From a picture", text: "Cut your own PNG with even cells into frames. You can also drop one here.", from: "grid" },
    { icon: "person", title: "With the posable body", text: "Choose a build, colours and hair. A first version of every frame is drawn, to paint over.", from: undefined },
  ];
  const begins = h("div.begin", null, ways.map((w) => h("button.begin-way", { type: "button", onclick: () => begin(w.from) }, button({ icon: w.icon, title: w.title, kind: "quiet", tabIndex: -1 }).firstChild, h("b", null, w.title), h("span", null, w.text))));
  const draw = () => {
    walkers.clear();
    const all = catalog.characters;
    status.set("count", `${all.length} character${all.length === 1 ? "" : "s"}`);
    fill(cards, all.map(card));
    cards.hidden = !all.length;
  };
  draw();
  document.body.replaceChildren(
    topbar({ tool: "Character Creator" }).el,
    h("main.workspace.gallery-page", null, h("div.scroll", null, h("div.gallery-inner", null, h("h1", null, "Characters"), cards, h("h2", null, catalog.characters.length ? "Make another" : "Make your first character"), begins))),
    status.el,
  );
  dropPictures((file) => void begin("grid", file));
  onEvent("changed", ({ path }) => {
    if (!path.startsWith(`${CHARACTERS}/`)) return;
    if (path.endsWith(".png")) forgetImage(fileUrl(path));
    if (!path.endsWith("/character.json")) return;
    clearTimeout(openGallery.timer);
    openGallery.timer = setTimeout(() => void again(), 400);
  });
  if (sheet) void begin(sheet);
}
