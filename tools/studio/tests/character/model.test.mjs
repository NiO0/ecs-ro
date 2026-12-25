/** The character project: drawing from the rig, hand paint, costumes, files, export. No browser. */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { before, test } from "node:test";
import { blank, bringIn, fromGrid, fromRig, fromSheet, guessRows } from "../../lib/character/create.js";
import { fingerprint, fullPixels, cropCel, pixelAt } from "../../lib/character/cel.js";
import { toPixel } from "../../lib/character/colour.js";
import { flat, wornBy } from "../../lib/character/composite.js";
import { drawnPath, layerPath, layoutOf, encodeLayer, printOf, readLayers } from "../../lib/character/atlas.js";
import * as edit from "../../lib/character/edit.js";
import { compileSheet, exportConflicts } from "../../lib/character/export.js";
import { VIEW_LISTS, allLayers, animationOf, costumeOf, frameOf, keyOf, layerOf, pictures, readProject, writeProject } from "../../lib/character/model.js";
import { applyDrawings, drawSpec, newPart, rigSpec } from "../../lib/character/rigdraw.js";
import { GRIPS, WEAPON_ANIMATIONS, nearestPicture } from "../../lib/character/weapons.js";
import { flatten, renderFrame } from "../../lib/rig/index.js";
import { decodePng } from "../../lib/png.js";
import { Sheet, compose, openFrames, openSprite } from "../../lib/sprite.js";
import { CharacterDoc } from "../../web/character/doc.js";
import { ROOT } from "../helpers.mjs";
import { gameSheet, played } from "./kit.mjs";

const RED = toPixel([200, 20, 20]);

/** A small character: a few animations, a bob, and a costume that pushes the hair aside. */
function made(only = ["idle", "attack_sword", "dead"], parts = ["trousers", "tunic", "helmet", "cape"]) {
  const { model, cels } = fromRig({ name: "Test", hair: "hair_long" });
  model.animations = model.animations.filter((a) => only.includes(a.id));
  for (const a of model.animations) a.frames = a.frames.slice(0, 4);
  const doc = new CharacterDoc(model, { cels });
  doc.change("costume", (tx) => {
    const costume = edit.addCostume(tx, "Knight", { layer: false });
    for (const type of parts) costume.parts.push(newPart(tx.model, type));
  });
  draw(doc);
  return doc;
}
function draw(doc, options) {
  const spec = rigSpec(doc.model, options);
  const drawings = [...drawSpec(structuredClone(spec))];
  doc.change("draw", (tx) => applyDrawings(tx, spec, drawings));
}
function paint(doc, layerId, key, points, colour = RED) {
  const { width: w, height: h } = doc.model.canvas;
  doc.change("paint", (tx) => {
    const px = fullPixels(tx.cel(layerId, key), w, h);
    for (const [x, y] of points) px[y * w + x] = colour;
    tx.set(layerId, key, cropCel(px, w, h));
  });
}
const same = (a, b) => a.length === b.length && a.every((p, i) => p === b[i]);

test("the bare body's layers give the very picture the rig draws", () => {
  const doc = made(["idle", "dead"], []);
  const { model } = doc;
  const stack = wornBy(model, null);
  const spec = rigSpec(model);
  for (const p of spec.pictures) {
    const rig = flatten(renderFrame({ body: spec.body, palette: spec.palette, view: p.view, pose: p.pose, parts: spec.parts, canvas: spec.canvas }));
    assert.ok(same(flat(model, doc.celOf, stack, p.key), new Uint32Array(rig.buffer)), p.key);
  }
});

test("hand paint outlives a new drawing, in colour, place and holes", () => {
  const doc = made(["idle"], []);
  const body = doc.model.layers.find((l) => l.part === "body").id;
  const key = "idle0/S";
  const inside = [64, 60];
  const outside = [20, 20];
  const hole = [64, 62];
  assert.ok(pixelAt(doc.celOf(body, key), ...inside) && pixelAt(doc.celOf(body, key), ...hole));
  paint(doc, body, key, [inside, outside]);
  paint(doc, body, key, [hole], 0);
  const untouched = pixelAt(doc.celOf(body, key), 60, 70);
  doc.change("taller", (tx) => { tx.model.rig.body.height = 80; tx.model.rig.palette.skin = "#7a4a30"; });
  draw(doc);
  assert.equal(pixelAt(doc.celOf(body, key), ...inside), RED);
  assert.equal(pixelAt(doc.celOf(body, key), ...outside), RED);
  assert.equal(pixelAt(doc.celOf(body, key), ...hole), 0);
  assert.notEqual(pixelAt(doc.celOf(body, key), 60, 70), untouched, "the rest is new");
  // And back, step by step.
  doc.undo();
  assert.equal(pixelAt(doc.celOf(body, key), 60, 70), untouched);
  doc.undo();
  doc.undo();
  assert.equal(pixelAt(doc.celOf(body, key), ...hole) !== 0, true);
  doc.undo();
  assert.equal(doc.celOf(body, key), doc.drawnOf(body, key), "not painted any more");
});

test("a part that goes leaves what was painted on it", () => {
  const doc = made(["idle"]);
  const tunic = costumeOf(doc.model, "knight").layers.find((l) => l.part === "tunic").id;
  paint(doc, tunic, "idle1/SW", [[64, 60]]);
  doc.change("take off", (tx) => { const c = costumeOf(tx.model, "knight"); c.parts = c.parts.filter((p) => p.id !== "tunic"); });
  draw(doc);
  const { layers } = costumeOf(doc.model, "knight");
  assert.ok(!layers.some((l) => l.part === "tunic"));
  const kept = layers.find((l) => l.name.startsWith("Painted on"));
  assert.equal(pixelAt(doc.celOf(kept.id, "idle1/SW"), 64, 60), RED);
});

test("the last part of a costume can go too", () => {
  const doc = made(["idle"], ["tunic"]);
  doc.change("take off", (tx) => { costumeOf(tx.model, "knight").parts = []; });
  draw(doc);
  assert.deepEqual(costumeOf(doc.model, "knight").layers, []);
  assert.deepEqual(costumeOf(doc.model, "knight").hide, []);
});

test("painting the body shows in every costume, painting a costume only there", () => {
  const doc = made(["idle"], ["trousers"]);
  doc.change("another", (tx) => edit.addCostume(tx, "Empty"));
  const { model } = doc;
  paint(doc, "body", "idle0/S", [[64, 58]]);
  const at = (costume) => flat(model, doc.celOf, wornBy(model, costume), "idle0/S")[58 * 128 + 64];
  assert.deepEqual([at(null), at("knight"), at("empty")], [RED, RED, RED]);
  paint(doc, "empty.clothes", "idle0/S", [[64, 58]], toPixel([1, 2, 3]));
  assert.deepEqual([at(null), at("knight"), at("empty")], [RED, RED, toPixel([1, 2, 3])]);
  // Made independent, it keeps its looks and no longer follows.
  const before = flat(model, doc.celOf, wornBy(model, "knight"), "idle0/S");
  doc.change("independent", (tx) => edit.detach(tx, "knight"));
  assert.ok(same(flat(model, doc.celOf, wornBy(model, "knight"), "idle0/S"), before));
  paint(doc, "body", "idle0/S", [[64, 58]], toPixel([9, 9, 9]));
  assert.ok(same(flat(model, doc.celOf, wornBy(model, "knight"), "idle0/S"), before));
});

test("a variant shows the costume in other colours and follows it", () => {
  const doc = made(["idle"], ["tunic"]);
  const { model } = doc;
  const used = [...new Set(doc.celOf("knight.tunic", "idle0/S").px)].filter(Boolean);
  const hex = (p) => `#${[p & 255, (p >> 8) & 255, (p >> 16) & 255].map((v) => v.toString(16).padStart(2, "0")).join("")}`;
  doc.change("variant", (tx) => edit.addVariant(tx, "knight", "Red knight", [{ from: [hex(used[0])], to: ["#c81414"] }]));
  const count = () => flat(model, doc.celOf, wornBy(model, "red_knight"), "idle0/S").filter((p) => p === RED).length;
  assert.ok(count() > 5);
  paint(doc, "knight.tunic", "idle0/S", [[3, 3]], used[0]);
  assert.equal(flat(model, doc.celOf, wornBy(model, "red_knight"), "idle0/S")[3 * 128 + 3], RED);
  const before = flat(model, doc.celOf, wornBy(model, "red_knight"), "idle0/S");
  doc.change("loose", (tx) => edit.detach(tx, "red_knight"));
  assert.ok(same(flat(model, doc.celOf, wornBy(model, "red_knight"), "idle0/S"), before));
});

test("a variant with another skin, or of an independent costume, looks the same when it's cut loose", () => {
  const doc = made(["idle"], ["tunic"]);
  const { model } = doc;
  const hex = (p) => `#${[p & 255, (p >> 8) & 255, (p >> 16) & 255].map((v) => v.toString(16).padStart(2, "0")).join("")}`;
  const skin = [...new Set(doc.celOf("body", "idle0/S").px)].filter(Boolean).map(hex);
  const look = (id, key = "idle0/S") => flat(model, doc.celOf, wornBy(model, id), key);
  doc.change("variant", (tx) => edit.addVariant(tx, "knight", "Orc", [{ from: skin, to: skin.map(() => "#14c814"), body: true }]));
  const orc = look("orc");
  assert.ok(!same(orc, look("knight")));
  doc.change("loose", (tx) => edit.detach(tx, "orc"));
  assert.ok(same(look("orc"), orc), "it keeps its skin");
  // Of a costume that has its own copy of the body: the shared one mustn't come back under it.
  doc.change("independent", (tx) => edit.detach(tx, "knight"));
  doc.change("variant", (tx) => edit.addVariant(tx, "knight", "Twin", []));
  const twin = look("twin");
  doc.change("loose", (tx) => edit.detach(tx, "twin"));
  paint(doc, "body", "idle0/S", [[3, 3]]);
  assert.ok(same(look("twin"), twin), "the body doesn't reach it");
});

test("files hold a character exactly, and tell what another program painted", async () => {
  const doc = made(["idle"], ["tunic"]);
  paint(doc, "body", "idle0/S", [[64, 58]]);
  const { model } = doc;
  const layout = layoutOf(model);
  const disk = new Map();
  for (const layer of allLayers(model)) {
    disk.set(layerPath("x", layer.id), await encodeLayer(layout, (k) => doc.celOf(layer.id, k)));
    if (layer.id === "body") disk.set(drawnPath("x", layer.id), await encodeLayer(layout, (k) => doc.drawnOf(layer.id, k)));
    else if (layer.kind === "rig") layer.print = printOf(layout, (k) => doc.celOf(layer.id, k));
  }
  const again = readProject(writeProject(model));
  assert.deepEqual(again, JSON.parse(JSON.stringify(model)));
  const read = await readLayers(again, "x", async (p) => disk.get(p) ?? null);
  assert.deepEqual(read.notes, []);
  for (const layer of allLayers(model)) {
    for (const { key } of pictures(model)) {
      assert.equal(fingerprint([read.cels.get(layer.id).get(key) ?? null]), fingerprint([doc.celOf(layer.id, key)]), `${layer.id} ${key}`);
    }
  }
  const [cels, drawn] = [read.cels.get("body"), read.drawn.get("body")];
  assert.notEqual(cels.get("idle0/S"), drawn.get("idle0/S"), "painted");
  assert.equal(cels.get("idle1/S"), drawn.get("idle1/S"), "the very same cel: not painted");
});

test("frames, animations and views can be added, moved and taken away", () => {
  const doc = made(["idle", "attack_sword"], []);
  const id = doc.change("add", (tx) => edit.addFrame(tx, "attack_sword", 1));
  const attack = () => animationOf(doc.model, "attack_sword");
  assert.equal(attack().frames[2].id, id);
  assert.equal(attack().hit_frame, 4);
  assert.equal(doc.celOf("body", keyOf(id, "SW")), doc.celOf("body", keyOf(attack().frames[1].id, "SW")));
  doc.change("move", (tx) => edit.moveFrame(tx, "attack_sword", 4, 0));
  assert.equal(attack().hit_frame, 0);
  doc.change("remove", (tx) => edit.removeFrame(tx, id));
  assert.equal(attack().frames.length, 4);
  doc.change("views", (tx) => edit.setViews(tx, "idle", "Eight"));
  const [w, e] = [doc.celOf("body", "idle0/W"), doc.celOf("body", "idle0/E")];
  assert.equal(e.x, 128 - w.x - w.w);
  doc.change("new", (tx) => edit.addAnimation(tx, { id: "wave", like: "idle" }));
  assert.equal(doc.celOf("body", keyOf(animationOf(doc.model, "wave").frames[0].id, "S")), doc.celOf("body", "idle0/S"));
  for (let i = 0; i < 5; i++) assert.ok(doc.undo());
  assert.deepEqual(attack().frames.map((f) => f.id), ["attack_sword0", "attack_sword1", "attack_sword2", "attack_sword3"]);
  assert.equal(attack().hit_frame, 3);
});

test("a bigger canvas moves pictures and anchors along", () => {
  const doc = made(["idle"], []);
  const old = doc.celOf("body", "idle0/S");
  const neck = frameOf(doc.model, "idle0").frame.anchors.S.neck;
  doc.change("canvas", (tx) => edit.resizeCanvas(tx, 160, 150, [80, 130]));
  assert.deepEqual([doc.celOf("body", "idle0/S").x, doc.celOf("body", "idle0/S").y], [old.x + 16, old.y + 14]);
  assert.equal(frameOf(doc.model, "idle0").frame.anchors.S.neck.y, neck.y + 14);
  assert.equal(doc.celOf("body", "idle0/S"), doc.drawnOf("body", "idle0/S"), "still counts as the rig's");
});

// ---- Export -----------------------------------------------------------------------------------------------

test("an exported sheet shows each frame exactly as the editor does", async () => {
  const doc = made(["idle", "attack_sword", "dead"]);
  const { model } = doc;
  const sheet = compileSheet(model, doc.celOf, "knight", { name: "test" });
  assert.deepEqual(sheet.missing, []);
  // Through its own texts, as the game would read it.
  const texts = sheet.write();
  const again = { sprite: openSprite(texts["test.sprite.ron"]).model, frames: openFrames(texts["test.frames.ron"]).model };
  const body = Object.assign(new Sheet(again.sprite, again.frames), { image: sheet.image });
  const stack = wornBy(model, "knight");
  for (const { key, animation, index, view } of pictures(model)) {
    const mine = flat(model, doc.celOf, stack, key, { weapon: false });
    assert.ok(same(played({ body, animation, frame: index, view }, model.canvas), mine), key);
  }
  assert.ok(new Set(again.frames.frames.map((f) => f[4])).size > 3, "frames are trimmed");
});

test("headless, the game's head hangs on the neck and the weapon in the hand", async () => {
  const doc = made(["idle", "attack_sword"], ["tunic"]);
  const { model } = doc;
  const [head, sword] = [await gameSheet("sprites/female_heads.sprite.ron"), await gameSheet("sprites/thief_knight_swords.sprite.ron")];
  const sheet = compileSheet(model, doc.celOf, "knight", { name: "test", headless: true, pictureOf: (s, row, frame) => sword.frameAt(row, frame) });
  assert.ok(sheet.heads && sheet.weapons);
  const body = Object.assign(new Sheet(sheet.sprite, sheet.frames, sheet), { image: sheet.image });
  const u = body.pixelsPerUnit;
  for (const { key, animation, index, view } of pictures(model)) {
    const { ground } = model.canvas;
    const [frameId] = key.split("/");
    const anchors = frameOf(model, frameId).frame.anchors[view];
    const parts = compose({ body, head, hair: 3, weapon: animation === "attack_sword" ? sword : null, weaponRow: 0, animation, frame: index, view });
    const h = parts.find((p) => p.part === "head");
    // The head sheet's pivot (its middle, 24 px from the top) sits on the neck.
    assert.equal(ground[0] + (h.left + 0) * u + head.frameAt(3, h.frame.column ?? 0).pivot[0] >= 0, true);
    const pivot = h.frame.pivot;
    assert.deepEqual([Math.round(ground[0] + h.left * u + pivot[0]), Math.round(ground[1] + h.top * u + pivot[1])], [anchors.neck.x, anchors.neck.y], key);
    if (animation !== "attack_sword") continue;
    const w = parts.find((p) => p.part === "weapon");
    assert.ok(w, `${key} has its sword`);
    const picture = nearestPicture("sprites/thief_knight_swords.sprite.ron", anchors.handR.angle);
    const grip = GRIPS["sprites/thief_knight_swords.sprite.ron"].find((g) => g[0] === picture.frame);
    const gx = w.mirrored ? w.frame.w - grip[2] : grip[2];
    assert.ok(Math.abs(ground[0] + w.left * u + gx - anchors.handR.x) <= 1, `${key}: the grip is in the hand`);
    assert.ok(Math.abs(ground[1] + w.top * u + grip[3] - anchors.handR.y) <= 1, `${key}: the grip is in the hand`);
  }
});

test("a sheet of the game becomes a character, and comes back out the same", async () => {
  for (const ref of ["sprites/gm_female_body.sprite.ron", "sprites/thief_male_body.sprite.ron"].filter((r) => fs.existsSync(path.join(ROOT, "assets", r)))) {
    const original = await gameSheet(ref);
    const { model, cels } = fromSheet(original.models, original.image, { name: "Copy" });
    const doc = new CharacterDoc(model, { cels });
    const sheet = compileSheet(model, doc.celOf, null, { name: "copy", headless: Boolean(original.models.heads) });
    const body = Object.assign(new Sheet(sheet.sprite, sheet.frames, sheet), { image: sheet.image });
    const head = await gameSheet("sprites/female_heads.sprite.ron");
    for (const a of original.models.sprite.animations) {
      for (let frame = 0; frame < original.frameCount(a.id); frame++) {
        for (const view of VIEW_LISTS[a.views]) {
          // The game's own frames may stand between two pixels; a character's stand on whole ones.
          const [x, y] = [original, body].map((b) => played({ body: b, animation: a.id, frame, view }, model.canvas, { between: true }));
          assert.ok(same(x, y), `${ref} ${a.id} ${frame} ${view}`);
          if (!original.models.heads) continue;
          const [p, q] = [original, body].map((b) => compose({ body: b, head, hair: 2, animation: a.id, frame, view }).find((l) => l.part === "head"));
          assert.ok(p.frame === q.frame && p.mirrored === q.mirrored && Math.abs(p.left - q.left) * 32 < 1 && Math.abs(p.top - q.top) * 32 < 1, `${ref} ${a.id} ${frame} ${view}: the head`);
        }
      }
    }
  }
});

test("a picture cut into a grid becomes frames", () => {
  const [w, h] = [16, 20];
  const image = { width: w * 4, height: h * 7, data: new Uint8ClampedArray(w * 4 * h * 7 * 4) };
  const px = new Uint32Array(image.data.buffer);
  for (let row = 0; row < 7; row++) for (let c = 0; c < (row < 5 ? 4 : 2); c++) px[(row * h + 5) * image.width + c * w + 3] = toPixel([row * 10, c * 10, 1]);
  const rows = guessRows(7);
  assert.deepEqual(rows.map((r) => r.animation), ["idle"]);
  const { model, cels } = fromGrid(image, { cell: [w, h], rows: [{ animation: "idle", views: "Five" }, { animation: "attack", views: "Two" }] });
  assert.deepEqual(model.animations.map((a) => [a.id, a.frames.length, a.looping]), [["idle", 4, true], ["attack", 2, false]]);
  assert.equal(cels.get("body").get("idle2/W").px[0], toPixel([20, 20, 1]));
  assert.equal(cels.get("body").get("attack1/NW").px[0], toPixel([60, 10, 1]));
});

test("a blank character has the frames the game asks for, and colours to begin with", () => {
  const { model } = blank({ animations: ["idle", "walk", "attack_bow"], headless: true });
  assert.deepEqual(model.animations.map((a) => [a.id, a.views, a.fps, a.looping, a.hit_frame, a.frames.length]), [["idle", "Five", 4, true, null, 1], ["walk", "Five", 12, true, null, 8], ["attack_bow", "Two", 10, false, 4, 7]]);
  assert.deepEqual(blank({ animations: ["attack"], views: "Eight" }).model.animations[0].views, "Eight");
  for (const { name, colours } of model.ramps) assert.ok(colours.length === 6 && colours.every((c) => /^#[0-9a-f]{6}$/.test(c)), name);
  assert.equal(readProject(writeProject(model)).headless, true, "the game's head is remembered");
  assert.ok(!("headless" in JSON.parse(writeProject(blank().model))), "and only written where it matters");
});

test("a picture brought into a character goes on its frames, and the canvas grows for it", () => {
  const { model, cels } = blank({ width: 32, height: 32, ground: [16, 30], animations: ["idle"] });
  const doc = new CharacterDoc(model, { cels });
  doc.change("draw", (tx) => tx.set("body", "idle0/S", cropCel(new Uint32Array(32 * 32).fill(RED), 32, 32)));
  // Two frames of standing and three of a walk from the left, in cells of 24 x 40.
  const [w, h] = [24, 40];
  const image = { width: w * 3, height: h * 6, data: new Uint8ClampedArray(w * 3 * h * 6 * 4) };
  const px = new Uint32Array(image.data.buffer);
  const dot = (row, c) => px.fill(toPixel([row * 10 + 1, c * 10 + 1, 9]), (row * h + 1) * image.width + c * w + 4, (row * h + 1) * image.width + c * w + 7);
  for (let row = 0; row < 5; row++) for (let c = 0; c < 2; c++) dot(row, c);
  for (let c = 0; c < 3; c++) dot(5, c);
  const before = writeProject(doc.model);
  const { layer, pictures: count, grown } = doc.change("bring in", (tx) => bringIn(tx, image, { cell: [w, h], ground: [12, 38], rows: [{ animation: "idle", views: "Five" }, { animation: "walk", views: "W" }], name: "Mine" }));
  assert.deepEqual([count, grown, layer.name], [13, true, "Mine"]);
  assert.deepEqual(doc.model.animations.map((a) => [a.id, a.views, a.frames.length]), [["idle", "Five", 2], ["walk", "Five", 3]]);
  // 37 above the ground point and 8 to the left of it, wherever that is now.
  const [gx, gy] = doc.model.canvas.ground;
  assert.ok(gy >= 37 && doc.model.canvas.height - gy === 2);
  for (const [key, colour] of [["idle0/S", [1, 1, 9]], ["idle1/N", [41, 11, 9]], [`${doc.model.animations[1].frames[2].id}/W`, [51, 21, 9]]]) {
    const cel = doc.celOf(layer.id, key.replace("idle1", doc.model.animations[0].frames[1].id));
    assert.deepEqual([cel.x, cel.y, cel.w, cel.h, cel.px[0]], [gx - 8, gy - 37, 3, 1, toPixel(colour)], key);
  }
  assert.deepEqual([doc.celOf("body", "idle0/S").x, doc.celOf("body", "idle0/S").y], [gx - 16, gy - 30], "what was there stays where it stood");
  doc.undo();
  assert.equal(writeProject(doc.model), before);
  assert.throws(() => doc.change("x", (tx) => bringIn(tx, { width: 8, height: 8, data: new Uint8ClampedArray(256) }, { cell: [w, h], ground: [0, 0], rows: [] })), /doesn't fit/);
});

test("an export notices files that someone changed or that aren't its own", () => {
  assert.deepEqual(exportConflicts({ "a.png": "1", "b.ron": "2", "c.ron": null, "d.ron": "9" }, { "a.png": "1", "b.ron": "old" }), { edited: ["b.ron"], foreign: ["d.ron"] });
});

test("an empty character can be exported too", () => {
  const { model, cels } = blank();
  const doc = new CharacterDoc(model, { cels });
  const sheet = compileSheet(model, doc.celOf, null, {});
  assert.equal(sheet.missing.length, 5);
  assert.equal(sheet.frames.frames.length, 5);
});

before(() => assert.ok(WEAPON_ANIMATIONS.attack));

// ---- Files that are in use ----------------------------------------------------------------------------------

test("a character saved with the first version opens and saves without a change", async () => {
  // A copy of a real one, made on the first day. Whatever changes in the format, files like this must keep opening.
  const folder = path.join(ROOT, "tools/studio/tests/character/first-character");
  const text = fs.readFileSync(path.join(folder, "character.json"), "utf8").replaceAll("\r\n", "\n");
  const model = readProject(text);
  assert.equal(model.name, "Character");
  assert.deepEqual(JSON.parse(writeProject(model)), JSON.parse(text));
  const read = [];
  const readBytes = async (file) => {
    const full = path.join(folder, path.relative("art/characters/first", file));
    read.push(path.basename(file));
    return fs.existsSync(full) ? new Uint8Array(fs.readFileSync(full)) : null;
  };
  const { cels, drawn, notes } = await readLayers(model, "art/characters/first", readBytes, () => assert.fail("its pictures are the rig's: nothing has to be drawn again"));
  assert.deepEqual(notes, []);
  assert.deepEqual(model.layers.map((l) => l.id), ["body", "head", "shade", "shade_head", "hair_bob_back", "hair_bob"]);
  const layout = layoutOf(model);
  let pictures = 0;
  for (const layer of model.layers) {
    pictures += cels.get(layer.id).size;
    // Nothing counts as painted by hand.
    for (const [key, cel] of cels.get(layer.id)) assert.equal(drawn.get(layer.id).get(key), cel);
    assert.equal(printOf(layout, (key) => cels.get(layer.id).get(key)), layer.print, `${layer.id} is what was saved`);
    // The same picture is written again.
    const [was, is] = [await decodePng(await readBytes(layerPath("art/characters/first", layer.id))), await decodePng(await encodeLayer(layout, (key) => cels.get(layer.id).get(key)))];
    assert.deepEqual([is.width, is.height], [was.width, was.height]);
    assert.ok(Buffer.from(is.data.buffer, is.data.byteOffset, is.data.byteLength).equals(Buffer.from(was.data.buffer, was.data.byteOffset, was.data.byteLength)), layer.id);
  }
  assert.ok(pictures > 500, `${pictures} pictures`);
});
