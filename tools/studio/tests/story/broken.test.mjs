// A mistake in one file never keeps the Story tool from opening, and never costs what's in it.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { open, read, skip, startStory, wait } from "./page.mjs";

const NOTES = "art/story/story.json";
const LEVEL = "assets/levels/test_field/test_field.level.ron";
/** One mistake for every kind of file, as somebody makes it by hand. */
const DAMAGE = {
  [NOTES]: [/,\n/, "\n"],
  [LEVEL]: ["name:", "name"],
  "assets/looks.ron": ["default:", "default"],
  "assets/npcs/guide.dialogue.ron": ['"bye": (', '"hello": ('],
  "assets/story/cold_forge.quest.ron": ["steps: [", "steps: ("],
  "assets/story/healer.cast.ron": ["name:", "name"],
};
const write = (app, file, text) => fs.writeFileSync(path.join(app.root, file), text);
function damage(app, files = Object.keys(DAMAGE)) {
  const before = {};
  for (const file of files) {
    before[file] = read(app, file);
    const text = before[file].replace(...DAMAGE[file]);
    assert.notEqual(text, before[file], file);
    write(app, file, text);
  }
  return before;
}
const main = (page) => page.eval(() => document.querySelector("main").innerText);
const banner = (page) => page.eval(() => [...document.querySelectorAll(".banner")].map((b) => b.innerText).join("\n"));

test("the good files open, and the bad ones are named with their line", { skip }, async () => {
  await using app = await startStory();
  damage(app);
  const bad = Object.fromEntries(Object.keys(DAMAGE).map((file) => [file, read(app, file)]));
  const page = await open(app, "/story/?page=problems");
  assert.match(await banner(page), /6 files can't be read.*Studio leaves them as they are/);
  const check = await main(page);
  for (const [file, line] of [[NOTES, 3], [LEVEL, 5], ["assets/looks.ron", 8], ["assets/story/cold_forge.quest.ron", 16], ["assets/story/healer.cast.ron", 2]]) assert.match(check, new RegExp(`${file.replaceAll(".", "\\.")}\\nThis file can't be read: .*\\nline ${line}\\n`));
  assert.match(check, /two entries are called "hello"/);
  // Nothing else is wrong because of them.
  assert.doesNotMatch(check, /there is no quest|nobody called|Nobody in a level/i);
  // The lists have them too.
  await page.goto("/story/?file=assets/npcs/blacksmith.dialogue.ron");
  await page.waitFor("document.documentElement.dataset.ready");
  assert.match(await page.eval(() => document.querySelector(".item-list").innerText), /Can't be read\s+guide/);
  // Work on the rest is saved, and they stay as they are.
  await page.tab("Script");
  await page.eval(() => document.querySelector(".script-text").focus());
  await page.key("Ctrl+Home");
  await page.key("End");
  await page.key("Enter");
  await page.type("Mind the sparks.");
  await page.save();
  assert.match(read(app, "assets/npcs/blacksmith.dialogue.ron"), /Mind the sparks/);
  for (const [file, text] of Object.entries(bad)) assert.equal(read(app, file), text, file);
  page.expectNoErrors();
});

test("the board isn't written over while its file can't be read, and is put right in place", { skip }, async () => {
  await using app = await startStory();
  const { [NOTES]: good } = damage(app, [NOTES]);
  const bad = read(app, NOTES);
  const page = await open(app, "/story/?page=board");
  assert.match(await main(page), /The story board can't be read\s+There's a mistake in story\.json, line 3/);
  await page.key("N");
  await page.key("Ctrl+S");
  await wait(300);
  assert.equal(read(app, NOTES), bad);
  await page.click("main .button.primary");
  await page.waitForSelector(".repair-text");
  // The line is chosen, and there's nothing to save as long as it's wrong.
  assert.equal(await page.eval(() => { const t = document.querySelector(".repair-text"); return t.value.slice(0, t.selectionStart).split("\n").length; }), 3);
  assert.equal(await page.eval(() => document.querySelector("dialog footer .primary").disabled), true);
  await page.key("ArrowLeft");
  await page.key("ArrowLeft");
  await page.type(",");
  assert.match(await page.text(".repair-told"), /It can be read now/);
  await page.click("text=Save the file");
  await page.waitForSelector(".chapter");
  assert.equal(read(app, NOTES), good);
  await page.waitFor(() => !document.querySelector(".banner"));
  page.expectNoErrors();
});

test("a file that breaks while it's open goes away and comes back, and unsaved work in it stays", { skip }, async () => {
  await using app = await startStory();
  const file = "assets/npcs/healer.dialogue.ron";
  const good = read(app, file);
  const page = await open(app, `/story/?file=${file}`);
  write(app, file, good.replace("start:", "start"));
  await page.waitFor(() => /healer\.dialogue\.ron can't be read/.test(document.querySelector(".banner")?.innerText));
  write(app, file, good);
  await page.waitFor(() => !document.querySelector(".banner"));
  await page.goto(`/story/?file=${file}`);
  await page.waitFor("document.documentElement.dataset.ready");
  await page.click(await page.card("hello"));
  await page.tab("Details");
  await page.eval(() => [...document.querySelectorAll("textarea.line")][0].focus());
  await page.type("Mine. ");
  write(app, file, good.replace("start:", "start"));
  await page.waitFor(() => /you have unsaved changes in it/.test(document.querySelector(".banner")?.innerText));
  await page.key("Ctrl+S");
  await page.click("text=Keep mine");
  await page.waitFor(() => document.querySelector(".statusbar").lastElementChild.textContent === "Saved");
  assert.match(read(app, file), /start: .*[^]*wounds\?Mine\. /);
  page.expectNoErrors(/409/);
});
