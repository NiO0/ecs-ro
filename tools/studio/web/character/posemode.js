/** Pose mode: the rig's joints as handles on the frame. Dragging one bends the body, and the frame is drawn anew in every direction. */

import { BONES, HANDLES, PARTS, fullPose, jointPositions, lerpPose, mirrorPose, moveJoint, renderFrame, flatten, ANIMATIONS } from "../../lib/rig/index.js";
import { attempt } from "../shared/api.js";
import { button, empty, fields, fill, h, pick, section, toast } from "../shared/ui.js";
import { bodyOf } from "../../lib/character/rigdraw.js";
import { GAME_ANIMATIONS } from "../../lib/character/model.js";
import { setPoses } from "./posing.js";
import { hasHandPaint } from "./rig.js";

const NAMES = { pelvis: "Hips", neckBase: "Chest", head: "Head", wristR: "Right wrist", wristL: "Left wrist", elbowR: "Right elbow", elbowL: "Left elbow", ankleR: "Right ankle", ankleL: "Left ankle", kneeR: "Right knee", kneeL: "Left knee", gripR: "Where a weapon in the right hand points", gripL: "Where a weapon in the left hand points" };
const NEAR = 11; // screen pixels round a handle that still take it
// The character's right is warm and its left is cool, so crossed limbs can be told apart.
const SIDE = { R: "242 166 90", L: "127 191 232" };
const colourOf = (name) => SIDE[/[RL]$/.exec(name)?.[0]] ?? "240 233 219";

/** @param {import("./app.js").App} app @returns {import("./canvas.js").Handler & {panel: HTMLElement, refresh: () => void}} */
export function posing(app) {
  let work = null;
  let over = null;
  let kept = null;
  const canPose = () => Boolean(app.model.rig && app.frame.pose);
  const seenView = () => app.at.view;
  const about = () => ({ body: bodyOf(app.model.rig), view: seenView(), canvas: app.model.canvas });
  const poseNow = () => work?.pose ?? fullPose(app.frame.pose);
  const joints = (pose) => jointPositions({ ...about(), pose });

  /** Changes the pose of this frame, or of all frames that are chosen. */
  const pose = (label, next, { marked = false } = {}) => {
    const ids = new Set([...app.marked].map((k) => k.split("/")[0]));
    const { frames } = app.animation;
    const chosen = marked && ids.size > 1 ? frames.map((f, i) => (ids.has(f.id) && f.pose ? i : -1)).filter((i) => i >= 0) : [app.at.index];
    return attempt(async () => app.doc.change(label, (tx) => setPoses(tx, app.at.animation, chosen, next)));
  };

  const nearest = (p, view) => {
    if (!canPose()) return null;
    const at = joints(poseNow());
    let best = null;
    let least = NEAR * (devicePixelRatio || 1);
    for (const name of HANDLES) {
      if (!at[name]) continue;
      const d = Math.hypot(at[name].x - p.x, at[name].y - p.y) * view.zoom;
      // Hands and heads lie over what's behind them.
      if (d < least) [best, least] = [name, d];
    }
    return best;
  };

  const handler = {
    plain: false,
    down(p) {
      if (!canPose()) return false;
      const joint = nearest(p, handler.view);
      if (!joint) return false;
      const start = fullPose(app.frame.pose);
      const at = joints(start)[joint];
      work = { joint, start, pose: start, grab: [at.x - p.x, at.y - p.y] };
      return true;
    },
    move(places) {
      const p = places.at(-1);
      if (!work) return;
      // Always from the pose it began with, so there's no drift.
      work.pose = moveJoint({ joint: work.joint, to: [p.x + work.grab[0], p.y + work.grab[1]], ...about(), pose: work.start });
      work.moved = true;
    },
    up(p) {
      const done = work;
      work = null;
      if (!p || !done?.moved) return;
      void pose(done.joint.startsWith("grip") ? "turn the weapon" : `move the ${NAMES[done.joint].toLowerCase()}`, () => done.pose);
    },
    hover(p) {
      over = p && nearest(p, handler.view);
    },
    cursor: () => (over ? "grab" : "default"),

    /** While a joint is dragged the frame is drawn live, only in this direction. */
    paper(ctx, view) {
      handler.view = view;
      if (!work?.moved) return view.layers(ctx);
      const { rig } = app.model;
      const own = app.source && !app.source.detached ? app.source.parts : [];
      const hair = own.some((x) => PARTS[x.type]?.slot === "hair");
      const drawn = renderFrame({ ...about(), pose: work.pose, palette: rig.palette, trueEast: app.animation.views === "Eight", parts: [...rig.parts.filter((x) => !(hair && PARTS[x.type]?.slot === "hair")), ...own] });
      view.put(ctx, new Uint32Array(flatten(drawn).buffer));
    },

    draw(ctx, view) {
      if (!canPose()) return;
      const ratio = devicePixelRatio || 1;
      const at = joints(poseNow());
      const screen = (j) => view.toScreen(j.x, j.y);
      const lines = (pairs, width, style) => {
        ctx.lineWidth = width * ratio;
        for (const [a, b] of pairs) {
          if (!at[a] || !at[b]) continue;
          ctx.strokeStyle = style ?? `rgb(${colourOf(b)} / 90%)`;
          ctx.beginPath();
          ctx.moveTo(...screen(at[a]));
          ctx.lineTo(...screen(at[b]));
          ctx.stroke();
        }
      };
      lines(BONES, 4, "rgb(15 13 19 / 60%)");
      lines(BONES, 1.6);
      // Where a weapon points isn't a part of the body, and mustn't look like an arm without a hand.
      const grips = [["handR", "gripR"], ["handL", "gripL"]];
      ctx.setLineDash([2 * ratio, 5 * ratio]);
      lines(grips, 3, "rgb(15 13 19 / 45%)");
      lines(grips, 1.4);
      ctx.setLineDash([]);
      const active = work?.joint ?? over;
      for (const name of HANDLES) {
        if (!at[name]) continue;
        const [x, y] = screen(at[name]);
        ctx.beginPath();
        if (name.startsWith("grip")) {
          const r = (name === active ? 7 : 4.5) * ratio;
          for (const [dx, dy] of [[0, -r], [r, 0], [0, r], [-r, 0]]) ctx.lineTo(x + dx, y + dy);
          ctx.closePath();
        } else ctx.arc(x, y, (name === active ? 7 : 5) * ratio, 0, 7);
        ctx.fillStyle = name === active ? "#ffd88a" : `rgb(${colourOf(name)})`;
        ctx.fill();
        ctx.lineWidth = 1.5 * ratio;
        ctx.strokeStyle = "#15131a";
        ctx.stroke();
      }
      if (!active) return;
      const [x, y] = screen(at[active]);
      ctx.font = `${12 * ratio}px "Segoe UI", sans-serif`;
      ctx.textAlign = "left";
      ctx.lineWidth = 3 * ratio;
      ctx.strokeText(NAMES[active], x + 12 * ratio, y - 8 * ratio);
      ctx.fillStyle = "#f0e9db";
      ctx.fillText(NAMES[active], x + 12 * ratio, y - 8 * ratio);
    },
  };

  // ---- The panel ---------------------------------------------------------------------------------------------

  const el = h("div.panel.mode-panel");
  let shown = "";
  const setTo = (label, change) => (value) => void pose(label, (p) => change(p, value), { marked: true });
  const three = (label, names, key, unit) =>
    names.map((n, i) => fields.slider({ label: n, min: -45, max: 45, unit, value: Math.round(fullPose(app.frame.pose)[key][i]), onchange: (v, live) => { if (!live) void pose(label, (p) => ({ ...p, [key]: p[key].map((x, k) => (k === i ? v : x)) }), { marked: true }); } }));

  const refresh = () => {
    const { frame } = app;
    const sign = JSON.stringify([frame.id, frame.pose, Boolean(app.model.rig), Boolean(kept), app.marked.size]);
    if (sign === shown) return;
    shown = sign;
    if (!canPose()) {
      const can = Boolean(app.model.rig);
      return void fill(el, empty({ icon: "person", title: can ? "This frame has no pose" : "No posable body", text: can ? "It was added empty, so the rig leaves it alone. Give it a pose and the rig draws it." : "This character was made from pictures. Draw its frames in the Draw mode.", action: can && button({ label: "Give it a pose", kind: "primary", onclick: () => void pose("give the frame a pose", () => fullPose({})) }) }));
    }
    const now = fullPose(frame.pose);
    const choice = (label, key, options) => fields.select({ label, options, value: now[key], onchange: setTo(`change the ${label.toLowerCase()}`, (p, v) => ({ ...p, [key]: v })) });
    fill(
      el,
      h("div.panel-body.flush", null,
        section("Pose", [
          h("p.hint", null, "Drag the points on the frame. Orange is the character's right side and blue its left. The dotted lines show where a weapon in the hand points. Every direction of this frame follows."),
          h("div.row.wrap", null,
            button({ label: "Copy", icon: "copy", title: "Copy this pose", onclick: () => ((kept = structuredClone(now)), refresh(), toast("Pose copied.", { time: 1200 })) }),
            button({ label: "Paste", icon: "paste", disabled: !kept, title: "Give this frame the copied pose", onclick: () => pose("paste the pose", () => structuredClone(kept), { marked: true }) }),
            button({ label: "Paste mirrored", icon: "mirror", disabled: !kept, onclick: () => pose("paste the pose mirrored", () => mirrorPose(structuredClone(kept)), { marked: true }) }),
            button({ label: "Mirror", icon: "flip-x", title: "Swap left and right in this frame", onclick: () => pose("mirror the pose", (p) => mirrorPose(p), { marked: true }) }),
            button({ label: "From the library...", icon: "book", onclick: () => void library() }),
            button({ label: "Between its neighbours", icon: "layers", title: "The pose halfway between the frame before and the next", onclick: () => between() }),
          ),
        ], { fixed: true }),
        section("Hands and face", [
          choice("Face", "face", [["open", "Open eyes"], ["closed", "Eyes closed"], ["hurt", "Hurt"], ["shout", "Shouting"]].map(([value, label]) => ({ value, label }))),
          choice("Right hand", "palmR", [{ value: "fist", label: "Fist" }, { value: "open", label: "Open" }]),
          choice("Left hand", "palmL", [{ value: "fist", label: "Fist" }, { value: "open", label: "Open" }]),
          fields.checkbox({ text: "Staffs and bows upright", value: now.carry, onchange: setTo("change how it's carried", (p, v) => ({ ...p, carry: v })) }),
        ], { key: "char.pose.hands" }),
        section("Lean and turn", [h("div.field-label", null, "Head"), three("turn the head", ["Nod", "Turn", "Tilt"], "head", "°"), h("div.field-label", null, "Chest"), three("turn the chest", ["Bend", "Turn", "Tilt"], "chest", "°")], { key: "char.pose.lean", folded: true }),
        section("Cloth and hair", ["To the side", "Forward"].map((label, i) => fields.slider({ label, min: -1.5, max: 1.5, step: 0.05, value: now.swing[i], onchange: (v, live) => { if (!live) void pose("swing the cloth", (p) => ({ ...p, swing: p.swing.map((x, k) => (k === i ? v : x)) }), { marked: true }); } })), { key: "char.pose.swing", folded: true }),
        h("p.hint.pad", null, app.marked.size > 1 ? `Pasting, mirroring and the settings here work on all ${new Set([...app.marked].map((k) => k.split("/")[0])).size} frames you chose.` : hasHandPaint(app.doc, app.key) ? "You've painted on this frame. Your pixels stay where they are when the pose changes." : ""),
      ),
    );
  };

  async function library() {
    const items = Object.values(ANIMATIONS).flatMap((a) => a.frames.map((_, i) => ({ id: `${a.name}/${i}`, name: `${GAME_ANIMATIONS[a.name] ?? a.name}, frame ${i + 1}`, group: a.name })));
    const id = await pick({ title: "A pose from the library", items, asList: true, thumbs: false });
    if (!id) return;
    const [name, i] = id.split("/");
    void pose("take a pose from the library", () => fullPose(ANIMATIONS[name].frames[Number(i)]), { marked: true });
  }
  function between() {
    const { frames, looping } = app.animation;
    const n = frames.length;
    const { index } = app.at;
    const [a, b] = looping ? [frames[(index - 1 + n) % n], frames[(index + 1) % n]] : [frames[index - 1], frames[index + 1]];
    if (!a?.pose || !b?.pose) return toast("It needs a posed frame on both sides.", { kind: "info" });
    void pose("find the pose between", () => lerpPose(a.pose, b.pose, 0.5));
  }
  return Object.assign(handler, { panel: el, refresh });
}

