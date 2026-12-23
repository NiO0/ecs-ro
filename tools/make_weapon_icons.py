"""Cuts 24x24 inventory icons for weapon items out of the weapon sprite sheets.

Usage:
    python tools/make_weapon_icons.py

Each icon is one frame of a sheet (picked below by its "row.col" label in the sheet's
.preview.png), scaled down to fit 22 px if it is bigger and centred on a transparent 24x24
canvas. Edges stay hard (no half-transparent pixels), like RO's icons.
"""

import re
import sys
from pathlib import Path

from PIL import Image

ASSETS = Path(__file__).resolve().parent.parent / "assets"

# icon file: (sheet image under assets/sprites, row, col)
ICONS = {
    "items/knife.png": ("PC _ Computer - Ragnarok Online - Weapons - Thief Daggers.png", 0, 0),
    "items/sword.png": ("PC _ Computer - Ragnarok Online - Weapons - Thief-knight Swords.png", 0, 0),
    "items/rod.png": ("PC _ Computer - Ragnarok Online - Weapons - Wizard Rods.png", 0, 4),
    "items/bow.png": ("PC _ Computer - Ragnarok Online - Weapons - archer Bows.png", 0, 1),
}

FRAME = re.compile(r"\((\d+), (\d+), (\d+), (\d+), (\d+), (\d+), [\d.]+\)")


def frame_rect(frames_ron: Path, row: int, col: int) -> tuple[int, int, int, int]:
    for match in FRAME.finditer(frames_ron.read_text(encoding="utf-8")):
        r, c, x, y, w, h = map(int, match.groups())
        if (r, c) == (row, col):
            return x, y, w, h
    raise SystemExit(f"{frames_ron.name}: no frame {row}.{col}")


def main() -> int:
    for icon, (sheet, row, col) in ICONS.items():
        sheet_path = ASSETS / "sprites" / sheet
        x, y, w, h = frame_rect(sheet_path.with_suffix(".frames.ron"), row, col)
        piece = Image.open(sheet_path).convert("RGBA").crop((x, y, x + w, y + h))
        scale = min(1.0, 22 / max(w, h))
        if scale < 1.0:
            size = (max(1, round(w * scale)), max(1, round(h * scale)))
            piece = piece.resize(size, Image.LANCZOS)
            # Hard edges: fully opaque or fully clear.
            alpha = piece.getchannel("A").point(lambda a: 255 if a >= 110 else 0)
            piece.putalpha(alpha)
        canvas = Image.new("RGBA", (24, 24), (0, 0, 0, 0))
        canvas.alpha_composite(piece, ((24 - piece.width) // 2, (24 - piece.height) // 2))
        canvas.save(ASSETS / icon)
        print(f"{icon}: {sheet} {row}.{col} ({w}x{h} -> {piece.width}x{piece.height})")
    return 0


if __name__ == "__main__":
    sys.exit(main())
