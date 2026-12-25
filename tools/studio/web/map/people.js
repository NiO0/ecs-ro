/** Who's who: how monsters, townspeople and the player look, from the studio's catalog. */

import { SPRITE_SCALE } from "/lib/sprite.js";

/** Heights above someone's feet, at the size the game draws people. */
export const HEIGHTS = {
  /** What a click on them may hit. */
  head: 2.2 * SPRITE_SCALE,
  /** The tip of the bubble over whoever has something to offer: `HEAD_HEIGHT` in `src/npc/marker.rs`. */
  bubble: 3.1 * SPRITE_SCALE,
  /** Their name in the editor, counted along the figure, which faces the camera. */
  name: 2.85 * SPRITE_SCALE,
  monsters: 1.7 * SPRITE_SCALE,
};

/** @returns {{who: {body: string, head?: string | null, hair?: number}, shadow: number, name: string} | null} */
export function mobLook(catalog, id) {
  const mob = catalog?.mobs?.find((m) => m.id === id || m.ref === id);
  return mob?.sprite ? { who: { body: mob.sprite, head: mob.head ?? null, hair: mob.hair ?? 0 }, shadow: mob.shadow_radius ?? 0.4, name: mob.name ?? id } : null;
}

/** Sprites somebody can be: not the heads and weapons that others wear. */
export const bodies = (catalog) => catalog.sprites.filter((s) => s.kind !== "heads" && s.kind !== "weapon");

/** How a new player looks. @returns {{body: string, head: string | null, hair: number} | null} */
export function playerLook(catalog) {
  const look = catalog?.looks?.find((l) => l.id === "default");
  return look ? { body: look.body, head: look.head ?? null, hair: 0 } : null;
}
