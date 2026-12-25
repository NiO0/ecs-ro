/** The points that are dragged in the Pose mode must lie on what's drawn. */

import assert from "node:assert/strict";
import { test } from "node:test";
import { ANIMATIONS, flatten, fullPose, jointPositions, makeBody, moveJoint, renderFrame } from "../../lib/rig/index.js";

test("the skeleton lies on the drawn body, in every frame and direction", () => {
  const canvas = { width: 160, height: 160, ground: [80, 140] };
  const off = [];
  for (const preset of ["woman", "man", "child"]) {
    const body = makeBody({ preset });
    for (const [name, { frames }] of Object.entries(ANIMATIONS)) {
      frames.forEach((pose, i) => {
        if (preset !== "woman" && i % 4) return; // it takes a while
        for (const view of ["S", "SW", "W", "NW", "N"]) {
          const drawn = new Uint32Array(flatten(renderFrame({ body, pose, view, canvas })).buffer);
          const at = jointPositions({ body, pose, view, canvas });
          for (const joint of ["head", "neckBase", "elbowR", "elbowL", "wristR", "wristL", "handR", "handL", "kneeR", "kneeL", "ankleR", "ankleL"]) {
            const { x, y } = at[joint];
            let near = false;
            for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) near ||= drawn[(Math.round(y) + dy) * canvas.width + Math.round(x) + dx] > 0;
            if (!near) off.push(`${preset} ${name} ${i + 1} ${view}: ${joint}`);
          }
        }
      });
    }
  }
  assert.deepEqual(off, []);
});

const canvas = { width: 128, height: 128, ground: [64, 116] };
/** How much of an arm can be seen: pixels that change when that hand is somewhere else. */
const armSeen = (pose, view, side) => {
  const picture = (p) => new Uint32Array(flatten(renderFrame({ pose: p, view, canvas })).buffer);
  const at = jointPositions({ pose, view, canvas })[`hand${side}`];
  const [x, y] = [Math.round(at.x), Math.round(at.y)];
  const [there, away] = [picture(pose), picture({ ...pose, [`hand${side}`]: [0.9, 0.4, 0] })];
  let seen = 0;
  for (let dy = -3; dy <= 3; dy++) for (let dx = -3; dx <= 3; dx++) seen += there[(y + dy) * 128 + x + dx] !== away[(y + dy) * 128 + x + dx];
  return seen;
};

test("a hand that's dragged over the body stays in front of it", () => {
  const pose = ANIMATIONS.idle.frames[0];
  for (const view of ["S", "SW", "N", "NW"]) {
    const at = jointPositions({ pose, view, canvas });
    for (const side of ["R", "L"]) {
      const to = [Math.round((at.waist.x + at.neckBase.x) / 2), Math.round((at.waist.y + at.neckBase.y) / 2) + 4];
      const moved = moveJoint({ pose, view, canvas, joint: `wrist${side}`, to });
      const now = jointPositions({ pose: moved, view, canvas })[`wrist${side}`];
      assert.ok(Math.hypot(now.x - to[0], now.y - to[1]) <= 2.3, `${side} in ${view} is at the mouse`);
      // In the back view from the left the right arm is on the far side from the beginning: there it stays.
      if (view === "NW" && side === "R") assert.ok(now.depth < at.chest.depth);
      else assert.ok(armSeen(moved, view, side) > 12, `${side} in ${view} can be seen: ${armSeen(moved, view, side)}`);
    }
  }
});

test("dragging the hips of a stretched body doesn't throw it the other way", () => {
  for (const [name, view, by] of [["attack", "NW", [-4, 0]], ["attack_rod", "NW", [0, -4]], ["attack_sword", "N", [0, -4]]]) {
    for (const pose of ANIMATIONS[name].frames) {
      const from = jointPositions({ pose, view, canvas }).pelvis;
      const now = jointPositions({ pose: moveJoint({ pose, view, canvas, joint: "pelvis", to: [from.x + by[0], from.y + by[1]] }), view, canvas }).pelvis;
      assert.ok(Math.hypot(now.x - from.x - by[0], now.y - from.y - by[1]) <= 4.6, `${name} ${view}: from ${from.x},${from.y} to ${now.x},${now.y}`);
    }
  }
});

test("what a pose has for one direction alone is dragged only there", () => {
  const pose = ANIMATIONS.cast.frames[0];
  assert.ok(pose.byView.NW.handR);
  const from = jointPositions({ pose, view: "NW", canvas }).wristR;
  const moved = moveJoint({ pose, view: "NW", canvas, joint: "wristR", to: [from.x + 5, from.y + 3] });
  const now = jointPositions({ pose: moved, view: "NW", canvas }).wristR;
  assert.ok(Math.hypot(now.x - from.x - 5, now.y - from.y - 3) <= 2, "it follows the mouse");
  assert.deepEqual(moved.handR, fullPose(pose).handR, "and stays where it is in the other directions");
});
