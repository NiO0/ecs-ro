/** For the tests of mouths: what the water of a map looks like at a place, and what's wrong along a line from one water into another. */

/** `at(x, z)` → `{y, vx, vz, churn, id, deep}` of the surface there, or null where none shows. */
export function waterOf(m, map) {
  const cells = new Map();
  map.water.forEach((water, index) => {
    const s = m.waterSurface(map, index);
    if (!s) return;
    for (let i = 0; i < s.indices.length; i += 3) {
      const t = [s.indices[i], s.indices[i + 1], s.indices[i + 2]];
      const [xs, zs] = [t.map((k) => s.positions[k * 3]), t.map((k) => s.positions[k * 3 + 2])];
      for (let z = Math.floor(Math.min(...zs)); z <= Math.floor(Math.max(...zs) - 1e-6); z++) {
        for (let x = Math.floor(Math.min(...xs)); x <= Math.floor(Math.max(...xs) - 1e-6); x++) {
          const key = `${x},${z}`;
          if (!cells.has(key)) cells.set(key, []);
          cells.get(key).push({ s, t, xs, zs, id: water.id });
        }
      }
    }
  });
  return (x, z) => {
    let best = null;
    for (const { s, t, xs, zs, id } of cells.get(`${Math.floor(x)},${Math.floor(z)}`) ?? []) {
      const det = (zs[1] - zs[2]) * (xs[0] - xs[2]) + (xs[2] - xs[1]) * (zs[0] - zs[2]);
      if (Math.abs(det) < 1e-12) continue;
      const u = ((zs[1] - zs[2]) * (x - xs[2]) + (xs[2] - xs[1]) * (z - zs[2])) / det;
      const v = ((zs[2] - zs[0]) * (x - xs[2]) + (xs[0] - xs[2]) * (z - zs[2])) / det;
      const w = [u, v, 1 - u - v];
      if (w.some((k) => k < -1e-5)) continue;
      const mix = (list, n, k) => w.reduce((sum, part, i) => sum + part * list[t[i] * n + k], 0);
      const y = mix(s.positions, 3, 1);
      if (!best || y > best.y) best = { y, vx: mix(s.flow, 2, 0), vz: mix(s.flow, 2, 1), churn: 1 - mix(s.colors, 3, 0), id, deep: y - m.groundHeight(map, x, z) };
    }
    return best;
  };
}

/** What's wrong along lines `[x, z]` → `[x, z]` from one water into another. `slope`: how far its surface may sink over a tenth of a cell. */
export function tears(see, lines, { slope = 0.1, least = 0.3 } = {}) {
  const out = [];
  for (const [[ax, az], [bx, bz]] of lines) {
    const n = Math.ceil(Math.hypot(bx - ax, bz - az) / 0.1);
    let last = null;
    for (let i = 0; i <= n; i++) {
      const [x, z] = [ax + ((bx - ax) * i) / n, az + ((bz - az) * i) / n];
      const here = see(x, z);
      const where = `at ${x.toFixed(1)}, ${z.toFixed(1)}`;
      if (!here || here.deep < 0) out.push(`dry ${where}`);
      else {
        if (here.deep < least) out.push(`only ${here.deep.toFixed(2)} deep ${where}`);
        if (last && Math.abs(here.y - last.y) > slope) out.push(`a step of ${(here.y - last.y).toFixed(2)} ${where}`);
        if (last && Math.hypot(here.vx - last.vx, here.vz - last.vz) > 0.09) out.push(`the current jumps by ${Math.hypot(here.vx - last.vx, here.vz - last.vz).toFixed(2)} ${where}`);
        if (last && Math.abs(here.churn - last.churn) > 0.16) out.push(`foam starts at once ${where}`);
      }
      last = here;
    }
  }
  return out;
}
