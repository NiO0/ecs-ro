// What the editor shows after an edit must be what it would show if the map were opened anew.
import assert from "node:assert/strict";
import test from "node:test";
import * as m from "../lib/map/index.js";
import { randomEditor, readFile, smallMap, theKit } from "./map-kit.mjs";

/** Keeps what a screen would show, from the changes it is told. */
class Screen {
  constructor(live) {
    this.live = live;
    this.take(live.everything());
  }

  take(changes) {
    const { live } = this;
    if (changes.all) {
      this.floors = new Map();
      this.cliffs = new Map();
      this.covers = new Map();
      this.pictures = live.painter.tiles.map((t) => new Uint8Array(t.width * t.height * 4));
    }
    for (const kind of ["floors", "cliffs", "covers"]) for (const c of changes[kind]) this[kind].set(`${c.cx},${c.cz}`, c);
    for (const rect of changes.pictures) {
      const pixels = live.painter.rgba(rect);
      const { width } = live.painter.tiles[rect.tile];
      for (let j = 0; j < rect.h; j++) this.pictures[rect.tile].set(pixels.subarray(j * rect.w * 4, (j + 1) * rect.w * 4), ((rect.y + j) * width + rect.x) * 4);
    }
    if (changes.water) this.water = changes.water;
    if (changes.falls) this.falls = changes.falls;
    if (changes.far) this.far = changes.far;
    if (changes.walk) this.walk = { heights: live.grid.heights.slice(), why: live.grid.why.slice() };
    // Where pieces stand: only asked again when told to.
    if (changes.rest || changes.walk) this.rest = new Map(live.map.pieces.map((p) => [p.id, live.rest(p)]));
  }

  /** The kinds of things on which two screens differ. */
  differences(other) {
    const same = (a, b) => {
      try {
        assert.deepEqual(a, b);
        return true;
      } catch {
        return false;
      }
    };
    return ["floors", "cliffs", "covers", "water", "falls", "far", "rest"].filter((k) => !same(this[k], other[k]))
      .concat(this.pictures.every((p, i) => Buffer.compare(p, other.pictures[i]) === 0) ? [] : ["pictures"])
      .concat(Buffer.compare(this.walk.why, other.walk.why) === 0 ? [] : ["walk"])
      .concat(this.walk.heights.every((h, i) => Math.abs(h - other.walk.heights[i]) < 1e-5) ? [] : ["heights"]);
  }
}

test("small strokes of paint are shown whole, over stones and where stones were", async () => {
  const kit = await theKit();
  for (let seed = 1; seed <= 6; seed++) {
    const map = m.newMap({ id: "dab", size: [16, 16], border: 2, seed });
    const live = new m.LiveMap(map, kit);
    live.everything();
    for (const ground of ["cobbles", "grass", "paving", "dirt", "planks", "grass"]) {
      live.apply(m.paintGround(map, { x: 0.5, z: 0.5, radius: 1 + (seed % 3) * 0.7 }, ground));
      const fresh = new m.GroundPainter(map, kit);
      fresh.paint();
      assert.equal(Buffer.compare(fresh.tiles[0].data, live.painter.tiles[0].data), 0, `${ground}, seed ${seed}`);
    }
  }
});

for (const edge of ["drop", "land"]) {
  test(`changes shown bit by bit look like the map opened anew (edge: ${edge})`, async () => {
    const kit = await theKit();
    const map = smallMap(kit);
    m.setSettings(map, { edge });
    await kit.need(["bridge_wide_6", "stairs_2", ...m.piecesOf(map)]);
    const screen = new Screen(await m.openLive(map, { kit, readFile }));
    const edit = randomEditor(map, kit, edge === "drop" ? 1 : 2);
    const wrong = {};
    let last = new Set();
    for (let i = 0; i < 90; i++) {
      const { name, dirty } = edit();
      screen.take(screen.live.apply(dirty));
      if (i > 20 && i % 5) continue; // every kind of edit by itself, then several at a time
      const now = screen.differences(new Screen(await m.openLive(map, { kit, readFile })));
      // Blame the edit after which something new went wrong.
      for (const what of now) if (!last.has(what)) (wrong[what] ??= []).push(`${name} (${i})`);
      last = new Set(now);
    }
    assert.deepEqual(wrong, {});
  });
}

test("undo and redo show the map as it was", async () => {
  const kit = await theKit();
  const map = smallMap(kit);
  await kit.need(["bridge_wide_6", "stairs_2", ...m.piecesOf(map)]);
  const live = await m.openLive(map, { kit, readFile });
  const screen = new Screen(live);
  const edit = randomEditor(map, kit, 3);
  const steps = [];
  const texts = [m.stringifyMap(map)];
  for (let i = 0; i < 24; i++) {
    const record = m.beginEdit(map);
    for (let k = 0; k < 3; k++) screen.take(live.apply(edit().dirty));
    const step = record.finish();
    if (!step) continue;
    steps.push(step);
    texts.push(m.stringifyMap(map));
  }
  assert.ok(steps.length > 15);
  const fresh = async (when) => assert.deepEqual(screen.differences(new Screen(await m.openLive(map, { kit, readFile }))), [], when);
  for (let i = steps.length - 1; i >= 0; i--) {
    screen.take(live.apply(steps[i].undo()));
    assert.equal(m.stringifyMap(map), texts[i], `undo ${i}`);
    if (i % 4 === 0) await fresh(`undo ${i}`);
  }
  for (let i = 0; i < steps.length; i++) {
    screen.take(live.apply(steps[i].redo()));
    assert.equal(m.stringifyMap(map), texts[i + 1], `redo ${i}`);
    if (i % 4 === 0) await fresh(`redo ${i}`);
  }
});

test("a new size, and taking it back, are shown whole", async () => {
  const kit = await theKit();
  const map = smallMap(kit);
  const live = await m.openLive(map, { kit, readFile });
  const screen = new Screen(live);
  const before = m.stringifyMap(map);
  const record = m.beginEdit(map);
  const dirty = m.resizeMap(map, { min: [-24, -20], size: [52, 44], border: 7 });
  const step = record.finish();
  screen.take(live.apply(dirty));
  assert.deepEqual(screen.differences(new Screen(await m.openLive(map, { kit, readFile }))), []);
  screen.take(live.apply(step.undo()));
  assert.equal(m.stringifyMap(map), before);
  assert.deepEqual(screen.differences(new Screen(await m.openLive(map, { kit, readFile }))), []);
});
