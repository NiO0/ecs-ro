/** Whether a .glb is one that every loader can trust; for the tests of `lib/glb.js` and of the map export. */
import assert from "node:assert/strict";
import { readAccessor, readGlb } from "../lib/glb.js";

/** Checks everything a loader trusts: sizes, places, bounds and index ranges. */
export function assertValid(bytes, what) {
  assert.equal(bytes.length % 4, 0, `${what}: whole length is a multiple of 4`);
  const glb = readGlb(bytes);
  const { json, bin } = glb;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  assert.equal(view.getUint32(8, true), bytes.length, `${what}: the header knows the length`);
  if (json.buffers) assert.ok(bin.length >= json.buffers[0].byteLength, `${what}: the buffer is all there`);
  const sizes = { 5121: 1, 5123: 2, 5125: 4, 5126: 4 };
  const widths = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };
  for (const [i, v] of (json.bufferViews ?? []).entries()) {
    assert.ok((v.byteOffset ?? 0) + v.byteLength <= json.buffers[0].byteLength, `${what}: view ${i} is inside the buffer`);
  }
  for (const [i, a] of (json.accessors ?? []).entries()) {
    const v = json.bufferViews[a.bufferView];
    const size = sizes[a.componentType];
    assert.ok(size, `${what}: accessor ${i} has numbers of a known kind`);
    assert.equal(((v.byteOffset ?? 0) + (a.byteOffset ?? 0)) % size, 0, `${what}: accessor ${i} is aligned`);
    assert.ok((a.byteOffset ?? 0) + a.count * widths[a.type] * size <= v.byteLength, `${what}: accessor ${i} is inside its view`);
  }
  for (const mesh of json.meshes ?? []) {
    for (const p of mesh.primitives) {
      const position = json.accessors[p.attributes.POSITION];
      const points = readAccessor(glb, p.attributes.POSITION);
      for (let k = 0; k < 3; k++) {
        let [lo, hi] = [Infinity, -Infinity];
        for (let i = k; i < points.length; i += 3) [lo, hi] = [Math.min(lo, points[i]), Math.max(hi, points[i])];
        assert.ok(Math.abs(position.min[k] - lo) < 1e-5 && Math.abs(position.max[k] - hi) < 1e-5, `${what}: ${mesh.name}'s bounds are right`);
      }
      for (const a of Object.values(p.attributes)) assert.equal(json.accessors[a].count, position.count, `${what}: ${mesh.name}'s attributes are equally long`);
      const most = readAccessor(glb, p.indices).reduce((a, b) => Math.max(a, b), 0);
      assert.ok(most < position.count, `${what}: ${mesh.name}'s triangles use points that exist`);
      if (p.material !== undefined) assert.ok(json.materials[p.material], `${what}: ${mesh.name}'s material exists`);
    }
  }
  const texture = (value) => {
    for (const [key, inner] of Object.entries(value ?? {})) {
      if (/texture$/i.test(key) && Number.isInteger(inner?.index)) assert.ok(json.images[json.textures[inner.index].source], `${what}: ${key} has a picture`);
      if (inner && typeof inner === "object") texture(inner);
    }
  };
  for (const m of json.materials ?? []) texture(m);
  const names = (json.materials ?? []).map((m) => m.name);
  assert.equal(new Set(names).size, names.length, `${what}: no two materials share a name`);
  return glb;
}
