import assert from "node:assert/strict";
import { test } from "node:test";
import { GROUP_MS, History, ModelHistory } from "../web/shared/history.js";

/** A number that steps add to. */
function counter(options) {
  const history = new History(options);
  const state = { n: 0 };
  const add = (by, group) => history.do({ label: `add ${by}`, group, redo: () => (state.n += by), undo: () => (state.n -= by) });
  return { history, state, add };
}

test("undo and redo", () => {
  const { history, state, add } = counter();
  add(1), add(10);
  assert.equal(history.undoLabel, "add 10");
  assert.equal(history.undo(), true);
  assert.deepEqual([state.n, history.redoLabel, history.canRedo], [1, "add 10", true]);
  history.redo();
  assert.equal(state.n, 11);
  history.undo(), history.undo();
  assert.deepEqual([state.n, history.undo(), history.canUndo], [0, false, false]);
  history.redo();
  add(100);
  assert.deepEqual([state.n, history.canRedo], [101, false]);
});

test("changes of a group are one step, until a pause, another group or seal", () => {
  let time = 0;
  const { history, state, add } = counter({ now: () => time });
  add(1, "a"), add(1, "a");
  assert.equal(history.past.length, 1);
  time += GROUP_MS;
  add(1, "a");
  assert.equal(history.past.length, 2);
  add(1, "b"), add(1, "a"), history.seal(), add(1, "a");
  assert.equal(history.past.length, 5);
  while (history.undo());
  assert.equal(state.n, 0);
  while (history.redo());
  assert.equal(state.n, 6);
});

test("join makes one step, and undoes it all when something fails", () => {
  const { history, state, add } = counter();
  history.join("both", () => (add(1), add(2)));
  assert.deepEqual([history.past.length, history.undoLabel, state.n], [1, "both", 3]);
  assert.throws(() => history.join("bad", () => { add(5); throw new Error("x"); }), /x/);
  assert.deepEqual([history.past.length, state.n], [1, 3]);
  history.join("nothing", () => {});
  assert.equal(history.past.length, 1);
});

test("dirty follows what was saved", () => {
  const { history, add } = counter();
  assert.equal(history.dirty, false);
  add(1);
  assert.equal(history.dirty, true);
  history.undo();
  assert.equal(history.dirty, false);
  history.redo();
  history.markSaved();
  assert.equal(history.dirty, false);
  history.undo();
  assert.equal(history.dirty, true);
  add(5); // the saved state can't come back
  assert.equal(history.dirty, true);
  history.undo();
  assert.equal(history.dirty, true);
  history.markSaved();
  assert.equal(history.dirty, false);
  add(1, "g"), history.markSaved(), add(1, "g");
  assert.equal(history.dirty, true);
});

test("changes made while a save is under way stay unsaved", () => {
  const { history, add } = counter();
  add(1, "g");
  const mark = history.mark();
  add(1, "g");
  history.markSaved(mark);
  assert.equal(history.dirty, true);
  history.undo();
  assert.equal(history.dirty, false);
});

test("old steps fall off the end", () => {
  const { history, state, add } = counter({ limit: 3 });
  for (let i = 0; i < 5; i++) add(1);
  while (history.undo());
  assert.equal(state.n, 2);
  assert.equal(history.dirty, true); // the opened state is out of reach
  history.clear();
  add(1), history.markSaved(), add(1), add(1);
  add(1); // the saved step falls off, but undoing to the start still gives it
  while (history.undo());
  assert.equal(history.dirty, false);
});

test("a model: edits, grouping, no step without a change", () => {
  const doc = new ModelHistory({ name: "a", list: [{ uid: 1, x: 0 }], big: { deep: [1, 2] } });
  const { model } = doc;
  let calls = 0;
  doc.onchange(() => calls++);
  const { big } = model;
  assert.equal(doc.edit("move", (m) => (m.list[0].x = 5)), 5);
  doc.edit("nothing", (m) => (m.name = "a"));
  assert.deepEqual([doc.past.length, calls], [1, 1]);
  doc.edit("add", (m) => (m.extra = [1]));
  doc.edit("type", (m) => (m.name = "ab"), { group: "name" });
  doc.edit("type", (m) => (m.name = "abc"), { group: "name" });
  assert.equal(doc.past.length, 3);
  doc.undo();
  assert.equal(model.name, "a");
  doc.undo();
  assert.ok(!("extra" in model));
  doc.undo();
  assert.equal(model.list[0].x, 0);
  assert.equal(doc.model, model);
  assert.equal(model.big, big); // untouched parts aren't replaced
  while (doc.redo());
  assert.deepEqual(model, { name: "abc", list: [{ uid: 1, x: 5 }], big: { deep: [1, 2] }, extra: [1] });
});

test("a model: a change that fails is taken back, and past states can't be changed", () => {
  const doc = new ModelHistory({ list: [1] });
  assert.throws(() => doc.edit("bad", (m) => { m.list.push(2); throw new Error("x"); }));
  assert.deepEqual(doc.model.list, [1]);
  doc.edit("push", (m) => m.list.push(2));
  doc.undo(), doc.redo();
  doc.edit("push", (m) => m.list.push(3));
  doc.undo();
  assert.deepEqual(doc.model.list, [1, 2]);
  doc.undo();
  assert.deepEqual(doc.model.list, [1]);
  doc.reset({ list: [] });
  assert.deepEqual([doc.canUndo, doc.canRedo, doc.dirty], [false, false, false]);
});

test("a bound value: typing is one step, and it's found anew after undo", () => {
  const doc = new ModelHistory({ npcs: [{ uid: "a", name: "x" }] });
  const bound = doc.bind("rename", (m) => m.npcs.find((n) => n.uid === "a"), "name", { read: (v) => v.toUpperCase(), write: (v) => v.toLowerCase() });
  assert.equal(bound.get(), "X");
  bound.set("XY", true), bound.set("XYZ", true), bound.set("XYZ", false);
  assert.deepEqual([doc.model.npcs[0].name, doc.past.length], ["xyz", 1]);
  bound.set("Q", false);
  assert.equal(doc.past.length, 2);
  doc.undo(), doc.undo();
  assert.equal(bound.get(), "X");
  doc.edit("delete", (m) => (m.npcs = []));
  assert.equal(bound.get(), undefined);
  bound.set("no", false);
  assert.equal(doc.past.length, 1);
});

test("a model of several files: one that changed on the disk takes its new content in every step", () => {
  const doc = new ModelHistory({ a: { n: 1 }, b: { n: 1 } });
  doc.edit("b to 2", (m) => (m.b.n = 2), { only: ["b"] });
  doc.markSaved();
  doc.edit("a to 2", (m) => (m.a.n = 2), { only: ["a"] });
  doc.absorb("b", { n: 9 });
  assert.deepEqual(doc.model, { a: { n: 2 }, b: { n: 9 } });
  assert.equal(doc.dirty, true);
  doc.undo();
  assert.equal(doc.dirty, false);
  doc.undo();
  assert.deepEqual(doc.model, { a: { n: 1 }, b: { n: 9 } });
  doc.redo(), doc.redo();
  assert.deepEqual(doc.model, { a: { n: 2 }, b: { n: 9 } });
  doc.absorb("b", undefined);
  doc.undo();
  assert.deepEqual(doc.model, { a: { n: 1 } });
});

test("a model: `only` leaves the other parts unlooked at", () => {
  const doc = new ModelHistory({ a: 1, b: 1 });
  doc.edit("both", (m) => ((m.a = 2), (m.b = 2)), { only: ["a"] });
  doc.undo();
  assert.equal(doc.model.a, 1);
  doc.edit("a new one", (m) => (m.c = 3), { only: ["c"] });
  assert.equal(doc.model.c, 3);
  doc.undo();
  assert.equal("c" in doc.model, false);
});
