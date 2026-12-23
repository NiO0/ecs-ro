"""A small reader for the RON files the game uses (levels, sprites, frame lists, monsters).

Plain Python (no Blender), so it can be tested on its own. What it reads into:

- a struct ``(name: "Drops", hp: 10)`` is a dict, in file order;
- a tuple ``(1, 2)`` is a tuple, ``()`` an empty one;
- a list ``[...]`` is a list; a map ``{"idle": ...}`` is a dict;
- ``Some(x)`` is ``x`` and ``None`` is ``None``; ``true`` / ``false`` are bools;
- any other ``Name(...)`` is an :class:`Enum` (``Gltf("meadow.glb")`` → ``Enum("Gltf", "meadow.glb")``),
  and a bare name is an :class:`Ident` (``SW``, ``Talk``, ``Feet``).

Comments are kept for list entries, so a level opened in Blender and written back keeps its notes:
``// comment`` lines just before an entry are its ``"_note"``, and one after it on the same line
its ``"_trailing"`` (for struct entries; see :func:`loads`).
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Any


class Ident(str):
    """A bare identifier: an enum unit variant such as ``SW`` or ``Talk``."""

    def __repr__(self) -> str:
        return f"Ident({str.__repr__(self)})"


@dataclass(frozen=True)
class Enum:
    """An enum variant with content, such as ``Gltf("meadow.glb")``."""

    name: str
    value: Any


class RonError(ValueError):
    pass


_TOKEN = re.compile(
    r"""
    (?P<ws>[ \t\r]+)
  | (?P<nl>\n)
  | (?P<line_comment>//[^\n]*)
  | (?P<block_comment>/\*.*?\*/)
  | (?P<string>"(?:[^"\\]|\\.)*")
  | (?P<number>[-+]?(?:\d[\d_]*\.?[\d_]*(?:[eE][-+]?\d+)?|\.\d+(?:[eE][-+]?\d+)?))
  | (?P<ident>[A-Za-z_][A-Za-z0-9_]*)
  | (?P<punct>[()\[\]{}:,])
    """,
    re.VERBOSE | re.DOTALL,
)


@dataclass
class _Tok:
    kind: str
    text: str
    line: int
    # For comments: whether the comment starts its own line (nothing before it on the line).
    own_line: bool = True


def _tokens(text: str) -> list[_Tok]:
    out: list[_Tok] = []
    pos, line, line_has_code = 0, 1, False
    while pos < len(text):
        m = _TOKEN.match(text, pos)
        if not m:
            raise RonError(f"line {line}: unexpected {text[pos:pos + 20]!r}")
        kind = m.lastgroup
        value = m.group()
        pos = m.end()
        if kind == "ws":
            continue
        if kind == "nl":
            line += 1
            line_has_code = False
            continue
        if kind in ("line_comment", "block_comment"):
            body = value[2:] if kind == "line_comment" else value[2:-2]
            out.append(_Tok("comment", body.strip(), line, own_line=not line_has_code))
            line += value.count("\n")
            continue
        out.append(_Tok(kind, value, line))
        line_has_code = True
    return out


_ESCAPES = {"n": "\n", "t": "\t", "r": "\r", "0": "\0", "\\": "\\", '"': '"', "'": "'"}


def _unquote(s: str) -> str:
    body, out, i = s[1:-1], [], 0
    while i < len(body):
        c = body[i]
        if c != "\\":
            out.append(c)
            i += 1
            continue
        nxt = body[i + 1]
        if nxt == "u" and body[i + 2] == "{":
            end = body.index("}", i)
            out.append(chr(int(body[i + 3:end], 16)))
            i = end + 1
        else:
            out.append(_ESCAPES.get(nxt, nxt))
            i += 2
    return "".join(out)


class _Parser:
    def __init__(self, text: str):
        self.toks = _tokens(text)
        self.i = 0
        self.header: list[str] = []

    # Comments are skipped wherever they aren't wanted.
    def _skip_comments(self) -> list[_Tok]:
        found = []
        while self.i < len(self.toks) and self.toks[self.i].kind == "comment":
            found.append(self.toks[self.i])
            self.i += 1
        return found

    def peek(self) -> _Tok | None:
        self._skip_comments()
        return self.toks[self.i] if self.i < len(self.toks) else None

    def next(self) -> _Tok:
        tok = self.peek()
        if tok is None:
            raise RonError("unexpected end of file")
        self.i += 1
        return tok

    def expect(self, text: str) -> None:
        tok = self.next()
        if tok.text != text:
            raise RonError(f"line {tok.line}: expected {text!r}, found {tok.text!r}")

    def value(self) -> Any:
        tok = self.next()
        if tok.kind == "string":
            return _unquote(tok.text)
        if tok.kind == "number":
            t = tok.text.replace("_", "")
            if re.fullmatch(r"[-+]?\d+", t):
                return int(t)
            return float(t)
        if tok.kind == "ident":
            name = tok.text
            if name == "true":
                return True
            if name == "false":
                return False
            if name == "None":
                return None
            nxt = self.peek()
            if nxt is not None and nxt.text == "(":
                inner = self.parens()
                if name == "Some":
                    return inner[0] if isinstance(inner, tuple) and len(inner) == 1 else inner
                if isinstance(inner, tuple) and len(inner) == 1:
                    inner = inner[0]
                return Enum(name, inner)
            return Ident(name)
        if tok.text == "(":
            self.i -= 1
            return self.parens()
        if tok.text == "[":
            return self.items("]")
        if tok.text == "{":
            return self.map()
        raise RonError(f"line {tok.line}: unexpected {tok.text!r}")

    def parens(self) -> Any:
        """``(a: 1, b: 2)`` as a dict, ``(1, 2)`` as a tuple."""
        self.expect("(")
        first = self.peek()
        if first is not None and first.text == ")":
            self.next()
            return ()
        second = self.toks[self.i + 1] if self.i + 1 < len(self.toks) else None
        if first.kind == "ident" and second is not None and second.text == ":":
            # Comments are kept per field: the lines before it ("_before_<field>") and one after
            # it on the same line ("_after_<field>").
            out: dict[str, Any] = {}
            last = None
            while True:
                notes = []
                for c in self._skip_comments():
                    if not c.own_line and last is not None:
                        out[f"_after_{last}"] = c.text
                    else:
                        notes.append(c.text)
                tok = self.peek()
                if tok.text == ")":
                    self.next()
                    return out
                key = self.next()
                if key.kind != "ident":
                    raise RonError(f"line {key.line}: expected a field name, found {key.text!r}")
                self.expect(":")
                if notes:
                    out[f"_before_{key.text}"] = "\n".join(notes)
                out[key.text] = self.value()
                last = key.text
                while self.i < len(self.toks) and self.toks[self.i].kind == "comment" and not self.toks[self.i].own_line:
                    out[f"_after_{last}"] = self.toks[self.i].text
                    self.i += 1
                tok = self.next()
                if tok.text == ")":
                    return out
                if tok.text != ",":
                    raise RonError(f"line {tok.line}: expected ',' or ')', found {tok.text!r}")
                while self.i < len(self.toks) and self.toks[self.i].kind == "comment" and not self.toks[self.i].own_line:
                    out[f"_after_{last}"] = self.toks[self.i].text
                    self.i += 1
        return tuple(self.items(")"))

    def items(self, close: str) -> list[Any]:
        """Comma-separated values up to `close`, keeping each entry's comments."""
        out: list[Any] = []
        notes: list[str] = []
        while True:
            for c in self._skip_comments():
                # A comment on the same line as the entry before it trails that entry.
                if not c.own_line and out and isinstance(out[-1], dict):
                    out[-1]["_trailing"] = c.text
                else:
                    notes.append(c.text)
            tok = self.peek()
            if tok is None:
                raise RonError(f"missing {close!r}")
            if tok.text == close:
                self.next()
                return out
            item = self.value()
            if notes and isinstance(item, dict):
                item["_note"] = "\n".join(notes)
            notes = []
            out.append(item)
            # The separator, or the end; a comment right after an entry (before its comma)
            # trails it too.
            for c in self._skip_comments():
                if not c.own_line and isinstance(item, dict):
                    item["_trailing"] = c.text
                else:
                    notes.append(c.text)
            tok = self.next()
            if tok.text == close:
                return out
            if tok.text != ",":
                raise RonError(f"line {tok.line}: expected ',' or {close!r}, found {tok.text!r}")
            # A comment after the comma on the same line still trails this entry.
            while self.i < len(self.toks) and self.toks[self.i].kind == "comment" and not self.toks[self.i].own_line:
                if isinstance(item, dict):
                    item["_trailing"] = self.toks[self.i].text
                self.i += 1

    def map(self) -> dict[Any, Any]:
        out: dict[Any, Any] = {}
        while True:
            tok = self.peek()
            if tok.text == "}":
                self.next()
                return out
            key = self.value()
            self.expect(":")
            out[key] = self.value()
            tok = self.next()
            if tok.text == "}":
                return out
            if tok.text != ",":
                raise RonError(f"line {tok.line}: expected ',' or '}}', found {tok.text!r}")


def loads(text: str) -> Any:
    """Parses one RON value. A struct also gets its leading comment lines as ``"_header"``."""
    parser = _Parser(text)
    header = [c.text for c in parser._skip_comments()]
    value = parser.value()
    if parser.peek() is not None:
        raise RonError(f"line {parser.peek().line}: unexpected {parser.peek().text!r} after the value")
    if header and isinstance(value, dict):
        value["_header"] = "\n".join(header)
    return value


def load(path) -> Any:
    with open(path, encoding="utf-8") as f:
        return loads(f.read())


# ---------------------------------------------------------------- writing

def string(s: str) -> str:
    """A RON string literal (UTF-8 kept as is)."""
    return '"' + s.replace("\\", "\\\\").replace('"', '\\"').replace("\n", "\\n") + '"'


def number(x: float, places: int = 3) -> str:
    """A float that always reads back as one: ``6.0``, ``0.25``, ``-15.95``."""
    text = f"{x:.{places}f}"
    if "." in text:
        text = text.rstrip("0")
        if text.endswith("."):
            text += "0"
    else:
        text += ".0"
    if text == "-0.0":
        text = "0.0"
    return text


def cell(c) -> str:
    return f"({int(c[0])}, {int(c[1])})"


def comment_lines(note: str | None, indent: str) -> str:
    if not note:
        return ""
    return "".join(f"{indent}// {line}\n" if line else f"{indent}//\n" for line in note.split("\n"))
