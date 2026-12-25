/**
 * What stands under the bridges that the rules build, where the ground lies deeper than the kit's legs and piers reach: piles from their feet down to the bed.
 *
 *     pilesOf(map, kit)      // Map: a path's id → [Part]
 */

import { changes } from "./dirty.js";
import { Build, upright } from "./drawnbuild.js";
import { linesOf } from "./drawnrules.js";
import { turn } from "./kit.js";
import { baseHeight } from "./model.js";
import { chance } from "./noise.js";

/**
 * Where the kit's bridges stand (`tools/levels/kit.py`, `bridge` and `export_kit.py`, `stone_bridge`): how far down, how far its legs are from the sides and from
 * the ends, and how thick they are.
 */
const LEGS = { down: -1.85, side: 0.35, end: 0.3, thick: 0.44 };
const JETTY = { ...LEGS, down: -2.25 };
const PIERS = { down: -2.6, end: 0.35, thick: 0.7, over: 0.9 };
/** A pile holds a leg's foot: it's this much thicker, begins so far above, and goes so far into the bed. */
const THICKER = 0.12;
const HOLDS = 0.35;
const INTO = 0.3;

/** The places where a bridge stands, from its middle: `{x, z}`. The kit has a leg about every second cell. */
function legsOf([width, long], { side, end }) {
  const n = Math.round(long / 2);
  const out = [];
  for (let i = 1; i < n; i++) for (const s of [-1, 1]) out.push({ x: s * (width / 2 - side), z: long / 2 - end - ((long - 2 * end) * i) / n });
  return out;
}

function pilesUnder(map, kit, pieces) {
  const build = new Build();
  const bed = (x, z) => baseHeight(map, x, z);
  const piers = [];
  for (const piece of pieces) {
    const info = kit.piece(piece.piece);
    const place = (x, z) => {
      const [dx, dz] = turn(x * piece.scale, z * piece.scale, piece.yaw);
      return [piece.x + dx, piece.z + dz];
    };
    const [dx, dz] = turn(1, 0, piece.yaw);
    if (info.family === "bridge_stone") {
      const wide = (info.cells[0] + PIERS.over) * piece.scale;
      for (const end of [-1, 1]) {
        const [x, z] = place(0, end * (info.cells[1] / 2 - PIERS.end));
        const foot = piece.y + PIERS.down * piece.scale;
        // Where two bridges meet, both stand on one.
        const other = piers.find((p) => Math.hypot(p.x - x, p.z - z) < 1);
        if (other) Object.assign(other, { x: (x + other.x) / 2, z: (z + other.z) / 2, thick: other.thick + PIERS.thick * piece.scale, foot: Math.min(foot, other.foot) });
        else piers.push({ x, z, dx, dz, wide, foot, thick: PIERS.thick * piece.scale });
      }
      continue;
    }
    const legs = piece.piece === "jetty" ? JETTY : LEGS;
    for (const leg of legsOf(info.cells, legs)) {
      const [x, z] = place(leg.x, leg.z);
      const foot = piece.y + legs.down * piece.scale;
      const low = bed(x, z);
      if (low > foot - 0.02) continue;
      const thick = legs.thick * piece.scale + THICKER;
      const roll = chance(x, z, 7);
      build.box("timber", upright(x, low - INTO, z, dx, dz), [thick, foot + HOLDS - low + INTO, thick], { bevel: 0.06, foot: 0.4, head: 0.62, offset: [roll * 3, roll * 5] });
    }
  }
  for (const { x, z, dx, dz, wide, foot, thick } of piers) {
    let low = Infinity;
    for (const k of [-0.5, -0.25, 0, 0.25, 0.5]) low = Math.min(low, bed(x + dx * wide * k, z + dz * wide * k));
    if (low > foot - 0.02) continue;
    build.box("castle_stone", upright(x, low - INTO, z, dx, dz), [wide + 2 * THICKER, foot + HOLDS - low + INTO, thick + 2 * THICKER], { bevel: 0.07, foot: 0.4, head: 0.6 });
  }
  return build.parts();
}

const known = new WeakMap();

/**
 * @param {import("./kit.js").Kit} kit
 * @returns {Map<string, import("./mesh.js").Part[]>} by the id of the path whose bridge it is. Those of a path stay the same list as long as nothing about them changes
 */
export function pilesOf(map, kit) {
  const { built } = linesOf(map, kit);
  const had = known.get(map);
  if (had && had.built === built && had.high === changes.high) return had.piles;
  const by = new Map();
  for (const piece of built) {
    const id = piece.by.slice(piece.by.indexOf(" ") + 1);
    by.set(id, [...(by.get(id) ?? []), piece]);
  }
  const piles = new Map();
  for (const [id, pieces] of by) {
    const parts = pilesUnder(map, kit, pieces);
    if (!parts.length) continue;
    const before = had?.piles.get(id);
    piles.set(id, before && same(before, parts) ? before : parts);
  }
  known.set(map, { built, high: changes.high, piles });
  return piles;
}

const same = (a, b) => a.length === b.length && a.every((part, i) => {
  const { material, positions } = b[i];
  return part.material === material && part.positions.length === positions.length && part.positions.every((v, k) => v === positions[k]);
});
