/** The Story tool in a real browser, for tests: on a copy of the project, with what a writer does as one call each. */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { browserPath, startApp } from "../browser.mjs";
import { ROOT } from "../helpers.mjs";
import { oldProject } from "./kit.mjs";

/** The app on a copy of the project with the story as it was when these tests were written. */
export async function startStory() {
  const project = oldProject();
  const app = await startApp({ root: project.root }).catch((e) => {
    project.remove();
    throw e;
  });
  return Object.assign(app, {
    async [Symbol.asyncDispose]() {
      await app.close();
      project.remove();
    },
  });
}

export const skip = browserPath() ? false : "there is no browser here";
const shots = process.env.STUDIO_SHOTS;
export const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** Opens the Story tool, with what these tests need. */
export async function open(app, address = "/story/") {
  const page = await app.open(address);
  await page.waitFor("document.documentElement.dataset.ready");
  const { screenshot } = page;
  // With STUDIO_SHOTS set to a folder, there's a picture of what a test waited for in vain.
  const { until } = page;
  page.until = (...args) => until.apply(page, args).catch(async (e) => {
    if (shots) await screenshot.call(page, path.join(shots, "failed.png")).catch(() => {});
    throw e;
  });
  return Object.assign(page, {
    shot: async (name) => shots && (await screenshot.call(page, path.join(shots, `${name}.png`))),
    /** The text of every card in the graph, by the node's name. */
    cards: () => page.eval(() => Object.fromEntries([...document.querySelectorAll(".node")].map((n) => [n.classList.contains("start-card") ? "#start" : n.querySelector("header b").textContent, n.innerText]))),
    /** Chooses an option by its words, or how they begin. */
    select: (selector, words) =>
      page.eval((s, w) => {
        const e = document.querySelector(s);
        e.value = [...e.options].find((o) => o.textContent.startsWith(w)).value;
        e.dispatchEvent(new Event("change", { bubbles: true }));
      }, selector, words),
    /** What a list to choose from shows. */
    selected: (selector) => page.eval((s) => document.querySelector(s).selectedOptions[0].textContent, selector),
    /** Opens a tab of the panel at the side. */
    tab: (name) => page.eval((t) => [...document.querySelectorAll("[role=tab]")].find((b) => b.textContent.startsWith(t)).click(), name),
    /** A CSS selector for a node's card. */
    card: (id) => page.eval((name) => { const n = [...document.querySelectorAll(".node")].find((e) => e.querySelector("header b").textContent === name); return n ? `.node[data-uid="${n.dataset.uid}"]` : null; }, id),
    /** Chooses something in the picker that's open. */
    async choose(name) {
      await page.waitForSelector(".picker");
      await page.type(name);
      await wait(60);
      await page.key("Enter");
      await page.waitFor(() => !document.querySelector("dialog.picker[open]"));
      // The dialog tells what was chosen a moment after it's gone.
      await wait(60);
    },
    async save() {
      // What a dialog was asked to do happens a moment after it's gone.
      await wait(60);
      await page.key("Ctrl+S");
      await page.waitFor(() => document.querySelector(".statusbar").lastElementChild.textContent === "Saved");
    },
    /** Gives an answer in the play test, with the mouse. */
    async answer(words) {
      const at = await page.eval((w) => {
        const b = [...document.querySelectorAll(".play-overlay .gb-answer")].find((e) => e.textContent.trim() === w)?.getBoundingClientRect();
        return b ? [b.x + b.width / 2, b.y + b.height / 2] : null;
      }, words);
      assert.ok(at, `there's an answer "${words}" in: ${await page.box()}`);
      await page.click(at);
    },
    box: () => page.eval(() => document.querySelector(".play-overlay:not([hidden]) .gb")?.innerText.replace(/\u00a0/g, "") ?? null),
  });
}
export const read = (app, file) => fs.readFileSync(path.join(app.root, file), "utf8");
export const real = (file) => fs.readFileSync(path.join(ROOT, file), "utf8");
export const json = async (app, address) => (await fetch(new URL(address, app.url))).json();

/** Gives the copy of the project the game itself, if it has been built. */
export function addGame(app) {
  const exe = path.join(ROOT, "target/debug/ecs_ro.exe");
  if (!fs.existsSync(exe)) return false;
  fs.mkdirSync(path.join(app.root, "target/debug"), { recursive: true });
  fs.copyFileSync(exe, path.join(app.root, "target/debug/ecs_ro.exe"));
  // A development build looks for its libraries here.
  const libraries = [path.join(ROOT, "target/debug"), path.join(ROOT, "target/debug/deps")].join(path.delimiter);
  if (!process.env.PATH.includes(libraries)) process.env.PATH = `${libraries}${path.delimiter}${process.env.PATH}`;
  return true;
}
