/**
 * Getting around the Story tool, and what every page needs: opening a page, and dialogs to make, rename, duplicate and delete
 * characters, conversations and quests.
 */

import { KINDS, STORY_PATH, copyModel, freeId, kindOf, newModel, pathOf } from "/lib/storybook/book.js";
import { newNode } from "/lib/dialogue.js";
import { badId, findRefs, forget, needs, rename } from "/lib/storybook/refs.js";
import { confirm, dialog, fields, fileId, fill, h, icon, toast } from "/shared/ui.js";
import { repair } from "./broken.js";
import { face } from "./faces.js";
import { nameOfFile, story } from "./state.js";

/** Which page shows a kind of thing. */
const PAGE_OF = { cast: "cast", talk: "talk", quest: "quest", notes: "board", flag: "flags" };

class App {
  constructor() {
    /** @type {Record<string, {el: HTMLElement, show: (target: object) => void, refresh: () => void}>} */
    this.pages = {};
    this.page = "";
    this.target = {};
    this.onmove = () => {};
  }

  /**
   * Opens a page, or something on it: `go("talk", { id: "healer", uid })`, `go("board", { id: beatId })`.
   * @param {string} page a page's name, or a kind of thing @param {{id?: string, uid?: string, choice?: number}} [target]
   * @param {{replace?: boolean, quiet?: boolean}} [options] `replace` takes the place of the last entry in the browser's history; `quiet` makes none
   */
  go(page, target = {}, { replace = false, quiet = false } = {}) {
    if (page === "level") return this.openLevel(target.id);
    page = PAGE_OF[page] ?? page;
    if (!this.pages[page]) page = "cast";
    this.page = page;
    this.target = target;
    if (!quiet) {
      const address = this.address(page, target);
      if (address !== `${location.pathname}${location.search}`) history[replace ? "replaceState" : "pushState"](null, "", address);
    }
    this.onmove(page, target);
    this.pages[page].show(target);
  }

  address(page, { id, uid } = {}) {
    const query = new URLSearchParams();
    if (id && ["cast", "talk", "quest"].includes(page)) query.set("file", pathOf(page, id));
    else if (page === "board") query.set("file", STORY_PATH);
    else query.set("page", page);
    if (page === "talk" && uid) {
      const node = story.get("talk", id)?.nodes.find((n) => n.uid === uid);
      if (node) query.set("node", node.id);
    }
    return `/story/?${query}`.replaceAll("%2F", "/");
  }

  /** Opens what the address says. */
  openAddress() {
    const query = new URLSearchParams(location.search);
    const file = query.get("file");
    const what = file && kindOf(file);
    if (!what) return this.go(query.get("page") ?? "cast", {}, { quiet: true });
    if (what.kind === "level") return this.go("cast", {}, { replace: true });
    if (["notes", "layout"].includes(what.kind)) return this.go("board", {}, { quiet: true });
    if (!story.get(what.kind, what.id)) {
      const broken = story.broken.has(file);
      if (broken) void repair(file);
      else toast(`There is no ${file}.`, { kind: "error", title: "It isn't there" });
      return this.go(broken ? "problems" : what.kind, {}, { replace: true });
    }
    const node = query.get("node");
    const uid = node && what.kind === "talk" ? story.get("talk", what.id).nodes.find((n) => n.id === node)?.uid : undefined;
    this.go(what.kind, { id: what.id, uid }, { quiet: true });
  }

  openLevel(id) {
    if (!story.studio.tools?.map) return void toast(`The Map Builder opens levels, and it isn't there yet. The file is ${pathOf("level", id)}.`, { kind: "info" });
    open(`/map/?file=${pathOf("level", id)}`, "studio-map");
  }

  /** Opens what a reference (see `refs.js`) points to. */
  goTo(ref) {
    if (ref.kind === "notes") this.go("board", { id: ref.id });
    else this.go(ref.kind, { id: ref.id, uid: ref.uid });
  }

  // ---- Making ---------------------------------------------------------------------------------------

  /**
   * Asks for a name and makes a new file.
   * @param {"cast" | "talk" | "quest"} kind @param {{name?: string, speaker?: string, open?: boolean, fields?: object}} [o]
   * @returns {Promise<string | undefined>} its id
   */
  async create(kind, { name = "", speaker = null, open = false, fields: more = {} } = {}) {
    const answer = await askNew(kind, { name, speaker });
    if (!answer) return;
    const { id, label, who } = answer;
    const model = {
      cast: () => ({ name: label }),
      talk: () => ({ speaker: who, nodes: [newNode({ id: "hello", say: ["Hello!"] })] }),
      quest: () => ({ name: label, summary: "", giver: who }),
    }[kind]();
    story.edit(`make ${label || id}`, (book) => {
      book[pathOf(kind, id)] = newModel(kind, { ...model, ...more }, story.sources);
      // Somebody without words gets these.
      if (kind === "talk" && who && book[pathOf("cast", who)] && !book[pathOf("cast", who)].dialogue) book[pathOf("cast", who)].dialogue = id;
    });
    if (open) this.go(kind, { id });
    return id;
  }

  duplicate(kind, id) {
    const copy = freeId({ ...story.book, ...Object.fromEntries([...story.broken.keys()].map((p) => [p, {}])) }, kind, `${id.replace(/_\d+$/, "")}_2`);
    story.edit(`duplicate ${id}`, (book) => {
      const model = copyModel(book, pathOf(kind, id), story.sources);
      if (kind !== "talk") model.name = `${model.name} (copy)`;
      book[pathOf(kind, copy)] = model;
    });
    this.go(kind, { id: copy });
    toast(`Made ${copy}, a copy of ${id}.`);
  }

  /** Asks for another id and changes it everywhere, after showing where. */
  async rename(kind, id, options = {}) {
    const what = { cast: "character", talk: "conversation", quest: "quest", flag: "flag", step: "step" }[kind];
    const list = h("div.files");
    const count = h("p.dim");
    // Whether a file that can't be read refers to it can only be guessed from its words.
    const left = story.unreadable.filter(({ path }) => story.broken.get(path)?.text.includes(id)).map(({ path }) => nameOfFile(path));
    let next = id;
    const show = () => {
      const wrong = next === id ? null : problem(next);
      fill(list);
      if (wrong || !next || next === id) {
        count.textContent = `Everything that refers to it changes with it.`;
        list.hidden = true;
        return;
      }
      const files = story.renameChanges(kind, id, next, options).filter((c) => !c.isGone);
      count.textContent = files.length === 1 ? "This changes one file:" : `This changes ${files.length} files, all together:`;
      list.hidden = false;
      fill(list, files.map((f) => h("div", null, f.isNew ? `${pathOf(kind, id)} → ${nameOfFile(f.path)}` : f.path)));
    };
    const problem = (v) => badId(story.book, kind, v, { ...options, except: id }) || (["cast", "talk", "quest"].includes(kind) && v !== id && story.broken.has(pathOf(kind, v)) ? `There is already a file "${v}".` : null);
    const field = fields.text({
      label: "New name", wide: true, mono: true, value: id, check: (v) => (v === id ? null : problem(fileId(v))),
      help: kind === "flag" && "If there is a flag of that name already, the two become one.",
      onchange: (v) => {
        next = fileId(v);
        show();
      },
    });
    show();
    const ok = await dialog({
      title: `Rename the ${what} "${id}"`,
      width: 480,
      content: [field.el, count, list, left.length > 0 && h("p.warn-text", null, `${left.join(" and ")} can't be read, so the old name stays in there.`), h("p.faint", null, "Nothing is written until you save.")],
      buttons: [{ label: "Cancel" }, { label: "Rename", kind: "primary", value: true, check: () => !problem(next) && next !== id }],
    });
    if (!ok) return;
    // Once it's renamed, the page that shows it finds nothing there any more.
    const isOpen = ["cast", "talk", "quest"].includes(kind) && this.target.id === id;
    const draft = kind === "talk" && story.drafts.get(id)?.text;
    story.edit(`rename ${id}`, (book) => rename(book, kind, id, next, options));
    if (draft) story.setDraft(id, null), story.setDraft(next, draft);
    if (isOpen) this.go(kind, { id: next }, { replace: true });
    toast(`${id} is now ${next}, everywhere.`);
    return next;
  }

  /** Deletes something, after saying what refers to it. */
  async remove(kind, id) {
    const refs = needs(findRefs(story.book, kind, id), kind);
    const one = KINDS[kind].one;
    const name = story.get(kind, id).name || id;
    const stuck = refs.filter((r) => r.kind === "level");
    const loose = refs.filter((r) => r.kind !== "level");
    let clean = true;
    const box = fields.checkbox({ value: true, text: kind === "quest" ? "Take its effects, and the choices that need it, out of them too" : "Take it out there too", onchange: (v) => (clean = v) });
    const ok = refs.length
      ? await dialog({
          title: `Delete "${name}"?`,
          icon: "warning",
          width: 500,
          message: `${refs.length === 1 ? "One place refers" : `${refs.length} places refer`} to this ${one}:`,
          content: [
            h("div.ref-list", null, refs.map(refRow)),
            loose.length > 0 && box.el,
            stuck.length > 0 && h("p.warn-text", null, `${stuck.map((r) => r.what.split(" at ")[0]).join(", ")} in ${[...new Set(stuck.map((r) => r.id))].join(", ")} will have nothing to say, and the game will complain. Give them another conversation in the Map Builder.`),
          ],
          buttons: [{ label: "Cancel" }, { label: "Delete", kind: "danger", value: true }],
        })
      : await confirm({ title: `Delete "${name}"?`, message: "Nothing refers to it.", yes: "Delete", danger: true });
    if (!ok) return;
    story.edit(`delete ${name}`, (book) => {
      delete book[pathOf(kind, id)];
      if (clean) forget(book, kind, id);
    });
    if (kind === "talk") story.setDraft(id, null);
    if (this.target.id === id) this.go(kind, {}, { replace: true });
    toast(`Deleted ${name}.`, { action: { label: "Undo", run: () => story.history.undo() } });
  }
}

const REF_ICONS = { talk: "speech", cast: "person", quest: "quest", level: "map", notes: "book" };
/** A place that refers to something, as a line. */
const refRow = (ref) => h("div.ref-row", null, icon(REF_ICONS[ref.kind]), h("b", null, ref.kind === "notes" ? "Story board" : ref.id), h("span.dim.cut", null, ref.what));
/** The same as a button that goes there. */
export const refLink = (ref, { text } = {}) => h("button.ref-row", { type: "button", onclick: () => app.goTo(ref) }, icon(REF_ICONS[ref.kind]), h("b", null, ref.kind === "notes" ? "Story board" : (story.get(ref.kind, ref.id)?.name || ref.id)), h("span.dim.cut", null, text ?? ref.what));

/** Asks for the name of something new, and makes a file name of it. */
async function askNew(kind, { name, speaker }) {
  const { one } = KINDS[kind];
  let id = "";
  let typed = false;
  let label = name;
  let who = speaker;
  const taken = (v) => badId(story.book, kind, v) || (story.isTaken(kind, v) ? `There is already a "${v}".` : null);
  const free = (text) => (text ? freeId({ ...story.book, ...Object.fromEntries([...story.broken.keys()].map((p) => [p, {}])) }, kind, text) : "");
  const castName = () => (who ? (story.get("cast", who)?.name ?? who) : "");
  const suggest = () => {
    if (typed) return;
    id = free(fileId(kind === "talk" ? label || castName() : label));
    idField.value = id;
  };
  const nameField = fields.text({
    label: "Name", value: name, placeholder: { cast: "Sandra", quest: "The Cold Forge", talk: "Sandra, or what it's about" }[kind],
    onchange: (v) => {
      label = v.trim();
      suggest();
    },
  });
  const idField = fields.text({
    label: "File name", mono: true, value: "", tidy: fileId,
    help: "Small letters, digits and _. Other files refer to it by this.",
    onchange: (v) => {
      typed = Boolean(v);
      id = fileId(v);
    },
  });
  const whoField =
    kind !== "cast" &&
    fields.pick({
      label: kind === "talk" ? "Who speaks" : "Who gives it", value: who, none: kind === "talk" ? "Whoever has it" : "Nobody yet",
      items: () => story.all("cast").map((c) => ({ id: c.id, name: c.model.name, detail: c.model.title ?? c.id, thumb: face(c.model, 64) })),
      onchange: (v) => {
        who = v;
        if (kind === "talk") suggest();
      },
    });
  suggest();
  nameField.el.querySelector("input").autofocus = true;
  nameField.el.querySelector("input").setAttribute("autofocus", "");
  return dialog({
    title: `New ${one}`,
    width: 460,
    content: h("div", null, nameField, whoField, idField),
    buttons: [
      { label: "Cancel" },
      {
        label: "Create", kind: "primary",
        value: () => ({ id, label: label || castName() || id, who }),
        check() {
          if (!label && kind !== "talk") return nameField.error("Give it a name."), nameField.focus(), false;
          const wrong = taken(id);
          if (wrong) return idField.error(wrong), idField.focus(), false;
          return true;
        },
      },
    ],
  });
}

export const app = new App();
