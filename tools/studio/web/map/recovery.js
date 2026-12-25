/** Copies of unsaved maps in this browser, in case it or the computer stops. */

const STORE = "unsaved";
let opening = null;

const open = () =>
  (opening ??= new Promise((resolve, reject) => {
    const request = indexedDB.open("studio-maps", 2);
    request.onupgradeneeded = () => {
      for (const name of [STORE, "pictures"]) if (!request.result.objectStoreNames.contains(name)) request.result.createObjectStore(name);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  }));

/** Runs one request on a store. */
export async function withStore(name, mode, run) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const step = db.transaction(name, mode);
    const request = run(step.objectStore(name));
    step.oncomplete = () => resolve(request?.result);
    step.onerror = step.onabort = () => reject(step.error);
  });
}

const aside = (key) => `${key}|last time`;

export const recovery = {
  /** @param {string} key which project and file @param {{text: string, base: string | null}} copy `base`: the version of the file it was made from */
  keep: (key, copy) => withStore(STORE, "readwrite", (s) => s.put({ time: Date.now(), ...copy }, key)),
  /** A copy from last time, laid aside so that new work doesn't take its place before the person has decided. */
  async find(key) {
    const last = await withStore(STORE, "readonly", (s) => s.get(key));
    if (!last) return withStore(STORE, "readonly", (s) => s.get(aside(key)));
    await withStore(STORE, "readwrite", (s) => (s.put(last, aside(key)), s.delete(key)));
    return last;
  },
  forget: (key) => withStore(STORE, "readwrite", (s) => s.delete(key)),
  /** The person has decided about the copy that was laid aside. */
  decided: (key) => withStore(STORE, "readwrite", (s) => s.delete(aside(key))),
};
