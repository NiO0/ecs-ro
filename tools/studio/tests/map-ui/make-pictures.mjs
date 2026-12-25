/**
 * Takes the pictures of the New map dialog and of the plants again, after the templates or the look of the kit have changed:
 *
 *     node tools/studio/tests/map-ui/make-pictures.mjs            all of them
 *     node tools/studio/tests/map-ui/make-pictures.mjs built      only those of raised paths, ramps and stone edges
 *     node tools/studio/tests/map-ui/make-pictures.mjs draw       only those of what can be drawn
 */

import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { startApp } from "../browser.mjs";

const OUT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../web/map/pictures");

await using app = await startApp();
const page = await app.open("/map/");
await page.waitForSelector(".map-card.new");
const only = process.argv[2] ?? "";
const pictures = await page.eval(async (only) => {
  const [{ TEMPLATES, fromTemplate }, { theKit }, { MapView }, { photograph }, { openLive, fetchFile }, { api }] = await Promise.all([
    import("/map/templates.js"), import("/map/document.js"), import("/map/view/view.js"), import("/map/pictures.js"), import("/lib/map/index.js"), import("/shared/api.js"),
  ]);
  const kit = await theKit();
  const host = document.createElement("div");
  host.style.cssText = "position:fixed;left:-3000px;top:0;width:960px;height:600px";
  document.body.append(host);
  const view = new MapView(host);
  const catalog = { ...(await api.catalog()), looks: [] };
  const out = {};
  const keep = async (canvas, quality) => {
    const bytes = new Uint8Array(await (await canvas.convertToBlob({ type: "image/webp", quality })).arrayBuffer());
    return btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join(""));
  };

  // What paths, ramps and edges can look like: each built on a small map of its own, and looked at from near by.
  const { addDrawn, addRaised, addRamp, addRoad, newMap, setWhere, mergeDirty } = await import("/lib/map/index.js");
  const near = async (name, build, { at = [0, 0], yaw = -32, pitch = 34, high = 7, size = [208, 128] } = {}) => {
    const map = newMap({ id: "picture", name: "Picture", size: [28, 28], border: 4, seed: 7, ground: "grass" });
    map.player_spawn = [-12, 12];
    build(map);
    const live = await openLive(map, { kit, readFile: fetchFile });
    view.open(live);
    view.refreshLevel({ ...catalog, sprites: [], looks: [] });
    const { rig, stage } = view;
    rig.setMode("build");
    Object.assign(rig.goal, { yaw, pitch });
    rig.moveTo(...at);
    rig.goal.height = high;
    rig.jump();
    await view.ready();
    rig.update(0);
    const image = await createImageBitmap(await stage.snapshot(size[0] * 3, size[1] * 3));
    const canvas = new OffscreenCanvas(...size);
    const ctx = canvas.getContext("2d");
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(image, 0, 0, ...size);
    out[name] = await keep(canvas, 0.85);
  };
  const SQUARE = [128, 112];
  // What can be drawn, each with a path where that belongs to it.
  const draw = { at: [0.2, 0.4], high: 6.5, yaw: -24, pitch: 40, size: [160, 112] };
  const line = (kind, more = {}) => (map) => addDrawn(map, { kind, points: [[-9, 1.4], [-3, 0.4], [3, 0], [9, 1.2]], ...more });
  const through = (build, ground = "dirt") => (map) => (build(map), addRoad(map, { points: [[1.4, 9], [0.6, 3], [-0.6, -3], [0.4, -9]], width: 2.2, ground }));
  await near("draw-road", (map) => addRoad(map, { points: [[-7, 5], [-2.4, 2.4], [0.6, 0], [-0.4, -3], [4, -8]], width: 2.4, ground: "dirt" }), { ...draw, high: 9 });
  await near("draw-fence", through(line("fence")), draw);
  await near("draw-hedge", line("hedge_roses"), draw);
  await near("draw-wall", through(line("low_wall")), draw);
  await near("draw-castle", through(line("castle_wall", { points: [[-14, 0.6], [-5, 0], [5, 0], [14, 0.6]] }), "cobble"), { ...draw, high: 14, at: [0.4, -2.6], pitch: 24 });
  await near("draw-path", (map) => addRaised(map, { points: [[0, 1], [0, -12]], width: 3, height: 1.5, end: { kind: "wall" } }), { ...draw, at: [-0.3, 0.8], high: 8, yaw: -50, pitch: 30 });
  if (only === "draw") return Object.fromEntries(Object.entries(out).filter(([name]) => name.startsWith("draw-")));
  const path = (more) => (map) => addRaised(map, { points: [[0, 3], [0, -9]], width: 3, height: 1.5, end: { kind: "wall" }, ...more });
  // Along the path from the hill it joins: only there is a kerb told from no rail at all.
  const deck = (map) => setWhere(map, (x, z) => (z > 0 ? -1 : 1), 1.5);
  for (const rail of ["none", "kerb", "parapet", "battlements"]) {
    const along = { points: [[0, 1], [0, -11]], width: 2, level: 1.5, rail, start: { kind: "join" }, end: { kind: "wall" } };
    await near(`rail-${rail}`, (map) => mergeDirty(deck(map), addRaised(map, along).dirty), { at: [0.1, -1], high: 3.9, yaw: -14, pitch: 22, size: SQUARE });
  }
  for (const edge of ["castle_stone", "rubble_stone"]) await near(`edge-${edge}`, path({ edge, height: 2, start: { kind: "wall" } }), { at: [-0.6, 1], high: 5, yaw: -62, pitch: 20 });
  const hill = (map) => setWhere(map, (x, z) => (z < 0 ? -1 : 1), 1.5);
  const along = { at: [-0.5, 0.5], high: 7, yaw: -52, pitch: 30, size: SQUARE };
  await near("end-stairs", path({ points: [[0, 0], [0, -12]] }), along);
  await near("end-ramp", path({ points: [[0, 0], [0, -12]], start: { kind: "ramp" } }), along);
  await near("end-wall", path({ points: [[0, 0], [0, -12]], start: { kind: "wall" } }), along);
  await near("end-join", (map) => mergeDirty(hill(map), addRaised(map, { points: [[0, -2], [0, 9]], level: 1.5, start: { kind: "join" }, end: { kind: "wall" } }).dirty), { ...along, at: [0, 1] });
  const cliff = (map) => setWhere(map, (x, z) => (z < -2 ? -1 : 1), 2);
  const up = { at: [0, 0.4], high: 9, yaw: -28, pitch: 34, size: [160, 128] };
  await near("ramp-earth", (map) => mergeDirty(cliff(map), addRamp(map, { kind: "earth", from: [0, 4], to: [0, -2], ground: "dirt" }).dirty), up);
  await near("ramp-rock", (map) => mergeDirty(cliff(map), addRamp(map, { kind: "rock", from: [0, 4], to: [0, -2], ground: "dirt" }).dirty), up);
  await near("ramp-stone", (map) => mergeDirty(cliff(map), addRamp(map, { kind: "stone", from: [0.5, 3.5], to: [0.5, -2.5], rail: "kerb" }).dirty), up);
  if (only === "built") return out;

  // The plants from their own drawings, four side by side in each file: [file, which, x, foot, width].
  const { loadImage } = await import("/shared/ui.js");
  const file = async (name) => loadImage(`/files/art/textures/sway_${name}.png`);
  const [short, tall, flowers] = await Promise.all(["grass_short", "grass_tall", "flowers"].map(file));
  const plants = {
    short: [[short, 0, 34, 74, 62], [short, 1, 92, 78, 62], [short, 2, 60, 98, 70], [short, 3, 26, 116, 62], [short, 0, 98, 118, 66]],
    tall: [[tall, 0, 40, 104, 84], [tall, 1, 90, 106, 84], [tall, 2, 64, 124, 92]],
    flowers: [[flowers, 0, 36, 74, 62], [flowers, 1, 92, 76, 62], [flowers, 2, 34, 120, 66], [flowers, 3, 94, 122, 66]],
    meadow: [[tall, 1, 86, 94, 84], [flowers, 0, 34, 86, 58], [short, 1, 60, 104, 58], [flowers, 3, 92, 122, 58], [short, 2, 34, 122, 62]],
  };
  for (const [kind, list] of Object.entries(plants)) {
    const canvas = new OffscreenCanvas(128, 128);
    const ctx = canvas.getContext("2d");
    ctx.imageSmoothingEnabled = false;
    for (const [image, which, x, foot, wide] of list) {
      const w = image.width / 4;
      const high = (wide * image.height) / w;
      ctx.drawImage(image, which * w, 0, w, image.height, x - wide / 2, foot - high, wide, high);
    }
    out[`plant-${kind}`] = await keep(canvas, 0.92);
  }
  for (const t of TEMPLATES) {
    const map = fromTemplate(t.id, { id: t.id, name: t.name, size: t.size }, kit);
    const live = await openLive(map, { kit, readFile: fetchFile });
    view.open(live);
    view.refreshLevel(catalog);
    const image = await createImageBitmap(await photograph(view, { room: t.id === "empty" ? 1.5 : 1.08 }));
    const canvas = new OffscreenCanvas(480, 300);
    const ctx = canvas.getContext("2d");
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(image, 0, 0, 480, 300);
    out[t.id] = await keep(canvas, 0.86);
  }
  return out;
}, only);
await fs.mkdir(OUT, { recursive: true });
for (const [id, data] of Object.entries(pictures)) await fs.writeFile(path.join(OUT, `${id}.webp`), Buffer.from(data, "base64"));
console.log(`Took ${Object.keys(pictures).length} pictures.`);
