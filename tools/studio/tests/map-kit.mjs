/** Shared by the tests of the Map Builder's modules: the kit, a small map with something of everything, and random edits. */
import { randomFrom } from "../lib/map/noise.js";
import * as m from "../lib/map/index.js";
import { readBytes } from "./helpers.mjs";

export const readFile = async (path) => readBytes(path);

let loading;
/** The real kit, loaded once. */
export const theKit = () => (loading ??= m.loadKit(readFile));

/** Two terraces, a stream with a fall and a bridge, a cliff path, an inn, trees and people. */
export function smallMap(kit, { size = [40, 32], border = 6, id = "small" } = {}) {
  const map = m.newMap({ id, name: "Small", size, border, seed: 5 });
  const [x0, z0] = map.grid.min;
  m.setWhere(map, (x, z) => z - (z0 + 9), 2);
  m.digStream(map, [[8, z0 - 6], [8, z0 + 9]], { width: 3, level: 1.7, depth: 0.8, name: "Above", where: (x, z) => z < z0 + 9 });
  m.digStream(map, [[8, z0 + 9], [7, 6], [8, 30]], { width: 3, level: -0.35, depth: 1.4, name: "Below", where: (x, z) => z > z0 + 9 });
  m.addFall(map, { x: 8, z: z0 + 9, width: 3 });
  m.ramp(map, { from: [-2, z0 + 12], to: [-2, z0 + 8], width: 3 });
  m.paintPath(map, [[-2, 14], [-2, z0 + 4]], 2.4, "dirt");
  m.paintPath(map, [[-2, 3], [18, 3]], 2.4, "cobble");
  m.addPiece(map, { piece: "bridge_wide_6", yaw: 90, ...m.snapped(kit, { piece: "bridge_wide_6", x: 7.5, z: 3, yaw: 90 }) });
  m.addPiece(map, { piece: "inn", ...m.snapped(kit, { piece: "inn", x: x0 + 9, z: 3 }) });
  m.addPiece(map, { piece: "tree_green_m", x: 14, z: 9, yaw: 30 });
  m.addPiece(map, { piece: "crate", x: 1.5, z: 6.5 });
  m.addPiece(map, { piece: "lamp_post", x: 3.5, z: 0.5 });
  m.growCover(map);
  map.npcs.push({ name: "Ada", sprite: "sprites/gm_female_body.sprite.ron", cell: [2, 8], facing: "S", dialogue: "guide", role: "Talk" });
  map.spawners.push({ mob: "drops", count: 3, center: [13, 10], radius: 4, respawn_secs: 6 });
  map.warps.push({ cell: [-2, 14], to: "levels/test_field/test_field.level.ron", spawn: [0, 25] });
  map.player_spawn = [-2, 10];
  return map;
}

/** Pieces the random editor puts down: small and large, flat and tall, with and without shade. */
const PIECES = ["crate", "tree_green_m", "cottage_red", "lamp_post", "bush_green", "bridge_wide_6", "stairs_2", "rock", "fence_2", "windmill", "ivy"];

/**
 * Edits a map as someone at the Map Builder would, but at random; always the same for a seed.
 * @returns {() => {name: string, dirty: import("../lib/map/dirty.js").Dirty | null}}
 */
export function randomEditor(map, kit, seed) {
  const random = randomFrom(seed);
  const pick = (list) => list[Math.floor(random() * list.length)];
  const between = (lo, hi) => lo + (hi - lo) * random();
  const pieces = PIECES.filter((id) => kit.piece(id));
  const spot = () => {
    const a = m.area(map);
    return { x: between(a.x0, a.x1), z: between(a.z0, a.z1) };
  };
  const brush = () => ({ ...spot(), radius: between(0.5, 4), shape: pick(["round", "square"]) });
  const some = () => pick(map.pieces);
  const edits = {
    raiseCells: () => m.raiseCells(map, brush(), pick([-2, -0.5, 0.5, 1, 2])),
    setCells: () => m.setCells(map, brush(), pick([-1, 0, 1, 2, 3.5])),
    sculpt: () => m.sculpt(map, brush(), between(-0.8, 0.8)),
    flatten: () => m.flatten(map, brush(), between(-1, 3), between(0.2, 1)),
    roughen: () => m.roughen(map, brush(), 0.4, Math.floor(random() * 99)),
    smoothGround: () => m.smoothGround(map, brush(), 0.6, { weld: random() < 0.5 }),
    ramp: () => {
      const from = spot();
      return m.ramp(map, { from: [from.x, from.z], to: [from.x + between(-6, 6), from.z + between(-6, 6)], width: between(1, 4) });
    },
    paintGround: () => m.paintGround(map, brush(), pick(kit.catalog.grounds).id),
    fillGround: () => m.fillGround(map, spot().x, spot().z, pick(kit.catalog.grounds).id),
    paintRock: () => m.paintRock(map, brush(), pick(kit.catalog.cliffs).id),
    setWalk: () => m.setWalk(map, brush(), pick(["auto", "blocked", "open"])),
    paintCover: () => m.paintCover(map, brush(), pick(m.COVERS), pick([0, 4, 9])),
    paintWater: () => (map.water.length ? m.paintWater(map, pick(map.water).id, brush(), { depth: between(0.3, 2), banks: pick(["soft", "cliff"]) }) : null),
    eraseWater: () => m.eraseWater(map, brush()),
    updateWater: () => (map.water.length ? m.updateWater(map, pick(map.water).id, { level: between(-1, 1) }) : null),
    addFall: () => m.addFall(map, { x: spot().x, z: spot().z, yaw: pick([0, 90, 180, 270]) }).dirty,
    addPiece: () => {
      const [piece, yaw] = [pick(pieces), pick([0, 90, 180, 270])];
      return m.addPiece(map, { piece, yaw, ...m.snapped(kit, { piece, ...spot(), yaw }) }).dirty;
    },
    updatePiece: () => {
      const piece = some();
      return piece && kit.piece(piece.piece).id !== "inn" ? m.updatePiece(map, piece.id, { ...spot(), yaw: between(0, 360), scale: between(0.7, 1.4) }) : null;
    },
    addRaised: () => {
      const [a, b] = [spot(), spot()];
      const y = pick([0.5, 1, 1.5, 3]);
      const points = [[a.x, a.z, y], [b.x, b.z, random() < 0.7 ? y : y + 1]].map(([x, z, h], i) => ({ x, z, y: h, ...(i && random() < 0.4 ? { pad: [5, 5] } : {}) }));
      return m.addRaised(map, {
        points, width: pick([1, 2, 3, 4]), paving: pick(["paving", "cobble"]), edge: pick(m.BUILT), rail: pick(m.RAILS), climb: pick(["stairs", "ramp"]), start: { kind: pick(m.ENDS) }, end: { kind: pick(m.ENDS) },
      }).dirty;
    },
    updateRaised: () => {
      const raised = pick(map.raised);
      if (!raised) return null;
      const points = raised.points.map((p) => ({ ...p }));
      Object.assign(pick(points), spot());
      return m.updateRaised(map, raised.id, pick([{ points }, { width: pick([1, 2, 3]) }, { rail: pick(m.RAILS) }, { end: { kind: pick(m.ENDS), length: pick([null, 3]) } }]));
    },
    addRamp: () => {
      const from = spot();
      return m.addRamp(map, { kind: pick(m.RAMP_KINDS), from: [from.x, from.z], to: [from.x + between(-8, 8), from.z + between(-8, 8)], width: between(2, 5), ground: pick([null, "dirt"]), high: pick([null, 2]) }).dirty;
    },
    updateRamp: () => (map.ramps.length ? m.updateRamp(map, pick(map.ramps).id, pick([{ width: 3 }, { kind: pick(m.RAMP_KINDS) }, { low: 0.5 }])) : null),
    removeRaised: () => (map.raised.length > 2 ? m.removeRaised(map, pick(map.raised).id) : null),
    removeRamp: () => (map.ramps.length > 2 ? m.removeRamp(map, pick(map.ramps).id) : null),
    removePieces: () => (map.pieces.length > 4 ? m.removePieces(map, some().id) : null),
    liftBlock: () => {
      const { x, z } = spot();
      const block = m.blockAt(map, x, z);
      return block && m.liftCells(map, block.cells, pick([-1.5, 0.5, 1, 3]));
    },
    liftUnderBrush: () => m.liftCells(map, m.brushCells(map, brush()), pick([-1, 0.5, 1.5])),
    blockOut: () => {
      const { x, z } = spot();
      const [ax, az] = [Math.floor(x), Math.floor(z)];
      const way = pick([-1, 0, 1]);
      return m.blockOut(map, m.boxCells(map, [ax, az], [ax + Math.floor(between(-9, 9)), az + Math.floor(between(-9, 9))]), pick([-1.5, 0, 1.5, 3]), way);
    },
  };
  const names = Object.keys(edits);
  let next = 0;
  return () => {
    // Each kind in turn first, then whatever comes.
    const name = next < names.length ? names[next++] : pick(names);
    return { name, dirty: edits[name]() ?? null };
  };
}

/** What the player walks: `[x, z]` steps by the grid's own rules, as text rows for a failing test. */
export const gridText = (grid) => Array.from({ length: grid.d }, (_, z) => Array.from({ length: grid.w }, (_, x) => ".#~/x*"[grid.why[z * grid.w + x]]).join("")).join("\n");
