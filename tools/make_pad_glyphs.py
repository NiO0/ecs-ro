"""Draws the controller button glyphs the hotbar shows when the pad is in use
(assets/ui/pad/<name>.png): PlayStation's Cross, Circle, Square and Triangle, Xbox's A, B, X and
Y, the four D-pad directions, and the L2 / R2 (LT / RT) triggers. 14 x 14 pixel art.

    py tools/make_pad_glyphs.py
"""
from pathlib import Path

from PIL import Image, ImageDraw

OUT = Path(__file__).resolve().parent.parent / "assets" / "ui" / "pad"
S = 14
INK = (16, 16, 22, 255)
BODY = (44, 46, 58, 255)
LIGHT = (236, 236, 244, 255)

# PlayStation's symbol colours.
PS_CROSS = (124, 178, 232, 255)
PS_CIRCLE = (255, 102, 102, 255)
PS_SQUARE = (255, 105, 248, 255)
PS_TRIANGLE = (64, 226, 160, 255)
# Xbox's letter colours.
XB = {"a": (110, 200, 80, 255), "b": (230, 70, 60, 255), "x": (70, 140, 230, 255), "y": (240, 200, 50, 255)}

# 3x5 pixel letters and digits for the labels.
FONT = {
    "A": ["010", "101", "111", "101", "101"],
    "B": ["110", "101", "110", "101", "110"],
    "X": ["101", "101", "010", "101", "101"],
    "Y": ["101", "101", "010", "010", "010"],
    "L": ["100", "100", "100", "100", "111"],
    "R": ["110", "101", "110", "101", "101"],
    "T": ["111", "010", "010", "010", "010"],
    "2": ["110", "001", "010", "100", "111"],
}


def text(d, x, y, word, color):
    for ch in word:
        for row, bits in enumerate(FONT[ch]):
            for col, bit in enumerate(bits):
                if bit == "1":
                    d.point((x + col, y + row), fill=color)
        x += 4


def button():
    """A round dark button."""
    img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    d.ellipse([0, 0, S - 1, S - 1], fill=BODY, outline=INK)
    return img, d


def cross():
    img, d = button()
    d.line([4, 4, 9, 9], fill=PS_CROSS, width=2)
    d.line([4, 9, 9, 4], fill=PS_CROSS, width=2)
    return img


def circle():
    img, d = button()
    d.ellipse([3, 3, 10, 10], outline=PS_CIRCLE, width=2)
    return img


def square():
    img, d = button()
    d.rectangle([4, 4, 9, 9], outline=PS_SQUARE, width=2)
    return img


def triangle():
    img, d = button()
    d.polygon([(7, 3), (11, 10), (3, 10)], outline=PS_TRIANGLE)
    d.polygon([(7, 4), (10, 9), (4, 9)], outline=PS_TRIANGLE)
    return img


def letter(name):
    img, d = button()
    text(d, 6 if name != "x" else 6, 5, name.upper(), XB[name])
    return img


def arrow(direction):
    """A D-pad arm: a dark plus with the pressed arm lit."""
    img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    d.rectangle([5, 0, 8, 13], fill=BODY, outline=INK)
    d.rectangle([0, 5, 13, 8], fill=BODY, outline=INK)
    d.rectangle([6, 1, 7, 12], fill=BODY)
    d.rectangle([1, 6, 12, 7], fill=BODY)
    arms = {"up": [6, 1, 7, 5], "down": [6, 8, 7, 12], "left": [1, 6, 5, 7], "right": [8, 6, 12, 7]}
    d.rectangle(arms[direction], fill=LIGHT)
    return img


def trigger(label):
    """A trigger: a rounded tab with its name."""
    img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    d.rounded_rectangle([0, 2, S - 1, S - 2], radius=3, fill=BODY, outline=INK)
    text(d, 3 if len(label) == 2 else 1, 4, label, LIGHT)
    return img


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    glyphs = {
        "cross": cross(),
        "circle": circle(),
        "square": square(),
        "triangle": triangle(),
        "a": letter("a"),
        "b": letter("b"),
        "x": letter("x"),
        "y": letter("y"),
        "up": arrow("up"),
        "right": arrow("right"),
        "down": arrow("down"),
        "left": arrow("left"),
        "l2": trigger("L2"),
        "r2": trigger("R2"),
        "lt": trigger("LT"),
        "rt": trigger("RT"),
    }
    for name, img in glyphs.items():
        img.save(OUT / f"{name}.png")
    print(f"{len(glyphs)} glyphs in {OUT}")


if __name__ == "__main__":
    main()
