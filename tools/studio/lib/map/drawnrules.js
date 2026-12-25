/**
 * What comes of the lines on a map: where a path leads through one, what stands there, and which cells are blocked.
 *
 *     const line = linesOf(map, kit).get("line1");
 *     line.openings      // where paths lead through, in the order along the line
 *     line.runs          // what is left of it between them
 *     line.cells         // the cells nobody walks on
 *
 * It is worked out from the map alone, the strong lines (castle walls) before the weak ones (fences), and for each in this order: where something stronger
 * stands in its way (`drawnbodies.js`) or water does (`drawnwater.js`), where it meets others of its family (`drawnmeets.js`), which paths cross it, how wide the opening has to be, what
 * the person chose for it, how it gets out of the way of corners and ends, and which ones become one. The same map always gives the same result, and
 * nothing of it is saved. No rule asks what was there a moment ago; each has one clear limit, so nothing jumps to and fro while something is moved.
 *
 * `drawnmesh.js` builds what is found here.
 */

import { FAMILIES, bodiesOfPieces, bodyOfLine, bodyOfStairs, cutsIn, familyOf } from "./drawnbodies.js";
import { climbsOf, layOf } from "./drawnclimbs.js";
import { courseFor } from "./drawncourse.js";
import { FREE, REACH, SNAP, TAKEN, endAt, joinAtOpenings, joinLines, taller, tipsOf } from "./drawnmeets.js";
import { bridgesOf, depthsOf, watersOn } from "./drawnwater.js";
import { nearOn, wayOf } from "./drawnways.js";
import { changes } from "./dirty.js";
import { DRAWN, ROAD } from "./drawn.js";
import { SUB, area, groundHeight } from "./model.js";
import { halfWidth, routeOf } from "./raised.js";
import { clamp } from "./shapes.js";
import { surfaceOf } from "./surface.js";

/**
 * How each kind opens. `narrow`: for paths up to {@link NARROW} wide, `wide`: for the others. `spare`: room on both sides of the path. `least`: the
 * narrowest opening. `leg`: how much of the line what stands beside the opening takes up on each side.
 */
const FENCE = { narrow: "gate", wide: "open", spare: 0, least: 1.5, leg: { gate: 0, open: 0, arch: 1 } };
const GARDEN = { narrow: "open", wide: "arch", spare: 0, least: 1.5, leg: { gate: 1, open: 1, arch: 1 } };
const HEDGE = { ...GARDEN, leg: { gate: 0.3, open: 0.3, arch: 1 } };
const CASTLE = { narrow: "gate", wide: "gate", spare: 0.3, least: 2.4, leg: { gate: 1.5, open: 2.4, arch: 1.5 } };
export const OPENS = {
  fence: FENCE, palisade: { ...FENCE, leg: { gate: 1, open: 0.88, arch: 1 } }, low_wall: GARDEN, hedge: HEDGE, hedge_roses: HEDGE, hedge_violet: HEDGE,
  castle_wall: CASTLE, castle_wall_low: CASTLE,
};
/** Paths up to this wide get a gate one can close. */
const NARROW = 3;
/** Openings that would leave less than this between them are one. */
const APART = 1;
/** An opening keeps this far from corners and ends, or takes them with it. */
const CLEAR = 0.5;
/** It moves over by so much, for not having to take a corner or an end with it. */
const GIVE = 0.35;
/** A path that crosses at a flat angle needs more room, but not without end: the sine of the angle where that stops. */
const FLATTEST = 0.42;
/** A line that bends more than this within an opening has no straight place for a gate there. */
const BENT = 0.9;
/** A line that goes on at less than this (the cosine) from an opening's own way turns there. */
const STRAIGHT = 0.62;
const isRigid = ({ as }) => as === "gate" || as === "arch";
/** How far from an opening a choice still counts for it, beyond its half width. */
const CHOICE = 3;
/** So high a raised path stands over the ground beside it before a line ends at its walls. */
const LIFTED = 0.35;
/** Whether a path is painted with this ground: the same ones that a drawn path can have. */
const isPathGround = (id) => ROAD.grounds.includes(id);
const NOTHING = [];
const HAIR = 1e-6;
/** How a run ends at something stronger. */
const FACE = Object.freeze({ how: "face", opening: null, pose: null });
/** How it ends at water: with an end of its own. */
const SHORE = Object.freeze({ how: "free", opening: null, pose: null });
/** A run shorter than this isn't built, one that ends at something stronger not if it's shorter than the second, one at a shore the third. */
const SCRAP = [0.2, 0.5, 0.75];
const leastOf = (...joints) => SCRAP[joints.includes(SHORE) ? 2 : joints.includes(FACE) ? 1 : 0];

/**
 * @typedef {object} Opening
 * @property {number} x its middle
 * @property {number} z
 * @property {number} s its middle along the line
 * @property {[number, number]} dir along the line: from one side to the other
 * @property {number} width between its two sides
 * @property {string} as what stands there
 * @property {string[]} can what it can be made
 * @property {string} by what leads through
 * @property {number | null} chosen which of the line's `choices` decided it
 * @property {string | null} wanted what that choice says
 * @property {number} from where it begins and ends along the line; for a line that goes round, `to` may be more than its length
 * @property {number} to
 * @property {[number, number]} a its first side
 * @property {[number, number]} b
 * @property {[boolean, boolean]} turns whether the line goes another way there, as at a corner
 * @property {[[number, number], [number, number]]} ways how what stands beside it stands, on both sides: along `dir`, or as the line goes on if that turns there
 * @property {number} leg how far what stands beside it reaches
 * @property {boolean} lifted it stands on a raised path, higher than the line on both sides
 * @property {boolean} beyond it took an end of the line with it: nothing stands there
 */
/**
 * @typedef {object} Run a part of a line that stands there whole
 * @property {number} from
 * @property {number} to
 * @property {Joint} start
 * @property {Joint} end
 * @property {boolean} round it is all of a line that goes round
 */
/** @typedef {import("./drawnmeets.js").Joint} Joint how a run ends */

const known = new WeakMap();

/**
 * All lines of a map with what comes of them, by id.
 * @param {import("./kit.js").Kit} [kit] without one, the last one counts
 * @returns {Map<string, Line> & {built: import("./drawnwater.js").Built[]}} `built`: the bridges that paths need, see `drawnwater.js`
 */
export function linesOf(map, kit) {
  const had = known.get(map);
  if (had && had.any === changes.any && had.drawn === map.drawn && had.roads === map.roads && (!kit || had.kit === kit)) return had.lines;
  const lines = new Map();
  const from = kit ?? had?.kit;
  lines.built = map.roads?.length && from ? bridgesOf(map, from) : NOTHING;
  if (map.drawn?.length) {
    const ways = waysOf(map);
    const all = map.drawn.map((thing) => new Line(map, thing, ways));
    const done = new Map();
    const bodies = bodiesOfPieces(map, from, lines.built);
    bodies.push(...stairsIn(map));
    const deep = depthsOf(map);
    for (const [rank, family] of FAMILIES.entries()) {
      const own = all.filter((line) => line.family === family);
      if (!own.length) continue;
      const strong = bodies.filter((body) => body.rank <= rank);
      for (const line of own) line.cutBy(strong, deep);
      joinLines(own);
      for (const line of own) line.openings = line.settle(map);
      for (const line of own) joinAtOpenings(line);
      for (const line of own) {
        line.divide();
        // One that nothing happened to stays the same object, with all that was worked out from it.
        const before = had?.lines.get(line.id);
        const kept = before?.thing === line.thing && before.state === line.state ? before : line;
        done.set(kept.id, kept);
      }
      if (family !== FAMILIES.at(-1)) for (const { id } of own) bodies.push(done.get(id).body);
    }
    for (const { id } of map.drawn) lines.set(id, done.get(id));
  }
  known.set(map, { any: changes.any, drawn: map.drawn, roads: map.roads, kit: from, lines });
  return lines;
}

/** All stairs of stone: those that lie in the ground, made by paths or by hand, and those of raised paths. @returns {import("./drawnbodies.js").Body[]} */
export function stairsIn(map) {
  const own = [...(map.ramps ?? NOTHING), ...climbsOf(map)].filter((ramp) => ramp.kind === "stone" && ramp.climb === "stairs");
  if (map.raised?.length && map.terrain) {
    const { infos } = surfaceOf(map);
    for (const raised of map.raised) own.push(...stairsOfRaised(raised, infos.get(raised.id)));
  }
  return own.map(bodyOfStairs);
}

const raisedStairs = new WeakMap();

/** The stairs of a raised path, at its ends and on its way, as those in the ground: `from` is below. */
function stairsOfRaised(raised, info) {
  const found = [];
  const add = (x, z, ux, uz, width, long, below) => found.push({ from: [x + ux * below, z + uz * below], to: [x + ux * (below + long), z + uz * (below + long)], width });
  for (const which of ["start", "end"]) {
    const foot = info?.feet[which];
    if (!foot?.long || raised[which].kind !== "stairs") continue;
    // Where one comes down is half a step of the grid behind them.
    const slanted = Math.abs(foot.ux * foot.uz) > 0.01;
    add(foot.x, foot.z, -foot.ux, -foot.uz, halfWidth(raised.width, slanted) * 2, foot.long, slanted ? Math.SQRT1_2 / 2 : 0.5);
  }
  for (const { kind, climb } of info?.stretches ?? []) {
    if (kind !== "stairs") continue;
    const { x, z, ux, uz, t0, t1, y0, y1 } = climb;
    const width = halfWidth(raised.width, Math.abs(ux * uz) > 0.01) * 2;
    if (y0 <= y1) add(x, z, ux, uz, width, t1 - t0, t0);
    else add(x + ux * t1, z + uz * t1, -ux, -uz, width, t1 - t0, 0);
  }
  const sign = JSON.stringify(found);
  const had = raisedStairs.get(raised);
  if (had?.sign === sign) return had.found;
  raisedStairs.set(raised, { sign, found });
  return found;
}

// ---------------------------------------------------------------- the paths

const roadWays = new WeakMap();
const raisedWays = new WeakMap();
/** Where a line crosses a path: neither of them ever changes in place. */
const crossings = new WeakMap();

/** Everything that leads somewhere: drawn paths, raised ones and ramps. */
function waysOf(map) {
  const out = [];
  for (const road of map.roads ?? NOTHING) {
    const lay = layOf(map, road);
    let way = roadWays.get(road);
    if (way?.sign !== lay.sign) {
      const course = courseFor(road);
      if (course.empty) continue;
      way = Object.assign(wayOf(`roads ${road.id}`, lay.places(), road.width / 2, { closed: course.closed, beyond: road.width / 2 + 0.05 }), { sign: lay.sign });
      roadWays.set(road, way);
    }
    out.push(way);
  }
  if (!map.terrain) return out;
  const surface = map.raised?.length || map.ramps?.length ? surfaceOf(map) : null;
  for (const raised of map.raised ?? NOTHING) {
    const route = routeOf(raised);
    const { start, end } = surface.infos.get(raised.id)?.feet ?? {};
    // Its stairs belong to it.
    const places = [...(start?.long ? [start] : []), ...route, ...(end?.long ? [end] : [])];
    if (places.length < 2) continue;
    const sign = [start, end].map((foot) => (foot?.long ? `${foot.x} ${foot.z}` : "")).join();
    let way = raisedWays.get(raised);
    if (way?.sign !== sign) raisedWays.set(raised, (way = Object.assign(wayOf(`raised ${raised.id}`, places, raised.width / 2, { lifted: true, beyond: start?.long || end?.long ? raised.width / 2 + 0.05 : 0.3 }), { sign })));
    out.push(way);
  }
  for (const ramp of map.ramps ?? NOTHING) {
    const places = [ramp.from, ramp.to].map(([x, z]) => ({ x, z }));
    if (Math.hypot(places[0].x - places[1].x, places[0].z - places[1].z) <= 0.5) continue;
    if (!raisedWays.has(ramp)) raisedWays.set(ramp, wayOf(`ramps ${ramp.id}`, places, ramp.width / 2, { lifted: ramp.kind === "stone", beyond: 0.3 }));
    out.push(raisedWays.get(ramp));
  }
  return out;
}

// ---------------------------------------------------------------- a line

/** A line's own places, as a way. */
function ownWay(thing, course) {
  let way = ownWays.get(thing);
  if (!way) ownWays.set(thing, (way = wayOf("", course.empty ? [] : course.places(), DRAWN[thing.kind].thick / 2, { closed: course.closed })));
  return way;
}
const ownWays = new WeakMap();

export class Line {
  constructor(map, thing, ways) {
    this.id = thing.id;
    this.thing = thing;
    this.kind = thing.kind;
    this.family = familyOf(thing.kind);
    this.opens = OPENS[thing.kind];
    this.half = DRAWN[thing.kind].thick / 2;
    this.course = courseFor(thing);
    this.way = ownWay(thing, this.course);
    /** @type {Opening[]} */
    this.openings = NOTHING;
    /** @type {Run[]} */
    this.runs = [];
    this.hits = this.course.empty ? NOTHING : this.crossed(map, ways);
    // ---- what others make of it: see joinLines
    this.tips = tipsOf(this.course);
    [this.lo, this.hi] = [0, this.course.long];
    /** @type {Joint} */
    this.start = FREE;
    /** @type {Joint} */
    this.end = FREE;
    /** Where its ends come to the face of something stronger, as lengths along it. */
    this.faces = [null, null];
    /** Whether they stand at a shore. */
    this.shores = [false, false];
    this.cuts = [];
    this.splits = [];
    this.laps = [];
    this.arms = [];
    this.touches = new Set();
    this.sunk = 0;
  }

  /** Says where one of its ends is, and how it ends there. @param {0 | 1} end @param {Joint} joint */
  stop(end, s, joint) {
    if (end) [this.hi, this.end] = [s, joint];
    else [this.lo, this.start] = [s, joint];
  }

  /** The place at a length along it, or where it's joined if that is one of its ends. */
  point(s, side = 1) {
    if (this.start.pose && s <= this.lo + HAIR) return this.start.pose;
    if (this.end.pose && s >= this.hi - HAIR) return this.end.pose;
    return this.course.at(s, side);
  }

  /**
   * Finds where stronger things stand in its way. An end that comes near one goes on to it, and a bit that sticks out behind it is gone.
   * @param {import("./drawnbodies.js").Body[]} bodies @param {null | ((x: number, z: number) => number)} deep how deep the water is
   */
  cutBy(bodies, deep) {
    if (this.course.empty) return;
    const { closed, long } = this.course;
    const cuts = [];
    const found = bodies.flatMap((body) => cutsIn(this, body, REACH + 0.5).map(({ from, to, faces }) => {
      // Beside a wall of its own kind it is a little lower, or their tops would flicker.
      if (body.family === this.family) this.sunk = 1;
      return { from, to, faces, posts: body.posts, before: FACE, behind: FACE };
    }));
    if (deep) for (const { from, to } of watersOn(this, deep)) found.push({ from, to, faces: [from, to], before: SHORE, behind: SHORE });
    for (const cut of found.sort((a, b) => a.from - b.from)) {
      const last = cuts.at(-1);
      if (last && cut.from - last.to < leastOf(last.behind, cut.before, FACE)) {
        if (cut.to > last.to) [last.to, last.behind] = [cut.to, cut.behind];
        Object.assign(last, { faces: [last.faces[0], Math.max(last.faces[1], cut.faces[1])], posts: undefined });
      } else cuts.push(cut);
    }
    if (!closed) {
      while (cuts.length && cuts.at(-1).faces[0] >= long + REACH) cuts.pop();
      while (cuts.length && cuts[0].faces[1] <= -REACH) cuts.shift();
      const ends = (end, { from, to, posts, before, behind }) => {
        const s = end ? from : to;
        const joint = end ? before : behind;
        if (joint === SHORE) this.shores[end] = true;
        else this.faces[end] = s;
        this.stop(end, s, joint);
        if (!posts) return;
        // A fence that is a piece: it goes on to a post of that, or to its middle, with a post of its own.
        const p = this.course.at(s);
        const post = posts.find((q) => Math.hypot(q.x - p.x, q.z - p.z) <= SNAP);
        const [a, b] = [posts[0], posts.at(-1)];
        const [ax, az] = [b.x - a.x, b.z - a.z];
        const t = clamp(((p.x - a.x) * ax + (p.z - a.z) * az) / (ax * ax + az * az || 1), 0, 1);
        const place = post ?? { x: a.x + ax * t, z: a.z + az * t };
        const { s: there, pose } = endAt(this, end, place);
        const long = Math.hypot(ax, az) || 1;
        this.stop(end, there, { ...TAKEN, pose, ...(post ? {} : { how: "shared", post: { ...place, dx: ax / long, dz: az / long, of: taller(null, this.thing) } }) });
      };
      if (cuts.length && cuts.at(-1).faces[1] > long - REACH) ends(1, cuts.pop());
      if (cuts.length && cuts[0].faces[0] < REACH) ends(0, cuts.shift());
    }
    // Where it goes through one of those there is a post, and nothing else in its way.
    this.cuts = cuts.filter(({ from, to, posts }) => {
      if (!posts || to - from > 1) return true;
      const s = (from + to) / 2;
      const p = this.course.at(s);
      const there = posts.some((q) => Math.hypot(q.x - p.x, q.z - p.z) < 0.3);
      this.splits.push({ s, ...p, given: false, guests: [], partner: null, post: there ? null : { ...p, of: taller(null, this.thing) } });
      return false;
    });
  }

  /** All that its look and its cells depend on besides itself and the ground, as one text. */
  get state() {
    return (this.told ??= JSON.stringify([this.runs, this.openings, this.arms, this.sunk], (key, v) => (key === "opening" ? undefined : typeof v === "number" ? Math.round(v * 1e4) / 1e4 : v)));
  }

  /** The cells nobody walks on. */
  get cells() {
    return (this.blocked ??= this.course.empty ? NOTHING : this.block());
  }

  /** What others run into. */
  get body() {
    return (this.solid ??= bodyOfLine(this));
  }

  /** Where paths lead through: `{from, to, width, by, x, z}`, their edges along the line as they lie. An open line goes on a little at its ends. */
  crossed(map, ways) {
    const { box } = this.course;
    let known = crossings.get(this.thing);
    if (!known) crossings.set(this.thing, (known = new WeakMap()));
    const out = [];
    for (const way of ways) {
      const far = way.half + 0.5;
      if (way.box.x1 < box.x0 - far || way.box.x0 > box.x1 + far || way.box.z1 < box.z0 - far || way.box.z0 > box.z1 + far) continue;
      if (!known.has(way)) known.set(way, this.crossing(way));
      out.push(...known.get(way));
    }
    for (const hit of this.painted(map)) if (!out.some((o) => o.from < hit.to && o.to > hit.from)) out.push(hit);
    return out;
  }

  /** Where one path crosses it. */
  crossing(way) {
    const { half } = this;
    const { xs, zs, ss, blocks } = way;
    const out = [];
    // The line itself, and as far beyond its ends as the path is wide to a side: that much of it may stand on the path.
    const line = this.places(way.half);
    for (let i = 0; i + 1 < line.length; i++) {
      const [a, b] = [line[i], line[i + 1]];
      const [ux, uz] = [b.x - a.x, b.z - a.z];
      if (!ux && !uz) continue;
      const [x0, z0, x1, z1] = [Math.min(a.x, b.x) - HAIR, Math.min(a.z, b.z) - HAIR, Math.max(a.x, b.x) + HAIR, Math.max(a.z, b.z) + HAIR];
      for (const block of blocks) {
        if (block.x1 < x0 || block.x0 > x1 || block.z1 < z0 || block.z0 > z1) continue;
        for (let k = block.from; k < block.to; k++) {
          const [vx, vz] = [xs[k + 1] - xs[k], zs[k + 1] - zs[k]];
          const down = ux * vz - uz * vx;
          if (Math.abs(down) < 1e-12) continue;
          const [ox, oz] = [xs[k] - a.x, zs[k] - a.z];
          const t = (ox * vz - oz * vx) / down;
          const q = (ox * uz - oz * ux) / down;
          if (t < -HAIR || t > 1 + HAIR || q < -HAIR || q > 1 + HAIR) continue;
          const s = a.s + (b.s - a.s) * t;
          // Right where two of its short lines meet it is found twice.
          if (out.some((o) => Math.abs(o.s - s) < 0.05)) continue;
          const hit = this.reach(way, s, ss[k] + (ss[k + 1] - ss[k]) * q, half);
          out.push({ ...hit, s, by: way.by, width: way.width, x: a.x + ux * t, z: a.z + uz * t, lifted: way.lifted });
        }
      }
    }
    return out;
  }

  /** Its places every quarter of a cell, going on straight beyond both ends of an open one. */
  places(beyond) {
    const { course } = this;
    const own = course.places().map(({ x, z, s }) => ({ x, z, s }));
    if (course.closed) return own;
    const [a, b] = [-beyond, course.long + beyond].map((s) => ({ ...course.at(s), s }));
    return [a, ...own, b];
  }

  /** The part of the line that lies on a path which crosses it at `s`, both faces of the line included. */
  reach(way, s, t, half) {
    const { course } = this;
    const most = way.half / FLATTEST + half;
    const [near, far] = [t - most - way.half - 1, t + most + way.half + 1];
    const off = (at) => {
      const p = course.at(at);
      let least = nearOn(way, p.x, p.z, near, far).distance;
      if (half > 0.3) for (const o of [-half, half]) least = Math.min(least, nearOn(way, p.x - p.dz * o, p.z + p.dx * o, near, far).distance);
      return least - way.half;
    };
    /** Whether the line runs along the path at a place. A fence beside or on a path, lengthwise, isn't in anybody's way. */
    const along = (at, side) => {
      const p = course.at(at, side);
      const { dx, dz } = nearOn(way, p.x, p.z, near, far);
      return Math.abs(p.dx * dz - p.dz * dx) < FLATTEST;
    };
    const { corners, long, closed } = course;
    const edge = (sign) => {
      const step = 0.2;
      let [last, value] = [0, off(s)];
      let corner = Infinity;
      for (const c of corners) for (const round of closed ? [-long, 0, long] : [0]) {
        const d = (c + round - s) * sign;
        if (d >= 0 && d < corner && along(c + round, sign)) corner = d;
      }
      for (let d = step; ; d += step) {
        if (last >= way.half && along(s + sign * last, sign)) return last;
        const at = Math.min(d, most);
        if (at >= corner && value <= 0) return corner;
        const next = off(s + sign * at);
        if (next > 0) return value >= 0 ? last : last + ((at - last) * value) / (value - next);
        if (at === most) return most;
        [last, value] = [at, next];
      }
    };
    return { from: s - edge(-1), to: s + edge(1) };
  }

  /** Paths that are painted on the ground, if it's plain that one leads through: so wide as a path is, and going on on both sides. */
  painted(map) {
    if (!map.terrain) return NOTHING;
    const isPath = map.grounds.map(isPathGround);
    if (!isPath.some(Boolean)) return NOTHING;
    const a = area(map);
    const at = (x, z) => {
      const [i, j] = [Math.floor((x - a.x0) * SUB), Math.floor((z - a.z0) * SUB)];
      return i >= 0 && j >= 0 && i < a.w * SUB && j < a.d * SUB && isPath[map.paint[j * a.w * SUB + i]];
    };
    const { course } = this;
    const places = course.places(0.25);
    const out = [];
    for (let i = 0; i < places.length; i++) {
      if (!at(places[i].x, places[i].z)) continue;
      let k = i;
      while (k + 1 < places.length && at(places[k + 1].x, places[k + 1].z)) k++;
      const [from, to] = [places[i].s - 0.125, places[k].s + 0.125];
      const inside = (i > 0 || course.closed) && (k < places.length - 1 || course.closed);
      const middle = course.at((from + to) / 2);
      const width = inside && to - from <= (ROAD.max + 1) / FLATTEST ? leadsThrough(at, middle) : 0;
      if (width) out.push({ from, to, s: (from + to) / 2, by: "paint", width, x: middle.x, z: middle.z, lifted: false });
      i = k;
    }
    return out;
  }

  /** From where paths cross to openings: how wide, what stands there, and none too near to another, a corner or an end. @returns {Opening[]} */
  settle(map) {
    const { course, opens, thing, hits, lo, hi, cuts } = this;
    if (!hits.length || hi <= lo) return NOTHING;
    const { long, closed } = course;
    // A path that is all in what stands in its way (or as wide as that) needs no opening: the line stops there anyway.
    const within = (hit) => cuts.some((c) => (closed ? [-long, 0, long] : [0]).some((round) => hit.from > Math.min(...c.faces) + round - 0.3 && hit.to < Math.max(...c.faces) + round + 0.3));
    const wide = hits.filter((hit) => !within(hit)).map((hit) => {
      const spare = Math.max(opens.spare, (opens.least - (hit.to - hit.from)) / 2);
      return { ...hit, from: hit.from - spare, to: hit.to + spare };
    });
    if (closed) {
      for (const hit of wide) {
        const back = Math.floor(hit.from / long) * long;
        hit.from -= back;
        hit.to -= back;
      }
    }
    wide.sort((a, b) => a.from - b.from || a.to - b.to);
    // ---- those that would touch are one
    const merged = [];
    const take = (one, other) => {
      if (other.to > one.to) one.to = other.to;
      if (other.from < one.from) one.from = other.from;
      if (other.width > one.width) [one.by, one.width] = [other.by, other.width];
      one.lifted &&= other.lifted;
      one.many = true;
    };
    for (const hit of wide) {
      const last = merged.at(-1);
      if (last && hit.from - last.to < APART) take(last, hit);
      else merged.push({ ...hit });
    }
    while (closed && merged.length > 1 && merged[0].from + long - merged.at(-1).to < APART) {
      const first = merged.shift();
      take(merged.at(-1), { ...first, from: first.from + long, to: first.to + long });
    }
    // ---- corners and ends
    const corners = course.sharpStart ? [0, ...course.corners, long] : course.corners;
    // Posts that others come to, and the faces of what stands in its way, are places like corners.
    const posts = [...this.splits.map((p) => p.s), ...cuts.flatMap((c) => [c.from, c.to])];
    const out = [];
    for (const hit of merged) {
      let { from, to } = hit;
      let beyond = false;
      if (!closed) {
        if (to <= lo + 0.05 || from >= hi - 0.05) continue;
        if (from < lo - GIVE) [from, beyond] = [lo, true];
        else if (from < lo + CLEAR) from = lo;
        if (to > hi + GIVE) [to, beyond] = [hi, true];
        else if (to > hi - CLEAR) to = hi;
      }
      // In what stands in its way nothing has to open.
      for (const cut of cuts) for (const round of closed ? [-long, 0, long] : [0]) {
        const [a, b] = [cut.from + round, cut.to + round];
        if (from >= a && from < b) from = b;
        if (to > a && to <= b) to = a;
      }
      let bent = false;
      for (const [list, isCorner] of [[corners, true], [posts, false]]) for (const c of closed ? [...list, ...list.map((k) => k + long)] : list) {
        if (c > from - CLEAR && c <= from + GIVE) from = c;
        else if (c < to + CLEAR && c >= to - GIVE) to = c;
        else if (isCorner && c > from && c < to) bent = true;
      }
      if (to - from < 0.3) continue;
      bent ||= Math.abs(course.turning(from, to)) > BENT;
      const [a, b] = [this.point(from, -1), this.point(to)];
      const width = Math.hypot(b.x - a.x, b.z - a.z);
      const s = (from + to) / 2;
      const middle = bent || width < 0.1 ? course.at(s) : { x: (a.x + b.x) / 2, z: (a.z + b.z) / 2 };
      const dir = bent || width < 0.1 ? [middle.dx ?? a.dx, middle.dz ?? a.dz] : [(b.x - a.x) / width, (b.z - a.z) / width];
      out.push({
        x: middle.x, z: middle.z, s: closed && s >= long ? s - long : s, dir, width: bent ? to - from : width, as: "open", can: bent || beyond ? ["open", "closed"] : ["gate", "open", "arch", "closed"],
        by: hit.by, chosen: null, wanted: null, from, to, a: [a.x, a.z], b: [b.x, b.z], ways: [[a.dx, a.dz], [b.dx, b.dz]],
        turns: [a, b].map((p) => bent || p.dx * dir[0] + p.dz * dir[1] < STRAIGHT), leg: 0, lifted: hit.lifted, beyond, usual: bent || beyond ? "open" : opens[(hit.many ? to - from : hit.width) <= NARROW + 0.01 ? "narrow" : "wide"],
      });
    }
    // ---- what the person says
    thing.choices.forEach((choice, i) => {
      let best = null;
      for (const o of out) {
        const far = Math.hypot(o.x - choice.x, o.z - choice.z);
        if (far <= CHOICE + o.width / 2 && (!best || far < best.far)) best = { far, o };
      }
      if (best) [best.o.chosen, best.o.wanted] = [i, choice.as];
    });
    for (const o of out) {
      o.as = o.wanted && o.can.includes(o.wanted) ? o.wanted : o.usual;
      delete o.usual;
      // Gates and arches are straight from one side to the other. Posts and towers beside a gap belong to the line.
      o.ways = o.ways.map((way, i) => (o.turns[i] && !isRigid(o) ? way : o.dir));
      if (o.as !== "closed" && !o.beyond) o.leg = opens.leg[o.as];
    }
    // What stands beside them has to share the room between them.
    const open = out.filter((o) => o.as !== "closed");
    open.forEach((o, i) => {
      const next = open[i + 1] ?? (closed ? open[0] : null);
      if (!next || next === o) return;
      const room = (next.from + (next.from < o.from ? long : 0) - o.to) / 2;
      if (o.leg > room || next.leg > room) [o.leg, next.leg] = [Math.min(o.leg, room), Math.min(next.leg, room)];
    });
    for (const o of out) o.lifted &&= o.leg < 1 && above(map, o) > LIFTED;
    return out;
  }

  /** What is left of the line between its openings, what stands in its way, and the posts that others come to. */
  divide() {
    const { openings, lo, hi } = this;
    const { long, closed } = this.course;
    if (this.course.empty || hi <= lo) return;
    /**
     * How far beside an opening a run ends. At the wall of a raised path by itself, with a post of its own: the gate's stand up on the path. If the line turns
     * at a gate it goes into its masonry.
     */
    const beside = (o, way) => (o.lifted ? 0.18 : o.turns[way < 0 ? 0 : 1] && isRigid(o) ? 0 : o.leg);
    /** The side of an opening that a run comes to: `way` -1 before it, 1 behind it. */
    const joint = (o, way) => {
      if (o.beyond || o.lifted) return FREE;
      if (!o.leg || beside(o, way) !== o.leg) return { how: "opening", opening: o, pose: null };
      const [[x, z], [dx, dz]] = way < 0 ? [o.a, o.ways[0]] : [o.b, o.ways[1]];
      return { how: "opening", opening: o, pose: { x: x + dx * o.leg * way, z: z + dz * o.leg * way, dx, dz } };
    };
    const breaks = [
      ...openings.filter((o) => o.as !== "closed").map((o) => ({ from: o.from - beside(o, -1), to: o.to + beside(o, 1), before: joint(o, -1), behind: joint(o, 1) })),
      ...this.splits.filter((p) => !p.given).map(({ s, post }) => ({ from: s, to: s, before: post ? { ...TAKEN, how: "shared", post } : TAKEN, behind: TAKEN })),
      ...this.cuts,
      ...this.laps,
      // Beyond where it ends nothing of it is left to divide.
    ].filter((b) => closed || (b.to > lo - HAIR && b.from < hi + HAIR)).sort((a, b) => a.from - b.from || a.to - b.to);
    if (!breaks.length) {
      if (closed || hi - lo > leastOf(this.start, this.end)) this.runs = [{ from: lo, to: hi, start: this.start, end: this.end, round: closed }];
      return;
    }
    const all = [];
    for (const one of breaks) {
      const last = all.at(-1);
      if (last && one.from < last.to + 0.02) {
        if (one.to > last.to) [last.to, last.behind] = [one.to, one.behind];
      } else all.push({ ...one });
    }
    const add = (from, to, start, end) => {
      if (to - from > leastOf(start, end)) this.runs.push({ from, to, start, end, round: false });
    };
    if (!closed) add(lo, all[0].from, this.start, all[0].before);
    all.forEach((one, i) => {
      const next = all[i + 1];
      if (next) add(one.to, next.from, one.behind, next.before);
      else if (closed) add(one.to, all[0].from + long, one.behind, all[0].before);
      else add(one.to, hi, one.behind, this.end);
    });
    // Where an opening ends in something stronger, no post stands inside that. At a shore there's one on the bank, but nothing thicker in the water.
    for (const o of openings) {
      if (this.cuts.length || this.faces.some((f) => f !== null)) {
        const thin = o.leg < 0.35;
        const inside = (s) => this.cuts.some((c) => (thin && c.before === SHORE && c.behind === SHORE ? s > c.from + 0.05 && s < c.to - 0.05 : s > c.from - 0.05 && s < c.to + 0.05)) || (this.faces[0] !== null && s < this.faces[0] + 0.05) || (this.faces[1] !== null && s > this.faces[1] - 0.05);
        o.bare = [inside(o.from), inside(o.to)];
      }
    }
  }

  /**
   * Everything of the line that stands there, as rows of places close together: its runs, and what stands beside its openings.
   * @returns {{places: [number, number][], free: [boolean, boolean]}[]} `free`: whether it has an end of its own there
   */
  strands() {
    if (this.rows) return this.rows;
    const out = [];
    const step = 0.2;
    for (const run of this.runs) {
      // Counted along the whole line, so that they stay where they are when a gate moves elsewhere.
      const stops = [run.from];
      for (let k = Math.floor(run.from / step) + 1; k * step < run.to - 1e-6; k++) stops.push(k * step);
      const places = [...stops, run.to].map((s) => {
        const p = wayAt(this, run, s);
        return [p.x, p.z];
      });
      out.push({ places, free: [run.start, run.end].map((j) => j.how === "free") });
    }
    for (const o of this.openings) {
      if (o.as === "closed" || o.beyond) continue;
      const n = Math.ceil(o.leg / 0.25);
      [[o.a, o.ways[0], -1], [o.b, o.ways[1], 1]].forEach(([[x, z], [dx, dz], way], side) => {
        if (o.bare?.[side]) return;
        out.push({ places: Array.from({ length: n + 1 }, (_, i) => [x + dx * way * ((o.leg * i) / (n || 1)), z + dz * way * ((o.leg * i) / (n || 1))]), free: [false, false] });
      });
    }
    return (this.rows = out);
  }

  /** All those places in one row. */
  standing() {
    return (this.stands ??= this.strands().flatMap((s) => s.places));
  }

  /**
   * The edges of cliffs that masonry stands on, or right behind with its face: there no grass hangs over the rock, or it would stick out of the wall.
   * @param {import("./surface.js").Surface} surface @returns {Set<number>} a cell's index * 4 + its side, as in `terrain.js`
   */
  rims(surface) {
    if (this.rimmed?.surface === surface && this.rimmed.high === changes.high) return this.rimmed.found;
    const found = new Set();
    this.rimmed = { surface, high: changes.high, found };
    if (this.family !== "castle" && this.family !== "wall") return found;
    const { heights, area: a } = surface;
    const reach = this.half + 0.2;
    const seen = new Set();
    for (const [px, pz] of this.standing()) {
      for (let z = Math.max(a.z0, Math.floor(pz - reach)); z <= Math.min(a.z1 - 1, Math.floor(pz + reach)); z++) {
        for (let x = Math.max(a.x0, Math.floor(px - reach)); x <= Math.min(a.x1 - 1, Math.floor(px + reach)); x++) {
          const i = surface.index(x, z);
          if (seen.has(i)) continue;
          seen.add(i);
          for (const [side, [ox, oz, p, q, r, s]] of BESIDE.entries()) {
            const other = surface.index(x + ox, z + oz);
            if (other < 0 || Math.max(heights[i * 4 + p] - heights[other * 4 + r], heights[i * 4 + q] - heights[other * 4 + s]) < 0.3) continue;
            if (this.body.far(x + 0.5 + ox / 2, z + 0.5 + oz / 2) < FLUSH) found.add(i * 4 + side);
          }
        }
      }
    }
    return found;
  }

  /**
   * How far the places around it are from what stands there, a quarter of a cell apart, for the shade it throws and for what can't grow there.
   * @returns {{x0: number, z0: number, w: number, d: number, values: Float32Array}} from (x0, z0) on; 0 under it, {@link NEAR} at most
   */
  field() {
    if (this.near) return this.near;
    const places = this.standing();
    // As wide as the blocks of the kit's pieces: a cell for a fence.
    const under = Math.max(0.5, this.half);
    const far = under + NEAR;
    const [xs, zs] = [places.map((p) => p[0]), places.map((p) => p[1])];
    const [x0, z0] = places.length ? [Math.floor(Math.min(...xs) - far), Math.floor(Math.min(...zs) - far)] : [0, 0];
    const [w, d] = places.length ? [(Math.ceil(Math.max(...xs) + far) - x0) * SUB + 1, (Math.ceil(Math.max(...zs) + far) - z0) * SUB + 1] : [0, 0];
    const values = new Float32Array(w * d).fill(far * far);
    for (const [px, pz] of places) {
      const [cx, cz] = [(px - x0) * SUB, (pz - z0) * SUB];
      const reach = far * SUB;
      for (let j = Math.max(0, Math.ceil(cz - reach)); j <= Math.min(d - 1, cz + reach); j++) {
        for (let i = Math.max(0, Math.ceil(cx - reach)), at = j * w + i; i <= Math.min(w - 1, cx + reach); i++, at++) {
          const off = ((i - cx) ** 2 + (j - cz) ** 2) / (SUB * SUB);
          if (off < values[at]) values[at] = off;
        }
      }
    }
    // In steps, so that what is a hair's breadth off is the same, and need not be painted anew.
    for (let i = 0; i < values.length; i++) values[i] = Math.round(Math.max(0, Math.sqrt(values[i]) - under) * 32) / 32;
    return (this.near = { x0, z0, w, d, values });
  }

  /** The cells nobody walks on: every one it passes, so that there's no way through at a slant, but none of an opening. */
  block() {
    const cells = new Map();
    const key = (x, z) => x * 4096 + z;
    // The kit's fences and walls block the cells whose middles they cover.
    const thick = this.half > 0.9 ? 1.2 : this.half > 0.45 ? 0.6 : this.half > 0.29 ? 0.5 : 0;
    for (const [x, z] of this.standing()) {
      const [cx, cz] = [Math.floor(x), Math.floor(z)];
      cells.set(key(cx, cz), [cx, cz]);
      if (!thick) continue;
      for (let j = Math.floor(z - thick); j <= z + thick; j++) for (let i = Math.floor(x - thick); i <= x + thick; i++) {
        if (Math.hypot(i + 0.5 - x, j + 0.5 - z) <= thick) cells.set(key(i, j), [i, j]);
      }
    }
    for (const o of this.openings) {
      if (o.as === "closed") continue;
      const across = Math.max(1, this.half + 0.6);
      const reach = Math.ceil(o.width / 2 + across);
      const [cx, cz] = [Math.floor(o.x), Math.floor(o.z)];
      const free = Math.max(o.width / 2, 0.75);
      for (let j = cz - reach; j <= cz + reach; j++) {
        for (let i = cx - reach; i <= cx + reach; i++) {
          const [dx, dz] = [i + 0.5 - o.x, j + 0.5 - o.z];
          if (Math.abs(dx * o.dir[0] + dz * o.dir[1]) <= free + 0.02 && Math.abs(dz * o.dir[0] - dx * o.dir[1]) <= across) cells.delete(key(i, j));
        }
      }
    }
    return [...cells.values()];
  }
}

/** How much higher the path at an opening is than the ground on both its sides. */
function above(map, { x, z, a, b, ways }) {
  const { x0, z0, x1, z1 } = area(map);
  const height = (px, pz) => groundHeight(map, clamp(px, x0, x1 - 1e-3), clamp(pz, z0, z1 - 1e-3));
  return height(x, z) - Math.max(...[[a, -0.3], [b, 0.3]].map(([p, o], i) => height(p[0] + ways[i][0] * o, p[1] + ways[i][1] * o)));
}

/** The cells beside one, by the sides in `terrain.js`: where, the corners of the cell there, and those of the other that they meet. */
const BESIDE = [[0, 1, 2, 3, 0, 1], [1, 0, 3, 1, 2, 0], [0, -1, 1, 0, 3, 2], [-1, 0, 0, 2, 1, 3]];
/** A wall whose face is so near behind an edge, or before it, stands on it. */
const FLUSH = 0.12;
const rimmed = new WeakMap();

/** All edges under the walls of a map: see {@link Line#rims}. @returns {Set<number>} */
export function rimsUnder(map) {
  if (!map.drawn?.length) return NONE;
  const [lines, surface] = [linesOf(map), surfaceOf(map)];
  const had = rimmed.get(lines);
  if (had?.surface === surface && had.high === changes.high) return had.all;
  const all = new Set();
  for (const line of lines.values()) for (const rim of line.rims(surface)) all.add(rim);
  rimmed.set(lines, { surface, high: changes.high, all });
  return all;
}
const NONE = new Set();

/** How far off a line its {@link Line#field} still tells how far it is. */
export const NEAR = 1.25;

/**
 * The cells around which something is another way because a line came, went or moved.
 * @param {ReturnType<Line["field"]> | null} before @param {ReturnType<Line["field"]> | null} now
 * @param {(x: number, z: number, taken: boolean) => void} mark `taken`: something else can grow there too
 */
export function changedAround(before, now, mark) {
  const boxes = [before, now].filter((f) => f?.w);
  if (!boxes.length) return;
  const [x0, z0] = [Math.min(...boxes.map((f) => f.x0)), Math.min(...boxes.map((f) => f.z0))];
  const [x1, z1] = [Math.max(...boxes.map((f) => f.x0 + (f.w - 1) / SUB)), Math.max(...boxes.map((f) => f.z0 + (f.d - 1) / SUB))];
  for (let z = z0; z < z1; z++) for (let x = x0; x < x1; x++) {
    const how = differs(before, now, x, z);
    if (how) mark(x, z, how > 1);
  }
}

/** So close to a line nothing grows. */
export const BARE = 0.1;

/** Whether two fields differ in a cell, its edges included: 1, or 2 if it's a matter of what grows there. */
function differs(a, b, x, z) {
  const inside = (f) => Boolean(f?.w) && x >= f.x0 && z >= f.z0 && x < f.x0 + (f.w - 1) / SUB && z < f.z0 + (f.d - 1) / SUB;
  const [inA, inB] = [inside(a), inside(b)];
  if (!inA && !inB) return 0;
  let how = 0;
  for (let j = 0; j <= SUB; j++) {
    const p = inA ? ((z - a.z0) * SUB + j) * a.w + (x - a.x0) * SUB : 0;
    const q = inB ? ((z - b.z0) * SUB + j) * b.w + (x - b.x0) * SUB : 0;
    for (let i = 0; i <= SUB; i++) {
      const [was, is] = [inA ? a.values[p + i] : NEAR, inB ? b.values[q + i] : NEAR];
      if (was < BARE !== is < BARE) return 2;
      if (Math.abs(was - is) > 1e-6) how = 1;
    }
  }
  return how;
}

/** How a run comes to where a gate stands: over this much of it. */
const BLEND = 3;

/** How much of a run's two ends bends to the gates there: less in a short one, and never over a sharp corner. */
function bendsOf(course, run) {
  const long = run.to - run.from;
  const least = run.start.pose && run.end.pose ? long / 2 : long;
  const corners = [...course.corners, ...(course.sharpStart ? [0] : [])].flatMap((c) => (course.closed ? [c, c + course.long] : [c])).filter((c) => c > run.from + 0.02 && c < run.to - 0.02);
  return { start: Math.min(BLEND, least, ...corners.map((c) => c - run.from)), end: Math.min(BLEND, least, ...corners.map((c) => run.to - c)) };
}

/** A place on the curve that leaves `p` its way and comes to `q` its way, `t` 0..1. */
function between(p, q, t) {
  const l = Math.hypot(q.x - p.x, q.z - p.z) || 1;
  const [a, b, c, d] = [2 * t ** 3 - 3 * t * t + 1, t ** 3 - 2 * t * t + t, 3 * t * t - 2 * t ** 3, t ** 3 - t * t];
  const [e, f, g] = [6 * t * t - 6 * t, 3 * t * t - 4 * t + 1, 3 * t * t - 2 * t];
  const at = (k, dk) => a * p[k] + b * l * p[dk] + c * q[k] + d * l * q[dk];
  const way = (k, dk) => e * p[k] + f * l * p[dk] - e * q[k] + g * l * q[dk];
  const [dx, dz] = [way("x", "dx"), way("z", "dz")];
  const m = Math.hypot(dx, dz) || 1;
  return { x: at("x", "dx"), z: at("z", "dz"), dx: dx / m, dz: dz / m };
}

/**
 * A place on a run. Where it ends at a gate, that stands straight while the line may bend: there it comes to it in a soft curve.
 * @returns {{x: number, z: number, dx: number, dz: number}}
 */
export function wayAt({ course }, run, s, side = 1) {
  const [start, end] = [run.start.pose, run.end.pose];
  if (!start && !end) return course.at(s, side);
  const bends = (run.bends ??= bendsOf(course, run));
  if (start && s < run.from + bends.start) return between(start, course.at(run.from + bends.start, -1), clamp((s - run.from) / bends.start, 0, 1));
  if (end && s > run.to - bends.end) return between(course.at(run.to - bends.end), end, clamp(1 - (run.to - s) / bends.end, 0, 1));
  return course.at(s, side);
}

/**
 * Whether what is painted around a place on a line is a path that leads through it.
 * @param {(x: number, z: number) => boolean} isPath @param {{x: number, z: number, dx: number, dz: number}} place
 * @returns {number} how wide the path is, or 0
 */
function leadsThrough(isPath, { x, z, dx, dz }) {
  const run = (ax, az) => {
    let far = 0.125;
    while (far < 12 && isPath(x + ax * far, z + az * far)) far += 0.25;
    return far;
  };
  // Its width is the shortest way across it; it leads square to that.
  let [width, way] = [Infinity, null];
  for (let k = 0; k < 16; k++) {
    const a = (Math.PI * k) / 16;
    const [ax, az] = [Math.cos(a), Math.sin(a)];
    const wide = run(ax, az) + run(-ax, -az);
    if (wide < width - 1e-9) [width, way] = [wide, [-az, ax]];
  }
  if (width < 0.9 || width > ROAD.max + 0.3) return 0;
  // Along the line's side it doesn't lead through.
  if (Math.abs(way[0] * dz - way[1] * dx) < FLATTEST) return 0;
  width -= 0.25; // both runs ended a little beyond the edge
  const goesOn = (sign) => {
    for (const turn of [0, 0.26, -0.26, 0.52, -0.52]) {
      const [c, s] = [Math.cos(turn) * sign, Math.sin(turn) * sign];
      const [ax, az] = [way[0] * c - way[1] * s, way[0] * s + way[1] * c];
      if ([1, 1.75, 2.5, 3.25].every((far) => isPath(x + ax * far, z + az * far))) return true;
    }
    return false;
  };
  return goesOn(1) && goesOn(-1) ? Math.round(width * 2) / 2 : 0;
}
