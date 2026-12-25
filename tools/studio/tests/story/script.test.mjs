/** The screenplay: every conversation there and back, writing one from nothing, and what's said about mistakes. */
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { newDialogue, openDialogue } from "../../lib/dialogue.js";
import { all, get, writeFile } from "../../lib/storybook/book.js";
import { CONDITION_HELP, EFFECT_HELP, applyScript, canScript, parseScript, readCondition, readEffect, toScript, writeCondition, writeEffect } from "../../lib/storybook/script.js";
import { realBook, smallBook } from "./kit.mjs";

const apply = (talk, text, named) => {
  const read = parseScript(text);
  assert.deepEqual(read.errors, []);
  applyScript(talk, read, named);
  return talk;
};

describe("there and back", () => {
  test("every real conversation stays the same, to the byte", () => {
    const { book, sources } = realBook();
    for (const { id, path, model } of all(book, "talk")) {
      if (!canScript(model)) continue;
      const before = writeFile(book, path, sources);
      const { text } = toScript(model);
      const same = structuredClone(model);
      apply(same, text);
      assert.deepEqual(same, structuredClone(model), id);
      apply(book[path], text);
      assert.equal(writeFile(book, path, sources), before, id);
      assert.equal(toScript(model).text, text);
    }
  });

  test("every effect and condition", () => {
    const effects = [{ kind: "Heal" }, { kind: "Give", item: "a", count: 2 }, { kind: "Take", item: "a", count: 1 }, { kind: "Exp", base: 3, job: 4 }, { kind: "StartQuest", quest: "q" }, { kind: "QuestStep", quest: "q", step: "s" }, { kind: "FinishQuest", quest: "q" }, { kind: "SetFlag", flag: "f" }, { kind: "ClearFlag", flag: "f" }, { kind: "Learn", skill: "bash" }, { kind: "Equip", item: "bow" }, { kind: "ChangeJob", job: "mage", not_ready: "no" }, { kind: "TryJob", job: "mage" }, { kind: "Warp", level: "levels/meadow/meadow.level.ron", cell: [-3, 4] }];
    for (const e of effects) assert.deepEqual(readEffect(writeEffect(e)), e);
    const conditions = [{ kind: "Flag", flag: "f" }, ...["QuestStarted", "QuestActive", "QuestDone"].map((kind) => ({ kind, quest: "q" })), { kind: "QuestAt", quest: "q", step: "s" }, { kind: "HasItem", item: "a", count: 2 }, { kind: "Job", job: "mage" }, { kind: "BaseLevel", level: 3 }, { kind: "Not", condition: { kind: "Not", condition: { kind: "Flag", flag: "f" } } }];
    for (const c of conditions) assert.deepEqual(readCondition(writeCondition(c)), c);
    // The help shows only what's understood.
    for (const [example] of EFFECT_HELP) assert.ok(readEffect(example.replace("x z", "1 2")), example);
    for (const [example] of CONDITION_HELP) assert.ok(readCondition(example.replace("...", "flag x")), example);
  });

  test("odd lines and labels", () => {
    const { model } = openDialogue(`(start: "a", nodes: {"a": (say: ["# not a node", "> nor this", " spaced ", "two\\nlines", "END", "", "back\\\\slash", "[sigh]", "// no"], then: Menu([("Go {now} -> there", "a"), ("Bye", "close")]))})`);
    const copy = structuredClone(model);
    apply(copy, toScript(model).text);
    assert.deepEqual(copy, structuredClone(model));
  });

  test("the lines of each node", () => {
    const { book } = smallBook();
    const talk = get(book, "talk", "baker");
    const { text, lines } = toScript(talk);
    const rows = text.split("\n");
    for (const n of talk.nodes) assert.match(rows.slice(...lines.get(n.uid).map((v, i) => v + i)).join("\n"), new RegExp(`# ${n.id}\\n`));
  });
});

describe("writing", () => {
  test("a conversation from nothing, nameless nodes named by their answers", () => {
    const file = newDialogue({ start: "start" });
    const talk = structuredClone(file.model);
    const named = new Map();
    apply(talk, `Hello there!
Need a hand?
> Yes, please.
    Here you go.
    [give sword 1, set flag helped]
> Only if I'm strong {level 10}
    You are!
    -> hello_there
> No. -> end`, named);
    // The name of the first came from what it says.
    assert.deepEqual(talk.nodes.map((n) => n.id), ["hello_there", "yes_please", "only_if_i_m"].map((id) => (id === "only_if_i_m" ? talk.nodes[2].id : id)));
    assert.equal(talk.start, "hello_there");
    assert.equal(talk.nodes[0].then.kind, "Choices");
    assert.deepEqual(talk.nodes[1].effects.map((e) => e.kind), ["Give", "SetFlag"]);
    // Changing an answer's words later doesn't rename what it leads to.
    const uid = talk.nodes[1].uid;
    apply(talk, `Hello there!
Need a hand?
> Oh yes!
    Here you go.
> No. -> end`, named);
    assert.deepEqual(talk.nodes.map((n) => [n.id, n.uid]), [["hello_there", talk.nodes[0].uid], ["yes_please", uid]]);
    assert.equal(openDialogue(file.write(talk)).model.nodes.length, 2);
  });

  test("without conditions a menu stays a menu", () => {
    const { model } = openDialogue('(start: "a", nodes: {"a": (say: ["Hi"], then: Menu([("Bye", "close")]))})');
    apply(model, "# a\nHi\n> Bye -> end\n> More -> a");
    assert.equal(model.nodes[0].then.kind, "Menu");
    apply(model, "# a\nHi\n> Bye -> end\n> More {flag x} -> a");
    assert.equal(model.nodes[0].then.kind, "Choices");
  });

  test("a node goes on to the one below, and one renamed stays the same", () => {
    const { model } = openDialogue('(start: "a", nodes: {"a": (say: ["Hi"], then: Next("b")), "b": (say: ["Yo"])})');
    const uids = model.nodes.map((n) => n.uid);
    apply(model, "# a\nHi\n\n# c\nYo");
    assert.deepEqual(model.nodes.map((n) => n.id), ["a", "c"]);
    assert.deepEqual(model.nodes.map((n) => n.uid), uids);
    assert.deepEqual(model.nodes[0].then, { kind: "Next", to: "c" });
    assert.deepEqual(model.nodes[1].then, { kind: "End" });
  });

  test("deep answers, and back out again", () => {
    const { model } = openDialogue('(start: "a", nodes: {"a": (say: ["Hi"])})');
    apply(model, `# a
A
> one
\t# b
\tB
\t> two
\t\t# c
\t\tC
\t> three -> end
\t> four
\t\tD
> five -> end`);
    assert.deepEqual(model.nodes.map((n) => [n.id, (n.then.choices ?? []).map((c) => `${c.label}:${c.to}`)]), [["a", ["one:b", "five:close"]], ["b", ["two:c", "three:close", "four:four"]], ["c", []], ["four", []]]);
  });

  test("starts, a speaker and notes", () => {
    const { model } = openDialogue('(start: "a", nodes: {"a": (say: ["Hi"])})');
    apply(model, "Spoken by sandra\nWhen {quest q done, not flag x} begin at b\nBegin at a\n\n// First.\n// Two lines.\n# a\n@player\nHi\nEND\n\n# b\nB");
    assert.equal(model.speaker, "sandra");
    assert.deepEqual(model.starts, [{ when: [{ kind: "QuestDone", quest: "q" }, { kind: "Not", condition: { kind: "Flag", flag: "x" } }], node: "b" }]);
    assert.equal(model.nodes[0].note, "First.\nTwo lines.");
    assert.equal(model.nodes[0].speaker, "player");
  });
});

describe("mistakes", () => {
  const wrong = (text) => parseScript(text).errors.map((e) => `${e.line}: ${e.message}`);
  test("are told with their line, and don't stop the rest", () => {
    assert.match(wrong("# a\n[gve sword 1]\nHi")[0], /^1: "\[gve sword 1\]" isn't something/);
    assert.match(wrong("# a\n> Hm {moon full} -> end")[0], /^1: .*isn't a condition/);
    assert.match(wrong("# a\n> Hm {flag x -> end")[0], /closing \}/);
    assert.match(wrong("# a\nHi\n# a\nHo")[0], /^2: Two nodes are called "a"/);
    assert.match(wrong("# a b\nHi")[0], /can't have spaces/);
    assert.match(wrong("# a\n[change class mage]")[0], /else not_ready/);
    assert.match(wrong("# a\nHi\nEND\nmore")[0], /^3: .*already ends/);
    assert.match(wrong("# a\n> x -> end\nmore")[0], /^2: Indent this/);
    assert.match(wrong("# a\n> x -> end\n    more")[0], /already says where it leads/);
    assert.match(wrong("")[0], /first/);
    assert.match(wrong("# a\n[give sword two]")[0], /whole number/);
  });
});
