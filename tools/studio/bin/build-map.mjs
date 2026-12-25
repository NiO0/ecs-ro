#!/usr/bin/env node
/**
 * Builds a map from the command line, as the Map Builder's Export button does:
 *
 *     node tools/studio/bin/build-map.mjs greenhollow            art/maps/greenhollow.map.json -> assets/levels/greenhollow/
 *     node tools/studio/bin/build-map.mjs greenhollow --check    only says what's wrong with it
 *     node tools/studio/bin/build-map.mjs --all
 *
 * A level that wasn't built from a map (the ones made in Blender) is never overwritten. The files it replaces are kept
 * in `.studio/backups/` for a while. Ends with 1 if a map has errors; then nothing is written, unless `--anyway`.
 */

import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { exportMap, isBuilt, levelGlbPath, levelPath, mapPath, parseMap } from "../lib/map/index.js";
import { readingOwn } from "../lib/map/ownpieces.js";
import { Store } from "../server/store.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

/** @returns {Promise<{ok: boolean, lines: string[]}>} */
export async function buildMap(id, { root = ROOT, checkOnly = false, anyway = false, kit } = {}) {
  const readFile = readingOwn(async (file) => new Uint8Array(await fs.readFile(path.join(root, file))));
  const missing = (e) => {
    if (e.code === "ENOENT") return null;
    throw e;
  };
  const start = performance.now();
  const source = await fs.readFile(path.join(root, mapPath(id)), "utf8").catch(missing);
  if (source === null) return { ok: false, lines: [`There is no ${mapPath(id)}.`] };
  const old = await fs.readFile(path.join(root, levelPath(id)), "utf8").catch(missing);
  if (old !== null && !isBuilt(old)) return { ok: false, lines: [`${levelPath(id)} wasn't made from a map, so it stays as it is. Give the map another id.`] };

  const map = parseMap(source);
  if (map.id !== id) return { ok: false, lines: [`${mapPath(id)} says its id is "${map.id}"; the two must match.`] };
  const { glb, levelText, problems, stats } = await exportMap(map, { readFile, kit });
  const lines = problems.map((p) => `  ${p.severity === "error" ? "ERROR" : "warning"}  ${p.message}  (${p.where}${p.cell ? ` at ${p.cell.join(", ")}` : ""})`);
  const broken = problems.some((p) => p.severity === "error");
  if (!checkOnly && (!broken || anyway)) {
    const store = new Store(await fs.realpath(root));
    await store.change([
      { path: levelGlbPath(id), bytes: Buffer.from(glb), force: true },
      { path: levelPath(id), bytes: Buffer.from(levelText, "utf8"), force: true },
    ]);
    await store.pruning;
  }
  const size = `${Math.round(stats.triangles / 1000)}k triangles, ${stats.objects} objects, ${(stats.bytes / 1e6).toFixed(1)} MB`;
  const what = checkOnly ? "checked" : broken && !anyway ? "not written, because of the errors" : `written to ${path.posix.dirname(levelPath(id))}/`;
  lines.unshift(`${id}: ${size}, ${what} (${Math.round(performance.now() - start)} ms)`);
  return { ok: !broken, lines };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const words = process.argv.slice(2);
  const flags = new Set(words.filter((w) => w.startsWith("--")));
  let ids = words.filter((w) => !w.startsWith("--"));
  if (flags.has("--all")) {
    const files = await fs.readdir(path.join(ROOT, "art/maps")).catch(() => []);
    ids = files.filter((f) => f.endsWith(".map.json")).map((f) => f.slice(0, -".map.json".length));
  }
  if (!ids.length) {
    console.log("Which map? node tools/studio/bin/build-map.mjs <id> [--check] [--anyway], or --all");
    process.exit(1);
  }
  for (const id of ids) {
    const { ok, lines } = await buildMap(id, { checkOnly: flags.has("--check"), anyway: flags.has("--anyway") });
    console.log(lines.join("\n"));
    if (!ok) process.exitCode = 1;
  }
}
