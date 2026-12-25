/**
 * Builds drawn lines: fences, palisades, garden walls, hedges and castle walls along their course, with what stands where a path leads through.
 *
 *     partsOfLine(map, line)      // a list of parts for each stretch, `line` from drawnrules.js
 *
 * **Even, and calm.** Posts, logs and stones have a usual distance. They're counted from the beginning of the line (or its last corner), so they stay
 * where they are while its end is pulled or a gate moves; only the last few before an end share what is left over, none of them more than a sixth
 * wider than usual. Where the line bends a lot, posts stand closer.
 *
 * **On the ground.** Posts, logs and hedges stand upright on the ground right below them, and rails follow it. Walls are level and go down in steps.
 * Everything reaches a little into the ground, so nothing floats on a slope.
 */

import { Build, LUMP, archOf, archway, blossom, hedgeLump, placed, upright, within } from "./drawnbuild.js";
import { changes } from "./dirty.js";
import { stairsIn, wayAt } from "./drawnrules.js";
import { betweenWays } from "./drawnways.js";
import { DRAWN } from "./drawn.js";
import { area, baseHeight, groundHeight } from "./model.js";
import { chance } from "./noise.js";
import { clamp } from "./shapes.js";
import { surfaceOf } from "./surface.js";

/** An object is no longer than this, so that only what hides the player fades. */
const STRETCH = 8;
/** How far everything reaches into the ground. */
const SUNK = 0.3;
/** Ground that drops more than this between two posts is an edge: no rail goes over it. */
const EDGE = 0.8;

/** A line that is drawn so near before the edge of a cliff, or right on it, stands on top: before it the rock would swallow it. */
const RIM = 0.2;

/**
 * The ground at a place, or beyond the map its nearest. Where a line reaches into the side of stairs it's that beside them, not their steps.
 * @returns {(x: number, z: number, stands?: number) => number} `stands`: 1 for what stands there, 0 for how deep its foot goes
 */
function groundOf(map) {
  const below = groundBelow(map);
  const surface = surfaceOf(map);
  /** Natural ground in a cell next to it, that a person could have meant. */
  const natural = (x, z) => {
    const i = surface.index(Math.floor(x), Math.floor(z));
    return i >= 0 && !surface.owner?.[i] && !surface.cuts.has(i) && !surface.built?.[map.rock[i]];
  };
  return (x, z, stands = 0) => {
    const y = below(x, z);
    if (!stands || !map.terrain) return y;
    const [cx, cz] = [Math.floor(x), Math.floor(z)];
    let top = y;
    const look = (near, px, pz) => {
      if (!near) return;
      const other = below(px, pz);
      if (other > top && other - y > EDGE && natural(px, pz)) top = other;
    };
    look(x - cx < RIM, cx - 1e-3, z);
    look(cx + 1 - x < RIM, cx + 1 + 1e-3, z);
    look(z - cz < RIM, x, cz - 1e-3);
    look(cz + 1 - z < RIM, x, cz + 1 + 1e-3);
    return top;
  };
}

function groundBelow(map) {
  const a = area(map);
  const stairs = map.terrain ? stairsIn(map) : [];
  const onSteps = (x, z) => stairs.some((body) => x > body.box.x0 && x < body.box.x1 && z > body.box.z0 && z < body.box.z1 && body.far(x, z) < 0);
  return (x, z) => (stairs.length && onSteps(x, z) ? baseHeight : groundHeight)(map, clamp(x, a.x0, a.x1 - 1e-3), clamp(z, a.z0, a.z1 - 1e-3));
}

/** A number 0..1 that belongs to a place in the line: always the same one. */
const dice = (line, n, what = 0) => chance(Math.round(n * 8), what, 7919);
/** Where a texture starts, in whole pixels. */
const grain = (line, n, what = 0) => [Math.floor(dice(line, n, what) * 64) / 32, Math.floor(dice(line, n, what + 1) * 128) / 32];

// ---------------------------------------------------------------- dividing a line

/**
 * A run between its corners: `{from, to, sharpStart, sharpEnd, run}`. `begins` and `ends` say what this leg has to put at its two places: "corner", "end" (it's
 * free there), "face" (it comes to a wall), "joint" (others come to its post there) or `null`, if a gate stands there or another leg or line does it.
 * Each place has one. `meets`: whether it goes into something as thick as itself at its beginning and its end.
 */
function legsOf({ course }, run) {
  const { corners, long, closed, sharpStart } = course;
  const all = closed ? [...(sharpStart ? [0] : []), ...corners, ...(sharpStart ? [long] : []), ...corners.map((c) => c + long)] : corners;
  const inside = all.filter((c) => c > run.from + 0.02 && c < run.to - 0.02);
  const stops = [run.from, ...inside, run.to];
  const isCorner = (s) => all.some((c) => Math.abs(c - s) <= 0.02);
  return stops.slice(1).map((to, i) => {
    const [first, last] = [i === 0, i === stops.length - 2];
    const [cornerStart, cornerEnd] = [!first || isCorner(run.from), !last || isCorner(run.to)];
    return {
      run, from: stops[i], to, sharpStart: cornerStart, sharpEnd: cornerEnd, first, last,
      begins: !first ? null : run.round ? (cornerStart ? "corner" : null) : OWN[run.start.how],
      ends: !last ? "corner" : run.round ? null : OWN[run.end.how],
      meets: [!first || MEETS.includes(run.start.how), !last || MEETS.includes(run.end.how)],
    };
  });
}
/** What a run brings to its own end, by how it ends. */
const OWN = { free: "end", face: "face", shared: "joint", opening: null, taken: null };
const MEETS = ["shared", "taken"];

/**
 * Divides a leg into parts of a usual length: the places between them, both ends included.
 * @param {number} unit @param {boolean} [closer] shorter where the line bends
 * @param {number} [after] so far behind a corner counting begins: beside what stands on it
 * @param {number} [among] over so many parts at each end is spread what doesn't come out even
 * @returns {{s: number, n: number}[]} `n`: how many usual lengths it is from where counting began
 */
function divided(line, leg, unit, closer = false, after = 0, among = 2.5) {
  const { course } = line;
  const corners = course.corners.map((c) => c + after);
  const starts = course.closed ? [course.sharpStart ? after : 0, ...corners, course.long + (course.sharpStart ? after : 0), ...corners.map((c) => c + course.long)] : [0, ...corners];
  const anchor = Math.min(leg.from, starts.filter((c) => c <= leg.from + 0.02).at(-1) ?? 0);
  const step = 0.25;
  const steps = Math.max(1, Math.ceil((leg.to - anchor) / step));
  const at = (i) => anchor + ((leg.to - anchor) * i) / steps;
  const counts = [0];
  if (closer) {
    // How much it bends is looked at over a cell and a half: the posts beside a bend move closer too.
    const turns = Array.from({ length: steps + 1 }, (_, i) => course.turned(Math.min(at(i), leg.to - 1e-6)));
    for (let i = 1; i <= steps; i++) {
      const [a, b] = [Math.max(0, i - 3), Math.min(steps, i + 3)];
      const bend = Math.abs(turns[b] - turns[a]) / (at(b) - at(a));
      counts.push(counts[i - 1] + (at(i) - at(i - 1)) / (unit * clamp(Math.sqrt(0.4 / Math.max(bend, 1e-3)), 0.5, 1)));
    }
  } else for (let i = 1; i <= steps; i++) counts.push((at(i) - anchor) / unit);
  const count = (s) => {
    const p = ((s - anchor) / (leg.to - anchor)) * steps;
    const i = clamp(Math.floor(p), 0, steps - 1);
    return counts[i] + (counts[i + 1] - counts[i]) * (p - i);
  };
  const place = (n) => {
    let [lo, hi] = [0, steps];
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (counts[mid] <= n) lo = mid;
      else hi = mid;
    }
    return at(lo) + ((at(hi) - at(lo)) * (n - counts[lo])) / (counts[hi] - counts[lo] || 1);
  };
  const [a, b] = [count(leg.from), count(leg.to)];
  const even = (from, to) => {
    const n = Math.max(1, Math.round(to - from), Math.ceil(((to - from) * 6) / 7 - 1e-6));
    return Array.from({ length: n + 1 }, (_, i) => from + ((to - from) * i) / n);
  };
  // A round one that nothing interrupts: all of the same length, and counted anew, so that what comes at every so many of them does.
  if (leg.run.round && leg.first && leg.last) return even(a, b).map((n, i, { length }) => ({ n: i, s: i === 0 ? leg.from : i === length - 1 ? leg.to : place(n) }));
  const [first, last] = [Math.ceil(a + among - 1e-6), Math.floor(b - among + 1e-6)];
  const list = first > last ? even(a, b) : [...even(a, first), ...Array.from({ length: last - first }, (_, i) => first + 1 + i), ...even(last, b).slice(1)];
  return list.map((n, i) => ({ n, s: i === 0 ? leg.from : i === list.length - 1 ? leg.to : place(n) }));
}

/** What a builder works with: the map's ground, the line, and objects to build into. */
class Site {
  constructor(map, line) {
    this.map = map;
    this.line = line;
    const ground = groundOf(map);
    /** Every height that was looked up: x, z, which of the two, and the answer. */
    this.asked = [];
    const ask = (stands) => (x, z) => {
      const y = ground(x, z, stands);
      this.asked.push(x, z, stands, y);
      return y;
    };
    this.ground = ask(1);
    this.below = ask(0);
    this.high = line.thing.height;
    /** @type {{build: Build, opening?: {x: number, z: number}}[]} */
    this.stretches = [];
  }

  /** Begins an object of its own. */
  object(opening) {
    const build = new Build();
    this.stretches.push({ build, ...(opening ? { opening: { x: opening.x, z: opening.z } } : {}) });
    return build;
  }

  way(leg, s, side = 1) {
    return wayAt(this.line, leg.run, s, side);
  }

  /** The way a post stands at a place of a leg: along the line, and at corners along both sides of it. */
  frame(leg, s) {
    const { course } = this.line;
    const [corner, start] = [s >= leg.to - 0.02 && leg.sharpEnd, s <= leg.from + 0.02 && leg.sharpStart];
    const p = this.way(leg, s, corner ? -1 : 1);
    if (corner || start) {
      const [a, b] = [course.at(s, -1), course.at(s, 1)];
      const [dx, dz] = betweenWays([a.dx, a.dz], [b.dx, b.dz]);
      return upright(p.x, this.ground(p.x, p.z), p.z, dx, dz);
    }
    return upright(p.x, this.ground(p.x, p.z), p.z, p.dx, p.dz);
  }

  /** The way the post stands that a leg brings to its beginning (0) or its end (1). */
  own(leg, end) {
    const post = this.shared(leg, end);
    return post ? upright(post.x, this.ground(post.x, post.z), post.z, post.dx, post.dz) : this.frame(leg, end ? leg.to : leg.from);
  }

  /** What others come to there. */
  shared(leg, end) {
    if ((end ? leg.ends : leg.begins) !== "joint") return null;
    return (end ? leg.run.end : leg.run.start).post;
  }

  /** The lowest and highest ground under a stretch, `half` to both sides. */
  spread(leg, from, to, half) {
    let [low, high] = [Infinity, -Infinity];
    const n = Math.max(2, Math.ceil((to - from) / 0.45));
    for (let i = 0; i <= n; i++) {
      // Not right on an edge of the ground: there the other side would count too.
      const p = this.way(leg, clamp(from + ((to - from) * i) / n, from + 0.02, to - 0.02));
      for (const o of [-half, 0, half]) {
        const y = this.below(p.x - p.dz * o, p.z + p.dx * o);
        if (y < low) low = y;
        if (y > high) high = y;
      }
    }
    return { low, high };
  }

  /** How far to its sides a wall has room before the middle of the bend it's in. */
  room(leg, s) {
    let bend = 0;
    // The tightest place around counts, so that neighbours agree where the middle is.
    for (let k = -2; k < 2; k++) {
      const [a, b] = [Math.max(leg.from, s + k * 0.25), Math.min(leg.to, s + (k + 1) * 0.25)];
      if (b - a < 0.05) continue;
      const [p, q] = [this.way(leg, a, 1), this.way(leg, b, -1)];
      const here = Math.atan2(p.dx * q.dz - p.dz * q.dx, p.dx * q.dx + p.dz * q.dz) / Math.max(0.05, Math.hypot(q.x - p.x, q.z - p.z));
      if (Math.abs(here) > Math.abs(bend)) bend = here;
    }
    const most = 0.95 / Math.abs(bend);
    return most > 2 ? {} : bend > 0 ? { right: most } : { left: most };
  }

  /**
   * The places a wall is drawn along: enough for its bends and for the ground at its foot.
   * @param {number | null} level the height it's level at; `null`: it follows the ground
   */
  stations(leg, from, to, half, level = null) {
    const { course } = this.line;
    const n = Math.max(1, Math.ceil((to - from) / 0.25 - 1e-6));
    const all = [];
    for (let i = 0; i <= n; i++) {
      const s = from + ((to - from) * i) / n;
      const p = this.way(leg, s, i === n ? -1 : 1);
      let foot = Infinity;
      for (const o of [-half, 0, half]) foot = Math.min(foot, this.below(p.x - p.dz * o, p.z + p.dx * o));
      all.push({ ...p, s, turned: course.turned(i === n ? s - 1e-6 : s + 1e-6), y: level ?? this.ground(p.x, p.z), foot: foot - SUNK, ...this.room(leg, s) });
    }
    const out = [all[0]];
    for (let i = 1; i < n; i++) {
      const [last, p, next] = [out.at(-1), all[i], all[i + 1]];
      const bend = Math.abs(last.dx * next.dz - last.dz * next.dx);
      const uneven = Math.abs(p.foot - (last.foot + next.foot) / 2) > 0.01 || Math.abs(p.foot - last.foot) > 0.02 || (level === null && Math.abs(p.y - last.y) > 0.02);
      if (bend > 0.07 || uneven) out.push(p);
    }
    // Each place has the lowest foot around it.
    out.push(all[n]);
    return out;
  }
}

// ---------------------------------------------------------------- fence

const POST = 0.28;

function fence(site, legs) {
  const { line, high } = site;
  const tall = 1.35 * high;
  const rails = Math.max(2, Math.round(2 * high));
  const low = Math.min(0.5, tall * 0.37);
  const heights = Array.from({ length: rails }, (_, i) => low + ((tall - 0.33 - low) * i) / (rails - 1));
  for (const leg of legs) {
    let posts = divided(line, leg, 2, true).map((p, i, { length }) => ({ ...p, frame: i === 0 ? site.own(leg, 0) : i === length - 1 ? site.own(leg, 1) : site.frame(leg, p.s) }));
    posts = posts.flatMap((p, i) => (i ? [...between(site, leg, posts[i - 1], p), p] : [p]));
    let build = null;
    posts.forEach((p, i) => {
      const next = posts[i + 1];
      if (!build || (next && Math.abs(p.n - Math.round(p.n)) < 1e-6 && Math.round(p.n) % (STRETCH / 2) === 0)) build = site.object();
      // Where a gate stands beside it, that brings its own post. A round fence begins with one, wherever that is.
      const taken = i === 0 ? !(leg.begins || (leg.run.round && leg.first)) : !next && !leg.ends;
      const most = Math.max(tall, 1.35 * ((i === 0 ? site.shared(leg, 0) : !next ? site.shared(leg, 1) : null)?.of.height ?? 0));
      if (!taken) post(build, p.frame, most + (dice(line, p.n) - 0.5) * 0.1, grain(line, p.n, 1));
      if (!next || p.edge) return;
      for (const [k, y] of heights.entries()) {
        const sag = (n) => (dice(line, n, 3 + k) - 0.5) * 0.08;
        const [a, b] = [within(p.frame, 0, y + sag(p.n), 0), within(next.frame, 0, y + sag(next.n), 0)];
        build.beam("crate_wood", a, b, 0.2, 0.12, [-(b[2] - a[2]), 0, b[0] - a[0]], { offset: grain(line, p.n + 0.5, 5 + k) });
      }
    });
  }
}

const post = (build, frame, tall, offset, thick = POST) =>
  build.box("timber", { ...frame, o: [frame.o[0], frame.o[1] - SUNK, frame.o[2]] }, [thick, tall + SUNK, thick], { bevel: thick / 4, foot: 0.55, sunk: SUNK, offset });

/** More posts where two aren't enough: at both sides of an edge in the ground, and on a hump a rail would run into. */
function between(site, leg, a, b) {
  const [ya, yb] = [a.frame.o[1], b.frame.o[1]];
  const steps = Math.max(2, Math.round((b.s - a.s) / 0.1));
  const heights = Array.from({ length: steps + 1 }, (_, i) => {
    const p = site.way(leg, a.s + ((b.s - a.s) * i) / steps);
    return site.ground(p.x, p.z);
  });
  heights[0] = ya;
  heights[steps] = yb;
  let [jump, where] = [0, 0];
  for (let i = 1; i <= steps; i++) if (Math.abs(heights[i] - heights[i - 1]) > jump) [jump, where] = [Math.abs(heights[i] - heights[i - 1]), i];
  const add = (s) => ({ s, n: a.n + ((b.n - a.n) * (s - a.s)) / (b.s - a.s), frame: site.frame(leg, s) });
  if (jump > EDGE * 0.6) {
    const s = a.s + ((b.s - a.s) * (where - 0.5)) / steps;
    const [before, behind] = [s - 0.25, s + 0.25];
    const out = [];
    if (before > a.s + 0.4) out.push(add(before));
    (out[0] ?? a).edge = true;
    if (behind < b.s - 0.4) out.push(add(behind));
    return out;
  }
  let [most, at] = [0.3, 0];
  for (let i = 1; i < steps; i++) {
    const over = heights[i] - (ya + ((yb - ya) * i) / steps);
    if (Math.abs(over) > most) [most, at] = [Math.abs(over), i];
  }
  const s = a.s + ((b.s - a.s) * at) / steps;
  return at && s > a.s + 0.4 && s < b.s - 0.4 ? [add(s)] : [];
}

// ---------------------------------------------------------------- palisade

function log(build, frame, tall, radius, turnBy, offset) {
  const o = [frame.o[0], frame.o[1] - SUNK, frame.o[2]];
  const at = SUNK / (tall - 0.55 + SUNK);
  build.lathe("bark", { ...frame, o }, [[radius, 0], [radius * 0.96, tall - 0.55 + SUNK]], 8, (t) => 0.5 + 0.42 * Math.max(0, (t - at) / (1 - at)), { turnBy, offset });
  build.lathe("crate_wood", { ...frame, o: [frame.o[0], frame.o[1], frame.o[2]] }, [[radius * 0.96, tall - 0.55], [0, tall]], 8, (t) => 0.8 + 0.2 * t, { turnBy, offset });
}

/** The thick log at a corner or an end. */
function cornerLog(build, frame, high) {
  const tall = 3.4 * high;
  const base = { ...frame, o: [frame.o[0], frame.o[1] - SUNK, frame.o[2]] };
  build.lathe("bark", base, [[0.44, 0], [0.42, tall - 0.7 + SUNK]], 10, (t) => 0.5 + 0.42 * t);
  build.lathe("crate_wood", frame, [[0.42, tall - 0.7], [0, tall]], 10, (t) => 0.8 + 0.2 * t);
  for (const y of [0.9 * high, 2 * high]) build.lathe("timber", frame, [[0.47, y], [0.47, y + 0.2]], 10, () => 0.85);
}

function palisade(site, legs) {
  const { line, high } = site;
  const tall = 3 * high;
  for (const leg of legs) {
    // Half a cell for a log, two cells for a rail.
    const places = divided(line, leg, 0.5);
    let build = null;
    // Thick logs at corners and ends, whichever leg brings them.
    const brings = [leg.begins, leg.ends].map((what) => what && what !== "face");
    const thick = [brings[0] || leg.meets[0], brings[1] || (leg.run.round ? leg.sharpEnd : leg.meets[1])];
    const thickLog = (end) => cornerLog(build, site.own(leg, end), Math.max(high, site.shared(leg, end)?.of.height ?? 0));
    let [rail, logs] = [places[0], 0];
    places.slice(1).forEach((p, i) => {
      const before = places[i];
      if (!build || (Math.abs(before.n - Math.round(before.n)) < 1e-6 && Math.round(before.n) % (STRETCH * 2) === 0)) build = site.object();
      if (i === 0 && brings[0]) thickLog(0);
      const n = (before.n + p.n) / 2;
      const frame = site.frame(leg, (before.s + p.s) / 2);
      // A thick log takes the room of the first one.
      if (!(i === 0 && thick[0]) && !(i === places.length - 2 && thick[1])) {
        log(build, placed(frame, 0, 0, (dice(line, n, 1) - 0.5) * 0.06), tall + (dice(line, n) - 0.5) * 0.32, 0.25 + dice(line, n, 2) * 0.03, n * 0.7, Math.floor(dice(line, n, 3) * 128) / 32);
      }
      logs++;
      const whole = Math.abs(p.n - Math.round(p.n)) < 1e-6 && Math.round(p.n) % 4 === 0;
      // Half as long where it bends, or its middle would vanish between the logs.
      const bends = logs === 2 && Math.abs(line.course.turned(Math.min(leg.to, 2 * p.s - rail.s) - 1e-6) - line.course.turned(rail.s)) > 0.16;
      if (!whole && !bends && i !== places.length - 2) return;
      const [a, b] = [site.frame(leg, rail.s), site.frame(leg, p.s)];
      if (leg.sharpStart && rail === places[0]) Object.assign(a, upright(...a.o, ...straight(site.way(leg, rail.s))));
      if (leg.sharpEnd && i === places.length - 2) Object.assign(b, upright(...b.o, ...straight(site.way(leg, p.s, -1))));
      if (Math.abs(a.o[1] - b.o[1]) < EDGE * Math.max(1, p.s - rail.s)) {
        for (const [k, y] of [0.95 * high, 2.05 * high].entries()) for (const z of [-0.28, 0.28]) {
          const [from, to] = [within(a, 0, y, z), within(b, 0, y, z)];
          build.beam("timber", from, to, 0.2, 0.14, [-(to[2] - from[2]), 0, to[0] - from[0]], { offset: grain(line, rail.n, 7 + k * 2) });
        }
      }
      [rail, logs] = [p, 0];
    });
    if (brings[1] && build) thickLog(1);
  }
}
const straight = (p) => [p.dx, p.dz];

// ---------------------------------------------------------------- walls

/** Lines that meet are so much lower than the first of them: where the tops of two walls lie in one place, only one is seen. */
const UNDER = 0.012;
/** The height a wall stands at over ground between two heights: on a slope its steps are a quarter high, on level ground it stands as the kit's do. */
const steady = (low, high) => (high - low < 0.06 ? high : Math.ceil(high * 4 - 0.2) / 4);

/** The same for what others come to, `half` to each side. */
function steadyAt(site, frame, half) {
  let [low, high] = [Infinity, -Infinity];
  for (const x of [-half, 0, half]) for (const z of [-half, 0, half]) {
    const [px, , pz] = within(frame, x, 0, z);
    const y = site.ground(px, pz);
    [low, high] = [Math.min(low, y), Math.max(high, y)];
  }
  return steady(low, high);
}

/**
 * A wall in level parts, each no longer than an object may be.
 * @returns {{from: number, to: number, level: number, parts: {s: number, n: number}[], fresh: boolean}[]} `fresh`: a new object begins here
 */
function levels(site, leg, half) {
  const places = divided(site.line, leg, 2);
  const out = [];
  let since = places[0].n;
  for (let i = 0; i + 1 < places.length; i++) {
    const [a, b] = [places[i], places[i + 1]];
    const { low, high } = site.spread(leg, a.s, b.s, half);
    const level = steady(low, high) - site.line.sunk * UNDER;
    const last = out.at(-1);
    const fresh = !last || (Math.abs(a.n - Math.round(a.n)) < 1e-6 && Math.round(a.n) % (STRETCH / 2) === 0) || a.n - since > STRETCH / 2 + 0.1;
    if (fresh) since = a.n;
    if (last && !fresh && Math.abs(last.level - level) < 0.02) {
      last.to = b.s;
      last.parts.push(b);
    } else out.push({ from: a.s, to: b.s, level, parts: [a, b], fresh });
  }
  return out;
}

/** An outline for `Build.sweep`: a box with worn upper edges, open below. */
function outline(material, half, low, high, worn, { foot = 0.55, head = 0.95, top = material, round = false, ground = true } = {}) {
  const points = [
    { o: half, y: low, shade: foot, foot: ground },
    { o: half, y: high - worn, shade: head, material },
    { o: half - worn, y: high, shade: 1, material: top },
    { o: worn - half, y: high, shade: 1, material },
    { o: -half, y: high - worn, shade: head, material },
    { o: -half, y: low, shade: foot, foot: ground },
  ];
  return { material, points, round };
}

const pillar = (build, frame, high, sunk = SUNK) => {
  build.box("rubble_stone", { ...frame, o: [frame.o[0], frame.o[1] - sunk, frame.o[2]] }, [1, 1.32 * high + sunk, 1], { bevel: 0.07, foot: 0.55, sunk });
  build.box("trim_stone", { ...frame, o: [frame.o[0], frame.o[1] + 1.32 * high - 0.02, frame.o[2]] }, [1.24, 0.22, 1.24], { bevel: 0.07, foot: 0.8, bottom: true });
};
/** How far under a post or pillar the ground goes down. */
const drop = (site, frame, half) => {
  let low = frame.o[1];
  for (const x of [-half, half]) for (const z of [-half, half]) {
    const [px, , pz] = within(frame, x, 0, z);
    low = Math.min(low, site.below(px, pz));
  }
  return frame.o[1] - low + SUNK;
};

function gardenWall(site, legs) {
  const { line, high } = site;
  const tall = 1.1 * high;
  const body = outline("rubble_stone", 0.4, 0, tall, 0.06, { head: 0.92 });
  const cap = { material: "trim_stone", points: [
    { o: 0.51, y: tall - 0.02, shade: 0.8 }, { o: 0.51, y: tall + 0.135, shade: 0.92 }, { o: 0.445, y: tall + 0.2, shade: 1 }, { o: -0.445, y: tall + 0.2, shade: 1 },
    { o: -0.51, y: tall + 0.135, shade: 0.92 }, { o: -0.51, y: tall - 0.02, shade: 0.8 },
  ], round: true };
  for (const leg of legs) {
    let build = null;
    const parts = levels(site, leg, 0.4);
    for (const [i, part] of parts.entries()) {
      if (!build || part.fresh) build = site.object();
      build.sweep(site.stations(leg, part.from, part.to, 0.4, part.level), body);
      // Flat stones along the top, with a joint between them.
      const n = Math.max(1, Math.round((part.to - part.from) / 1.3));
      for (let k = 0; k < n; k++) {
        const [a, b] = [part.from + ((part.to - part.from) * k) / n + 0.015, part.from + ((part.to - part.from) * (k + 1)) / n - 0.015];
        build.sweep(site.stations(leg, a + 0.06, b - 0.06, 0.4, part.level), { ...cap, offset: Math.floor(dice(line, part.parts[0].n + k * 0.65, 2) * 128) / 32, level: part.level + (k % 3) }, { worn: 0.06 });
      }
      if (i === 0 && leg.begins) stone(build, leg, 0, part.level);
      if (i === parts.length - 1 && leg.ends) stone(build, leg, 1, part.level);
    }
  }
  function stone(build, leg, end, level) {
    // It ends in something's face: that is its end.
    if ((end ? leg.ends : leg.begins) === "face") return;
    const frame = site.own(leg, end);
    const post = site.shared(leg, end);
    const sunk = drop(site, frame, 0.5) - frame.o[1];
    frame.o[1] = Math.max(level, post ? steadyAt(site, frame, 0.5) : frame.o[1]);
    pillar(build, frame, Math.max(high, post?.of.height ?? 0), sunk + frame.o[1]);
  }
}

const MERLON = { wide: 1.05, tall: 0.95, deep: 0.5 };
/** So far from the middle of a tower the battlements of its walls begin: as much is free beside those of the tower as between two others. */
const BESIDE = 1.7;
/** So far beside an open gap is the middle of its tower. */
const TOWER = 1.2;

/** One on each side of a wall, unless there's no room in a tight bend. */
function merlons(build, frame, top, wide = 1, room = [true, true]) {
  for (const z of [-0.9, 0.9].filter((_, i) => room[i])) {
    build.box("castle_stone", placed(frame, 0, top + 0.15, z), [MERLON.wide * wide, MERLON.tall, MERLON.deep], { bevel: 0.05, foot: 0.75, head: 0.95 });
    build.box("trim_stone", placed(frame, 0, top + 1.05, z), [(MERLON.wide + 0.12) * wide, 0.16, 0.62], { bevel: 0.05, foot: 0.85 });
  }
}

/** Two cells square: where castle walls meet, turn or end. A little larger than the walls that go into it, so that no two faces lie in one place. */
function tower(build, frame, tall, sunk) {
  const base = { ...frame, o: [frame.o[0], frame.o[1] - sunk, frame.o[2]] };
  build.box("castle_stone", base, [2.06, tall + sunk, 2.06], { bevel: 0.05, foot: 0.55, head: 0.95, sunk });
  build.box("castle_stone", base, [2.46, 0.83 + sunk, 2.46], { bevel: 0.12, top: "trim_stone", foot: 0.55, head: 0.85, sunk });
  build.box("trim_stone", placed(frame, 0, tall - 0.15, 0), [2.36, 0.36, 2.36], { bevel: 0.07, foot: 0.7, bottom: true });
  for (const x of [-0.9, 0.9]) for (const z of [-0.9, 0.9]) {
    build.box("castle_stone", placed(frame, x, tall + 0.18, z), [0.72, 1.07, 0.72], { bevel: 0.05, foot: 0.75, head: 0.95 });
    build.box("trim_stone", placed(frame, x, tall + 1.2, z), [0.86, 0.16, 0.86], { bevel: 0.05, foot: 0.85 });
  }
}

const castleTall = ({ kind, height }) => (kind === "castle_wall_low" ? 3 : 5.4) * height;

function castleWall(site, legs) {
  const { line } = site;
  const tall = castleTall(line.thing);
  const body = outline("castle_stone", 1, 0, tall, 0.05);
  body.points[2].material = null; // hidden under the string course
  const plinth = outline("castle_stone", 1.2, 0, 0.8, 0.12, { head: 0.85, top: "trim_stone" });
  const course = { material: "trim_stone", points: [
    { o: 1.08, y: tall - 0.12, shade: 0.7 }, { o: 1.15, y: tall - 0.05, shade: 0.74 }, { o: 1.15, y: tall + 0.11, shade: 0.9 }, { o: 1.08, y: tall + 0.18, shade: 1 },
    { o: -1.08, y: tall + 0.18, shade: 1 }, { o: -1.15, y: tall + 0.11, shade: 0.9 }, { o: -1.15, y: tall - 0.05, shade: 0.74 }, { o: -1.08, y: tall - 0.12, shade: 0.7 },
  ], round: true };
  for (const leg of legs) {
    let build = null;
    const parts = levels(site, leg, 1);
    // The battlements stand between the towers, and an open gap has one on each side.
    const beside = (joint, there) => (there ? BESIDE : joint?.how === "opening" && joint.opening.as === "open" ? BESIDE + TOWER - joint.opening.leg : 0);
    const first = leg.from + beside(leg.first && leg.run.start, leg.sharpStart || leg.meets[0]);
    const last = leg.to - beside(leg.last && leg.run.end, leg.sharpEnd || leg.meets[1]);
    const spots = last - first > 0.9 ? divided(line, { ...leg, from: first, to: last }, 2, false, BESIDE, 5.5) : [];
    for (const [i, part] of parts.entries()) {
      if (!build || part.fresh) build = site.object();
      const stations = site.stations(leg, part.from, part.to, 1, part.level);
      for (const profile of [body, plinth, course]) build.sweep(stations, profile);
      for (let k = 0; k + 1 < spots.length; k++) {
        const [a, b] = [spots[k].s, spots[k + 1].s];
        const s = (a + b) / 2;
        // On the step between two parts it stands on the higher one; but not nearer to the next one where there is no step.
        const under = parts.filter((q) => q.to > s - 0.4 && q.from < s + 0.4).sort((q, r) => r.level - q.level || Number(q.from > s) - Number(r.from > s) || r.from - q.from)[0];
        if (under !== part || b - a < 0.9) continue;
        const p = site.way(leg, clamp(s, part.from, part.to));
        const { left = 2, right = 2 } = site.room(leg, s);
        const frame = upright(p.x, part.level, p.z, p.dx, p.dz);
        merlons(build, frame, tall, Math.min(1, (b - a) / 1.7), [left > 1.4 && open(frame, -0.9), right > 1.4 && open(frame, 0.9)]);
      }
      if (i === 0 && ["corner", "joint"].includes(leg.begins)) corner(build, leg, 0, part.level);
      if (i === parts.length - 1 && ["corner", "joint"].includes(leg.ends)) corner(build, leg, 1, part.level);
    }
  }
  /** Whether nobody walks over from another wall there: no battlements stand in the way. */
  function open(frame, z) {
    const [x, , y] = within(frame, 0, 0, z);
    return !line.arms.some((arm) => (x - arm.x) * arm.dx + (y - arm.z) * arm.dz > 0 && Math.abs((x - arm.x) * arm.dz - (y - arm.z) * arm.dx) < 1.35);
  }
  function corner(build, leg, end, level) {
    const frame = site.own(leg, end);
    const post = site.shared(leg, end);
    const sunk = drop(site, frame, 1.2) - frame.o[1];
    frame.o[1] = Math.max(level, post ? steadyAt(site, frame, 1) : frame.o[1]);
    tower(build, frame, post ? castleTall(post.of) : tall, sunk + frame.o[1]);
  }
}

// ---------------------------------------------------------------- hedge

const BLOSSOMS = { hedge_roses: 0, hedge_violet: 3 };

function hedge(site, legs) {
  const { line, high } = site;
  // A low hedge is smaller, a high one has a second row of leaves on top.
  const size = Math.min(1, high);
  const more = high > 1.12 ? 1.3 * high - 1.3 : 0;
  const color = BLOSSOMS[line.kind];
  const core = outline("leaf_green", 0.45 * size, 0, 1.196 * high, 0.12, { foot: 0.35, head: 0.75 });
  for (const leg of legs) {
    const places = divided(line, leg, LUMP * size);
    let build = null;
    let since = 0;
    const close = (to) => {
      if (build && to - since > 0.3) {
        // At the edge of a cliff its bare inside must not hang down over the rock.
        const stations = site.stations(leg, since + (since === leg.from ? 0.1 : 0), to - (to === leg.to ? 0.1 : 0), 0.45 * size);
        let from = 0;
        stations.forEach((p, i) => {
          const next = stations[i + 1];
          if (next && Math.abs(next.y - p.y) < EDGE) return;
          if (i > from) build.sweep(stations.slice(from, i + 1).map((p) => (p.y - p.foot > EDGE + SUNK ? { ...p, foot: p.y } : p)), core);
          from = i + 1;
        });
      }
      since = to;
    };
    places.slice(1).forEach((p, i) => {
      const before = places[i];
      if (!build || (Math.abs(before.n - Math.round(before.n)) < 1e-6 && Math.round(before.n) % 8 === 0)) {
        if (build) close(before.s);
        else since = before.s;
        build = site.object();
      }
      const n = (before.n + p.n) / 2;
      const s = (before.s + p.s) / 2;
      const frame = site.frame(leg, s);
      // On a slope the leaves lean along with it, or the bare inside would show between them.
      const [y0, y1] = [before.s, p.s].map((at) => site.way(leg, at)).map((at) => site.ground(at.x, at.z));
      const rise = Math.abs(y1 - y0) < EDGE * (p.s - before.s) ? (y1 - y0) / (p.s - before.s) : 0;
      // Over the edge of a cliff there are leaves above and below, or its bare end would show.
      if (Math.abs(y1 - y0) >= EDGE) for (const at of [before.s, p.s]) build.stamp(hedgeLump(Math.floor(dice(line, at) * 8)), site.frame(leg, at), size);
      const leaning = { ...frame, X: [frame.X[0], rise, frame.X[2]] };
      const back = (f) => ({ ...f, X: f.X.map((v) => -v), Z: f.Z.map((v) => -v) });
      const kind = Math.floor(dice(line, n) * 8);
      const turned = dice(line, n, 1) < 0.5 ? leaning : back(leaning);
      build.stamp(hedgeLump(kind), turned, size);
      if (more) build.stamp(hedgeLump((kind + 3) % 8), { ...turned, o: [frame.o[0], frame.o[1] + more, frame.o[2]] }, size);
      if (color === undefined) return;
      const count = Math.round(5 * size * (1 + more / 1.3));
      for (const side of [1, -1]) for (let k = 0; k < count; k++) {
        const roll = (what) => dice(line, n + k / 16, 20 + what + side);
        const t = roll(0);
        // Over its face and its top.
        const [y, z] = t < 0.6 ? [0.35 + (1.1 * size + more) * (t / 0.6), 0.72 * size] : [1.42 * size + more, 0.72 * size - (0.72 * size * (t - 0.6)) / 0.4];
        const x = (roll(2) - 0.5) * LUMP;
        blossom(build, placed(side > 0 ? frame : back(frame), x, y - 0.4 + rise * x * side, z, (roll(4) - 0.5) * 1.05), color);
      }
    });
    close(leg.to);
    // Leaves grow over a sharp corner, and over where others come to it.
    for (const end of [0, 1]) {
      if (!build || !(end ? leg.ends === "joint" || (leg.sharpEnd && (!leg.last || leg.run.round)) : leg.begins === "joint")) continue;
      build.stamp(hedgeLump(2), site.own(leg, end), size);
      if (more) build.stamp(hedgeLump(5), within0(site.own(leg, end), more), size);
    }
  }
}
const within0 = (frame, y) => ({ ...frame, o: [frame.o[0], frame.o[1] + y, frame.o[2]] });

// ---------------------------------------------------------------- where a path leads through

/** The leaf of a wooden gate, its hinge at the frame's place, along X. */
function leaf(build, frame, long, high, n, iron) {
  const at = (x, y, z) => within(frame, x, y * high, z);
  const side = frame.Z;
  // On stone it hangs in two iron bands; on a post it is against the wood.
  if (iron) for (const y of [0.35, 1.2]) for (const z of [-0.075, 0.075]) build.beam("iron", at(-0.16, y, z * 0.6), at(0.62, y, z), 0.09, 0.05, side);
  for (const [k, y] of [0.35, 0.8, 1.2].entries()) build.beam("crate_wood", at(0.05, y, 0), at(long, y, 0), 0.17, 0.1, side, { offset: [k * 0.4, n + k * 0.7] });
  for (const x of [0.1, long - 0.05]) build.beam("timber", at(x, 0.15, 0.02), at(x, 1.4, 0.02), 0.16, 0.12, side, { offset: [x, n] });
  build.beam("timber", at(0.12, 0.35, 0.05), at(long - 0.1, 1.2, 0.05), 0.13, 0.08, side, { offset: [n, 0.4] });
}

/** The two tall posts beside a gate or a gap, with a cap on each. */
function gatePosts(site, build, frames, high) {
  frames.forEach((frame, i) => {
    post(build, frame, 1.85 * high, [i * 0.6, i * 1.3], 0.34);
    build.box("crate_wood", placed(frame, 0, 1.85 * high, 0), [0.46, 0.14, 0.46], { bevel: 0.05, bottom: true });
  });
}

/** Swings the leaves of a wooden gate open between two posts that stand `width` apart. */
function leaves(site, build, frames, width, high, iron = false) {
  const [a, b] = frames;
  const inside = away(site, frames);
  const free = width - 0.34;
  const double = free > 1.95;
  const long = (double ? free / 2 : free) - 0.02;
  const open = (78 * Math.PI) / 180;
  // Hinged at the inner side of the post, and swung away.
  const hinge = (frame, way, n) => {
    const X = frame.X.map((v) => v * way);
    const out = { ...frame, X, Z: frame.Z.map((v) => v * way) };
    const at = placed(out, 0.14, 0, inside * way * 0.1, -open * inside * way);
    leaf(build, at, long, high, n, iron);
  };
  hinge(a, 1, 0);
  if (double) hinge(b, -1, 0.5);
}

/** The side its gate opens to: into what the line goes round, or away from who looks at it from the south. 1: to the right of the line. */
function away({ line }, [a, b]) {
  const { course } = line;
  if (course.closed) return course.turned(course.long - 1e-6) > 0 ? 1 : -1;
  const [dx, dz] = [b.o[0] - a.o[0], b.o[2] - a.o[2]];
  // Right of the line is (-dz, dx).
  return Math.abs(dx) > Math.abs(dz) * 0.2 ? (dx > 0 ? -1 : 1) : -dz > 0 ? 1 : -1;
}

function palisadeGate(site, build, frame, width, high, feet) {
  const lift = Math.max(1, high);
  const half = width / 2;
  const at = (x, y, z) => within(frame, x, y, z);
  feet.forEach((sunk, i) => {
    const s = i ? 1 : -1;
    const main = placed(frame, s * (half + 0.42), -sunk, 0);
    build.lathe("bark", main, [[0.42, 0], [0.36, 4.7 * lift + sunk]], 10, (t) => 0.5 + 0.45 * t, { cap: "crate_wood", offset: i });
    const small = placed(frame, s * (half + 0.82), -sunk, 0);
    build.lathe("bark", small, [[0.26, 0], [0.25, 2.6 * high + sunk]], 8, (t) => 0.5 + 0.42 * t, { offset: i + 1 });
    build.lathe("crate_wood", placed(frame, s * (half + 0.82), 0, 0), [[0.25, 2.6 * high], [0, 3.1 * high]], 8, (t) => 0.8 + 0.2 * t);
    build.beam("timber", at(s * (half + 0.42), 3.2 * lift, 0), at(s * (half - 0.43), 4.05 * lift, 0), 0.3, 0.3, frame.Z);
  });
  build.beam("timber", at(-half - 1.17, 4.2 * lift, 0), at(half + 1.17, 4.2 * lift, 0), 0.42, 0.42, frame.Z, { bevel: 0.08 });
  const board = Math.min(1.7, width * 0.72);
  build.box("crate_wood", placed(frame, 0, 3.15 * lift, 0.3), [board, 0.85, 0.12], { bevel: 0.04, bottom: true, grain: 0 });
  for (const s of [-1, 1]) build.beam("iron", at(s * board * 0.35, 3.15 * lift + 0.8, 0.3), at(s * board * 0.35, 4.2 * lift, 0.24), 0.07, 0.07, frame.Z);
}

/** Masonry with an arched way through it. `castle`: as thick as a castle's wall, with battlements; else a garden's arch. */
function stoneGate(site, build, frame, width, legs, feet, { castle, tall, grille }) {
  const deep = castle ? 2 : 1;
  const high = castle ? 4.4 : 3.9;
  const arch = archOf(width, high, Math.min(width / 2, castle ? 2.4 : 2));
  const half = width / 2;
  legs.forEach((leg, i) => {
    const s = i ? 1 : -1;
    const sunk = feet[i];
    const x = s * (half + leg / 2);
    build.box("castle_stone", placed(frame, x, -sunk, 0), [leg, tall + sunk, deep], { bevel: 0.04, top: "trim_stone", foot: 0.55, head: 0.95, sunk, offset: [s * 2, 0] });
    build.box("castle_stone", placed(frame, x + s * 0.06, -sunk, 0), [Math.max(0.3, leg - 0.1), 0.8 + sunk, deep + 0.4], { bevel: 0.12, top: "trim_stone", foot: 0.55, head: 0.85, sunk });
  });
  archway(build, frame, arch, tall, deep, Math.min(0.9, deep * 0.8));
  const long = width + legs[0] + legs[1];
  const middle = (legs[1] - legs[0]) / 2;
  if (!castle) {
    build.box("trim_stone", placed(frame, middle, tall - 0.05, 0), [long + 0.3, 0.34, deep + 0.35], { bevel: 0.08, bottom: true, foot: 0.8 });
    return;
  }
  build.box("trim_stone", placed(frame, middle, tall - 0.12, 0), [long + 0.02, 0.3, deep + 0.3], { bevel: 0.07, foot: 0.7, bottom: true });
  const n = Math.max(1, Math.round(long / 2));
  for (let i = 0; i < n; i++) merlons(build, placed(frame, middle + ((i + 0.5) / n - 0.5) * long, 0, 0), tall);
  if (!grille) return;
  // A grating drawn up into the arch: only its points are seen.
  const bars = Math.floor((width - 0.1) / 0.55);
  const [low, up] = [high - 1.5, high - 0.3];
  for (let i = 0; i < bars; i++) build.box("iron", placed(frame, (i - (bars - 1) / 2) * 0.55, low, 0), [0.12, up - low, 0.12], { bevel: 0.02, bottom: true });
  for (let y = low + 0.4; y < up; y += 0.6) build.box("iron", placed(frame, 0, y, 0), [width - 0.1, 0.12, 0.1], { bevel: 0.02, bottom: true });
}


function opening(site, o) {
  const { line, ground, high } = site;
  if (o.as === "closed" || o.beyond) return;
  const [ax, az] = o.a;
  const [bx, bz] = o.b;
  const long = Math.hypot(bx - ax, bz - az);
  if (long < 0.2) return;
  const build = site.object(o);
  const dir = [(bx - ax) / long, (bz - az) / long];
  const side = (x, z) => ground(x, z);
  const [mx, mz] = [(ax + bx) / 2, (az + bz) / 2];
  const middle = side(mx, mz);
  // Posts on a raised path stand inside its edge.
  const inset = o.lifted ? 0.35 : 0;
  /** Beside its first (0) or second side (1): so far away from the opening, or for less than 0 into it. */
  const at = (i, off) => {
    const [[x, z], [dx, dz]] = [i ? o.b : o.a, o.ways[i]];
    const [px, pz] = [x + dx * off * (i ? 1 : -1), z + dz * off * (i ? 1 : -1)];
    return upright(px, side(px, pz), pz, dx, dz);
  };
  const stone = o.as === "arch" || (o.as === "gate" && line.kind.startsWith("castle"));
  const kind = line.kind;
  // Where it comes to a wall, that is its side.
  const sides = [0, 1].filter((i) => !o.bare?.[i]);
  if (stone || (kind === "palisade" && o.as === "gate")) {
    const frame = upright(mx, middle, mz, ...dir);
    // It stands level on the higher side, and reaches down to the ground on both.
    let top = middle;
    const feet = [[ax, az, -1], [bx, bz, 1]].map(([x, z, s]) => {
      let low = Infinity;
      for (const t of [0.1, o.leg / 2, Math.max(0.1, o.leg - 0.1)]) for (const w of [-1, 0, 1]) {
        const y = side(x + dir[0] * s * t - dir[1] * w * line.half, z + dir[1] * s * t + dir[0] * w * line.half);
        low = Math.min(low, y);
        top = Math.max(top, y);
      }
      return low;
    });
    frame.o[1] = top;
    const sunk = feet.map((y) => Math.max(0, top - y) + SUNK);
    if (!stone) return palisadeGate(site, build, frame, long, high, sunk);
    const castle = kind.startsWith("castle");
    const legs = [o.leg, o.leg].map((l) => Math.max(0.4, l));
    return stoneGate(site, build, frame, long, legs, sunk, { castle, tall: castle ? Math.max(5.4, castleTall(line.thing)) : 4.9, grille: o.as === "gate" });
  }
  if (kind === "low_wall") {
    for (const i of sides) {
      const frame = at(i, 0.5);
      pillar(build, frame, high, drop(site, frame, 0.5));
    }
    if (o.as === "gate") leaves(site, build, [at(0, 0.05), at(1, 0.05)], long + 0.1, high, true);
    return;
  }
  if (kind.startsWith("castle")) {
    for (const i of sides) {
      const frame = at(i, TOWER);
      tower(build, frame, castleTall(line.thing), drop(site, frame, 1.2));
    }
    return;
  }
  if (kind === "palisade") {
    for (const i of sides) cornerLog(build, at(i, 0.44 - inset * 2), high);
    return;
  }
  const beside = kind === "fence" ? 0 : 0.17;
  const frames = [at(0, beside - inset), at(1, beside - inset)];
  gatePosts(site, build, frames.filter((_, i) => sides.includes(i)), high);
  if (o.as === "gate") leaves(site, build, frames, Math.hypot(frames[1].o[0] - frames[0].o[0], frames[1].o[2] - frames[0].o[2]), high);
}

// ---------------------------------------------------------------- all of it

const BUILDERS = { fence, palisade, low_wall: gardenWall, hedge, hedge_roses: hedge, hedge_violet: hedge, castle_wall: castleWall, castle_wall_low: castleWall };

/** What was built of the lines of a map last: line id → `{line, high, asked, sign, stretches}`, `asked` being every height that was looked up. */
const built = new WeakMap();

/** What a line looks like, built anew only if it's another one or the ground is other where it was looked at. */
function builtOf(map, line) {
  // Paths may have laid other ground: then `changes` says so after this.
  surfaceOf(map);
  if (!built.has(map)) built.set(map, new Map());
  const known = built.get(map);
  const had = known.get(line.id);
  if (had?.line === line) {
    if (had.high === changes.high) return had;
    const { asked } = had;
    const ground = groundOf(map);
    let i = 0;
    while (i < asked.length && ground(asked[i], asked[i + 1], asked[i + 2]) === asked[i + 3]) i += 4;
    if (i === asked.length) {
      had.high = changes.high;
      return had;
    }
  }
  const site = new Site(map, line);
  for (const run of line.runs) BUILDERS[line.kind](site, legsOf(line, run));
  for (const o of line.openings) opening(site, o);
  const stretches = [];
  for (const { build, opening: place } of site.stretches) {
    const parts = build.parts();
    if (!parts.length) continue;
    for (const part of parts) Object.assign(part, { stretch: stretches.length }, place && { opening: { ...place } });
    stretches.push(parts);
  }
  const { asked } = site;
  let [a, b] = [0x811c9dc5, 0x9e3779b9];
  const add = (v) => {
    const n = Math.round(v * 1000) | 0;
    a = Math.imul(a ^ n, 0x01000193);
    b = Math.imul(b ^ (n + (b >>> 13)), 0x85ebca6b);
  };
  asked.forEach(add);
  for (const place of line.standing()) place.forEach(add);
  const now = { line, high: changes.high, asked, stretches, sign: `${line.kind} ${line.thing.height} ${line.state} ${a} ${b}` };
  known.set(line.id, now);
  return now;
}

/** Everything the look of a line depends on, as one text: the same one looks the same. */
export const signOf = (map, line) => builtOf(map, line).sign;

/** @param {import("./drawnrules.js").Line} line @returns {import("./mesh.js").Part[][]} */
export const partsOfLine = (map, line) => builtOf(map, line).stretches;
