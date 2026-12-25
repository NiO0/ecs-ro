/** Changing the poses the rig draws from, inside a change of the character. */

import { fullPose, lerpPose } from "../../lib/rig/index.js";
import { slimPose } from "../../lib/character/create.js";
import { VIEW_LISTS, animationOf, freshFrameId, keyOf } from "../../lib/character/model.js";
import { drawKeys } from "./rig.js";

/** Gives frames a new pose and draws them anew, in all their directions. @param {(pose: object, frame: object) => object} next */
export function setPoses(tx, animationId, indices, next) {
  const animation = animationOf(tx.model, animationId);
  const keys = [];
  for (const i of indices) {
    const frame = animation.frames[i];
    frame.pose = slimPose(next(fullPose(frame.pose ?? {}), frame));
    keys.push(...VIEW_LISTS[animation.views].map((v) => keyOf(frame.id, v)));
  }
  drawKeys(tx, keys);
}

/** Puts `count` frames between one and the next, posed on the way from one to the other. */
export function inBetween(tx, animationId, index, count) {
  const { model } = tx;
  const animation = animationOf(model, animationId);
  const [a, b] = [animation.frames[index], animation.frames[index + 1] ?? animation.frames[0]];
  const added = [];
  for (let i = 1; i <= count; i++) {
    const id = freshFrameId(model, animationId);
    animation.frames.splice(index + i, 0, { id, pose: slimPose(lerpPose(a.pose, b.pose, i / (count + 1))), anchors: {} });
    added.push(id);
  }
  if (animation.hit_frame !== null && animation.hit_frame > index) animation.hit_frame += count;
  drawKeys(tx, added.flatMap((id) => VIEW_LISTS[animation.views].map((v) => keyOf(id, v))));
}

