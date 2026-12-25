/**
 * How a new map can begin: ground, water and scenery that look like somewhere from the first moment. People and monsters are
 * for whoever makes the map. Each is made for any size, with the tools' own operations, and always the same for a `seed`.
 */

import {
  addFall, addPiece, addRaised, addRamp, badlyPlaced, band, digPond, digStream, disc, growCover, layLine, newMap, paintCover, paintPath, paintWhere, raisedShape, rect, removePieces, scatter, sculpt, setWhere,
  snapped, union, without,
} from "/lib/map/index.js";

const GREEN = ["tree_green_m", "tree_green_l", "tree_green_s", "tree_olive_m", "tree_olive_s"];
const PINES = ["pine_m", "pine_l", "pine_s"];
const BUSHES = ["bush_green", "bush_olive", "bush_small", "bush_small", "bush_rose"];
const STONES = ["rock_small", "rock_small", "rock", "rocks_b"];

/** What the templates below work with: placing things, and woods that keep off what's there. */
function hands(map, kit) {
  const [w, d] = map.grid.size.map((n) => n / 2);
  const grass = { on: ["grass", "grass_lush", "grass_dry"], scale: [0.88, 1.12] };
  const near = (x, z, reach) => map.pieces.some((p) => {
    const cells = kit.piece(p.piece).cells;
    const [wide, deep] = p.yaw % 180 === 90 ? [cells[1], cells[0]] : cells;
    return Math.hypot(Math.max(Math.abs(x - p.x) - wide / 2, 0), Math.max(Math.abs(z - p.z) - deep / 2, 0)) < reach;
  });
  let seed = map.seed * 100;
  const plant = (pieces, shape, { gap = 3.7, density = 1, reach = 2.2, where = () => true, ...more } = {}) =>
    scatter(map, { ...grass, pieces, shape, gap, density, seed: ++seed, where: (x, z) => !near(x, z, reach) && where(x, z), ...more });
  return {
    w, d, near, plant,
    /** On the cells. */
    put: (piece, x, z, yaw = 0) => addPiece(map, { piece, yaw, ...snapped(kit, { piece, x, z, yaw }) }).piece,
    /** Just there. */
    drop: (piece, x, z, yaw = 0, scale = 1) => addPiece(map, { piece, x, z, yaw, scale }).piece,
    line: (family, from, to) => layLine(map, kit, family, from, to),
    /** Beyond where people walk, `inner` cells into it. */
    rim: (inner = 0) => without(rect(-w - map.border, -d - map.border, w + map.border, d + map.border), rect(-w + inner, -d + inner, w - inner, d - inner)),
    /** Bushes and stones here and there. */
    bits: () => {
      plant(BUSHES, () => -1, { gap: 6, density: 0.35, reach: 1.8, keepOff: 3.2 });
      plant(STONES, () => -1, { gap: 8, density: 0.25, reach: 1.8, keepOff: 3.2 });
    },
    /** Paints a shape. */
    paint: (ground, shape) => paintWhere(map, ground, (x, z) => shape(x, z) < 0),
    hills: (list) => {
      for (const [x, z, radius, height] of list) sculpt(map, { x, z, radius }, height);
    },
  };
}

function meadow(map, kit) {
  const { w, d, put, drop, plant, rim, bits, hills, paint } = hands(map, kit);
  hills([[-w * 0.62, -d * 0.5, 7, 1.1], [w * 0.66, -d * 0.62, 8, 1.3], [w * 0.7, d * 0.5, 6, 0.8], [-w * 0.7, d * 0.62, 7, 0.9], [w * 0.3, -d * 0.2, 5, 0.4], [-w * 0.3, d * 0.25, 5, 0.35]]);
  paint("grass_lush", union(disc(-w * 0.55, d * 0.3, w * 0.3, 1.5), disc(w * 0.2, -d * 0.55, w * 0.22, 1.6)));
  paint("grass_dry", union(disc(w * 0.55, d * 0.1, w * 0.17, 1.4), disc(-w * 0.2, -d * 0.62, w * 0.14, 1.5)));
  const south = [[0.06, 1.6], [0.02, 0.9], [-0.04, 0.55], [0.03, 0.2], [0, 0.02]].map(([x, z]) => [x * w, z * d]);
  const west = [[0, 0.02], [-0.3, -0.08], [-0.62, 0.02], [-1, -0.06], [-1.6, -0.04]].map(([x, z]) => [x * w, z * d]);
  const east = [[0, 0.02], [0.28, -0.12], [0.6, -0.22], [1, -0.16], [1.6, -0.2]].map(([x, z]) => [x * w, z * d]);
  for (const way of [west, east, south]) paintPath(map, way, 2.4, "dirt");
  put("signpost", 2.5, 2.5);
  const roads = union(band(south, 6), band(west, 6), band(east, 6));
  const open = (x, z) => roads(x, z) > 0;
  plant([...GREEN, ...PINES], rim(-1), { gap: 3.6, density: 0.9, where: open });
  plant(GREEN, rim(5), { gap: 4.4, density: 0.5, where: (x, z) => open(x, z) && z < d * 0.5 });
  for (const [x, z, piece] of [[-0.34, -0.42, "tree_rose_m"], [0.42, 0.34, "tree_green_l"], [-0.5, 0.42, "tree_gold_m"]]) drop(piece, x * w, z * d, x * 700);
  drop("log", w * 0.3, d * 0.42, 30);
  bits();
  growCover(map, { short: 0.6, tall: 0.24, flowers: 0.22 });
  for (const [x, z] of [[-0.16, 0.2], [0.24, 0.12], [-0.42, -0.2], [0.14, -0.4]]) paintCover(map, { x: x * w, z: z * d, radius: 2.4 }, "flowers", 5);
  map.player_spawn = [0, Math.round(d * 0.3)];
}

function valley(map, kit) {
  const { w, d, put, drop, plant, bits, hills, paint } = hands(map, kit);
  // Terraces to the north, and lower ones to the sides, with edges in steps.
  const steps = (list) => (x) => list.reduce((z, [from, at]) => (x >= from * w ? at * d : z), list[0][1] * d);
  const first = steps([[-9, -0.3], [-0.72, -0.38], [-0.45, -0.46], [0.42, -0.4], [0.62, -0.3], [0.8, -0.22]]);
  const second = steps([[-9, -0.62], [-0.68, -0.7], [-0.4, -0.8], [0.36, -0.74], [0.6, -0.64]]);
  setWhere(map, (x, z) => z - first(x), 2);
  setWhere(map, (x, z) => z - second(x), 4.5);
  const side = steps([[-9, -0.3]]);
  setWhere(map, (x, z) => (z < side(x) - 9 || z < first(x) ? 1 : Math.max(x + Math.round(w * 0.78 + Math.sign(Math.sin(z * 0.35)) * 1), z - 90)), 1.5);
  setWhere(map, (x, z) => (z < first(x) ? 1 : Math.round(w * 0.84 - Math.sign(Math.sin(z * 0.31 + 2)) * 1) - x), 1.5);
  const [top, low] = [Math.round(-0.8 * d), Math.round(-0.46 * d)];
  // The stream comes down two steps and winds south.
  digStream(map, [[1.6, -d - map.border - 2], [0.6, -d * 0.95], [0, top]], { width: 3, level: 4.2, depth: 0.9, speed: 1.3, name: "Upper stream", where: (x, z) => z < top });
  digStream(map, [[0, top], [0.5, (top + low) / 2], [0, low]], { width: 4.2, level: 1.7, depth: 0.9, speed: 0.9, name: "Step", where: (x, z) => z > top && z < low });
  const stream = [[0, low + 0.5], [0.6, -d * 0.24], [-3.2, -d * 0.04], [-1.2, d * 0.18], [2.4, d * 0.4], [1.2, d * 0.72], [3, d + map.border + 3]];
  digPond(map, union(disc(0.8, low + 4, 3.4, 1.2), band(stream, 3.4)), { level: -0.35, depth: 1.7, name: "Stream", where: (x, z) => z > low });
  Object.assign(map.water.at(-1), { flow: { points: stream, width: 3.4, speed: 1.1 } });
  addFall(map, { x: 0, z: top, width: 3 });
  addFall(map, { x: 0, z: low, width: 4 });
  hills([[-w * 0.5, d * 0.55, 6, 0.6], [w * 0.5, d * 0.3, 6, 0.6], [w * 0.45, d * 0.8, 5, 0.5], [-w * 0.45, 0, 4, 0.35]]);
  paint("grass_lush", union(band(stream, 10), disc(w * 0.5, d * 0.5, 6, 1.3)));
  paint("grass_dry", union(disc(-w * 0.52, d * 0.2, 4, 1.5), disc(w * 0.4, -d * 0.12, 3, 1.4)));
  const at = Math.round(d * 0.18);
  const way = [[-w - map.border, at + 3], [-w * 0.72, at + 2.5], [-w * 0.4, at + 1], [-4, at], [2, at], [w * 0.32, at + 2], [w * 0.5, at + 6], [w * 0.42, d * 0.8], [w * 0.38, d + map.border]];
  // Where the way comes in, the side is open.
  setWhere(map, rect(-w - map.border, at, -w * 0.6, at + 6), 0);
  paintPath(map, way, 2.2, "dirt");
  put("bridge_wide_6", -1, at, 90);
  const road = band(way, 5.4);
  for (const [x, z, yaw] of [[-3.6, low + 3, 0], [4.6, low + 5.4, 90], [-5.6, -d * 0.1, 50], [1.4, d * 0.3, 20], [4.8, d * 0.5, 80], [-1.4, d * 0.62, 0]]) drop("reeds", x, z, yaw);
  drop("rocks_a", -2.8, low + 0.8, 40);
  drop("rock", 3.9, low + 1.2, 10);
  drop("rock_flat", -3.6, low + 6.6, 25);
  for (const x of [-0.6, -0.3, 0.5]) put("ivy", x * w, first(x * w) + 0.5);
  for (const [x, z, piece] of [[-0.3, -0.18, "tree_rose_m"], [0.34, -0.1, "tree_gold_m"], [-0.34, 0.5, "tree_green_l"]]) drop(piece, x * w, z * d, x * 700);
  const clear = (x, z) => road(x, z) > 0 && Math.abs(x) > 3.6;
  plant([...PINES, "pine_l", "tree_green_l"], (x, z) => z - first(x) + 1.6, { gap: 3.4, density: 0.85, where: clear });
  plant([...GREEN, ...PINES], (x) => w * 0.84 - Math.abs(x), { gap: 3.6, density: 0.85, where: clear });
  plant(GREEN, rect(-w, d * 0.86, w, d + map.border), { gap: 5, density: 0.5, where: clear });
  bits();
  growCover(map, { short: 0.65, tall: 0.3, flowers: 0.24 });
  map.player_spawn = [Math.round(-w * 0.34), at + 1];
}

function plateau(map, kit) {
  const { w, d, put, drop, plant, rim, bits, hills, paint } = hands(map, kit);
  const [rx, front, back] = [Math.round(w * 0.56), Math.round(d * 0.14), Math.round(-d * 0.72)];
  // Two steps, their outlines cut in blocks so that cliffs run along the cells.
  const block = (x0, z0, x1, z1) => rect(Math.round(x0), Math.round(z0), Math.round(x1), Math.round(z1));
  setWhere(map, union(block(-rx, back, rx, front), block(-rx * 0.8, back - 3, rx * 0.6, front), block(-rx - 3, back * 0.7, rx, -d * 0.1), block(-4, front - 1, rx * 0.86, front + 2)), 2);
  setWhere(map, union(block(-rx * 0.72, back - 1, rx * 0.5, -d * 0.24), block(-rx * 0.5, back, rx * 0.72, -d * 0.36)), 4.5);
  const [ledge, foot] = [Math.round(-d * 0.24), front];
  const fall = Math.round(-rx * 0.42);
  digPond(map, disc(fall, ledge - 4, 2.7, 1.3), { level: 4.15, depth: 1, name: "Spring" });
  digStream(map, [[fall, ledge - 4], [fall, ledge]], { width: 3, level: 4.15, depth: 0.8, speed: 1, name: "Spring's brook", where: (x, z) => z < ledge && z > ledge - 4.5 });
  digStream(map, [[fall, ledge], [fall - 0.5, (ledge + foot) / 2], [fall, foot]], { width: 3.4, level: 1.7, depth: 0.8, speed: 1, name: "Brook", where: (x, z) => z > ledge && z < foot });
  digPond(map, union(disc(fall, foot + 3.4, 3.6, 1.4), disc(fall - 4, foot + 5, 2.4, 1.2)), { level: -0.35, depth: 1.6, name: "Pool", where: (x, z) => z > foot });
  addFall(map, { x: fall, z: ledge, width: 3 });
  addFall(map, { x: fall, z: foot, width: 3 });
  // The old way up: raised over the meadow to the first step, wider where one can rest, and stairs from there to the second.
  const step = Math.round(rx * 0.36) + 0.5;
  const lip = front + 2;
  const old = { edge: "castle_stone", paving: "paving", width: 3 };
  const causeway = addRaised(map, {
    ...old, rail: "kerb", start: { kind: "stairs" }, end: { kind: "join" },
    points: [{ x: step, z: lip + 8.5, y: 2 }, { x: step, z: lip + 4.5, y: 2, pad: [7, 5] }, { x: step, z: lip - 1.5, y: 2 }],
  }).raised;
  const up = Math.round(rx * 0.2) + 0.5;
  addRamp(map, { ...old, kind: "stone", rail: "kerb", climb: "stairs", from: [up, ledge + 5.5], to: [up, ledge - 0.5] });
  hills([[-w * 0.8, d * 0.6, 7, 0.8], [w * 0.75, d * 0.55, 7, 0.9], [w * 0.8, -d * 0.4, 6, 0.8]]);
  paint("grass_lush", union(disc(fall - 1, foot + 4, 8, 1.4), disc(0, back * 0.6, w * 0.3, 1.5)));
  paint("grass_dry", union(disc(w * 0.62, d * 0.62, 5, 1.4), disc(rx * 0.7, 0, 4, 1.2)));
  const way = [[step + 1, d + map.border], [step - 0.5, d * 0.85], [step + 0.4, lip + 15], [step, lip + 12]];
  paintPath(map, way, 2.4, "dirt");
  paintPath(map, [[step, lip - 3], [step - 0.6, front - 3], [up + 1, ledge + 9], [up, ledge + 6]], 2, "dirt");
  // An old place at the top.
  const [ax, az] = [Math.round(rx * 0.12), Math.round(back * 0.68)];
  paint("cobble", disc(ax, az, 6.6, 1.25));
  addRaised(map, { ...old, paving: "cobble", rail: "none", points: [{ x: ax, z: az - 1, y: 5, pad: [10, 6] }, { x: ax, z: az + 1, y: 5, pad: [10, 6] }], width: 4, start: { kind: "wall" }, end: { kind: "stairs" } });
  drop("altar", ax, az - 1);
  for (const [x, z, piece] of [[-4.5, -2.5, "column"], [4.5, -2.5, "column_broken"], [-4.5, 2.5, "column_broken"], [4.5, 2.5, "column"]]) drop(piece, ax + x, az + z, x * 40);
  drop("column_fallen", ax + 7.4, az - 3.4, 65);
  drop("ruin_block", ax - 2, az - 6, 70);
  for (const [x, z] of [[-rx * 0.7, front], [rx * 0.72, front + 2], [-rx * 0.2, front], [rx * 0.4, Math.round(-d * 0.24)]]) put("ivy", x, z + 0.5);
  for (const [x, z, yaw] of [[fall + 5.4, foot + 3, 0], [fall - 7.6, foot + 5, 40], [fall + 2, foot + 7.4, 90]]) drop("reeds", x, z, yaw);
  drop("rocks_a", fall + 3, foot + 1.2, 60);
  drop("rock_flat", fall - 3.4, foot + 8.4, 10);
  const road = band(way, 6);
  const built = raisedShape(map, causeway.id);
  const clear = (x, z) => road(x, z) > 0 && built(x, z) > 1;
  plant([...PINES, "tree_green_l"], block(-rx - 3, back - 3, rx, front), { gap: 4, density: 0.55, keepOff: 3.4, where: (x, z) => Math.hypot((x - ax) / 1.25, z - az) > 6.5 && (z < ledge || Math.abs(x - up) > 5) });
  plant([...GREEN, ...PINES], rim(1), { gap: 3.6, density: 0.85, where: clear });
  drop("tree_rose_m", w * 0.62, d * 0.3, 40);
  drop("tree_gold_m", -w * 0.12, d * 0.62, 200);
  bits();
  growCover(map, { short: 0.6, tall: 0.26, flowers: 0.22 });
  map.player_spawn = [Math.floor(step), Math.min(lip + 16, Math.round(d - 3))];
}

function island(map, kit) {
  const { w, d, put, drop, plant, bits, paint } = hands(map, kit);
  const wave = (a) => 1 + 0.1 * Math.sin(a * 3 + 1) + 0.07 * Math.sin(a * 5 + 2.4) + 0.04 * Math.sin(a * 9);
  /** An uneven round, `share` of the map wide. */
  const round = (share, x0 = 0, z0 = 0) => (x, z) => {
    const [a, b] = [(x - x0) / (w * share), (z - z0) / (d * share)];
    return (Math.hypot(a, b) / wave(Math.atan2(b, a)) - 1) * Math.min(w, d) * share;
  };
  const land = round(0.7);
  paint("sand", () => -1);
  digPond(map, (x, z) => -land(x, z), { level: -0.45, depth: 2.4, name: "The sea" });
  paint("grass", round(0.56));
  paint("grass_lush", round(0.34, -w * 0.08, -d * 0.12));
  // A hill in steps, open to the south.
  const block = (x0, z0, x1, z1) => rect(Math.round(x0), Math.round(z0), Math.round(x1), Math.round(z1));
  setWhere(map, union(block(-w * 0.38, -d * 0.42, w * 0.22, -d * 0.02), block(-w * 0.24, -d * 0.5, w * 0.32, -d * 0.12)), 2);
  setWhere(map, block(-w * 0.26, -d * 0.44, w * 0.12, -d * 0.2), 4);
  const front = Math.round(-d * 0.02);
  const step = Math.round(-w * 0.1);
  put("stairs_2", step, front + 2);
  addRamp(map, { kind: "earth", ground: "dirt", from: [Math.round(w * 0.12) + 5.5, -d * 0.28], to: [Math.round(w * 0.12), -d * 0.28], width: 3 });
  put("lookout", -w * 0.06, -d * 0.32);
  const pier = Math.round(d * 0.62);
  const way = [[step, front + 4], [step + 1, d * 0.2], [step + 2.5, d * 0.36], [step + 3, pier - 1]];
  paintPath(map, way, 2, "dirt");
  const road = band(way, 6.5);
  paintPath(map, [[step, front - 1], [step + 2, -d * 0.12], [w * 0.2, -d * 0.16], [w * 0.2, -d * 0.28]], 1.8, "dirt");
  put("jetty", step + 3, pier + 2);
  drop("barrels", step + 6.2, pier - 2.4);
  drop("crate", step + 5.6, pier - 4.2, 12);
  drop("log", -w * 0.34, d * 0.42, 60);
  put("campfire", w * 0.24, d * 0.2);
  drop("log", w * 0.24, d * 0.2 - 2.4);
  drop("log", w * 0.24 + 2.6, d * 0.2 + 0.4, 90);
  put("ivy", -w * 0.3, front + 0.5);
  put("ivy", w * 0.08, front + 0.5);
  for (const [x, z, yaw, piece] of [[-0.62, 0.1, 0, "rocks_b"], [0.62, 0.2, 60, "rock_big"], [0.5, -0.42, 120, "rocks_a"], [-0.5, -0.5, 30, "rock_big"], [0.18, 0.72, 10, "rock"], [-0.3, 0.68, 70, "rocks_a"]]) drop(piece, x * w, z * d, yaw);
  plant(["tree_green_m", "tree_olive_m", "tree_olive_l", "tree_green_s"], round(0.5), { gap: 4.6, density: 0.42, keepOff: 3.2, where: (x, z) => z < d * 0.36 && road(x, z) > 0 });
  bits();
  growCover(map, { short: 0.6, tall: 0.24, flowers: 0.26 });
  for (const [x, z] of [[0.3, 0.02], [-0.32, 0.16], [0.06, 0.34]]) paintCover(map, { x: x * w, z: z * d, radius: 2 }, "flowers", 5);
  map.player_spawn = [step + 3, pier - 3];
}

function town(map, kit) {
  const { w, d, put, drop, line, plant, rim, bits, paint } = hands(map, kit);
  const [x1, z1] = [Math.round(Math.min(w - 5, 24)), Math.round(Math.min(d - 5, 21))];
  const [x0, z0] = [-x1, -z1];
  paint("dirt", rect(x0, z0, x1, z1));
  paint("cobble", union(rect(-9, -7, 9, 8), rect(-2.5, 0, 2.5, d + map.border), rect(x0 + 3, -1.5, x1 - 3, 2.5)));
  paint("paving", disc(0, 0, 5.4));
  paint("grass", union(disc(x0 + 5, z1 - 6, 4, 1.2), disc(x1 - 5, z1 - 6, 4, 1.2), disc(x0 + 4, z0 + 5, 3.4), disc(x1 - 4, z0 + 5, 3.4)));
  // The wall, with a tower at each corner and the gate in the south.
  for (const [x, z] of [[x0, z0], [x1, z0], [x0, z1], [x1, z1]]) put("tower_battlements", x, z);
  line("castle_wall_low", [x0 + 3, z0], [x1 - 3, z0]);
  line("castle_wall_low", [x0 + 3, z1], [-5, z1]);
  line("castle_wall_low", [5, z1], [x1 - 3, z1]);
  line("castle_wall_low", [x0, z0 + 3], [x0, z1 - 3]);
  line("castle_wall_low", [x1, z0 + 3], [x1, z1 - 3]);
  put("gatehouse_open", 0, z1);
  // Houses round the square, their doors to it.
  put("fountain", 0, 0);
  put("town_hall", 0, z0 + 8);
  put("house_red", -13.5, z0 + 8);
  put("shop_blue", 13.5, z0 + 8);
  put("cottage_green", x0 + 7, 7, 0);
  put("house_blue", x1 - 8, 8, 0);
  put("stall_fruit", -6.5, 6);
  put("stall_potions", 6.5, 6);
  for (const [x, z] of [[-7.5, -5.5], [7.5, -5.5], [-3.5, 9.5], [3.5, 9.5], [-3.5, z1 - 4.5], [3.5, z1 - 4.5]]) put("lamp_post", x, z);
  drop("bench", -6.2, 0, 90);
  drop("bench", 6.2, 0, -90);
  put("banner_post_blue", -6.5, z1 - 2.5);
  put("banner_post_blue", 6.5, z1 - 2.5);
  put("well", x0 + 6, -4);
  put("notice_board", 9.5, 3.5);
  put("barrels", -10, 5);
  put("crate_stack", x1 - 4, -3);
  put("cart", x1 - 10, z1 - 5, 20);
  for (const [x, z] of [[-4.5, -5.5], [4.5, -5.5]]) put("planter_long", x, z);
  for (const [x, z, piece] of [[x0 + 5, z1 - 6, "tree_green_s"], [x1 - 4, z1 - 5, "tree_olive_s"], [x0 + 4.4, z0 + 5, "tree_rose_s"], [x1 - 4.4, z0 + 5, "tree_rose_s"]]) drop(piece, x, z, x * 40);
  const inTown = rect(x0 - 3, z0 - 3, x1 + 3, z1 + 3);
  const clear = (x, z) => inTown(x, z) > 0 && Math.abs(x) > 4.4;
  plant([...GREEN, ...PINES], rim(3), { gap: 3.8, density: 0.7, where: clear });
  bits();
  growCover(map, { short: 0.6, tall: 0.2, flowers: 0.2 });
  map.player_spawn = [0, z1 - 6];
}

/** @type {{id: string, name: string, text: string, size: [number, number], least: [number, number], border?: number, icon: string, make: (map: object, kit: object) => void}[]} */
export const TEMPLATES = [
  { id: "meadow", name: "Meadow", text: "Soft hills, a crossroads, and woods all around.", size: [48, 44], least: [28, 26], icon: "sun", make: meadow },
  { id: "valley", name: "Valley with a stream", text: "A stream comes down from terraces, with a bridge over it.", size: [52, 48], least: [40, 40], icon: "stream", make: valley },
  { id: "plateau", name: "Plateau", text: "A raised stone way up to an old place with a spring.", size: [52, 50], least: [44, 44], icon: "steps", make: plateau },
  { id: "island", name: "Island", text: "Beaches, a hill with a lookout, and the sea around it.", size: [52, 48], least: [44, 40], border: 12, icon: "water", make: island },
  { id: "town", name: "Walled town", text: "A square with a fountain inside a castle wall.", size: [56, 50], least: [52, 46], icon: "castle", make: town },
  { id: "empty", name: "Just ground", text: "Flat, with nothing on it.", size: [40, 36], least: [8, 8], icon: "grid", make: () => {} },
];

/**
 * A new map. @param {string} template an id of {@link TEMPLATES}
 * @param {{id: string, name: string, size: [number, number], ground?: string, seed?: number, music?: string | null, indoor_music?: string | null}} o
 * @param {import("/lib/map/kit.js").Kit} kit
 */
export function fromTemplate(template, { ground = "grass", ...o }, kit) {
  const { make, border = 8 } = TEMPLATES.find((t) => t.id === template);
  // Templates are made on grass; another ground then takes the grass's place.
  const map = newMap({ border, seed: 7, ...o, ground: "grass" });
  make(map, kit);
  // In a size they weren't arranged for, a tree can come to stand in a wall or over an edge: rather without it.
  removePieces(map, badlyPlaced(map, kit).map((p) => p.piece.id));
  if (ground !== "grass") map.grounds = map.grounds.map((g) => (g === "grass" ? ground : g));
  return map;
}
