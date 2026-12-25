/** A path on the ground that leads out of the part where people walk: it looks like a way on, but only a warp makes it one. */

import { courseOf } from "/lib/map/index.js";
import { toast } from "/shared/ui.js";

/** A warp this near is taken for the one of this path. */
const NEAR = 3.5;

/**
 * Where a path leaves the walkable part without a warp there.
 * @returns {[number, number] | null} the last cell on it where somebody can stand
 */
export function wayOut(map, grid, road) {
  const { min: [x0, z0], size: [w, d] } = map.grid;
  const inside = (x, z) => x >= x0 && x < x0 + w && z >= z0 && z < z0 + d;
  const way = courseOf(road);
  const places = way.slice(1).flatMap((b, i) => {
    const a = way[i];
    const n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.z - a.z) / 0.3));
    return Array.from({ length: n + (i === way.length - 2 ? 1 : 0) }, (_, k) => [a.x + ((b.x - a.x) * k) / n, a.z + ((b.z - a.z) * k) / n]);
  });
  for (let i = 1; i < places.length; i++) {
    const back = inside(...places[i]) ? 1 : -1;
    if (inside(...places[i]) === inside(...places[i - 1])) continue;
    // From the edge inward, to where nothing stands in the way.
    for (let k = back > 0 ? i : i - 1; places[k] && inside(...places[k]) && Math.abs(k - i) < 16; k += back) {
      const cell = places[k].map(Math.floor);
      if (map.warps.some((warp) => Math.hypot(warp.cell[0] - cell[0], warp.cell[1] - cell[1]) < NEAR)) break;
      if (grid.isFree(...cell)) return cell;
    }
  }
  return null;
}

let last = () => {};
/** Says so, and offers the warp. @param {string} key the path's */
export function tellWayOut(editor, road) {
  last();
  const cell = road && wayOut(editor.map, editor.live.grid, road);
  if (!cell) return;
  last = toast("People can't walk any further there. A warp takes them on to another map.", {
    title: "This path leads out", kind: "info", time: 14000, action: { label: "Put a warp there", run: () => void editor.putWarp(cell) },
  });
}
