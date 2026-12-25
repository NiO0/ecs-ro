// The catalogue of everything a body can wear or hold. Each part is drawn into its own layer.
//
// A part: {name, slot, rank, split, params, colors, draw(gb, ctx, params, mats, all)}.
//   rank   what is worn outside what; higher is further out
//   split  true if some of it may lie behind the body (capes, long hair, weapons)
//   params {key: {label, min, max, step, value}} or {key: {label, options: [...], value}}
//   colors {key: {label, value, kind}}
//   hides(ctx, params) → test(x, y, z) in skull units: hair to leave out under a hat
import { ARMOUR, HEADGEAR, HELD } from './armour.js';
import { CLOTHES } from './cloth.js';
import { HAIR } from './hair.js';

export const PARTS = { ...CLOTHES, ...ARMOUR, ...HEADGEAR, ...HELD };

for (const id in HAIR) {
  const h = HAIR[id];
  PARTS['hair_' + id] = {
    name: h.name, slot: 'hair', rank: 80, split: true, params: h.params,
    colors: {
      main: { label: 'Hair', value: '#8a5a3c', kind: 'hair' },
      ...Object.fromEntries(Object.entries(h.colors ?? {}).map(([k, v]) => [k, { label: 'Tie', value: v, kind: 'cloth' }])),
    },
    draw: h.draw,
  };
}

/** A part with its defaults filled in: `makePart('tunic', {params: {length: 1.2}, colors: {main: '#a33'}})`. */
export function makePart(type, { id = type, params = {}, colors = {} } = {}) {
  const def = PARTS[type];
  if (!def) throw new Error(`no part ${JSON.stringify(type)}`);
  return {
    type,
    id,
    params: { ...Object.fromEntries(Object.entries(def.params ?? {}).map(([k, v]) => [k, v.value])), ...params },
    colors: { ...Object.fromEntries(Object.entries(def.colors ?? {}).map(([k, v]) => [k, v.value])), ...colors },
  };
}
