/**
 * A level seen from right above, drawn from its `.glb`: to find a place on, not to admire.
 *
 *     const pictures = await Promise.all(glb.json.images.map(decode));          // {width, height, data} each
 *     const { width, height, data } = topView(glb, { min: [-28, -24], size: [60, 48], scale: 10, pictures });
 *
 * One cell is `scale` pixels wide, and north is up. `hidden` names objects to leave out, such as the roof of a room.
 */

import { eachNode, readAccessor, transformPoint } from "../glb.js";

/** Never seen in the game: boxes to bump into. */
const UNSEEN = /^col(_|$)/;

/**
 * @param {import("../glb.js").Glb} glb
 * @param {{min: [number, number], size: [number, number], scale: number, pictures: ({width: number, height: number, data: Uint8Array} | null)[], hidden?: string[]}} o
 * @returns {{width: number, height: number, data: Uint8ClampedArray}} RGBA; see-through where there's nothing
 */
export function topView(glb, { min, size, scale, pictures, hidden = [] }) {
  const { json } = glb;
  const width = Math.round(size[0] * scale);
  const height = Math.round(size[1] * scale);
  const data = new Uint8ClampedArray(width * height * 4);
  const heights = new Float32Array(width * height).fill(-Infinity);
  const known = new Map();
  /** A mesh's triangles, read once however often it stands somewhere. */
  const partsOf = (index) => {
    if (!known.has(index)) known.set(index, json.meshes[index].primitives.filter((p) => (p.mode ?? 4) === 4 && p.attributes.POSITION !== undefined).map(read));
    return known.get(index);
  };
  const read = (p) => {
    const material = json.materials?.[p.material] ?? {};
    const { baseColorTexture: texture, baseColorFactor: factor = [1, 1, 1, 1] } = material.pbrMetallicRoughness ?? {};
    const points = readAccessor(glb, p.attributes.POSITION);
    const colours = p.attributes.COLOR_0 === undefined ? null : readAccessor(glb, p.attributes.COLOR_0);
    return {
      points, factor, colours,
      parts: colours ? colours.length / (points.length / 3) : 0,
      full: colours instanceof Uint8Array ? 255 : colours instanceof Uint16Array ? 65535 : 1,
      uvs: p.attributes.TEXCOORD_0 === undefined ? null : readAccessor(glb, p.attributes.TEXCOORD_0),
      corners: p.indices === undefined ? Uint32Array.from({ length: points.length / 3 }, (_, i) => i) : readAccessor(glb, p.indices),
      picture: texture ? pictures[json.textures[texture.index].source] : null,
    };
  };

  eachNode(json, (node, matrix) => {
    if (node.mesh === undefined || UNSEEN.test(node.name ?? "") || hidden.includes(node.name)) return;
    for (const part of partsOf(node.mesh)) {
      const { points, corners, uvs, colours, picture, factor } = part;
      const at = new Float32Array(points.length);
      for (let i = 0; i < points.length; i += 3) {
        const [x, y, z] = transformPoint(matrix, points[i], points[i + 1], points[i + 2]);
        at.set([(x - min[0]) * scale, y, (z - min[1]) * scale], i);
      }
      for (let i = 0; i < corners.length; i += 3) {
        const [a, b, c] = [corners[i], corners[i + 1], corners[i + 2]];
        const [ax, ay, az, bx, by, bz, cx, cy, cz] = [at[a * 3], at[a * 3 + 1], at[a * 3 + 2], at[b * 3], at[b * 3 + 1], at[b * 3 + 2], at[c * 3], at[c * 3 + 1], at[c * 3 + 2]];
        const area = (bx - ax) * (cz - az) - (bz - az) * (cx - ax);
        if (Math.abs(area) < 1e-6) continue;
        const [left, right] = [Math.max(0, Math.ceil(Math.min(ax, bx, cx) - 0.5)), Math.min(width - 1, Math.floor(Math.max(ax, bx, cx) - 0.5))];
        const [top, bottom] = [Math.max(0, Math.ceil(Math.min(az, bz, cz) - 0.5)), Math.min(height - 1, Math.floor(Math.max(az, bz, cz) - 0.5))];
        if (left > right || top > bottom) continue;
        // How much it faces up: slopes are darker, so hills can be told.
        const [ux, uy, uz, vx, vy, vz] = [bx - ax, (by - ay) * scale, bz - az, cx - ax, (cy - ay) * scale, cz - az];
        const light = 0.5 + 0.5 * Math.abs(area) / Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx);
        for (let pz = top; pz <= bottom; pz++) {
          for (let px = left; px <= right; px++) {
            const [x, z] = [px + 0.5, pz + 0.5];
            const kb = ((x - ax) * (cz - az) - (z - az) * (cx - ax)) / area;
            const kc = ((bx - ax) * (z - az) - (bz - az) * (x - ax)) / area;
            const ka = 1 - kb - kc;
            if (ka < 0 || kb < 0 || kc < 0) continue;
            const y = ka * ay + kb * by + kc * cy;
            const pixel = pz * width + px;
            if (y <= heights[pixel]) continue;
            let [red, green, blue] = [255 * factor[0], 255 * factor[1], 255 * factor[2]];
            if (picture && uvs) {
              const u = ka * uvs[a * 2] + kb * uvs[b * 2] + kc * uvs[c * 2];
              const v = ka * uvs[a * 2 + 1] + kb * uvs[b * 2 + 1] + kc * uvs[c * 2 + 1];
              const texel = (Math.floor((v - Math.floor(v)) * picture.height) * picture.width + Math.floor((u - Math.floor(u)) * picture.width)) * 4;
              if (picture.data[texel + 3] < 128) continue;
              [red, green, blue] = [picture.data[texel] * factor[0], picture.data[texel + 1] * factor[1], picture.data[texel + 2] * factor[2]];
            }
            const tint = (k) => (colours ? Math.sqrt(Math.max(0, ka * colours[a * part.parts + k] + kb * colours[b * part.parts + k] + kc * colours[c * part.parts + k]) / part.full) : 1);
            heights[pixel] = y;
            data.set([red * light * tint(0), green * light * tint(1), blue * light * tint(2), 255], pixel * 4);
          }
        }
      }
    }
  });
  return { width, height, data };
}
