/** What the editor draws over the map: what's chosen, the brush, the cells, where people can walk, and names. */

import { WALK, WHY, area, cellIndex, courseOf, eachCell, flatGrounds, raisedShape, surfaceOf, turn } from "/lib/map/index.js";
import { courseFor } from "/lib/map/drawncourse.js";
import { h } from "/shared/ui.js";
import { boxOf, find, kindOf, partsOfKey } from "./items.js";
import { HEIGHTS, mobLook } from "./people.js";

const GOLD = [1, 0.82, 0.4, 1];
const TONES = { add: [0.62, 0.95, 1, 1], erase: [1, 0.48, 0.32, 1], water: [0.42, 0.78, 1, 1] };
const LABELS = { npcs: "#8bcf7f", spawners: "#f2776b", warps: "#7fbfe8", player_spawn: "#e5ac4e", interiors: "#c9a6ee" };

export class Marking {
  constructor(editor) {
    this.editor = editor;
    const { labels } = editor.view;
    labels.from("things", () => this.labels());
    this.heightsOn = false;
    /** Numbers on flat ground, see {@link heights}. */
    this.levels = [];
    labels.from("heights", () => this.levels);
  }

  /** Words beside the pointer until they're read, or null. */
  note(text) {
    clearTimeout(this.noteOver);
    if (text && !this.noteEl) {
      const { host } = this.editor.view;
      this.noteEl = host.appendChild(h("div.pointer-note", { role: "status" }));
      const follow = (spot) => {
        if (!spot || this.noteEl.hidden) return;
        const box = host.getBoundingClientRect();
        const { offsetWidth: w, offsetHeight: d } = this.noteEl;
        // On the other side of the pointer where there's no room.
        const x = spot.x - box.left + 18;
        const y = spot.y - box.top + 20;
        this.noteEl.style.translate = `${x + w > box.width - 8 ? x - w - 30 : x}px ${y + d > box.height - 8 ? y - d - 34 : y}px`;
      };
      this.editor.on("spot", follow);
      this.noteFollow = follow;
    }
    if (!this.noteEl) return;
    this.noteEl.hidden = !text;
    if (!text) return;
    this.noteEl.textContent = text;
    this.noteFollow(this.editor.spot);
    this.noteOver = setTimeout(() => (this.noteEl.hidden = true), 5000);
  }

  get marks() {
    return this.editor.view.marks;
  }

  // ---------------------------------------------------------------- what's chosen

  chosen() {
    const { editor, marks } = this;
    const { map, view, selection, hover } = editor;
    const moving = view.things.away;
    const copies = (keys) => {
      const pieces = keys.filter((k) => kindOf(k) === "pieces").map((k) => find(map, k)).filter((p) => p && !p.hidden && !moving.has(p.id));
      const others = new Set(keys.filter((k) => kindOf(k) !== "pieces"));
      return [...view.things.copies(pieces), ...keys.filter((k) => kindOf(k) === "drawn").flatMap((k) => view.land.copies(k)), ...view.actors.copies((t) => others.has(`${t.kind} ${t.id}`))];
    };
    const keys = [...selection];
    view.stage.outline(copies(keys.slice(0, 400)), hover && !selection.has(hover) ? copies(editor.wholeGroup([hover])) : []);
    const out = { lines: [], fills: [], width: 2.5, behind: 0.45 };
    for (const key of keys.slice(0, 200)) this.around(key, GOLD, out);
    if (hover && !selection.has(hover)) this.around(hover, [0.75, 0.95, 1, 0.85], out);
    marks.draw("chosen", out.lines.length || out.fills.length ? out : null);
  }

  /** What shows a thing that has no shape of its own. */
  around(key, tone, { lines, fills }) {
    const { map, view } = this.editor;
    const { marks } = this;
    const thing = find(map, key);
    if (!thing) return;
    switch (kindOf(key)) {
      case "npcs": case "player_spawn": {
        const [x, z] = thing.cell;
        lines.push(...marks.ring(x + 0.5, z + 0.5, 0.45, tone));
        if (thing.guard) lines.push(...marks.ring(x + 0.5, z + 0.5, thing.guard.watch, [...tone.slice(0, 3), 0.6]), ...marks.ring(x + 0.5, z + 0.5, thing.guard.leash, [...tone.slice(0, 3), 0.25]));
        break;
      }
      case "spawners": {
        const [x, z] = thing.center;
        lines.push(...marks.square(x - thing.radius, z - thing.radius, x + thing.radius + 1, z + thing.radius + 1, tone));
        break;
      }
      case "warps": {
        const [x, z] = thing.cell;
        lines.push(...marks.square(x, z, x + 1, z + 1, tone));
        break;
      }
      case "lamps": {
        const [x, y, z] = thing.position;
        const ground = view.heightAt(x, z);
        lines.push([[x, ground, z], [x, y, z], tone], ...marks.ring(x, z, Math.sqrt(Math.max(0, thing.range ** 2 - Math.max(0, y - ground) ** 2)), [...tone.slice(0, 3), 0.45]));
        break;
      }
      case "interiors": {
        const { x0, z0, x1, z1 } = boxOf(map, null, key);
        lines.push(...marks.square(x0, z0, x1, z1, tone));
        break;
      }
      case "water": {
        const n = map.water.indexOf(thing) + 1;
        const a = area(map);
        for (let z = a.z0; z < a.z1; z++) {
          for (let x = a.x0; x < a.x1; x++) {
            if (map.wet[cellIndex(map, x, z)] !== n) continue;
            const y = thing.level + 0.06;
            for (const [dx, dz, from, to] of [[0, -1, [0, 0], [1, 0]], [0, 1, [0, 1], [1, 1]], [-1, 0, [0, 0], [0, 1]], [1, 0, [1, 0], [1, 1]]]) {
              const i = cellIndex(map, x + dx, z + dz);
              if (i < 0 || map.wet[i] !== n) lines.push([[x + from[0], y, z + from[1]], [x + to[0], y, z + to[1]], tone]);
            }
          }
        }
        break;
      }
      case "falls": {
        const [ux, uz] = turn(thing.width / 2, 0, thing.yaw);
        lines.push(...marks.over([[thing.x - ux, thing.z - uz], [thing.x + ux, thing.z + uz]], tone, { lift: 0.25 }));
        break;
      }
      case "roads": {
        const course = courseOf(thing);
        const half = thing.width / 2;
        const side = (way) => course.map(({ x, z, dir: [dx, dz] }) => [x - dz * way * half, z + dx * way * half]);
        // Its ends are round.
        const cap = ({ x, z, dir: [dx, dz] }, way) => Array.from({ length: 13 }, (_, i) => {
          const a = (i / 12 - 0.5) * Math.PI;
          return [x + (dx * way * Math.cos(a) - dz * Math.sin(a)) * half, z + (dz * way * Math.cos(a) + dx * Math.sin(a)) * half];
        });
        const ends = courseFor(thing).closed || course.length < 2 ? [] : [cap(course[0], -1), cap(course.at(-1), 1)];
        for (const line of [side(-1), side(1), ...ends]) lines.push(...marks.over(line, tone, { lift: 0.07 }));
        break;
      }
      case "raised": case "ramps": {
        lines.push(...this.wayLines(kindOf(key), thing, tone));
        break;
      }
      case "pieces": {
        // Hidden pieces are chosen from the list.
        if (thing.hidden) lines.push(...marks.ring(thing.x, thing.z, 0.8, tone));
      }
    }
    void fills;
  }

  // ---------------------------------------------------------------- the tools' marks

  /**
   * The outline of a brush. @param {null | {x: number, z: number, radius: number, shape?: string}} at
   * @param {{tone?: string, cells?: boolean}} [o] `cells`: it works on whole cells
   */
  brush(at, { tone = "add", cells = false } = {}) {
    const { marks } = this;
    if (!at) {
      if (this.brushShown) marks.draw("brush", null);
      this.brushShown = false;
      return;
    }
    this.brushShown = true;
    const colour = TONES[tone];
    const { x, z, radius, shape = "round" } = at;
    let lines;
    if (cells) {
      const inside = [];
      eachCell(this.editor.map, at, (cx, cz, i) => inside.push(i));
      lines = this.rim(inside, colour);
    } else if (shape === "square") lines = marks.square(x - radius, z - radius, x + radius, z + radius, colour, { lift: 0.07 });
    else lines = marks.ring(x, z, Math.max(0.12, radius), colour, { lift: 0.07 });
    marks.draw("brush", { lines, width: 2.5, behind: 0.6 });
  }

  /** The outline of a raised path or ramp. */
  wayLines(kind, thing, tone) {
    const { map } = this.editor;
    const { marks } = this;
    if (kind === "ramps" && thing.kind !== "stone") {
      const { from: [ax, az], to: [bx, bz], width } = thing;
      const long = Math.hypot(bx - ax, bz - az) || 1;
      const [ux, uz] = [((bz - az) / long) * (width / 2), (-(bx - ax) / long) * (width / 2)];
      return marks.over([[ax + ux, az + uz], [bx + ux, bz + uz], [bx - ux, bz - uz], [ax - ux, az - uz]], tone, { closed: true, lift: 0.06 });
    }
    const surface = surfaceOf(map);
    const box = surface.boxes.get(thing.id);
    if (!box || box.x1 <= box.x0) return [];
    const inside = raisedShape(map, thing.id);
    const { x0, z0, w } = surface.area;
    const cells = [];
    // Of a cell that is cut slantwise at the edge, only its half belongs to the path; the line runs along the cut.
    const cuts = [];
    for (let z = box.z0; z < box.z1; z++) {
      for (let x = box.x0; x < box.x1; x++) {
        const i = (z - z0) * w + x - x0;
        const cut = surface.cuts.get(i);
        if (!cut) {
          if (inside(x + 0.5, z + 0.5) < 0) cells.push(i);
          continue;
        }
        const mine = cut.halves.filter(({ region }) => region && surface.things[region.owner].id === thing.id);
        if (mine.length === 2) cells.push(i);
        else if (mine.length === 1) {
          const [{ h }] = mine;
          const [a, b] = cut.down ? [0, 3] : [1, 2];
          cuts.push([[x + (a & 1), h[a] + 0.07, z + (a >> 1)], [x + (b & 1), h[b] + 0.07, z + (b >> 1)], tone]);
        }
      }
    }
    return [...this.rim(cells, tone, { heights: surface.heights, beside: (i) => surface.cuts.has(i) }), ...cuts];
  }

  /**
   * The outline of some cells, as lines for `marks.draw`. At a cliff two cells meet at different heights: the line follows the cells
   * inside, and goes up and down between them. @param {number[]} cells their places in the map's layers
   * @param {{heights?: Float32Array, beside?: (i: number) => boolean}} [o] `beside`: no line towards such a cell
   */
  rim(cells, colour, { heights = this.editor.map.heights, beside = () => false } = {}) {
    const { map } = this.editor;
    const { x0, z0, w, d } = area(map);
    const inside = new Uint8Array(w * d);
    for (const i of cells) inside[i] = 1;
    const lines = [];
    const ends = new Map();
    const point = (i, k) => {
      const p = [x0 + (i % w) + (k & 1), heights[i * 4 + k] + 0.07, z0 + Math.floor(i / w) + (k >> 1)];
      const key = (p[2] - z0) * (w + 1) + p[0] - x0;
      const end = ends.get(key);
      if (!end) ends.set(key, [p[1], p[1], p]);
      else ends.set(key, [Math.min(end[0], p[1]), Math.max(end[1], p[1]), p]);
      return p;
    };
    for (const i of cells) {
      const x = i % w;
      for (const [on, j, a, b] of [[i >= w, i - w, 0, 1], [i < w * (d - 1), i + w, 2, 3], [x > 0, i - 1, 0, 2], [x < w - 1, i + 1, 1, 3]]) if (!on || (!inside[j] && !beside(j))) lines.push([point(i, a), point(i, b), colour]);
    }
    for (const [low, high, [x, , z]] of ends.values()) if (high - low > 0.05) lines.push([[x, low, z], [x, high, z], colour]);
    return lines;
  }

  /** The cells that pieces will block. */
  blocks(pieces, bad = false) {
    const { marks } = this;
    const { kit } = this.editor;
    const tone = bad ? [1, 0.3, 0.22, 0.95] : [0.6, 0.95, 1, 0.9];
    const lines = [];
    for (const piece of pieces) {
      const info = kit.piece(piece.piece);
      const { scale = 1, yaw } = piece;
      const corner = (x, z) => {
        const [dx, dz] = turn(x * scale, z * scale, yaw);
        return [piece.x + dx, piece.z + dz];
      };
      const boxes = info.blocks.length ? info.blocks : [{ x: 0, z: 0, w: info.cells[0], d: info.cells[1], free: true }];
      for (const { x, z, w, d, free } of boxes) {
        lines.push(...marks.over([corner(x - w / 2, z - d / 2), corner(x + w / 2, z - d / 2), corner(x + w / 2, z + d / 2), corner(x - w / 2, z + d / 2)], free ? [...tone.slice(0, 3), 0.35] : tone, { closed: true, lift: 0.06 }));
      }
    }
    marks.draw("blocks", { lines, width: 2, behind: 0.5 });
  }

  // ---------------------------------------------------------------- what's always there

  /** The border of the place people walk in, and its cells. */
  grid() {
    const { editor, marks } = this;
    const { map, view, options } = editor;
    if (view.rig.mode === "game" || editor.walking) {
      marks.draw("grid", null);
      return;
    }
    const { min: [x0, z0], size: [w, d] } = map.grid;
    const lines = marks.square(x0, z0, x0 + w, z0 + d, [1, 0.95, 0.8, 0.5], { step: 1 });
    if (options.grid) {
      for (let x = x0 + 1; x < x0 + w; x++) lines.push(...marks.over([[x, z0], [x, z0 + d]], [1, 1, 1, x % 8 ? 0.13 : 0.34], { step: 1 }));
      for (let z = z0 + 1; z < z0 + d; z++) lines.push(...marks.over([[x0, z], [x0 + w, z]], [1, 1, 1, z % 8 ? 0.13 : 0.34], { step: 1 }));
    }
    marks.draw("grid", { lines, width: 1.25, behind: 0.1 });
  }

  /** Where monsters roam and warps lie. */
  places() {
    const { editor, marks } = this;
    const { map, view, options } = editor;
    if (view.rig.mode === "game" || !options.names || editor.walking) {
      marks.draw("places", null);
      return;
    }
    const lines = [];
    for (const { center: [x, z], radius } of map.spawners) lines.push(...marks.square(x - radius, z - radius, x + radius + 1, z + radius + 1, [1, 0.42, 0.36, 0.5]));
    for (const { cell: [x, z] } of map.warps) lines.push(...marks.square(x, z, x + 1, z + 1, [0.5, 0.78, 1, 0.9]));
    for (const { area: { min: [x, z], size: [w, d] } } of map.interiors) lines.push(...marks.square(x, z, x + w, z + d, [0.79, 0.65, 0.93, 0.7]));
    marks.draw("places", { lines, width: 1.75, behind: 0.25 });
  }

  /** The ground tinted by its height (the shader does that), and the height of every flat ground written on it. */
  heights(on) {
    const { view, map } = this.editor;
    this.heightsOn = on;
    view.stage.materials.shared.uHeights.value = on ? 1 : 0;
    this.levels = !on ? [] : flatGrounds(map, 4).map(({ x, y, z }) => ({ at: [x, y + 0.05, z], text: `${y}`, weak: true }));
    view.stage.wake();
  }

  /** Every cell coloured by whether people can walk there. */
  walkable(on) {
    const { editor, marks } = this;
    const { map, live: { grid } } = editor;
    if (!on) return marks.draw("walk", null);
    const steps = grid.reachable(...map.player_spawn);
    this.steps = steps;
    const COLOURS = { [WHY.thing]: [0.95, 0.35, 0.28, 0.42], [WHY.scenery]: [0.95, 0.35, 0.28, 0.42], [WHY.water]: [0.3, 0.55, 1, 0.4], [WHY.steep]: [1, 0.62, 0.2, 0.45], [WHY.hand]: [0.82, 0.3, 0.75, 0.5] };
    const fills = [];
    const lines = [];
    const LIFT = 0.05;
    for (let j = 0; j < grid.d; j++) {
      for (let i = 0; i < grid.w; i++) {
        const n = j * grid.w + i;
        const h = grid.heights;
        const [x, z] = [grid.x0 + i, grid.z0 + j];
        const why = grid.why[n];
        const colour = why !== WHY.free ? COLOURS[why] : steps[n] < 0 ? [0.95, 0.85, 0.25, 0.42] : [0.35, 0.9, 0.45, 0.2];
        const m = 0.04;
        fills.push([[[x + m, h[n * 4] + LIFT, z + m], [x + m, h[n * 4 + 2] + LIFT, z + 1 - m], [x + 1 - m, h[n * 4 + 3] + LIFT, z + 1 - m], [x + 1 - m, h[n * 4 + 1] + LIFT, z + m]], colour]);
        // Edges too high to step over, between two free cells.
        if (why !== WHY.free) continue;
        const wall = [1, 0.62, 0.2, 0.95];
        if (grid.isFree(x + 1, z) && !grid.passable(x, z, 1, 0)) lines.push([[x + 1, Math.max(h[n * 4 + 1], h[(n + 1) * 4]) + 0.08, z], [x + 1, Math.max(h[n * 4 + 3], h[(n + 1) * 4 + 2]) + 0.08, z + 1], wall]);
        if (grid.isFree(x, z + 1) && !grid.passable(x, z, 0, 1)) lines.push([[x, Math.max(h[n * 4 + 2], h[(n + grid.w) * 4]) + 0.08, z + 1], [x + 1, Math.max(h[n * 4 + 3], h[(n + grid.w) * 4 + 1]) + 0.08, z + 1], wall]);
      }
    }
    marks.draw("walk", { fills, lines, width: 3, behind: 0.12 });
  }

  /** Why nobody can walk on a cell, in words; null if they can. */
  why([x, z]) {
    const { map, live: { grid } } = this.editor;
    const i = grid.index(x, z);
    if (i < 0) return "Outside the part of the map where people walk.";
    const why = grid.why[i];
    const text = {
      [WHY.thing]: "Something stands here.", [WHY.scenery]: "Blocked by the scenery.", [WHY.water]: "The water is too deep to wade.", [WHY.steep]: "Too steep to stand on.", [WHY.hand]: "Blocked by hand.",
    }[why];
    if (text) return text;
    if (this.steps && !(this.steps[i] >= 0)) return "Free, but there is no way here from where the player starts.";
    return map.walk?.[cellIndex(map, x, z)] === WALK.open ? "Opened by hand." : null;
  }

  // ---------------------------------------------------------------- names

  labels() {
    const { editor } = this;
    const { map, view, selection, hover, options, catalog } = editor;
    if (!map || editor.walking) return editor.walking?.labels() ?? [];
    const game = view.rig.mode === "game";
    const out = [];
    const at = ([x, z], up) => [x + 0.5, view.heightAt(x + 0.5, z + 0.5) + up, z + 0.5];
    const strong = (key) => selection.has(key) || hover === key;
    const thing = (key) => partsOfKey(key);
    for (const npc of map.npcs) {
      const key = `npcs ${npc.uid}`;
      if (game) {
        // The game itself shows a bubble over whoever has something to offer, and nothing else.
        if (npc.role) out.push({ at: at(npc.cell, HEIGHTS.bubble), bubble: npc.role, text: strong(key) ? npc.name : undefined, strong: true, thing: thing(key) });
      } else if (options.names || strong(key)) out.push({ at: at(npc.cell, 0), tall: HEIGHTS.name, text: npc.name || "Nobody yet", tone: LABELS.npcs, strong: strong(key), thing: thing(key) });
    }
    if (game) {
      if (hover && !selection.size) void 0;
      return out;
    }
    const show = (key) => options.names || strong(key);
    for (const s of map.spawners) {
      const key = `spawners ${s.uid}`;
      if (show(key)) out.push({ at: at(s.center, HEIGHTS.monsters), text: `${s.count} x ${mobLook(catalog, s.mob)?.name ?? "no monster yet"}`, tone: LABELS.spawners, strong: strong(key), thing: thing(key) });
    }
    for (const w of map.warps) {
      const key = `warps ${w.uid}`;
      if (show(key)) out.push({ at: at(w.cell, 2.1), text: w.to ? `to ${editor.levelName(w.to)}` : "leads nowhere yet", tone: LABELS.warps, strong: strong(key), thing: thing(key) });
    }
    for (const room of map.interiors) {
      const key = `interiors ${room.uid}`;
      const { min: [x, z], size: [w, d] } = room.area;
      if (show(key)) out.push({ at: [x + w / 2, view.heightAt(x + w / 2, z + d / 2) + 1, z + d / 2], text: room.name || "Room", tone: LABELS.interiors, strong: strong(key), thing: thing(key) });
    }
    for (const lamp of map.lamps) {
      const key = `lamps ${lamp.uid}`;
      const css = lamp.color.map((v) => Math.round(Math.min(1, v) ** (1 / 2.2) * 255)).join(" ");
      if (show(key)) out.push({ at: lamp.position, dot: `rgb(${css})`, strong: strong(key), text: strong(key) ? "Lamp" : undefined, thing: thing(key) });
    }
    if (show("player_spawn ")) out.push({ at: at(map.player_spawn, 0), tall: HEIGHTS.name, text: "Player starts here", tone: LABELS.player_spawn, strong: strong("player_spawn "), thing: thing("player_spawn ") });
    return out;
  }
}
