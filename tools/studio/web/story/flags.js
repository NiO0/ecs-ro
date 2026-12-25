/** Flags: what the story remembers about a player, who sets each, and who asks for it. */

import { flagsOf } from "/lib/storybook/problems.js";
import { button, empty, h, fill, icon } from "/shared/ui.js";
import { app, refLink } from "./app.js";
import { story } from "./state.js";

export function flagsPage() {
  const el = h("div.gallery-page.scroll");
  const side = (title, refs, none) => h("div.flag-side", null, h("h4", null, title), refs.length ? refs.map((r) => refLink(r)) : h("p.faint", null, none));
  const draw = (wanted) => {
    const flags = flagsOf(story.book);
    fill(
      el,
      h("header.page-head", null, h("div.grow", null, h("h1", null, "Flags"), h("p.dim", null, "Short notes the game keeps about a player, such as \"has met Sandra\". A node sets one, and a later choice or beginning asks for it."))),
      flags.length
        ? h("div.flag-list", null, flags.map((f) => {
            const never = f.asks.length > 0 && !f.sets.length;
            const unused = f.sets.length > 0 && !f.asks.length;
            return h(
              "section.flag-card",
              { dataset: { flag: f.id }, class: f.id === wanted && "selected" },
              h("header", null, icon("flag"), h("b.mono.grow", null, f.id), never && h("span.tag.warn-tag", null, "Never set"), unused && h("span.tag", null, "Nobody asks for it"), button({ label: "Rename", icon: "edit", kind: "quiet", title: "Rename it in every conversation", onclick: () => app.rename("flag", f.id) })),
              h("div.flag-sides", null, side("Set by", f.sets, "Nothing sets it, so it's never true."), side("Asked for by", f.asks, "Nothing yet."), f.clears.length > 0 && side("Forgotten by", f.clears)),
            );
          }))
        : empty({ icon: "flag", title: "Nothing is remembered yet", text: "Choose a node in a conversation, and under \"What happens\" add \"Remember something\". Then another choice can show \"only if\" it's remembered.", action: button({ label: "To the conversations", icon: "speech", onclick: () => app.go("talk") }) }),
    );
    if (wanted) el.querySelector(".flag-card.selected")?.scrollIntoView({ block: "center" });
  };
  let last;
  return { el, show: ({ id }) => draw((last = id)), refresh: () => draw(last) };
}
