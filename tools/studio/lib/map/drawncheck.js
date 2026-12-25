/** What can't work with drawn lines and paths, in plain words: for `checkMap`. */

import { climbsOf, layOf } from "./drawnclimbs.js";
import { courseFor } from "./drawncourse.js";
import { DRAWN, builtPieces } from "./drawn.js";
import { PAVED } from "./drawnwater.js";
import { linesOf } from "./drawnrules.js";
import { area } from "./model.js";
import { surfaceOf } from "./surface.js";

/** As in `walkgrid.js`, which asks this file and so can't be asked for it. */
const [WATER, STEEP] = [2, 3];
/** So far one may walk round something that stands on a path. */
const ROUND = 7;

/**
 * @param {import("./walkgrid.js").WalkGrid} grid
 * @param {(severity: string, where: string, message: string, cell?: [number, number]) => void} say
 */
export function checkDrawn(map, kit, grid, say) {
  const a = area(map);
  const outside = (course) => course.box.x1 < a.x0 || course.box.x0 > a.x1 || course.box.z1 < a.z0 || course.box.z0 > a.z1;
  const cellOf = ({ x, z }) => [Math.floor(x), Math.floor(z)];
  for (const [id, line] of linesOf(map, kit)) {
    const name = line.thing.name || `the ${DRAWN[line.kind].name.toLowerCase()}`;
    const warn = (message, at) => say("warning", `drawn:${id}`, message, cellOf(at));
    const [x, z] = line.thing.points[0];
    if (line.course.empty) {
      warn(`${name} is only a dot, so nothing stands there: pull it longer or take it away`, { x, z });
      continue;
    }
    if (outside(line.course)) {
      warn(`${name} lies outside the map`, { x, z });
      continue;
    }
    if (!line.standing().length) warn(line.openings.length ? `nothing is left of ${name}: a path takes all of it` : `nothing is seen of ${name}: it lies on another one, inside a wall or in water`, line.course.at(line.course.long / 2));
    for (const o of line.openings) {
      if (o.as === "closed" || o.beyond) continue;
      if (o.wanted && o.wanted !== o.as) warn(`${name} bends too much here for ${o.wanted === "arch" ? "an arch" : "a gate"}, so it's left open: make it straighter where the path leads through`, o);
      const [cx, cz] = cellOf(o);
      if (grid.index(cx, cz) >= 0 && !someFree(grid, o, o.width / 2)) warn(`nobody gets through ${name} here: something stands in the opening`, o);
    }
  }
  const { spans } = builtPieces(map, kit);
  const { missed } = climbsOf(map);
  for (const road of map.roads ?? []) {
    const warn = (message, at) => say("warning", `roads:${road.id}`, message, cellOf(at));
    const steep = missed.filter(({ by }) => by === road.id);
    const name = road.name || "the path";
    // Only the first one is said, as for whatever else stops people on it.
    if (steep.length) warn(`${name} has no room for ${PAVED.has(road.ground) ? "stairs" : "a ramp"} here: the ground rises by ${(Math.round(steep[0].rise * 10) / 10).toString()}. Let it begin farther from the edge`, steep[0]);
    else checkRoad(map, grid, road, spans?.get(road.id) ?? [], warn, outside);
  }
}

/** Whether a cell is free within `reach` of a place. @returns {[number, number] | null} the nearest one */
function someFree(grid, { x, z }, reach) {
  let best = null;
  let least = Math.max(reach, 0.75);
  for (let cz = Math.floor(z - least); cz <= z + least; cz++) for (let cx = Math.floor(x - least); cx <= x + least; cx++) {
    const far = Math.hypot(cx + 0.5 - x, cz + 0.5 - z);
    if (far <= least && grid.isFree(cx, cz)) [best, least] = [[cx, cz], far];
  }
  return best;
}

/** A path should be walkable from one end to the other, over its bridges. Only the first place where it isn't is said. */
function checkRoad(map, grid, road, spans, warn, outside) {
  const name = road.name || "the path";
  const course = courseFor(road);
  if (outside(course)) return warn(`${name} lies outside the map`, { x: road.points[0][0], z: road.points[0][1] });
  if (course.empty) return undefined;
  let last = null;
  for (const place of layOf(map, road).places(1)) {
    const over = spans.flatMap((one) => [0, course.closed ? course.long : 0].map((round) => ({ ...one, t: (place.s + round - one.from) / (one.to - one.from) }))).find(({ t }) => t >= 0 && t <= 1);
    const p = over ? { x: over.a[0] + (over.b[0] - over.a[0]) * over.t, z: over.a[1] + (over.b[1] - over.a[1]) * over.t } : place;
    // Beyond the map nobody walks anyway.
    if (grid.index(...[p.x, p.z].map(Math.floor)) < 0) {
      last = null;
      continue;
    }
    const free = someFree(grid, p, road.width / 2);
    if (!free) {
      const why = grid.why[grid.index(Math.floor(p.x), Math.floor(p.z))];
      return warn(why === WATER ? `${name} leads into water here, and no bridge fits: let it begin and end on dry ground, or make its way over the water shorter` : why === STEEP ? `${name} is too steep to walk here: it needs a ramp or stairs` : `something blocks ${name} here`, p);
    }
    // `leads` asks for a way to somewhere else.
    if (last && String(last) !== String(free) && !grid.leads(last, free, ROUND)) {
      const step = Math.abs(grid.height(...last) - grid.height(...free)) > map.max_step;
      const across = [last, free].some(([x, z]) => surfaceOf(map).thingAt(x + 0.5, z + 0.5)?.list === "raised");
      if (step && across) return warn(`a raised path lies across ${name} here`, p);
      return warn(step ? `nobody can walk along ${name} here: it needs a ramp or stairs` : `something blocks ${name} here`, p);
    }
    last = free;
  }
  return undefined;
}
