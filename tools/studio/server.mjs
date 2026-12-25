/**
 * Studio's server: gives the tools their pages and reads and writes the project's files for them.
 *
 *   node tools/studio/server.mjs [--port 5177] [--no-open] [--root <project>]
 *
 * It needs nothing but Node 20 or newer. The requests it answers are in DESIGN.md §3; the parts are in
 * `server/`. It listens on this computer only and answers only its own pages, since whoever can talk to
 * it can change the project's files.
 */

import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { OWN_FOLDER } from "./lib/map/ownpieces.js";
import { Blender } from "./server/blender.mjs";
import { Catalog } from "./server/catalog.mjs";
import { HttpError } from "./server/errors.mjs";
import { Events } from "./server/events.mjs";
import { Game } from "./server/game.mjs";
import { COPIES, Maps } from "./server/maps.mjs";
import { decodePath, plainParts, realParts, resolveProjectPath } from "./server/paths.mjs";
import { Pieces } from "./server/pieces.mjs";
import { Store, hashOf } from "./server/store.mjs";
import { Watcher } from "./server/watch.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP = "ecs-ro-studio";
const FIRST_PORT = 5177;
const TOOLS = ["map", "story", "character"];
const MAX_BODY = 256 * 1024 * 1024;

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".mp3": "audio/mpeg",
  ".glb": "model/gltf-binary",
};
/** Types that a browser would run or could be made to: the project's own files never get them. */
const ACTIVE = new Set([".html", ".js", ".mjs", ".css", ".svg"]);

const HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Referrer-Policy": "no-referrer",
  // Inline scripts are allowed for the import maps; nothing may come from another place.
  "Content-Security-Policy":
    "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; " +
    "media-src 'self' blob:; connect-src 'self' data: blob:; worker-src 'self' blob:; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'",
};

const orNull = (promise) => promise.catch(() => null);

/**
 * Starts a server.
 * @param {object} [options]
 * @param {string} [options.root] the project; by default the one this file is in
 * @param {number} [options.port] 0 for any free one
 * @param {boolean} [options.strict] fail if the port is taken, rather than trying the next ones
 * @param {object} [options.game] options for {@link Game}, for tests
 * @param {object} [options.blender] options for {@link Blender}, for tests
 * @returns {Promise<{url: string, port: number, root: string, already: boolean, close: () => Promise<void>}>}
 *   `already`: another Studio of this project was running, and `url` is its address
 */
export async function startServer({ root = path.join(HERE, "../.."), port = FIRST_PORT, strict = false, game: gameOptions = {}, blender: blenderOptions = {} } = {}) {
  root = await fs.realpath(path.resolve(root)).catch(() => root);
  if (!(await orNull(fs.stat(path.join(root, "assets"))))?.isDirectory()) throw new Error(`${root} has no assets/ folder, so it isn't the game's project.`);
  const home = await fs.realpath(HERE);
  const project = hashOf(Buffer.from(root.toLowerCase()));

  const store = new Store(root);
  const events = new Events();
  const game = new Game(root, { ...gameOptions, tell: (state) => events.tell({ type: "play", state }) });
  const blender = new Blender(root, blenderOptions);
  const pieces = new Pieces(store, blender);
  const catalog = new Catalog(store, {
    kit: (name) => orNull(kitFile(studio, name)),
    source: (file) => orNull(fs.readFile(path.join(root, file))),
  });
  const maps = new Maps({ store, blender, pieces, home });
  const studio = { root, home, project, store, events, game, catalog, blender, pieces, maps };

  const server = http.createServer((req, res) => {
    answer(studio, req, res).catch((e) => fail(res, e));
  });
  const actual = await listen(server, port, strict, project);
  if (actual.already) {
    events.close();
    return { url: actual.url, port: actual.port, root, already: true, close: async () => {} };
  }
  studio.port = actual.port;
  await store.tidy();
  await blender.tidy();
  const watcher = new Watcher(store, (event) => {
    // The pieces first: a page that asks about a file right away then hears that it's being made.
    pieces.heard(event);
    events.tell(event);
  });
  // The list is there before the first page asks; making what's missing goes on beside.
  await pieces.start().catch((e) => console.error(`The pieces in art/pieces can't be looked at: ${e.message}`));
  return {
    url: `http://localhost:${actual.port}/`,
    port: actual.port,
    root,
    already: false,
    async close() {
      watcher.close();
      pieces.close();
      await blender.close();
      events.close();
      await game.stop();
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
      await store.queue;
      await store.pruning;
    },
  };
}

async function listen(server, port, strict, project) {
  for (let tries = 0; ; tries++, port++) {
    const error = await new Promise((resolve) => {
      server.once("error", resolve);
      server.listen({ port, host: "127.0.0.1", exclusive: true }, () => {
        server.off("error", resolve);
        resolve(null);
      });
    });
    if (!error) return { port: server.address().port };
    if (!["EADDRINUSE", "EACCES"].includes(error.code) || tries >= 20) throw error;
    if (error.code === "EADDRINUSE" && (await whoIsAt(port)) === project) return { already: true, port, url: `http://localhost:${port}/` };
    if (strict) throw error;
  }
}

/** Which project the Studio at a port is for, if that is a Studio. */
async function whoIsAt(port) {
  try {
    const answer = await fetch(`http://127.0.0.1:${port}/api/studio`, { signal: AbortSignal.timeout(1500) });
    const { app, project } = await answer.json();
    return app === APP ? project : null;
  } catch {
    return null;
  }
}

function fail(res, e) {
  const status = e instanceof HttpError ? e.status : 500;
  if (status === 500) console.error(e);
  if (res.headersSent) return res.destroy();
  json(res, status, { error: e.message, ...e.details });
}

function json(res, status, value) {
  const body = Buffer.from(JSON.stringify(value));
  res.writeHead(status, { ...HEADERS, "Content-Type": "application/json; charset=utf-8", "Content-Length": body.length, "Cache-Control": "no-store" });
  res.end(res.req.method === "HEAD" ? undefined : body);
}

/**
 * Lets only Studio's own pages in. A website could otherwise send requests here from the user's browser: the
 * `Origin` check stops those, and the `Host` check stops one that gives its own name this computer's address.
 */
function checkCaller(req, port) {
  const own = [`localhost:${port}`, `127.0.0.1:${port}`];
  if (!own.includes(req.headers.host?.toLowerCase())) throw new HttpError(403, "Studio only answers at localhost.");
  const { origin } = req.headers;
  if (origin !== undefined && !own.some((o) => origin === `http://${o}`)) throw new HttpError(403, "Studio only answers its own pages.");
  // Requests that carry no Origin, such as pictures. Following a link to Studio is fine.
  const site = req.headers["sec-fetch-site"];
  const visit = req.method === "GET" && req.headers["sec-fetch-mode"] === "navigate" && req.headers["sec-fetch-dest"] === "document";
  if (site && site !== "same-origin" && site !== "none" && !visit) throw new HttpError(403, "Studio only answers its own pages.");
}

async function answer(studio, req, res) {
  checkCaller(req, studio.port);
  // Taken apart by hand: `new URL` would quietly resolve "..".
  const [address, query = ""] = req.url.split(/\?(.*)/s);
  const params = new URLSearchParams(query);
  if (!address.startsWith("/")) throw new HttpError(400, "That address isn't written right.");
  if (address.startsWith("/api/")) return api(studio, req, res, address.slice(5), params);
  if (req.method !== "GET" && req.method !== "HEAD") throw new HttpError(405, "That can only be read.");
  if (address.startsWith("/files/")) {
    const file = await studio.store.read(decodePath(address.slice(7))).catch((e) => {
      if (e.status === 404 && params.get("optional") === "1") return null;
      throw e;
    });
    if (!file) return res.writeHead(204, { ...HEADERS, "Cache-Control": "no-store" }).end();
    const { rel, bytes, hash } = file;
    const ext = path.extname(rel).toLowerCase();
    return send(req, res, bytes, hash, ACTIVE.has(ext) ? "text/plain; charset=utf-8" : (TYPES[ext] ?? "application/octet-stream"));
  }
  return page(studio, req, res, decodePath(address.slice(1)));
}

/** A file of the kit, where the owner's own pieces are in the catalog and under `own/`. */
async function kitFile({ home, pieces }, name) {
  const own = await pieces.file(name);
  if (own !== null) return own;
  const bytes = await fs.readFile(path.join(home, "kit", name));
  return name === "catalog.json" ? pieces.catalog(bytes) : bytes;
}

/** The app's own files: `web/`, and `/lib/` and `/kit/` beside it. */
async function page(studio, req, res, wanted) {
  const { home } = studio;
  const isFolder = wanted === "" || wanted.endsWith("/");
  const name = isFolder ? `${wanted}index.html` : wanted;
  const beside = /^(lib|kit)\//.test(name);
  const parts = await realParts(home, plainParts(beside ? name : `web/${name}`));
  const full = path.join(home, ...parts);
  if (!isFolder && (await orNull(fs.stat(full)))?.isDirectory()) {
    res.writeHead(301, { ...HEADERS, Location: `/${parts.slice(1).map(encodeURIComponent).join("/")}/` });
    return res.end();
  }
  const bytes = await orNull(parts[0] === "kit" ? kitFile(studio, parts.slice(1).join("/")) : fs.readFile(full));
  if (!bytes) throw new HttpError(404, `There is no page at /${wanted}.`);
  send(req, res, bytes, hashOf(bytes), TYPES[path.extname(full).toLowerCase()] ?? "application/octet-stream");
}

function send(req, res, bytes, hash, type) {
  const etag = `"${hash}"`;
  // "no-cache" means "ask first": the ETag then saves sending it again.
  const headers = { ...HEADERS, "Content-Type": type, ETag: etag, "Cache-Control": "no-cache", "Accept-Ranges": "bytes" };
  if (req.headers["if-none-match"]?.split(",").some((t) => t.trim().replace(/^W\//, "") === etag)) {
    res.writeHead(304, headers);
    return res.end();
  }
  // Players ask for parts of a sound to jump in it.
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? "");
  let part = bytes;
  let status = 200;
  if (range && (range[1] || range[2])) {
    const start = range[1] ? Number(range[1]) : Math.max(0, bytes.length - Number(range[2]));
    const end = range[1] && range[2] ? Math.min(Number(range[2]), bytes.length - 1) : bytes.length - 1;
    if (start > end) {
      res.writeHead(416, { ...headers, "Content-Range": `bytes */${bytes.length}` });
      return res.end();
    }
    part = bytes.subarray(start, end + 1);
    status = 206;
    headers["Content-Range"] = `bytes ${start}-${end}/${bytes.length}`;
  }
  res.writeHead(status, { ...headers, "Content-Length": part.length });
  res.end(req.method === "HEAD" ? undefined : part);
}

async function readBody(req) {
  const parts = [];
  let size = 0;
  if (Number(req.headers["content-length"]) > MAX_BODY) throw new HttpError(413, "That's too big for Studio.");
  for await (const part of req) {
    size += part.length;
    if (size > MAX_BODY) throw new HttpError(413, "That's too big for Studio.");
    parts.push(part);
  }
  return Buffer.concat(parts);
}

async function readJson(req) {
  // A web page can't send this type to another server without asking first, which Studio never allows.
  if (!/^application\/json\b/i.test(req.headers["content-type"] ?? "")) throw new HttpError(415, "Send this as application/json.");
  let value;
  try {
    value = JSON.parse((await readBody(req)).toString("utf8"));
  } catch (e) {
    throw e instanceof HttpError ? e : new HttpError(400, `That isn't valid JSON: ${e.message}`);
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new HttpError(400, "Send an object.");
  return value;
}

/** The versions a request names: `If-Match: "<hash>"`, `If-None-Match: *` for a new file, `?force=1`. */
function versionOf(req, params) {
  const match = /^(?:W\/)?"([0-9a-f]+)"$/.exec(req.headers["if-match"]?.trim() ?? "");
  return { hash: match?.[1], isNew: req.headers["if-none-match"]?.trim() === "*", force: params.get("force") === "1" };
}

const REQUESTS = {
  async "GET studio"({ project, root, home }) {
    const tools = await Promise.all(TOOLS.map(async (t) => [t, (await orNull(fs.stat(path.join(home, "web", t, "index.html")))) !== null]));
    return { app: APP, project, name: path.basename(root), tools: Object.fromEntries(tools) };
  },
  async "GET list"({ store }, req, params) {
    const ext = (params.get("ext") ?? "").toLowerCase().split(",").filter(Boolean);
    return { files: await store.list(params.get("dir") ?? "", { ext, deep: params.get("deep") === "1", hash: params.get("hash") === "1" }) };
  },
  async "GET file"({ store }, req, params) {
    let file;
    try {
      file = await store.read(params.get("path"));
    } catch (e) {
      // Asking whether a file is there isn't a failure; browsers put a 404 in their console as one.
      if (e.status === 404 && params.get("optional") === "1") return { path: params.get("path"), text: null, hash: null };
      throw e;
    }
    const { rel, bytes, hash } = file;
    try {
      return { path: rel, text: new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes), hash };
    } catch {
      throw new HttpError(415, `${rel} isn't a text file.`);
    }
  },
  async "PUT file"({ store }, req, params) {
    const bytes = await readBody(req);
    const [result] = await oneFile(store.change([{ path: params.get("path"), bytes, ...versionOf(req, params) }]));
    return result;
  },
  async "DELETE file"({ store }, req, params) {
    const [result] = await oneFile(store.change([], [{ path: params.get("path"), ...versionOf(req, params) }]));
    return result;
  },
  async "POST files"({ store }, req) {
    const { writes = [], deletes = [] } = await readJson(req);
    if (!Array.isArray(writes) || !Array.isArray(deletes) || ![...writes, ...deletes].every((w) => w && typeof w === "object")) {
      throw new HttpError(400, "writes and deletes must be lists.");
    }
    const items = writes.map(({ path, text, base64, hash, isNew, force }) => {
      if ((typeof text === "string") === (typeof base64 === "string")) throw new HttpError(400, `${path}: send its content as text or as base64.`);
      return { path, bytes: text !== undefined ? Buffer.from(text, "utf8") : Buffer.from(base64, "base64"), hash, isNew: isNew === true, force: force === true };
    });
    return { results: await store.change(items, deletes.map(({ path, hash, force }) => ({ path, hash, force: force === true }))) };
  },
  "GET catalog": ({ catalog }) => catalog.build(),
  async "GET check"({ catalog }) {
    const problems = await catalog.checkAll();
    return { ok: !problems.some((p) => p.severity === "error"), problems };
  },
  async "GET blender"({ blender, pieces }) {
    const found = await blender.find();
    if (found.found) await pieces.catchUp();
    return { blender: found, busy: blender.busy(), folder: "art/pieces", ...(await pieces.report()) };
  },
  async "PUT blender"({ blender, pieces }, req) {
    const { path: chosen } = await readJson(req);
    const found = await blender.choose(chosen ?? null);
    if (found.found) await pieces.catchUp();
    return { blender: found };
  },
  async "POST blender/new"({ blender, pieces, root }, req) {
    const { name, from } = await readJson(req);
    const file = await pieces.create(name, from);
    return { file, opened: await blender.show(path.join(root, ...file.split("/"))) };
  },
  async "POST blender/open"({ blender, root }, req) {
    const { file } = await readJson(req);
    const { rel, full } = await resolveProjectPath(root, file, "read");
    if (!/\.blend$/i.test(rel) || ![`${OWN_FOLDER}/`, `${COPIES}/`].some((f) => rel.startsWith(f))) throw new HttpError(403, "Only files of art/pieces and copies of maps are opened from here.");
    if (!(await orNull(fs.stat(full)))?.isFile()) throw new HttpError(404, `There is no ${rel}.`);
    return { file: rel, opened: await blender.show(full) };
  },
  async "POST blender/again"({ pieces }, req) {
    await pieces.again((await readJson(req)).file);
    return pieces.report();
  },
  "POST blender/parts": async ({ pieces }) => ({ parts: await pieces.getParts() }),
  "POST blender/remove": async ({ pieces }, req) => pieces.remove((await readJson(req)).piece),
  "POST blender/map": async ({ maps }, req) => maps.open((await readJson(req)).map),
  "POST blender/levels": async ({ maps }, req) => maps.rebuild((await readJson(req)).maps),
  "POST validate": ({ game }) => game.validate(),
  "GET play": ({ game }) => game.report(),
  "POST play": async ({ game }, req) => game.play(await readJson(req)),
  async "DELETE play"({ game }) {
    const stopped = await game.stop();
    return { stopped, ...game.report() };
  },
};

/** For one file the conflict is that file's: `{hash}` is what the disk has (null: no file). */
async function oneFile(change) {
  try {
    return await change;
  } catch (e) {
    if (e.status === 409) e.details = { hash: e.details.conflicts[0].hash, conflicts: e.details.conflicts };
    throw e;
  }
}

async function api(studio, req, res, name, params) {
  if (name === "events" && req.method === "GET") return studio.events.connect(req, res, params.get("since") || req.headers["last-event-id"]);
  const handler = REQUESTS[`${req.method} ${name}`];
  if (!handler) {
    const known = Object.keys(REQUESTS).some((r) => r.endsWith(` ${name}`));
    throw known ? new HttpError(405, `/api/${name} doesn't do ${req.method}.`) : new HttpError(404, `There is no /api/${name}.`);
  }
  json(res, 200, await handler(studio, req, params));
}

function openBrowser(url) {
  const [command, args] =
    process.platform === "win32" ? ["rundll32", ["url.dll,FileProtocolHandler", url]] : process.platform === "darwin" ? ["open", [url]] : ["xdg-open", [url]];
  spawn(command, args, { stdio: "ignore", detached: true }).on("error", () => console.log(`Open ${url} in your browser.`)).unref();
}

async function main() {
  const args = process.argv.slice(2);
  const value = (flag) => {
    const i = args.findIndex((a) => a === flag || a.startsWith(`${flag}=`));
    return i < 0 ? undefined : args[i].includes("=") ? args[i].slice(flag.length + 1) : args[i + 1];
  };
  const port = value("--port") === undefined ? FIRST_PORT : Number(value("--port"));
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error("--port needs a number up to 65535.");
  const studio = await startServer({ root: value("--root"), port });
  console.log(studio.already ? `Studio is already running at ${studio.url}` : `Studio is at ${studio.url}\nProject: ${studio.root}\nPress Ctrl+C to stop.`);
  if (!args.includes("--no-open")) openBrowser(studio.url);
  if (studio.already) return;
  const stop = () => studio.close().finally(() => process.exit(0));
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  if (Number(process.versions.node.split(".")[0]) < 20) {
    console.error(`Studio needs Node 20 or newer; this is ${process.version}. Get it from https://nodejs.org`);
    process.exit(1);
  }
  main().catch((e) => {
    console.error(e.message);
    process.exit(1);
  });
}
