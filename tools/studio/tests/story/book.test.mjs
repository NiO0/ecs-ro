/** The story as one document: opening, writing back, references, renaming, checks, search and export. */
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { Sources, all, catalogOf, copyModel, freeId, freeNodeId, get, kindOf, newModel, openBook, pathOf, strangers, whoIs, writeFile } from "../../lib/storybook/book.js";
import { badId, findRefs, forget, giveTalk, mentions, needs, rename, renameChanges } from "../../lib/storybook/refs.js";
import { flagsOf, problemsOf, questChecks, unreadParts } from "../../lib/storybook/problems.js";
import { countWords, namesOf, sayCondition, sayEffect, sayGoal, wordsOf } from "../../lib/storybook/words.js";
import { excerpt, indexOf, search } from "../../lib/storybook/search.js";
import { exportText, plainOf } from "../../lib/storybook/export.js";
import { openMapPeople } from "../../lib/storybook/mappeople.js";
import { openLayout, openNotes, writeLayout, writeNotes } from "../../lib/storybook/notes.js";
import { changedLines } from "../helpers.mjs";
import { REAL_FILES, oldBook, realBook, realCatalog, smallBook } from "./kit.mjs";

describe("the book", () => {
  test("every real file opens and is written back as it was", () => {
    const { book, broken, files, sources } = realBook();
    assert.ok(files.length > 0);
    for (const { path, text } of files) if (!path.startsWith("art/story/") && !broken.has(path)) assert.equal(writeFile(book, path, sources), text, path);
  });

  test("knows its files", () => {
    assert.deepEqual(kindOf("assets/npcs/healer.dialogue.ron"), { kind: "talk", id: "healer" });
    assert.deepEqual(kindOf("assets/levels/meadow/meadow.level.ron"), { kind: "level", id: "meadow" });
    assert.equal(kindOf("assets/items/bow.item.ron"), null);
    for (const path of REAL_FILES.filter((p) => p.startsWith("assets/"))) assert.equal(pathOf(kindOf(path).kind, kindOf(path).id), path);
  });

  test("a broken file is told, and doesn't stop the others", () => {
    const { book, broken } = openBook([{ path: "assets/npcs/a.dialogue.ron", text: "(\n start: " }, { path: "assets/npcs/b.dialogue.ron", text: '(start: "x", nodes: {"x": (say: ["Hi"])})' }, { path: "art/story/story.json", text: "{" }], new Sources());
    assert.deepEqual(Object.keys(book), ["assets/npcs/b.dialogue.ron"]);
    assert.equal(broken.get("assets/npcs/a.dialogue.ron").line, 2);
    assert.ok(broken.has("art/story/story.json"));
  });

  test("two nodes with one name make a file unreadable, not the whole story", () => {
    const text = '(\n    start: "hello",\n    nodes: {\n        "hello": (say: ["Hi."], then: End),\n        "bye": (say: ["Bye."], then: End),\n        "hello": (say: ["Again."], then: End),\n    },\n)\n';
    const { book, broken } = openBook([{ path: "assets/npcs/a.dialogue.ron", text }], new Sources());
    assert.deepEqual(book, {});
    assert.deepEqual([...broken.values()], [{ message: 'two entries are called "hello". Give one of them another name', line: 6 }]);
  });
  test("a file that couldn't be written back is left alone", () => {
    const { book, broken } = openBook([{ path: "assets/story/a.quest.ron", text: '(\n    name: "A",\n    summary: "s",\n    steps: [\n        (id: "a", text: "Go", goal: Talk),\n        "then come back",\n    ],\n)\n' }], new Sources());
    assert.deepEqual([book, broken.get("assets/story/a.quest.ron").line], [{}, 6]);
    assert.match(broken.get("assets/story/a.quest.ron").message, /^steps 2 should be/);
  });
  test("says where a JSON file goes wrong, and never drops what it doesn't understand", () => {
    const good = '{\n  "title": "Bread",\n  "chapters": [\n    { "id": "c1", "title": "Morning" }\n  ],\n  "lore": []\n}\n';
    const why = (from, to) => openBook([{ path: "art/story/story.json", text: good.replace(from, to) }], new Sources()).broken.get("art/story/story.json");
    assert.deepEqual(why('"Bread",', '"Bread"'), { message: "a comma or a closing bracket is missing", line: 3 });
    assert.deepEqual(why('"Morning"', ""), { message: "something is missing, or is there that doesn't belong", line: 4 });
    assert.deepEqual(why('"Bread"', '"Bread'), { message: 'a closing quote (") is missing', line: 2 });
    assert.equal(why("}\n  ],", "}\n  ,").message, "a comma or a closing bracket is missing");
    // Its chapters would be gone after the next save.
    assert.equal(why('[\n    { "id": "c1", "title": "Morning" }\n  ]', '{ "id": "c1" }').message, '"chapters" should be a list in [ ]');
    assert.equal(why("{ \"id\"", '"Prologue", { "id"').message, '"chapters" should be a list of objects in { }');
    assert.equal(why("Bread", "Bread"), undefined);
  });
  test("whatever happens to one file, the others open, and nothing but its own mistakes is told", async () => {
    const { files } = oldBook();
    const disk = await realCatalog();
    const talk = pathOf("talk", "healer");
    const quest = pathOf("quest", "cold_forge");
    const { book, sources, broken } = (() => {
      const sources = new Sources();
      const damaged = files.map(({ path, text }) => ({ path, text: path === quest ? text.replace("steps: [", "steps: (") : path === talk ? text.replace("start:", 'mood: "grim",\n    start:') : text }));
      return { sources, ...openBook(damaged, sources) };
    })();
    assert.deepEqual([...broken.keys()], [quest]);
    const catalog = catalogOf(disk, book, broken.keys());
    const found = problemsOf(book, catalog);
    assert.deepEqual(found.filter((p) => p.severity !== "info").map((p) => p.message), []);
    const parts = unreadParts(book, sources, found);
    assert.equal(parts.length, 1);
    assert.match(parts[0].message, /doesn't know mood/);
    // It stays in the file.
    book[talk].nodes[0].say[0] = "Hm.";
    assert.match(writeFile(book, talk, sources), /mood: "grim",\n {4}start:/);
  });
  test("copies keep comments, and new things get free names", () => {
    const { book, sources } = smallBook();
    book[pathOf("talk", "baker_2")] = copyModel(book, pathOf("talk", "baker"), sources);
    get(book, "talk", "baker_2").nodes[0].say[0] = "Old bread!";
    assert.match(writeFile(book, pathOf("talk", "baker_2"), sources), /\/\/ Bakes\. Her day starts at four\.[^]*Old bread!/);
    assert.doesNotMatch(writeFile(book, pathOf("talk", "baker"), sources), /Old bread/);
    assert.equal(freeId(book, "talk", "baker"), "baker_3");
    assert.equal(freeId(book, "cast", "player"), "player_2");
    const talk = get(book, "talk", "baker");
    assert.equal(freeNodeId(talk, "Your fire looks weak."), "your_fire_looks");
    assert.equal(freeNodeId(talk, "Hello!"), "hello_2");
    assert.equal(freeNodeId(talk, "Close"), "close_2");
    assert.equal(freeNodeId(talk, "¿?", { fallback: "node" }), "node");
    assert.equal(freeNodeId(talk, "Für Élise, 1 don't"), "fur_elise_1");
  });

  test("people in levels who have no cast file", () => {
    const { book } = oldBook();
    const names = strangers(book).map((s) => s.npc.name);
    // Whoever is in the cast already isn't a stranger, unless the level gives them another name.
    for (const { npc, like } of strangers(book)) assert.equal(whoIs(book, npc), like);
    assert.equal(new Set(names).size, strangers(book).length);
  });

  test("somebody under another name can become a cast member of their own", () => {
    const { book, sources } = oldBook();
    const ines = { name: "Sister Ines", sprite: get(book, "cast", "healer").sprite, head: get(book, "cast", "healer").head, hair: 8, dialogue: "healer", role: "Heal", cell: [0, 0], facing: "S" };
    const level = all(book, "level")[0];
    level.model.npcs.push(ines);
    const found = strangers(book).filter((s) => s.npc.name === "Sister Ines");
    assert.deepEqual(found.map((s) => s.like), ["healer"]);
    assert.equal(strangers(book).at(-1).like, "healer", "after those nobody knows");
    book[pathOf("cast", "sister_ines")] = newModel("cast", { name: "Sister Ines", dialogue: "healer" }, sources);
    assert.equal(whoIs(book, ines), "sister_ines");
    assert.equal(strangers(book).some((s) => s.npc.name === "Sister Ines"), false);
  });

  test("the catalog follows unsaved work", async () => {
    const { book, sources } = realBook();
    const catalog = await realCatalog();
    book[pathOf("quest", "fresh")] = newModel("quest", { name: "Fresh", summary: "New." }, sources);
    const now = catalogOf(catalog, book);
    assert.ok(now.quests.some((q) => q.id === "fresh"));
    // Without changes it says the same as the server.
    const same = catalogOf(catalog, realBook().book);
    const pick = (list, ...keys) => list.map((e) => keys.map((k) => e[k]));
    assert.deepEqual(pick(same.dialogues, "id", "path", "speaker", "nodes", "usedBy", "preview"), pick(catalog.dialogues, "id", "path", "speaker", "nodes", "usedBy", "preview"));
    assert.deepEqual(pick(same.cast, "id", "name", "title", "portrait", "dialogue"), pick(catalog.cast, "id", "name", "title", "portrait", "dialogue"));
    assert.deepEqual(pick(same.quests, "id", "name", "steps"), pick(catalog.quests, "id", "name", "steps"));
    assert.deepEqual(same.flags, catalog.flags);
  });
});

describe("references and renaming", () => {
  test("finds who refers to what", () => {
    const { book } = smallBook();
    const say = (refs) => refs.map((r) => `${r.kind} ${r.id} ${r.how}`);
    assert.deepEqual(say(findRefs(book, "cast", "mara")), ["talk baker says", "quest bread gives", "notes b1 links"]);
    assert.deepEqual(say(findRefs(book, "quest", "bread")), ["talk baker starts", "talk baker asks", "talk baker asks", "notes b1 links"]);
    assert.deepEqual(say(findRefs(book, "flag", "met")), ["talk baker sets", "talk baker asks"]);
    assert.deepEqual(say(findRefs(book, "talk", "baker")), ["cast mara says"]);
    assert.deepEqual(say(findRefs(book, "item", "jellopy")), ["talk baker gives", "quest bread asks"]);
    assert.deepEqual(say(findRefs(book, "cast", "player")), ["talk baker says"]);
    assert.equal(findRefs(book, "quest", "bread")[2].what, '"hello", the choice "Can I help?"');
    assert.equal(mentions(book, "Mara").length, 0);
  });

  test("a level's people count as places, but not as needing the cast file", () => {
    const { book } = oldBook();
    const refs = findRefs(book, "cast", "blacksmith");
    assert.ok(refs.some((r) => r.kind === "level"));
    assert.ok(needs(refs, "cast").every((r) => r.kind !== "level"));
  });

  test("renaming a cast member, a conversation, a quest, a step, a flag and a node reaches everything", () => {
    const { book, sources } = smallBook();
    const before = structuredClone(book);
    assert.deepEqual(
      renameChanges(book, "cast", "mara", "maria").map((c) => [c.path, c.isNew, c.isGone]),
      [["art/story/story.json", false, false], ["assets/npcs/baker.dialogue.ron", false, false], ["assets/story/bread.quest.ron", false, false], ["assets/story/mara.cast.ron", false, true], ["assets/story/maria.cast.ron", true, false]],
    );
    assert.deepEqual(book, before, "only looking changes nothing");

    rename(book, "cast", "mara", "maria");
    rename(book, "talk", "baker", "bakery");
    rename(book, "quest", "bread", "daily_bread");
    rename(book, "step", "bring", "carry", { quest: "daily_bread" });
    rename(book, "flag", "met", "met_maria");
    rename(book, "node", "loaf", "one_loaf", { talk: "bakery" });
    const text = writeFile(book, pathOf("talk", "bakery"), sources);
    const lines = changedLines(writeFile(before, pathOf("talk", "baker"), sources), text);
    // Every changed line is one with a name in it, and the comments stay.
    assert.equal(lines.length, 14, lines.join("\n"));
    assert.match(text, /\/\/ after the quest/);
    assert.ok(!/"(mara|bread|met|loaf|bring)"/.test(Object.keys(book).map((p) => writeFile(book, p, sources)).join("\n")), "the old names are gone");
    assert.deepEqual(book["art/story/layout.json"].talks, { bakery: { hello: [0, 0], one_loaf: [300, 10] } });
    assert.deepEqual(book["art/story/story.json"].chapters[0].beats[0].links.map((l) => l.id), ["daily_bread", "maria"]);
    assert.equal(get(book, "cast", "maria").dialogue, "bakery");
    assert.equal(get(book, "quest", "daily_bread").steps[1].id, "carry");
  });

  test("a conversation's new name goes into the levels, one line each", () => {
    const { book, sources } = oldBook();
    const { path } = all(book, "level").find((l) => l.model.npcs.length);
    const { dialogue } = book[path].npcs[0];
    const before = writeFile(book, path, sources);
    rename(book, "talk", dialogue, "quite_new");
    const lines = changedLines(before, writeFile(book, path, sources));
    assert.ok(lines.length && lines.every((l) => l.includes(l[0] === "-" ? `"${dialogue}"` : '"quite_new"')), lines.join("\n"));
  });

  test("the Map Builder's map follows its level, and nothing else in it changes", () => {
    const { book, sources, files } = oldBook();
    const map = "art/maps/greenhollow.map.json";
    const before = files.find((f) => f.path === map).text;
    assert.deepEqual(book[map].npcs.map((n) => [n.name, n.dialogue]), [["Marla", "guide"], ["Sister Ines", "healer"], ["Innkeeper", "innkeeper"]]);
    assert.equal(writeFile(book, map, sources), before);

    assert.ok(renameChanges(book, "talk", "healer", "sisters").some((c) => c.path === map));
    rename(book, "talk", "healer", "sisters");
    assert.deepEqual(changedLines(before, writeFile(book, map, sources)).map((l) => /"name": "(.*?)".*"dialogue": "(.*?)"/.exec(l).slice(1)), [["Sister Ines", "healer"], ["Sister Ines", "sisters"]]);

    const level = pathOf("level", "greenhollow");
    const marla = book[level].npcs.find((n) => n.name === "Marla");
    assert.deepEqual(giveTalk(book, level, marla.uid, "ranger"), [level, map]);
    assert.equal(book[level].npcs.find((n) => n.name === "Marla").dialogue, "ranger");
    assert.equal(JSON.parse(writeFile(book, map, sources)).npcs[0].dialogue, "ranger");
    assert.deepEqual(giveTalk(book, level, "nobody", "ranger"), []);
  });

  test("a map that isn't one is left alone", () => {
    for (const text of ["", "{", "[]", '{"npcs": 3}', '{"npcs": [{"guard": {"dialogue": "x"}}]}', '{"notes": "\\"npcs\\": [", "npcs": []}']) {
      const { model, write } = openMapPeople(text);
      assert.deepEqual(model.npcs, [], text);
      assert.equal(write(model), text);
    }
    const odd = '{ "npcs": [ {"dialogue":"a", "name": "\\"dialogue\\": \\"b\\"", "cell": [1,2]},{"name":"two"}, {"cell":[3,4],"name":"three","dialogue" : "a"} ] }';
    const { model, write } = openMapPeople(odd);
    model.npcs[1].dialogue = 'new "one"';
    assert.deepEqual(JSON.parse(write(model)).npcs.map((n) => n.dialogue), ["a", undefined, 'new "one"']);
  });

  test("deleting can take out what refers to it", () => {
    const { book } = smallBook();
    const talk = get(book, "talk", "baker");
    talk.nodes[0].then.choices[0].when = [{ kind: "QuestActive", quest: "bread" }];
    forget(book, "quest", "bread");
    // Who asks for the quest never comes; who asks for it not to be there always does.
    assert.deepEqual(talk.starts, []);
    assert.deepEqual(talk.nodes[0].then.choices.map((c) => [c.label, c.when.map((w) => w.kind)]), [["Can I help?", ["Flag"]], ["Nothing.", []]]);
    assert.deepEqual(talk.nodes[2].effects, []);
    assert.deepEqual(findRefs(book, "quest", "bread"), []);
    forget(book, "cast", "mara");
    assert.deepEqual(findRefs(book, "cast", "mara"), []);
    assert.equal(talk.speaker, null);
    forget(book, "talk", "baker");
    assert.equal(get(book, "cast", "mara").dialogue, null);
    assert.deepEqual(book["art/story/layout.json"].talks, {});
  });

  test("says what's wrong with a name", () => {
    const { book } = smallBook();
    assert.equal(badId(book, "cast", "mara", { except: "mara" }), null);
    assert.match(badId(book, "cast", "mara"), /already/);
    assert.match(badId(book, "cast", "player"), /player/);
    assert.match(badId(book, "talk", "Bäker"), /small letters/);
    assert.match(badId(book, "step", "find", { quest: "bread" }), /already/);
    assert.match(badId(book, "flag", ""), /needs/);
  });
});

describe("checks", () => {
  test("a finished story has nothing really wrong", async () => {
    const { book } = oldBook();
    const errors = problemsOf(book, catalogOf(await realCatalog(), book)).filter((p) => p.severity === "error");
    assert.deepEqual(errors.map((p) => `${p.path}: ${p.message}`), []);
  });

  test("flags nobody sets, letters the game can't show, a step nobody moves on", async () => {
    const { book } = smallBook();
    const catalog = catalogOf(await realCatalog(), book);
    const say = () => problemsOf(book, catalog).map((p) => p.message);
    assert.ok(say().some((m) => /no conversation finishes the quest/.test(m)));
    assert.ok(!say().some((m) => /never sets/.test(m)));
    const talk = get(book, "talk", "baker");
    talk.nodes[1].effects.pop();
    talk.nodes[1].say = ["Voilà — here…", "word ".repeat(150)];
    talk.nodes[3].effects.unshift({ kind: "Warp", level: "levels/meadow/meadow.level.ron", cell: [0, 0] });
    const now = say();
    assert.ok(now.some((m) => /asks for "met", but nothing ever sets/.test(m)));
    assert.ok(now.some((m) => /font has no à — …/.test(m)));
    assert.ok(now.some((m) => /fills \d+ rows/.test(m)));
    assert.ok(now.some((m) => /after the warp never happens/.test(m)));
    // Every problem leads to its node.
    for (const p of problemsOf(book, catalog)) if (/"loaf"/.test(p.message)) assert.equal(p.uid ?? talk.nodes.find((n) => n.id === p.where[1])?.uid, talk.nodes[1].uid);
  });

  test("a quest that can be played says so", async () => {
    const { book } = oldBook();
    const catalog = catalogOf(await realCatalog(), book);
    for (const { id } of all(book, "quest")) assert.deepEqual(questChecks(book, id, catalog).filter((c) => !c.ok).map((c) => c.text), []);
    const { book: small } = smallBook();
    assert.deepEqual(questChecks(small, "bread", catalogOf(catalog, small)).filter((c) => !c.ok).map((c) => c.missing ?? c.text), ["Nobody in a level has the conversation that starts it (baker).", "finish"]);
  });

  test("flags with who sets and asks", () => {
    const { book } = smallBook();
    assert.deepEqual(flagsOf(book).map((f) => [f.id, f.sets.length, f.asks.length, f.clears.length]), [["met", 1, 1, 0]]);
  });
});

describe("words", () => {
  test("effects, conditions and goals in plain English", async () => {
    const { book } = smallBook();
    const names = namesOf(catalogOf(await realCatalog(), book));
    assert.equal(sayEffect({ kind: "Give", item: "jellopy", count: 2 }, names), "Gives 2 Jellopy");
    assert.equal(sayEffect({ kind: "QuestStep", quest: "bread", step: "bring" }, names), 'Daily Bread: goes to "Bring it to Mara"');
    assert.equal(sayCondition({ kind: "Not", condition: { kind: "QuestDone", quest: "bread" } }, names), "Daily Bread isn't done");
    assert.equal(sayCondition({ kind: "Not", condition: { kind: "Not", condition: { kind: "BaseLevel", level: 10 } } }, names), "the player is level 10 or higher");
    assert.equal(sayGoal({ kind: "Kill", mob: "drops", count: 3 }, names), "Defeat 3 Drops");
    assert.equal(sayCondition({ kind: "?", raw: "Moon(2)" }, names), "Moon(2)");
  });
  test("counting", () => {
    assert.equal(countWords("It's quarter-past 9, she said.", ["Two", "more words"]), 8);
    const { book } = smallBook();
    assert.deepEqual(wordsOf(get(book, "talk", "baker")), { said: 14, answers: 7, total: 21 });
  });
});

describe("search and export", () => {
  test("finds names before mentions, all words in any order, without accents", async () => {
    const { book } = smallBook();
    get(book, "talk", "baker").nodes[1].say = ["Voilà, your loaf."];
    const index = indexOf(book, catalogOf(await realCatalog(), book));
    assert.deepEqual(search(index, "mara")[0].go, { kind: "cast", id: "mara" });
    const uid = get(book, "talk", "baker").nodes[1].uid;
    assert.deepEqual(search(index, "loaf voila")[0].go, { kind: "talk", id: "baker", uid });
    assert.deepEqual(search(index, "oven")[0].go, { kind: "notes", id: "l1" });
    assert.deepEqual(search(index, "can help")[0].go, { kind: "talk", id: "baker", uid: get(book, "talk", "baker").nodes[0].uid, choice: 1 });
    assert.deepEqual(search(index, "met").at(0).go, { kind: "flag", id: "met" });
    assert.deepEqual(search(index, "zebra"), []);
    assert.deepEqual(search(index, " "), []);
    assert.deepEqual(excerpt("Nothing.\nBring me some flour, please.", "FLOUR"), ["Bring me some ", "flour", ", please."]);
  });

  test("the script as Markdown and as plain text", async () => {
    const { book } = smallBook();
    const catalog = catalogOf(await realCatalog(), book);
    const talk = exportText(book, catalog, { what: "talk", id: "baker" });
    assert.match(talk, /^# Baker\n/);
    assert.match(talk, /\*\*Mara:\*\* Fresh bread! {2}\nWhat will it be\?/);
    assert.match(talk, /- "Can I help\?" \*\(if Daily Bread wasn't started and the story remembers met\)\*: \*\*help\*\*/);
    assert.match(talk, /\*\*The player:\*\* I'll bring you flour\./);
    const cast = exportText(book, catalog, { what: "cast", id: "mara" });
    assert.match(cast, /Fresh bread!/);
    assert.doesNotMatch(cast, /I'll bring you flour/);
    const quest = exportText(book, catalog, { what: "quest", id: "bread" });
    assert.match(quest, /# Quest: Daily Bread[^]*2\. Bring it to Mara[^]*## Baker/);
    const everything = exportText(book, catalog, { what: "all" });
    for (const part of ["# Bread", "Chapter 1: Morning", "The oven", "Daily Bread", "Fresh bread!"]) assert.ok(everything.includes(part), part);
    const plain = exportText(book, catalog, { what: "talk", id: "baker", plain: true });
    assert.doesNotMatch(plain, /\*|#/);
    assert.equal(plainOf("## Hi\n\n**A:** b *c*"), "Hi\n--\n\nA: b c");
    const { book: real } = oldBook();
    assert.ok(exportText(real, catalogOf(catalog, real), { what: "all" }).length > 5000);
  });
});

describe("the writers' files", () => {
  test("come back as they were written, with what Studio doesn't know", () => {
    const text = '{ "version": 1, "mood": "grim", "chapters": [{ "id": "a", "title": "One", "beats": [{ "id": "b", "title": "T", "status": "odd", "color": 3, "links": [{ "kind": "cast", "id": "x" }, { "kind": "nonsense" }] }] }] }';
    const { model } = openNotes(text);
    assert.equal(model.mood, "grim");
    assert.equal(model.chapters[0].beats[0].status, "idea");
    assert.equal(model.chapters[0].beats[0].color, 3);
    assert.deepEqual(model.chapters[0].beats[0].links, [{ kind: "cast", id: "x" }]);
    const written = writeNotes(model);
    assert.equal(writeNotes(openNotes(written).model), written);
    assert.throws(() => openNotes("[]"));
  });
  test("places are sorted, one node a line", () => {
    const { model } = openLayout('{"talks": {"b": {"z": [1, 2], "a": [3, 4], "bad": ["x"]}, "a": {"n": [0, 0]}, "none": {}}}');
    const text = writeLayout(model);
    assert.deepEqual(Object.keys(JSON.parse(text).talks), ["a", "b"]);
    assert.deepEqual(JSON.parse(text).talks.b, { a: [3, 4], z: [1, 2] });
    assert.equal(writeLayout(openLayout(text).model), text);
  });
});
