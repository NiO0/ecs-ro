/**
 * A conversation as a screenplay to type in, and back.
 *
 *     # hello
 *     You look tired. Shall I take care of those wounds?
 *     > Yes, please.
 *         # heal
 *         There you go. Be careful out there!
 *         [heal]
 *         END
 *     > Did you see the smith? {quest cold_forge at hunt}
 *         @player
 *         ...
 *     > I'm fine. -> end
 *
 * - `# name` begins a node; plain lines are what's said. `@player` or `@cast_id`: somebody else says it.
 * - `> answer` is a choice. What it leads to stands indented under it, or `-> name` names it; `-> end` ends the talk.
 * - `-> name` on its own line goes on to a node, `END` ends the talk. A node without either goes on to the one written after it, if there is one.
 * - `[...]` is something that happens, `{...}` a condition ({@link EFFECT_HELP}, {@link CONDITION_HELP}).
 * - `// words` above a node are its note. A `\` before a line takes it as said, whatever it begins with.
 * - Before the first node: `Spoken by sandra`, `When {...} begin at name`, `Begin at name`.
 *
 * {@link toScript} writes it, {@link parseScript} reads it, {@link applyScript} puts what was read into the model: nodes that are still
 * there stay the same ones, with their place in the file.
 */

import { CLOSE, newNode } from "../dialogue.js";
import { freeNodeId, nodeById } from "./book.js";

const STEP = "    ";
const END = "end";

/** How effects are written, for help and for finishing words. */
export const EFFECT_HELP = [
  ["heal", "Restore HP and SP"],
  ["give item 1", "Put items in the bag"],
  ["take item 1", "Take items out of the bag"],
  ["exp 10 5", "Base and job EXP"],
  ["start quest name", "Start a quest"],
  ["quest name to step", "Go to a step of a quest"],
  ["finish quest name", "Finish a quest, with its rewards"],
  ["set flag name", "Remember something"],
  ["clear flag name", "Forget it"],
  ["teach skill", "Teach a skill"],
  ["equip item", "Hand over a weapon"],
  ["change class name else node", "Take up a class, or go to a node"],
  ["try class name", "Lend a class"],
  ["warp level x z", "Take the player to a level"],
];
/** How conditions are written. */
export const CONDITION_HELP = [
  ["flag name", "Something is remembered"],
  ["quest name started", "Active or done"],
  ["quest name active", "Started, but not done"],
  ["quest name at step", "At this step"],
  ["quest name done", "Finished"],
  ["has item 1", "At least so many in the bag"],
  ["class name", "The player's class"],
  ["level 10", "At least this base level"],
  ["not ...", "The other way round"],
];

// ---- Writing ----------------------------------------------------------------------------------------

const shortLevel = (path) => /^levels\/(\w+)\/\1\.level\.ron$/.exec(path)?.[1] ?? path;
const longLevel = (word) => (word.endsWith(".level.ron") ? word : `levels/${word}/${word}.level.ron`);

export function writeEffect(e) {
  switch (e.kind) {
    case "Heal": return "heal";
    case "Give": return `give ${e.item} ${e.count}`;
    case "Take": return `take ${e.item} ${e.count}`;
    case "Exp": return `exp ${e.base} ${e.job}`;
    case "StartQuest": return `start quest ${e.quest}`;
    case "QuestStep": return `quest ${e.quest} to ${e.step}`;
    case "FinishQuest": return `finish quest ${e.quest}`;
    case "SetFlag": return `set flag ${e.flag}`;
    case "ClearFlag": return `clear flag ${e.flag}`;
    case "Learn": return `teach ${e.skill}`;
    case "Equip": return `equip ${e.item}`;
    case "ChangeJob": return `change class ${e.job} else ${e.not_ready}`;
    case "TryJob": return `try class ${e.job}`;
    case "Warp": return `warp ${shortLevel(e.level)} ${e.cell[0]} ${e.cell[1]}`;
    default: return `? ${e.raw}`;
  }
}

export function writeCondition(c) {
  switch (c.kind) {
    case "Not": return `not ${writeCondition(c.condition)}`;
    case "Flag": return `flag ${c.flag}`;
    case "QuestStarted": return `quest ${c.quest} started`;
    case "QuestActive": return `quest ${c.quest} active`;
    case "QuestAt": return `quest ${c.quest} at ${c.step}`;
    case "QuestDone": return `quest ${c.quest} done`;
    case "HasItem": return `has ${c.item} ${c.count}`;
    case "Job": return `class ${c.job}`;
    case "BaseLevel": return `level ${c.level}`;
    default: return `? ${c.raw}`;
  }
}
const writeWhen = (when) => when.map(writeCondition).join(", ");

/** Whether a script can hold all of it: things the game doesn't know, and names with spaces, can't be written here. */
export function canScript(talk) {
  const word = (s) => /^[^\s,\[\]{}]+$/.test(s ?? "");
  const known = (c) => (c.kind === "Not" ? known(c.condition) : c.kind !== "?");
  return talk.nodes.every((n) => word(n.id) && n.id !== END && n.then.kind !== "?" && n.effects.every((e) => e.kind !== "?") && (n.then.choices ?? []).every((c) => (c.when ?? []).every(known))) && talk.starts.every((s) => s.when.every(known));
}

const escapeLine = (line) => {
  const text = line.replaceAll("\\n", "\\\\n").replaceAll("\n", "\\n");
  return !text || /^\s|\s$|^(#|@|>|->|\[|\/\/|\\)|^END$/i.test(text) ? `\\${text}` : text;
};
const escapeLabel = (label) => label.replaceAll("\n", " ").replace(/\{/g, "\\{").replace(/->/g, "\\->");

/**
 * The conversation as text.
 * @param {object} talk a model
 * @returns {{text: string, lines: Map<string, [number, number]>}} `lines`: the first and last line (from 0) of each node, by `uid`
 */
export function toScript(talk) {
  const out = [];
  const lines = new Map();
  const written = new Set();
  // Where the talk can open isn't put under an answer that also leads there.
  const entries = new Set([talk.start, ...talk.starts.map((s) => s.node)]);
  const target = (id) => (id === CLOSE && !nodeById(talk, CLOSE) ? END : id || "?");

  if (talk.speaker) out.push(`Spoken by ${talk.speaker}`);
  for (const s of talk.starts) out.push(`When {${writeWhen(s.when) || "always"}} begin at ${s.node || "?"}`);
  if (talk.starts.length || talk.start !== talk.nodes[0]?.id) out.push(`Begin at ${talk.start || "?"}`);
  if (out.length) out.push("");

  const write = (first, indent) => {
    for (let node = first; node; ) {
      written.add(node.id);
      const from = out.length;
      const put = (line) => out.push(indent + line);
      for (const line of node.note ? node.note.split("\n") : []) put(`// ${line}`.trimEnd());
      put(`# ${node.id}`);
      if (node.speaker) put(`@${node.speaker}`);
      for (const line of node.say) put(escapeLine(line));
      for (const e of node.effects) put(`[${writeEffect(e)}]`);
      const { then } = node;
      let next = null;
      if (then.kind === "Next") {
        put(`-> ${then.to || "?"}`);
        const to = nodeById(talk, then.to);
        if (to && !written.has(to.id) && !entries.has(to.id)) next = to;
      } else if (then.choices) {
        lines.set(node.uid, [from, out.length - 1]);
        for (const c of then.choices) {
          const when = c.when?.length ? ` {${writeWhen(c.when)}}` : "";
          const to = nodeById(talk, c.to);
          const under = to && !written.has(to.id) && !entries.has(to.id);
          put(`> ${escapeLabel(c.label)}${when}${under ? "" : ` -> ${target(c.to)}`}`);
          if (under) write(to, indent + STEP);
        }
      } else put("END");
      if (!lines.has(node.uid)) lines.set(node.uid, [from, out.length - 1]);
      if (!indent) out.push("");
      node = next;
    }
  };
  for (const id of entries) if (nodeById(talk, id) && !written.has(id)) write(nodeById(talk, id), "");
  for (const n of talk.nodes) if (!written.has(n.id)) write(n, "");
  while (out.at(-1) === "") out.pop();
  return { text: out.join("\n"), lines };
}

// ---- Reading ----------------------------------------------------------------------------------------

class Wrong extends Error {}
const wrong = (message) => {
  throw new Wrong(message);
};
const whole = (word, name) => (/^-?\d+$/.test(word ?? "") ? Number(word) : wrong(`${name} needs a whole number.`));

/** Reads what's between `[` and `]`, one thing. */
export function readEffect(text) {
  const words = text.trim().split(/\s+/);
  const line = words.join(" ");
  const [first, ...rest] = words;
  let m;
  if (/^heal$/i.test(line)) return { kind: "Heal" };
  if ((m = /^(give|take)(?: (\S+))?(?: (\S+))?$/i.exec(line))) return { kind: /give/i.test(m[1]) ? "Give" : "Take", item: m[2] ?? wrong(`${first} needs an item.`), count: m[3] ? whole(m[3], first) : 1 };
  if ((m = /^exp (\S+)(?: (\S+))?$/i.exec(line))) return { kind: "Exp", base: whole(m[1], "exp"), job: m[2] ? whole(m[2], "exp") : 0 };
  if ((m = /^(start|finish) (?:quest )?(\S+)$/i.exec(line))) return { kind: /start/i.test(m[1]) ? "StartQuest" : "FinishQuest", quest: m[2] };
  if ((m = /^quest (\S+) (?:to|at) (\S+)$/i.exec(line))) return { kind: "QuestStep", quest: m[1], step: m[2] };
  if ((m = /^(set|remember|clear|forget)(?: flag)? (\S+)$/i.exec(line))) return { kind: /set|remember/i.test(m[1]) ? "SetFlag" : "ClearFlag", flag: m[2] };
  if ((m = /^(?:teach|learn) (\S+)$/i.exec(line))) return { kind: "Learn", skill: m[1] };
  if ((m = /^equip (\S+)$/i.exec(line))) return { kind: "Equip", item: m[1] };
  if ((m = /^change class (\S+) else (\S+)$/i.exec(line))) return { kind: "ChangeJob", job: m[1], not_ready: m[2] };
  if (/^change class/i.test(line)) wrong('Write "change class mage else not_ready": the class, and the node to go to if the player isn\'t ready.');
  if ((m = /^try(?: class)? (\S+)$/i.exec(line))) return { kind: "TryJob", job: m[1] };
  if (/^warp$/i.test(first)) {
    if (rest.length !== 3) wrong('Write "warp meadow -30 2": the level and the cell.');
    return { kind: "Warp", level: longLevel(rest[0]), cell: [whole(rest[1], "warp"), whole(rest[2], "warp")] };
  }
  return wrong(`"[${text.trim()}]" isn't something that can happen. Try [give sword 1] or [start quest name].`);
}

/** Reads one condition. */
export function readCondition(text) {
  const line = text.trim().split(/\s+/).join(" ");
  let m;
  if ((m = /^not (.+)$/i.exec(line))) return { kind: "Not", condition: readCondition(m[1]) };
  if ((m = /^flag (\S+)$/i.exec(line))) return { kind: "Flag", flag: m[1] };
  if ((m = /^quest (\S+) (started|active|done)$/i.exec(line))) return { kind: { started: "QuestStarted", active: "QuestActive", done: "QuestDone" }[m[2].toLowerCase()], quest: m[1] };
  if ((m = /^quest (\S+) at (\S+)$/i.exec(line))) return { kind: "QuestAt", quest: m[1], step: m[2] };
  if ((m = /^has (\S+)(?: (\S+))?$/i.exec(line))) return { kind: "HasItem", item: m[1], count: m[2] ? whole(m[2], "has") : 1 };
  if ((m = /^class (\S+)$/i.exec(line))) return { kind: "Job", job: m[1] };
  if ((m = /^level (\S+)$/i.exec(line))) return { kind: "BaseLevel", level: whole(m[1], "level") };
  return wrong(`"{${line}}" isn't a condition. Try {quest name done}, {has jellopy 2} or {flag name}.`);
}
const readWhen = (text) => (/^\s*(always)?\s*$/i.test(text) ? [] : text.split(",").map(readCondition));

const unescapeLine = (text) => text.replace(/\\(\\n|n)/g, (all_, c) => (c === "n" ? "\n" : "\\n"));

/** The depth of a line: a tab counts as one step, and so do two to four spaces. */
const indentOf = (line) => /^[ \t]*/.exec(line)[0].replaceAll("\t", STEP).length;

/** `> label {when} -> target`, honouring `\{` and `\->`. */
function readChoice(text) {
  const arrow = /(?<!\\)->\s*(\S*)\s*$/.exec(text);
  let rest = arrow ? text.slice(0, arrow.index) : text;
  const braces = /(?<!\\)\{([^{}]*)\}\s*$/.exec(rest);
  if (braces) rest = rest.slice(0, braces.index);
  else if (/(?<!\\)\{[^}]*$/.test(rest)) wrong("The condition needs a closing }.");
  return { label: rest.trim().replace(/\\\{/g, "{").replace(/\\->/g, "->"), when: braces ? readWhen(braces[1]) : [], to: arrow ? arrow[1] || null : undefined };
}

/**
 * Reads a script.
 * @param {string} text
 * @returns {{speaker: string | null, start: string | null, starts: {when: object[], node: string}[], nodes: ReadNode[], errors: {line: number, message: string}[]}}
 *   `nodes` in the order they're written. `line` counts from 0.
 * @typedef {{id: string | null, line: number, end: number, note: string, speaker: string | null, say: string[], effects: object[],
 *   then: {kind: "End"} | {kind: "Next", to: any} | {kind: "Menu", choices: {label: string, when: object[], to: any}[]}, under: {node: ReadNode, choice: number} | null}} ReadNode
 *   `id` is null for a node without a name; a `to` is a name, or the ReadNode itself
 */
export function parseScript(text) {
  const errors = [];
  const nodes = [];
  const result = { speaker: null, start: null, starts: [], nodes, errors };
  /** Blocks we're inside of: the nodes at one depth. `choice` is the answer the block stands under. */
  const blocks = [{ depth: 0, node: null, choice: null, owner: null }];
  let note = [];
  const lines = text.split(/\r?\n/);

  const begin = (block, line, id) => {
    const node = { id, line, end: line, note: note.join("\n"), speaker: null, say: [], effects: [], then: null, under: block.choice ? { node: block.owner, choice: block.owner.choices.indexOf(block.choice) } : null, choices: [] };
    note = [];
    // Without a word about what follows, a node goes on to the next.
    if (block.node && !block.node.then && !block.node.choices.length) block.node.then = { kind: "Next", to: node };
    else if (!block.node && block.choice && block.choice.to === undefined) block.choice.to = node;
    block.node = node;
    nodes.push(node);
    return node;
  };

  lines.forEach((raw, line) => {
    if (!raw.trim()) return;
    try {
      const depth = indentOf(raw);
      const words = raw.trim();
      if (words.startsWith("//")) return void note.push(words.slice(2).replace(/^ /, ""));
      let block = blocks.at(-1);
      if (depth > block.depth) {
        const choice = block.node?.choices.at(-1);
        // Deeper than an answer: what it leads to. Elsewhere deeper means nothing.
        if (choice && !choice.closed) {
          if (choice.to !== undefined) wrong("This answer already says where it leads. Take away its -> to write under it.");
          blocks.push((block = { depth, node: null, choice, owner: block.node }));
        }
      } else {
        while (blocks.length > 1 && depth < blocks.at(-1).depth && depth <= blocks.at(-2).depth) blocks.pop();
        block = blocks.at(-1);
        if (block.node?.choices.length && depth <= block.depth) block.node.choices.at(-1).closed = true;
      }

      // Before the first node.
      if (!nodes.length) {
        let m;
        if ((m = /^spoken by (\S+)$/i.exec(words))) return void (result.speaker = m[1]);
        if ((m = /^when \{([^}]*)\}\s*(?:begin at|->)\s*(\S+)$/i.exec(words))) return void result.starts.push({ when: readWhen(m[1]), node: m[2] });
        if ((m = /^begin at (\S+)$/i.exec(words))) return void (result.start = m[1]);
        if (/^when \{/i.test(words)) wrong('Write "When {quest name done} begin at node".');
      }
      if (words.startsWith("#")) {
        const id = words.slice(1).trim();
        if (/\s/.test(id)) wrong("A node's name can't have spaces: use _ instead.");
        begin(block, line, id || null);
        return;
      }
      const node = block.node && !(note.length && !words) ? block.node : begin(block, line, null);
      node.end = line;
      note = [];
      const over = node.then || node.choices.length;
      if (words.startsWith("->") || /^end$/i.test(words)) {
        const to = words.startsWith("->") ? words.slice(2).trim() : END;
        if (over) wrong("What follows is already said above.");
        if (/\s/.test(to)) wrong("A node's name can't have spaces.");
        node.then = to.toLowerCase() === END ? { kind: "End" } : { kind: "Next", to: to || null };
        return;
      }
      if (words.startsWith(">")) {
        if (node.then) wrong("This node already ends above. Take that away, or begin another node with #.");
        node.choices.push(readChoice(words.slice(1)));
        return;
      }
      if (over) wrong(node.choices.length ? "Indent this to put it under the answer above, or begin another node with #." : "This node already ends above. Begin another one with #.");
      if (words.startsWith("@")) {
        const who = words.slice(1).trim();
        if (!who || /\s/.test(who)) wrong('Write "@player", or @ and somebody\'s id from the cast.');
        node.speaker = who;
      } else if (words.startsWith("[")) {
        if (!words.endsWith("]")) wrong("This needs a closing ].");
        for (const part of words.slice(1, -1).split(",")) node.effects.push(readEffect(part));
      } else node.say.push(unescapeLine(words.startsWith("\\") ? raw.trimStart().slice(1) : words));
    } catch (e) {
      if (!(e instanceof Wrong)) throw e;
      errors.push({ line, message: e.message });
    }
  });

  const seen = new Set();
  for (const node of nodes) {
    if (node.choices.length) node.then = { kind: "Menu", choices: node.choices.map(({ label, when, to }) => ({ label, when, to: to === undefined || (typeof to === "string" && to.toLowerCase() === END) ? CLOSE : to })) };
    node.then ??= { kind: "End" };
    delete node.choices;
    if (node.id === null) continue;
    if (seen.has(node.id)) errors.push({ line: node.line, message: `Two nodes are called "${node.id}".` });
    seen.add(node.id);
  }
  if (!nodes.length) errors.push({ line: 0, message: "Write what's said first." });
  errors.sort((a, b) => a.line - b.line);
  return result;
}

/**
 * Puts a script that was read without errors into the model.
 * @param {object} talk the model, which is changed
 * @param {ReturnType<typeof parseScript>} read
 * @param {Map<string, string>} [named] the names given to nodes without one so far, by where they stand, so they keep them while more is typed
 * @returns {string[]} the `uid` of each of `read.nodes`
 */
export function applyScript(talk, read, named = new Map()) {
  const before = new Map(talk.nodes.map((n) => [n.id, n]));
  // Names for the nameless, from the answer they stand under.
  const taken = { nodes: read.nodes.filter((n) => n.id !== null).map((n) => ({ id: n.id, uid: n })) };
  const idOf = new Map();
  for (const n of read.nodes) {
    if (n.id !== null) idOf.set(n, n.id);
    else {
      const parent = n.under ? `${idOf.get(n.under.node)}>${n.under.choice}` : `line ${read.nodes.indexOf(n)}`;
      const words = n.under ? n.under.node.then.choices[n.under.choice].label : (n.say[0] ?? "");
      const old = named.get(parent);
      const id = old && !taken.nodes.some((t) => t.id === old) ? old : freeNodeId(taken, words, { fallback: read.nodes.length === 1 ? "hello" : "node" });
      named.set(parent, id);
      idOf.set(n, id);
      taken.nodes.push({ id, uid: n });
    }
  }
  const link = (to) => (to === null ? "" : typeof to === "string" ? to : idOf.get(to));

  // One name gone and one new: it was renamed, and stays the same node in the file.
  const ids = new Set(idOf.values());
  const gone = talk.nodes.filter((n) => !ids.has(n.id));
  const fresh = read.nodes.filter((n) => !before.has(idOf.get(n)));
  const renamed = gone.length === 1 && fresh.length === 1 ? { node: gone[0], to: fresh[0] } : null;

  const after = new Map();
  for (const n of read.nodes) {
    const id = idOf.get(n);
    const old = before.get(id) ?? (renamed?.to === n ? renamed.node : null);
    const choices = n.then.choices?.map((c) => ({ label: c.label, to: link(c.to), when: c.when }));
    const then = !choices
      ? n.then.kind === "Next" ? { kind: "Next", to: link(n.then.to) } : { kind: "End" }
      : choices.some((c) => c.when.length) || old?.then.kind === "Choices"
        ? { kind: "Choices", choices }
        : { kind: "Menu", choices: choices.map(({ label, to }) => ({ label, to })) };
    after.set(n, { ...(old ?? newNode()), id, note: n.note, speaker: n.speaker, say: n.say, effects: n.effects, then });
  }
  // Nodes keep their place in the file; new ones come after the one written before them.
  const byUid = new Map([...after.values()].map((n) => [n.uid, n]));
  const nodes = talk.nodes.filter((n) => byUid.has(n.uid)).map((n) => byUid.get(n.uid));
  let last = null;
  for (const n of read.nodes) {
    const node = after.get(n);
    if (!nodes.includes(node)) nodes.splice(last ? nodes.indexOf(last) + 1 : 0, 0, node);
    last = node;
  }
  talk.nodes = nodes;
  talk.speaker = read.speaker;
  talk.start = read.start ?? idOf.get(read.nodes[0]);
  talk.starts = read.starts.map((s) => ({ ...s }));
  return read.nodes.map((n) => after.get(n).uid);
}
