/**
 * Tries Studio's pages in a real browser: headless Edge (or Chrome), driven over its DevTools protocol. Needs
 * nothing but Node 22+ and the browser. Each run has a server on a free port, a browser with a new profile in the
 * temporary folder, and closes only those.
 *
 * ```js
 * import { test } from "node:test";
 * import { startApp } from "../browser.mjs";
 *
 * test("the brush paints", async () => {
 *   await using app = await startApp();              // on a COPY of the project, removed afterwards
 *   const page = await app.open("/map/");
 *   await page.waitFor("document.documentElement.dataset.ready");
 *   await page.click("[aria-label=Brush]");          // waits for it, scrolls to it, presses it like a person would
 *   await page.drag([400, 300], [500, 340]);         // CSS pixels in the window
 *   await page.key("Ctrl+Z");
 *   await page.type("Old Mill");                     // into what has the focus
 *   assert.equal(await page.eval(() => document.title), "...");
 *   await page.screenshot("C:/.../shot.png");        // then look at it
 *   page.expectNoErrors();                           // console errors, uncaught exceptions, failed requests
 * });
 * ```
 *
 * Name such tests `tests/<tool>/<what>.test.mjs`: `node --test tools/studio/tests/` runs them all. Turn off slow ones with
 * `{ skip: !browserPath() }` where there may be no browser.
 *
 * **startApp({ root, size, scale, gpu, audio, blender })**: `root`: a project folder to work on instead of a fresh copy. Only give the real one
 * (`ROOT` in helpers.mjs) to look, never to save. `size` [1600, 900], `scale` 1 (device pixels per CSS pixel).
 * `blender`: options for the server's Blender; its windows are never opened here unless a test brings its own `window`.
 * `gpu`: "auto" uses the graphics card if WebGL works with it, else a slower software one; `false` only the latter.
 * Gives `{ open(path) → Page, url, root, renderer, close() }`; `renderer` names what draws WebGL.
 *
 * **Selectors** are CSS, or `text=Save` for the innermost element with exactly that text or label. **Places** are a selector
 * (its middle), or `[x, y]`. **Page** has: `goto(path)` `reload()` `eval(fn | text, ...args)` `waitFor(fn | text, ...args)` `waitForSelector(selector)` `exists(selector)`
 * `text(selector)` `rect(selector)` `click(place, {button, count, modifiers, at})` `doubleClick` `rightClick` `hover(place)` `down/up/move` `drag(from, to, {steps, modifiers, button, hold})`
 * `wheel(place, dy, {modifiers})` `key("Ctrl+Shift+Z", {hold})` `type(text)` `fill(selector, text)` `upload(selector, files)` `screenshot(file, {of})` `errors` `messages`
 * `expectNoErrors(except)` `close()`. The browser's own "leave this page?" is answered with yes and noted in `page.dialogs`; set
 * `page.leave = false` to answer no.
 *
 * From the command line, for a quick look at the real project (saves nothing):
 *
 *     node tools/studio/tests/browser.mjs /shared/demo.html shot.png [--size 1600x900] [--wait 1000] [--root <project>]
 */

import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { startServer } from "../server.mjs";
import { ROOT, makeProject } from "./helpers.mjs";

const TIMEOUT = 10_000;
const MODIFIERS = { Alt: 1, Ctrl: 2, Meta: 4, Shift: 8 };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** The browser's program, or null. `STUDIO_BROWSER` names another one. */
export function browserPath() {
  const { STUDIO_BROWSER, ProgramFiles, LOCALAPPDATA } = process.env;
  const x86 = process.env["ProgramFiles(x86)"];
  const found = [
    STUDIO_BROWSER,
    ...[x86, ProgramFiles].flatMap((p) => p && [`${p}/Microsoft/Edge/Application/msedge.exe`, `${p}/Google/Chrome/Application/chrome.exe`]),
    LOCALAPPDATA && `${LOCALAPPDATA}/Google/Chrome/Application/chrome.exe`,
    "/usr/bin/microsoft-edge", "/usr/bin/google-chrome", "/usr/bin/chromium", "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
  ];
  return found.find((p) => p && fs.existsSync(p)) ?? null;
}

/** A server and a browser for it. See the top of this file. */
export async function startApp({ root, size = [1600, 900], scale = 1, gpu = "auto", audio = false, blender = {} } = {}) {
  const project = root ? { root, remove() {} } : makeProject({ audio });
  let server;
  let browser;
  try {
    server = await startServer({ root: project.root, port: 0, blender: { window: async () => {}, ...blender } });
    browser = await Browser.start({ size, scale, gpu });
  } catch (e) {
    await server?.close();
    project.remove();
    throw e;
  }
  const pages = [];
  const close = async () => {
    await browser.close();
    await server.close();
    project.remove();
  };
  return {
    url: server.url,
    root: project.root,
    renderer: browser.renderer,
    async open(address = "/") {
      const page = await browser.newPage(new URL(address, server.url).href);
      pages.push(page);
      return page;
    },
    close,
    [Symbol.asyncDispose]: close,
  };
}

// ------------------------------------------------------------------------------------------------

class Browser {
  static async start({ size, scale, gpu }) {
    const program = browserPath();
    if (!program) throw new Error("There is no Edge or Chrome here. Set STUDIO_BROWSER to the browser's program.");
    // Without a graphics card (or its driver) WebGL is drawn by the processor.
    for (const software of gpu === false ? [true] : [false, true]) {
      const browser = new Browser();
      try {
        await browser.launch(program, size, scale, software);
        const page = await browser.newPage("about:blank");
        browser.renderer = await page.eval(() => {
          const gl = document.createElement("canvas").getContext("webgl2");
          const info = gl?.getExtension("WEBGL_debug_renderer_info");
          return gl ? String(info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER)) : null;
        });
        await page.close();
      } catch (e) {
        await browser.close();
        throw e;
      }
      if (browser.renderer || software) return browser;
      await browser.close();
    }
  }

  async launch(program, [width, height], scale, software) {
    this.size = [width, height];
    this.scale = scale;
    this.profile = fs.mkdtempSync(path.join(os.tmpdir(), "studio-browser-"));
    const flags = [
      "--headless=new", "--remote-debugging-port=0", `--user-data-dir=${this.profile}`, `--window-size=${width},${height}`,
      "--no-first-run", "--no-default-browser-check", "--disable-extensions", "--disable-sync", "--disable-component-update", "--disable-background-networking",
      "--disable-default-apps", "--mute-audio", "--disable-background-timer-throttling", "--disable-renderer-backgrounding", "--disable-backgrounding-occluded-windows",
      "--disable-features=Translate,msEdgeSidebarV2,msSmartScreenProtection", "--autoplay-policy=no-user-gesture-required",
      ...(software ? ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] : ["--ignore-gpu-blocklist"]),
      "about:blank",
    ];
    this.child = spawn(program, flags, { stdio: "ignore" });
    let gone = null;
    this.child.on("error", (e) => (gone = e.message));
    this.child.on("exit", (code) => (gone ??= `it ended with ${code}`));
    const portFile = path.join(this.profile, "DevToolsActivePort");
    const until = Date.now() + 30_000;
    let lines = [];
    while (lines.length < 2) {
      if (Date.now() > until || (gone && !fs.existsSync(portFile))) {
        await this.close();
        throw new Error(`The browser didn't start: ${gone ?? "it took too long"}.`);
      }
      await sleep(50);
      try {
        lines = fs.readFileSync(portFile, "utf8").trim().split("\n");
      } catch {
        lines = []; // not there yet, or the browser is just writing it (Windows then says EBUSY)
      }
    }
    this.connection = await Connection.open(`ws://127.0.0.1:${lines[0].trim()}${lines[1].trim()}`);
    const { processInfo } = await this.connection.send("SystemInfo.getProcessInfo").catch(() => ({ processInfo: [] }));
    this.pid = processInfo.find((p) => p.type === "browser")?.id ?? this.child.pid;
  }

  async newPage(url) {
    const { targetId } = await this.connection.send("Target.createTarget", { url: "about:blank" });
    const { sessionId } = await this.connection.send("Target.attachToTarget", { targetId, flatten: true });
    const page = new Page(this.connection, sessionId, targetId);
    await page.prepare(this.size, this.scale);
    if (url !== "about:blank") await page.goto(url);
    return page;
  }

  /** Ends this browser (by its own process number if it doesn't listen) and removes its profile. */
  async close() {
    if (this.closed) return;
    this.closed = true;
    const ended = new Promise((resolve) => (this.child.exitCode !== null ? resolve() : this.child.on("exit", resolve)));
    await Promise.race([this.connection?.send("Browser.close").catch(() => {}), sleep(2000)]);
    await Promise.race([ended, sleep(4000)]);
    if (this.child.exitCode === null && this.pid) {
      if (process.platform === "win32") await new Promise((resolve) => execFile("taskkill", ["/PID", String(this.pid), "/T", "/F"], () => resolve()));
      else this.child.kill("SIGKILL");
    }
    this.connection?.close();
    // Its last helpers may still hold a file for a moment.
    for (let tries = 0; tries < 20; tries++) {
      try {
        fs.rmSync(this.profile, { recursive: true, force: true });
        return;
      } catch {
        await sleep(200);
      }
    }
  }
}

/** The DevTools protocol: numbered commands and their answers, and events. */
class Connection {
  static open(url) {
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(url);
      socket.onopen = () => resolve(new Connection(socket));
      socket.onerror = () => reject(new Error("Couldn't connect to the browser."));
    });
  }

  constructor(socket) {
    this.socket = socket;
    this.next = 1;
    this.waiting = new Map();
    this.listeners = new Map();
    socket.onmessage = ({ data }) => {
      const message = JSON.parse(data);
      if (message.id) {
        const { resolve, reject, method } = this.waiting.get(message.id) ?? {};
        this.waiting.delete(message.id);
        if (message.error) reject?.(new Error(`${method}: ${message.error.message}`));
        else resolve?.(message.result);
      } else this.listeners.get(message.sessionId)?.(message.method, message.params);
    };
    socket.onclose = () => {
      for (const { reject } of this.waiting.values()) reject(new Error("The browser is gone."));
      this.waiting.clear();
    };
  }

  send(method, params = {}, sessionId) {
    return new Promise((resolve, reject) => {
      if (this.socket.readyState !== WebSocket.OPEN) return reject(new Error("The browser is gone."));
      const id = this.next++;
      this.waiting.set(id, { resolve, reject, method });
      this.socket.send(JSON.stringify({ id, method, params, sessionId }));
    });
  }

  close() {
    this.socket.close();
  }
}

/** Runs in the page: finds what a selector means. */
const FIND = `(selector) => {
  if (!selector.startsWith("text=")) return document.querySelector(selector);
  const wanted = selector.slice(5);
  const shown = (e) => e.checkVisibility({ visibilityProperty: true });
  const modal = [...document.querySelectorAll("dialog[open]:modal, .menu:popover-open")].at(-1);
  const all = [...(modal ?? document.body).querySelectorAll("*")].filter((e) => (e.textContent.trim() === wanted || e.getAttribute("aria-label") === wanted) && shown(e));
  const inner = all.find((e) => !all.some((o) => o !== e && e.contains(o)));
  return inner?.closest("button, a, label, [role=option], [role=tab]") ?? inner ?? null;
}`;

export class Page {
  constructor(connection, session, target) {
    Object.assign(this, { connection, session, target });
    /** What went wrong in the page. @type {string[]} */
    this.errors = [];
    /** Everything it wrote to the console. @type {{type: string, text: string}[]} */
    this.messages = [];
    this.dialogs = [];
    this.leave = true;
    this.mouse = [0, 0];
    this.loads = 0;
    connection.listeners.set(session, (method, params) => this.hear(method, params));
  }

  send(method, params) {
    return this.connection.send(method, params, this.session);
  }

  async prepare([width, height], deviceScaleFactor) {
    // Not "Network": it tells of every request with all that it sends, and a save of a few megabytes is more than Node's WebSocket takes in one
    // message. Requests that fail are told by "Log".
    await Promise.all(["Page.enable", "Runtime.enable", "Log.enable", "DOM.enable"].map((m) => this.send(m)));
    await this.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor, mobile: false });
    await this.send("Emulation.setFocusEmulationEnabled", { enabled: true });
  }

  hear(method, params) {
    if (method === "Runtime.consoleAPICalled") {
      const text = params.args.map((a) => a.value ?? a.description ?? a.unserializableValue ?? a.type).join(" ");
      this.messages.push({ type: params.type, text });
      if (params.type === "error" || params.type === "assert") this.errors.push(text);
    } else if (method === "Runtime.exceptionThrown") {
      const { exception, text, url, lineNumber } = params.exceptionDetails;
      this.errors.push(`${exception?.description ?? `${text} ${exception?.value ?? ""}`} (${url ?? "page"}:${(lineNumber ?? 0) + 1})`);
    } else if (method === "Log.entryAdded" && params.entry.level === "error") {
      this.errors.push(`${params.entry.text} ${params.entry.url ?? ""}`.trim());
    } else if (method === "Page.loadEventFired") {
      this.loads++;
    } else if (method === "Page.javascriptDialogOpening") {
      this.dialogs.push({ type: params.type, message: params.message });
      this.send("Page.handleJavaScriptDialog", { accept: this.leave }).catch(() => {});
    }
  }

  // ---- Going ----

  /** Goes to an address (a path is enough) and waits until it has loaded. */
  async goto(address) {
    const url = /^\w+:/.test(address) ? address : new URL(address, await this.eval(() => location.href)).href;
    const { loads } = this;
    const { errorText } = await this.send("Page.navigate", { url });
    if (errorText) throw new Error(`${url}: ${errorText}`);
    await this.until(() => this.loads > loads, `${url} to load`, 30_000);
  }

  async reload() {
    const { loads } = this;
    await this.send("Page.reload");
    await this.until(() => this.loads > loads, "the page to load again", 30_000);
  }

  async close() {
    await this.connection.send("Target.closeTarget", { targetId: this.target }).catch(() => {});
  }

  // ---- Asking ----

  /** Runs a function (with JSON arguments) or an expression in the page, waits for a promise, and gives the result. */
  async eval(code, ...args) {
    const expression = typeof code === "function" ? `(${code})(${args.map((a) => JSON.stringify(a) ?? "undefined").join(",")})` : code;
    const { result, exceptionDetails } = await this.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true, userGesture: true });
    if (exceptionDetails) throw new Error(`In the page: ${exceptionDetails.exception?.description ?? exceptionDetails.text}`);
    return result.value;
  }

  async until(check, what, timeout = TIMEOUT) {
    const end = Date.now() + timeout;
    for (let wait = 10; ; wait = Math.min(wait * 1.5, 100)) {
      const value = await check();
      if (value) return value;
      if (Date.now() > end) throw new Error(`Waited too long for ${what}.${this.errors.length ? ` Errors in the page: ${this.errors.slice(-3).join(" | ")}` : ""}`);
      await sleep(wait);
    }
  }

  /** Waits until a function or expression gives something true, and gives that (just true for an element). */
  waitFor(code, ...args) {
    if (typeof code === "function") code = `(async (...args) => { const v = await (${code})(...args); return v instanceof Node ? true : v; })(${args.map((a) => JSON.stringify(a) ?? "undefined").join(",")})`;
    return this.until(() => this.eval(code).catch((e) => (/Cannot find context|Execution context|navigated/.test(e.message) ? false : Promise.reject(e))), String(code).slice(0, 200));
  }

  /** Waits until an element is there and shown. */
  waitForSelector(selector) {
    return this.until(() => this.eval(`(() => { const e = (${FIND})(${JSON.stringify(selector)}); return Boolean(e?.checkVisibility({ visibilityProperty: true })); })()`), `"${selector}" to be shown`);
  }

  exists(selector) {
    return this.eval(`Boolean((${FIND})(${JSON.stringify(selector)}))`);
  }

  /** The text of an element, or a field's value. */
  text(selector) {
    return this.eval(`(() => { const e = (${FIND})(${JSON.stringify(selector)}); return e && ("value" in e && e.tagName !== "BUTTON" && e.tagName !== "LI" ? e.value : e.textContent.trim()); })()`);
  }

  /** Where an element is: `{x, y, width, height}`, or null. */
  rect(selector) {
    return this.eval(`(() => { const r = (${FIND})(${JSON.stringify(selector)})?.getBoundingClientRect(); return r ? { x: r.x, y: r.y, width: r.width, height: r.height } : null; })()`);
  }

  // ---- Mouse ----

  /** A place in the window: `[x, y]` as it is; for a selector its middle, or `at: [x, y]` from its corner, once it's there and nothing covers it. */
  async place(where, { at } = {}) {
    if (Array.isArray(where)) return where;
    let why = "";
    return this.until(async () => {
      const found = await this.eval(`(() => {
        const e = (${FIND})(${JSON.stringify(where)});
        if (!e) return "it isn't there";
        if (e.matches(":disabled")) return "it's disabled";
        const inView = (r) => r.top >= 0 && r.left >= 0 && r.bottom <= innerHeight && r.right <= innerWidth;
        if (!inView(e.getBoundingClientRect())) e.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
        const r = e.getBoundingClientRect();
        if (!r.width || !r.height) return "it isn't shown";
        const at = ${JSON.stringify(at ?? null)};
        const [x, y] = at ? [r.left + at[0], r.top + at[1]] : [r.left + r.width / 2, r.top + r.height / 2];
        const top = document.elementFromPoint(x, y);
        if (!top || !(e.contains(top) || top.contains(e) || top.closest("label")?.contains(e))) return "it's covered by " + (top ? top.outerHTML.slice(0, 120) : "nothing");
        return [x, y];
      })()`);
      if (typeof found === "string") why = found;
      return Array.isArray(found) && found;
    }, `"${where}" to be pressed`).catch((e) => {
      throw new Error(`${e.message} (${why})`);
    });
  }

  async mouseEvent(type, [x, y], { button = "none", buttons = 0, count = 0, modifiers = [], ...more } = {}) {
    this.mouse = [x, y];
    await this.send("Input.dispatchMouseEvent", { type, x, y, button, buttons, clickCount: count, modifiers: bits(modifiers), pointerType: "mouse", ...more });
  }

  async hover(where, options) {
    await this.mouseEvent("mouseMoved", await this.place(where, options), options);
  }

  move(where, options) {
    return this.hover(where, { ...options, buttons: this.held ? BUTTONS[this.held] : 0, button: this.held ?? "none" });
  }

  async down(where, { button = "left", count = 1, modifiers } = {}) {
    if (where) await this.hover(where, { modifiers });
    this.held = button;
    await this.mouseEvent("mousePressed", this.mouse, { button, buttons: BUTTONS[button], count, modifiers });
  }

  async up({ button = this.held ?? "left", count = 1, modifiers } = {}) {
    this.held = undefined;
    await this.mouseEvent("mouseReleased", this.mouse, { button, count, modifiers });
  }

  /** @param {string | [number, number]} where @param {{button?: "left" | "middle" | "right", count?: number, modifiers?: string[], at?: [number, number]}} [options] */
  async click(where, { button = "left", count = 1, modifiers, at } = {}) {
    await this.hover(where, { modifiers, at });
    for (let n = 1; n <= count; n++) {
      await this.down(null, { button, count: n, modifiers });
      await this.up({ button, count: n, modifiers });
    }
  }

  doubleClick(where, options) {
    return this.click(where, { ...options, count: 2 });
  }

  rightClick(where, options) {
    return this.click(where, { ...options, button: "right" });
  }

  /** Presses at one place, moves to another in steps, and lets go. `hold`: a function to call before letting go. */
  async drag(from, to, { steps = 12, button = "left", modifiers, at, hold } = {}) {
    const [x0, y0] = await this.place(from, { at });
    await this.down([x0, y0], { button, modifiers });
    const [x1, y1] = await this.place(to);
    for (let i = 1; i <= steps; i++) {
      await this.mouseEvent("mouseMoved", [x0 + ((x1 - x0) * i) / steps, y0 + ((y1 - y0) * i) / steps], { button, buttons: BUTTONS[button], modifiers });
      await sleep(8);
    }
    await hold?.();
    await this.up({ button, modifiers });
  }

  /** Turns the wheel; `dy` > 0 is towards you. */
  async wheel(where, dy, { modifiers, dx = 0 } = {}) {
    await this.mouseEvent("mouseWheel", await this.place(where), { modifiers, deltaX: dx, deltaY: dy });
  }

  // ---- Keys ----

  /** Presses a key with what's held: "A" (the key, without Shift), "Ctrl+S", "Ctrl+Shift+Z", "Enter", "Space", "Del", "Shift+1", "?". `hold`: called while it's down. */
  async key(name, { hold } = {}) {
    const parts = name === "+" ? ["+"] : name.endsWith("++") ? [...name.slice(0, -2).split("+"), "+"] : name.split("+");
    const modifiers = parts.slice(0, -1);
    const held = [];
    for (const m of modifiers) {
      held.push(m);
      await this.keyEvent("rawKeyDown", KEYS[m], held);
    }
    const key = keyOf(parts.at(-1), modifiers.includes("Shift"));
    const shift = key.shift && !modifiers.includes("Shift") ? ["Shift"] : [];
    const text = modifiers.some((m) => m !== "Shift") ? undefined : key.text;
    await this.keyEvent(text ? "keyDown" : "rawKeyDown", { ...key, text }, [...modifiers, ...shift]);
    await hold?.();
    await this.keyEvent("keyUp", key, [...modifiers, ...shift]);
    for (const m of modifiers.reverse()) {
      held.pop();
      await this.keyEvent("keyUp", KEYS[m], held);
    }
  }

  async keyEvent(type, { key, code, number, text }, modifiers) {
    await this.send("Input.dispatchKeyEvent", { type, key, code, windowsVirtualKeyCode: number, nativeVirtualKeyCode: number, modifiers: bits(modifiers), ...(type === "keyDown" ? { text } : {}) });
  }

  /** Types text into what has the focus, key by key. */
  async type(text) {
    for (const c of text) {
      if (c === "\n") await this.key("Enter");
      else if (/^[A-Z]$/.test(c)) await this.key(`Shift+${c}`);
      else if (c >= " " && c <= "~") await this.key(c === " " ? "Space" : c);
      else await this.send("Input.insertText", { text: c });
    }
  }

  /** Replaces a text field's content, and leaves the field. */
  async fill(selector, text) {
    await this.click(selector);
    await this.key("Ctrl+A");
    if (text) await this.type(text);
    else await this.key("Del");
    await this.eval(() => document.activeElement?.blur());
  }

  /** Gives files to an `<input type="file">`. @param {string} selector @param {string[]} files full paths */
  async upload(selector, files) {
    const { result } = await this.send("Runtime.evaluate", { expression: `(${FIND})(${JSON.stringify(selector)})` });
    await this.send("DOM.setFileInputFiles", { files, objectId: result.objectId });
  }

  // ---- Looking ----

  /** Saves a picture of the window, or of one element (`of`: a selector). */
  async screenshot(file, { of } = {}) {
    // Things that fade in are shown whole, and two frames later what was just asked for has been drawn.
    await this.eval(() => {
      for (const a of document.getAnimations()) if (Number.isFinite(a.effect.getComputedTiming().endTime)) a.finish();
      return new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));
    });
    const box = of && (await this.rect(of));
    if (of && !box) throw new Error(`There is no ${of} to take a picture of.`);
    const { data } = await this.send("Page.captureScreenshot", { format: "png", ...(box ? { clip: { ...box, scale: 1 } } : {}) });
    fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
    fs.writeFileSync(file, Buffer.from(data, "base64"));
    return file;
  }

  /** Fails if anything went wrong in the page. @param {RegExp} [except] what's expected */
  expectNoErrors(except) {
    const bad = this.errors.filter((e) => !except?.test(e));
    if (bad.length) throw new Error(`Errors in the page:\n${bad.join("\n")}`);
  }
}

const BUTTONS = { left: 1, right: 2, middle: 4 };
const bits = (modifiers = []) => modifiers.reduce((sum, m) => sum | MODIFIERS[m], 0);

const KEYS = {
  Ctrl: { key: "Control", code: "ControlLeft", number: 17 },
  Shift: { key: "Shift", code: "ShiftLeft", number: 16 },
  Alt: { key: "Alt", code: "AltLeft", number: 18 },
  Meta: { key: "Meta", code: "MetaLeft", number: 91 },
  Enter: { key: "Enter", code: "Enter", number: 13, text: "\r" },
  Space: { key: " ", code: "Space", number: 32, text: " " },
  Tab: { key: "Tab", code: "Tab", number: 9 },
  Esc: { key: "Escape", code: "Escape", number: 27 },
  Backspace: { key: "Backspace", code: "Backspace", number: 8 },
  Del: { key: "Delete", code: "Delete", number: 46 },
  Insert: { key: "Insert", code: "Insert", number: 45 },
  Home: { key: "Home", code: "Home", number: 36 },
  End: { key: "End", code: "End", number: 35 },
  PageUp: { key: "PageUp", code: "PageUp", number: 33 },
  PageDown: { key: "PageDown", code: "PageDown", number: 34 },
  Up: { key: "ArrowUp", code: "ArrowUp", number: 38 },
  Down: { key: "ArrowDown", code: "ArrowDown", number: 40 },
  Left: { key: "ArrowLeft", code: "ArrowLeft", number: 37 },
  Right: { key: "ArrowRight", code: "ArrowRight", number: 39 },
};
Object.assign(KEYS, { Escape: KEYS.Esc, Delete: KEYS.Del, ArrowUp: KEYS.Up, ArrowDown: KEYS.Down, ArrowLeft: KEYS.Left, ArrowRight: KEYS.Right });

/** Characters on an American keyboard: [code, key number, without Shift, with Shift]. */
const SIGNS = [
  ["Minus", 189, "-_"], ["Equal", 187, "=+"], ["BracketLeft", 219, "[{"], ["BracketRight", 221, "]}"], ["Backslash", 220, "\\|"], ["Semicolon", 186, ";:"],
  ["Quote", 222, "'\""], ["Backquote", 192, "`~"], ["Comma", 188, ",<"], ["Period", 190, ".>"], ["Slash", 191, "/?"],
  ...[..."1!2@3#4$5%6^7&8*9(0)"].flatMap((c, i, all) => (i % 2 ? [] : [[`Digit${c}`, 48 + Number(c), c + all[i + 1]]])),
];

function keyOf(name, shifted) {
  if (KEYS[name]) return KEYS[name];
  const f = /^F(\d{1,2})$/.exec(name);
  if (f) return { key: name, code: name, number: 111 + Number(f[1]) };
  if (/^[a-z]$/i.test(name)) {
    const key = shifted ? name.toUpperCase() : name.toLowerCase();
    return { key, code: `Key${name.toUpperCase()}`, number: name.toUpperCase().charCodeAt(0), text: key };
  }
  for (const [code, number, both] of SIGNS) {
    const i = both.indexOf(name);
    if (i < 0) continue;
    const key = both[i || (shifted ? 1 : 0)];
    return { key, code, number, text: key, shift: i === 1 };
  }
  throw new Error(`"${name}" isn't a key this knows.`);
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const args = process.argv.slice(2);
  const value = (flag, other) => (args.includes(flag) ? args.splice(args.indexOf(flag), 2)[1] : other);
  const size = value("--size", "1600x900").split("x").map(Number);
  const wait = Number(value("--wait", "1000"));
  const root = path.resolve(value("--root", ROOT));
  // Git Bash turns "/map/" into a Windows path.
  const [address = "/", file = "shot.png"] = args.map((a, i) => (i ? a : `/${a.replace(/^.*?\/Git\//, "").replace(/^\//, "")}`));
  const app = await startApp({ root, size });
  try {
    const page = await app.open(address);
    await sleep(wait);
    console.log(`${await page.screenshot(file)} (${app.renderer})`);
    for (const error of page.errors) console.log(`Error in the page: ${error}`);
  } finally {
    await app.close();
  }
}
