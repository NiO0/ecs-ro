/** The kit's pieces on the map. Pieces of a kind are drawn in one go (instances), so a wood costs little more than a tree. */

import * as THREE from "three";
import { sortOf } from "/lib/map/index.js";

const UP = new THREE.Vector3(0, 1, 0);
const RAD = Math.PI / 180;
const NOTHING = new THREE.Matrix4().makeScale(0, 0, 0);

/** Where a piece stands, as a matrix. */
export function placeOf({ x, z, yaw, scale }, y, into = new THREE.Matrix4()) {
  return into.compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromAxisAngle(UP, yaw * RAD), new THREE.Vector3(scale, scale, scale));
}

/** Bridges and stairs are walked on, so they always stay whole. */
const canBeCut = (info) => sortOf(info) !== "Bridges and stairs";

export class Things {
  /** @param {import("./stage.js").Stage} stage @param {import("./models.js").PieceModels} models @param {import("/lib/map/live.js").LiveMap} live */
  constructor(stage, models, live) {
    this.stage = stage;
    this.models = models;
    this.live = live;
    this.group = new THREE.Group();
    stage.scene.add(this.group);
    /** kind → {meshes, ids, capacity} */
    this.kinds = new Map();
    this.loading = new Set();
    /** Ids that aren't drawn: they're being dragged as ghosts, say. */
    this.away = new Set();
    /**
     * What the rules of drawn lines add by themselves, such as bridges on paths over water. They're drawn like the map's pieces but aren't among them:
     * `by` is the key of what they're there for.
     * @type {{id: string, by: string, piece: string, x: number, z: number, y: number, yaw: number, scale: number}[]}
     */
    this.built = [];
    /** Ids of buildings seen from inside: without the roof and the front. */
    this.opened = new Set();
    /** Objects that are see-through just now and drawn by `seethrough.js`: piece id → objects of its model. */
    this.faded = new Map();
    this.onloaded = () => {};
  }

  /** Everything that stands on the map: its pieces, and what's built by itself. */
  get all() {
    const { pieces } = this.live.map;
    return this.built.length ? [...pieces, ...this.built] : pieces;
  }
  /** Those of a kind that are drawn. */
  of(kind) {
    return this.all.filter((p) => p.piece === kind && !p.hidden && !this.away.has(p.id));
  }

  dispose() {
    for (const { meshes } of this.kinds.values()) meshes.forEach((m) => m.dispose());
    this.group.removeFromParent();
  }

  /** Resolves when every piece on the map is drawn. */
  async ready() {
    while (this.loading.size) await Promise.all([...this.loading]);
  }

  /** Pieces that have another model now: `update` draws them anew. */
  forget(ids) {
    for (const id of ids) {
      for (const mesh of this.kinds.get(id)?.meshes ?? []) {
        mesh.removeFromParent();
        mesh.dispose();
      }
      this.kinds.delete(id);
    }
  }

  /** Looks through the whole list again: 1000 pieces take about a millisecond. */
  update() {
    const byKind = new Map();
    for (const piece of this.all) {
      if (piece.hidden || this.away.has(piece.id)) continue;
      const list = byKind.get(piece.piece);
      if (list) list.push(piece);
      else byKind.set(piece.piece, [piece]);
    }
    for (const kind of this.kinds.keys()) if (!byKind.has(kind)) this.show(kind, []);
    for (const [kind, list] of byKind) this.show(kind, list);
    this.stage.dirty({ shadows: true });
  }

  /** Draws the pieces of some kinds anew; their shade stays as it is. @param {Set<string>} kinds */
  redraw(kinds) {
    for (const kind of kinds) this.show(kind, this.of(kind));
  }

  /** Chooses which pieces aren't drawn just now. @param {Iterable<string>} ids */
  leaveOut(ids) {
    const next = new Set(ids);
    const other = [...next].filter((id) => !this.away.has(id)).concat([...this.away].filter((id) => !next.has(id)));
    if (!other.length) return;
    this.away = next;
    const changed = new Set(other);
    this.redraw(new Set(this.live.map.pieces.filter((p) => changed.has(p.id)).map((p) => p.piece)));
    this.stage.dirty({ shadows: true });
  }

  /** Cuts tall pieces off near the ground, to see what's behind them. */
  cut(on) {
    this.stage.materials.shared.uCut.value = on ? 0.6 : 0;
    this.low = on;
    for (const { meshes } of this.kinds.values()) meshes.forEach((m) => this.sides(m));
    this.stage.dirty({ shadows: true });
  }

  /** Walls that are cut off are seen from inside too. */
  sides({ material }) {
    const side = material.userData.twoSided || this.low ? THREE.DoubleSide : THREE.FrontSide;
    if (material.side === side) return;
    material.side = side;
    material.needsUpdate = true;
  }

  show(kind, list) {
    let entry = this.kinds.get(kind);
    if (!entry && !list.length) return;
    const model = this.models.get(kind);
    if (!model) {
      if (!this.live.kit.piece(kind)) return;
      const job = this.models.load(kind).then(() => this.show(kind, this.of(kind)), (e) => console.warn(e.message))
        .finally(() => (this.loading.delete(job), this.stage.dirty({ shadows: true }), this.onloaded(kind)));
      this.loading.add(job);
      return;
    }
    if (!entry || entry.capacity < list.length) {
      for (const mesh of entry?.meshes ?? []) {
        mesh.removeFromParent();
        mesh.dispose();
      }
      const capacity = Math.max(8, Math.ceil(list.length * 1.5));
      entry = { ids: [], things: [], capacity };
      const holder = entry;
      entry.meshes = model.parts.map((part) => {
        const mesh = new THREE.InstancedMesh(part.geometry, part.material, capacity);
        mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
        mesh.matrixAutoUpdate = false;
        this.stage.prepare(mesh);
        if (part.water) mesh.layers.set(1);
        mesh.userData.picks = (i) => holder.things[i] ?? null;
        mesh.userData.pickCount = () => mesh.count;
        this.sides(mesh);
        this.group.add(mesh);
        return mesh;
      });
      this.kinds.set(kind, entry);
    }
    entry.ids = list.map((p) => p.id);
    // Whoever points at something that's built by itself means what it belongs to.
    entry.things = list.map((p) => (p.by ? { kind: p.by.slice(0, p.by.indexOf(" ")), id: p.by.slice(p.by.indexOf(" ") + 1), built: p } : { kind: "pieces", id: p.id }));
    const at = new THREE.Matrix4();
    const full = new THREE.Matrix4();
    const lifted = this.live.kit.piece(kind)?.interior?.cutaway ?? [];
    // Cut off where they stand too high to see behind; what people walk on stays whole.
    const whole = !canBeCut(this.live.kit.piece(kind));
    list.forEach((piece, i) => {
      const y = this.live.rest(piece);
      placeOf(piece, y, at);
      const open = this.opened.has(piece.id);
      const faded = this.faded.get(piece.id);
      model.parts.forEach((part, k) => {
        full.multiplyMatrices(at, part.matrix);
        if (!whole && !part.water) full.elements[3] = y + 4096;
        entry.meshes[k].setMatrixAt(i, (open && lifted.some((name) => part.node.startsWith(name))) || (faded && [...faded].some((o) => o.parts.includes(k))) ? NOTHING : full);
      });
    });
    for (const mesh of entry.meshes) {
      mesh.count = list.length;
      mesh.visible = list.length > 0;
      mesh.instanceMatrix.needsUpdate = true;
    }
  }

  /** Meshes standing where pieces are, for the line drawn round them. */
  copies(pieces) {
    const out = [];
    for (const piece of pieces) {
      const model = this.models.get(piece.piece);
      if (!model) continue;
      const y = this.live.rest(piece);
      const at = placeOf(piece, y);
      const whole = !canBeCut(this.live.kit.piece(piece.piece));
      for (const part of model.parts) {
        if (part.water) continue;
        const mesh = new THREE.Mesh(part.geometry, part.material);
        mesh.matrixAutoUpdate = false;
        mesh.frustumCulled = false;
        mesh.matrix.multiplyMatrices(at, part.matrix);
        if (!whole) mesh.matrix.elements[3] = y + 4096;
        mesh.matrixWorld.copy(mesh.matrix);
        out.push(mesh);
      }
    }
    return out;
  }
}

/** Pieces that aren't there yet: what a click would place, or where a drag would leave them. */
export class Ghosts {
  constructor(stage, models, live) {
    this.stage = stage;
    this.models = models;
    this.live = live;
    this.group = new THREE.Group();
    this.group.matrixAutoUpdate = false;
    stage.scene.add(this.group);
    this.pool = new Map();
  }

  dispose() {
    this.clear();
    this.group.removeFromParent();
  }

  clear() {
    this.show([]);
  }

  /** Pieces that have another model now. */
  forget(ids) {
    for (const [key, group] of this.pool) {
      if (!ids.includes(key.slice(0, key.lastIndexOf(" ")))) continue;
      group.removeFromParent();
      this.pool.delete(key);
    }
  }

  /** @param {{piece: string, x: number, z: number, y?: number | null, yaw: number, scale: number}[]} pieces @param {{bad?: (piece: object, i: number) => boolean}} [options] */
  show(pieces, { bad = () => false } = {}) {
    const used = new Set();
    const counts = new Map();
    pieces.forEach((piece, i) => {
      const model = this.models.get(piece.piece);
      if (!model) {
        this.models.load(piece.piece).then(() => this.stage.wake());
        return;
      }
      const n = counts.get(piece.piece) ?? 0;
      counts.set(piece.piece, n + 1);
      const key = `${piece.piece} ${n}`;
      let group = this.pool.get(key);
      if (!group) {
        group = new THREE.Group();
        group.matrixAutoUpdate = false;
        for (const part of model.parts) {
          if (part.water) continue;
          const mesh = new THREE.Mesh(part.geometry, this.stage.materials.variant(part.material, "ghost"));
          mesh.matrixAutoUpdate = false;
          mesh.matrix.copy(part.matrix);
          mesh.frustumCulled = false;
          mesh.userData.unpickable = true;
          mesh.renderOrder = 5;
          const tint = group.userData;
          mesh.onBeforeRender = (_, __, ___, ____, material) => {
            material.uniforms.uGhost.value.set(...(tint.bad ? [1, 0.2, 0.14, 0.42] : [0.55, 0.9, 1, 0.12]));
            material.uniformsNeedUpdate = true;
          };
          group.add(mesh);
        }
        this.pool.set(key, group);
        this.group.add(group);
      }
      used.add(key);
      group.visible = true;
      group.userData.bad = bad(piece, i);
      placeOf(piece, this.live.rest({ y: null, ...piece }), group.matrix);
      group.matrixWorldNeedsUpdate = true;
    });
    for (const [key, group] of this.pool) {
      if (used.has(key)) continue;
      if (this.pool.size > 60) {
        group.removeFromParent();
        this.pool.delete(key);
      } else group.visible = false;
    }
    this.stage.wake();
  }
}
