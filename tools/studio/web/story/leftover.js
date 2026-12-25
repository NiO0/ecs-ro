/**
 * A copy in this browser of what isn't saved, in case it or the computer stops. What a page left behind is offered the next time
 * the Story tool opens.
 */

import { toBase64 } from "/shared/api.js";
import { banner, button } from "/shared/ui.js";
import { openModel } from "/lib/storybook/book.js";
import { nameOfFile, story } from "./state.js";

const KEY = "story.unsaved.";
const own = `${KEY}${crypto.randomUUID()}`;
const DAYS = 24 * 3600 * 1000;

/** Keeps the copy up to date from now on. */
export function keepCopy() {
  // Held as long as this page is there: by that the others see which copies were left behind.
  navigator.locks?.request(own, () => new Promise(() => {}));
  let timer = 0;
  const write = async () => {
    timer = 0;
    if (!story.dirty) return forgetCopy();
    const files = await Promise.all(
      Object.entries(story.changes()).map(async ([path, content]) => ({ path, base: story.files.versions.get(path) ?? null, ...(content instanceof Uint8Array ? { base64: await toBase64(content) } : { text: content }) })),
    );
    const drafts = [...story.drafts].map(([id, { text }]) => [id, text]);
    try {
      localStorage.setItem(own, JSON.stringify({ project: story.studio.project, time: Date.now(), files, drafts }));
    } catch (e) {
      console.warn("There's no room for a copy of what isn't saved.", e);
    }
  };
  story.history.onchange(() => (timer ||= setTimeout(write, 700)));
}
/** The person doesn't want what isn't saved. */
export const forgetCopy = () => localStorage.removeItem(own);

/** Offers what other pages left behind, if it isn't on the disk by now. */
export async function offerLeftovers() {
  const alive = new Set(((await navigator.locks?.query())?.held ?? []).map((l) => l.name));
  for (const key of Object.keys(localStorage).filter((k) => k.startsWith(KEY) && k !== own && !alive.has(k))) {
    let copy = null;
    try {
      copy = JSON.parse(localStorage.getItem(key));
    } catch {}
    if (!copy || Date.now() - copy.time > 30 * DAYS) localStorage.removeItem(key);
    else if (copy.project === story.studio.project) offer(key, copy);
  }
}

function offer(key, { time, files, drafts }) {
  const left = files.filter(({ path, text, base64 }) => base64 !== undefined || text !== (story.saved.get(path)?.text ?? null));
  const words = drafts.filter(([id]) => story.get("talk", id) || left.some((f) => f.path.endsWith(`/${id}.dialogue.ron`)));
  const names = [...new Set([...left.map((f) => nameOfFile(f.path)), ...words.map(([id]) => `the script of ${id}`)])];
  if (!names.length) return localStorage.removeItem(key);
  const since = left.filter((f) => f.base !== (story.files.versions.get(f.path) ?? null)).map((f) => nameOfFile(f.path));
  const when = new Date(time).toLocaleString(undefined, { weekday: "long", hour: "2-digit", minute: "2-digit" });
  const el = banner(
    `You left without saving on ${when}: ${names.slice(0, 3).join(", ")}${names.length > 3 ? ` and ${names.length - 3} more` : ""}.${since.length ? ` ${since.join(", ")} changed on the disk since then: yours would take its place.` : ""}`,
    {
      actions: [
        button({ label: "Bring it back", kind: "primary", onclick: () => (bringBack(left, words), done()) }),
        button({ label: "Throw it away", kind: "quiet", onclick: () => done() }),
      ],
    },
  );
  const done = () => {
    localStorage.removeItem(key);
    el.remove();
  };
  story.banners.append(el);
}

function bringBack(files, drafts) {
  story.edit("bring back what wasn't saved", (book) => {
    for (const { path, text, base64 } of files) {
      story.broken.delete(path); // It was asked whether this takes its place.
      if (text === null) delete book[path];
      else if (base64 !== undefined) story.putPicture(book, path, Uint8Array.from(atob(base64), (c) => c.charCodeAt(0)));
      else book[path] = openModel(path, text, story.sources);
    }
  });
  for (const [id, text] of drafts) if (story.get("talk", id)) story.setDraft(id, text);
}
