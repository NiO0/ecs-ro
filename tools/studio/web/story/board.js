/**
 * The story board (`art/story/story.json`), which only the writers see: chapters as columns with their beats as cards, and the lore. What's
 * chosen is edited in the panel at the side.
 */

import { STORY_PATH } from "/lib/storybook/book.js";
import { LORE_KINDS, STATUSES, newBeat, newChapter, newLore } from "/lib/storybook/notes.js";
import { many } from "/lib/storybook/words.js";
import { button, drag, empty, fields, fill, h, icon, menu, pick, remember, shortcuts, split, toast } from "/shared/ui.js";
import { app } from "./app.js";
import { repair } from "./broken.js";
import { exportDialog } from "./exporting.js";
import { choicesOf } from "./forms.js";
import { story } from "./state.js";

const LINKS = {
  cast: { icon: "person", one: "Somebody", name: (id) => story.get("cast", id)?.name },
  quest: { icon: "quest", one: "A quest", name: (id) => story.get("quest", id)?.name },
  talk: { icon: "speech", one: "A conversation", name: (id) => story.get("talk", id) && id },
  level: { icon: "map", one: "A level", name: (id) => story.catalog.levels.find((l) => l.id === id)?.name },
};
const notes = () => story.book[STORY_PATH] ?? { title: "", chapters: [], lore: [] };
const edit = (label, change, options) => story.edit(label, (book) => change(story.notesOf(book)), { ...options, only: [STORY_PATH] });

/** Where something on the board is: `{sort: "chapter" | "beat" | "lore", item, chapter?}`. */
function findIn(model, id) {
  for (const chapter of model.chapters) {
    if (chapter.id === id) return { sort: "chapter", item: chapter, chapter };
    const beat = chapter.beats.find((b) => b.id === id);
    if (beat) return { sort: "beat", item: beat, chapter };
  }
  const lore = model.lore.find((l) => l.id === id);
  return lore ? { sort: "lore", item: lore } : null;
}

const linkChip = (link, { ontake } = {}) => {
  const { icon: sign, name } = LINKS[link.kind];
  const label = name(link.id);
  return h(
    "span.link-chip",
    { class: !label && "missing" },
    h("button", { type: "button", tip: label ? `Open ${link.id}` : "It isn't there any more", onclick: (e) => (e.stopPropagation(), label && app.go(link.kind, { id: link.id })) }, icon(label ? sign : "warning"), h("span.cut", null, label ?? link.id)),
    ontake && h("button.take", { type: "button", "aria-label": `Take ${label ?? link.id} out`, onclick: ontake }, icon("close")),
  );
};
const statusOf = (id) => STATUSES.find((s) => s.id === id);

export function boardPage() {
  let view = remember.get("story.board", "chapters");
  let chosen = null;
  let words = "";
  let kind = "";
  let tag = "";
  let drawn = "";
  let panel = null;

  const columns = h("div.board-columns", { tabIndex: 0, "aria-label": "Chapters" });
  const lore = h("div.board-lore.scroll");
  const body = h("div.board-body");
  const side = h("div.scroll.board-side");
  const title = fields.text({ value: "", placeholder: "The story's title", tip: "Title", onchange: (v, live) => {
    edit("change the title", (n) => (n.title = v), { group: "board title" });
    if (!live) story.history.seal();
  } });
  title.el.classList.add("big-name");
  const facts = h("div.row.wrap.facts");
  const views = fields.choice({
    label: "", value: view, options: [{ value: "chapters", label: "Chapters", icon: "layers" }, { value: "lore", label: "Lore", icon: "star" }],
    onchange: (v) => show(v),
  });
  const add = h("div");
  const stage = h("div.board", null, h("header.board-head", null, h("div.grow", null, title, facts), views, add, button({ icon: "export", kind: "quiet", title: "Export the board to read", onclick: () => exportDialog({ what: "board" }) })), body);
  const panes = split({ key: "story.board", panes: [{ content: stage, min: 400 }, { id: "side", size: 360, min: 280, max: 720, content: side }] });
  const el = h("div.page");
  const isBroken = () => story.broken.has(STORY_PATH);

  const show = (next) => {
    remember.set("story.board", (view = next));
    views.value = view;
    drawn = "";
    const at = chosen && findIn(notes(), chosen);
    if (at && (at.sort === "lore") !== (view === "lore")) chosen = null;
    panelFor = null;
    draw();
  };

  // ---- Changing -------------------------------------------------------------------------------------------

  const select = (id, { focus = false, reveal = false } = {}) => {
    chosen = id;
    const at = id && findIn(notes(), id);
    if (at && (at.sort === "lore") !== (view === "lore")) show(at.sort === "lore" ? "lore" : "chapters");
    chosen = id;
    for (const card of body.querySelectorAll("[data-id]")) card.classList.toggle("selected", card.dataset.id === chosen);
    if (reveal) body.querySelector(`[data-id="${CSS.escape(id)}"]`)?.scrollIntoView({ block: "nearest", inline: "nearest" });
    drawPanel();
    if (focus) panel?.focus();
  };
  const addChapter = () => {
    const chapter = newChapter();
    edit("add a chapter", (n) => n.chapters.push(chapter));
    select(chapter.id, { focus: true, reveal: true });
  };
  const addBeat = (chapterId) => {
    const beat = newBeat();
    edit("add a beat", (n) => {
      if (!n.chapters.length) n.chapters.push(newChapter({ title: "The beginning" }));
      (n.chapters.find((c) => c.id === chapterId) ?? n.chapters.at(-1)).beats.push(beat);
    });
    select(beat.id, { focus: true, reveal: true });
  };
  const addLore = () => {
    const entry = newLore({ kind: kind || "place", tags: tag ? [tag] : [] });
    edit("add a lore entry", (n) => n.lore.push(entry));
    select(entry.id, { focus: true, reveal: true });
  };
  const remove = (id) => {
    const at = findIn(notes(), id);
    if (!at) return;
    const name = at.item.title || { chapter: "the chapter", beat: "the beat", lore: "the entry" }[at.sort];
    edit(`delete ${name}`, (n) => {
      const there = findIn(n, id);
      const list = { chapter: n.chapters, beat: there.chapter?.beats, lore: n.lore }[there.sort];
      list.splice(list.indexOf(there.item), 1);
    });
    if (chosen === id) select(null);
    const beats = at.sort === "chapter" && at.item.beats.length;
    toast(`Deleted ${name}${beats ? ` and its ${beats === 1 ? "beat" : `${beats} beats`}` : ""}.`, { action: { label: "Undo", run: () => story.history.undo() } });
  };
  const setStatus = (id, status) => edit("change how far it is", (n) => (findIn(n, id).item.status = status));

  // ---- The chapters ---------------------------------------------------------------------------------------------

  const beatCard = (b) =>
    h(
      "article.beat",
      { dataset: { id: b.id }, class: [`is-${b.status}`, b.id === chosen && "selected"], oncontextmenu: (e) => (select(b.id), menu(e, [...STATUSES.map((s) => ({ label: s.name, icon: b.status === s.id ? "check" : undefined, run: () => setStatus(b.id, s.id) })), "-", { label: "Delete", icon: "trash", danger: true, run: () => remove(b.id) }])) },
      h("div.beat-top", null, h("b", { class: !b.title && "faint" }, b.title || "Without a title"), h("button.status", { type: "button", tip: `${statusOf(b.status).name}: ${statusOf(b.status).help.toLowerCase()}. Click for the next`, class: `is-${b.status}`, onclick: () => setStatus(b.id, STATUSES[(STATUSES.findIndex((s) => s.id === b.status) + 1) % STATUSES.length].id) }, statusOf(b.status).name)),
      b.text && h("p", null, b.text),
      b.links.length > 0 && h("div.chips", null, b.links.map((l) => linkChip(l))),
    );
  const column = (c, i) => {
    const count = (status) => c.beats.filter((b) => b.status === status).length;
    return h(
      "section.chapter",
      { dataset: { chapter: c.id } },
      h(
        "header",
        { dataset: { id: c.id }, class: c.id === chosen && "selected", oncontextmenu: (e) => (select(c.id), menu(e, [{ label: "New beat", icon: "plus", run: () => addBeat(c.id) }, "-", { label: "Delete the chapter", icon: "trash", danger: true, run: () => remove(c.id) }])) },
        h("div.chapter-number", null, icon("grip"), h("span.grow", null, `Chapter ${i + 1}`), h("span", null, c.beats.length ? `${count("done")} of ${c.beats.length} done` : "")),
        h("h2", { class: !c.title && "faint" }, c.title || "Without a title"),
        c.synopsis && h("p", null, c.synopsis),
        h("div.progress", null, STATUSES.toReversed().map((s) => count(s.id) > 0 && h("i", { class: `is-${s.id}`, style: { flex: count(s.id) } }))),
      ),
      h("div.beats", null, c.beats.map(beatCard), button({ label: "Beat", icon: "plus", kind: "quiet add", onclick: () => addBeat(c.id) })),
    );
  };

  /** Dragging a beat to another place or chapter, or a chapter by its head. */
  const line = h("div.drop-line");
  drag(columns, {
    threshold: 5,
    start: (e) => {
      if (e.target.closest("button, input, textarea")) return false;
      const card = e.target.closest(".beat");
      const head = e.target.closest(".chapter > header");
      columns.focus({ preventScroll: true });
      if (card) return { card, id: card.dataset.id, sort: "beat" };
      if (head) return { card: head.parentElement, id: head.dataset.id, sort: "chapter" };
      return { pan: columns.scrollLeft };
    },
    move: (e, { dx, dy, data }) => {
      if (!data.card) return void (columns.scrollLeft = data.pan - dx);
      const { card, sort } = data;
      const box = columns.getBoundingClientRect();
      if (e.clientX > box.right - 50) columns.scrollLeft += 14;
      if (e.clientX < box.left + 50) columns.scrollLeft -= 14;
      data.scroll ??= columns.scrollLeft;
      card.classList.add("dragging");
      card.style.transform = `translate(${dx + columns.scrollLeft - data.scroll}px, ${dy}px)`;
      const chapters = [...columns.querySelectorAll(".chapter")];
      if (sort === "chapter") {
        const others = chapters.filter((c) => c !== card);
        const before = others.find((c) => c.getBoundingClientRect().left + c.offsetWidth / 2 > e.clientX);
        data.to = before ? others.indexOf(before) : others.length;
        line.className = "drop-line upright";
        columns.insertBefore(line, before ?? columns.querySelector(".chapter-new"));
        return;
      }
      const into = chapters.findLast((c) => c.getBoundingClientRect().left <= e.clientX) ?? chapters[0];
      const cards = [...into.querySelectorAll(".beat")].filter((c) => c !== card);
      const before = cards.find((c) => c.getBoundingClientRect().top + c.offsetHeight / 2 > e.clientY);
      data.to = before ? cards.indexOf(before) : cards.length;
      data.chapter = into.dataset.chapter;
      line.className = "drop-line";
      into.querySelector(".beats").insertBefore(line, before ?? into.querySelector(".beats > .add"));
    },
    end: (e, { moved, cancelled, data }) => {
      line.remove();
      if (!data.card) return void (!moved && select(null));
      data.card.classList.remove("dragging");
      data.card.style.transform = "";
      if (!moved) return select(data.id);
      if (cancelled) return;
      edit(data.sort === "beat" ? "move the beat" : "move the chapter", (n) => {
        const { item, chapter } = findIn(n, data.id);
        const from = data.sort === "beat" ? chapter.beats : n.chapters;
        from.splice(from.indexOf(item), 1);
        const into = data.sort === "beat" ? n.chapters.find((c) => c.id === data.chapter).beats : n.chapters;
        into.splice(data.to, 0, item);
      });
      select(data.id);
    },
  });
  columns.addEventListener("wheel", (e) => {
    // A wheel moves sideways where there's nothing to scroll up or down.
    const beats = e.target.closest(".beats");
    if (e.deltaX || e.ctrlKey || (beats && beats.scrollHeight > beats.clientHeight)) return;
    columns.scrollLeft += e.deltaY;
  }, { passive: true });

  // ---- The lore ----------------------------------------------------------------------------------------------------

  const loreSearch = h("input.input", { type: "search", placeholder: "Search the lore", "aria-label": "Search the lore", oninput: (e) => ((words = e.target.value.toLowerCase()), drawLoreCards()) });
  const loreFilters = h("div.row.wrap");
  const loreCards = h("div");
  fill(lore, h("div.lore-bar", null, h("div.search-box", null, icon("search"), loreSearch), loreFilters), loreCards);
  const drawLoreCards = () => {
    const all = notes().lore;
    const kinds = LORE_KINDS.filter((k) => all.some((l) => l.kind === k.id));
    const tags = [...new Set(all.flatMap((l) => l.tags))].sort();
    if (kind && !kinds.some((k) => k.id === kind)) kind = "";
    if (tag && !tags.includes(tag)) tag = "";
    const filter = (label, on, run, more = {}) => h("button.tag.tag-button", { type: "button", "aria-pressed": on, onclick: () => (run(), drawLoreCards()), ...more }, label);
    fill(
      loreFilters,
      kinds.length > 1 && [filter("Everything", !kind, () => (kind = "")), kinds.map((k) => filter(k.name, kind === k.id, () => (kind = kind === k.id ? "" : k.id)))],
      tags.length > 0 && [h("span.bar-line"), tags.map((t) => filter(`#${t}`, tag === t, () => (tag = tag === t ? "" : t)))],
    );
    const shown = all.filter((l) => (!kind || l.kind === kind) && (!tag || l.tags.includes(tag)) && words.split(/\s+/).every((w) => `${l.title} ${l.text} ${l.tags.join(" ")}`.toLowerCase().includes(w)));
    fill(
      loreCards,
      LORE_KINDS.map((k) => {
        const here = shown.filter((l) => l.kind === k.id);
        return here.length > 0 && h("section.lore-kind", null, h("h2", null, icon(k.icon), k.name), h("div.lore-grid", null, here.map(loreCard)));
      }),
      all.length > 0 && !shown.length && h("p.dim", null, "Nothing matches."),
      !all.length && empty({ icon: "star", title: "No lore yet", text: "What's true in this world: its places, its factions, what happened long ago, and the things that matter. Conversations can hint at it, and here it stays the same for everyone who writes.", action: button({ label: "New entry", icon: "plus", kind: "primary", onclick: addLore }) }),
    );
  };
  const loreCard = (l) =>
    h(
      "article.lore-card",
      { dataset: { id: l.id }, class: l.id === chosen && "selected", tabIndex: 0, onclick: () => select(l.id), onkeydown: (e) => e.key === "Enter" && e.target === e.currentTarget && select(l.id, { focus: true }), oncontextmenu: (e) => (select(l.id), menu(e, [{ label: "Move up", icon: "chevron-up", run: () => moveLore(l.id, -1) }, { label: "Move down", icon: "chevron-down", run: () => moveLore(l.id, 1) }, "-", { label: "Delete", icon: "trash", danger: true, run: () => remove(l.id) }])) },
      h("b", { class: !l.title && "faint" }, l.title || "Without a title"),
      l.text && h("p", null, l.text),
      (l.tags.length > 0 || l.links.length > 0) && h("div.chips", null, l.tags.map((t) => h("span.tag", null, `#${t}`)), l.links.map((link) => linkChip(link))),
    );
  /** Past the next one of its kind. */
  const moveLore = (id, by) =>
    edit("move the entry", (n) => {
      const at = n.lore.findIndex((l) => l.id === id);
      const same = n.lore.map((l, i) => (l.kind === n.lore[at].kind ? i : -1)).filter((i) => i >= 0);
      const to = same[same.indexOf(at) + by];
      if (to !== undefined) n.lore.splice(to, 0, ...n.lore.splice(at, 1));
    });

  // ---- The panel -------------------------------------------------------------------------------------------------------

  const linksField = (id) => {
    const box = h("div.chips");
    const drawLinks = () => {
      const at = findIn(notes(), id);
      fill(
        box,
        at?.item.links.map((l, i) => linkChip(l, { ontake: () => edit("take out a link", (n) => findIn(n, id).item.links.splice(i, 1)) })),
        button({
          label: "Link", icon: "plus", kind: "quiet add",
          onclick: (e) => void menu(e.currentTarget, Object.entries(LINKS).map(([linkKind, { icon: sign, one }]) => ({
            label: `${one}...`, icon: sign,
            run: async () => {
              const to = await pick({ title: `Link ${one.toLowerCase()}`, items: choicesOf(linkKind).map(({ ref, ...i }) => i), asList: linkKind !== "cast" });
              if (to) edit("add a link", (n) => {
                const { links } = findIn(n, id).item;
                if (!links.some((l) => l.kind === linkKind && l.id === to)) links.push({ kind: linkKind, id: to });
              });
            },
          }))),
        }),
      );
    };
    drawLinks();
    return { el: box, refresh: drawLinks };
  };
  const bindIn = (id, label, key, as) => story.bind(STORY_PATH, label, (n) => findIn(n, id)?.item, key, as);
  let panelFor = null;
  const drawPanel = () => {
    const at = chosen && findIn(notes(), chosen);
    if (!at) chosen = null;
    const key = at ? `${at.sort} ${chosen}` : "none";
    if (key === panelFor) return panel?.refresh();
    panelFor = key;
    panel = null;
    if (!at) {
      return fill(side, empty({ icon: "book", title: view === "lore" ? "The lore" : "The story board", text: view === "lore" ? "Choose an entry to read and change it." : "A chapter is a part of the story, and a beat is one thing that happens in it. Choose one to change it, and drag them into another order. The game doesn't read any of this." }));
    }
    const id = chosen;
    const { sort } = at;
    const name = fields.text({ placeholder: { chapter: "The chapter's title", beat: "What happens", lore: "Its name" }[sort], tip: "Title", bind: bindIn(id, "change the title", "title") });
    name.el.classList.add("big-name");
    const links = sort !== "chapter" && linksField(id);
    fill(
      side,
      h(
        "div.board-panel",
        null,
        h("div.row", null, h("span.faint.grow", null, { chapter: "Chapter", beat: "Beat", lore: "Lore" }[sort]), button({ icon: "trash", kind: "quiet danger", title: "Delete", onclick: () => remove(id) })),
        name,
        sort === "beat" && fields.choice({ label: "", options: STATUSES.map((s) => ({ value: s.id, label: s.name, title: s.help })), bind: bindIn(id, "change how far it is", "status") }),
        sort === "lore" && fields.select({ label: "About", options: LORE_KINDS.map((k) => ({ value: k.id, label: k.one })), bind: bindIn(id, "change what it's about", "kind") }),
        fields.text({ multiline: true, rows: sort === "chapter" ? 8 : 10, placeholder: { chapter: "What this part of the story is about", beat: "Who does what, and why does it matter?", lore: "What's known about it, and what isn't?" }[sort], bind: bindIn(id, "change the text", sort === "chapter" ? "synopsis" : "text") }),
        sort === "lore" && fields.text({ label: "Tags", placeholder: "forest, old kingdom", help: "Commas between them", suggestions: [...new Set(notes().lore.flatMap((l) => l.tags))], bind: bindIn(id, "change the tags", "tags", { read: (v) => (v ?? []).join(", "), write: (v) => [...new Set(v.split(",").map((t) => t.trim().replace(/^#/, "")).filter(Boolean))] }) }),
        links && [h("h4", null, "It's about"), links],
      ),
    );
    panel = { refresh: () => links && links.refresh(), focus: () => name.focus() };
  };

  // ---------------------------------------------------------------------------------------------------------------------------

  const draw = () => {
    if (isBroken()) {
      const { line } = story.broken.get(STORY_PATH);
      return fill(el, empty({ icon: "error", title: "The story board can't be read", text: `There's a mistake in story.json${line ? `, line ${line}` : ""}. Your chapters are still in the file, and nothing is written to it until it's put right.`, action: button({ label: "See what's wrong", icon: "edit", kind: "primary", onclick: () => repair(STORY_PATH) }) }));
    }
    if (panes.el.parentElement !== el) fill(el, panes);
    const model = notes();
    if (document.activeElement !== title.el.querySelector("input")) title.value = model.title;
    // Names of what's linked can change too.
    const key = JSON.stringify([view, model.chapters, model.lore, story.catalog.quests, story.all("cast").map((c) => c.model.name)]);
    if (key !== drawn) {
      drawn = key;
      const beats = model.chapters.flatMap((c) => c.beats);
      const of = (s) => beats.filter((b) => b.status === s).length;
      fill(facts, view === "lore" ? h("span.tag", null, many(model.lore.length, "entry", "entries")) : [h("span.tag", null, many(model.chapters.length, "chapter")), STATUSES.map((s) => of(s.id) > 0 && h("span.tag.status-tag", { class: `is-${s.id}` }, s.id === "done" ? `${of(s.id)} done` : many(of(s.id), s.name.toLowerCase())))]);
      fill(add, view === "lore" ? button({ label: "Entry", icon: "plus", kind: "primary", onclick: addLore }) : button({ label: "Chapter", icon: "plus", kind: "primary", onclick: addChapter }));
      if (view === "lore") {
        fill(body, lore);
        drawLoreCards();
      } else {
        const { scrollLeft } = columns;
        const down = new Map([...columns.querySelectorAll(".chapter")].map((c) => [c.dataset.chapter, c.querySelector(".beats").scrollTop]));
        fill(
          columns,
          model.chapters.map(column),
          model.chapters.length > 0 && h("button.chapter-new", { type: "button", onclick: addChapter }, icon("plus"), "Chapter"),
          !model.chapters.length && empty({ icon: "book", title: "Tell the story in chapters", text: "Write down what the story is before you write what everyone says. A chapter has beats: the things that happen, each with the characters, quests and conversations that tell it.", action: button({ label: "First chapter", icon: "plus", kind: "primary", onclick: addChapter }) }),
        );
        fill(body, columns);
        columns.scrollLeft = scrollLeft;
        for (const c of columns.querySelectorAll(".chapter")) c.querySelector(".beats").scrollTop = down.get(c.dataset.chapter) ?? 0;
      }
    }
    drawPanel();
  };

  const here = () => app.page === "board" && !isBroken();
  const key = (keys, label, run, more) => shortcuts.add({ keys, label, group: "Story board", when: here, run, ...more });
  key("N", "New beat, or lore entry", () => (view === "lore" ? addLore() : addBeat(chosen && findIn(notes(), chosen)?.chapter?.id)));
  key("Del", "Delete what's chosen", () => (chosen ? remove(chosen) : false));
  key("Enter", "Edit what's chosen", () => (chosen ? panel?.focus() : false));
  key("Esc", "Choose nothing", () => (chosen ? select(null) : false));
  const walk = (dx, dy) => () => {
    if (view === "lore") return false;
    const { chapters } = notes();
    const c = Math.max(0, chapters.findIndex((x) => x.id === chosen || x.beats.some((b) => b.id === chosen)));
    if (!chapters.length) return false;
    const stack = (i) => [chapters[i].id, ...chapters[i].beats.map((b) => b.id)];
    const row = Math.max(0, stack(c).indexOf(chosen));
    const to = Math.max(0, Math.min(chapters.length - 1, c + dx));
    const next = chosen ? stack(to)[Math.max(0, Math.min(stack(to).length - 1, row + dy))] : stack(0)[0];
    select(next, { reveal: true });
  };
  key("Left", "Chapter before", walk(-1, 0), { repeat: true });
  key("Right", "Next chapter", walk(1, 0), { repeat: true });
  key("Up", "Beat above", walk(0, -1), { repeat: true });
  key("Down", "Beat below", walk(0, 1), { repeat: true });

  return {
    el,
    show({ id }) {
      draw();
      if (id) select(id, { reveal: true });
    },
    refresh: draw,
  };
}
