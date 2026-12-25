/** What went wrong when somebody used the Story tool for a day: with the keyboard, in odd ways, and while other things happened. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { open, read, skip, startStory, wait } from "./page.mjs";

/** Puts the caret of the script behind some words. */
const caretAfter = (page, words) =>
  page.eval((w) => {
    const text = document.querySelector(".script-text");
    const at = text.value.indexOf(w) + w.length;
    text.focus();
    text.setSelectionRange(at, at);
  }, words);

test("a node renamed in the script takes along what leads to it, when asked", { skip }, async () => {
  await using app = await startStory();
  const file = "assets/npcs/job_master.dialogue.ron";
  const page = await open(app, `/story/?file=${file}`);
  await page.tab("Script");
  await caretAfter(page, "# not_ready");
  for (let i = 0; i < "not_ready".length; i++) await page.key("Backspace");
  await page.type("too_early");
  await page.waitFor(() => /6 places still lead to not_ready, which is now too_early/.test(document.querySelector(".script-errors").innerText));
  assert.equal(await page.eval(() => document.querySelectorAll(".s-lost").length), 6, "they're marked in the script");
  await page.click("text=Change them too");
  await page.waitFor(() => !document.querySelector(".script-errors").innerText.trim());
  assert.equal(await page.eval(() => document.activeElement.className), "script-text", "one can write on");
  // What isn't finished isn't a mistake while it's being typed; it is after a moment.
  await caretAfter(page, "# too_early\n");
  await page.type("[give ");
  await wait(400);
  assert.equal(await page.text(".script-errors"), "");
  await page.waitForSelector(".script-errors .problem");
  await page.click("text=Take my changes back");
  await page.save();
  const text = read(app, file);
  assert.equal(text.match(/too_early/g).length, 7);
  assert.doesNotMatch(text, /, "not_ready"\)/);
  page.expectNoErrors();
});

test("the keyboard stays in the field that changes what's below it", { skip }, async () => {
  await using app = await startStory();
  const page = await open(app, "/story/?file=assets/story/cold_forge.quest.ron");
  const focused = () => page.eval(() => [document.activeElement.tagName, document.activeElement.selectedOptions?.[0]?.textContent ?? ""]);
  await page.eval(() => document.querySelector(".quest-step select").focus());
  const seen = [await focused()];
  for (let i = 0; i < 2; i++) {
    await page.key("ArrowDown");
    seen.push(await focused());
  }
  assert.ok(seen.every(([tag]) => tag === "SELECT"), JSON.stringify(seen));
  assert.equal(new Set(seen.map(([, words]) => words)).size, seen.length, "each press chose the next one");
  // Undo too, though the list is drawn anew.
  await page.key("Ctrl+Z");
  assert.deepEqual(await focused(), seen.at(-2));
  // A new step begins with what it tells the player, not with its id.
  await page.click("text=Add a step");
  await page.waitFor(() => document.activeElement.tagName === "TEXTAREA");
  await page.type("Rest a while");
  assert.equal(await page.eval(() => [...document.querySelectorAll(".quest-step textarea")].at(-1).value), "Rest a while");

  // A condition in a conversation: what's asked about the quest.
  await page.goto("/story/?file=assets/npcs/blacksmith.dialogue.ron");
  await page.waitForSelector(".start-card");
  await page.click(".start-card header");
  await page.waitForSelector(".condition select");
  await page.eval(() => document.querySelector(".condition select").focus());
  const before = await focused();
  await page.key("ArrowDown");
  assert.equal((await focused())[0], "SELECT");
  assert.notDeepEqual(await focused(), before);
  page.expectNoErrors();
});

test("a new quest from within a conversation is given by who speaks there", { skip }, async () => {
  await using app = await startStory();
  const page = await open(app, "/story/?file=assets/npcs/healer.dialogue.ron");
  await page.tab("Details");
  await page.click(await page.card("hello"));
  await page.click("text=Something happens");
  await page.choose("Start a quest");
  assert.match(await page.text(".effect .pick-field"), /The Cold Forge/, "this conversation asks about it already");
  await page.click(".effect .pick-field");
  await page.click("text=New quest...");
  await page.waitForSelector("dialog[open] input");
  assert.match(await page.text("dialog[open]"), /Healer/);
  await page.type("The Lost Bell");
  await page.click("text=Create");
  await page.waitFor(() => /The Lost Bell/.test(document.querySelector(".effect .pick-field")?.innerText));
  await page.save();
  assert.match(read(app, "assets/story/the_lost_bell.quest.ron"), /giver: Some\("healer"\)/);
  assert.match(read(app, "assets/npcs/healer.dialogue.ron"), /StartQuest\("the_lost_bell"\)/);

  // Where no quest was spoken of, the writer says which: a wrong one would be easy to overlook.
  await page.goto("/story/?file=assets/npcs/sandra.dialogue.ron");
  await page.waitForSelector(".start-card");
  await page.click(await page.card("hello"));
  await page.click("text=Something happens");
  await page.choose("Start a quest");
  assert.match(await page.text(".effect .pick-field"), /Choose/);
  page.expectNoErrors();
});

test("what the test player has done and carries, typed in", { skip }, async () => {
  await using app = await startStory();
  const page = await open(app, "/story/?file=assets/npcs/blacksmith.dialogue.ron");
  await page.tab("Test");
  await page.eval(() => document.querySelector(".state-quest select").focus());
  await page.key("ArrowDown");
  await page.key("Tab");
  await page.key("Ctrl+A");
  await page.type("1");
  await page.key("Enter");
  assert.equal(await page.eval(() => document.activeElement.value), "1", "the number stays under the keyboard");
  // The bag asks what to put in, and goes on with how many.
  await page.click("text=Item");
  await page.choose("Jellopy");
  await page.waitFor(() => document.activeElement.closest("[data-item]")?.dataset.item === "jellopy");
  await page.key("Ctrl+A");
  await page.type("7");
  await page.key("Enter");
  assert.equal(await page.eval(() => document.querySelector('[data-item="jellopy"] input').value), "7");
  page.expectNoErrors();
});

const status = (page) => page.eval(() => document.querySelector(".statusbar").lastElementChild.textContent);
const toasts = (page) => page.eval(() => [...document.querySelectorAll(".toast")].map((t) => t.innerText).join("\n"));

test("words in a script with a mistake aren't lost: not by saving, leaving or a crash", { skip }, async () => {
  await using app = await startStory();
  const file = "assets/npcs/guide.dialogue.ron";
  const page = await open(app, `/story/?file=${file}`);
  await page.tab("Script");
  await caretAfter(page, "# hello\n");
  await page.type("A long evening of writing.\n[give");
  await page.waitFor(() => document.querySelector(".statusbar").lastElementChild.textContent === "Not saved yet");
  await page.key("Ctrl+S");
  await page.waitFor(() => /mistake in the script of guide/.test(document.querySelector(".toast")?.innerText));
  assert.equal(await status(page), "Not saved yet");
  assert.equal(read(app, file).includes("long evening"), false);
  // Leaving asks first. Whoever leaves all the same finds the words when they come back.
  await wait(900);
  page.dialogs.length = 0;
  await page.reload();
  await page.waitFor("document.documentElement.dataset.ready");
  assert.equal(page.dialogs[0]?.type, "beforeunload");
  assert.equal(await status(page), "Saved");
  await page.waitFor(() => /You left without saving on .*: the script of guide/.test(document.querySelector(".banner")?.innerText));
  await page.click("text=Bring it back");
  await page.tab("Script");
  assert.match(await page.eval(() => document.querySelector(".script-text").value), /A long evening of writing\.\n\[give/);
  // Changed in the graph meanwhile: the script says that it would take the place of that.
  await page.click(await page.card("bye"));
  await page.tab("Details");
  await page.eval(() => [...document.querySelectorAll("textarea")].find((t) => /Good luck/.test(t.value)).focus());
  await page.type("Farewell. ");
  await page.tab("Script");
  assert.match(await page.text(".script-errors"), /changed outside of this script meanwhile/);
  await page.click("text=Take my changes back");
  assert.match(await page.eval(() => document.querySelector(".script-text").value), /Farewell\./);
  // Once it's saved there's nothing left to offer.
  await page.save();
  await wait(900);
  await page.reload();
  await page.waitFor("document.documentElement.dataset.ready");
  await wait(200);
  assert.equal(await page.exists(".banner"), false);
  page.expectNoErrors();
});

test("unsaved files come back after the browser stopped, also new ones", { skip }, async () => {
  await using app = await startStory();
  const page = await open(app, "/story/?file=assets/npcs/sandra.dialogue.ron");
  await page.tab("Script");
  await caretAfter(page, "# hello\n");
  await page.type("The wind has turned.\n");
  await page.eval(() => document.querySelector(".rail-button").click());
  await page.click("text=New character");
  await page.waitForSelector("dialog[open] input");
  await page.type("Old Tom");
  await page.click("text=Create");
  await page.waitFor(() => /old_tom/.test(location.search));
  await wait(900);
  // Another page that's open at the same time has nothing to offer: the first one is still there.
  const other = await open(app, "/story/");
  await wait(200);
  assert.equal(await other.exists(".banner"), false);
  await other.close();
  await page.goto("/story/");
  await page.waitFor(() => /sandra\.dialogue\.ron/.test(document.querySelector(".banner")?.innerText));
  await page.click("text=Bring it back");
  await page.save();
  assert.match(read(app, "assets/npcs/sandra.dialogue.ron"), /"The wind has turned\."/);
  assert.match(read(app, "assets/story/old_tom.cast.ron"), /name: "Old Tom"/);
  page.expectNoErrors();
});

test("saving says so when it doesn't work, and an open quest stays open under its new name", { skip }, async () => {
  await using app = await startStory();
  const page = await open(app, "/story/?file=assets/story/cold_forge.quest.ron");
  await page.click(".facts .tag-button");
  await page.waitForSelector("dialog[open] input");
  await page.key("Ctrl+A");
  await page.type("warm_forge");
  await page.click("text=Rename");
  await page.waitFor(() => /warm_forge\.quest\.ron/.test(location.search));
  assert.match(await page.text(".topbar-file"), /The Cold Forge/);
  // As when the server's window was closed.
  await page.eval(() => {
    const { fetch } = window;
    window.fetch = () => ((window.fetch = fetch), Promise.reject(new TypeError("Failed to fetch")));
  });
  await page.key("Ctrl+S");
  await page.waitFor(() => /couldn't be saved/.test(document.querySelector(".toast:last-child")?.innerText));
  assert.match(await toasts(page), /server doesn't answer/);
  assert.equal(await status(page), "Not saved yet");
  await page.save();
  assert.match(read(app, "assets/npcs/blacksmith.dialogue.ron"), /QuestDone\("warm_forge"\)/);
  page.expectNoErrors();
});

test("a tooltip is for what's pointed at, not for what appears under a mouse at rest", { skip }, async () => {
  await using app = await startStory();
  const page = await open(app, "/story/?file=assets/npcs/healer.dialogue.ron");
  const tip = () => page.eval(() => document.querySelector(".tooltip:popover-open")?.textContent ?? "");
  await page.hover("text=Test");
  await page.waitFor(() => /Try this conversation/.test(document.querySelector(".tooltip:popover-open")?.textContent));
  await page.click(".graph-stage .button.primary");
  await wait(700);
  assert.equal(await tip(), "");
  await page.hover(".graph-stage .button.primary");
  await page.hover("text=Cast");
  await page.hover(".graph-stage .button.primary");
  await page.waitFor(() => /Back to writing/.test(document.querySelector(".tooltip:popover-open")?.textContent));
  page.expectNoErrors();
});

test("somebody new can be placed in a level, and is saved for the Map Builder first", { skip }, async () => {
  await using app = await startStory();
  const page = await open(app, "/story/?page=cast");
  await page.click("text=New character");
  await page.waitForSelector("dialog[open] input");
  await page.type("Old Tom");
  await page.click("text=Create");
  await page.waitFor(() => /old_tom/.test(location.search));
  await page.eval(() => (window.open = (address) => (window.opened = address)));
  await page.click("text=Place them in a level...");
  await page.choose("Meadow");
  await page.waitFor(() => window.opened);
  assert.equal(await page.eval(() => window.opened), "/map/?file=assets/levels/meadow/meadow.level.ron");
  assert.match(read(app, "assets/story/old_tom.cast.ron"), /name: "Old Tom"/);
  page.expectNoErrors();
});
