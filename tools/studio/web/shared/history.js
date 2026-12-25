/**
 * Undo and redo.
 *
 * {@link ModelHistory} suits tools whose document is a plain object (a level, a dialogue): change it inside
 * `edit` and nothing else is needed. {@link History} is the plain list of steps under it, for changes that would
 * be too big to copy, such as painted pixels.
 *
 * Changes that belong together become one step: those with the same `group` that follow each other (a
 * name being typed, a slider being dragged), until `seal()` is called or `GROUP_MS` pass.
 */

/** Changes of one group that come further apart than this are separate steps. */
export const GROUP_MS = 1500;

/**
 * One step.
 * @typedef {{label: string, undo: () => void, redo: () => void, group?: string}} Step
 *   `label` finishes the words "Undo ..." ("move Healer"); a step in the same `group` as the one before it is joined to it
 */

export class History {
  /** @param {{limit?: number, now?: () => number}} [options] `limit`: how many steps are kept */
  constructor({ limit = 200, now = Date.now } = {}) {
    this.limit = limit;
    this.now = now;
    /** @type {{label: string, steps: Step[], group?: string, time: number}[]} */
    this.past = [];
    this.future = [];
    this.listeners = new Set();
    this.batch = null;
    /** The step that was last when the document was saved; `undefined` once that can't be reached. */
    this.saved = null;
  }

  /** Adds a step that has already been done. @param {Step} step */
  push(step) {
    if (this.batch) {
      this.batch.push(step);
      return;
    }
    this.add([step], step.label, step.group);
  }

  add(steps, label, group) {
    if (this.future.length) {
      if (this.future.some((entry) => entry === this.saved)) this.saved = undefined;
      this.future = [];
    }
    const last = this.past.at(-1);
    const time = this.now();
    // A saved step is closed: joined to it, the change after the save would look saved too.
    if (group && last?.group === group && time - last.time < GROUP_MS && last !== this.saved) {
      last.steps.push(...steps);
      last.time = time;
    } else {
      this.past.push({ label, steps, group, time });
      if (this.past.length > this.limit) {
        const gone = this.past.shift();
        if (this.saved === null || this.saved === gone) this.saved = gone === this.saved ? null : undefined;
      }
    }
    this.changed();
  }

  /** Does something and adds it: `history.do({label, redo, undo})`. @param {Step} step */
  do(step) {
    step.redo();
    this.push(step);
  }

  /**
   * Makes one step of everything pushed while `run` runs (it must not be async). If `run` throws, what it
   * did is undone.
   */
  join(label, run) {
    if (this.batch) return run();
    this.batch = [];
    try {
      const result = run();
      const steps = this.batch;
      this.batch = null;
      if (steps.length) this.add(steps, label);
      return result;
    } catch (e) {
      const steps = this.batch;
      this.batch = null;
      for (const step of steps.reverse()) step.undo();
      throw e;
    }
  }

  /** Ends the current group: the next change is a step of its own. Call it when a field is left or a drag ends. */
  seal() {
    const last = this.past.at(-1);
    if (last) last.group = undefined;
  }

  get canUndo() {
    return this.past.length > 0;
  }
  get canRedo() {
    return this.future.length > 0;
  }
  /** What would be undone or redone: "move Healer", or "". */
  get undoLabel() {
    return this.past.at(-1)?.label ?? "";
  }
  get redoLabel() {
    return this.future.at(-1)?.label ?? "";
  }

  /** @returns {boolean} whether there was something to undo */
  undo() {
    const entry = this.past.pop();
    if (!entry) return false;
    for (const step of [...entry.steps].reverse()) step.undo();
    entry.group = undefined;
    this.future.push(entry);
    this.changed();
    return true;
  }

  /** @returns {boolean} whether there was something to redo */
  redo() {
    const entry = this.future.pop();
    if (!entry) return false;
    for (const step of entry.steps) step.redo();
    this.past.push(entry);
    this.changed();
    return true;
  }

  /** Whether the document differs from what was last saved. Undoing back to the save makes it false again. */
  get dirty() {
    return this.saved !== (this.past.at(-1) ?? null);
  }

  /**
   * The document is now as on the disk. When a save takes a while, pass the {@link mark} taken when its
   * content was, so changes made meanwhile stay unsaved.
   */
  markSaved(mark = this.mark()) {
    const known = mark === null ? this.past.length < this.limit : this.past.includes(mark) || this.future.includes(mark);
    this.saved = known ? mark : undefined;
    if (mark) mark.group = undefined;
    this.changed();
  }

  /** Where the history stands now, for {@link markSaved}. */
  mark() {
    this.seal();
    return this.past.at(-1) ?? null;
  }

  /** Forgets everything, as when another document is opened. */
  clear() {
    this.past = [];
    this.future = [];
    this.saved = null;
    this.changed();
  }

  /** Calls `listener(history)` after every change. @returns {() => void} stops it */
  onchange(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  changed() {
    for (const listener of this.listeners) listener(this);
  }
}

/** Compares and copies plain data by its top-level parts, so steps share the parts that didn't change. `only`: the parts that may have. */
function snapshot(model, before, only) {
  const parts = new Map();
  for (const [key, value] of Object.entries(model)) {
    const old = before?.get(key);
    if (old && only && !only.includes(key)) {
      parts.set(key, old);
      continue;
    }
    const text = JSON.stringify(value);
    parts.set(key, old && old.text === text ? old : { text });
  }
  return parts;
}

/**
 * A history for a document that is a plain object (JSON-able: `undefined`, `NaN`, dates and typed arrays
 * don't survive).
 *
 * ```js
 * const doc = new ModelHistory(file.model);
 * doc.onchange(() => draw(doc.model));
 * doc.edit("rename Healer", (m) => { m.npcs[0].name = "Sandra"; }, { group: "name:npcs:0" });
 * doc.undo();
 * ```
 *
 * `doc.model` stays the same object, but undoing replaces the things in it: hold on to their `uid`, not to them.
 */
export class ModelHistory extends History {
  constructor(model, options) {
    super(options);
    this.model = model;
    this.state = snapshot(model);
  }

  /**
   * Changes the model and adds the step. Nothing is added if nothing changed.
   * @param {string} label
   * @param {(model: object) => T} change
   * @param {{group?: string, only?: string[]}} [options] `only`: the top-level parts it can change, which saves looking at the
   *   others in a big document
   * @returns {T} what `change` returned
   * @template T
   */
  edit(label, change, { group, only } = {}) {
    const before = this.state;
    let result;
    try {
      result = change(this.model);
    } catch (e) {
      this.restore(before);
      throw e;
    }
    const after = snapshot(this.model, before, only);
    const same = after.size === before.size && [...after].every(([key, part]) => before.get(key) === part);
    if (same) return result;
    this.state = after;
    this.push({ label, group, undo: () => this.restore(before), redo: () => this.restore(after), states: [before, after] });
    return result;
  }

  /**
   * Ties a field of `ui.js` to one value of the model: `fields.text({ label: "Name", bind: doc.bind("rename", (m) => npc(m, uid), "name") })`.
   * The field shows the value, writes it with undo (typing or dragging is one step), and follows undo and redo.
   * @param {string} label for the step
   * @param {(model: object) => object | undefined} find the object that has the value, looked for anew each time;
   *   undefined once it's gone
   * @param {string | number} key which of its values
   * @param {{read?: (value: any) => any, write?: (value: any) => any, only?: string[]}} [as] turns the value into what the field shows and
   *   back; `only` as for {@link edit}
   */
  bind(label, find, key, { read = (v) => v, write = (v) => v, only } = {}) {
    const group = `bind${(this.binds = (this.binds ?? 0) + 1)}`;
    return {
      get: () => {
        const holder = find(this.model);
        return holder === undefined || holder === null ? undefined : read(holder[key]);
      },
      set: (value, live) => {
        this.edit(label, (model) => {
          const holder = find(model);
          if (holder) holder[key] = write(value);
        }, { group, only });
        if (!live) this.seal();
      },
      onchange: (listener) => this.onchange(listener),
    };
  }

  /** Makes the model what a snapshot says, replacing only the parts that differ. */
  restore(state) {
    const now = snapshot(this.model, state);
    for (const key of Object.keys(this.model)) if (!state.has(key)) delete this.model[key];
    for (const [key, part] of state) if (now.get(key) !== part) this.model[key] = JSON.parse(part.text);
    this.state = state;
  }

  /**
   * Puts another value in place of one top-level part, now and in every step, as if it had always been so: for one of several
   * files in the document that something else changed on the disk. What was done to that part before can't be undone any more.
   * @param {string} key @param {any} value undefined takes the part away
   */
  absorb(key, value) {
    const part = value === undefined ? null : { text: JSON.stringify(value) };
    const states = new Set([this.state, ...[...this.past, ...this.future].flatMap((entry) => entry.steps.flatMap((step) => step.states ?? []))]);
    for (const state of states) {
      if (part) state.set(key, part);
      else state.delete(key);
    }
    if (part) this.model[key] = JSON.parse(part.text);
    else delete this.model[key];
    this.changed();
  }

  /** Puts another document in place of this one, and forgets the steps. */
  reset(model) {
    this.model = model;
    this.state = snapshot(model);
    this.clear();
  }
}
