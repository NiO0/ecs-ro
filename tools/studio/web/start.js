/** The start page: the three tools, what was worked on last, and whether all content fits together. */

import { api, attempt, onEvent } from "./shared/api.js";
import { checkContent, checkResult, playControl } from "./shared/play.js";
import { characterScene, mapScene, storyScene } from "./startscenes.js";
import { banner, button, empty, fields, fill, h, icon, remember, toast } from "./shared/ui.js";

const TOOLS = [
  { id: "map", name: "Map Builder", text: "Shape the ground, place buildings and people, then walk through it in the game.", scene: mapScene },
  { id: "story", name: "Story", text: "Give the cast their words: conversations, choices and quests.", scene: storyScene },
  { id: "character", name: "Character Creator", text: "Draw a body and how it moves, then dress copies in costumes and armour.", scene: characterScene },
];

/** Which tool opens a file, its icon, and what it's called in the list. A tool opens what its address names: /story/?file=... */
const KINDS = [
  { end: ".level.ron", tool: "map", icon: "map", list: "levels" },
  { end: ".map.json", tool: "map", icon: "map", list: "maps" },
  { end: ".dialogue.ron", tool: "story", icon: "speech", list: "dialogues" },
  { end: ".cast.ron", tool: "story", icon: "person", list: "cast" },
  { end: ".quest.ron", tool: "story", icon: "quest", list: "quests" },
  { end: "art/story/story.json", tool: "story", icon: "book" },
  { end: "/character.json", tool: "character", icon: "shirt", list: "characters" },
  { end: ".sprite.ron", tool: "character", icon: "image", list: "sprites" },
];
const kindOf = (path) => KINDS.find((k) => path.endsWith(k.end));

const [studio, catalog] = await Promise.all([api.studio(), api.catalog()]).catch((e) => {
  document.body.append(h("div.page", null, empty({ icon: "warning", title: "Studio can't start", text: e.message })));
  throw e;
});
const linkTo = (path) => {
  const kind = kindOf(path);
  return kind && studio.tools[kind.tool] ? `/${kind.tool}/?file=${encodeURIComponent(path)}` : null;
};

// ---- The tools --------------------------------------------------------------------------------------

const count = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const COUNTS = {
  map: () => count(catalog.levels.length, "level") + (catalog.maps.length ? `, ${count(catalog.maps.length, "map")} made here` : ""),
  story: () => [count(catalog.cast.length, "person", "people"), count(catalog.dialogues.length, "conversation"), count(catalog.quests.length, "quest")].join(", "),
  character: () => (catalog.characters.length ? count(catalog.characters.length, "character") : "No characters made here yet"),
};

const cards = TOOLS.map(({ id, name, text, scene }) => {
  const ready = studio.tools[id];
  const canvas = h("canvas", { "aria-hidden": "true" });
  attempt(() => scene(canvas, catalog)).catch(() => {});
  return h(
    ready ? "a.tool" : "div.tool.coming",
    ready ? { href: `/${id}/` } : null,
    canvas,
    h("div.words", null, h("h2", null, name, !ready && h("span.tag", null, "Coming")), h("p", null, text), h("p.count", null, COUNTS[id]())),
  );
});

// ---- Playing ----------------------------------------------------------------------------------------

const levels = catalog.levels.filter((l) => !l.error);
const lastLevel = remember.get("start.level");
const level = fields.select({
  options: levels.map((l) => ({ value: l.ref, label: l.name })),
  value: levels.some((l) => l.ref === lastLevel) ? lastLevel : (levels[0]?.ref ?? null),
  tip: "Level to play",
  onchange: (ref) => remember.set("start.level", ref),
});
const play = levels.length > 0 && h("div.play", null, level, playControl({ request: () => ({ level: level.value }), kind: "primary" }));

// ---- What was worked on last ---------------------------------------------------------------------------

const ago = (time) => {
  const minutes = Math.round((Date.now() - time) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return count(minutes, "minute") + " ago";
  if (minutes < 24 * 60) return count(Math.round(minutes / 60), "hour") + " ago";
  if (minutes < 7 * 24 * 60) return count(Math.round(minutes / 60 / 24), "day") + " ago";
  return new Date(time).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
};
const recent = h("div");
async function showRecent() {
  const ext = KINDS.map((k) => k.end.split("/").at(-1));
  const lists = await Promise.all(["assets", "art"].map((dir) => api.list(dir, { ext, deep: true })));
  const files = lists.flat().filter((f) => kindOf(f.path)).sort((a, b) => b.mtime - a.mtime).slice(0, 9);
  fill(
    recent,
    files.map(({ path, mtime }) => {
      const kind = kindOf(path);
      const href = linkTo(path);
      const name = catalog[kind.list]?.find((e) => e.path === path)?.name ?? path.split("/").at(-1);
      return h(href ? "a.recent" : "div.recent", { href }, icon(kind.icon), h("span.cut", { style: { flex: "none", maxWidth: "50%" } }, name), h("span.path.cut", null, path), h("time", { dateTime: new Date(mtime).toISOString() }, ago(mtime)));
    }),
    !files.length && h("p.dim", { style: { padding: "0 8px 8px" } }, "Nothing yet."),
  );
}

// ---- Whether it all fits together -------------------------------------------------------------------------

const result = h("div.result", { "aria-live": "polite" }, h("p.dim", null, "Looking..."));
const onopen = (problem) => {
  const href = linkTo(problem.file);
  if (href) location.href = href;
  else attempt(async () => {
    await navigator.clipboard.writeText(problem.file);
    toast(`Copied "${problem.file}".`, { kind: "info" });
  });
};
/** Studio's own check takes a moment and runs by itself; the button also asks the game. */
const quickCheck = async () => fill(result, checkResult({ ...(await api.check()), notes: [] }, { onopen }));
const checkButton = button({
  label: "Check content",
  icon: "check",
  title: "Also asks the game itself, if it's built",
  onclick: () => attempt(async () => fill(result, checkResult(await checkContent(), { onopen })), "The check didn't work"),
});

// ---- The page -------------------------------------------------------------------------------------------

const offline = h("div");
document.body.append(
  offline,
  h(
    "div.page",
    null,
    h("header.head", null, icon("studio", "mark"), h("div", null, h("h1", null, "Studio"), h("p", null, `Tools for making ${studio.name}`)), play),
    h("main", null, h("div.tools", null, cards), h("div.below", null, h("section.box", null, h("header", null, h("h2", null, "Worked on last")), recent), h("section.box", null, h("header", null, h("h2", null, "Does it all fit together?"), checkButton), result))),
  ),
);
for (const e of catalog.notes) toast(e, { kind: "warning" });

let timer = 0;
const refresh = () => {
  clearTimeout(timer);
  timer = setTimeout(() => attempt(() => Promise.all([showRecent(), quickCheck()])), 300);
};
onEvent("changed", ({ path }) => /\.(ron|json)$/.test(path) && refresh());
onEvent("reset", refresh);
onEvent("connection", ({ ok }) => fill(offline, !ok && banner("Studio's server has stopped. Start it again with studio.cmd; this page comes back by itself.", { kind: "bad" })));
await attempt(() => Promise.all([showRecent(), quickCheck()]), "Couldn't look at the content");
document.documentElement.dataset.ready = "true"; // for the browser tests
