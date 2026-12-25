/** For the tests of water: high ground with edges of all kinds, ponds and falls there, and what is wrong with them to the eye. */
import * as m from "../lib/map/index.js";

/** `high(x, z)`: where the high ground is; `line`: its edge as one sees it, from left to right looking down from it. */
export const EDGES = {
  "a straight edge": { high: (x, z) => z < 0, line: [[-9, 0], [9, 0]] },
  "a slanted edge": { high: (x, z) => z < x * 0.5, line: [[-8, -4], [8, 4]] },
  "a diagonal edge": { high: (x, z) => z < x, line: [[-7, -7], [7, 7]] },
  "an edge with steps": { high: (x, z) => z < [0, 1, 0, -1][Math.floor(x) & 3], line: [[-9, 0], [9, 0]] },
  "a corner that stands out": { high: (x, z) => Math.max(x, z) < 0, line: [[-9, 0], [0, 0], [0, -9]] },
  "a corner that goes in": { high: (x, z) => Math.min(x, z) < 0, line: [[0, 9], [0, 0], [9, 0]] },
};
export const UNDER = 0.3;

/** A pond on high ground, right up to the edge, and one at its foot. */
export function twoPonds({ high }, { drop = 4, reach = 8 } = {}) {
  const map = m.newMap({ id: "ponds", size: [40, 40], border: 4 });
  m.setWhere(map, (x, z) => (high(x, z) ? -1 : 1), drop);
  m.digPond(map, m.disc(0, 0, reach), { level: drop - UNDER, where: high });
  m.digPond(map, m.disc(0, 0, reach), { level: -UNDER, where: (x, z) => !high(x, z) });
  return map;
}

/** A place on a line, counted from its middle, and the way out from there: round a corner it turns over five units. */
export function onLine({ line }, s) {
  const long = line.slice(1).map((p, i) => Math.hypot(p[0] - line[i][0], p[1] - line[i][1]));
  const at = (t) => {
    let left = t + long.reduce((a, b) => a + b, 0) / 2;
    let i = 0;
    while (i + 1 < long.length && left > long[i]) left -= long[i++];
    return [0, 1].map((k) => line[i][k] + ((line[i + 1][k] - line[i][k]) * left) / long[i]);
  };
  const [a, b] = [at(s - 2.5), at(s + 2.5)];
  const far = Math.hypot(b[0] - a[0], b[1] - a[1]);
  return { p: at(s), out: [-(b[1] - a[1]) / far, (b[0] - a[0]) / far] };
}

/** Puts falls beside each other along an edge, turned by steps of 45 degrees, as one does by hand. */
export function row(map, edge, middles, width = 3) {
  for (const s of middles) {
    const { p, out } = onLine(edge, s);
    const yaw = (Math.round((Math.atan2(out[0], out[1]) * 4) / Math.PI) * 45 + 360) % 360;
    m.addFall(map, { x: Math.round(p[0] * 4) / 4, z: Math.round(p[1] * 4) / 4, yaw, width });
  }
}

/**
 * What is wrong to the eye with a sheet along an edge, from `from` to `to`: other things than water in front of it, seen from the front and from above, and
 * steps between it and the pond it comes from.
 */
export function faults(see, edge, from, to, { drop = 4, behind = 2.5 } = {}) {
  const out = [];
  for (let s = from; s <= to; s += 0.25) {
    const { p, out: [ox, oz] } = onLine(edge, s);
    const at = (d) => [p[0] + ox * d, p[1] + oz * d];
    for (let y = -UNDER + 0.35; y < drop - 0.4; y += 0.3) {
      for (const [way, name] of [[[-ox, 0, -oz], "from the front"], [[-ox * 0.7, -0.71, -oz * 0.7], "from above"]]) {
        const [x, z] = at(way[1] ? 3.2 : 3.2);
        const hit = see.first([x, y - way[1] * 3, z], way, { reach: 9, kinds: ["fall", "ground", "rock"] });
        if (hit?.kind !== "fall" && !(way[1] && hit && hit.y < -UNDER)) out.push(`${name} at ${s}, ${y.toFixed(1)} high: ${hit?.kind ?? "a hole"}`);
      }
    }
    // Over the top, from the pond to where it falls.
    let last = null;
    for (let d = -behind; d < 2; d += 0.05) {
      const hit = see.down(...at(d));
      if (hit.y < drop - 0.6 || (last !== null && last < drop - 0.15 && last - hit.y > 0.02 && hit.kind === "fall")) break;
      if (hit.kind !== "water" && hit.kind !== "fall") out.push(`on top at ${s}, ${d.toFixed(2)} before the edge: ${hit.kind}`);
      if (last !== null && Math.abs(hit.y - last) > 0.09) out.push(`a step of ${(hit.y - last).toFixed(2)} on top at ${s}, ${d.toFixed(2)}`);
      last = hit.y;
    }
  }
  return out;
}
