"""Draws the skill icons (assets/ui/skills/<key>.png): 24 x 24 pixel art, one per skill in
src/skills/defs.rs, on a tile tinted by class (Novice sand, Swordman red, Mage violet, Archer
green, Acolyte sky, Merchant gold, Thief slate). The hotbar and skill window show them at 2x.

    py tools/make_skill_icons.py [--preview sheet.png]
"""
import sys
from pathlib import Path

from PIL import Image, ImageDraw

OUT = Path(__file__).resolve().parent.parent / "assets" / "ui" / "skills"
S = 24
INK = (28, 22, 26, 255)
WHITE = (250, 248, 240, 255)
STEEL = (206, 214, 226, 255)
STEEL_DARK = (122, 132, 150, 255)
GOLD = (246, 196, 64, 255)
GOLD_DARK = (164, 108, 24, 255)
RED = (222, 58, 52, 255)
ORANGE = (255, 140, 40, 255)
YELLOW = (255, 230, 90, 255)
ICE = (150, 220, 255, 255)
ICE_DARK = (60, 140, 210, 255)
GREEN = (110, 220, 90, 255)
GREEN_DARK = (40, 130, 50, 255)
PURPLE = (190, 140, 255, 255)
BLUE = (80, 140, 255, 255)
BROWN = (150, 96, 54, 255)
BROWN_DARK = (92, 56, 30, 255)
SKIN = (246, 204, 160, 255)

# Tile colours per class: (top, bottom).
CLASS = {
    "novice": ((214, 190, 150), (150, 122, 86)),
    "swordman": ((196, 72, 64), (112, 30, 34)),
    "mage": ((150, 96, 210), (72, 40, 120)),
    "archer": ((96, 170, 84), (40, 92, 44)),
    "acolyte": ((120, 186, 236), (52, 102, 160)),
    "merchant": ((226, 170, 70), (138, 90, 26)),
    "thief": ((104, 118, 138), (44, 50, 66)),
}


def tile(job):
    """A rounded tile with a vertical gradient, a dark rim and a light top edge."""
    img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    top, bottom = CLASS[job]
    px = img.load()
    for y in range(S):
        k = y / (S - 1)
        color = tuple(int(top[i] + (bottom[i] - top[i]) * k) for i in range(3)) + (255,)
        for x in range(S):
            px[x, y] = color
    d = ImageDraw.Draw(img)
    d.rectangle([0, 0, S - 1, S - 1], outline=INK)
    d.line([1, 1, S - 2, 1], fill=tuple(min(255, c + 50) for c in top) + (255,))
    for x, y in ((0, 0), (S - 1, 0), (0, S - 1), (S - 1, S - 1)):
        px[x, y] = (0, 0, 0, 0)
    return img, d


def sword(d, x0, y0, x1, y1, blade=STEEL):
    """A sword from hilt (x0, y0) to tip (x1, y1), diagonal."""
    d.line([x0, y0, x1, y1], fill=INK, width=3)
    d.line([x0, y0, x1, y1], fill=blade, width=1)
    gx, gy = x0 + (x1 - x0) // 4, y0 + (y1 - y0) // 4
    d.line([gx - 2, gy + 2, gx + 2, gy - 2], fill=GOLD_DARK, width=2)
    d.point([x0, y0], fill=GOLD)


def dagger(d, x0, y0, x1, y1):
    d.line([x0, y0, x1, y1], fill=INK, width=3)
    d.line([x0, y0, x1, y1], fill=STEEL, width=1)
    mx, my = (2 * x0 + x1) // 3, (2 * y0 + y1) // 3
    d.line([mx - 2, my - 2, mx + 2, my + 2], fill=BROWN, width=1)
    d.line([x0, y0, mx, my], fill=BROWN, width=1)


def arrow(d, x0, y0, x1, y1, head=STEEL):
    d.line([x0, y0, x1, y1], fill=BROWN_DARK, width=1)
    dx, dy = (x1 - x0), (y1 - y0)
    n = max(abs(dx), abs(dy))
    ux, uy = dx / n, dy / n
    px, py = -uy, ux
    tip = (x1, y1)
    d.polygon([tip, (x1 - 3 * ux + 2 * px, y1 - 3 * uy + 2 * py), (x1 - 3 * ux - 2 * px, y1 - 3 * uy - 2 * py)], fill=head, outline=INK)
    d.line([x0, y0, x0 - 2 * ux + 2 * px, y0 - 2 * uy + 2 * py], fill=WHITE)
    d.line([x0, y0, x0 - 2 * ux - 2 * px, y0 - 2 * uy - 2 * py], fill=WHITE)


def flame(d, cx, cy, big=True):
    r = 6 if big else 4
    d.polygon([(cx, cy - r - 4), (cx + r, cy + 1), (cx + r - 1, cy + r - 1), (cx - r + 1, cy + r - 1), (cx - r, cy + 1)], fill=ORANGE, outline=INK)
    d.polygon([(cx, cy - r + 1), (cx + r - 3, cy + 2), (cx, cy + r - 2), (cx - r + 3, cy + 2)], fill=YELLOW)


def burst(d, cx, cy, r, fill, inner):
    pts = []
    import math
    for i in range(16):
        a = math.pi * 2 * i / 16
        rr = r if i % 2 == 0 else r * 0.55
        pts.append((cx + rr * math.cos(a), cy + rr * math.sin(a)))
    d.polygon(pts, fill=fill, outline=INK)
    d.ellipse([cx - r * 0.35, cy - r * 0.35, cx + r * 0.35, cy + r * 0.35], fill=inner)


def cross(d, cx, cy, arm, thick, fill):
    d.rectangle([cx - thick, cy - arm, cx + thick, cy + arm], fill=INK)
    d.rectangle([cx - arm, cy - thick, cx + arm, cy + thick], fill=INK)
    d.rectangle([cx - thick + 1, cy - arm + 1, cx + thick - 1, cy + arm - 1], fill=fill)
    d.rectangle([cx - arm + 1, cy - thick + 1, cx + arm - 1, cy + thick - 1], fill=fill)


def eye(d, cx, cy, iris=BLUE):
    d.polygon([(cx - 8, cy), (cx - 4, cy - 4), (cx + 4, cy - 4), (cx + 8, cy), (cx + 4, cy + 4), (cx - 4, cy + 4)], fill=WHITE, outline=INK)
    d.ellipse([cx - 3, cy - 3, cx + 3, cy + 3], fill=iris, outline=INK)
    d.point([cx, cy], fill=INK)
    d.point([cx - 1, cy - 2], fill=WHITE)


def plus(d, cx, cy, fill):
    cross(d, cx, cy, 3, 1, fill)


def drop(d, cx, cy, fill, dark):
    d.polygon([(cx, cy - 7), (cx + 5, cy + 1), (cx + 4, cy + 5), (cx - 4, cy + 5), (cx - 5, cy + 1)], fill=fill, outline=INK)
    d.ellipse([cx - 5, cy - 1, cx + 5, cy + 7], fill=fill, outline=INK)
    d.polygon([(cx, cy - 6), (cx + 4, cy + 1), (cx - 4, cy + 1)], fill=fill)
    d.line([cx - 2, cy + 1, cx - 2, cy + 4], fill=WHITE)
    d.point([cx + 2, cy + 5], fill=dark)


def heart(d, cx, cy, fill):
    d.ellipse([cx - 7, cy - 6, cx - 1, cy], fill=fill, outline=INK)
    d.ellipse([cx + 1, cy - 6, cx + 7, cy], fill=fill, outline=INK)
    d.polygon([(cx - 7, cy - 2), (cx + 7, cy - 2), (cx, cy + 6)], fill=fill, outline=INK)
    d.rectangle([cx - 6, cy - 4, cx + 6, cy - 2], fill=fill)
    d.point([cx - 4, cy - 4], fill=WHITE)


def coin(d, cx, cy, r=6):
    d.ellipse([cx - r, cy - r, cx + r, cy + r], fill=GOLD, outline=GOLD_DARK)
    d.ellipse([cx - r + 2, cy - r + 2, cx + r - 2, cy + r - 2], outline=GOLD_DARK)
    d.line([cx, cy - 2, cx, cy + 2], fill=GOLD_DARK)
    d.point([cx - r + 2, cy - r + 3], fill=WHITE)


def basic_skill(d):
    d.polygon([(12, 3), (14, 9), (20, 9), (15, 13), (17, 19), (12, 15), (7, 19), (9, 13), (4, 9), (10, 9)], fill=WHITE, outline=INK)
    d.polygon([(12, 6), (13, 10), (11, 10)], fill=YELLOW)


def first_aid(d):
    d.rectangle([4, 7, 19, 16], fill=WHITE, outline=INK)
    d.line([5, 15, 18, 15], fill=(220, 210, 196, 255))
    cross(d, 12, 11, 4, 1, RED)


def play_dead(d):
    d.rectangle([6, 9, 17, 20], fill=(170, 170, 176, 255), outline=INK)
    d.ellipse([6, 3, 17, 14], fill=(170, 170, 176, 255), outline=INK)
    d.rectangle([7, 9, 16, 19], fill=(170, 170, 176, 255))
    d.line([11, 7, 11, 15], fill=INK)
    d.line([12, 7, 12, 15], fill=INK)
    d.line([9, 10, 14, 10], fill=INK)
    d.line([3, 21, 20, 21], fill=GREEN_DARK, width=2)


def sword_mastery(d):
    sword(d, 5, 18, 19, 4)
    d.point([18, 3], fill=WHITE)


def increase_hp_recovery(d):
    heart(d, 11, 12, RED)
    plus(d, 18, 5, GREEN)


def bash(d):
    burst(d, 14, 10, 8, YELLOW, WHITE)
    sword(d, 3, 21, 12, 12)


def magnum_break(d):
    burst(d, 12, 12, 10, ORANGE, YELLOW)
    flame(d, 12, 13, big=False)


def increase_sp_recovery(d):
    drop(d, 11, 11, BLUE, ICE_DARK)
    plus(d, 18, 5, GREEN)


def fire_bolt(d):
    flame(d, 12, 13)


def cold_bolt(d):
    for a, b in (((12, 2), (12, 21)), ((4, 7), (20, 16)), ((4, 16), (20, 7))):
        d.line([a, b], fill=INK, width=3)
    for a, b in (((12, 3), (12, 20)), ((5, 7), (19, 16)), ((5, 16), (19, 7))):
        d.line([a, b], fill=ICE, width=1)
    d.ellipse([10, 9, 14, 13], fill=WHITE, outline=ICE_DARK)


def lightning_bolt(d):
    d.polygon([(14, 2), (6, 13), (11, 13), (8, 22), (18, 9), (13, 9), (16, 2)], fill=YELLOW, outline=INK)
    d.line([13, 4, 9, 11], fill=WHITE)


def napalm_beat(d):
    d.ellipse([5, 3, 18, 16], fill=(236, 228, 255, 255), outline=INK)
    d.polygon([(5, 10), (18, 10), (18, 20), (15, 17), (12, 20), (9, 17), (5, 20)], fill=(236, 228, 255, 255), outline=INK)
    d.rectangle([6, 10, 17, 16], fill=(236, 228, 255, 255))
    d.rectangle([8, 8, 9, 10], fill=PURPLE)
    d.rectangle([14, 8, 15, 10], fill=PURPLE)
    d.ellipse([10, 12, 13, 15], fill=INK)


def owls_eye(d):
    eye(d, 12, 12, (230, 170, 40, 255))


def vultures_eye(d):
    eye(d, 12, 12, GREEN_DARK)
    d.line([12, 1, 12, 5], fill=WHITE)
    d.line([12, 19, 12, 22], fill=WHITE)
    d.line([1, 12, 3, 12], fill=WHITE)
    d.line([21, 12, 22, 12], fill=WHITE)


def double_strafe(d):
    arrow(d, 4, 13, 19, 4)
    arrow(d, 5, 20, 20, 11)


def arrow_shower(d):
    for x in (5, 12, 19):
        arrow(d, x, 2 + (x % 3), x, 15 + (x % 3))
    d.line([2, 21, 21, 21], fill=GREEN_DARK, width=2)


def heal(d):
    cross(d, 12, 12, 7, 2, GREEN)
    d.point([5, 4], fill=WHITE)
    d.point([19, 19], fill=WHITE)
    d.point([18, 4], fill=WHITE)


def divine_protection(d):
    d.polygon([(4, 4), (20, 4), (20, 12), (12, 21), (4, 12)], fill=STEEL, outline=INK)
    d.polygon([(6, 6), (18, 6), (18, 12), (12, 18), (6, 12)], fill=(236, 240, 248, 255))
    cross(d, 12, 11, 4, 1, GOLD)


def blessing(d):
    d.ellipse([6, 2, 18, 7], outline=GOLD, width=2)
    for side in (-1, 1):
        cx = 12 + side * 5
        pts = [(12, 13), (cx + side * 6, 8), (cx + side * 7, 13), (cx + side * 5, 17), (12, 17)]
        d.polygon(pts, fill=WHITE, outline=INK)
        d.line([cx + side * 1, 12, cx + side * 5, 12], fill=(200, 210, 230, 255))
    d.ellipse([10, 11, 14, 15], fill=GOLD, outline=INK)


def increase_agi(d):
    d.polygon([(7, 5), (13, 5), (13, 13), (18, 15), (18, 19), (7, 19)], fill=BROWN, outline=INK)
    d.line([8, 17, 17, 17], fill=BROWN_DARK)
    for y in (7, 10, 13):
        d.line([1, y, 5, y], fill=WHITE)
    d.polygon([(13, 5), (19, 2), (16, 8)], fill=WHITE, outline=INK)


def enlarge_weight_limit(d):
    d.polygon([(8, 6), (16, 6), (19, 12), (19, 20), (5, 20), (5, 12)], fill=(196, 160, 104, 255), outline=INK)
    d.rectangle([9, 3, 15, 6], fill=(170, 130, 80, 255), outline=INK)
    d.line([7, 9, 17, 9], fill=BROWN_DARK)
    plus(d, 12, 15, GREEN)


def mammonite(d):
    coin(d, 9, 13)
    coin(d, 15, 9, 5)
    burst(d, 17, 17, 5, YELLOW, WHITE)


def loud_exclamation(d):
    d.ellipse([3, 3, 20, 17], fill=WHITE, outline=INK)
    d.polygon([(7, 15), (11, 16), (5, 21)], fill=WHITE, outline=INK)
    d.line([8, 15, 10, 16], fill=WHITE)
    d.rectangle([11, 5, 13, 11], fill=RED)
    d.rectangle([11, 13, 13, 14], fill=RED)


def double_attack(d):
    dagger(d, 4, 20, 17, 7)
    dagger(d, 19, 20, 7, 7)


def improve_dodge(d):
    for i, alpha in enumerate((90, 160, 255)):
        x = 5 + i * 4
        color = (240, 240, 250, alpha)
        d.ellipse([x, 4, x + 4, 8], fill=color)
        d.line([x + 2, 8, x + 2, 15], fill=color, width=2)
        d.line([x + 2, 15, x - 1, 20], fill=color, width=2)
        d.line([x + 2, 15, x + 5, 20], fill=color, width=2)
        d.line([x - 1, 11, x + 5, 10], fill=color, width=1)


def steal(d):
    d.polygon([(4, 14), (8, 8), (10, 8), (10, 4), (12, 4), (12, 8), (14, 4), (16, 4), (15, 9), (18, 8), (19, 10), (15, 16), (7, 18)], fill=SKIN, outline=INK)
    coin(d, 17, 17, 4)


def envenom(d):
    drop(d, 14, 12, GREEN, GREEN_DARK)
    dagger(d, 3, 21, 9, 15)


ICONS = {
    "basic_skill": ("novice", basic_skill),
    "first_aid": ("novice", first_aid),
    "play_dead": ("novice", play_dead),
    "sword_mastery": ("swordman", sword_mastery),
    "increase_hp_recovery": ("swordman", increase_hp_recovery),
    "bash": ("swordman", bash),
    "magnum_break": ("swordman", magnum_break),
    "increase_sp_recovery": ("mage", increase_sp_recovery),
    "fire_bolt": ("mage", fire_bolt),
    "cold_bolt": ("mage", cold_bolt),
    "lightning_bolt": ("mage", lightning_bolt),
    "napalm_beat": ("mage", napalm_beat),
    "owls_eye": ("archer", owls_eye),
    "vultures_eye": ("archer", vultures_eye),
    "double_strafe": ("archer", double_strafe),
    "arrow_shower": ("archer", arrow_shower),
    "heal": ("acolyte", heal),
    "divine_protection": ("acolyte", divine_protection),
    "blessing": ("acolyte", blessing),
    "increase_agi": ("acolyte", increase_agi),
    "enlarge_weight_limit": ("merchant", enlarge_weight_limit),
    "mammonite": ("merchant", mammonite),
    "loud_exclamation": ("merchant", loud_exclamation),
    "double_attack": ("thief", double_attack),
    "improve_dodge": ("thief", improve_dodge),
    "steal": ("thief", steal),
    "envenom": ("thief", envenom),
}


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    sheet = Image.new("RGBA", (S * 9 * 3, S * 3 * 3), (30, 30, 36, 255))
    for i, (key, (job, draw)) in enumerate(ICONS.items()):
        img, d = tile(job)
        draw(d)
        img.save(OUT / f"{key}.png")
        big = img.resize((S * 3, S * 3), Image.NEAREST)
        sheet.paste(big, ((i % 9) * S * 3, (i // 9) * S * 3), big)
    if "--preview" in sys.argv:
        sheet.save(sys.argv[sys.argv.index("--preview") + 1])
    print(f"{len(ICONS)} icons in {OUT}")


if __name__ == "__main__":
    main()
