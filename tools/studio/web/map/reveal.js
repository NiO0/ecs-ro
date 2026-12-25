/**
 * Shows a thing that stands inside or behind others, such as a bush under a roof that Problems is about: what hides it turns see-through, by the
 * same means as while walking around, until something else is chosen.
 */

import * as THREE from "three";
import { boxOf, find, kindOf } from "./items.js";
import { SeeThrough } from "./view/seethrough.js";

/** How solid what hides it stays, all of it together. */
const LEFT = 0.22;
/** Of longer things only the place that's meant has to be seen. */
const LONG = 8;

export class Reveal {
  constructor(editor) {
    this.editor = editor;
    /** The key of what's shown. */
    this.key = null;
    this.cell = null;
    this.see = null;
    this.eye = "";
    editor.on("select", () => this.key && !editor.selection.has(this.key) && this.end());
    editor.on("edit", ({ changes }) => {
      if (!this.see || !changes) return;
      // Its parts are drawn anew, or what hides it has been moved: that begins again from what's there now.
      const { fading } = this.see;
      const { all } = editor.view.things;
      if (changes.all || changes.drawn || [...fading.values()].some(({ piece, at }) => piece && !all.some((p) => p.id === piece.id && placeSign(p) === at))) this.again();
    });
    editor.view.stage.onFrame((dt) => this.frame(dt));
  }

  /** @param {string} key @param {[number, number]} [cell] the place on it that's meant */
  show(key, cell = null) {
    if (this.key !== key) this.stop();
    this.key = key;
    this.cell = cell;
    this.editor.view.stage.wake();
  }
  /** What hid it comes back. */
  end() {
    this.key = null;
    this.editor.view.stage.wake();
  }
  /** At once, as before something else makes things see-through. */
  stop() {
    this.key = null;
    this.see?.dispose();
    this.see = null;
  }
  again() {
    const { key, cell } = this;
    this.stop();
    if (key && find(this.editor.map, key)) this.show(key, cell);
  }

  /** Places on the thing that should be seen. */
  points() {
    const { map, kit, view } = this.editor;
    let box = boxOf(map, kit, this.key);
    if (!box) return null;
    const { cell } = this;
    if (cell && Math.max(box.x1 - box.x0, box.z1 - box.z0) > LONG) box = { x0: cell[0], x1: cell[0] + 1, z0: cell[1], z1: cell[1] + 1 };
    const [x, z] = [(box.x0 + box.x1) / 2, (box.z0 + box.z1) / 2];
    const piece = kindOf(this.key) === "pieces" ? find(map, this.key) : null;
    const y = piece ? view.live.rest(piece) : view.heightAt(x, z);
    const high = piece ? Math.max(0.4, (kit.piece(piece.piece)?.size?.[1] ?? 1) * piece.scale) : 1.4;
    const [w, d] = [(box.x1 - box.x0) * 0.3, (box.z1 - box.z0) * 0.3];
    return [0.15, 0.85].flatMap((h) => [[0, 0], [-w, -d], [w, -d], [-w, d], [w, d]].map(([dx, dz]) => new THREE.Vector3(x + dx, y + high * h, z + dz)));
  }

  frame(dt) {
    const { editor, key } = this;
    const { view } = editor;
    if (editor.walking) return void (this.see && this.stop());
    if (!key && !this.see) return;
    // On its way there the view passes over much that has nothing to do with it.
    const { x, z, yaw, pitch, height } = view.rig.now;
    const eye = [x, z, yaw, pitch, height].map((v) => v.toFixed(2)).join();
    const still = eye === this.eye;
    this.eye = eye;
    if (key && !this.see) {
      if (!still) return;
      this.see = new SeeThrough(view);
    }
    const points = key && this.points();
    this.see.fade(dt, points, { left: LEFT, but: key });
    for (const one of this.see.fading.values()) if (one.piece) one.at ??= placeSign(one.piece);
    if (!key && !this.see.fading.size) this.stop();
  }
}
const placeSign = (p) => [p.piece, p.x, p.y, p.z, p.yaw, p.scale, p.hidden].join();
