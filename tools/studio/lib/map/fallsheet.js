/**
 * What is seen of waterfalls. Falls beside each other are one sheet of water: it runs along all of them, round corners too, and every fall shows its share of it.
 *
 *     for (const { stations } of fallSheets(map)) ...          // where the water leaves its pond, how it falls and where it lands
 *     const parts = fallParts(map, fall, kit);                 // a fall's meshes, around (fall.x, 0, fall.z), turned by fall.yaw
 *
 * Edges are made of cells, so they run to and fro. The sheet doesn't: it goes along a smooth line through them, and leaves the high ground as far out as
 * that reaches round about. So rock and turf lie behind it. Its upper part lies under the water of the pond, which `waterSurface` carries on over the
 * bank and round the edge ({@link Station} `skin`): there is no line where one ends and the other begins.
 */

import { OVER, STEP, edgeOf, fallCourse, fallCourses, groundAlong, looker, placeOf, pour, sourceOf, withinOf } from "./falls.js";
import { MeshWriter } from "./mesh.js";
import { hash } from "./noise.js";
import { clamp, smooth } from "./shapes.js";
import { roundStone } from "./terrain.js";

/** What the material names of a fall's two parts are; their textures are `art/textures/<name>.png`. */
export const FALL_MATERIALS = { waterfall_sheet: [128, 128], waterfall_cut: [64, 128] };

/** The sheet is worked out so often along its edge. */
const EACH = 0.25;
/** Falls no farther from each other than this are one, if the ground drops between them as well; and if they don't look away from each other. */
const JOIN = 1.75;
const TURNS = -0.4;
/** Water comes over a bank this high, and at its ends a sheet is so many stations narrower at most if that's higher. */
const BANK = 0.16;
const NARROWER = 4;
/** Over how many stations the edge's corners are rounded: a little under a unit. */
const ROUND = 3.5;
/** So many stations to both sides may reach farther out: the sheet leaves the ground as far out as they do. */
const OUTER = 5;
/** Heights are evened out over so many. */
const EVEN = 2;
/** The water over the bank is so deep: less than about 0.1 looks like foam. At the sheet's ends it runs out over so many stations, like at a shore. */
const SKIN = 0.17;
const SHALLOW = 1;
/** Out of a pond it runs from a mouth that is so much wider at each end, bent over so many units along the edge. A straight cut would show. */
const FLARE = 0.8;
const BENDS = 1.5;
/** And it falls so far before the cliff, or its rock sticks out here and there. */
const CLEAR = 0.07;
/** It comes down to the sheet over so many steps after the edge. */
const CREST = 5;
/** It rises to it slowly, by no more than this in each step, over so many more in the pond than the sheet has there. */
const GENTLE = 0.025;
const SLOPES = 8;
/** The sheet begins so many steps back in the pond, or where that is deeper than this. */
const BACK = 9;
const DEEP = 0.75;
/** Ground this far under the water at the edge doesn't hold it. */
const OPEN = 0.3;
/** Where it begins it looks like the wet sand it lies on, and turns blue over so many steps: in shallow, clear water one would see its end. The tint is sand over sheet. */
const HIDES = 6;
const LIKE_SAND = [1.6, 0.72, 0.46];

/**
 * @typedef {object} Station a line down the sheet; steps are {@link STEP} long and counted from where it leaves the high ground
 * @property {object} fall whose share it is
 * @property {[number, number]} way where the water runs
 * @property {(step: number, aside?: number) => [number, number]} at the place in the map
 * @property {number} along how far along the sheet, for its picture
 * @property {number} rim how many stations it is from the sheet's end
 * @property {number} start
 * @property {number} end
 * @property {(step: number) => number} y
 * @property {(step: number) => number} air 1 where it flies free, 0 on the ground
 * @property {object | null} above the pond or stream it comes from
 * @property {object | null} below the one it ends in
 * @property {null | {from: number, to: number, y: (step: number) => number}} skin the water of the pond over the bank
 * @property {boolean} open there is no bank at the edge
 */

/** The parts of falls that aren't covered by another one: `{fall, points, fed}`, their edges as straight lines. */
function partsOf(course) {
  const out = [];
  let part = null;
  for (const one of course.strips) {
    if (!one.falls || one.shared) part = null;
    else if (part) part.push(one);
    else out.push((part = [one]));
  }
  return out.map((strips) => {
    const d = (strips.reduce((sum, one) => sum + one.edge, 0) / strips.length) * STEP;
    return { fall: course.fall, way: course.way, fed: strips.some((one) => one.above), points: strips.map((one) => placeOf(course.fall, course.way, one.s, d)), ends: [strips[0], strips.at(-1)].map((one) => placeOf(course.fall, course.way, one.s, one.edge * STEP)) };
  });
}

const between = (p, q, t) => [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t];
const far = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1]);

/** Whether the ground also drops in the gap between two parts. */
function dropsBetween(look, a, b) {
  const [p, q] = [a.ends[1], b.ends[0]];
  const long = far(p, q);
  const way = between(a.way, b.way, 0.5);
  const size = Math.hypot(...way) || 1;
  for (let i = 1, n = Math.ceil(long / 0.4); i < n; i++) {
    const [x, z] = between(p, q, i / n);
    const { h } = groundAlong(look, (d) => [x + (way[0] / size) * d, z + (way[1] / size) * d], {}, { rough: true });
    if (edgeOf(h) === null) return false;
  }
  return true;
}

/** Puts parts that go on from each other into rows, from left to right as one looks down the water. */
function rowsOf(look, parts) {
  const pairs = [];
  for (const a of parts) for (const b of parts) {
    if (a === b || a.way[0] * b.way[0] + a.way[1] * b.way[1] < TURNS) continue;
    const gap = Math.min(far(a.ends[1], b.ends[0]), far(a.points.at(-1), b.points[0]));
    if (gap <= JOIN) pairs.push({ a, b, gap });
  }
  pairs.sort((p, q) => p.gap - q.gap);
  const [next, last] = [new Map(), new Map()];
  const first = (part) => {
    while (last.has(part)) part = last.get(part);
    return part;
  };
  for (const { a, b } of pairs) {
    if (next.has(a) || last.has(b) || first(a) === b || !dropsBetween(look, a, b)) continue;
    next.set(a, b);
    last.set(b, a);
  }
  return parts.filter((part) => !last.has(part)).map((part) => {
    const row = [];
    for (let one = part; one; one = next.get(one)) row.push(one);
    return row;
  });
}

/** A smooth line along a row of parts: places so far from each other as stations are, whose part they are, and the way out. */
function lineOf(row) {
  let line = [];
  for (const part of row) {
    const before = line.at(-1);
    if (before) {
      const n = Math.round(far(before.p, part.points[0]) / EACH);
      for (let i = 1; i < n; i++) line.push({ p: between(before.p, part.points[0], i / n), part: i < n / 2 ? before.part : part, gap: true });
    }
    for (const p of part.points) line.push({ p, part, gap: false });
  }
  if (row.length > 1) {
    const n = line.length;
    const at = (i) => (i < 0 ? line[0].p.map((v, k) => 2 * v - line[Math.min(n - 1, -i)].p[k]) : i >= n ? line[n - 1].p.map((v, k) => 2 * v - line[Math.max(0, 2 * n - 2 - i)].p[k]) : line[i].p);
    const reach = Math.ceil(ROUND * 2.5);
    line = line.map((one, i) => {
      let [x, z, all] = [0, 0, 0];
      for (let j = -reach; j <= reach; j++) {
        const w = Math.exp(-0.5 * (j / ROUND) ** 2);
        const [px, pz] = at(i + j);
        [x, z, all] = [x + px * w, z + pz * w, all + w];
      }
      return { ...one, p: [x / all, z / all] };
    });
  }
  // As far from each other everywhere.
  const long = [0];
  for (let i = 1; i < line.length; i++) long.push(long[i - 1] + far(line[i - 1].p, line[i].p));
  const n = Math.max(1, Math.round(long.at(-1) / EACH));
  const out = [];
  for (let i = 0, k = 0; i <= n; i++) {
    const s = (long.at(-1) * i) / n;
    while (k + 2 < line.length && long[k + 1] < s) k++;
    const t = line.length > 1 ? clamp((s - long[k]) / Math.max(1e-9, long[k + 1] - long[k]), 0, 1) : 0;
    const [a, b] = [line[k], line[Math.min(k + 1, line.length - 1)]];
    out.push({ p: between(a.p, b.p, t), part: (t < 0.5 ? a : b).part });
  }
  for (const [i, one] of out.entries()) {
    const [a, b] = row.length > 1 ? [out[Math.max(0, i - 2)].p, out[Math.min(n, i + 2)].p] : [[0, 0], [one.part.way[1], -one.part.way[0]]];
    const size = far(a, b) || 1;
    one.way = [-(b[1] - a[1]) / size, (b[0] - a[0]) / size];
  }
  return out;
}

/** For each of a list the mean of the greatest around: never less than its own, and smooth. At the ends fewer count. @param {number[]} list */
function outermost(list, reach) {
  const n = list.length;
  const wide = (i, r) => Math.min(r, i, n - 1 - i);
  const most = list.map((_, i) => {
    let top = -Infinity;
    for (let j = i - wide(i, reach), end = i + wide(i, reach); j <= end; j++) top = Math.max(top, list[j]);
    return top;
  });
  const mean = (values, r) => values.map((_, i) => {
    let sum = 0;
    const w = wide(i, r);
    for (let j = i - w; j <= i + w; j++) sum += values[j];
    return sum / (2 * w + 1);
  });
  const half = Math.floor(reach / 2);
  return mean(mean(most, reach - half), half).map((v, i) => Math.max(v, list[i]));
}

/** Fills the gaps of a list, `null`s, from what is beside them. */
function bridged(list) {
  let last = -1;
  const out = [...list];
  for (let i = 0; i <= list.length; i++) {
    if (i < list.length && list[i] === null) continue;
    for (let j = last + 1; j < i; j++) out[j] = last < 0 ? list[i] : i === list.length ? list[last] : list[last] + ((list[i] - list[last]) * (j - last)) / (i - last);
    last = i;
  }
  return out;
}

/** One sheet, from the line it follows. @returns {{stations: Station[]}[]} none if no water can fall there, more than one if the edge ends between */
function sheetsAlong(look, line) {
  const raw = line.map(({ p, way, part }, i) => {
    const at = (d) => [p[0] + way[0] * d, p[1] + way[1] * d];
    const ground = groundAlong(look, at, part.fall);
    const edge = edgeOf(ground.h);
    const runs = edge === null ? null : pour(ground, edge, part.fall.bottom);
    return { p, way, part, ground, at, edge: runs ? edge : null, last: runs ? runs.end : null, i, ...(runs ? sourceOf(ground, edge) : { above: null, start: null }) };
  });
  // Water that has a pond behind it comes only as far as that goes.
  const dry = (one) => one.edge === null || (one.part.fed && !one.above);
  const out = [];
  let [from, holes] = [0, 0];
  /** At its ends, it doesn't climb over a bank that is higher than elsewhere. */
  const climbs = (one) => one.above && one.ground.h(one.edge) > one.above.level + BANK && (one.edge - one.start) * STEP > 0.5;
  const close = (to) => {
    let [a, b] = [from, to];
    while (a < b && dry(raw[a])) a++;
    while (b > a && dry(raw[b - 1])) b--;
    for (let n = 0; n < NARROWER && b - a > 6 && climbs(raw[a]); n++) a++;
    for (let n = 0; n < NARROWER && b - a > 6 && climbs(raw[b - 1]); n++) b--;
    if (b - a >= 2) out.push({ stations: sheet(look, raw.slice(a, b)) });
  };
  raw.forEach((one, i) => {
    holes = one.edge === null ? holes + 1 : 0;
    if (holes * EACH <= JOIN) return;
    close(i - holes + 1);
    from = i + 1;
  });
  close(raw.length);
  return out;
}

function sheet(look, raw) {
  const n = raw.length;
  const edges = bridged(raw.map((one) => one.edge));
  const lip = outermost(edges, OUTER);
  // The edge itself lies a little farther out than the last step on the high ground, and higher if that rises to it.
  const tops = bridged(raw.map(({ edge, ground: { h } }) => (edge === null ? null : h(edge) + clamp(h(edge) - h(edge - 1), 0, 0.15))));
  const starts = bridged(raw.map((one) => one.start));
  const fed = raw.map((one) => one.above);
  for (let i = 1; i < n; i++) fed[i] ??= fed[i - 1];
  for (let i = n - 2; i >= 0; i--) fed[i] ??= fed[i + 1];
  // Heights step by step from the edge, so that one can compare those beside each other.
  const zero = lip.map(Math.round);
  const rim = (i) => Math.min(i, n - 1 - i);
  // Without a bank the pond is seen to its bed right up to the edge, and only there the sheet begins.
  const open = raw.filter((one, i) => fed[i] && fed[i].level - one.ground.bed(Math.floor(edges[i]) - 1) > OPEN).length > n / 2;
  const begins = raw.map((one, i) => {
    if (!fed[i]) {
      // A spring is one pool, wherever the edge runs in front of it, and round at its ends.
      let first = Infinity;
      for (let j = 0; j < n; j++) first = Math.min(first, starts[j] - zero[i] + (Math.abs(i - j) * EACH * 0.5) / STEP);
      return first + 5 * Math.max(0, 1 - rim(i) / Math.min(6, (n - 1) / 2)) ** 2;
    }
    let k = Math.round(starts[i]);
    if (open) return Math.min(edges[i] - zero[i], 0) - 2;
    for (let j = 0; j < BACK && one.ground.wet(k - 1) && fed[i].level - one.ground.bed(k) < DEEP; j++) k--;
    return k - zero[i];
  });
  const first = begins.map((v, i) => (fed[i] ? -outermost(begins.map((b) => -b), EVEN)[i] : v));
  const low = Math.floor(Math.min(...first)) - 1;
  const high = Math.max(...raw.map((one, i) => (one.last === null ? 0 : one.last - zero[i]))) + 12;
  const size = high - low + 1;
  const own = raw.map((one, i) => {
    const row = new Float64Array(size);
    for (let k = low; k <= high; k++) {
      const step = k + zero[i];
      const { h, bed } = one.ground;
      if (k > 0) row[k - low] = h(step);
      else {
        row[k - low] = step < edges[i] && fed[i] ? Math.max(bed(step), bed(step + 1)) : Math.max(bed(step), tops[i]);
        // Where no bank holds the water, the sheet comes up to the surface by itself.
        if (fed[i]) row[k - low] = Math.max(row[k - low], fed[i].level - 0.05 - 0.2 * k * k);
      }
    }
    return row;
  });
  const even = own.map((row, i) => {
    const r = Math.min(EVEN, rim(i));
    if (!r) return row;
    const most = [];
    for (let j = i - r; j <= i + r; j++) {
      const top = new Float64Array(size).fill(-Infinity);
      for (let m = Math.max(0, j - r); m <= Math.min(n - 1, j + r); m++) for (let k = 0; k < size; k++) top[k] = Math.max(top[k], own[m][k]);
      most.push(top);
    }
    return row.map((v, k) => most.reduce((sum, top) => sum + top[k], 0) / most.length);
  });
  /** How far the mouth at one end may widen: not out over a cliff beside it. */
  const wider = (i, side) => {
    if (!fed[i]) return 0;
    const { p, way } = raw[i];
    for (let s = 0.2; s <= FLARE + 0.01; s += 0.2) {
      for (const k of [-1, -4, -8]) {
        const [d, off] = [edges[i] * STEP + k * STEP, s * side];
        if (look(p[0] + way[0] * d + way[1] * off, p[1] + way[1] * d - way[0] * off)[0] < fed[i].level - 0.35) return s - 0.4;
      }
    }
    return FLARE;
  };
  const flare = [Math.max(0, wider(0, -1)), Math.max(0, wider(n - 1, 1))];
  let along = null;
  const stations = raw.map((one, i) => {
    const row = even[i];
    const { fall } = one.part;
    const step = (k) => k + zero[i];
    const h = (k) => {
      const y = row[clamp(k, low, high) - low];
      const water = k > 0 ? one.ground.wet(step(k)) : null;
      return water ? Math.min(y, water.level + 0.04) : y;
    };
    const ground = { h, wet: (k) => (k > 0 ? one.ground.wet(step(k)) : null), bed: (k) => (k > 0 ? one.ground.bed(step(k)) : h(k)) };
    const { lie, air, end, below } = pour(ground, 0, fall.bottom) ?? { lie: [h(0) + OVER, h(0) - 0.2], air: [0, 0], end: 1, below: null };
    const from = (list, k, before) => {
      if (k < 0) return before(k);
      const j = Math.min(Math.floor(k), list.length - 1);
      return list[j] + (list[Math.min(j + 1, list.length - 1)] - list[j]) * (k - j);
    };
    const start = first[i];
    const y = (k) => from(lie, k, () => {
      const j = Math.floor(k);
      // It comes up out of the pond's bed.
      const dives = fed[i] ? 0.12 * clamp(1 - (k - start) / 2, 0, 1) : 0;
      return h(j) + (h(j + 1) - h(j)) * (k - j) + OVER - dives;
    });
    const t = [one.way[1], -one.way[0]];
    const d0 = lip[i] * STEP;
    const outward = Math.max(0, 1 - (rim(i) * EACH) / BENDS) * (i < n / 2 ? -flare[0] : flare[1]);
    const at = (k, aside = 0) => {
      const s = aside + outward * (1 - smooth((k + 10) / (10 + CREST)));
      const d = d0 + k * STEP + CLEAR * smooth(k / 2);
      return [one.p[0] + one.way[0] * d + t[0] * s, one.p[1] + one.way[1] * d + t[1] * s];
    };
    along ??= one.p[0] * t[0] + one.p[1] * t[1];
    let skin = null;
    if (fed[i]) {
      const { level } = fed[i];
      const deep = SKIN * smooth(rim(i) / SHALLOW) - 0.02;
      let rises = Math.floor(start);
      for (let j = 0; j < SLOPES && one.ground.wet(step(rises - 1)); j++) rises--;
      const heights = Array.from({ length: CREST - rises + 1 }, (_, j) => Math.max(level, y(rises + j) + deep * (1 - smooth((rises + j) / CREST))) + 0.012);
      // Slowly up from the pond.
      for (let j = heights.length - 2; j >= 0; j--) if (rises + j < 0) heights[j] = Math.max(heights[j], heights[j + 1] - GENTLE);
      skin = { from: rises, to: CREST, y: (k) => heights[Math.floor(k) - rises] + (heights[Math.min(Math.floor(k) + 1, CREST) - rises] - heights[Math.floor(k) - rises]) * (k - Math.floor(k)) };
    }
    return { fall, way: one.way, at, along: along + i * EACH, rim: rim(i), left: i, right: n - 1 - i, start, end, y, air: (k) => from(air, k, () => 0), above: fed[i], below, skin, open };
  });
  return stations;
}

const known = new WeakMap();

/** The sheets of all falls of a map. They are kept till the ground, the water or a fall changes. @returns {{stations: Station[]}[]} */
export function fallSheets(map) {
  const courses = fallCourses(map);
  let sheets = known.get(courses);
  if (!sheets) known.set(courses, (sheets = sheetsOf(map, courses)));
  return sheets;
}

function sheetsOf(map, courses) {
  const parts = courses.flatMap((course) => (course.falling.length < 2 ? [] : partsOf(course)));
  if (!parts.length) return [];
  const look = looker(map);
  return rowsOf(look, parts).flatMap((row) => sheetsAlong(look, lineOf(row)));
}

/**
 * Where water comes down into a body of water and where it leaves one: `[{at: [x, z], way}]`, one for each station. Others that lie as high belong to
 * it: what a fall stirs up doesn't stop where a pond ends and a stream begins.
 */
export function fallMeets(map, water) {
  const all = fallSheets(map).flatMap(({ stations }) => stations);
  const same = (other) => other && Math.abs(other.level - water.level) < 0.1;
  return {
    lands: all.filter((one) => same(one.below)).map((one) => ({ at: one.at(one.end), way: one.way })),
    leaves: all.filter((one) => same(one.above)).map((one) => ({ at: one.at(0), way: one.way })),
  };
}

/**
 * The meshes of a fall, around (0, 0) and running south: put them at (fall.x, 0, fall.z) and turn them by `fall.yaw`. A full sheet
 * with bright threads in front of it and, where it springs from dry ground, stones around the spring.
 * @param {import("./kit.js").Kit} [kit] for the stones
 * @returns {import("./mesh.js").Part[]} none if no water can fall here, or if other falls cover it
 */
export function fallParts(map, fall, kit) {
  const course = fallCourse(map, fall);
  if (course.falling.length < 2) return NOTHING;
  // The same object again as long as nothing changed about it.
  const sign = [map.seed, kit ? 1 : 0, ...map.cliffs].join();
  const last = made.get(course);
  if (last?.sign === sign && last.kit === kit) return last.parts;
  const parts = partsFor(map, fall, course, kit);
  made.set(course, { sign, kit, parts });
  return parts;
}
const NOTHING = [];
const made = new WeakMap();

function partsFor(map, fall, course, kit) {
  const writer = new MeshWriter();
  for (const { stations } of fallCourses(map).includes(course) ? fallSheets(map) : sheetsOf(map, [course])) {
    const mine = stations.map((one, i) => i + 1 < stations.length && one.fall === course.fall);
    if (!mine.includes(true)) continue;
    const local = (one, k, aside) => withinOf(fall, course.way, ...one.at(k, aside));
    const sheet = (material, { inset = 0, out = 0, lift = 0, back = 0, ahead = 0, shift = 0, crest = null }) => {
      const part = writer.part(material);
      const [tw, th] = FALL_MATERIALS[material];
      const spans = stations.map((one) => [one.above && crest !== null ? crest : one.start - back, one.end + ahead]);
      const shown = spans.filter((_, i) => mine[i] || mine[i - 1]);
      const [low, high] = [Math.floor(Math.min(...shown.map((v) => v[0]))), Math.ceil(Math.max(...shown.map((v) => v[1])))];
      const rows = high - low + 1;
      const first = stations.map((one, i) => {
        if (!mine[i] && !mine[i - 1]) return -1;
        const base = part.positions.length / 3;
        // The ends of the sheet: 1 at them, -1 or 1 for the side.
        const [side, edge] = [one.left < one.right ? -1 : 1, clamp(1 - (one.rim * EACH) / 1.2, 0, 1)];
        const [sx, sz] = [one.way[0] * course.way[1] - one.way[1] * course.way[0], one.way[0] * course.way[0] + one.way[1] * course.way[1]];
        for (let k = low; k <= high; k++) {
          const step = clamp(k, ...spans[i]);
          const [y, air] = [one.y(step), one.air(step)];
          const steep = clamp((one.y(step - 0.5) - one.y(step + 0.5)) / STEP, 0, 6);
          const long = Math.hypot(1, steep);
          // On the ground its banks wind a little.
          const winds = side * edge * ((0.08 * Math.sin(step * 0.21 + one.along) + 0.05 * Math.sin(step * 0.47)) * (1 - air) * clamp(step / 5, 0, 1) - inset);
          const u = one.along;
          const bulge = (0.07 * Math.sin(u * 2.3 + out * 20) + 0.05 * Math.sin(u * 5.1)) * air;
          const off = lift + out * air;
          const [x, z] = local(one, step + ((off * steep) / long + bulge) / STEP, winds);
          const lean = smooth(steep / 2);
          const n = 0.15 + 0.85 * lean;
          // The picture's length: down the drop and over the ground.
          MeshWriter.point(part, x, y + off / long, z, sx * n, 1 - 0.4 * lean, sz * n, ((u + shift) * 32) / tw, ((step * STEP + one.y(0) - y) * 32) / th);
          const blue = one.skin && !one.open ? smooth((step - one.start) / HIDES) : 1;
          part.colors.push(...LIKE_SAND.map((v) => v + (1 - v) * blue));
        }
        return base;
      });
      for (let i = 0; i + 1 < stations.length; i++) {
        if (!mine[i]) continue;
        for (let r = 0; r + 1 < rows; r++) {
          const k = low + r;
          if ((k + 1 <= spans[i][0] && k + 1 <= spans[i + 1][0]) || (k >= spans[i][1] && k >= spans[i + 1][1])) continue;
          const [a, b] = [first[i] + r, first[i + 1] + r];
          part.indices.push(a + 1, b + 1, b, a + 1, b, a);
        }
      }
    };
    sheet("waterfall_sheet", {});
    sheet("waterfall_cut", { inset: 0.16, out: 0.1, lift: 0.015, back: 2, ahead: 1, shift: 0.4, crest: -1 });
    sheet("waterfall_cut", { inset: 0.4, out: 0.2, lift: 0.03, back: -2, ahead: 3, crest: 1 });
    if (kit) stones(map, fall, course.way, stations, kit, writer);
  }
  return writer.parts();
}

/** Stones around a spring, so that its water doesn't start out of nothing, and here and there beside water that runs over the ground. */
function stones(map, fall, way, stations, kit, writer) {
  const rock = kit.catalog.cliffs.find((c) => c.fringe && map.cliffs.includes(c.id)) ?? kit.catalog.cliffs.find((c) => c.fringe);
  if (!rock) return;
  const part = writer.part(rock.material);
  const look = looker(map);
  const [seedX, seedZ] = [Math.round(fall.x * 4), Math.round(fall.z * 4)];
  const put = (one, aside, step, wide, n) => {
    if (one.fall !== fall && one.fall.id !== fall.id) return;
    const roll = hash(seedX + n, seedZ, map.seed + 77);
    const at = one.at(step, aside);
    const size = wide * (0.8 + (roll & 15) / 38);
    const [s, d] = withinOf(fall, way, ...at);
    roundStone(part, s, look(...at)[0] - 0.05, d, size, size * 0.8, roll, ...rock.tile);
  };
  for (const [one, side] of [[stations[0], -1], [stations.at(-1), 1]]) {
    for (let k = 6; k < one.end; k += 7) {
      const roll = hash(seedX + k * 5 + side, seedZ, map.seed + 78);
      if (roll % 3 && one.air(k) === 0 && one.air(k + 2) === 0) put(one, side * 0.1, k + (roll % 5), 0.16 + (roll % 7) / 40, k + side);
    }
    if (one.above) continue;
    // Its sides, down to the edge.
    put(one, side * 0.12, -1.5, 0.3, 40 + side);
    put(one, side * 0.16, -4.5, 0.24, 50 + side);
  }
  const n = Math.max(3, Math.round(stations.length * EACH * 1.7));
  for (let i = 0; i <= n; i++) {
    const one = stations[Math.round((i / n) * (stations.length - 1))];
    if (!one.above) put(one, 0, one.start - 0.5, 0.3, i);
  }
}
