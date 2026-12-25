// One frame: pose → volumes → layers of pixels, plus where the neck and hands are.
import { GBuffer } from './raster.js';
import { Shader, setPixel, toneColour } from './shade.js';
import { drawBody, G, headPoint, makeContext, SKULL, soleReach } from './figure.js';
import { makeView, snapToPixels, solve } from './skeleton.js';
import { asBody, measure } from './body.js';
import { defaultPalette, makeRamp } from './palette.js';
import { makePart, PARTS } from './parts.js';
import { stampFace } from './face.js';
import { sub, unapply } from './vec.js';

/** `ground` is the point on the ground the body stands on, as [x, y] from the top left corner. */
export const DEFAULT_CANVAS = { width: 128, height: 128, ground: [64, 116] };

/** The game mirrors the west side for the east, so these are never drawn on their own. */
const MIRROR_OF = { SE: 'SW', E: 'W', NE: 'NW' };

// Buffers are kept between frames: making them anew costs more than drawing.
const pools = new Map();

function pool(w, h) {
  const key = `${w}x${h}`;
  let p = pools.get(key);
  if (!p) {
    const n = w * h;
    p = { shader: new Shader(w, h), buffers: [], top: { z: new Float32Array(n), owner: new Uint8Array(n), trunk: new Uint8Array(n) }, base: { z: new Float32Array(n), owner: new Uint8Array(n), trunk: new Uint8Array(n) } };
    pools.set(key, p);
  }
  return p;
}

function buffer(p, i, w, h) {
  const gb = (p.buffers[i] ??= new GBuffer(w, h));
  gb.reset();
  return gb;
}

const FRONT = 1; // in front of something already there
const HIDDEN = 2; // behind something already there
const ALONE = 3; // nothing else there

// Torso and legs, and what is worn on them (see G in figure.js; +10 cuffs, +20 soles).
const TRUNK = new Uint8Array(256);
for (const g of [G.torso, G.legR, G.legL]) for (const more of [0, 10, 20]) TRUNK[g + more] = 1;
TRUNK[G.extra + 9] = 1; // plates and straps round the hips

/**
 * Lays a buffer over what is already there and says, per pixel, how it lies. An outer garment may
 * be `slack` px behind what it is worn over and still win: thick trousers mustn't poke through a
 * tunic. An arm in front of the tunic is another matter, so that only holds on torso and legs.
 */
function layOver(gb, top, owner, slack, worn = false) {
  const lies = new Uint8Array(gb.w * gb.h);
  for (let y = gb.y0; y <= gb.y1; y++) {
    for (let i = y * gb.w + gb.x0, e = y * gb.w + gb.x1; i <= e; i++) {
      if (!gb.mat[i]) continue;
      if (!top.owner[i]) {
        lies[i] = ALONE;
        top.z[i] = gb.z[i];
        top.owner[i] = owner;
        top.trunk[i] = worn ? TRUNK[gb.group[i]] : 0;
      } else if (gb.z[i] >= top.z[i] - (worn && top.trunk[i] && TRUNK[gb.group[i]] ? 3.2 : slack)) {
        lies[i] = FRONT;
        if (gb.z[i] > top.z[i]) top.z[i] = gb.z[i];
        top.owner[i] = owner;
        top.trunk[i] = worn ? TRUNK[gb.group[i]] : 0;
      } else lies[i] = HIDDEN;
    }
  }
  return lies;
}

/**
 * A knee pushing through a skirt here and there leaves crumbs of the layer below. Closes such small
 * gaps: hidden patches of torso or leg wholly surrounded by the garment.
 */
function closeGaps(gb, lies, top, owner, largest = 16) {
  const { w } = gb;
  const done = new Uint8Array(lies.length);
  for (let y = Math.max(1, gb.y0); y <= Math.min(gb.h - 2, gb.y1); y++) {
    for (let x = Math.max(1, gb.x0); x <= Math.min(w - 2, gb.x1); x++) {
      const start = y * w + x;
      if (lies[start] !== HIDDEN || done[start]) continue;
      const patch = [start];
      done[start] = 1;
      let closed = true;
      for (let n = 0; n < patch.length; n++) {
        const i = patch[n];
        if (!top.trunk[i] || !TRUNK[gb.group[i]]) closed = false;
        for (const j of [i - 1, i + 1, i - w, i + w]) {
          if (lies[j] === HIDDEN && !done[j]) {
            done[j] = 1;
            patch.push(j);
          } else if (!lies[j]) closed = false;
        }
      }
      if (!closed || patch.length > largest) continue;
      for (const i of patch) {
        lies[i] = FRONT;
        top.owner[i] = owner;
      }
    }
  }
}

const WORN = new Set(['legs', 'top', 'over', 'belt', 'back', 'feet', 'armour']);

/**
 * Draws one frame.
 *
 * @param {object} options
 * @param {string|object} [options.body] a preset name or a body (see `makeBody`)
 * @param {object} [options.pose] a pose (see `REST_POSE`); `ANIMATIONS.walk.frames[0]`
 * @param {string} [options.view] 'S', 'SW', 'W', 'NW', 'N' or an eastern one, which is the mirror image
 *   of its western twin, as in the game (`trueEast: true` really draws the other side)
 * @param {Array} [options.parts] what it wears: `{type, id?, params?, colors?}`, in any order
 * @param {object} [options.palette] colours or ramps: skin, hair, eyes, underwear
 * @param {object} [options.canvas] `{width, height, ground: [x, y]}`
 * @param {boolean} [options.shadows] the layer 'shade': shadows of clothes on bare skin (default true)
 * @returns {{width, height, layers: Array<{id, z, part, side, rgba}>, anchors: object}} layers from
 *   back to front. 'body' and 'head' never depend on the parts, so costumes can share them.
 */
export function renderFrame(options = {}) {
  const { view = 'S', shadows = true, trueEast = false } = options;
  if (MIRROR_OF[view] && !trueEast) return mirrorFrame(renderFrame({ ...options, view: MIRROR_OF[view], canvas: mirrorCanvas(options.canvas) }), view);

  const { width: w, height: h, ground } = { ...DEFAULT_CANVAS, ...options.canvas };
  const body = asBody(options.body);
  const palette = options.palette?.skin?.tones ? options.palette : defaultPalette(options.palette);
  const p = pool(w, h);
  const { shader, top, base } = p;
  const m = measure(body);
  const ctx = placeBody(m, poseFor(options.pose, view), view, ground);

  // The bare body and head.
  const materials = [{ kind: 'skin', ramp: palette.skin }, { kind: 'matte', ramp: palette.underwear }];
  const bodyGb = buffer(p, 0, w, h);
  const headGb = buffer(p, 1, w, h);
  drawBody(bodyGb, headGb, ctx, { skin: 0, cloth: 1 });
  shader.tidy(bodyGb);
  shader.tidy(headGb);
  base.owner.fill(0);
  layOver(bodyGb, base, 1, 0, true);
  const headLies = layOver(headGb, base, 2, 0.2);
  const bodyTone = shader.tones(bodyGb, materials, base, 1);
  const headTone = shader.tones(headGb, materials, base, 2);
  const blank = () => new Uint8ClampedArray(w * h * 4);
  const seen = (l) => l === FRONT || l === ALONE;
  const layers = [
    { id: 'body', z: 0, side: 'front', rgba: shader.paint(bodyGb, materials, bodyTone) ?? blank() },
    { id: 'head', z: 10, side: 'front', rgba: shader.paint(headGb, materials, headTone, (i) => seen(headLies[i])) ?? blank() },
  ];
  const stamped = new Uint8Array(w * h);
  stampFace(ctx, palette, (x, y, colour) => {
    if (x < 0 || y < 0 || x >= w || y >= h) return;
    const i = y * w + x;
    if (seen(headLies[i]) && headTone[i] < 5 && headGb.group[i] === G.head) {
      setPixel(layers[1].rgba, i, colour);
      stamped[i] = 1;
    }
  });

  // Clothes, from the skin outwards.
  const parts = (options.parts ?? [])
    .map((q) => ({ ...makePart(q.type, q), def: PARTS[q.type] }))
    .sort((a, b) => a.def.rank - b.def.rank);
  top.z.set(base.z);
  top.owner.set(base.owner);
  top.trunk.set(base.trunk);
  const hats = parts.filter((q) => q.def.hides).map((q) => q.def.hides(ctx, q.params));
  const drawn = parts.map((part, n) => {
    const { def } = part;
    const mats = {};
    for (const key in def.colors) {
      const { kind = 'cloth' } = def.colors[key];
      const colour = key === 'main' && def.slot === 'hair' && !options.parts.some((q) => q.type === part.type && q.colors?.main) ? palette.hair : part.colors[key];
      mats[key] = materials.length;
      materials.push({ kind, ramp: colour.tones ? colour : makeRamp(colour, { contrast: kind === 'metal' ? 1.3 : kind === 'hair' ? 1.1 : 1 }) });
    }
    const gb = buffer(p, n + 2, w, h);
    def.draw(gb, ctx, part.params, mats, parts);
    if (def.slot === 'hair' && hats.length) underHat(gb, ctx, hats);
    shader.tidy(gb);
    const worn = WORN.has(def.slot);
    const lies = layOver(gb, top, n + 3, 0.35, worn);
    if (worn) closeGaps(gb, lies, top, n + 3);
    return { part, gb, lies };
  });

  drawn.forEach(({ part, gb, lies }, n) => {
    const tone = shader.tones(gb, materials, top, n + 3);
    let front = 0;
    let hidden = 0;
    if (part.def.split) {
      for (let y = gb.y0; y <= gb.y1; y++) {
        for (let i = y * w + gb.x0, e = y * w + gb.x1; i <= e; i++) {
          if (lies[i] === FRONT) front++;
          else if (lies[i] === HIDDEN) hidden++;
        }
      }
    }
    const loose = hidden > front; // where nothing else is, keep it with its bigger half
    const inFront = (i) => lies[i] === FRONT || (lies[i] === ALONE && !loose);
    const add = (side, z, rgba) => rgba && layers.push({ id: side === 'back' ? `${part.id}:back` : part.id, z, part: part.id, side, rgba });
    if (part.def.split) add('back', -part.def.rank - n * 0.01, shader.paint(gb, materials, tone, (i) => !inFront(i)));
    add('front', 100 + part.def.rank + n * 0.01, shader.paint(gb, materials, tone, inFront));
  });

  if (shadows && drawn.length) {
    const rgba = new Uint8ClampedArray(w * h * 4);
    if (castOnto(rgba, bodyGb, bodyTone, 1) + castOnto(rgba, headGb, headTone, 2)) layers.push({ id: 'shade', z: 20, side: 'front', rgba });
  }

  layers.sort((a, b) => a.z - b.z);
  return { width: w, height: h, view, mirrored: false, layers, anchors: findAnchors(ctx, base, w, h) };

  /** Skin right under a hem, a sleeve or a fringe gets one tone darker. */
  function castOnto(rgba, gb, tone, owner) {
    let count = 0;
    for (let y = Math.max(2, gb.y0); y <= gb.y1; y++) {
      for (let x = Math.max(1, gb.x0); x <= gb.x1; x++) {
        const i = y * w + x;
        if (!gb.mat[i] || top.owner[i] !== owner || stamped[i] || tone[i] < 1 || tone[i] > 4) continue;
        for (const q of [i - w, i - w - 1, i - 2 * w]) {
          if (top.owner[q] > 2 && top.z[q] - gb.z[i] > 0.8) {
            setPixel(rgba, i, toneColour(materials[gb.mat[i] - 1].ramp, tone[i] - 1));
            count++;
            break;
          }
        }
      }
    }
    return count;
  }
}

/** The pose as drawn in one view: `byView: {NW: {...}}` in a pose changes fields for that view only. */
export function poseFor(pose, view) {
  const own = pose?.byView?.[view];
  return own ? { ...pose, ...own } : pose;
}

/** Solves the pose and puts it on the canvas, standing on the same line in every view. */
export function placeBody(m, pose, view, ground = DEFAULT_CANVAS.ground) {
  const flat = makeView(view, [0, 0]);
  const rest = makeContext(snapToPixels(solve(m, {}), flat), flat);
  const eye = makeView(view, [ground[0], ground[1] - Math.round(soleReach(rest))]);
  return makeContext(snapToPixels(solve(m, pose), eye), eye);
}

/** Takes away the hair a hat would crush. */
function underHat(gb, ctx, hats) {
  const h = ctx.m.head;
  const c = headPoint(ctx, SKULL.at);
  for (let y = gb.y0; y <= gb.y1; y++) {
    for (let x = gb.x0; x <= gb.x1; x++) {
      const i = y * gb.w + x;
      if (!gb.mat[i]) continue;
      const v = unapply(ctx.F.head, sub([x + 0.5, y + 0.5, gb.z[i]], c));
      const [hx, hy, hz] = [v[0] / (SKULL.r[0] * h), v[1] / (SKULL.r[1] * h), v[2] / (SKULL.r[2] * h)];
      if (hats.some((test) => test(hx, hy, hz))) gb.mat[i] = 0;
    }
  }
}

/**
 * Where the game hangs a head or a weapon. Positions are lines between canvas pixels: x 64 lies between
 * columns 63 and 64, so mirroring is `width - x`. `behind` = drawn under the body.
 */
function findAnchors(ctx, base, w, h) {
  const { J, F, m } = ctx;
  const out = {
    neck: { x: J.neck[0], y: J.neck[1], depth: J.neck[2], behind: false },
    head: { x: J.head[0], y: J.head[1], depth: J.head[2], behind: false },
  };
  // The neck point heads hang from is the top of the bare neck.
  const lean = Math.atan2(F.head[1][0], -F.head[1][1]);
  out.neck.angle = out.head.angle = (lean * 180) / Math.PI;
  // Distance towards the viewer along the ground. Plain depth would call every low hand far away,
  // because the camera looks down.
  const near = (p) => p[2] * ctx.view.cosPitch + p[1] * ctx.view.sinPitch;
  const trunk = (near(J.chest) + near(J.pelvis)) / 2;
  const lying = Math.abs(ctx.pose.tilt?.[0] ?? 0) > 45;
  out.neck.behind = !lying && near(J.neck) < near(J.chest) - m.r.neck * 1.5;
  for (const side of ['R', 'L']) {
    const [x, y, depth] = J['hand' + side];
    const grip = F['hand' + side][1];
    const i = Math.min(h - 1, Math.max(0, Math.floor(y))) * w + Math.min(w - 1, Math.max(0, Math.floor(x)));
    // Covered by the body or head at that spot, or simply on its far side.
    const covered = base.owner[i] && base.z[i] > depth + m.r.hand * 1.6;
    out['hand' + side] = {
      x, y, depth,
      behind: !!covered || (!lying && near([x, y, depth]) < trunk - m.r.hand),
      // Which way a held weapon points on the canvas: 0 = up, 90 = right. `length` 1 = seen full length.
      angle: (Math.atan2(grip[0], -grip[1]) * 180) / Math.PI,
      length: Math.hypot(grip[0], grip[1]),
    };
  }
  // Joints sit on whole pixels; rounding only takes away what floating point left behind.
  for (const k in out) {
    const a = out[k];
    a.x = Math.round(a.x);
    a.y = Math.round(a.y);
    for (const n of ['depth', 'angle', 'length']) if (n in a) a[n] = Math.round(a[n] * 100) / 100;
  }
  return out;
}

const mirrorCanvas = (canvas) => {
  const c = { ...DEFAULT_CANVAS, ...canvas };
  return { ...c, ground: [c.width - c.ground[0], c.ground[1]] };
};

/** The mirror image of a frame, as the game shows it on the other side. */
export function mirrorFrame(frame, view = frame.view) {
  const { width: w, height: h } = frame;
  const layers = frame.layers.map((layer) => {
    const from = new Uint32Array(layer.rgba.buffer);
    const rgba = new Uint8ClampedArray(layer.rgba.length);
    const to = new Uint32Array(rgba.buffer);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) to[y * w + x] = from[y * w + w - 1 - x];
    return { ...layer, rgba };
  });
  const anchors = {};
  for (const k in frame.anchors) {
    const a = frame.anchors[k];
    anchors[k] = { ...a, x: w - a.x, angle: -a.angle };
  }
  return { ...frame, view, mirrored: !frame.mirrored, layers, anchors };
}

/** All layers of a frame in one picture. `skip(layer)` leaves some out. */
export function flatten(frame, skip = null) {
  const out = new Uint8ClampedArray(frame.width * frame.height * 4);
  const to = new Uint32Array(out.buffer);
  for (const layer of frame.layers) {
    if (skip && skip(layer)) continue;
    const from = new Uint32Array(layer.rgba.buffer);
    for (let i = 0; i < to.length; i++) if (from[i]) to[i] = from[i];
  }
  return out;
}
