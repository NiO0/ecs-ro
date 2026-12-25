/** The small preview: the character as the game shows it, moving, on the game's ground, with the game's heads and weapons. */

import { button, fill, h, icon, menu, shortcuts } from "../shared/ui.js";
import { spritePreview } from "../shared/spritepreview.js";
import { GAME_ANIMATIONS, animationOf } from "../../lib/character/model.js";
import { SPRITE_SCALE } from "../../lib/sprite.js";
import { BACKGROUNDS, paintBackground } from "./canvas.js";
import { company, ownWeapon } from "./gamesheets.js";

/** @param {import("./app.js").App} app */
export function player(app) {
  let follows = true;
  let animation = app.at.animation;
  let speed = 1;
  /** The game's head instead of its own: chosen here, or as the character says. */
  let chosenHead = null;
  const preview = spritePreview({
    height: 210,
    controls: false,
    animation,
    view: app.at.view,
    scale: "fit",
    underlay: (ctx, { scale }) => paintBackground(ctx, app.set.checkBackground, 0, 0, ctx.canvas.width, ctx.canvas.height, scale, () => preview.live.redraw()),
  });
  // Quicker or slower than the game plays it.
  const show = () => {
    const headless = withGameHead();
    const sheet = app.sheet({ animation, headless, weapon: ownWeapon(app) });
    const model = animationOf(app.model, animation);
    for (const a of sheet.animations.values()) a.fps = model.fps * speed;
    void preview.show({ body: sheet, ...company(app, { animation, headless, weapon: app.set.showWeapon && !ownWeapon(app) }) });
  };

  const withGameHead = () => chosenHead ?? Boolean(app.model.headless);
  let asked = 0;
  const later = () => {
    clearTimeout(asked);
    // While something is being dragged it waits for a quiet moment.
    asked = setTimeout(show, 60);
  };

  const play = button({ icon: "pause", kind: "quiet", title: "Play or stop", keys: "Enter", onclick: () => toggle() });
  const toggle = () => {
    preview.playing ? preview.pause() : preview.play();
    fill(play, icon(preview.playing ? "pause" : "play"));
  };
  const name = button({ label: animation, kind: "quiet", class: "grow cut", title: "Which animation", onclick: () => menu(name, [
    { label: "The one you draw", checked: follows, run: () => ((follows = true), sync()) },
    "-",
    ...app.model.animations.map((a) => ({ label: GAME_ANIMATIONS[a.id] ?? a.id, checked: !follows && animation === a.id, run: () => ((follows = false), (animation = a.id), sync()) })),
  ]) });
  const settings = button({ icon: "settings", kind: "quiet", title: "Speed, ground, head and weapon", onclick: () => menu(settings, [
    { heading: "Speed" },
    ...[0.25, 0.5, 1, 2].map((s) => ({ label: s === 1 ? "As in the game" : `${s} times`, checked: speed === s, run: () => ((speed = s), show()) })),
    { heading: "Ground" },
    ...Object.entries(BACKGROUNDS).map(([id, b]) => ({ label: b.name, checked: app.set.checkBackground === id, run: () => app.use({ checkBackground: id }) })),
    { heading: "With" },
    { label: "The game's weapons", checked: app.set.showWeapon, run: () => app.use({ showWeapon: !app.set.showWeapon }) },
    { label: "The game's head instead of its own", checked: withGameHead(), run: () => ((chosenHead = !withGameHead()), show()) },
    { heading: "Size" },
    { label: "As big as it fits", checked: preview.scale === "fit", run: () => preview.set({ scale: "fit" }) },
    { label: "As in the game", checked: preview.scale !== "fit", run: () => preview.set({ scale: gameScale() }) },
  ]) });
  const el = h("section.dock.player", null, h("header", null, h("h3", null, "Preview"), name, play, button({ icon: "rotate", kind: "quiet", title: "Turn", onclick: () => preview.turn(1) }), settings), preview);

  const sync = () => {
    if (follows) animation = app.at.animation;
    if (!animationOf(app.model, animation)) [animation, follows] = [app.at.animation, true];
    fill(name, h("span.cut", null, animation));
    if (preview.animation !== animation) preview.set({ animation });
    later();
  };
  shortcuts.add({ keys: "Enter", label: "Play or stop the preview", group: "Frames", run: toggle });
  let seen = app.at.view;
  app.on((what) => {
    if (what === "live" || what === "selection" || what === "marked") return;
    if (seen !== app.at.view) preview.set({ view: (seen = app.at.view) });
    sync();
  });
  sync();
  return { el, preview, show };
}

/** How many real pixels one of a character's takes in the game, on a screen like this: 17.9 units high, 32 pixels each, people a bit smaller. */
export const gameScale = () => Math.max(1, Math.round((screen.height * (devicePixelRatio || 1) * SPRITE_SCALE) / (17.9 * 32)));
