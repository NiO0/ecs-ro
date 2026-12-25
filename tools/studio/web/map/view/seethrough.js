/**
 * What hides the person walking around turns see-through, by the game's own rules (src/occlusion.rs): lines of sight run from
 * the camera to their feet, middle and head, and every object one of them passes through fades, whole. The land, water and
 * grass never do.
 *
 * The game counts the invisible blocks that keep people out of a house as well: a house and its block are two things in a row,
 * which leaves the house at 0.23 and not at 0.4. So they're counted here too.
 */

import * as THREE from "three";
import { blockBoxes } from "/lib/map/index.js";
import { SPRITE_SCALE } from "/lib/sprite.js";
import { placeOf } from "./things.js";

/** How solid the things that hide somebody stay, all of them together. */
const LEFT = 0.4;
/** Seconds to fade fully out or back in. */
const SECONDS = 0.2;
/** Heights on the person that should always be seen. */
const SIGHT = [0.3, 1.4, 2.6].map((h) => h * SPRITE_SCALE);
/** Objects flatter than this never hide anything. */
const LEAST = 0.3;
const LAND = ["floor_", "cliff", "water"];

/** Whether the way from `a` to `b` passes through a box. */
function passes(a, b, { min, max }) {
  let [enter, exit] = [0, 1];
  for (const axis of ["x", "y", "z"]) {
    const d = b[axis] - a[axis];
    if (Math.abs(d) < 1e-6) {
      if (a[axis] < min[axis] || a[axis] > max[axis]) return false;
      continue;
    }
    const [one, two] = [(min[axis] - a[axis]) / d, (max[axis] - a[axis]) / d];
    enter = Math.max(enter, Math.min(one, two));
    exit = Math.min(exit, Math.max(one, two));
    if (enter > exit) return false;
  }
  return true;
}

/** A model's objects that can fade: `{node, parts: indices, boxes}`. An object of several materials is several parts. */
function objectsOf(model) {
  if (model.objects) return model.objects;
  const byNode = new Map();
  model.parts.forEach((part, k) => {
    const { defines } = part.material.userData;
    if (part.water || defines?.SWAY || defines?.FALLS || LAND.some((start) => part.node.startsWith(start))) return;
    if (!part.geometry.boundingBox) part.geometry.computeBoundingBox();
    if (!byNode.has(part.node)) byNode.set(part.node, { node: part.node, parts: [], boxes: [] });
    const object = byNode.get(part.node);
    object.parts.push(k);
    const box = part.geometry.boundingBox.clone().applyMatrix4(part.matrix);
    if (box.max.y - box.min.y >= LEAST) object.boxes.push(box);
  });
  return (model.objects = [...byNode.values()]);
}

export class SeeThrough {
  /** @param {import("./view.js").MapView} view */
  constructor(view) {
    this.view = view;
    this.group = new THREE.Group();
    view.stage.scene.add(this.group);
    /** What's fading: by piece and object. */
    this.fading = new Map();
    const { map, grid } = view.live;
    this.blocks = blockBoxes(map, grid, Boolean(map.scenery)).filter((b) => b.high - b.low >= LEAST)
      .map((b) => new THREE.Box3(new THREE.Vector3(b.x, b.low, b.z), new THREE.Vector3(b.x + b.w, b.high, b.z + b.d)));
    this.getReady();
  }

  /** Drawn fences and walls: each stretch of them is an object of its own, as in the level. @returns {{key: string, meshes: THREE.Mesh[], boxes: THREE.Box3[]}[]} */
  get stretches() {
    if (this.ownStretches) return this.ownStretches;
    const found = new Map();
    for (const { id } of this.view.live.map.drawn ?? []) {
      for (const mesh of this.view.land.shown.get(`drawn ${id}`) ?? []) {
        const { defines } = mesh.material.userData;
        if (defines?.SWAY || defines?.FALLS) continue;
        const key = `drawn ${id} ${mesh.userData.stretch}`;
        if (!found.has(key)) found.set(key, { key, meshes: [], boxes: [] });
        if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
        const box = mesh.geometry.boundingBox.clone().applyMatrix4(mesh.matrixWorld);
        found.get(key).meshes.push(mesh);
        if (box.max.y - box.min.y >= LEAST) found.get(key).boxes.push(box);
      }
    }
    return (this.ownStretches = [...found.values()]);
  }

  /** Has the graphics card make what it needs for all this in good time: the first house would stop the picture for a moment. */
  getReady() {
    const { live, models, stage: { renderer, rig, scene, targets, materials } } = this.view;
    const trial = new THREE.Scene();
    const seen = new Set();
    for (const kind of new Set(this.view.things.all.map((p) => p.piece))) {
      const model = models.models.get(kind);
      for (const { parts } of model ? objectsOf(model) : []) for (const { geometry, material } of parts.map((k) => model.parts[k])) {
        if (seen.has(material)) continue;
        seen.add(material);
        const mesh = new THREE.Mesh(geometry, materials.variant(material, "faded"));
        mesh.receiveShadow = true;
        trial.add(mesh);
      }
    }
    for (const { geometry, material } of this.stretches.flatMap((s) => s.meshes)) {
      if (seen.has(material)) continue;
      seen.add(material);
      const mesh = new THREE.Mesh(geometry, materials.variant(material, "faded"));
      mesh.receiveShadow = true;
      trial.add(mesh);
    }
    // What is made depends on where it's drawn to, and on the lights of the real scene.
    renderer.setRenderTarget(targets.solid);
    renderer.compileAsync(trial, rig.camera, scene).catch(() => {});
    renderer.setRenderTarget(null);
  }

  /** @param {number} dt seconds @param {THREE.Vector3 | null} feet of who shouldn't be hidden; null: of nobody, as in a room */
  frame(dt, feet) {
    this.fade(dt, feet && SIGHT.map((h) => new THREE.Vector3(feet.x, feet.y + h, feet.z)));
  }

  /**
   * @param {number} dt seconds @param {THREE.Vector3[] | null} sight places that should be seen @param {{left?: number, but?: string | null}} [o] `left`: how
   *   solid what hides them stays, all of it together; `but`: the key of what never fades, as it's what should be seen
   */
  fade(dt, sight, { left = LEFT, but = null } = {}) {
    const { things, models, live, stage, rig } = this.view;
    const eye = rig.camera.position;
    const hiding = new Set();
    let blocks = 0;
    if (sight) {
      const [x, z] = ["x", "z"].map((axis) => sight.reduce((sum, p) => sum + p[axis], 0) / sight.length);
      const spread = Math.max(...sight.map((p) => Math.hypot(p.x - x, p.z - z)));
      const reach = Math.hypot(x - eye.x, z - eye.z);
      const [wx, wz] = [(x - eye.x) / (reach || 1), (z - eye.z) / (reach || 1)];
      const from = new THREE.Vector3();
      blocks = but ? 0 : this.blocks.filter((box) => sight.some((point) => passes(eye, point, box))).length;
      const place = new THREE.Matrix4();
      for (const piece of things.all) {
        const [dx, dz] = [piece.x - eye.x, piece.z - eye.z];
        const model = models.models.get(piece.piece);
        if (!model || piece.hidden || (but && (`pieces ${piece.id}` === but || piece.by === but))) continue;
        // Far to the side of the way, or behind either end of it: most of them.
        const round = (Math.hypot(...model.size) + Math.hypot(model.min[0], model.min[2])) * piece.scale + spread;
        const along = dx * wx + dz * wz;
        if (Math.abs(dx * wz - dz * wx) > round || along < -round || along > reach + round) continue;
        placeOf(piece, live.rest(piece), place).invert();
        from.copy(eye).applyMatrix4(place);
        const targets = sight.map((point) => point.clone().applyMatrix4(place));
        for (const object of objectsOf(model)) if (object.boxes.some((box) => targets.some((t) => passes(from, t, box)))) {
          const key = `${piece.id} ${object.node}`;
          hiding.add(key);
          if (!this.fading.has(key)) this.begin(key, piece, model, object);
        }
      }
      for (const stretch of this.stretches) if (!(but && stretch.key.startsWith(`${but} `)) && stretch.boxes.some((box) => sight.some((point) => passes(eye, point, box)))) {
        hiding.add(stretch.key);
        if (!this.fading.has(stretch.key)) this.beginStretch(stretch);
      }
    }
    // They show through all of them as well as through a single one.
    const goal = 1 - (1 - left) ** (1 / Math.max(1, hiding.size + blocks));
    const step = ((1 - left) / SECONDS) * dt;
    const back = new Set();
    for (const [key, one] of this.fading) {
      const to = hiding.has(key) ? goal : 1;
      // Who walked into it sees it opened at once, without its roof coming back first.
      if (one.piece && things.opened.has(one.piece.id)) one.alpha = 1;
      one.alpha = one.alpha > to ? Math.max(to, one.alpha - step) : Math.min(to, one.alpha + step);
      if (one.alpha < 1) continue;
      this.fading.delete(key);
      one.meshes.forEach((m) => m.removeFromParent());
      if (one.stretch) {
        one.stretch.meshes.forEach((m) => (m.visible = true));
        continue;
      }
      things.faded.get(one.piece.id)?.delete(one.object);
      if (!things.faded.get(one.piece.id)?.size) things.faded.delete(one.piece.id);
      back.add(one.piece.piece);
    }
    things.redraw(back);
    if (this.fading.size) stage.wake();
  }

  /** Takes an object out of those drawn in one go, and draws it by itself. */
  begin(key, piece, model, object) {
    const { things, live } = this.view;
    const at = placeOf(piece, live.rest(piece));
    const one = { piece, object, alpha: 1, meshes: [] };
    for (const k of object.parts) {
      const part = model.parts[k];
      const mesh = this.faded(one, part.geometry, part.material);
      mesh.matrix.multiplyMatrices(at, part.matrix);
    }
    if (!things.faded.has(piece.id)) things.faded.set(piece.id, new Set());
    things.faded.get(piece.id).add(object);
    this.fading.set(key, one);
    things.redraw(new Set([piece.piece]));
  }
  /** The same for a part of a drawn wall. */
  beginStretch(stretch) {
    const one = { stretch, alpha: 1, meshes: [] };
    for (const mesh of stretch.meshes) {
      this.faded(one, mesh.geometry, mesh.material).matrix.copy(mesh.matrixWorld);
      mesh.visible = false;
    }
    this.fading.set(stretch.key, one);
  }
  faded(one, geometry, material) {
    const { materials } = this.view.stage;
    const mesh = new THREE.Mesh(geometry, materials.variant(material, "faded"));
    mesh.matrixAutoUpdate = false;
    mesh.matrixWorldNeedsUpdate = true;
    mesh.frustumCulled = false;
    mesh.userData.unpickable = true;
    // It goes on shading what's around it.
    mesh.castShadow = Boolean(material.userData.casts);
    if (mesh.castShadow) mesh.customDepthMaterial = materials.shadow(material);
    mesh.receiveShadow = true;
    mesh.onBeforeRender = (_, __, ___, ____, material) => (material.blendAlpha = one.alpha);
    this.group.add(mesh);
    one.meshes.push(mesh);
    return mesh;
  }

  dispose() {
    const { things } = this.view;
    const kinds = new Set([...this.fading.values()].filter((one) => one.piece).map((one) => one.piece.piece));
    for (const { stretch } of this.fading.values()) stretch?.meshes.forEach((m) => (m.visible = true));
    this.fading.clear();
    this.group.removeFromParent();
    things.faded.clear();
    things.redraw(kinds);
  }
}
