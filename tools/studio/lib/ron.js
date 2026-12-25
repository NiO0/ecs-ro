/**
 * Reads and writes RON, keeping comments and layout.
 *
 * An unedited document writes back byte for byte. An edit changes only the text of what was
 * edited, and new entries are laid out like the ones next to them. Runs in the browser and in Node.
 *
 *     import { parse, stringify, format, float, tuple, variant, some } from "/lib/ron.js";
 *
 *     const doc = parse(text);                       // throws RonError (with .line and .column)
 *     doc.get("grid.min");                           // [-36, -24]
 *     doc.set("grid.min", [-40, -24]);               // changes only that number
 *     doc.set(["npcs", 0, "facing"], "SW");          // stays an enum: facing: SW
 *     doc.insert("spawners", 1, { mob: "drops", count: 2, center: tuple(3, 4), radius: 5, respawn_secs: float(6) });
 *     doc.remove(["warps", 0]);                      // takes the entry's own comments with it
 *     doc.move("npcs", 0, 2);
 *     stringify(doc);                                // or doc.toString()
 *
 * **Paths** are arrays (`["nodes", "hello", "say", 0]`) or, when no key holds a dot, strings
 * (`"grid.min.0"`). A number picks a list or tuple item, or the nth argument of an enum variant
 * (`["then", 0]` in `then: Next("bye")`). `Some(...)` is looked through: `"npcs.4.guard.watch"`.
 *
 * **Values as plain JavaScript** (what `get` / `toJS` give, and `set` / `insert` / `format` take):
 *
 * | RON | JavaScript |
 * |---|---|
 * | `"text"`, `true`, `12`, `1.5` | string, boolean, number |
 * | `(a: 1)` | `{a: 1}` |
 * | `[1, 2]` | `[1, 2]` |
 * | `(1, 2)` | reads as `[1, 2]`; to write one, `tuple(1, 2)` |
 * | `6.0` | reads as `6`; to write one, `float(6)` |
 * | `{"a": 1}` | reads as a `Map`; to write one, a `Map` or `map({a: 1})` |
 * | `Some(x)`, `None` | reads as `x`, `null`; to write them, `some(x)`, `null` |
 * | `S`, `Next("x")`, `Leap(a: 1)` | `{variant: "S"}`, `{variant: "Next", args: ["x"]}`, `{variant: "Leap", fields: {a: 1}}`; to write, the same or `variant("Next", "x")` |
 *
 * Writing over something that's already there takes its kind: `set("speed", 7)` over `6.0` writes
 * `7.0`, an array over a tuple writes a tuple, a string over the enum variant `SW` a variant, and a
 * plain value over `Some(1)` or `None` writes `Some(...)`. The same goes for new list items, which
 * take after the items already in the list. Only a value with nothing to take after needs the
 * helpers (`float`, `tuple`, `some`, `variant`).
 */

/** The width new text is laid out to. */
export const WIDTH = 120;
const MAX_DEPTH = 128; // as in the ron crate

// ------------------------------------------------------------------------------------------------
// Errors
// ------------------------------------------------------------------------------------------------

/** A RON file that can't be read. `line` and `column` count from 1. */
export class RonError extends Error {
  constructor(message, text = "", offset = 0) {
    const before = text.slice(0, offset);
    const line = before.split("\n").length;
    const column = offset - (before.lastIndexOf("\n") + 1) + 1;
    super(`line ${line}, column ${column}: ${message}`);
    this.name = "RonError";
    this.reason = message;
    this.offset = offset;
    this.line = line;
    this.column = column;
  }
}

// ------------------------------------------------------------------------------------------------
// Values to write
// ------------------------------------------------------------------------------------------------

/**
 * How a container is laid out when it's written new: "block" (an item per line), "inline" (one
 * line), "auto" (one line if it fits), or a function of the value that returns one of these.
 * @typedef {"block" | "inline" | "auto" | ((value: any) => "block" | "inline" | "auto")} Layout
 */

class RonFloat {
  constructor(value) {
    this.value = value;
  }
}
class RonChar {
  constructor(value) {
    this.value = value;
  }
}
class RonRaw {
  constructor(text) {
    this.text = text;
  }
}
class RonIdent {
  constructor(name) {
    this.name = name;
  }
}
class RonList {
  constructor(items, layout) {
    this.items = items;
    this.layout = layout;
  }
}
class RonTuple {
  constructor(items, name = null, layout = undefined) {
    this.items = items;
    this.name = name;
    this.layout = layout;
  }
}
class RonStruct {
  constructor(fields, name = null, layout = undefined) {
    this.fields = fields; // [name, value] pairs
    this.name = name;
    this.layout = layout;
  }
}
class RonMap {
  constructor(entries, layout) {
    this.entries = entries; // [key, value] pairs
    this.layout = layout;
  }
}

/** A number that keeps its decimal point: `float(6)` is written `6.0`. */
export const float = (value) => new RonFloat(Number(value));
/** A character: `'x'`. */
export const char = (value) => new RonChar(value);
/** RON text put in as it is. */
export const raw = (text) => new RonRaw(text);
/** `[a, b]`; a plain array does the same without a layout. @param {Layout} [layout] */
export const list = (items, layout) => new RonList([...items], layout);
/** `(a, b)` */
export const tuple = (...items) => new RonTuple(items);
/** `(a: 1)` or `Name(a: 1)`; a plain object does the same without a name or layout. Fields that are `undefined` are left out. */
export const struct = (fields, { name = null, layout } = {}) =>
  new RonStruct(pairs(fields).filter(([, v]) => v !== undefined), name, layout);
/** `{"a": 1}` from an object, a Map or pairs. @param {Layout} [layout] */
export const map = (entries, layout) => new RonMap(pairs(entries), layout);
/** `Some(value)` */
export const some = (value) => new RonTuple([value], "Some");
/**
 * An enum variant: `variant("Heal")`, `variant("Give", "knife", 1)`; with named fields,
 * `variant("Leap", { fields: { power: 2 } })`.
 */
export const variant = (name, ...args) => {
  if (args.length === 1 && isPlain(args[0]) && isPlain(args[0].fields) && Object.keys(args[0]).length === 1) {
    return new RonStruct(pairs(args[0].fields), name);
  }
  return args.length ? new RonTuple(args, name) : new RonIdent(name);
};

function pairs(source) {
  if (source instanceof Map) return [...source.entries()];
  if (Array.isArray(source)) return source.map(([k, v]) => [k, v]);
  return Object.entries(source);
}

function isPlain(value) {
  if (typeof value !== "object" || value === null) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/** Turns plain JavaScript into one of the classes above (or a string, number, bigint, boolean). */
function normalize(value) {
  if (value === null || value === undefined) return new RonIdent("None");
  if (typeof value !== "object") return value;
  if (value instanceof RonNode) return new RonRaw(writeNode(value));
  if (Array.isArray(value)) return Object.assign(new RonList([...value]), { loose: true });
  if (value instanceof Map) return new RonMap(pairs(value));
  if (isPlain(value)) {
    if (typeof value.variant === "string" && Object.keys(value).every((k) => ["variant", "args", "fields"].includes(k))) {
      if (value.fields) return new RonStruct(pairs(value.fields), value.variant);
      return value.args?.length ? new RonTuple([...value.args], value.variant) : new RonIdent(value.variant);
    }
    return new RonStruct(pairs(value).filter(([, v]) => v !== undefined));
  }
  return value;
}

// ------------------------------------------------------------------------------------------------
// Numbers and strings
// ------------------------------------------------------------------------------------------------

/**
 * A number as short text, without the noise of floating point: 0.1 + 0.2 is "0.3". The game keeps
 * 32-bit floats, so 7 digits are all it can use.
 */
export function formatNumber(value) {
  if (typeof value === "bigint") return value.toString();
  if (Number.isNaN(value)) return "NaN";
  if (!Number.isFinite(value)) return value > 0 ? "inf" : "-inf";
  if (Number.isInteger(value)) return Math.abs(value) < 1e21 ? String(value + 0 || 0) : BigInt(value).toString();
  const digits = Math.max(7, Math.trunc(Math.abs(value)).toString().length + 3);
  const rounded = Number(Number(value.toPrecision(Math.min(digits, 17))).toFixed(6));
  return String(rounded || 0); // -0 is just 0
}

/** The same, always with a decimal point: 6 is "6.0". */
export function formatFloat(value) {
  const text = formatNumber(value);
  return /^-?\d+$/.test(text) ? `${text}.0` : text;
}

/** A string as RON writes it, with quotes. */
export function formatString(text) {
  let out = '"';
  for (const c of String(text)) {
    const code = c.codePointAt(0);
    if (c === '"') out += '\\"';
    else if (c === "\\") out += "\\\\";
    else if (c === "\n") out += "\\n";
    else if (c === "\r") out += "\\r";
    else if (c === "\t") out += "\\t";
    else if (code < 0x20 || code === 0x7f || (code >= 0x80 && code < 0xa0)) out += `\\u{${code.toString(16)}}`;
    // Half of a surrogate pair can't be saved as UTF-8.
    else if (code >= 0xd800 && code <= 0xdfff) out += "\\u{fffd}";
    else out += c;
  }
  return `${out}"`;
}

const IDENT = /^[\p{XID_Start}_]\p{XID_Continue}*$/u;

function formatIdent(name) {
  if (IDENT.test(name)) return name;
  if (/^[\p{XID_Continue}.+-]+$/u.test(name)) return `r#${name}`;
  throw new TypeError(`${JSON.stringify(name)} can't be a name in RON`);
}

// ------------------------------------------------------------------------------------------------
// The document tree
// ------------------------------------------------------------------------------------------------

/**
 * A value in a document. `kind` is one of:
 * - "string", "char", "bool", "int", "float", "bytes": `value`, and `raw` as written;
 * - "ident": a variant without content, such as `SW` or `None`: `name`;
 * - "struct" (fields by name), "tuple", "list", "map": `entries`, and for the first two a `name`
 *   if they are an enum variant's (`Menu(...)`).
 */
class RonNode {
  constructor(kind) {
    this.kind = kind;
  }
  get isContainer() {
    return this.entries !== undefined;
  }
}

/** One item of a container, with the text around it: `lead key colon value gap , after`. */
class Entry {
  constructor(value) {
    /** Spaces, line breaks and comments before it. */
    this.lead = "";
    /** A struct field's name as written, or a map entry's key node. */
    this.key = null;
    /** From the key to the value: `: `. */
    this.colon = "";
    this.value = value;
    /** Between the value and its comma. */
    this.gap = "";
    this.comma = false;
    /** A comment after it on the same line. */
    this.after = "";
  }
  get name() {
    if (this.key === null) return null;
    if (typeof this.key === "string") return this.key.replace(/^r#/, "");
    return this.key.kind === "string" || this.key.kind === "char" ? this.key.value : writeNode(this.key);
  }
}

const OPEN = { struct: "(", tuple: "(", list: "[", map: "{" };
const CLOSE = { struct: ")", tuple: ")", list: "]", map: "}" };

function container(kind, name = null) {
  const node = new RonNode(kind);
  node.name = name;
  /** Between a variant's name and its bracket. */
  node.nameGap = "";
  /** A comment after the opening bracket, on its line. */
  node.head = "";
  node.entries = [];
  /** Before the closing bracket. */
  node.tail = "";
  return node;
}

function writeNode(node) {
  if (!node.isContainer) return node.kind === "ident" ? node.raw : node.raw;
  let out = node.name === null ? "" : node.name + node.nameGap;
  out += OPEN[node.kind] + node.head;
  for (const entry of node.entries) out += writeEntry(entry);
  return out + node.tail + CLOSE[node.kind];
}

function writeEntry(entry) {
  const key = entry.key === null ? "" : typeof entry.key === "string" ? entry.key : writeNode(entry.key);
  return entry.lead + key + entry.colon + writeNode(entry.value) + entry.gap + (entry.comma ? "," : "") + entry.after;
}

// ------------------------------------------------------------------------------------------------
// Reading
// ------------------------------------------------------------------------------------------------

const SPACE = /[ \t\n\r\v\f\u0085\u200e\u200f\u2028\u2029]+/y;
const NAME = /(?:r#[\p{XID_Continue}.+-]+|[\p{XID_Start}_]\p{XID_Continue}*)/uy;
const RADIX = /[+-]?0(?:x[0-9a-fA-F][0-9a-fA-F_]*|b[01][01_]*|o[0-7][0-7_]*)/y;
const DECIMAL = /[+-]?(?:\d[\d_]*(?:\.[\d_]*)?|\.\d[\d_]*)(?:[eE][+-]?\d[\d_]*)?/y;
const INT_SUFFIX = /[iu](?:8|16|32|64|128)(?!\p{XID_Continue})/uy;
const FLOAT_SUFFIX = /f(?:32|64)(?!\p{XID_Continue})/uy;
const SPECIAL_FLOAT = /[+-]?(?:inf|NaN)(?:f32|f64)?(?!\p{XID_Continue})/uy;
const NAME_PART = /\p{XID_Continue}/uy;

class Parser {
  constructor(text) {
    this.text = text;
    this.pos = 0;
    this.depth = 0;
  }

  fail(message, at = this.pos) {
    throw new RonError(message, this.text, at);
  }

  match(regex) {
    regex.lastIndex = this.pos;
    const found = regex.exec(this.text);
    if (!found) return null;
    this.pos = regex.lastIndex;
    return found[0];
  }

  /** What's at the cursor, for messages. */
  here() {
    if (this.pos >= this.text.length) return "the end of the file";
    return JSON.stringify(this.text.slice(this.pos, this.pos + 12).split("\n")[0] || "a line break");
  }

  /** Spaces and comments, as written. */
  trivia() {
    const start = this.pos;
    for (;;) {
      this.match(SPACE);
      if (this.text.startsWith("//", this.pos)) {
        const end = this.text.indexOf("\n", this.pos);
        this.pos = end < 0 ? this.text.length : end;
      } else if (this.text.startsWith("/*", this.pos)) {
        this.blockComment();
      } else {
        return this.text.slice(start, this.pos);
      }
    }
  }

  blockComment() {
    const start = this.pos;
    let depth = 0;
    do {
      if (this.pos >= this.text.length) this.fail("this /* comment never ends with */", start);
      if (this.text.startsWith("/*", this.pos)) {
        depth++;
        this.pos += 2;
      } else if (this.text.startsWith("*/", this.pos)) {
        depth--;
        this.pos += 2;
      } else {
        this.pos++;
      }
    } while (depth > 0);
  }

  /**
   * Trivia after a comma or an opening bracket, split into a comment that belongs to what's before
   * it (on the same line, with the line ending after it) and the rest.
   */
  splitTrivia() {
    const all = this.trivia();
    const lineEnd = endOfFirstLine(all);
    const same = lineEnd < 0 ? "" : all.slice(0, lineEnd);
    return hasComment(same) ? [same, all.slice(lineEnd)] : ["", all];
  }

  document() {
    let prolog = "";
    if (this.text.startsWith("\ufeff")) {
      this.pos = 1;
      prolog = "\ufeff";
    }
    prolog += this.trivia();
    while (this.text[this.pos] === "#") {
      const start = this.pos;
      this.attribute();
      prolog += this.text.slice(start, this.pos) + this.trivia();
    }
    if (this.pos >= this.text.length) this.fail("the file is empty");
    const root = this.value();
    const epilog = this.trivia();
    if (this.pos < this.text.length) this.fail(`expected the end of the file, but found ${this.here()}`);
    return { prolog, root, epilog };
  }

  /** `#![enable(...)]`, `#![type = "..."]` and `#![schema = "..."]`. */
  attribute() {
    const expect = (what) => {
      this.trivia();
      if (!this.text.startsWith(what, this.pos)) this.fail(`expected ${JSON.stringify(what)}, but found ${this.here()}`);
      this.pos += what.length;
    };
    expect("#");
    expect("!");
    expect("[");
    this.trivia();
    const at = this.pos;
    const name = this.match(NAME);
    if (name === "enable") {
      expect("(");
      this.trivia();
      while (this.match(NAME)) {
        this.trivia();
        if (this.text[this.pos] !== ",") break;
        this.pos++;
        this.trivia();
      }
      expect(")");
    } else if (name === "type" || name === "schema") {
      expect("=");
      this.trivia();
      if (!'"r'.includes(this.text[this.pos])) this.fail("expected a string");
      this.string();
    } else {
      this.fail("only #![enable(...)], #![type = ...] and #![schema = ...] are known here", at);
    }
    expect("]");
  }

  value() {
    const start = this.pos;
    const text = this.text;
    const c = text[start];
    if (c === undefined) this.fail("expected a value, but the file ends here");
    if (c === '"' || /^r#*"/.test(text.slice(start, start + 260))) return this.string();
    if (/^b(?:"|r#*")/.test(text.slice(start, start + 260))) return this.bytes();
    if (c === "'") return this.char("char");
    if (text.startsWith("b'", start)) return this.byte();
    if (c === "[" || c === "{" || c === "(") return this.container(null, "");
    const number = this.number();
    if (number) return number;
    const name = this.match(NAME);
    if (name === null) this.fail(`expected a value, but found ${this.here()}`);
    if (name === "true" || name === "false") return this.scalar("bool", start, name === "true");
    const end = this.pos;
    const gap = this.trivia();
    if (text[this.pos] === "(") return this.container(name, gap);
    this.pos = end;
    const node = new RonNode("ident");
    node.name = name.replace(/^r#/, "");
    node.raw = name;
    return node;
  }

  scalar(kind, start, value) {
    const node = new RonNode(kind);
    node.raw = this.text.slice(start, this.pos);
    node.value = value;
    return node;
  }

  number() {
    const start = this.pos;
    const special = this.match(SPECIAL_FLOAT);
    if (special) {
      const value = special.includes("NaN") ? NaN : special.startsWith("-") ? -Infinity : Infinity;
      return this.scalar("float", start, value);
    }
    const based = this.match(RADIX);
    if (based) {
      this.match(INT_SUFFIX);
      this.endOfWord(start);
      const digits = based.replace(/^[+-]/, "").replaceAll("_", "");
      return this.scalar("int", start, toSafe(BigInt(digits) * (based.startsWith("-") ? -1n : 1n)));
    }
    const decimal = this.match(DECIMAL);
    if (!decimal) return null;
    const isInt = /^[+-]?[\d_]+$/.test(decimal);
    const suffix = (isInt && this.match(INT_SUFFIX)) || this.match(FLOAT_SUFFIX);
    this.endOfWord(start);
    const plain = decimal.replaceAll("_", "").replace(/^\+/, "");
    if (isInt && !suffix?.startsWith("f")) return this.scalar("int", start, toSafe(BigInt(plain)));
    return this.scalar("float", start, Number(plain));
  }

  /** Numbers must stop where a word stops: `12abc` is a mistake. */
  endOfWord(start) {
    if (this.match(NAME_PART)) this.fail("this isn't a number", start);
  }

  string() {
    const start = this.pos;
    if (this.text[start] === "r") return this.scalar("string", start, this.rawString(1));
    this.pos++;
    return this.scalar("string", start, this.escaped('"', start));
  }

  /** A raw string's content; the cursor is `prefix` characters before its first # or quote. */
  rawString(prefix) {
    const start = this.pos;
    this.pos += prefix;
    let hashes = "";
    while (this.text[this.pos] === "#") {
      hashes += "#";
      this.pos++;
    }
    this.pos++; // the quote
    const end = this.text.indexOf(`"${hashes}`, this.pos);
    if (end < 0) this.fail(`this string never ends with "${hashes}`, start);
    const value = this.text.slice(this.pos, end);
    this.pos = end + 1 + hashes.length;
    return value;
  }

  bytes() {
    const start = this.pos;
    if (this.text[start + 1] === "r") return this.scalar("bytes", start, this.rawString(2));
    this.pos += 2;
    return this.scalar("bytes", start, this.escaped('"', start));
  }

  char(kind) {
    const start = this.pos;
    this.pos++;
    const code = this.text.codePointAt(this.pos);
    if (code === undefined) this.fail("this character never ends with '", start);
    let value;
    if (this.text[this.pos] === "\\") value = this.escape();
    else {
      value = String.fromCodePoint(code);
      this.pos += value.length;
    }
    if (this.text[this.pos] !== "'") this.fail("a character in '...' must be just one", start);
    this.pos++;
    return this.scalar(kind, start, value);
  }

  byte() {
    const start = this.pos;
    this.pos++;
    const node = this.char("int");
    node.raw = this.text.slice(start, this.pos);
    node.value = node.value.codePointAt(0);
    return node;
  }

  escaped(quote, start) {
    let out = "";
    for (;;) {
      const c = this.text[this.pos];
      if (c === undefined) this.fail('this string never ends with "', start);
      if (c === quote) {
        this.pos++;
        return out;
      }
      if (c === "\\") out += this.escape();
      else {
        out += c;
        this.pos++;
      }
    }
  }

  escape() {
    const start = this.pos;
    const c = this.text[start + 1];
    this.pos += 2;
    const simple = { n: "\n", r: "\r", t: "\t", 0: "\0", "\\": "\\", '"': '"', "'": "'" }[c];
    if (simple !== undefined) return simple;
    if (c === "x") {
      // One byte, or several that make up one UTF-8 character: \xc3\xa9.
      const bytes = [];
      this.pos = start;
      const hex = /\\x([0-9a-fA-F]{2})/y;
      for (let i = 0; i < 4 && this.match(hex); i++) {
        bytes.push(parseInt(this.text.slice(this.pos - 2, this.pos), 16));
        if (i === 0 && bytes[0] < 0x80) return String.fromCharCode(bytes[0]);
        try {
          return new TextDecoder("utf-8", { fatal: true }).decode(new Uint8Array(bytes));
        } catch {
          // Not a whole character yet.
        }
      }
      this.fail("this \\x isn't a character", start);
    }
    if (c === "u") {
      const digits = this.match(/\{([0-9a-fA-F]{1,6})\}/y);
      const code = digits ? parseInt(digits.slice(1, -1), 16) : NaN;
      if (digits && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff)) return String.fromCodePoint(code);
      this.fail("this \\u isn't a character (write \\u{e9})", start);
    }
    return this.fail(`\\${c ?? ""} means nothing in a string (write \\\\ for a backslash)`, start);
  }

  container(name, nameGap) {
    if (++this.depth > MAX_DEPTH) this.fail("this is nested too deeply");
    const start = this.pos;
    const bracket = this.text[start];
    this.pos++;
    const node = container({ "(": "tuple", "[": "list", "{": "map" }[bracket], name);
    node.nameGap = nameGap;
    let lead;
    [node.head, lead] = this.splitTrivia();
    if (bracket === "(" && this.atField()) node.kind = "struct";
    const close = CLOSE[node.kind];
    for (;;) {
      if (this.text[this.pos] === close) {
        this.pos++;
        node.tail = lead;
        this.depth--;
        return node;
      }
      if (this.pos >= this.text.length) this.fail(`this ${bracket} is never closed with ${close}`, start);
      const entry = new Entry(null);
      entry.lead = lead;
      if (node.kind === "struct") this.fieldName(entry, node);
      if (node.kind === "map") this.mapKey(entry, node);
      entry.value = this.value();
      const end = this.pos;
      const gap = this.trivia();
      if (this.text[this.pos] === ",") {
        this.pos++;
        entry.gap = gap;
        entry.comma = true;
        [entry.after, lead] = this.splitTrivia();
      } else {
        // The last one, without a comma.
        this.pos = end;
        [entry.after, lead] = this.splitTrivia();
        if (this.text[this.pos] !== close) {
          this.fail(
            this.pos >= this.text.length
              ? `this ${bracket} is never closed with ${close}`
              : `expected "," or ${JSON.stringify(close)}, but found ${this.here()}`,
            this.pos >= this.text.length ? start : this.pos,
          );
        }
      }
      node.entries.push(entry);
    }
  }

  /** Whether a `name:` starts here, which makes the brackets a struct. */
  atField() {
    const start = this.pos;
    const isField = this.match(NAME) !== null && (this.trivia(), this.text[this.pos] === ":");
    this.pos = start;
    return isField;
  }

  fieldName(entry, node) {
    const start = this.pos;
    entry.key = this.match(NAME);
    if (entry.key === null) this.fail(`expected a field's name, but found ${this.here()}`);
    this.colon(entry, "a field's name");
    if (node.entries.some((e) => e.name === entry.name)) this.fail(`the field ${entry.name} is here twice`, start);
  }

  mapKey(entry) {
    entry.key = this.value();
    this.colon(entry, "a key");
  }

  colon(entry, after) {
    const start = this.pos;
    this.trivia();
    if (this.text[this.pos] !== ":") this.fail(`expected ":" after ${after}, but found ${this.here()}`);
    this.pos++;
    this.trivia();
    entry.colon = this.text.slice(start, this.pos);
  }
}

function toSafe(big) {
  return big >= BigInt(Number.MIN_SAFE_INTEGER) && big <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(big) : big;
}

// ------------------------------------------------------------------------------------------------
// Spaces and comments
// ------------------------------------------------------------------------------------------------

/** `text` (only spaces and comments) in pieces: "space", "line" (`// ...`) or "block". */
function triviaPieces(text) {
  const pieces = [];
  let pos = 0;
  while (pos < text.length) {
    const start = pos;
    if (text.startsWith("//", pos)) {
      const end = text.indexOf("\n", pos);
      pos = end < 0 ? text.length : end;
      pieces.push({ type: "line", text: text.slice(start, pos) });
    } else if (text.startsWith("/*", pos)) {
      let depth = 0;
      do {
        if (text.startsWith("/*", pos)) (depth++, (pos += 2));
        else if (text.startsWith("*/", pos)) (depth--, (pos += 2));
        else pos++;
      } while (depth > 0 && pos < text.length);
      pieces.push({ type: "block", text: text.slice(start, pos) });
    } else {
      while (pos < text.length && !text.startsWith("//", pos) && !text.startsWith("/*", pos)) pos++;
      pieces.push({ type: "space", text: text.slice(start, pos) });
    }
  }
  return pieces;
}

const hasComment = (trivia) => trivia.includes("//") || trivia.includes("/*");
const endsInLineComment = (trivia) => triviaPieces(trivia).at(-1)?.type === "line";

/** Where the first line of `trivia` ends (a line break inside a block comment doesn't count), or -1. */
function endOfFirstLine(trivia) {
  let at = 0;
  for (const piece of triviaPieces(trivia)) {
    const line = piece.type === "space" ? piece.text.indexOf("\n") : -1;
    if (line >= 0) return at + line - (piece.text[line - 1] === "\r" ? 1 : 0);
    at += piece.text.length;
  }
  return -1;
}

/** The spaces an entry's line starts with, or null if it doesn't start a line. */
function indentOf(lead) {
  const at = lead.lastIndexOf("\n");
  return at < 0 ? null : /^[ \t]*/.exec(lead.slice(at + 1))[0];
}

/**
 * Splits the text before an entry in what belongs to other things (a heading with an empty line
 * after it, empty lines) and what's the entry's own: the comments right above it.
 */
function splitLead(lead) {
  const pieces = triviaPieces(lead);
  let own = "";
  while (pieces.length) {
    const piece = pieces.pop();
    if (piece.type === "space" && (piece.text.match(/\n/g) ?? []).length > 1) {
      // An empty line: what's before it isn't about this entry.
      const at = piece.text.lastIndexOf("\n");
      const cut = piece.text[at - 1] === "\r" ? at - 1 : at;
      const rest = pieces.map((p) => p.text).join("") + piece.text.slice(0, cut);
      return [rest, piece.text.slice(cut) + own];
    }
    own = piece.text + own;
  }
  return ["", own];
}

function readComment(trivia) {
  const lines = [];
  for (const piece of triviaPieces(trivia)) {
    if (piece.type === "line") lines.push(piece.text.replace(/^\/\/ ?/, "").trimEnd());
    if (piece.type === "block") {
      const inside = piece.text.slice(2, -2).trim();
      lines.push(...inside.split("\n").map((l) => l.trim().replace(/^\* ?/, "")));
    }
  }
  return lines.join("\n");
}

function commentLines(text, indent) {
  return text
    .split(/\r?\n/)
    .map((line) => `${indent}//${line.trim() ? ` ${line.trimEnd()}` : ""}\n`)
    .join("");
}

// ------------------------------------------------------------------------------------------------
// Laying out new text
// ------------------------------------------------------------------------------------------------

const isMultiline = (node) =>
  node.isContainer && (node.entries.some((e) => e.lead.includes("\n")) || node.tail.includes("\n") || node.head !== "");
const spansLines = (node) => writeNode(node).includes("\n");

/** Fits a plain value to the kind of the value it replaces or takes after (see the module's notes). */
function fit(value, like) {
  const v = normalize(value);
  if (!like) return v;
  const isNone = v instanceof RonIdent && v.name === "None";
  const isSome = (v instanceof RonTuple && v.name === "Some") || (v instanceof RonRaw && /^(Some\b|None$)/.test(v.text));
  if (((like.kind === "tuple" && like.name === "Some") || (like.kind === "ident" && like.name === "None")) && !isNone && !isSome) {
    return new RonTuple([value], "Some");
  }
  if (typeof v === "number" && like.kind === "float") return new RonFloat(v);
  if (typeof v === "string" && like.kind === "char" && [...v].length === 1) return new RonChar(v);
  if (typeof v === "string" && like.kind === "ident" && IDENT.test(v)) return new RonIdent(v);
  if (v instanceof RonList && v.loose && like.kind === "tuple") return new RonTuple(v.items, like.name);
  if (v instanceof RonStruct && v.name === null && like.kind === "map") return new RonMap(v.fields, v.layout);
  return v;
}

/** The values a container holds, as `[key text, value, key]`, with `like`'s matching nodes. */
function contents(v, like) {
  const same = (kind) => (like?.kind === kind && like.isContainer ? like : null);
  if (v instanceof RonList) {
    const item = same("list")?.entries[0]?.value;
    return v.items.map((x) => ["", x, item]);
  }
  if (v instanceof RonTuple) {
    const items = same("tuple")?.name === v.name ? like.entries : [];
    return v.items.map((x, i) => ["", x, items[i]?.value]);
  }
  if (v instanceof RonStruct) {
    const fields = same("struct")?.entries ?? [];
    return v.fields
      .filter(([, x]) => x !== undefined)
      .map(([k, x]) => [`${formatIdent(k)}: `, x, fields.find((e) => e.name === k)?.value]);
  }
  const item = same("map")?.entries[0]?.value;
  return v.entries.map(([k, x]) => [`${print(k, { indent: "", column: 0 })}: `, x, item]);
}

const BRACKETS = [
  [RonList, "[", "]"],
  [RonTuple, "(", ")"],
  [RonStruct, "(", ")"],
  [RonMap, "{", "}"],
];

const isContainerValue = (v) => BRACKETS.some(([type]) => v instanceof type);

/** `Some((...))`, `Menu([...])`: the wrapper's one container, around which it stays closed; else null. */
function wrapped(v, items) {
  if (!(v instanceof RonTuple) || items.length !== 1) return null;
  const only = fit(items[0][1], items[0][2]);
  return isContainerValue(only) ? only : null;
}

/** The layout a container asks for: its own, else an item per line for maps and lists of several structs. */
function preferredLayout(v, items, fallback) {
  const own = v.layout ?? fallback;
  const asked = typeof own === "function" ? own(v.items ?? v.fields ?? v.entries) : own;
  if (asked) return asked;
  if (v instanceof RonMap) return "block";
  if (v instanceof RonList && items.length > 1 && items.every(([, x, l]) => fit(x, l) instanceof RonStruct)) return "block";
  return undefined;
}

/** Whether something in it asks for lines of its own, so it can't be on one line either. */
function wantsLines(value, like, fallback) {
  const v = fit(value, like);
  if (!isContainerValue(v)) return false;
  const items = contents(v, like);
  if (!items.length) return false;
  if (wrapped(v, items)) return wantsLines(items[0][1], items[0][2], v.layout ?? fallback);
  return preferredLayout(v, items, fallback) === "block" || items.some(([, x, l]) => wantsLines(x, l));
}

/**
 * Text for a new value.
 * @param {object} o
 * @param {string} o.indent the indentation of the line it's on
 * @param {number} o.column where on that line it starts
 * @param {string} [o.unit] one step of indentation
 * @param {RonNode} [o.like] a node to take kinds and layout from
 * @param {"block" | "inline" | "auto"} [o.mode] how it must be laid out, whatever it or `like` say
 * @param {Layout} [o.layout] how, if it doesn't say itself
 */
function print(value, { indent, column, unit = "    ", like, mode, layout }) {
  const v = fit(value, like);
  if (typeof v === "string") return formatString(v);
  if (typeof v === "boolean") return String(v);
  if (typeof v === "number") return formatNumber(v);
  if (typeof v === "bigint") return v.toString();
  if (v instanceof RonFloat) return formatFloat(v.value);
  if (v instanceof RonIdent) return formatIdent(v.name);
  if (v instanceof RonRaw) return v.text;
  if (v instanceof RonChar) return v.value === "'" ? "'\\''" : `'${formatString(v.value).slice(1, -1).replace('\\"', '"')}'`;
  const [, open, close] = BRACKETS.find(([type]) => v instanceof type) ?? [];
  if (!open) throw new TypeError(`can't write ${Object.prototype.toString.call(v)} as RON`);

  const start = (v.name ? formatIdent(v.name) : "") + open;
  const items = contents(v, like);
  if (!items.length) return start + close;
  if (wrapped(v, items)) {
    const [, item, itemLike] = items[0];
    const inside = { indent, column: column + start.length, unit, like: itemLike, mode, layout: v.layout ?? layout };
    return start + print(item, inside) + close;
  }

  const oneLine = () =>
    start + items.map(([key, x, l]) => key + print(x, { indent, column: 0, unit, like: l, mode: "inline" })).join(", ") + close;
  if (mode === "inline") return oneLine();
  let how = mode === "block" ? "block" : preferredLayout(v, items, layout);
  if (!how && !mode && like && like.isContainer && isMultiline(like)) how = "block";
  if (how === "inline") return oneLine();
  if (how !== "block" && !items.some(([, x, l]) => wantsLines(x, l))) {
    const line = oneLine();
    if (column + line.length + 1 <= WIDTH) return line; // one more for the comma after it
  }
  const inside = indent + unit;
  const lines = items.map(
    ([key, x, l]) => `${inside}${key}${print(x, { indent: inside, column: inside.length + key.length, unit, like: l })},\n`,
  );
  return `${start}\n${lines.join("")}${indent}${close}`;
}

/**
 * A new file's text: the outermost brackets always on lines of their own, everything else on one
 * line if it fits in {@link WIDTH} columns, with trailing commas.
 * @param {any} value
 * @param {{header?: string}} [options] `header`: a comment above it
 * @returns {string}
 */
export function format(value, { header = "" } = {}) {
  return `${header ? commentLines(header, "") : ""}${print(value, { indent: "", column: 0, mode: "block" })}\n`;
}

// ------------------------------------------------------------------------------------------------
// Plain values out
// ------------------------------------------------------------------------------------------------

/** A node (or document) as plain JavaScript; see the table at the top. */
export function toJS(node) {
  if (node instanceof RonDoc) return toJS(node.root);
  switch (node.kind) {
    case "ident":
      return node.name === "None" ? null : { variant: node.name };
    case "list":
      return node.entries.map((e) => toJS(e.value));
    case "map":
      return new Map(node.entries.map((e) => [e.key.kind === "string" ? e.key.value : toJS(e.key), toJS(e.value)]));
    case "tuple": {
      const items = node.entries.map((e) => toJS(e.value));
      if (node.name === "Some" && items.length === 1) return items[0];
      return node.name === null ? items : { variant: node.name, args: items };
    }
    case "struct": {
      const fields = {};
      for (const e of node.entries) {
        Object.defineProperty(fields, e.name, { value: toJS(e.value), enumerable: true, writable: true, configurable: true });
      }
      return node.name === null ? fields : { variant: node.name, fields };
    }
    default:
      return node.value;
  }
}

/** A new node from plain JavaScript. */
export function fromJS(value) {
  return new Parser(print(value, { indent: "", column: 0 })).value();
}

/** Whether a node already says `value` (already fitted to it). */
function says(node, v) {
  if (v instanceof RonRaw) return writeNode(node) === v.text;
  if (typeof v === "string") return node.kind === "string" && node.value === v;
  if (typeof v === "boolean") return node.kind === "bool" && node.value === v;
  if (typeof v === "number" || typeof v === "bigint" || v instanceof RonFloat) {
    const n = v instanceof RonFloat ? v.value : v;
    return (node.kind === "int" || node.kind === "float") && (Object.is(node.value, n) || node.value == n);
  }
  if (v instanceof RonChar) return node.kind === "char" && node.value === v.value;
  if (v instanceof RonIdent) return node.kind === "ident" && node.name === v.name;
  if (!node.isContainer) return false;
  const items = contents(v, node);
  if (v instanceof RonStruct) {
    if (!items.length) return node.entries.length === 0 && node.kind !== "list" && node.kind !== "map";
    return (
      node.kind === "struct" &&
      nameOf(node) === v.name &&
      node.entries.length === items.length &&
      v.fields.filter(([, x]) => x !== undefined).every(([k, x]) => {
        const entry = node.entries.find((e) => e.name === k);
        return entry && says(entry.value, fit(x, entry.value));
      })
    );
  }
  if (node.entries.length !== items.length) return false;
  if (v instanceof RonMap) {
    return node.kind === "map" && v.entries.every(([k, x], i) => {
      const entry = node.entries[i];
      return says(entry.key, fit(k, entry.key)) && says(entry.value, fit(x, entry.value));
    });
  }
  if (v instanceof RonTuple && (node.kind !== "tuple" || nameOf(node) !== v.name)) return false;
  if (v instanceof RonList && node.kind !== "list") return false;
  return v.items.every((x, i) => says(node.entries[i].value, fit(x, node.entries[i].value)));
}

const nameOf = (node) => (node.name === null ? null : node.name.replace(/^r#/, ""));

// ------------------------------------------------------------------------------------------------
// The document
// ------------------------------------------------------------------------------------------------

/** @typedef {string | (string | number)[]} Path */

/** A RON file that can be edited; from {@link parse}. */
export class RonDoc {
  constructor(text) {
    // Work with plain line breaks, and put the file's own back when writing.
    const breaks = text.match(/\n/g)?.length ?? 0;
    this.eol = breaks > 0 && breaks === (text.match(/\r\n/g)?.length ?? 0) ? "\r\n" : "\n";
    const { prolog, root, epilog } = new Parser(this.eol === "\r\n" ? text.replaceAll("\r\n", "\n") : text).document();
    this.prolog = prolog;
    this.epilog = epilog;
    /** @private The root is held like any other value, so it can be replaced the same way. */
    this.top = new Entry(root);
    const first = root.isContainer ? root.entries.find((e) => indentOf(e.lead)) : null;
    /** One step of indentation. */
    this.unit = first ? indentOf(first.lead) : "    ";
  }

  /** The outermost node. */
  get root() {
    return this.top.value;
  }

  toString() {
    const text = this.prolog + writeNode(this.root) + this.epilog;
    return this.eol === "\r\n" ? text.replaceAll("\n", "\r\n") : text;
  }

  /** The whole document as plain JavaScript. */
  toJS() {
    return toJS(this.root);
  }

  /** The comment above the outermost value. */
  get header() {
    return readComment(this.prolog);
  }
  set header(text) {
    if (text === this.header) return;
    const keep = this.prolog.replace(/^\ufeff/, "");
    const attributes = keep.match(/#!\[[^\n]*\]\n/g)?.join("") ?? "";
    this.prolog = (this.prolog.startsWith("\ufeff") ? "\ufeff" : "") + attributes + (text ? commentLines(text, "") : "");
  }

  // ---- finding things

  /**
   * The entry at `path`, the containers down to it, and the indentation of the line it's on.
   * @private
   */
  find(path, { missingLast = false } = {}) {
    const steps = toSteps(path);
    let entry = this.top;
    let indent = "";
    let parent = null;
    for (const [i, step] of steps.entries()) {
      parent = unwrapSome(entry.value);
      const index = parent.isContainer ? stepIndex(parent, step) : -1;
      if (index < 0) {
        if (missingLast && i === steps.length - 1 && parent.isContainer) return { entry: null, parent, indent, step };
        return null;
      }
      entry = parent.entries[index];
      indent = indentOf(entry.lead) ?? indent;
    }
    return { entry, parent, indent, step: steps.at(-1) };
  }

  /** The node at `path`, or null. @param {Path} path */
  node(path) {
    return this.find(path)?.entry.value ?? null;
  }

  /** Whether there is something at `path`. @param {Path} path */
  has(path) {
    return this.find(path) !== null;
  }

  /** The value at `path` as plain JavaScript, or undefined. @param {Path} path */
  get(path) {
    const node = this.node(path);
    return node ? toJS(node) : undefined;
  }

  /** The keys of the struct or map at `path`, or the indexes of a list. @param {Path} [path] */
  keys(path = []) {
    const node = this.node(path);
    const inner = node && unwrapSome(node);
    return inner?.isContainer ? inner.entries.map((e, i) => e.name ?? i) : [];
  }

  /** Line and column (from 1) of what's at `path`, or null. @param {Path} path */
  position(path) {
    const found = this.find(path);
    if (!found) return null;
    let text = this.prolog;
    const seek = (entry) => {
      if (entry === found.entry) {
        text += entry.lead;
        return true;
      }
      const node = entry.value;
      if (!node.isContainer) {
        text += writeEntry(entry);
        return false;
      }
      text += entry.lead + (entry.key === null ? "" : typeof entry.key === "string" ? entry.key : writeNode(entry.key));
      text += entry.colon + (node.name === null ? "" : node.name + node.nameGap) + OPEN[node.kind] + node.head;
      if (node.entries.some(seek)) return true;
      text += node.tail + CLOSE[node.kind] + entry.gap + (entry.comma ? "," : "") + entry.after;
      return false;
    };
    seek(this.top);
    return { line: text.split("\n").length, column: text.length - text.lastIndexOf("\n") };
  }

  // ---- changing things

  /**
   * Makes the value at `path` say `value`, changing as little text as possible: inside structs,
   * lists and maps only what differs. A struct field or map key that isn't there yet is added
   * (at the end, or where `order`, a list of field names, puts it).
   * @param {Path} path
   * @param {any} value
   * @param {{order?: string[], layout?: Layout}} [options]
   */
  set(path, value, options = {}) {
    const found = this.find(path, { missingLast: true });
    if (!found) throw new RangeError(`nothing at ${showPath(path)}`);
    if (found.entry) this.sync(found.entry, value, found.indent);
    else this.addField(found, value, options);
    return this;
  }

  /**
   * Like `set`, but lays the value out anew, as for a new file; comments inside it are lost.
   * @param {Path} path
   */
  replace(path, value) {
    const found = this.find(path);
    if (!found) throw new RangeError(`nothing at ${showPath(path)}`);
    const { entry } = found;
    const text = `${this.unit}${entry.name ?? ""}: `;
    entry.value = this.build(fit(value, entry.value), { indent: indentOf(entry.lead) ?? found.indent, column: found.indent.length + text.length });
    return this;
  }

  /** @private */
  addField({ parent, indent, step }, value, { order, layout }) {
    if (parent.kind === "list" || (parent.kind === "tuple" && (parent.entries.length || typeof step === "number"))) {
      throw new RangeError(`no item ${step} to set; use insert`);
    }
    // `()` is also how a struct with only default values is written.
    if (parent.kind === "tuple") parent.kind = "struct";
    let at = parent.entries.length;
    if (order?.includes(step)) {
      const before = new Set(order.slice(0, order.indexOf(step)));
      at = parent.entries.findLastIndex((e) => before.has(e.name)) + 1;
    }
    this.arrange(parent, [...parent.entries.slice(0, at), { key: step, value, layout }, ...parent.entries.slice(at)], indent);
  }

  /**
   * Puts a new item into a list (or tuple) at `index`, or a new entry into a map with `key`. It's
   * laid out like the items already there.
   * @param {Path} path the list's or map's path
   * @param {number} index where; `Infinity` or a negative number for the end
   * @param {any} value
   * @param {{key?: string, comment?: string, layout?: Layout}} [options] `comment`: a comment above
   *   it; `layout`: how the list itself is laid out if it was empty
   */
  insert(path, index, value, { key, comment, layout } = {}) {
    const [node, indent] = this.containerAt(path);
    if (node.kind === "map" && key === undefined) throw new TypeError("a new map entry needs a key");
    const at = index < 0 ? node.entries.length : Math.min(index, node.entries.length);
    const added = { key: key ?? null, value, comment };
    this.arrange(node, [...node.entries.slice(0, at), added, ...node.entries.slice(at)], indent, layout);
    return this;
  }

  /** Removes what's at `path`, with its own comments (right above it, or after it on its line). @param {Path} path */
  remove(path) {
    const found = this.find(path);
    if (!found?.parent) return false;
    this.arrange(found.parent, found.parent.entries.filter((e) => e !== found.entry), this.indentOfParent(path));
    return true;
  }

  /** Moves an item of a list, struct or map, with its comments. @param {Path} path the container's */
  move(path, from, to) {
    const [node, indent] = this.containerAt(path);
    const entries = [...node.entries];
    const [entry] = entries.splice(from, 1);
    if (!entry) throw new RangeError(`no item ${from}`);
    entries.splice(to, 0, entry);
    this.arrange(node, entries, indent);
    return this;
  }

  /** Renames the struct field or map key at `path`. @param {Path} path */
  rename(path, key) {
    const found = this.find(path);
    if (!found?.parent || found.entry.key === null) throw new RangeError(`nothing to rename at ${showPath(path)}`);
    if (found.entry.name === key) return this;
    if (found.parent.entries.some((e) => e.name === key)) throw new RangeError(`${key} is already there`);
    found.entry.key = typeof found.entry.key === "string" ? formatIdent(key) : fromJS(key);
    return this;
  }

  /**
   * Rebuilds a list or map from its own items and new ones, in one go. Each of `plan` is the index
   * of an item that's there now, or `{value, key?, comment?}` for a new one. Items not named go.
   * @param {Path} path
   * @param {(number | {value: any, key?: string, comment?: string})[]} plan
   * @param {{layout?: Layout}} [options] `layout`: how the list itself is laid out if it was empty
   */
  rearrange(path, plan, { layout } = {}) {
    const [node, indent] = this.containerAt(path);
    this.arrange(
      node,
      plan.map((p) => (typeof p === "number" ? node.entries[p] : { key: p.key ?? null, value: p.value, comment: p.comment })),
      indent,
      layout,
    );
    return this;
  }

  /** The comment lines right above what's at `path`, without their slashes; "" if none. @param {Path} path */
  comment(path) {
    const found = this.find(path);
    return found ? readComment(splitLead(found.entry.lead)[1]) : "";
  }

  /** The comment after what's at `path`, on its line. @param {Path} path */
  trailingComment(path) {
    const found = this.find(path);
    return found ? readComment(found.entry.after) : "";
  }

  /**
   * Sets the comment above what's at `path` ("" removes it). Only entries on lines of their own can
   * have one; returns whether it worked.
   * @param {Path} path
   */
  setComment(path, text) {
    const found = this.find(path);
    if (!found?.parent) return false;
    if (this.comment(path) === text) return true;
    const indent = indentOf(found.entry.lead);
    if (indent === null) return false;
    const [rest] = splitLead(found.entry.lead);
    found.entry.lead = `${rest}\n${text ? commentLines(text, indent) : ""}${indent}`;
    return true;
  }

  /** @private */
  containerAt(path) {
    const found = this.find(path);
    const node = found && unwrapSome(found.entry.value);
    if (!node?.isContainer) throw new RangeError(`no list or map at ${showPath(path)}`);
    return [node, found.indent];
  }

  /** @private */
  indentOfParent(path) {
    return this.find(toSteps(path).slice(0, -1)).indent;
  }

  /** @private Text for a new value, as a node. */
  build(value, options) {
    return new Parser(print(value, { unit: this.unit, ...options })).value();
  }

  /** @private Changes an entry's value to say `value`. */
  sync(entry, value, indent) {
    const node = entry.value;
    const v = fit(value, node);
    if (says(node, v)) return;
    const inner = indentOf(entry.lead) ?? indent;
    const sameStruct = v instanceof RonStruct && node.kind === "struct" && nameOf(node) === v.name;
    const sameTuple =
      v instanceof RonTuple && node.kind === "tuple" && nameOf(node) === v.name && node.entries.length === v.items.length;
    if (sameTuple) {
      node.entries.forEach((e, i) => this.sync(e, v.items[i], inner));
    } else if (sameStruct && v.fields.length) {
      const wanted = new Map(v.fields.filter(([, x]) => x !== undefined));
      const kept = node.entries.filter((e) => wanted.has(e.name));
      for (const e of kept) this.sync(e, wanted.get(e.name), inner);
      const added = [...wanted].filter(([k]) => !kept.some((e) => e.name === k)).map(([key, x]) => ({ key, value: x }));
      this.arrange(node, [...kept, ...added], inner);
    } else if (v instanceof RonList && node.kind === "list" && node.entries.length && v.items.length) {
      const pairsOf = align(node.entries, v.items, (e, x) => says(e.value, fit(x, e.value)));
      const plan = v.items.map((x, i) => {
        const e = pairsOf[i] === null ? null : node.entries[pairsOf[i]];
        if (e) this.sync(e, x, inner);
        return e ?? { key: null, value: x };
      });
      this.arrange(node, plan, inner);
    } else if (v instanceof RonMap && node.kind === "map" && node.entries.length && v.entries.length) {
      const plan = v.entries.map(([k, x]) => {
        const e = node.entries.find((old) => says(old.key, fit(k, old.key)));
        if (e) this.sync(e, x, inner);
        return e ?? { key: k, value: x };
      });
      this.arrange(node, plan, inner);
    } else {
      const column = inner.length + (entry.key === null ? 0 : entry.name.length + 4);
      const root = entry === this.top;
      entry.value = this.build(v, { indent: inner, column, like: node, mode: root ? "block" : undefined });
    }
  }

  /**
   * @private Gives a container new entries: a mix of its own ({@link Entry}) and new ones
   * (`{key, value, comment}`), fixing commas, line breaks and indentation around them.
   */
  arrange(node, plan, indent, layout) {
    const old = node.entries;
    if (plan.length === old.length && plan.every((e, i) => e === old[i])) return;
    if (!old.length && !hasComment(node.tail) && !node.head) {
      return this.fill(node, plan, indent, layout);
    }

    const multiline = isMultiline(node);
    const inside = old.map((e) => indentOf(e.lead)).findLast((i) => i !== null) ?? indent + this.unit;
    const spaced = old.length > 2 && old.slice(1).every((e) => /\n[ \t]*\n/.test(e.lead));
    const lastComma = old.length ? old.at(-1).comma : multiline;
    const first = old[0];
    const firstLead = first && !hasComment(first.lead) ? first.lead : "";

    // What a removed entry leaves: headings above it go to the next entry that stays.
    const keep = new Set(plan);
    let left = "";
    for (const entry of old) {
      if (!keep.has(entry)) {
        const [rest] = splitLead(entry.lead);
        if (hasComment(rest) || (rest && !left)) left += rest;
        continue;
      }
      if (left && (hasComment(left) || !/^\s*?\n[ \t]*\n/.test(entry.lead))) entry.lead = left + entry.lead;
      left = "";
    }
    if (hasComment(left)) node.tail = left + node.tail;

    const like = this.neighbour(node, old);
    node.entries = plan.map((item) => {
      if (item instanceof Entry) return item;
      const entry = new Entry(null);
      const isMap = node.kind === "map";
      if (item.key !== null && item.key !== undefined) {
        entry.key = isMap ? fromJS(item.key) : formatIdent(item.key);
        entry.colon = ": ";
      }
      const keyLength = entry.key === null ? 0 : (isMap ? writeNode(entry.key).length : entry.key.length) + 2;
      if (multiline) entry.lead = `${spaced ? "\n" : ""}\n${item.comment ? commentLines(item.comment, inside) : ""}${inside}`;
      entry.value = this.build(item.value, {
        indent: multiline ? inside : indent,
        column: inside.length + keyLength,
        layout: item.layout,
        ...(multiline ? (node.kind === "list" || isMap ? like : {}) : { ...like, mode: "inline" }),
      });
      return entry;
    });

    const entries = node.entries;
    if (!entries.length) {
      node.head = hasComment(node.head) ? node.head : "";
      node.tail = hasComment(node.tail) || node.head ? node.tail : "";
      return;
    }
    entries.forEach((entry, i) => {
      const last = i === entries.length - 1;
      if (!last) entry.comma = true;
      else if (entry !== old.at(-1)) entry.comma = lastComma;
      if (!multiline && !hasComment(entry.lead)) {
        if (i === 0) entry.lead = firstLead;
        else if (entry === first || !old.includes(entry)) entry.lead = " ";
      }
      if (multiline && i === 0 && !entry.lead.includes("\n")) entry.lead = `\n${inside}`;
      // Nothing may end up on the same line as a // comment.
      const before = i === 0 ? node.head : entries[i - 1].after || entries[i - 1].gap;
      if (endsInLineComment(before) && !entry.lead.includes("\n")) entry.lead = `\n${inside}`;
    });
    if (multiline && !node.tail.includes("\n")) node.tail = `\n${indent}`;
  }

  /** @private The first entries of an empty container. */
  fill(node, plan, indent, layout) {
    const fresh =
      node.kind === "list"
        ? list(plan.map((p) => p.value))
        : node.kind === "map"
          ? map(plan.map((p) => [p.key, p.value]))
          : node.kind === "tuple"
            ? new RonTuple(plan.map((p) => p.value), nameOf(node))
            : struct(plan.map((p) => [p.key, p.value]), { name: nameOf(node) });
    const wantsOwnLines = plan.some((p) => p.comment) ? "block" : undefined;
    const built = this.build(fresh, { indent, column: indent.length + 16, mode: wantsOwnLines, layout });
    node.entries = built.entries;
    node.tail = built.tail;
    plan.forEach((p, i) => {
      const lineIndent = indentOf(node.entries[i].lead);
      if (p.comment && lineIndent !== null) node.entries[i].lead = `\n${commentLines(p.comment, lineIndent)}${lineIndent}`;
    });
  }

  /** @private How the items already in a list or map are laid out: what a new one takes after. */
  neighbour(node, entries) {
    const model = entries.at(-1)?.value;
    if (!model) return {};
    if (node.kind !== "list" && node.kind !== "map") return {}; // fields don't take after each other
    const block = entries.findLast((e) => spansLines(e.value));
    if (!block || !isMultiline(node)) return { like: model, mode: "inline" };
    return { like: block.value, mode: entries.every((e) => spansLines(e.value)) ? "block" : "auto" };
  }
}

/** The value inside `Some(...)`, however deep. */
function unwrapSome(node) {
  while (node.kind === "tuple" && node.name === "Some" && node.entries.length === 1) node = node.entries[0].value;
  return node;
}

function toSteps(path) {
  if (Array.isArray(path)) return path;
  return path === "" ? [] : path.split(".").map((s) => (/^\d+$/.test(s) ? Number(s) : s));
}

const showPath = (path) => (Array.isArray(path) ? path.join(" > ") : path) || "the top";

function stepIndex(node, step) {
  if (node.kind === "struct" || node.kind === "map") {
    const byName = node.entries.findIndex((e) => e.name === String(step));
    if (byName >= 0 || node.kind === "map") return byName;
  }
  return typeof step === "number" && step < node.entries.length && step >= 0 ? step : -1;
}

/**
 * Which old item each new one is: the unchanged ones in order (a longest common subsequence), then
 * what's between them in pairs. Returns an old index or null for each new item.
 * @param {(old: any, item: any) => boolean} same
 * @returns {(number | null)[]}
 */
export function align(old, items, same) {
  const result = new Array(items.length).fill(null);
  let start = 0;
  while (start < old.length && start < items.length && same(old[start], items[start])) result[start] = start++;
  let endOld = old.length;
  let endNew = items.length;
  while (endOld > start && endNew > start && same(old[endOld - 1], items[endNew - 1])) result[--endNew] = --endOld;

  const rows = endOld - start;
  const cols = endNew - start;
  const matches = [];
  if (rows && cols && rows * cols <= 4_000_000) {
    const width = cols + 1;
    const length = new Uint32Array((rows + 1) * width);
    const equal = new Uint8Array(rows * cols);
    for (let r = rows - 1; r >= 0; r--) {
      for (let c = cols - 1; c >= 0; c--) {
        equal[r * cols + c] = same(old[start + r], items[start + c]) ? 1 : 0;
        length[r * width + c] = equal[r * cols + c]
          ? length[(r + 1) * width + c + 1] + 1
          : Math.max(length[(r + 1) * width + c], length[r * width + c + 1]);
      }
    }
    for (let r = 0, c = 0; r < rows && c < cols; ) {
      if (equal[r * cols + c]) matches.push([r++, c++]);
      else if (length[(r + 1) * width + c] >= length[r * width + c + 1]) r++;
      else c++;
    }
  }
  let r = 0;
  let c = 0;
  for (const [toRow, toCol] of [...matches, [rows, cols]]) {
    // Between two unchanged items: the changed ones, in pairs.
    while (r < toRow && c < toCol) result[start + c++] = start + r++;
    if (toRow < rows) result[start + toCol] = start + toRow;
    r = toRow + 1;
    c = toCol + 1;
  }
  return result;
}

/** Reads RON into a document that remembers its comments and layout. @returns {RonDoc} */
export function parse(text) {
  return new RonDoc(text);
}

/** Writes a document back. Unedited, that's byte for byte the text it was read from. */
export function stringify(doc) {
  return doc.toString();
}

/** Reads RON straight into plain JavaScript. */
export function read(text) {
  return new RonDoc(text).toJS();
}
