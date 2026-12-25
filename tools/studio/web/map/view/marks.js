/**
 * What the tools draw over the map: lines, filled cells and rings that follow the ground. Marks have names; drawing a name again
 * replaces it, `null` takes it away.
 */

import * as THREE from "three";

const CORNERS = new Float32Array([0, -1, 0, 1, -1, 0, 1, 1, 0, 0, -1, 0, 1, 1, 0, 0, 1, 0]);

export class Marks {
  /** @param {import("./stage.js").Stage} stage @param {(x: number, z: number) => number} height the ground's height */
  constructor(stage, height) {
    this.stage = stage;
    this.height = height;
    this.shown = new Map();
    this.materials = new Map();
  }

  dispose() {
    for (const name of [...this.shown.keys()]) this.draw(name, null);
  }

  /**
   * @param {string} name
   * @param {null | {lines?: [number[], number[], number[]][], fills?: [number[][], number[]][], width?: number, behind?: number}} what
   *   lines as [from, to, rgba]; fills as [three or four corners, rgba]; points are [x, y, z]
   */
  draw(name, what) {
    for (const mesh of this.shown.get(name) ?? []) {
      mesh.removeFromParent();
      mesh.geometry.dispose();
    }
    this.shown.delete(name);
    this.stage.wake();
    if (!what) return;
    const meshes = [];
    const { lines = [], fills = [], width = 2, behind = 0.22 } = what;
    if (fills.length) {
      const corners = fills.reduce((n, [points]) => n + (points.length - 2) * 3, 0);
      const [position, tint] = [new Float32Array(corners * 3), new Float32Array(corners * 4)];
      let at = 0;
      for (const [points, colour] of fills) {
        for (let i = 1; i + 1 < points.length; i++) {
          for (const p of [points[0], points[i], points[i + 1]]) {
            position.set(p, at * 3);
            tint.set(colour, at++ * 4);
          }
        }
      }
      meshes.push(this.mesh(this.fillGeometry(position, tint), this.material("fill", behind), 0));
    }
    if (lines.length) {
      const [from, to, tint] = [new Float32Array(lines.length * 3), new Float32Array(lines.length * 3), new Float32Array(lines.length * 4)];
      lines.forEach(([a, b, colour], i) => {
        from.set(a, i * 3);
        to.set(b, i * 3);
        tint.set(colour, i * 4);
      });
      const geometry = new THREE.InstancedBufferGeometry();
      geometry.setAttribute("position", new THREE.BufferAttribute(CORNERS, 3));
      geometry.setAttribute("from", new THREE.InstancedBufferAttribute(from, 3));
      geometry.setAttribute("to", new THREE.InstancedBufferAttribute(to, 3));
      geometry.setAttribute("tint", new THREE.InstancedBufferAttribute(tint, 4));
      geometry.instanceCount = lines.length;
      meshes.push(this.mesh(geometry, this.material("line", behind, width), 1));
    }
    this.shown.set(name, meshes);
  }

  fillGeometry(position, tint) {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(position, 3));
    geometry.setAttribute("tint", new THREE.BufferAttribute(tint, 4));
    return geometry;
  }

  mesh(geometry, material, order) {
    const mesh = new THREE.Mesh(geometry, material);
    mesh.frustumCulled = false;
    mesh.renderOrder = order;
    this.stage.marks.add(mesh);
    return mesh;
  }

  material(kind, behind, width = 0) {
    const real = width * this.stage.size.ratio;
    const key = `${kind} ${behind} ${real}`;
    if (!this.materials.has(key)) this.materials.set(key, kind === "fill" ? this.stage.materials.fills(behind) : this.stage.materials.lines(real, behind));
    return this.materials.get(key);
  }

  // ---------------------------------------------------------------- shapes that follow the ground

  /** A line over the ground from point to point, as lines for {@link draw}. */
  over(points, colour, { lift = 0.04, step = 0.5, closed = false } = {}) {
    const out = [];
    const list = closed ? [...points, points[0]] : points;
    let last = null;
    for (let i = 0; i + 1 < list.length; i++) {
      const [[ax, az], [bx, bz]] = [list[i], list[i + 1]];
      const n = Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az) / step));
      for (let k = 0; k <= n; k++) {
        const [x, z] = [ax + ((bx - ax) * k) / n, az + ((bz - az) * k) / n];
        const p = [x, this.height(x, z) + lift, z];
        if (last && (k > 0 || i === 0)) out.push([last, p, colour]);
        last = p;
      }
    }
    return out;
  }

  ring(x, z, radius, colour, options = {}) {
    const n = Math.max(24, Math.min(260, Math.ceil(radius * 14)));
    return this.over(Array.from({ length: n }, (_, i) => [x + Math.cos((i / n) * Math.PI * 2) * radius, z + Math.sin((i / n) * Math.PI * 2) * radius]), colour, { closed: true, step: 9, ...options });
  }

  square(x0, z0, x1, z1, colour, options = {}) {
    return this.over([[x0, z0], [x1, z0], [x1, z1], [x0, z1]], colour, { closed: true, ...options });
  }
}
