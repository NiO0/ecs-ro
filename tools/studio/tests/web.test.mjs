/** The start page and the shared parts, tried in a real browser on a copy of the project. */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { browserPath, startApp } from "./browser.mjs";
import { fixture } from "./helpers.mjs";

const READY = "document.documentElement.dataset.ready";
const FILE = "assets/npcs/studio_a.dialogue.ron";

describe("in the browser", { skip: !browserPath() && "no Edge or Chrome here" }, () => {
  let app;
  const disk = (file) => path.join(app.root, file);
  before(async () => {
    app = await startApp();
    fs.writeFileSync(disk(FILE), fixture("healer.dialogue.ron"));
  });
  after(() => app?.close());

  const open = async (address) => {
    const page = await app.open(address);
    await page.waitFor(READY);
    return page;
  };

  describe("the start page", () => {
    test("shows the tools, what's new and whether it fits together", async () => {
      const page = await open("/");
      assert.equal(await page.eval(() => document.querySelectorAll(".tool").length), 3);
      const { tools } = await page.eval(() => fetch("/api/studio").then((r) => r.json()));
      // A tool can be opened as soon as its page is there.
      for (const [id, there] of Object.entries(tools)) assert.equal(await page.exists(`a.tool[href='/${id}/']`), there, id);
      assert.equal(await page.eval(() => document.querySelectorAll(".tool .tag").length), Object.values(tools).filter((t) => !t).length);
      assert.ok(await page.eval(() => document.querySelectorAll(".recent").length > 3));
      assert.match(await page.text(".result"), /fits together|to fix|to look at/);
      page.expectNoErrors();
      await page.close();
    });

    test("notices a new and a broken file by itself", async () => {
      const page = await open("/");
      fs.writeFileSync(disk("assets/npcs/studio_broken.dialogue.ron"), "(start: ");
      await page.waitFor(() => document.querySelector(".recent .path")?.textContent.includes("studio_broken"));
      await page.waitFor(() => /to fix/.test(document.querySelector(".result").textContent));
      assert.match(await page.text(".result"), /studio_broken/);
      fs.rmSync(disk("assets/npcs/studio_broken.dialogue.ron"));
      await page.waitFor(() => !/studio_broken/.test(document.body.textContent));
      page.expectNoErrors();
      await page.close();
    });

    test("copes with a project that has almost nothing", async () => {
      const root = fs.mkdtempSync(path.join(path.dirname(app.root), "studio-test-"));
      fs.mkdirSync(path.join(root, "assets"));
      try {
        await using bare = await startApp({ root });
        const page = await bare.open("/");
        await page.waitFor(READY);
        assert.equal(await page.eval(() => document.querySelectorAll(".tool").length), 3);
        assert.match(await page.text("main"), /Nothing yet/);
        page.expectNoErrors();
      } finally {
        fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
      }
    });
  });

  describe("the shared parts", () => {
    let page;
    before(async () => {
      page = await open("/shared/demo.html");
    });

    test("everything on the demo page loads, WebGL too", async () => {
      assert.ok(app.renderer);
      page.expectNoErrors(/nothing\.png/);
      const drawn = await page.eval(() => {
        const [canvas] = document.querySelectorAll(".samples canvas");
        const { data } = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height);
        return new Set(new Uint32Array(data.buffer)).size;
      });
      assert.ok(drawn > 10, `the character is drawn (${drawn} colours)`);
    });

    test("a field changes the document, and Ctrl+Z takes it back", async () => {
      const name = ".field input[type=text], .field input:not([type])";
      await page.fill(name, "Ada");
      await page.key("Enter");
      const canUndo = () => page.eval(() => !document.querySelector("[aria-label^='Undo']").disabled);
      assert.equal(await canUndo(), true);
      await page.eval(() => document.activeElement.blur());
      await page.key("Ctrl+Z");
      assert.equal(await page.eval((s) => document.querySelector(s).value, name), "Healer");
      await page.key("Ctrl+Y");
      assert.equal(await page.eval((s) => document.querySelector(s).value, name), "Ada");
      await page.key("Ctrl+Z");
      assert.equal(await canUndo(), false);
    });

    test("shortcuts choose tools, but not while typing", async () => {
      const tool = () => page.eval(() => document.querySelector(".statusbar").textContent.match(/Tool: (select|brush|eraser|bucket)/)[1]);
      await page.eval(() => document.activeElement.blur());
      await page.key("e");
      assert.equal(await tool(), "eraser");
      await page.click("input[type=search]");
      await page.type("v");
      assert.equal(await tool(), "eraser");
      await page.fill("input[type=search]", "");
      await page.eval(() => document.activeElement.blur());
      await page.key("b");
      assert.equal(await tool(), "brush");
    });

    test("the picker finds, chooses with the keyboard, and gives up with Escape", async () => {
      await page.click("text=Pick");
      await page.waitForSelector(".picker");
      await page.type("well");
      await page.key("Enter");
      await page.waitFor(() => /Picked \w*well/.test(document.body.textContent));
      await page.click("text=Pick");
      await page.waitForSelector(".picker");
      await page.type("x");
      await page.key("Escape");
      await page.waitFor(() => !document.querySelector("dialog[open]"));
    });

    test("? shows the shortcuts", async () => {
      await page.eval(() => document.activeElement.blur());
      await page.key("?");
      await page.waitForSelector(".shortcut-sheet");
      assert.match(await page.text(".shortcut-sheet"), /Eraser/);
      await page.key("Escape");
      await page.waitFor(() => !document.querySelector("dialog[open]"));
    });
  });

  describe("files", () => {
    let page;
    before(async () => {
      page = await open("/shared/demo.html");
      await page.eval(async (file) => {
        const { FileSet } = await import("/shared/api.js");
        globalThis.heard = [];
        globalThis.files = new FileSet({ onexternal: (changes) => heard.push(...changes.map((c) => c.path)) });
        globalThis.text = await files.read(file);
      }, FILE);
    });
    const save = (words) => page.eval((file, w) => void (globalThis.outcome = null, files.save({ [file]: text + w }).then((o) => (globalThis.outcome = o))), FILE, words);
    const outcome = () => page.waitFor("globalThis.outcome");
    const onDisk = () => fs.readFileSync(disk(FILE), "utf8");

    test("saves, and doesn't take its own save for a stranger's", async () => {
      await save("// one\n");
      assert.deepEqual(await outcome(), { saved: true, reload: false, paths: [FILE] });
      assert.match(onDisk(), /\/\/ one\n$/);
      await new Promise((r) => setTimeout(r, 600));
      assert.deepEqual(await page.eval("heard"), []);
    });

    test("hears of a change from outside, and asks before writing over it", async () => {
      fs.writeFileSync(disk(FILE), "theirs");
      await page.waitFor("heard.length");
      await save("// two\n");
      await page.waitForSelector("dialog[open]");
      assert.match(await page.text("dialog[open]"), /has changed[^]*studio_a/);
      assert.equal(onDisk(), "theirs");
      await page.click("text=Cancel");
      assert.deepEqual(await outcome(), { saved: false, reload: false, paths: [FILE] });

      await save("// two\n");
      await page.click("text=Open the one on the disk");
      assert.equal((await outcome()).reload, true);
      assert.equal(onDisk(), "theirs");

      await save("// two\n");
      await page.click("text=Keep mine");
      assert.equal((await outcome()).saved, true);
      assert.match(onDisk(), /\/\/ two\n$/);
      // Theirs isn't lost.
      const kept = fs.readdirSync(disk(".studio/backups"), { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => fs.readFileSync(path.join(e.parentPath, e.name), "utf8"));
      assert.ok(kept.includes("theirs"));
    });

    test("a deleted file can be saved again", async () => {
      fs.rmSync(disk(FILE));
      await save("// three\n");
      await page.waitForSelector("dialog[open]");
      assert.match(await page.text("dialog[open]"), /was deleted/);
      await page.click("text=Save it again");
      assert.equal((await outcome()).saved, true);
      assert.match(onDisk(), /\/\/ three\n$/);
    });

    test("unsaved work is asked about before the page is left", async () => {
      await page.fill(".field input[type=text], .field input:not([type])", "Bea");
      await page.key("Enter");
      await page.click(".topbar a[href]");
      await page.waitForSelector("dialog[open]");
      assert.match(await page.text("dialog[open]"), /aren't saved yet/);
      await page.click("text=Cancel");
      await page.waitFor(() => !document.querySelector("dialog[open]"));
      assert.equal(new URL(await page.eval("location.href")).pathname, "/shared/demo.html");
    });
  });
});
