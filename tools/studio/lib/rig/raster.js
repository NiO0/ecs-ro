// Draws simple volumes into a small buffer of depth, surface direction and material per pixel.
// No colours here: shade.js turns the buffer into tones. The view is flat (no perspective), so a
// tapered capsule and an ellipsoid can be solved exactly for each pixel, without ray marching.
//
// View space, in pixels: +x right, +y DOWN, +z towards the viewer. Pixel centres sit at .5.

/** Pixel flags. */
export const JOIN = 1; // where a limb melts into the body: no crease line here
export const INSIDE = 2; // the inner side of a shell or cloth: drawn a tone darker
export const THIN = 4; // strings, blades: never cleaned away, no outline of their own
export const FLAT = 8; // no contact shadows (faces)
export const KEEP = 16; // narrow on purpose (blades, lock tips): the clean-up leaves it alone
export const PATTERN = 32; // tones set pixel by pixel (chain mail): not smoothed

export class GBuffer {
  constructor(w, h) {
    this.w = w;
    this.h = h;
    const n = w * h;
    this.z = new Float32Array(n);
    this.nx = new Float32Array(n);
    this.ny = new Float32Array(n);
    this.nz = new Float32Array(n);
    /** Material number + 1; 0 = nothing here. */
    this.mat = new Uint8Array(n);
    /** Which piece the pixel belongs to: creases are drawn between groups. */
    this.group = new Uint8Array(n);
    this.flags = new Uint8Array(n);
    /** Tones to add (folds, seams, patterns). */
    this.bias = new Int8Array(n);
    this.reset();
  }

  reset() {
    this.mat.fill(0);
    this.group.fill(0);
    this.flags.fill(0);
    this.bias.fill(0);
    this.x0 = this.w;
    this.y0 = this.h;
    this.x1 = -1;
    this.y1 = -1;
  }

  /** The columns and rows something may cover, clamped to the buffer; also grows the used area. */
  bounds(x0, y0, x1, y1) {
    const b = [Math.max(0, Math.floor(x0)), Math.max(0, Math.floor(y0)), Math.min(this.w - 1, Math.ceil(x1)), Math.min(this.h - 1, Math.ceil(y1))];
    if (b[0] <= b[2] && b[1] <= b[3]) {
      if (b[0] < this.x0) this.x0 = b[0];
      if (b[1] < this.y0) this.y0 = b[1];
      if (b[2] > this.x1) this.x1 = b[2];
      if (b[3] > this.y1) this.y1 = b[3];
    }
    return b;
  }

  /**
   * One surface point. Nearest wins; surfaces of the same group nearer to each other than `k` melt
   * together, which hides the joints between volumes. `joinK` does the same with one other group:
   * a shoulder with the torso, a thigh with the hips.
   */
  put(i, z, nx, ny, nz, mat, group, k, flags, bias, joinGroup = -1, joinK = 0) {
    if (this.mat[i] === 0) {
      this.z[i] = z;
      this.nx[i] = nx;
      this.ny[i] = ny;
      this.nz[i] = nz;
      this.mat[i] = mat + 1;
      this.group[i] = group;
      this.flags[i] = flags;
      this.bias[i] = bias;
      return;
    }
    const d = z - this.z[i];
    const other = this.group[i] !== group;
    if (other) k = this.group[i] === joinGroup ? joinK : 0;
    if (d > k) {
      this.z[i] = z;
      this.nx[i] = nx;
      this.ny[i] = ny;
      this.nz[i] = nz;
      this.mat[i] = mat + 1;
      this.group[i] = group;
      this.flags[i] = flags;
      this.bias[i] = bias;
    } else if (d > -k) {
      const h = 0.5 + (0.5 * d) / k;
      this.z[i] += (z - this.z[i]) * h + k * h * (1 - h) * 0.5;
      this.nx[i] += (nx - this.nx[i]) * h;
      this.ny[i] += (ny - this.ny[i]) * h;
      this.nz[i] += (nz - this.nz[i]) * h;
      if (h > 0.5) {
        this.mat[i] = mat + 1;
        this.group[i] = group;
        this.bias[i] = bias;
      }
      if (other) this.flags[i] |= JOIN;
    }
  }
}

/**
 * A tapered capsule from `a` (radius `ra`) to `b` (radius `rb`), in view space.
 * Options: `k` blend width inside the group; `join` a group it grows out of and `joinAt(t)` how
 * strongly along its length (e.g. only near the shoulder);
 * `paint(t, nx, ny, nz)` → material number, or -1 for a hole; `cuts`: planes [px, py, pz, nx, ny, nz],
 * nothing is drawn on the side the normal points to (flat sleeve ends);
 * `bias(t, nx, ny, nz)`; `flags`.
 */
export function roundCone(gb, a, b, ra, rb, mat, group, options = {}) {
  const { k = 0, join = -1, joinAt = null, paint = null, cuts = null, flags = 0, bias = null } = options;
  const [ax, ay, az] = a;
  const dx = b[0] - ax;
  const dy = b[1] - ay;
  const dz = b[2] - az;
  const dr = rb - ra;
  const [x0, y0, x1, y1] = gb.bounds(
    Math.min(ax - ra, b[0] - rb), Math.min(ay - ra, b[1] - rb),
    Math.max(ax + ra, b[0] + rb), Math.max(ay + ra, b[1] + rb),
  );
  // The capsule is a row of balls sliding from a to b. For a pixel, ball t's front is at
  // az + t·dz + sqrt(qa·t² + qb·t + qc); its highest point over t has a closed form.
  const qa = dr * dr - dx * dx - dy * dy;
  const m = qa - dz * dz;
  const ballOnly = qa > -1e-6; // looking down its length: the nearer end ball covers it all
  for (let y = y0; y <= y1; y++) {
    const py = y + 0.5 - ay;
    for (let x = x0; x <= x1; x++) {
      const px = x + 0.5 - ax;
      const qb = 2 * (ra * dr + px * dx + py * dy);
      const qc = ra * ra - px * px - py * py;
      let t;
      let q;
      if (ballOnly) {
        const q1 = qa + qb + qc;
        const z0 = qc > 0 ? az + Math.sqrt(qc) : -Infinity;
        const z1 = q1 > 0 ? az + dz + Math.sqrt(q1) : -Infinity;
        if (z0 === -Infinity && z1 === -Infinity) continue;
        t = z1 > z0 ? 1 : 0;
        q = t ? q1 : qc;
      } else {
        const disc = 4 * qa * qc - qb * qb;
        if (disc >= 0) continue; // no ball reaches this pixel
        t = (-qb - dz * Math.sqrt(disc / m)) / (2 * qa);
        if (t < 0) t = 0;
        else if (t > 1) t = 1;
        q = (qa * t + qb) * t + qc;
        if (q <= 0) continue;
      }
      const r = ra + t * dr;
      const h = Math.sqrt(q);
      if (cuts !== null) {
        let off = false;
        for (const c of cuts) off ||= (x + 0.5 - c[0]) * c[3] + (y + 0.5 - c[1]) * c[4] + (az + t * dz + h - c[2]) * c[5] > 0;
        if (off) continue;
      }
      const nx = (px - t * dx) / r;
      const ny = (py - t * dy) / r;
      const nz = h / r;
      const material = paint ? paint(t, nx, ny, nz) : mat;
      if (material < 0) continue;
      gb.put(y * gb.w + x, az + t * dz + h, nx, ny, nz, material, group, k, flags, bias ? bias(t, nx, ny, nz) : 0, join, joinAt ? joinAt(t) : 0);
    }
  }
}

/**
 * An ellipsoid with centre `c`, axes `f` (three view-space unit vectors) and radii `r`.
 * `clip(x, y, z)` (in its own axes, -1..1) can cut parts away; with `shell`, the inner far side
 * shows through the hole. `paint(x, y, z)` → material number or -1.
 */
export function ellipsoid(gb, c, f, r, mat, group, options = {}) {
  const { k = 0, join = -1, joinK = 0, clip = null, shell = false, paint = null, flags = 0, bias = null } = options;
  // Rows of A turn a view-space offset into the unit ball.
  const A = [];
  for (let i = 0; i < 3; i++) A.push(f[i][0] / r[i], f[i][1] / r[i], f[i][2] / r[i]);
  const a = A[2] * A[2] + A[5] * A[5] + A[8] * A[8];
  // Half sizes on screen.
  const ex = Math.hypot(f[0][0] * r[0], f[1][0] * r[1], f[2][0] * r[2]);
  const ey = Math.hypot(f[0][1] * r[0], f[1][1] * r[1], f[2][1] * r[2]);
  const [x0, y0, x1, y1] = gb.bounds(c[0] - ex, c[1] - ey, c[0] + ex, c[1] + ey);
  for (let y = y0; y <= y1; y++) {
    const py = y + 0.5 - c[1];
    for (let x = x0; x <= x1; x++) {
      const px = x + 0.5 - c[0];
      const u = A[0] * px + A[1] * py;
      const v = A[3] * px + A[4] * py;
      const w = A[6] * px + A[7] * py;
      const b = u * A[2] + v * A[5] + w * A[8];
      const q = b * b - a * (u * u + v * v + w * w - 1);
      if (q <= 0) continue;
      const root = Math.sqrt(q);
      for (let side = 0; side < (shell ? 2 : 1); side++) {
        const dz = (-b + (side ? -root : root)) / a;
        const lx = u + A[2] * dz;
        const ly = v + A[5] * dz;
        const lz = w + A[8] * dz;
        if (clip && clip(lx, ly, lz)) continue;
        const material = paint ? paint(lx, ly, lz) : mat;
        if (material < 0) continue;
        let nx = A[0] * lx + A[3] * ly + A[6] * lz;
        let ny = A[1] * lx + A[4] * ly + A[7] * lz;
        let nz = A[2] * lx + A[5] * ly + A[8] * lz;
        const l = (side ? -1 : 1) / Math.hypot(nx, ny, nz);
        nx *= l;
        ny *= l;
        nz *= l;
        gb.put(y * gb.w + x, c[2] + dz, nx, ny, nz, material, group, k, side ? flags | INSIDE : flags, bias ? bias(lx, ly, lz) : 0, join, joinK);
        break;
      }
    }
  }
}

/**
 * A grid of points (rows × cols, view space, flat array of xyz) as a surface: torsos, skirts, capes.
 * `wrap` joins the last column to the first. The outer side is where rows go down and columns go
 * round to the character's left seen from the front (see the callers); the other side counts as INSIDE.
 * `paint(u, v)` → material or -1, `bias(u, v)`, `join` / `joinAt(u, v)` as for a capsule.
 */
export function gridMesh(gb, pts, rows, cols, mat, group, options = {}) {
  const { wrap = false, k = 0, join = -1, joinAt = null, paint = null, bias = null, flags = 0, flip = false, cull = false } = options;
  const n = rows * cols;
  const nor = new Float32Array(n * 3);
  const P = (r, c, o) => pts[(r * cols + c) * 3 + o];
  for (let r = 0; r < rows; r++) {
    const ra = r > 0 ? r - 1 : r;
    const rb = r < rows - 1 ? r + 1 : r;
    for (let c = 0; c < cols; c++) {
      const ca = c > 0 ? c - 1 : wrap ? cols - 1 : c;
      const cb = c < cols - 1 ? c + 1 : wrap ? 0 : c;
      const ux = P(r, cb, 0) - P(r, ca, 0);
      const uy = P(r, cb, 1) - P(r, ca, 1);
      const uz = P(r, cb, 2) - P(r, ca, 2);
      const vx = P(rb, c, 0) - P(ra, c, 0);
      const vy = P(rb, c, 1) - P(ra, c, 1);
      const vz = P(rb, c, 2) - P(ra, c, 2);
      let x = uy * vz - uz * vy;
      let y = uz * vx - ux * vz;
      let z = ux * vy - uy * vx;
      const l = (flip ? -1 : 1) / (Math.hypot(x, y, z) || 1);
      const i = (r * cols + c) * 3;
      nor[i] = x * l;
      nor[i + 1] = y * l;
      nor[i + 2] = z * l;
    }
  }
  const quads = wrap ? cols : cols - 1;
  const uStep = 1 / quads;
  const vStep = rows > 1 ? 1 / (rows - 1) : 1;
  for (let r = 0; r < rows - 1; r++) {
    for (let c = 0; c < quads; c++) {
      const c2 = c + 1 === cols ? 0 : c + 1;
      const i00 = r * cols + c;
      const i01 = r * cols + c2;
      const i10 = i00 + cols;
      const i11 = i01 + cols;
      triangle(i00, i10, i01, c, r, c, r + 1, c + 1, r);
      triangle(i01, i10, i11, c + 1, r, c, r + 1, c + 1, r + 1);
    }
  }

  function triangle(ia, ib, ic, ua, va, ub, vb, uc, vc) {
    ia *= 3;
    ib *= 3;
    ic *= 3;
    const ax = pts[ia];
    const ay = pts[ia + 1];
    const bx = pts[ib];
    const by = pts[ib + 1];
    const cx = pts[ic];
    const cy = pts[ic + 1];
    const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    if (Math.abs(area) < 1e-6) return;
    // Written out rather than calling gb.bounds: this runs for every little triangle.
    const x0 = Math.max(0, Math.ceil(Math.min(ax, bx, cx) - 0.5001));
    const x1 = Math.min(gb.w - 1, Math.floor(Math.max(ax, bx, cx) - 0.4999));
    const y0 = Math.max(0, Math.ceil(Math.min(ay, by, cy) - 0.5001));
    const y1 = Math.min(gb.h - 1, Math.floor(Math.max(ay, by, cy) - 0.4999));
    if (x0 > x1 || y0 > y1) return;
    if (x0 < gb.x0) gb.x0 = x0;
    if (y0 < gb.y0) gb.y0 = y0;
    if (x1 > gb.x1) gb.x1 = x1;
    if (y1 > gb.y1) gb.y1 = y1;
    const inv = 1 / area;
    const e = -1e-4; // a hair of overlap, so no pinholes on shared edges
    for (let y = y0; y <= y1; y++) {
      const py = y + 0.5;
      for (let x = x0; x <= x1; x++) {
        const px = x + 0.5;
        const wb = ((px - ax) * (cy - ay) - (py - ay) * (cx - ax)) * inv;
        const wc = ((bx - ax) * (py - ay) - (by - ay) * (px - ax)) * inv;
        const wa = 1 - wb - wc;
        if (wa < e || wb < e || wc < e) continue;
        let nx = wa * nor[ia] + wb * nor[ib] + wc * nor[ic];
        let ny = wa * nor[ia + 1] + wb * nor[ib + 1] + wc * nor[ic + 1];
        let nz = wa * nor[ia + 2] + wb * nor[ib + 2] + wc * nor[ic + 2];
        const inside = nz < 0;
        if (inside && cull) continue;
        const l = (inside ? -1 : 1) / (Math.hypot(nx, ny, nz) || 1);
        nx *= l;
        ny *= l;
        nz *= l;
        const u = (wa * ua + wb * ub + wc * uc) * uStep;
        const v = (wa * va + wb * vb + wc * vc) * vStep;
        const material = paint ? paint(u, v, inside) : mat;
        if (material < 0) continue;
        const z = wa * pts[ia + 2] + wb * pts[ib + 2] + wc * pts[ic + 2];
        gb.put(y * gb.w + x, z, nx, ny, nz, material, group, k, inside ? flags | INSIDE : flags, bias ? bias(u, v) : 0, join, joinAt ? joinAt(u, v) : 0);
      }
    }
  }
}

/** A one-pixel line (bow strings, cords). */
export function line(gb, a, b, mat, group, flags = THIN) {
  const steps = Math.max(1, Math.ceil(Math.max(Math.abs(b[0] - a[0]), Math.abs(b[1] - a[1]))));
  gb.bounds(Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1]));
  for (let s = 0; s <= steps; s++) {
    const t = s / steps;
    const x = Math.floor(a[0] + (b[0] - a[0]) * t);
    const y = Math.floor(a[1] + (b[1] - a[1]) * t);
    if (x < 0 || y < 0 || x >= gb.w || y >= gb.h) continue;
    gb.put(y * gb.w + x, a[2] + (b[2] - a[2]) * t, 0, -0.3, 0.95, mat, group, 0, flags, 0);
  }
}

/**
 * A flat strip that always turns its wide side to the viewer: sword blades. `wa`, `wb` are half
 * widths; `point` px at the end narrow to a tip. The half nearer the light is lighter, like a
 * blade with a ridge.
 */
export function blade(gb, a, b, wa, wb, mat, group, { point = 5, ridge = true, paint = null } = {}) {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const l = Math.hypot(dx, dy);
  // Pointing at the viewer: only its thickness is seen.
  const span = Math.max(l, 0.001);
  const ux = dx / span;
  const uy = dy / span;
  // The side normal that faces the light (upper left).
  let sx = -uy;
  let sy = ux;
  if (sx * -0.6 + sy * -0.8 < 0) {
    sx = -sx;
    sy = -sy;
  }
  const w = Math.max(wa, wb) + 1;
  const [x0, y0, x1, y1] = gb.bounds(Math.min(a[0], b[0]) - w, Math.min(a[1], b[1]) - w, Math.max(a[0], b[0]) + w, Math.max(a[1], b[1]) + w);
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const px = x + 0.5 - a[0];
      const py = y + 0.5 - a[1];
      const along = px * ux + py * uy;
      if (along < -0.5 || along > l + 0.3) continue;
      const side = px * sx + py * sy;
      const t = along / span;
      const tip = Math.min(1, (l + 0.3 - along) / Math.min(point, l + 0.3));
      const half = Math.max(0.55, (wa + (wb - wa) * t) * tip);
      if (Math.abs(side) > half) continue;
      const lit = side > 0 ? 0.75 : -0.55;
      const material = paint ? paint(along, side) : mat;
      const nx = ridge ? sx * lit : 0;
      const ny = ridge ? sy * lit : -0.4;
      gb.put(y * gb.w + x, a[2] + (b[2] - a[2]) * t + 0.4, nx, ny, 0.65, material, group, 0, KEEP, 0);
    }
  }
}
