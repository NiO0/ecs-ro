/**
 * What the game makes of a level's `.glb`: a port of `src/level/bake.rs`, for checking an export against what
 * the editor showed, and for reading the scenery of a map that stands on an existing level.
 */

import { eachNode, multiply, readAccessor, transformPoint } from "../glb.js";
import { CORNERS } from "./model.js";

/** Corner heights are read this far inside a cell (`CORNER_INSET`). */
export const INSET = 0.05;
/** A box blocks a cell if it reaches into this height above its floor (`BLOCK_BAND`). */
export const BLOCK_BAND = [0.1, 1.8];

/** Calls `visit(x, y, z of three points)` for the triangles of every object whose name starts with `prefix`. */
function eachTriangle(glb, prefix, visit) {
  eachNode(glb.json, (node, matrix) => {
    if (node.mesh === undefined || !(node.name ?? "").startsWith(prefix)) return;
    for (const { attributes, indices } of glb.json.meshes[node.mesh].primitives) {
      const local = readAccessor(glb, attributes.POSITION);
      const points = new Float32Array(local.length);
      for (let i = 0; i < local.length; i += 3) points.set(transformPoint(matrix, local[i], local[i + 1], local[i + 2]), i);
      const order = indices === undefined ? Uint32Array.from({ length: points.length / 3 }, (_, i) => i) : readAccessor(glb, indices);
      for (let i = 0; i + 2 < order.length; i += 3) visit(points, order[i] * 3, order[i + 1] * 3, order[i + 2] * 3);
    }
  });
}

/** All triangles of a file's `floor_*` objects in the world: 9 numbers each. */
export function floorsOf(glb) {
  const out = [];
  eachTriangle(glb, "floor_", (p, a, b, c) => {
    for (const i of [a, b, c]) out.push(p[i], p[i + 1], p[i + 2]);
  });
  return new Float32Array(out);
}

/**
 * Raises corner heights to the highest triangle over them, for cells of a grid.
 * @param {Float32Array} heights four per cell, to change; `found` marks the corners that had a floor
 * @param {{x0: number, z0: number, x1: number, z1: number}} box the cells the arrays are for, row by row
 * @param {Float32Array} triangles 9 numbers each
 */
export function raiseTo(heights, found, box, triangles) {
  const w = box.x1 - box.x0;
  for (let t = 0; t < triangles.length; t += 9) {
    const [ax, ay, az, bx, by, bz, cx, cy, cz] = triangles.subarray(t, t + 9);
    const denom = (bz - cz) * (ax - cx) + (cx - bx) * (az - cz);
    if (Math.abs(denom) < 1e-9) continue; // upright, a wall
    const x0 = Math.max(box.x0, Math.floor(Math.min(ax, bx, cx)));
    const x1 = Math.min(box.x1 - 1, Math.floor(Math.max(ax, bx, cx)));
    const z0 = Math.max(box.z0, Math.floor(Math.min(az, bz, cz)));
    const z1 = Math.min(box.z1 - 1, Math.floor(Math.max(az, bz, cz)));
    for (let z = z0; z <= z1; z++) {
      for (let x = x0; x <= x1; x++) {
        for (let k = 0; k < 4; k++) {
          const px = x + INSET + CORNERS[k][0] * (1 - 2 * INSET);
          const pz = z + INSET + CORNERS[k][1] * (1 - 2 * INSET);
          const wa = ((bz - cz) * (px - cx) + (cx - bx) * (pz - cz)) / denom;
          const wb = ((cz - az) * (px - cx) + (ax - cx) * (pz - cz)) / denom;
          const wc = 1 - wa - wb;
          if (wa < -1e-4 || wb < -1e-4 || wc < -1e-4) continue;
          const y = wa * ay + wb * by + wc * cy;
          const i = ((z - box.z0) * w + x - box.x0) * 4 + k;
          if (!found[i] || y > heights[i]) heights[i] = y;
          found[i] = 1;
        }
      }
    }
  }
}

/** The height of a cell's middle, as the game counts it. */
export const cellHeight = (heights, i) => (heights[i * 4] + heights[i * 4 + 1] + heights[i * 4 + 2] + heights[i * 4 + 3]) / 4;

/**
 * The walk grid the game bakes from a file.
 * @param {import("../glb.js").Glb} glb
 * @param {{min: [number, number], size: [number, number]}} grid
 * @returns {{heights: Float32Array, blocked: Uint8Array}} heights as four corners per cell, row by row
 */
export function bakeGlb(glb, { min, size }) {
  const box = { x0: min[0], z0: min[1], x1: min[0] + size[0], z1: min[1] + size[1] };
  const n = size[0] * size[1];
  const heights = new Float32Array(n * 4);
  raiseTo(heights, new Uint8Array(n * 4), box, floorsOf(glb));
  const blocked = new Uint8Array(n);
  eachNode(glb.json, (node, matrix) => {
    if (node.mesh === undefined || !(node.name ?? "").startsWith("col_")) return;
    for (const { attributes } of glb.json.meshes[node.mesh].primitives) {
      const { min: lo, max: hi } = glb.json.accessors[attributes.POSITION];
      blockBox(matrix, lo, hi, (x, z, inside) => {
        if (x < box.x0 || z < box.z0 || x >= box.x1 || z >= box.z1) return;
        const i = (z - box.z0) * size[0] + x - box.x0;
        if (inside(cellHeight(heights, i))) blocked[i] = 1;
      });
    }
  });
  return { heights, blocked };
}

/** `bake_boxes` for one box: visits the cells under it; `inside(floor)` says whether it blocks one with that floor. */
function blockBox(matrix, lo, hi, visit) {
  const inverse = invert(matrix);
  const y = transformPoint(matrix, (lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2)[1];
  const heights = [[lo[0], lo[1], lo[2]], [hi[0], hi[1], hi[2]], [hi[0], lo[1], lo[2]], [lo[0], hi[1], hi[2]]].map((p) => transformPoint(matrix, ...p)[1]);
  const [bottom, top] = [Math.min(...heights), Math.max(...heights)];
  const corners = [];
  for (const px of [lo[0], hi[0]]) for (const py of [lo[1], hi[1]]) for (const pz of [lo[2], hi[2]]) corners.push(transformPoint(matrix, px, py, pz));
  const [x0, x1] = [Math.floor(Math.min(...corners.map((c) => c[0]))), Math.ceil(Math.max(...corners.map((c) => c[0])))];
  const [z0, z1] = [Math.floor(Math.min(...corners.map((c) => c[2]))), Math.ceil(Math.max(...corners.map((c) => c[2])))];
  for (let z = z0; z < z1; z++) {
    for (let x = x0; x < x1; x++) {
      const local = transformPoint(inverse, x + 0.5, y, z + 0.5);
      if (local[0] < lo[0] || local[0] > hi[0] || local[2] < lo[2] || local[2] > hi[2]) continue;
      visit(x, z, (floor) => bottom < floor + BLOCK_BAND[1] && top > floor + BLOCK_BAND[0]);
    }
  }
}

/** The inverse of a matrix that moves, turns and scales. */
function invert(m) {
  const [a, b, c, d, e, f, g, h, i] = [m[0], m[4], m[8], m[1], m[5], m[9], m[2], m[6], m[10]];
  const det = a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g);
  const r = [e * i - f * h, f * g - d * i, d * h - e * g, 0, c * h - b * i, a * i - c * g, b * g - a * h, 0, b * f - c * e, c * d - a * f, a * e - b * d, 0].map((v) => v / det);
  const move = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -m[12], -m[13], -m[14], 1];
  return multiply([...r, 0, 0, 0, 1], move);
}
