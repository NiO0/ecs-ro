/** "New map": choosing how it begins, its name and size. It's saved and built at once, so that it's a file from the start. */

import { FileSet, api, attempt } from "/shared/api.js";
import { dialog, fields, fileId, fill, h, icon, loadImage } from "/shared/ui.js";
import { LEVEL_LISTS, MAX_SIDE, goodId, isBuilt, levelGlbPath, levelPath, newMap, parseMap } from "/lib/map/index.js";
import { MapDoc, theKit } from "./document.js";
import { TEMPLATES, fromTemplate } from "./templates.js";

/** Where the copy of a level's scenery is kept, next to the map that stands on it. */
const sceneryPath = (id) => `art/maps/${id}.scenery.glb`;

/** Names that maps and levels have already. */
const taken = (catalog) => new Set([...catalog.maps, ...catalog.levels].map((x) => x.id));
const freeId = (used, base) => {
  for (let n = 1; ; n++) if (!used.has(n === 1 ? base : `${base}_${n}`)) return n === 1 ? base : `${base}_${n}`;
};

/** A name with what its files will be called. `own`: what they're called now, which is fine too. */
function nameFields(catalog, value, own = null) {
  const used = taken(catalog);
  used.delete(own);
  const now = { name: value };
  const id = () => fileId(now.name);
  const where = h("div.field-help");
  const wrong = () => (!id() ? "Give it a name first." : used.has(id()) ? `There is already a map or level called "${id()}".` : goodId(id()) ? "" : "Use letters and numbers.");
  const show = () => (where.textContent = !id() ? "Its files are called after it." : wrong() || `Its files: ${id()}.map.json and ${id()}.level.ron`);
  const input = fields.text({ label: "Name", value, placeholder: "What is it called?", onchange: (v) => ((now.name = v), input.error(null), show()) });
  input.el.append(where);
  show();
  return {
    el: input.el,
    check: () => {
      if (!wrong()) return true;
      input.error(wrong());
      input.el.querySelector("input").focus();
      return false;
    },
    suggest: (name) => {
      now.name = name;
      input.value = name;
      show();
    },
    get name() {
      return now.name.trim();
    },
    get id() {
      return id();
    },
  };
}

/** Saves a new map and opens it. */
async function begin(map, catalog, more = {}) {
  const doc = await MapDoc.create(map, more);
  const outcome = await doc.save(catalog);
  doc.close();
  if (!outcome.saved) return;
  location.href = `${location.pathname}?file=${encodeURIComponent(doc.path)}`;
}

const musicOf = (catalog, id) => catalog.music.find((m) => m.id === id)?.ref ?? null;

function shapeCard(t, choose) {
  const shot = h("div.shot", null, icon(t.icon));
  loadImage(`/map/pictures/${t.id}.webp`).then((image) => shot.replaceChildren(h("img", { src: image.src, alt: "" })), () => {});
  return h("button.shape", { type: "button", role: "radio", dataset: { id: t.id }, onclick: () => choose(t.id), ondblclick: (e) => e.currentTarget.closest("dialog").querySelector("footer .primary").click() }, shot, h("span.words", null, h("b", null, t.name), t.text));
}

/** For a map that has nothing on it yet. @param {[number, number]} size its cells @returns {Promise<object | null>} one of the templates */
export async function chooseShape(size) {
  const some = TEMPLATES.filter((t) => t.id !== "empty");
  let now = some[0];
  const note = h("p.note");
  const cards = h("div.shapes", { role: "radiogroup", "aria-label": "How it begins" });
  const choose = (id) => {
    now = some.find((t) => t.id === id);
    for (const c of cards.children) c.setAttribute("aria-checked", String(c.dataset.id === id));
    const next = size.map((n, i) => Math.max(n, now.least[i]));
    note.textContent = String(next) === String(size) ? "It's made to fit this map's size. Undo takes it back." : `The map grows from ${size.join(" x ")} to ${next.join(" x ")} cells for it. Undo takes it back.`;
  };
  fill(cards, some.map((t) => shapeCard(t, choose)));
  choose(now.id);
  const yes = await dialog({ title: "Begin with a ready landscape", width: 780, class: "newmap", content: h("div.stack", null, cards, note), buttons: [{ label: "Cancel" }, { label: "Use it", value: true, kind: "primary" }] });
  return yes ? now : null;
}

/** @param {object} catalog the studio's */
export async function newMapDialog(catalog) {
  const kit = await theKit();
  const now = { template: "meadow", size: [...TEMPLATES[0].size], ground: "grass", seed: 7 };
  const used = taken(catalog);
  const suggestion = (name) => {
    const id = fileId(name);
    const free = freeId(used, id);
    return free === id ? name : `${name} ${free.slice(id.length + 1)}`;
  };
  const names = nameFields(catalog, suggestion("New meadow"));
  let named = false;
  names.el.addEventListener("input", () => (named = true));

  const cards = h("div.shapes", { role: "radiogroup", "aria-label": "How it begins" });
  const size = fields.numbers({ label: "Size", names: ["x", "z"], value: now.size, min: 8, max: MAX_SIDE, step: 1, int: true, help: "In cells. It can be changed later.", onchange: (v) => ((now.size = v), (sizes.value = kind()), note()) });
  const PRESETS = { small: 0.8, middle: 1, large: 1.5, huge: 2.2 };
  const template = () => TEMPLATES.find((t) => t.id === now.template);
  const sized = (name) => template().size.map((n, i) => Math.min(MAX_SIDE, Math.max(template().least[i], 2 * Math.round((n * PRESETS[name]) / 2))));
  const kind = () => Object.keys(PRESETS).find((name) => String(sized(name)) === String(now.size)) ?? null;
  const sizes = fields.choice({ label: "", options: [{ value: "small", label: "Small" }, { value: "middle", label: "Middle" }, { value: "large", label: "Large" }, { value: "huge", label: "Huge" }], value: "middle", onchange: (name) => ((now.size = sized(name)), (size.value = now.size), note()) });
  const ground = fields.pick({
    label: "Ground", title: "What lies on the ground", value: now.ground, items: kit.catalog.grounds.map((g) => ({ id: g.id, name: g.name, thumb: { src: g.texture.replace(/^tools\/studio\/kit\//, "/kit/"), rect: [0, 0, 64, 64] } })),
    onchange: (v) => (now.ground = v),
  });
  const words = h("p.note");
  const wrong = h("div.field-error", { role: "alert" });
  const tooSmall = () => now.size.some((n, i) => n < template().least[i]);
  const note = () => {
    const { least, name } = template();
    wrong.textContent = tooSmall() ? `${name} needs at least ${least[0]} x ${least[1]} cells.` : "";
    words.textContent = `${template().text} Ten cells are about as far as ${now.size[0] * now.size[1] > 6000 ? "a player walks in two seconds; big maps take longer to build" : "a player walks in two seconds"}.`;
  };
  const show = () => {
    for (const c of cards.children) c.setAttribute("aria-checked", String(c.dataset.id === now.template));
    sizes.value = kind();
    size.value = now.size;
    note();
  };
  const choose = (id) => {
    now.template = id;
    now.size = [...template().size];
    if (!named) names.suggest(suggestion(`New ${({ meadow: "meadow", valley: "valley", plateau: "plateau", island: "island", town: "town", empty: "map" })[id]}`));
    show();
  };
  fill(cards, TEMPLATES.map((t) => shapeCard(t, choose)));
  show();
  const yes = await dialog({
    title: "New map", width: 960, class: "newmap",
    content: h("div.newmap-body", null, cards, h("div.stack", null, names.el, sizes.el, size.el, wrong, ground.el, words)),
    buttons: [{ label: "Cancel" }, { label: "Make the map", value: true, kind: "primary", check: () => names.check() && !tooSmall() }],
  });
  if (!yes) return;
  await attempt(async () => {
    const map = fromTemplate(now.template, { id: names.id, name: names.name, size: now.size, ground: now.ground, music: musicOf(catalog, "meadow"), indoor_music: musicOf(catalog, "inn") }, kit);
    await working("Making the map...", () => begin(map, catalog));
  }, "Couldn't make the map");
}

/** Shows that something takes a moment. */
async function working(text, run) {
  const el = h("div.loading.over", { role: "status" }, h("div", null, text));
  document.body.append(el);
  try {
    return await run();
  } finally {
    el.remove();
  }
}

/**
 * Makes a new map that stands on a copy of a level's scenery. The level itself isn't touched.
 * @param {MapDoc | string} from an open level, or the path of one
 */
export async function fromLevel(from) {
  const catalog = await api.catalog();
  const path = typeof from === "string" ? from : from.path;
  const level = catalog.levels.find((l) => l.path === path);
  const names = nameFields(catalog, `${level?.name ?? "Level"} 2`);
  const now = { people: false };
  const yes = await dialog({
    title: `A new map from ${level?.name ?? "this level"}`, width: 460,
    content: h("div.stack", null,
      h("p", null, "Its ground and buildings come along as they are, in a copy of their own. You can put the kit's pieces, people and anything else on them. The level itself isn't changed."),
      names.el, fields.checkbox({ text: "Its people, monsters and warps too", value: false, onchange: (v) => (now.people = v) }).el),
    buttons: [{ label: "Cancel" }, { label: "Make the map", value: true, kind: "primary", check: names.check }],
  });
  if (!yes) return;
  await attempt(() => working("Copying the scenery...", async () => {
    const doc = await MapDoc.glance(path);
    const source = doc.map;
    const map = newMap({
      id: names.id, name: names.name, size: source.grid.size, min: source.grid.min, border: 0, terrain: false, scenery: sceneryPath(names.id),
      max_step: source.max_step, music: source.music, indoor_music: source.indoor_music, player_spawn: source.player_spawn,
      notes: `Made from the scenery of ${path}.`,
    });
    // Lamps and rooms belong to the buildings.
    for (const list of now.people ? LEVEL_LISTS : ["lamps", "interiors"]) map[list] = structuredClone(source[list]).map(({ uid, ...thing }) => thing);
    await begin(map, catalog, { scenery: doc.scenery });
  }), "Couldn't make the map");
}

/** The open map as it would be under another name, with the scenery it stands on. */
async function under(doc, { id, name }) {
  const map = Object.assign(parseMap(doc.text()), { id, name });
  const own = map.scenery === sceneryPath(doc.id);
  if (own) map.scenery = sceneryPath(id);
  for (const warp of map.warps) if (warp.to === doc.ref) warp.to = levelPath(id).replace(/^assets\//, "");
  return MapDoc.create(map, { scenery: own ? doc.scenery : null });
}

/** Saves the open map as another one. @returns {Promise<string | null>} the new file */
export async function saveAs(doc, catalog) {
  const names = nameFields(catalog, `${doc.map.name} 2`);
  const yes = await dialog({
    title: "Save as a new map", width: 440,
    message: doc.history.dirty ? `What you changed since the last save goes into the new map. ${doc.map.name} stays as it was saved.` : `${doc.map.name} stays as it is.`,
    content: names.el, buttons: [{ label: "Cancel" }, { label: "Save", value: true, kind: "primary", check: names.check }],
  });
  if (!yes) return null;
  return working("Saving...", async () => {
    const next = await under(doc, names);
    try {
      return (await next.save(catalog)).saved ? next.path : null;
    } finally {
      next.close();
    }
  });
}

/** Texts of the game's content and of maps that name a level. @returns {Promise<{path: string, text: string}[]>} */
async function leadingTo(ref) {
  const files = [...(await api.list("assets", { ext: [".ron"], deep: true })), ...(await api.list("art/maps", { ext: [".map.json"] }).catch(() => []))];
  const texts = await Promise.all(files.map((f) => api.read(f.path)));
  return texts.filter((f) => f?.text.includes(`"${ref}"`));
}

/**
 * Gives the open map another name and its files too, all or nothing; warps, conversations and quests that lead here follow it.
 * @returns {Promise<string | null>} its file now, or null if nothing was renamed
 */
export async function renameMap(doc, catalog) {
  const names = nameFields(catalog, doc.map.name, doc.id);
  const old = { map: doc.path, level: levelPath(doc.id), glb: levelGlbPath(doc.id), scenery: sceneryPath(doc.id) };
  const found = (await leadingTo(doc.ref)).filter((f) => f.path !== old.map && f.path !== old.level);
  const yes = await dialog({
    title: "Rename the map", width: 460,
    content: h("div.stack", null, names.el, found.length > 0 && h("div.note", null, "These lead here, and will know the new name:", h("ul", null, found.map((f) => h("li", null, f.path)))), doc.history.dirty && h("p.note", null, "Your changes are saved with it.")),
    buttons: [{ label: "Cancel" }, { label: "Rename", value: true, kind: "primary", check: names.check }],
  });
  if (!yes) return null;
  if (names.id === doc.id) {
    if (names.name !== doc.map.name) doc.change("rename the level", (m) => void (m.name = names.name));
    return null;
  }
  return working("Renaming...", async () => {
    const next = await under(doc, names);
    const { files } = next;
    try {
      const contents = {};
      for (const { path } of found) contents[path] = (await files.read(path)).replaceAll(`"${doc.ref}"`, `"${next.ref}"`);
      // Its own files go, unless something else changed them since: then it's asked.
      for (const path of [old.map, ...(doc.foreign ? [] : [old.level, old.glb]), ...(next.scenery ? [old.scenery] : [])]) {
        if (doc.files.has(path)) files.versions.set(path, doc.files.versions.get(path));
        else await files.readBytes(path);
        contents[path] = null;
      }
      next.extra = { ...next.extra, ...contents };
      const { saved, problems = [] } = await next.save(catalog, { whole: true });
      const wrong = problems.filter((p) => p.severity === "error");
      if (!saved && wrong.length) throw new Error(`The map has ${wrong.length === 1 ? "a problem" : `${wrong.length} problems`} to fix first: ${wrong[0].message}`);
      return saved ? next.path : null;
    } finally {
      next.close();
    }
  });
}

/** Copies a map under another name. @param {{path: string, name: string}} entry */
export async function copyMap(entry, catalog) {
  const names = nameFields(catalog, `${entry.name} 2`);
  const yes = await dialog({ title: `Copy ${entry.name}`, width: 420, content: names.el, buttons: [{ label: "Cancel" }, { label: "Copy", value: true, kind: "primary", check: names.check }] });
  if (!yes) return false;
  const doc = await MapDoc.glance(entry.path);
  const map = Object.assign(doc.map, { id: names.id, name: names.name });
  const { scenery } = doc;
  if (map.scenery?.startsWith("art/maps/")) map.scenery = sceneryPath(names.id);
  const copy = await MapDoc.create(map, { scenery: map.scenery ? scenery : null });
  const { saved } = await copy.save(catalog);
  copy.close();
  return saved;
}

/** What a file is called: a map or level by its name. */
const placeName = (catalog, path) => [...catalog.maps, ...catalog.levels].find((l) => l.path === path || path.startsWith(`assets/levels/${l.id}/`))?.name ?? path;
const listed = (names) => (names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`);

/** Deletes a map with the level it was built into. @returns {Promise<boolean>} */
export async function deleteMap(entry, catalog) {
  const level = catalog.levels.find((l) => l.id === entry.id);
  const files = new FileSet();
  try {
    const text = await files.read(entry.path);
    if (text === null) return true;
    const gone = { [entry.path]: null };
    if (await files.readBytes(sceneryPath(entry.id))) gone[sceneryPath(entry.id)] = null;
    const built = level && (await files.read(levelPath(entry.id)));
    if (built && isBuilt(built)) {
      gone[levelPath(entry.id)] = null;
      if (await files.readBytes(levelGlbPath(entry.id))) gone[levelGlbPath(entry.id)] = null;
    }
    const leading = [...new Set((await leadingTo(levelPath(entry.id).replace(/^assets\//, ""))).filter((f) => f.path !== entry.path && f.path !== levelPath(entry.id)).map(({ path }) => placeName(catalog, path)))];
    const yes = await dialog({
      title: `Delete ${entry.name}?`, icon: "warning",
      message: [
        ...(leading.length ? [h("div.own-line.warn", null, icon("warning"), h("div", null, h("b", null, "Other places lead here"), h("p", null, `${listed(leading)} ${leading.length > 1 ? "lead" : "leads"} to this map, and would lead nowhere without it.`)))] : []),
        "These files go. A copy goes to the backups (.studio/backups).", { list: Object.keys(gone) },
      ],
      buttons: [{ label: "Cancel" }, { label: "Delete", value: true, kind: "primary danger" }],
    });
    return Boolean(yes) && (await files.save(gone)).saved;
  } finally {
    files.close();
  }
}
