// Reading, merging and writing .glb files, tried on every file of the kit and on the game's own levels.
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { GlbBuilder, eachNode, matrixOf, multiply, readAccessor, readGlb, sceneRoots, transformPoint, viewBytes, yawRotation } from "../lib/glb.js";
import { assertValid } from "./glb-check.mjs";
import { ROOT, readBytes } from "./helpers.mjs";

const KIT = "tools/studio/kit";
const kitFiles = readdirSync(join(ROOT, KIT)).filter((f) => f.endsWith(".glb")).map((f) => `${KIT}/${f}`);
const levels = ["meadow", "test_field", "training_area"].map((id) => `assets/levels/${id}/${id}.glb`);

/** What a file shows, in words that don't depend on how it's stored. */
function shown(glb) {
  const { json } = glb;
  const picture = (index) => {
    const image = json.images[json.textures[index].source];
    const bytes = viewBytes(glb, image.bufferView);
    return `${image.name}:${bytes.length}:${bytes.reduce((a, b) => (a * 31 + b) >>> 0, 7)}:${JSON.stringify(json.samplers?.[json.textures[index].sampler])}`;
  };
  const words = (value) => JSON.stringify(value, (key, v) => (/texture$/i.test(key) && v ? { ...v, index: picture(v.index) } : v));
  const out = [];
  eachNode(json, (node, matrix) => {
    const mesh = node.mesh === undefined ? null : json.meshes[node.mesh];
    out.push({
      name: node.name,
      matrix: matrix.map((v) => Math.round(v * 1e5) / 1e5 + 0),
      extras: node.extras,
      primitives: mesh?.primitives.map((p) => ({
        material: p.material === undefined ? null : words(json.materials[p.material]),
        attributes: Object.fromEntries(Object.entries(p.attributes).sort().map(([k, a]) => [k, readAccessor(glb, a)])),
        indices: readAccessor(glb, p.indices),
      })),
    });
  });
  return out;
}

test("every kit file and level comes back the same after merging it into a new file", () => {
  assert.ok(kitFiles.length > 150);
  for (const path of [...kitFiles, ...levels]) {
    const glb = readGlb(readBytes(path));
    const out = new GlbBuilder();
    out.merge(glb);
    const bytes = out.write();
    const again = assertValid(bytes, path);
    assert.deepEqual(shown(again), shown(glb), path);
    assert.deepEqual(again.json.extensionsUsed ?? [], [...(glb.json.extensionsUsed ?? [])].sort(), path);
  }
});

test("copies share their mesh, material and picture", () => {
  const crate = readGlb(readBytes(`${KIT}/crate.glb`));
  const one = new GlbBuilder();
  one.place(crate);
  const many = new GlbBuilder();
  for (let i = 0; i < 100; i++) many.place(crate, { translation: [i, 0, 0], rotation: yawRotation(i * 7), rename: () => `crate_${i + 1}` });
  const [a, b] = [one, many].map((o) => readGlb(o.write()));
  assert.equal(b.json.nodes.length, 100 * a.json.nodes.length);
  for (const list of ["meshes", "materials", "textures", "images", "accessors", "bufferViews"]) assert.equal(b.json[list].length, a.json[list].length, list);
  assert.equal(b.bin.length, a.bin.length);
  assert.equal(b.json.nodes[41].name, "crate_42");
  assert.deepEqual(b.json.nodes[41].translation, [41, 0, 0]);
});

test("the whole kit in one file keeps each picture and each material once", () => {
  const out = new GlbBuilder();
  const pictures = new Set();
  for (const path of kitFiles) {
    const glb = readGlb(readBytes(path));
    for (const image of glb.json.images ?? []) pictures.add(Buffer.from(viewBytes(glb, image.bufferView)).toString("base64"));
    out.place(glb);
  }
  const bytes = out.write();
  const { json } = assertValid(bytes, "the whole kit");
  assert.equal(json.images.length, pictures.size);
  assert.ok(json.extensionsUsed.includes("KHR_materials_unlit"));
});

test("materials: the same are shared, different ones with one name are told apart", () => {
  const out = new GlbBuilder();
  const a = out.material({ name: "leaf", doubleSided: true });
  assert.equal(out.material({ doubleSided: true, name: "leaf" }), a);
  const b = out.material({ name: "leaf", doubleSided: false });
  const c = out.material({ name: "leaf.001", alphaMode: "MASK" });
  assert.deepEqual([a, b, c].map((i) => out.json.materials[i].name), ["leaf", "leaf.001", "leaf.002"]);
});

test("the same calls give the same bytes", () => {
  const make = () => {
    const out = new GlbBuilder({ name: "x" });
    for (const path of kitFiles.slice(0, 40)) out.place(readGlb(readBytes(path)), { translation: [1, 2, 3], rotation: yawRotation(33) });
    return out.write();
  };
  assert.deepEqual(make(), make());
});

test("a mesh made here can be read back", () => {
  const out = new GlbBuilder();
  const material = out.material({ name: "cliff_rock" });
  const POSITION = new Float32Array([0, 0, 0, 1, 0, 0, 0, 0, 1]);
  const mesh = out.mesh("m", [{ material, attributes: { POSITION, NORMAL: new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0]), TEXCOORD_0: new Float32Array(6), COLOR_0: new Float32Array(9).fill(1) }, indices: [0, 2, 1] }]);
  out.node({ name: "floor_x", mesh });
  const glb = assertValid(out.write(), "made");
  assert.deepEqual(readAccessor(glb, glb.json.meshes[0].primitives[0].attributes.POSITION), POSITION);
  assert.throws(() => out.mesh("bad", [{ material, attributes: { POSITION, NORMAL: new Float32Array(3) }, indices: [] }]), /NORMAL/);
});

test("turning by 90 turns the front from south to east", () => {
  const m = matrixOf({ translation: [10, 0, 0], rotation: yawRotation(90) });
  assert.deepEqual(transformPoint(m, 0, 0, 1).map((v) => Math.round(v * 1e6) / 1e6 + 0), [11, 0, 0]);
  const two = multiply(m, matrixOf({ rotation: yawRotation(-90) }));
  assert.deepEqual(transformPoint(two, 0, 0, 1).map((v) => Math.round(v * 1e6) / 1e6 + 0), [10, 0, 1]);
});

test("broken files are refused with a reason", () => {
  assert.throws(() => readGlb(new Uint8Array(30)), /not a \.glb/);
  const bytes = readBytes(`${KIT}/crate.glb`);
  assert.throws(() => readGlb(bytes.slice(0, bytes.length - 100)), /cut short/);
  assert.equal(sceneRoots({ nodes: [{ children: [1] }, {}] }).join(), "0");
});
