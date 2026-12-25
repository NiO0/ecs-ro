"""What's in the game's `assets/` folder: monsters, sprites, dialogues, levels and music, for the
add-on's drop-downs, and how a sprite looks standing still (for the previews). No Blender here.
"""

from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path

from . import ron


def find_project(start) -> Path | None:
    """The game project (the folder with `Cargo.toml` and `assets/`) at or above `start`."""
    if not start:
        return None
    here = Path(os.path.realpath(start))
    if here.is_file():
        here = here.parent
    for folder in [here, *here.parents]:
        if (folder / "Cargo.toml").is_file() and (folder / "assets").is_dir():
            return folder
    return None


def _ids(folder: Path, suffix: str) -> list[str]:
    if not folder.is_dir():
        return []
    return sorted(p.name[: -len(suffix)] for p in folder.iterdir() if p.name.endswith(suffix))


def mobs(assets: Path) -> list[tuple[str, str]]:
    """(id, name) of every monster: `assets/mobs/<id>.mob.ron`."""
    out = []
    for mob_id in _ids(assets / "mobs", ".mob.ron"):
        try:
            name = ron.load(assets / "mobs" / f"{mob_id}.mob.ron").get("name", mob_id)
        except (OSError, ValueError):
            name = mob_id
        out.append((mob_id, name))
    return out


def mob_sprite(assets: Path, mob_id: str) -> str | None:
    try:
        return ron.load(assets / "mobs" / f"{mob_id}.mob.ron").get("sprite")
    except (OSError, ValueError):
        return None


def sprites(assets: Path, heads: bool) -> list[str]:
    """Asset paths of the body sheets (or, with `heads`, the head sheets)."""
    return [
        f"sprites/{name}.sprite.ron"
        for name in _ids(assets / "sprites", ".sprite.ron")
        if name.endswith("_heads") == heads
    ]


def dialogues(assets: Path) -> list[str]:
    return _ids(assets / "npcs", ".dialogue.ron")


def levels(assets: Path) -> list[str]:
    """Asset paths of every level: `levels/<id>/<id>.level.ron`."""
    folder = assets / "levels"
    if not folder.is_dir():
        return []
    return sorted(
        f"levels/{d.name}/{d.name}.level.ron"
        for d in folder.iterdir()
        if (d / f"{d.name}.level.ron").is_file()
    )


def music(assets: Path) -> list[str]:
    folder = assets / "audio" / "bgm"
    return [f"audio/bgm/{p.name}" for p in sorted(folder.glob("*.wav"))] if folder.is_dir() else []


# ---------------------------------------------------------------- sprite pictures

# Which strip shows each facing, and whether it's mirrored (src/sprite3d/view.rs).
_FIVE = {"S": (0, False), "SW": (1, False), "W": (2, False), "NW": (3, False), "N": (4, False),
         "NE": (3, True), "E": (2, True), "SE": (1, True)}
_TWO = {"S": (0, False), "SW": (0, False), "W": (0, False), "SE": (0, True), "E": (0, True),
        "NW": (1, False), "N": (1, False), "NE": (1, True)}
_TWO_SHOWN = {"S": "SW", "SW": "SW", "W": "SW", "SE": "SE", "E": "SE", "NW": "NW", "N": "NW", "NE": "NE"}
_EIGHT = ["S", "SW", "W", "NW", "N", "NE", "E", "SE"]


def _strip(views: str, facing: str) -> tuple[int, bool, str]:
    """(strip, mirrored, direction shown) for an animation drawn in `views`."""
    if views == "Five":
        return (*_FIVE[facing], facing)
    if views == "Two":
        return (*_TWO[facing], _TWO_SHOWN[facing])
    if views == "Eight":
        return (_EIGHT.index(facing), False, facing)
    return (0, False, facing)


@dataclass
class Layer:
    """One sprite frame of a picture: its sheet, its rectangle there, where its top-left corner
    goes (px, y down, from the character's feet) and whether it's mirrored."""

    image: Path
    rect: tuple[int, int, int, int]
    at: tuple[float, float]
    mirrored: bool


@dataclass
class _Sheet:
    image: Path
    frames: dict[tuple[int, int], tuple[int, int, int, int, float]]
    pivot: object
    animations: dict
    head_anchor: tuple[float, float] | None
    heads: dict


def _sheet(assets: Path, path: str) -> _Sheet:
    sprite_file = assets / path
    d = ron.load(sprite_file)
    folder = sprite_file.parent
    frames_file = ron.load(folder / d["frames"])
    frames = {(f[0], f[1]): (f[2], f[3], f[4], f[5], float(f[6])) for f in frames_file["frames"]}
    heads_file = folder / (sprite_file.name[: -len(".sprite.ron")] + ".heads.ron")
    heads = ron.load(heads_file) if heads_file.is_file() else {}
    return _Sheet(folder / d["image"], frames, d.get("pivot"), d.get("animations", {}), d.get("head_anchor"), heads)


def _pivot_y(sheet: _Sheet, h: int) -> float:
    pivot = sheet.pivot
    if isinstance(pivot, ron.Enum) and pivot.name == "FromTop":
        return float(pivot.value)
    if pivot == "Center":
        return h / 2
    return float(h)


def picture(assets: Path, body: str, head: str | None = None, hair: int = 0, facing: str = "S") -> list[Layer]:
    """How a character with the `body` sheet (and `head` sheet, `hair` row) looks standing still
    facing `facing`, seen from the game's default camera: the body's "idle" frame and the head
    placed on its neck, as the game does (src/sprite3d)."""
    sheet = _sheet(assets, body)
    anim = sheet.animations.get("idle") or next(iter(sheet.animations.values()))
    strip, mirrored, shown = _strip(str(anim.get("views", "One")), facing)
    strips = anim["strips"]
    row, col, _ = strips[min(strip, len(strips) - 1)]
    x, y, w, h, cx = sheet.frames[(row, col)]
    pivot_x = w - cx if mirrored else cx
    layers = [Layer(sheet.image, (x, y, w, h), (-pivot_x, -_pivot_y(sheet, h)), mirrored)]
    if not head:
        return layers

    # The neck: the frame's own key, else the animation's (or the sheet's) head anchor.
    key = None
    keyed = sheet.heads.get("idle")
    if keyed and strip < len(keyed) and keyed[strip]:
        key = keyed[strip][0]
    if key is None:
        anchors = anim.get("head_anchors") or []
        anchor = anchors[strip] if strip < len(anchors) else anim.get("head_anchor") or sheet.head_anchor
        key = {"x": anchor[0], "y": anchor[1]} if anchor else None
    if key is None:
        return layers
    side = -1.0 if mirrored else 1.0
    neck = (key["x"] * side, -(_pivot_y(sheet, h) - key["y"]))

    head_sheet = _sheet(assets, head)
    head_anim = head_sheet.animations.get("idle") or next(iter(head_sheet.animations.values()))
    head_strip, _, _ = _strip(str(head_anim.get("views", "One")), shown)
    _, head_col, _ = head_anim["strips"][min(head_strip, len(head_anim["strips"]) - 1)]
    frame = head_sheet.frames.get((hair, head_col))
    if frame is None:
        return layers
    hx, hy, hw, hh, hcx = frame
    head_mirrored = mirrored != bool(key.get("flip", False))
    head_pivot_x = hw - hcx if head_mirrored else hcx
    top_left = (neck[0] - head_pivot_x, neck[1] - _pivot_y(head_sheet, hh))
    layers.append(Layer(head_sheet.image, (hx, hy, hw, hh), top_left, head_mirrored))
    return layers


# How big the game draws people and monsters: SPRITE_SCALE in src/sprite3d/mod.rs, the same number.
SPRITE_SCALE = 0.75


def pixels_per_unit(assets: Path, path: str) -> float:
    """Of a sheet's pixels in one unit of the world, as the game draws it."""
    try:
        return float(ron.load(assets / path).get("pixels_per_unit", 32.0)) / SPRITE_SCALE
    except (OSError, ValueError):
        return 32.0 / SPRITE_SCALE
