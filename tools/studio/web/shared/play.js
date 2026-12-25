/** The Play button and the content check, for the start page and the tools' top bars. */

import { api, attempt, onEvent } from "./api.js";
import { button, dialog, fill, h, icon, menu, problemList, remember, shortcuts, toast } from "./ui.js";

/** "levels/meadow/meadow.level.ron" → "meadow" */
const levelName = (ref) => ref.split("/").at(-1).replace(/\.level\.ron$/, "");

/**
 * A button that starts the game, with a menu beside it (build first, stop, the game's messages). While a game that Studio
 * started runs, it stops it.
 * @param {object} o
 * @param {() => Promise<{level: string, at?: [number, number], args?: string[]} | null> | object | null} o.request where to play; save first if
 *   there's something to save, and give null to not play after all
 * @param {string} [o.label] @param {string} [o.keys] registers a shortcut, such as "Ctrl+Enter" @param {string} [o.kind]
 * @returns {HTMLElement}
 */
export function playControl({ request, label = "Play", keys, kind = "" }) {
  let state = { running: false, lines: [] };
  let mode = remember.get("play.mode", "built");
  let stopping = false;

  const start = (how = mode) =>
    attempt(async () => {
      const wanted = await request();
      if (!wanted) return;
      if (how !== mode) remember.set("play.mode", (mode = how));
      state = await api.play({ mode, ...wanted });
      if (state.note) toast(`${state.note} To see your newest code, choose "Build and play".`, { kind: "info", time: 9000 });
      show();
    }, "The game didn't start");
  const stop = () => {
    stopping = true;
    return attempt(() => api.stop(), "The game didn't stop");
  };

  const main = button({ label, icon: "play", kind, title: "Play this level in the game", keys, onclick: () => (state.running ? stop() : start()) });
  const more = button({
    icon: "chevron-down",
    kind,
    title: "More ways to play",
    onclick: () => {
      menu(more, [
        { label: "Play the last build", checked: mode === "built", run: () => void start("built") },
        { label: "Build and play", checked: mode === "live", run: () => void start("live") },
        { heading: "Building takes a while, but then the game takes in changes as you save them." },
        "-",
        state.running && { label: "Stop the game", icon: "stop", run: () => void stop() },
        { label: "What the game says", icon: "file", disabled: !state.lines.length, run: () => showLog() },
      ]);
    },
  });
  const el = h("div.group", null, main, more);

  const show = () => {
    const text = !state.running ? label : state.phase === "building" ? "Building..." : "Stop";
    fill(main, icon(state.running ? "stop" : "play"), h("span", null, text));
    main.dataset.tip = state.running ? `Stop the game (${levelName(state.level)})` : "Play this level in the game";
  };
  const showLog = () =>
    dialog({
      title: "What the game says",
      width: 860,
      content: h("pre.log", { style: { maxHeight: "60vh" } }, state.lines.join("\n") || "Nothing yet."),
      buttons: [{ label: "Close", kind: "primary" }],
      onopen: (close, box) => box.querySelector(".log").scrollTo(0, 1e9),
    });
  onEvent("play", ({ state: next }) => {
    const ended = state.running && !next.running;
    state = next;
    show();
    if (ended && next.code !== 0 && !stopping) toast("It ended with an error.", { kind: "error", title: "The game stopped", action: { label: "Show why", run: showLog } });
    if (!next.running) stopping = false;
  });
  api.playing().then((now) => ((state = now), show()), () => {});
  if (keys) shortcuts.add({ keys, label: "Play in the game", inFields: true, run: () => main.click() });
  return el;
}

/**
 * Checks all content: Studio's own rules, and then the game's own check if there's a build of it.
 * @returns {Promise<{ok: boolean, problems: object[], notes: string[]}>}
 */
export async function checkContent() {
  const [studio, game] = await Promise.all([api.check(), api.validate()]);
  const notes = game.note ? [game.note] : [];
  const files = new Set(studio.problems.filter((p) => p.severity === "error").map((p) => p.file));
  // An old game refuses files that are newer than it: that says something about the game, not the files.
  const older = Boolean(game.ranWith?.older);
  const fromGame = game.problems.filter((p) => !files.has(p.file)).map((p) => ({ ...p, severity: older ? "warning" : "error", message: older ? `An older build of the game says: ${p.message}` : p.message }));
  const problems = [...studio.problems, ...fromGame];
  return { ok: !problems.some((p) => p.severity === "error"), problems, notes };
}

/** What a check found, to put on a page or in a dialog. @param {Awaited<ReturnType<typeof checkContent>>} result @param {{onopen?: (problem: object) => void}} [options] */
export function checkResult({ problems, notes }, { onopen } = {}) {
  const errors = problems.filter((p) => p.severity !== "warning").length;
  const warnings = problems.length - errors;
  const count = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
  const summary = !problems.length
    ? "Everything fits together. No problems found."
    : errors
      ? `${count(errors, "problem")} to fix${warnings ? `, and ${count(warnings, "thing")} to look at` : ""}.`
      : `Nothing is broken. ${count(warnings, "thing")} to look at.`;
  const looks = !problems.length ? ["check", "var(--good)"] : errors ? ["error", "var(--bad)"] : ["warning", "var(--warn)"];
  const mark = icon(looks[0]);
  mark.style.color = looks[1];
  return h(
    "div.stack",
    null,
    h("div.row", null, mark, h("b", null, summary)),
    notes.map((n) => h("p.dim", null, n)),
    problems.length > 0 && problemList(problems, { byFile: true, onopen }),
  );
}
