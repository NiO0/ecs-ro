/**
 * What the graph and the inspector do to a conversation, on its model.
 *
 * A **way** is one thing that leads on from somewhere: `{kind, index, to}`, where `kind` is `"next"`, `"choice"` (the `index`-th),
 * `"effect"` (the `index`-th effect, a class change that isn't possible), and on the card where the talk opens `"start"` (the
 * `index`-th of `starts`) or `"default"`.
 */

import { CLOSE, newNode } from "../dialogue.js";
import { freeNodeId, node as nodeOf, nodeById } from "./book.js";
import { START_CARD } from "./notes.js";

/** Everything that leads on from a node, from top to bottom. */
export function waysOf(node) {
  const ways = node.effects.flatMap((e, index) => (e.kind === "ChangeJob" ? [{ kind: "effect", index, to: e.not_ready }] : []));
  if (node.then.kind === "Next") ways.push({ kind: "next", index: 0, to: node.then.to });
  (node.then.choices ?? []).forEach((c, index) => ways.push({ kind: "choice", index, to: c.to }));
  return ways;
}
/** Where the talk can open: each of `starts`, then the usual one. */
export const startWays = (talk) => [...talk.starts.map((s, index) => ({ kind: "start", index, to: s.node })), { kind: "default", index: 0, to: talk.start }];
/** The ways of a card, which is a node or the start card. */
export const waysFrom = (talk, uid) => (uid === START_CARD ? startWays(talk) : waysOf(nodeOf(talk, uid)));

/** The nodes that lead to a node, and whether the talk can open there: `[{node, way}]`, `node` null for the start card. */
export function waysTo(talk, id) {
  return [...startWays(talk).map((way) => ({ node: null, way })), ...talk.nodes.flatMap((node) => waysOf(node).map((way) => ({ node, way })))].filter(({ way }) => way.to === id);
}

/** Lets a way lead somewhere else. */
export function pointTo(talk, uid, { kind, index }, to) {
  if (kind === "start") talk.starts[index].node = to;
  else if (kind === "default") talk.start = to;
  else {
    const node = nodeOf(talk, uid);
    if (kind === "effect") node.effects[index].not_ready = to;
    else if (kind === "choice") node.then.choices[index].to = to;
    else node.then = { kind: "Next", to };
  }
}

/** Puts a new node into a conversation, after another in the file. @returns {object} the node */
export function addNode(talk, fields = {}, after = null) {
  const node = newNode({ ...fields });
  node.id = freeNodeId(talk, fields.id ?? "node");
  const at = after ? talk.nodes.findIndex((n) => n.uid === after) + 1 : talk.nodes.length;
  talk.nodes.splice(at || talk.nodes.length, 0, node);
  return node;
}

/** A new node at the end of a way, named after the choice that leads to it. @returns {object} the node */
export function addAfter(talk, uid, way) {
  const from = uid === START_CARD ? null : nodeOf(talk, uid);
  const label = way.kind === "choice" ? from.then.choices[way.index].label : way.kind === "next" ? `${from.id}_2` : way.kind === "effect" ? "not_ready" : "start";
  const id = freeNodeId(talk, label, { fallback: "answer" });
  const node = addNode(talk, { id }, from?.uid);
  pointTo(talk, uid, way, node.id);
  return node;
}

/** A new node in the middle of a way: it leads on to where the way led. */
export function insertBetween(talk, uid, way) {
  const { to } = waysFrom(talk, uid).find((w) => w.kind === way.kind && w.index === way.index);
  const node = addAfter(talk, uid, way);
  node.then = nodeById(talk, to) ? { kind: "Next", to } : { kind: "End" };
  return node;
}

/** Whether a node's choices need conditions, and so the longer way to write them. */
export const choicesThen = (choices, before) =>
  before?.kind === "Choices" || choices.some((c) => c.when?.length)
    ? { kind: "Choices", choices: choices.map((c) => ({ label: c.label, to: c.to, when: c.when ?? [] })) }
    : { kind: "Menu", choices: choices.map(({ label, to }) => ({ label, to })) };

/** Changes what follows a node: "Next", "choices" or "End", keeping what fits. */
export function setThen(talk, node, kind) {
  const first = waysOf(node).find((w) => w.kind !== "effect")?.to;
  if (kind === "End") node.then = { kind: "End" };
  else if (kind === "Next") node.then = { kind: "Next", to: first && nodeById(talk, first) ? first : "" };
  else node.then = choicesThen([{ label: node.then.kind === "Next" ? "Go on" : "Goodbye.", to: first ?? CLOSE }]);
}

/** Takes nodes out. What led to them ends the talk instead; the talk opens at the first node left if it opened there. */
export function removeNodes(talk, uids) {
  const gone = new Set(talk.nodes.filter((n) => uids.includes(n.uid)).map((n) => n.id));
  if (gone.size >= talk.nodes.length) throw new Error("A conversation needs at least one node.");
  talk.nodes = talk.nodes.filter((n) => !gone.has(n.id));
  for (const n of talk.nodes) {
    if (n.then.kind === "Next" && gone.has(n.then.to)) n.then = { kind: "End" };
    for (const c of n.then.choices ?? []) if (gone.has(c.to)) c.to = CLOSE;
    for (const e of n.effects) if (gone.has(e.not_ready)) e.not_ready = "";
  }
  talk.starts = talk.starts.filter((s) => !gone.has(s.node));
  if (gone.has(talk.start)) talk.start = talk.nodes[0].id;
}

/** Nodes as they go to the clipboard. */
export const copyNodes = (talk, uids) => structuredClone(talk.nodes.filter((n) => uids.includes(n.uid)));

/**
 * Puts copied nodes in, also from another conversation: with names of their own, links among them kept, and links to what isn't here
 * ending the talk. @returns {{uid: string, from: string}[]} the new ones, and which each was made from
 */
export function pasteNodes(talk, copied) {
  const names = new Map();
  const made = [];
  for (const old of copied) {
    const node = addNode(talk, { ...structuredClone(old), uid: newNode().uid, id: old.id });
    names.set(old.id, node.id);
    made.push({ uid: node.uid, from: old.uid });
  }
  for (const { uid } of made) {
    const n = nodeOf(talk, uid);
    const to = (id) => names.get(id) ?? (nodeById(talk, id) ? id : null);
    if (n.then.kind === "Next") n.then = to(n.then.to) ? { kind: "Next", to: to(n.then.to) } : { kind: "End" };
    for (const c of n.then.choices ?? []) c.to = to(c.to) ?? CLOSE;
    for (const e of n.effects) if (e.kind === "ChangeJob") e.not_ready = to(e.not_ready) ?? "";
  }
  return made;
}

/**
 * Adds what a quest needs to a conversation: a node that offers it, one that hands it in, and what's said in between.
 * @param {object} talk @param {{id: string, model: object}} quest
 * @param {{offer?: boolean, handIn?: boolean}} [parts]
 * @returns {string[]} the uids of the new nodes
 */
export function addQuestTalk(talk, { id, model }, { offer = true, handIn = true } = {}) {
  const made = [];
  const add = (fields) => {
    const node = addNode(talk, fields);
    made.push(node.uid);
    return node;
  };
  const back = nodeById(talk, talk.start);
  const last = model.steps.at(-1);
  const starts = [];
  if (handIn) {
    const thanks = add({ id: "thanks", say: ["Thank you! That was well done."], effects: [{ kind: "FinishQuest", quest: id }] });
    // Whoever has done everything else and only has to talk hands it in; otherwise the last step finishes by itself.
    const wants = last?.goal.kind === "Collect" ? [{ kind: "HasItem", item: last.goal.item, count: last.goal.count }] : [];
    if (last?.goal.kind === "Collect") thanks.effects.unshift({ kind: "Take", item: last.goal.item, count: last.goal.count });
    const hand = add({ id: "hand_in", say: ["You're back! Is it done?"], then: { kind: "Choices", choices: [{ label: "It's done.", to: thanks.id, when: wants }, { label: "Not yet.", to: CLOSE, when: [] }] } });
    starts.push({ when: [{ kind: "QuestDone", quest: id }], node: add({ id: "afterwards", say: ["I haven't forgotten what you did for me."], then: { kind: "Next", to: back.id } }).id });
    if (last) starts.push({ when: [{ kind: "QuestAt", quest: id, step: last.id }], node: hand.id });
  }
  if (offer) {
    const accept = add({ id: "accept", say: ["I knew I could count on you."], effects: [{ kind: "StartQuest", quest: id }] });
    const ask = add({ id: "offer", say: [model.summary || "I could use some help."], then: { kind: "Menu", choices: [{ label: "I'll do it.", to: accept.id }, { label: "Maybe later.", to: CLOSE }] } });
    const waiting = model.steps.length > 1 || last?.goal.kind !== "Talk" ? add({ id: "waiting", say: ["How is it going?"], then: { kind: "Next", to: back.id } }) : null;
    if (waiting) starts.push({ when: [{ kind: "QuestActive", quest: id }], node: waiting.id });
    // Offered among the first choices, until it's started.
    const choice = { label: "Do you need help?", to: ask.id, when: [{ kind: "Not", condition: { kind: "QuestStarted", quest: id } }] };
    if (back.then.choices) {
      const { choices } = back.then;
      const at = choices.at(-1)?.to === CLOSE ? choices.length - 1 : choices.length;
      back.then = choicesThen(choices.toSpliced(at, 0, choice), back.then);
    } else back.then = choicesThen([choice, back.then.kind === "Next" ? { label: "Go on.", to: back.then.to, when: [] } : { label: "Goodbye.", to: CLOSE, when: [] }]);
  }
  talk.starts.unshift(...starts);
  // In the file they stand as they're met: they were made the other way round, so that each could name the next.
  const order = ["offer", "accept", "waiting", "hand_in", "thanks", "afterwards"];
  const rank = (node) => order.indexOf(node.id.replace(/_\d+$/, ""));
  const added = talk.nodes.filter((n) => made.includes(n.uid)).sort((a, b) => rank(a) - rank(b));
  talk.nodes = [...talk.nodes.filter((n) => !made.includes(n.uid)), ...added];
  return added.map((n) => n.uid);
}

/**
 * Adds a node in which a talk step of a quest is done, and what opens it: the quest goes on to the next step.
 * @param {object} talk @param {{id: string, model: object}} quest @param {number} index the step
 * @returns {string[]} the uids of the new nodes
 */
export function addStepTalk(talk, { id, model }, index) {
  const [step, next] = [model.steps[index], model.steps[index + 1]];
  const back = nodeById(talk, talk.start);
  const node = addNode(talk, {
    id: step.id,
    say: ["There you are. I was told you would come."],
    effects: [next ? { kind: "QuestStep", quest: id, step: next.id } : { kind: "FinishQuest", quest: id }],
    then: { kind: "Next", to: back.id },
  });
  talk.starts.unshift({ when: [{ kind: "QuestAt", quest: id, step: step.id }], node: node.id });
  return [node.uid];
}
