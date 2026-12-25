/** The person's own pieces, made in Blender: what the palette says about them, and their part of Properties. See `blender.js`. */

import { button, fill, h, icon, menu } from "/shared/ui.js";
import { OWN_FOLDER } from "/lib/map/ownpieces.js";
import { RESTART, RESTART_THIS, SITE, inShort } from "../blender.js";

/** What's wrong with an own piece's file, in a sentence; "" if nothing is. */
const wrongWith = (file) => (file?.state === "failed" ? file.problems[0] ?? "The model couldn't be used." : "");

/** Something to say, with what can be done about it. */
const line = (kind, iconName, title, text, ...buttons) => h("div.own-line", { class: kind }, icon(iconName), h("div.grow", null, title && h("b", null, title), h("p", null, text), buttons.some(Boolean) && h("div.row.wrap", null, buttons)));

/** The kit's parts for Blender's Asset Browser: how to get them, how far they are, and how they're used. */
function partsLine(link, small) {
  const { parts, blender } = link.now;
  if (!blender.found) return null;
  const title = "The kit's parts in Blender";
  const get = (label) => small(label, () => link.getParts(), { title: "Takes about 4 minutes. You can go on building meanwhile" });
  if (!parts) return line("", "blender", title, `Doors, barrels, signs and everything else, to build with. ${RESTART_THIS}`);
  if (parts.problem) return line("warn", "warning", title, parts.problem, get("Try again"));
  if (parts.state === "making") return line("", "refresh", title, `Getting them ready: ${parts.done} of ${parts.of} kinds. You can go on meanwhile.`);
  const how = "In Blender, turn any area into an Asset Browser, choose \"The kit\" at its top left, and drag a door or a barrel into your piece.";
  if (parts.state === "ready") return line("", "blender", title, how);
  if (parts.state === "old") return line("", "blender", title, `The kit has new ones since. ${how}`, get("Get the new ones"));
  return line("", "blender", title, "Doors, barrels, signs and everything else, to drag into your own pieces.", get("Get them ready"));
}

/**
 * What stands around the cards of "My pieces". Above them (`el`): how it works, a way to begin, and what needs a look. Below them
 * (`after`): files with nothing in them yet, and pieces whose file is gone.
 * @returns {{el: HTMLElement, after: HTMLElement, corner: (info: object) => HTMLElement, menu: (e: MouseEvent, info: object) => void}} `corner`: a card's way to Blender
 */
export function myPieces(editor) {
  const el = h("div.my-pieces", { hidden: true });
  const after = h("div.my-pieces.after", { hidden: true });
  const small = (label, onclick, more = {}) => button({ label, kind: "small", onclick, ...more });

  /** Files whose words are unfolded or folded by hand. In a low window they begin folded, or the pieces themselves would be out of sight. */
  const unfolded = new Map();
  const wrongLine = (file, name, text, ...buttons) => {
    const more = h("div.own-more", null, h("p", null, text), h("div.row.wrap", null, buttons));
    const head = h("button.own-head", { type: "button" }, icon("warning"), h("span.cut", null, `${name} couldn't be used`), icon("chevron-down"));
    const show = (on) => {
      more.hidden = !on;
      head.setAttribute("aria-expanded", String(on));
    };
    head.addEventListener("click", () => {
      unfolded.set(file, more.hidden);
      show(more.hidden);
    });
    show(unfolded.get(file) ?? innerHeight > 820);
    return h("div.own-line.warn.can-fold", null, h("div.grow", null, head, more));
  };

  const draw = () => {
    const link = editor.blender;
    const { blender, files, pieces } = link.now;
    const rest = [];
    fill(after);
    if (link.state === "asking") return fill(el, h("p.note", null, "Looking for Blender..."));
    const begin = button({ label: "New piece in Blender", icon: "plus", kind: "wide", onclick: () => link.create() });
    if (link.state === "old") return fill(el, h("p.note", null, "Your own models from Blender."), line("warn", "warning", "", RESTART));
    const some = pieces.some((p) => !p.gone);
    const out = [
      h("p.note", null, some ? "Save a piece in Blender, and it changes here and on your maps by itself." : "Your own models. Press the button, build it in Blender and save: it appears here by itself."),
      begin,
    ];
    if (blender.message) out.push(line("warn", "warning", blender.found ? "" : "Blender is missing", inShort(blender.message), small("Choose where it is...", () => link.choose()), !blender.found && small("Get Blender", () => window.open(SITE, "_blank", "noreferrer,noopener"), { title: "It's free. Opens blender.org" })));
    for (const file of files) {
      const name = link.nameOfFile(file.path);
      const open = small("Open in Blender", () => link.open(file.path));
      const wrong = wrongWith(file);
      if (wrong) out.push(wrongLine(file.path, name, `${wrong}${file.pieces.length ? " The last version that worked stays." : ""}`, open, small("Try again", () => link.retry(file.path))));
      else if (file.state === "empty") rest.push(line("", "blender", name, "Nothing in it yet.", open));
      else if (["waiting", "making"].includes(file.state)) out.push(line("", "refresh", name, blender.found ? "Blender is working on it..." : "Waits for Blender."));
    }
    for (const piece of pieces.filter((p) => p.gone)) {
      const used = piece.maps.map((id) => link.mapName(id));
      rest.push(line("", "unlink", piece.name, used.length ? `Its Blender file is gone. It stays on ${used.join(", ")}, but can't be put anywhere else.` : "Its Blender file is gone, and no map has it.", !used.length && small("Take it away", () => link.remove(piece))));
    }
    rest.push(partsLine(link, small));
    fill(el, out);
    fill(after, rest.filter(Boolean));
  };
  let sign = "";
  const show = () => {
    // Every second something is asked while Blender works: what's the same stays, so a button isn't taken away under the pointer.
    const { state, now: { blender, files, pieces, parts } } = editor.blender;
    const next = JSON.stringify([state, blender, files, pieces, parts]);
    if (next !== sign) draw();
    sign = next;
    // Cards of a model that couldn't be used keep the last good one, and say so.
    for (const sign of document.querySelectorAll(".card .to-blender[data-own]")) mark(sign, editor.kit.piece(sign.dataset.own));
  };
  const mark = (sign, info) => {
    const wrong = info && wrongWith(editor.blender.fileOf(info));
    if (sign.classList.contains("wrong") !== Boolean(wrong) || !sign.firstChild) fill(sign, icon(wrong ? "warning" : "blender"));
    sign.classList.toggle("wrong", Boolean(wrong));
    sign.dataset.tip = wrong ? `${wrong} The last version that worked stays.\nClick to open it in Blender` : "Open in Blender";
  };
  editor.on("blender", show);
  if (editor.blender) draw();

  return {
    el,
    after,
    corner(info) {
      // The kit's own pieces stay as they are, so Blender gets a copy of them.
      const sign = h("button.to-blender", { type: "button", "aria-label": info.own ? `Open ${info.name} in Blender` : `Make a variant of ${info.name} in Blender`, dataset: info.own ? { own: info.id } : {}, onclick: (e) => {
        e.stopPropagation();
        void (info.own ? editor.blender.open(info.source) : editor.blender.variant(info));
      } });
      if (info.own) mark(sign, info);
      else {
        sign.dataset.tip = "Make a variant in Blender";
        fill(sign, icon("blender"));
      }
      return sign;
    },
    menu: (e, info) => menu(e, [
      { heading: info.name },
      info.own && { label: "Open in Blender", icon: "blender", run: () => editor.blender.open(info.source) },
      { label: "Make a variant in Blender...", icon: info.own ? "copy" : "blender", run: () => editor.blender.variant(info) },
      { label: "New piece in Blender...", icon: "plus", run: () => editor.blender.create() },
    ]),
  };
}

/**
 * Blender's part of Properties. Of an own piece: its file, and whether its newest version could be used. Of any: a way to a variant of it.
 * `refresh` when that may have changed. `ids`: those on the map that it's about.
 */
export function blenderPart(editor, info, ids = () => []) {
  const el = h("div.own-piece");
  const variant = () => button({ label: "Make a variant", icon: info.own ? "copy" : "blender", title: `Opens a copy of ${info.name} in Blender, for you to change. The original stays as it is`, onclick: () => editor.blender.variant(info, { ids: ids() }) });
  if (!info.own) {
    fill(el, h("h4.small", null, "Change it in Blender"), h("div.row", null, variant()));
    return { el, refresh() {} };
  }
  let sign = null;
  const refresh = () => {
    const link = editor.blender;
    const file = link.fileOf(info);
    const wrong = wrongWith(file);
    const now = JSON.stringify([link.state, info.gone, wrong, file?.notes]);
    if (now === sign) return;
    sign = now;
    fill(el,
      h("h4.small", null, "Made in Blender"),
      h("p.note", null, info.gone ? "Its Blender file is gone. It stays where it stands." : info.source.replace(`${OWN_FOLDER}/`, `${OWN_FOLDER}/\u200b`)),
      wrong && line("warn", "warning", "", `${wrong} The last version that worked stays.`),
      file?.notes?.map((note) => h("p.note", null, note)),
      link.state === "old" ? h("p.note", null, RESTART) : !info.gone && h("div.row.wrap", null, button({ label: "Open in Blender", icon: "blender", onclick: () => link.open(info.source) }), variant()));
  };
  refresh();
  return { el, refresh };
}
