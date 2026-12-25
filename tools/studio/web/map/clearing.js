/**
 * What has to make way: trees, bushes, rocks and flowers that a new pond, cliff, path or house goes through. Buildings, people and
 * locked pieces never do. With "Clear what's in the way" on, they go in the same step to undo; else that's offered.
 */

import { groundHeight, isUnder, removePieces, sortOf, turn } from "/lib/map/index.js";
import { toast } from "/shared/ui.js";
import { isGate } from "./gates.js";
import { find } from "./items.js";
import { originOf } from "./lines.js";

const NATURE = new Set(["Trees", "Plants and rocks"]);
/** These grow at the water's edge, or on walls. */
const STAYS = /^(reeds|ivy)/;
const WORDS = [[/^(tree|pine|dead_tree)/, "tree", "trees"], [/^bush/, "bush", "bushes"], [/^rock/, "rock", "rocks"], [/^flowers/, "flower bed", "flower beds"], [/^grass/, "tuft of grass", "tufts of grass"], [/^(stump|log)/, "log", "logs"]];
const STEP = 0.45;

export const isNature = (kit, piece) => NATURE.has(sortOf(kit.piece(piece.piece)));
const canGo = (kit, piece) => isNature(kit, piece) && !piece.locked && !STAYS.test(originOf(kit, piece.piece));

/** For pieces the kit doesn't have any more: they're only listed as a problem. */
const UNKNOWN = { cells: [1, 1], blocks: [] };

/** Points of the ground that a piece stands on; of a tree only the trunk's. */
export function footOf(kit, piece) {
  const info = kit.piece(piece.piece) ?? UNKNOWN;
  const { scale = 1, yaw = 0 } = piece;
  const boxes = info.blocks.length ? info.blocks : [{ x: 0, z: 0, w: info.cells[0] * 0.8, d: info.cells[1] * 0.8 }];
  return boxes.flatMap(({ x, z, w, d }) => {
    const [nx, nz] = [w, d].map((v) => Math.max(2, Math.ceil((v * scale) / STEP)));
    return Array.from({ length: nx * nz }, (_, i) => {
      const [dx, dz] = turn((x + (((i % nx) + 0.5) / nx - 0.5) * w) * scale, (z + ((Math.floor(i / nx) + 0.5) / nz - 0.5) * d) * scale, yaw);
      return [piece.x + dx, piece.z + dz];
    });
  });
}
const share = (points, test) => points.filter(test).length / points.length;

/** Places things can stand in, for {@link standingIn}. */
export const PLACES = {
  /** Under water. A rock may lie half in it. */
  water: (map, kit) => (piece) => share(footOf(kit, piece), ([x, z]) => isUnder(map, x, z)) >= (/^rock/.test(piece.piece) ? 0.6 : 0.3),
  /** Over the edge of a cliff. */
  cliff: (map, kit) => (piece) => {
    const heights = footOf(kit, piece).map(([x, z]) => groundHeight(map, x, z));
    return Math.max(...heights) - Math.min(...heights) > 0.65;
  },
  /** Inside a shape: `shape(x, z)` is below 0 there. */
  shape: (shape) => (map, kit) => (piece) => share(footOf(kit, piece), ([x, z]) => shape(x, z) < 0) > 0.15,
  /** Where these pieces are about to stand. */
  under: (pieces) => (map, kit) => {
    const ids = new Set(pieces.map((p) => p.id));
    const boxes = pieces.filter((p) => !isNature(kit, p)).map((p) => {
      const { scale = 1, yaw = 0 } = p;
      const [w, d] = (kit.piece(p.piece) ?? UNKNOWN).cells;
      return { p, yaw, reach: (Math.hypot(w, d) / 2 + 0.4) * scale + 2.5, w: (w / 2 + 0.1) * scale, d: (d / 2 + 0.1) * scale };
    });
    return (piece) => {
      if (ids.has(piece.id)) return false;
      const near = boxes.filter(({ p, reach }) => Math.hypot(p.x - piece.x, p.z - piece.z) < reach);
      if (!near.length) return false;
      const foot = footOf(kit, piece);
      return near.some(({ p, yaw, w, d }) => share(foot, ([x, z]) => {
        const [dx, dz] = turn(x - p.x, z - p.z, -yaw);
        return Math.abs(dx) < w && Math.abs(dz) < d;
      }) > 0.1);
    };
  },
};

/** @param {(map: object, kit: object) => (piece: object) => boolean} place one of {@link PLACES} */
export function standingIn(map, kit, place) {
  const test = place(map, kit);
  return map.pieces.filter((p) => (p.y === null || p.y === undefined) && test(p));
}
/** Those of them that may be taken away. */
export const goingFrom = (map, kit, place) => standingIn(map, kit, place).filter((p) => canGo(kit, p));

/** "3 trees and 1 rock" */
export function inWords(pieces) {
  const count = new Map();
  for (const p of pieces) {
    const [, one, many] = WORDS.find(([like]) => like.test(p.piece)) ?? [null, "piece", "pieces"];
    count.set(one, { one, many, n: (count.get(one)?.n ?? 0) + 1 });
  }
  const parts = [...count.values()].sort((a, b) => b.n - a.n).map(({ one, many, n }) => `${n} ${n === 1 ? one : many}`);
  return parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}` : parts[0];
}

/**
 * Call it before a change: it looks who stood there already, as that isn't the change's doing. Then call what it gives when the
 * change is made: that takes away what may go and gives the `Dirty`, or offers it afterwards.
 * @param {import("./editor.js").Editor} editor @param {Function} place @param {string} where "in the water"
 * @param {{always?: boolean, offer?: boolean}} [o] `always`: the place itself is new, so whoever stands there is in the way
 * @returns {() => object | null}
 */
export function makeWay(editor, place, where, { always = false, offer = !editor.options.clear } = {}) {
  const { map, kit } = editor;
  const before = new Set(always ? [] : standingIn(map, kit, place).map((p) => p.id));
  return () => {
    const there = standingIn(map, kit, place).filter((p) => !before.has(p.id));
    const going = there.filter((p) => canGo(kit, p));
    if (going.length && !offer) {
      const words = inWords(going);
      editor.say(`${words} made way.`, { time: 6000 });
      return removePieces(map, going.map((p) => p.id));
    }
    // Said after the step is finished: what's done about it is a step of its own.
    if (going.length) {
      const ids = going.map((p) => p.id);
      setTimeout(() => toast(`${inWords(going)} ${going.length === 1 ? "stands" : "stand"} ${where}.`, {
        time: 9000,
        action: { label: going.length === 1 ? "Clear it" : "Clear them", run: () => {
          const left = ids.filter((id) => find(map, `pieces ${id}`));
          if (left.length) editor.doc.change("clear what's in the way", (m) => removePieces(m, left));
        } },
      }));
      return null;
    }
    if (always) return null;
    // A gate on a path is where it should be.
    const right = (p) => isGate(kit, p.piece) && !/water|edge/.test(where);
    const staying = there.filter((p) => !isNature(kit, p) && !right(p) && !["Bridges and stairs", "Waterfalls"].includes(sortOf(kit.piece(p.piece)))).map((p) => kit.piece(p.piece)?.name ?? p.piece);
    if (staying.length) {
      const one = staying.length === 1;
      setTimeout(() => toast(`${staying.slice(0, 3).join(", ")}${staying.length > 3 ? ` and ${staying.length - 3} more` : ""} ${one ? "stands" : "stand"} ${where} now. Move ${one ? "it" : "them"}, or undo.`, { kind: "warning", time: 8000 }));
    }
    return null;
  };
}

/** The checkbox for it, for the panels of tools that go through things. */
export const clearField = (form, editor) =>
  form.field("checkbox", () => editor.options.clear, (on) => editor.setOption("clear", on), { label: "", text: "Clear what's in the way", tip: "Trees, bushes, rocks and flowers go. Buildings, people and locked pieces never do." });
