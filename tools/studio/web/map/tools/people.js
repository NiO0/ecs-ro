/** People, monsters, warps, lamps, rooms and where the player starts: what makes scenery a level. */

import { newInterior, newLamp, newNpc, newSpawner, newWarp } from "/lib/level.js";

import { addToLevel } from "../items.js";
import { mobLook, playerLook } from "../people.js";

const KINDS = {
  npcs: "Click where they stand. Drag on to choose which way they look.",
  spawners: "Press in the middle of their place and drag out how far they roam.",
  warps: "Click the cell people step on to go elsewhere.",
  lamps: "Click where the light hangs.",
  start: "Click where new players begin.",
  rooms: "Drag over the floor of a room: inside it the light and the camera change, and the roof opens.",
};
const FACINGS = ["S", "SE", "E", "NE", "N", "NW", "W", "SW"];

/** The direction from one point of the map to another, as the game names it. */
export function facingTo(from, to) {
  // 0 is south; it goes round by east.
  const a = Math.atan2(to.x - from.x, to.z - from.z);
  return FACINGS[((Math.round((a / Math.PI) * 4) % 8) + 8) % 8];
}

export class PeopleTool {
  id = "people";
  name = "People and places";
  icon = "people";

  constructor(editor) {
    this.editor = editor;
    /** "npcs", "spawners", "warps", "lamps", "start" or "rooms" */
    this.kind = "npcs";
    /** Who to place: fields for a new NPC. */
    this.npc = null;
    this.mob = editor.catalog.mobs[0]?.id ?? "";
    this.listeners = new Set();
  }

  get hint() {
    if (this.kind === "npcs" && !this.npc) return "Choose who it is on the left.";
    return KINDS[this.kind];
  }

  set(fields) {
    Object.assign(this, fields);
    if (this.editor.tool === this) this.editor.select([]);
    for (const listener of this.listeners) listener();
    this.editor.showHint();
    this.show(this.editor.spot);
  }

  stop() {
    this.cancel();
    this.leave();
  }
  leave() {
    this.editor.view.actors.set("hand", []);
    this.editor.view.marks.draw("blocks", null);
  }

  who() {
    const { catalog } = this.editor;
    if (this.kind === "npcs") return this.npc && { body: this.npc.sprite, head: this.npc.head, hair: this.npc.hair };
    if (this.kind === "spawners") return mobLook(catalog, this.mob)?.who;
    if (this.kind === "start") return playerLook(catalog);
    return null;
  }

  show(spot) {
    const { editor } = this;
    if (editor.tool !== this || !spot) return;
    const { view } = editor;
    const [x, z] = this.pressed?.cell ?? spot.cell;
    const free = editor.live.grid.isFree(x, z);
    const tone = free ? [0.45, 0.9, 1, 0.95] : [1, 0.3, 0.2, 0.95];
    const who = this.who();
    const facing = this.pressed && this.kind === "npcs" ? this.facing(spot) : "S";
    view.actors.set("hand", who ? [{ who, x: x + 0.5, y: view.heightAt(x + 0.5, z + 0.5), z: z + 0.5, facing, shadow: 0.45, thing: null }] : []);
    const lines = view.marks.square(x, z, x + 1, z + 1, tone);
    if (this.kind === "spawners") {
      const r = this.radius(spot);
      lines.push(...view.marks.square(x - r, z - r, x + r + 1, z + r + 1, [1, 0.45, 0.4, 0.95]));
    }
    if (this.kind === "rooms" && this.pressed) {
      const [a, b] = this.room(spot);
      lines.splice(0, lines.length, ...view.marks.square(a[0], a[1], b[0], b[1], tone));
    }
    view.marks.draw("blocks", { lines, width: 2.5 });
  }

  radius(spot) {
    if (!this.pressed) return this.editor.options.radius ?? 5;
    const far = Math.hypot(spot.ground.x - this.pressed.ground.x, spot.ground.z - this.pressed.ground.z);
    return far < 0.7 ? (this.editor.options.radius ?? 5) : Math.min(30, Math.max(1, Math.round(far)));
  }
  facing(spot) {
    const middle = { x: this.pressed.cell[0] + 0.5, z: this.pressed.cell[1] + 0.5 };
    return Math.hypot(spot.ground.x - middle.x, spot.ground.z - middle.z) < 0.8 ? "S" : facingTo(middle, spot.ground);
  }
  room(spot) {
    const [a, b] = [this.pressed.cell, spot.cell];
    return [[Math.min(a[0], b[0]), Math.min(a[1], b[1])], [Math.max(a[0], b[0]) + 1, Math.max(a[1], b[1]) + 1]];
  }

  move(spot) {
    this.show(spot);
  }
  drag(spot) {
    this.show(spot);
  }
  down(spot) {
    if (this.kind === "npcs" && !this.npc) return this.editor.say("Choose who it is on the left first.");
    this.pressed = { cell: spot.cell, ground: spot.ground };
    this.show(spot);
  }
  cancel() {
    this.pressed = null;
  }

  async up(spot) {
    const { editor, kind, pressed } = this;
    if (!pressed) return;
    const { cell } = pressed;
    const facing = this.facing(spot);
    const radius = this.radius(spot);
    const room = this.room(spot);
    this.pressed = null;
    if (editor.live.grid.index(...cell) < 0) return editor.say("That's outside the part of the map where people can walk.");
    let key;
    // Who of the cast it is only matters to the panel.
    const { cast, ...fields } = this.npc ?? {};
    void cast;
    if (kind === "npcs") key = this.add(`add ${this.npc.name || "somebody"}`, "npcs", newNpc({ ...fields, cell, facing }));
    else if (kind === "spawners") {
      editor.options.radius = radius;
      key = this.add("add monsters", "spawners", newSpawner({ mob: this.mob, count: Math.max(1, Math.round(radius * 0.8)), center: cell, radius, respawn_secs: 8 }));
    } else if (kind === "lamps") {
      const y = Math.round((editor.view.heightAt(cell[0] + 0.5, cell[1] + 0.5) + 3) * 10) / 10;
      const { x, z } = spot.ground;
      key = this.add("add a lamp", "lamps", newLamp({ position: [Math.round(x * 10) / 10, y, Math.round(z * 10) / 10] }));
    } else if (kind === "start") {
      editor.doc.change("move the player's start", (map) => {
        map.player_spawn = cell;
        return null;
      });
      key = "player_spawn ";
    } else if (kind === "rooms") {
      const [min, max] = room;
      key = this.add("add a room", "interiors", newInterior({ name: "Room", area: { min, size: [max[0] - min[0], max[1] - min[1]] }, cutaway: [] }));
    } else if (kind === "warps") return this.warpAt(cell);
    this.leave();
    // Several monsters or lamps come one after the other; a person has more to say about them first.
    if (kind !== "lamps" && kind !== "spawners" && !spot.shift) editor.setTool("select");
    editor.select([key]);
  }

  /** Puts a warp on a cell, and asks where it leads. */
  async warpAt(cell) {
    const { editor } = this;
    const key = this.add("add a warp", "warps", newWarp({ cell, to: "", spawn: [0, 0] }));
    editor.setTool("select");
    editor.select([key]);
    await editor.askWarp(key);
  }

  add(label, kind, thing) {
    let key;
    this.editor.doc.change(label, (map) => {
      key = addToLevel(map, kind, thing);
      return null;
    });
    return key;
  }

  escape() {
    if (this.kind === "npcs" && this.npc) {
      this.set({ npc: null });
      return true;
    }
    return false;
  }
}
