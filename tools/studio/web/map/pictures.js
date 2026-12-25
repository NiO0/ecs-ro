/** Pictures of maps for the start page: taken once in a view nobody sees, then kept in this browser until the file changes. */

import { h } from "/shared/ui.js";
import { MapDoc } from "./document.js";
import { withStore } from "./recovery.js";
import { MapView } from "./view/view.js";

export const SHOT = [576, 360];
/** Another number when maps begin to look different here, so that old pictures aren't used any more. */
const LOOK = 2;

/** Takes a picture of the whole map in a view that's open. @returns {Promise<Blob>} */
export async function photograph(view, { pitch = 44, room = 1.02 } = {}) {
  const { rig, map, stage } = view;
  const { min: [x0, z0], size: [w, d] } = map.grid;
  rig.setMode("build");
  Object.assign(rig.goal, { yaw: 0, pitch });
  rig.frame({ x0, z0, x1: x0 + w, z1: z0 + d }, { room });
  rig.jump();
  await view.ready();
  // People's pictures come a moment later than the rest.
  for (let i = 0; i < 30 && [...view.actors.sheets.values()].some((s) => s === null); i++) await new Promise((r) => setTimeout(r, 50));
  rig.update(0);
  view.actors.frame(0);
  if (view.live.owes) view.settle();
  return stage.snapshot(...SHOT);
}

/** Takes and remembers pictures, one after the other. */
export class Photographer {
  constructor(catalog) {
    this.catalog = catalog;
    this.last = Promise.resolve();
    this.urls = [];
  }

  /** @param {string} path a map or level @param {string} version changes when its files do @returns {Promise<string>} for an `img` */
  async of(path, version) {
    const key = `${path}|${LOOK}|${version}`;
    const kept = await withStore("pictures", "readonly", (s) => s.get(key)).catch(() => null);
    const blob = kept ?? (await this.take(path, key));
    const url = URL.createObjectURL(blob);
    this.urls.push(url);
    return url;
  }

  /** Pieces that have another model now. */
  forget(ids) {
    this.view?.models?.forget(ids);
  }

  take(path, key) {
    const job = this.last.then(async () => {
      if (this.closed) throw new Error("The page is gone.");
      if (!this.view) {
        this.host = h("div", { "aria-hidden": "true", style: { position: "fixed", left: "-4000px", top: "0", width: `${SHOT[0]}px`, height: `${SHOT[1]}px` } });
        document.body.append(this.host);
        this.view = new MapView(this.host);
      }
      const doc = await MapDoc.glance(path);
      this.view.open(doc.live, { scenery: doc.scenery });
      this.view.refreshLevel(this.catalog);
      const blob = await photograph(this.view);
      await withStore("pictures", "readwrite", (s) => {
        // The older ones of the same map aren't needed any more.
        s.delete(IDBKeyRange.bound(`${path}|`, `${path}|\uffff`));
        return s.put(blob, key);
      }).catch(() => {});
      return blob;
    });
    this.last = job.catch(() => {});
    return job;
  }

  close() {
    this.closed = true;
    this.view?.dispose();
    this.host?.remove();
    this.urls.forEach((u) => URL.revokeObjectURL(u));
  }
}
