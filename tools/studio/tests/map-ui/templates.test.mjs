/** Every way a new map can begin is complete and without faults, in every size. */

import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test, { before } from "node:test";
import { registerHooks } from "node:module";
import { pathToFileURL } from "node:url";
import { WalkGrid, checkMap, loadKit, parseMap, stringifyMap } from "../../lib/map/index.js";
import { ROOT } from "../helpers.mjs";

// The page's addresses, for Node.
registerHooks({ resolve: (what, context, next) => next(what.startsWith("/lib/") ? pathToFileURL(path.join(ROOT, "tools/studio", what)).href : what, context) });

let kit, TEMPLATES, fromTemplate;
before(async () => {
  kit = await loadKit(async (file) => new Uint8Array(await fs.readFile(path.join(ROOT, file))));
  ({ TEMPLATES, fromTemplate } = await import("../../web/map/templates.js"));
  await kit.need(kit.catalog.pieces.filter((p) => p.floor).map((p) => p.id));
});

for (const id of ["meadow", "valley", "plateau", "island", "town", "empty"]) {
  test(`${id}, small to huge`, () => {
    const t = TEMPLATES.find((x) => x.id === id);
    for (const size of [t.least, t.size, t.size.map((n) => 2 * Math.round(n * 0.75)), t.size.map((n) => 2 * Math.round(n * 1.1))]) {
      const map = fromTemplate(id, { id: "new_one", name: "New one", size }, kit);
      const what = `${id} of ${size.join(" x ")}`;
      assert.deepEqual([map.npcs, map.spawners, map.warps], [[], [], []], `${what}: people and monsters are for whoever makes the map`);
      const grid = new WalkGrid(map, kit);
      assert.deepEqual(checkMap(map, kit, grid).map((p) => `${p.severity}: ${p.message}`), [], what);
      assert.ok(grid.isFree(...map.player_spawn), `${what}: the player can stand at the start`);
      // Most of what's free can be walked to: the valley's upper terraces are a view.
      const reached = reach(grid, map);
      const free = map.grid.size[0] * map.grid.size[1] - blocked(grid, map);
      assert.ok(reached / free > 0.55, `${what}: ${Math.round((reached / free) * 100)}% of the free cells can be reached`);
      const text = stringifyMap(map);
      assert.equal(stringifyMap(parseMap(text)), text, what);
      assert.equal(stringifyMap(fromTemplate(id, { id: "new_one", name: "New one", size }, kit)), text, `${what}: always the same`);
    }
  });
}

test("another ground takes the grass's place", () => {
  const map = fromTemplate("empty", { id: "sands", name: "Sands", size: [20, 20], ground: "sand" }, kit);
  assert.deepEqual(map.grounds, ["sand"]);
});

const cells = (map) => {
  const { min: [x0, z0], size: [w, d] } = map.grid;
  return Array.from({ length: w * d }, (_, i) => [x0 + (i % w), z0 + Math.floor(i / w)]);
};
const blocked = (grid, map) => cells(map).filter(([x, z]) => !grid.isFree(x, z)).length;
function reach(grid, map) {
  const seen = new Set([String(map.player_spawn)]);
  const todo = [map.player_spawn];
  for (let at; (at = todo.pop()); ) {
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const next = [at[0] + dx, at[1] + dz];
      if (seen.has(String(next)) || !grid.passable(at[0], at[1], dx, dz)) continue;
      seen.add(String(next));
      todo.push(next);
    }
  }
  return seen.size;
}
