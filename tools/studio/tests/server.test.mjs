import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { startServer } from "../server.mjs";
import { readJobs, readRoles, readSkills } from "../server/catalog.mjs";
import { Game, findGame } from "../server/game.mjs";
import { Store, hashOf } from "../server/store.mjs";
import { fixture, makeProject, readText } from "./helpers.mjs";

let project;
let server;
// Two files of our own in the copy, so nothing here depends on what the user writes.
const DIALOGUE = "assets/npcs/studio_a.dialogue.ron";
const OTHER = "assets/npcs/studio_b.dialogue.ron";
const [TEXT, OTHER_TEXT] = [fixture("healer.dialogue.ron"), fixture("guide.dialogue.ron")];
const disk = (file) => path.join(project.root, file);
const onDisk = (file) => fs.readFileSync(disk(file), "utf8");
const backups = () => (fs.existsSync(disk(".studio/backups")) ? fs.readdirSync(disk(".studio/backups")).sort() : []);

/** A request exactly as written (fetch would tidy the address up). */
function raw(method, address, { headers = {}, body, port = server.port } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, method, path: address, headers: { Host: `localhost:${port}`, ...headers } }, (res) => {
      const parts = [];
      res.on("data", (d) => parts.push(d)).on("end", () => {
        const bytes = Buffer.concat(parts);
        let json = null;
        try {
          json = JSON.parse(bytes.toString("utf8"));
        } catch {
          // not JSON
        }
        resolve({ status: res.statusCode, headers: res.headers, bytes, json });
      });
    });
    req.on("error", reject);
    req.end(body);
  });
}
const get = (address, options) => raw("GET", address, options);
const post = (address, value, headers = {}) => raw("POST", address, { headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(value) });
const put = (file, body, headers = {}, query = "") => raw("PUT", `/api/file?path=${encodeURIComponent(file)}${query}`, { headers, body });
const open = async (file) => (await get(`/api/file?path=${encodeURIComponent(file)}`)).json;

/** Listens to /api/events until `done(events)`, and reads them as a browser does: an empty line ends each. */
function events(done, address = "/api/events") {
  const seen = [];
  let req;
  const finished = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Waited too long; saw ${JSON.stringify(seen)}`)), 8000);
    req = http.get({ host: "127.0.0.1", port: server.port, path: address, headers: { Host: `localhost:${server.port}` } }, (res) => {
      let text = "";
      let id = null;
      res.setEncoding("utf8").on("data", (d) => {
        text += d;
        const messages = text.split("\n\n");
        text = messages.pop();
        for (const lines of messages.map((m) => m.split("\n"))) {
          id = lines.find((l) => l.startsWith("id: "))?.slice(4) ?? id;
          const data = lines.filter((l) => l.startsWith("data: ")).map((l) => l.slice(6)).join("\n");
          if (data) seen.push({ ...JSON.parse(data), id });
        }
        if (done(seen)) {
          clearTimeout(timer);
          req.destroy();
          resolve(seen);
        }
      });
    });
    req.on("error", () => {});
  });
  return finished;
}

before(async () => {
  project = makeProject();
  fs.writeFileSync(disk(DIALOGUE), TEXT);
  fs.writeFileSync(disk(OTHER), OTHER_TEXT);
  server = await startServer({ root: project.root, port: 0 });
});
after(async () => {
  await server?.close();
  project?.remove();
});

describe("pages", () => {
  test("the app's own files", async () => {
    const lib = await get("/lib/ron.js");
    assert.equal(lib.status, 200);
    assert.match(lib.headers["content-type"], /javascript/);
    const kit = await get("/kit/catalog.json");
    assert.equal(kit.status, 200);
    assert.equal((await get("/vendor/three/three.module.js")).status, 200);
    assert.equal((await get("/nothing/here.js")).status, 404);
  });
  test("a folder without its slash is sent to the one with it", async () => {
    const answer = await get("/vendor");
    assert.equal(answer.status, 301);
    assert.equal(answer.headers.location, "/vendor/");
  });
  test("nothing beside the app's folders", async () => {
    for (const address of ["/server.mjs", "/../server.mjs", "/lib/../server.mjs", "/lib/%2e%2e/server.mjs", "/%2e%2e/server.mjs", "/lib/..%2fserver.mjs", "/lib/..%5cserver.mjs", "/lib%5cron.js"]) {
      const { status } = await get(address);
      assert.ok(status === 403 || status === 404, `${address}: ${status}`);
    }
  });
  test("project files with their version", async () => {
    const answer = await get(`/files/${DIALOGUE}`);
    assert.equal(answer.status, 200);
    assert.equal(answer.headers.etag, `"${hashOf(fs.readFileSync(disk(DIALOGUE)))}"`);
    assert.equal((await get(`/files/${DIALOGUE}`, { headers: { "If-None-Match": answer.headers.etag } })).status, 304);
    const image = fs.readdirSync(disk("assets/sprites")).find((f) => f.endsWith(".png") && f.includes(" "));
    const png = await get(`/files/assets/sprites/${encodeURIComponent(image)}`);
    assert.equal(png.headers["content-type"], "image/png");
    assert.ok(png.bytes.equals(fs.readFileSync(disk(`assets/sprites/${image}`))));
  });
  test("a part of a file", async () => {
    const whole = fs.readFileSync(disk(DIALOGUE));
    const part = await get(`/files/${DIALOGUE}`, { headers: { Range: "bytes=2-9" } });
    assert.equal(part.status, 206);
    assert.ok(part.bytes.equals(whole.subarray(2, 10)));
    assert.equal(part.headers["content-range"], `bytes 2-9/${whole.length}`);
    assert.ok((await get(`/files/${DIALOGUE}`, { headers: { Range: "bytes=-5" } })).bytes.equals(whole.subarray(-5)));
    assert.equal((await get(`/files/${DIALOGUE}`, { headers: { Range: "bytes=99999999-" } })).status, 416);
  });
  test("a page among the content isn't run as one", async () => {
    fs.writeFileSync(disk("assets/evil.html"), "<script>alert(1)</script>");
    const answer = await get("/files/assets/evil.html");
    assert.match(answer.headers["content-type"], /^text\/plain/);
    fs.rmSync(disk("assets/evil.html"));
  });
});

describe("who may ask", () => {
  test("another host name (DNS rebinding)", async () => {
    for (const Host of ["evil.example", `evil.example:${server.port}`, "localhost", `localhost.evil.example:${server.port}`, `127.0.0.1:${server.port + 1}`]) {
      assert.equal((await get("/api/list?dir=assets", { headers: { Host } })).status, 403, Host);
    }
    assert.equal((await get("/api/list?dir=assets", { headers: { Host: `127.0.0.1:${server.port}` } })).status, 200);
  });
  test("another website", async () => {
    for (const Origin of ["https://evil.example", "null", "http://localhost:3000", `https://localhost:${server.port}`, `http://localhost:${server.port}.evil.example`]) {
      assert.equal((await post("/api/validate", {}, { Origin })).status, 403, Origin);
      assert.equal((await put(DIALOGUE, "x", { Origin }, "&force=1")).status, 403, Origin);
    }
    assert.equal(onDisk(DIALOGUE), TEXT);
    assert.equal((await get("/api/studio", { headers: { Origin: `http://localhost:${server.port}` } })).status, 200);
  });
  test("a picture or frame on another website", async () => {
    const from = (site, mode, dest) => ({ headers: { "Sec-Fetch-Site": site, "Sec-Fetch-Mode": mode, "Sec-Fetch-Dest": dest } });
    assert.equal((await get(`/files/${DIALOGUE}`, from("cross-site", "no-cors", "image"))).status, 403);
    assert.equal((await get("/lib/ron.js", from("same-site", "no-cors", "script"))).status, 403);
    assert.equal((await get("/lib/ron.js", from("cross-site", "navigate", "iframe"))).status, 403);
    assert.equal((await get("/lib/ron.js", from("cross-site", "navigate", "document"))).status, 200);
    assert.equal((await get("/lib/ron.js", from("same-origin", "cors", "script"))).status, 200);
  });
  test("a form's kind of body", async () => {
    const answer = await raw("POST", "/api/files", { headers: { "Content-Type": "text/plain" }, body: "{}" });
    assert.equal(answer.status, 415);
  });
});

describe("paths", () => {
  const outside = [
    "src/main.rs", "Cargo.toml", ".git/config", ".studio/backups", "tools/levels/kit.py", "assets/../src/main.rs", "../x", "/etc/passwd", "C:/Windows/win.ini",
    "c:assets/npcs/studio_a.dialogue.ron", "assets\\npcs\\studio_a.dialogue.ron", "assets/..\\src\\main.rs", "\\\\?\\C:\\Windows\\win.ini", "//?/C:/Windows/win.ini",
    "//server/share", `${DIALOGUE}::$DATA`, `${DIALOGUE}:hidden`, `${DIALOGUE}.`, `${DIALOGUE} `, "assets/npcs./studio_a.dialogue.ron", "assets/.../x", "assets//npcs/x", "assets/./x",
    "assets/NUL", "assets/nul.txt", "assets/con.level.ron", "assets/COM1", "assets/lpt9.png", "assets/aux .txt", "assets/x\u0000.ron", "assets/x\n.ron", "assets/a*b", "assets/a?b", "", "assetsx/y",
  ];
  test("reading outside the allowed folders", async () => {
    for (const file of outside) {
      const { status } = await get(`/api/file?path=${encodeURIComponent(file)}`);
      assert.equal(status, 403, JSON.stringify(file));
    }
    assert.equal((await get("/api/file")).status, 403);
    for (const address of ["/files/src/main.rs", "/files/assets/../Cargo.toml", "/files/assets/%2e%2e/Cargo.toml", "/files/assets/%2E%2E%2FCargo.toml", "/files/assets%5C..%5CCargo.toml", "/files/%", "/files/assets/%c0%ae%c0%ae/x", "/files/"]) {
      assert.equal((await get(address)).status, 403, address);
    }
  });
  test("writing outside the allowed folders", async () => {
    const before = fs.readdirSync(project.root).sort();
    for (const file of [...outside, "tools/studio/server.mjs", "assets", "art"]) {
      assert.equal((await put(file, "x", { "If-None-Match": "*" }, "&force=1")).status, 403, JSON.stringify(file));
      assert.equal((await raw("DELETE", `/api/file?path=${encodeURIComponent(file)}&force=1`)).status, 403, JSON.stringify(file));
    }
    assert.deepEqual(fs.readdirSync(project.root).sort(), before);
    assert.equal(onDisk(DIALOGUE), TEXT);
  });
  test("asking for a file that may be missing", async () => {
    assert.equal((await get("/api/file?path=assets/no.ron")).status, 404);
    assert.deepEqual((await get("/api/file?path=assets/no.ron&optional=1")).json, { path: "assets/no.ron", text: null, hash: null });
    assert.equal((await get("/files/assets/no.ron?optional=1")).status, 204);
    assert.equal((await get("/api/file?path=src/main.rs&optional=1")).status, 403);
  });
  test("a folder isn't a file", async () => {
    assert.equal((await get("/api/file?path=assets/npcs")).status, 404);
    assert.equal((await put("assets/npcs", "x", {}, "&force=1")).status, 403);
  });
  test("links out of the project, and within it", async () => {
    fs.mkdirSync(disk("secret"));
    fs.writeFileSync(disk("secret/key.txt"), "secret");
    for (const [name, target] of [["out", "secret"], ["in", "assets/npcs"], ["gone", "nowhere"]]) fs.symlinkSync(disk(target), disk(`assets/${name}`), "junction");
    try {
      assert.equal((await get("/api/file?path=assets/out/key.txt")).status, 403);
      assert.equal((await get("/files/assets/out/key.txt")).status, 403);
      assert.equal((await put("assets/out/key.txt", "x", {}, "&force=1")).status, 403);
      assert.equal((await put("assets/out/new/deep.txt", "x", { "If-None-Match": "*" })).status, 403);
      assert.equal((await get("/api/file?path=assets/in/studio_a.dialogue.ron")).status, 403);
      assert.equal((await put("assets/gone/new.txt", "x", { "If-None-Match": "*" })).status, 403);
      assert.equal(fs.readFileSync(disk("secret/key.txt"), "utf8"), "secret");
      const { files } = (await get("/api/list?dir=assets&deep=1")).json;
      assert.ok(!files.some((f) => /^assets\/(out|in|gone)\b/.test(f.path)));
      assert.equal((await get("/api/list?dir=assets/out&deep=1")).status, 403);
    } finally {
      for (const name of ["out", "in", "gone"]) fs.unlinkSync(disk(`assets/${name}`));
      fs.rmSync(disk("secret"), { recursive: true });
    }
  });
  test("a file has one name, however it's written", { skip: process.platform !== "win32" }, async () => {
    const { path: name } = await open("assets/NPCS/STUDIO_A.dialogue.RON");
    assert.equal(name, DIALOGUE);
  });
});

describe("saving", () => {
  test("needs the version it replaces", async () => {
    const { text, hash } = await open(DIALOGUE);
    assert.equal(text, onDisk(DIALOGUE));
    assert.equal((await put(DIALOGUE, "x")).status, 428);
    const stale = await put(DIALOGUE, "x", { "If-Match": '"0123456789abcdef0123456789abcdef"' });
    assert.equal(stale.status, 409);
    assert.equal(stale.json.hash, hash);
    assert.equal((await put(DIALOGUE, "x", { "If-None-Match": "*" })).status, 409);
    assert.equal(onDisk(DIALOGUE), text);
  });
  test("writes, keeps the old one, and gives the new version", async () => {
    const { text, hash } = await open(DIALOGUE);
    const count = backups().length;
    const saved = await put(DIALOGUE, `${text}// ünïcode\n`, { "If-Match": `"${hash}"` });
    assert.equal(saved.status, 200);
    assert.equal(saved.json.changed, true);
    assert.equal(onDisk(DIALOGUE), `${text}// ünïcode\n`);
    assert.equal((await open(DIALOGUE)).hash, saved.json.hash);
    const sets = backups();
    assert.equal(sets.length, count + 1);
    assert.equal(onDisk(`.studio/backups/${sets.at(-1)}/${DIALOGUE}`), text);
    assert.deepEqual(fs.readdirSync(disk(".studio/tmp")), []);
    await put(DIALOGUE, text, { "If-Match": `"${saved.json.hash}"` });
  });
  test("the same content isn't written again", async () => {
    const { text, hash } = await open(DIALOGUE);
    const before = [fs.statSync(disk(DIALOGUE)).mtimeMs, backups().length];
    const saved = await put(DIALOGUE, text, { "If-Match": `"${hash}"` });
    assert.deepEqual([saved.json.hash, saved.json.changed], [hash, false]);
    assert.deepEqual([fs.statSync(disk(DIALOGUE)).mtimeMs, backups().length], before);
  });
  test("a new file, in a new folder", async () => {
    const saved = await put("assets/levels/brand_new/brand_new.level.ron", "()", { "If-None-Match": "*" });
    assert.equal(saved.status, 200);
    assert.equal(onDisk("assets/levels/brand_new/brand_new.level.ron"), "()");
    const conflict = await put("assets/levels/brand_new/brand_new.level.ron", "(1)", { "If-None-Match": "*" });
    assert.equal(conflict.status, 409);
    const gone = await raw("DELETE", "/api/file?path=assets/levels/brand_new/brand_new.level.ron", { headers: { "If-Match": `"${saved.json.hash}"` } });
    assert.equal(gone.status, 200);
    assert.ok(!fs.existsSync(disk("assets/levels/brand_new/brand_new.level.ron")));
    assert.equal(onDisk(`.studio/backups/${backups().at(-1)}/assets/levels/brand_new/brand_new.level.ron`), "()");
    assert.ok(!fs.existsSync(disk("assets/levels/brand_new")), "a level's folder goes with its last file");
    // With anything else in it, it stays.
    const two = await put("assets/levels/brand_new/brand_new.level.ron", "()", { "If-None-Match": "*" });
    fs.writeFileSync(disk("assets/levels/brand_new/mine.txt"), "mine");
    assert.equal((await raw("DELETE", "/api/file?path=assets/levels/brand_new/brand_new.level.ron", { headers: { "If-Match": `"${two.json.hash}"` } })).status, 200);
    assert.equal(onDisk("assets/levels/brand_new/mine.txt"), "mine");
    fs.rmSync(disk("assets/levels/brand_new"), { recursive: true });
  });
  test("a file that was deleted meanwhile", async () => {
    fs.writeFileSync(disk("assets/tmp.txt"), "a");
    const { hash } = await open("assets/tmp.txt");
    fs.rmSync(disk("assets/tmp.txt"));
    const answer = await put("assets/tmp.txt", "b", { "If-Match": `"${hash}"` });
    assert.equal(answer.status, 409);
    assert.equal(answer.json.hash, null);
    assert.equal((await raw("DELETE", "/api/file?path=assets/tmp.txt&force=1")).status, 404);
  });
  test("several files: one that changed stops them all", async () => {
    const a = await open(DIALOGUE);
    const b = await open(OTHER);
    const writes = [
      { path: a.path, text: "new a", hash: a.hash },
      { path: b.path, text: "new b", hash: "00" },
      { path: "assets/new.bin", base64: Buffer.from([1, 2, 255]).toString("base64"), isNew: true },
    ];
    const refused = await post("/api/files", { writes });
    assert.equal(refused.status, 409);
    assert.deepEqual(refused.json.conflicts, [{ path: b.path, hash: b.hash }]);
    assert.equal(onDisk(a.path), a.text);
    assert.ok(!fs.existsSync(disk("assets/new.bin")));

    writes[1].hash = b.hash;
    const saved = await post("/api/files", { writes });
    assert.equal(saved.status, 200);
    assert.deepEqual(saved.json.results.map((r) => [r.path, r.changed]), writes.map((w) => [w.path, true]));
    assert.deepEqual([...fs.readFileSync(disk("assets/new.bin"))], [1, 2, 255]);
    const set = `.studio/backups/${backups().at(-1)}`;
    assert.equal(onDisk(`${set}/${b.path}`), b.text);

    const back = await post("/api/files", {
      writes: [{ path: a.path, text: a.text, force: true }, { path: b.path, text: b.text, force: true }],
      deletes: [{ path: "assets/new.bin", hash: saved.json.results[2].hash }],
    });
    assert.equal(back.status, 200);
    assert.ok(!fs.existsSync(disk("assets/new.bin")));
  });
  test("requests that make no sense", async () => {
    assert.equal((await post("/api/files", { writes: "x" })).status, 400);
    assert.equal((await post("/api/files", { writes: [{ path: "assets/a.txt" }] })).status, 400);
    assert.equal((await post("/api/files", { writes: [{ path: "assets/a.txt", text: "", isNew: true }, { path: "assets/A.txt", text: "", isNew: true }] })).status, 400);
    assert.equal((await raw("POST", "/api/files", { headers: { "Content-Type": "application/json" }, body: "{" })).status, 400);
    assert.equal((await raw("POST", "/api/catalog")).status, 405);
    assert.equal((await get("/api/nothing")).status, 404);
    assert.ok(!fs.existsSync(disk("assets/a.txt")));
  });
  test("two saves at once: the second sees the first", async () => {
    const { text, hash } = await open(DIALOGUE);
    const answers = await Promise.all(["one", "two"].map((t) => put(DIALOGUE, t, { "If-Match": `"${hash}"` })));
    assert.deepEqual(answers.map((a) => a.status).sort(), [200, 409]);
    await put(DIALOGUE, text, {}, "&force=1");
  });
});

describe("the store by itself", () => {
  test("a failure halfway puts everything back", async () => {
    const store = new Store(project.root);
    const before = onDisk(DIALOGUE);
    // The second file can't be replaced: something holds it open without sharing.
    const real = fs.promises.rename;
    let calls = 0;
    fs.promises.rename = async (from, to) => {
      if (++calls === 3) throw Object.assign(new Error("no"), { code: "EIO", dest: to });
      return real(from, to);
    };
    try {
      await assert.rejects(
        store.change([
          { path: DIALOGUE, bytes: Buffer.from("new"), force: true },
          { path: "assets/fresh/deep/a.txt", bytes: Buffer.from("a"), isNew: true },
          { path: OTHER, bytes: Buffer.from("b"), force: true },
        ]),
        /nothing was changed/,
      );
    } finally {
      fs.promises.rename = real;
    }
    assert.equal(onDisk(DIALOGUE), before);
    assert.ok(!fs.existsSync(disk("assets/fresh")));
    assert.equal(onDisk(OTHER), OTHER_TEXT);
    assert.deepEqual(fs.readdirSync(disk(".studio/tmp")), []);
  });
  test("old backups go, other folders beside them stay", async () => {
    const store = new Store(project.root, { sets: 5, bytes: 1e9, keep: 2 });
    fs.mkdirSync(disk(".studio/backups/my own copy"), { recursive: true });
    for (let i = 0; i < 9; i++) await store.change([{ path: "assets/turn.txt", bytes: Buffer.from(String(i)), force: true }]);
    await store.prune();
    const left = backups();
    assert.ok(left.includes("my own copy"));
    assert.equal(left.length, 6);
    assert.equal(onDisk(`.studio/backups/${left.at(-2)}/assets/turn.txt`), "7");
    const small = new Store(project.root, { sets: 500, bytes: 1, keep: 2 });
    await small.prune();
    assert.equal(backups().length, 3);
    fs.rmSync(disk("assets/turn.txt"));
  });
});

describe("events", () => {
  test("a change made by another program", async () => {
    const wanted = "assets/watched.txt";
    const seen = events((e) => e.some((x) => x.path === wanted && x.hash));
    await new Promise((r) => setTimeout(r, 200));
    fs.writeFileSync(disk(wanted), "hello");
    const event = (await seen).find((e) => e.path === wanted);
    assert.deepEqual([event.type, event.hash], ["changed", hashOf(Buffer.from("hello"))]);

    // A page that was away hears what it missed.
    fs.rmSync(disk(wanted));
    await new Promise((r) => setTimeout(r, 500));
    const missed = await events((e) => e.some((x) => x.type === "hello"), `/api/events?since=${event.id}`);
    assert.ok(missed.some((e) => e.path === wanted && e.hash === null));
    const lost = await events((e) => e.some((x) => x.type === "hello"), "/api/events?since=other-3");
    assert.equal(lost[0].type, "reset");
  });
  test("a save of Studio's own, once, with the hash the saver has", async () => {
    const { text, hash } = await open(DIALOGUE);
    const seen = events((e) => e.some((x) => x.path === DIALOGUE));
    await new Promise((r) => setTimeout(r, 200));
    const saved = await put(DIALOGUE, `${text}\n`, { "If-Match": `"${hash}"` });
    const mine = (await seen).filter((e) => e.path === DIALOGUE);
    assert.deepEqual(mine.map((e) => e.hash), [saved.json.hash]);
    await put(DIALOGUE, text, {}, "&force=1");
  });
});

describe("catalog", () => {
  test("lists everything content can refer to", async () => {
    const { json } = await get("/api/catalog");
    for (const kind of ["levels", "mobs", "items", "sprites", "heads", "weapons", "dialogues", "cast", "quests", "music", "skills", "jobs", "roles", "kit", "looks"]) {
      assert.ok(json[kind].length > 0, kind);
      for (const entry of json[kind]) for (const field of ["id", "ref", "path", "name"]) assert.equal(typeof entry[field], "string", `${kind} ${entry.id} ${field}`);
      assert.ok(!json[kind].some((e) => e.error), `${kind}: ${JSON.stringify(json[kind].find((e) => e.error))}`);
    }
    for (const kind of ["characters", "maps", "textures", "portraits"]) assert.ok(Array.isArray(json[kind]));
    const level = json.levels.find((l) => l.glb);
    assert.equal(level.ref, `levels/${level.id}/${level.id}.level.ron`);
    assert.ok(level.objects.length > 10);
    assert.equal(level.grid.size.length, 2);
    assert.deepEqual(json.notes, []);
    assert.equal(json.looks[0].id, "default");
    assert.ok(Array.isArray(json.flags));
    const { thumb } = json.sprites.find((s) => s.kind === "body");
    assert.equal(thumb.rect.length, 4);
  });
  test("a broken file is listed with what's wrong", async () => {
    const broken = { "assets/mobs/broken.mob.ron": "(name: \"X\",, )", "assets/npcs/broken.dialogue.ron": "(start: ", "assets/items/broken.item.ron": "\u00ff\u0000", "assets/sprites/broken.sprite.ron": "(image: \"a.png\", frames: \"nothing.ron\")", "art/characters/broken/character.json": "{" };
    for (const [file, text] of Object.entries(broken)) {
      fs.mkdirSync(path.dirname(disk(file)), { recursive: true });
      fs.writeFileSync(disk(file), text);
    }
    const { status, json } = await get("/api/catalog");
    assert.equal(status, 200);
    for (const kind of ["mobs", "dialogues", "items", "sprites", "characters"]) assert.ok(json[kind].find((e) => e.id === "broken")?.error, kind);
    const check = (await get("/api/check")).json;
    assert.equal(check.ok, false);
    assert.ok(check.problems.some((p) => p.file === "assets/npcs/broken.dialogue.ron" && p.line === 1));
    for (const file of Object.keys(broken)) fs.rmSync(disk(file));
    fs.rmdirSync(disk("art/characters/broken"));
  });
  test("the project's content has no problems", async () => {
    const { json } = await get("/api/check");
    assert.deepEqual(json.problems.filter((p) => p.severity === "error"), []);
    assert.equal(json.ok, true);
  });
  test("skills, classes and roles come from the game's source", () => {
    const skills = readSkills(readText("src/skills/defs.rs"));
    const source = readText("src/skills/defs.rs");
    const table = source.slice(source.indexOf("pub const SKILLS"));
    assert.equal(skills.length, Number(/SKILLS: \[SkillDef; (\d+)\]/.exec(table)?.[1] ?? skills.length));
    assert.ok(skills.length >= 31);
    assert.ok(skills.every((s) => s.name && s.description.length > 10));
    assert.deepEqual(readJobs(readText("src/progression/tables.rs")).slice(0, 2), [{ id: "novice", name: "Novice" }, { id: "swordman", name: "Swordman" }]);
    assert.ok(readRoles(readText("src/npc/marker.rs")).some((r) => r.id === "Quest"));
  });
});

describe("running the game", () => {
  const fake = (script) => ({ instead: { command: process.execPath, args: ["-e", script, "--"] } });
  test("the check's answer is read", async () => {
    const say = (lines, code) => fake(`${lines.map((l) => `console.log(${JSON.stringify(l)})`).join(";")};process.exit(${code})`);
    const bad = await new Game(project.root, say(["npcs/a.dialogue.ron: does not parse: 5:5: Unexpected", "  more about it", "levels/b/b.level.ron: no mob \"x\"", "2 problem(s)"], 1)).validate();
    assert.equal(bad.ok, false);
    assert.deepEqual(bad.problems, [
      { file: "assets/npcs/a.dialogue.ron", message: "does not parse: 5:5: Unexpected\n  more about it" },
      { file: "assets/levels/b/b.level.ron", message: 'no mob "x"' },
    ]);
    assert.equal((await new Game(project.root, say(["assets: no problems found"], 0)).validate()).ok, true);
    const crashed = await new Game(project.root, fake("console.error('boom');process.exit(3)")).validate();
    assert.equal(crashed.ok, null);
    assert.match(crashed.note, /boom/);
  });
  test("no build yet", async () => {
    assert.equal((await new Game(project.root).validate()).ok, null);
    await assert.rejects(new Game(project.root).play({ level: "levels/meadow/meadow.level.ron" }), /hasn't been built/);
  });
  test("a build older than the sources says so", async () => {
    fs.mkdirSync(disk("target/release"), { recursive: true });
    const exe = disk(`target/release/ecs_ro${process.platform === "win32" ? ".exe" : ""}`);
    fs.writeFileSync(exe, "");
    const long = new Date(Date.now() + 60_000);
    fs.utimesSync(exe, long, long);
    assert.equal((await findGame(project.root)).older, false);
    fs.utimesSync(exe, new Date(0), new Date(0));
    const game = await findGame(project.root);
    assert.deepEqual([game.older, game.profile], [true, "release"]);
    assert.match(game.newerSource, /^src\//);
    fs.rmSync(disk("target"), { recursive: true });
  });
  test("a copy to share has the game beside everything else", async () => {
    const name = `ecs_ro${process.platform === "win32" ? ".exe" : ""}`;
    fs.writeFileSync(disk(name), "");
    const game = await findGame(project.root);
    assert.deepEqual([game.exe, game.profile], [name, "release"]);
    fs.rmSync(disk(name));
    assert.equal(await findGame(project.root), null);
  });
  test("playing starts one game, passes the flags on, and stops only that", async () => {
    const told = [];
    const game = new Game(project.root, {
      tell: (s) => told.push(s),
      ...fake("console.log(JSON.stringify([process.argv.slice(1), process.env.BEVY_ASSET_ROOT])); setInterval(() => {}, 1000)"),
    });
    const state = await game.play({ level: "assets/levels/meadow/meadow.level.ron", at: [3.7, -4], args: ["--mute"] });
    assert.equal(state.running, true);
    const first = game.playing.pid;
    while (!game.report().lines.length) await new Promise((r) => setTimeout(r, 20));
    const [flags, root] = JSON.parse(game.report().lines[0]);
    assert.deepEqual(flags.slice(-5), ["--level", "levels/meadow/meadow.level.ron", "--at", "3,-4", "--mute"]);
    assert.equal(root, project.root);
    await Promise.all([game.play({ level: "levels/meadow/meadow.level.ron" }), game.play({ level: "levels/meadow/meadow.level.ron" })]);
    assert.throws(() => process.kill(first, 0));
    const last = game.playing.pid;
    assert.equal(await game.stop(), true);
    assert.throws(() => process.kill(last, 0));
    assert.equal(game.report().running, false);
    assert.equal(await game.stop(), false);
    assert.ok(told.some((s) => !s.running));
  });
  test("flags that would write files are refused", async () => {
    const game = new Game(project.root, fake(""));
    for (const args of [["--save-dir", "C:/"], ["--screenshot=x.png"], "x", [1], ["a\nb"]]) {
      await assert.rejects(game.play({ level: "levels/a/a.level.ron", args }), { status: 400 });
    }
    await assert.rejects(game.play({ level: "--x" }), { status: 400 });
    await assert.rejects(game.play({ level: "levels/a/a.level.ron", at: [1, "2"] }), { status: 400 });
    await assert.rejects(game.play({ level: "levels/a/a.level.ron", mode: "x" }), { status: 400 });
  });
});

describe("the port", () => {
  test("a second Studio of the same project joins the first; another project gets its own", async () => {
    const same = await startServer({ root: project.root, port: server.port });
    assert.deepEqual([same.already, same.url], [true, server.url]);
    const other = makeProject({ art: false });
    try {
      const second = await startServer({ root: other.root, port: server.port });
      assert.equal(second.already, false);
      assert.notEqual(second.port, server.port);
      await second.close();
    } finally {
      other.remove();
    }
  });
  test("a folder that isn't the project", async () => {
    await assert.rejects(startServer({ root: path.join(project.root, "assets"), port: 0 }), /no assets/);
  });
});
