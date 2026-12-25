/**
 * Drawn things that answer each other: fences, walls and hedges that are one line each, and paths on the ground. DRAWN.md is the plan and
 * the contract with whoever draws them.
 *
 *     const { drawn, dirty } = addDrawn(map, { kind: "fence", points: simplify(trail) });
 *     addRoad(map, { points: [[-8, 0], [8, 1]], width: 3, ground: "dirt" });      // the fence has a gate now
 *     openingsOf(map, kit, drawn.id);                                             // [{x, z, width: 3, as: "gate", by: "roads path1"}]
 *     chooseOpening(map, drawn.id, { x, z }, "open");
 *
 * The map keeps only what was drawn. What comes of it (posts, gates, gaps) is worked out by `drawnrules.js` whenever it's asked for, built by
 * `drawnmesh.js`, and paths are laid over the paint by `drawnroads.js`. `drawncourse.js` knows the way a line takes.
 */

import { courseFor } from "./drawncourse.js";
import { partsOfLine } from "./drawnmesh.js";
import { linesOf } from "./drawnrules.js";
import { dirty, mergeDirty } from "./dirty.js";
import { freshId } from "./model.js";
import { clamp } from "./shapes.js";

export { courseOf, simplify } from "./drawncourse.js";

/** @typedef {import("./dirty.js").Dirty} Dirty */
/** @typedef {"gate" | "open" | "arch" | "closed"} As */
/**
 * @typedef {object} Drawn a fence, wall or hedge
 * @property {string} id
 * @property {string} name
 * @property {string} kind one of {@link DRAWN}
 * @property {[number, number][]} points its course goes through them as a smooth curve; two in a row at the same place make a sharp corner
 * @property {boolean} closed all the way round
 * @property {number} height times its usual height
 * @property {{x: number, z: number, as: As}[]} choices what the person made of an opening. Holds for the opening nearest to it
 */
/**
 * @typedef {object} Road a path on the ground. Lies over the map's paint and never changes it
 * @property {string} id
 * @property {string} name
 * @property {[number, number][]} points
 * @property {boolean} closed
 * @property {number} width in cells
 * @property {string} ground one of the kit's grounds
 */

/**
 * What can be drawn. `piece`: a piece of the kit that looks like it, for a picture. `tall` and `thick`: its size at height 1. `even`: it is an even number of
 * cells wide, so straight ones run over the grid's crossings (`simplify`'s `crossings`).
 */
export const DRAWN = {
  fence: { name: "Fence", piece: "fence_4", tall: 1.35, thick: 0.28, even: false },
  palisade: { name: "Palisade", piece: "palisade_4", tall: 3, thick: 0.6, even: false },
  low_wall: { name: "Garden wall", piece: "low_wall_4", tall: 1.3, thick: 0.8, even: false },
  hedge: { name: "Hedge", piece: "hedge_4", tall: 1.3, thick: 1, even: false },
  hedge_roses: { name: "Hedge with roses", piece: "hedge_roses_4", tall: 1.3, thick: 1, even: false },
  hedge_violet: { name: "Hedge with violets", piece: "hedge_violet_4", tall: 1.3, thick: 1, even: false },
  castle_wall: { name: "Castle wall", piece: "castle_wall_4", tall: 6.6, thick: 2, even: true },
  castle_wall_low: { name: "Low castle wall", piece: "castle_wall_low_4", tall: 4.2, thick: 2, even: true },
};
/** What a path can be: how wide a new one is, how narrow and wide it can get, and the grounds that look like one. */
export const ROAD = { width: 3, min: 1, max: 8, ground: "dirt", grounds: ["dirt", "cobble", "paving", "sand", "mud", "planks"] };
/** What an opening can be. */
export const AS = ["gate", "open", "arch", "closed"];
const HEIGHT = { min: 0.6, max: 2 };

const hundredth = (v) => Math.round(v * 100) / 100 + 0;
const pointOf = (p) => (Array.isArray(p) ? [hundredth(p[0]), hundredth(p[1])] : [hundredth(p.x), hundredth(p.z)]);

/** A drawn line with everything it needs, from whatever a file or a tool says. @returns {Drawn} */
export function tidyDrawn(raw) {
  return {
    id: raw.id, name: raw.name ?? "", kind: raw.kind in DRAWN ? raw.kind : "fence", points: (raw.points ?? []).map(pointOf), closed: Boolean(raw.closed),
    height: hundredth(clamp(Number(raw.height) || 1, HEIGHT.min, HEIGHT.max)),
    choices: (raw.choices ?? []).filter((c) => AS.includes(c?.as) && Number.isFinite(c.x) && Number.isFinite(c.z)).map(({ x, z, as }) => ({ x: hundredth(x), z: hundredth(z), as })),
  };
}

/** @returns {Road} */
export const tidyRoad = (raw) => ({
  id: raw.id, name: raw.name ?? "", points: (raw.points ?? []).map(pointOf), closed: Boolean(raw.closed),
  width: hundredth(clamp(Number(raw.width) || ROAD.width, ROAD.min, ROAD.max)), ground: raw.ground ?? ROAD.ground,
});

/** What's wrong with a line or path of a file, in plain words, or `null`. */
export function wrongWith(list, raw) {
  const what = `the ${list === "roads" ? "path" : "drawn line"} ${JSON.stringify(raw?.id ?? null)}`;
  const place = (p) => (Array.isArray(p) ? p.length >= 2 && p.slice(0, 2).every(Number.isFinite) : Number.isFinite(p?.x) && Number.isFinite(p?.z));
  if (typeof raw?.id !== "string" || !raw.id || !Array.isArray(raw.points) || !raw.points.length || !raw.points.every(place)) return `${what} needs an id, and points as [x, z]`;
  if (list === "drawn" && !(raw.kind in DRAWN)) return `${what} is of a kind this builder doesn't know: ${JSON.stringify(raw.kind ?? null)}. It knows ${Object.keys(DRAWN).join(", ")}`;
  if (raw.choices !== undefined && !Array.isArray(raw.choices)) return `the choices of ${what} should be a list`;
  return null;
}

// ---------------------------------------------------------------- changing them

const TIDY = { drawn: tidyDrawn, roads: tidyRoad };
const PREFIX = { drawn: "line", roads: "path" };

/** The cells a thing reaches, as a Dirty. */
export function reachOf(list, thing) {
  if (!thing?.points.length) return null;
  const { box } = courseFor(thing);
  const far = (list === "roads" ? thing.width : DRAWN[thing.kind].thick) / 2 + 1.5;
  const [x0, z0, x1, z1] = [Math.floor(box.x0 - far), Math.floor(box.z0 - far), Math.ceil(box.x1 + far), Math.ceil(box.z1 + far)];
  return list === "roads" ? dirty(x0, z0, x1, z1, "drawn", "roads") : dirty(x0, z0, x1, z1, "drawn");
}

/** Puts `next` in the place of a thing (or at the end), or takes it away. @returns {Dirty | null} */
function put(map, list, id, next) {
  map[list] ??= [];
  const at = map[list].findIndex((t) => t.id === id);
  const old = map[list][at];
  if (!old && !next) return null;
  if (old && next && JSON.stringify(old) === JSON.stringify(next)) return null;
  const places = placesOfChoices(map);
  // A new list, so that whoever still holds the old one has what was there.
  map[list] = !next ? map[list].filter((t) => t !== old) : old ? map[list].with(at, next) : [...map[list], next];
  const moved = followChoices(map, places);
  return mergeDirty(reachOf(list, old), reachOf(list, next), ...moved);
}

/**
 * Where the openings are that somebody has made a choice for, as far as that is known already.
 * @returns {{id: string, choice: number, count: number, as: As, by: string}[]}
 */
function placesOfChoices(map) {
  const out = [];
  if (!map.drawn?.some((d) => d.choices.length)) return out;
  for (const line of linesOf(map).values()) {
    for (const o of line.openings) if (o.chosen !== null) out.push({ id: line.id, choice: o.chosen, count: line.thing.choices.length, as: o.wanted, by: o.by });
  }
  return out;
}

/** A choice goes along with its opening when the path or the fence is moved, however far. @returns {(Dirty | null)[]} */
function followChoices(map, places) {
  if (!places.length) return [];
  const lines = linesOf(map);
  const out = [];
  for (const { id, choice, count, as, by } of places) {
    const at = map.drawn.findIndex((d) => d.id === id);
    const line = lines.get(id);
    const thing = map.drawn[at];
    const old = thing?.choices[choice];
    // Somebody is choosing right now.
    if (!old || !line || thing.choices.length !== count || old.as !== as) continue;
    let best = null;
    for (const o of line.openings) if (o.by === by && (!best || Math.hypot(o.x - old.x, o.z - old.z) < Math.hypot(best.x - old.x, best.z - old.z))) best = o;
    if (!best || (Math.abs(old.x - best.x) < 0.006 && Math.abs(old.z - best.z) < 0.006)) continue;
    const next = { ...thing, choices: thing.choices.with(choice, { ...old, x: hundredth(best.x), z: hundredth(best.z) }) };
    map.drawn = map.drawn.with(at, next);
    out.push(reachOf("drawn", next));
  }
  return out;
}

const add = (map, list, fields) => {
  const made = TIDY[list]({ ...fields, id: freshId(map[list] ?? [], PREFIX[list]) });
  return { made, dirty: put(map, list, made.id, made) };
};
const update = (map, list, id, fields) => {
  const old = map[list]?.find((t) => t.id === id);
  return old ? put(map, list, id, TIDY[list]({ ...old, ...fields, id })) : null;
};

/** Adds a line. @param {Partial<Drawn> & {kind: string, points: [number, number][]}} fields @returns {{drawn: Drawn, dirty: Dirty}} */
export function addDrawn(map, fields) {
  const { made, dirty: changed } = add(map, "drawn", fields);
  return { drawn: made, dirty: changed };
}
/** Changes any of a line's fields. @returns {Dirty | null} `null`: nothing changed */
export const updateDrawn = (map, id, fields) => update(map, "drawn", id, fields);
/** @returns {Dirty | null} */
export const removeDrawn = (map, id) => put(map, "drawn", id, null);

/** Adds a path. @param {Partial<Road> & {points: [number, number][]}} fields @returns {{road: Road, dirty: Dirty}} */
export function addRoad(map, fields) {
  const { made, dirty: changed } = add(map, "roads", fields);
  return { road: made, dirty: changed };
}
/** @returns {Dirty | null} */
export const updateRoad = (map, id, fields) => update(map, "roads", id, fields);
/** @returns {Dirty | null} */
export const removeRoad = (map, id) => put(map, "roads", id, null);

/**
 * Moves, turns or mirrors a whole line or path, with the choices made for its openings.
 * @param {"drawn" | "roads"} list @param {(p: [number, number]) => [number, number]} to
 * @returns {Dirty | null}
 */
export function moveDrawn(map, list, id, to) {
  const old = map[list]?.find((t) => t.id === id);
  if (!old) return null;
  const choices = old.choices?.map((c) => {
    const [x, z] = to([c.x, c.z]);
    return { ...c, x, z };
  });
  return update(map, list, id, { points: old.points.map(to), ...(choices ? { choices } : {}) });
}

/** What's left of a line that is cut lies within so much of where it was; for that each new end gets up to so many points more. */
const STAYS = { within: 0.05, points: 6 };

const pointsOf = (all) => all.flatMap(({ x, z, sharp }) => (sharp ? [[x, z], [x, z]] : [[x, z]]));

/** The points of the part of a course between two lengths: its own points there, and new ones at the ends. */
function pointsBetween(thing, from, to) {
  const course = courseFor(thing);
  const n = course.knots.length;
  const inner = [];
  // A closed line may go on over its beginning.
  for (let round = 0; round < (course.closed ? 2 : 1); round++) {
    course.knots.forEach((k, i) => {
      const s = course.stops[i] + round * course.long;
      if (s > from + 0.3 && s < to - 0.3) inner.push({ x: k.x, z: k.z, sharp: k.sharp && (course.closed || (i > 0 && i < n - 1)), s });
    });
  }
  const all = [...inner, ...[from, to].map((s) => ({ ...course.at(s, s === to ? -1 : 1), sharp: false, s }))].sort((a, b) => a.s - b.s);
  return pointsOf(keptOn(course, keptOn(course, all, true), false));
}

/**
 * A curve depends on the points next to it, and beyond a new end those are gone now. One more point half way between two, where it would leave
 * its old way most, keeps it there. It's looked at only as far as the second point behind the last new one: from there on nothing has changed.
 * @param {boolean} atStart which end
 */
function keptOn(course, all, atStart) {
  let best = { most: Infinity, all };
  let reach = 2;
  for (let n = 0; ; n++) {
    const [lo, hi] = atStart ? [0, Math.min(reach, all.length - 1)] : [Math.max(0, all.length - 1 - reach), all.length - 1];
    const skipped = Math.max(0, lo - 2);
    const now = courseFor({ points: pointsOf(all.slice(skipped, hi + 3)), closed: false });
    const old = [];
    const steps = Math.max(1, Math.ceil((all[hi].s - all[lo].s) / 0.25));
    for (let k = 0; k <= steps; k++) old.push(course.at(all[lo].s + ((all[hi].s - all[lo].s) * k) / steps));
    let [most, at] = [0, 0];
    for (const { x, z, s } of now.places(0.5)) {
      if (s < now.stops[lo - skipped] || s > now.stops[hi - skipped]) continue;
      let far = Infinity;
      for (let k = 0; k < steps; k++) {
        const [p, q] = [old[k], old[k + 1]];
        const [rx, rz] = [q.x - p.x, q.z - p.z];
        const u = clamp(((x - p.x) * rx + (z - p.z) * rz) / Math.max(1e-9, rx * rx + rz * rz), 0, 1);
        far = Math.min(far, Math.hypot(x - p.x - rx * u, z - p.z - rz * u));
      }
      if (far > most) [most, at] = [far, s];
    }
    if (most < best.most - 0.01) best = { most, all };
    if (most < STAYS.within || n === STAYS.points) return best.all;
    let i = lo + 1;
    while (i < hi && now.stops[i - skipped] < at) i++;
    // Between two that are near each other already it's their neighbours that pull it aside.
    const long = (k) => (k > lo && k <= hi ? all[k].s - all[k - 1].s : 0);
    if (long(i) < 1.5) i = long(i - 1) > long(i + 1) ? i - 1 : i + 1;
    if (long(i) < 1) return best.all;
    const s = (all[i - 1].s + all[i].s) / 2;
    all = all.toSpliced(i, 0, { ...course.at(s), sharp: false, s });
    reach = Math.max(reach + 1, (atStart ? i : all.length - 1 - i) + 2);
  }
}

/** Shorter leftovers than this are taken away too. */
const SCRAP = 0.5;

function cut(map, list, id, from, to) {
  const old = map[list]?.find((t) => t.id === id);
  if (!old) return { left: null, right: null, dirty: null };
  const course = courseFor(old);
  const long = course.long;
  /** What was chosen for the openings between two lengths. */
  const chosen = (a, b) => {
    if (list === "roads") return {};
    const isIn = ({ x, z }) => {
      const { s } = course.near(x, z);
      return [s, s + long].some((v, round) => (!round || course.closed) && v >= a && v <= b);
    };
    return { choices: old.choices.filter(isIn) };
  };
  if (from > to && !course.closed) [from, to] = [to, from];
  if (course.closed) {
    if (to < from) to += long;
    if (to - from >= long - SCRAP) return { left: null, right: null, dirty: put(map, list, id, null) };
    const changed = update(map, list, id, { points: pointsBetween(old, to % long, (to % long) + long - (to - from)), closed: false, ...chosen(to % long, (to % long) + long - (to - from)) });
    return { left: map[list].find((t) => t.id === id), right: null, dirty: changed };
  }
  [from, to] = [Math.max(0, from), Math.min(long, to)];
  const [left, right] = [from > SCRAP ? pointsBetween(old, 0, from) : null, to < long - SCRAP ? pointsBetween(old, to, long) : null];
  if (!left && !right) return { left: null, right: null, dirty: put(map, list, id, null) };
  const changed = update(map, list, id, { points: left ?? right, closed: false, ...(left ? chosen(0, from) : chosen(to, long)) });
  const own = map[list].find((t) => t.id === id);
  if (!left || !right) return { left: left ? own : null, right: left ? null : own, dirty: changed };
  const { id: _, ...rest } = old;
  const { made, dirty: more } = add(map, list, { ...rest, points: right, closed: false, ...chosen(to, long) });
  return { left: own, right: made, dirty: mergeDirty(changed, more) };
}

/**
 * Takes a part out of a line, between two lengths along it.
 * @returns {{left: Drawn | null, right: Drawn | null, dirty: Dirty | null}} what is left on both sides; a closed line becomes one open one, `left`
 */
export const cutDrawn = (map, id, from, to) => cut(map, "drawn", id, from, to);
/** The same for a path. @returns {{left: Road | null, right: Road | null, dirty: Dirty | null}} */
export const cutRoad = (map, id, from, to) => cut(map, "roads", id, from, to);

/** So near each other two ends are one place. */
const TOUCH = 1.5;

function join(map, list, a, b) {
  const [one, two] = [a, b].map((id) => map[list]?.find((t) => t.id === id));
  if (!one || !two) return null;
  if (one === two) {
    const changed = update(map, list, a, { closed: true });
    return changed && { thing: map[list].find((t) => t.id === a), dirty: changed };
  }
  const ends = (t) => [t.points[0], t.points.at(-1)];
  let best = null;
  for (const [i, p] of ends(one).entries()) for (const [j, q] of ends(two).entries()) {
    const far = Math.hypot(p[0] - q[0], p[1] - q[1]);
    if (!best || far < best.far) best = { far, i, j };
  }
  // The first one ends where the second begins.
  const first = best.i === 1 ? one.points : [...one.points].reverse();
  const second = best.j === 0 ? two.points : [...two.points].reverse();
  let points;
  if (best.far > TOUCH) points = [...first, ...second];
  else {
    const [p, q] = [first.at(-1), second[0]];
    const middle = [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
    // Where they meet at an angle stays a corner.
    const way = (thing, from, end) => {
      const course = courseFor(thing);
      const { dx, dz } = course.at(end ? course.long : 0, end ? -1 : 1);
      return from ? [dx, dz] : [-dx, -dz];
    };
    const [u, v] = [way(one, best.i === 1, best.i === 1), way(two, best.j === 0, best.j === 1)];
    const sharp = u[0] * v[0] + u[1] * v[1] < 0.7;
    points = [...first.slice(0, -1), middle, ...(sharp ? [[...middle]] : []), ...second.slice(1)];
  }
  const fields = { points, ...(list === "drawn" ? { choices: [...one.choices, ...two.choices] } : {}) };
  // Backwards, if that is how the second one ran: the first keeps its own way.
  if (best.i === 0) points.reverse();
  const gone = put(map, list, b, null);
  const changed = update(map, list, a, fields);
  return { thing: map[list].find((t) => t.id === a), dirty: mergeDirty(gone, changed) };
}

/** Makes one line of two whose ends meet, or closes one with itself. The first one stays what it is. @returns {{drawn: Drawn, dirty: Dirty} | null} */
export function joinDrawn(map, a, b) {
  const done = join(map, "drawn", a, b);
  return done && { drawn: done.thing, dirty: done.dirty };
}
/** @returns {{road: Road, dirty: Dirty} | null} */
export function joinRoads(map, a, b) {
  const done = join(map, "roads", a, b);
  return done && { road: done.thing, dirty: done.dirty };
}

// ---------------------------------------------------------------- finding them

/**
 * The line or path nearest to a place.
 * @param {number} reach how far away it may be, from the side of a path or the face of a wall
 * @returns {null | {list: "drawn" | "roads", id: string, s: number, x: number, z: number, point?: number, end?: "start" | "end"}} `s`, `x`, `z`: the
 *   nearest place on its course. `point`: which of its points is within reach; `end`: that is one of its ends
 */
export function nearestDrawn(map, x, z, reach) {
  let best = null;
  for (const list of ["drawn", "roads"]) {
    for (const thing of map[list] ?? []) {
      if (!thing.points.length) continue;
      const course = courseFor(thing);
      const half = (list === "roads" ? thing.width : DRAWN[thing.kind].thick) / 2;
      const { box } = course;
      if (x < box.x0 - half - reach || x > box.x1 + half + reach || z < box.z0 - half - reach || z > box.z1 + half + reach) continue;
      const near = course.near(x, z);
      let far = Math.max(0, near.distance - half);
      if (far > reach) continue;
      // Who points close to a fence that stands on a path means the fence.
      if (list === "roads") far = Math.max(far, reach / 2);
      if (best && far >= best.far - 1e-6) continue;
      best = { far, list, thing, course, near };
    }
  }
  if (!best) return null;
  const { list, thing, course, near } = best;
  const out = { list, id: thing.id, s: near.s, x: near.x, z: near.z };
  let closest = reach;
  thing.points.forEach(([px, pz], i) => {
    const far = Math.hypot(px - x, pz - z);
    if (far < closest - 1e-9) [closest, out.point] = [far, i];
  });
  if (out.point !== undefined && !course.closed) {
    if (out.point === 0) out.end = "start";
    else if (out.point === thing.points.length - 1) out.end = "end";
  }
  return out;
}

// ---------------------------------------------------------------- what comes of them

/**
 * The openings of a line: where a path leads through it.
 * @param {import("./kit.js").Kit} kit
 * @returns {{x: number, z: number, s: number, dir: [number, number], width: number, as: As, by: string, choice: boolean, can: As[]}[]} `dir`: along the line. `by`:
 *   what leads through, "roads path2", "raised raised1", "ramps ramp1" or "paint". `choice`: a person decided what it is. `can`: what it can be made
 */
export function openingsOf(map, kit, id) {
  const line = linesOf(map, kit).get(id);
  return (line?.openings ?? []).map(({ x, z, s, dir, width, as, by, chosen, can }) => ({ x, z, s, dir: [...dir], width, as, by, choice: chosen !== null, can: [...can] }));
}

/**
 * Says what an opening shall be, whatever the rules say.
 * @param {{x: number, z: number}} place the opening nearest to it counts @param {As | null} as `null`: as the rules say
 * @returns {Dirty | null}
 */
export function chooseOpening(map, id, { x, z }, as) {
  const thing = map.drawn?.find((d) => d.id === id);
  const line = linesOf(map).get(id);
  if (!thing || !line) return null;
  let best = null;
  for (const o of line.openings) if (!best || Math.hypot(o.x - x, o.z - z) < Math.hypot(best.x - x, best.z - z)) best = o;
  if (!best) return null;
  const others = thing.choices.filter((_, i) => i !== best.chosen);
  return update(map, "drawn", id, { choices: as ? [...others, { x: best.x, z: best.z, as }] : others });
}

/**
 * What a line looks like.
 * @returns {import("./mesh.js").Part[][]} a list of parts for each stretch: an object of its own in the level, so that only what hides the player fades.
 *   Every part has `stretch`, its number; those of a gate, gap or arch have `opening: {x, z}`
 */
export function drawnParts(map, kit, id) {
  const line = linesOf(map, kit).get(id);
  return line ? partsOfLine(map, line) : [];
}

/** The bridges, gates and stairs that the rules add, as pieces that can't be changed. `by` says what each is there for. */
export const builtPieces = (map, kit) => linesOf(map, kit).built;
