"""Draws the NPC role bubbles (assets/ui/npc_roles/<role>.png): a 22 x 20 pixel-art speech
bubble with a little picture of what the NPC does, shown over key NPCs' heads (src/npc/marker.rs)
at 2x, Octopath style.

    python tools/make_npc_role_icons.py
"""
from pathlib import Path

from PIL import Image

OUT = Path(__file__).resolve().parent.parent / "assets" / "ui" / "npc_roles"
W, H = 22, 20
INK = (44, 36, 32, 255)
PAPER = (250, 247, 236, 255)
SHADE = (214, 206, 188, 255)


def bubble():
    """The empty bubble: a rounded box (rows 0-15) and a tail pointing down at the NPC."""
    img = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    px = img.load()
    for y in range(16):
        for x in range(W):
            corner = (x in (0, W - 1) and y in (0, 15)) or (x in (0, W - 1) and y in (1, 14) and False)
            if corner:
                continue
            edge = x in (0, W - 1) or y in (0, 15) or (x in (1, W - 2) and y in (1, 14))
            px[x, y] = INK if edge and not (x in (1, W - 2) and y in (1, 14) and 1 < x < W - 2) else PAPER
    # Round the corners a little more: the pixels inside each corner are ink.
    for x, y in ((1, 1), (W - 2, 1), (1, 14), (W - 2, 14)):
        px[x, y] = INK
    # A soft shadow along the bottom inside edge.
    for x in range(2, W - 2):
        px[x, 14] = SHADE
    # The tail, three rows under the middle.
    mid = W // 2
    for x in range(mid - 3, mid + 2):
        px[x, 15] = PAPER
    px[mid - 4, 15] = px[mid + 2, 15] = INK
    for x in range(mid - 2, mid + 1):
        px[x, 16] = PAPER
    px[mid - 3, 16] = px[mid + 1, 16] = INK
    px[mid - 1, 17] = PAPER
    px[mid - 2, 17] = px[mid, 17] = INK
    px[mid - 1, 18] = INK
    return img


def put(img, pixels, color):
    px = img.load()
    for x, y in pixels:
        px[x, y] = color


def rect(x0, y0, x1, y1):
    return [(x, y) for y in range(y0, y1 + 1) for x in range(x0, x1 + 1)]


def disc(cx, cy, r):
    return [(x, y) for y in range(cy - r, cy + r + 1) for x in range(cx - r, cx + r + 1)
            if (x - cx) ** 2 + (y - cy) ** 2 <= r * r + r]


def ring(cx, cy, r):
    inner = set(disc(cx, cy, r - 1))
    return [p for p in disc(cx, cy, r) if p not in inner]


def talk(img):
    for x in (6, 10, 14):
        put(img, rect(x, 7, x + 1, 8), INK)


def shop(img):
    # A gold coin with a shine and a dark rim.
    put(img, disc(11, 7, 4), (232, 182, 54, 255))
    put(img, ring(11, 7, 4), (150, 98, 20, 255))
    put(img, rect(10, 5, 11, 9), (255, 226, 120, 255))
    put(img, [(9, 5)], (255, 246, 200, 255))


def heal(img):
    red, dark = (212, 52, 52, 255), (130, 24, 28, 255)
    put(img, rect(9, 3, 12, 12), dark)
    put(img, rect(6, 6, 15, 9), dark)
    put(img, rect(10, 4, 11, 11), red)
    put(img, rect(7, 7, 14, 8), red)


def inn(img):
    # A crescent moon and a star: a night's rest.
    moon = set(disc(9, 7, 4)) - set(disc(11, 6, 4))
    put(img, moon, (238, 196, 70, 255))
    put(img, [(15, 4), (14, 5), (15, 5), (16, 5), (15, 6)], (238, 196, 70, 255))
    put(img, [(13, 10)], (238, 196, 70, 255))


def warp(img):
    put(img, ring(11, 7, 5), (52, 104, 200, 255))
    put(img, ring(11, 7, 3), (110, 170, 240, 255))
    put(img, rect(11, 7, 11, 7), (220, 240, 255, 255))


def smith(img):
    steel, steel_dark, handle = (150, 156, 168, 255), (84, 88, 100, 255), (132, 86, 46, 255)
    put(img, rect(6, 3, 15, 6), steel_dark)
    put(img, rect(7, 4, 14, 5), steel)
    put(img, rect(10, 7, 11, 12), handle)


def quest(img):
    gold, dark = (240, 190, 50, 255), (150, 98, 20, 255)
    put(img, rect(9, 2, 12, 9), dark)
    put(img, rect(10, 3, 11, 8), gold)
    put(img, rect(9, 11, 12, 13), dark)
    put(img, rect(10, 12, 11, 12), gold)


def guard(img):
    # A kite shield: steel with a blue cross.
    steel, rim, blue = (176, 182, 196, 255), (70, 74, 88, 255), (52, 90, 176, 255)
    rows = [(6, 15), (6, 15), (6, 15), (6, 15), (6, 15), (7, 14), (7, 14), (8, 13), (9, 12), (10, 11)]
    for i, (x0, x1) in enumerate(rows):
        y = 3 + i
        put(img, rect(x0, y, x1, y), rim)
        if x1 - x0 > 1 and 0 < i < len(rows) - 1:
            put(img, rect(x0 + 1, y, x1 - 1, y), steel)
    put(img, rect(10, 4, 11, 10), blue)
    put(img, rect(7, 6, 14, 7), blue)


def weapons(img):
    # A sword, point up and to the right.
    blade, edge, gold, grip = (214, 220, 232, 255), (110, 116, 132, 255), (226, 176, 56, 255), (110, 70, 40, 255)
    for i in range(7):
        put(img, [(9 + i, 10 - i)], blade)
        put(img, [(10 + i, 10 - i)], edge)
    put(img, [(16, 3)], blade)
    put(img, [(6, 10), (7, 11), (8, 12), (9, 13), (7, 9), (8, 10)], gold)
    put(img, [(6, 13), (7, 12), (5, 14)], grip)


def job(img):
    # A class badge: a gold medal on a red ribbon.
    gold, dark, shine, ribbon = (240, 192, 56, 255), (150, 98, 20, 255), (255, 240, 170, 255), (200, 52, 48, 255)
    put(img, [(8, 2), (9, 3), (9, 4), (13, 2), (12, 3), (12, 4)], ribbon)
    put(img, [(9, 2), (12, 2), (10, 4), (11, 4)], ribbon)
    put(img, disc(11, 9, 4), dark)
    put(img, disc(11, 9, 3), gold)
    put(img, [(11, 7), (10, 8), (11, 8), (12, 8), (11, 9), (10, 10), (12, 10)], shine)


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    for name, draw in (("talk", talk), ("shop", shop), ("heal", heal), ("inn", inn), ("warp", warp),
                       ("smith", smith), ("quest", quest), ("guard", guard), ("weapons", weapons),
                       ("job", job)):
        img = bubble()
        draw(img)
        img.save(OUT / f"{name}.png")
    print(f"wrote 10 bubbles to {OUT}")


if __name__ == "__main__":
    main()
