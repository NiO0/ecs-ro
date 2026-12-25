/**
 * How a node looks in the game's dialogue box, measured from `spawn_box` in `src/npc/dialogue.rs`: 540 px wide, text in the
 * game's own font, whose letters are all 0.6 of their size wide.
 */

/** Sizes in the box, in the game's px. */
export const BOX = {
  width: 540, padding: 14, border: 1, gap: 14, portrait: 112, rowGap: 8, name: 16, title: 12, text: 15, answer: 14, hint: 11,
  answerPad: [12, 5], answerGap: 4, answersTop: 4, lineHeight: 1.2, letter: 0.6,
  /** How far it is above the window's bottom edge, and the height of the smallest usual window. */
  bottom: 120, window: 720,
};
/** More rows of text than this are a lot to read at once. */
export const COMFORTABLE_ROWS = 7;

/** How many letters fit beside the portrait (or without one), in the text and on an answer. */
export function columns(portrait) {
  const inner = BOX.width - 2 * (BOX.padding + BOX.border) - (portrait ? BOX.portrait + BOX.gap : 0);
  const fit = (width, size) => Math.floor(width / (size * BOX.letter) + 1e-6);
  return { text: fit(inner, BOX.text), answer: fit(inner - 2 * BOX.answerPad[0], BOX.answer) };
}

/**
 * Breaks a line as the game does: after spaces, hyphens and slashes. A word that's longer than the box sticks out of it.
 * @returns {{rows: string[], tooLong: string | null}} `tooLong`: such a word
 */
export function wrap(line, width) {
  const rows = [];
  let tooLong = null;
  for (const part of line.split("\n")) {
    // Pieces that can't be broken, each with the spaces after it, which may hang over the edge.
    const pieces = part.match(/\s+|(?:[^\s/-]|[-/](?=[\d\s]|$)|^-)*(?:[-/]\s*|\S?\s*)/g)?.filter(Boolean) ?? [];
    let row = "";
    for (const piece of pieces) {
      const word = piece.trimEnd();
      if (word.length > width) tooLong ??= word;
      if (row && (row + word).length > width) {
        rows.push(row.trimEnd());
        row = piece;
      } else row += piece;
    }
    rows.push(row.trimEnd());
  }
  return { rows, tooLong };
}

/** What the game's font has: only plain ASCII. Anything else shows as an empty box. */
const PLAIN = /[^\x20-\x7e\n]/gu;
const REPLACE = {
  "‘": "'", "’": "'", "‚": ",", "‛": "'", "′": "'", "“": '"', "”": '"', "„": '"', "‟": '"', "″": '"', "«": '"', "»": '"', "…": "...",
  "–": "-", "—": " - ", "―": " - ", "−": "-", "‐": "-", "‑": "-", "\u00a0": " ", "\u202f": " ", "\u2009": " ", "\u200b": "", "\ufeff": "", "\t": " ", "•": "*", "×": "x", "→": "->",
};

/** The characters in a text that the game can't show, each once. */
export const unknownLetters = (text) => [...new Set(text.match(PLAIN) ?? [])];

/** The same text with what the game can show: curly quotes and long dashes become plain ones, "é" becomes "e". What has no such twin stays. */
export function plainText(text) {
  return text
    .replace(/\s*—\s*/g, " - ")
    .replace(PLAIN, (c) => REPLACE[c] ?? (/^[\x20-\x7e]+$/.test(strip(c)) ? strip(c) : c));
}
const strip = (c) => ({ ß: "ss", æ: "ae", œ: "oe", Æ: "Ae", Œ: "Oe", ø: "o", Ø: "O", ł: "l", Ł: "L", đ: "d", ı: "i" })[c] ?? c.normalize("NFKD").replace(/[\u0300-\u036f]/g, "");

/** Only what a word processor puts in by itself (quotes, dashes, dots) is made plain, for tidying while typing. */
export const plainMarks = (text) => text.replace(/\s*—\s*/g, " - ").replace(PLAIN, (c) => REPLACE[c] ?? c);

/**
 * Measures a node in the box.
 * @param {{say: string[], then: object}} node @param {{portrait?: boolean, answers?: string[], title?: string | null, name?: string}} [who] `answers`: the
 *   labels offered (all of them if not given)
 * @returns {{rows: string[][], count: number, height: number, room: number, fits: boolean, tooLong: string | null, answers: string[][]}} `rows` of
 *   each line; `room`: the height there is in a small window
 */
export function measure(node, { portrait = false, answers } = {}) {
  const fit = columns(portrait);
  const lines = node.say.map((line) => wrap(line, fit.text));
  const count = Math.max(1, lines.reduce((sum, l) => sum + l.rows.length, 0));
  const isMenu = Boolean(node.then.choices);
  const labels = (answers ?? (isMenu ? node.then.choices.map((c) => c.label) : [node.then.kind === "Next" ? "Next" : "Close"])).map((label) => wrap(label, fit.answer));
  const row = (size) => size * BOX.lineHeight;
  const heights = labels.map((l) => l.rows.length * row(BOX.answer) + 2 * BOX.answerPad[1]);
  const buttons = isMenu ? heights.reduce((a, b) => a + b, 0) + BOX.answerGap * Math.max(0, heights.length - 1) : Math.max(0, ...heights);
  const inner = row(BOX.name) + BOX.rowGap + count * row(BOX.text) + BOX.rowGap + BOX.answersTop + buttons + BOX.rowGap + row(BOX.hint);
  const height = Math.max(inner, portrait ? BOX.portrait : 0) + 2 * (BOX.padding + BOX.border);
  const room = BOX.window - BOX.bottom;
  return {
    rows: lines.map((l) => l.rows),
    count,
    height,
    room,
    fits: height <= room,
    tooLong: [...lines, ...labels].find((l) => l.tooLong)?.tooLong ?? null,
    answers: labels.map((l) => l.rows),
  };
}
