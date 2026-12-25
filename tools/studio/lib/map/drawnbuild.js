/**
 * What fences, walls and hedges are made of: posts, rails, logs, stones and leaves, to any measure.
 *
 * The kit's models come from a script (`tools/levels/shapes.py`, `kit.py`, `export_kit.py`) out of a few such things: boxes with worn edges,
 * turned shapes, arches, lumps of leaves. They are made here by the same rules: the same measures, textures, 32 pixels to a cell, and the same
 * soft shade baked in. So a fence that bends looks like the kit's straight one, no plank is stretched, and an arch is as wide as it has to be.
 *
 *     const build = new Build();
 *     build.box("timber", upright(x, y, z, dx, dz), [0.28, 1.35, 0.28], { bevel: 0.07 });
 *     build.beam("crate_wood", a, b, 0.2, 0.12, side);
 *     build.sweep(stations, profile);                    // a wall along its way
 *     build.parts();                                     // `Part[]` as in mesh.js
 *
 * A **frame** is `{o, X, Y, Z}`: a place and three directions. In an upright one X runs along the line, Y is up and Z is to its right (from
 * above, x to the right and z down: a line that runs east has Z pointing south, as the kit's pieces have their front).
 */

import { tone } from "./mesh.js";
import { randomFrom } from "./noise.js";

/** The textures' sizes in cells. */
const TILE = {
  timber: [2, 4], bark: [2, 4], crate_wood: [4, 4], trim_stone: [4, 4], castle_stone: [4, 4], rubble_stone: [4, 4], iron: [1, 1],
  leaf_green: [4, 4], leaf_green_cut: [4, 2], sway_flowers: [4, 1],
};

/** Upright at a place, X towards (dx, dz). */
export const upright = (x, y, z, dx, dz) => ({ o: [x, y, z], X: [dx, 0, dz], Y: [0, 1, 0], Z: [-dz, 0, dx] });

/** A place given in a frame's own directions. */
export const within = ({ o, X, Y, Z }, x, y, z) => [
  o[0] + X[0] * x + Y[0] * y + Z[0] * z, o[1] + X[1] * x + Y[1] * y + Z[1] * z, o[2] + X[2] * x + Y[2] * y + Z[2] * z,
];
/** The same frame at another place in it, turned by an angle about its own Y (from X away from Z, as `yaw` turns pieces). */
export function placed(frame, x, y, z, angle = 0) {
  const { X, Y, Z } = frame;
  const [c, s] = [Math.cos(angle), Math.sin(angle)];
  return { o: within(frame, x, y, z), X: X.map((v, i) => v * c - Z[i] * s), Y, Z: Z.map((v, i) => v * c + X[i] * s) };
}

const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (v) => {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
};
const clamp01 = (t) => (t < 0 ? 0 : t > 1 ? 1 : t);

/** Which faces a box with worn edges has: `{n, corners, kind, axis}`, once and for all. Corners are signs and how much each side is worn there. */
const BOX = (() => {
  const faces = [];
  const add = (normal, corners, kind) => {
    const n = unit(normal);
    const [a, b, c] = corners.map((k) => k.map(([s, worn]) => s * (worn ? 0.8 : 1)));
    const way = cross([b[0] - a[0], b[1] - a[1], b[2] - a[2]], [c[0] - b[0], c[1] - b[1], c[2] - b[2]]);
    if (way[0] * n[0] + way[1] * n[1] + way[2] * n[2] < 0) corners.reverse();
    faces.push({ n, corners, kind, bottom: n[1] < -0.5 });
  };
  for (const [axis, u, v] of [[0, 2, 1], [2, 0, 1], [1, 0, 2]]) {
    for (const sign of [1, -1]) {
      const normal = [0, 0, 0];
      normal[axis] = sign;
      add(normal, [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => {
        const c = [];
        c[axis] = [sign, false];
        c[u] = [a, true];
        c[v] = [b, true];
        return c;
      }), "side");
    }
  }
  for (const [a0, a1, along] of [[0, 1, 2], [1, 2, 0], [0, 2, 1]]) {
    for (const s0 of [-1, 1]) {
      for (const s1 of [-1, 1]) {
        const normal = [0, 0, 0];
        [normal[a0], normal[a1]] = [s0, s1];
        add(normal, [[0, -1], [0, 1], [1, 1], [1, -1]].map(([worn, k]) => {
          const c = [];
          c[a0] = [s0, worn === 1];
          c[a1] = [s1, worn === 0];
          c[along] = [k, true];
          return c;
        }), "edge");
      }
    }
  }
  for (const y of [1, -1]) for (const x of [-1, 1]) for (const z of [-1, 1]) {
    add([x, y, z], [0, 1, 2].map((k) => [[x, k !== 0], [y, k !== 1], [z, k !== 2]]), "corner");
  }
  return faces;
})();

export class Build {
  constructor() {
    this.bags = new Map();
  }

  /** Room for points of a material: `{p, n, uv, c, i, points, count}`. */
  bag(material, points, indices) {
    let bag = this.bags.get(material);
    if (!bag) this.bags.set(material, (bag = { points: 0, count: 0, room: 0, p: new Float32Array(0), n: new Float32Array(0), uv: new Float32Array(0), c: new Float32Array(0), i: new Uint32Array(0) }));
    if (bag.points + points > bag.room) {
      bag.room = Math.max(256, bag.points + points, bag.room * 2);
      for (const [k, per] of [["p", 3], ["n", 3], ["uv", 2], ["c", 3]]) {
        const more = new Float32Array(bag.room * per);
        more.set(bag[k]);
        bag[k] = more;
      }
    }
    if (bag.count + indices > bag.i.length) {
      const more = new Uint32Array(Math.max(512, bag.count + indices, bag.i.length * 2));
      more.set(bag.i);
      bag.i = more;
    }
    return bag;
  }

  /** @returns {import("./mesh.js").Part[]} */
  parts() {
    return [...this.bags].filter(([, b]) => b.count).sort(([a], [b]) => (a < b ? -1 : 1)).map(([material, b]) => ({
      material, positions: b.p.slice(0, b.points * 3), normals: b.n.slice(0, b.points * 3), uvs: b.uv.slice(0, b.points * 2),
      colors: b.c.slice(0, b.points * 3), indices: b.i.slice(0, b.count),
    }));
  }

  /**
   * A flat face with 3 or more corners, anticlockwise from its front.
   * @param {number[][]} points in the world @param {number[][]} uvs in cells of the texture, v upwards @param {number[] | number} shades
   * @param {number[][] | number[]} normals one for all, or one each
   */
  face(material, points, uvs, shades, normals) {
    const bag = this.bag(material, points.length, (points.length - 2) * 3);
    const [w, h] = TILE[material];
    const first = bag.points;
    for (let k = 0; k < points.length; k++) {
      const at = bag.points++;
      bag.p.set(points[k], at * 3);
      bag.n.set(Array.isArray(normals[0]) ? normals[k] : normals, at * 3);
      bag.uv[at * 2] = uvs[k][0] / w;
      bag.uv[at * 2 + 1] = 1 - uvs[k][1] / h;
      bag.c.set(tone(typeof shades === "number" ? shades : shades[k]), at * 3);
    }
    for (let k = 2; k < points.length; k++) {
      bag.i[bag.count++] = first;
      bag.i[bag.count++] = first + k - 1;
      bag.i[bag.count++] = first + k;
    }
  }

  /**
   * A box standing on its frame's place, with worn edges that catch the light.
   * @param {object} frame @param {[number, number, number]} size along X, Y and Z
   * @param {object} [options]
   * @param {number} [options.bevel] @param {number} [options.foot] how lit its sides are at the bottom @param {number} [options.head] and at the top
   * @param {number} [options.edge] and its top @param {string} [options.top] another material for the top @param {boolean} [options.bottom] seen from below too
   * @param {number} [options.sunk] how far it reaches into the ground: what is above is lit as if it stood on it
   * @param {[number, number]} [options.offset] where its texture starts, in cells
   */
  box(material, frame, [sx, sy, sz], { bevel = 0.06, foot = 0.72, head = 0.92, edge = 1, top = material, bottom = false, sunk = 0, offset = [0, 0], grain = 1 } = {}) {
    const { o, X, Y, Z } = frame;
    const worn = Math.min(bevel, sx * 0.3, (sy - sunk) * 0.3, sz * 0.3);
    const half = [sx / 2, sy / 2, sz / 2];
    const lit = (y) => foot + (head - foot) * clamp01((y + half[1] - sunk) / (sy - sunk));
    for (const { n, corners, kind, bottom: below } of BOX) {
      if (below && !bottom) continue;
      if (kind !== "side" && worn <= 0) continue;
      const up = n[1] > 0.5;
      const wears = up && top !== material ? top : material;
      const bag = this.bag(wears, corners.length, (corners.length - 2) * 3);
      const [w, h] = TILE[wears];
      // Upright faces have their texture upright, the others along X.
      let [ux, uy, uz, vx, vy, vz] = [1, 0, 0, 0, 0, -Math.sign(n[1])];
      if (Math.abs(n[1]) <= 0.99) {
        const l = Math.hypot(n[2], n[0]);
        [ux, uy, uz] = [n[2] / l, 0, -n[0] / l];
        [vx, vy, vz] = [n[1] * uz, n[2] * ux - n[0] * uz, -n[1] * ux];
      }
      if (grain === 0 && Math.abs(n[0]) < 0.9) [ux, uy, uz, vx, vy, vz] = [vx, vy, vz, -ux, -uy, -uz].map((v) => -v);
      const nx = n[0] * X[0] + n[1] * Y[0] + n[2] * Z[0];
      const ny = n[0] * X[1] + n[1] * Y[1] + n[2] * Z[1];
      const nz = n[0] * X[2] + n[1] * Y[2] + n[2] * Z[2];
      const first = bag.points;
      for (const corner of corners) {
        const x = corner[0][0] * (half[0] - (corner[0][1] ? worn : 0));
        const y = corner[1][0] * (half[1] - (corner[1][1] ? worn : 0));
        const z = corner[2][0] * (half[2] - (corner[2][1] ? worn : 0));
        const at = bag.points++;
        const yy = y + half[1];
        bag.p[at * 3] = o[0] + X[0] * x + Y[0] * yy + Z[0] * z;
        bag.p[at * 3 + 1] = o[1] + X[1] * x + Y[1] * yy + Z[1] * z;
        bag.p[at * 3 + 2] = o[2] + X[2] * x + Y[2] * yy + Z[2] * z;
        bag.n[at * 3] = nx;
        bag.n[at * 3 + 1] = ny;
        bag.n[at * 3 + 2] = nz;
        const up0 = yy - sunk;
        bag.uv[at * 2] = (x * ux + up0 * uy + z * uz + offset[0]) / w;
        bag.uv[at * 2 + 1] = 1 - (x * vx + up0 * vy + z * vz + offset[1]) / h;
        const s = kind === "side" ? (up ? edge : lit(y)) : kind === "edge" ? (up ? 1 : Math.min(1, lit(y) + 0.08)) : up ? 1 : 0.75;
        bag.c[at * 3] = 0.42 * (1 - s) + s;
        bag.c[at * 3 + 1] = 0.38 * (1 - s) + s;
        bag.c[at * 3 + 2] = 0.5 * (1 - s) + s;
      }
      for (let k = 2; k < corners.length; k++) {
        bag.i[bag.count++] = first;
        bag.i[bag.count++] = first + k - 1;
        bag.i[bag.count++] = first + k;
      }
    }
  }

  /**
   * A timber from a to b (their middles), its grain along it.
   * @param {number} wide across `side` (for a rail: how high it is) @param {number} deep along `side`
   * @param {number[]} side a direction square to it, about: for a rail, to the side of the fence
   */
  beam(material, a, b, wide, deep, side, options = {}) {
    const way = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const long = Math.hypot(...way);
    if (long < 1e-3) return;
    const Y = unit(way);
    const X = unit(cross(Y, side));
    this.box(material, { o: a, X, Y, Z: cross(X, Y) }, [wide, long, deep], { bevel: 0.04, foot: 0.8, head: 0.95, edge: 0.95, bottom: true, ...options });
  }

  /**
   * A turned shape around its frame's Y.
   * @param {[number, number][]} profile radius and height, from the bottom up @param {(t: number) => number} shade by how high up it is, 0 to 1
   * @param {{turnBy?: number, cap?: string, capShade?: number}} [options]
   */
  lathe(material, frame, profile, sides, shade, { turnBy = 0, cap, capShade = 1, offset = 0 } = {}) {
    const [low, high] = [profile[0][1], profile.at(-1)[1]];
    const angles = Array.from({ length: sides + 1 }, (_, i) => (2 * Math.PI * i) / sides + turnBy);
    const { o, X, Y, Z } = frame;
    const place = (r, y, a) => {
      const [x, z] = [r * Math.sin(a), r * Math.cos(a)];
      return [o[0] + X[0] * x + Y[0] * y + Z[0] * z, o[1] + X[1] * x + Y[1] * y + Z[1] * z, o[2] + X[2] * x + Y[2] * y + Z[2] * z];
    };
    const { o: _, ...ways } = frame;
    let run = offset;
    for (let k = 0; k + 1 < profile.length; k++) {
      const [[r0, y0], [r1, y1]] = [profile[k], profile[k + 1]];
      const slope = Math.hypot(r1 - r0, y1 - y0);
      if (slope < 1e-6) continue;
      const [out, up] = [(y1 - y0) / slope, (r0 - r1) / slope];
      const around = Math.max(r0, r1) * 2 * Math.PI;
      const [s0, s1] = [shade((y0 - low) / (high - low || 1)), shade((y1 - low) / (high - low || 1))];
      const normal = (a) => within({ o: [0, 0, 0], ...ways }, out * Math.sin(a), up, out * Math.cos(a));
      for (let i = 0; i < sides; i++) {
        const [a0, a1] = [angles[i], angles[i + 1]];
        const [u0, u1] = [(around * i) / sides, (around * (i + 1)) / sides];
        const points = [place(r0, y0, a0), place(r0, y0, a1), place(r1, y1, a1), place(r1, y1, a0)];
        const uvs = [[u0, run], [u1, run], [u1, run + slope], [u0, run + slope]];
        const normals = [normal(a0), normal(a1), normal(a1), normal(a0)];
        const shades = [s0, s0, s1, s1];
        const n = r1 < 1e-6 ? 3 : 4;
        this.face(material, points.slice(0, n), uvs.slice(0, n), shades.slice(0, n), normals.slice(0, n));
      }
      run += slope;
    }
    if (!cap) return;
    const [r, y] = profile.at(-1);
    this.face(cap, angles.slice(0, -1).map((a) => place(r, y, a)), angles.slice(0, -1).map((a) => [r * Math.sin(a), -r * Math.cos(a)]), capShade, Y);
  }

  /**
   * A shape drawn along a way: walls and their caps. Its texture runs on without a seam, and is as large on the outside of a bend as on the inside.
   * @param {Station[]} stations places along the way, at least two
   * @param {Profile} profile the outline seen along the way, from the bottom right over the top to the bottom left
   * @param {object} [options]
   * @param {boolean} [options.start] whether its end is closed there @param {boolean} [options.end]
   * @param {number} [options.worn] how much its ends are worn: the outline draws in there
   */
  sweep(stations, profile, { start = true, end = true, worn = 0 } = {}) {
    const { points } = profile;
    const count = stations.length;
    const heightAt = (point, station) => (point.foot ? station.foot : (point.rest ? station.rest : station.y) + point.y);
    for (let k = 0; k < (profile.round ? points.length : points.length - 1); k++) {
      const [a, b] = [points[k], points[(k + 1) % points.length]];
      const material = a.material ?? profile.material;
      if (material === null) continue;
      const long = Math.hypot(b.o - a.o, b.y - a.y) || 1;
      // Upright faces keep the same normal however deep their foot is.
      const upright_ = Math.abs(b.o - a.o) < 1e-6;
      const [out, up] = upright_ ? [Math.sign(b.y - a.y) || (a.foot ? 1 : -1), 0] : [(b.y - a.y) / long, (a.o - b.o) / long];
      const flat = Math.abs(up) > 0.99;
      const [w, h] = TILE[material];
      const bag = this.bag(material, count * 2, (count - 1) * 6);
      const first = bag.points;
      const turned = out < -0.01 ? -1 : 1;
      // Along the outside of a bend it's further than along the inside. Both edges of a strip go by one of these, or its picture would lie slanting behind
      // every bend: worn edges by the face beside them, what lies level by its middle.
      const side = flat ? (a.o + b.o) / 2 : Math.abs(a.o) > Math.abs(b.o) ? a.o : b.o;
      for (const [i, q] of stations.entries()) {
        const [rx, rz] = [-q.dz, q.dx];
        for (const point of [a, b]) {
          const y = heightAt(point, q);
          const at = bag.points++;
          // Where the way bends tighter than the shape is wide, its inner side ends in the middle of the bend and doesn't fold over.
          const o = Math.max(-(q.left ?? Infinity), Math.min(q.right ?? Infinity, point.o));
          bag.p[at * 3] = q.x + rx * o;
          bag.p[at * 3 + 1] = y;
          bag.p[at * 3 + 2] = q.z + rz * o;
          bag.n[at * 3] = rx * out;
          bag.n[at * 3 + 1] = up;
          bag.n[at * 3 + 2] = rz * out;
          const u = q.s - side * q.turned;
          bag.uv[at * 2] = ((flat ? u : u * turned) + (profile.offset ?? 0)) / w;
          bag.uv[at * 2 + 1] = 1 - (flat ? -point.o * Math.sign(up) : y - (profile.level ?? q.y)) / h;
          const s = point.shade;
          bag.c[at * 3] = 0.42 * (1 - s) + s;
          bag.c[at * 3 + 1] = 0.38 * (1 - s) + s;
          bag.c[at * 3 + 2] = 0.5 * (1 - s) + s;
        }
        if (!i) continue;
        const [p0, q0, p1, q1] = [first + i * 2 - 2, first + i * 2 - 1, first + i * 2, first + i * 2 + 1];
        bag.i.set([p0, p1, q1, p0, q1, q0], bag.count);
        bag.count += 6;
      }
    }
    for (const [q, way, wanted] of [[stations[0], -1, start], [stations[count - 1], 1, end]]) {
      if (!wanted) continue;
      const [rx, rz] = [-q.dz, q.dx];
      const [middle, tall] = [profile.middle ?? 0, points.reduce((sum, p) => sum + p.y, 0) / points.length];
      const drawn = points.map((p) => {
        const o = p.o - Math.sign(p.o - middle) * worn;
        const y = heightAt(p, q) - (worn && !p.foot ? Math.sign(p.y - tall) * worn : 0);
        return { p: [q.x + rx * o + q.dx * way * worn, y, q.z + rz * o + q.dz * way * worn], uv: [-way * o, y - (profile.level ?? q.y)], s: p.shade };
      });
      // Seen from in front of the end, the outline runs clockwise there and anticlockwise at the beginning.
      const order = way < 0 ? drawn : [...drawn].reverse();
      const material = profile.face ?? profile.material;
      this.face(material, order.map((d) => d.p), order.map((d) => d.uv), order.map((d) => d.s), [q.dx * way, 0, q.dz * way]);
      if (!worn) continue;
      for (let k = 0; k + 1 < points.length; k++) {
        const [a, b] = [points[k], points[k + 1]];
        const outer = [a, b].map((p) => [q.x + rx * p.o, heightAt(p, q), q.z + rz * p.o]);
        const corners = way < 0 ? [drawn[k].p, outer[0], outer[1], drawn[k + 1].p] : [outer[0], drawn[k].p, drawn[k + 1].p, outer[1]];
        const normal = unit(cross([0, 1, 2].map((i) => corners[1][i] - corners[0][i]), [0, 1, 2].map((i) => corners[2][i] - corners[0][i])));
        const lit = Math.min(1, Math.max(a.shade, b.shade) + (normal[1] > 0.3 ? 0.08 : 0));
        this.face(a.material ?? material, corners, [[0, 0], [worn, 0], [worn, 0.1], [0, 0.1]], lit, normal);
      }
    }
  }

  /** Puts something made once and for all at a place: `{material → arrays}` from {@link leaves}. If `X` or `Z` rises, it leans along with the ground. */
  stamp(model, { o, X, Z }, scale = 1) {
    for (const part of model) {
      const n = part.positions.length / 3;
      const bag = this.bag(part.material, n, part.indices.length);
      const first = bag.points;
      for (let k = 0, i = first * 3; k < n * 3; k += 3, i += 3) {
        const [x, y, z] = [part.positions[k] * scale, part.positions[k + 1] * scale, part.positions[k + 2] * scale];
        bag.p[i] = o[0] + X[0] * x + Z[0] * z;
        bag.p[i + 1] = o[1] + X[1] * x + y + Z[1] * z;
        bag.p[i + 2] = o[2] + X[2] * x + Z[2] * z;
        let [a, b, c] = [part.normals[k], part.normals[k + 1], part.normals[k + 2]];
        if (X[1] || Z[1]) [a, b, c] = unit([a - X[1] * b, b, c - Z[1] * b]);
        bag.n[i] = X[0] * a + Z[0] * c;
        bag.n[i + 1] = b;
        bag.n[i + 2] = X[2] * a + Z[2] * c;
      }
      bag.uv.set(part.uvs, first * 2);
      bag.c.set(part.colors, first * 3);
      for (let k = 0; k < part.indices.length; k++) bag.i[bag.count + k] = first + part.indices[k];
      bag.points += n;
      bag.count += part.indices.length;
    }
  }
}

/**
 * @typedef {object} Station a place on the way of a {@link Build#sweep}
 * @property {number} x
 * @property {number} z
 * @property {number} dx where the way leads
 * @property {number} dz
 * @property {number} s how far along it is
 * @property {number} turned how far the way has turned since its beginning, to the right, in radians
 * @property {number} y the height the outline's points are counted from
 * @property {number} foot how deep the wall reaches here
 */
/**
 * @typedef {object} Profile
 * @property {string} material
 * @property {{o: number, y: number, shade: number, foot?: boolean, material?: string | null}[]} points `o` to the right of the way, `foot`: at the
 *   station's foot; `material` of the face from here to the next one, `null` for none
 * @property {boolean} [round] the last point goes on to the first: it's seen from below too
 * @property {number} [level] the height its texture starts from, if that isn't the stations'
 */

// ---------------------------------------------------------------- arches

/** An arch over a gap: an even round one, or a flatter one if that would be too high. `t` 0..1 from its left foot to the right. */
export function archOf(gap, high, rise = gap / 2) {
  const [half, spring] = [gap / 2, high - rise];
  const at = (t) => {
    const a = Math.PI * (1 - t);
    const [x, y] = [half * Math.cos(a), spring + rise * Math.sin(a)];
    const l = Math.hypot(Math.cos(a) / half, Math.sin(a) / rise);
    return { x, y, nx: Math.cos(a) / half / l, ny: Math.sin(a) / rise / l };
  };
  // Even steps along it, not along the angle.
  const fine = Array.from({ length: 65 }, (_, i) => at(i / 64));
  const runs = [0];
  for (let i = 1; i < fine.length; i++) runs.push(runs[i - 1] + Math.hypot(fine[i].x - fine[i - 1].x, fine[i].y - fine[i - 1].y));
  const long = runs.at(-1);
  const along = (part) => {
    const want = clamp01(part) * long;
    let i = 1;
    while (i < runs.length - 1 && runs[i] < want) i++;
    return at((i - 1 + (want - runs[i - 1]) / (runs[i] - runs[i - 1])) / 64);
  };
  return { spring, rise, half, long, at, along };
}

/**
 * Masonry over an arched gap, both faces and the ceiling, with a ring of stones round it on both sides.
 * @param {object} frame in the middle of the gap, on the ground
 * @param {object} arch from {@link archOf} @param {number} top @param {number} deep @param {number} ring how thick the ring's stones are
 */
export function archway(build, frame, arch, top, deep, ring, { foot = 0.55, head = 0.95, stones } = {}) {
  const steps = Math.max(12, Math.round(arch.long / 0.45));
  const lit = (y) => foot + ((head - foot) * Math.max(0, y)) / top;
  const place = (x, y, z) => within(frame, x, y, z);
  const { X, Z } = frame;
  const way = (x, y, z) => [X[0] * x + Z[0] * z, y, X[2] * x + Z[2] * z];
  let run = 0;
  for (let i = 0; i < steps; i++) {
    const [a, b] = [arch.along(i / steps), arch.along((i + 1) / steps)];
    for (const z of [deep / 2, -deep / 2]) {
      const q = [[a.x, a.y], [b.x, b.y], [b.x, top], [a.x, top]];
      if (z < 0) q.reverse();
      build.face("castle_stone", q.map(([x, y]) => place(x, y, z)), q.map(([x, y]) => [z > 0 ? x : -x, y]), q.map(([, y]) => lit(y)), way(0, 0, Math.sign(z)));
    }
    const long = Math.hypot(b.x - a.x, b.y - a.y);
    build.face("castle_stone", [place(a.x, a.y, -deep / 2), place(b.x, b.y, -deep / 2), place(b.x, b.y, deep / 2), place(a.x, a.y, deep / 2)],
      [[0, run], [0, run + long], [deep, run + long], [deep, run]], 0.42, [a, b, b, a].map((p) => way(-p.nx, -p.ny, 0)));
    run += long;
  }
  const count = stones ?? Math.max(9, Math.round(((arch.long / (Math.PI * arch.half)) * Math.PI * (arch.half + 0.62)) / 0.74) | 1);
  for (const side of [1, -1]) {
    const face = placed(frame, 0, 0, (side * deep) / 2, side > 0 ? 0 : Math.PI);
    const wide = (arch.long * (1 + 0.62 / Math.sqrt(arch.half * arch.rise))) / count - 0.03;
    for (let i = 0; i < count; i++) {
      const p = arch.along((i + 0.5) / count);
      const key = i === count >> 1;
      const tall = key ? 0.85 : 0.68;
      const [cx, cy] = [p.x + p.nx * (0.3 - tall / 2), p.y + p.ny * (0.3 - tall / 2)];
      const turnedFrame = { o: within(face, cx, cy, 0), X: face.X.map((v, k) => v * p.ny - face.Y[k] * p.nx), Y: face.X.map((v, k) => v * p.nx + face.Y[k] * p.ny), Z: face.Z };
      build.box("trim_stone", turnedFrame, [wide, tall, ring * (key ? 1.25 : 1)], { bevel: 0.06, foot: 0.84, head: 0.95, bottom: true, offset: [(i * 13) % 32 / 8, (i * 7) % 32 / 8] });
    }
    const n = Math.max(2, Math.round(arch.spring / 0.75));
    for (let i = 0; i < n && arch.spring > 0.3; i++) {
      for (const s of [-1, 1]) {
        const w = i % 2 ? 0.72 : 0.56;
        build.box("trim_stone", placed(face, s * (arch.half + w / 2 - 0.02), (arch.spring * i) / n, 0), [w, arch.spring / n - 0.02, ring], { bevel: 0.06, foot: 0.8, offset: [i / 4, (s + 1) / 3] });
      }
    }
  }
}

// ---------------------------------------------------------------- leaves

/** A ball of triangles, as `shapes.py::icosphere`. */
function ball(detail) {
  const t = (1 + Math.sqrt(5)) / 2;
  const v = [[-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0], [0, -1, t], [0, 1, t], [0, -1, -t], [0, 1, -t], [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1]].map(unit);
  let f = [[0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11], [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8], [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9], [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1]];
  for (let round = 0; round < detail; round++) {
    const known = new Map();
    const mid = (a, b) => {
      const key = a < b ? a * 4096 + b : b * 4096 + a;
      if (!known.has(key)) known.set(key, v.push(unit([v[a][0] + v[b][0], v[a][1] + v[b][1], v[a][2] + v[b][2]])) - 1);
      return known.get(key);
    };
    f = f.flatMap(([a, b, c]) => {
      const [ab, bc, ca] = [mid(a, b), mid(b, c), mid(c, a)];
      return [[a, ab, ca], [b, bc, ab], [c, ca, bc], [ab, bc, ca]];
    });
  }
  return { v, f };
}

/** How far apart the lumps of a hedge stand, and how it's made: `kit.py::hedge` and `crown`. */
export const LUMP = 0.95;
const HEDGE = { tall: 1.3, radius: 0.74, middle: 0.65, low: 0.42, cards: 6 };
const made = new Map();

/**
 * One lump of a clipped hedge that goes on to both sides: solid leaves with sprays of them standing out. The shade and the way it's lit depend only
 * on where a point is, so lumps blend into one.
 * @param {number} kind which of some that differ a little
 */
export function hedgeLump(kind) {
  if (made.has(kind)) return made.get(kind);
  const random = randomFrom(4711 + kind * 97);
  const bell = () => Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());
  const { radius, middle, low } = HEDGE;
  const lumps = [[0, middle, (random() - 0.5) * 0.12], [-LUMP, middle, 0], [LUMP, middle, 0], [-2 * LUMP, middle, 0], [2 * LUMP, middle, 0]];
  const far = (p, m) => Math.hypot(p[0] - m[0], p[1] - m[1], p[2] - m[2]);
  const lit = (p) => {
    const t = clamp01((p[1] - middle + radius) / (2 * radius));
    const second = lumps.map((m) => far(p, m) / radius).sort((a, b) => a - b)[1];
    const c = clamp01((second - 0.95) / 0.45);
    return (low + (1.02 - low) * t) * (0.58 + 0.42 * c * c * (3 - 2 * c));
  };
  const rounded = (p) => {
    let [x, y, z, sum] = [0, 0, 0, 0];
    for (const m of lumps) {
      const d = Math.max(1e-6, far(p, m));
      const near = Math.exp((-5 * d) / radius);
      x += ((p[0] - m[0]) / d) * near;
      y += ((p[1] - m[1]) / d) * near;
      z += ((p[2] - m[2]) / d) * near;
      sum += near;
    }
    const whole = unit([p[0], p[1] + 1, p[2]]);
    return unit([(0.55 * x) / sum + 0.45 * whole[0], (0.55 * y) / sum + 0.45 * whole[1] + 0.3, (0.55 * z) / sum + 0.45 * whole[2]]);
  };
  const build = new Build();
  const k = Array.from({ length: 4 }, () => [bell(), bell(), bell()]);
  const { v, f } = ball(1);
  const points = v.map((p) => {
    const swell = 1 + (0.07 * k.reduce((sum, w) => sum + Math.sin((p[0] * w[0] + p[1] * w[1] + p[2] * w[2]) * 1.7), 0)) / 2;
    return [p[0] * swell * radius * 0.9 + lumps[0][0], p[1] * swell * 0.9 * radius * 0.9 + middle, p[2] * swell * radius * 0.9 + lumps[0][2]];
  });
  for (const face of f) {
    const q = face.map((i) => points[i]);
    // What lies deep in the lumps beside it is never seen.
    if (q.every((p) => lumps.slice(1).some((m) => far(p, m) < radius * 0.75))) continue;
    const n = cross([0, 1, 2].map((i) => q[1][i] - q[0][i]), [0, 1, 2].map((i) => q[2][i] - q[0][i])).map(Math.abs);
    const axis = n.indexOf(Math.max(...n));
    const uvs = q.map((p) => (axis === 0 ? [p[2], p[1]] : axis === 1 ? [p[0], p[2]] : [p[0], p[1]]));
    build.face("leaf_green", q, uvs, q.map((p) => lit(p) * 0.88), q.map(rounded));
  }
  for (let i = 0; i < HEDGE.cards; i++) {
    const t = (i + 0.5) / HEDGE.cards;
    const phi = i * 2.399963 + kind * 1.1 + (random() - 0.5) * 0.6;
    const y = 1 - 1.75 * t;
    const ring = Math.sqrt(Math.max(0, 1 - y * y));
    const d = [ring * Math.cos(phi), y, ring * Math.sin(phi)];
    const p = d.map((c, a) => lumps[0][a] + c * radius * 0.93);
    if (lumps.slice(1).some((m) => far(p, m) < radius * 0.8)) continue;
    const out = unit(d.map((c) => c + (random() - 0.5) * 0.9));
    let up = unit([0 - out[1] * out[0], 1 - out[1] * out[1], 0 - out[1] * out[2]].map((c) => c + (random() - 0.5) * 0.7));
    const lean = up[0] * out[0] + up[1] * out[1] + up[2] * out[2];
    up = unit(up.map((c, a) => c - lean * out[a]));
    const side = cross(up, out);
    const q = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => p.map((c, n) => c + side[n] * a + up[n] * b));
    const u = random() < 0.5 ? 0 : 2;
    build.face("leaf_green_cut", q, [[u, 0], [u + 2, 0], [u + 2, 2], [u, 2]], q.map((c) => clamp01(lit(c) + 0.03)), q.map(rounded));
  }
  const parts = build.parts();
  made.set(kind, parts);
  return parts;
}

/** A blossom that lies on a hedge, facing Z: a piece of the picture of flowers. @param {number} color which of its four drawings */
export function blossom(build, frame, color) {
  const [wide, tall] = [0.5, 0.62];
  const [x0, y0, w, h] = [color * 32 + 6, 2, 16, 20];
  const [u0, u1, v0, v1] = [x0 / 32, (x0 + w) / 32, (32 - y0 - h) / 32, (32 - y0) / 32];
  const up = unit([frame.Z[0] * 0.6, 1, frame.Z[2] * 0.6]);
  build.face("sway_flowers", [[-wide / 2, 0], [wide / 2, 0], [wide / 2, tall], [-wide / 2, tall]].map(([x, y]) => within(frame, x, y, 0)), [[u0, v0], [u1, v0], [u1, v1], [u0, v1]], 0.9, up);
}
