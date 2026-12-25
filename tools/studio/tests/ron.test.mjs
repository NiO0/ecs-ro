import assert from "node:assert/strict";
import { test, describe } from "node:test";
import {
  parse, stringify, read, format, formatNumber, formatFloat, formatString, toJS, fromJS, RonError, align,
  float, tuple, some, variant, map, list, struct, raw, char,
} from "../lib/ron.js";
import { changedLines, fixture, projectFiles, readText } from "./helpers.mjs";

const files = projectFiles("assets", ".ron");
const level = () => fixture("meadow.level.ron");

describe("round trip", () => {
  test("there are files to test with", () => assert.ok(files.length >= 57, `${files.length} files`));
  for (const file of files) {
    test(file, () => {
      const text = readText(file);
      const lf = text.replaceAll("\r\n", "\n");
      for (const version of [text, lf, lf.replaceAll("\n", "\r\n"), `\ufeff${lf}`, lf.trimEnd()]) {
        const doc = parse(version);
        assert.equal(stringify(doc), version);
      }
      // Its plain values, written new, read the same.
      const js = read(lf);
      assert.deepEqual(plain(read(format(js))), plain(js));
    });
  }

  test("mixed line breaks", () => {
    for (const text of ["(\r\n    a: 1,\n    b: 2,\r\n)\n", "(a: 1)\r", "(\n\r\n a: [1,\r\n2],\n)"]) {
      assert.equal(parse(text).toString(), text);
    }
  });

  test("unusual but valid RON", () => {
    const text = `#![enable(implicit_some, unwrap_newtypes,)]
#![enable(unwrap_variant_newtypes)] /* a /* nested */ comment */
// top
Scene ( // head
    r#type: "x\\n\\"y\\" \\u{e9} \\x41 \\xc3\\xa9", /* after */
    raw: r##"C:\\dir "quoted"# "##,
    ch: 'a', quote: '\\'', nl: '\\n',
    num: [0xFF, 0b1010, 0o17, 1_000_000, -5, +3, 1.5e3, .5, 2., -0.0, 1u8, 2.5f32, 7f64, inf, -inf, NaN, b'a',],
    unit: (), named_unit: Foo(), ident: Bar,
    bytes: b"\\x00ab", rawbytes: br#"hi"#,
    big: 18446744073709551615,
    map: { "a": 1, 'b': 2, 3: "c", (1, 2): [], Key: None, },
    nested: Some(Some((x: 1))), empty: [ ], tup: ( 1 , 2 , ) // last
    // tail
) // end
// bye`;
    const doc = parse(text);
    assert.equal(doc.toString(), text);
    const v = doc.toJS().fields;
    assert.equal(doc.toJS().variant, "Scene");
    assert.equal(v.type, 'x\n"y" é A é');
    assert.equal(v.raw, 'C:\\dir "quoted"# ');
    assert.deepEqual([v.ch, v.quote, v.nl], ["a", "'", "\n"]);
    assert.deepEqual(v.num, [255, 10, 15, 1000000, -5, 3, 1500, 0.5, 2, -0, 1, 2.5, 7, Infinity, -Infinity, NaN, 97]);
    assert.equal(v.big, 18446744073709551615n);
    assert.deepEqual(v.ident, { variant: "Bar" });
    assert.deepEqual(v.nested, { x: 1 });
    assert.deepEqual([...v.map.keys()], ["a", "b", 3, [1, 2], { variant: "Key" }]);
  });
});

describe("mistakes are found where they are", () => {
  const cases = [
    ["(\n  a: 1\n  b: 2,\n)", 3, 3, /expected ","/],
    ["(a: 1", 1, 1, /never closed/],
    ["(a: [1, 2)", 1, 10, /expected ","/],
    ['(a: "x)', 1, 5, /never ends/],
    ["(a: 1) x", 1, 8, /end of the file/],
    ["", 1, 1, /empty/],
    ["// only a comment\n", 2, 1, /empty/],
    ["(a: 1, a: 2)", 1, 8, /twice/],
    ["(a: 12abc)", 1, 5, /number/],
    ['(a: "\\q")', 1, 6, /means nothing/],
    ["(a: /* x)", 1, 5, /never ends/],
    ["(a 1)", 1, 4, /expected/],
    ["{1 2}", 1, 4, /expected ":"/],
    ["(a: 'xy')", 1, 5, /just one/],
    ["(a: @)", 1, 5, /expected a value/],
    [`${"[".repeat(500)}`, 1, 129, /nested too deeply/],
  ];
  for (const [text, line, column, message] of cases) {
    test(JSON.stringify(text.slice(0, 30)), () => {
      assert.throws(() => parse(text), (e) => {
        assert.ok(e instanceof RonError);
        assert.match(e.message, message);
        assert.deepEqual([e.line, e.column], [line, column], e.message);
        return true;
      });
    });
  }
});

describe("editing changes only what was edited", () => {
  test("a value", () => {
    const before = level();
    const doc = parse(before);
    doc.set("spawners.0.count", 8);
    assert.deepEqual(changedLines(before, doc.toString()), [
      '-        (mob: "drops", count: 5, center: (-14, 9), radius: 7, respawn_secs: 6.0),',
      '+        (mob: "drops", count: 8, center: (-14, 9), radius: 7, respawn_secs: 6.0),',
    ]);
  });

  test("kinds are kept: floats, tuples, variants, options", () => {
    const doc = parse('(f: 6.0, i: 6, t: (1, 2), v: SW, o: Some("a"), n: None, w: Next("x"), l: [1.0], s: Some((a: 1.0)))');
    doc.set("f", 7).set("i", 7).set("t", [3, 4]).set("v", "N").set("o", "b").set("n", "c").set(["w", 0], "y");
    doc.set("l", [1, 2]).set("s.a", 3);
    assert.equal(
      doc.toString(),
      '(f: 7.0, i: 7, t: (3, 4), v: N, o: Some("b"), n: Some("c"), w: Next("y"), l: [1.0, 2.0], s: Some((a: 3.0)))',
    );
    doc.set("o", null).set("f", 0.1 + 0.2).set("v", variant("Next", "z"));
    assert.equal(doc.get("o"), null);
    assert.equal(doc.get("f"), 0.3);
    assert.match(doc.toString(), /v: Next\("z"\), o: None/);
  });

  test("setting the same value changes nothing", () => {
    const before = level();
    const doc = parse(before);
    for (const key of doc.keys()) doc.set([key], doc.get([key]));
    assert.equal(doc.toString(), before);
    doc.set([], doc.toJS());
    assert.equal(doc.toString(), before);
  });

  test("a new entry looks like the ones next to it", () => {
    const before = level();
    const doc = parse(before);
    doc.insert("spawners", 1, { mob: "drops", count: 2, center: [3, 4], radius: 5, respawn_secs: 6 }, { comment: "By the well." });
    doc.insert("warps", -1, { cell: [1, 2], to: "levels/a/a.level.ron", spawn: [0, 0] });
    assert.deepEqual(changedLines(before, doc.toString()), [
      "+        // By the well.",
      '+        (mob: "drops", count: 2, center: (3, 4), radius: 5, respawn_secs: 6.0),',
      '+        (cell: (1, 2), to: "levels/a/a.level.ron", spawn: (0, 0)),',
    ]);
  });

  test("CRLF files get CRLF entries", () => {
    const doc = parse(level().replaceAll("\n", "\r\n"));
    doc.insert("spawners", 1, { mob: "drops", count: 2, center: [3, 4], radius: 5, respawn_secs: 6 }, { comment: "Two\nlines" });
    const text = doc.toString();
    assert.equal(text.match(/\n/g).length, text.match(/\r\n/g).length);
    assert.match(text, /\/\/ Two\r\n        \/\/ lines\r\n        \(mob: "drops", count: 2/);
  });

  test("a removed entry takes its own comments, and only those", () => {
    const before = level();
    const doc = parse(before);
    doc.remove("spawners.2");
    doc.remove(["npcs", 0]);
    assert.deepEqual(changedLines(before, doc.toString()), [
      "-        // Among the ruins.",
      '-        (mob: "deviling", count: 1, center: (20, 8), radius: 3, respawn_secs: 10.0),',
      "-        // Sandra (an angel, no separate head) watches from the plateau; take the ramp or the walkway.",
      '-        (name: "Sandra", sprite: "sprites/sandra.sprite.ron", cell: (19, -14), facing: S, dialogue: "sandra", role: Some(Heal)),',
    ]);
  });

  test("a trailing comment goes with its entry; a heading stays", () => {
    const doc = parse(`(
    list: [
        // Heading

        // about one
        1,  // one
        2,  // two
        3,
    ],
)
`);
    doc.remove("list.0");
    assert.equal(doc.toString(), `(
    list: [
        // Heading

        2,  // two
        3,
    ],
)
`);
    doc.remove("list.1");
    doc.remove("list.0");
    assert.equal(doc.toString(), `(
    list: [
        // Heading

    ],
)
`);
    doc.insert("list", 0, 9);
    assert.match(doc.toString(), /list: \[\n        9,\n        \/\/ Heading/);
  });

  test("emptied and filled lists", () => {
    const doc = parse("(\n    a: [\n        (x: 1),\n    ],\n    b: [1, 2],\n    c: [],\n    d: {},\n)\n");
    doc.remove("a.0");
    doc.remove("b.1");
    doc.remove("b.0");
    doc.insert("c", 0, { x: 1, y: tuple(1, 2) }, { layout: "block" });
    doc.insert("d", 0, [1], { key: "k" });
    assert.equal(doc.toString(), `(
    a: [],
    b: [],
    c: [
        (x: 1, y: (1, 2)),
    ],
    d: {
        "k": [1],
    },
)
`);
  });

  test("one-line lists stay on one line", () => {
    const doc = parse("(a: [1, 2, 3], b: (x: 1, y: 2), c: [ 1, 2 ])");
    doc.insert("a", 0, 0).insert("a", 9, 4).set("b.z", 3).insert("c", 0, 0).move("a", 0, 4);
    assert.equal(doc.toString(), "(a: [1, 2, 3, 4, 0], b: (x: 1, y: 2, z: 3), c: [ 0, 1, 2 ])");
    doc.remove("a.0");
    doc.remove("b.z");
    doc.remove("b.x");
    assert.equal(doc.toString(), "(a: [2, 3, 4, 0], b: (y: 2), c: [ 0, 1, 2 ])");
  });

  test("moving takes comments along", () => {
    const doc = parse(`[
    // a
    1, // one
    2,
    // c
    3
]`);
    doc.move([], 0, 2);
    assert.equal(doc.toString(), `[
    2,
    // c
    3,
    // a
    1 // one
]`);
  });

  test("new fields go where the order says", () => {
    const before = level();
    const doc = parse(before);
    const order = ["name", "sprite", "head", "hair", "cell", "facing", "dialogue", "role", "guard"];
    doc.set("npcs.0.hair", 3, { order });
    doc.set("npcs.0.head", some("sprites/x.sprite.ron"), { order });
    doc.set("npcs.0.guard", some({ watch: float(7) }), { order });
    const line = doc.toString().split("\n").find((l) => l.includes("Sandra\""));
    assert.equal(
      line.trim(),
      '(name: "Sandra", sprite: "sprites/sandra.sprite.ron", head: Some("sprites/x.sprite.ron"), hair: 3, cell: (19, -14), facing: S, dialogue: "sandra", role: Some(Heal), guard: Some((watch: 7.0))),',
    );
    doc.set("indoor_music", "x.wav");
    assert.match(doc.toString(), /indoor_music: Some\("x\.wav"\),\n/);
  });

  test("renaming keeps everything else", () => {
    const before = fixture("gm_female_body.sprite.ron");
    const doc = parse(before);
    doc.rename(["animations", "attack_rod"], "attack_wand");
    assert.deepEqual(changedLines(before, doc.toString()).map((l) => l.slice(0, l.indexOf(","))), [
      '-        "attack_rod":   (views: Two',
      '+        "attack_wand":   (views: Two',
    ]);
    assert.throws(() => doc.rename(["animations", "walk"], "idle"), /already there/);
  });

  test("lists line up with what was there", () => {
    const text = `[
    // a
    "a",
    // b
    "b",
    // c
    "c",
    // d
    "d",
]
`;
    const doc = parse(text);
    doc.set([], ["a", "x", "b!", "c", "d", "e"]);
    assert.equal(doc.toString(), `[
    // a
    "a",
    // b
    "x",
    "b!",
    // c
    "c",
    // d
    "d",
    "e",
]
`);
    assert.deepEqual(align([1, 2, 3, 4], [2, 3, 9, 4], (a, b) => a === b), [1, 2, null, 3]);
    assert.deepEqual(align([], [1], () => false), [null]);
  });

  test("nothing ends up behind a // comment", () => {
    const doc = parse("(a: 1 // one\n)");
    doc.set("b", 2);
    assert.equal(parse(doc.toString()).get("b"), 2, doc.toString());
    const open = parse("[ // head\n1 ]");
    open.insert([], 0, 5);
    assert.deepEqual(read(open.toString()), [5, 1]);
    const tail = parse("[1, 2 // two\n]");
    tail.move([], 1, 0);
    assert.deepEqual(read(tail.toString()), [2, 1], tail.toString());
  });

  test("comments can be read and written", () => {
    const before = level();
    const doc = parse(before);
    assert.equal(doc.comment("spawners.2"), "Among the ruins.");
    assert.equal(doc.comment("spawners.1"), "");
    assert.match(doc.trailingComment("music"), /^"Wind over the Meadow"/);
    assert.match(doc.header, /^The Meadow: the field/);
    doc.setComment("spawners.2", "In the ruins.\n\nTwo lines.");
    doc.setComment("spawners.1", "Here.");
    assert.deepEqual(changedLines(before, doc.toString()), [
      "+        // Here.",
      "-        // Among the ruins.",
      "+        // In the ruins.",
      "+        //",
      "+        // Two lines.",
    ]);
    doc.setComment("spawners.2", "Among the ruins.");
    doc.setComment("spawners.1", "");
    assert.equal(doc.toString(), before);
    assert.equal(parse("[1, 2]").setComment([0], "x"), false);
  });

  test("where things are", () => {
    const doc = parse(level());
    const lines = level().split("\n");
    const at = doc.position("npcs.1.hair");
    assert.ok(lines[at.line - 1].slice(at.column - 1).startsWith("hair: 5"));
    assert.deepEqual(doc.position([]), { line: 5, column: 1 });
    assert.equal(doc.position("npcs.9"), null);
  });

  test("wrong paths say so", () => {
    const doc = parse("(a: [1], b: 2)");
    assert.throws(() => doc.set("a.5", 1), RangeError);
    assert.throws(() => doc.set("x.y", 1), RangeError);
    assert.throws(() => doc.insert("b", 0, 1), RangeError);
    assert.equal(doc.get("a.5"), undefined);
    assert.equal(doc.remove("zzz"), false);
    assert.equal(doc.has("a.0"), true);
  });
});

describe("a dialogue", () => {
  const before = fixture("healer.dialogue.ron");
  test("a new node is laid out like the others", () => {
    const doc = parse(before);
    doc.insert("nodes", 1, { say: ["One line."], then: variant("Menu", list([tuple("Yes", "heal"), tuple("No", "close")], "block")) }, { key: "new" });
    assert.deepEqual(changedLines(before, doc.toString()), [
      '+        "new": (',
      '+            say: ["One line."],',
      "+            then: Menu([",
      '+                ("Yes", "heal"),',
      '+                ("No", "close"),',
      "+            ]),",
      "+        ),",
    ]);
  });
  test("a new choice", () => {
    const doc = parse(before);
    doc.insert(["nodes", "hello", "then", 0], 1, tuple("Hm?", "heal"));
    assert.deepEqual(changedLines(before, doc.toString()), ['+                ("Hm?", "heal"),']);
  });
});

describe("new text", () => {
  test("numbers", () => {
    const cases = [
      [0.1 + 0.2, "0.3"], [6, "6"], [-0, "0"], [-2.5, "-2.5"], [Math.fround(33.1), "33.1"], [1e21, "1000000000000000000000"],
      [2.7e-17, "0"], [0.000001, "0.000001"], [60000.5, "60000.5"], [123456.789, "123456.789"], [1 / 3, "0.333333"],
      [Infinity, "inf"], [NaN, "NaN"], [12n, "12"], [-1e-9, "0"],
    ];
    for (const [value, text] of cases) assert.equal(formatNumber(value), text);
    assert.equal(formatFloat(6), "6.0");
    assert.equal(formatFloat(6.25), "6.25");
    assert.equal(formatFloat(Infinity), "inf");
  });

  test("strings survive", () => {
    for (const text of ['"quotes" and \\', "tab\tnew\nline\r", "é ü 日本 😀", "\0\u0007\u0085", ""]) {
      assert.equal(read(formatString(text)), text);
    }
    assert.equal(read(format(char("'"))), "'");
    assert.equal(read(format(char('"'))), '"');
  });

  test("a file in the house style", () => {
    const text = format(
      struct({
        name: "Test",
        grid: { min: tuple(0, 0), size: tuple(8, 8) },
        speed: float(2),
        empty: [],
        tags: ["a", "b"],
        skipped: undefined,
        spawners: [{ mob: "drops", count: 1 }, { mob: "drops", count: 2 }],
        nodes: { x: 1 },
        table: map({ idle: { fps: float(8) } }),
        role: some(variant("Heal")),
        none: null,
        long: ["This sentence is long enough that two of them can't share a line.", "This is the second of those long sentences."],
      }),
      { header: "What this is.\nMore." },
    );
    assert.equal(text, `// What this is.
// More.
(
    name: "Test",
    grid: (min: (0, 0), size: (8, 8)),
    speed: 2.0,
    empty: [],
    tags: ["a", "b"],
    spawners: [
        (mob: "drops", count: 1),
        (mob: "drops", count: 2),
    ],
    nodes: (x: 1),
    table: {
        "idle": (fps: 8.0),
    },
    role: Some(Heal),
    none: None,
    long: [
        "This sentence is long enough that two of them can't share a line.",
        "This is the second of those long sentences.",
    ],
)
`);
    assert.ok(text.split("\n").every((l) => l.length <= 120));
  });

  test("wrappers hug what they hold", () => {
    const text = format({ then: variant("Menu", list([tuple("a", "b")], "block")), look: some(struct({ a: 1 }, { layout: "block" })) });
    assert.equal(text, `(
    then: Menu([
        ("a", "b"),
    ]),
    look: Some((
        a: 1,
    )),
)
`);
  });

  test("raw text and names that need quoting", () => {
    assert.equal(format({ a: raw("Foo(1, /* hi */ 2)") }), "(\n    a: Foo(1, /* hi */ 2),\n)\n");
    assert.equal(format({ "odd-name": 1 }), "(\n    r#odd-name: 1,\n)\n");
    assert.throws(() => format({ "no way": 1 }), TypeError);
    assert.deepEqual(toJS(fromJS({ a: [1, tuple(2, 3)] })), { a: [1, [2, 3]] });
  });
});

/** Maps as entry lists and NaN as text, so deepEqual compares them. */
function plain(v) {
  if (v instanceof Map) return [...v].map(([k, x]) => [plain(k), plain(x)]);
  if (Array.isArray(v)) return v.map(plain);
  if (typeof v === "bigint") return `${v}n`;
  if (typeof v === "number") return Number(formatNumber(v));
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, plain(x)]));
  return v;
}
