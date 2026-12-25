/** Pictures to draw from: the posable body or a sheet of the game, faint, on the same frames and directions as the character's own. They aren't exported. */

import { ANIMATIONS } from "../../lib/rig/index.js";
import { asReference, fromRig, slimPose, usual } from "../../lib/character/create.js";
import { flatCel, wornBy } from "../../lib/character/composite.js";
import * as edit from "../../lib/character/edit.js";
import { VIEW_LISTS, keyOf, pictures } from "../../lib/character/model.js";
import { change } from "./app.js";
import { CharacterDoc } from "./doc.js";
import { drawFrames, drawKeys } from "./rig.js";
import { readSheet } from "./sheetfiles.js";

export const POSABLE = "rig";

/** What can be drawn from, for a chooser. */
export const guideItems = (catalog) => [
  { id: POSABLE, name: "The posable body", detail: "in the poses the game asks for", thumb: { icon: "person" } },
  ...catalog.sprites.filter((s) => s.kind === "body" && !s.error),
];

/**
 * The pictures of a guide for a character's frames.
 * @param {object} model @param {string} from {@link POSABLE}, or a sheet as content writes it @param {string[] | null} [animations] only for these
 * @param {(done: number, all: number) => void} [onprogress]
 * @returns {Promise<{cels: Map<string, object>, anchors: Map<string, object>}>} by frame and direction; `anchors`: where its neck and hands are, if it knows
 */
export async function guideFor(model, from, animations = null, onprogress) {
  const wanted = model.animations.filter((a) => !animations || animations.includes(a.id));
  if (from !== POSABLE) {
    const { models, image } = await readSheet(from);
    return { cels: asReference({ ...model, animations: wanted }, models, image), anchors: new Map() };
  }
  const { model: body } = fromRig({ hair: null });
  body.canvas = structuredClone(model.canvas);
  // The same frames, each with the pose of the same moment.
  body.animations = wanted.filter((a) => ANIMATIONS[a.id]).map((a) => {
    const poses = ANIMATIONS[a.id].frames;
    return { ...a, frames: a.frames.map((f, i) => ({ id: f.id, pose: slimPose(poses[Math.floor((i / a.frames.length) * poses.length)]), anchors: {} })) };
  });
  const doc = new CharacterDoc(body);
  await drawFrames(doc, { onprogress });
  const stack = wornBy(body, null);
  const cels = new Map();
  for (const { key } of pictures(body)) {
    const cel = flatCel(body, doc.celOf, stack, key, { headless: Boolean(model.headless) });
    if (cel) cels.set(key, cel);
  }
  const anchors = new Map(body.animations.flatMap((a) => a.frames.flatMap((f) => Object.entries(f.anchors).map(([view, x]) => [`${f.id}/${view}`, x]))));
  return { cels, anchors };
}

/**
 * Adds an animation, and goes there. Empty frames get the pictures to draw over that the other animations have.
 * @param {import("./app.js").App} app
 * @param {{id: string, like?: string | null, posed?: boolean, count?: number, views?: string | null}} o `like`: a copy of this one. `posed`: as the posable
 *   body does it. Otherwise empty frames: as many, as fast and from the sides as the game usually has them
 */
export async function addAnimation(app, { id, like = null, posed = false, count, views = null }) {
  const usually = usual(id);
  const guides = like || posed ? [] : app.model.layers.filter((l) => l.kind === "ref" && l.guide);
  // All the slow work goes first, so that it's one step in the undo history.
  const planned = { ...app.model, animations: [{ id, ...usually, views: views ?? usually.views, frames: Array.from({ length: count ?? usually.count }, (_, i) => ({ id: `plan${i}`, pose: null, anchors: {} })) }] };
  const drawn = [];
  for (const layer of guides) drawn.push({ layer, ...(await guideFor(planned, layer.guide).catch(() => ({ cels: new Map(), anchors: new Map() }))) });
  await change(app, `add the animation ${id}`, (tx) => {
    const hit = usually.hit_frame === null ? null : Math.min(usually.hit_frame, (count ?? usually.count) - 1);
    const made = edit.addAnimation(tx, like ? { id, like } : { id, ...usually, hit_frame: hit, count: count ?? usually.count, views: views ?? usually.views });
    if (like && views && views !== made.views) edit.setViews(tx, id, views);
    if (posed) {
      made.frames.forEach((f, i) => (f.pose = slimPose(ANIMATIONS[id].frames[i])));
      drawKeys(tx, pictures(tx.model, [id]).map((p) => p.key));
    }
    for (const { layer, cels, anchors } of drawn) {
      made.frames.forEach((f, i) => {
        for (const view of VIEW_LISTS[made.views]) {
          const planKey = keyOf(`plan${i}`, view);
          if (cels.has(planKey)) tx.set(layer.id, keyOf(f.id, view), cels.get(planKey));
          if (anchors.has(planKey)) f.anchors[view] ??= anchors.get(planKey);
        }
      });
    }
  });
  app.go({ animation: id, index: 0 });
}
