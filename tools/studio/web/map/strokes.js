/**
 * What becomes of a hand's movements when it draws, pulls and rubs out lines: the pointer's places go in, points for `lib/map/drawn.js` come out.
 * Nothing here knows of the page or the mouse.
 */

import { DRAWN, cutDrawn, cutRoad, simplify } from "/lib/map/index.js";
import { courseFor } from "/lib/map/drawncourse.js";

const far = ([ax, az], [bx, bz]) => Math.hypot(bx - ax, bz - az);
/** Places of a trail are at least so far apart. */
const STEP = 0.25;
/** Going back over the trail takes it away again: so near it, and so far back along it. Nobody draws a loop this small on purpose. */
const BACK = { near: 0.6, least: 1.2, most: 4.5 };

/** Half as wide as a line or path is. */
export const halfOf = (list, thing) => (list === "roads" ? thing.width : DRAWN[thing.kind].thick) / 2;

/** Where the hand went. */
export class Trail {
  /** @param {[number, number]} start */
  constructor(start) {
    this.places = [start];
    this.long = 0;
  }
  step(place) {
    const { places } = this;
    const last = places.at(-1);
    if (far(last, place) < STEP) return;
    let way = far(last, place);
    for (let i = places.length - 2; i >= 0 && way < BACK.most; i--) {
      way += far(places[i], places[i + 1]);
      if (way < BACK.least || far(places[i], place) > BACK.near) continue;
      places.length = i + 1;
      this.long = places.reduce((sum, p, k) => (k ? sum + far(places[k - 1], p) : 0), 0);
      return;
    }
    this.long += far(last, place);
    places.push(place);
  }
  /** The mouse may leap over several cells at once. */
  to(place) {
    const last = this.places.at(-1);
    const n = Math.max(1, Math.ceil(far(last, place) / 0.4));
    for (let k = 1; k <= n; k++) this.step([last[0] + ((place[0] - last[0]) * k) / n, last[1] + ((place[1] - last[1]) * k) / n]);
  }
  /** All of it, up to where the hand is now. */
  upTo(at) {
    const { places } = this;
    return far(places.at(-1), at) < 0.02 ? places : [...places, at];
  }
}

/** Straight runs that go on from a place, on cells that lie as that place does. */
export function straightOn(trail, from, crossings) {
  const snap = (v) => (crossings ? Math.round(v) : Math.floor(v) + 0.5);
  const off = from.map((v) => v - snap(v));
  return simplify(trail.map((p) => p.map((v, i) => v - off[i])), { straight: true, crossings }).map((p) => p.map((v, i) => Math.round((v + off[i]) * 100) / 100));
}

/** So near its line the hand goes along it: back to shorten it, or on again. */
const LANE = 0.8;
/** The end itself is led elsewhere by so much; beyond that the line is drawn on. */
const MOVES = 2;
/** Something that was drawn stays at least so long. */
const LEAST = 1;

/** Someone holds the end of a line: back along it makes it shorter, out over its end it goes on. */
export class Pull {
  /** @param {"drawn" | "roads"} list @param {object} thing @param {"start" | "end"} end */
  constructor(list, thing, end) {
    Object.assign(this, { list, thing, end });
    // Seen from here the end that's held is always the last.
    this.base = { ...thing, points: end === "start" ? [...thing.points].reverse() : [...thing.points], ...(thing.choices ? { choices: [] } : {}) };
    this.course = courseFor(this.base);
    this.long = this.course.long;
    this.kept = this.long;
    /** Whether the hand is on the line itself. */
    this.along = true;
    this.trail = new Trail(this.tip);
  }
  /** Where the line ends that is left of the old one. */
  get tip() {
    const { x, z } = this.course.at(this.kept, -1);
    return [x, z];
  }
  /** The other end, where one can close it. */
  get root() {
    return this.base.points[0];
  }

  step(place) {
    const { trail, course, long } = this;
    // Only near its end: further back the line may only be crossed.
    if (trail.long < 1.6) {
      let best = { off: Infinity };
      for (let s = Math.max(0, this.kept - 1.5); s <= Math.min(long, this.kept + 1.5); s += 0.05) {
        const { x, z } = course.at(s);
        const off = Math.hypot(x - place[0], z - place[1]);
        if (off < best.off) best = { off, s };
      }
      if (best.off < LANE && best.s < long - 0.06) {
        this.kept = Math.max(Math.min(LEAST, long), best.s);
        this.along = true;
        this.trail = new Trail(this.tip);
        return;
      }
    }
    if (this.along && far(this.tip, place) < 0.05) return;
    this.along = false;
    trail.step(place);
  }
  to(place) {
    const from = this.hand ?? this.tip;
    this.hand = place;
    const n = Math.max(1, Math.ceil(far(from, place) / 0.4));
    for (let k = 1; k <= n; k++) this.step([from[0] + ((place[0] - from[0]) * k) / n, from[1] + ((place[1] - from[1]) * k) / n]);
  }

  /** What is left of the line, its held end last. */
  get rest() {
    const { list, base, kept, long } = this;
    if (kept > long - 0.02) return base.points;
    const { left } = (list === "roads" ? cutRoad : cutDrawn)({ [list]: [base] }, base.id, kept, long);
    return left?.points ?? base.points.slice(0, 2);
  }
  /** Which way it's heading there. */
  get heading() {
    const { dx, dz } = this.course.at(this.kept, -1);
    return [dx, dz];
  }

  /**
   * @param {[number, number] | null} at where its end is now, or null: where the hand has led it
   * @param {{straight?: boolean, crossings?: boolean}} [o]
   * @returns {[number, number][]} the held end last
   */
  points(at, { straight = false, crossings = false } = {}) {
    const { rest, tip, trail } = this;
    if (this.along && (!at || far(at, tip) < 0.9)) return [...rest];
    const end = at ?? trail.places.at(-1);
    if (!straight && far(end, tip) <= MOVES && trail.long <= MOVES * 1.5) return [...rest.slice(0, -1), end];
    const all = trail.upTo(end);
    return goingOn(rest, straight ? straightOn(all, tip, crossings) : simplify(all), this.list === "drawn", this.heading);
  }
  /** The points in the order they had. */
  ordered(points) {
    return this.end === "start" ? [...points].reverse() : points;
  }
}

/** Points and those that follow; the first of these is where the others end. @param {boolean} corners whether a sharp turn makes a corner */
export function goingOn(before, more, corners, heading) {
  if (!before.length) return more;
  if (more.length < 2) return before;
  const [a, b] = more;
  const long = far(a, b) || 1;
  const turns = corners && heading && ((b[0] - a[0]) * heading[0] + (b[1] - a[1]) * heading[1]) / long < 0.7;
  return [...before, ...(turns ? [[...before.at(-1)]] : []), ...more.slice(1)];
}

/** The hand rubs over lines and takes away what it passes. */
export class Rubber {
  /** @param {object} map as it is @param {"drawn" | "roads"} list only of this kind */
  constructor(map, list) {
    this.list = list;
    this.things = map[list] ?? [];
    /** What's gone of each, as lengths along it. @type {Map<string, [number, number][]>} */
    this.gone = new Map();
    this.last = null;
  }
  /** How much one place takes. */
  static wide = 0.6;

  to(place) {
    const from = this.last ?? place;
    this.last = place;
    const n = Math.max(1, Math.ceil(far(from, place) / 0.3));
    for (let k = 1; k <= n; k++) this.step(from[0] + ((place[0] - from[0]) * k) / n, from[1] + ((place[1] - from[1]) * k) / n);
  }
  step(x, z) {
    for (const thing of this.things) {
      const course = courseFor(thing);
      const near = course.near(x, z);
      if (near.distance > halfOf(this.list, thing) + 0.5) continue;
      let part = [near.s - Rubber.wide, near.s + Rubber.wide];
      const parts = [];
      for (const one of this.gone.get(thing.id) ?? []) {
        if (one[1] < part[0] || one[0] > part[1]) parts.push(one);
        else part = [Math.min(one[0], part[0]), Math.max(one[1], part[1])];
      }
      this.gone.set(thing.id, [...parts, part].sort((a, b) => a[0] - b[0]));
    }
  }

  /** Takes it all away from the map as it was. @returns {(object | null)[]} the `Dirty`s */
  apply(map) {
    const cut = this.list === "roads" ? cutRoad : cutDrawn;
    const dirt = [];
    for (const thing of this.things) {
      let parts = this.gone.get(thing.id);
      if (!parts) continue;
      const { closed, long } = courseFor(thing);
      if (closed) {
        const [[from, to], ...others] = parts;
        dirt.push(cut(map, thing.id, from, to).dirty);
        // It's open now and begins where the first gap ends.
        parts = others.map(([a, b]) => [a - to, b - to]).filter(([a]) => a < long - (to - from));
        if (!map[this.list].some((t) => t.id === thing.id)) continue;
      }
      // From its end on, so that the lengths before a gap stay true.
      for (const [from, to] of parts.reverse()) dirt.push(cut(map, thing.id, Math.max(0, from), to).dirty);
    }
    return dirt;
  }
  get any() {
    return this.gone.size > 0;
  }
}
