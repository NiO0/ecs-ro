/** level.js, dialogue.js, story.js and sprite.js: models, small diffs, and the game's checks. */
import assert from "node:assert/strict";
import { test, describe } from "node:test";
import { openLevel, newLevel, newNpc, newWarp, newInterior, newGuard, newSpawner, check as checkLevel } from "../lib/level.js";
import { openDialogue, newDialogue, newNode, newOf, renameNode, EFFECTS, CONDITIONS, GOALS, check as checkDialogue } from "../lib/dialogue.js";
import { openCast, newCast, openQuest, newQuest, newStep, checkCast, checkQuest } from "../lib/story.js";
import {
  openSprite, openFrames, openAttach, openLooks, newSprite, newFrames, newAttach, newLooks, newLook, newAnimation, newKey, sidecars,
  SPRITE_SCALE, Sheet, compose, stripFor, shownDirection, viewDirection, checkSprite, checkLooks,
} from "../lib/sprite.js";
import { parse, RonError } from "../lib/ron.js";
import { changedLines, fixture, hasFixture, projectFiles, readText } from "./helpers.mjs";

const copy = (model) => JSON.parse(JSON.stringify(model));
const lf = (text) => text.replaceAll("\r\n", "\n");
const messages = (problems, severity = "error") => problems.filter((p) => p.severity === severity).map((p) => p.message);
/** Text whose diff is easy to read: the changed part of long lines only. */
const diffOf = (file, model) => changedLines(lf(file.text), lf(file.write(model)));

const OPENERS = {
  ".level.ron": openLevel,
  ".dialogue.ron": openDialogue,
  ".cast.ron": openCast,
  ".quest.ron": openQuest,
  ".sprite.ron": openSprite,
  ".frames.ron": openFrames,
  ".heads.ron": openAttach,
  ".weapons.ron": openAttach,
};

describe("every file in the project", () => {
  for (const [ext, open] of Object.entries(OPENERS)) {
    for (const path of projectFiles("assets", ext)) {
      test(path, () => {
        const text = readText(path);
        const file = open(text);
        assert.deepEqual(file.problems, []);
        assert.equal(file.write(file.model), text);
        assert.equal(file.write(copy(file.model)), text, "a copy of the model writes the same");
        const blank = open(newLike(open, file.model));
        assert.deepEqual(strip(blank.model), strip(file.model), "written as a new file, it reads the same");
      });
    }
  }
  /** The same content, written as a brand new file. */
  function newLike(open, model) {
    const m = copy(model);
    if (open === openLevel) return newLevel(m).write({ ...m });
    if (open === openDialogue) return newDialogue(m).write(m);
    if (open === openCast) return newCast(m).write(m);
    if (open === openQuest) return newQuest(m).write(m);
    if (open === openSprite) return newSprite(m).write(m);
    if (open === openFrames) return newFrames(m).write(m);
    return newAttach().write(m);
  }
  function strip(v) {
    if (Array.isArray(v)) return v.map(strip);
    if (typeof v === "number") return Math.round(v * 1e4) / 1e4 + 0; // and no -0
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).filter(([k]) => k !== "uid").map(([k, x]) => [k, strip(x)]));
    return v;
  }
});

describe("levels", () => {
  const file = () => openLevel(fixture("meadow.level.ron"));

  test("changes are small", () => {
    const f = file();
    const m = copy(f.model);
    m.spawners[0].count = 9;
    m.npcs[1].facing = "N";
    m.npcs[0].hair = 2;
    m.music = null;
    m.lamps[0].range = 10.5;
    const diff = diffOf(f, m);
    assert.equal(diff.length, 10, diff.join("\n"));
    assert.ok(diff.includes('+    music: None,  // "Wind over the Meadow" (tools/make_audio.py)'), diff.join("\n"));
    assert.ok(diff.some((l) => l.startsWith("+") && l.includes('sprite: "sprites/sandra.sprite.ron", hair: 2, cell: (19, -14)')));
    assert.ok(diff.some((l) => l.startsWith("+") && l.includes("range: 10.5")));
  });

  test("adding, removing and reordering", () => {
    const f = file();
    const m = copy(f.model);
    m.warps.reverse();
    m.spawners.splice(2, 1);
    m.npcs.push(newNpc({ name: "Ada", sprite: "sprites/guard.sprite.ron", cell: [1, 2], dialogue: "guard", role: "Guard", guard: newGuard({ watch: 5 }), note: "By the gate." }));
    assert.deepEqual(diffOf(f, m), [
      "-        // Among the ruins.",
      '-        (mob: "deviling", count: 1, center: (20, 8), radius: 3, respawn_secs: 10.0),',
      "-        // West end: back to the Test Field, next to its warp.",
      '-        (cell: (-33, 2), to: "levels/test_field/test_field.level.ron", spawn: (26, 3)),',
      "+        // West end: back to the Test Field, next to its warp.",
      '+        (cell: (-33, 2), to: "levels/test_field/test_field.level.ron", spawn: (26, 3)),',
      "+        // By the gate.",
      '+        (name: "Ada", sprite: "sprites/guard.sprite.ron", cell: (1, 2), facing: S, dialogue: "guard", role: Some(Guard), guard: Some((watch: 5.0, leash: 12.0, atk: (30, 45), attack_delay: 1.2, speed: 5.0))),',
    ]);
  });

  test("undoing everything gives the file back, comments and all", () => {
    const f = file();
    const m = copy(f.model);
    m.npcs = [];
    m.warps = [];
    assert.notEqual(f.write(m), f.text);
    assert.equal(f.write(copy(f.model)), f.text);
  });

  test("a copy of an entry is a new entry", () => {
    const f = file();
    const m = copy(f.model);
    m.npcs.push({ ...copy(m.npcs[1]), cell: [0, 0] });
    const again = openLevel(f.write(m)).model;
    assert.deepEqual(again.npcs.map((n) => n.name), ["Sandra", "Ranger", "Ranger"]);
    assert.deepEqual(again.npcs[2].cell, [0, 0]);
    assert.match(again.npcs[0].note, /^Sandra/);
  });

  test("notes can change", () => {
    const f = file();
    const m = copy(f.model);
    m.spawners[2].note = "In the ruins.";
    m.spawners[0].note = "First.";
    m.note = "The Meadow.";
    const text = lf(f.write(m));
    assert.ok(text.startsWith("// The Meadow.\n(\n"));
    assert.match(text, /\/\/ First\.\n        \(mob: "drops", count: 5/);
    assert.match(text, /\/\/ In the ruins\.\n        \(mob: "deviling"/);
  });

  test("fields the game doesn't know are reported, and kept", () => {
    const text = fixture("meadow.level.ron").replace("max_step: 0.6,", "max_step: 0.6,\n    weather: Rain(0.5),").replace('hair: 5, ', 'hair: "five", ');
    const f = openLevel(text);
    assert.equal(f.problems.length, 2);
    assert.match(f.problems[0].message, /npcs 2, hair should be a whole number, not text/);
    assert.match(f.problems[1].message, /doesn't know weather/);
    assert.equal(f.locate(f.problems[0].where).line, text.split("\n").findIndex((l) => l.includes("five")) + 1);
    const m = copy(f.model);
    m.name = "Rainy";
    const again = f.write(m);
    assert.match(again, /weather: Rain\(0\.5\)/);
    assert.match(again, /hair: "five"/);
    assert.throws(() => openLevel("(name: "), RonError);
    assert.ok(openLevel("()").problems.some((p) => /name is missing/.test(p.message)));
  });

  test("a new level", () => {
    const f = newLevel({ id: "harbour", name: "Harbour", size: [20, 10], note: "By the sea." });
    f.model.npcs.push(newNpc({ name: "Ada", sprite: "s", dialogue: "d", note: "Hello" }));
    const text = f.write(f.model);
    const back = openLevel(text);
    assert.deepEqual(back.problems, []);
    assert.equal(back.model.source, "harbour.glb");
    assert.equal(back.model.note, "By the sea.");
    assert.equal(back.model.npcs[0].note, "Hello");
    assert.deepEqual(back.model.grid, { min: [-10, -5], size: [20, 10] });
    assert.ok(text.split("\n").every((l) => l.length <= 120));
  });

  test("the checks", () => {
    const catalog = {
      levels: [
        { id: "a", ref: "levels/a/a.level.ron", path: "assets/levels/a/a.level.ron", name: "A", grid: { min: [0, 0], size: [8, 8] }, source: "assets/levels/a/a.glb", glb: false, objects: ["inn_roof.001", "floor"], walkmap: { width: 4, height: 8 } },
        { id: "b", ref: "levels/b/b.level.ron", path: "assets/levels/b/b.level.ron", name: "B", grid: { min: [0, 0], size: [4, 4] } },
      ],
      mobs: [{ id: "drops", ref: "drops" }],
      sprites: [{ id: "g", ref: "sprites/g.sprite.ron", headless: true }],
      dialogues: [{ id: "guard", ref: "guard" }],
      music: [{ id: "x", ref: "audio/bgm/x.wav" }],
    };
    const m = newLevel({ id: "a", size: [8, 8] }).model;
    Object.assign(m, { source: "a.glb", grid: { min: [0, 0], size: [8, 8] }, walkmap: "walkmap.png", player_spawn: [1, 1], music: "a.ogg", indoor_music: "audio/bgm/y.wav" });
    m.spawners = [newSpawner({ mob: "ghost", center: [9, 9] }), newSpawner({ mob: "drops", center: [2, 2], count: 0 })];
    m.warps = [newWarp({ cell: [1, 1], to: "levels/b/b.level.ron", spawn: [7, 7] }), newWarp({ cell: [-1, 0], to: "levels/c/c.level.ron" })];
    m.npcs = [
      newNpc({ name: "Ada", sprite: "sprites/g.sprite.ron", dialogue: "guard", cell: [2, 2], guard: newGuard({ watch: 20 }) }),
      newNpc({ name: "Bob", sprite: "sprites/no.sprite.ron", head: "sprites/nohead.sprite.ron", dialogue: "nope", cell: [2, 2] }),
      newNpc({ name: "", sprite: "sprites/g.sprite.ron", head: "sprites/g.sprite.ron", dialogue: "guard", cell: [1, 1] }),
    ];
    m.interiors = [
      newInterior({ name: "Inn", area: { min: [6, 6], size: [4, 4] }, cutaway: ["inn_roof", "wall_"], sun: 2, camera: { yaw: 0, pitch: 5, view_height: 50, follow: -1 } }),
      newInterior({ name: "Hut", area: { min: [0, 0], size: [0, 4] }, cutaway: [] }),
    ];
    const problems = checkLevel(m, catalog, { path: "assets/levels/a/a.level.ron" });
    const errors = messages(problems).join("\n");
    for (const expected of [
      /scenery file a\.glb isn't/, /walkmap walkmap\.png is 4 x 8 pixels, but the grid has 8 x 8/, /no monster called ghost/, /ghost at \(9, 9\) is centred outside/,
      /warp at \(1, 1\) is on the player's/, /doesn't exist: levels\/c/, /warp at \(-1, 0\) is outside/, /Ada guards 20 cells/, /Bob's sprite isn't there/,
      /Bob's head isn't there/, /Bob's dialogue isn't there/, /NPC at \(1, 1\) stands on the player's/, /\.wav music, not a\.ogg/, /music isn't there: audio\/bgm\/y/,
      /Inn: the room reaches outside/, /Inn: nothing in the scenery.*"wall_"/, /pitch should be 10 to 80/, /view height should be 3 to 35/, /sunlight should be 0 to 1/,
      /camera's follow should be 0 to 1/, /Hut: the room must be at least/, /Hut: nothing is cut away/,
    ]) assert.match(errors, expected);
    assert.equal(messages(problems).length, 22, errors);
    const warnings = messages(problems, "warning").join("\n");
    for (const expected of [/spawns 0 monsters/, /arrives at \(7, 7\), outside B's grid/, /Ada's body is drawn without a head/, /Bob shares cell/, /stands on a warp/]) assert.match(warnings, expected);
    assert.deepEqual(problems.find((p) => /ghost/.test(p.message)).where, ["spawners", 0, "mob"]);
    assert.equal(problems.find((p) => /ghost/.test(p.message)).uid, m.spawners[0].uid);
    assert.deepEqual(checkLevel(newLevel().model), []);
  });
});

describe("dialogues", () => {
  const file = () => openDialogue(fixture("guide.dialogue.ron"));

  test("the model", () => {
    const { model } = file();
    assert.equal(model.start, "hello");
    assert.equal(model.speaker, null);
    assert.deepEqual(model.nodes.map((n) => n.id).slice(0, 4), ["hello", "grow", "grow_2", "play_dead"]);
    assert.deepEqual(model.nodes[0].then.choices[0], { label: "Where am I?", to: "zones" });
    assert.deepEqual(model.nodes[3].effects, [{ kind: "Learn", skill: "play_dead" }]);
  });

  test("changes are small", () => {
    const f = file();
    const m = copy(f.model);
    m.nodes[0].say[0] = "Hello!";
    m.nodes[0].then.choices.splice(1, 0, { label: "Who are you?", to: "bye" });
    m.nodes[3].effects.push({ kind: "Give", item: "knife", count: 1 });
    m.nodes.push(newNode({ id: "extra", say: ["One.", "Two."], then: { kind: "Next", to: "hello" }, note: "Added." }));
    assert.deepEqual(diffOf(f, m), [
      '-                "Welcome to the Test Field, adventurer!",',
      '+                "Hello!",',
      '+                ("Who are you?", "bye"),',
      '-            effects: [Learn("play_dead")],',
      '+            effects: [Learn("play_dead"), Give("knife", 1)],',
      "+        ),",
      "+        // Added.",
      '+        "extra": (',
      "+            say: [",
      '+                "One.",',
      '+                "Two.",',
      "+            ],",
      '+            then: Next("hello"),',
    ]);
  });

  test("one line becomes a list of lines, menus become choices, nodes swap names", () => {
    const f = openDialogue(fixture("healer.dialogue.ron"));
    const m = copy(f.model);
    m.nodes[0].say.push("Sit down.");
    m.nodes[0].then = { kind: "Choices", choices: [{ label: "Yes", to: "heal", when: [{ kind: "Not", condition: { kind: "QuestAt", quest: "q", step: "s" } }] }, { label: "No", to: "close", when: [] }] };
    m.nodes[1].then = { kind: "Next", to: "hello" };
    m.speaker = "sandra";
    m.starts = [{ when: [{ kind: "QuestDone", quest: "q" }], node: "heal" }];
    assert.deepEqual(diffOf(f, m), [
      "+    speaker: Some(\"sandra\"),",
      "+    starts: [",
      '+        (when: [QuestDone("q")], node: "heal"),',
      "+    ],",
      '-            say: ["You look tired. Shall I take care of those wounds?"],',
      "-            then: Menu([",
      '-                ("Yes, please.", "heal"),',
      '-                ("Could you teach me First Aid?", "first_aid"),',
      '-                ("I\'m fine.", "close"),',
      "+            say: [",
      '+                "You look tired. Shall I take care of those wounds?",',
      '+                "Sit down.",',
      "+            ],",
      "+            then: Choices([",
      '+                (label: "Yes", to: "heal", when: [Not(QuestAt("q", "s"))]),',
      '+                (label: "No", to: "close"),',
      "-            then: End,",
      '+            then: Next("hello"),',
    ]);
    const swapped = copy(f.model);
    [swapped.nodes[1].id, swapped.nodes[2].id] = [swapped.nodes[2].id, swapped.nodes[1].id];
    assert.deepEqual(openDialogue(f.write(swapped)).model.nodes.map((n) => n.id), ["hello", "first_aid", "heal", "first_aid_2"]);
    swapped.nodes[1].id = "hello";
    assert.throws(() => f.write(swapped), /two entries are named "hello"/);
  });

  test("renaming a node takes its links along", () => {
    const f = file();
    const m = copy(f.model);
    renameNode(m, "hello", "welcome");
    assert.equal(m.start, "welcome");
    assert.deepEqual(checkDialogue(m), []);
    assert.equal(diffOf(f, m).filter((l) => l.startsWith("+")).length, 7);
  });

  test("every effect, condition and goal can be written and read back", () => {
    const effects = Object.keys(EFFECTS).map((kind) => newOf(EFFECTS, kind));
    const conditions = Object.keys(CONDITIONS).map((kind) => newOf(CONDITIONS, kind));
    const m = newDialogue({ speaker: "ada", starts: [{ when: conditions, node: "a" }], nodes: [newNode({ id: "a", say: ["x"], effects })] });
    const back = openDialogue(m.write(m.model));
    assert.deepEqual(back.problems, []);
    assert.deepEqual(back.model.nodes[0].effects, effects);
    assert.deepEqual(back.model.starts[0].when, conditions);
    const steps = Object.keys(GOALS).map((kind) => newStep({ id: kind, goal: newOf(GOALS, kind) }));
    const q = newQuest({ steps });
    assert.deepEqual(openQuest(q.write(q.model)).model.steps.map((s) => s.goal), steps.map((s) => s.goal));
  });

  test("what the design says a dialogue looks like", () => {
    const text = `(
    speaker: Some("sandra"),              // cast id
    start: "hello",
    starts: [                             // checked in order
        (when: [QuestDone("lost_blade")], node: "thanks"),
        (when: [QuestAt("lost_blade", "return")], node: "you_found_it"),
    ],
    nodes: {
        "hello": (
            speaker: None,
            say: ["..."],
            effects: [SetFlag("met_sandra")],
            then: Choices([               // like Menu
                (label: "I'll help.", to: "accept", when: [Not(QuestStarted("lost_blade"))]),
                (label: "Goodbye.", to: "close"),
            ]),
        ),
    },
)
`;
    const f = openDialogue(text);
    assert.deepEqual(f.problems, []);
    assert.equal(f.write(copy(f.model)), text);
    const m = copy(f.model);
    m.nodes[0].then.choices[1].label = "Bye.";
    m.nodes[0].then.choices.push({ label: "Hm.", to: "hello", when: [] });
    m.starts[0].when.push({ kind: "HasItem", item: "sword", count: 1 });
    assert.deepEqual(diffOf(f, m), [
      '-        (when: [QuestDone("lost_blade")], node: "thanks"),',
      '+        (when: [QuestDone("lost_blade"), HasItem("sword", 1)], node: "thanks"),',
      '-                (label: "Goodbye.", to: "close"),',
      '+                (label: "Bye.", to: "close"),',
      '+                (label: "Hm.", to: "hello"),',
    ]);
  });

  test("the checks", () => {
    const catalog = {
      items: [{ id: "jellopy", weapon: null }, { id: "knife", weapon: { kind: "Dagger" } }],
      levels: [{ ref: "levels/a/a.level.ron", name: "A", grid: { min: [0, 0], size: [4, 4] } }],
      skills: [{ id: "bash" }], jobs: [{ id: "mage" }], cast: [{ id: "ada" }], quests: [{ id: "q", name: "Q", steps: [{ id: "one" }] }],
    };
    const m = newDialogue({
      speaker: "nobody",
      start: "no",
      starts: [{ when: [], node: "gone" }, { when: [{ kind: "QuestAt", quest: "q", step: "two" }], node: "a" }],
      nodes: [
        newNode({ id: "a", say: ["x"], speaker: "player", then: { kind: "Next", to: "close" }, effects: [
          { kind: "Give", item: "gem", count: 1 }, { kind: "Warp", level: "levels/z/z.level.ron", cell: [0, 0] }, { kind: "Warp", level: "levels/a/a.level.ron", cell: [9, 0] },
          { kind: "Learn", skill: "fly" }, { kind: "Equip", item: "jellopy" }, { kind: "Equip", item: "knife" },
          { kind: "ChangeJob", job: "monk", not_ready: "zzz" }, { kind: "TryJob", job: "monk" }, { kind: "Take", item: "jellopy", count: 0 }, { kind: "SetFlag", flag: "" },
          { kind: "?", raw: "Dance(1)" },
        ] }),
        newNode({ id: "b", say: [""], then: { kind: "Menu", choices: [{ label: "x", to: "nowhere" }, { label: "", to: "close" }] } }),
        newNode({ id: "b", say: ["y"], then: { kind: "Choices", choices: [] } }),
      ],
    }).model;
    const problems = checkDialogue(m, catalog);
    const errors = messages(problems);
    for (const expected of [
      /nobody called nobody/, /starts at no,/, /Start 1 goes to gone/, /quest Q has no step called two/, /"a" goes on to close/, /no item called gem/, /no level called levels\/z/,
      /no skill called fly/, /jellopy isn't a weapon/, /no class called monk/, /"Change class" goes to zzz/, /needs a flag's name/, /doesn't know Dance\(1\)/, /choice "x" leads to nowhere/,
      /Two nodes are called "b"/, /"b" has no choices/,
    ]) assert.match(errors.join("\n"), expected);
    assert.equal(errors.length, 17, errors.join("\n"));
    const warnings = messages(problems, "warning").join("\n");
    for (const expected of [/Start 1 has no conditions/, /"b" says nothing/, /a choice has no words/, /Nothing leads to "b"/, /\(9, 0\) is outside A's grid/, /at least 1/]) assert.match(warnings, expected);
  });

  test("the project's dialogues pass", () => {
    for (const path of projectFiles("assets/npcs", ".dialogue.ron")) assert.deepEqual(messages(checkDialogue(openDialogue(readText(path)).model)), [], path);
  });
});

describe("the cast and quests", () => {
  test("someone in the cast", () => {
    const text = `(
    name: "Sandra",
    title: Some("Guardian of the Meadow"),
    portrait: Some("ui/portraits/sandra.png"),      // shown in the dialogue box
    sprite: "sprites/sandra.sprite.ron",
    head: None,
    hair: 0,
    role: Some(Heal),                                // as in a level's npcs
    dialogue: Some("sandra"),
    notes: "Writers' notes; the game ignores them.",
)
`;
    const f = openCast(text);
    assert.deepEqual(f.problems, []);
    assert.equal(f.write(copy(f.model)), text);
    assert.equal(f.write({ ...f.model, title: null, role: "Quest" }), text.replace('Some("Guardian of the Meadow")', "None").replace("Some(Heal)", "Some(Quest)"));
    const made = newCast({ name: "Ada", sprite: "sprites/ada.sprite.ron", note: "Who she is." });
    assert.equal(made.write(made.model), `// Who she is.
(
    name: "Ada",
    sprite: "sprites/ada.sprite.ron",
    head: None,
    hair: 0,
)
`);
    const catalog = { sprites: [], dialogues: [], portraits: [] };
    assert.equal(messages(checkCast(f.model, catalog)).length, 3);
    assert.equal(messages(checkCast(newCast().model, catalog)).length, 1); // only the name is needed
    assert.match(messages(checkCast(f.model, {}, { id: "player" })).join(), /always means the player/);
    // The game reads plain values as well as Some(...), and either kind stays as it is.
    const plain = openCast('(name: "A", title: "B", sprite: Some("x"), head: None, hair: 1)');
    assert.deepEqual(plain.problems, []);
    assert.equal(plain.write({ ...plain.model, title: "C", sprite: "y" }), '(name: "A", title: Some("C"), sprite: Some("y"), head: None, hair: 1)');
    assert.deepEqual(checkCast(f.model), []);
  });

  test("a quest", () => {
    const text = `(
    name: "The Lost Blade",
    summary: "The Blacksmith's best sword was carried off to the ruins.",
    giver: Some("blacksmith"),                       // cast id
    steps: [
        (id: "hunt", text: "Defeat the Deviling in the ruins", goal: Kill("deviling", 1)),
        (id: "return", text: "Tell the Blacksmith", goal: Talk),
    ],
    rewards: [Give("sword", 1), Exp(50, 20)],
)
`;
    const f = openQuest(text);
    assert.deepEqual(f.problems, []);
    assert.equal(f.write(copy(f.model)), text);
    const m = copy(f.model);
    m.steps.splice(1, 0, newStep({ id: "go", text: "Go there", goal: { kind: "Reach", level: "levels/meadow/meadow.level.ron", cell: [20, 8], radius: 3 }, note: "New." }));
    m.steps[0].goal.count = 2;
    m.rewards = [{ kind: "Exp", base: 100, job: 20 }];
    assert.deepEqual(diffOf(f, m), [
      '-        (id: "hunt", text: "Defeat the Deviling in the ruins", goal: Kill("deviling", 1)),',
      '+        (id: "hunt", text: "Defeat the Deviling in the ruins", goal: Kill("deviling", 2)),',
      "+        // New.",
      '+        (id: "go", text: "Go there", goal: Reach("levels/meadow/meadow.level.ron", (20, 8), 3.0)),',
      '-    rewards: [Give("sword", 1), Exp(50, 20)],',
      "+    rewards: [Exp(100, 20)],",
    ]);
    const made = newQuest({ steps: [], giver: "x", rewards: [{ kind: "Warp", level: "l", cell: [0, 0] }] }).model;
    assert.equal(messages(checkQuest(made, { cast: [], levels: [] })).length, 3);
    assert.match(messages(checkQuest(made)).join(), /doesn't know Warp/);
    const zero = newQuest({ steps: [newStep({ id: "a", text: "", goal: { kind: "Kill", mob: "m", count: 0 } })], rewards: [{ kind: "Give", item: "x", count: 0 }] }).model;
    assert.match(messages(checkQuest(zero)).join("\n"), /tell the player.*\n.*at least 1.*\n.*gives nothing/);
    m.steps[1].goal.cell = [20.5, 8];
    assert.match(f.write(m), /Reach\("levels\/meadow\/meadow\.level\.ron", \(20\.5, 8\), 3\.0\)/);
  });
});

describe("sprites", () => {
  const load = (name, open) => open(fixture(name));
  /** A sheet of the fixtures, or of the project with `real`. */
  const sheet = (name, real = false) => {
    const files = projectFiles("assets/sprites", ".ron");
    const [read, has] = real ? [(n) => readText(`assets/sprites/${n}`), (n) => files.includes(`assets/sprites/${n}`)] : [fixture, hasFixture];
    const sprite = openSprite(read(`${name}.sprite.ron`)).model;
    const beside = sidecars(`${name}.sprite.ron`);
    const optional = (p) => (has(p) ? openAttach(read(p)).model : null);
    const frames = openFrames(read(sprite.frames)).model;
    return { sprite, frames, heads: optional(beside.heads), weapons: optional(beside.weapons), sheet: new Sheet(sprite, frames, { heads: optional(beside.heads), weapons: optional(beside.weapons) }) };
  };

  test("changes are small", () => {
    const f = load("gm_female_body.sprite.ron", openSprite);
    const m = copy(f.model);
    m.animations[1].fps = 10;
    m.animations[4].hit_frame = 1;
    m.animations.push(newAnimation({ id: "cast", views: "Two", strips: [[1, 0, 2], [2, 0, 2]] }));
    assert.deepEqual(diffOf(f, m), [
      '-        "walk":   (views: Five, fps: 12.0, strips: [(1, 0, 8), (2, 0, 8), (3, 0, 8), (4, 0, 8), (5, 0, 8)]),',
      '+        "walk":   (views: Five, fps: 10.0, strips: [(1, 0, 8), (2, 0, 8), (3, 0, 8), (4, 0, 8), (5, 0, 8)]),',
      '-        "attack": (views: Two, fps: 8.0, looping: false, hit_frame: Some(2), strips: [(3, 8, 4), (4, 8, 4)]),',
      '+        "attack": (views: Two, fps: 8.0, looping: false, hit_frame: Some(1), strips: [(3, 8, 4), (4, 8, 4)]),',
      '+        "cast": (views: Two, strips: [(1, 0, 2), (2, 0, 2)]),',
    ]);
  });

  test("a key in the game's own layout", () => {
    const f = load("gm_female_body.heads.ron", openAttach);
    const m = copy(f.model);
    assert.equal(m.entries[0].id, "attack");
    m.entries[0].views[0][1].x = 1;
    m.entries[0].views[0][1].frame = 3;
    m.entries[0].views[0].push(newKey({ x: 1, y: 2.25, behind: true }));
    assert.deepEqual(diffOf(f, m), [
      "-                x: 0.5,", "+                x: 1.0,", "+                frame: Some(3),",
      "+            ),", "+            (", "+                x: 1.0,", "+                y: 2.25,", "+                behind: true,",
    ]);
  });

  test("new sheets", () => {
    const s = newSprite({ image: "a.png", frames: "a.frames.ron", pivot: { kind: "FromBottom", px: 6 }, animations: [newAnimation({ strips: [[0, 0, 4], [1, 0, 4], [2, 0, 4], [3, 0, 4], [4, 0, 4]] })] });
    const text = s.write(s.model);
    assert.match(text, /pivot: FromBottom\(6\.0\),/);
    assert.match(text, /"idle": \(views: Five, strips: \[\(0, 0, 4\),/);
    assert.deepEqual(openSprite(text).problems, []);
    const fr = newFrames({ size: [64, 32], frames: [[0, 0, 0, 0, 32, 32, 16], [0, 1, 32, 0, 32, 32, 15.5]] });
    assert.match(fr.write(fr.model), /size: \(64, 32\),\n    frames: \[\n        \(0, 0, 0, 0, 32, 32, 16\.0\),\n        \(0, 1, 32, 0, 32, 32, 15\.5\),\n    \],/);
    const at = newAttach({ idle: [[newKey({ x: 1, y: 2 }), newKey({ frame: 3, flip: true })]] });
    assert.deepEqual(openAttach(at.write(at.model)).model.entries[0].views, at.model.entries[0].views);
    const l = newLooks({ default: { body: "b", head: "h" }, classes: [newLook({ id: "mage", body: "m" })] });
    assert.equal(l.write(l.model), '(\n    default: (body: "b", head: Some("h")),\n    classes: {\n        "mage": (body: "m", head: None),\n    },\n)\n');
    assert.equal(openLooks('(default: (body: "a", head: "h"))').model.default.head, "h");
  });

  test("which strip shows which direction (as in view.rs)", () => {
    assert.deepEqual(stripFor("Five", "E"), [2, true]);
    assert.deepEqual(stripFor("Five", "NE"), [3, true]);
    assert.deepEqual(stripFor("Five", "SE"), [1, true]);
    assert.deepEqual(stripFor("Five", "N"), [4, false]);
    assert.deepEqual(stripFor("Two", "S"), [0, false]);
    assert.deepEqual(stripFor("Two", "E"), [0, true]);
    assert.deepEqual(stripFor("Two", "N"), [1, false]);
    assert.deepEqual(stripFor("Eight", "SE"), [7, false]);
    assert.deepEqual(stripFor("One", "SE"), [0, false]);
    assert.equal(shownDirection("Two", "W"), "SW");
    assert.equal(shownDirection("Two", "NE"), "NE");
    assert.equal(shownDirection("Five", "NE"), "NE");
    assert.equal(viewDirection("N", 90), "E");
    assert.equal(viewDirection("W", 90), "N");
    assert.equal(viewDirection("S", 45), "SW");
    assert.equal(viewDirection("S", -45), "SE");
  });

  test("a character is put together as in the game", () => {
    const body = sheet("gm_female_body").sheet;
    const head = sheet("female_heads").sheet;
    const weapon = sheet("thief_daggers").sheet;
    const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} is not ${b}`);
    const unit = 32 / SPRITE_SCALE; // pixels in a unit of the world

    // Standing, seen from the front: frame 0.0 is 32 x 71 with its centre at 15.
    let layers = compose({ body, head, hair: 5, weapon, animation: "idle", frame: 0, view: "S" });
    assert.deepEqual(layers.map((l) => l.part), ["body", "head"]);
    close(layers[0].left, -15 / unit);
    close(layers[0].top, -71 / unit);
    // The head's neck point (24 px from its top) sits 2 px below the body's top.
    const h = layers[1].frame;
    assert.equal(h.row, 5);
    close(layers[1].top, (-(71 - 2) - 24) / unit);
    close(layers[1].left, -h.pivot[0] / unit);

    // Mirrored, everything flips about the feet.
    const [west] = compose({ body, animation: "walk", frame: 3, view: "W" });
    const [east] = compose({ body, animation: "walk", frame: 3, view: "E" });
    assert.equal(west.frame, east.frame);
    assert.equal(east.mirrored, true);
    close(west.left + west.width, -east.left);

    // Attacking from behind: this key puts the dagger behind the body.
    layers = compose({ body, head, weapon, animation: "attack", frame: 0, view: "N" });
    assert.deepEqual(layers.map((l) => l.part), ["weapon", "body", "head"]);
    // From the front it's before both, mirrored by its key, and mirrored back when the body is.
    layers = compose({ body, head, weapon, animation: "attack", frame: 0, view: "SW" });
    assert.deepEqual(layers.map((l) => [l.part, l.mirrored]), [["body", false], ["head", false], ["weapon", true]]);
    layers = compose({ body, head, weapon, animation: "attack", frame: 0, view: "SE" });
    assert.deepEqual(layers.map((l) => [l.part, l.mirrored]), [["body", true], ["head", true], ["weapon", false]]);
    // An animation the sheet lacks is played as idle, and frames wrap round.
    assert.equal(compose({ body, animation: "dance", frame: 7, view: "S" })[0].frame, body.frameAt(0, 0));
    // The lying head of "dead" comes from its key.
    assert.equal(compose({ body, head, animation: "dead", frame: 0, view: "S" })[1].frame.col, 6);
    assert.equal(head.rows, 19);
    assert.equal(body.frameCount("walk"), 8);
  });

  test("the checks", () => {
    for (const path of projectFiles("assets/sprites", ".sprite.ron")) {
      const { sprite, frames, heads, weapons } = sheet(path.slice("assets/sprites/".length, -".sprite.ron".length), true);
      assert.deepEqual(messages(checkSprite(sprite, {}, { frames, heads, weapons, image: true })), [], path);
    }
    const { sprite, frames } = sheet("gm_female_body");
    const m = copy(sprite);
    m.animations[0].id = "stand";
    m.animations[1].strips.pop();
    m.animations[3].strips[0][2] = 99;
    m.animations[4].hit_frame = 4;
    m.animations[8].head_anchors = [[0, 0]];
    const errors = messages(checkSprite(m, {}, { frames, image: false, heads: { entries: [{ id: "fly", views: [] }, { id: "dead", views: [[], [], []] }] } })).join("\n");
    for (const expected of [/picture isn't there/, /no "idle"/, /"walk" has 4 strips, but Five views need 5/, /"stance" uses frame 1\.\d+/, /"attack" hits on frame 4, but its last frame is 3/, /head anchors for/, /"fly", an animation/, /"dead" have 3 views/]) assert.match(errors, expected);
    assert.match(messages(checkSprite(m, {}, { frames: null })).join(), /frame list isn't there/);
    const looks = newLooks({ default: { body: "x", head: "y" }, classes: [newLook({ id: "monk", body: "x" })] }).model;
    assert.equal(messages(checkLooks(looks, { sprites: [{ ref: "x" }], jobs: [{ id: "mage" }] })).length, 2);
  });
});

test("looks.ron", () => {
  for (const text of [fixture("looks.ron"), ...projectFiles("assets", "looks.ron").map(readText)]) {
    const f = openLooks(text);
    assert.deepEqual(f.problems, []);
    assert.equal(f.write(copy(f.model)), text);
  }
  const f = openLooks(fixture("looks.ron"));
  const m = copy(f.model);
  m.classes.push(newLook({ id: "thief", body: "sprites/x.sprite.ron" }));
  assert.deepEqual(diffOf(f, m), ['+        "thief": (body: "sprites/x.sprite.ron", head: None),']);
  assert.ok(parse(f.write(m)));
});
