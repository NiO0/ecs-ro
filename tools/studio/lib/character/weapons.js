/**
 * Putting the game's weapon sheets into a character's hands.
 *
 * The game doesn't turn weapon pictures: a sheet has a few, each drawn at some angle, and a body's `.weapons.ron` says which one shows on which
 * frame and where. The rig knows where the hand is and which way it holds; {@link GRIPS} knows where each picture is held and which way it points.
 * So the picture whose angle comes nearest is hung with its grip in the hand.
 */

/**
 * Which weapon each attack is made for, and in which hand. `flips`: whether the mirror image of a picture may be used (a bow's would bend the
 * wrong way).
 */
export const WEAPON_ANIMATIONS = {
  attack: { kind: "Dagger", hand: "handR", sheet: "sprites/thief_daggers.sprite.ron", row: 0, item: "knife", flips: true },
  attack_sword: { kind: "Sword", hand: "handR", sheet: "sprites/thief_knight_swords.sprite.ron", row: 0, item: "sword", flips: true },
  attack_rod: { kind: "Rod", hand: "handR", sheet: "sprites/wizard_rods.sprite.ron", row: 0, item: "rod", flips: true },
  attack_bow: { kind: "Bow", hand: "handL", sheet: "sprites/archer_bows.sprite.ron", row: 1, item: "bow", flips: false },
};

/**
 * The pictures of the game's weapon sheets: `[column, angle, grip x, grip y]`. The angle is where the weapon points (0 up, 90 right); the grip is
 * where the middle of the fist goes, in pixels from the picture's top left corner. All rows of a sheet are drawn alike, so these hold for
 * every sword of the sword sheet, and so on.
 */
export const GRIPS = {
  "sprites/thief_daggers.sprite.ron": [[0, 64, 1, 12], [1, -43, 14, 16], [2, -111, 24.5, 6], [3, -83, 24, 6]],
  "sprites/thief_knight_swords.sprite.ron": [[0, 45, 5.5, 32], [1, -30, 19, 33], [2, -112, 40, 9], [3, -68, 38, 16]],
  "sprites/wizard_rods.sprite.ron": [[0, 0, 7.5, 21], [4, -125, 21, 5], [5, 17, 3, 23], [6, -95, 14, 9], [7, -57, 19, 13]],
  "sprites/archer_bows.sprite.ron": [[9, 4, 1.5, 22], [10, 10, 2.5, 24], [13, -15, 1.5, 24], [11, 45, 5, 12]],
};

/** How far apart two directions are, in degrees. */
const apart = (a, b) => Math.abs(((a - b + 540) % 360) - 180);

/**
 * The picture that comes nearest to how a hand holds.
 * @param {string} sheet @param {number} angle @param {boolean} [flips] @param {[number, number, number, number][] | null} [grips]
 * @returns {{frame: number, flip: boolean} | null} null: nothing is known about the sheet's pictures
 */
export function nearestPicture(sheet, angle, flips = true, grips = GRIPS[sheet]) {
  let best = null;
  let least = Infinity;
  for (const [frame, at] of grips ?? []) {
    for (const flip of flips ? [false, true] : [false]) {
      const d = apart(flip ? -at : at, angle);
      // A tie goes to the picture as it was drawn.
      if (d < least - 0.01) [best, least] = [{ frame, flip }, d];
    }
  }
  return best;
}

/**
 * Where a weapon's picture goes: its middle, from the hand. The game hangs a weapon by the middle of its picture.
 * @param {{w: number, h: number, pivot: [number, number]}} picture the frame on the weapon's sheet
 */
export function gripOffset(sheet, frame, flip, picture, grips = GRIPS[sheet]) {
  const grip = grips?.find((g) => g[0] === frame);
  if (!grip || !picture) return [0, 0];
  const [dx, dy] = [picture.pivot[0] - grip[2], picture.pivot[1] - grip[3]];
  return [flip ? -dx : dx, dy];
}

/**
 * How a frame holds the weapon its animation is made for.
 * @param {string} animation @param {object} anchors of the frame in one view
 * @param {(sheet: string, row: number, frame: number) => ({w: number, h: number, pivot: [number, number]} | null)} pictureOf looks up a weapon's picture
 * @param {{sheet?: string, row?: number}} [weapon] another weapon than the usual
 * @returns {{x: number, y: number, frame: number, flip: boolean, behind: boolean} | null} on the canvas
 */
export function heldOn(animation, anchors, pictureOf, weapon = {}) {
  const usual = WEAPON_ANIMATIONS[animation];
  const hand = usual && anchors?.[usual.hand];
  if (!hand) return null;
  const { held } = anchors;
  const sheet = weapon.sheet ?? usual.sheet;
  const row = weapon.row ?? usual.row;
  const picture = held && held.frame !== undefined && held.frame !== null ? { frame: held.frame, flip: Boolean(held.flip) } : nearestPicture(sheet, hand.angle ?? 0, usual.flips);
  if (!picture) return null;
  if (held?.none) return null;
  const [dx, dy] = held?.middle ? [0, 0] : gripOffset(sheet, picture.frame, picture.flip, pictureOf(sheet, row, picture.frame));
  return { x: hand.x + dx + (held?.dx ?? 0), y: hand.y + dy + (held?.dy ?? 0), frame: picture.frame, flip: picture.flip, behind: held?.behind ?? Boolean(hand.behind) };
}
