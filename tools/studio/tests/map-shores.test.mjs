/** Ponds end in a shore: where a ramp or low ground cuts them off, Problems says so, and a button puts it right. */
import assert from "node:assert/strict";
import test from "node:test";
import * as m from "../lib/map/index.js";
import { theKit } from "./map-kit.mjs";

const problems = (map, kit) => m.checkMap(map, kit, new m.LiveMap(map, kit).grid);
/** High ground with a pond on it. */
function onHill() {
  const map = m.newMap({ id: "shores", size: [40, 40], border: 4 });
  m.setWhere(map, (x, z) => (Math.abs(x) < 14 && Math.abs(z) < 14 ? -1 : 1), 2);
  m.digPond(map, m.disc(0, 0, 5), { level: 1.7, name: "Pond" });
  return map;
}
const wet = (map) => map.wet.reduce((n, w) => n + (w ? 1 : 0), 0);

test("a pond that the ground was taken away from beside it gets a bank with a round shore", async () => {
  const kit = await theKit();
  const map = onHill();
  assert.deepEqual(m.openShores(map), []);
  m.setWhere(map, (x, z) => (x > 2 && x < 9 && z > -9 && z < 9 ? -1 : 1), 0);
  map.wet.forEach((_, i) => i % m.area(map).w + m.area(map).x0 >= 3 && (map.wet[i] = 0));
  m.forgetSurface(map);
  const said = problems(map, kit).filter((p) => p.where === "water:w1");
  assert.deepEqual(said.map((p) => [p.message, p.fix]), [["Pond has no shore here: the ground beside it is lower than its surface", "shore"]]);
  const before = wet(map);
  const { x0, x1 } = m.mendShore(map, "w1");
  assert.ok(x0 >= -4 && x1 <= 3, "only near the place");
  assert.deepEqual(m.openShores(map), []);
  assert.deepEqual(problems(map, kit).filter((p) => p.where === "water:w1"), []);
  assert.ok(wet(map) > before * 0.7, "the rest of it stays");
  assert.ok(m.groundHeight(map, 2.9, 0) > 1.7 && m.groundHeight(map, 0.5, 0) < 1.4, "a bank, and water behind it");
  assert.equal(m.mendShore(map, "w1"), null, "and that's it");
});

test("a ramp with a pond over it is dried up, and can be walked", async () => {
  const kit = await theKit();
  const map = onHill();
  m.addRamp(map, { from: [17, 0], to: [3, 0], width: 3 });
  const line = () => problems(map, kit).find((p) => p.where === "ramps:ramp1");
  assert.match(line().message, /Pond lies over it/);
  assert.equal(line().fix, "dry");
  const before = wet(map);
  const dirty = m.dryRamp(map, "ramp1");
  assert.ok(dirty.heights && dirty.water);
  assert.equal(line(), undefined);
  assert.deepEqual(m.openShores(map), []);
  assert.ok(wet(map) > before * 0.4);
  assert.equal(m.waterAt(map, -3, 0)?.id, "w1");
  // A map that lacks nothing isn't touched.
  assert.equal(m.dryRamp(map, "ramp1"), null);
});

test("a pond that runs out over a ramp gets the same shore from either button", () => {
  const [a, b] = [0, 1].map(() => {
    const map = onHill();
    m.addRamp(map, { from: [17, 0], to: [3, 0], width: 3 });
    return map;
  });
  assert.equal(m.openShores(a).length, 1);
  m.dryRamp(a, "ramp1");
  m.mendShore(b, "w1");
  assert.deepEqual([...b.wet], [...a.wet]);
  assert.deepEqual([...b.heights], [...a.heights]);
});
