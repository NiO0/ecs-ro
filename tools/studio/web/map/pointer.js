/**
 * The mouse over the 3D view. The left button belongs to the tool; the others move the view:
 * right drag turns it, middle drag (or Space and left) moves it, the wheel zooms towards the pointer. While something is being
 * drawn the wheel is the tool's.
 *
 * Moves are handed on once a frame. A tool gets a {@link Spot} each time.
 */

import { area } from "/lib/map/index.js";
import { takesText } from "/shared/ui.js";

/** Where the pointer is: on the page, on the ground, and what is there. The dear parts are only worked out when asked for. */
export class Spot {
  constructor(editor, event) {
    this.editor = editor;
    this.x = event.clientX;
    this.y = event.clientY;
    this.shift = event.shiftKey;
    this.alt = event.altKey;
    this.ctrl = event.ctrlKey || event.metaKey;
  }
  /** The point of the ground under the pointer, bridges and floors included. */
  get ground() {
    return (this.ownGround ??= this.editor.view.groundUnder(this.x, this.y) ?? { x: 0, y: 0, z: 0 });
  }
  /** The same on the bare ground. */
  get earth() {
    return (this.ownEarth ??= this.editor.view.groundUnder(this.x, this.y, { bare: true }) ?? { x: 0, y: 0, z: 0 });
  }
  /** Whether the pointer is beside the map: over the sky or far out. */
  get off() {
    const { x, z } = this.editor.view.groundUnder(this.x, this.y) ?? { x: NaN };
    const { x0, z0, w, d } = area(this.editor.map);
    return !(x >= x0 && z >= z0 && x <= x0 + w && z <= z0 + d);
  }
  get cell() {
    return [Math.floor(this.ground.x), Math.floor(this.ground.z)];
  }
  /** What is drawn there: `{thing, mesh}`, or null. */
  get hit() {
    if (this.ownHit === undefined) this.ownHit = this.editor.view.stage.pick(this.x, this.y);
    return this.ownHit;
  }
  /** The map has changed under it: what was there may be gone. */
  forget() {
    this.ownHit = undefined;
    this.ownThing = undefined;
  }
  /** What's there if it's built by itself, such as the bridge of a path: `thing` is what it belongs to then. */
  get built() {
    return this.hit?.thing?.built ?? null;
  }
  /** The key of what's there, or null. */
  get thing() {
    if (this.ownThing === undefined) this.ownThing = this.editor.thingAt(this);
    return this.ownThing;
  }
}

const TURN = 0.35;

export function followPointer(editor, host) {
  const { stage, rig } = editor.view;
  /** What the pressed button does: "tool", "turn" or "move". */
  let doing = null;
  let last = null;
  let moved = false;
  let pending = null;
  let over = false;
  const held = new Set();

  /** Where the mouse last was, to look again when something else moves: the view, or the ground by an undo. */
  let rest = null;
  let eye = "";
  let still = true;
  const lookAgain = () => {
    if (over && !doing && !pending && rest && !editor.walking) pending = rest;
  };
  editor.doc.on("edit", ({ how }) => (how === "undo" || how === "redo") && lookAgain());

  const flush = (now = true) => {
    // In a drag the hand waits while the last step of it is painted.
    if (!pending || (!now && doing === "tool" && editor.painting)) return;
    const event = pending;
    pending = null;
    rest = event;
    const spot = new Spot(editor, event);
    editor.spot = spot;
    if (doing === "tool") editor.work(() => editor.tool.drag?.(spot));
    else if (!doing && over) editor.tool.move?.(spot);
    editor.showSpot(spot);
  };

  host.addEventListener("pointerdown", (e) => {
    if (e.target.closest(".view-controls, .minimap, .over-map")) return;
    if (doing) return;
    host.focus({ preventScroll: true });
    e.preventDefault();
    host.setPointerCapture(e.pointerId);
    last = [e.clientX, e.clientY];
    moved = false;
    pending = null;
    if (e.button === 1 || (e.button === 0 && held.has("Space"))) doing = "move";
    else if (e.button === 2) doing = "turn";
    else if (e.button === 0) {
      const spot = new Spot(editor, e);
      if (spot.off && editor.tool.id !== "select") editor.say("That's beside the map. Its size can be changed under Level.", { brief: true });
      else {
        doing = "tool";
        editor.spot = spot;
        editor.tool.down?.(spot, e);
      }
    }
    host.dataset.doing = doing ?? "";
    stage.wake();
  });
  host.addEventListener("pointermove", (e) => {
    stage.wake();
    over = true;
    // Back at the map after moving a slider: keys are for the map again.
    if (!doing && document.activeElement?.matches("input[type=range], select")) document.activeElement.blur();
    if (doing === "turn" || doing === "move") {
      const [dx, dy] = [e.clientX - last[0], e.clientY - last[1]];
      if (!moved && Math.hypot(dx, dy) < 4) return;
      moved = true;
      last = [e.clientX, e.clientY];
      if (doing === "turn") {
        if (rig.mode === "build") rig.orbit(-dx * TURN, dy * TURN);
        else rig.orbit(-dx * TURN, 0);
      } else {
        const units = rig.now.height / host.clientHeight;
        rig.pan(-dx * units, (dy * units) / Math.max(0.35, Math.sin((rig.now.pitch * Math.PI) / 180)));
      }
      return;
    }
    pending = e;
  });
  const release = (e, cancelled) => {
    if (!doing) return;
    flush();
    const was = doing;
    doing = null;
    host.dataset.doing = "";
    const spot = new Spot(editor, e);
    if (was === "tool") {
      if (cancelled) editor.tool.cancel?.();
      else editor.tool.up?.(spot);
    } else if (was === "turn") {
      if (!moved && !cancelled) editor.context(spot, e);
      // In the game the camera only rests at whole steps.
      else if (rig.mode !== "build") rig.goal.yaw = Math.round(rig.goal.yaw / (rig.mode === "top" ? 90 : 45)) * (rig.mode === "top" ? 90 : 45);
    }
  };
  host.addEventListener("pointerup", (e) => release(e, false));
  host.addEventListener("pointercancel", (e) => release(e, true));
  host.addEventListener("pointerleave", () => {
    over = false;
    pending = null;
    if (!doing) editor.tool.leave?.();
    editor.showSpot(null);
  });
  host.addEventListener("dblclick", (e) => !e.target.closest(".view-controls, .minimap, .over-map") && editor.tool.double?.(new Spot(editor, e)));
  host.addEventListener("contextmenu", (e) => e.preventDefault());
  host.addEventListener("auxclick", (e) => e.preventDefault());
  host.addEventListener(
    "wheel",
    (e) => {
      if (e.target.closest(".panel, .minimap")) return;
      e.preventDefault();
      const steps = Math.sign(e.deltaY) * Math.min(3, Math.max(0.25, Math.abs(e.deltaY) / 100));
      // While something is being drawn it's the size of that.
      if (doing === "tool" && editor.tool.wheel?.(steps)) return stage.wake();
      rig.zoom(1.12 ** steps, editor.walking ? null : new Spot(editor, e).ground);
      stage.wake();
    },
    { passive: false },
  );

  // ---- keys that are held: moving over the map
  const WAYS = { KeyW: [0, 1], ArrowUp: [0, 1], KeyS: [0, -1], ArrowDown: [0, -1], KeyA: [-1, 0], ArrowLeft: [-1, 0], KeyD: [1, 0], ArrowRight: [1, 0] };
  addEventListener("keydown", (e) => {
    if (takesText(e.target) || document.querySelector("dialog[open]")) return;
    if (e.key === " " && !e.target.closest?.("button, a, [role=tab]")) {
      held.add("Space");
      host.dataset.space = "true";
      e.preventDefault();
    }
    if (e.ctrlKey || e.metaKey || e.altKey || !WAYS[e.code] || e.target.closest?.(".items, select, .tablist, [role=radiogroup]")) return;
    if (e.code.startsWith("Arrow") && editor.takesArrows?.()) return;
    held.add(e.code);
    e.preventDefault();
    stage.wake();
  });
  // What a click would do may be another thing while Shift or Alt is held: tools show that without waiting for the mouse to move.
  for (const type of ["keydown", "keyup"]) {
    addEventListener(type, (e) => {
      const { spot } = editor;
      if (e.repeat || !["Shift", "Alt"].includes(e.key) || !spot || pending || (doing ? doing !== "tool" : !over)) return;
      pending = rest = { clientX: spot.x, clientY: spot.y, shiftKey: e.shiftKey, altKey: e.altKey, ctrlKey: e.ctrlKey };
      stage.wake();
    });
  }
  addEventListener("keyup", (e) => {
    held.delete(e.key === " " ? "Space" : e.code);
    if (e.key === " ") host.dataset.space = "";
  });
  addEventListener("blur", () => (held.clear(), (host.dataset.space = "")));

  stage.onFrame((dt) => {
    editor.begin();
    const now = `${rig.now.x} ${rig.now.y} ${rig.now.z} ${rig.now.yaw} ${rig.now.pitch} ${rig.now.height}`;
    // Once the view has come to rest: on its way it would only cost time.
    if (now === eye && !still) lookAgain();
    still = now === eye;
    eye = now;
    flush(false);
    if (doing === "tool") editor.tool.hold?.(dt);
    let [right, away] = [0, 0];
    for (const code of held) if (WAYS[code]) ((right += WAYS[code][0]), (away += WAYS[code][1]));
    if (editor.walking) {
      editor.walking.steer(right, away);
      return;
    }
    if (!right && !away) return;
    const speed = Math.max(8, rig.now.height * 0.9) * dt * (held.has("ShiftLeft") ? 2 : 1);
    const long = Math.hypot(right, away);
    rig.pan((right / long) * speed, (away / long) * speed);
    stage.wake();
  });
  return {
    held,
    /** Stops what the left button is doing. @returns {boolean} whether it did something */
    abort() {
      if (doing !== "tool") return false;
      doing = null;
      pending = null;
      host.dataset.doing = "";
      editor.tool.cancel?.();
      return true;
    },
    get busy() {
      return doing !== null;
    },
  };
}
