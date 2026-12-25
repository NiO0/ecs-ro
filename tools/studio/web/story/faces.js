/** Pictures of characters: their portrait, or their face cut from the sprite they walk around with. */

import { DIRECTIONS } from "/lib/sprite.js";
import { boundsOf, drawCharacter, loadCharacter } from "/shared/spritepreview.js";
import { fill, h, icon, thumb } from "/shared/ui.js";
import { story } from "./state.js";

/** What `loadCharacter` wants, from a cast member or somebody in a level; null without a sprite. */
export const lookOf = (who) => (who?.sprite ? { body: who.sprite, head: who.head ?? null, hair: who.hair ?? 0 } : null);

/**
 * Where the head is, in the body's pixels from the point between the feet: the middle, and how much there is around it.
 * @returns {{x: number, y: number, size: number, top: number, bottom: number}}
 */
export function headOf(character, view = "S") {
  const canvas = new OffscreenCanvas(1, 1);
  const ctx = canvas.getContext("2d");
  const ppu = character.body.pixelsPerUnit;
  const layers = drawCharacter(ctx, character, { view, x: 0, y: 0 });
  const box = boundsOf(character);
  const head = layers.find((l) => l.part === "head");
  if (head) return { x: (head.left + head.width / 2) * ppu, y: (head.top + head.height / 2) * ppu, size: Math.max(head.width, head.height) * ppu, top: box.top, bottom: box.bottom };
  // Without a head of its own, it's about the upper two fifths of a person.
  const tall = box.bottom - box.top;
  return { x: 0, y: box.top + tall * 0.24, size: tall * 0.42, top: box.top, bottom: box.bottom };
}

/**
 * The face of a sprite on a canvas, its pixels grown by a whole number.
 * @param {object} who with `sprite`, `head`, `hair` @param {number} size in CSS pixels
 */
export function spriteFace(who, size, { view = "S", whole = false } = {}) {
  const el = h("span.face", { style: { "--size": `${size}px` }, "aria-hidden": "true" });
  const look = lookOf(who);
  if (!look) return fill(el, icon("person"));
  loadCharacter(look).then(
    (character) => {
      const ratio = devicePixelRatio || 1;
      const real = Math.round(size * ratio);
      const canvas = h("canvas", { width: real, height: real, class: "pixelated" });
      const ctx = canvas.getContext("2d");
      const head = headOf(character, view);
      const tall = head.bottom - head.top;
      const scale = Math.max(1, Math.floor(whole ? real / (tall * 1.04) : (real * 1.02) / head.size));
      const x = Math.round(real / 2 - head.x * scale);
      const y = whole ? Math.round((real + tall * scale) / 2 - head.bottom * scale) : Math.round(real * 0.52 - head.y * scale);
      drawCharacter(ctx, character, { view, x, y, scale });
      canvas.style.width = canvas.style.height = `${size}px`;
      fill(el, canvas);
    },
    () => fill(el, icon("warning")),
  );
  return el;
}

/** Somebody's picture: the portrait if there is one, else the sprite's face. @param {object | null | undefined} who a cast model */
export function face(who, size) {
  if (who?.portrait) {
    const el = thumb({ src: story.portraitUrl(who.portrait) }, { size });
    el.classList.add("face");
    return el;
  }
  return spriteFace(who, size);
}

/** The picture for a speaker id: a cast member's, or a sign for the player and for whoever has the conversation. */
export function speakerFace(id, size, talkId) {
  if (id === "player") return h("span.face.player", { style: { "--size": `${size}px` } }, icon("star"));
  const cast = id ? story.get("cast", id) : null;
  if (cast) return face(cast, size);
  const npc = talkId && !id ? firstNpc(talkId) : null;
  return npc ? spriteFace(npc, size) : h("span.face", { style: { "--size": `${size}px` } }, icon("person"));
}

/** Somebody in a level who has a conversation: `{npc, level, path}`, or undefined. */
export function placeOf(talkId) {
  for (const { id, path, model } of story.all("level")) {
    const npc = model.npcs.find((n) => n.dialogue === talkId);
    if (npc) return { npc, level: id, path, name: model.name };
  }
}
const firstNpc = (talkId) => placeOf(talkId)?.npc;

/** Who speaks a node, as the box shows them: `{id, name, title, portrait}`. */
export function speakerOf(talkId, talk, node) {
  const id = node?.speaker ?? talk.speaker;
  if (id === "player") return { id, name: "You", title: null, portrait: null };
  const cast = id ? story.get("cast", id) : null;
  if (cast) return { id, name: cast.name || id, title: cast.title, portrait: story.portraitUrl(cast.portrait) };
  return { id: id ?? null, name: id ?? firstNpc(talkId)?.name ?? "Somebody", title: null, portrait: null };
}

export { DIRECTIONS };
