/** Builds a level from a saved map beside the server, which goes on answering meanwhile. Started by `maps.mjs`. */

import fs from "node:fs/promises";
import path from "node:path";
import { parentPort, workerData } from "node:worker_threads";
import { sceneRoots } from "../lib/glb.js";
import { exportMap, loadKit, parseMap, piecesOf } from "../lib/map/index.js";
import { readingOwn } from "../lib/map/ownpieces.js";
import { resolveProjectPath } from "./paths.mjs";

const { root, home, text, number } = workerData;
const APP = "tools/studio/";

/** The kit comes with Studio; everything else is the project's. */
const readFile = async (file) => {
  const full = file.startsWith(APP) ? path.join(home, ...file.slice(APP.length).split("/")) : (await resolveProjectPath(root, file, "read")).full;
  return new Uint8Array(await fs.readFile(full));
};

const map = parseMap(text);
const kit = await loadKit(readingOwn(readFile));
const { glb, level, levelText, problems } = await exportMap(map, { readFile, kit });
const out = { glb, levelText, problems, grid: level.grid, name: map.name, pieces: [], missing: piecesOf(map).filter((id) => !kit.piece(id)) };
if (number) numbered(out);
parentPort.postMessage(out, [out.glb.buffer]);

/**
 * Writes into each piece's objects which one of `out.pieces` they are. (The level only has their names, and those can be the
 * same for the second "stairs" and the first "stairs_2".)
 */
function numbered(out) {
  const { json, bin } = split(out.glb);
  const nodes = sceneRoots(json);
  /** The names of a model's outermost objects. */
  const parts = (id) => sceneRoots(kit.glb(id).json).map((n) => kit.glb(id).json.nodes[n].name ?? "");
  const known = map.pieces.filter((p) => kit.piece(p.piece));
  const total = known.reduce((sum, p) => sum + parts(p.piece).length, 0);
  // They stand together, in the map's order, before the boxes over blocked cells.
  const end = nodes.findIndex((n) => /^col_(map_)?\d+$/.test(json.nodes[n].name ?? ""));
  let at = (end < 0 ? nodes.length : end) - total;
  const copies = new Map();
  for (const piece of known) {
    const { name } = kit.piece(piece.piece);
    const n = (copies.get(name) ?? 0) + 1;
    copies.set(name, n);
    for (const part of parts(piece.piece)) {
      const node = json.nodes[nodes[at++]];
      // A room's copies are renamed at the front ("inn2_roof"), all others at the end ("crate_2").
      if (node && (kit.piece(piece.piece).interior || node.name?.startsWith(part))) node.extras = { ...node.extras, piece: out.pieces.length };
    }
    out.pieces.push(n > 1 ? `${name} ${n}` : name);
  }
  out.glb = join(json, bin);
}

function split(glb) {
  const view = new DataView(glb.buffer, glb.byteOffset, glb.byteLength);
  const length = view.getUint32(12, true);
  return { json: JSON.parse(new TextDecoder().decode(glb.subarray(20, 20 + length))), bin: glb.subarray(20 + length) };
}

function join(json, bin) {
  const text = new TextEncoder().encode(JSON.stringify(json));
  const length = Math.ceil(text.length / 4) * 4;
  const out = new Uint8Array(20 + length + bin.length).fill(0x20);
  const view = new DataView(out.buffer);
  [0x46546c67, 2, out.length, length, 0x4e4f534a].forEach((v, i) => view.setUint32(i * 4, v, true));
  out.set(text, 20);
  out.set(bin, 20 + length);
  return out;
}
