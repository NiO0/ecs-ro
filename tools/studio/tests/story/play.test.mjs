/** The simulator against the game's own rules (`src/npc/dialogue.rs`, `src/story/`, `src/progression/`). */
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { openDialogue } from "../../lib/dialogue.js";
import { openQuest } from "../../lib/story.js";
import { BASE_EXP, CAN_USE, FIRST_CLASS_JOB_EXP, NOVICE_JOB_EXP, Play, gameFlags, holds, newPlayer, settled, worldOf } from "../../lib/storybook/play.js";
import { all, get } from "../../lib/storybook/book.js";
import { readText } from "../helpers.mjs";
import { oldBook, realCatalog } from "./kit.mjs";

const items = new Map([["jellopy", { name: "Jellopy", weight: 1 }], ["sword", { name: "Sword", weight: 50, weapon: { kind: "Sword" } }], ["knife", { name: "Knife", weight: 40, weapon: { kind: "Dagger" } }], ["anvil", { name: "Anvil", weight: 1500 }]]);
const jobs = new Map(["Novice", "Mage", "Swordman"].map((name) => [name.toLowerCase(), { name }]));
const skills = new Map([["basic_skill", { name: "Basic Skill", job: "novice" }], ["first_aid", { name: "First Aid", job: "novice" }], ["bash", { name: "Bash", job: "swordman" }]]);
const quest = openQuest(`(name: "Bread", summary: "s", steps: [
  (id: "hunt", text: "Hunt", goal: Kill("drops", 3)), (id: "find", text: "Find", goal: Collect("jellopy", 2)), (id: "bring", text: "Bring", goal: Talk)],
  rewards: [Exp(9, 10), Exp(1, 0), Give("sword", 1)])`).model;
const world = { quests: new Map([["bread", quest]]), items, jobs, skills, levels: new Map([["levels/a/a.level.ron", { name: "A" }]]) };

/** Plays a talk whose nodes are given as RON, from a player. */
function start(nodes, player = {}, { starts = "", first = "a" } = {}) {
  const talk = openDialogue(`(start: "${first}", ${starts ? `starts: [${starts}],` : ""} nodes: {${nodes}})`).model;
  const play = new Play({ talk: () => talk, world: () => world });
  play.begin(newPlayer(player));
  return Object.assign(play, { model: talk });
}
const said = (play) => play.now.log.map((l) => l.text);

describe("the numbers are the game's", () => {
  const source = readText("src/progression/tables.rs");
  const table = (name) => [...new RegExp(`${name}[^=]*=\\s*\\[([^\\]]*)\\]`).exec(source)[1].replace(/\/\/.*$/gm, "").matchAll(/[\d_]+/g)].map((m) => Number(m[0].replaceAll("_", "")));
  test("EXP tables", () => {
    assert.deepEqual(BASE_EXP, table("BASE_EXP"));
    assert.deepEqual(NOVICE_JOB_EXP, table("NOVICE_JOB_EXP"));
    assert.deepEqual(FIRST_CLASS_JOB_EXP, table("FIRST_CLASS_JOB_EXP"));
  });
  test("which class can use which weapon", () => {
    const body = source.slice(source.indexOf("fn can_use"));
    for (const [job, kinds] of Object.entries(CAN_USE)) {
      const line = new RegExp(`Job::${job[0].toUpperCase()}${job.slice(1)}\\s*=>\\s*([^\\n]*)`).exec(body)[1];
      const found = ["Dagger", "Sword", "Rod", "Bow", "Fist"].filter((k) => new RegExp(`\\b${k}\\b`).test(line) && k !== "Fist");
      assert.deepEqual(found.sort(), [...kinds].sort(), job);
    }
  });
});

describe("conditions and where it opens", () => {
  test("each condition", () => {
    const p = newPlayer({ flags: ["met"], quests: { bread: { step: "find", count: 0, done: false }, old: { step: "", count: 0, done: true } }, items: { jellopy: 2 }, job: "mage", level: 10 });
    const yes = [{ kind: "Flag", flag: "met" }, { kind: "QuestStarted", quest: "bread" }, { kind: "QuestStarted", quest: "old" }, { kind: "QuestActive", quest: "bread" }, { kind: "QuestAt", quest: "bread", step: "find" }, { kind: "QuestDone", quest: "old" }, { kind: "HasItem", item: "jellopy", count: 2 }, { kind: "Job", job: "mage" }, { kind: "BaseLevel", level: 10 }, { kind: "Not", condition: { kind: "Flag", flag: "x" } }];
    const no = [{ kind: "Flag", flag: "x" }, { kind: "QuestActive", quest: "old" }, { kind: "QuestDone", quest: "bread" }, { kind: "QuestAt", quest: "old", step: "" }, { kind: "HasItem", item: "jellopy", count: 3 }, { kind: "Job", job: "novice" }, { kind: "BaseLevel", level: 11 }, { kind: "Not", condition: { kind: "Flag", flag: "met" } }, { kind: "?", raw: "Moon" }];
    for (const c of yes) assert.ok(holds(c, p), JSON.stringify(c));
    for (const c of no) assert.ok(!holds(c, p), JSON.stringify(c));
  });
  test("the first start that holds wins, else `start`; no `when` always holds", () => {
    const nodes = '"a": (say: ["a"], then: End), "b": (say: ["b"], then: End), "c": (say: ["c"], then: End)';
    const starts = '(when: [Flag("x"), Flag("y")], node: "b"), (when: [Flag("x")], node: "c")';
    assert.equal(start(nodes, {}, { starts }).now.node, "a");
    assert.equal(start(nodes, { flags: ["x"] }, { starts }).now.node, "c");
    assert.equal(start(nodes, { flags: ["x", "y"] }, { starts }).now.node, "b");
    assert.equal(start(nodes, { flags: ["x", "y"] }, { starts }).now.start, 0);
    assert.equal(start(nodes, {}, { starts: '(when: [], node: "b")' }).now.node, "b");
  });
});

describe("answers", () => {
  test("Next, a menu, hidden choices, and Close when nothing is left", () => {
    const play = start('"a": (say: ["a"], then: Next("b")), "b": (say: ["b"], then: Choices([(label: "One", to: "c", when: [Flag("x")]), (label: "Two", to: "close"), (label: "Three", to: "c")])), "c": (say: ["c"], then: Choices([(label: "No", to: "a", when: [Flag("x")])]))');
    assert.deepEqual(play.now.answers, [{ label: "Next", to: "b", choice: null }]);
    play.choose(0);
    assert.deepEqual(play.now.answers, [{ label: "Two", to: null, choice: 1 }, { label: "Three", to: "c", choice: 2 }]);
    play.choose(1);
    assert.deepEqual(play.now.answers, [{ label: "Close", to: null, choice: null }]);
    play.choose(0);
    assert.equal(play.now.ended, "closed");
    play.back();
    assert.equal(play.now.node, "c");
  });
  test('"close" ends the talk unless a node has that name', () => {
    assert.equal(start('"a": (say: ["a"], then: Menu([("Bye", "close")]))').now.answers[0].to, null);
    assert.equal(start('"a": (say: ["a"], then: Menu([("Bye", "close")])), "close": (say: ["b"], then: End)').now.answers[0].to, "close");
  });
  test("they're found after the effects ran, but before the quests move on", () => {
    const play = start('"a": (say: ["a"], effects: [Give("jellopy", 2), QuestStep("bread", "find")], then: Choices([(label: "Has", to: "close", when: [HasItem("jellopy", 2)]), (label: "At find", to: "close", when: [QuestAt("bread", "find")]), (label: "At bring", to: "close", when: [QuestAt("bread", "bring")])]))');
    assert.deepEqual(play.now.answers.map((a) => a.label), ["Has", "At find"]);
    assert.equal(play.now.player.quests.bread.step, "bring");
  });
  test("a node that isn't there ends the talk, and says so", () => {
    const play = start('"a": (say: ["a"], then: Next("nowhere"))');
    play.choose(0);
    assert.equal(play.now.ended, "missing");
    assert.match(said(play).at(-1), /no node "nowhere"/);
  });
});

describe("what happens", () => {
  test("a quest from its start to its reward", () => {
    const play = start('"a": (say: ["a"], effects: [StartQuest("bread")], then: Next("b")), "b": (say: ["b"], effects: [StartQuest("bread"), Take("jellopy", 2), FinishQuest("bread")], then: End)');
    assert.deepEqual(play.now.player.quests.bread, { step: "hunt", count: 0, done: false });
    assert.deepEqual(said(play), ["New quest: Bread (quest log: J)"]);
    play.change((p) => {
      p.quests.bread.count = 3;
      p.items.jellopy = 3;
    });
    // Straight through the step whose goal is met already.
    assert.equal(play.now.player.quests.bread.step, "bring");
    assert.deepEqual(said(play).slice(1), ["Bread: Find", "Bread: Bring"]);
    play.choose(0);
    const p = play.now.player;
    assert.ok(p.quests.bread.done);
    assert.deepEqual(p.items, { jellopy: 1, knife: 1, sword: 1 });
    assert.deepEqual([p.level, p.baseExp, p.jobLevel, p.jobExp], [2, 1, 2, 0]);
    assert.deepEqual(said(play).slice(3), ["Next", "You hand over Jellopy x 2.", "Quest complete: Bread!", "You got Sword x 1", "+10 base EXP, +10 job EXP", "Base level up! Level 2", "Job level up! Novice job level 2"]);
    play.back();
    assert.equal(play.now.player.quests.bread.step, "bring");
    assert.equal(play.now.player.level, 1);
  });
  test("QuestStep starts what wasn't, changes nothing at the same step or when done; FinishQuest works unstarted, once", () => {
    const play = start('"a": (say: ["a"], effects: [QuestStep("bread", "bring")], then: Next("b")), "b": (say: ["b"], effects: [QuestStep("bread", "bring"), FinishQuest("bread"), FinishQuest("bread"), QuestStep("bread", "hunt"), StartQuest("bread")], then: End)');
    assert.equal(said(play).length, 1);
    play.choose(0);
    assert.equal(said(play).filter((l) => /complete/.test(l)).length, 1);
    assert.ok(play.now.player.quests.bread.done);
    assert.equal(play.now.player.items.sword, 1);
  });
  test("a full bag: Give is lost, a reward waits", () => {
    const play = start('"a": (say: ["a"], effects: [Give("anvil", 1), Give("anvil", 1), FinishQuest("bread")], then: End)', { items: { anvil: 0, jellopy: 550 } });
    assert.equal(play.now.player.items.anvil, 1);
    assert.ok(said(play).includes("You cannot carry more items because you are overweight."));
    assert.deepEqual(play.now.player.owed, [["sword", 1]]);
    play.change((p) => delete p.items.jellopy);
    assert.deepEqual([play.now.player.owed, play.now.player.items.sword], [[], 1]);
  });
  test("a reward that's too heavy is told once, until it's there", () => {
    const nodes = '"a": (say: ["a"], effects: [FinishQuest("bread")], then: Next("b")), "b": (say: ["b"], then: Next("c")), "c": (say: ["c"], then: End)';
    const play = start(nodes, { items: { jellopy: 2080 } });
    play.choose(0);
    play.choose(0);
    assert.equal(said(play).filter((l) => /You can't carry your reward, Sword x 1/.test(l)).length, 1);
    play.change((p) => (p.items.jellopy = 2079));
    assert.equal(said(play).filter((l) => /You can't carry/.test(l)).length, 1);
    play.change((p) => delete p.items.jellopy);
    assert.equal(said(play).at(-1), "You got Sword x 1");
  });
  test("what the game doesn't know doesn't happen", () => {
    const play = start('"a": (say: ["a"], effects: [Give("moon", 1), Equip("moon"), Learn("fly"), TryJob("king"), ChangeJob("king", "no"), StartQuest("moon"), SetFlag("after")], then: End), "no": (say: ["no"], then: End)');
    const { player, node, log } = play.now;
    assert.equal(node, "a", "a class that isn't there isn't one the player isn't ready for");
    assert.deepEqual(player, newPlayer({ flags: ["after"] }));
    assert.equal(log.filter((l) => l.kind === "mistake").length, 6);
    // A reward that isn't there never comes, and nobody hears of it.
    const odd = openQuest('(name: "Odd", summary: "", steps: [(id: "a", text: "A", goal: Talk)], rewards: [Give("moon", 1)])').model;
    const owed = settled({ ...world, quests: new Map([["odd", odd]]) }, (p) => p.owed.push(["moon", 1]), newPlayer());
    assert.deepEqual([owed.owed, owed.items], [[["moon", 1]], { knife: 1 }]);
    const broken = openQuest('(name: "Broken", summary: "", steps: [(id: "a", text: "A", goal: Fly("up"))])').model;
    const talk = openDialogue('(start: "a", nodes: {"a": (say: ["a"], effects: [StartQuest("broken")], then: End)})').model;
    const none = new Play({ talk: () => talk, world: () => ({ ...world, quests: new Map([["broken", broken]]) }) });
    none.begin(newPlayer());
    assert.deepEqual(none.now.player.quests, {}, "the game doesn't load a quest it can't read");
  });
  test("Basic Skill is a level that changing class asks for", () => {
    const nodes = '"a": (say: ["a"], effects: [Learn("basic_skill")], then: Next("a"))';
    const play = start(nodes);
    assert.deepEqual([play.now.player.basicSkill, play.now.player.skills], [1, []]);
    play.choose(0);
    assert.equal(said(play).at(-1), "You already know Basic Skill.");
  });
  test("a warp ends the talk at once: what comes after doesn't happen", () => {
    const play = start('"a": (say: ["a"], effects: [SetFlag("x"), Warp("levels/a/a.level.ron", (3, 4)), SetFlag("y")], then: End)');
    assert.equal(play.now.ended, "warped");
    assert.deepEqual(play.now.player.flags, ["x"]);
    assert.deepEqual(play.now.player.place, { level: "levels/a/a.level.ron", cell: [3, 4] });
  });
  test("a class change that isn't possible goes elsewhere and skips the rest", () => {
    const nodes = '"a": (say: ["a"], effects: [ChangeJob("mage", "no"), SetFlag("changed")], then: End), "no": (say: ["no"], then: End)';
    const no = start(nodes);
    assert.equal(no.now.node, "no");
    assert.deepEqual(no.now.player.flags, []);
    assert.match(said(no)[0], /Novice job level 10 \(you are 1\)/);
    assert.match(said(start(nodes, { jobLevel: 10 }))[0], /Basic Skill level 9/);
    const yes = start(nodes, { jobLevel: 10, basicSkill: 9 });
    assert.deepEqual([yes.now.node, yes.now.player.job, yes.now.player.jobLevel], ["a", "mage", 1]);
    assert.match(said(start(nodes, { job: "swordman" }))[0], /can't change class again/);
    // Nodes that send each other round don't hang.
    assert.equal(start('"a": (say: ["a"], effects: [ChangeJob("mage", "a")], then: End)').now.ended, "missing");
  });
  test("trying a class forgets the last class's skills and puts away what it can't use", () => {
    const play = start('"a": (say: ["a"], effects: [Learn("first_aid"), Learn("bash"), Learn("bash"), Equip("sword"), TryJob("mage"), Equip("sword")], then: End)');
    assert.deepEqual(play.now.player.skills, ["first_aid"]);
    assert.equal(play.now.player.weapon, null);
    assert.equal(play.now.player.jobLevel, 40);
    assert.ok(said(play).includes("You already know Bash."));
    assert.equal(said(play).at(-1), "A Mage can't fight with a sword.");
  });
  test("Reach is met by standing near", () => {
    const reach = structuredClone(quest);
    reach.steps[0].goal = { kind: "Reach", level: "levels/a/a.level.ron", cell: [5, 5], radius: 2 };
    const there = { ...world, quests: new Map([["bread", reach]]) };
    const player = newPlayer({ quests: { bread: { step: "hunt", count: 0, done: false } } });
    assert.equal(settled(there, (p) => (p.place = { level: "levels/a/a.level.ron", cell: [8, 5] }), player).quests.bread.step, "hunt");
    assert.equal(settled(there, (p) => (p.place = { level: "levels/a/a.level.ron", cell: [6, 6] }), player).quests.bread.step, "find");
  });
});

describe("the project's own conversations", () => {
  test("every answer of every conversation leads somewhere, for a new player and a done one", async () => {
    const { book } = oldBook();
    const world_ = worldOf(book, await realCatalog());
    const quests = Object.fromEntries(all(book, "quest").map((q) => [q.id, { step: "", count: 0, done: true }]));
    for (const { id, model } of all(book, "talk")) {
      for (const player of [newPlayer(), newPlayer({ quests, level: 50, jobLevel: 10, basicSkill: 9 })]) {
        const play = new Play({ talk: () => model, world: () => world_ });
        const seen = new Set();
        const walk = () => {
          const { node, answers, ended, log } = play.now;
          assert.notEqual(ended, "missing", id);
          assert.ok(!log.some((l) => l.kind === "mistake"), `${id}: ${log.map((l) => l.text)}`);
          if (ended || seen.has(node)) return;
          seen.add(node);
          answers.forEach((_, i) => {
            play.choose(i);
            walk();
            play.back();
          });
        };
        play.begin(player);
        walk();
        assert.ok(seen.size || play.now.ended === "warped", id);
      }
    }
  });
  test("the flags that take the game to the same moment", () => {
    const player = newPlayer({ flags: ["a", "b"], quests: { x: { step: "s", count: 1, done: false }, y: { step: "", count: 0, done: true } } });
    assert.deepEqual(gameFlags(player), ["--quest", "x:s,y:done", "--flags", "a,b"]);
    assert.deepEqual(gameFlags(newPlayer()), []);
    assert.deepEqual(gameFlags(newPlayer({ level: 12, jobLevel: 10, basicSkill: 9, skills: ["first_aid"] })), ["--job-level", "10", "--base-level", "12", "--learn", "basic_skill:9,first_aid:1"]);
    assert.deepEqual(gameFlags(newPlayer({ job: "mage", jobLevel: 3 })), ["--job", "mage", "--job-level", "3"]);
  });
  test("The Cold Forge, from the first hint to the reward", async () => {
    const { book } = oldBook();
    const world_ = worldOf(book, await realCatalog());
    const smith = new Play({ talk: () => get(book, "talk", "blacksmith"), world: () => world_ });
    const say = (p, words) => p.choose(p.now.answers.findIndex((a) => a.label === words));
    smith.begin(newPlayer());
    say(smith, "Your fire looks weak.");
    say(smith, "Leave it to me.");
    assert.equal(smith.now.player.quests.cold_forge.step, "hunt");
    assert.ok(smith.now.log.some((l) => /The Cold Forge/.test(l.text)));

    // While the hunt is on she only waits; with everything in the bag it's time to come back.
    const hunting = structuredClone(smith.now.player);
    smith.begin(hunting);
    assert.equal(smith.now.node, "wheezing");
    smith.begin({ ...hunting, items: { knife: 1, jellopy: 3 }, flags: ["healer_tip"], quests: { cold_forge: { step: "return", count: 0, done: false } } });
    assert.equal(smith.now.node, "back");
    say(smith, "Here you are.");
    const { player } = smith.now;
    assert.equal(player.quests.cold_forge.done, true);
    assert.equal(player.items.jellopy, 1);
    assert.ok(player.baseExp > 0 || player.level > 1);
    assert.deepEqual(smith.now.answers.map((a) => a.label), ["The Healer told me how to beat them.", "Goodbye."]);
    smith.back();
    assert.equal(smith.now.player.items.jellopy, 3, "one step back gives it all back");
    say(smith, "Here you are.");
    say(smith, "Goodbye.");
    smith.begin(smith.now.player);
    assert.equal(smith.now.node, "roaring");
  });
});
