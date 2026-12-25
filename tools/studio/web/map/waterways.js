/**
 * Water and what it lacks, put right in one step to undo: waterfalls and the water near them are connected when a fall is placed or with the button
 * "Connect them", and ponds get a shore where a ramp or low ground cuts them off.
 */

import { addFall, connectFall, dryRamp, mendShore, mergeDirty, updateFall } from "/lib/map/index.js";
import { PLACES, makeWay } from "./clearing.js";

const words = ({ above, below, pool }) => {
  const kind = (water) => (water.flow ? "stream" : "pond");
  const to = [above && `the ${kind(above)} behind it`, below && `the ${kind(below)} at its foot`].filter(Boolean).join(" and ");
  return `${to ? `Water leads from the waterfall to ${to} now.` : ""}${pool ? `${to ? " " : ""}It got a small pool at its foot.` : ""}`;
};

/** Leads the water near a waterfall to it. @returns {boolean} whether something was missing */
export function connectWater(editor, id) {
  const clear = makeWay(editor, PLACES.water, "in the water");
  const made = editor.doc.change("connect the waterfall", (map) => {
    const joined = connectFall(map, id);
    return joined && { ...joined, dirty: mergeDirty(joined.dirty, clear()) };
  });
  editor.say(made ? words(made) : "It has all the water there is near it, at about the same height.", { time: 6000 });
  return Boolean(made);
}

/** Puts a waterfall somewhere, a new one or one that's there already, with the water near it led to it. @returns {string} its id */
export function placeFall(editor, place, there = null) {
  const clear = makeWay(editor, PLACES.water, "in the water");
  const { id, joined } = editor.doc.change(there ? "move the waterfall" : "add a waterfall", (map) => {
    const { dirty, fall } = there ? { dirty: updateFall(map, there, place), fall: { id: there } } : addFall(map, place);
    const joined = connectFall(map, fall.id);
    return { id: fall.id, joined, dirty: mergeDirty(dirty, joined?.dirty ?? null, joined && clear()) };
  });
  if (joined) editor.say(words(joined), { time: 6000 });
  return id;
}

/** What the lines in Problems offer about water, by the `fix` that `checkMap` names. */
export const WATER_FIXES = {
  connect: { label: "Connect them", run: connectWater },
  dry: { label: "Dry it up there", run: (editor, id) => editor.doc.change("dry the ramp", (map) => dryRamp(map, id)) },
  shore: { label: "Give it a shore", run: (editor, id) => editor.doc.change("give the water a shore", (map) => mendShore(map, id)) },
};
