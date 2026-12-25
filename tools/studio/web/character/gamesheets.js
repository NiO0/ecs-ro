/** The game's own head and weapon sheets, to try on a character. */

import { loadSheet } from "../shared/spritepreview.js";
import { WEAPON_ANIMATIONS } from "../../lib/character/weapons.js";

const loaded = new Map();

/** A picture of a loaded weapon sheet, for `compileSheet`. @returns {{w: number, h: number, pivot: [number, number]} | null} */
export function weaponPicture(sheet, row, frame) {
  return loaded.get(sheet)?.frameAt(row, frame) ?? null;
}
/** Counts the sheets that are there: what was made without them must be made again. */
weaponPicture.known = 0;

/** Loads the weapons that the attacks are made for. A project without them simply shows none. */
export async function loadWeapons() {
  await Promise.all(
    [...new Set(Object.values(WEAPON_ANIMATIONS).map((w) => w.sheet))].map(async (ref) => {
      try {
        loaded.set(ref, await loadSheet(ref));
        weaponPicture.known++;
      } catch (e) {
        console.info(`${ref}: ${e.message}`);
      }
    }),
  );
}

/** What to hang on a body for an animation: the head and hair chosen in the settings, and its weapon. */
export function company(app, { animation = app.at.animation, headless = false, weapon = app.set.showWeapon } = {}) {
  const usual = WEAPON_ANIMATIONS[animation];
  const heads = app.catalog.heads.some((h) => h.ref === app.set.head) ? app.set.head : app.catalog.heads[0]?.ref ?? null;
  return {
    head: headless ? heads : null,
    hair: app.set.hair,
    weapon: weapon && usual && loaded.has(usual.sheet) ? loaded.get(usual.sheet) : null,
    weaponRow: usual?.row ?? 0,
  };
}

/** The same with the head's sheet itself, for drawing at once: null until it's loaded, which `redraw` then tells. */
export function guestsFor(app) {
  let [asked, head] = [null, null];
  return (redraw, o = {}) => {
    const who = company(app, { headless: true, ...o });
    if (who.head !== asked) {
      asked = who.head;
      if (asked) loadSheet(asked).then((sheet) => ((head = sheet), redraw()), () => {});
    }
    return { ...who, head };
  };
}

/** Whether a costume shows a weapon of its own in an animation, so the game's needn't be. */
export const ownWeapon = (app, costume = app.at.costume) => app.stack(costume).some((w) => w.layer.group === "weapon" && !w.hidden);
