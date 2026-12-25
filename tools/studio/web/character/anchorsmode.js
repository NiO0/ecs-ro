/**
 * Anchors mode: where the game hangs its head and weapon on each frame. The frame is shown as the game would, headless with its real
 * head, hair and weapon, and the points can be dragged.
 */

import { button, fields, fill, h, section, toast } from "../shared/ui.js";
import { drawCharacter } from "../shared/spritepreview.js";
import { VIEW_LISTS, animationOf } from "../../lib/character/model.js";
import { WEAPON_ANIMATIONS, heldOn } from "../../lib/character/weapons.js";
import { guestsFor, weaponPicture } from "./gamesheets.js";
import { drawKeys } from "./rig.js";

const POINTS = { neck: { name: "Neck", colour: "#8bcf7f" }, handR: { name: "Right hand", colour: "#f2a65a" }, handL: { name: "Left hand", colour: "#7fbfe8" } };

/** @param {import("./app.js").App} app @returns {import("./canvas.js").Handler & {panel: HTMLElement, refresh: () => void}} */
export function anchoring(app) {
  let work = null;
  let over = null;
  const guests = guestsFor(app);
  const anchors = () => app.frame.anchors?.[app.at.view] ?? {};
  const shown = () => {
    const now = anchors();
    return work ? { ...now, [work.point]: work.at } : now;
  };
  const tip = (a) => {
    // The end of a hand's line: where a weapon points.
    const turn = ((a.angle ?? 0) * Math.PI) / 180;
    return [a.x + Math.sin(turn) * 16, a.y - Math.cos(turn) * 16];
  };
  const nearest = (p, view) => {
    let best = null;
    let least = 12 * (devicePixelRatio || 1);
    for (const point of Object.keys(POINTS)) {
      const a = anchors()[point];
      if (!a) continue;
      const places = [[point, a.x, a.y, false], ...(point !== "neck" ? [[point, ...tip(a), true]] : [])];
      for (const [name, x, y, turn] of places) {
        const d = Math.hypot(x - p.x, y - p.y) * view.zoom;
        if (d < least) [best, least] = [{ point: name, turn }, d];
      }
    }
    return best;
  };

  /** Changes what hangs on this frame. @param {(anchors: object, frame: object) => void} run @param {boolean} [strip] on every frame of the direction */
  const edit = (label, run, strip = false) => {
    const { view, animation, index } = app.at;
    app.doc.edit(label, (m) => {
      const { frames } = animationOf(m, animation);
      for (const f of strip ? frames : [frames[index]]) {
        f.anchors ??= {};
        run((f.anchors[view] ??= {}), f);
      }
    });
  };
  const put = (a, point, at) => {
    a[point] = { ...a[point], ...at };
    a.moved = [...new Set([...(a.moved ?? []), point])];
  };
  /** Moves a point on this frame, or by as much on every frame of the direction. Where it's missing it's put in the same place. */
  const place = (point, at) => {
    const label = `move the ${POINTS[point].name.toLowerCase()}`;
    const from = anchors()[point];
    if (!app.set.anchorStrip) return edit(label, (a) => put(a, point, at));
    const by = from && { x: (at.x ?? from.x) - from.x, y: (at.y ?? from.y) - from.y, angle: (at.angle ?? from.angle ?? 0) - (from.angle ?? 0) };
    edit(label, (a) => put(a, point, a[point] && by ? { x: a[point].x + by.x, y: a[point].y + by.y, ...(point === "neck" ? {} : { angle: (a[point].angle ?? 0) + by.angle }) } : { ...from, ...at }), true);
  };
  /** The first time a point is put down it goes on the whole direction: from there it's only small corrections. */
  const first = (point, at) => edit(`put the ${POINTS[point].name.toLowerCase()} down`, (a) => { if (!a[point]) put(a, point, at); }, true);
  /** Frames anywhere in the character that lack one of the points this one has. */
  const lacking = () => app.model.animations.flatMap((a) => a.frames.flatMap((f) => VIEW_LISTS[a.views].filter((v) => neededFor(a.id).some((k) => anchors()[k] && !f.anchors?.[v]?.[k])).map((v) => ({ a, f, v }))));
  const spread = () => {
    const now = structuredClone(anchors());
    const places = lacking();
    app.doc.edit("put the points everywhere", (m) => {
      for (const { a, f, v } of places) {
        const frame = animationOf(m, a.id).frames.find((x) => x.id === f.id);
        const to = ((frame.anchors ??= {})[v] ??= {});
        for (const k of neededFor(a.id)) if (now[k] && !to[k]) put(to, k, now[k]);
      }
    });
    toast(`Put on ${places.length} more pictures. Go through them and drag what's off.`);
  };

  const handler = {
    down(p) {
      const hit = nearest(p, handler.view);
      if (hit) {
        const a = anchors()[hit.point];
        work = { ...hit, from: a, at: a, grab: [a.x - p.x, a.y - p.y] };
        return true;
      }
      // A point that's missing is put where someone clicks.
      const missing = needed().find((k) => !anchors()[k]);
      if (!missing) return false;
      first(missing, { x: Math.round(p.x), y: Math.round(p.y), ...(missing === "neck" ? {} : { angle: 0 }) });
      return false;
    },
    move(places) {
      const p = places.at(-1);
      if (!work) return;
      if (work.turn) work.at = { ...work.from, angle: Math.round((Math.atan2(p.x - work.from.x, work.from.y - p.y) * 180) / Math.PI) };
      else work.at = { ...work.from, x: Math.round(p.x + work.grab[0]), y: Math.round(p.y + work.grab[1]) };
    },
    up(p) {
      const done = work;
      work = null;
      if (p && done && done.at !== done.from) place(done.point, done.at);
    },
    hover: (p) => (over = p && nearest(p, handler.view)),
    cursor: () => (over ? "grab" : needed().some((k) => !anchors()[k]) ? "copy" : "default"),

    paper(ctx, view) {
      handler.view = view;
      const who = guests(() => view.live.redraw());
      const { ground } = app.model.canvas;
      const [x, y] = view.toScreen(...ground);
      let sheet = app.sheet({ headless: true });
      if (work) {
        // While a point is dragged its keys are worked out anew each time.

        const frame = app.frame;
        const kept = frame.anchors;
        frame.anchors = { ...kept, [app.at.view]: shown() };
        app.kept.sheets.clear();
        sheet = app.sheet({ headless: true });
        frame.anchors = kept;
        app.kept.sheets.clear();

      }
      // On an empty frame without a neck there's nothing to hang a head on.
      const holds = shown().neck || app.flat(app.key).cel;
      const only = ["body", ...(app.set.showHead && holds ? ["head"] : []), ...(app.set.showWeapon ? ["weapon"] : [])];
      drawCharacter(ctx, { ...who, body: sheet }, { animation: app.at.animation, frame: app.at.index, view: app.at.view, x, y, scale: view.zoom, only });
    },

    draw(ctx, view) {
      const ratio = devicePixelRatio || 1;
      const now = shown();
      for (const [point, { name, colour }] of Object.entries(POINTS)) {
        const a = now[point];
        if (!a) continue;
        const [x, y] = view.toScreen(a.x, a.y);
        const active = (work ?? over)?.point === point;
        if (point !== "neck") {
          const [tx, ty] = view.toScreen(...tip(a));
          for (const [w, c] of [[4, "rgb(15 13 19 / 65%)"], [1.6, colour]]) {
            ctx.lineWidth = w * ratio;
            ctx.strokeStyle = c;
            ctx.beginPath();
            ctx.moveTo(x, y);
            ctx.lineTo(tx, ty);
            ctx.stroke();
          }
          ctx.beginPath();
          ctx.arc(tx, ty, 3.5 * ratio, 0, 7);
          ctx.fillStyle = colour;
          ctx.fill();
        }
        for (const [w, c] of [[4, "#15131a"], [2, active ? "#ffd88a" : colour]]) {
          ctx.lineWidth = w * ratio;
          ctx.strokeStyle = c;
          ctx.beginPath();
          const r = 7 * ratio;
          ctx.moveTo(x - r, y);
          ctx.lineTo(x + r, y);
          ctx.moveTo(x, y - r);
          ctx.lineTo(x, y + r);
          ctx.stroke();
        }
        if (!active) continue;
        ctx.font = `${12 * ratio}px "Segoe UI", sans-serif`;
        ctx.lineWidth = 3 * ratio;
        ctx.strokeStyle = "#15131a";
        const text = work?.turn || over?.turn ? `${name}: which way it points` : name;
        ctx.strokeText(text, x + 12 * ratio, y - 8 * ratio);
        ctx.fillStyle = "#f0e9db";
        ctx.fillText(text, x + 12 * ratio, y - 8 * ratio);
      }
    },
  };
  /** The points this animation can't do without. */
  const neededFor = (animation) => ["neck", ...(WEAPON_ANIMATIONS[animation] ? [WEAPON_ANIMATIONS[animation].hand] : [])];
  const needed = () => neededFor(app.at.animation);

  // ---- The panel ---------------------------------------------------------------------------------------------

  const el = h("div.panel.mode-panel");
  let sign = "";
  const heldNow = () => heldOn(app.at.animation, anchors(), weaponPicture);
  const setHeld = (label, change, strip) => edit(label, (a) => {
    const usual = heldOn(app.at.animation, a, weaponPicture);
    a.held = { frame: usual?.frame ?? null, flip: usual?.flip ?? false, behind: usual?.behind ?? false, dx: 0, dy: 0, ...a.held, ...change };
  }, strip);
  const refresh = () => {
    const now = anchors();
    const usual = WEAPON_ANIMATIONS[app.at.animation];
    const next = JSON.stringify([app.key, now, lacking().length, app.set.anchorStrip, app.set.head, app.set.hair, app.set.showHead, app.set.showWeapon, weaponPicture.known]);
    if (next === sign) return;
    sign = next;
    const heads = app.catalog.heads.filter((x) => !x.error);
    const styles = heads.find((x) => x.ref === app.set.head)?.rows ?? 30;
    const missing = needed().filter((k) => !now[k]);
    fill(el, h("div.panel-body.flush", null,
      section("Points", [
        h("p.hint", null, missing.length ? `Click where the ${POINTS[missing[0]].name.toLowerCase()} is. It's put on every frame of this direction; then correct the ones that move.${missing[0] === "neck" ? " You only need it if the game puts its own head or headgear on." : ""}` : "Drag the crosses. The head hangs on the neck and the weapon in the hand; a hand's line shows where the weapon points."),
        fields.choice({ label: "Move it on", wide: true, value: Boolean(app.set.anchorStrip), options: [{ value: false, label: "This frame" }, { value: true, label: "All frames", title: "Every frame of this direction, by as much" }], onchange: (v) => app.use({ anchorStrip: v }) }),
        Object.entries(POINTS).map(([k, { name }]) => now[k] && fields.numbers({ label: name, names: ["x", "y"], step: 1, value: [now[k].x, now[k].y], onchange: ([x, y], live) => !live && place(k, { x, y }) })),
        now.moved?.length > 0 && app.model.rig && app.frame.pose && button({ label: "Back to where the rig has them", icon: "refresh", onclick: () => app.doc.change("put the points back", (tx) => {
          const f = animationOf(tx.model, app.at.animation).frames[app.at.index];
          delete f.anchors[app.at.view].moved;
          drawKeys(tx, [app.key]);
        }) }),
        button({ label: "Same as the frame before", icon: "copy", onclick: () => copyBefore() }),
        Object.keys(now).length > 0 && lacking().length > 0 && button({ label: `Put them on the ${lacking().length} pictures without`, icon: "stamp", title: "In every direction and animation that has none yet: a start to correct from", onclick: spread }),
      ], { fixed: true }),
      section("Head on it", [
        fields.checkbox({ text: "Show the game's head", value: app.set.showHead, onchange: (v) => app.use({ showHead: v }) }),
        heads.length > 0 && fields.pick({ label: "Heads", items: heads, value: app.set.head, onchange: (v) => app.use({ head: v }) }),
        fields.number({ label: "Hairstyle", min: 0, max: Math.max(0, styles - 1), value: app.set.hair, onchange: (v) => app.use({ hair: v }) }),
        fields.number({ label: "Picture", optional: true, min: 0, max: 24, placeholder: "by direction", help: "Another picture of the head sheet, such as a lying head", value: now.head?.frame ?? null, onchange: (v, live) => !live && edit("choose the head's picture", (a) => { a.head = { dx: 0, dy: 0, flip: false, ...a.head, frame: v ?? null }; }) }),
        fields.checkbox({ text: "Mirrored", value: Boolean(now.head?.flip), onchange: (v) => edit("mirror the head", (a) => { a.head = { frame: null, dx: 0, dy: 0, ...a.head, flip: v }; }) }),
      ], { key: "char.anchor.head" }),
      section("Weapon in the hand", !usual ? h("p.hint", null, "The game only shows a weapon in the attack animations.") : [
        fields.checkbox({ text: "Show the game's weapon", value: app.set.showWeapon, onchange: (v) => app.use({ showWeapon: v }) }),
        h("p.hint", null, `This animation is for the ${usual.kind.toLowerCase()}. The sheet has a few pictures at fixed angles, and the nearest is taken.`),
        h("div.row", null, h("span.dim", null, "Picture"), button({ icon: "chevron-left", title: "The one before", onclick: () => nextPicture(-1) }), h("span.mono", null, String(heldNow()?.frame ?? "none")), button({ icon: "chevron-right", title: "The next one", onclick: () => nextPicture(1) }), now.held && button({ label: "By itself again", onclick: () => edit("choose the picture by itself", (a) => void delete a.held) })),
        fields.checkbox({ text: "Mirrored", value: Boolean(heldNow()?.flip), onchange: (v) => setHeld("mirror the weapon", { flip: v }) }),
        fields.checkbox({ text: "Behind the body", value: Boolean(heldNow()?.behind), onchange: (v) => setHeld("put the weapon behind", { behind: v }) }),
        fields.checkbox({ text: "Not on this frame", value: Boolean(now.held?.none), onchange: (v) => setHeld("hide the weapon", { none: v || undefined }) }),
        fields.numbers({ label: "Moved by", names: ["x", "y"], step: 1, value: [now.held?.dx ?? 0, now.held?.dy ?? 0], onchange: ([dx, dy], live) => !live && setHeld("move the weapon", { dx, dy }) }),
      ], { key: "char.anchor.weapon" }),

    ));
  };
  const nextPicture = (by) => {
    const sheet = WEAPON_ANIMATIONS[app.at.animation];
    let frame = heldNow()?.frame ?? -1;
    for (let i = 0; i < 24; i++) {
      frame = (frame + by + 24) % 24;
      if (weaponPicture(sheet.sheet, sheet.row, frame)) return setHeld("choose the weapon's picture", { frame });
    }
    toast("The weapon's sheet has no other pictures.", { kind: "info" });
  };
  const copyBefore = () => {
    const { frames } = app.animation;
    const from = frames[app.at.index - 1]?.anchors?.[app.at.view];
    if (!from) return toast("There's no frame before this one.", { kind: "info" });
    edit("copy the points", (a) => {
      for (const k of Object.keys(a)) delete a[k];
      Object.assign(a, structuredClone(from), { moved: Object.keys(POINTS).filter((k) => from[k]) });
    });
  };
  return Object.assign(handler, { panel: el, refresh });
}

