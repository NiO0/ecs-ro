/**
 * Reads, merges and writes `.glb` files (glTF 2.0 binary). Plain bytes in, plain bytes out: runs in the
 * browser, in a worker and in Node.
 *
 *     const glb = readGlb(bytes);                       // {json, bin}
 *     readAccessor(glb, 3);                             // a typed array of that accessor's numbers
 *
 *     const out = new GlbBuilder({ name: "harbour" });
 *     out.place(crate, { translation: [2.5, 0, 4.5], rename: () => "crate_3" });   // many copies, one mesh
 *     out.merge(meadow);                                // a whole file with everything in it
 *     const index = out.texture(pngBytes, { name: "cliff_rock" });
 *     const rock = out.material({ name: "cliff_rock", pbrMetallicRoughness: { baseColorTexture: { index }, metallicFactor: 0 } });
 *     out.node({ name: "cliff_0", mesh: out.mesh("cliff_0", [{ material: rock, attributes, indices }]) });
 *     const bytes = out.write();
 *
 * Copies share everything that can be shared: a mesh is stored once however often it's placed, pictures with
 * the same bytes are stored once, and so are materials that say the same. Only what is used is written. The
 * same calls always give the same bytes.
 */

const MAGIC = 0x46546c67;
const JSON_CHUNK = 0x4e4f534a;
const BIN_CHUNK = 0x004e4942;

const COMPONENTS = {
  5120: Int8Array, 5121: Uint8Array, 5122: Int16Array, 5123: Uint16Array, 5125: Uint32Array, 5126: Float32Array,
};
const WIDTHS = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT2: 4, MAT3: 9, MAT4: 16 };
/** How many numbers each vertex has in the attributes the game knows. */
const ATTRIBUTE_TYPES = { POSITION: "VEC3", NORMAL: "VEC3", TANGENT: "VEC4", TEXCOORD_0: "VEC2", TEXCOORD_1: "VEC2", COLOR_0: "VEC3" };

/** @typedef {{json: any, bin: Uint8Array}} Glb */

/**
 * @param {Uint8Array | ArrayBuffer} input
 * @returns {Glb}
 */
export function readGlb(input) {
  const bytes = input instanceof ArrayBuffer ? new Uint8Array(input) : input;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 20 || view.getUint32(0, true) !== MAGIC) throw new Error("not a .glb file");
  if (view.getUint32(4, true) !== 2) throw new Error(`a .glb of version ${view.getUint32(4, true)} can't be read, only version 2`);
  const end = Math.min(view.getUint32(8, true), bytes.length);
  let json = null;
  let bin = new Uint8Array(0);
  for (let at = 12; at + 8 <= end; ) {
    const length = view.getUint32(at, true);
    const kind = view.getUint32(at + 4, true);
    if (at + 8 + length > bytes.length) throw new Error("this .glb is cut short");
    const body = bytes.subarray(at + 8, at + 8 + length);
    if (kind === JSON_CHUNK && !json) json = JSON.parse(new TextDecoder().decode(body));
    else if (kind === BIN_CHUNK && !bin.length) bin = body;
    at += 8 + length;
  }
  if (!json) throw new Error("this .glb has no JSON in it");
  return { json, bin };
}

/** The bytes of a buffer view. */
export function viewBytes(glb, index) {
  const { byteOffset = 0, byteLength } = glb.json.bufferViews[index];
  return glb.bin.subarray(byteOffset, byteOffset + byteLength);
}

/**
 * An accessor's numbers, packed tightly whatever the file's layout. Always a copy.
 * @returns {Float32Array | Uint8Array | Uint16Array | Uint32Array | Int8Array | Int16Array}
 */
export function readAccessor(glb, index) {
  const accessor = glb.json.accessors[index];
  const Kind = COMPONENTS[accessor.componentType];
  const width = WIDTHS[accessor.type];
  const out = new Kind(accessor.count * width);
  if (accessor.bufferView !== undefined) copyNumbers(glb, accessor.bufferView, accessor.byteOffset ?? 0, Kind, width, accessor.count, out);
  if (accessor.sparse) {
    const { count, indices, values } = accessor.sparse;
    const IndexKind = COMPONENTS[indices.componentType];
    const at = copyNumbers(glb, indices.bufferView, indices.byteOffset ?? 0, IndexKind, 1, count, new IndexKind(count));
    const now = copyNumbers(glb, values.bufferView, values.byteOffset ?? 0, Kind, width, count, new Kind(count * width));
    for (let i = 0; i < count; i++) out.set(now.subarray(i * width, (i + 1) * width), at[i] * width);
  }
  return out;
}

function copyNumbers(glb, viewIndex, offset, Kind, width, count, out) {
  const view = glb.json.bufferViews[viewIndex];
  const start = glb.bin.byteOffset + (view.byteOffset ?? 0) + offset;
  const size = Kind.BYTES_PER_ELEMENT;
  const stride = view.byteStride ?? size * width;
  if (stride === size * width && start % size === 0) {
    out.set(new Kind(glb.bin.buffer, start, count * width));
    return out;
  }
  const bytes = new Uint8Array(out.buffer, out.byteOffset, out.byteLength);
  const from = new Uint8Array(glb.bin.buffer, start, Math.min(stride * count, glb.bin.byteOffset + glb.bin.length - start));
  for (let i = 0; i < count; i++) bytes.set(from.subarray(i * stride, i * stride + size * width), i * size * width);
  return out;
}

/** The nodes of the scene that is shown (all roots if the file names none). */
export function sceneRoots(json) {
  const scene = json.scenes?.[json.scene ?? 0];
  if (scene) return scene.nodes ?? [];
  const children = new Set((json.nodes ?? []).flatMap((n) => n.children ?? []));
  return (json.nodes ?? []).map((_, i) => i).filter((i) => !children.has(i));
}

// ---------------------------------------------------------------- turning and moving

/** A column-major 4x4 matrix from a node's (or a placement's) translation, rotation and scale. */
export function matrixOf({ matrix, translation: t = [0, 0, 0], rotation: q = [0, 0, 0, 1], scale: s = [1, 1, 1] }) {
  if (matrix) return [...matrix];
  const [x, y, z, w] = q;
  return [
    (1 - 2 * (y * y + z * z)) * s[0], 2 * (x * y + z * w) * s[0], 2 * (x * z - y * w) * s[0], 0,
    2 * (x * y - z * w) * s[1], (1 - 2 * (x * x + z * z)) * s[1], 2 * (y * z + x * w) * s[1], 0,
    2 * (x * z + y * w) * s[2], 2 * (y * z - x * w) * s[2], (1 - 2 * (x * x + y * y)) * s[2], 0,
    t[0], t[1], t[2], 1,
  ];
}

/** a · b, both column-major. */
export function multiply(a, b) {
  const out = new Array(16).fill(0);
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) out[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k];
  }
  return out;
}

/** A point moved by a matrix. */
export function transformPoint(m, x, y, z) {
  return [m[0] * x + m[4] * y + m[8] * z + m[12], m[1] * x + m[5] * y + m[9] * z + m[13], m[2] * x + m[6] * y + m[10] * z + m[14]];
}

/** A turn about the up axis as a quaternion. 90 turns something that faces south (+Z) to face east (+X). */
export function yawRotation(degrees) {
  const half = (degrees * Math.PI) / 360;
  return [0, fine(Math.sin(half)), 0, fine(Math.cos(half))];
}

/** Every node that is shown, with its world matrix, parents first. `visit(node, matrix, index)` */
export function eachNode(json, visit) {
  const walk = (index, parent) => {
    const node = json.nodes[index];
    const world = isPlain(node) ? parent : multiply(parent, matrixOf(node));
    visit(node, world, index);
    for (const child of node.children ?? []) walk(child, world);
  };
  for (const root of sceneRoots(json)) walk(root, IDENTITY);
}

const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const isPlain = (node) => !node.matrix && !node.translation && !node.rotation && !node.scale;
/** Numbers without float noise, so files stay the same and short. */
const clean = (v) => Math.round(v * 1e6) / 1e6 + 0;
const fine = (v) => Math.round(v * 1e9) / 1e9 + 0;

// ---------------------------------------------------------------- building

/**
 * @typedef {object} Placement
 * @property {[number, number, number]} [translation]
 * @property {[number, number, number, number]} [rotation]
 * @property {[number, number, number]} [scale]
 * @property {(name: string) => string} [rename] what each object is called; the same name by default
 * @property {(name: string) => boolean} [only] which root objects to take
 */

/**
 * @typedef {object} Primitive
 * @property {number} material from {@link GlbBuilder#material}
 * @property {Record<string, Float32Array>} attributes `POSITION`, `NORMAL`, `TEXCOORD_0`, `TEXCOORD_1`, `COLOR_0` (RGB)
 * @property {Uint16Array | Uint32Array | number[]} indices
 */

export class GlbBuilder {
  /** @param {{name?: string, generator?: string}} [options] */
  constructor({ name = "level", generator = "ECS RO Studio" } = {}) {
    this.json = { asset: { version: "2.0", generator }, scene: 0, scenes: [{ name, nodes: [] }] };
    this.parts = [];
    this.length = 0;
    /** What was taken from each file: file → what its indices became. */
    this.taken = new Map();
    this.byText = { samplers: new Map(), textures: new Map(), materials: new Map(), images: new Map() };
    this.materialNames = new Set();
    this.required = new Set();
  }

  // ---- things to share

  /** Puts bytes into the file, on a multiple of 4. Returns the buffer view's index. */
  view(bytes, extra = {}) {
    const byteOffset = this.length;
    this.parts.push(bytes);
    const pad = (4 - (bytes.length % 4)) % 4;
    if (pad) this.parts.push(new Uint8Array(pad));
    this.length += bytes.length + pad;
    return this.push("bufferViews", { buffer: 0, byteOffset, byteLength: bytes.length, ...extra });
  }

  push(list, value) {
    this.json[list] ??= [];
    return this.json[list].push(value) - 1;
  }

  /** Adds something to a list, or finds the one that says the same. */
  shared(list, value) {
    const text = stable(value);
    const known = this.byText[list];
    let index = known.get(text);
    if (index === undefined) {
      index = this.push(list, value);
      known.set(text, index);
    }
    return index;
  }

  /** A picture, stored once however often the same bytes come by. */
  image(bytes, { mimeType = "image/png", name } = {}) {
    const key = fingerprint(bytes);
    const same = this.byText.images.get(key) ?? [];
    const found = same.find((image) => equalBytes(image.bytes, bytes));
    if (found) return found.index;
    const index = this.push("images", { bufferView: this.view(bytes), mimeType, ...(name ? { name } : {}) });
    same.push({ bytes, index });
    this.byText.images.set(key, same);
    return index;
  }

  /**
   * A picture as a texture. The default sampler keeps pixels sharp near by and calm far off, as the levels'
   * own textures have it.
   */
  texture(bytes, { name, sampler = { magFilter: 9728, minFilter: 9984 } } = {}) {
    return this.shared("textures", { sampler: this.shared("samplers", sampler), source: this.image(bytes, { name }) });
  }

  /**
   * A material. The game finds materials by name, so two different ones never keep the same name: the
   * second is called `name.001`, which the game reads as `name` (`world_curve::plain_name`).
   * @param {any} material glTF JSON whose texture indices are this file's own
   */
  material(material) {
    const text = stable(material);
    const known = this.byText.materials.get(text);
    if (known !== undefined) return known;
    const value = { ...material };
    if (value.name) {
      const plain = value.name.replace(/\.\d{3}$/, "");
      for (let n = 1; this.materialNames.has(value.name); n++) value.name = `${plain}.${String(n).padStart(3, "0")}`;
      this.materialNames.add(value.name);
    }
    const index = this.push("materials", value);
    this.byText.materials.set(text, index);
    return index;
  }

  /** A mesh made here. Returns its index. @param {Primitive[]} primitives */
  mesh(name, primitives) {
    return this.push("meshes", {
      name,
      primitives: primitives.map(({ material, attributes, indices }) => {
        const out = {};
        const count = attributes.POSITION.length / 3;
        for (const [key, values] of Object.entries(attributes)) {
          if (!values) continue;
          const type = ATTRIBUTE_TYPES[key];
          if (values.length !== count * WIDTHS[type]) throw new Error(`${name}: ${key} has ${values.length} numbers for ${count} points`);
          const accessor = { bufferView: this.view(bytesOf(values), { target: 34962 }), componentType: 5126, count, type };
          if (key === "POSITION") Object.assign(accessor, bounds(values));
          out[key] = this.push("accessors", accessor);
        }
        const wide = count > 65535;
        const list = wide ? Uint32Array.from(indices) : Uint16Array.from(indices);
        const at = this.push("accessors", {
          bufferView: this.view(bytesOf(list), { target: 34963 }),
          componentType: wide ? 5125 : 5123,
          count: list.length,
          type: "SCALAR",
        });
        return { attributes: out, indices: at, material };
      }),
    });
  }

  /** Adds an object to the scene. @param {any} node glTF JSON @returns {number} */
  node(node) {
    const index = this.push("nodes", node);
    this.json.scenes[0].nodes.push(index);
    return index;
  }

  // ---- things from other files

  /**
   * Puts a copy of a file's objects into the scene. Their meshes are stored once per file.
   * @param {Glb} glb
   * @param {Placement} [placement]
   * @returns {number[]} the new nodes
   */
  place(glb, { translation = [0, 0, 0], rotation = [0, 0, 0, 1], scale = [1, 1, 1], rename = (n) => n, only = () => true } = {}) {
    const taken = this.from(glb);
    const place = matrixOf({ translation, rotation, scale });
    const added = [];
    for (const root of sceneRoots(glb.json)) {
      const node = glb.json.nodes[root];
      if (!only(node.name ?? "")) continue;
      const index = this.copyNode(glb, taken, root, rename);
      const copy = this.json.nodes[index];
      for (const key of ["matrix", "translation", "rotation", "scale"]) delete copy[key];
      if (isPlain(node)) {
        if (translation.some((v) => v !== 0)) copy.translation = translation.map(clean);
        if (rotation[3] !== 1) copy.rotation = rotation.map(fine);
        if (scale.some((v) => v !== 1)) copy.scale = scale.map(clean);
      } else {
        copy.matrix = multiply(place, matrixOf(node)).map(clean);
      }
      this.json.scenes[0].nodes.push(index);
      added.push(index);
    }
    return added;
  }

  /**
   * Puts everything a file shows into the scene as it is: names, transforms, children, lights, skins
   * and animations.
   * @param {Glb} glb
   * @param {{only?: (name: string) => boolean}} [options] which root objects to take
   */
  merge(glb, { only = () => true } = {}) {
    const taken = this.from(glb);
    const nodes = new Map();
    for (const root of sceneRoots(glb.json)) {
      if (!only(glb.json.nodes[root].name ?? "")) continue;
      this.json.scenes[0].nodes.push(this.copyNode(glb, taken, root, (n) => n, nodes));
    }
    for (const [from, to] of nodes) {
      const { skin } = glb.json.nodes[from];
      if (skin === undefined) continue;
      taken.skins ??= new Map();
      if (!taken.skins.has(skin)) {
        const { inverseBindMatrices, joints, skeleton, ...rest } = glb.json.skins[skin];
        const value = { ...rest, joints: joints.map((j) => nodes.get(j)) };
        if (inverseBindMatrices !== undefined) value.inverseBindMatrices = this.accessor(glb, taken, inverseBindMatrices);
        if (skeleton !== undefined) value.skeleton = nodes.get(skeleton);
        taken.skins.set(skin, this.push("skins", value));
      }
      this.json.nodes[to].skin = taken.skins.get(skin);
    }
    for (const { channels, samplers, ...rest } of glb.json.animations ?? []) {
      const kept = channels.filter((c) => nodes.has(c.target.node));
      if (!kept.length) continue;
      this.push("animations", {
        ...rest,
        channels: kept.map((c) => ({ ...c, target: { ...c.target, node: nodes.get(c.target.node) } })),
        samplers: samplers.map((s) => ({ ...s, input: this.accessor(glb, taken, s.input), output: this.accessor(glb, taken, s.output) })),
      });
    }
  }

  from(glb) {
    let taken = this.taken.get(glb);
    if (!taken) {
      taken = { views: new Map(), accessors: new Map(), textures: new Map(), materials: new Map(), meshes: new Map(), lights: new Map(), cameras: new Map() };
      this.taken.set(glb, taken);
      for (const name of glb.json.extensionsRequired ?? []) this.required.add(name);
    }
    return taken;
  }

  copyNode(glb, taken, index, rename, nodes) {
    const { mesh, children, skin, camera, extensions, ...rest } = glb.json.nodes[index];
    const copy = structuredClone(rest);
    if (copy.name !== undefined) copy.name = rename(copy.name);
    const at = this.push("nodes", copy);
    nodes?.set(index, at);
    if (mesh !== undefined) copy.mesh = this.meshFrom(glb, taken, mesh);
    if (camera !== undefined) copy.camera = once(taken.cameras, camera, () => this.push("cameras", structuredClone(glb.json.cameras[camera])));
    if (extensions) {
      copy.extensions = structuredClone(extensions);
      const lamp = copy.extensions.KHR_lights_punctual;
      if (lamp) {
        lamp.light = once(taken.lights, lamp.light, () => {
          this.json.extensions ??= {};
          this.json.extensions.KHR_lights_punctual ??= { lights: [] };
          const { lights } = this.json.extensions.KHR_lights_punctual;
          return lights.push(structuredClone(glb.json.extensions.KHR_lights_punctual.lights[lamp.light])) - 1;
        });
      }
    }
    if (children?.length) copy.children = children.map((child) => this.copyNode(glb, taken, child, rename, nodes));
    return at;
  }

  meshFrom(glb, taken, index) {
    return once(taken.meshes, index, () => {
      const { primitives, ...rest } = glb.json.meshes[index];
      const each = (list) => Object.fromEntries(Object.entries(list).map(([key, a]) => [key, this.accessor(glb, taken, a)]));
      const copied = primitives.map(({ attributes, indices, material, targets, ...more }) => ({
        ...structuredClone(more),
        attributes: each(attributes),
        ...(indices === undefined ? {} : { indices: this.accessor(glb, taken, indices) }),
        ...(material === undefined ? {} : { material: this.materialFrom(glb, taken, material) }),
        ...(targets ? { targets: targets.map(each) } : {}),
      }));
      return this.push("meshes", { ...structuredClone(rest), primitives: copied });
    });
  }

  accessor(glb, taken, index) {
    return once(taken.accessors, index, () => {
      const copy = structuredClone(glb.json.accessors[index]);
      const move = (holder) => {
        if (holder.bufferView !== undefined) holder.bufferView = this.viewFrom(glb, taken, holder.bufferView);
      };
      move(copy);
      if (copy.sparse) {
        move(copy.sparse.indices);
        move(copy.sparse.values);
      }
      return this.push("accessors", copy);
    });
  }

  viewFrom(glb, taken, index) {
    return once(taken.views, index, () => {
      const { buffer, byteOffset, byteLength, ...rest } = glb.json.bufferViews[index];
      return this.view(viewBytes(glb, index), rest);
    });
  }

  /** A material of another file, with its pictures. */
  materialFrom(glb, taken, index) {
    return once(taken.materials, index, () => {
      const copy = structuredClone(glb.json.materials[index]);
      // Whatever a material calls its textures (extensions have their own), they are `...Texture: {index}`.
      const walk = (value) => {
        for (const [key, inner] of Object.entries(value)) {
          if (!inner || typeof inner !== "object") continue;
          if (/texture$/i.test(key) && Number.isInteger(inner.index)) inner.index = this.textureFrom(glb, taken, inner.index);
          walk(inner);
        }
      };
      walk(copy);
      return this.material(copy);
    });
  }

  textureFrom(glb, taken, index) {
    return once(taken.textures, index, () => {
      const copy = structuredClone(glb.json.textures[index]);
      const image = (i) => {
        const { bufferView, uri, ...rest } = glb.json.images[i];
        if (bufferView === undefined) return this.shared("images", { uri, ...rest });
        return this.image(viewBytes(glb, bufferView), rest);
      };
      if (copy.sampler !== undefined) copy.sampler = this.shared("samplers", structuredClone(glb.json.samplers[copy.sampler]));
      if (copy.source !== undefined) copy.source = image(copy.source);
      for (const extension of Object.values(copy.extensions ?? {})) if (extension.source !== undefined) extension.source = image(extension.source);
      return this.shared("textures", copy);
    });
  }

  // ---- the file

  /** @returns {Uint8Array} */
  write() {
    const json = { ...this.json };
    const used = new Set();
    const look = (value) => {
      if (!value || typeof value !== "object") return;
      if (value.extensions) for (const name of Object.keys(value.extensions)) used.add(name);
      for (const inner of Object.values(value)) look(inner);
    };
    look(json);
    if (used.size) json.extensionsUsed = [...used].sort();
    const required = [...this.required].filter((name) => used.has(name)).sort();
    if (required.length) json.extensionsRequired = required;
    if (this.length) json.buffers = [{ byteLength: this.length }];

    const text = new TextEncoder().encode(JSON.stringify(json));
    const jsonLength = Math.ceil(text.length / 4) * 4;
    const total = 12 + 8 + jsonLength + (this.length ? 8 + this.length : 0);
    const out = new Uint8Array(total);
    const view = new DataView(out.buffer);
    view.setUint32(0, MAGIC, true);
    view.setUint32(4, 2, true);
    view.setUint32(8, total, true);
    view.setUint32(12, jsonLength, true);
    view.setUint32(16, JSON_CHUNK, true);
    out.fill(0x20, 20, 20 + jsonLength);
    out.set(text, 20);
    if (this.length) {
      let at = 20 + jsonLength;
      view.setUint32(at, this.length, true);
      view.setUint32(at + 4, BIN_CHUNK, true);
      at += 8;
      for (const part of this.parts) {
        out.set(part, at);
        at += part.length;
      }
    }
    return out;
  }
}

function once(map, key, make) {
  if (!map.has(key)) map.set(key, make());
  return map.get(key);
}

const bytesOf = (list) => new Uint8Array(list.buffer, list.byteOffset, list.byteLength);

function bounds(positions) {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      const v = positions[i + k];
      if (v < min[k]) min[k] = v;
      if (v > max[k]) max[k] = v;
    }
  }
  return { min, max };
}

/** JSON with its keys in order, so things that say the same give the same text. */
function stable(value) {
  if (Array.isArray(value)) return `[${value.map(stable).join()}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value).sort().filter((k) => value[k] !== undefined).map((k) => `${JSON.stringify(k)}:${stable(value[k])}`).join()}}`;
  }
  return JSON.stringify(value);
}

/** A quick number for some bytes; equal ones are compared for real afterwards. */
function fingerprint(bytes) {
  let h = 0x811c9dc5 ^ bytes.length;
  for (let i = 0; i < bytes.length; i++) h = Math.imul(h ^ bytes[i], 0x01000193);
  return h >>> 0;
}

function equalBytes(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}
