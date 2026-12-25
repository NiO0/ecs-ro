/**
 * Walking over the map as the player will: the game's camera, its speed and its collisions (`WalkGrid::slide` in
 * `src/level/walk_grid.rs`). Going into a building opens it, as in the game.
 */

import * as THREE from "three";
import { turnedArea } from "/lib/map/index.js";
import { HEIGHTS, playerLook } from "./people.js";
import { SeeThrough } from "./view/seethrough.js";

const SPEED = 6;
const RADIUS = 0.35;
const DOOR_ASSIST = 0.45;
/** Seconds it takes the view to go indoors. */
const BLEND = 0.45;
const WALLS = 0.6;

/** Whether a circle of someone standing on a cell overlaps no cell they can't step onto. */
export function circleIsFree(grid, [fx, fz], x, z) {
  for (let cz = Math.floor(z - RADIUS); cz <= Math.floor(z + RADIUS); cz++) {
    for (let cx = Math.floor(x - RADIUS); cx <= Math.floor(x + RADIUS); cx++) {
      const [dx, dz] = [cx - fx, cz - fz];
      if (dx || dz ? grid.passable(fx, fz, dx, dz) : grid.isFree(cx, cz)) continue;
      const [nx, nz] = [Math.min(cx + 1, Math.max(cx, x)) - x, Math.min(cz + 1, Math.max(cz, z)) - z];
      if (nx * nx + nz * nz < RADIUS * RADIUS) return false;
    }
  }
  return true;
}

function furthest(grid, [x, z], [sx, sz]) {
  const cell = [Math.floor(x), Math.floor(z)];
  if (circleIsFree(grid, cell, x + sx, z + sz)) return [sx, sz];
  let [free, blocked] = [0, 1];
  for (let i = 0; i < 10; i++) {
    const middle = (free + blocked) / 2;
    if (circleIsFree(grid, cell, x + sx * middle, z + sz * middle)) free = middle;
    else blocked = middle;
  }
  return [sx * free, sz * free];
}

/** Moves someone, sliding along walls and easing into doorways. @returns {[number, number]} */
export function slide(grid, pos, delta) {
  const start = [...pos];
  const now = [...pos];
  const go = (step) => {
    const [dx, dz] = furthest(grid, now, step);
    now[0] += dx;
    now[1] += dz;
  };
  if (delta[0]) go([delta[0], 0]);
  if (delta[1]) go([0, delta[1]]);
  for (const axis of [0, 1]) {
    const side = 1 - axis;
    const wanted = delta[axis];
    if (!wanted || delta[side] || Math.abs(now[axis] - start[axis]) >= Math.abs(wanted) * 0.5) continue;
    const cell = [Math.floor(now[0]), Math.floor(now[1])];
    const step = axis === 0 ? [wanted, 0] : [0, wanted];
    for (let i = 2; i < 20; i++) {
      const offset = ((i >> 1) * DOOR_ASSIST * (i % 2 ? -1 : 1)) / 9;
      const probe = side === 0 ? [now[0] + offset, now[1]] : [now[0], now[1] + offset];
      if (!circleIsFree(grid, cell, ...probe) || !circleIsFree(grid, cell, probe[0] + step[0], probe[1] + step[1])) continue;
      const shift = Math.sign(offset) * Math.min(Math.abs(offset), Math.abs(wanted));
      go(side === 0 ? [shift, 0] : [0, shift]);
      break;
    }
  }
  return now;
}

/** Every room of the map: those of its pieces and its own. */
function roomsOf(editor) {
  const { map, kit } = editor;
  const own = map.interiors.map((i) => ({ ...i, open: (on) => editor.view.scenery?.open(on ? i.cutaway : []) }));
  const { things } = editor.view;
  const built = map.pieces.filter((p) => kit.piece(p.piece)?.interior).map((p) => {
    const room = kit.piece(p.piece).interior;
    return {
      ...room, area: turnedArea(room.area, p), camera: { ...room.camera, yaw: room.camera.yaw + p.yaw },
      open: (on) => {
        on ? things.opened.add(p.id) : things.opened.delete(p.id);
        things.update();
      },
    };
  });
  return [...own, ...built];
}

export class Walkabout {
  /** @param {import("./editor.js").Editor} editor @param {[number, number]} cell */
  constructor(editor, cell) {
    this.editor = editor;
    this.pos = [cell[0] + 0.5, cell[1] + 0.5];
    this.facing = "S";
    this.moving = false;
    this.time = 0;
    this.rooms = roomsOf(editor);
    this.room = null;
    /** How far the view is indoors, 0..1. */
    this.inside = 0;
    this.way = [0, 0];
    const { view } = editor;
    this.before = { mode: view.rig.mode, goal: { ...view.rig.goal } };
    this.look = playerLook(editor.catalog);
    view.hidePlayer = true;
    view.refreshLevel(editor.catalog);
    view.rig.setMode("game");
    this.seeThrough = new SeeThrough(view);
    this.stopFrames = view.stage.onFrame((dt) => this.frame(Math.min(dt, 0.05)));
  }

  end() {
    const { view, catalog } = this.editor;
    this.stopFrames();
    this.seeThrough.dispose();
    this.room?.open(false);
    this.light(0);
    view.hidePlayer = false;
    view.actors.set("walker", []);
    view.refreshLevel(catalog);
    const { rig } = view;
    rig.locked = null;
    rig.setMode(this.before.mode);
    rig.goal.height = this.before.goal.height;
    rig.goal.yaw = this.before.goal.yaw;
    rig.goal.pitch = this.before.goal.pitch;
    rig.moveTo(...this.pos);
    view.stage.wake();
  }

  /** The way the keys point, as seen. */
  steer(right, away) {
    this.way = [right, away];
  }

  get cell() {
    return this.pos.map(Math.floor);
  }

  labels() {
    const { map, view } = this.editor;
    const out = [];
    const [x, z] = this.pos;
    for (const npc of map.npcs) {
      const at = [npc.cell[0] + 0.5, view.heightAt(npc.cell[0] + 0.5, npc.cell[1] + 0.5) + HEIGHTS.bubble, npc.cell[1] + 0.5];
      const near = Math.hypot(at[0] - x, at[2] - z) < 2.5;
      if (npc.role || near) out.push({ at, bubble: npc.role ?? undefined, text: near ? npc.name : undefined });
    }
    return out;
  }

  /** The room's light and shade, `k` of the way in. */
  light(k) {
    const { view } = this.editor;
    const { shared, sun } = view.stage.materials;
    const room = this.room ?? this.last;
    shared.uRoomMax.value.w = k;
    view.indoors = { area: room?.area ?? null, amount: k };
    view.refreshLights();
    shared.uSun.value.copy(sun.color).multiplyScalar(1 + ((room?.sun ?? 1) - 1) * k);
    shared.uAmbient.value.copy(sun.ambient).multiplyScalar(1 + ((room?.ambient ?? 1) - 1) * k);
  }

  frame(dt) {
    const { view, live, map } = this.editor;
    const { rig } = view;
    const [right, away] = this.way;
    this.moving = Boolean(right || away);
    if (this.moving) {
      const long = Math.hypot(right, away);
      const yaw = (rig.goal.yaw * Math.PI) / 180;
      const [r, a] = [right / long, away / long];
      const [dx, dz] = [r * Math.cos(yaw) - a * Math.sin(yaw), -r * Math.sin(yaw) - a * Math.cos(yaw)];
      this.pos = slide(live.grid, this.pos, [dx * SPEED * dt, dz * SPEED * dt]);
      this.facing = ["S", "SE", "E", "NE", "N", "NW", "W", "SW"][((Math.round((Math.atan2(dx, dz) / Math.PI) * 4) % 8) + 8) % 8];
    }
    this.time = this.moving === this.wasMoving ? this.time + dt : 0;
    this.wasMoving = this.moving;
    const [x, z] = this.pos;
    const [cx, cz] = this.cell;
    const y = view.heightAt(x, z);
    if (this.look) view.actors.set("walker", [{ who: this.look, x, y, z, facing: this.facing, animation: this.moving ? "walk" : "idle", time: this.time, shadow: 0.45, thing: null }]);

    const room = this.rooms.find(({ area: { min, size } }) => cx >= min[0] && cz >= min[1] && cx < min[0] + size[0] && cz < min[1] + size[1]) ?? null;
    if (room !== this.room) this.enter(room);
    const goal = this.room ? 1 : 0;
    if (this.inside !== goal) {
      const step = dt / BLEND;
      this.inside = goal ? Math.min(1, this.inside + step) : Math.max(0, this.inside - step);
      this.light(this.inside * this.inside * (3 - 2 * this.inside));
    }
    if (this.room) {
      const { area: { min, size }, camera: { follow } } = this.room;
      const [mx, mz] = [min[0] + size[0] / 2, min[1] + size[1] / 2];
      rig.moveTo(mx + (x - mx) * follow, mz + (z - mz) * follow);
    } else rig.moveTo(x, z);
    // In a room its lifted walls do that.
    this.seeThrough.frame(dt, this.room ? null : new THREE.Vector3(x, y, z));
    view.stage.wake();

    const warp = map.warps.find((w) => w.cell[0] === cx && w.cell[1] === cz);
    const text = !warp ? "Walking around. W A S D walks, Q and E turn the view, Esc ends." : warp.to ? `Here you'd go to ${this.editor.levelName(warp.to)}.` : "A warp that leads nowhere yet.";
    if (text !== this.said) this.editor.say((this.said = text), { time: 0 });
  }

  /** Into a room, or out of the last one. */
  enter(room) {
    const { view } = this.editor;
    const { rig } = view;
    const { shared } = view.stage.materials;
    this.room?.open(false);
    if (this.room) this.last = this.room;
    this.room = room;
    if (!room) {
      Object.assign(rig.goal, this.outside, { pitch: 40 });
      this.outside = null;
      rig.locked = null;
      return;
    }
    room.open(true);
    this.outside ??= { yaw: rig.goal.yaw, height: rig.goal.height };
    const { min, size } = room.area;
    const floor = view.heightAt(min[0] + size[0] / 2, min[1] + size[1] / 2);
    shared.uRoomMin.value.set(min[0] - WALLS, floor - 1, min[1] - WALLS, shared.uRoomMin.value.w);
    shared.uRoomMax.value.set(min[0] + size[0] + WALLS, floor + room.height, min[1] + size[1] + WALLS, shared.uRoomMax.value.w);
    const { yaw, pitch, view_height: height } = room.camera;
    // The short way round.
    Object.assign(rig.goal, { yaw: Math.round((rig.goal.yaw - yaw) / 360) * 360 + yaw, pitch, height });
    rig.locked = { y: floor };
  }
}
