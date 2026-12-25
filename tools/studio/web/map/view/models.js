/** Shapes for three.js: from `.glb` files (`lib/glb.js` reads them) and from the parts the map's core gives. */

import * as THREE from "three";
import { eachNode, readAccessor, viewBytes } from "/lib/glb.js";
import { isWater, plainName } from "./materials.js";

/** @typedef {{geometry: THREE.BufferGeometry, material: THREE.ShaderMaterial, node: string, matrix: THREE.Matrix4}} ModelPart */

const white = (count) => new THREE.BufferAttribute(new Uint8Array(count * 3).fill(255), 3, true);

/** The shape of a part from `lib/map`: its positions are already in the world. */
export function geometryOf({ positions, normals, uvs, flow, colors, indices, material }) {
  const geometry = new THREE.BufferGeometry();
  const count = positions.length / 3;
  geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute("normal", new THREE.BufferAttribute(normals, 3));
  geometry.setAttribute("uv", new THREE.BufferAttribute(uvs, 2));
  const tint = colors?.length ? new THREE.BufferAttribute(colors, colors.length / count, !(colors instanceof Float32Array)) : white(count);
  geometry.setAttribute("color", tint);
  if (material && isWater(material)) {
    geometry.setAttribute("flow", flow?.length ? new THREE.BufferAttribute(flow, 2) : new THREE.BufferAttribute(new Float32Array(count * 2), 2));
    geometry.setAttribute("churn", tint);
  } else if (flow?.length) {
    // For grass the second pair says how high a point is above its root.
    const sway = new Float32Array(count);
    for (let i = 0; i < count; i++) sway[i] = flow[i * 2];
    geometry.setAttribute("sway", new THREE.BufferAttribute(sway, 1));
  }
  geometry.setIndex(new THREE.BufferAttribute(indices instanceof Uint16Array || indices instanceof Uint32Array ? indices : new Uint32Array(indices), 1));
  return geometry;
}

/**
 * Everything to be seen in a `.glb`.
 * @param {import("/lib/glb.js").Glb} glb @param {import("./materials.js").Materials} materials
 * @param {string} key tells its pictures apart from other files' of the same name; "" shares them
 * @returns {ModelPart[]}
 */
export function partsOf(glb, materials, key = "") {
  const { json } = glb;
  const shapes = new Map();
  const picture = (index) => {
    const { source, sampler } = json.textures[index];
    const image = json.images[source];
    const name = image.name ?? `${source}`;
    const clamp = json.samplers?.[sampler]?.wrapS === 33071;
    return materials.texture(`${key}#${name}`, async () => new Blob([viewBytes(glb, image.bufferView)], { type: image.mimeType ?? "image/png" }), { clamp });
  };
  const shapeOf = (mesh, index) => {
    const id = `${mesh}/${index}`;
    if (shapes.has(id)) return shapes.get(id);
    const { attributes, indices, material } = json.meshes[mesh].primitives[index];
    const read = (name) => (attributes[name] === undefined ? undefined : readAccessor(glb, attributes[name]));
    const about = json.materials?.[material] ?? { name: "plain" };
    const name = plainName(about.name ?? "plain");
    const positions = read("POSITION");
    const count = positions.length / 3;
    const geometry = geometryOf({
      positions, normals: read("NORMAL") ?? new Float32Array(count * 3).map((_, i) => (i % 3 === 1 ? 1 : 0)), uvs: read("TEXCOORD_0") ?? new Float32Array(count * 2),
      flow: read("TEXCOORD_1"), colors: read("COLOR_0"), indices: indices === undefined ? Uint32Array.from({ length: count }, (_, i) => i) : readAccessor(glb, indices), material: name,
    });
    const texture = about.pbrMetallicRoughness?.baseColorTexture?.index;
    const made = isWater(name)
      ? { geometry, material: materials.waterMaterial, water: true }
      : { geometry, material: materials.world(name, texture === undefined ? { value: materials.white } : picture(texture), key && `${key}/${texture}`) };
    shapes.set(id, made);
    return made;
  };
  const out = [];
  eachNode(json, (node, matrix) => {
    const name = node.name ?? "";
    // `col_*` boxes only block; the game hides them.
    if (node.mesh === undefined || name.startsWith("col_")) return;
    json.meshes[node.mesh].primitives.forEach((_, i) => out.push({ ...shapeOf(node.mesh, i), node: name, matrix: new THREE.Matrix4().fromArray(matrix) }));
  });
  return out;
}

/** The kit's pieces as models, loaded when they're first asked for. */
export class PieceModels {
  constructor(kit, materials) {
    this.kit = kit;
    this.materials = materials;
    this.models = new Map();
  }

  /** @returns {{parts: ModelPart[], size: number[], min: number[]} | null} `null` while it isn't loaded */
  get(id) {
    const known = this.models.get(id);
    if (known) return known;
    const glb = this.kit.glb(id);
    const info = this.kit.piece(id);
    if (!glb || !info) return null;
    const model = { parts: partsOf(glb, this.materials), size: info.size, min: info.min };
    this.models.set(id, model);
    return model;
  }

  /** Pieces that have another model now. */
  forget(ids) {
    for (const id of ids) {
      this.models.get(id)?.parts.forEach((part) => part.geometry.dispose());
      this.models.delete(id);
    }
  }

  async load(id) {
    await this.kit.need([id]);
    return this.get(id);
  }
}
