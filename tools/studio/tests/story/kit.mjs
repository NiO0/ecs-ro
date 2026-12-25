/**
 * Shared by the story tests: the project's real story as a book, the same as it once was, and a small one of our own.
 * The real one is the user's to change, so tests expect of it only what always holds: it opens, and is written back the same.
 */
import fs from "node:fs";
import path from "node:path";
import { Store } from "../../server/store.mjs";
import { Catalog } from "../../server/catalog.mjs";
import { Sources, kindOf, openBook } from "../../lib/storybook/book.js";
import { ROOT, makeProject, projectFiles, readText } from "../helpers.mjs";

export const REAL_FILES = [
  ...projectFiles("assets/npcs", ".dialogue.ron"),
  ...projectFiles("assets/story", ".cast.ron"),
  ...projectFiles("assets/story", ".quest.ron"),
  ...projectFiles("assets/levels", ".level.ron"),
  ...projectFiles("art/maps", ".map.json"),
  ...projectFiles("art/story", ".json"),
].filter((p) => kindOf(p));

export function realBook() {
  const sources = new Sources();
  const files = REAL_FILES.map((p) => ({ path: p, text: readText(p) }));
  return { files, sources, ...openBook(files, sources) };
}

/** The story as it was when these tests were written: `tests/story/fixtures/` looks like the project. Of the map there's only the beginning, without its ground. */
export const OLD = path.join(ROOT, "tools/studio/tests/story/fixtures");
const OLD_FILES = fs.readdirSync(OLD, { recursive: true }).map((f) => f.replaceAll("\\", "/")).filter((f) => kindOf(f)).sort();
export const oldText = (file) => fs.readFileSync(path.join(OLD, file), "utf8").replaceAll("\r\n", "\n");
export function oldBook() {
  const sources = new Sources();
  const files = OLD_FILES.map((p) => ({ path: p, text: oldText(p) }));
  return { files, sources, ...openBook(files, sources) };
}
/** A copy of the project (see `makeProject`) with that story in it. */
export function oldProject() {
  const project = makeProject();
  for (const file of REAL_FILES) fs.rmSync(path.join(project.root, file), { force: true });
  for (const file of OLD_FILES) {
    fs.mkdirSync(path.dirname(path.join(project.root, file)), { recursive: true });
    fs.writeFileSync(path.join(project.root, file), oldText(file));
  }
  return project;
}

const baker = `// Bakes. Her day starts at four.
(
    speaker: Some("mara"),
    start: "hello",
    starts: [
        (when: [QuestDone("bread")], node: "thanks"), // after the quest
    ],
    nodes: {
        // The first words.
        "hello": (
            say: ["Fresh bread!", "What will it be?"],
            then: Choices([
                (label: "A loaf, please.", to: "loaf"),
                (label: "Can I help?", to: "help", when: [Not(QuestStarted("bread")), Flag("met")]),
                (label: "Nothing.", to: "close"),
            ]),
        ),
        "loaf": (
            say: ["Here."],
            effects: [Give("jellopy", 2), SetFlag("met")],
            then: Next("hello"),
        ),
        "help": (
            speaker: Some("player"),
            say: ["I'll bring you flour."],
            effects: [StartQuest("bread")],
            then: End,
        ),
        "thanks": (
            say: ["Thank you, dear."],
            effects: [Exp(5, 2)],
            then: End,
        ),
    },
)
`;
export const SMALL = [
  { path: "assets/npcs/baker.dialogue.ron", text: baker },
  { path: "assets/story/mara.cast.ron", text: `// The baker.\n(\n    name: "Mara",\n    title: Some("Baker"),\n    sprite: "sprites/thief.sprite.ron",\n    dialogue: "baker",\n    notes: "Up at four.",\n)\n` },
  {
    path: "assets/story/bread.quest.ron",
    text: `(
    name: "Daily Bread",
    summary: "Mara needs flour.",
    giver: Some("mara"),
    steps: [
        (id: "find", text: "Find flour", goal: Collect("jellopy", 2)),
        (id: "bring", text: "Bring it to Mara", goal: Talk),
    ],
    rewards: [Exp(12, 4), Give("sword", 1)],
)
`,
  },
  {
    path: "art/story/story.json",
    text: `{
  "version": 1,
  "title": "Bread",
  "chapters": [
    { "id": "c1", "title": "Morning", "synopsis": "It begins.", "beats": [
      { "id": "b1", "title": "Flour", "text": "She has none.", "status": "draft", "links": [{ "kind": "quest", "id": "bread" }, { "kind": "cast", "id": "mara" }] }
    ] }
  ],
  "lore": [{ "id": "l1", "kind": "place", "title": "The oven", "text": "Older than the town.", "tags": ["town"], "links": [] }]
}
`,
  },
  { path: "art/story/layout.json", text: `{\n  "version": 1,\n  "talks": {\n    "baker": { "hello": [0, 0], "loaf": [300, 10] }\n  }\n}\n` },
];
export function smallBook() {
  const sources = new Sources();
  return { sources, files: SMALL, ...openBook(SMALL, sources) };
}

let catalog = null;
/** The real project's catalog, as the server builds it. */
export async function realCatalog() {
  if (!catalog) {
    const { readFile } = await import("node:fs/promises");
    const read = (dir) => (name) => readFile(path.join(ROOT, dir, name)).catch(() => null);
    catalog = await new Catalog(new Store(ROOT), { kit: read("tools/levels"), source: read("") }).build();
  }
  return catalog;
}
