/**
 * Fences, walls, hedges and bridges as lines: which pieces it takes, and where. Everything lies on whole cells.
 *
 * A line is made of straight runs. Where one ends and turns, a corner piece stands in between (a post, a tower), if the family has one.
 */

/**
 * The id of the kit's piece a variant was made from, over as many steps as it took; else its own id. What goes by an id (a gate, a tower, which corner
 * a fence has) goes by this one, so that a variant can be used like its original.
 */
export function originOf(kit, id) {
  // A piece in between may be gone by now: then the last one that's known has to do.
  for (let n = 0; n < 20; n++) {
    const from = kit.piece(id)?.variantOf;
    if (!from || !kit.piece(from)) break;
    id = from;
  }
  return id;
}

/** Families' corner pieces. */
export const CORNERS = {
  fence: "fence_corner", palisade: "palisade_corner", castle_wall: "castle_wall_corner", castle_wall_low: "castle_wall_low_corner", low_wall: "low_wall_pillar", hedge: "hedge_1",
  hedge_roses_4: "hedge_1", hedge_violet_4: "hedge_1",
};

/** Castle walls run on through these: they stand on the wall's line, in its middle or where it turns. */
export const isTower = (kit, id) => originOf(kit, id).startsWith("tower_");
export const takesTowers = (kit, id) => /^castle_wall/.test(originOf(kit, id));

/** A tower's place, moved onto the middle of the castle wall it's near. @param {{x: number, z: number}} place on whole cells */
export function ontoWall(map, kit, { x, z }) {
  const best = { x: 1.8, z: 1.8 };
  const out = { x, z };
  for (const wall of map.pieces) {
    if (!takesTowers(kit, wall.piece) || wall.yaw % 90) continue;
    const half = (kit.piece(wall.piece)?.lay?.length ?? 2) / 2 + 2;
    // A wall along x says how far north the tower stands, one along z how far east; at a corner both do.
    const [across, along] = wall.yaw % 180 ? ["x", "z"] : ["z", "x"];
    const far = Math.abs({ x, z }[across] - wall[across]);
    if (far >= best[across] || Math.abs({ x, z }[along] - wall[along]) > half) continue;
    best[across] = far;
    out[across] = wall[across];
  }
  return out;
}

/**
 * What a piece makes lines of, or null if it doesn't.
 * @returns {{name: string, like: string, parts: object[], least: number, corner: object | null, across: number} | null} `like`: the kit's family it
 *   is a variant of, which says what goes with it; for the kit's own that's the `name`
 */
export function lineFamily(kit, id) {
  const info = kit.piece(id);
  if (!info?.lay) return null;
  const name = info.family ?? info.id;
  const origin = originOf(kit, id);
  const like = origin === id ? name : (kit.piece(origin)?.family ?? origin);
  if (!info.family && !CORNERS[like]) return null;
  const parts = kit.catalog.pieces.filter((p) => p.lay && (p.family === name || p.id === name)).sort((a, b) => b.lay.length - a.lay.length);
  const alongX = parts[0].lay.along === "x";
  return { name, like, parts, alongX, least: parts.at(-1).lay.length, corner: kit.piece(CORNERS[like]) ?? null, across: parts[0].cells[alongX ? 1 : 0] };
}

/**
 * The lengths that what's left of a wall can be laid of, best first: its own, then what looks nearest to it. Hedges with flowers come in one
 * length, and of a variant there may only be a long one.
 */
export function lengthsFor(kit, id) {
  const { name, like, parts } = lineFamily(kit, id);
  const plain = name === like ? [] : (lineFamily(kit, originOf(kit, id))?.parts ?? []);
  return [...parts, ...plain, ...(like.startsWith("hedge_") ? lineFamily(kit, "hedge_1").parts : [])];
}

const cellMiddle = (v, size) => (size % 2 ? Math.floor(v) + 0.5 : Math.round(v));

/** The straight pieces of a run, from (x, z) towards `way`, `length` cells long. */
function fillRun({ parts, alongX }, [x, z], [dx, dz], length) {
  const out = [];
  let at = 0;
  while (at < length) {
    const part = parts.find((p) => p.lay.length <= length - at);
    if (!part) break;
    const middle = at + part.lay.length / 2;
    out.push({ piece: part.id, x: x + dx * middle, z: z + dz * middle, yaw: (dx !== 0) === alongX ? 0 : 90 });
    at += part.lay.length;
  }
  return out;
}

/** How a corner is turned: as made, its arms point west and south. */
function cornerYaw(armA, armB) {
  const has = (x, z) => [armA, armB].some(([a, b]) => a === x && b === z);
  if (has(-1, 0) && has(0, 1)) return 0;
  if (has(0, 1) && has(1, 0)) return 90;
  if (has(1, 0) && has(0, -1)) return 180;
  return 270;
}

/**
 * A line being drawn: `start` where it was begun, `runs` those that are settled.
 * @typedef {{start: [number, number], runs: {way: [number, number], length: number}[]}} Line
 */

/** Where the next run of a line begins, and the middle of the corner before it. */
function endOf(family, { start, runs }) {
  const size = family.corner?.cells[0] ?? 0;
  if (!runs.length) return null;
  let [x, z] = firstPoint(family, start, runs[0].way);
  runs.forEach(({ way: [dx, dz], length }, i) => {
    // Between two runs lies the corner: half of it on, turn, half of it on.
    if (i > 0) [x, z] = [x + (dx * size) / 2, z + (dz * size) / 2];
    [x, z] = [x + dx * length, z + dz * length];
    [x, z] = [x + (dx * size) / 2, z + (dz * size) / 2];
  });
  return [x, z];
}

/** Where a first run begins, on the cells' edge. */
function firstPoint({ across }, [x, z], [dx]) {
  return dx ? [Math.round(x), cellMiddle(z, across)] : [cellMiddle(x, across), Math.round(z)];
}

/**
 * The run from the end of a line towards a point.
 * @param {Line} line @param {[number, number]} to
 * @returns {{way: [number, number], length: number}}
 */
export function nextRun(family, line, [tx, tz]) {
  const size = family.corner?.cells[0] ?? 0;
  const joint = endOf(family, line);
  const last = line.runs.at(-1)?.way;
  const from = joint ?? line.start;
  const [dx, dz] = [tx - from[0], tz - from[1]];
  // After a run only the ways to its sides are left (on, and it would be the same run).
  const alongX = last ? last[0] === 0 : Math.abs(dx) >= Math.abs(dz);
  const way = alongX ? [Math.sign(dx) || 1, 0] : [0, Math.sign(dz) || 1];
  const far = Math.abs(alongX ? dx : dz) - (joint ? size / 2 : 0);
  return { way, length: Math.max(1, Math.round(far / family.least)) * family.least };
}

/** The pieces of a line. @param {Line} line @returns {{piece: string, x: number, z: number, yaw: number}[]} */
export function lineOf(family, { start, runs }) {
  if (!runs.length) return [];
  const out = [];
  const half = (family.corner?.cells[0] ?? 0) / 2;
  let [x, z] = firstPoint(family, start, runs[0].way);
  runs.forEach(({ way, length }, i) => {
    const [dx, dz] = way;
    if (i > 0) {
      const [px, pz] = runs[i - 1].way;
      [x, z] = [x + px * half, z + pz * half];
      if (family.corner) out.push({ piece: family.corner.id, x, z, yaw: family.corner.id === "fence_corner" ? cornerYaw([-px + 0, -pz + 0], way) : 0 });
      [x, z] = [x + dx * half, z + dz * half];
    }
    out.push(...fillRun(family, [x, z], way, length));
    [x, z] = [x + dx * length, z + dz * length];
  });
  return out;
}

/** All the way round between two points, with a corner at each. */
export function roundOf(family, [ax, az], [bx, bz]) {
  if (!family.corner) return [];
  const size = family.corner.cells[0];
  const [x0, z0] = [cellMiddle(Math.min(ax, bx), size), cellMiddle(Math.min(az, bz), size)];
  const long = (v) => Math.max(1, Math.round((Math.abs(v) - size) / family.least)) * family.least + size;
  const [w, d] = [long(bx - ax), long(bz - az)];
  const [x1, z1] = [x0 + w, z0 + d];
  const half = size / 2;
  const corner = (x, z, armX, armZ) => ({ piece: family.corner.id, x, z, yaw: family.corner.id === "fence_corner" ? cornerYaw([armX, 0], [0, armZ]) : 0 });
  return [
    corner(x0, z0, 1, 1), corner(x1, z0, -1, 1), corner(x0, z1, 1, -1), corner(x1, z1, -1, -1),
    ...fillRun(family, [x0 + half, z0], [1, 0], w - size), ...fillRun(family, [x0 + half, z1], [1, 0], w - size),
    ...fillRun(family, [x0, z0 + half], [0, 1], d - size), ...fillRun(family, [x1, z0 + half], [0, 1], d - size),
  ];
}
