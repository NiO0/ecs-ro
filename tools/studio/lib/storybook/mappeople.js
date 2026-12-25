/**
 * The people of a map (`art/maps/<id>.map.json`), as far as the story needs them. The Map Builder writes a level's files anew from its
 * map, so what the story changes about a level's people has to change in the map too, or it would be undone by the next export.
 *
 *     const { model, write } = openMapPeople(text);   // {npcs: [{name, cell, dialogue}]}
 *     model.npcs[0].dialogue = "marla";
 *     write(model);                                   // the same text, but for those words
 */

/** @returns {{model: {npcs: {name: string, cell: number[], dialogue: string}[]}, write: (model: object) => string}} */
export function openMapPeople(text) {
  const places = dialoguePlaces(text);
  return {
    model: { npcs: places.map(({ name, cell, dialogue }) => ({ name, cell, dialogue })) },
    write(model) {
      let out = "";
      let at = 0;
      places.forEach(({ from, to, dialogue }, i) => {
        const now = model.npcs[i]?.dialogue ?? dialogue;
        if (now === dialogue) return;
        out += text.slice(at, from) + JSON.stringify(now);
        at = to;
      });
      return out + text.slice(at);
    },
  };
}

/** Where each person's conversation stands in the text. None if it isn't a map as the Map Builder writes it: then it's left alone. */
function dialoguePlaces(text) {
  let npcs;
  try {
    ({ npcs = [] } = JSON.parse(text));
  } catch {
    return [];
  }
  const begin = /"npcs"\s*:\s*\[/.exec(text);
  if (!begin || !Array.isArray(npcs)) return [];
  const found = [];
  const words = /"((?:[^"\\]|\\.)*)"(\s*:\s*)?|[[\]{}]/gy;
  words.lastIndex = begin.index + begin[0].length;
  let depth = 1;
  let person = -1;
  while (depth > 0 && words.lastIndex < text.length) {
    const start = words.lastIndex;
    const m = words.exec(text);
    if (!m) {
      words.lastIndex = start + 1;
      continue;
    }
    if (m[0] === "{" || m[0] === "[") {
      if (depth === 1) person++;
      depth++;
    } else if (m[0] === "}" || m[0] === "]") depth--;
    else if (depth === 2 && m[2] && m[1] === "dialogue") {
      const value = /"(?:[^"\\]|\\.)*"/y;
      value.lastIndex = words.lastIndex;
      const v = value.exec(text);
      const npc = npcs[person];
      if (v && JSON.parse(v[0]) === npc?.dialogue) found.push({ name: npc.name, cell: npc.cell, dialogue: npc.dialogue, from: v.index, to: value.lastIndex });
      if (v) words.lastIndex = value.lastIndex;
    }
  }
  return found;
}
