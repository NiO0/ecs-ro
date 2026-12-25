/** The automatic layout: nothing on top of anything, the talk goes to the right, and it's quick. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { backLinks, freeSpot, layout } from "../../lib/storybook/layout.js";
import { all } from "../../lib/storybook/book.js";
import { BOX, columns, measure, plainMarks, plainText, unknownLetters, wrap } from "../../lib/storybook/fit.js";
import { realBook } from "./kit.mjs";

const cardsOf = (talk) => [
  { id: "#start", w: 200, h: 60 + 24 * talk.starts.length, links: [...talk.starts.map((s, i) => ({ to: s.node, y: 40 + 24 * i })), { to: talk.start, y: 50 + 24 * talk.starts.length }] },
  ...talk.nodes.map((n) => {
    const outs = n.then.kind === "Next" ? [n.then.to] : (n.then.choices ?? []).map((c) => c.to);
    return { id: n.id, w: 260, h: 60 + 30 * n.say.length + 26 * outs.length, links: outs.map((to, i) => ({ to, y: 50 + 30 * n.say.length + 26 * i })) };
  }),
];
function overlaps(cards, places) {
  const found = [];
  for (const [i, a] of cards.entries()) for (const b of cards.slice(i + 1)) {
    const [ax, ay] = places.get(a.id);
    const [bx, by] = places.get(b.id);
    if (ax < bx + b.w && bx < ax + a.w && ay < by + b.h && by < ay + a.h) found.push(`${a.id} ${b.id}`);
  }
  return found;
}

describe("layout", () => {
  test("the real conversations: no overlaps, and every way that isn't one back goes right", () => {
    for (const { id, model } of all(realBook().book, "talk")) {
      const cards = cardsOf(model);
      const { places, back } = layout(cards);
      assert.equal(places.size, cards.length, id);
      assert.deepEqual(overlaps(cards, places), [], id);
      for (const c of cards) c.links.forEach((l, i) => places.has(l.to) && !back.has(`${c.id}:${i}`) && assert.ok(places.get(l.to)[0] >= places.get(c.id)[0] + c.w, `${id}: ${c.id} → ${l.to}`));
      assert.deepEqual([...places.values()].flat().filter((v) => !Number.isInteger(v) || v < 0), [], id);
    }
  });

  test("answers stand under each other in their order", () => {
    const cards = [{ id: "a", w: 200, h: 200, links: ["b", "c", "d"].map((to, i) => ({ to, y: 100 + 26 * i })) }, ...["d", "b", "c"].map((id) => ({ id, w: 200, h: 100, links: [] }))];
    const { places } = layout(cards);
    assert.ok(places.get("b")[1] < places.get("c")[1] && places.get("c")[1] < places.get("d")[1]);
  });

  test("a long list of answers uses the width, and branches stay together", () => {
    const { places } = layout(cardsOf(all(realBook().book, "talk").find((t) => t.id === "job_master").model));
    const at = [...places.values()];
    const [wide, high] = [0, 1].map((i) => Math.max(...at.map((p) => p[i])) + 150);
    assert.ok(high < wide * 1.4, `${wide} × ${high}`);

    // One question, two of its answers with six each: the first's stand above the second's, and in each column in their order.
    const fan = (id) => Array.from({ length: 6 }, (_, i) => `${id}${i}`);
    const cards = [
      { id: "ask", h: 200, links: ["a", "b"].map((to, i) => ({ to, y: 60 + 26 * i })) },
      ...["a", "b"].map((id) => ({ id, h: 260, links: fan(id).map((to, i) => ({ to, y: 60 + 26 * i })) })),
      ...["a", "b"].flatMap(fan).map((id) => ({ id, h: 220, links: [] })),
    ].map((c) => ({ w: 230, ...c }));
    const { places: put } = layout(cards);
    assert.deepEqual(overlaps(cards, put), []);
    assert.ok(new Set(fan("a").map((id) => put.get(id)[0])).size > 1, "they take turns over columns");
    for (const x of new Set([...put.values()].map((p) => p[0]))) {
      const column = [...put].filter(([id, p]) => p[0] === x && id.length === 2).sort((a, b) => a[1][1] - b[1][1]).map(([id]) => id);
      assert.deepEqual(column, [...column].sort());
    }
    // A few answers still stand in one column.
    const few = [{ id: "a", w: 230, h: 200, links: ["b", "c", "d"].map((to, i) => ({ to, y: 60 + 26 * i })) }, ...["b", "c", "d"].map((id) => ({ id, w: 230, h: 120, links: [] }))];
    assert.equal(new Set([...layout(few).places.values()].map((p) => p[0])).size, 2);
  });

  test("a circle and something apart", () => {
    const cards = [{ id: "a", links: [{ to: "b", y: 0 }] }, { id: "b", links: [{ to: "a", y: 0 }, { to: "gone", y: 0 }] }, { id: "x", links: [{ to: "a", y: 0 }] }, { id: "p", links: [{ to: "q", y: 0 }] }, { id: "q", links: [{ to: "p", y: 0 }] }].map((c) => ({ w: 100, h: 50, ...c }));
    const { back, parts } = backLinks(cards);
    assert.deepEqual([...back].sort(), ["b:0", "q:0", "x:0"]);
    assert.deepEqual(parts, [["a", "b"], ["x"], ["p", "q"]]);
    assert.deepEqual(overlaps(cards, layout(cards).places), []);
    assert.equal(layout([]).places.size, 0);
  });

  test("three hundred nodes are quick", () => {
    let seed = 1;
    const random = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    const cards = Array.from({ length: 300 }, (_, i) => ({ id: `n${i}`, w: 260, h: 80 + Math.round(random() * 100), links: Array.from({ length: Math.floor(random() * 4) }, (_, k) => ({ to: `n${Math.min(299, i + 1 + Math.floor(random() * 12))}`, y: 60 + 26 * k })) }));
    const began = performance.now();
    const { places } = layout(cards);
    assert.ok(performance.now() - began < 1500, `${performance.now() - began} ms`);
    assert.deepEqual(overlaps(cards, places), []);
  });

  test("a free spot near a wished one", () => {
    const taken = [{ x: 0, y: 0, w: 100, h: 100 }];
    assert.deepEqual(freeSpot([], { x: 5, y: 6, w: 10, h: 10 }), [5, 6]);
    const [x, y] = freeSpot(taken, { x: 0, y: 60, w: 100, h: 50 });
    assert.equal(x, 0);
    assert.ok(y >= 100 || y <= -50);
  });
});

describe("the game's box", () => {
  test("letters in a row", () => {
    assert.deepEqual(columns(false), { text: 56, answer: 57 });
    assert.deepEqual(columns(true), { text: 42, answer: 42 });
  });
  test("breaks lines as the game does", () => {
    const line = "Daggers are quick, but weak against big monsters. Swords hit medium-sized ones hardest.";
    assert.deepEqual(wrap(line, 56).rows, ["Daggers are quick, but weak against big monsters. Swords", "hit medium-sized ones hardest."]);
    assert.deepEqual(wrap("well-known", 6).rows, ["well-", "known"]);
    assert.deepEqual(wrap("a\nb", 6).rows, ["a", "b"]);
    assert.deepEqual(wrap("", 6).rows, [""]);
    assert.equal(wrap("x".repeat(60), 56).tooLong, "x".repeat(60));
    for (const { model } of all(realBook().book, "talk")) for (const n of model.nodes) for (const l of n.say) assert.equal(wrap(l, 42).rows.join(" ").replace(/\s|-/g, ""), l.replace(/\s|-/g, ""));
  });
  test("measures a node", () => {
    const node = { say: ["Hello there"], then: { kind: "End" } };
    assert.equal(measure(node).height, 135.2);
    assert.ok(measure(node, { portrait: true }).height >= BOX.portrait);
    assert.ok(measure(node).fits);
    assert.ok(!measure({ say: Array(40).fill("x"), then: { kind: "End" } }).fits);
    assert.equal(measure({ say: ["x"], then: { kind: "Menu", choices: [{ label: "A", to: "" }, { label: "B", to: "" }] } }).answers.length, 2);
  });
  test("the letters are those of the font file", () => {
    const font = readFileSync(new URL("../../web/story/fonts/FiraMono-subset.ttf", import.meta.url));
    const tables = Array.from({ length: font.readUInt16BE(4) }, (_, i) => 12 + 16 * i);
    const cmap = font.readUInt32BE(tables.find((at) => font.toString("latin1", at, at + 4) === "cmap") + 8);
    const has = new Set();
    for (let i = 0; i < font.readUInt16BE(cmap + 2); i++) {
      const at = cmap + font.readUInt32BE(cmap + 8 + 8 * i);
      if (font.readUInt16BE(at) !== 4) continue;
      const parts = font.readUInt16BE(at + 6) / 2;
      for (let p = 0; p < parts; p++) for (let c = font.readUInt16BE(at + 16 + 2 * (parts + p)); c <= font.readUInt16BE(at + 14 + 2 * p) && c < 0xffff; c++) has.add(c);
    }
    assert.ok(has.size > 90);
    for (let c = 0x20; c < 0x3000; c++) if (c !== 0x7f) assert.equal(unknownLetters(String.fromCodePoint(c)).length === 0, has.has(c), `U+${c.toString(16)}`);
  });
  test("only letters the game's font has", () => {
    assert.deepEqual(unknownLetters("Plain - text! ~"), []);
    assert.deepEqual(unknownLetters("“Café” … é"), ["“", "é", "”", "…"]);
    assert.equal(plainText("“Café” … don’t—wait"), '"Cafe" ... don\'t - wait');
    assert.equal(plainMarks("Café…"), "Café...");
  });
});
