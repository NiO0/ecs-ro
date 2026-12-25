/** Where waters meet: no bar of sand, no step and no foam across a mouth, and the current passes from one into the other. */
import assert from "node:assert/strict";
import test from "node:test";
import * as m from "../lib/map/index.js";
import { tears, waterOf } from "./map-mouth-kit.mjs";

const R = 5;

/** Land that rises gently away from a pond, and a stream that comes from there, or runs that way. */
function mouth({ angle = 0, width = 3.2, end = 0, up = 0, out = false }) {
  const map = m.newMap({ id: "mouth", size: [60, 60], border: 4 });
  const { x0, z0, w } = m.area(map);
  map.heights.forEach((_, i) => {
    const [cell, k] = [i >> 2, i & 3];
    const far = Math.hypot(x0 + (cell % w) + (k & 1), z0 + Math.floor(cell / w) + (k >> 1));
    map.heights[i] = Math.round(20 * up * Math.min(1, Math.max(0, (far - R - 1) / 6))) / 20;
  });
  m.digPond(map, m.disc(0, 0, R), { level: -0.3 });
  const a = (angle * Math.PI) / 180;
  const at = (far) => [end - R - Math.cos(a) * far, -Math.sin(a) * far];
  const points = [at(14), at(7), at(0)];
  m.digStream(map, out ? points.reverse() : points, { width });
  return map;
}
/** The last piece of a stream's way, as it runs. */
function lastOf({ flow }, out = false, long = 6) {
  const line = m.curve(flow.points);
  if (out) line.reverse();
  let i = line.length - 1;
  for (let sum = 0; i > 0 && sum < long; i--) sum += Math.hypot(line[i][0] - line[i - 1][0], line[i][1] - line[i - 1][1]);
  return line.slice(i).slice(1).map((p, k) => [line[i + k], p]);
}

test("a stream runs into a pond without a line across its mouth, and out of one", () => {
  for (const out of [false, true]) {
    for (const width of [2, 3.2, 6]) {
      for (const angle of [0, 30, 60]) {
        // Drawn up to a little before the pond, to its shore, or into it.
        for (const end of [-1, 0, 1, 2.5, 5]) {
          for (const up of [0, 0.4, 1]) {
            const map = mouth({ angle, width, end, up, out });
            const name = `${out ? "out" : "in"}, ${width} wide, ${angle} degrees, drawn ${end} into it, land ${up} higher`;
            const [pond, stream] = map.water;
            assert.equal(stream.level, pond.level, name);
            assert.deepEqual(tears(waterOf(m, map), [...lastOf(stream, out), [[Math.max(end - R, -R + 1.5), 0], [0.1, 0]]], { least: width < 3 ? 0.15 : 0.25 }).slice(0, 4), [], name);
            assert.equal(m.waterAt(map, 0, 0), pond, `the pond stays whole: ${name}`);
          }
        }
      }
    }
  }
});

test("the current fades where a stream ends in a pond", () => {
  const map = mouth({ width: 3.2, end: 1 });
  const see = waterOf(m, map);
  const speed = (x) => Math.hypot(see(x, 0).vx, see(x, 0).vz);
  assert.ok(speed(-9) > 0.9);
  const seen = Array.from({ length: 60 }, (_, i) => speed(-9 + i * 0.15));
  seen.forEach((v, i) => assert.ok(!i || v < seen[i - 1] + 0.02, "less and less"));
  assert.ok(speed(-4) > 0.2, "it still pushes into the pond");
  assert.ok(speed(0) < 0.02, "still water");
});

test("a stream runs into another one", () => {
  for (const [wide, width] of [[4, 2.5], [4, 4], [6, 3]]) {
    for (const angle of [90, 60, 30]) {
      for (const end of [-1, 0, 1.5]) {
        const map = m.newMap({ id: "join", size: [60, 60], border: 4 });
        m.digStream(map, [[-20, 0], [0, 0.4], [20, 0]], { width: wide });
        const a = (angle * Math.PI) / 180;
        const at = (far) => [-Math.cos(a) * far, end - wide / 2 - Math.sin(a) * far];
        m.digStream(map, [at(14), at(7), at(0)], { width });
        const name = `${width} into ${wide}, ${angle} degrees, drawn ${end} into it`;
        assert.deepEqual(tears(waterOf(m, map), lastOf(map.water[1]), { least: 0.2 }).slice(0, 4), [], name);
        assert.equal(m.waterAt(map, 0, 0).id, "w1", `the other one isn't cut: ${name}`);
      }
    }
  }
});

test("ponds beside each other are one, and one that lies a little lower gets the water of the other over a slope", () => {
  for (const apart of [6, 7, 8]) {
    for (const lower of [0, 0.2, 0.4, 0.6]) {
      if (apart > 7 && lower) continue;
      const map = m.newMap({ id: "two", size: [60, 60], border: 4 });
      for (const x of [-4, apart - 4]) m.digPond(map, m.disc(x, 0, 4.5), { level: -0.3 });
      m.updateWater(map, "w2", { level: -0.3 - lower });
      assert.deepEqual(tears(waterOf(m, map), [[[-4, 0], [apart - 4, 0]]], { least: 0.09, slope: 0.12 }), [], `${apart} apart, ${lower} lower`);
    }
  }
});

test("water that lies much higher than the one it meets runs down white, with no slit between", () => {
  const map = mouth({ end: 1 });
  m.updateWater(map, "w2", { level: 0.7 });
  const see = waterOf(m, map);
  let last = null;
  let foam = 0;
  for (let x = -9; x < -1; x += 0.05) {
    const here = see(x, 0);
    assert.ok(here, `water at ${x}`);
    if (last) assert.ok(Math.abs(here.y - last.y) < 0.08, `a step at ${x}`);
    foam = Math.max(foam, here.churn);
    last = here;
  }
  assert.ok(foam > 0.8);
  // But a pond at the edge of a cliff stays level: that takes a fall.
  const high = m.newMap({ id: "high", size: [40, 40], border: 4 });
  m.setWhere(high, (x, z) => (z < 0 ? -1 : 1), 2);
  m.digPond(high, m.disc(0, 0, 5), { level: 1.7, where: (x, z) => z < 0 });
  m.digPond(high, m.disc(0, 0, 5), { level: -0.3, where: (x, z) => z > 0 });
  assert.equal(Math.min(...m.waterSurface(high, 0).positions.filter((_, i) => i % 3 === 1)).toFixed(2), "1.70");
});
