/**
 * Own pieces and maps in Blender: the server's calls (lib/map/BLENDER.md). Those that need Blender are skipped where there
 * is none; no window is ever opened, and everything happens in temporary copies.
 *
 *     node --test tools/studio/tests/blender.test.mjs
 */

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { startServer } from "../server.mjs";
import { Blender } from "../server/blender.mjs";
import { kitNow } from "../server/pieces.mjs";
import { readAccessor, readGlb, sceneRoots } from "../lib/glb.js";
import { exportMap, loadKit, newMap, addPiece, stringifyMap, mapPath, levelPath, levelGlbPath } from "../lib/map/index.js";
import { readingOwn, refreshKit } from "../lib/map/ownpieces.js";
import { decodePng, isPng } from "../lib/png.js";
import { ROOT, makeProject } from "./helpers.mjs";

const run = promisify(execFile);
const HOME = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const real = await new Blender(ROOT).search();
const skip = real?.version && !real.problem ? false : "there's no Blender here";

/** A copy of the project without the owner's pieces, and a Studio on it that opens no windows. */
async function studio(blender = {}) {
  const project = makeProject();
  for (const dir of ["art/pieces", "art/maps/blender"]) fs.rmSync(path.join(project.root, dir), { recursive: true, force: true });
  const windows = [];
  const server = await startServer({ root: project.root, port: 0, blender: { window: async (exe, args) => void windows.push({ exe, args }), ...blender } });
  const call = async (method, name, body) => {
    const res = await fetch(`http://127.0.0.1:${server.port}/api/${name}`, { method, ...(body ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}) });
    return { status: res.status, ...(await res.json()) };
  };
  const at = (file) => path.join(project.root, file);
  return {
    root: project.root, server, windows, at,
    get: (name) => call("GET", name), post: (name, body = {}) => call("POST", name, body), put: (name, body) => call("PUT", name, body),
    kit: async (name) => Buffer.from(await (await fetch(`http://127.0.0.1:${server.port}/kit/${name}`)).arrayBuffer()),
    /** Puts a file where the owner saves theirs, as Blender does: whole, under its last name at once. */
    save(from, name) {
      fs.mkdirSync(at("art/pieces"), { recursive: true });
      fs.copyFileSync(from, at(`art/pieces/${name}@`));
      fs.renameSync(at(`art/pieces/${name}@`), at(`art/pieces/${name}`));
    },
    /** What the server says once `good` is true of it. */
    async until(good, what) {
      for (const end = Date.now() + 150_000; ; await new Promise((r) => setTimeout(r, 100))) {
        const now = await call("GET", "blender");
        if (await good(now)) return now;
        if (Date.now() > end) throw new Error(`Waited too long until ${what}: ${JSON.stringify(now, null, 1)}`);
      }
    },
    fileIs: (now, name, state) => now.files.find((f) => f.path === `art/pieces/${name}`)?.state === state,
    async close() {
      await server.close();
      project.remove();
    },
  };
}

const error = (answer) => answer.error ?? answer.message ?? "";

/** A model's triangles by their material: `{name: [[x, y, z, normal, uv, colour, second uv] of three corners]}`. */
function triangles(bytes) {
  const glb = readGlb(new Uint8Array(bytes));
  const { json } = glb;
  const out = {};
  for (const node of json.nodes) {
    if (node.mesh === undefined) continue;
    for (const { attributes, indices, material } of json.meshes[node.mesh].primitives) {
      const read = (name) => {
        if (!(name in attributes)) return null;
        const data = readAccessor(glb, attributes[name]);
        const size = data.length / json.accessors[attributes[name]].count;
        const max = data instanceof Uint16Array ? 65535 : data instanceof Uint8Array ? 255 : 1;
        return (i) => Array.from(data.subarray(i * size, i * size + size), (v) => v / max);
      };
      const [place, normal, uv, colour, second] = ["POSITION", "NORMAL", "TEXCOORD_0", "COLOR_0", "TEXCOORD_1"].map(read);
      const corner = (i) => [...place(i), ...normal(i), ...uv(i), ...colour(i).slice(0, 3), ...(second?.(i) ?? [9, 9])];
      const index = readAccessor(glb, indices);
      const list = (out[json.materials[material].name] ??= []);
      for (let i = 0; i < index.length; i += 3) list.push([corner(index[i]), corner(index[i + 1]), corner(index[i + 2])]);
    }
  }
  return out;
}

/** Fails unless both models are made of the same triangles, in any order and starting at any corner. */
function sameModel(one, other, what) {
  const [a, b] = [triangles(one), triangles(other)];
  const counts = (m) => Object.fromEntries(Object.entries(m).sort(([p], [q]) => (p < q ? -1 : 1)).map(([k, v]) => [k, v.length]));
  assert.deepEqual(counts(b), counts(a), `${what}: triangles`);
  // How far apart two corners may be: 3 mm, 4 degrees, a tenth of a pixel, a shade nobody sees.
  const near = [...Array(3).fill(0.003), ...Array(3).fill(0.07), ...Array(2).fill(0.003), ...Array(3).fill(0.01), ...Array(2).fill(0.01)];
  const cell = (t, move = [0, 0, 0]) => [0, 1, 2].map((k) => Math.round((t[0][k] + t[1][k] + t[2][k]) / 3 / 0.02) + move[k]).join();
  const moves = [-1, 0, 1].flatMap((x) => [-1, 0, 1].flatMap((y) => [-1, 0, 1].map((z) => [x, y, z])));
  for (const name of Object.keys(a)) {
    const there = new Map();
    for (const t of b[name]) there.set(cell(t), [...(there.get(cell(t)) ?? []), t]);
    const lost = a[name].filter((t) => {
      for (const move of moves) {
        const list = there.get(cell(t, move)) ?? [];
        const i = list.findIndex((u) => [0, 1, 2].some((r) => t.every((c, k) => c.every((v, n) => Math.abs(v - u[(k + r) % 3][n]) <= near[n]))));
        if (i >= 0) return void list.splice(i, 1);
      }
      return true;
    });
    assert.equal(lost.length, 0, `${what}: ${lost.length} of ${a[name].length} triangles of ${name} are different, such as ${JSON.stringify(lost[0])}`);
  }
}

/** The share of a picture that looks different. */
async function difference(one, other) {
  const [a, b] = await Promise.all([decodePng(new Uint8Array(one)), decodePng(new Uint8Array(other))]);
  assert.deepEqual([b.width, b.height], [a.width, a.height]);
  let count = 0;
  for (let i = 0; i < a.data.length; i += 4) if ([0, 1, 2, 3].some((k) => Math.abs(a.data[i + k] - b.data[i + k]) > 25)) count++;
  return count / (a.data.length / 4);
}

describe("without Blender", () => {
  let s;
  before(async () => { s = await studio({ places: [] }); });
  after(() => s.close());

  test("says so in plain words, and everything else goes on", async () => {
    const now = await s.get("blender");
    assert.equal(now.status, 200);
    assert.equal(now.blender.found, false);
    assert.match(now.blender.message, /isn't installed.*blender\.org/s);
    assert.deepEqual([now.busy, now.files, now.pieces], [null, [], []]);
    assert.ok(JSON.parse(await s.kit("catalog.json")).pieces.length > 100);
  });

  test("what needs it is refused with needsBlender", async () => {
    fs.writeFileSync(s.at(mapPath("plain")), stringifyMap(newMap({ id: "plain", name: "Plain" })));
    for (const [name, body] of [["new", { name: "Tower" }], ["map", { map: "plain" }]]) {
      const answer = await s.post(`blender/${name}`, body);
      assert.equal(answer.status, 409, name);
      assert.equal(answer.needsBlender, true, name);
      assert.match(error(answer), /Blender/);
    }
    assert.ok(!fs.existsSync(s.at("art/pieces/tower.blend")));
    assert.ok(!fs.existsSync(s.at("art/maps/blender")));
  });

  test("a model that's saved meanwhile waits", async () => {
    fs.mkdirSync(s.at("art/pieces"), { recursive: true });
    fs.writeFileSync(s.at("art/pieces/early.blend"), "BLENDER-v503 and so on");
    const now = await s.until((n) => n.files.length && !n.busy, "the file is seen");
    assert.deepEqual(now.files.map((f) => [f.path, f.state]), [["art/pieces/early.blend", "waiting"]]);
  });

  test("another place can be chosen, but not just any program", async () => {
    const inside = s.at("assets/blender.exe");
    const elsewhere = fs.mkdtempSync(path.join(path.dirname(s.root), "studio-test-"));
    const fake = path.join(elsewhere, process.platform === "win32" ? "blender.exe" : "blender");
    try {
      fs.copyFileSync(process.execPath, fake);
      fs.copyFileSync(process.execPath, inside);
      for (const [chosen, why] of [
        ["blender.exe", /whole path/], ["..\\blender.exe", /whole path/], ["\\\\server\\share\\blender.exe", /whole path/], [7, /whole path/],
        [process.execPath, /called blender/], [path.join(elsewhere, "nothing", path.basename(fake)), /There is no/],
        [inside, /game's own folder|called blender/], [fake, /doesn't answer as Blender does/],
      ]) {
        const answer = await s.put("blender", { path: chosen });
        assert.equal(answer.status, 400, String(chosen));
        assert.match(error(answer), why, String(chosen));
      }
      assert.ok(!fs.existsSync(s.at(".studio/blender.json")));
    } finally {
      fs.rmSync(elsewhere, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  });

  test("the real one can be chosen by its folder, and a wrong setting is told", { skip }, async () => {
    const answer = await s.put("blender", { path: path.dirname(real.path) });
    assert.equal(answer.status, 200, error(answer));
    assert.equal(answer.blender.version, real.version);
    // Whatever waited is made now.
    const now = await s.until((n) => s.fileIs(n, "early.blend", "failed"), "the early file is looked at");
    assert.match(now.files[0].problems[0], /can't read this file/);
    fs.writeFileSync(s.at(".studio/blender.json"), JSON.stringify({ path: "C:\\gone\\blender.exe" }));
    assert.match((await s.get("blender")).blender.message, /was chosen can't be used/);
    await s.put("blender", { path: null });
    assert.equal((await s.get("blender")).blender.chosen, null);
  });
});

describe("with Blender", { skip }, () => {
  let s;
  let models;
  const model = (name) => path.join(models, name);
  const script = (...args) => run(real.path, ["--background", "--factory-startup", "--disable-autoexec", "--python-exit-code", "1", "--python", path.join(HOME, "../blender/tests/studio_models.py"), "--", ...args], { windowsHide: true, timeout: 120_000 });
  const reader = (file) => fs.promises.readFile(file.startsWith("tools/studio/") ? path.join(HOME, file.slice("tools/studio/".length)) : s.at(file)).then((b) => new Uint8Array(b));

  before(async () => {
    s = await studio();
    models = fs.mkdtempSync(path.join(path.dirname(s.root), "studio-test-"));
    await script("make", models);
  });
  after(async () => {
    await s.close();
    fs.rmSync(models, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  test("a new piece: a file to start from, never over another", async () => {
    const made = await s.post("blender/new", { name: "Old  Tower" });
    assert.equal(made.status, 200, error(made));
    assert.deepEqual([made.file, made.opened], ["art/pieces/old_tower.blend", true]);
    // Only the file and Studio's own script, and never a file's scripts.
    assert.deepEqual(s.windows.pop().args.map((a) => path.basename(a)), ["--disable-autoexec", "old_tower.blend", "--python", "window.py"]);
    const bytes = fs.readFileSync(s.at(made.file));
    const again = await s.post("blender/new", { name: "old tower" });
    assert.deepEqual([again.status, again.file], [409, made.file]);
    assert.deepEqual(fs.readFileSync(s.at(made.file)), bytes);
    assert.equal(s.windows.length, 0);
    const now = await s.get("blender");
    assert.ok(s.fileIs(now, "old_tower.blend", "empty"));
    assert.deepEqual(now.pieces, []);
  });

  test("names that can't be files, or lead elsewhere", async () => {
    for (const name of ["", "   ", "con", "NUL", "..", "a\u0000b", "x".repeat(41), 7, null, { a: 1 }]) {
      const answer = await s.post("blender/new", { name });
      assert.equal(answer.status, 400, JSON.stringify(name));
    }
    const made = await s.post("blender/new", { name: "../../out" });
    assert.equal(made.file, "art/pieces/out.blend");
    fs.rmSync(s.at(made.file));
    for (const file of ["art/pieces/../../x.blend", "../x.blend", "C:\\x.blend", "art/levels/meadow.blend", "art/pieces/old_tower.png", "art/pieces/old_tower.blend:x", "", null, "art/pieces/nothing.blend"]) {
      const answer = await s.post("blender/open", { file });
      assert.ok([400, 403, 404].includes(answer.status), `${file}: ${answer.status}`);
    }
    for (const map of ["../plain", "plain.map.json", "a/b", "", null, "C:x", "nothing"]) {
      const answer = await s.post("blender/map", { map });
      assert.ok([400, 404].includes(answer.status), `${map}: ${answer.status}`);
    }
    s.windows.length = 0;
  });

  test("models with plain colours and with a picture become pieces", async () => {
    s.save(model("house.blend"), "house.blend");
    s.save(model("crate.blend"), "crate.blend");
    const now = await s.until((n) => s.fileIs(n, "house.blend", "ready") && s.fileIs(n, "crate.blend", "ready"), "both are ready");
    assert.deepEqual(now.pieces.map((p) => [p.id, p.name, p.source, p.gone, p.maps]), [
      ["my_crate", "Crate", "art/pieces/crate.blend", false, []],
      ["my_red_house", "Red House", "art/pieces/house.blend", false, []],
    ]);
    const catalog = JSON.parse(await s.kit("catalog.json"));
    assert.equal(catalog.categories[0], "My pieces");
    const house = catalog.pieces.find((p) => p.id === "my_red_house");
    assert.deepEqual([house.category, house.size, house.cells, house.blocks.length > 0], ["My pieces", [3, 3, 2], [3, 2], true]);
    const listed = (await s.get("catalog")).kit.find((p) => p.id === "my_red_house");
    assert.deepEqual([listed.path, listed.url], ["art/pieces/built/my_red_house.glb", "/kit/own/my_red_house.glb"]);
    for (const piece of catalog.pieces.filter((p) => p.own)) {
      assert.ok(isPng(await s.kit(piece.thumb)), piece.thumb);
      const { json } = readGlb(new Uint8Array(await s.kit(piece.file)));
      // The game knows people walk around it, and Studio keeps pictures by the material's name.
      assert.deepEqual(sceneRoots(json).map((n) => json.nodes[n].name), [piece.id]);
      assert.ok(json.materials.every((m) => /^own_[a-z0-9_]+_[0-9a-f]{8}$/.test(m.name) && m.pbrMetallicRoughness.baseColorTexture), JSON.stringify(json.materials));
      assert.ok(json.meshes.every((m) => m.primitives.every((p) => ["POSITION", "NORMAL", "TEXCOORD_0", "COLOR_0"].every((a) => a in p.attributes))));
    }
  });

  test("a stranger's file runs nothing", async () => {
    s.save(model("stranger.blend"), "stranger.blend");
    await s.until((n) => s.fileIs(n, "stranger.blend", "ready"), "it's ready");
    assert.deepEqual(fs.readdirSync(models).filter((f) => f.endsWith(".txt")), []);
    fs.rmSync(s.at("art/pieces/stranger.blend"));
    const now = await s.until((n) => n.pieces.find((p) => p.id === "my_stranger")?.gone, "it's known to be gone");
    assert.ok(!now.files.some((f) => f.name === "stranger"));
    // Nothing uses it, so it can go for good.
    assert.deepEqual(await s.post("blender/remove", { piece: "my_stranger" }), { status: 200, removed: "my_stranger" });
    assert.ok(!fs.existsSync(s.at("art/pieces/built/my_stranger.glb")));
  });

  test("a variant that wasn't changed is as the original, in all it knows too", async () => {
    const original = Object.fromEntries(JSON.parse(await s.kit("catalog.json")).pieces.map((p) => [p.id, p]));
    const sources = fs.readdirSync(path.join(ROOT, "art/textures")).map((f) => [f, fs.statSync(path.join(ROOT, "art/textures", f)).mtimeMs]);
    // With a door and lights, hung in lines, with a floor, with leaves, shining, with a room, running, waving.
    for (const id of ["house_red", "castle_wall_4", "bridge_wide_6", "tree_green_m", "lamp_post", "inn", "fountain", "flowers_mixed"]) {
      const old = original[id];
      const name = `Another ${id.replaceAll("_", " ")}`;
      const made = await s.post("blender/new", { name, from: id });
      assert.equal(made.status, 200, error(made));
      assert.deepEqual([made.file, made.opened], [`art/pieces/another_${id}.blend`, true]);
      assert.equal(path.basename(s.windows.pop().args[1]), `another_${id}.blend`);
      const now = await s.until((n) => s.fileIs(n, `another_${id}.blend`, "ready"), `the variant of ${id} is ready`);
      assert.deepEqual(now.files.find((f) => f.name === `another_${id}`).notes, []);
      const copy = JSON.parse(await s.kit("catalog.json")).pieces.find((p) => p.id === `my_another_${id}`);
      assert.deepEqual([copy.name, copy.category, copy.kind, copy.variantOf], [name, "My pieces", old.category, id]);
      for (const key of ["cells", "blocks", "lights", "floor", "tags", "lay"]) assert.deepEqual(copy[key], old[key], `${id}: ${key}`);
      for (const key of ["size", "min"]) assert.ok(copy[key].every((v, i) => Math.abs(v - old[key][i]) <= 0.011), `${id}: ${key} ${copy[key]}, not ${old[key]}`);
      // A line of its own: it must not turn up in the lines of the kit's.
      assert.equal(copy.family, old.lay && old.family && `my_another_${id}`);
      if (old.interior) {
        assert.deepEqual({ ...copy.interior, name: 0, cutaway: 0 }, { ...old.interior, name: 0, cutaway: 0 });
        assert.deepEqual(copy.interior.cutaway, old.interior.cutaway.map((c) => c.replace(id, copy.id)));
      }
      const [a, b] = [await s.kit(old.file), await s.kit(copy.file)];
      sameModel(a, b, id);
      const names = (glb) => sceneRoots(readGlb(new Uint8Array(glb)).json).map((n) => readGlb(new Uint8Array(glb)).json.nodes[n].name);
      const parts = names(b);
      assert.equal(parts.some((n) => n.startsWith("floor_")), old.floor || Boolean(old.interior), `${id}: ${parts}`);
      for (const part of copy.interior?.cutaway ?? []) assert.ok(parts.includes(part), `${id}: ${parts}`);
      const off = await difference(await s.kit(old.thumb), await s.kit(copy.thumb));
      assert.ok(off < 0.002, `${id}: ${(off * 100).toFixed(2)} % of the picture is different`);
    }
    assert.deepEqual(fs.readdirSync(path.join(ROOT, "art/textures")).map((f) => [f, fs.statSync(path.join(ROOT, "art/textures", f)).mtimeMs]), sources);
  });

  test("a variant can be changed part by part", async () => {
    await script("change", s.at("art/pieces/another_house_red.blend"), model("changed.blend"));
    const before = JSON.parse(await s.kit("catalog.json")).pieces.find((p) => p.id === "my_another_house_red");
    const old = readGlb(new Uint8Array(await s.kit("house_red.glb"))).json.materials.map((m) => m.name);
    s.save(model("changed.blend"), "another_house_red.blend");
    await s.until((n) => !n.busy && s.fileIs(n, "another_house_red.blend", "ready"), "the changed house is ready");
    const catalog = async () => JSON.parse(await s.kit("catalog.json")).pieces.find((p) => p.id === "my_another_house_red");
    await s.until(async () => (await catalog()).made !== before.made, "it's another model");
    const now = await catalog();
    assert.ok(now.size[1] > before.size[1] + 0.8, `the roof is steeper: ${before.size[1]} m, now ${now.size[1]} m`);
    // What stands in front is in the way now: the cells set by hand for the original don't hold any more.
    assert.notDeepEqual(now.blocks, before.blocks);
    assert.deepEqual([now.variantOf, now.kind], ["house_red", "Buildings"]);
    const names = readGlb(new Uint8Array(await s.kit(now.file))).json.materials.map((m) => m.name);
    // What was painted and what was swapped are pictures of its own, and all the rest is still shared with the kit.
    const own = names.filter((n) => n.startsWith("own_"));
    assert.equal(own.length, 2, String(names));
    assert.ok(own.some((n) => /^own_door_[0-9a-f]{8}$/.test(n)), String(names));
    assert.deepEqual(names.filter((n) => !n.startsWith("own_")).sort(), old.filter((n) => n !== "door" && !n.startsWith("plaster")).sort());
  });

  test("a variant of one of the own pieces, and of a variant", async () => {
    const blend = fs.readFileSync(s.at("art/pieces/crate.blend"));
    const entry = async (id) => JSON.parse(await s.kit("catalog.json")).pieces.find((p) => p.id === id);
    for (const [name, from, of] of [["Crate 2", "my_crate", "crate"], ["Red house 3", "my_another_house_red", "another_house_red"]]) {
      const made = await s.post("blender/new", { name, from });
      assert.equal(made.status, 200, error(made));
      await s.until((n) => s.fileIs(n, path.basename(made.file), "ready"), `${name} is ready`);
      const [old, copy] = [await entry(from), await entry(`my_${name.toLowerCase().replaceAll(" ", "_")}`)];
      assert.equal(old.source, `art/pieces/${of}.blend`);
      assert.deepEqual([copy.variantOf, copy.source, copy.kind], [from, made.file, old.kind]);
      for (const key of ["cells", "blocks", "lights", "floor", "tags", "size", "min"]) assert.deepEqual(copy[key], old[key], `${name}: ${key}`);
      sameModel(await s.kit(old.file), await s.kit(copy.file), name);
      assert.deepEqual(await s.kit(copy.thumb), await s.kit(old.thumb));
    }
    assert.deepEqual(fs.readFileSync(s.at("art/pieces/crate.blend")), blend);
    s.windows.length = 0;
  });

  test("the same variant asked for twice at once is made once", async () => {
    const both = await Promise.all([1, 2].map(() => s.post("blender/new", { name: "Twin post", from: "lamp_post" })));
    assert.deepEqual(both.map((a) => a.status).sort(), [200, 409]);
    const now = await s.until((n) => s.fileIs(n, "twin_post.blend", "ready"), "the one is ready");
    assert.deepEqual(now.files.find((f) => f.name === "twin_post").pieces, ["my_twin_post"]);
    assert.equal(s.windows.length, 1);
    s.windows.length = 0;
  });

  test("the kit's parts can be dragged into a piece in Blender, and no setting changes", async () => {
    assert.deepEqual((await s.get("blender")).parts, { state: "none", done: 0, of: 11, problem: "" });
    // All but the smallest kind are said to be there already: making them takes minutes.
    const { categories, version } = await kitNow();
    fs.mkdirSync(s.at(".studio/blender-kit"), { recursive: true });
    fs.writeFileSync(s.at(".studio/blender-kit/made.json"), JSON.stringify({ version, categories: categories.filter((c) => c !== "Waterfalls") }));
    const asked = await s.post("blender/parts");
    assert.deepEqual([asked.status, asked.parts.state, asked.parts.done], [200, "making", 10], error(asked));
    await s.until((n) => n.parts.state === "ready", "the parts are ready");
    assert.equal((await s.post("blender/parts")).parts.state, "ready");
    await script("parts", s.at("art/pieces/crate.blend"), model("with_part.blend"), path.join(models, "parts.json"));
    const seen = JSON.parse(fs.readFileSync(path.join(models, "parts.json"), "utf8"));
    assert.deepEqual(seen.libraries, [["The kit", true, "APPEND", true]]);
    assert.deepEqual(seen.settings, [false, false]);
    assert.ok(seen.parts.length > 5 && seen.parts.every((p) => p.shelf === "Waterfalls" && p.picture), JSON.stringify(seen.parts));
    // Dropped into a piece it looks as in the kit, and keeps the kit's materials.
    s.save(model("with_part.blend"), "with_part.blend");
    await s.until((n) => s.fileIs(n, "with_part.blend", "ready"), "the piece with a part of the kit is ready");
    const piece = JSON.parse(await s.kit("catalog.json")).pieces.find((p) => p.source === "art/pieces/with_part.blend");
    const names = readGlb(new Uint8Array(await s.kit(piece.file))).json.materials.map((m) => m.name);
    assert.ok(names.some((n) => !n.startsWith("own_")) && names.some((n) => n.startsWith("own_planks")), String(names));
    fs.rmSync(s.at("art/pieces/with_part.blend"));
    await s.until((n) => !n.files.some((f) => f.name === "with_part"), "it's gone again");
  });

  test("a variant of nothing, or over something, is refused in plain words", async () => {
    const there = () => fs.readdirSync(s.at("art/pieces"), { recursive: true }).sort();
    const [files, blend] = [there(), fs.readFileSync(s.at("art/pieces/crate.blend"))];
    for (const from of ["../house_red", "house_red.glb", "House_red", "", 7, { a: 1 }, ["house_red"], "x".repeat(91)]) {
      const answer = await s.post("blender/new", { name: "Something else", from });
      assert.equal(answer.status, 400, JSON.stringify(from));
      assert.match(error(answer), /id of a piece/);
    }
    for (const from of ["house_none", "my_none", "constructor"]) {
      const answer = await s.post("blender/new", { name: "Something else", from });
      assert.equal(answer.status, 404, from);
      assert.match(error(answer), /no (such )?piece/);
    }
    for (const name of ["Crate", "crate", "Another house red"]) assert.equal((await s.post("blender/new", { name, from: "house_red" })).status, 409, name);
    assert.deepEqual([there(), fs.readFileSync(s.at("art/pieces/crate.blend")), s.windows.length], [files, blend, 0]);
  });

  test("a map with an own piece: a broken or deleted model never breaks it", async () => {
    const kit = await loadKit(readingOwn(reader));
    const map = newMap({ id: "homes", name: "Homes" });
    addPiece(map, { piece: "my_red_house", x: 5.5, z: -5 });
    const text = stringifyMap(map);
    const built = await exportMap(map, { readFile: reader, kit });
    assert.deepEqual(built.problems.filter((p) => p.severity === "error"), []);
    fs.mkdirSync(path.dirname(s.at(levelPath("homes"))), { recursive: true });
    fs.writeFileSync(s.at(mapPath("homes")), text);
    fs.writeFileSync(s.at(levelPath("homes")), built.levelText);
    fs.writeFileSync(s.at(levelGlbPath("homes")), built.glb);

    // Half a file, a model whose picture is missing, and no file at all: always the version that worked last.
    const before = await s.kit("own/my_red_house.glb");
    fs.writeFileSync(s.at("art/pieces/house.blend"), fs.readFileSync(model("house.blend")).subarray(0, 30_000));
    let now = await s.until((n) => s.fileIs(n, "house.blend", "failed"), "the half file is told");
    assert.match(now.files.find((f) => f.name === "house").problems[0], /broken or only half/);
    assert.deepEqual(now.pieces.find((p) => p.id === "my_red_house"), { id: "my_red_house", name: "Red House", thumb: "/kit/own/thumbs/my_red_house.png", source: "art/pieces/house.blend", gone: false, maps: ["homes"] });
    assert.deepEqual(await s.kit("own/my_red_house.glb"), before);
    s.save(model("lost.blend"), "lost.blend");
    now = await s.until((n) => s.fileIs(n, "lost.blend", "failed"), "the missing picture is told");
    assert.match(now.files.find((f) => f.name === "lost").problems[0], /The picture "lost" can't be found/);
    fs.rmSync(s.at("art/pieces/lost.blend"));
    fs.rmSync(s.at("art/pieces/house.blend"));
    await s.until((n) => n.pieces.find((p) => p.id === "my_red_house")?.gone, "it's known to be gone");
    assert.deepEqual(await s.kit("own/my_red_house.glb"), before);
    assert.equal(JSON.parse(await s.kit("catalog.json")).pieces.find((p) => p.id === "my_red_house").gone, true);
    const kept = await s.post("blender/remove", { piece: "my_red_house" });
    assert.deepEqual([kept.status, kept.maps], [409, ["homes"]]);

    // A new version, from a file of another name even: a page's kit and the built level take it over.
    s.save(model("house_blue.blend"), "house.blend");
    await s.until((n) => s.fileIs(n, "house.blend", "ready"), "the new version is ready");
    assert.deepEqual(await refreshKit(kit, readingOwn(reader)), { added: [], changed: ["my_red_house"], removed: [] });
    assert.equal(kit.piece("my_red_house").size[1], 5);
    const { levels } = await s.post("blender/levels");
    assert.deepEqual(levels.map((l) => [l.map, l.done, l.why]), [["homes", true, undefined]]);
    assert.notDeepEqual(fs.readFileSync(s.at(levelGlbPath("homes"))), Buffer.from(built.glb));
    assert.equal(fs.readFileSync(s.at(mapPath("homes")), "utf8"), text);
    // Somebody moved a person in the level itself: that's not for Studio to decide.
    fs.writeFileSync(s.at(levelPath("homes")), built.levelText.replace("Homes", "Houses"));
    const refused = (await s.post("blender/levels", { maps: ["homes"] })).levels[0];
    assert.equal(refused.done, false);
    assert.match(refused.why, /Map Builder/);
  });

  test("two files with a piece of the same name", async () => {
    s.save(model("house.blend"), "second.blend");
    const now = await s.until((n) => s.fileIs(n, "second.blend", "failed"), "the second is told");
    assert.match(now.files.find((f) => f.name === "second").problems[0], /already a piece called "Red House", from art\/pieces\/house\.blend/);
    assert.equal(now.pieces.find((p) => p.id === "my_red_house").source, "art/pieces/house.blend");
    fs.rmSync(s.at("art/pieces/second.blend"));
    await s.until((n) => !n.files.some((f) => f.name === "second"), "it's gone again");
  });

  test("a map in Blender is a copy of its own, and nothing is written over", async () => {
    const copies = s.at("art/maps/blender");
    fs.mkdirSync(copies, { recursive: true });
    fs.writeFileSync(path.join(copies, "homes_copy.blend"), "the owner's");
    const map = fs.readFileSync(s.at(mapPath("homes")));
    const level = fs.readFileSync(s.at(levelGlbPath("homes")));
    const [first, second] = await Promise.all([s.post("blender/map", { map: "homes" }), s.post("blender/map", { map: "homes" })]);
    assert.deepEqual([first.file, second.file].sort(), ["art/maps/blender/homes_copy_2.blend", "art/maps/blender/homes_copy_3.blend"]);
    assert.match(first.note, /This is a copy.*does not change the map/);
    assert.equal(fs.readFileSync(path.join(copies, "homes_copy.blend"), "utf8"), "the owner's");
    assert.deepEqual([fs.readFileSync(s.at(mapPath("homes"))), fs.readFileSync(s.at(levelGlbPath("homes")))], [map, level]);

    await script("read", s.at(first.file), path.join(models, "copy.json"));
    const copy = JSON.parse(fs.readFileSync(path.join(models, "copy.json"), "utf8"));
    assert.deepEqual(copy.collections.Pieces, ["Red House"]);
    assert.deepEqual(copy.at["Red House"], [5.5, 5, 0]);
    assert.ok(copy.collections.Ground.length && copy.collections["RO Markers"].length);
    // Saving it with the add-on must not export it over the game's level.
    assert.deepEqual([copy.copy_of, copy.level, copy.exports, copy.missing], ["Homes", "", false, []]);
    assert.match(copy.texts[0], /does not change the map in the Map Builder/);
    // And saved among the pieces it's told apart from one.
    s.save(s.at(first.file), "whole.blend");
    const now = await s.until((n) => s.fileIs(n, "whole.blend", "failed"), "the copy is told");
    assert.match(now.files.find((f) => f.name === "whole").problems[0], /whole map, not a piece/);
    fs.rmSync(s.at("art/pieces/whole.blend"));
    await s.until((n) => !n.files.some((f) => f.name === "whole"), "it's gone again");
  });

  test("another Studio on the same project, or git, may change the list", async () => {
    const file = s.at("art/pieces/built/pieces.json");
    const list = JSON.parse(fs.readFileSync(file, "utf8"));
    list.pieces.find((p) => p.id === "my_crate").tags = ["from elsewhere"];
    fs.writeFileSync(file, JSON.stringify(list));
    s.save(model("house.blend"), "house.blend");
    const height = async () => JSON.parse(await s.kit("catalog.json")).pieces.find((p) => p.id === "my_red_house").size[1];
    await s.until(async (n) => !n.busy && (await height()) === 3, "the house is made again");
    assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")).pieces.find((p) => p.id === "my_crate").tags, ["from elsewhere"]);
  });

  test("nothing is left over, and the next start makes nothing again", async () => {
    assert.deepEqual(fs.readdirSync(s.at(".studio/blender")), []);
    const file = s.at("art/pieces/built/pieces.json");
    const text = fs.readFileSync(file, "utf8");
    const second = await startServer({ root: s.root, port: 0, blender: { window: async () => {} } });
    await new Promise((r) => setTimeout(r, 500));
    const now = await (await fetch(`http://127.0.0.1:${second.port}/api/blender`)).json();
    await second.close();
    assert.deepEqual([now.busy, now.files.map((f) => f.state).filter((f) => !["ready", "empty"].includes(f))], [null, []]);
    assert.equal(fs.readFileSync(file, "utf8"), text);
  });
});

test("a model that takes too long is stopped, and so is Blender when Studio closes", { skip }, async () => {
  const s = await studio({ minutes: 0.005 });
  try {
    const answer = await s.post("blender/new", { name: "Slow" });
    assert.equal(answer.status, 504);
    assert.match(error(answer), /was stopped/);
  } finally {
    await s.close();
  }
  const quick = await studio();
  const asked = quick.post("blender/new", { name: "Slow" }).catch(() => null);
  while (!(await quick.get("blender")).busy) await new Promise((r) => setTimeout(r, 20));
  const from = Date.now();
  await quick.server.close();
  // Making the file alone takes Blender seconds; a busy computer needs time to end a program too.
  assert.ok(Date.now() - from < 40_000, `closing took ${Date.now() - from} ms`);
  assert.ok(!fs.existsSync(quick.at("art/pieces/slow.blend")), "it was stopped, not waited for");
  await asked;
  fs.rmSync(quick.root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});
