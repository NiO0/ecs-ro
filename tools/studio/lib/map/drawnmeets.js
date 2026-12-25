/**
 * Where drawn lines of one family meet: one that ends at another, two that end at each other, that cross, or lie on each other. They share a post,
 * pillar or tower there, which one of them builds.
 *
 * Lines are drawn by hand, so an end that comes near another line is meant to reach it, and one that runs a little across it is meant to end
 * there. All is worked out from the drawn courses alone; `drawnrules.js` fits it to the openings.
 */

import { DRAWN } from "./drawn.js";
import { betweenWays, boxesNear, crossingsOf, nearOn } from "./drawnways.js";

/** An end this near to the face of another line belongs to it, and one that sticks out no farther on its other side ends there. */
export const REACH = 0.75;
/** What would stand nearer than this to a post that's there already goes there. */
export const SNAP = 0.6;
/** A line comes to where it's joined over so much of it. */
const BENDS = 3;
/** Two fences nearer than this lie on each other, if they do so for longer than {@link LAP}. */
const ON = 0.35;
const LAP = 2;

/**
 * How a run ends. `how`: "free", with an end of its own; "opening", beside a gate or gap; "shared": it builds the post that others come to; "taken":
 * somebody else builds it; "face": at the wall of something stronger.
 * @typedef {{how: string, opening: object | null, pose: {x: number, z: number, dx: number, dz: number} | null, post?: Post}} Joint
 */
/** @typedef {{x: number, z: number, dx: number, dz: number, of: {kind: string, height: number}}} Post where lines meet: how what stands there stands, and which of them it's like */
export const FREE = Object.freeze({ how: "free", opening: null, pose: null });
export const TAKEN = Object.freeze({ how: "taken", opening: null, pose: null });

/** Both ends of an open line: `{end, s, x, z, out}`, `out` being where it would go on. */
export function tipsOf(course) {
  if (course.closed || course.empty) return [];
  const [a, b] = [course.at(0), course.at(course.long, -1)];
  return [{ end: 0, s: 0, x: a.x, z: a.z, out: [-a.dx, -a.dz] }, { end: 1, s: course.long, x: b.x, z: b.z, out: [b.dx, b.dz] }];
}

/** Of two lines the taller one: what they share is like that. */
export const taller = (a, { kind, height }) => (a && DRAWN[a.kind].tall * a.height >= DRAWN[kind].tall * height ? a : { kind, height });

const pairs = new WeakMap();

/** Where two lines meet, or one meets itself. Neither ever changes in place, so it's worked out once. */
function meetsOf(one, two) {
  let known = pairs.get(one.thing);
  if (!known) pairs.set(one.thing, (known = new WeakMap()));
  let meets = known.get(two.thing);
  if (!meets) known.set(two.thing, (meets = findMeets(one, two)));
  return meets;
}

function findMeets(one, two) {
  const same = one === two;
  const none = { crosses: [], ends: [], laps: [] };
  if (!boxesNear(one.way.box, two.way.box, one.half + two.half + REACH)) return none;
  const crosses = crossingsOf(one.way, two.way);
  const ends = [];
  for (const [i, line] of (same ? [one] : [one, two]).entries()) {
    const other = i ? one : two;
    const reach = other.half + REACH;
    for (const tip of line.tips) {
      let at = null;
      // It runs across a little: what sticks out goes.
      for (const { s, x, z } of crosses) for (const k of same ? [0, 1] : [i]) {
        const beyond = Math.abs(s[k] - tip.s);
        if (beyond <= reach && !(at && at.beyond >= beyond)) at = { beyond, own: s[k], s: s[1 - k], x, z, far: 0, crossed: true };
      }
      const { long } = other.course;
      if (!at) {
        const near = nearOn(other.way, tip.x, tip.z, same && !tip.end ? 3 : -Infinity, same && tip.end ? long - 3 : Infinity, reach);
        if (!near) continue;
        at = { own: tip.s, s: near.s, x: near.x, z: near.z, far: near.distance, crossed: false };
      }
      const mate = other.tips.find((o) => !(same && o.end === tip.end) && Math.abs(o.s - at.s) <= other.half + SNAP);
      if (mate) {
        // Side by side with it, both ending there, isn't meeting it.
        if (!at.crossed && mate.out[0] * tip.out[0] + mate.out[1] * tip.out[1] > 0.7 && at.far > 0.35) continue;
      } else if (!at.crossed && at.far >= 0.3 && (at.x - tip.x) * tip.out[0] + (at.z - tip.z) * tip.out[1] < 0.3 * at.far) continue;
      ends.push({ of: i, tip, mate: mate ?? null, ...at });
    }
  }
  const laps = same ? [] : lapsOf(one, two);
  const gone = ({ s }) =>
    ends.some((e) => e.crossed && (same ? [0, 1] : [e.of]).some((k) => (e.tip.end ? s[k] >= e.own - 0.01 : s[k] <= e.own + 0.01))) || laps.some((l) => s[1] > l.from - 1 && s[1] < l.to + 1);
  const kept = [];
  for (const c of crosses) if (!gone(c) && !kept.some((k) => Math.abs(k.s[0] - c.s[0]) < 1 && Math.abs(k.s[1] - c.s[1]) < 1)) kept.push(c);
  return { crosses: kept, ends, laps };
}

/** The parts of the second line that lie on the first: `{from, to, a, b}`, `a` and `b` where that is on the first. */
function lapsOf(one, two) {
  const out = [];
  let lap = null;
  const { xs, zs, ss } = two.way;
  const on = ON + Math.max(0, one.half - 0.3) * 0.7;
  for (let i = 0; i <= xs.length; i++) {
    const near = i < xs.length ? nearOn(one.way, xs[i], zs[i], -Infinity, Infinity, on) : null;
    if (near) {
      lap ??= { from: ss[i], a: near.s };
      [lap.to, lap.b] = [ss[i], near.s];
    } else if (lap) {
      if (lap.to - lap.from > LAP + 2 * on) out.push(lap);
      lap = null;
    }
  }
  return out;
}

/** Where a line ends if its end is to be at a place: how far along it, and how it comes there. */
export function endAt(line, end, { x, z }) {
  const { course, way } = line;
  const tip = line.tips[end];
  const { long } = course;
  const near = nearOn(way, x, z, end ? long - BENDS : 0, end ? long : BENDS);
  const inner = end ? long - near.s : near.s;
  const past = (x - tip.x) * tip.out[0] + (z - tip.z) * tip.out[1];
  const s = inner > 0.02 ? near.s : end ? long + Math.max(0, past) : -Math.max(0, past);
  const here = course.at(s, end ? -1 : 1);
  if (Math.hypot(here.x - x, here.z - z) < 0.01) return { s, pose: null };
  // It heads as much more to the side as the place lies to the side.
  const from = course.at(end ? Math.max(0, s - BENDS) : Math.min(long, s + BENDS));
  const turn = Math.atan2(z - from.z, x - from.x) - Math.atan2(here.z - from.z, here.x - from.x);
  const [c, d] = [Math.cos(turn), Math.sin(turn)];
  return { s, pose: { x, z, dx: here.dx * c - here.dz * d, dz: here.dx * d + here.dz * c } };
}

/**
 * Joins the lines of one family. Each gets `lo` and `hi` (from where to where it stands), `start` and `end` ({@link Joint}), `splits`: where others come to
 * it, `laps`: what of it lies on another, `arms`: the ways others leave from where they meet, and `sunk`: how many of those it lies on are above it.
 * @param {import("./drawnrules.js").Line[]} lines in the order of the map's list: the first of those that meet stays where it is and builds what they share
 */
export function joinLines(lines) {
  /** The ends that are one place: `{tips: [{line, tip}], place, spots}` */
  const groups = new Map();
  const keyOf = (line, end) => `${line.id} ${end}`;
  const groupOf = (line, tip) => {
    const key = keyOf(line, tip.end);
    if (!groups.has(key)) groups.set(key, { tips: [{ line, tip }], cross: null, spots: [] });
    return groups.get(key);
  };
  const crosses = [];
  const touch = (a, b) => {
    a.touches.add(b);
    b.touches.add(a);
  };
  lines.forEach((one, i) => {
    for (const two of lines.slice(i)) {
      if (one.course.empty || two.course.empty) continue;
      const { crosses: found, ends, laps } = meetsOf(one, two);
      if (one !== two && (found.length || ends.length || laps.length)) touch(one, two);
      for (const c of found) crosses.push({ one, two, ...c });
      for (const lap of laps) lapOver(one, two, lap);
      for (const e of ends) {
        const [line, other] = e.of ? [two, one] : [one, two];
        // In the water nobody meets.
        if (line.shores[e.tip.end] || (e.mate ? other.shores[e.mate.end] : isCut(other, e.s))) continue;
        if (laps.some((l) => (line === two ? Math.abs(e.own - (l.from + l.to) / 2) : Math.abs(e.s - (l.from + l.to) / 2)) < (l.to - l.from) / 2 + 1)) continue;
        const group = groupOf(line, e.tip);
        if (!e.mate) {
          group.spots.push({ line: other, s: e.s, far: e.far, own: e.own });
          continue;
        }
        const mates = groupOf(other, e.mate);
        if (e.crossed) group.cross ??= { x: e.x, z: e.z };
        if (mates === group) continue;
        for (const t of mates.tips) groups.set(keyOf(t.line, t.tip.end), group);
        group.tips.push(...mates.tips);
        group.spots.push(...mates.spots);
        group.cross ??= mates.cross;
      }
    }
  });

  // ---- crossing: a post where they do
  for (const { one, two, s, x, z } of crosses) {
    const [a, b] = [one.course.at(s[0]), two.course.at(s[1])];
    const post = { x, z, dx: a.dx, dz: a.dz, of: taller(taller(null, one.thing), two.thing) };
    const [p, q] = [{ s: s[0], x, z, post, guests: [], given: false }, { s: s[1], x, z, post: null, guests: [], given: false }];
    [p.partner, q.partner] = [[two, q], [one, p]];
    one.splits.push(p);
    two.splits.push(q);
    for (const [line, way] of [[one, b], [two, a]]) for (const sign of [1, -1]) line.arms.push({ x, z, dx: way.dx * sign, dz: way.dz * sign });
  }

  // ---- ends that are one place, and those that come to another line
  const order = new Map(lines.map((l, i) => [l, i]));
  for (const group of new Set([...groups.values()].sort((a, b) => first(a) - first(b)))) {
    group.tips.sort((a, b) => order.get(a.line) - order.get(b.line) || a.tip.end - b.tip.end);
    const [{ line: leader, tip }] = group.tips;
    const own = new Set(group.tips.map((t) => t.line));
    const spot = group.spots.filter((p) => !own.has(p.line) || own.size === 1).sort((a, b) => a.far - b.far)[0];
    if (!spot && group.tips.length < 2) continue;
    const split = spot ? splitAt(spot.line, spot.s) : null;
    const face = !spot && group.tips.find(({ line: l, tip: t }) => l.faces[t.end] !== null);
    const place = split ?? (face ? face.line.course.at(face.line.faces[face.tip.end]) : group.cross) ?? tip;
    const inward = group.tips.map(({ tip: { out } }) => [-out[0], -out[1]]);
    const [dx, dz] = betweenWays(tip.out, inward[1] ?? tip.out);
    const post = split ? null : { x: place.x, z: place.z, dx, dz, of: group.tips.reduce((best, t) => taller(best, t.line.thing), null) };
    group.tips.forEach(({ line, tip: { end } }, i) => {
      const { s, pose } = endAt(line, end, place);
      line.stop(end, s, { ...TAKEN, how: post && !i ? "shared" : "taken", pose, ...(post && !i ? { post } : {}) });
      group.tips.forEach((other, k) => k !== i && line.arms.push({ x: place.x, z: place.z, dx: inward[k][0], dz: inward[k][1] }));
      if (!split) return;
      split.guests.push({ line, end });
      spot.line.arms.push({ x: place.x, z: place.z, dx: inward[i][0], dz: inward[i][1] });
      for (const sign of [1, -1]) line.arms.push({ x: place.x, z: place.z, dx: split.dx * sign, dz: split.dz * sign });
      if (split.post) split.post.of = taller(split.post.of, line.thing);
    });
  }
  function first(group) {
    return Math.min(...group.tips.map((t) => order.get(t.line)));
  }

  // ---- those at one place aren't at quite the same height, or their tops would flicker
  lines.forEach((line, i) => {
    const taken = new Set(lines.slice(0, i).filter((l) => line.touches.has(l)).map((l) => l.sunk));
    while (taken.has(line.sunk)) line.sunk++;
  });
}

/** Whether a place on a line is where it can't stand. */
const isCut = ({ cuts, lo, hi, shores }, s) => cuts.some((c) => s > c.from && s < c.to) || (shores[0] && s < lo) || (shores[1] && s > hi);

/** Where others come to a line: at a post it has there, if one is near. @returns {Split} */
function splitAt(line, s) {
  const { course } = line;
  const { long, closed } = course;
  const off = (t) => (closed ? Math.min(Math.abs(t - s), long - Math.abs(t - s)) : Math.abs(t - s));
  const near = line.splits.filter((p) => off(p.s) <= SNAP).sort((a, b) => off(a.s) - off(b.s))[0];
  if (near) return near;
  const corner = [...course.corners, ...(course.sharpStart ? [0] : [])].filter((c) => off(c) <= line.half + SNAP).sort((a, b) => off(a) - off(b))[0];
  const p = course.at(corner ?? s);
  const split = { s: corner ?? s, x: p.x, z: p.z, dx: p.dx, dz: p.dz, given: corner !== undefined, guests: [], partner: null, post: corner === undefined ? { x: p.x, z: p.z, dx: p.dx, dz: p.dz, of: taller(null, line.thing) } : null };
  line.splits.push(split);
  return split;
}

/** What of a line lies on an earlier one isn't built twice: it ends there and begins anew where it leaves. */
function lapOver(one, two, { from, to, a, b }) {
  const { long, closed } = two.course;
  const comes = (s, end) => {
    const split = splitAt(one, s);
    const p = two.course.at(end ? from : to);
    return { how: "taken", opening: null, pose: Math.hypot(p.x - split.x, p.z - split.z) < 0.01 ? null : { x: split.x, z: split.z, dx: p.dx, dz: p.dz } };
  };
  const [before, behind] = [!closed && from < REACH ? null : comes(a, 1), !closed && to > long - REACH ? null : comes(b, 0)];
  if (!before && !behind) two.stop(1, 0, FREE);
  else if (!before) two.stop(0, to, behind);
  else if (!behind) two.stop(1, from, before);
  else two.laps.push({ from, to, before, behind });
}

/**
 * Fits them to the openings of the line they come to: at a gate its own post is there for them, and in the middle of a gap there's nothing to share.
 * @param {import("./drawnrules.js").Line} line
 */
export function joinAtOpenings(line) {
  if (!line.splits.length || !line.openings.length) return;
  const { long, closed } = line.course;
  for (const split of line.splits) {
    for (const o of line.openings) {
      if (o.as === "closed") continue;
      // As near to the opening as it goes, for one that goes round.
      const s = closed ? split.s + Math.round((o.s - split.s) / long) * long : split.s;
      const [before, behind] = [s - o.from, o.to - s];
      if (before < -o.leg - SNAP || behind < -o.leg - SNAP) continue;
      split.off = true;
      split.partner?.[1] && (split.partner[1].off = true);
      const i = before < behind ? 0 : 1;
      const stands = !o.beyond && !o.lifted && Math.min(before, behind) <= REACH;
      const [[x, z], [dx, dz]] = i ? [o.b, o.ways[1]] : [o.a, o.ways[0]];
      const way = ((i ? 1 : -1) * o.leg) / 2;
      for (const { line: guest, end } of split.guests) {
        if (!stands) guest.stop(end, end ? guest.course.long : 0, FREE);
        else {
          const { s: own, pose } = endAt(guest, end, { x: x + dx * way, z: z + dz * way });
          guest.stop(end, own, { ...TAKEN, pose });
        }
      }
    }
  }
  line.splits = line.splits.filter((s) => !s.off);
}
