/**
 * Built edges: the walls beside raised paths and under cliffs painted with a built rock, with their coping, foot course,
 * corner stones and rails; and the steps of stairs.
 *
 * `surface.js` says where the pieces of wall stand ({@link import("./surface.js").Edge}). Here every piece finds the ones it goes on
 * in, so copings meet in a mitre at corners, and posts stand where a wall ends or starts to climb. What a chunk shows
 * depends only on pieces within two cells of it.
 *
 * A wall's cross-section, outside to the left:
 *
 *      ____________
 *     /____________\      coping: trim stone, stones one cell long; `lift` over the ground on top
 *       |    parapet |       (only with a rail)
 *       |            |______  the path
 *       |
 *       |  wall
 *      _|
 *     | |                 foot course
 */

import { MeshWriter } from "./mesh.js";
import { hash } from "./noise.js";
import { clamp } from "./shapes.js";
import { CORNERS } from "./model.js";

const TRIM = "trim_stone";
const TRIM_TILE = 4;
/** How far the coping reaches over the wall, and over the path. */
const OVER = 0.07;
const INWARD = 0.27;
/** How high the coping stands over the path, by what the edge carries. A person is 2 units tall: a parapet comes up to the waist, and
 * battlements nearly to the head. */
const LIFT = { none: 0.06, kerb: 0.25, parapet: 0.95, battlements: 0.86 };
const MERLON = 0.68;
const PLINTH = { least: 0.85, high: 0.26, out: 0.07 };
/** One pixel: the joint between two stones. */
const JOINT = 1 / 32;
/** Stones of a corner: a course high, by turns long and short. */
const COURSE = 0.5;
const LONG = 0.47;
const SHORT = 0.29;

const { point, shade } = MeshWriter;

/** A flat four-cornered face, anticlockwise from its front. `uvs` and `shades` per corner. */
function face(part, corners, normal, uvs, shades) {
  const base = part.positions.length / 3;
  corners.forEach(([x, y, z], k) => {
    point(part, x, y, z, normal[0], normal[1], normal[2], uvs[k][0], uvs[k][1]);
    shade(part, typeof shades === "number" ? shades : shades[k]);
  });
  part.indices.push(base, base + 1, base + 2);
  if (corners.length > 3) part.indices.push(base, base + 2, base + 3);
}

/** How much a tread of a stair can stand over its slope line. */
const treadOver = (region) => (region?.kind === "stairs" ? region.climb.riser / 2 : 0);

/** What a piece of wall needs to know about itself, once. */
function dress(edge, things) {
  if (edge.dir) return;
  const long = Math.hypot(edge.bx - edge.ax, edge.bz - edge.az);
  edge.long = long;
  edge.dir = [(edge.bx - edge.ax) / long, (edge.bz - edge.az) / long];
  edge.drop = Math.max(edge.ta - edge.la, edge.tb - edge.lb);
  edge.climbs = edge.region ? edge.region.kind !== "flat" : Math.abs(edge.ta - edge.tb) > 0.05;
  // No coping where people walk over the edge, along a foot or a small step.
  edge.capped = !(edge.across && edge.drop < 0.3);
  // Before the foot of stairs a bit of paving lies level with the ground: their coping ends with the post there and doesn't run on over the grass.
  if (edge.level && edge.region && things[edge.region.owner].list !== "raised") edge.capped = false;
  const over = treadOver(edge.region);
  edge.lift = edge.rail === "none" ? (edge.level ? 0.035 : LIFT.none + over) : LIFT[edge.rail] + over;
  // Ground below that is stairs lies up to half a step under its slope.
  const under = treadOver(edge.lower);
  if (under) {
    edge.la -= under + 0.02;
    edge.lb -= under + 0.02;
  }
}

const key = (x, z) => Math.round(x * 64) * 1048576 + Math.round(z * 64);

/** The pieces of wall of a surface, joined to each other: worked out once per surface. */
export function wallsOf(surface) {
  if (surface.walls) return surface.walls;
  const starts = new Map();
  for (const edge of surface.edges) {
    dress(edge, surface.things);
    if (!edge.capped) continue;
    const at = key(edge.ax, edge.az);
    if (starts.has(at)) starts.get(at).push(edge);
    else starts.set(at, [edge]);
  }
  for (const edge of surface.edges) {
    if (!edge.capped) continue;
    // Of several that go on from here, the one that turns the tightest around its own ground.
    let best = null;
    let tightest = -Infinity;
    for (const next of starts.get(key(edge.bx, edge.bz)) ?? []) {
      if (next === edge || Math.abs(next.ta - edge.tb) > 0.05) continue;
      const cross = edge.dir[0] * next.dir[1] - edge.dir[1] * next.dir[0];
      const dot = edge.dir[0] * next.dir[0] + edge.dir[1] * next.dir[1];
      if (dot < -0.75) continue;
      const left = Math.atan2(-cross, dot);
      if (left > tightest) [best, tightest] = [next, left];
    }
    if (!best || best.before) continue;
    edge.after = best;
    best.before = edge;
  }
  // By the cell they belong to, for the chunks.
  const byCell = new Map();
  for (const edge of surface.edges) {
    const at = surface.index(edge.x, edge.z);
    if (byCell.has(at)) byCell.get(at).push(edge);
    else byCell.set(at, [edge]);
  }
  surface.walls = byCell;
  return byCell;
}

/**
 * Whether a point lies on a wall's coping or against its foot, where nothing should grow.
 */
export function atWall(surface, x, z) {
  if (surface.plain) return false;
  const walls = wallsOf(surface);
  for (let j = Math.floor(z - 0.5); j <= Math.floor(z + 0.5); j++) {
    for (let i = Math.floor(x - 0.5); i <= Math.floor(x + 0.5); i++) {
      for (const { ax, az, dir, out, long, capped } of walls.get(surface.index(i, j)) ?? []) {
        if (!capped) continue;
        const [dx, dz] = [x - ax, z - az];
        const [t, o] = [dx * dir[0] + dz * dir[1], dx * out[0] + dz * out[1]];
        if (t > -0.3 && t < long + 0.3 && o > -0.5 && o < 0.42) return true;
      }
    }
  }
  return false;
}

/** Whether a plant here would lean over paving that lies level with its ground: at the foot of stairs, and beside flat paths. */
export function atPaving(surface, x, z, y) {
  if (surface.plain) return false;
  for (const [dx, dz] of [[0.45, 0], [-0.45, 0], [0, 0.45], [0, -0.45]]) {
    const region = surface.regionAt(x + dx, z + dz);
    if (region && Math.abs(region.y(x + dx, z + dz) - y) < 0.3) return true;
  }
  return false;
}

/** The crossings of the grid that a wall touches, as `x * 4096 + z`. */
export function wallPoints(surface) {
  if (surface.points) return surface.points;
  surface.points = new Set();
  for (const { ax, az, bx, bz, ta, tb, la, lb } of surface.edges) {
    if (Math.max(ta - la, tb - lb) < 0.2) continue;
    surface.points.add(ax * 4096 + az);
    surface.points.add(bx * 4096 + bz);
  }
  return surface.points;
}

/** How a line that is `o` outside of the wall runs through a corner between two pieces: how far to move, per unit. */
function mitre(one, two) {
  if (!one || !two) return (one ?? two).out;
  const dot = one.out[0] * two.out[0] + one.out[1] * two.out[1];
  return [(one.out[0] + two.out[0]) / (1 + dot), (one.out[1] + two.out[1]) / (1 + dot)];
}

/** Where a piece's picture starts, so that it runs on along straight walls and its stones lie level all around. */
const along = (edge, x, z) => (Math.abs(edge.dir[0]) > 0.99 ? x * edge.dir[0] : Math.abs(edge.dir[1]) > 0.99 ? z * edge.dir[1] : (x * edge.dir[0] + z * edge.dir[1]));

/**
 * The walls of a chunk's cells.
 * @param {import("./surface.js").Surface} surface
 * @param {import("./kit.js").Kit} kit
 * @param {MeshWriter} writer
 */
export function buildWalls(surface, kit, box, writer) {
  if (surface.plain) return;
  const walls = wallsOf(surface);
  const depth = surface.map.edge_depth;
  for (let z = box.z0; z < box.z1; z++) {
    for (let x = box.x0; x < box.x1; x++) {
      for (const edge of walls.get(surface.index(x, z)) ?? []) wall(edge, kit.cliff(edge.rock), writer, depth);
    }
  }
}

function wall(edge, rock, writer, depth) {
  const stone = writer.part(rock.material);
  const [tw, th] = rock.tile;
  const { ax, az, bx, bz, ta, tb, la, lb, out, dir, before, after, lift, capped } = edge;
  const [ua, ub] = [along(edge, ax, az), along(edge, bx, bz)];
  const [ma, mb] = [mitre(before, edge), mitre(edge, after)];
  const A = (o, y) => [ax + ma[0] * o, y, az + ma[1] * o];
  const B = (o, y) => [bx + mb[0] * o, y, bz + mb[1] * o];
  /** A strip between two lines along the wall: from the lower to the upper, seen from outside (or from inside). */
  const strip = (part, tile, [o0, a0, b0], [o1, a1, b1], normal, v0, v1, s0, s1, from = 0, to = 1) => {
    if (Math.abs(a1 - a0) < 1e-4 && Math.abs(b1 - b0) < 1e-4 && Math.abs(o1 - o0) < 1e-4) return;
    const mix = (p, q, t) => p.map((c, k) => c + (q[k] - c) * t);
    const [p, q, r, s] = [A(o0, a0), B(o0, b0), B(o1, b1), A(o1, a1)];
    const [c0, c1, c2, c3] = from === 0 && to === 1 ? [p, q, r, s] : [mix(p, q, from), mix(p, q, to), mix(s, r, to), mix(s, r, from)];
    const u = (t) => (ua + (ub - ua) * t) / tile[0];
    const v = (yv, y) => (yv === null ? -y : yv) / tile[1];
    face(part, [c0, c1, c2, c3], normal, [[u(from), v(v0, c0[1])], [u(to), v(v0, c1[1])], [u(to), v(v1, c2[1])], [u(from), v(v1, c3[1])]], [s0, s0, s1, s1]);
  };

  // ---- the wall itself
  const crown = capped ? lift - 0.1 : 0;
  const [topA, topB] = [ta + crown, tb + crown];
  const [ha, hb] = [topA - la, topB - lb];
  const tall = Math.max(ha, hb);
  const normal = [out[0], 0, out[1]];
  if (tall > 1e-3) {
    // From the foot up: dark at the ground, and again right under the coping.
    const rows = [[0, 0.56]];
    const add = (fromFoot, s) => rows.push([fromFoot, s]);
    if (tall > 1) add(Math.min(0.7, tall * 0.4), 0.76);
    if (tall > 0.5 && capped) {
      add(tall - 0.26, 0.93);
      add(tall - 0.05, 0.62);
    }
    add(tall, capped ? 0.55 : 0.95);
    const haze = Math.min(la, lb) <= -depth + 0.01;
    const at = (h, low, high) => (h >= tall ? high : low + (h * (high - low)) / tall);
    for (let r = 0; r + 1 < rows.length; r++) {
      const [[h0, s0], [h1, s1]] = [rows[r], rows[r + 1]];
      const deep = (h, s) => (haze ? Math.min(s, 0.95 - 0.6 * clamp((tall - h - 2) / 8, 0, 1)) : s);
      strip(stone, [tw, th], [0, at(h0, la, topA), at(h0, lb, topB)], [0, at(h1, la, topA), at(h1, lb, topB)], normal, null, null, deep(h0, s0), deep(h1, s1));
    }
  }

  // ---- foot course
  if (capped && Math.min(ta - la, tb - lb) > PLINTH.least && Math.abs(la - lb) < 0.35 && Math.min(la, lb) > -depth) {
    const { high, out: o } = PLINTH;
    const trim = writer.part(TRIM);
    strip(trim, [TRIM_TILE, TRIM_TILE], [o, la - 0.02, lb - 0.02], [o, la + high, lb + high], normal, null, null, 0.6, 0.8);
    strip(trim, [TRIM_TILE, TRIM_TILE], [o, la + high, lb + high], [0, la + high + 0.05, lb + high + 0.05], [out[0] * 0.5, 1, out[1] * 0.5], 0.1, 0.2, 0.93, 0.72);
  }
  if (!capped) return;

  // ---- what stands on the edge: the back of a parapet
  const trim = writer.part(TRIM);
  const rail = edge.rail;
  const high = rail === "parapet" || rail === "battlements";
  const over = treadOver(edge.region);
  const back = high ? INWARD - 0.03 : INWARD;
  const inner = [-out[0], 0, -out[1]];
  if (high) {
    // Seen from the path, so the other way round.
    const foot = -over - 0.02;
    const [p, q, r, s] = [B(-back, tb + foot), A(-back, ta + foot), A(-back, topA), B(-back, topB)];
    face(stone, [p, q, r, s], inner, [[-ub / tw, -p[1] / th], [-ua / tw, -q[1] / th], [-ua / tw, -r[1] / th], [-ub / tw, -s[1] / th]], [0.6, 0.6, 0.9, 0.9]);
  }

  // ---- coping, stone by stone
  const stones = Math.max(1, Math.round(edge.long / 1.1));
  const [reachOut, reachIn] = [OVER, high ? back + 0.05 : back];
  const y = (h) => [ta + h, tb + h];
  const bottom = high ? lift - 0.1 : -over - 0.03;
  const B0 = 0.045; // how much its upper edges are cut off
  for (let n = 0; n < stones; n++) {
    const [t0, t1] = [n / stones, (n + 1) / stones];
    const tone = 0.955 + ((hash(Math.round((ax + bx) * 4) + n, Math.round((az + bz) * 4), 21) & 15) / 15 - 0.5) * 0.09;
    const joint = JOINT / edge.long;
    for (const [from, to, s] of [[t0, t0 + joint, 0.62], [t0 + joint, t1, 1]]) {
      const k = s * tone;
      const row = (o0, h0, o1, h1, n0, v0, v1, s0, s1) => strip(trim, [TRIM_TILE, TRIM_TILE], [o0, ...y(h0)], [o1, ...y(h1)], n0, v0, v1, s0 * k, s1 * k, from, to);
      row(reachOut, lift - 0.13, reachOut, lift - B0, normal, 0, 0.09, 0.8, 0.9);
      row(reachOut, lift - B0, reachOut - B0, lift, [out[0], 1, out[1]], 0.09, 0.15, 1, 1.02);
      row(reachOut - B0, lift, -reachIn + B0, lift, [0, 1, 0], 0.15, 0.4, 1, 1);
      row(-reachIn + B0, lift, -reachIn, lift - B0, [-out[0], 1, -out[1]], 0.4, 0.46, 0.96, 0.92);
      row(-reachIn, lift - B0, -reachIn, bottom, inner, 0.46, 0.46 + lift - B0 - bottom, 0.86, 0.66);
    }
  }
  // Its underside is only seen from far below; two pixels of shadow on the wall stand for it.

  // ---- ends
  const profile = [[reachOut, lift - 0.13], [reachOut, lift - B0], [reachOut - B0, lift], [-reachIn + B0, lift], [-reachIn, lift - B0], [-reachIn, bottom]];
  const close = (at, h, way) => {
    const n = [dir[0] * way, 0, dir[1] * way];
    const points = profile.map(([o, l]) => at(o, h + l));
    const base = trim.positions.length / 3;
    points.forEach((p, k) => {
      point(trim, ...p, ...n, profile[k][0] / 4, -profile[k][1] / 4);
      shade(trim, 0.85);
    });
    for (let k = 1; k + 1 < points.length; k++) trim.indices.push(base, way > 0 ? base + k : base + k + 1, way > 0 ? base + k + 1 : base + k);
  };
  if (!before) close(A, ta, -1);
  if (!after) close(B, tb, 1);

  // ---- battlements
  if (rail === "battlements" && !edge.climbs && edge.long > 0.6) {
    const half = 0.29;
    const t = [0.5 - half / edge.long, 0.5 + half / edge.long];

    const box = (part, tile, o0, o1, h0, h1, spread, s0, s1) => {
      const [f, g] = [t[0] - spread / edge.long, t[1] + spread / edge.long];
      const at = (k, o, h) => {
        const [px, pz] = [ax + (bx - ax) * k + out[0] * o, az + (bz - az) * k + out[1] * o];
        return [px, ta + (tb - ta) * k + lift + h, pz];
      };
      const uvOf = (us) => (p, k) => [us[k], -p[1] / tile];
      const side = (pts, n2, us) => face(part, pts, n2, pts.map(uvOf(us)), [s0, s0, s1, s1]);
      const w = (g - f) * edge.long;
      side([at(f, o1, h0), at(g, o1, h0), at(g, o1, h1), at(f, o1, h1)], normal, [0, w / tile, w / tile, 0]);
      side([at(g, o0, h0), at(f, o0, h0), at(f, o0, h1), at(g, o0, h1)], inner, [0, w / tile, w / tile, 0]);
      const d = (o1 - o0) / tile;
      side([at(g, o1, h0), at(g, o0, h0), at(g, o0, h1), at(g, o1, h1)], [dir[0], 0, dir[1]], [0, d, d, 0]);
      side([at(f, o0, h0), at(f, o1, h0), at(f, o1, h1), at(f, o0, h1)], [-dir[0], 0, -dir[1]], [0, d, d, 0]);
      face(part, [at(f, o1, h1), at(g, o1, h1), at(g, o0, h1), at(f, o0, h1)], [0, 1, 0], [[0, 0], [w / tile, 0], [w / tile, d], [0, d]], s1);
    };
    box(stone, tw, -back + 0.01, 0, -0.02, MERLON, 0, 0.72, 0.92);
    box(trim, TRIM_TILE, -back - 0.03, OVER - 0.02, MERLON, MERLON + 0.1, 0.04, 0.88, 1);
  }

  // ---- corner stones and posts, each drawn by the piece that arrives there
  if (after) {
    const cross = dir[0] * after.dir[1] - dir[1] * after.dir[0];
    if (Math.abs(lift - after.lift) > 0.05) post(edge, bx, bz, tb, after, stone, trim, tw);
    else if (cross < -0.3) corner(edge, after, trim);
  } else if (edge.climbs || edge.drop > 0.3 || lift > 0.1) post(edge, bx, bz, tb, null, stone, trim, tw);
  if (!before && (edge.climbs || edge.drop > 0.3 || lift > 0.1)) post(edge, ax, az, ta, null, stone, trim, tw, -1);
}

/** Long and short stones up an outer corner. */
function corner(one, two, trim) {
  const { bx, bz } = one;
  const top = one.tb + one.lift - 0.13;
  const low = Math.max(-1000, Math.min(one.lb, two.la));
  if (top - low < 0.42) return;
  const m = mitre(one, two);
  const o = 0.035;
  const [cx, cz] = [bx + m[0] * o, bz + m[1] * o];
  for (let k = Math.floor(low / COURSE); k * COURSE < top - 0.06; k++) {
    const [y0, y1] = [Math.max(low - 0.02, k * COURSE + JOINT / 2), Math.min(top, (k + 1) * COURSE - JOINT / 2)];
    if (y1 - y0 < 0.05) continue;
    const s = 0.86 + ((hash(Math.round(bx * 2), k, Math.round(bz * 2)) & 7) / 7 - 0.5) * 0.08;
    [[one, -1, k & 1 ? LONG : SHORT], [two, 1, k & 1 ? SHORT : LONG]].forEach(([edge, way, wide]) => {
      const reach = Math.min(wide, edge.long - 0.02);
      const end = [bx + edge.dir[0] * way * reach + edge.out[0] * o, bz + edge.dir[1] * way * reach + edge.out[1] * o];
      const wallEnd = [end[0] - edge.out[0] * o, end[1] - edge.out[1] * o];
      const [p, q] = way < 0 ? [end, [cx, cz]] : [[cx, cz], end];
      const uv = (t, y) => [(t + k * 0.37) / 4, -y / 4];
      const n = [edge.out[0], 0, edge.out[1]];
      face(trim, [[p[0], y0, p[1]], [q[0], y0, q[1]], [q[0], y1, q[1]], [p[0], y1, p[1]]], n, [uv(0, y0), uv(reach, y0), uv(reach, y1), uv(0, y1)], [s * 0.82, s * 0.82, s, s]);
      // The narrow side that sticks out of the wall, and its top.
      const [e0, e1] = way < 0 ? [wallEnd, end] : [end, wallEnd];
      face(trim, [[e0[0], y0, e0[1]], [e1[0], y0, e1[1]], [e1[0], y1, e1[1]], [e0[0], y1, e0[1]]], [edge.dir[0] * way, 0, edge.dir[1] * way], [uv(0, y0), uv(0.04, y0), uv(0.04, y1), uv(0, y1)], s * 0.75);
      const [w0, w1] = way < 0 ? [wallEnd, [bx, bz]] : [[bx, bz], wallEnd];
      face(trim, [[p[0], y1, p[1]], [q[0], y1, q[1]], [w1[0], y1, w1[1]], [w0[0], y1, w0[1]]], [0, 1, 0], [uv(0, 0), uv(reach, 0), uv(reach, 0.04), uv(0, 0.04)], s * 1.05);
    });
  }
}

/** A square post where a wall ends or begins to climb. */
function post(edge, px, pz, top, next, stone, trim, tw, way = 1) {
  const { dir, out } = edge;
  const half = 0.23;
  // At a foot it stands on the last step, not in front of it; where the way goes level, on the level part.
  const back = next ? (edge.climbs ? 1 : -1) * 0.16 : -0.21 * way;
  const [cx, cz] = [px + dir[0] * back - out[0] * 0.12, pz + dir[1] * back - out[1] * 0.12];
  const low = Math.min(edge.la, edge.lb, next?.la ?? Infinity) - 0.05;
  const high = top + Math.max(edge.lift, next?.lift ?? 0) + 0.14;
  const box = (part, tile, r, y0, y1, s0, s1) => {
    for (const [nx, nz] of [[out[0], out[1]], [dir[0], dir[1]], [-out[0], -out[1]], [-dir[0], -dir[1]]]) {
      const [p, q] = [-r, r].map((k) => [cx + nx * r + nz * k, cz + nz * r - nx * k]);
      const u = r * 2;
      face(part, [[p[0], y0, p[1]], [q[0], y0, q[1]], [q[0], y1, q[1]], [p[0], y1, p[1]]], [nx, 0, nz], [[0.1, -y0 / tile], [0.1 + u / tile, -y0 / tile], [0.1 + u / tile, -y1 / tile], [0.1, -y1 / tile]], [s0, s0, s1, s1]);
    }
  };
  const cap = (r0, r1, y0, y1, s) => {
    for (const [nx, nz] of [[out[0], out[1]], [dir[0], dir[1]], [-out[0], -out[1]], [-dir[0], -dir[1]]]) {
      const [tx, tz] = [nz, -nx];
      const at = (r, k, y) => [cx + nx * r + tx * r * k, y, cz + nz * r + tz * r * k];
      face(trim, [at(r0, -1, y0), at(r0, 1, y0), at(r1, 1, y1), at(r1, -1, y1)], [nx, y1 > y0 && r1 < r0 ? 1.2 : 0, nz], [[0, 0], [r0 / 2, 0], [r0 / 2, (r0 - r1) / 4], [0, (r0 - r1) / 4]], s);
    }
  };
  box(stone, tw, half, low, high, 0.68, 0.94);
  box(trim, TRIM_TILE, half + 0.06, high, high + 0.1, 0.84, 0.92);
  cap(half + 0.06, half + 0.02, high + 0.1, high + 0.14, 1);
  const r = half + 0.02;
  const [ux, uz, vx, vz] = [dir[0] * r, dir[1] * r, out[0] * r, out[1] * r];
  const y = high + 0.14;
  face(trim, [[cx - ux + vx, y, cz - uz + vz], [cx + ux + vx, y, cz + uz + vz], [cx + ux - vx, y, cz + uz - vz], [cx - ux - vx, y, cz - uz - vz]], [0, 1, 0], [[0, 0], [0.12, 0], [0.12, 0.12], [0, 0.12]], 1);
}

// ---------------------------------------------------------------- steps

/** The part of a polygon of [x, z] points where `t(p)` lies between two values. */
export function band(polygon, t, lo, hi) {
  const clip = (points, value, keep) => {
    if (!Number.isFinite(value)) return points;
    const out = [];
    for (let i = 0; i < points.length; i++) {
      const [p, q] = [points[i], points[(i + 1) % points.length]];
      const [a, b] = [(t(p) - value) * keep, (t(q) - value) * keep];
      if (a >= -1e-9) out.push(p);
      if ((a > 1e-9 && b < -1e-9) || (a < -1e-9 && b > 1e-9)) out.push([p[0] + ((q[0] - p[0]) * a) / (a - b), p[1] + ((q[1] - p[1]) * a) / (a - b)]);
    }
    return out;
  };
  return clip(clip(polygon, lo, 1), hi, -1);
}

/**
 * The steps on the cells of a chunk that lie on stairs. In the game they are `floor_steps_...`: what people walk on.
 * @param {MeshWriter} writer
 */
export function buildSteps(surface, box, writer) {
  if (surface.plain) return;
  const { regions, owner, cuts } = surface;
  for (let z = box.z0; z < box.z1; z++) {
    for (let x = box.x0; x < box.x1; x++) {
      const i = surface.index(x, z);
      const square = CORNERS.map(([a, b]) => [x + a, z + b]);
      if (owner[i]) {
        const region = regions[owner[i] - 1];
        if (region.kind === "stairs") steps(region, [square[0], square[2], square[3], square[1]], writer);
        continue;
      }
      const cut = cuts.get(i);
      cut?.halves.forEach(({ region }, k) => {
        if (region?.kind !== "stairs") return;
        const corners = cut.down ? (k ? [0, 2, 3] : [0, 3, 1]) : k ? [1, 2, 3] : [0, 2, 1];
        steps(region, corners.map((c) => square[c]), writer);
      });
    }
  }
}

/**
 * The parts of a cell of stairs that are level, before and behind them: `[[x, z], ...][]`. They are paved like the path.
 * @param {[number, number][]} polygon anticlockwise from above
 */
export function levelParts({ climb, along }, polygon) {
  const t = ([x, z]) => along(x, z);
  return [band(polygon, t, -Infinity, climb.t0), band(polygon, t, climb.t1, Infinity)].filter((p) => p.length > 2 && size(p) > 1e-4);
}
const size = (p) => p.reduce((sum, [x, z], i) => sum + x * p[(i + 1) % p.length][1] - z * p[(i + 1) % p.length][0], 0) / -2;

/** `polygon` goes round anticlockwise as seen from above. */
function steps(region, polygon, writer) {
  const { slope, tread, t0, t1, y0, ux, uz } = region.climb;
  const part = writer.part(TRIM);
  const t = ([x, z]) => region.along(x, z) - t0;
  const all = polygon.map(t);
  const last = Math.round((t1 - t0) / tread);
  const height = (k) => y0 + slope * clamp(k, 0, last) * tread;
  const up = Math.sign(slope);
  const [from, to] = [Math.round(Math.min(...all) / tread), Math.round(Math.max(...all) / tread)];
  for (let k = Math.max(from, 0); k <= Math.min(to, last); k++) {
    const [lo, hi] = [Math.max(0, (k - 0.5) * tread), Math.min(last * tread, (k + 0.5) * tread)];
    const h = height(k);
    // A tread: worn light along its front, in the shade of the next step at its back.
    const front = up > 0 ? (k - 0.5) * tread : (k + 0.5) * tread;
    for (const [a, b, s] of [[0, JOINT * 2, 1.06], [JOINT * 2, tread - 0.09, 0.97], [tread - 0.09, tread, 0.8]]) {
      const [p, q] = up > 0 ? [front + a, front + b] : [front - b, front - a];
      const piece = band(polygon, t, Math.max(p, lo), Math.min(q, hi));
      if (piece.length < 3) continue;
      const base = part.positions.length / 3;
      for (const [x, z] of piece) {
        point(part, x, h, z, 0, 1, 0, (x + k * 0.31) / TRIM_TILE, (z + k * 0.53) / TRIM_TILE);
        shade(part, s);
      }
      for (let n = 1; n + 1 < piece.length; n++) part.indices.push(base, base + n, base + n + 1);
    }
    // The riser at its upper end.
    if (k + 1 > Math.min(to, last)) continue;
    const next = height(k + 1);
    if (Math.abs(next - h) < 1e-4) continue;
    const line = [];
    polygon.forEach((p, n) => {
      const q = polygon[(n + 1) % polygon.length];
      const [a, b] = [t(p) - hi, t(q) - hi];
      if ((a < 0 && b >= 0) || (a >= 0 && b < 0)) line.push([p[0] + ((q[0] - p[0]) * a) / (a - b), p[1] + ((q[1] - p[1]) * a) / (a - b)]);
    });
    if (line.length < 2) continue;
    // It looks down the stairs.
    const [nx, nz] = [-ux * up, -uz * up];
    let [p, q] = line;
    if ((q[0] - p[0]) * nz - (q[1] - p[1]) * nx < 0) [p, q] = [q, p];
    const [low, high] = [Math.min(h, next), Math.max(h, next)];
    const u = (v) => (v[0] * nz - v[1] * nx) / TRIM_TILE;
    const v0 = k * 0.4;
    face(part, [[p[0], low, p[1]], [q[0], low, q[1]], [q[0], high, q[1]], [p[0], high, p[1]]], [nx, 0, nz], [[u(p), v0 + 0.07], [u(q), v0 + 0.07], [u(q), v0], [u(p), v0]], [0.6, 0.6, 0.74, 0.74]);
  }
}
