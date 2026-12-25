/** A waterfall is as wide as the water that comes over its edge. */
import assert from "node:assert/strict";
import test from "node:test";
import * as m from "../lib/map/index.js";
import { theKit } from "./map-kit.mjs";
import { EDGES, faults, onLine } from "./map-water-kit.mjs";
import { eyeOn } from "./map-rays.mjs";

/** A cliff with a pond that reaches its edge, there about so many cells wide. */
function pondAt(edge, wide, { drop = 3 } = {}) {
  const map = m.newMap({ id: "fit", size: [60, 60], border: 4 });
  m.setWhere(map, (x, z) => (edge.high(x, z) ? -1 : 1), drop);
  const { p, out } = onLine(edge, 0);
  const at = (s, d) => [p[0] + out[1] * s + out[0] * d, p[1] - out[0] * s + out[1] * d];
  const half = wide / 2 - 1.2;
  const { water } = m.digPond(map, m.union(m.band([at(-half, -1.6), at(half, -1.6)], 5), m.disc(...at(0, -5), 4)), { level: drop - 0.3, where: (x, z) => edge.high(x, z) });
  const place = m.fallPlace(map, ...p, { width: 3 });
  return { map, water, place, at };
}

for (const name of ["a straight edge", "a slanted edge", "a diagonal edge", "an edge with steps"]) {
  test(`one fall takes all the water at ${name}`, async () => {
    const edge = EDGES[name];
    const kit = await theKit();
    for (const wide of [4, 7, 10]) {
      const { map, water, place } = pondAt(edge, wide);
      const fit = m.fitFall(map, place);
      const said = `${wide} wide: ${JSON.stringify(fit)}`;
      assert.ok(fit.width >= wide - 0.5 && fit.width <= wide + 4.5, said);
      const { fall } = m.addFall(map, { x: fit.x, z: fit.z, yaw: fit.yaw, width: fit.width });
      const { strips, falling, above, share } = m.fallCourse(map, fall);
      assert.equal(above, water, said);
      assert.ok(share > 0.95 && falling.filter((one) => one.above === water).length / strips.length > 0.8, said);
      m.connectFall(map, fall.id);
      assert.deepEqual(m.checkFalls(map), [], said);
      const half = Math.min(wide / 2 - 1.5, 3);
      assert.deepEqual(faults(eyeOn(m, map, kit), edge, -half, half, { drop: 3 }).slice(0, 4), [], said);
    }
  });
}

test("without water at the edge it stays as it is, and it doesn't take water at another height or beyond a gap", () => {
  const map = m.newMap({ id: "fit", size: [60, 60], border: 4 });
  m.setWhere(map, (x, z) => (z < 0 ? -1 : 1), 3);
  const place = { x: 0, z: 0, yaw: 0, width: 3 };
  assert.deepEqual(m.fitFall(map, place), place);
  m.digPond(map, m.rect(-4, -6, 0, 0), { level: 2.7 });
  m.digPond(map, m.rect(4, -6, 9, 0), { level: 2.7 });
  const fit = m.fitFall(map, place);
  assert.ok(fit.x - fit.width / 2 >= -4.5 && fit.x + fit.width / 2 <= 0.75, JSON.stringify(fit));
  assert.ok(fit.width >= 2.5);
});
