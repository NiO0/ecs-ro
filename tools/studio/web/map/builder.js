/** Asks the worker to build levels. */

let worker = null;
let next = 1;
const waiting = new Map();

function start() {
  worker = new Worker(new URL("buildworker.js", import.meta.url), { type: "module", name: "build" });
  worker.onmessage = ({ data }) => {
    const { resolve, reject } = waiting.get(data.id) ?? {};
    waiting.delete(data.id);
    if (data.error) reject?.(new Error(data.error));
    else resolve?.(data);
  };
  worker.onerror = (e) => {
    for (const { reject } of waiting.values()) reject(new Error(e.message || "The part that builds levels didn't start."));
    waiting.clear();
    worker = null;
  };
}

/** The kit has changed: whatever is asked for from now on is built with the new one. */
export const forgetKit = () => worker?.postMessage({ forget: true });

/**
 * @param {string} text a map's file
 * @param {object | null} catalog the studio's, for checking what the level refers to
 * @param {Record<string, Uint8Array> | null} [files] some it needs that aren't on the disk yet
 * @returns {Promise<{glb: Uint8Array, levelText: string, problems: object[], stats: {triangles: number, objects: number, materials: number, bytes: number}}>}
 */
export function build(text, catalog, files = null) {
  if (!worker) start();
  const id = next++;
  return new Promise((resolve, reject) => {
    waiting.set(id, { resolve, reject });
    worker.postMessage({ id, text, catalog: catalog ?? undefined, files });
  });
}
