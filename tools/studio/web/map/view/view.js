/** A map in 3D: everything that's drawn of it, kept up to date with what edits change. */

import { mobLook, playerLook } from "../people.js";
import { Actors } from "./actors.js";
import { Labels } from "./labels.js";
import { Land } from "./land.js";
import { Marks } from "./marks.js";
import { PieceModels } from "./models.js";
import { Scenery } from "./scenery.js";
import { Stage } from "./stage.js";
import { Ghosts, Things } from "./things.js";
import { turn, turnedArea } from "/lib/map/index.js";

export class MapView {
  /** @param {HTMLElement} host */
  constructor(host) {
    this.host = host;
    this.stage = new Stage(host);
    this.rig = this.stage.rig;
    this.labels = new Labels(this.stage);
    this.actors = new Actors(this.stage);
    /** The room the view is in, and how far (0..1): see `walkabout.js`. */
    this.indoors = { area: null, amount: 0 };
    this.stage.onFrame(() => this.land?.showValley(this.rig.mode === "game"));
  }

  /**
   * @param {import("/lib/map/live.js").LiveMap} live
   * @param {{scenery?: Uint8Array | null}} [more] the `.glb` the map stands on
   */
  open(live, { scenery = null } = {}) {
    this.close();
    this.live = live;
    this.map = live.map;
    this.height = (x, z) => this.heightAt(x, z);
    this.rig.ground = this.height;
    this.models ??= new PieceModels(live.kit, this.stage.materials);
    this.land = new Land(this.stage, live);
    this.things = new Things(this.stage, this.models, live);
    this.ghosts = new Ghosts(this.stage, this.models, live);
    this.marks = new Marks(this.stage, this.height);
    this.scenery = scenery ? new Scenery(this.stage, scenery, `${live.map.scenery}`, live.map.interiors.flatMap((i) => i.cutaway)) : null;
    this.apply(live.everything());
    this.things.update();
    return this;
  }

  close() {
    for (const part of [this.land, this.things, this.ghosts, this.marks, this.scenery]) part?.dispose();
    this.live = null;
    this.land = null;
  }

  dispose() {
    this.close();
    this.labels.dispose();
    this.actors.dispose();
    this.stage.dispose();
  }

  /** Pieces that have another model now: nothing made from the old one is kept. @param {string[]} ids */
  forget(ids) {
    this.things.forget(ids);
    this.ghosts.forget(ids);
    this.models.forget(ids);
  }

  /** Resolves when everything on the map is drawn, pictures included. */
  async ready() {
    await this.stage.tones;
    await this.things.ready();
    await this.stage.materials.ready();
    this.stage.dirty({ shadows: true });
  }

  /** The ground's height, with what stands on it that people walk on. */
  heightAt(x, z) {
    const { map, live } = this;
    if (!map) return 0;
    const cell = live.grid.index(Math.floor(x), Math.floor(z));
    if (cell < 0) return map.terrain ? groundOf(map, x, z) : 0;
    const h = live.grid.heights;
    const [fx, fz] = [x - Math.floor(x), z - Math.floor(z)];
    const north = h[cell * 4] + (h[cell * 4 + 1] - h[cell * 4]) * fx;
    const south = h[cell * 4 + 2] + (h[cell * 4 + 3] - h[cell * 4 + 2]) * fx;
    return north + (south - north) * fz;
  }

  /** The painted ground alone, without bridges and floors: what brushes work on. */
  groundAt(x, z) {
    return this.map.terrain ? groundOf(this.map, x, z) : this.heightAt(x, z);
  }

  /** @param {import("/lib/map/live.js").Changes} changes @param {import("/lib/map/dirty.js").Dirty | null} [dirty] */
  apply(changes, dirty = null) {
    this.land.update(changes);
    if (changes.built) this.things.built = changes.built;
    if (changes.rest || changes.all || changes.built || dirty?.pieces) this.things.update();
    if (changes.walk || changes.rest || changes.all || dirty?.pieces) this.refreshLights();
  }

  /**
   * Paints what quick changes of the ground left for later. @param {{ms?: number, near?: [number, number] | null}} [o] `ms`: only as much as a frame has
   *   time for, and what's around `near` first; without it all of it
   */
  settle({ ms, near } = {}) {
    for (const rect of this.live.settle({ ms, near: near ?? undefined })) this.land.paint(rect);
    this.stage.wake();
  }

  /** Where the ground under the pointer is. */
  groundUnder(x, y, { bare = false } = {}) {
    return this.stage.groundUnder(x, y, bare ? (a, b) => this.groundAt(a, b) : this.height);
  }

  /** Every light of the level: its own lamps, those of pieces, and the glow of warps. */
  refreshLights() {
    const { map, live } = this;
    const lamps = map.lamps.map(({ position, color, intensity, range }) => ({ at: position, color, intensity, range }));
    for (const piece of map.pieces) {
      if (piece.hidden) continue;
      const info = live.kit.piece(piece.piece);
      const lights = [...(info?.lights ?? []), ...(info?.interior?.lamps ?? [])];
      if (!lights.length) continue;
      const y = live.rest(piece);
      for (const { at, color, intensity, range } of lights) {
        const [dx, dz] = turn(at[0] * piece.scale, at[2] * piece.scale, piece.yaw);
        lamps.push({ at: [piece.x + dx, y + at[1] * piece.scale, piece.z + dz], color, intensity, range });
      }
    }
    for (const { cell } of map.warps) lamps.push({ at: [cell[0] + 0.5, this.heightAt(cell[0] + 0.5, cell[1] + 0.5) + 0.8, cell[1] + 0.5], color: [0.5, 0.75, 1], intensity: 30000, range: 5 });
    // A room's lamps only shine while someone is inside, as in the game.
    const rooms = [...map.interiors.map((i) => i.area), ...map.pieces.filter((p) => live.kit.piece(p.piece)?.interior).map((p) => turnedArea(live.kit.piece(p.piece).interior.area, p))];
    const WALLS = 0.6;
    const within = ({ min, size }, x, z) => x >= min[0] - WALLS && z >= min[1] - WALLS && x <= min[0] + size[0] + WALLS && z <= min[1] + size[1] + WALLS;
    const { area, amount } = this.indoors;
    this.stage.lamps = lamps.flatMap((lamp) => {
      const room = rooms.find((r) => within(r, lamp.at[0], lamp.at[2]));
      if (!room) return [lamp];
      const lit = area && room.min[0] === area.min[0] && room.min[1] === area.min[1] ? amount : 0;
      return lit ? [{ ...lamp, intensity: lamp.intensity * lit }] : [];
    });
    this.stage.wake();
  }

  /** Shows the level's people, monsters and warps. @param {object} catalog the studio's */
  refreshLevel(catalog) {
    const { map } = this;
    const middle = ([x, z]) => ({ x: x + 0.5, z: z + 0.5, y: this.heightAt(x + 0.5, z + 0.5) });
    const people = map.npcs.map((npc) => ({
      who: { body: npc.sprite, head: npc.head, hair: npc.hair }, facing: npc.facing, ...middle(npc.cell), shadow: 0.45, thing: { kind: "npcs", id: npc.uid },
    }));
    this.actors.set("people", people);
    this.actors.set("monsters", map.spawners.flatMap((spawner) => this.monstersOf(spawner, catalog)));
    const look = playerLook(catalog);
    this.actors.set("player", look && !this.hidePlayer ? [{ who: look, facing: "S", ...middle(map.player_spawn), shadow: 0.45, thing: { kind: "player_spawn", id: "" } }] : []);
    this.actors.setWarps(map.warps.map((warp) => ({ ...middle(warp.cell), thing: { kind: "warps", id: warp.uid } })));
    this.refreshLights();
  }

  /** Monsters standing about where they may appear, always at the same places. */
  monstersOf(spawner, catalog) {
    const look = mobLook(catalog, spawner.mob);
    if (!look) return [];
    const { grid } = this.live;
    const [cx, cz] = spawner.center;
    const free = [];
    for (let z = cz - spawner.radius; z <= cz + spawner.radius; z++) for (let x = cx - spawner.radius; x <= cx + spawner.radius; x++) if (grid.isFree(x, z)) free.push([x, z]);
    const out = [];
    let seed = (cx * 73856093) ^ (cz * 19349663);
    for (let i = 0; i < Math.min(spawner.count, 24) && free.length; i++) {
      seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
      const [[x, z]] = free.splice(seed % free.length, 1);
      out.push({ who: look.who, facing: ["S", "SW", "SE", "W", "E"][(seed >>> 8) % 5], x: x + 0.5, z: z + 0.5, y: this.heightAt(x + 0.5, z + 0.5), shadow: look.shadow, thing: { kind: "spawners", id: spawner.uid } });
    }
    return out;
  }
}

function groundOf(map, x, z) {
  const [w, d] = [map.grid.size[0] + 2 * map.border, map.grid.size[1] + 2 * map.border];
  const [x0, z0] = [map.grid.min[0] - map.border, map.grid.min[1] - map.border];
  // Beyond the painted area the ground goes on as at its rim.
  const px = Math.min(x0 + w - 1e-4, Math.max(x0, x));
  const pz = Math.min(z0 + d - 1e-4, Math.max(z0, z));
  const [cx, cz] = [Math.floor(px), Math.floor(pz)];
  const i = ((cz - z0) * w + cx - x0) * 4;
  const [fx, fz] = [px - cx, pz - cz];
  const h = map.heights;
  const north = h[i] + (h[i + 1] - h[i]) * fx;
  const south = h[i + 2] + (h[i + 3] - h[i + 2]) * fx;
  return north + (south - north) * fz;
}
