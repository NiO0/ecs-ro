"""`.level.ron` files as plain data, and the game's coordinates (no Blender here).

A level is a dict shaped like the file (see ``src/level/def.rs`` and PLAN.md §6.1), with every
default filled in by :func:`from_ron` (the same defaults the game uses) and written back by
:func:`to_ron` in the game's own layout. Entries keep their comments (``"_note"``, see ``ron``).

Game coordinates: 1 unit = 1 cell, Y up, north = −Z; cell (x, z) covers [x, x+1) × [z, z+1).
Blender's (+Y Up) glTF export maps Blender (x, y, z) to game (x, z, −y), so Blender's +Y (north
in the top view) is the game's north.
"""

from __future__ import annotations

import math
from typing import Any

from . import ron

# The game's defaults (src/level/def.rs, src/level/walk_grid.rs, src/movement/dir8.rs).
DEFAULT_MAX_STEP = 0.6
DEFAULT_LAMP = {"color": (1.0, 0.8, 0.55), "intensity": 60000.0, "range": 14.0, "shadows": False}
DEFAULT_GUARD = {"watch": 7.0, "leash": 12.0, "atk": (30, 45), "attack_delay": 1.2, "speed": 5.0}
DEFAULT_CAMERA = {"yaw": 0.0, "pitch": 38.0, "view_height": 9.0, "follow": 0.25}
DEFAULT_ROOM = {"height": 3.2, "sun": 0.15, "ambient": 0.5}
DIRECTIONS = ["S", "SW", "W", "NW", "N", "NE", "E", "SE"]
ROLES = ["Talk", "Shop", "Heal", "Inn", "Warp", "Smith", "Quest", "Guard", "Weapons", "Job"]


# ---------------------------------------------------------------- coordinates

def blender_to_game(p) -> tuple[float, float, float]:
    """A Blender point (Z up, +Y north) in game coordinates (Y up, −Z north)."""
    return (p[0], p[2], -p[1])


def game_to_blender(p) -> tuple[float, float, float]:
    return (p[0], -p[2], p[1])


def cell_of(p) -> tuple[int, int]:
    """The game cell under a Blender point."""
    return (math.floor(p[0]), math.floor(-p[1]))


def cell_center(c, height: float = 0.0) -> tuple[float, float, float]:
    """The Blender point at the middle of game cell `c`, at `height`."""
    return (c[0] + 0.5, -(c[1] + 0.5), height)


def facing_vector(direction: str) -> tuple[float, float]:
    """The Blender (x, y) direction an NPC facing `direction` looks (N = +Y, E = +X)."""
    angle = {"N": 0, "NE": 45, "E": 90, "SE": 135, "S": 180, "SW": 225, "W": 270, "NW": 315}[direction]
    r = math.radians(angle)
    return (math.sin(r), math.cos(r))


def srgb_to_linear(c: float) -> float:
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


def linear_to_srgb(c: float) -> float:
    c = max(0.0, c)
    return c * 12.92 if c <= 0.0031308 else 1.055 * c ** (1 / 2.4) - 0.055


# ---------------------------------------------------------------- reading

def _pair(v) -> tuple[int, int]:
    return (int(v[0]), int(v[1]))


def _notes(entry: dict, out: dict) -> dict:
    """Copies an entry's comments (see ``ron``) onto its level dict."""
    for key, value in entry.items():
        if key in ("_note", "_trailing") or key.startswith(("_before_", "_after_")):
            out[key] = value
    return out


def from_ron(value: Any) -> dict:
    """A parsed `.level.ron` (see ``ron.loads``) as a level dict with every default filled in."""
    source = value["source"]
    if not isinstance(source, ron.Enum) or source.name not in ("Gltf", "Builtin"):
        raise ValueError(f"unknown level source {source!r}")
    level = {
        "_header": value.get("_header", ""),
        "name": value["name"],
        "source": (source.name, source.value),
        "grid": {"min": _pair(value["grid"]["min"]), "size": _pair(value["grid"]["size"])},
        "max_step": float(value.get("max_step", DEFAULT_MAX_STEP)),
        "walkmap": value.get("walkmap"),
        "music": value.get("music"),
        "indoor_music": value.get("indoor_music"),
        "player_spawn": _pair(value["player_spawn"]),
        "spawners": [],
        "warps": [],
        "lamps": [],
        "npcs": [],
        "interiors": [],
    }
    _notes(value, level)
    for s in value.get("spawners", []):
        level["spawners"].append(_notes(s, {
            "mob": s["mob"], "count": int(s["count"]), "center": _pair(s["center"]),
            "radius": int(s["radius"]), "respawn_secs": float(s["respawn_secs"]),
        }))
    for w in value.get("warps", []):
        level["warps"].append(_notes(w, {"cell": _pair(w["cell"]), "to": w["to"], "spawn": _pair(w["spawn"])}))
    for l in value.get("lamps", []):
        lamp = dict(DEFAULT_LAMP)
        lamp.update({k: l[k] for k in ("color", "intensity", "range", "shadows") if k in l})
        lamp["position"] = tuple(float(x) for x in l["position"])
        lamp["color"] = tuple(float(x) for x in lamp["color"])
        lamp["intensity"], lamp["range"] = float(lamp["intensity"]), float(lamp["range"])
        level["lamps"].append(_notes(l, lamp))
    for n in value.get("npcs", []):
        guard = n.get("guard")
        if guard is not None:
            merged = dict(DEFAULT_GUARD)
            merged.update(guard if isinstance(guard, dict) else {})
            merged["atk"] = _pair(merged["atk"])
            for k in ("watch", "leash", "attack_delay", "speed"):
                merged[k] = float(merged[k])
            guard = merged
        role = n.get("role")
        level["npcs"].append(_notes(n, {
            "name": n["name"], "sprite": n["sprite"], "head": n.get("head"), "hair": int(n.get("hair", 0)),
            "cell": _pair(n["cell"]), "facing": str(n.get("facing", "S")), "dialogue": n["dialogue"],
            "role": str(role) if role is not None else None, "guard": guard,
        }))
    for i in value.get("interiors", []):
        camera = dict(DEFAULT_CAMERA)
        camera.update(i.get("camera", {}))
        room = {
            "name": i["name"],
            "area": {"min": _pair(i["area"]["min"]), "size": _pair(i["area"]["size"])},
            "cutaway": list(i["cutaway"]),
            "camera": {k: float(v) for k, v in camera.items() if not k.startswith("_")},
        }
        for k, default in DEFAULT_ROOM.items():
            room[k] = float(i.get(k, default))
        level["interiors"].append(_notes(i, room))
    return level


def read(path) -> dict:
    return from_ron(ron.load(path))


# ---------------------------------------------------------------- writing

def _opt(value, write) -> str:
    return "None" if value is None else f"Some({write(value)})"


def _entry(entry: dict, body: str, indent: str = "        ") -> str:
    """One list entry with its comments."""
    text = ron.comment_lines(entry.get("_note"), indent) + indent + body + ","
    if entry.get("_trailing"):
        text += f"  // {entry['_trailing']}"
    return text + "\n"


def _field(d: dict, key: str, value: str, indent: str = "    ") -> str:
    """One `key: value,` line with the comments kept for it."""
    text = ron.comment_lines(d.get(f"_before_{key}"), indent) + f"{indent}{key}: {value},"
    if d.get(f"_after_{key}"):
        text += f"  // {d[f'_after_{key}']}"
    return text + "\n"


def _section(level: dict, name: str, entries: list[str]) -> str:
    return _field(level, name, "[\n" + "".join(entries) + "    ]" if entries else "[]")


def to_ron(level: dict) -> str:
    """A level dict as the text of its `.level.ron`, laid out like the hand-written ones."""
    out = ron.comment_lines(level.get("_header"), "")
    out += "(\n"
    out += _field(level, "name", ron.string(level["name"]))
    kind, path = level["source"]
    out += _field(level, "source", f"{kind}({ron.string(path)})")
    g = level["grid"]
    out += _field(level, "grid", f"(min: {ron.cell(g['min'])}, size: {ron.cell(g['size'])})")
    out += _field(level, "max_step", ron.number(level["max_step"]))
    if level.get("walkmap"):
        out += _field(level, "walkmap", f"Some({ron.string(level['walkmap'])})")
    out += _field(level, "music", _opt(level.get("music"), ron.string))
    out += _field(level, "indoor_music", _opt(level.get("indoor_music"), ron.string))
    out += _field(level, "player_spawn", ron.cell(level["player_spawn"]))

    out += _section(level, "spawners", [
        _entry(s, f"(mob: {ron.string(s['mob'])}, count: {s['count']}, center: {ron.cell(s['center'])}, "
                  f"radius: {s['radius']}, respawn_secs: {ron.number(s['respawn_secs'])})")
        for s in level["spawners"]
    ])
    out += _section(level, "warps", [
        _entry(w, f"(cell: {ron.cell(w['cell'])}, to: {ron.string(w['to'])}, spawn: {ron.cell(w['spawn'])})")
        for w in level["warps"]
    ])
    lamps = []
    for l in level["lamps"]:
        p = ", ".join(ron.number(x, 2) for x in l["position"])
        c = ", ".join(ron.number(x, 2) for x in l["color"])
        lamps.append(_entry(l, f"(position: ({p}), color: ({c}), intensity: {ron.number(l['intensity'], 0)}, "
                               f"range: {ron.number(l['range'], 1)}, shadows: {'true' if l['shadows'] else 'false'})"))
    out += _section(level, "lamps", lamps)
    npcs = []
    for n in level["npcs"]:
        parts = [f"name: {ron.string(n['name'])}", f"sprite: {ron.string(n['sprite'])}"]
        if n.get("head"):
            parts.append(f"head: Some({ron.string(n['head'])})")
        if n.get("hair"):
            parts.append(f"hair: {n['hair']}")
        parts += [f"cell: {ron.cell(n['cell'])}", f"facing: {n['facing']}", f"dialogue: {ron.string(n['dialogue'])}"]
        if n.get("role"):
            parts.append(f"role: Some({n['role']})")
        if n.get("guard"):
            g = n["guard"]
            parts.append(
                f"guard: Some((watch: {ron.number(g['watch'], 1)}, leash: {ron.number(g['leash'], 1)}, "
                f"atk: {ron.cell(g['atk'])}, attack_delay: {ron.number(g['attack_delay'], 2)}, "
                f"speed: {ron.number(g['speed'], 1)}))"
            )
        npcs.append(_entry(n, "(" + ", ".join(parts) + ")"))
    out += _section(level, "npcs", npcs)
    rooms = []
    for r in level["interiors"]:
        cam = r["camera"]
        cutaway = ", ".join(ron.string(c) for c in r["cutaway"])
        inner = "            "
        camera = (
            f"(yaw: {ron.number(cam['yaw'], 1)}, pitch: {ron.number(cam['pitch'], 1)}, "
            f"view_height: {ron.number(cam['view_height'], 1)}, follow: {ron.number(cam['follow'], 2)})"
        )
        body = (
            "(\n"
            + _field(r, "name", ron.string(r["name"]), inner)
            + _field(r, "area", f"(min: {ron.cell(r['area']['min'])}, size: {ron.cell(r['area']['size'])})", inner)
            + _field(r, "cutaway", f"[{cutaway}]", inner)
            + _field(r, "camera", camera, inner)
            + _field(r, "height", ron.number(r["height"], 1), inner)
            + _field(r, "sun", ron.number(r["sun"], 2), inner)
            + _field(r, "ambient", ron.number(r["ambient"], 2), inner)
            + "        )"
        )
        rooms.append(_entry(r, body))
    out += _section(level, "interiors", rooms)
    out += ")\n"
    return out


def write(path, level: dict) -> bool:
    """Writes the level file; False (and no write) when it wouldn't change, so the game's hot
    reload isn't set off for nothing."""
    text = to_ron(level)
    try:
        with open(path, encoding="utf-8") as f:
            if f.read() == text:
                return False
    except FileNotFoundError:
        pass
    with open(path, "w", encoding="utf-8", newline="\n") as f:
        f.write(text)
    return True


def without_notes(value: Any) -> Any:
    """`value` with every comment removed (to compare two levels' contents)."""
    if isinstance(value, dict):
        return {k: without_notes(v) for k, v in value.items() if not k.startswith("_")}
    if isinstance(value, (list, tuple)):
        return type(value)(without_notes(v) for v in value)
    return value
