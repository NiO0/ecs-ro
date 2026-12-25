/** Walls, fences and gates where raised paths run: what they stand on, and what's said when they don't fit. */
import assert from "node:assert/strict";
import test from "node:test";
import * as m from "../lib/map/index.js";
import { readFile, theKit } from "./map-kit.mjs";

const field = () => m.newMap({ id: "field", size: [40, 32], border: 4 });
const path = (map, x, high = 1.5, width = 3) => m.addRaised(map, { points: [{ x, z: 10, y: high }, { x, z: -10, y: high }], width }).raised;
const put = (map, piece, x, z = 0, yaw = 0) => m.addPiece(map, { piece, x, z, yaw }).piece;
const rest = (map, kit, piece) => m.restHeight(map, kit, piece);
/** What Problems says about the pieces. */
const said = (map, kit) => m.checkMap(map, kit, new m.WalkGrid(map, kit)).filter((p) => p.where.startsWith("pieces:"));

async function ready(...ids) {
  const kit = await theKit();
  await kit.need(ids);
  return kit;
}

test("a gate over a raised path stands on the ground, whichever came first, and people walk through", async () => {
  const kit = await ready("castle_wall_gate", "gatehouse_open", "stone_arch", "palisade_gate");
  for (const [id, high] of [["castle_wall_gate", 1.5], ["castle_wall_gate", 2], ["gatehouse_open", 1.5], ["stone_arch", 1.5], ["palisade_gate", 1]]) {
    for (const first of ["gate", "path"]) {
      const map = field();
      if (first === "path") path(map, 0.5, high);
      const gate = put(map, id, 0.5);
      if (first === "gate") path(map, 0.5, high);
      assert.equal(rest(map, kit, gate), 0, `${id}, ${first} first`);
      const grid = new m.WalkGrid(map, kit);
      assert.ok(grid.leads([0, 7], [0, -7], 16), `${id}: no way through`);
      assert.deepEqual(m.checkMap(map, kit, grid), []);
    }
  }
  // The same with the path from west to east.
  const map = field();
  m.addRaised(map, { points: [{ x: -10, z: 0.5, y: 1.5 }, { x: 10, z: 0.5, y: 1.5 }], width: 3 });
  assert.equal(rest(map, kit, put(map, "castle_wall_gate", 0, 0.5, 90)), 0);
});

test("a gate on a causeway made with the ground brush stands beside it as well", async () => {
  const kit = await ready("castle_wall_gate");
  const map = field();
  m.setWhere(map, (x) => Math.abs(x - 0.5) - 1.5, 1.5);
  assert.equal(rest(map, kit, put(map, "castle_wall_gate", 0.5)), 0);
  // On a gentle slope it stands as it always did: at its middle.
  const slope = field();
  slope.heights = slope.heights.map((_, i) => (Math.floor(i / 4) % m.area(slope).w) * 0.1 + (i & 1) * 0.1);
  const gate = put(slope, "castle_wall_gate", 0.5);
  assert.equal(rest(slope, kit, gate), m.groundHeight(slope, 0.5, 0));
});

test("what stands wholly on a platform belongs up there", async () => {
  const kit = await ready("castle_wall_gate", "gatehouse_open");
  const map = field();
  path(map, 0, 1.5, 12);
  for (const id of ["castle_wall_gate", "gatehouse_open", "castle_wall_4", "castle_wall_2", "tower_red", "fence_4", "ruin_arch"]) assert.equal(rest(map, kit, put(map, id, 0)), 1.5, id);
});

test("a wall that a path crosses keeps its height, however it's put together", async () => {
  const kit = await ready("castle_wall_4");
  for (const [id, long] of [["castle_wall_2", 2], ["castle_wall_4", 4], ["castle_wall_8", 8], ["castle_wall_low_4", 4]]) {
    const map = field();
    path(map, 0.5);
    const row = Array.from({ length: Math.ceil(16 / long) }, (_, i) => put(map, id, -8 + long / 2 + i * long));
    assert.deepEqual(row.map((p) => rest(map, kit, p)), row.map(() => 0), id);
  }
  // Along the path, on its edge, it stands on it.
  const map = field();
  path(map, 0.5);
  assert.equal(rest(map, kit, put(map, "castle_wall_4", 0, 0, 90)), 1.5);
});

test("fences and low gates on a path stand on it, not inside it", async () => {
  const kit = await ready("fence_4");
  const map = field();
  path(map, 0.5);
  assert.equal(rest(map, kit, put(map, "fence_8", -0.5, 0, 90)), 1.5, "along its edge");
  assert.equal(rest(map, kit, put(map, "fence_gate", 0.5, 3.5)), 1.5, "a garden gate across it");
  assert.equal(rest(map, kit, put(map, "fence_2", 1, -4.5)), 1.5, "a piece of fence across it");
  assert.equal(rest(map, kit, put(map, "fence_8", -5, 3.5)), 0, "a long one that only reaches the path");
  assert.equal(rest(map, kit, put(map, "low_wall_4", 5, 3.5)), 0, "one beside it");
  assert.deepEqual(said(map, kit), []);
});

test("Problems says when a path is too high for a gate", async () => {
  const kit = await ready("castle_wall_gate", "village_gate");
  const map = field();
  const raised = path(map, 0.5, 3);
  raised.name = "Castle road";
  put(map, "castle_wall_gate", 0.5);
  const [problem, ...more] = said(map, kit);
  assert.equal(more.length, 0);
  assert.match(problem.message, /^Castle road is too high for Castle wall with a gate: .* Make it 0\.9 lower$/);
  assert.deepEqual(problem.cell.map((v) => Math.abs(v) < 3), [true, true]);
  // As much lower as it says, and it fits.
  m.updateRaised(map, raised.id, { points: raised.points.map((p) => ({ ...p, y: 2.1 })) });
  assert.deepEqual(said(map, kit), []);
});

test("Problems says when a wall or castle piece hangs in the air", async () => {
  const kit = await ready("castle_wall_8");
  const map = field();
  m.setWhere(map, (x, z) => z, 2);
  put(map, "castle_wall_8", 0, -1, 90); // its middle just on the hill, half of it before the cliff
  put(map, "tower_red", 10, -1);
  put(map, "castle_wall_8", -12, -4); // these stand well
  put(map, "castle_wall_8", -12, 4);
  put(map, "fence_4", 6, -0.5);
  const list = said(map, kit);
  assert.deepEqual(list.map((p) => p.where), ["pieces:p1", "pieces:p2"]);
  for (const { message } of list) assert.match(message, /hangs in the air: the ground there is 2 lower$/);
  // On a path that is too narrow for it.
  const other = field();
  path(other, 0.5, 1.5, 5);
  put(other, "low_wall_8", 0.5);
  assert.match(said(other, kit)[0]?.message ?? "", /over the side of the raised path and hangs in the air/);
  // A tower that is wider than the path stands on the ground instead.
  const third = field();
  path(third, 0.5);
  assert.equal(rest(third, kit, put(third, "tower_tall", 0.5)), 0);
  assert.deepEqual(said(third, kit), []);
});

test("the page's copy agrees while a path is drawn through a gate", async () => {
  const kit = await ready("castle_wall_gate", "castle_wall_4", "fence_4");
  const map = field();
  const pieces = [put(map, "castle_wall_gate", 0.5), put(map, "castle_wall_4", 6.5), put(map, "fence_4", 1, 4.5)];
  const live = await m.openLive(map, { kit, readFile });
  live.everything();
  const { raised, dirty } = m.addRaised(map, { points: [{ x: 0.5, z: 10, y: 1.5 }, { x: 0.5, z: 3, y: 1.5 }], width: 3 });
  live.apply(dirty);
  for (const [z, high] of [[-2, 1.5], [-10, 1.5], [-10, 2.5]]) {
    const changes = live.apply(m.updateRaised(map, raised.id, { points: [{ x: 0.5, z: 10, y: high }, { x: 0.5, z, y: high }] }));
    assert.ok(changes.rest, "pieces aren't asked again");
    const fresh = m.parseMap(m.stringifyMap(map));
    assert.deepEqual(pieces.map((p) => live.rest(p)), fresh.pieces.map((p) => m.restHeight(fresh, kit, p)));
    assert.equal(live.rest(pieces[0]), 0);
    assert.deepEqual([...live.grid.why], [...new m.WalkGrid(fresh, kit).why]);
  }
});
