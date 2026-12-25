/** Building meshes as plain arrays, part by part, one part per material. */

/**
 * @typedef {object} Part a piece of a mesh with one material
 * @property {string} material its name
 * @property {Float32Array} positions x, y, z per point
 * @property {Float32Array} normals
 * @property {Float32Array} uvs
 * @property {Float32Array} [flow] the second UV map, where the material has a use for one
 * @property {Float32Array} [colors] red, green, blue per point: a tint the texture is multiplied by
 * @property {Uint32Array} indices
 */

/** The tint of a shade: 1 = as painted, 0 = deep violet shadow (`shapes.py::tone`). */
export const tone = (s) => [0.42 * (1 - s) + s, 0.38 * (1 - s) + s, 0.5 * (1 - s) + s];

/** Collects points and triangles for parts, by material. */
export class MeshWriter {
  constructor({ colors = true, flow = false } = {}) {
    this.colored = colors;
    this.flowing = flow;
    this.byMaterial = new Map();
  }

  part(material) {
    let part = this.byMaterial.get(material);
    if (!part) {
      part = { material, positions: [], normals: [], uvs: [], flow: [], colors: [], indices: [] };
      this.byMaterial.set(material, part);
    }
    return part;
  }

  /** Adds a point to a part and returns its number. */
  static point(part, x, y, z, nx, ny, nz, u, v) {
    part.positions.push(x, y, z);
    const long = Math.hypot(nx, ny, nz) || 1;
    part.normals.push(nx / long, ny / long, nz / long);
    part.uvs.push(u, v);
    return part.positions.length / 3 - 1;
  }

  static shade(part, s) {
    part.colors.push(0.42 * (1 - s) + s, 0.38 * (1 - s) + s, 0.5 * (1 - s) + s);
  }

  /** @returns {Part[]} sorted by material, so the same mesh is always written the same way */
  parts() {
    return [...this.byMaterial.values()]
      .filter((p) => p.indices.length)
      .sort((a, b) => (a.material < b.material ? -1 : 1))
      .map((p) => ({
        material: p.material,
        positions: new Float32Array(p.positions),
        normals: new Float32Array(p.normals),
        uvs: new Float32Array(p.uvs),
        ...(this.flowing ? { flow: new Float32Array(p.flow) } : {}),
        ...(this.colored ? { colors: new Float32Array(p.colors) } : {}),
        indices: new Uint32Array(p.indices),
      }));
  }
}
