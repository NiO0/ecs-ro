/** Builds levels beside the page, so that it stays smooth: takes a map's text and gives its `.glb`, `.level.ron` and problems. */

import { exportMap, fetchFile, loadKit, parseMap } from "/lib/map/index.js";

let kit = null;

onmessage = async ({ data: { id, text, catalog, files, forget } }) => {
  // A piece of the person's own has another model: the next level is built with a kit that's read again.
  if (forget) return void (kit = null);
  try {
    kit ??= loadKit(fetchFile);
    const { glb, levelText, problems, stats } = await exportMap(parseMap(text), { readFile: async (path) => files?.[path] ?? fetchFile(path), kit: await kit, catalog });
    // Its own piece of memory, or handing it over would take something else with it.
    const bytes = glb.byteLength === glb.buffer.byteLength ? glb : glb.slice();
    postMessage({ id, glb: bytes, levelText, problems, stats }, [bytes.buffer]);
  } catch (e) {
    kit = null;
    postMessage({ id, error: e.message });
  }
};
