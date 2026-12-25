/**
 * Makes the example map, Greenhollow, with the same operations the Map Builder's tools use:
 *
 *     node tools/studio/examples/greenhollow.mjs                writes art/maps/greenhollow.map.json, if it isn't there yet
 *     node tools/studio/examples/greenhollow.mjs --overwrite    starts it over: everything changed on it since is lost
 *     node tools/studio/bin/build-map.mjs greenhollow           then builds the level
 *
 * A Greenhollow that was changed is somebody's work, so without `--overwrite` it's left alone.
 *
 * The village lies in a hollow between two terraces. A stream comes down them in two falls, fills a pond and runs south
 * past the market square; a bridge leads over it to the meadow. North is -z.
 */

import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  addFall, addPiece, band, digPond, digStream, disc, growCover, layLine, loadKit, mapPath, newMap, paintCover, paintPath, paintRock, paintWhere, ramp, rect, scatter,
  setWalk, setWhere, smoothGround, snapped, sculpt, stringifyMap, union, without,
} from "../lib/map/index.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

/** @param {import("../lib/map/kit.js").Kit} kit */
export function greenhollow(kit) {
  const map = newMap({
    id: "greenhollow", name: "Greenhollow", size: [60, 48], min: [-28, -24], border: 8, seed: 11,
    music: "audio/bgm/meadow.wav", indoor_music: "audio/bgm/inn.wav", player_spawn: [-1, 16],
    notes: "Greenhollow: a village in a hollow between two terraces, and the Map Builder's example.\nThe warp by the south gate leads to the Test Field.",
  });
  /** Puts a piece on the grid. */
  const put = (piece, x, z, yaw = 0, more = {}) => addPiece(map, { piece, yaw, ...snapped(kit, { piece, x, z, yaw }), ...more }).piece;
  /** Puts it just there. */
  const drop = (piece, x, z, yaw = 0, more = {}) => addPiece(map, { piece, x, z, yaw, ...more }).piece;
  const everywhere = () => -1;

  // ---- two terraces, with edges in steps
  const steps = (list, x) => list.reduce((z, [from, at]) => (x >= from ? at : z), list[0][1]);
  const first = [[-99, -8], [-24, -9], [-17, -10], [5, -10], [9, -11], [13, -10], [21, -9], [24, -8], [27, -6]];
  const second = [[-99, -99], [8, -19], [9, -17], [21, -16], [25, -14], [29, -13]];
  setWhere(map, (x, z) => z - steps(first, x), 2);
  setWhere(map, (x, z) => z - steps(second, x), 4.5);
  // A lower shelf in the west, and one in the south-east corner, so that the hollow closes.
  setWhere(map, union(rect(-40, -8, -27, 12), rect(-40, 12, -29, 40)), 1.5);
  setWhere(map, union(rect(30, -6, 50, 10), rect(31, 10, 50, 40)), 1.5);

  // ---- water: from the upper terrace to the pond, and south
  const stream = [[17, -9], [17.2, -4], [15.6, 2], [16.6, 8], [16.4, 13], [15.4, 18], [15.2, 26], [14, 34]];
  digStream(map, [[18, -40], [17.4, -28], [17, -17]], { width: 3, level: 4.2, depth: 0.9, speed: 1.3, name: "Upper stream", where: (x, z) => z < -17 });
  digStream(map, [[17, -17], [16.6, -14], [17, -10]], { width: 4.4, level: 1.7, depth: 0.9, speed: 0.9, name: "Pool", where: (x, z) => z > -17 && z < -10 });
  digPond(map, union(disc(18.2, -5.6, 3.3, 1.1), band(stream, 3.2)), { level: -0.35, depth: 1.7, name: "Pond and stream", where: (x, z) => z > -10 });
  Object.assign(map.water.at(-1), { flow: { points: stream, width: 3.2, speed: 1.1 } });
  addFall(map, { x: 17, z: -17, width: 3 });
  addFall(map, { x: 17, z: -10, width: 4 });

  // ---- soft ground: the meadow rolls, and nothing is quite flat by the wood
  for (const [x, z, r, h] of [[26, 2, 5, 0.5], [23, 15, 4, 0.45], [28, 12, 4, 0.7], [-23, 17, 5, 0.6], [-15, 20, 4, 0.4], [22, -4, 3, 0.35]]) sculpt(map, { x, z, radius: r }, h);
  for (const [x, z, r, h] of [[-20, -19, 5, 0.4], [26, -20, 5, 0.6], [2, -21, 4, 0.35]]) sculpt(map, { x, z, radius: r }, h);

  // ---- grounds
  paintWhere(map, "grass_lush", union(band(stream, 7), disc(-22, 19, 7, 1.3)));
  paintWhere(map, "grass_dry", union(disc(25, 9, 4, 1.5), disc(27, 20, 3), disc(-9, -20, 3, 1.4)));
  paintPath(map, [[-1, 32], [-1, 24], [-0.6, 16], [-1.4, 10], [-1, 5]], 3.2, "cobble");
  paintPath(map, [[-18, 9.6], [-11, 9.2], [-6, 8], [-1, 8], [6, 7.4], [11, 8.4], [21, 8.4]], 2.6, "dirt");
  paintPath(map, [[21, 8.4], [24, 7.6], [27, 4.4], [27.6, -1]], 1.8, "dirt");
  paintPath(map, [[-18, 9.4], [-18, 7]], 3.4, "dirt");
  paintPath(map, [[-1, -9.5], [-1, -13]], 3, "cobble");
  paintPath(map, [[-1, -12.4], [-7, -12.6], [-14, -13.4], [-23, -13.4]], 2, "dirt");
  paintPath(map, [[-22.5, -19], [-22.6, -16], [-21.6, -13.4]], 2.6, "dirt");
  paintPath(map, [[-1, -12.4], [4, -13], [7, -14.6]], 1.8, "dirt");
  paintPath(map, [[-18, 10], [-19.4, 14], [-21, 17]], 1.6, "dirt");
  const square = union(rect(-8, -6.6, 5, 5.4), rect(2, -1, 11, 2));
  paintWhere(map, "cobble", (x, z) => square(x, z) < 0);
  paintWhere(map, "paving", (x, z) => Math.hypot(x + 1, z + 1) < 5.2);
  paintWhere(map, "soil", (x, z) => (Math.abs(x + 18) < 2.3 && Math.abs(z + 18) < 2) || (Math.abs(x + 6) < 2.3 && Math.abs(z - 14) < 2.2));
  paintWhere(map, "mud", (x, z) => Math.hypot(x - 18, z + 5.5) < 5.2 && z < -7.5 && Math.abs(x - 17) > 2.2);

  // ---- ways up
  put("stairs_2", -1, -8);
  // A steep path to the upper terrace.
  ramp(map, { from: [4, -21.5], to: [8, -21.5], width: 3 });
  paintPath(map, [[3.8, -13.4], [3.6, -17], [3.6, -20], [5, -21.5], [8, -21.5], [8.8, -19], [12, -18.4]], 1.8, "dirt");

  // ---- the square
  put("fountain", -1, -1);
  put("stall_fruit", -6, 4);
  put("stall_potions", 4, 4);
  for (const [x, z] of [[-7.5, -5.5], [4.5, -5.5], [-3.5, 6.5], [1.5, 6.5]]) put("lamp_post", x, z);
  drop("bench", -6.6, -1, 90);
  drop("bench", 4.3, -3.5, -90);
  put("barrel", -8.5, 3.5);
  put("crate", -8.5, 5.5);
  put("crates", 7, 4.5);
  drop("sack", 6.6, 3.2, 40);
  put("planter_long", -4.5, -6.5);
  put("planter_long", 2.5, -6.5);
  put("signpost", 1.5, 9.5);
  put("notice_board", -10.5, 7.5);

  // ---- houses
  put("inn", -18, 0);
  put("sign_inn", -14.5, 8.5);
  put("barrel", -21.5, 7.5);
  put("planter", -14, 7.5);
  put("shop_blue", 9.5, -5);
  put("sign_potion", 4.5, -1.5);
  drop("bush_rose", 13.1, -0.8);
  put("cottage_red", -13.5, 16.5);
  put("cottage_green", 9.5, 16.5);
  put("chapel", -1, -18);
  put("barn", -23, -24);
  put("windmill", 12, -22);
  put("cottage_thatched", -11.5, -17.5);

  // ---- gardens and fields
  put("cabbages", -18, -18);
  layLine(map, kit, "fence", [-20, -15.5], [-16, -15.5]);
  put("hay", -26, -17.5);
  drop("sack", -23.7, -16.5, 30);
  put("cart", -25.5, -14.5, 200);
  put("cabbages", -6, 14);
  layLine(map, kit, "fence", [-8, 11.5], [-4, 11.5]);
  layLine(map, kit, "fence", [-3.5, 12], [-3.5, 16]);
  layLine(map, kit, "low_wall", [4, 11.5], [12, 11.5]);
  put("woodpile", 4.5, 14.5);
  put("well", 10.5, 5);

  // ---- the south gate
  put("village_gate", -1, 20.5);
  layLine(map, kit, "low_wall", [-28, 21.5], [-4, 21.5]);
  layLine(map, kit, "low_wall", [2, 21.5], [12, 21.5]);
  put("lamp_post", -4.5, 19.5);
  put("lamp_post", 2.5, 19.5);

  // ---- over the stream
  put("bridge_wide_6", 16, 8.5, 90);
  put("lamp_post", 12.5, 6.5);
  put("lamp_post", 20.5, 11.5);
  for (const [x, z, yaw] of [[14.9, -3.4, 0], [22, -4.4, 90], [13.4, 1.4, 60], [18.4, 3.6, 0], [18.8, 13, 30], [13.6, 17.6, 0], [17.4, 18, 80]]) drop("reeds", x, z, yaw);
  drop("rocks_a", 14.4, -9.4, 40);
  drop("rock", 20.6, -8.6, 0);
  drop("rock_small", 19.4, 0.6, 70);
  drop("rock_flat", 20.4, -0.4, 20);
  for (const [x, z] of [[8.5, -9.5], [25.5, -7.5], [-25.5, -8.5], [-12, -9.5]]) put("ivy", x, z);

  // ---- a camp in the wood
  put("campfire", -21, 18);
  put("log", -21, 16);
  put("log", -23.5, 18.5, 90);
  put("tent_blue", -24, 14.5);

  // ---- trees: woods round the hollow, a few in it
  /** Whether a piece's cells are within reach of a point. (Nothing here is turned far enough to matter.) */
  const near = (x, z, reach) => map.pieces.some((p) => {
    const [w, d] = kit.piece(p.piece).cells;
    const [wide, deep] = p.yaw % 180 === 90 ? [d, w] : [w, d];
    return Math.hypot(Math.max(Math.abs(x - p.x) - wide / 2, 0), Math.max(Math.abs(z - p.z) - deep / 2, 0)) < reach;
  });
  const green = ["tree_green_m", "tree_green_l", "tree_green_s", "tree_olive_m", "tree_olive_s"];
  const pines = ["pine_m", "pine_l", "pine_s"];
  const onGrass = { on: ["grass", "grass_lush", "grass_dry"], scale: [0.9, 1.1] };
  const roads = (x, z) => Math.abs(x + 1) > 3.4;
  for (const [x, z, piece] of [[-8, -8, "tree_rose_s"], [23.2, -6.8, "tree_gold_s"], [-26, 9.5, "tree_green_m"], [-19.6, 13.4, "tree_olive_s"], [25, -1.6, "tree_gold_m"], [21.6, 17.4, "tree_green_l"], [6.4, -17, "tree_rose_s"], [-6.8, -19, "tree_rose_m"], [28.6, 7.4, "tree_olive_m"]]) drop(piece, x, z, (x * 37) % 360);
  scatter(map, { ...onGrass, pieces: [...green, ...pines], shape: rect(-36, 11, -13, 21), gap: 3.7, density: 0.7, seed: 21, where: (x, z) => Math.hypot(x + 20.5, z - 17.5) > 5.4 && !near(x, z, 2.4) });
  scatter(map, { ...onGrass, pieces: [...pines, "pine_l", "tree_green_l"], shape: rect(-36, -32, 40, -22.5), gap: 3.4, seed: 22, where: (x, z) => !near(x, z, 2.2) && Math.abs(x - 17.5) > 3.4 });
  scatter(map, { ...onGrass, pieces: pines, shape: without(rect(20, -22, 40, -9), disc(24, -18, 2)), gap: 3.8, density: 0.6, seed: 23, where: (x, z) => !near(x, z, 2.2) && x > 22 + (z + 22) * 0.1 });
  scatter(map, { ...onGrass, pieces: green, shape: rect(-36, -21, -26, 11), gap: 3.6, seed: 24, where: (x, z) => !near(x, z, 2.4) && !(z > -12 && z < -8) });
  scatter(map, { ...onGrass, pieces: [...green, ...pines], shape: rect(30.6, -5, 40, 32), gap: 3.7, seed: 25 });
  scatter(map, { ...onGrass, pieces: green, shape: rect(-36, 25, 40, 32), gap: 4.6, density: 0.6, seed: 26, where: roads });
  scatter(map, { ...onGrass, pieces: ["bush_green", "bush_olive", "bush_small", "bush_small", "bush_rose"], shape: everywhere, gap: 6, density: 0.35, seed: 27, keepOff: 3.4, where: (x, z) => !near(x, z, 1.8) });
  scatter(map, { ...onGrass, pieces: ["rock_small", "rock_small", "rock", "rocks_b"], shape: everywhere, gap: 8, density: 0.25, seed: 28, keepOff: 3.4, where: (x, z) => !near(x, z, 1.8) });

  // ---- grass and flowers
  growCover(map, { short: 0.5, tall: 0.18, flowers: 0.16 });
  growCover(map, { short: 0.8, tall: 0.45, flowers: 0.35 }, { shape: rect(19, -8, 36, 30) });
  growCover(map, { short: 0.7, tall: 0.3, flowers: 0.3 }, { shape: rect(-36, 11, -14, 30) });
  for (const [x, z] of [[-13.4, 14], [12, 13.5], [3.4, 13]]) paintCover(map, { x, z, radius: 1.6 }, "flowers", 6);

  // ---- the living
  map.spawners.push(
    { mob: "drops", count: 8, center: [25, 11], radius: 6, respawn_secs: 6 },
    { mob: "drops", count: 4, center: [24, -2], radius: 4, respawn_secs: 6 },
    { note: "One that wandered up to the fields.", mob: "drops", count: 3, center: [-12, -13], radius: 5, respawn_secs: 9 },
  );
  map.warps.push({ note: "South gate: to the Test Field.", cell: [-1, 22], to: "levels/test_field/test_field.level.ron", spawn: [0, 25] });
  const heads = "sprites/female_heads.sprite.ron";
  map.npcs.push(
    { name: "Marla", sprite: "sprites/gm_female_body.sprite.ron", head: heads, hair: 5, cell: [0, 5], facing: "SW", dialogue: "guide", role: "Talk" },
    { name: "Sister Ines", sprite: "sprites/priest_female_body.sprite.ron", head: heads, hair: 8, cell: [8, 0], facing: "SW", dialogue: "healer", role: "Heal" },
    { name: "Innkeeper", sprite: "sprites/gm_female_body.sprite.ron", head: heads, hair: 2, cell: [-15, -2], facing: "S", dialogue: "innkeeper", role: "Inn" },
  );
  return map;
}

/**
 * Writes the example's map into a project, unless that would lose work.
 * @param {string} root @param {string} text the map as the example makes it @param {{overwrite?: boolean}} [options]
 * @returns {Promise<"written" | "same" | "changed">} `changed`: the map there is another one, and it was left alone
 */
export async function writeExample(root, text, { overwrite = false } = {}) {
  const file = path.join(root, mapPath("greenhollow"));
  await fs.mkdir(path.dirname(file), { recursive: true });
  try {
    await fs.writeFile(file, text, { flag: "wx" });
    return "written";
  } catch (e) {
    if (e.code !== "EEXIST") throw e;
  }
  // Git may have changed the line ends; that isn't anybody's work.
  if ((await fs.readFile(file, "utf8")).replaceAll("\r\n", "\n") === text) return "same";
  if (!overwrite) return "changed";
  await fs.writeFile(file, text);
  return "written";
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const kit = await loadKit(async (file) => new Uint8Array(await fs.readFile(path.join(ROOT, file))));
  const map = greenhollow(kit);
  const outcome = await writeExample(ROOT, stringifyMap(map), { overwrite: process.argv.includes("--overwrite") });
  if (outcome === "written") console.log(`Wrote ${mapPath(map.id)}: ${map.pieces.length} pieces.`);
  if (outcome === "same") console.log(`${mapPath(map.id)} is just as the example makes it. Nothing to do.`);
  if (outcome === "changed") {
    console.error(`${mapPath(map.id)} was changed since the example made it, so it stays as it is.\nTo throw those changes away and start it over, run this again with --overwrite.`);
    process.exitCode = 1;
  }
}
