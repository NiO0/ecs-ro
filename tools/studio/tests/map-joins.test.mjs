/** Water that belongs together is one water to the eye: falls beside each other, a fall and the pond behind it, streams and ponds at their mouths. */
import assert from "node:assert/strict";
import test from "node:test";
import * as m from "../lib/map/index.js";
import { theKit } from "./map-kit.mjs";
import { EDGES, faults, row, twoPonds } from "./map-water-kit.mjs";
import { eyeOn } from "./map-rays.mjs";

for (const [name, edge] of Object.entries(EDGES)) {
  test(`falls beside each other are one sheet, over ${name}`, async () => {
    const kit = await theKit();
    // One, two that touch, and four with a little rock between them.
    for (const middles of [[0], [-1.5, 1.5], [-4.95, -1.65, 1.65, 4.95]]) {
      const map = twoPonds(edge);
      row(map, edge, middles);
      const wide = middles.at(-1) + 1.5 - 0.5;
      const found = faults(eyeOn(m, map, kit), edge, -wide, wide);
      assert.deepEqual(found.slice(0, 6), [], `${middles.length} falls: ${found.length} faults`);
    }
  });
}
