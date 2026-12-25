/** The ground, rock, plants and water of a map, kept up to date with what `LiveMap.apply` says has changed. */

import * as THREE from "three";
import { geometryOf } from "./models.js";
import { LAYER } from "./stage.js";

export class Land {
  /** @param {import("./stage.js").Stage} stage @param {import("/lib/map/live.js").LiveMap} live */
  constructor(stage, live) {
    this.stage = stage;
    this.live = live;
    this.group = new THREE.Group();
    stage.scene.add(this.group);
    /** What stands for each chunk, water and fall: `floors 2 3` → meshes. */
    this.shown = new Map();
    /** The first mesh data each water and fall was made from. */
    this.given = new Map();
    this.pictures = [];
    this.palette = null;
  }

  dispose() {
    for (const key of [...this.shown.keys()]) this.put(key, []);
    this.group.removeFromParent();
    for (const { texture } of this.pictures) texture.dispose();
  }

  /** The misty valley below an island is only for the game's view: while building it would be in the way of its edge. */
  showValley(on) {
    for (const mesh of this.shown.get("far") ?? []) mesh.visible = on || this.live.map.edge !== "drop";
  }

  /** @param {import("/lib/map/live.js").Changes} changes */
  update(changes) {
    const { stage } = this;
    if (changes.all) {
      for (const key of [...this.shown.keys()]) this.put(key, []);
      this.preparePictures();
    } else for (const rect of changes.pictures) this.paint(rect);
    for (const kind of ["floors", "cliffs", "covers"]) for (const { cx, cz, tile, parts } of changes[kind]) this.put(`${kind} ${cx} ${cz}`, parts, { tile });
    if (changes.water) this.replace("water", changes.water.map(({ id, surface }) => [id, surface ? [surface] : []]));
    if (changes.falls) this.replace("falls", changes.falls.map((f) => [f.id, f.parts, f]));
    for (const { id, parts } of changes.drawn ?? []) this.put(`drawn ${id}`, parts, { id: `drawn ${id}` });
    if (changes.far) this.put("far", changes.far, { far: true });
    stage.dirty({ shadows: true });
  }

  /** A drawn fence, wall or hedge once more, for its outline. @param {string} key as in `items.js` */
  copies(key) {
    return (this.shown.get(key) ?? []).map((mesh) => {
      const copy = new THREE.Mesh(mesh.geometry, mesh.material);
      copy.matrixAutoUpdate = false;
      copy.matrix.copy(mesh.matrixWorld);
      copy.matrixWorld.copy(mesh.matrixWorld);
      return copy;
    });
  }

  replace(kind, entries) {
    const gone = new Set([...this.shown.keys()].filter((k) => k.startsWith(`${kind} `)));
    for (const [id, parts, at] of entries) {
      gone.delete(`${kind} ${id}`);
      // What is the same as before stands there already.
      if (this.given.get(`${kind} ${id}`) === parts[0] && this.shown.has(`${kind} ${id}`)) continue;
      this.given.set(`${kind} ${id}`, parts[0]);
      this.put(`${kind} ${id}`, parts, { at, id: `${kind} ${id}` });
    }
    for (const key of gone) this.put(key, []);
  }

  /** Shows meshes that aren't in the map (yet), and takes them away again with none. */
  preview(parts, at) {
    this.put("preview", parts, { at });
    this.stage.dirty({ shadows: true });
  }

  put(key, parts, { tile = 0, at, id, far = false } = {}) {
    for (const mesh of this.shown.get(key) ?? []) {
      mesh.geometry.dispose();
      mesh.removeFromParent();
    }
    if (!parts.length) {
      this.shown.delete(key);
      return;
    }
    const { materials } = this.stage;
    this.shown.set(key, parts.map((part) => {
      const wet = part.material === "water";
      const material = wet ? materials.waterMaterial : this.materialOf(part.material, tile);
      const mesh = new THREE.Mesh(geometryOf(part), material);
      if (at) {
        mesh.position.set(at.x, 0, at.z);
        mesh.rotation.y = (at.yaw * Math.PI) / 180;
      }
      mesh.updateMatrixWorld();
      mesh.matrixAutoUpdate = false;
      this.stage.prepare(mesh, { shadow: !wet && !far });
      if (wet) mesh.layers.set(LAYER.water);
      // Water is found by the ground under the pointer: its surface is see-through.
      if (id?.startsWith("falls ")) mesh.userData.picks = () => ({ kind: "falls", id: id.slice(6) });
      // Of a drawn line also where a path leads through it.
      if (id?.startsWith("drawn ")) mesh.userData.picks = () => ({ kind: "drawn", id: id.slice(6), opening: part.opening });
      mesh.userData.stretch = part.stretch;
      this.group.add(mesh);
      return mesh;
    }));
  }

  materialOf(name, tile) {
    const { materials } = this.stage;
    const { catalog } = this.live.kit;
    if (name.startsWith("ground_")) return this.pictures[tile].material;
    if (name.startsWith("far:")) {
      const ground = this.live.kit.ground(name.slice(4));
      return materials.world(ground.material, materials.fromFile(ground.texture), "far");
    }
    const cliff = catalog.cliffs.find((c) => c.material === name);
    return materials.world(name, materials.fromFile(cliff ? cliff.texture : `art/textures/${name}.png`), cliff ? "cliff" : "land");
  }

  /** The ground's pictures as textures: a byte per pixel, looked up in the palette by the shader. */
  preparePictures() {
    const { painter } = this.live;
    for (const { texture } of this.pictures) texture.dispose();
    this.palette ??= (() => {
      const colours = new Uint8Array(256 * 4);
      colours.set(painter.palette);
      const texture = new THREE.DataTexture(colours, 256, 1);
      texture.colorSpace = THREE.SRGBColorSpace;
      texture.needsUpdate = true;
      return texture;
    })();
    const picture = ({ data, width, height }) => {
      const texture = new THREE.DataTexture(data, width, height, THREE.RedFormat, THREE.UnsignedByteType);
      texture.unpackAlignment = 1;
      return texture;
    };
    this.pictures = this.live.map.terrain
      ? painter.tiles.map((tile) => {
          const texture = picture(tile);
          texture.needsUpdate = true;
          // The same numbers again, to copy changed parts from.
          return { texture, source: picture(tile), material: this.stage.materials.painted(texture, this.palette) };
        })
      : [];
  }

  paint({ tile, x, y, w, h }) {
    const { texture, source } = this.pictures[tile];
    const { renderer } = this.stage;
    renderer.copyTextureToTexture(source, texture, new THREE.Box2(new THREE.Vector2(x, y), new THREE.Vector2(x + w, y + h)), new THREE.Vector2(x, y));
  }
}
