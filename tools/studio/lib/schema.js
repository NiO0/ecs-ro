/**
 * Describes the game's RON files, so the modules for levels, dialogues, quests and sprites can read
 * them into plain models (with the game's defaults) and write the models back with small diffs.
 *
 * Used by level.js, dialogue.js, story.js and sprite.js; the tools use those.
 *
 * A type knows how to
 * - `read(node, ctx, path)`: give a plain value, noting what the game would refuse in `ctx.problems`;
 * - `same(a, b)`: whether two values are written the same;
 * - `toRon(value)`: turn one into something ron.js can write new;
 * - `write(doc, path, value)`: change what's in the file to say `value`, touching only differences.
 *
 * What it can't read stays in the file as it is, unless the model's value for it changes.
 *
 * **Models** are plain data (JSON works on them, so undo can keep copies):
 * - Things in the main lists carry a `uid`, telling which entry of the file they were read from. Keep it
 *   when editing or reordering; give copies and new ones a fresh one ({@link freshUid}).
 * - They also carry a `note`: the comment above them in the file, "" if none.
 */

import {
  WIDTH, parse, format, align, formatFloat, float, tuple, some, raw, variant,
  struct as ronStruct, list as ronList, map as ronMap,
} from "./ron.js";

/** @typedef {"error" | "warning"} Severity `error`: the game refuses it or it can't work. */
/**
 * @typedef {object} Problem
 * @property {Severity} severity
 * @property {string} message in simple words
 * @property {(string | number)[]} where a path in the model, e.g. `["npcs", 2, "cell"]`
 * @property {string} [uid] of the thing it's about
 */

let counter = 0;
/** A `uid` for something new. @param {string} [prefix] */
export function freshUid(prefix = "new") {
  counter++;
  return `${prefix}:new-${Date.now().toString(36)}-${counter}-${Math.random().toString(36).slice(2, 8)}`;
}

/** The place in the file a `uid` stands for, or null for something new. */
function fileIndex(uid, prefix) {
  const found = typeof uid === "string" && uid.startsWith(`${prefix}:`) ? /^\d+$/.exec(uid.slice(prefix.length + 1)) : null;
  return found ? Number(found[0]) : null;
}

const KINDS = {
  string: "text", char: "a character", bool: "true or false", int: "a whole number", float: "a number", ident: "a name",
  struct: "fields in ( )", tuple: "values in ( )", list: "a list in [ ]", map: "a table in { }", bytes: "bytes",
};

class Type {
  constructor(options = {}) {
    this.options = options;
    this.required = !("def" in options);
  }
  get def() {
    return structuredClone(this.options.def);
  }
  /** Written in new entries even when it's the default. */
  get always() {
    return this.required || this.options.always === true;
  }
  /** Notes a wrong value and gives something to show in its place. */
  wrong(node, ctx, path, expected) {
    ctx.problem("error", `${showPath(path)} should be ${expected}, not ${KINDS[node.kind]}`, path);
    return this.required ? this.empty() : this.def;
  }
  same(a, b) {
    return a === b;
  }
  /** Puts the notes of a value that was just written new above its entries. */
  annotate() {}
  write(doc, path, value) {
    const now = this.read(innerNode(doc, path), QUIET, path);
    if (!this.same(now, value)) doc.set(path, this.toRon(value));
  }
}

/** What to call the place `path`: `npcs 3, guard, watch`. */
function showPath(path) {
  const words = [];
  for (const step of path) {
    if (typeof step === "number" && words.length) words[words.length - 1] += ` ${step + 1}`;
    else words.push(String(step));
  }
  return words.join(", ") || "the file";
}

const QUIET = { problem() {}, doc: null };

/** The node at a path, inside any `Some(...)`. */
function innerNode(doc, path) {
  let node = doc.node(path);
  while (node.kind === "tuple" && node.name === "Some" && node.entries.length === 1) node = node.entries[0].value;
  return node;
}

class Str extends Type {
  empty() {
    return "";
  }
  read(node, ctx, path) {
    return node.kind === "string" ? node.value : this.wrong(node, ctx, path, "text in quotes");
  }
  toRon(value) {
    return String(value);
  }
}

class Int extends Type {
  empty() {
    return 0;
  }
  read(node, ctx, path) {
    const { min = -Infinity } = this.options;
    if (node.kind !== "int") return this.wrong(node, ctx, path, "a whole number");
    if (node.value < min) ctx.problem("error", `${showPath(path)} is ${node.value}, but can't be below ${min}`, path);
    return Number(node.value);
  }
  toRon(value) {
    return Math.max(Math.round(Number(value)), this.options.min ?? -Infinity);
  }
  same(a, b) {
    return this.toRon(a) === this.toRon(b);
  }
}

/** A number with decimals. With `short`, a whole one is written without: `20` rather than `20.0`. */
class Float extends Type {
  empty() {
    return 0;
  }
  read(node, ctx, path) {
    return node.kind === "int" || node.kind === "float" ? Number(node.value) : this.wrong(node, ctx, path, "a number");
  }
  toRon(value) {
    return this.options.short && Number.isInteger(value) ? value : float(value);
  }
  same(a, b) {
    return a === b || formatFloat(Number(a)) === formatFloat(Number(b));
  }
}

class Bool extends Type {
  empty() {
    return false;
  }
  read(node, ctx, path) {
    return node.kind === "bool" ? node.value : this.wrong(node, ctx, path, "true or false");
  }
  toRon(value) {
    return Boolean(value);
  }
}

/** One of a few names, such as a direction: a string in the model. */
class Choice extends Type {
  constructor(names, options) {
    super(options);
    this.names = names;
  }
  empty() {
    return this.names[0];
  }
  read(node, ctx, path) {
    if (node.kind !== "ident") return this.wrong(node, ctx, path, `one of ${this.names.join(", ")}`);
    if (!this.names.includes(node.name)) {
      ctx.problem("error", `${showPath(path)} is ${node.name}, which the game doesn't know (it knows ${this.names.join(", ")})`, path);
    }
    return node.name;
  }
  toRon(value) {
    return variant(value);
  }
}

/**
 * `Some(...)` or `None`: the value, or null. With `implicit`, a plain value counts as `Some`; with `plain` it's written as one
 * too.
 */
class Opt extends Type {
  constructor(inner, options = {}) {
    super({ def: null, ...options });
    this.inner = inner;
  }
  empty() {
    return null;
  }
  read(node, ctx, path) {
    if (node.kind === "ident" && node.name === "None") return null;
    if (node.kind === "tuple" && node.name === "Some" && node.entries.length === 1) {
      return this.inner.read(node.entries[0].value, ctx, path);
    }
    if (this.options.implicit) return this.inner.read(node, ctx, path);
    ctx.problem("error", `${showPath(path)} should be Some(...) or None`, path);
    return null;
  }
  toRon(value) {
    if (value === null || value === undefined) return null;
    return this.options.plain ? this.inner.toRon(value) : some(this.inner.toRon(value));
  }
  same(a, b) {
    if ((a ?? null) === null || (b ?? null) === null) return (a ?? null) === (b ?? null);
    return this.inner.same(a, b);
  }
  write(doc, path, value) {
    const node = doc.node(path);
    const isSome = node.kind === "tuple" && node.name === "Some" && node.entries.length === 1;
    // ron.js looks through Some(...), so a wrapped value is written like any other.
    if (value !== null && value !== undefined && isSome) this.inner.write(doc, path, value);
    else if (!this.same(this.read(node, QUIET, path), value)) doc.set(path, this.toRon(value));
  }
}

/** `(1, 2)`: an array, or with `names` an object. */
class Tuple extends Type {
  constructor(types, options) {
    super(options);
    this.types = types;
  }
  empty() {
    return this.fromItems(this.types.map((t) => t.empty()));
  }
  fromItems(items) {
    const { names } = this.options;
    return names ? Object.fromEntries(names.map((n, i) => [n, items[i]])) : items;
  }
  items(value) {
    const { names } = this.options;
    return names ? names.map((n) => value[n]) : value;
  }
  read(node, ctx, path) {
    if (node.kind !== "tuple" || node.entries.length !== this.types.length) {
      return this.wrong(node, ctx, path, `${this.types.length} values in ( )`);
    }
    return this.fromItems(this.types.map((t, i) => t.read(node.entries[i].value, ctx, [...path, i])));
  }
  toRon(value) {
    return tuple(...this.items(value).map((v, i) => this.types[i].toRon(v)));
  }
  same(a, b) {
    const [x, y] = [this.items(a), this.items(b)];
    return this.types.every((t, i) => t.same(x[i], y[i]));
  }
  write(doc, path, value) {
    const node = innerNode(doc, path);
    if (node.kind !== "tuple" || node.entries.length !== this.types.length) return super.write(doc, path, value);
    this.items(value).forEach((v, i) => this.types[i].write(doc, [...path, i], v));
  }
}

/**
 * `[a, b]`. With `keyed` (a name for the uids), its items are objects that remember their place in the file
 * and their note.
 */
class List extends Type {
  constructor(item, options) {
    super(options);
    this.item = item;
  }
  empty() {
    return [];
  }
  read(node, ctx, path) {
    if (node.kind !== "list") return this.wrong(node, ctx, path, "a list in [ ]");
    const { keyed } = this.options;
    return node.entries.map((e, i) => {
      const at = [...path, i];
      const value = this.item.read(e.value, ctx, at);
      return keyed ? { uid: `${keyed}:${i}`, note: ctx.doc?.comment(at) ?? "", ...value } : value;
    });
  }
  toRon(value) {
    return ronList(value.map((v) => this.item.toRon(v)), this.options.layout);
  }
  same(a, b) {
    return a.length === b.length && a.every((v, i) => this.item.same(v, b[i]));
  }
  annotate(doc, path, value) {
    if (!this.options.keyed) return;
    value.forEach((v, i) => v.note && doc.setComment([...path, i], v.note));
  }
  write(doc, path, value) {
    const node = innerNode(doc, path);
    if (node.kind !== "list") return super.write(doc, path, value);
    const { keyed } = this.options;
    const count = node.entries.length;
    const layout = typeof this.options.layout === "function" ? this.options.layout(value) : this.options.layout;
    const isLine = () => !format(node).trim().includes("\n");
    if (!keyed && count !== value.length && count && layout === "block" && isLine()) {
      return void doc.replace(path, this.toRon(value));
    }
    let from;
    if (keyed) from = keptPlaces(value, keyed, count);
    else {
      const old = node.entries.map((e, i) => this.item.read(e.value, QUIET, [...path, i]));
      from = align(old, value, (a, b) => this.item.same(a, b));
    }
    doc.rearrange(
      path,
      value.map((v, i) => from[i] ?? { value: this.item.toRon(v), comment: keyed ? v.note : undefined }),
      { layout },
    );
    value.forEach((v, i) => {
      if (from[i] === null) return;
      this.item.write(doc, [...path, i], v);
      if (keyed && v.note !== undefined) doc.setComment([...path, i], v.note);
    });
    // One line that grew too long is laid out again.
    if (value.length > count && !keyed && isLine() && doc.position(path).column + format(node).length > WIDTH) {
      doc.replace(path, this.toRon(value));
    }
  }
}

/** For each item, the entry in the file it came from; null for new ones and for copies of others. */
function keptPlaces(items, prefix, count) {
  const used = new Set();
  return items.map(({ uid }) => {
    const index = fileIndex(uid, prefix);
    if (index === null || index >= count || used.has(index)) return null;
    used.add(index);
    return index;
  });
}

/** `(a: 1, b: 2)`: an object with every field, those left out at their defaults. */
class Struct extends Type {
  constructor(fields, options) {
    super(options);
    this.fields = Object.entries(fields);
    this.order = this.fields.map(([name]) => name);
  }
  /** A new one with every field at its default, or empty. */
  empty() {
    return Object.fromEntries(this.fields.map(([name, type]) => [name, type.required ? type.empty() : type.def]));
  }
  read(node, ctx, path) {
    const blank = node.kind === "tuple" && node.entries.length === 0; // `()`: all defaults
    if (node.kind !== "struct" && !blank) return this.wrong(node, ctx, path, "fields in ( )");
    const value = {};
    for (const [name, type] of this.fields) {
      const entry = node.entries.find((e) => e.name === name);
      if (entry) value[name] = type.read(entry.value, ctx, [...path, name]);
      else if (type.required) {
        ctx.problem("error", `${showPath(path)}: ${name} is missing`, [...path, name]);
        value[name] = type.empty();
      } else value[name] = type.def;
    }
    for (const e of node.entries) {
      if (this.order.includes(e.name)) continue;
      ctx.problem("error", `${showPath(path)}: the game doesn't know ${e.name} here (it knows ${this.order.join(", ")})`, [...path, e.name]);
    }
    return value;
  }
  toRon(value) {
    const fields = {};
    for (const [name, type] of this.fields) {
      const v = value[name];
      if (v === undefined) {
        if (type.required) throw new TypeError(`${name} is missing`);
        continue;
      }
      if (type.always || !type.same(v, type.def)) fields[name] = type.toRon(v);
    }
    return ronStruct(fields, { layout: this.options.layout });
  }
  same(a, b) {
    return this.fields.every(([name, type]) => {
      const [x, y] = [a[name], b[name]].map((v) => (v === undefined && !type.required ? type.def : v));
      return x === y || (x !== undefined && y !== undefined && type.same(x, y));
    });
  }
  annotate(doc, path, value) {
    for (const [name, type] of this.fields) {
      if (value[name] && doc.has([...path, name])) type.annotate(doc, [...path, name], value[name]);
    }
  }
  write(doc, path, value) {
    for (const [name, type] of this.fields) {
      const v = value[name];
      if (v === undefined) continue;
      const at = [...path, name];
      if (doc.has(at)) type.write(doc, at, v);
      else if (type.required || !type.same(v, type.def)) {
        doc.set(at, type.toRon(v), { order: this.order });
        type.annotate(doc, at, v);
      }
    }
  }
}

/**
 * `{"key": value}`: a list of objects with the key as `id`, in file order. If the values aren't structs,
 * `as` names the field that holds them.
 */
class Table extends Type {
  constructor(item, options) {
    super(options);
    this.item = item;
  }
  empty() {
    return [];
  }
  read(node, ctx, path) {
    if (node.kind !== "map") return this.wrong(node, ctx, path, "a table in { }");
    const { keyed, as } = this.options;
    const seen = new Set();
    return node.entries.map((e, i) => {
      const at = [...path, e.name];
      if (e.key.kind !== "string") ctx.problem("error", `${showPath(path)}: the key ${e.name} should be text in quotes`, at);
      if (seen.has(e.name)) ctx.problem("error", `${showPath(path)}: ${e.name} is here twice`, at);
      seen.add(e.name);
      const value = this.item.read(e.value, ctx, at);
      return { uid: `${keyed}:${i}`, note: ctx.doc?.comment(at) ?? "", id: e.name, ...(as ? { [as]: value } : value) };
    });
  }
  annotate(doc, path, value) {
    for (const v of value) if (v.note) doc.setComment([...path, v.id], v.note);
  }
  valueOf(entry) {
    return this.options.as ? entry[this.options.as] : entry;
  }
  toRon(value) {
    noRepeats(value);
    return ronMap(value.map((v) => [v.id, this.item.toRon(this.valueOf(v))]), this.options.layout);
  }
  same(a, b) {
    return a.length === b.length && a.every((v, i) => v.id === b[i].id && this.item.same(this.valueOf(v), this.valueOf(b[i])));
  }
  write(doc, path, value) {
    const node = innerNode(doc, path);
    if (node.kind !== "map") return super.write(doc, path, value);
    noRepeats(value);
    const from = keptPlaces(value, this.options.keyed, node.entries.length);
    // Renamed ones step aside first, so two can swap names.
    const renamed = value.map((v, i) => (from[i] !== null && node.entries[from[i]].name !== v.id ? node.entries[from[i]].name : null));
    renamed.forEach((name, i) => name !== null && doc.rename([...path, name], `\u0001${i}`));
    doc.rearrange(
      path,
      value.map((v, i) => from[i] ?? { key: v.id, value: this.item.toRon(this.valueOf(v)), comment: v.note }),
      { layout: this.options.layout },
    );
    renamed.forEach((name, i) => name !== null && doc.rename([...path, `\u0001${i}`], value[i].id));
    value.forEach((v, i) => {
      if (from[i] === null) return;
      this.item.write(doc, [...path, v.id], this.valueOf(v));
      if (v.note !== undefined) doc.setComment([...path, v.id], v.note);
    });
  }
}

function noRepeats(items) {
  const seen = new Set();
  for (const { id } of items) {
    if (seen.has(id)) throw new RangeError(`two entries are named ${JSON.stringify(id)}`);
    seen.add(id);
  }
}

/**
 * An enum whose variants hold values: `Give("sword", 1)` is `{kind: "Give", item: "sword", count: 1}`.
 * `variants` gives each one's arguments in order: `{Give: {item: str(), count: int()}, Heal: {}}`.
 * One the game doesn't know is kept as `{kind: "?", raw: "..."}`.
 */
class Union extends Type {
  constructor(variants, options) {
    super(options);
    this.variants = variants;
  }
  args(kind) {
    const args = this.variants[kind];
    return args ? Object.entries(args).map(([name, type]) => [name, typeof type === "function" ? type() : type]) : null;
  }
  empty() {
    const kind = Object.keys(this.variants)[0];
    return { kind, ...Object.fromEntries(this.args(kind).map(([n, t]) => [n, t.empty()])) };
  }
  read(node, ctx, path) {
    const args = node.kind === "ident" || node.kind === "tuple" ? this.args(node.name) : null;
    const items = node.entries ?? [];
    if (!args || args.length !== items.length) {
      const text = format(node).trim();
      ctx.problem(
        "error",
        args
          ? `${showPath(path)}: ${node.name} needs ${args.length ? args.map(([n]) => n).join(", ") : "nothing in ( )"}, but the file says ${text}`
          : `${showPath(path)}: the game doesn't know ${text} here (it knows ${Object.keys(this.variants).join(", ")})`,
        path,
      );
      return { kind: "?", raw: text };
    }
    return { kind: node.name, ...Object.fromEntries(args.map(([n, t], i) => [n, t.read(items[i].value, ctx, [...path, i])])) };
  }
  toRon(value) {
    if (value.kind === "?") return raw(value.raw);
    const args = this.args(value.kind);
    if (!args) throw new TypeError(`${value.kind} isn't one of ${Object.keys(this.variants).join(", ")}`);
    return variant(value.kind, ...args.map(([n, t]) => {
      if (value[n] === undefined) throw new TypeError(`${value.kind} needs ${n}`);
      return t.toRon(value[n]);
    }));
  }
  same(a, b) {
    if (a.kind !== b.kind) return false;
    if (a.kind === "?") return a.raw === b.raw;
    return this.args(a.kind).every(([n, t]) => a[n] !== undefined && b[n] !== undefined && t.same(a[n], b[n]));
  }
  write(doc, path, value) {
    const now = this.read(innerNode(doc, path), QUIET, path);
    if (this.same(now, value)) return;
    if (now.kind !== value.kind || value.kind === "?") return void doc.set(path, this.toRon(value));
    this.args(value.kind).forEach(([n, t], i) => t.write(doc, [...path, i], value[n]));
  }
}

export const str = (options) => new Str(options);
export const int = (options) => new Int(options);
export const uint = (options) => new Int({ min: 0, ...options });
export const num = (options) => new Float(options);
export const bool = (options) => new Bool(options);
export const choice = (names, options) => new Choice(names, options);
export const opt = (inner, options) => new Opt(inner, options);
export const tup = (types, options) => new Tuple(types, options);
export const cell = (options) => new Tuple([int(), int()], options);
export const listOf = (item, options) => new List(item, options);
export const struct = (fields, options) => new Struct(fields, options);
export const table = (item, options) => new Table(item, options);
export const union = (variants, options) => new Union(variants, options);

/**
 * A content file that's open for editing.
 * @template M
 * @typedef {object} ContentFile
 * @property {string | null} text the file as it was read; null for a new one
 * @property {M} model its content, plain data. Edit it freely, or keep edited copies.
 * @property {Problem[]} problems what the game would refuse about how it's written (missing or
 *   unknown fields, wrong kinds of values). `check` finds the rest.
 * @property {(model: M) => string} write the file's text with a model's content: the text it was
 *   read from with only the differences changed, so comments and layout stay. It always starts
 *   from that text, so anything undone comes back as it was, comments included.
 * @property {(where: (string | number)[]) => {line: number, column: number} | null} locate where in
 *   the text something is, as near as it can say
 */

/**
 * Opens a file's text. Throws a `RonError` (with `line` and `column`) if it isn't RON at all.
 * @param {string} text
 * @param {Struct | Table} type
 * @returns {ContentFile<any>}
 */
export function openFile(text, type) {
  const doc = parse(text);
  const problems = [];
  const ctx = { doc, problem: (severity, message, where) => problems.push({ severity, message, where }) };
  const read = type.read(doc.root, ctx, []);
  const model = Array.isArray(read) ? { entries: read } : read;
  model.note = doc.header;
  return {
    text,
    model,
    problems,
    write(changed) {
      const copy = parse(text);
      type.write(copy, [], Array.isArray(read) ? changed.entries : changed);
      if (changed.note !== undefined) copy.header = changed.note;
      return copy.toString();
    },
    locate(where) {
      for (let n = where.length; n >= 0; n--) {
        const at = doc.position(where.slice(0, n));
        if (at) return at;
      }
      return null;
    },
  };
}

/**
 * A file that doesn't exist yet.
 * @param {any} model
 * @param {Struct | Table} type
 * @returns {ContentFile<any>}
 */
export function newFile(model, type) {
  return {
    text: null,
    model,
    problems: [],
    write(changed) {
      const value = changed.entries ?? changed;
      const doc = parse(format(type.toRon(value), { header: changed.note ?? "" }));
      type.annotate(doc, [], value);
      return doc.toString();
    },
    locate: () => null,
  };
}

/** Collects what `check` functions find. */
export class Findings {
  constructor() {
    /** @type {Problem[]} */
    this.list = [];
  }
  error(message, where, uid) {
    this.list.push({ severity: "error", message, where, ...(uid ? { uid } : {}) });
  }
  warn(message, where, uid) {
    this.list.push({ severity: "warning", message, where, ...(uid ? { uid } : {}) });
  }
}

/** The things of one kind in the catalog, by how files refer to them; null if the catalog doesn't say. */
export function known(catalog, kind) {
  const entries = catalog?.[kind];
  return Array.isArray(entries) ? new Map(entries.map((e) => [e.ref ?? e.id, e])) : null;
}
