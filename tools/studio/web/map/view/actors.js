/**
 * People, monsters, warps and lights: what a level adds to its scenery. Sprites stand upright and turn to the camera as in the
 * game; they're put together anew for every frame, which costs next to nothing for the few hundred a level has.
 */

import * as THREE from "three";
import { SPRITE_SCALE, compose, viewDirection } from "/lib/sprite.js";
import { loadCharacter } from "/shared/spritepreview.js";

const HEAD_FORWARD = { body: 0, head: 0.02, weapon: 0.03 };
const WARP_RINGS = [[0.04, 1, 1.6], [0.3, 0.8, -2.3], [0.6, 0.55, 3.1]];

export class Actors {
  /** @param {import("./stage.js").Stage} stage */
  constructor(stage) {
    this.stage = stage;
    this.group = new THREE.Group();
    this.group.matrixAutoUpdate = false;
    stage.scene.add(this.group);
    /** name of a source → list of who's there: `{who, x, y, z, facing, animation, time?, thing, shadow, tint}`; `shadow` is its radius for a figure at full size, as the game counts it */
    this.lists = new Map();
    this.sheets = new Map();
    this.batches = new Map();
    this.warps = [];
    this.shadows = this.instanced(new THREE.PlaneGeometry(2, 2).rotateX(-Math.PI / 2), stage.materials.glow([0, 0, 0.05], 0.55, { radial: true, shade: true }));
    this.shadows.renderOrder = 1;
    this.pools = this.instanced(new THREE.PlaneGeometry(1.6, 1.6).rotateX(-Math.PI / 2), stage.materials.glow([0.35, 0.65, 1].map((v) => v ** 2.2 * 1.6), 0.9, { radial: true }));
    this.rings = this.instanced(new THREE.RingGeometry(0.36, 0.46, 6, 1).rotateX(-Math.PI / 2), stage.materials.glow([1.4, 2.2, 3.2], 0.55));
    for (const mesh of [this.pools, this.rings]) mesh.renderOrder = 2;
    this.stop = stage.onFrame((dt) => this.frame(dt));
    this.clock = 0;
  }

  dispose() {
    this.stop();
    this.group.removeFromParent();
  }

  instanced(geometry, material) {
    const mesh = new THREE.InstancedMesh(geometry, material, 512);
    mesh.count = 0;
    mesh.frustumCulled = false;
    mesh.matrixAutoUpdate = false;
    mesh.userData.unpickable = true;
    this.group.add(mesh);
    return mesh;
  }

  /** @param {string} name @param {object[]} list */
  set(name, list) {
    this.lists.set(name, list);
    this.stage.wake();
  }

  /** @param {{x: number, y: number, z: number, thing: any}[]} warps middles of cells */
  setWarps(warps) {
    this.warps = warps;
    this.stage.wake();
  }

  /** The loaded sheets of someone, or null for now. */
  character(who) {
    if (!who?.body) return null;
    const key = `${who.body}|${who.head ?? ""}|${who.hair ?? 0}`;
    if (!this.sheets.has(key)) {
      this.sheets.set(key, null);
      loadCharacter(who).then((c) => (this.sheets.set(key, c), this.stage.wake()), (e) => console.warn(e.message));
    }
    return this.sheets.get(key);
  }

  /** Asks for new pictures: files have changed. */
  forget() {
    this.sheets.clear();
  }

  batch(sheet) {
    let batch = this.batches.get(sheet.image);
    if (!batch) {
      const texture = new THREE.Texture(sheet.image);
      Object.assign(texture, { flipY: false, colorSpace: THREE.SRGBColorSpace, magFilter: THREE.NearestFilter, minFilter: THREE.LinearMipmapLinearFilter, generateMipmaps: true, needsUpdate: true });
      const geometry = new THREE.BufferGeometry();
      const mesh = new THREE.Mesh(geometry, this.stage.materials.sprite({ value: texture }));
      mesh.matrixAutoUpdate = false;
      this.stage.prepare(mesh, { shadow: false });
      batch = { mesh, quads: [], things: [], size: [sheet.image.naturalWidth ?? sheet.image.width, sheet.image.naturalHeight ?? sheet.image.height], capacity: 0 };
      mesh.userData.picks = (i) => batch.things[i] ?? null;
      mesh.userData.pickCount = () => batch.quads.length;
      this.group.add(mesh);
      this.batches.set(sheet.image, batch);
    }
    return batch;
  }

  frame(dt) {
    this.clock += dt;
    const { rig } = this.stage;
    const e = rig.camera.matrixWorld.elements;
    const right = [e[0], e[1], e[2]];
    const back = [e[8], e[9], e[10]];
    const level = Math.hypot(back[0], back[2]);
    const flat = rig.mode === "top";
    const toward = level > 1e-3 ? [back[0] / level, 0, back[2] / level] : [0, 0, 1];
    const up = this.stage.figureUp();
    const yaw = (rig.now.yaw % 360) + 360;
    for (const batch of this.batches.values()) batch.quads.length = 0;
    const at = new THREE.Matrix4();
    let shadows = 0;
    for (const list of this.lists.values()) {
      for (const actor of list) {
        const character = this.character(actor.who);
        if (!character) continue;
        const animation = actor.animation ?? "idle";
        const { fps = 8 } = character.body.resolve(animation) ?? {};
        // Not all in step: a crowd that breathes as one looks odd.
        const time = actor.time ?? this.clock + (actor.x * 7 + actor.z * 3) * 0.13;
        const frame = Math.floor(Math.max(0, time) * fps) % character.body.frameCount(animation);
        const layers = compose({ ...character, animation, frame, view: viewDirection(actor.facing ?? "S", yaw) });
        const lift = flat ? 0.06 : 0;
        for (const { part, sheet, frame: f, mirrored, left, top, width, height } of layers) {
          const batch = this.batch(sheet);
          const near = HEAD_FORWARD[part] ?? 0;
          batch.quads.push({ x: actor.x + toward[0] * near, y: actor.y + lift + (flat ? near : 0), z: actor.z + toward[2] * near, left, right: left + width, top: -top, bottom: -top - height, f, mirrored, thing: actor.thing });
        }
        if (actor.shadow && !flat && shadows < 512) {
          const radius = actor.shadow * SPRITE_SCALE;
          at.makeScale(radius, 1, radius).setPosition(actor.x, actor.y + 0.02, actor.z);
          this.shadows.setMatrixAt(shadows++, at);
        }
      }
    }
    this.shadows.count = shadows;
    this.shadows.instanceMatrix.needsUpdate = true;
    for (const batch of this.batches.values()) this.fill(batch, right, up);

    let n = 0;
    this.warps.slice(0, 170).forEach((warp, i) => {
      at.identity().setPosition(warp.x, warp.y + 0.03, warp.z);
      this.pools.setMatrixAt(i, at);
      for (const [height, scale, speed] of WARP_RINGS) {
        at.makeRotationY(this.clock * speed).scale(new THREE.Vector3(scale, 1, scale)).setPosition(warp.x, warp.y + height + 0.02, warp.z);
        this.rings.setMatrixAt(n++, at);
      }
    });
    this.pools.count = Math.min(170, this.warps.length);
    this.rings.count = n;
    this.pools.instanceMatrix.needsUpdate = this.rings.instanceMatrix.needsUpdate = true;
  }

  fill(batch, right, up) {
    const { mesh, quads, size } = batch;
    mesh.visible = quads.length > 0;
    batch.things = quads.map((q) => q.thing);
    if (!quads.length) return;
    if (batch.capacity < quads.length) {
      batch.capacity = Math.ceil(quads.length * 1.5) + 4;
      const n = batch.capacity * 4;
      const geometry = new THREE.BufferGeometry();
      const add = (name, per) => geometry.setAttribute(name, new THREE.BufferAttribute(new Float32Array(n * per), per).setUsage(THREE.DynamicDrawUsage));
      for (const [name, per] of [["position", 3], ["normal", 3], ["uv", 2], ["pick", 1]]) add(name, per);
      for (let i = 0; i < n; i++) geometry.attributes.normal.setXYZ(i, 0, 1, 0);
      const indices = new Uint32Array(batch.capacity * 6);
      for (let q = 0; q < batch.capacity; q++) indices.set([0, 1, 2, 0, 2, 3].map((k) => q * 4 + k), q * 6);
      geometry.setIndex(new THREE.BufferAttribute(indices, 1));
      mesh.geometry.dispose();
      mesh.geometry = geometry;
    }
    const { position, uv, pick } = mesh.geometry.attributes;
    quads.forEach((q, i) => {
      let [u0, u1] = [q.f.x / size[0], (q.f.x + q.f.w) / size[0]];
      if (q.mirrored) [u0, u1] = [u1, u0];
      const [v0, v1] = [q.f.y / size[1], (q.f.y + q.f.h) / size[1]];
      [[q.left, q.bottom, u0, v1], [q.right, q.bottom, u1, v1], [q.right, q.top, u1, v0], [q.left, q.top, u0, v0]].forEach(([r, u, tu, tv], k) => {
        position.setXYZ(i * 4 + k, q.x + right[0] * r + up[0] * u, q.y + right[1] * r + up[1] * u, q.z + right[2] * r + up[2] * u);
        uv.setXY(i * 4 + k, tu, tv);
        pick.setX(i * 4 + k, i);
      });
    });
    position.needsUpdate = uv.needsUpdate = pick.needsUpdate = true;
    mesh.geometry.setDrawRange(0, quads.length * 6);
  }

  /** Meshes of someone alone, for the line drawn round them. */
  copies(same) {
    const out = [];
    for (const { mesh, things } of this.batches.values()) {
      things.forEach((thing, i) => {
        if (!thing || !same(thing)) return;
        // The same points, so that the line moves along with the sprite.
        const geometry = new THREE.BufferGeometry();
        for (const [name, values] of Object.entries(mesh.geometry.attributes)) geometry.setAttribute(name, values);
        geometry.setIndex(mesh.geometry.index);
        geometry.setDrawRange(i * 6, 6);
        const copy = new THREE.Mesh(geometry, mesh.material);
        copy.frustumCulled = false;
        copy.matrixAutoUpdate = false;
        out.push(copy);
      });
    }
    return out;
  }
}
