/** The Story tool in a real browser, used as a writer would: always on a copy of the project. */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { startApp } from "../browser.mjs";
import { changedLines, projectFiles } from "../helpers.mjs";
import { oldText } from "./kit.mjs";
import { addGame, json, open, read, real, skip, startStory, wait } from "./page.mjs";

test("every conversation, character and quest opens, and saving changes nothing", { skip }, async () => {
  await using app = await startApp();
  const page = await open(app);
  const files = projectFiles("assets/npcs", ".dialogue.ron").concat(projectFiles("assets/story", ".ron"));
  for (const file of files) {
    const address = `/story/?file=${file}`;
    await page.eval((to) => (history.pushState(null, "", to), dispatchEvent(new PopStateEvent("popstate"))), address);
    if (file.endsWith(".dialogue.ron")) {
      const nodes = (real(file).match(/^ {8}"\w+": \(/gm) ?? []).length;
      await page.waitFor((n) => document.querySelectorAll(".node").length === n + 1, nodes);
      for (const tab of ["Script", "Test", "Problems", "Details"]) await page.tab(tab);
      // No card lies on another, also when the one before was looked at from afar.
      const over = await page.eval(() => {
        const boxes = [...document.querySelectorAll(".node")].map((n) => n.getBoundingClientRect());
        return boxes.filter((a, i) => boxes.some((b, j) => j > i && a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom)).length;
      });
      assert.equal(over, 0, `${file}: cards on top of each other`);
      await page.eval(() => document.querySelector(".graph").focus());
      await page.key("F");
      // Looking at each node changes nothing.
      await page.eval(() => document.querySelector(".graph").focus());
      for (let i = 0; i < Math.min(nodes, 6); i++) await page.key("Right");
      assert.equal(await page.exists(".node.selected"), true, `${file}: the keys walk through it`);
    } else await page.waitForSelector(".sheet");
  }
  await page.save();
  for (const file of files) assert.equal(read(app, file), real(file), file);
  page.expectNoErrors();
});

test("a new conversation with a condition and a quest, from nothing to the game's own check", { skip, timeout: 300_000 }, async (t) => {
  await using app = await startStory();
  const page = await open(app, "/story/?page=cast");

  // Somebody new.
  await page.click("text=New character");
  await page.type("Old Mara");
  await page.key("Enter");
  await page.waitForSelector(".sheet");
  await page.fill(".sheet-head .field:nth-of-type(2) input", "Keeper of the well");
  await page.click(".field:has([aria-label=Body]) .pick-field, .pick-field[aria-label=Body]").catch(async () => page.click(".sheet-columns .pick-field"));
  await page.choose("Priest");
  await page.shot("test-character");

  // Her conversation.
  await page.click("text=Write one");
  await page.key("Enter");
  await page.waitFor(() => document.querySelectorAll(".node").length === 2);
  await page.doubleClick(`${await page.card("hello")} .say`);
  await page.key("Ctrl+A");
  await page.type("My ring fell into the well.\nWithout it I can't sleep.");
  await page.click("text=Choices");
  await page.waitForSelector(".choice-row");
  await page.click(".choice-row .textarea");
  await page.key("Ctrl+A");
  await page.type("I'll look for it.");
  await page.click(".choice-row .reply");
  await page.waitFor(() => document.querySelectorAll(".node").length === 3);
  await page.type("Bless you! Mind the slimes.");
  let cards = await page.cards();
  assert.deepEqual(Object.keys(cards).length, 3);
  assert.match(cards.hello, /My ring fell into the well\.\s+Without it I can't sleep\.\s+I'll look for it\./);

  // Another choice, from the graph's own hand: dragging to empty ground makes the next node.
  await page.click(`${await page.card("hello")} header`);
  await page.click("text=Add a choice");
  await page.waitFor(() => document.querySelectorAll(".choice-row").length === 2);
  await page.type("Is it still down there?");
  await page.key("Esc");
  const port = `${await page.card("hello")} .way:last-child .port`;
  const at = await page.rect(port);
  await page.drag([at.x + 5, at.y + 5], [at.x + 150, at.y + 170]);
  await page.waitFor(() => document.querySelectorAll(".node").length === 4);
  await page.type("I can hear it glitter.");
  await page.shot("test-dragged");

  // The quest, made on its own page and put into the conversation.
  await page.key("Alt+3");
  await page.click("text=New quest");
  await page.type("The Ring in the Well");
  await page.key("Enter");
  await page.waitForSelector(".quest-step");
  await page.fill(".section textarea", "Old Mara's ring lies in the well.");
  await page.click(".pick-field[aria-label='Who gives it']").catch(() => page.click(".sheet-columns .pick-field"));
  await page.choose("Old Mara");
  await page.fill(".quest-step textarea", "Defeat 2 Drops by the well");
  await page.select(".quest-step select", "Defeat");
  await page.click(".quest-step .pick-field");
  await page.choose("Drops");
  await page.click("text=Add a step");
  await page.waitFor(() => document.querySelectorAll(".quest-step").length === 2);
  await page.fill(".list-row:nth-of-type(2) .quest-step textarea", "Bring the ring to Old Mara");
  assert.match(await page.text(".checks"), /Nobody starts this quest yet/);
  await page.click("text=Add it to a conversation...");
  await page.click("text=Add");
  await page.waitForSelector(".node");
  cards = await page.cards();
  const names = Object.keys(cards);
  for (const id of ["offer", "accept", "waiting", "hand_in", "thanks", "afterwards"]) assert.ok(names.includes(id), `${id} of ${names}`);
  await page.shot("test-quest-talk");

  // A choice only for those who did it.
  await page.click(`${await page.card("hello")} header`);
  await page.click(".choice-list > .field-control > .list-field > .list-row:nth-of-type(2) .conditions, .choice-list .list-row:nth-of-type(2) .add");
  await page.choose("A quest");
  await page.waitForSelector(".choice-row .condition");
  await page.select(".choice-row .condition select", "isn't done");

  // Played through: asked, accepted, done, handed in.
  await page.key("Esc");
  await page.eval(() => document.activeElement.blur());
  await page.key("P");
  await page.waitForSelector(".play-overlay .gb");
  assert.match(await page.box(), /^\[Old Mara\]\s*Keeper of the well\s+My ring fell into the well\./);
  await page.answer("Do you need help?");
  await page.answer("I'll do it.");
  assert.match(await page.text(".play-log"), /Quest started|The Ring in the Well/i);
  await page.key("Enter");
  assert.match(await page.text(".play-over"), /The talk is over/);
  // The hunt is over, as the panel says it is.
  await page.select(".state-quest:last-child select", "2.");
  await page.key("Enter");
  assert.match(await page.box(), /You're back! Is it done\?/);
  await page.shot("test-played");
  await page.key("Enter");
  await page.shot("test-finished");
  assert.match(await page.text(".play-log"), /done|finished|complete/i);
  assert.equal(await page.selected(".state-quest:last-child select"), "Done");
  await page.key("Backspace");
  assert.match(await page.selected(".state-quest:last-child select"), /^2\./, "one step back takes back what happened");
  await page.key("Esc");

  // Saved, and checked by Studio and by the game.
  await page.save();
  const talk = read(app, "assets/npcs/old_mara.dialogue.ron");
  assert.match(talk, /speaker: Some\("old_mara"\)/);
  assert.match(talk, /StartQuest\("the_ring_in_the_well"\)/);
  assert.match(talk, /Not\(QuestDone\("the_ring_in_the_well"\)\)/);
  assert.match(read(app, "assets/story/the_ring_in_the_well.quest.ron"), /goal: Kill\("drops", \d+\)/);
  const check = await json(app, "/api/check");
  const mine = check.problems.filter((p) => /old_mara|the_ring/.test(p.file) && p.severity === "error");
  assert.deepEqual(mine, []);
  if (addGame(app)) {
    const { ok, problems, note } = await (await fetch(new URL("/api/validate", app.url), { method: "POST", headers: { "Content-Type": "application/json", Origin: new URL(app.url).origin }, body: "{}" })).json();
    assert.notEqual(ok, null, note);
    assert.deepEqual(problems.filter((p) => /old_mara|the_ring/.test(p.file)), []);
  } else t.diagnostic("The game isn't built, so it didn't check this.");
  for (const file of projectFiles("assets/npcs", ".dialogue.ron")) assert.equal(read(app, file), oldText(file), `${file} stays as it was`);
  if (process.env.STUDIO_KEEP) fs.cpSync(app.root, process.env.STUDIO_KEEP, { recursive: true, filter: (f) => !/[\\/](target|\.studio)$/.test(f) });
  page.expectNoErrors();
});

test("undo, redo, and names that change everywhere", { skip }, async () => {
  await using app = await startStory();
  const page = await open(app, "/story/?file=assets/npcs/healer.dialogue.ron");
  const file = "assets/npcs/healer.dialogue.ron";

  // A node's name, in the panel: what leads to it follows.
  await page.click(`${await page.card("first_aid")} header`);
  await page.fill(".inspector input.mono", "bandages");
  assert.ok(await page.card("bandages"));
  assert.match((await page.cards()).hello, /First Aid/);
  await page.key("Ctrl+Z");
  assert.equal(await page.card("bandages"), null);
  await page.key("Ctrl+Y");
  assert.ok(await page.card("bandages"));
  await page.save();
  assert.deepEqual(changedLines(oldText(file), read(app, file)).map((l) => l.trim().replace(/^([-+]) +/, "$1")), [
    '-(label: "Could you teach me First Aid?", to: "first_aid"),', '+(label: "Could you teach me First Aid?", to: "bandages"),', '-"first_aid": (', '+"bandages": (',
  ]);

  // Typing is one step, however many keys it took.
  await page.doubleClick(`${await page.card("heal")} .say`);
  await page.type(" Really!");
  await page.eval(() => document.activeElement.blur());
  assert.match((await page.cards()).heal, /Be careful out there! Really!/);
  await page.key("Ctrl+Z");
  assert.doesNotMatch((await page.cards()).heal, /Really/);
  await page.key("Ctrl+Shift+Z");
  // What stands at the bottom keeps up with it.
  assert.match(await page.text(".statusbar"), /Not saved yet/);

  // Moving, deleting, copying: each comes back.
  const heal = await page.card("heal");
  const before = await page.rect(heal);
  await page.drag([before.x + 100, before.y + 12], [before.x + 190, before.y + 102]);
  const moved = await page.rect(heal);
  assert.ok(Math.abs(moved.x - before.x - 90) < 3 && Math.abs(moved.y - before.y - 90) < 3, "it's where it was dropped");
  await page.key("Ctrl+D");
  assert.ok(await page.card("heal_2"));
  await page.key("Del");
  assert.equal(await page.card("heal_2"), null);
  await page.save();
  assert.ok(JSON.parse(read(app, "art/story/layout.json")).talks.healer.heal);
  // Tidy lays them out again, and forgets where they were put.
  await page.key("T");
  await page.waitFor((sel, x) => Math.abs(document.querySelector(sel).getBoundingClientRect().x - x) > 20, heal, moved.x);
  await page.save();
  assert.equal(fs.existsSync(path.join(app.root, "art/story/layout.json")) && Boolean(JSON.parse(read(app, "art/story/layout.json")).talks.healer), false);
  assert.match(read(app, file), /Be careful out there! Really!/);

  // The Healer herself: her file, the conversation's speaker, and the story board.
  await page.key("Alt+1");
  await page.click(".cast-card");
  await page.click("text=Healer");
  await page.click(".sheet-head .tag-button");
  await page.key("Ctrl+A");
  await page.type("sister_ada");
  const files = await page.text("dialog[open] .files");
  assert.match(files, /healer\.dialogue\.ron/);
  assert.match(files, /story\.json/);
  await page.shot("test-rename");
  await page.click("text=Rename");
  await page.save();
  assert.equal(fs.existsSync(path.join(app.root, "assets/story/healer.cast.ron")), false);
  assert.equal(read(app, "assets/story/sister_ada.cast.ron"), oldText("assets/story/healer.cast.ron"));
  assert.match(read(app, file), /speaker: Some\("sister_ada"\)/);
  assert.doesNotMatch(read(app, "art/story/story.json"), /"kind": "cast", "id": "healer"/);
  assert.deepEqual((await json(app, "/api/check")).problems.filter((p) => p.severity === "error"), []);
  page.expectNoErrors();
});

test("somebody else changes the files", { skip }, async () => {
  await using app = await startStory();
  const file = "assets/npcs/ranger.dialogue.ron";
  const write = (change) => fs.writeFileSync(path.join(app.root, file), change(read(app, file)));
  const page = await open(app, `/story/?file=${file}`);

  // Nothing unsaved here: the new version shows by itself.
  write((t) => t.replace("Mind the pond", "Beware of the pond"));
  await page.waitFor(() => /Beware of the pond/.test(document.querySelector(".graph").innerText));
  assert.equal(await page.eval(() => document.querySelector(".topbar .button.primary")?.textContent ?? ""), "", "nothing to save");

  // Unsaved here: nothing is lost on either side until the person decides.
  await page.doubleClick(`${await page.card("gift")} .say`);
  await page.type(" Always!");
  await page.eval(() => document.activeElement.blur());
  write((t) => t.replace("Beware of the pond", "Swim in the pond"));
  await page.waitForSelector(".banner");
  assert.match((await page.cards()).gift, /Always!/);
  await page.key("Ctrl+S");
  await page.waitForSelector("dialog[open]");
  await page.shot("test-conflict");
  assert.match(read(app, file), /Swim in the pond/);
  assert.doesNotMatch(read(app, file), /Always/);
  await page.key("Esc");
  assert.match((await page.cards()).gift, /Always!/, "after Cancel both are still there");
  await page.key("Ctrl+S");
  await page.waitForSelector("dialog[open]");
  await page.click("dialog[open] .danger, dialog[open] footer .button:last-child");
  await page.waitFor(() => !document.querySelector("dialog[open]"));
  await wait(300);
  assert.match(read(app, file), /Always!/);

  // A new file appears in the list.
  fs.writeFileSync(path.join(app.root, "assets/npcs/visitor.dialogue.ron"), '(start: "a", nodes: {"a": (say: ["Hi"], then: End)})\n');
  await page.waitFor(() => [...document.querySelectorAll(".item .name")].some((n) => n.textContent === "Visitor"));
  // One that can't be read says why, and the rest goes on.
  fs.writeFileSync(path.join(app.root, "assets/npcs/visitor.dialogue.ron"), '(start: "a", nodes: {');
  await page.key("Alt+6");
  await page.waitFor(() => /visitor\.dialogue\.ron[^]*can't be read/.test(document.querySelector(".check-box").innerText));
  page.expectNoErrors(/409/);
});

test("the script, typed like a play", { skip }, async () => {
  await using app = await startStory();
  const page = await open(app, "/story/?file=assets/npcs/sandra.dialogue.ron");
  await page.tab("Script");
  await page.click(".script-text");
  await page.key("Ctrl+End");
  await page.type("\n# stars\nI count the stars.\n> How many? {level 5}\nMore than you.\nEND\n");
  await page.waitFor(() => [...document.querySelectorAll(".node header b")].some((b) => b.textContent === "stars"));
  const cards = await page.cards();
  assert.match(cards.stars, /I count the stars\./);
  assert.match(cards.stars, /How many\?\s+if/);
  assert.ok(Object.values(cards).some((c) => /More than you\./.test(c)), "the indented reply is a node of its own");
  // A mistake keeps the words and leaves the conversation alone.
  await page.type("> Oops {never heard of}");
  await page.waitForSelector(".script-errors .problem");
  assert.equal(Object.keys(await page.cards()).length, Object.keys(cards).length);
  await page.shot("test-script");
  await page.click("text=Take my changes back");
  assert.doesNotMatch(await page.text(".script-text"), /Oops/);
  // A finished word: the list offers what there is.
  await page.click(".script-text");
  await page.key("Ctrl+End");
  await page.type("\n# gift\nTake this.\n[give jel");
  await page.waitForSelector(".script-offer .offer");
  await page.key("Enter");
  assert.match(await page.text(".script-text"), /\[give jellopy$/);
  await page.type(" 2]\nEND");
  await page.waitFor(() => /Gives 2 Jellopy/.test(document.querySelector(".graph").innerText));
  await page.save();
  assert.match(read(app, "assets/npcs/sandra.dialogue.ron"), /effects: \[Give\("jellopy", 2\)\]/);
  assert.deepEqual(changedLines(oldText("assets/npcs/sandra.dialogue.ron"), read(app, "assets/npcs/sandra.dialogue.ron")).filter((l) => l.startsWith("-")), [], "only lines were added");
  page.expectNoErrors();
});

test("the board, flags, the search and the export", { skip }, async () => {
  await using app = await startStory();
  fs.rmSync(path.join(app.root, "art/story"), { recursive: true, force: true });
  const page = await open(app, "/story/?page=board");
  assert.match(await page.text(".board"), /Tell the story in chapters/);
  await page.click("text=First chapter");
  await page.type("The flood");
  for (const beat of ["The river rises", "The bridge breaks"]) {
    await page.click(".beats > .add");
    await page.type(beat);
  }
  await page.click("text=Link");
  await page.click("text=A conversation...");
  await page.choose("Ranger");
  assert.match(await page.text(".beat:nth-of-type(2)"), /ranger/);
  await page.click(".beat:nth-of-type(1) .status");
  await page.click(".board-head .button.primary");
  await page.type("The dry land");
  // Dragged into the other chapter.
  const to = await page.rect(".chapter:nth-of-type(2) .beats");
  await page.drag(".beat:nth-of-type(1) b", [to.x + 80, to.y + 20]);
  assert.match(await page.text(".chapter:nth-of-type(2)"), /The river rises/);
  await page.click("text=Lore");
  await page.click("text=New entry");
  await page.type("The old dam");
  await page.click(".board-panel input[placeholder^=forest]");
  await page.type("river, ruins\n");
  assert.match(await page.text(".lore-card"), /#river/);
  await page.save();
  const notes = JSON.parse(read(app, "art/story/story.json"));
  assert.deepEqual(notes.chapters.map((c) => [c.title, c.beats.map((b) => [b.title, b.status])]), [["The flood", [["The bridge breaks", "idea"]]], ["The dry land", [["The river rises", "draft"]]]]);
  assert.deepEqual(notes.chapters[0].beats[0].links, [{ kind: "talk", id: "ranger" }]);
  assert.deepEqual(notes.lore[0].tags, ["river", "ruins"]);

  // A flag under another name, in both conversations at once.
  await page.key("Alt+5");
  await page.click(".flag-card .button");
  await page.key("Ctrl+A");
  await page.type("knows_the_trick");
  await page.key("Enter");
  await page.save();
  assert.match(read(app, "assets/npcs/healer.dialogue.ron"), /SetFlag\("knows_the_trick"\)/);
  assert.match(read(app, "assets/npcs/blacksmith.dialogue.ron"), /Flag\("knows_the_trick"\)/);

  // Finds what's said, and goes to the node.
  await page.key("Ctrl+K");
  await page.type("patched me nothing like this");
  assert.match(await page.text(".search-hits"), /Nothing has these words/);
  await page.key("Ctrl+A");
  await page.type("curious wheezing bellows");
  await page.key("Ctrl+A");
  await page.type("wobbles");
  await page.key("Enter");
  await page.waitForSelector(".node.selected");
  assert.match(await page.text(".node.selected"), /wobbles/);
  await page.key("Ctrl+K");
  await page.key("Ctrl+A");
  await page.type("old dam");
  await page.key("Enter");
  await page.waitForSelector(".lore-card.selected");

  await page.click(".topbar [aria-label^=Export]");
  const text = await page.text(".export-text");
  for (const words of ["The flood", "The old dam", "The Cold Forge", "You look tired"]) assert.ok(text.includes(words), words);
  page.expectNoErrors();
});

test("the cast: people from the levels, portraits, deleting", { skip }, async () => {
  await using app = await startStory();
  const page = await open(app, "/story/?page=cast");
  const levels = projectFiles("assets/levels", ".level.ron").filter((f) => fs.existsSync(path.join(app.root, f)));
  const count = await page.eval(() => document.querySelectorAll(".stranger").length);
  assert.ok(count >= 3);
  await page.shot("test-cast");
  const name = await page.text(".stranger b");
  await page.click(".stranger .button");
  await page.waitFor((n) => document.querySelectorAll(".stranger").length === n - 1, count);
  await page.eval((n) => [...document.querySelectorAll("button.cast-card")].find((c) => c.querySelector("b").textContent === n).click(), name);
  await page.waitForSelector(".sheet");
  await page.click("text=Make one from the sprite");
  await page.waitForSelector("dialog[open] .portrait-frame");
  await page.shot("test-portrait");
  await page.click("dialog[open] footer .primary");
  await page.waitFor(() => !document.querySelector("dialog[open]"));
  await page.shot("test-portrait-done");
  await page.save();
  const id = path.basename((await page.eval(() => new URLSearchParams(location.search).get("file"))), ".cast.ron");
  assert.match(read(app, `assets/story/${id}.cast.ron`), new RegExp(`portrait: Some\\("ui/portraits/${id}\\.png"\\)`));
  const png = fs.readFileSync(path.join(app.root, `assets/ui/portraits/${id}.png`));
  assert.equal(png.readUInt32BE(16), 112);
  const unchanged = () => levels.forEach((level) => assert.equal(read(app, level), oldText(level), `${level} stays as it was`));
  unchanged();

  // Sister Ines heals with the Healer's words, so the game shows her as the Healer: she can become somebody of her own.
  await page.key("Alt+1");
  await page.click(".rail-button");
  await page.waitForSelector(".stranger");
  const ines = await page.eval(() => {
    const card = [...document.querySelectorAll(".stranger")].find((c) => c.querySelector("b").textContent === "Sister Ines");
    card.querySelector("button").scrollIntoView({ block: "center" });
    const b = card.querySelector("button").getBoundingClientRect();
    return { text: card.innerText, at: [b.x + b.width / 2, b.y + b.height / 2] };
  });
  assert.match(ines.text, /speaks as Healer/);
  await page.click(ines.at);
  await page.eval(() => [...document.querySelectorAll("button.cast-card")].find((c) => /Sister Ines/.test(c.textContent)).click());
  await page.waitFor(() => /the speaker is Healer/.test(document.querySelector(".sheet .hint")?.innerText));
  await page.click("text=Copy it for Sister Ines");
  await page.waitForSelector(".node");
  await page.save();
  assert.match(read(app, "assets/npcs/sister_ines.dialogue.ron"), /speaker: Some\("sister_ines"\)/);
  assert.match(read(app, "assets/story/sister_ines.cast.ron"), /hair: 8,[^]*dialogue: Some\("sister_ines"\)/);
  assert.equal(read(app, "assets/npcs/healer.dialogue.ron"), oldText("assets/npcs/healer.dialogue.ron"));
  unchanged();
  // Only when asked, the level gets it too; and the map it's built from, or the next export would undo it.
  await page.click("text=Use the new one there");
  await page.save();
  const [level, map] = ["assets/levels/greenhollow/greenhollow.level.ron", "art/maps/greenhollow.map.json"];
  for (const file of [level, map]) {
    const lines = changedLines(oldText(file), read(app, file));
    assert.equal(lines.length, 2, file);
    assert.match(lines[1], /dialogue"?: "sister_ines"/);
  }
  levels.splice(levels.indexOf(level), 1);

  // Somebody who's needed: says so first, and can be brought back.
  await page.key("Alt+1");
  await page.eval(() => [...document.querySelectorAll("button.cast-card")].find((c) => /Blacksmith/.test(c.textContent)).click());
  await page.click(".sheet-head [aria-label=Delete]");
  assert.match(await page.text("dialog[open]"), /cold_forge/);
  await page.shot("test-delete");
  await page.click("dialog[open] footer .danger");
  await page.click("text=Undo");
  await page.save();
  assert.equal(read(app, "assets/story/blacksmith.cast.ron"), oldText("assets/story/blacksmith.cast.ron"));
  unchanged();
  assert.deepEqual((await json(app, "/api/check")).problems.filter((p) => p.severity === "error"), []);
  page.expectNoErrors();
});

test("hands on the graph: a box around nodes, copies in another conversation, choices in another order, a cell on the map", { skip }, async () => {
  await using app = await startStory();
  const page = await open(app, "/story/?file=assets/npcs/warp_agent.dialogue.ron");
  await page.eval(() => document.querySelector(".graph").focus());
  await page.key("F");
  // The two last nodes, with a box drawn around them on the empty ground.
  const [a, b] = [await page.rect(await page.card("go_meadow")), await page.rect(await page.card("go_training"))];
  await page.key("V");
  await page.drag([a.x - 12, a.y - 12], [b.x + b.width + 12, b.y + b.height + 12]);
  assert.equal(await page.eval(() => document.querySelectorAll(".node.selected").length), 2);
  await page.key("Ctrl+C");
  await page.eval(() => [...document.querySelectorAll(".item .name")].find((n) => n.textContent === "Sandra").click());
  await page.waitFor(() => [...document.querySelectorAll(".node header b")].some((n) => n.textContent === "bless"));
  await page.eval(() => document.querySelector(".graph").focus());
  await page.key("Ctrl+V");
  assert.ok((await page.card("go_meadow")) && (await page.card("go_training")), "both are here now");
  assert.match((await page.cards()).go_meadow, /Takes the player to Meadow/);
  await page.key("Ctrl+Z");
  assert.equal(await page.card("go_meadow"), null);

  // The last answer first.
  await page.click(`${await page.card("hello")} header`);
  const answers = () => page.eval(() => [...document.querySelectorAll(".choice-row > textarea")].map((i) => i.value));
  const before = await answers();
  const [first, last] = await page.eval(() => [...document.querySelectorAll(".inspector .list-row:has(.choice-row) .grip")].filter((_, i, all) => !i || i === all.length - 1).map((g) => (g.scrollIntoView({ block: "nearest" }), g)).map((g) => g.getBoundingClientRect()).map((r) => [r.x + r.width / 2, r.y + r.height / 2]));
  await page.drag(last, [first[0], first[1] - 14]);
  assert.deepEqual(await answers(), [before.at(-1), ...before.slice(0, -1)]);
  await page.save();
  const file = "assets/npcs/sandra.dialogue.ron";
  assert.equal(changedLines(oldText(file), read(app, file)).length, 2, "one line taken out, and put in elsewhere");

  // Somebody is found by name before those whose words are about them: Marla says "guide" too.
  await page.click(".rail-button:nth-of-type(2)");
  await page.eval(() => document.querySelector(".graph").focus());
  await page.key("Esc");
  await page.click("text=Give it to somebody in a level...");
  await page.waitForSelector(".picker");
  await page.type("guide");
  await page.waitFor(() => /^Guide/.test(document.querySelector(".picker-card.active")?.innerText.trim()));
  await page.key("Esc");

  // Where a warp leads, on the map of the level.
  await page.eval(() => [...document.querySelectorAll(".item .name")].find((n) => n.textContent === "Warp Agent").click());
  await page.waitFor(() => [...document.querySelectorAll(".node header b")].some((n) => n.textContent === "go_meadow"));
  await page.click(`${await page.card("go_meadow")} header`);
  await page.click(".inspector [aria-label='Choose it on the map']");
  await page.waitForSelector("canvas.cell-map");
  // The picture of the level comes a moment later: then the map isn't one grey any more.
  await page.waitFor(() => {
    const c = document.querySelector("canvas.cell-map");
    const { data } = c.getContext("2d").getImageData(0, 0, c.width, c.height);
    const colours = new Set();
    for (let i = 0; i < data.length; i += 404) colours.add(`${data[i]},${data[i + 1]},${data[i + 2]}`);
    return colours.size > 300;
  });
  await page.shot("test-cell");
  await page.click("canvas.cell-map");
  await page.waitFor(() => !document.querySelector("dialog[open]"));
  await page.save();
  assert.match(read(app, "assets/npcs/warp_agent.dialogue.ron"), /Warp\("levels\/meadow\/meadow\.level\.ron", \((0|-1), (0|-1)\)\)/);

  // A picture dropped on somebody becomes their portrait.
  const png = fs.readFileSync(path.join(app.root, projectFiles("assets/items", ".png")[0])).toString("base64");
  await page.eval(() => (history.pushState(null, "", "/story/?file=assets/story/healer.cast.ron"), dispatchEvent(new PopStateEvent("popstate"))));
  await page.waitForSelector(".portrait-drop");
  // A list that's told of a change with nothing chosen in it leaves things as they are.
  await page.eval(() => {
    const role = [...document.querySelectorAll(".sheet select")].at(-1);
    role.selectedIndex = -1;
    role.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await page.eval((data) => {
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(new File([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))], "Healer.png", { type: "image/png" }));
    document.querySelector(".portrait-drop").dispatchEvent(new DragEvent("drop", { dataTransfer, bubbles: true, cancelable: true }));
  }, png);
  await page.waitFor(() => !/No portrait/.test(document.querySelector(".portrait-drop").textContent));
  await page.save();
  assert.match(read(app, "assets/story/healer.cast.ron"), /portrait: Some\("ui\/portraits\/healer\.png"\)[^]*role: Some\(Heal\)/);
  assert.ok(fs.existsSync(path.join(app.root, "assets/ui/portraits/healer.png")));
  assert.deepEqual((await json(app, "/api/check")).problems.filter((p) => p.severity === "error"), []);
  page.expectNoErrors();
});
