"""Builds assets/sprites/sandra_composite.png: the angel NPC Sandra with her wings attached.

The ripped sheet stores the body and the wings as separate pieces (RO draws them as layers
using .act anchors, which ripped sheets lose). This joins them into ready-made frames:
  row 0: front (8 idle frames)  - wings behind the body
  row 1: back  (8 idle frames)  - wings over her back
Then slice the result like any sheet:
    python tools/compose_sandra.py
    python tools/sprite_slicer.py assets/sprites/sandra_composite.png
Tweak the WING_* offsets (px, relative to the body's top-left) if the wings look off.
"""
from collections import deque
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parent.parent / "assets" / "sprites"
SOURCE = ROOT / "PC _ Computer - Ragnarok Online - Non-Playable Characters - Sandra.png"
OUT = ROOT / "sandra_composite.png"

# Vertical bands of the source sheet (y ranges) holding each kind of piece.
FRONT_BODY, FRONT_WINGS = (0, 125), (125, 225)
BACK_BODY, BACK_WINGS = (235, 360), (365, 460)
TRIDENT = (850, 285, 933, 440)  # x0, y0, x1, y1: the trident on the far right isn't used

# Wing placement relative to the body frame's top-left, in px: (far/left wing, near/right wing).
WING_FRONT = ((-2, 9), (24, 14))
WING_BACK = ((-12, 11), (20, 9))

CELL = (130, 140)  # output frame slot size
GAP = 12


def in_trident(x, y):
    return TRIDENT[0] <= x < TRIDENT[2] and TRIDENT[1] <= y < TRIDENT[3]


def components(img, band):
    """Bounding boxes (x0, y0, x1, y1) of connected opaque regions inside a y band."""
    w, h = img.size
    alpha = img.getchannel("A").load()
    seen = set()
    boxes = []
    for y in range(band[0], min(band[1], h)):
        for x in range(w):
            if alpha[x, y] == 0 or (x, y) in seen or in_trident(x, y):
                continue
            queue = deque([(x, y)])
            seen.add((x, y))
            x0, y0, x1, y1 = x, y, x, y
            while queue:
                cx, cy = queue.popleft()
                x0, y0, x1, y1 = min(x0, cx), min(y0, cy), max(x1, cx), max(y1, cy)
                for dx in (-1, 0, 1):
                    for dy in (-1, 0, 1):
                        nx, ny = cx + dx, cy + dy
                        if (
                            0 <= nx < w
                            and band[0] <= ny < band[1]
                            and (nx, ny) not in seen
                            and alpha[nx, ny] > 0
                            and not in_trident(nx, ny)
                        ):
                            seen.add((nx, ny))
                            queue.append((nx, ny))
            if (x1 - x0) * (y1 - y0) > 30:
                boxes.append((x0, y0, x1 + 1, y1 + 1))
    return sorted(boxes)


def merge_close(boxes, gap):
    """Joins boxes whose x ranges are within `gap` px (a body split by a transparent seam)."""
    merged = []
    for b in boxes:
        if merged and b[0] - merged[-1][2] <= gap:
            m = merged[-1]
            merged[-1] = (min(m[0], b[0]), min(m[1], b[1]), max(m[2], b[2]), max(m[3], b[3]))
        else:
            merged.append(b)
    return merged


def compose(img, body, wings, offsets, wings_behind):
    canvas = Image.new("RGBA", CELL, (0, 0, 0, 0))
    origin = (CELL[0] // 2 - (body[2] - body[0]) // 2, CELL[1] - (body[3] - body[1]) - 2)
    pieces = [(img.crop(w), (origin[0] + o[0], origin[1] + o[1])) for w, o in zip(wings, offsets)]
    body_piece = (img.crop(body), origin)
    order = pieces + [body_piece] if wings_behind else [body_piece] + pieces
    for piece, at in order:
        canvas.alpha_composite(piece, at)
    return canvas


def main():
    img = Image.open(SOURCE).convert("RGBA")
    rows = []
    for body_band, wing_band, offsets, behind in (
        (FRONT_BODY, FRONT_WINGS, WING_FRONT, True),
        (BACK_BODY, BACK_WINGS, WING_BACK, False),
    ):
        bodies = merge_close(components(img, body_band), 12)
        wings = components(img, wing_band)
        assert len(bodies) == 8 and len(wings) == 16, (len(bodies), len(wings))
        rows.append([compose(img, bodies[i], wings[2 * i : 2 * i + 2], offsets, behind) for i in range(8)])
    sheet = Image.new("RGBA", (8 * (CELL[0] + GAP), 2 * (CELL[1] + GAP)), (0, 0, 0, 0))
    for r, frames in enumerate(rows):
        for c, frame in enumerate(frames):
            sheet.alpha_composite(frame, (c * (CELL[0] + GAP), r * (CELL[1] + GAP)))
    sheet.save(OUT)
    print(f"wrote {OUT}")


if __name__ == "__main__":
    main()
