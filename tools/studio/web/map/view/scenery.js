/** A level made in Blender, shown as it is: nothing in it can be changed here. */

import * as THREE from "three";
import { readGlb } from "/lib/glb.js";
import { partsOf } from "./models.js";

export class Scenery {
  /** @param {import("./stage.js").Stage} stage @param {Uint8Array} bytes the level's `.glb` @param {string[]} cutaway beginnings of the names of objects that go when someone is inside */
  constructor(stage, bytes, key, cutaway = []) {
    this.stage = stage;
    this.group = new THREE.Group();
    this.group.matrixAutoUpdate = false;
    stage.scene.add(this.group);
    const parts = partsOf(readGlb(bytes), stage.materials, key);
    // Objects that share a shape are drawn in one go; the parts that open up to show a room stay alone.
    const alike = new Map();
    this.lifted = [];
    for (const part of parts) {
      const lifts = cutaway.some((name) => part.node.startsWith(name));
      const id = lifts ? this.lifted.length + 1 + parts.length : `${part.geometry.id}/${part.material.id}`;
      if (alike.has(id)) alike.get(id).push(part);
      else alike.set(id, [part]);
    }
    for (const list of alike.values()) {
      const [{ geometry, material, water, matrix }] = list;
      const mesh = list.length > 1 ? new THREE.InstancedMesh(geometry, material, list.length) : new THREE.Mesh(geometry, material);
      if (list.length > 1) list.forEach((part, i) => mesh.setMatrixAt(i, part.matrix));
      else mesh.matrix.copy(matrix);
      mesh.matrixAutoUpdate = false;
      stage.prepare(mesh, { shadow: !water });
      if (water) mesh.layers.set(1);
      const { node } = list[0];
      if (cutaway.some((name) => node.startsWith(name))) this.lifted.push({ node, mesh });
      this.group.add(mesh);
    }
    stage.dirty({ shadows: true });
  }

  /** Takes roofs and the like away. @param {string[]} names beginnings of the objects' names */
  open(names) {
    for (const { node, mesh } of this.lifted) mesh.visible = !names.some((name) => node.startsWith(name));
    this.stage.dirty({ shadows: true });
  }

  dispose() {
    for (const mesh of this.group.children) mesh.geometry.dispose();
    this.group.removeFromParent();
  }
}
