/** What the graph does to a conversation. */
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { check, openDialogue } from "../../lib/dialogue.js";
import { openQuest } from "../../lib/story.js";
import { addAfter, addQuestTalk, addStepTalk, choicesThen, copyNodes, insertBetween, pasteNodes, pointTo, removeNodes, setThen, waysFrom, waysOf, waysTo } from "../../lib/storybook/edits.js";
import { Play, newPlayer } from "../../lib/storybook/play.js";
import { changedLines } from "../helpers.mjs";

const TEXT = `(
    start: "a",
    starts: [
        (when: [Flag("x")], node: "b"),
    ],
    nodes: {
        "a": (say: ["A"], then: Menu([("To b", "b"), ("To c", "c"), ("Bye", "close")])),
        "b": (say: ["B"], then: Next("c")),
        "c": (say: ["C"], effects: [ChangeJob("mage", "b")], then: End),
    },
)
`;
const open = () => openDialogue(TEXT);
const ids = (talk) => talk.nodes.map((n) => n.id);

describe("ways", () => {
  test("from and to", () => {
    const { model: talk } = open();
    const [a, b, c] = talk.nodes;
    assert.deepEqual(waysOf(a).map((w) => [w.kind, w.index, w.to]), [["choice", 0, "b"], ["choice", 1, "c"], ["choice", 2, "close"]]);
    assert.deepEqual(waysOf(c), [{ kind: "effect", index: 0, to: "b" }]);
    assert.deepEqual(waysFrom(talk, "#start").map((w) => [w.kind, w.to]), [["start", "b"], ["default", "a"]]);
    assert.deepEqual(waysTo(talk, "b").map(({ node, way }) => [node?.id ?? null, way.kind]), [[null, "start"], ["a", "choice"], ["c", "effect"]]);
    pointTo(talk, a.uid, { kind: "choice", index: 2 }, "a");
    pointTo(talk, b.uid, { kind: "next" }, "a");
    pointTo(talk, c.uid, { kind: "effect", index: 0 }, "a");
    pointTo(talk, "#start", { kind: "default" }, "c");
    assert.deepEqual(waysTo(talk, "a").length, 3);
    assert.equal(talk.start, "c");
  });

  test("a new node after a choice, and one in between", () => {
    const file = open();
    const talk = structuredClone(file.model);
    const [a, b] = talk.nodes;
    const node = addAfter(talk, a.uid, { kind: "choice", index: 2 });
    assert.equal(node.id, "bye");
    assert.deepEqual(ids(talk), ["a", "bye", "b", "c"]);
    const mid = insertBetween(talk, b.uid, { kind: "next", index: 0 });
    assert.deepEqual([b.then.to, mid.then], [mid.id, { kind: "Next", to: "c" }]);
    const last = insertBetween(talk, a.uid, { kind: "choice", index: 2 });
    assert.deepEqual([a.then.choices[2].to, last.then.to], ["bye_2", "bye"]);
    assert.equal(openDialogue(file.write(talk)).model.nodes.length, 6);
  });

  test("what follows, and Menu until a condition comes", () => {
    const { model: talk } = open();
    const [a, b] = talk.nodes;
    setThen(talk, b, "choices");
    assert.deepEqual(b.then, { kind: "Menu", choices: [{ label: "Go on", to: "c" }] });
    setThen(talk, b, "Next");
    assert.deepEqual(b.then, { kind: "Next", to: "c" });
    setThen(talk, b, "End");
    assert.deepEqual(b.then, { kind: "End" });
    a.then = choicesThen(a.then.choices.map((c) => ({ ...c, when: [] })), a.then);
    assert.equal(a.then.kind, "Menu");
    a.then = choicesThen(a.then.choices.map((c, i) => ({ ...c, when: i ? [] : [{ kind: "Flag", flag: "x" }] })), a.then);
    assert.equal(a.then.kind, "Choices");
    a.then = choicesThen(a.then.choices.map((c) => ({ ...c, when: [] })), a.then);
    assert.equal(a.then.kind, "Choices");
  });

  test("deleting nodes mends what led to them", () => {
    const { model: talk } = open();
    removeNodes(talk, [talk.nodes[1].uid]);
    assert.deepEqual(talk.starts, []);
    assert.deepEqual(talk.nodes[0].then.choices.map((c) => c.to), ["close", "c", "close"]);
    removeNodes(talk, [talk.nodes[0].uid]);
    assert.equal(talk.start, "c");
    assert.throws(() => removeNodes(talk, [talk.nodes[0].uid]), /at least one/);
  });

  test("copies keep the links among them", () => {
    const { model: talk } = open();
    const made = pasteNodes(talk, copyNodes(talk, talk.nodes.slice(0, 2).map((n) => n.uid)));
    const [a2, b2] = made.map(({ uid }) => talk.nodes.find((n) => n.uid === uid));
    assert.deepEqual([a2.id, b2.id], ["a_2", "b_2"]);
    assert.deepEqual(a2.then.choices.map((c) => c.to), ["b_2", "c", "close"]);
    assert.equal(b2.then.to, "c");
    const { model: other } = openDialogue('(start: "a", nodes: {"a": (say: ["Hi"], then: End)})');
    pasteNodes(other, copyNodes(talk, [talk.nodes[0].uid, talk.nodes[1].uid]));
    assert.deepEqual(other.nodes[1].then.choices.map((c) => c.to), ["b", "close", "close"]);
    assert.deepEqual(other.nodes[2].then, { kind: "End" });
  });
});

describe("a quest's part of a conversation", () => {
  const quest = (steps) => ({ id: "bread", model: openQuest(`(name: "Bread", summary: "I need flour.", steps: [${steps}], rewards: [Exp(1, 1)])`).model });
  const catalog = { quests: [{ id: "bread", steps: [{ id: "find" }, { id: "bring" }] }], jobs: [{ id: "mage" }] };

  test("can be played from the offer to the end, without touching the rest", () => {
    const file = open();
    const talk = structuredClone(file.model);
    const q = quest('(id: "find", text: "Find", goal: Reach("levels/a/a.level.ron", (3, 3), 2)), (id: "bring", text: "Bring", goal: Talk)');
    const made = addQuestTalk(talk, q);
    assert.deepEqual(made.map((uid) => talk.nodes.find((n) => n.uid === uid).id), ["offer", "accept", "waiting", "hand_in", "thanks", "afterwards"]);
    assert.deepEqual(check(talk, catalog).filter((p) => p.severity === "error"), []);
    const world = { quests: new Map([["bread", q.model]]), items: new Map(), jobs: new Map(), skills: new Map(), levels: new Map() };
    const play = new Play({ talk: () => talk, world: () => world });
    play.begin(newPlayer());
    const pick = (label) => play.choose(play.now.answers.findIndex((a) => a.label === label));
    pick("Do you need help?");
    pick("I'll do it.");
    assert.equal(play.now.player.quests.bread.step, "find");
    play.begin(play.now.player);
    assert.equal(play.now.node, "waiting");
    play.change((p) => (p.place = { level: "levels/a/a.level.ron", cell: [3, 3] }));
    play.begin(play.now.player);
    assert.equal(play.now.node, "hand_in");
    pick("It's done.");
    assert.ok(play.now.player.quests.bread.done);
    play.begin(play.now.player);
    assert.equal(play.now.node, "afterwards");
    // Only lines about the quest were added, and the menu became choices.
    const lines = changedLines(TEXT, file.write(talk)).filter((l) => l.startsWith("-"));
    assert.ok(lines.length <= 1, lines.join("\n"));
  });

  test("a talk step in the middle gets a node that moves the quest on", () => {
    const talk = open().model;
    const q = quest('(id: "ask", text: "Ask her", goal: Talk), (id: "find", text: "Find", goal: Collect("jellopy", 2))');
    addStepTalk(talk, q, 0);
    const node = talk.nodes.find((n) => n.id === "ask");
    assert.deepEqual(node.effects, [{ kind: "QuestStep", quest: "bread", step: "find" }]);
    assert.deepEqual(talk.starts[0], { when: [{ kind: "QuestAt", quest: "bread", step: "ask" }], node: "ask" });
  });

  test("a quest that ends with collecting takes the things", () => {
    const talk = open().model;
    addQuestTalk(talk, quest('(id: "find", text: "Find", goal: Collect("jellopy", 2))'), { offer: false });
    const done = talk.nodes.find((n) => n.id === "thanks");
    assert.deepEqual(done.effects.map((e) => e.kind), ["Take", "FinishQuest"]);
  });
});
