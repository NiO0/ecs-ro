/**
 * Variants: copies of the kit's pieces to change in Blender, made from Properties, the right click menu and the cards, and used on the map like
 * what they were made from. How Blender makes them is tested in `tests/blender.test.mjs`. No window is ever opened.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import test from "node:test";
import { Blender } from "../../server/blender.mjs";
import { ROOT } from "../helpers.mjs";
import { ask, at, lookAt, makeMap, openMap, shown, startWithoutPieces, textOf, wait } from "./kit.mjs";

const real = await new Blender(ROOT).search();
const skip = real?.version && !real.problem ? false : "there's no Blender here";
/** Six seconds alone, the inn twelve; longer while the computer has other work. */
const BLENDER = 60_000;
const soon = (page, check, ...args) => page.until(() => page.eval(check, ...args), String(check).slice(0, 200), BLENDER);
const shotOf = (page) => (name) => (process.env.SHOTS ? page.screenshot(path.join(process.env.SHOTS, `${name}.png`)) : null);
const nameField = (page) => page.eval(() => document.querySelector(".make-variant .input")?.value);

test("an older Studio that would make an empty piece instead", { timeout: 120000 }, async () => {
  await using app = await startWithoutPieces({ size: [1280, 720], blender: { places: [] } });
  // It knows Blender, but its answer has no word about the kit's parts.
  const asked = [];
  const old = http.createServer((req, res) => {
    const target = new URL(app.url);
    if (req.url.startsWith("/api/blender") && req.method !== "GET") asked.push(req.url);
    if (req.url === "/api/blender") return res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ blender: { found: true, version: "4.5.0", message: "" }, busy: null, files: [], pieces: [] }));
    const onward = http.request({ host: "127.0.0.1", port: target.port, path: req.url, method: req.method, headers: { ...req.headers, host: target.host, ...(req.headers.origin ? { origin: target.origin } : {}) } }, (answer) => {
      res.writeHead(answer.statusCode, answer.headers);
      answer.pipe(res);
    });
    onward.on("error", () => res.destroy());
    res.on("close", () => onward.destroy());
    req.pipe(onward);
  });
  await new Promise((done) => old.listen(0, "127.0.0.1", done));
  try {
    const page = await shown(await app.open(`http://127.0.0.1:${old.address().port}/map/?file=art/maps/greenhollow.map.json`));
    await page.key("6");
    await page.eval(() => studioMap.tell("palette", "Buildings"));
    await page.hover('.card[data-piece="house_red"]');
    await page.click('.card[data-piece="house_red"] .to-blender');
    assert.match(await page.text("dialog"), /Close Studio and start studio\.cmd again to use this\./);
    await shotOf(page)("variant-old");
    await page.key("Escape");
    await page.eval(() => studioMap.tell("palette", "My pieces"));
    assert.match(await page.eval(() => document.querySelector(".my-pieces.after").innerText), /The kit's parts in Blender.*Close Studio and start studio\.cmd again to use this\./s);
    assert.deepEqual(asked, [], "nothing was asked for that it would do wrong");
  } finally {
    old.closeAllConnections();
    old.close();
  }
});

test("names to begin with, and what a variant is told to be", { timeout: 120000 }, async (t) => {
  await using app = await startWithoutPieces({ size: [1280, 720], blender: { places: [] } });
  const page = await openMap(app, "art/maps/greenhollow.map.json");
  /** A kit with own pieces in it: `[id, name, more]`. */
  const inKit = (own, run, ...args) => page.eval(`(async () => {
    const { Kit } = await import("/lib/map/index.js");
    const kit = new Kit({ ...studioMap.kit.catalog, pieces: [...${JSON.stringify(own)}.map(([id, name, from, more]) => ({ ...studioMap.kit.piece(from), id, name, own: true, category: "My pieces", kind: studioMap.kit.piece(from).category, variantOf: from, family: undefined, ...more })), ...studioMap.kit.catalog.pieces] }, async () => new Uint8Array());
    return (${run})(kit, ...${JSON.stringify(args)});
  })()`);
  const names = (own, files, ids) => inKit(own, async (kit, files, ids) => {
    const { nameFor } = await import("/map/variants.js");
    return ids.map((id) => nameFor(kit, files.map((path) => ({ path })), kit.piece(id)));
  }, files, ids);

  await t.test("the next free number, with a length at the end", async () => {
    assert.deepEqual(await names([], [], ["house_red", "fence_2", "hedge_roses_4"]), ["House, red roof 2", "Fence 2, 2 long", "Hedge with red flowers 2, 4 long"]);
    // One that's in the palette, and one that's only a file yet.
    assert.deepEqual(await names([["my_house_red_roof_2", "House, Red Roof 2", "house_red"]], ["art/pieces/house,_red_roof_3.blend"], ["house_red", "my_house_red_roof_2"]), ["House, red roof 4", "House, Red Roof 4"]);
  });

  await t.test("the second length of a fence goes into the same line", async () => {
    const mossy = [["my_mossy_fence_2_long", "Mossy fence, 2 long", "fence_2", { family: "Mossy fence" }]];
    assert.deepEqual(await names(mossy, [], ["fence_4", "fence_2", "palisade_4"]), ["Mossy fence, 4 long", "Fence 2, 2 long", "Palisade 2, 4 long"]);
  });

  await t.test("corners, gates and towers go by what it was made from, over any number of steps", async () => {
    const own = [
      ["my_mossy_fence_2_long", "Mossy fence, 2 long", "fence_2", { family: "Mossy fence" }], ["my_mossy_fence_2_2_long", "Mossy fence 2, 2 long", "fence_2", { family: "Mossy fence 2", variantOf: "my_mossy_fence_2_long" }],
      ["my_wall_8", "Old wall, 8 long", "castle_wall_8", { family: "Old wall" }], ["my_way_through", "Way through", "fence_gate"], ["my_keep", "Keep", "tower_tall"],
      ["my_lost", "Lost one", "fence_2", { variantOf: "my_gone" }],
    ];
    const got = await inKit(own, async (kit) => {
      const { lineFamily, lengthsFor, isTower, takesTowers, originOf } = await import("/map/lines.js");
      const { gatesFor, isGate, layOf } = await import("/map/gates.js");
      const at = { x: 0, z: 0, yaw: 0, scale: 1 };
      const line = (id) => {
        const { name, like, corner, parts } = lineFamily(kit, id);
        return [name, like, corner?.id, parts.map((p) => p.id).join()];
      };
      return {
        fence: line("my_mossy_fence_2_long"), again: line("my_mossy_fence_2_2_long"), wall: line("my_wall_8"), kit: line("fence_4"),
        gates: gatesFor(kit, "my_mossy_fence_2_long").map((p) => p.id), isGate: [isGate(kit, "my_way_through"), isGate(kit, "my_keep")], towers: [isTower(kit, "my_keep"), takesTowers(kit, "my_wall_8"), takesTowers(kit, "my_mossy_fence_2_long")],
        lay: [layOf(kit, { ...at, piece: "my_mossy_fence_2_long" })?.axis, layOf(kit, { ...at, piece: "my_way_through" })], lengths: lengthsFor(kit, "my_wall_8").map((p) => p.id), lost: originOf(kit, "my_lost"),
      };
    });
    assert.deepEqual(got, {
      fence: ["Mossy fence", "fence", "fence_corner", "my_mossy_fence_2_long"], again: ["Mossy fence 2", "fence", "fence_corner", "my_mossy_fence_2_2_long"], wall: ["Old wall", "castle_wall", "castle_wall_corner", "my_wall_8"],
      kit: ["fence", "fence", "fence_corner", "fence_8,fence_4,fence_2"], gates: ["fence_gate", "my_way_through", "village_gate"], isGate: [true, false], towers: [true, true, false], lay: ["x", null],
      // What a cut leaves of a wall that's only 8 long is filled with the original's.
      lengths: ["my_wall_8", "castle_wall_8", "castle_wall_4", "castle_wall_2"], lost: "my_lost",
    });
  });
});

test("variants with a real Blender", { skip, timeout: 900000 }, async (t) => {
  const windows = [];
  await using app = await startWithoutPieces({ size: [1600, 900], blender: { window: async (exe, args) => void windows.push(args) } });
  const page = await makeMap(app, { name: "Variants", template: "empty" });
  const shot = shotOf(page);
  const quiet = () => soon(page, () => !document.querySelector(".blender-pill").checkVisibility());
  const pieces = () => ask(page, (map) => map.pieces.map((p) => p.piece).sort());

  await t.test("Properties of a house on the map: the variant takes its place, in one step", async () => {
    await page.eval(async () => {
      const { addPiece } = await import("/lib/map/index.js");
      await studioMap.kit.need(["house_red"]);
      studioMap.doc.change("put houses", (map) => {
        addPiece(map, { piece: "house_red", x: -8, z: -3, yaw: 90 });
        return addPiece(map, { piece: "house_red", x: 4, z: -3, yaw: 0 }).dirty ?? null;
      });
      await studioMap.view.ready();
    });
    await lookAt(page, 0, 0, 26);
    await page.click(await at(page, -8, -3, 1));
    await page.waitFor(() => /Change it in Blender/i.test(document.querySelector(".own-piece")?.innerText));
    await shot("variant-properties");
    await page.click(".own-piece .button");
    assert.equal(await nameField(page), "House, red roof 2");
    await shot("variant-ask");
    await page.fill(".make-variant .input", "Red house 2");
    await page.click(".make-variant footer .primary");
    assert.equal(await page.text(".blender-pill"), "Blender is copying House, red roof...");
    await soon(page, () => studioMap.map.pieces.some((p) => p.piece === "my_red_house_2"));
    assert.deepEqual(windows.map((args) => path.basename(args[1])), ["red_house_2.blend"]);
    assert.deepEqual(await ask(page, (map) => map.pieces.map((p) => [p.piece, p.x, p.yaw])), [["my_red_house_2", -8, 90], ["house_red", 4, 0]]);
    await quiet();
    await page.eval(() => studioMap.view.ready());
    await page.waitFor(() => /Red house 2/.test(document.querySelector(".outliner-panel").innerText));
    assert.match(await page.text(".own-piece"), /Made in Blender/i);
    await shot("variant-placed");
    const after = await textOf(page);
    await page.key("Ctrl+Z");
    assert.deepEqual(await pieces(), ["house_red", "house_red"]);
    await page.key("Ctrl+Y");
    assert.equal(await textOf(page), after);
  });

  await t.test("it stands beside its original in the palette, and among My pieces", async () => {
    await page.key("Escape");
    await page.key("6");
    await page.eval(() => studioMap.tell("palette", "Buildings"));
    const shownIds = () => page.eval(() => [...document.querySelectorAll(".palette .card")].map((c) => c.dataset.piece));
    const ids = await shownIds();
    assert.equal(ids[ids.indexOf("house_red") + 1], "my_red_house_2");
    await shot("variant-palette");
    await page.eval(() => studioMap.tell("palette", "My pieces"));
    assert.deepEqual(await shownIds(), ["my_red_house_2"]);
    await shot("variant-mypieces");
  });

  await t.test("a name that's taken is told, and what was typed can be changed", async () => {
    await page.click('.card[data-piece="my_red_house_2"]', { button: "right" });
    await page.click("text=Make a variant in Blender...");
    assert.equal(await nameField(page), "Red house 3");
    await page.fill(".make-variant .input", "Red house 2");
    await page.click(".make-variant footer .primary");
    await soon(page, () => /That name is taken/.test(document.querySelector("dialog")?.innerText));
    assert.match(await page.text("dialog"), /already a file art\/pieces\/red_house_2\.blend/);
    await shot("variant-taken");
    await page.click("text=Another name");
    await page.waitForSelector(".make-variant");
    assert.equal(await nameField(page), "Red house 2");
    await page.fill(".make-variant .input", "nul");
    await page.click(".make-variant footer .primary");
    await soon(page, () => /can't be a file's name/.test(document.querySelector("dialog")?.innerText));
    await page.key("Escape");
    await quiet();
  });

  await t.test("a fence: the shortest first, and a line of it has corners and opens with a gate for a path", async () => {
    await page.eval(() => studioMap.tell("palette", "Walls and fences"));
    await page.hover('.card[data-piece="fence_8"]');
    await page.click('.card[data-piece="fence_8"] .to-blender');
    assert.equal(await nameField(page), "Fence 2, 2 long");
    assert.ok(await page.eval(() => document.querySelector(".make-variant").innerText.includes("Make the shortest first")));
    await shot("variant-fence");
    // What was typed stays when another length is chosen.
    await page.fill(".make-variant .input", "Mossy fence, 2 long");
    await page.click(".make-variant .group .button:nth-child(2)");
    assert.equal(await nameField(page), "Mossy fence, 4 long");
    await page.click(".make-variant .group .button:nth-child(1)");
    assert.equal(await nameField(page), "Mossy fence, 2 long");
    await page.click(".make-variant footer .primary");
    await soon(page, () => Boolean(studioMap.kit.piece("my_mossy_fence_2_long")?.made) || studioMap.kit.catalog.pieces.some((p) => p.own && /Mossy/.test(p.name)));
    await quiet();
    const id = await page.eval(() => studioMap.kit.catalog.pieces.find((p) => p.own && /Mossy/.test(p.name)).id);
    await page.eval(() => studioMap.doc.change("clear", (map) => ((map.pieces = []), { x0: -12, z0: -12, x1: 12, z1: 12, pieces: true })));
    await page.click('.mode[data-mode="line"]');
    await page.fill(".palette-panel .search-box .input", "mossy");
    await page.click(`.card[data-piece="${id}"]`);
    await lookAt(page, 0, -2, 26);
    // Round a corner: a second run is drawn from the first one's end.
    await page.eval(async (id) => {
      const { lineFamily, lineOf } = await import("/map/lines.js");
      const { addPiece, mergeDirty } = await import("/lib/map/index.js");
      const pieces = lineOf(lineFamily(studioMap.kit, id), { start: [-8, -5], runs: [{ way: [1, 0], length: 16 }, { way: [0, 1], length: 6 }] });
      studioMap.doc.change("draw a fence", (map) => ({ dirty: mergeDirty(...pieces.map((p) => addPiece(map, p).dirty)) }));
      await studioMap.view.ready();
    }, id);
    assert.deepEqual([...new Set(await pieces())].sort(), ["fence_corner", id].sort());
    // A path drawn through it.
    await page.key("3");
    await page.click('[data-mode="road"]');
    await page.drag(await at(page, -2, 1), await at(page, -2, -8), { steps: 14 });
    await wait(400);
    await page.eval(() => studioMap.view.ready());
    await shot("variant-line");
    assert.ok((await pieces()).includes("fence_gate"), `there's a gate among ${await pieces()}`);
  });

  await t.test("the kit's parts: a button, and how to use them", async () => {
    await page.key("6");
    await page.click('.mode[data-mode="place"]');
    await page.eval(() => studioMap.tell("palette", "My pieces"));
    const words = () => page.eval(() => document.querySelector(".my-pieces.after").innerText);
    assert.match(await words(), /The kit's parts in Blender.*Doors, barrels, signs.*Get them ready/s);
    await shot("variant-parts");
    await page.click("text=Get them ready");
    await soon(page, () => /Getting them ready: \d+ of \d+ kinds/.test(document.querySelector(".my-pieces.after").innerText));
    await shot("variant-parts-making");
    // How they're used is said once they're there; the four minutes aren't waited for here.
    await page.eval(() => {
      studioMap.blender.now.parts = { state: "ready", done: 14, of: 14, problem: "" };
      studioMap.tell("blender");
    });
    assert.match(await words(), /turn any area into an Asset Browser.*"The kit"/s);
  });
  assert.ok(fs.existsSync(path.join(app.root, "art/pieces/red_house_2.blend")));
  // Refused names are answered with 400 and 409.
  page.expectNoErrors(/40[09]/);
});
