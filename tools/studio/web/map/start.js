/** The first page: every map and level with a picture, and new ones. */

import { api, attempt, onEvent } from "/shared/api.js";
import { button, fill, h, icon, menu, statusbar, toast, topbar } from "/shared/ui.js";
import { fetchFile, isBuilt } from "/lib/map/index.js";
import { OWN_LIST, refreshKit } from "/lib/map/ownpieces.js";
import { theKit } from "./document.js";
import { copyMap, deleteMap, fromLevel, newMapDialog } from "./newmap.js";
import { Photographer } from "./pictures.js";
import "./icons.js";

const address = (path) => `${location.pathname}?file=${encodeURIComponent(path)}`;

export async function startPage() {
  document.title = "Map Builder - Studio";
  let catalog = await api.catalog();
  const photographer = new Photographer(catalog);
  const maps = h("div.maps");
  const levels = h("div.maps");
  const status = statusbar(["count", "-", "where"]);
  status.set("where", "Maps are kept in art/maps/ and built into assets/levels/");

  const make = () => attempt(() => newMapDialog(catalog), "Couldn't make the map");
  const actions = (entry) => [
    { label: "Open", icon: "folder", run: () => (location.href = address(entry.path)) },
    ...(entry.map
      ? [
        { label: "Copy to a new map...", icon: "copy", run: () => attempt(async () => (await copyMap(entry, catalog)) && (toast("Copied."), await again()), "Couldn't copy it") },
        "-",
        { label: "Delete...", icon: "trash", danger: true, run: () => attempt(async () => (await deleteMap(entry, catalog)) && (toast(`${entry.name} is deleted.`), await again()), "Couldn't delete it") },
      ]
      : [{ label: "Use as the start of a new map...", icon: "copy", run: () => fromLevel(entry.path) }]),
  ];
  const card = (entry) => {
    // Pictures are taken one after the other: a card without one yet shouldn't look as if something were missing.
    const shot = h("div.shot.waiting", null, h("span", null, "Taking its picture..."));
    const done = () => shot.classList.remove("waiting");
    void photographer.of(entry.path, entry.version).then((src) => (done(), shot.replaceChildren(h("img", { src, alt: "" }))), (e) => (done(), shot.replaceChildren(h("span.faint", { tip: e.message }, icon("warning"), "No picture"))));
    const people = entry.level?.npcs?.length ?? 0;
    const facts = [entry.level && `${entry.level.grid.size.join(" x ")} cells`, people && `${people} ${people === 1 ? "person" : "people"}`, entry.map && !entry.level && "Not built yet"].filter(Boolean).join(", ");
    return h("article.map-card", { oncontextmenu: (e) => menu(e, actions(entry)) },
      h("a.cover", { href: address(entry.path), "aria-label": `Open ${entry.name}` }), shot,
      h("div.words", null, h("div.grow", null, h("b.cut", null, entry.name), h("span.faint", null, facts)), button({ icon: "more", kind: "quiet", title: `More for ${entry.name}`, onclick: (e) => menu(e.currentTarget, actions(entry)) })));
  };
  const load = async () => {
    const [mapFiles, levelFiles, models] = await Promise.all([api.list("art/maps", { ext: [".map.json"], hash: true }).catch(() => []), api.list("assets/levels", { ext: [".level.ron", ".glb"], deep: true }), api.list("art/pieces/built", { ext: [".glb"], hash: true }).catch(() => [])]);
    // A map looks different too when the model of an own piece on it has changed.
    const pieces = models.length ? (await api.blender.look().catch(() => null))?.pieces ?? [] : [];
    const modelsOn = (id) => pieces.filter((p) => p.maps.includes(id)).map((p) => `+${models.find((m) => m.path.endsWith(`/${p.id}.glb`))?.hash.slice(0, 8) ?? ""}`).join("");
    const stamp = (path) => levelFiles.filter((f) => f.path.startsWith(`${path.slice(0, path.lastIndexOf("/"))}/`)).map((f) => `${f.size}.${Math.round(f.mtime)}`).join("-");
    const hash = new Map(mapFiles.map((f) => [f.path, f.hash]));
    const own = catalog.maps.map((m) => ({ ...m, map: true, version: `${hash.get(m.path) ?? ""}${modelsOn(m.id)}`, level: catalog.levels.find((l) => l.id === m.id) }));
    const ids = new Set(own.map((m) => m.id));
    const others = [];
    for (const l of catalog.levels) {
      // One whose map is gone isn't a Blender level, but it's shown rather than hidden.
      if (ids.has(l.id) && isBuilt((await api.read(l.path))?.text ?? "")) continue;
      others.push({ id: l.id, name: l.name, path: l.path, level: l, map: false, version: stamp(l.path) });
    }
    return { own, others };
  };
  const draw = async () => {
    const { own, others } = await load();
    fill(maps, [h("button.map-card.new", { type: "button", onclick: make }, h("div.shot", null, icon("plus")), h("div.words", null, h("div", null, h("b", null, "New map"), h("span.faint", null, "Meadow, valley, island, town...")))), ...own.map(card)]);
    fill(levels, others.map(card));
    second.hidden = !others.length;
    status.set("count", `${own.length} ${own.length === 1 ? "map" : "maps"}, ${others.length} Blender ${others.length === 1 ? "level" : "levels"}`);
  };
  const again = async () => {
    catalog = photographer.catalog = await api.catalog();
    await draw();
  };
  const second = h("section", null, h("h2", null, "Made in Blender"), h("p", null, "Their scenery stays as it is. Open one to change its people, monsters, warps and lamps."), levels);
  document.body.replaceChildren(
    topbar({ tool: "Map Builder", icon: "map" }).el,
    h("main.start", null, h("div.start-inner", null, h("div.start-head", null, h("div", null, h("h1", null, "Maps"), h("p", null, "Shape the ground, place houses and trees, add people, and walk through it in the game."))), maps, second)),
    status.el,
  );
  await draw();
  document.documentElement.dataset.ready = "true";
  let asking = 0;
  let models = false;
  onEvent("changed", ({ path }) => {
    if (path !== OWN_LIST && !/^art\/maps\/.*\.map\.json$|^assets\/levels\//.test(path)) return;
    models ||= path === OWN_LIST;
    clearTimeout(asking);
    asking = setTimeout(() => void attempt(async () => {
      // The pictures are taken with this page's kit.
      if (models) {
        models = false;
        const { added, changed, removed } = await refreshKit(await theKit(), fetchFile);
        photographer.forget([...added, ...changed, ...removed]);
      }
      await again();
    }, "Couldn't list the maps"), 600);
  });
}
