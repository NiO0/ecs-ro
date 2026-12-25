/**
 * Lays drawn paths over the paint: `surface.js` asks for it whenever the ground is worked out anew. The map's own paint stays as it is, so a path can be
 * moved and taken away again. The picture of the ground is painted from what comes out, so a path gets the same soft edge as a painted one.
 */

import { layOf } from "./drawnclimbs.js";
import { SUB, area } from "./model.js";

/** A path goes so far into the water: it isn't seen to end at the very edge of it. */
const WADES = 0.06;

/** The quarter cells a path covers, by road: only one that has changed is worked out again. */
const covered = new WeakMap();

/** @param {import("./drawnclimbs.js").Lay} lay the places it leads through */
function quartersOf(road, a, lay) {
  const key = `${a.x0} ${a.z0} ${a.w} ${a.d} ${lay.sign}`;
  const had = covered.get(road);
  if (had?.key === key) return had;
  const r = road.width / 2;
  const width = a.w * SUB;
  const tall = a.d * SUB;
  const marked = new Set();
  const seen = { x0: Infinity, z0: Infinity, x1: -Infinity, z1: -Infinity };
  // Discs along it, so close that their edges are one line.
  for (const { x, z } of lay.places(0.125)) {
    const [px, pz] = [(x - a.x0) * SUB - 0.5, (z - a.z0) * SUB - 0.5];
    const reach = r * SUB;
    for (let j = Math.max(0, Math.ceil(pz - reach)); j <= Math.min(tall - 1, pz + reach); j++) {
      const wide = Math.sqrt(reach * reach - (j - pz) ** 2);
      for (let i = Math.max(0, Math.ceil(px - wide)); i <= Math.min(width - 1, px + wide); i++) marked.add(j * width + i);
    }
    seen.x0 = Math.min(seen.x0, Math.floor(x - r));
    seen.z0 = Math.min(seen.z0, Math.floor(z - r));
    seen.x1 = Math.max(seen.x1, Math.ceil(x + r));
    seen.z1 = Math.max(seen.z1, Math.ceil(z + r));
  }
  const quarters = Uint32Array.from(marked);
  const out = { key, quarters, cells: quarters.map((q) => Math.floor(q / width / SUB) * a.w + Math.floor((q % width) / SUB)), box: seen };
  covered.set(road, out);
  return out;
}

/**
 * Lays paths over a surface's paint; the later ones over the earlier. Where water stands over the ground there's no path: a bridge leads over it.
 * @param {import("./surface.js").Surface} surface @param {import("./drawn.js").Road[]} roads
 */
export function layRoads(surface, roads) {
  for (const road of roads) {
    if (!road.points.length) continue;
    if (surface.paint === surface.basePaint) {
      surface.paint = surface.basePaint.slice();
      surface.grounds = [...surface.grounds];
    }
    let value = surface.grounds.indexOf(road.ground);
    if (value < 0) value = surface.grounds.push(road.ground) - 1;
    const { quarters, cells, box } = quartersOf(road, area(surface.map), layOf(surface.map, road));
    const { paint, map: { wet, water } } = surface;
    const { w } = surface.area;
    for (let k = 0; k < quarters.length; k++) {
      const [q, cell] = [quarters[k], cells[k]];
      if (wet[cell] && water.length) {
        const [i, j] = [q % (w * SUB), Math.floor(q / (w * SUB))];
        if (surface.heightIn(cell, ((i % SUB) + 0.5) / SUB, ((j % SUB) + 0.5) / SUB) < water[wet[cell] - 1].level - WADES) continue;
      }
      paint[q] = value;
    }
    surface.boxes.set(road.id, box);
  }
}
