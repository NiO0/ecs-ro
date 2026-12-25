/** The cast: a gallery of everyone, and a page for each. */

import { ROLES } from "/lib/level.js";
import { button, empty, fields, fileId, fill, h, icon, itemList, menu, pick, section, split, toast, toolbar } from "/shared/ui.js";
import { attempt } from "/shared/api.js";
import { spritePreview } from "/shared/spritepreview.js";
import { copyModel, freeId, newModel, npcsOf, pathOf, strangers, whoIs } from "/lib/storybook/book.js";
import { findRefs, giveTalk, mentions } from "/lib/storybook/refs.js";
import { countWords } from "/lib/storybook/words.js";
import { app, refLink } from "./app.js";
import { brokenItems, describeBroken, repair } from "./broken.js";
import { face, lookOf, spriteFace } from "./faces.js";
import { choicesOf } from "./forms.js";
import { gameBox, fittedBox } from "./gamebox.js";
import { chooseFile, portraitFromFile, portraitFromSprite } from "./portraits.js";
import { exportDialog } from "./exporting.js";
import { story } from "./state.js";

/** What somebody says, everywhere: `{lines, words}`. */
function linesOf(id, model) {
  let lines = 0;
  let words = 0;
  for (const t of story.all("talk")) {
    const main = t.model.speaker ? t.model.speaker === id : model.dialogue === t.id;
    for (const n of t.model.nodes) {
      if (n.speaker ? n.speaker !== id : !main) continue;
      lines += n.say.length;
      words += countWords(n.say);
    }
  }
  return { lines, words };
}
const placesOf = (id) => [...npcsOf(story.book)].filter(({ npc }) => whoIs(story.book, npc) === id);

/** Makes a cast file of somebody who stands in a level, as they are there. */
function adopt({ npc }) {
  const id = freeId(story.book, "cast", fileId(npc.name));
  story.edit(`add ${npc.name} to the cast`, (book) => {
    const { name, sprite, head, hair, role, dialogue } = npc;
    book[pathOf("cast", id)] = newModel("cast", { name, sprite, head, hair, role, dialogue: story.get("talk", dialogue) ? dialogue : null }, story.sources);
  });
  return id;
}

export function castPage() {
  const gallery = h("div.gallery-page.scroll");
  const list = itemList({
    label: "Cast", search: "Search the cast",
    describe: ({ id, model, broken }) => broken ? describeBroken({ id, broken }) : ({ id, name: model.name || id, thumb: face(model, 24) }),
    onselect: (id, { broken }) => (broken ? repair(broken.path).then(drawList) : app.go("cast", { id })),
    onmenu: (e, { id, broken }) => !broken && menu(e, actions(id)),
    ondelete: ({ id, broken }) => !broken && app.remove("cast", id),
  });
  const main = h("div.scroll.sheet-pane");
  const panes = split({
    key: "story.cast",
    panes: [
      { id: "list", size: 232, min: 160, max: 420, content: h("div.panel", null, toolbar([button({ icon: "chevron-left", label: "Everyone", kind: "quiet", onclick: () => app.go("cast") }), "-", button({ icon: "plus", title: "New character", kind: "quiet", onclick: () => app.create("cast", { open: true }) })]), list) },
      { content: main },
    ],
  });
  const el = h("div.page");
  let shown = null;
  let sheet = null;
  const drawList = () => {
    list.items = [...story.all("cast"), ...brokenItems("cast")];
    list.selected = shown;
  };

  const actions = (id) => [
    { label: "Open", icon: "person", run: () => app.go("cast", { id }) },
    { label: "Duplicate", icon: "copy", run: () => app.duplicate("cast", id) },
    { label: "Rename the file...", icon: "edit", run: () => app.rename("cast", id) },
    { label: "Export their lines...", icon: "export", run: () => exportDialog({ what: "cast", id }) },
    "-",
    { label: "Delete...", icon: "trash", danger: true, run: () => app.remove("cast", id) },
  ];

  const card = ({ id, model }) => {
    const { words } = linesOf(id, model);
    const where = [...new Set(placesOf(id).map((p) => p.name))];
    return h(
      "button.cast-card",
      { type: "button", onclick: () => app.go("cast", { id }), oncontextmenu: (e) => menu(e, actions(id)) },
      h("div.cast-picture", null, model.portrait ? face(model, 112) : spriteFace(model, 112, { whole: true })),
      h("b", null, model.name || id),
      h("span.cast-title", null, model.title ?? "No title"),
      h("span.cast-facts", null, [where.join(", ") || "In no level yet", words ? `${words} words` : "says nothing"].join(" · ")),
    );
  };
  const drawGallery = () => {
    const cast = story.all("cast");
    const others = strangers(story.book);
    const unknown = others.filter((s) => !s.like);
    fill(
      gallery,
      h("header.page-head", null, h("div.grow", null, h("h1", null, "The cast"), h("p.dim", null, "Everyone who speaks, gives quests or matters to the story.")), button({ icon: "plus", label: "New character", kind: "primary big", onclick: () => app.create("cast", { open: true }) })),
      cast.length
        ? h("div.cast-grid", null, cast.map(card))
        : empty({ icon: "people", title: "Nobody is in the cast yet", text: "A character has a name, a title, a portrait and notes. Conversations name them as the speaker, and quests as the giver.", action: button({ label: "New character", icon: "plus", kind: "primary", onclick: () => app.create("cast", { open: true }) }) }),
      others.length > 0 &&
        h(
          "section.strangers",
          null,
          h("header.row", null, h("div.grow", null, h("h2", null, "In the levels, but not in the cast"), h("p.dim", null, "Add them to give them a title, a portrait and notes. The level stays as it is.")), unknown.length > 1 && button({ label: `Add all ${unknown.length}`, icon: "plus", onclick: () => story.history.join(`add ${unknown.length} people to the cast`, () => unknown.forEach(adopt)) })),
          h(
            "div.cast-grid",
            null,
            others.map((s) =>
              h(
                "div.cast-card.stranger",
                null,
                h("div.cast-picture", null, spriteFace(s.npc, 112, { whole: true })),
                h("b", null, s.npc.name),
                h("span.cast-title", null, s.npc.role ?? "No role"),
                h("span.cast-facts", null, `${s.name}${s.count > 1 ? `, ${s.count} times` : ""} · ${s.like ? `speaks as ${story.names.cast(s.like)}` : s.npc.dialogue}`),
                button({
                  label: "Add to the cast", icon: "plus",
                  onclick: () => {
                    const id = adopt(s);
                    toast(`${s.npc.name} is in the cast now.`, { action: { label: "Open", run: () => app.go("cast", { id }) } });
                  },
                }),
              ),
            ),
          ),
        ),
    );
  };

  return {
    el,
    show({ id }) {
      if (!id) {
        shown = null;
        fill(el, gallery);
        drawGallery();
        return;
      }
      if (shown !== id) {
        shown = id;
        sheet = characterSheet(id);
        fill(main, sheet.el);
        main.scrollTop = 0;
      }
      fill(el, panes);
      drawList();
      sheet.refresh();
    },
    refresh() {
      if (!shown) return drawGallery();
      drawList();
      sheet?.refresh();
    },
  };
}

/** One character's page. */
function characterSheet(id) {
  const path = pathOf("cast", id);
  const model = () => story.book[path];
  const bind = (label, key, as) => story.bind(path, label, (c) => c, key, as);
  const change = (label, edit) => story.change("cast", id, label, edit);
  const orNull = { read: (v) => v ?? "", write: (v) => v || null };

  // ---- The portrait
  const portrait = h("div.portrait-drop", { tip: "Drop a picture here" });
  const usePicture = (bytes) => {
    if (!bytes) return;
    story.edit(`give ${model().name} a portrait`, (book) => {
      let name = id;
      for (let n = 2; book[`assets/ui/portraits/${name}.png`] || story.disk.portraits?.some((p) => p.id === name); n++) name = `${id}_${n}`;
      book[path].portrait = story.addPortrait(book, name, bytes);
    });
  };
  const importFile = async (file) => file && usePicture(await attempt(() => portraitFromFile(file), "The picture can't be used"));
  for (const type of ["dragenter", "dragover"]) portrait.addEventListener(type, (e) => (e.preventDefault(), portrait.classList.add("over")));
  for (const type of ["dragleave", "drop"]) portrait.addEventListener(type, () => portrait.classList.remove("over"));
  portrait.addEventListener("drop", (e) => (e.preventDefault(), void importFile(e.dataTransfer.files[0])));
  const portraitField = fields.pick({ label: "Portrait", items: () => choicesOf("portrait"), none: "No portrait", bind: bind("change the portrait", "portrait") });
  const fromSprite = button({ label: "Make one from the sprite", icon: "dropper", onclick: async () => usePicture(await attempt(() => portraitFromSprite(model()), "The sprite can't be shown")) });

  // ---- The sprite
  const preview = spritePreview({ height: 236 });
  const noBody = h("div.no-body", null, "Choose a body to see them here.");
  const spriteOf = (ref) => story.catalog.sprites?.find((s) => s.ref === ref);
  const bodyField = fields.pick({
    label: "Body", items: () => choicesOf("body"), none: "No sprite", value: model().sprite,
    onchange: (ref) =>
      change("change the body", (c) => {
        c.sprite = ref;
        const body = spriteOf(ref);
        // A body drawn without a head needs one; the others mustn't have two.
        if (!body || !body.headless) c.head = null;
        else c.head ??= story.catalog.looks?.find((l) => l.head)?.head ?? story.catalog.heads?.[0]?.ref ?? null;
      }),
  });
  const headField = fields.pick({ label: "Head", items: () => choicesOf("heads"), none: "No head of its own", bind: bind("change the head", "head") });
  const hairField = fields.pick({
    label: "Hair", title: "Choose the hair", value: model().hair,
    items: () => Array.from({ length: spriteOf(model().head)?.rows ?? 1 }, (_, i) => ({ id: `hair ${i}`, ref: i, name: `Hair ${i}`, thumb: spriteFace({ ...model(), hair: i }, 72) })),
    onchange: (hair) => change("change the hair", (c) => (c.hair = hair)),
  });

  // ---- In the box
  const box = fittedBox(() => {
    const c = model();
    const talk = story.get("talk", c.dialogue);
    const first = talk?.nodes.find((n) => n.id === talk.start);
    return gameBox({ name: c.name || "?", title: c.title, portrait: story.portraitUrl(c.portrait), say: first?.say ?? ["..."], answers: ["Next"] });
  });

  const roleField = fields.select({ label: "Role", none: "None", options: story.catalog.roles?.map((r) => r.id) ?? ROLES, bind: bind("change the role", "role"), tip: "The sign over their head" });
  const talkField = fields.pick({
    label: "Conversation", items: () => choicesOf("talk"), none: "Nothing to say", asList: true, thumbs: false, bind: bind("change the conversation", "dialogue"), onopen: (talk) => app.go("talk", { id: talk }),
  });
  const newTalk = button({ label: "Write one", icon: "plus", onclick: async () => {
    const talk = await app.create("talk", { name: model().name, speaker: id });
    if (!talk) return;
    if (model().dialogue !== talk) change("give them the conversation", (c) => (c.dialogue = talk));
    app.go("talk", { id: talk });
  } });
  const speakerHint = h("div.hint", { hidden: true });
  const facts = h("div.row.wrap.facts");
  const where = h("div");
  const nameBox = fields.text({ bind: bind("rename", "name"), placeholder: "Their name", tip: "Name", check: (v) => !v.trim() && "Everyone needs a name." });
  nameBox.el.classList.add("big-name");
  const titleBox = fields.text({ bind: bind("change the title", "title", orNull), placeholder: "A title, such as Smith of the Test Field", tip: "Title" });

  const el = h(
    "div.sheet",
    null,
    h("header.sheet-head", null, portrait, h("div.grow", null, nameBox, titleBox, facts), h("div.row", { style: { alignSelf: "flex-start" } }, button({ icon: "copy", title: "Duplicate", kind: "quiet", onclick: () => app.duplicate("cast", id) }), button({ icon: "export", title: "Export their lines", kind: "quiet", onclick: () => exportDialog({ what: "cast", id }) }), button({ icon: "trash", title: "Delete", kind: "quiet danger", onclick: () => app.remove("cast", id) }))),
    h(
      "div.sheet-columns",
      null,
      h(
        "div",
        null,
        section("Looks", [preview, noBody, h("div", { style: { height: "10px" } }), bodyField, headField, hairField, h("div", { style: { height: "14px" } }), portraitField, h("div.row.wrap.portrait-actions", null, fromSprite, button({ label: "Import a picture...", icon: "upload", onclick: async () => importFile(await chooseFile()) }))], { fixed: true }),
      ),
      h(
        "div",
        null,
        section("In the story", [roleField, talkField, h("div.after-field", null, newTalk), speakerHint, h("div.box-stage", null, box)], { fixed: true }),
        section("Writers' notes", fields.text({ multiline: true, rows: 5, placeholder: "Who are they? How do they speak, what do they want, what do they hide?", bind: bind("change the notes", "notes") }), { fixed: true }),
        section("Where they appear", where, { fixed: true }),
      ),
    ),
  );

  /** Gives them a copy of the conversation they share with somebody, in which they speak themselves. */
  const copyTalk = (from) => {
    const talk = freeId(story.book, "talk", id);
    const places = placesOf(id).filter(({ npc }) => npc.dialogue === from);
    story.edit(`copy the conversation for ${model().name}`, (book) => {
      const copy = copyModel(book, pathOf("talk", from), story.sources);
      copy.speaker = id;
      book[pathOf("talk", talk)] = copy;
      book[path].dialogue = talk;
    });
    app.go("talk", { id: talk });
    const where = [...new Set(places.map((p) => p.name))].join(" and ");
    toast(`Made the conversation "${talk}".${where ? ` In ${where} they still have "${from}".` : ""}`, {
      time: 12000,
      action: where && { label: "Use the new one there", run: () => story.edit(`give ${model().name} the new conversation`, (book) => places.forEach((p) => giveTalk(book, p.path, p.npc.uid, talk))) },
    });
  };

  let look = "";
  const refresh = () => {
    const c = model();
    if (!c) return;
    const { lines, words } = linesOf(id, c);
    fill(facts, h("button.tag.tag-button", { type: "button", tip: "Rename the file, and every reference to it", onclick: () => app.rename("cast", id) }, icon("edit"), id), h("span.tag", null, words ? `${lines} lines, ${words} words` : "Says nothing yet"));
    const next = JSON.stringify([c.sprite, c.head, c.hair, c.portrait]);
    if (next !== look) {
      look = next;
      preview.el.hidden = !c.sprite;
      noBody.hidden = Boolean(c.sprite);
      if (c.sprite) preview.show(lookOf(c));
      fill(portrait, c.portrait ? face(c, 112) : c.sprite ? [spriteFace(c, 112), h("span.portrait-none", null, "No portrait")] : h("span.portrait-none", null, "Drop a picture here"));
      bodyField.value = c.sprite;
      hairField.value = c.hair;
      hairField.el.hidden = !c.head;
      headField.el.hidden = Boolean(c.sprite && spriteOf(c.sprite) && !spriteOf(c.sprite).headless && !c.head);
      fromSprite.disabled = !c.sprite;
    }
    const talk = story.get("talk", c.dialogue);
    newTalk.hidden = Boolean(talk);
    speakerHint.hidden = !talk || talk.speaker === id;
    const name = c.name || id;
    if (talk && talk.speaker === null) fill(speakerHint, icon("info"), h("span.grow", null, `"${c.dialogue}" doesn't say who speaks, so the game shows the name from the level, without the title and the portrait.`), button({ label: `Make ${name} its speaker`, onclick: () => story.change("talk", c.dialogue, `make ${name} the speaker`, (t) => (t.speaker = id)) }));
    else if (talk) fill(speakerHint, icon("info"), h("span.grow", null, `In "${c.dialogue}" the speaker is ${story.names.cast(talk.speaker)}, so the game shows that name, title and portrait.`), button({ label: `Copy it for ${name}`, title: "A conversation of their own, with the same words to begin with", onclick: () => copyTalk(c.dialogue) }));
    box.refresh();
    drawPlaces(c);
  };
  const drawPlaces = (c) => {
    const refs = findRefs(story.book, "cast", id);
    const own = c.dialogue && story.get("talk", c.dialogue) && !refs.some((r) => r.kind === "talk" && r.id === c.dialogue);
    const groups = [
      ["Levels", refs.filter((r) => r.kind === "level")],
      ["Conversations", [...(own ? [{ kind: "talk", id: c.dialogue, what: "has this conversation" }] : []), ...oncePer(refs.filter((r) => r.kind === "talk"))]],
      ["Quests", refs.filter((r) => r.kind === "quest")],
      ["Spoken of", mentions(story.book, c.name, c.dialogue).slice(0, 12)],
      ["Story board", refs.filter((r) => r.kind === "notes")],
    ].filter(([, list]) => list.length);
    const stands = groups[0]?.[0] === "Levels";
    fill(
      where,
      !stands && h("div.hint", null, icon("map"), h("span.grow", null, "They aren't in any level yet, so the player can't meet them."), button({ label: "Place them in a level...", onclick: place })),
      groups.map(([title, list]) => h("div.ref-group", null, h("h4", null, title), list.map((r) => refLink(r)))),
    );
  };
  /** Levels are the Map Builder's: it opens at the one that's chosen. */
  const place = async () => {
    const level = await pick({ title: `Where does ${model().name || id} stand?`, items: choicesOf("level"), asList: true, thumbs: false });
    // The Map Builder only knows what's saved.
    if (!level || (story.dirty && !(await story.save()))) return;
    app.openLevel(story.catalog.levels.find((l) => l.ref === level)?.id ?? level);
  };
  return { el, refresh };
}

/** One line for each conversation: the first place, and how many more. */
function oncePer(refs) {
  const byId = Map.groupBy(refs, (r) => r.id);
  return [...byId.values()].map((list) => (list.length > 1 ? { ...list[0], what: `${list[0].what}, and ${list.length - 1} more` } : list[0]));
}
