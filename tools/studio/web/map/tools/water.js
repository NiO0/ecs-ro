/** Ponds, streams and waterfalls. */

import { curve, digDown, digPond, disc, eraseWater, fallLacks, fallParts, fallPlace, fitFall, groundHeight, joinFalls, mergeDirty, removeWater, setWhere, shoreLevel, strokePoints, strokeWater } from "/lib/map/index.js";
import { toast } from "/shared/ui.js";
import { PLACES, makeWay } from "../clearing.js";
import { inEachOther } from "../items.js";
import { placeFall } from "../waterways.js";
import { waterUnder } from "./select.js";

const NO_CLIFF = "There is no cliff here for water to fall over. Make one with Ground, Layout: drag a box, and it stands a step higher.";
const CLIFF_NEAR = "Water falls over the edge of a cliff. Point at the edge itself: the nearest one is a few cells from here.";

export const WATER_MODES = [
  { value: "pond", label: "Pond", icon: "water", title: "Ponds and lakes" },
  { value: "stream", label: "Stream", icon: "stream", title: "Streams" },
  { value: "fall", label: "Waterfall", icon: "falls", title: "Waterfalls" },
  { value: "dry", label: "Dry up", icon: "eraser", title: "Take water away" },
];

/** What a place that was found says about a fall there. */
const pick = ({ x, z, yaw, width }) => ({ x, z, yaw, width });

export class WaterTool {
  id = "water";
  name = "Water";
  icon = "water";
  needsGround = true;

  constructor(editor) {
    this.editor = editor;
    this.mode = "pond";
    this.radius = 3;
    this.width = 3.2;
    this.depth = 1.6;
    /** How far the surface lies under the ground it's dug into. */
    this.under = 0.3;
    this.speed = 1.1;
    this.fallWidth = 3;
    /** Whether a waterfall gets as wide as the water that comes over its edge. */
    this.fits = true;
    this.points = [];
    this.listeners = new Set();
    this.stroke = null;
    this.placed = null;
    this.shownFall = null;
    // The ground may have changed under the place that was found.
    editor.on("edit", () => (this.placed = null));
  }

  get hint() {
    return {
      pond: "Drag to dig a pond and fill it. Start in water to make that bigger.",
      stream: this.points.length ? "Click to lead the stream on; it runs towards the last point. Enter or a double click finishes it." : "Click from the spring to the mouth, one point after the other. Or drag to draw it. Over the edge of a cliff it falls.",
      fall: "Click near the edge of a cliff: the waterfall finds its place by itself.",
      dry: "Drag to dry water up. Shift also fills the bed with ground again.",
    }[this.mode];
  }

  set(fields) {
    Object.assign(this, fields);
    if ("mode" in fields) this.points = [];
    for (const listener of this.listeners) listener();
    this.editor.showHint();
    this.show(this.editor.spot);
  }

  stop() {
    this.cancel();
    this.showFall(null);
    this.editor.showBrush(null);
  }
  leave() {
    this.showFall(null);
    if (!this.stroke) this.editor.showBrush(null);
  }

  show(spot) {
    const { editor } = this;
    if (editor.tool !== this || !spot) return;
    const { marks } = editor.view;
    const { x, z } = spot.earth;
    if (this.mode !== "fall") this.showFall(null);
    if (this.mode === "stream") {
      editor.showBrush({ x, z, radius: this.width / 2 }, { tone: "water" });
      const line = this.stroke?.trail ?? this.points;
      if (!line.length) return marks.draw("blocks", null);
      const way = curve([...line, [x, z]], 8);
      const arrows = [];
      for (let i = 10; i < way.length; i += 14) {
        const [[ax, az], [bx, bz]] = [way[i - 1], way[i]];
        const long = Math.hypot(bx - ax, bz - az) || 1;
        const [ux, uz] = [(bx - ax) / long, (bz - az) / long];
        for (const s of [-1, 1]) arrows.push(...marks.over([[bx, bz], [bx - ux * 0.5 + uz * 0.35 * s, bz - uz * 0.5 - ux * 0.35 * s]], [0.6, 0.9, 1, 1]));
      }
      marks.draw("blocks", { lines: [...marks.over(way, [0.45, 0.8, 1, 1]), ...arrows], width: 2.5, behind: 0.7 });
      return;
    }
    if (this.mode === "fall") {
      const place = this.placeAt(x, z);
      editor.showBrush(null);
      this.showFall(place);
      if (!place) {
        editor.say(NO_CLIFF, { brief: true });
        return marks.draw("blocks", { lines: marks.ring(x, z, 0.4, [1, 0.35, 0.25, 1]), width: 2.5 });
      }
      editor.say(this.wordsFor(place), { brief: true });
      return marks.draw("blocks", null);
    }
    marks.draw("blocks", null);
    editor.showBrush({ x, z, radius: this.radius }, { tone: this.mode === "dry" ? "erase" : "water" });
  }

  move(spot) {
    this.show(spot);
  }

  /** The best place for a waterfall near a point, or null. It's asked for with every move of the pointer, so the last answer is kept. */
  placeAt(x, z) {
    const { map } = this.editor;
    const sign = [Math.round(x * 4), Math.round(z * 4), this.fallWidth, this.fits].join();
    if (sign !== this.placed?.sign) {
      const place = fallPlace(map, x, z, { width: this.fallWidth });
      this.placed = { sign, place: place && this.fits ? fitFall(map, place) : place };
    }
    return this.placed.place;
  }

  /** Where the water of a fall would come from, and where it would go. */
  wordsFor(place) {
    const { above, below } = (place.lacks ??= fallLacks(this.editor.map, { id: "", top: null, bottom: null, ...pick(place) }));
    const from = above ? "The water behind it is led here." : place.above ? "The water behind it falls here." : "No water behind it: it wells up between stones.";
    return `${from} ${below ? "It gets a way to the water below." : place.below ? "It falls into the water below." : "It gets a small pool at its foot."}`;
  }

  /** Shows the waterfall itself where a click would put it. */
  showFall(place) {
    const { view, map, kit } = this.editor;
    const sign = place ? [place.x, place.z, place.yaw, place.width].join() : null;
    if (sign === this.shownFall) return;
    this.shownFall = sign;
    view.land?.preview(place ? fallParts(map, { top: null, bottom: null, ...pick(place) }, kit) : [], place);
  }

  down(spot) {
    const { editor } = this;
    if (!editor.canBuild()) return;
    const { map, doc } = editor;
    const { x, z } = spot.earth;
    if (this.mode === "stream") {
      this.stroke = { from: [spot.x, spot.y], trail: null, start: [x, z] };
      return;
    }
    if (this.mode === "fall") {
      const place = this.placeAt(x, z);
      if (!place) return editor.say(fallPlace(map, x, z, { width: this.fallWidth, reach: 9 }) ? CLIFF_NEAR : NO_CLIFF, { time: 7000 });
      this.showFall(null);
      // A second click at the same place means that one, somewhere better: nobody wants two in each other.
      const there = map.falls.find((f) => inEachOther(f, place));
      if (there) {
        placeFall(editor, pick(place), there.id);
        editor.say("The waterfall that was here moved to this place. Delete takes it away.");
        return editor.select([`falls ${there.id}`]);
      }
      return editor.select([`falls ${placeFall(editor, pick(place))}`]);
    }
    if (this.mode === "dry") {
      this.stroke = { edit: doc.begin("dry up water"), last: null, level: shoreLevel(map, x, z, this.radius, 0) };
      this.strokeTo(spot);
      return;
    }
    const known = waterUnder(map, spot.earth);
    const clear = makeWay(editor, PLACES.water, "in the water");
    const edit = doc.begin(known ? "make water bigger" : "dig a pond");
    if (known) this.stroke = { edit, id: known.id, last: [x, z], clear };
    else {
      const level = shoreLevel(map, x, z, this.radius, this.under);
      const box = { x0: x - this.radius, z0: z - this.radius, x1: x + this.radius, z1: z + this.radius };
      const made = digPond(map, disc(x, z, this.radius), { level, depth: this.depth, box });
      this.stroke = { edit, id: made.water.id, last: [x, z], made: true, clear };
      edit.apply(made.dirty);
    }
  }

  drag(spot) {
    const { stroke } = this;
    if (!stroke) return;
    if (this.mode === "stream") {
      const { x, z } = spot.earth;
      if (!stroke.trail && !this.points.length && Math.hypot(spot.x - stroke.from[0], spot.y - stroke.from[1]) > 14) stroke.trail = [stroke.start];
      if (stroke.trail && Math.hypot(x - stroke.trail.at(-1)[0], z - stroke.trail.at(-1)[1]) > 2.5) stroke.trail.push([x, z]);
    } else this.strokeTo(spot);
    this.show(spot);
  }

  strokeTo(spot) {
    const { stroke, editor } = this;
    if (!stroke?.edit) return;
    const { map } = editor;
    // On the plane of the water: the bed sinks under the pointer while digging.
    const water = stroke.id && map.water.find((w) => w.id === stroke.id);
    const { x, z } = (water && editor.view.stage.planeUnder(spot.x, spot.y, water.level)) || spot.earth;
    if (stroke.last && Math.hypot(x - stroke.last[0], z - stroke.last[1]) < 0.25) return;
    let dirty;
    if (this.mode === "dry") {
      const points = stroke.last ? strokePoints(stroke.last, [x, z], this.radius) : [[x, z]];
      dirty = mergeDirty(...points.flatMap(([px, pz]) => {
        const bed = spot.shift ? setWhere(map, (cx, cz) => (Math.hypot(cx - px, cz - pz) < this.radius && groundHeight(map, cx, cz) < stroke.level ? -1 : 1), stroke.level) : null;
        return [eraseWater(map, { x: px, z: pz, radius: this.radius }), bed];
      }));
    } else dirty = strokeWater(map, stroke.id, stroke.last, [x, z], this.radius, { depth: this.depth });
    stroke.last = [x, z];
    if (dirty) stroke.edit.apply(dirty);
  }

  up(spot) {
    const { stroke, editor } = this;
    this.stroke = null;
    if (!stroke) return;
    if (this.mode === "stream") {
      const { x, z } = spot.earth;
      if (stroke.trail) {
        this.points = [...stroke.trail, [x, z]];
        this.finish();
      } else {
        this.points = [...this.points, [x, z]];
        this.set({});
      }
      return;
    }
    if (this.mode === "dry") this.dropEmpty(stroke.edit);
    else {
      const joined = joinFalls(editor.map, stroke.id);
      if (joined) stroke.edit.apply(joined);
    }
    const gone = stroke.clear?.();
    if (gone) stroke.edit.apply(gone);
    stroke.edit.done();
    if (stroke.made) editor.select([`water ${stroke.id}`], { quiet: true });
  }

  /** Bodies of water without a cell left are gone. */
  dropEmpty(edit) {
    const { map } = this.editor;
    const used = new Set(map.wet);
    for (let i = map.water.length; i > 0; i--) {
      if (!used.has(i)) edit.apply(removeWater(map, map.water[i - 1].id));
    }
  }

  finish() {
    const { editor } = this;
    const points = this.points.map((p) => p.map((v) => Math.round(v * 100) / 100));
    this.points = [];
    editor.view.marks.draw("blocks", null);
    if (points.length > 1) {
      const clear = makeWay(editor, PLACES.water, "in the water");
      const { waters, falls, edge, uneven } = editor.doc.change("dig a stream", (map) => {
        const made = digDown(map, points, { width: this.width, under: this.under, depth: this.depth, speed: this.speed });
        return { ...made, dirty: mergeDirty(made.dirty, ...made.waters.map((water) => joinFalls(map, water.id)), clear()) };
      });
      editor.select([...waters.map(({ id }) => `water ${id}`), ...falls.map(({ id }) => `falls ${id}`)], { quiet: true });
      if (uneven) editor.say("It runs at one level, that of the lowest ground, and is cut deep into the high ground. Water runs downhill only: draw it from the high ground to the low, and it falls over the edge.", { time: 9000 });
      else if (falls.length) editor.say(falls.length > 1 ? `It falls down ${falls.length} times on its way.` : "It falls over the edge of the cliff.", { time: 6000 });
      else if (edge) this.offerFall(edge);
    }
    this.set({});
  }

  /** A stream that ends at the edge of a cliff nearly always wants to go down there. @param {{x: number, z: number, dx: number, dz: number}} edge */
  offerFall({ x, z, dx, dz }) {
    const { editor } = this;
    const { map } = editor;
    const width = Math.max(1, Math.round(this.width));
    const find = () => {
      const near = fallPlace(map, x, z, { width });
      const place = near && fitFall(map, near, { least: width });
      const yaw = ((place?.yaw ?? 0) * Math.PI) / 180;
      // Down there where the stream runs to, and not over an edge beside it.
      return place && Math.sin(yaw) * dx + Math.cos(yaw) * dz > 0.5 && !map.falls.some((f) => inEachOther(f, place)) ? place : null;
    };
    if (!find()) return;
    toast("The stream runs up to the edge of the cliff.", { time: 12000, action: { label: "Let it fall down there", run: () => {
      const place = find();
      if (!place) return editor.say("The cliff has changed since then. Take Waterfall, and click its edge.");
      editor.select([`falls ${placeFall(editor, pick(place))}`]);
    } } });
  }

  double() {
    if (this.mode !== "stream") return;
    if (this.points.length > 2) this.points = this.points.slice(0, -1);
    this.finish();
  }
  enter() {
    if (!this.points.length) return false;
    this.finish();
    return true;
  }
  back() {
    if (!this.points.length) return false;
    this.set({ points: this.points.slice(0, -1) });
    return true;
  }
  escape() {
    if (!this.points.length) return false;
    this.set({ points: [] });
    this.editor.view.marks.draw("blocks", null);
    return true;
  }
  cancel() {
    this.stroke?.edit?.cancel();
    this.stroke = null;
    this.points = [];
    this.editor.view.marks.draw("blocks", null);
  }

  resize(way) {
    if (this.mode === "stream") this.set({ width: Math.min(14, Math.max(1.5, this.width + way * 0.5)) });
    else if (this.mode === "fall") this.set({ fallWidth: Math.min(14, Math.max(1, (this.fits && this.placed?.place ? Math.round(this.placed.place.width) : this.fallWidth) + way)), fits: false });
    else this.set({ radius: Math.min(20, Math.max(1, this.radius + way * 0.5)) });
    return true;
  }
}
