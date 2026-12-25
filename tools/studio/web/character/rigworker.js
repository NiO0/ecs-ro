/** Draws the rig's frames beside the page, so that it stays smooth. Takes `{id, spec}`, answers `{id, drawings}` a few at a time, then `{id, done}`. */
import { drawSpec } from "../../lib/character/rigdraw.js";

onmessage = ({ data: { id, spec } }) => {
  try {
    let batch = [];
    let last = performance.now();
    for (const drawing of drawSpec(spec)) {
      batch.push(drawing);
      if (performance.now() - last < 60) continue;
      postMessage({ id, drawings: batch });
      batch = [];
      last = performance.now();
    }
    postMessage({ id, drawings: batch, done: true });
  } catch (e) {
    postMessage({ id, error: e.message });
  }
};
