/** Whether two built `.glb` files say the same. Browsers pack pictures a little differently, so equal levels needn't have equal bytes. */

import { decodePng } from "/lib/png.js";

const equal = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);

function open(glb) {
  const view = new DataView(glb.buffer, glb.byteOffset, glb.byteLength);
  const length = view.getUint32(12, true);
  const json = JSON.parse(new TextDecoder().decode(glb.subarray(20, 20 + length)));
  const start = 20 + length + 8;
  const pictures = new Set((json.images ?? []).map((image) => image.bufferView));
  const parts = (json.bufferViews ?? []).map(({ byteOffset = 0, byteLength }) => glb.subarray(start + byteOffset, start + byteOffset + byteLength));
  // Where each part begins, and how long a packed picture is, is all that may differ.
  const rest = JSON.stringify({ ...json, buffers: null, bufferViews: (json.bufferViews ?? []).map(({ byteOffset, byteLength, ...more }, i) => ({ ...more, length: pictures.has(i) ? 0 : byteLength })) });
  return { parts, pictures, rest };
}

/** @param {Uint8Array} one @param {Uint8Array} other @returns {Promise<boolean>} */
export async function sameLevel(one, other) {
  if (equal(one, other)) return true;
  const [a, b] = [open(one), open(other)];
  if (a.rest !== b.rest) return false;
  for (let i = 0; i < a.parts.length; i++) {
    if (equal(a.parts[i], b.parts[i])) continue;
    if (!a.pictures.has(i)) return false;
    const [p, q] = await Promise.all([a.parts[i], b.parts[i]].map((bytes) => decodePng(bytes)));
    if (p.width !== q.width || !equal(p.data, q.data)) return false;
  }
  return true;
}
