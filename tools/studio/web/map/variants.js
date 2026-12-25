/**
 * Variants of a piece: a copy to change in Blender (lib/map/BLENDER.md, "Make a variant in Blender"). Here is the question asked before one is
 * made, with a name to begin with; making it is `BlenderLink.variant`.
 */

import { fields, fill, h, dialog, thumb } from "/shared/ui.js";
import { OWN_CATEGORY } from "/lib/map/ownpieces.js";
import { pieceThumb } from "./items.js";
import { lineFamily } from "./lines.js";

/** As long as the server lets a name be. */
const LONGEST = 40;
const LENGTH = /, \d+ long$/;
/** Names that would be the same file. */
const plain = (name) => name.toLowerCase().replace(/[\s_]+/g, " ").trim();
const parted = (name) => {
  const long = name.match(LENGTH)?.[0] ?? "";
  return { base: name.slice(0, name.length - long.length), long };
};

/**
 * The name a variant begins with: the piece's, with the next free number. A length stays at the end: pieces with the same name before it make
 * one line, so the second length of a fence is called like the first, "Mossy fence, 4 long" beside "Mossy fence, 2 long".
 * @param {object} kit @param {{path: string}[]} files the Blender files there are @param {object} info the piece
 */
export function nameFor(kit, files, info) {
  const taken = new Set([...kit.catalog.pieces.filter((p) => !p.gone).map((p) => p.name), ...files.map((f) => f.path.split("/").at(-1).replace(/\.blend$/i, ""))].map(plain));
  const { base, long } = parted(info.name);
  if (long && info.family) {
    for (const own of kit.catalog.pieces) {
      if (!own.variantOf || own.gone || own.id === info.id || kit.piece(own.variantOf)?.family !== info.family) continue;
      const name = parted(own.name).base + long;
      if (parted(own.name).long && !taken.has(plain(name)) && name.length <= LONGEST) return name;
    }
  }
  const first = base.replace(/ \d+$/, "");
  for (let n = 2; ; n++) {
    const end = ` ${n}${long}`;
    const name = first.slice(0, LONGEST - end.length).trim() + end;
    if (!taken.has(plain(name))) return name;
  }
}

/** The pieces a line can be made of, shortest first: one of those is asked for. Empty for anything but fences, walls and bridges of several lengths. */
const lengthsOf = (kit, info) => (info.family && LENGTH.test(info.name) ? [...(lineFamily(kit, info.id)?.parts ?? [])].reverse() : []);

/**
 * Asks what the variant is called, and of a fence how long it is.
 * @param {import("./editor.js").Editor} editor @param {object} info the piece it starts as
 * @param {{name?: string, from?: object, here?: number}} [o] `name`, `from`: what was chosen before, if it's asked again; `here`: so many of the piece
 *   on the map can become the variant
 * @returns {Promise<{info: object, name: string, here: boolean} | undefined>} `info`: another length of the piece, perhaps
 */
export async function askVariant(editor, info, { name, from, here = 0 } = {}) {
  const { kit, blender } = editor;
  const lengths = lengthsOf(kit, info);
  const placed = info;
  // Lines can end anywhere only with the shortest one, so that's the first to have.
  info = from ?? lengths[0] ?? info;
  let suggested = nameFor(kit, blender.now.files, info);
  const input = h("input.input", { value: name ?? suggested, "aria-label": "Name", autofocus: true, spellcheck: false, maxLength: LONGEST });
  const wrong = h("div.field-error", { role: "alert" });
  input.addEventListener("input", () => (wrong.textContent = ""));
  const picture = h("div.variant-of");
  const swap = fields.checkbox({ value: true, label: "", text: here > 1 ? `Use it for the ${here} chosen on the map` : "Use it for the chosen one on the map" });
  const show = () => {
    fill(picture, thumb(pieceThumb(info), { size: 64 }), h("p", null, `Blender opens a copy of ${info.name}, with its parts to take hold of one by one. Change, add or take away what you like, and save. The original stays as it is.`));
    swap.el.hidden = !here || info.id !== placed.id;
  };
  const length = lengths.length > 1 && fields.choice({
    label: "Which one", value: info.id, options: lengths.map((p) => ({ value: p.id, label: `${p.lay.length} long` })),
    onchange: (id) => {
      info = kit.piece(id);
      const typed = input.value !== suggested && input.value.trim();
      suggested = nameFor(kit, blender.now.files, info);
      // What the person wrote stays, with the new length.
      input.value = typed && LENGTH.test(typed) ? parted(typed).base + parted(suggested).long : typed || suggested;
      show();
    },
  });
  show();
  const kind = lengths.length > 1 && /^bridge/.test(info.id) ? "bridge" : "line";
  return dialog({
    title: "Make a variant in Blender", width: 440, class: "make-variant",
    content: h("div.stack", null, picture,
      h("div.field.wide", null, h("div.field-label", null, "Name"), h("div.field-control", null, input), wrong),
      length && length.el, length && h("p.note", null, `Make the shortest first: with it a ${kind} can end anywhere. Others go into the same ${kind} if they have the same name before the comma.`),
      swap.el),
    buttons: [{ label: "Cancel" }, { label: "Open Blender", kind: "primary", check: () => Boolean(input.value.trim()) || ((wrong.textContent = "Give it a name first."), input.focus(), false), value: () => ({ info, name: input.value.trim(), here: !swap.el.hidden && swap.value }) }],
  });
}

/** Said when it's there. */
export const VARIANT_HINT = `Change it there and save with Ctrl+S. It's under "${OWN_CATEGORY}" in a moment, and changes with every save.`;
