/**
 * The way a drawn line takes: a smooth curve through its few points, and the few points for what a hand drew.
 *
 *     const course = courseFor(thing);         // of a drawn line or a path: {points, closed}
 *     course.long                              // its length in cells
 *     course.at(3.5)                           // {x, z, dx, dz}: the place 3.5 cells along, and where it's heading
 *     course.near(x, z)                        // {s, x, z, distance}: the nearest place on it
 *     simplify(trail, { straight: true })      // points for a trail of the pointer
 *
 * **The curve** goes through every point. Between two points it depends only on those two and their neighbours, so pulling one leaves the
 * rest where it is. (It is a centripetal Catmull-Rom curve: unlike the plain one it makes no loops where points are unevenly spaced.) Two
 * points at the same place are a sharp corner: the curve ends there and begins anew.
 */

import { clamp } from "./shapes.js";

/** Points closer than this are at the same place. */
const SAME = 0.02;
/** Length of the short straight lines a curve is made of. */
const FINE = 0.125;
/** How far apart {@link courseOf} gives its places. */
const STEP = 0.25;
/** A line that ends this close to its beginning goes all the way round, if it is at least so long. */
export const CLOSES = { reach: 0.75, least: 5 };

/** The points without repetitions: `{x, z, sharp}`, sharp where two or more lie on each other. */
function knotsOf(points) {
  const out = [];
  for (const [x, z] of points) {
    const last = out.at(-1);
    if (last && Math.hypot(x - last.x, z - last.z) < SAME) last.sharp = true;
    else out.push({ x, z, sharp: false });
  }
  return out;
}

export class Course {
  /** @param {[number, number][]} points @param {boolean} closed */
  constructor(points, closed) {
    const knots = knotsOf(points);
    const [first, last] = [knots[0], knots.at(-1)];
    const gap = knots.length > 2 ? Math.hypot(last.x - first.x, last.z - first.z) : Infinity;
    if (!closed && knots.length > 3 && gap < CLOSES.reach) {
      let around = 0;
      for (let i = 1; i < knots.length; i++) around += Math.hypot(knots[i].x - knots[i - 1].x, knots[i].z - knots[i - 1].z);
      closed = around >= CLOSES.least;
    }
    // The end lies on the beginning: that is one point.
    if (closed && knots.length > 3 && gap < CLOSES.reach) first.sharp ||= knots.pop().sharp;
    // Between two sharp corners the beginning is one too: somebody drew it corner by corner.
    if (closed && knots.length > 2 && knots[1].sharp && knots.at(-1).sharp) first.sharp = true;
    /** Whether it goes all the way round. */
    this.closed = closed && knots.length > 2;
    this.knots = knots;
    /** Where the sharp corners are, as lengths along it; not the ends of an open line. */
    this.corners = [];
    /** Where each knot lies. */
    this.stops = [0];
    const [xs, zs, ss, dxs, dzs] = [[], [], [], [], []];
    const n = knots.length;
    const legs = this.closed ? n : n - 1;
    const knot = (i) => (this.closed ? knots[((i % n) + n) % n] : knots[i]);
    let s = 0;
    for (let i = 0; i < legs; i++) {
      const [b, c] = [knot(i), knot(i + 1)];
      const a = b.sharp ? null : knot(i - 1);
      const d = c.sharp ? null : knot(i + 2);
      const [m, k] = tangents(a, b, c, d);
      const long = Math.hypot(c.x - b.x, c.z - b.z);
      const steps = Math.max(2, Math.ceil((long * 1.15) / FINE));
      for (let j = i && !b.sharp ? 1 : 0; j <= steps; j++) {
        const t = j / steps;
        const [t2, t3] = [t * t, t * t * t];
        const x = (2 * t3 - 3 * t2 + 1) * b.x + (t3 - 2 * t2 + t) * m[0] + (3 * t2 - 2 * t3) * c.x + (t3 - t2) * k[0];
        const z = (2 * t3 - 3 * t2 + 1) * b.z + (t3 - 2 * t2 + t) * m[1] + (3 * t2 - 2 * t3) * c.z + (t3 - t2) * k[1];
        let dx = (6 * t2 - 6 * t) * (b.x - c.x) + (3 * t2 - 4 * t + 1) * m[0] + (3 * t2 - 2 * t) * k[0];
        let dz = (6 * t2 - 6 * t) * (b.z - c.z) + (3 * t2 - 4 * t + 1) * m[1] + (3 * t2 - 2 * t) * k[1];
        const l = Math.hypot(dx, dz);
        if (l > 1e-9) [dx, dz] = [dx / l, dz / l];
        else [dx, dz] = [(c.x - b.x) / long, (c.z - b.z) / long];
        if (xs.length && !(j === 0 && b.sharp)) s += Math.hypot(x - xs.at(-1), z - zs.at(-1));
        xs.push(x);
        zs.push(z);
        ss.push(s);
        dxs.push(dx);
        dzs.push(dz);
      }
      this.stops.push(s);
      if (c.sharp && i < legs - 1) this.corners.push(s);
    }
    if (!legs && n) [xs[0], zs[0], ss[0], dxs[0], dzs[0]] = [first.x, first.z, 0, 1, 0];
    if (this.closed) this.stops.pop();
    /** Whether a closed line has a sharp corner where it begins. */
    this.sharpStart = this.closed && first.sharp;
    this.long = s;
    this.xs = Float64Array.from(xs);
    this.zs = Float64Array.from(zs);
    this.ss = Float64Array.from(ss);
    this.dxs = Float64Array.from(dxs);
    this.dzs = Float64Array.from(dzs);
    let box = { x0: Infinity, z0: Infinity, x1: -Infinity, z1: -Infinity };
    for (let i = 0; i < xs.length; i++) box = { x0: Math.min(box.x0, xs[i]), z0: Math.min(box.z0, zs[i]), x1: Math.max(box.x1, xs[i]), z1: Math.max(box.z1, zs[i]) };
    this.box = box;
  }

  /** Whether there is anything to build along. */
  get empty() {
    return this.long < 0.05;
  }

  /** A length along it as one between 0 and its own, for lines that go round. */
  wrap(s) {
    if (!this.closed) return s;
    const t = s % this.long;
    return t < 0 ? t + this.long : t;
  }

  /**
   * The place at a length along it. Beyond the ends of an open line it goes on straight; a closed one goes round.
   * @param {number} [side] which way it's heading right at a sharp corner: -1 as it arrives, 1 as it leaves
   * @returns {{x: number, z: number, dx: number, dz: number}}
   */
  at(s, side = 1) {
    const { ss, xs, zs, dxs, dzs, long } = this;
    if (this.closed) s = side < 0 && Math.abs(s - long) < 1e-9 ? long : this.wrap(s);
    const n = ss.length;
    if (s <= 0 && !(this.closed && s === 0) && s < -1e-9) return { x: xs[0] + dxs[0] * s, z: zs[0] + dzs[0] * s, dx: dxs[0], dz: dzs[0] };
    if (s > long + 1e-9) return { x: xs[n - 1] + dxs[n - 1] * (s - long), z: zs[n - 1] + dzs[n - 1] * (s - long), dx: dxs[n - 1], dz: dzs[n - 1] };
    // The last place at or before s; before a corner, the first one there.
    let [lo, hi] = [0, n - 1];
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (side < 0 ? ss[mid] < s - 1e-9 : ss[mid] <= s + 1e-9) lo = mid;
      else hi = mid - 1;
    }
    if (lo >= n - 1) return { x: xs[n - 1], z: zs[n - 1], dx: dxs[n - 1], dz: dzs[n - 1] };
    const wide = ss[lo + 1] - ss[lo];
    const t = wide > 1e-12 ? clamp((s - ss[lo]) / wide, 0, 1) : side < 0 ? 0 : 1;
    let dx = dxs[lo] + (dxs[lo + 1] - dxs[lo]) * t;
    let dz = dzs[lo] + (dzs[lo + 1] - dzs[lo]) * t;
    const l = Math.hypot(dx, dz) || 1;
    [dx, dz] = [dx / l, dz / l];
    return { x: xs[lo] + (xs[lo + 1] - xs[lo]) * t, z: zs[lo] + (zs[lo + 1] - zs[lo]) * t, dx, dz };
  }

  /** The nearest place on it. @returns {{s: number, x: number, z: number, distance: number}} */
  near(x, z) {
    const { xs, zs, ss } = this;
    let [best, s, bx, bz] = [Infinity, 0, xs[0], zs[0]];
    if (xs.length === 1) best = (x - bx) ** 2 + (z - bz) ** 2;
    for (let i = 0; i + 1 < xs.length; i++) {
      const [rx, rz] = [xs[i + 1] - xs[i], zs[i + 1] - zs[i]];
      const l = rx * rx + rz * rz;
      const t = l > 1e-12 ? clamp(((x - xs[i]) * rx + (z - zs[i]) * rz) / l, 0, 1) : 0;
      const [px, pz] = [xs[i] + rx * t, zs[i] + rz * t];
      const d = (x - px) ** 2 + (z - pz) ** 2;
      if (d < best) [best, s, bx, bz] = [d, ss[i] + (ss[i + 1] - ss[i]) * t, px, pz];
    }
    return { s, x: bx, z: bz, distance: Math.sqrt(best) };
  }

  /** How far the line turns between two lengths, in radians: left and right cancel each other out. */
  turning(from, to) {
    const [a, b] = [this.at(from), this.at(to, -1)];
    // In steps, so that more than half a turn counts too.
    let [sum, last] = [0, a];
    const steps = Math.max(1, Math.ceil((to - from) / 0.5));
    for (let i = 1; i <= steps; i++) {
      const next = i === steps ? b : this.at(from + ((to - from) * i) / steps);
      sum += Math.atan2(last.dx * next.dz - last.dz * next.dx, last.dx * next.dx + last.dz * next.dz);
      last = next;
    }
    return sum;
  }

  /** How far the line has turned up to a length along it, corners included, in radians: to the right is more. */
  turned(s) {
    const { ss, dxs, dzs, long } = this;
    if (!this.turns) {
      this.turns = new Float64Array(ss.length);
      for (let i = 1; i < ss.length; i++) this.turns[i] = this.turns[i - 1] + Math.atan2(dxs[i - 1] * dzs[i] - dzs[i - 1] * dxs[i], dxs[i - 1] * dxs[i] + dzs[i - 1] * dzs[i]);
    }
    const rounds = this.closed ? Math.floor(s / long) : 0;
    const t = clamp(s - rounds * long, 0, long);
    let [lo, hi] = [0, ss.length - 1];
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (ss[mid] <= t + 1e-9) lo = mid;
      else hi = mid - 1;
    }
    const next = Math.min(lo + 1, ss.length - 1);
    const part = ss[next] > ss[lo] ? (t - ss[lo]) / (ss[next] - ss[lo]) : 0;
    return rounds * this.turns.at(-1) + this.turns[lo] + (this.turns[next] - this.turns[lo]) * part;
  }

  /** Places every quarter of a cell or a little closer, the corners and both ends among them. */
  places(step = STEP) {
    if (this.known?.step === step) return this.known.list;
    const list = [];
    const ends = [0, ...this.corners, this.long];
    for (let i = 0; i + 1 < ends.length; i++) {
      const [from, to] = [ends[i], ends[i + 1]];
      const n = Math.max(1, Math.ceil((to - from) / step - 1e-6));
      for (let k = 0; k <= n; k++) {
        // A corner is there twice: as the line arrives, and as it leaves.
        const s = from + ((to - from) * k) / n;
        const { x, z, dx, dz } = this.at(s, k === n ? -1 : 1);
        list.push({ x, z, s, dir: [dx, dz] });
      }
    }
    this.known = { step, list };
    return list;
  }
}

/** The curve's direction and speed at b and c, between its neighbours a and d; `null` where it ends or has a corner. */
function tangents(a, b, c, d) {
  const root = (p, q) => Math.sqrt(Math.max(1e-6, Math.hypot(q.x - p.x, q.z - p.z)));
  const t = root(b, c);
  const run = [c.x - b.x, c.z - b.z];
  const at = (p, q, r, t0, t1) => ["x", "z"].map((k) => ((q[k] - p[k]) / t0 - (r[k] - p[k]) / (t0 + t1) + (r[k] - q[k]) / t1) * t);
  let m = a && at(a, b, c, root(a, b), t);
  let k = d && at(b, c, d, t, root(c, d));
  // At an end it goes on bending as it does at the other side, as a hand does.
  if (!m && !k) return [run, run];
  if (!m) m = run.map((v, i) => 2 * v - k[i]);
  if (!k) k = run.map((v, i) => 2 * v - m[i]);
  return [m, k];
}

const courses = new WeakMap();

/** The course of a drawn line or a path. Worked out once: whoever changes a thing puts a new one in its place (`updateDrawn`). @returns {Course} */
export function courseFor(thing) {
  const had = courses.get(thing);
  if (had && had.points === thing.points && had.closed === thing.closed) return had.course;
  const course = new Course(thing.points, Boolean(thing.closed));
  courses.set(thing, { points: thing.points, closed: thing.closed, course });
  return course;
}

/**
 * The way a thing takes, for handles and for finding what is near.
 * @param {{points: [number, number][], closed?: boolean}} thing a drawn line or a path
 * @returns {{x: number, z: number, s: number, dir: [number, number]}[]} every quarter of a cell or a little closer; `s` is the length up to there.
 *   A sharp corner is there twice, with both directions
 */
export const courseOf = (thing) => (thing.points?.length ? courseFor(thing).places() : []);

// ---------------------------------------------------------------- from a hand's trail to points

/** How far apart a trail's places are looked at, and how many to either side are blended: a hand trembles. */
const LOOK = 0.25;
const BLEND = 3;
/** A point is set after so much bending, or so many cells. */
const BEND = (50 * Math.PI) / 180;
const LONGEST = 5;
const SHORTEST = 1.5;
/** So far behind the pointer everything stays as it is, in steps of {@link LOOK}. */
const SETTLED = 5;

/** A trail's places at even steps. The last step isn't among them: it isn't full yet. */
function evenly(trail, step) {
  const out = [[...trail[0]]];
  let left = step;
  for (let i = 1; i < trail.length; i++) {
    let [ax, az] = trail[i - 1];
    const [bx, bz] = trail[i];
    let long = Math.hypot(bx - ax, bz - az);
    while (long >= left) {
      const t = left / long;
      [ax, az] = [ax + (bx - ax) * t, az + (bz - az) * t];
      out.push([ax, az]);
      long -= left;
      left = step;
    }
    left -= long;
  }
  return out;
}

const tidy = ([x, z]) => [Math.round(x * 100) / 100 + 0, Math.round(z * 100) / 100 + 0];

/**
 * The points for what a hand drew. Called with the whole trail again for every frame of a drag: what it gave for the part drawn a moment ago
 * stays as it is while the trail grows, so nothing but the last few cells moves. The last point is always where the trail ends.
 *
 * @param {[number, number][]} trail where the pointer went
 * @param {object} [options]
 * @param {boolean} [options.straight] only runs along x, along z and at 45 degrees, with sharp corners, on the grid
 * @param {boolean} [options.crossings] straight runs go over the grid's crossings and not the middles of its cells: for what is an even number of cells
 *   wide (`even` in `DRAWN`)
 * @returns {[number, number][]}
 */
export function simplify(trail, { straight = false, crossings = false } = {}) {
  if (!trail.length) return [];
  if (straight) return straightened(trail, crossings);
  const end = trail.at(-1);
  const raw = evenly(trail, LOOK);
  // Everything below looks only at places whose neighbours are all there: they never change again.
  const calm = [];
  for (let i = 0; i + BLEND < raw.length; i++) {
    const r = Math.min(BLEND, i);
    let [x, z] = [0, 0];
    for (let k = -r; k <= r; k++) {
      x += raw[i + k][0];
      z += raw[i + k][1];
    }
    calm.push([x / (2 * r + 1), z / (2 * r + 1)]);
  }
  const points = [trail[0]];
  let [from, bent] = [0, 0];
  for (let i = 2; i < calm.length; i++) {
    const [a, b, c] = [calm[i - 2], calm[i - 1], calm[i]];
    const [ux, uz, vx, vz] = [b[0] - a[0], b[1] - a[1], c[0] - b[0], c[1] - b[1]];
    if (i - 2 >= from) bent += Math.abs(Math.atan2(ux * vz - uz * vx, ux * vx + uz * vz));
    // b is the place in question, and has to be far enough behind the pointer.
    if (raw.length - i < SETTLED) break;
    const long = (i - 1 - from) * LOOK;
    if (long < SHORTEST || (bent < BEND && long < LONGEST)) continue;
    points.push(b);
    [from, bent] = [i - 1, 0];
  }
  if (trail.length > 1) points.push(end);
  return points.map(tidy);
}

/** The eight ways straight runs go. */
const WAYS = Array.from({ length: 8 }, (_, k) => [Math.sign(Math.round(Math.cos((k * Math.PI) / 4) * 2)), Math.sign(Math.round(Math.sin((k * Math.PI) / 4) * 2))]);
const wayOf = (dx, dz) => WAYS[((Math.round(Math.atan2(dz, dx) / (Math.PI / 4)) % 8) + 8) % 8];
/** So far beside a run, and heading another way, the hand has turned a corner. */
const ASIDE = 0.8;
const HEADING = 5;

function straightened(trail, crossings) {
  const snap = (v) => (crossings ? Math.round(v) + 0 : Math.floor(v) + 0.5);
  const raw = [...evenly(trail, LOOK), trail.at(-1)];
  const corners = [[snap(trail[0][0]), snap(trail[0][1])]];
  let [start, way] = [0, null];
  /** How many cells along a way a place is from the last corner, and how far beside it. */
  const along = ([dx, dz], [x, z]) => {
    const [cx, cz] = corners.at(-1);
    const l = dx * dx + dz * dz;
    return { t: ((x - cx) * dx + (z - cz) * dz) / l, aside: Math.abs((x - cx) * dz - (z - cz) * dx) / Math.sqrt(l) };
  };
  /** The way to a place from where the hand really began: the corner's cell may lie to one side of that. */
  const wayTo = ([x, z]) => {
    const [cx, cz] = start ? corners.at(-1) : raw[0];
    return Math.hypot(x - cx, z - cz) < 0.75 ? null : wayOf(x - cx, z - cz);
  };
  for (let i = HEADING; i < raw.length - 1; i++) {
    if (i - start < HEADING) continue;
    const heading = wayOf(raw[i][0] - raw[i - HEADING][0], raw[i][1] - raw[i - HEADING][1]);
    way ??= heading;
    // As long as it isn't clear yet, the way is where the hand is now.
    if (along(way, raw[i]).aside < ASIDE && along(way, raw[i]).t < 3) way = wayTo(raw[i]) ?? way;
    if (heading === way) continue;
    // It turned where it's furthest off the straight way from there to here. Only what it did since then says where it's going.
    const [ax, az] = raw[start];
    const [bx, bz] = [raw[i][0] - ax, raw[i][1] - az];
    let [k, far] = [i, 0];
    for (let j = start; j < i; j++) {
      const off = Math.abs((raw[j][0] - ax) * bz - (raw[j][1] - az) * bx);
      if (off > far) [k, far] = [j, off];
    }
    if (i - k < HEADING || along(way, raw[k]).t < 0.5) continue;
    // Slowly drifting off isn't a corner.
    if (heading[0] * way[0] + heading[1] * way[1] > 0 && along(way, raw[i]).aside < ASIDE) continue;
    const steps = Math.round(along(way, raw[k]).t);
    const [cx, cz] = corners.at(-1);
    corners.push([cx + way[0] * steps, cz + way[1] * steps]);
    start = k;
    way = heading;
  }
  const last = raw.at(-1);
  // The corner's cell may lie half a cell beside where the hand began.
  const final = wayTo(last) ? way && along(way, last).aside < ASIDE + (start ? 0 : 0.7) ? way : wayTo(last) : null;
  if (final) {
    const steps = Math.round(along(final, last).t);
    const [cx, cz] = corners.at(-1);
    if (steps > 0) corners.push([cx + final[0] * steps, cz + final[1] * steps]);
  }
  // Every corner between the ends is a sharp one.
  return corners.flatMap((p, i) => (i && i < corners.length - 1 ? [p, [...p]] : [p]));
}
