/** Levels seen from above. */
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { GlbBuilder, readGlb } from "../../lib/glb.js";
import { topView } from "../../lib/storybook/topview.js";

/** A flat square from (x, z) with a side of `size` at a height. */
const square = (x, z, size, y) => ({
  attributes: { POSITION: new Float32Array([x, y, z, x + size, y, z, x + size, y, z + size, x, y, z + size]), NORMAL: new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0]) },
  indices: [0, 2, 1, 0, 3, 2],
});

function level() {
  const out = new GlbBuilder({ name: "test" });
  const colour = (name, r, g, b) => out.material({ name, pbrMetallicRoughness: { baseColorFactor: [r, g, b, 1], metallicFactor: 0 } });
  const [green, red, blue] = [colour("green", 0, 1, 0), colour("red", 1, 0, 0), colour("blue", 0, 0, 1)];
  const add = (name, material, part) => out.node({ name, mesh: out.mesh(name, [{ material, ...part }]) });
  add("floor", green, square(-2, -2, 4, 0));
  add("house", red, square(-1, -1, 2, 1));
  add("inn_roof", blue, square(-1, -1, 1, 5));
  add("col_wall", blue, square(-2, -2, 4, 9));
  return readGlb(out.write());
}

describe("a level from above", () => {
  const at = ({ width, data }, x, y) => [...data.slice((y * width + x) * 4, (y * width + x) * 4 + 4)];
  test("the highest is seen, but nothing that only stops people, and no hidden roof", () => {
    const o = { min: [-3, -2], size: [5, 4], scale: 2, pictures: [] };
    const seen = topView(level(), o);
    assert.deepEqual([seen.width, seen.height], [10, 8]);
    assert.deepEqual(at(seen, 0, 0), [0, 0, 0, 0], "nothing west of the floor");
    assert.deepEqual(at(seen, 2, 0), [0, 255, 0, 255], "the floor");
    assert.deepEqual(at(seen, 4, 2), [0, 0, 255, 255], "the roof over the house");
    assert.deepEqual(at(seen, 7, 5), [255, 0, 0, 255], "the house");
    assert.deepEqual(at(topView(level(), { ...o, hidden: ["inn_roof"] }), 4, 2), [255, 0, 0, 255], "the room under the roof");
  });
});
