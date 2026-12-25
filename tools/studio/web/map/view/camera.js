/**
 * The view's camera in its three ways: "build" (free), "game" (the game's own angle, lens and framing) and "top" (a plan). It glides
 * from one to the other, so nobody gets lost.
 *
 * `yaw` as in the game: 0 looks north from the south, 90 looks west from the east. `height` is how many units of the world are in
 * view around the middle; the distance follows from the lens.
 */

import * as THREE from "three";
import { GAME, distanceFor } from "./look.js";

const RAD = Math.PI / 180;
export const MODES = {
  build: { fov: 32, pitch: [12, 88], start: 46, curve: 0, focus: 0 },
  game: { fov: GAME.fov, pitch: [GAME.pitch, GAME.pitch], start: GAME.pitch, curve: GAME.curve, focus: GAME.focusHeight },
  top: { fov: 12, pitch: [89.9, 89.9], start: 89.9, curve: 0, focus: 0 },
};

export class CameraRig {
  constructor() {
    this.camera = new THREE.PerspectiveCamera(MODES.build.fov, 1, 1, 500);
    this.mode = "build";
    this.goal = { x: 0, y: 0, z: 0, yaw: 0, pitch: MODES.build.start, height: 30, fov: MODES.build.fov, curve: 0 };
    this.now = { ...this.goal };
    this.size = [1, 1];
    /** The heights are for all modes, but each keeps the pitch it was left with. */
    this.pitches = { build: MODES.build.start };
    this.limits = { minHeight: 4, maxHeight: 160 };
    /** Gives the ground's height at a point. */
    this.ground = () => 0;
    this.bounds = null;
    this.locked = null;
    /** Where the height was last taken from the ground, and what it was. */
    this.kept = null;
  }

  setSize(width, height) {
    this.size = [width, height];
    this.camera.aspect = width / Math.max(1, height);
  }

  setMode(mode) {
    if (mode === this.mode) return;
    if (this.mode === "build") this.pitches.build = this.goal.pitch;
    // As far away as it was before the game's own framing.
    if (this.mode === "game") this.goal.height = this.far ?? 30;
    else if (mode === "game") this.far = this.goal.height;
    this.mode = mode;
    const { fov, start, curve } = MODES[mode];
    Object.assign(this.goal, { fov, curve, pitch: this.pitches[mode] ?? start });
    if (mode === "game") {
      this.goal.yaw = Math.round(this.goal.yaw / 45) * 45;
      this.goal.height = GAME.viewHeight;
    } else if (mode === "top") this.goal.yaw = Math.round(this.goal.yaw / 90) * 90;
  }

  /** Turns in steps, as Q and E do in the game. */
  step(way) {
    const by = this.mode === "top" ? 90 : 45;
    this.goal.yaw = way > 0 ? (Math.floor(this.goal.yaw / by + 1e-3) + 1) * by : (Math.ceil(this.goal.yaw / by - 1e-3) - 1) * by;
  }

  /** Turns and tilts freely (degrees). */
  orbit(yaw, pitch) {
    const [low, high] = MODES[this.mode].pitch;
    this.goal.yaw += yaw;
    this.goal.pitch = Math.min(high, Math.max(low, this.goal.pitch + pitch));
  }

  /** Moves over the ground, as seen: `right` and `away` in units. */
  pan(right, away) {
    const yaw = this.goal.yaw * RAD;
    this.moveTo(this.goal.x + right * Math.cos(yaw) - away * Math.sin(yaw), this.goal.z - right * Math.sin(yaw) - away * Math.cos(yaw));
  }

  moveTo(x, z) {
    const b = this.bounds;
    this.goal.x = b ? Math.min(b.x1, Math.max(b.x0, x)) : x;
    this.goal.z = b ? Math.min(b.z1, Math.max(b.z0, z)) : z;
  }

  /** Zooms, keeping the ground at `at` where it is on the screen. @param {number} by more than 1: further away @param {{x: number, z: number} | null} [at] */
  zoom(by, at = null) {
    const { minHeight, maxHeight } = this.mode === "game" ? { minHeight: GAME.minViewHeight, maxHeight: GAME.maxViewHeight } : this.limits;
    const next = Math.min(maxHeight, Math.max(minHeight, this.goal.height * by));
    const real = next / this.goal.height;
    this.goal.height = next;
    if (at) this.moveTo(at.x + (this.goal.x - at.x) * real, at.z + (this.goal.z - at.z) * real);
  }

  /** Shows a box of the map. */
  frame({ x0, z0, x1, z1 }, { room = 1.15, height, least = 6 } = {}) {
    this.kept = null;
    this.moveTo((x0 + x1) / 2, (z0 + z1) / 2);
    const aspect = this.camera.aspect || 1.6;
    const deep = Math.max(z1 - z0, 1) * Math.max(0.5, Math.sin(this.goal.pitch * RAD));
    if (this.mode !== "game" || height) this.goal.height = height ?? Math.min(this.limits.maxHeight, Math.max(this.limits.minHeight, least, Math.max(deep, (x1 - x0) / aspect) * room));
  }

  /** Stops gliding: it's there. */
  jump() {
    this.kept = null;
    this.goal.y = this.level();
    Object.assign(this.now, this.goal);
  }

  height() {
    return this.locked?.y ?? this.ground(this.goal.x, this.goal.z);
  }

  /**
   * The height the view turns about. While building it follows the ground only as the view moves over it: if it rose with every change of the
   * ground in its middle, the map would slide away under the pointer in the midst of drawing.
   */
  level() {
    const { goal: { x, z }, kept, ground, locked } = this;
    if (this.mode === "game" || locked || !kept || kept.x !== x || kept.z !== z || kept.ground !== ground) this.kept = { x, z, ground: locked ? null : ground, y: this.height() };
    return this.kept.y;
  }

  /** @param {number} dt seconds @returns {boolean} whether it moved */
  update(dt) {
    const { goal, now, camera } = this;
    goal.y = this.level() + (this.mode === "game" ? GAME.focusHeight : 0);
    const ease = 1 - Math.exp(-dt * 12);
    let moved = false;
    for (const key of Object.keys(goal)) {
      const gap = goal[key] - now[key];
      if (Math.abs(gap) < (key === "curve" ? 1e-6 : 1e-3)) now[key] = goal[key];
      else now[key] += gap * ease;
      if (gap !== 0) moved = true;
    }
    const distance = distanceFor(now.height, now.fov);
    this.distance = distance;
    const [yaw, pitch] = [now.yaw * RAD, now.pitch * RAD];
    camera.fov = now.fov;
    camera.near = Math.max(0.3, distance * 0.25 - 10);
    camera.far = distance + 400;
    camera.position.set(now.x + Math.sin(yaw) * Math.cos(pitch) * distance, now.y + Math.sin(pitch) * distance, now.z + Math.cos(yaw) * Math.cos(pitch) * distance);
    camera.rotation.set(-pitch, yaw, 0, "YXZ");
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld(true);
    return moved;
  }
}
