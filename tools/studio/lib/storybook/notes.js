/**
 * What only the writers and Studio read (the game ignores `art/`):
 *
 * - `art/story/story.json`: the story board.
 *   `{version, title, chapters: [{id, title, synopsis, beats: [{id, title, text, status, links}]}],
 *     lore: [{id, kind, title, text, tags, links}]}`, where a link is `{kind: "cast" | "quest" | "talk" | "level", id}`.
 * - `art/story/layout.json`: where the person put the nodes of a conversation:
 *   `{version, talks: {healer: {hello: [x, y], "#start": [x, y]}}}`. One that isn't in it is laid out by itself.
 *
 * Fields that Studio doesn't know are kept.
 */

export const STORY_PATH = "art/story/story.json";
export const LAYOUT_PATH = "art/story/layout.json";
/** The key of the card that says where the talk opens, among a conversation's places. */
export const START_CARD = "#start";

/** How far a beat is. */
export const STATUSES = [
  { id: "idea", name: "Idea", help: "A thought to come back to" },
  { id: "draft", name: "Draft", help: "Being written" },
  { id: "done", name: "Done", help: "It's in the game" },
];
/** What a lore entry is about. */
export const LORE_KINDS = [
  { id: "place", name: "Places", one: "Place", icon: "map" },
  { id: "faction", name: "Factions", one: "Faction", icon: "people" },
  { id: "history", name: "History", one: "History", icon: "book" },
  { id: "item", name: "Items", one: "Item", icon: "bag" },
  { id: "other", name: "Other", one: "Other", icon: "star" },
];
export const LINK_KINDS = ["cast", "quest", "talk", "level"];

/** An id for a chapter, a beat or a lore entry. */
export const noteId = () => Math.random().toString(36).slice(2, 9);

export const newChapter = (fields = {}) => ({ id: noteId(), title: "", synopsis: "", beats: [], ...fields });
export const newBeat = (fields = {}) => ({ id: noteId(), title: "", text: "", status: "idea", links: [], ...fields });
export const newLore = (fields = {}) => ({ id: noteId(), kind: "place", title: "", text: "", tags: [], links: [], ...fields });
export const emptyNotes = () => ({ version: 1, title: "", chapters: [], lore: [] });

// What isn't there is filled in. What's something else than it should be isn't thrown away: the file can't be read then.
const wrong = (name, what) => {
  throw new SyntaxError(`"${name}" should be ${what}`);
};
const text = (v, name = "text") => (typeof v === "string" ? v : v == null ? "" : typeof v === "object" ? wrong(name, 'text in " "') : String(v));
const list = (v, name = "links") => (Array.isArray(v) ? v : v == null ? [] : wrong(name, "a list in [ ]"));
const things = (v, name) => list(v, name).map((e) => (typeof e === "object" && e !== null && !Array.isArray(e) ? e : wrong(name, "a list of objects in { }")));
const links = (v) => list(v).filter((l) => LINK_KINDS.includes(l?.kind) && typeof l.id === "string");

function object(source) {
  const value = JSON.parse(source);
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new SyntaxError("the whole file should be an object in { }");
  return value;
}

/** Opens `story.json`. What's missing or of the wrong kind is filled in. */
export function openNotes(source) {
  const raw = object(source);
  const model = {
    ...raw,
    version: 1,
    title: text(raw.title, "title"),
    chapters: things(raw.chapters, "chapters").map((c) => ({
      ...newChapter(c),
      title: text(c.title, "title"),
      synopsis: text(c.synopsis, "synopsis"),
      beats: things(c.beats, "beats").map((b) => ({ ...newBeat(b), title: text(b.title, "title"), text: text(b.text), status: STATUSES.some((s) => s.id === b.status) ? b.status : "idea", links: links(b.links) })),
    })),
    lore: things(raw.lore, "lore").map((l) => ({ ...newLore(l), title: text(l.title, "title"), text: text(l.text), kind: LORE_KINDS.some((k) => k.id === l.kind) ? l.kind : "other", tags: list(l.tags, "tags").filter((t) => typeof t === "string"), links: links(l.links) })),
  };
  return { text: source, model };
}

/** JSON with short lists of plain things on one line, so a change shows as few lines in a diff. */
export function tidyJson(value, indent = "") {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  const inline = JSON.stringify(value);
  const flat = Object.values(value).every((v) => v === null || typeof v !== "object" || (Array.isArray(v) ? v.length === 0 : false));
  const oneLine = () => (Array.isArray(value) ? `[${value.map((v) => tidyJson(v)).join(", ")}]` : `{ ${Object.entries(value).map(([k, v]) => `${JSON.stringify(k)}: ${tidyJson(v)}`).join(", ")} }`);
  if (!Object.keys(value).length) return Array.isArray(value) ? "[]" : "{}";
  if (flat && inline.length < 90) return oneLine();
  const inner = `${indent}  `;
  const lines = Array.isArray(value) ? value.map((v) => inner + tidyJson(v, inner)) : Object.entries(value).filter(([, v]) => v !== undefined).map(([k, v]) => `${inner}${JSON.stringify(k)}: ${tidyJson(v, inner)}`);
  const [open, close] = Array.isArray(value) ? "[]" : "{}";
  return `${open}\n${lines.join(",\n")}\n${indent}${close}`;
}
export const writeNotes = (model) => `${tidyJson(model)}\n`;

export const emptyLayout = () => ({ version: 1, talks: {} });

export function openLayout(source) {
  const raw = object(source);
  const talks = {};
  for (const [id, places] of Object.entries(raw.talks ?? {})) {
    const good = Object.entries(places ?? {}).filter(([, at]) => Array.isArray(at) && at.length === 2 && at.every(Number.isFinite));
    if (good.length) talks[id] = Object.fromEntries(good);
  }
  return { text: source, model: { ...raw, version: 1, talks } };
}

/** Sorted, so that two people's changes meet in different lines. */
export function writeLayout({ talks, ...rest }) {
  const sorted = (o) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => (a < b ? -1 : 1)));
  return `${tidyJson({ ...rest, talks: sorted(Object.fromEntries(Object.entries(talks).map(([id, places]) => [id, sorted(places)]))) })}\n`;
}
