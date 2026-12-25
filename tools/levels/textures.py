"""The shared texture set: every surface and picture in the levels, at 32 px per unit.

`paint_all` writes them to art/textures. A texture's name is also its material's name, and the
game reads what the ground is made of from that (see src/level/ground.rs::classify), so names
say what the thing is: `cobble`, `planks`, `leaf_green`.
"""

from __future__ import annotations

import math

import numpy as np

from paint import (
    BARK, BLUE, BRASS, CASTLE, COBBLE, CREAM, DIRT, GRASS, GRASS_DRY, GRASS_LUSH, IRON, LEAF, LEAF_GOLD, LEAF_OLIVE,
    LEAF_ROSE, MUD, PINE, PLASTER, PX, RED, ROCK, ROOF_BLUE, ROOF_GREEN, ROOF_RED, STRAW, TIMBER, WATER, WATERFALL, WOOD, cells,
    cut, fbm, opaque, pick, ramp, relief, rng, shaded, stamp, tidy, value_noise, write_png,
)

T = 128  # tiling surfaces repeat every 4 units


# ---------------------------------------------------------------- ground (also used by ground.py)

TUFTS = [
    ["+..+.", ".+.+.", ".+++.", "-===-"],
    [".+..+", ".+.+.", "-+++.", ".===-"],
    ["+.+", "+.+", "-+-", "=-="],
    ["..+.", "+.+.", "+++.", "-=--"],
    [".+.", ".+.", "-=-"],
]
TUFT_LEVELS = {"+": 0.17, "-": -0.07, "=": -0.12}


def grass_value(h, w, r, density=1.0):
    """Mown-looking turf: soft light and dark patches with little tufts over them."""
    v = 0.35 + 0.27 * fbm(h, w, 40, r, 3) + 0.17 * (value_noise(h, w, h // 4, w // 2, r) - 0.5)
    for i, tuft in enumerate(TUFTS):
        n = int(h * w / 430 * density)
        stamp(v, tuft, r.integers(0, w, n), r.integers(0, h, n), TUFT_LEVELS)
    return v


def dirt_value(h, w, r):
    """Trodden earth: broad soft blotches, a few pebbles and scuffs."""
    v = 0.42 + 0.34 * fbm(h, w, 34, r, 3) + 0.06 * (value_noise(h, w, h // 2, w // 3, r) - 0.5)
    n = h * w // 900
    stamp(v, [".++.", "++++", "=++=", ".==."], r.integers(0, w, n), r.integers(0, h, n), {"+": 0.16, "=": -0.2})
    stamp(v, ["++", "=="], r.integers(0, w, n * 2), r.integers(0, h, n * 2), {"+": 0.13, "=": -0.13})
    stamp(v, ["---..", "..---"], r.integers(0, w, n), r.integers(0, h, n), {"-": -0.09})
    return v


def stones_value(edge, ident, r, tone=0.22, gap=1.1, grain=None):
    """Rounded stones from `paint.cells`: lit on their upper left, dark in the joints."""
    h, w = edge.shape
    height = np.clip(edge - gap, 0, 4.0) / 4.0
    tones = r.random(ident.max() + 1)[ident]
    v = 0.52 + (tones - 0.5) * tone + relief(height, 0.75)
    v += 0.10 * (fbm(h, w, 7, r, 2) - 0.5) if grain is None else grain
    return np.where(edge < gap, 0.10 + 0.08 * tones, np.clip(v, 0.22, 0.97))


def cobble():
    r = rng(21)
    edge, ident, _, _ = cells(T, T, 9, 8, r, 0.55, brick=False)
    return opaque(shaded(stones_value(edge, ident, r), COBBLE))


def paving():
    """Square slabs, 1 unit across, worn at the corners."""
    r = rng(22)
    s = 32
    yy, xx = np.mgrid[0:T, 0:T]
    ident = (yy // s) * (T // s) + (xx // s)
    fx, fy = xx % s, yy % s
    edge = np.minimum(np.minimum(fx, s - 1 - fx), np.minimum(fy, s - 1 - fy)).astype(float)
    corner = np.minimum(fx, s - 1 - fx) + np.minimum(fy, s - 1 - fy)
    edge = np.where(corner < 4, 0, edge)
    edge += 0.8 * (fbm(T, T, 9, r, 2) - 0.45)
    return opaque(shaded(stones_value(edge * 0.8, ident, r, 0.2, 0.7), COBBLE))


# ---------------------------------------------------------------- walls and roofs

def ashlar(colors, seed, course=16, lengths=(22, 42)):
    """Squared stone blocks in courses, each with a lit top edge and a shaded foot."""
    r = rng(seed)
    v = np.zeros((T, T))
    grain = 0.13 * (fbm(T, T, 10, r, 3) - 0.5)
    for row in range(T // course):
        cuts = [0]
        while cuts[-1] < T:
            cuts.append(cuts[-1] + int(r.integers(*lengths)))
        cuts[-1] = T
        if len(cuts) > 2 and cuts[-1] - cuts[-2] < 12:
            cuts.pop(-2)
        shift = int(r.integers(0, T))
        for a, b in zip(cuts, cuts[1:]):
            tone = 0.60 + (r.random() - 0.5) * 0.2
            block = np.full((course, b - a), tone)
            block[0, :], block[:, 0] = 0.12, 0.16
            block[1, 1:] += 0.17
            block[1:, 1] += 0.07
            block[-1, 1:] -= 0.17
            block[1:, -1] -= 0.09
            if r.random() < 0.35:  # a chipped corner
                block[1:4, 1:4] -= 0.2
            xs = (np.arange(a, b) + shift) % T
            v[row * course:(row + 1) * course, xs] = block
    return opaque(shaded(v + np.where(v > 0.2, grain, 0), colors))


def rubble():
    """Rough field stones for house footings and garden walls."""
    r = rng(24)
    edge, ident, _, _ = cells(T, T, 9, 6, r, 0.6, brick=True, squash=1.35)
    return opaque(shaded(stones_value(edge, ident, r, 0.3), ROCK))


def plaster(colors, seed):
    r = rng(seed)
    v = 0.72 + 0.22 * (fbm(T, T, 46, r, 3) - 0.5) + 0.07 * (fbm(T, T, 8, r, 2, 0.4) - 0.5)
    for _ in range(5):  # hairline cracks
        x, y = int(r.integers(0, T)), int(r.integers(0, T))
        for _ in range(int(r.integers(6, 15))):
            v[y % T, x % T] -= 0.2
            v[(y + 1) % T, x % T] += 0.05
            x += int(r.integers(-1, 2))
            y += 1
    return opaque(shaded(v, colors))


def grain(h, w, r, lines=5.0):
    """Wood grain running down the picture."""
    v = 0.5 + 0.34 * (fbm(h, w, lines, r, 2, 9.0) - 0.5) + 0.2 * (fbm(h, w, 14, r, 2, 4.0) - 0.5)
    for _ in range(h * w // 2600):  # knots
        x, y = int(r.integers(0, w)), int(r.integers(0, h))
        stamp(v, [".-.", "-+-", "-+-", ".-."], np.array([x]), np.array([y]), {"-": -0.15, "+": -0.05})
    return v


def timber():
    return opaque(shaded(grain(T, 64, rng(26)), TIMBER))


def boards(colors, seed, width=16, seam=0.12, nails=True):
    """Boards running down the picture."""
    r = rng(seed)
    v = grain(T, T, r)
    for b in range(T // width):
        x = b * width
        v[:, x:x + width] += (r.random() - 0.5) * 0.2
        v[:, x] = seam
        v[:, x + 1] += 0.13
        v[:, x + width - 1] -= 0.13
        end = int(r.integers(0, T))
        v[end, x:x + width] = seam
        v[(end + 1) % T, x + 1:x + width] += 0.13
        if nails:
            for y in (end - 4, end + 4):
                for nx in (x + 4, x + width - 4):
                    v[y % T, nx] = 0.08
    return opaque(shaded(v, colors))


def roof(colors, seed, tw=16, th=14):
    """Rows of round-ended clay tiles overlapping downwards."""
    r = rng(seed)
    rows = 9
    h = rows * th + 2  # 128
    v = np.zeros((h, T))
    for row in range(-1, rows + 1):
        for col in range(-1, T // tw + 1):
            x0 = col * tw + (tw // 2 if row % 2 else 0)
            y0 = row * th
            tone = 0.56 + (r.random() - 0.5) * 0.26
            for j in range(th + 5):
                # The rounded lower end hangs over the next row.
                inset = max(0, [0, 0, 1, 2, 4][min(4, j - th)] if j >= th else 0)
                for i in range(inset, tw - inset):
                    y, x = y0 + j, (x0 + i) % T
                    if not 0 <= y < h:
                        continue
                    lit = tone + 0.10 * math.sin((i + 0.5) / tw * math.pi) - 0.05
                    lit += 0.10 * (j / th - 0.5)
                    if i == inset or i == tw - 1 - inset:
                        lit = 0.16
                    elif i == inset + 1:
                        lit += 0.10
                    if j < 6 and row > 0:
                        lit -= 0.24 * (1 - j / 6)
                    last = j == th + 4 or i < [0, 0, 1, 2, 4][min(4, max(0, j + 1 - th))] if j >= th else False
                    if last:
                        lit = 0.14
                    elif j >= th + 2:
                        lit += 0.12
                    v[y, x] = lit
    v = v[:T] + 0.08 * (fbm(T, T, 6, r, 2) - 0.5)
    return opaque(shaded(v, colors))


def cliff():
    """A weathered rock face: tall leaning slabs in rough layers, with cracks that come and go."""
    r = rng(28)
    h, w = 192, 256
    yy, xx = np.mgrid[0:h, 0:w]
    warp = (9 * (fbm(h, w, 40, r, 2) - 0.5)).astype(int)
    edge, ident, ox, oy = cells(h, w, 4, 13, r, 0.9, brick=True, squash=0.36)
    edge, ident, ox, oy = (a[yy, (xx + warp) % w] for a in (edge, ident, ox, oy))
    n = ident.max() + 1
    tilt_x, tone = r.uniform(-0.022, 0.004, n), r.uniform(-0.10, 0.10, n)
    v = 0.52 + tone[ident] + tilt_x[ident] * ox - 0.0018 * oy
    # Ledges: each layer catches light on its lip and shades the one below.
    layers = (yy + 16 * fbm(h, w, 60, r, 2) + 7 * r.random(n)[ident]) % 48
    v += 0.16 * np.clip(1 - np.abs(layers - 3) / 3.5, 0, 1) - 0.13 * np.clip(1 - np.abs(layers - 10) / 6, 0, 1)
    v += 0.20 * (fbm(h, w, 11, r, 3, 1.6) - 0.5)
    v += relief(np.clip(edge, 0, 3) / 3, 0.35)
    crack = np.clip((fbm(h, w, 30, r, 2) - 0.36) * 5, 0, 1)
    v -= crack * 0.42 * np.clip(1.6 - edge, 0, 1)
    return opaque(shaded(v, ROCK, 2))


def boulder():
    r = rng(29)
    edge, ident, ox, oy = cells(T, T, 3, 3, r, 0.9)
    n = ident.max() + 1
    v = 0.60 + r.uniform(-0.10, 0.10, n)[ident] + r.uniform(-0.006, 0.002, n)[ident] * ox + 0.26 * (fbm(T, T, 16, r, 3) - 0.5)
    v += relief(np.clip(edge, 0, 4) / 4, 0.32)
    return opaque(shaded(v, ROCK, 2))


def bark():
    r = rng(30)
    h, w = T, 64
    warp = (3 * np.sin(np.arange(h) / h * 2 * math.pi)[:, None] + np.arange(w)[None, :]).astype(int) % w
    v = 0.5 + 0.62 * (fbm(h, w, 6, r, 2, 5.0) - 0.5)
    v = v[np.arange(h)[:, None], warp]
    v += relief(v, 0.55)
    return opaque(shaded(v, BARK))


def water():
    """Calm water: a soft web of light over blue-green (in Blender: the game draws its own, see `ripples`)."""
    r = rng(31)
    edge, _, _, _ = cells(T, T, 5, 5, r, 0.9, squash=1.5)
    edge2, _, _, _ = cells(T, T, 8, 7, r, 0.9, squash=1.7)
    v = 0.30 + 0.16 * (fbm(T, T, 50, r, 2) - 0.5)
    v += 0.20 * np.clip(1 - edge / 2.2, 0, 1) + 0.10 * np.clip(1 - edge2 / 1.6, 0, 1)
    return opaque(shaded(v, WATER))


def solid(colors, seed, base=0.55, spread=0.16, size=32):
    r = rng(seed)
    return opaque(shaded(base + spread * (fbm(size, size, 9, r, 2) - 0.5), colors))


def canvas(colors, seed):
    """Tent cloth: soft folds, a seam every two units with a row of stitches either side."""
    r = rng(seed)
    y, x = np.mgrid[0:T, 0:T]
    v = 0.56 + 0.05 * np.sin(x * 2 * np.pi / T * 2 + 0.6) + 0.10 * (fbm(T, T, 5, r, 2, 3.0) - 0.5) + 0.025 * ((x + y) % 2)
    v[:, 0] = 0.24
    v[:, 1] = 0.72
    for sx in (4, T - 4):
        v[(y[:, 0] % 6) < 3, sx] = 0.86
    return opaque(shaded(v, colors))


def thatch(colors=STRAW, seed=33):
    r = rng(seed)
    v = 0.52 + 0.7 * (fbm(T, T, 3, r, 2, 7.0) - 0.5) + 0.2 * (fbm(T, T, 24, r, 2) - 0.5)
    return opaque(shaded(v, colors))


# ---------------------------------------------------------------- leaves, grass and flowers

def draw_leaves(h, w, spots, r, colors, length=(5.0, 7.5), width=0.42):
    """Overlapping leaves painted back to front. `spots`: (x, y, value 0..1) in that order."""
    v = np.full((h, w), -1.0)
    yy, xx = np.mgrid[0:h, 0:w]
    for x, y, lit in spots:
        angle, long = r.uniform(0.15, math.pi - 0.15), r.uniform(*length)
        c, s = math.cos(angle), math.sin(angle)
        dx, dy = xx - x, yy - y
        along, across = dx * c + dy * s, -dx * s + dy * c
        t = along / long + 0.5
        half = width * long * np.sin(np.clip(t, 0, 1) * math.pi) ** 0.8 * 0.5
        inside = (t > 0) & (t < 1) & (np.abs(across) <= half)
        # A lit upper half, a shaded lower one, and a dark rim that keeps the leaves apart.
        up = across * (1 if c > 0 else -1)
        leaf = lit + np.where(up < 0, 0.09, -0.05) + r.uniform(-0.05, 0.05)
        rim = inside & ~((t > 0.08) & (t < 0.92) & (np.abs(across) <= half - 0.9)) & (dy > 0)
        v = np.where(inside, np.where(rim, lit - 0.20, leaf), v)
    return cut(colors[pick(np.clip(v, 0, 0.999), colors)], v > -0.5)


def leaf_mass(colors, seed):
    """The solid inside of a tree crown: leaves edge to edge, a little darker than the cards."""
    r = rng(seed)
    v = np.full((T, T), 0.16)
    yy, xx = np.mgrid[0:T, 0:T]
    for i in range(760):
        x, y, angle, long = r.uniform(0, T), r.uniform(0, T), r.uniform(0.15, 3.0), r.uniform(5, 7.5)
        lit = 0.16 + 0.42 * i / 760 + r.uniform(-0.07, 0.07)
        c, s = math.cos(angle), math.sin(angle)
        dx, dy = (xx - x + T / 2) % T - T / 2, (yy - y + T / 2) % T - T / 2
        near = (np.abs(dx) < 6) & (np.abs(dy) < 6)
        along, across = dx * c + dy * s, -dx * s + dy * c
        t = along / long + 0.5
        half = 0.22 * long * np.sin(np.clip(t, 0, 1) * math.pi) ** 0.8
        inside = near & (t > 0) & (t < 1) & (np.abs(across) <= half)
        v = np.where(inside, lit + np.where(across * (1 if c > 0 else -1) < 0, 0.08, -0.06), v)
    return opaque(shaded(v, colors))


def leaf_cards(colors, seed):
    """Two sprays of leaves, 2 units across, side by side."""
    r = rng(seed)
    s = 2 * PX
    sprays = []
    for _ in range(2):
        spots = []
        lobes = [(s / 2, s / 2, 17)] + [
            (s / 2 + 15 * math.cos(a), s / 2 + 14 * math.sin(a), r.uniform(9, 13))
            for a in np.linspace(0, 2 * math.pi, 7)[:-1] + r.uniform(0, 1)
        ]
        for i in range(230):
            lx, ly, lr = lobes[int(r.integers(0, len(lobes)))]
            a, d = r.uniform(0, 2 * math.pi), lr * math.sqrt(r.random())
            x, y = lx + d * math.cos(a), ly + d * math.sin(a)
            depth = i / 230
            up = 1 - y / s
            spots.append((min(max(x, 5), s - 5), min(max(y, 5), s - 5), 0.18 + 0.42 * depth + 0.26 * up))
        sprays.append(draw_leaves(s, s, spots, r, colors))
    return np.hstack(sprays)


def pine_card(colors=PINE, seed=44):
    """A drooping pine bough seen from the front: 3 units wide, 1.5 high, hung by its top edge."""
    r = rng(seed)
    h, w = 48, 96
    v = np.full((h, w), -1.0)
    for i in range(900):
        depth = i / 900
        x = r.uniform(3, w - 3)
        side = abs(x - w / 2) / (w / 2)
        reach = (h - 6) * (1 - 0.62 * side ** 1.6)
        y = r.uniform(0, max(4, reach - 6)) * (0.35 + 0.65 * depth)
        lean = (x - w / 2) / w * 1.3 + r.uniform(-0.25, 0.25)
        lit = 0.20 + 0.40 * depth + r.uniform(-0.08, 0.08)
        for k in range(int(r.integers(6, 11))):
            px, py = int(x + lean * k), int(y + k)
            if 0 <= px < w and 0 <= py < h:
                v[py, px] = lit + (0.16 if k > 5 else 0.0)
    return cut(colors[pick(np.clip(v, 0, 0.999), colors)], v > -0.5)


def ivy(colors=LEAF, seed=45):
    """Ivy hanging down a wall, 2 x 3 units, thick at the top."""
    r = rng(seed)
    h, w = 96, 64
    spots = []
    strands = [(r.uniform(6, w - 6), r.uniform(0.45, 1.0) * (h - 8)) for _ in range(11)]
    for i in range(330):
        x0, length = strands[int(r.integers(0, len(strands)))]
        y = length * r.random() ** 1.5
        x = x0 + 4 * math.sin(y / 11 + x0) + r.uniform(-5, 5) * (1 - 0.6 * y / h)
        spots.append((min(max(x, 4), w - 4), min(max(y, 4), h - 5), 0.2 + 0.4 * i / 330 + 0.12 * r.random()))
    return draw_leaves(h, w, spots, r, colors, (4.5, 6.5), 0.5)


def blades(h, w, count, r, colors, tall):
    """One tuft of grass blades rising from the bottom of the picture."""
    v = np.full((h, w), -1.0)
    for i in range(count):
        depth = i / count
        x0 = w / 2 + r.uniform(-0.30, 0.30) * w
        height = r.uniform(0.55, 1.0) * (h - 2) * (1 - 0.5 * abs(x0 - w / 2) / (w / 2))
        lean = (x0 - w / 2) / w * r.uniform(0.6, 1.8) * h * 0.5 + r.uniform(-3, 3)
        for k in range(int(height)):
            t = k / height
            x = x0 + lean * t * t
            thick = (2 if t < 0.55 else 1) if tall else (2 if t < 0.8 else 1)
            for dx in range(thick):
                px, py = int(x) + dx, h - 1 - k
                if 0 <= px < w and 0 <= py < h:
                    v[py, px] = 0.16 + 0.26 * depth + 0.42 * t + (0.05 if dx == 0 else -0.05)
    return cut(colors[pick(np.clip(v, 0, 0.999), colors)], v > -0.5)


def grass_tall():
    r = rng(46)
    return np.hstack([blades(48, 48, 15 + 2 * i, r, c, True) for i, c in enumerate((GRASS, GRASS_LUSH, GRASS, GRASS_DRY))])


def grass_short():
    r = rng(47)
    return np.hstack([blades(20, 32, 11 + i, r, c, False) for i, c in enumerate((GRASS, GRASS_LUSH, GRASS, GRASS_LUSH))])


def reeds():
    """Reeds with brown heads for the water's edge."""
    r = rng(48)
    out = blades(64, 32, 10, r, GRASS_LUSH, True)
    for x, top in ((11, 6), (18, 1), (22, 11)):
        out[top + 9:63, x] = [*GRASS_LUSH[3], 255]
        out[top:top + 9, x:x + 2] = [*TIMBER[3], 255]
        out[top:top + 9, x] = [*TIMBER[5], 255]
    return out


PETALS = {
    "red": RED[[2, 4, 6]], "white": CREAM[[2, 5, 7]], "gold": LEAF_GOLD[[3, 5, 7]], "violet": ramp("5b4a86", "8a76b4", "c0b0dc"),
    "rose": LEAF_ROSE[[2, 4, 6]], "blue": BLUE[[3, 5, 7]],
}


def flower_cards():
    """Four little clumps of flowers, 1 unit wide each: red, white, gold, violet."""
    r = rng(49)
    out = []
    for name in ("red", "white", "gold", "violet"):
        dark, mid, light = PETALS[name]
        img = blades(32, 32, 8, r, GRASS_LUSH, False)
        img[:14] = 0
        for _ in range(6):
            x, y = int(r.integers(4, 26)), int(r.integers(3, 17))
            img[y + 3:30, x + 1] = [*GRASS_LUSH[2], 255]
            for dx, dy, c in ((0, 1, mid), (2, 1, dark), (1, 0, light), (1, 2, dark), (0, 0, light), (2, 0, mid), (0, 2, dark),
                              (2, 2, dark), (-1, 1, mid), (3, 1, dark), (1, -1, light), (1, 3, dark)):
                img[y + dy, x + dx] = [*c, 255]
            img[y + 1, x + 1] = [*BRASS[6], 255] if name != "gold" else [*TIMBER[3], 255]
        out.append(img)
    return np.hstack(out)


def fringe(colors=GRASS, seed=50):
    """Grass hanging over a ledge: 4 units wide, 1 high, thick along the top."""
    r = rng(seed)
    h, w = 32, T
    v = np.full((h, w), -1.0)
    edge = 9 + 8 * fbm(1, w, 20, r, 2)[0] + r.uniform(-2, 2, w)
    for x in range(w):
        v[:int(edge[x]), x] = 0.42
    for i in range(330):
        x, depth = int(r.integers(0, w)), i / 330
        long = int(r.integers(7, 15))
        y0 = max(0, int(edge[x]) - int(r.integers(5, 15)))
        lean = r.uniform(-0.25, 0.25)
        for k in range(long):
            y = y0 + k
            if y < h - 1:
                v[y, int(x + lean * k) % w] = 0.62 - 0.40 * k / long + 0.14 * depth
    return cut(colors[pick(np.clip(v, 0, 0.999), colors)], v > -0.5)


# ---------------------------------------------------------------- things with a picture on them

def rows_to_picture(rows, key):
    """A small hand-drawn picture: rows of characters and the colour of each."""
    h, w = len(rows), max(len(r) for r in rows)
    out = np.zeros((h, w, 4), np.uint8)
    for y, row in enumerate(rows):
        for x, ch in enumerate(row):
            if ch in key:
                out[y, x] = [*key[ch], 255]
    return out


def door():
    """A round-topped plank door with iron straps, 2.25 x 4 units; see-through above its arch."""
    r = rng(60)
    h, w = 128, 72
    v = grain(h, w, r)
    for b in range(0, w, 12):
        v[:, b:b + 12] += (r.random() - 0.5) * 0.16
        v[:, b] = 0.10
        v[:, b + 1] += 0.13
        v[:, min(b + 11, w - 1)] -= 0.12
    img = shaded(v, WOOD)
    for y in (26, 92):  # straps
        img[y:y + 8, 3:w - 3] = IRON[2]
        img[y, 3:w - 3] = IRON[4]
        img[y + 7, 3:w - 3] = IRON[0]
        for x in range(8, w - 6, 12):
            img[y + 3:y + 5, x:x + 2] = IRON[6]
    yy, xx = np.mgrid[0:12, 0:12]  # ring handle
    d = np.hypot(xx - 5.5, yy - 5.5)
    ring = (d < 5.8) & (d > 3.4)
    part = img[60:72, 52:64]
    part[ring] = IRON[1]
    part[ring & (yy < 5)] = IRON[5]
    img[57:61, 56:60] = IRON[3]
    yy, xx = np.mgrid[0:h, 0:w]
    arch = (yy >= 20) | (np.hypot((xx - w / 2 + 0.5) / (w / 2), (yy - 20) / 20) <= 1)
    rim = arch & ~((yy >= 20) | (np.hypot((xx - w / 2 + 0.5) / (w / 2 - 2), (yy - 20) / 18) <= 1))
    img[rim] = TIMBER[1]
    return opaque(np.where(arch[..., None], img, TIMBER[0]))


def window(lit):
    """A leaded window, 1.5 x 2 units. `lit`: warm light behind it."""
    r = rng(61)
    h, w = 64, 48
    glass = ramp("7a4a3c", "a8683f", "d09046", "ecb862", "f8d98c", "fdf0c0") if lit else BLUE[[1, 2, 3, 4, 5, 7]]
    v = 0.62 + 0.20 * (fbm(h, w, 26, r, 2) - 0.5)
    yy, xx = np.mgrid[0:h, 0:w]
    v += 0.16 * (1 - yy / h) if not lit else 0.22 * (0.5 - np.hypot(xx - w / 2, yy - h * 0.6) / h)
    v[(xx + yy) % 34 < 5] += 0.14
    # Diamond leading.
    lead = ((xx + yy) % 12 == 0) | ((xx - yy) % 12 == 0)
    img = shaded(v, glass, 0)
    img[lead] = (TIMBER[1] if lit else IRON[1])
    frame = np.minimum(np.minimum(xx, w - 1 - xx), np.minimum(yy, h - 1 - yy))
    bars = (np.abs(xx - w // 2 + 0.5) < 2) | (np.abs(yy - h // 2 + 0.5) < 2)
    img[(frame < 5) | bars] = WOOD[3]
    img[(frame == 0) | (frame == 5)] = TIMBER[0]
    img[((frame == 1) & (yy < h // 2)) | (np.abs(xx - w // 2 + 2) < 0.5) & (frame > 5)] = WOOD[5]
    return opaque(img)


def shutter():
    """A painted shutter, 0.75 x 2 units."""
    h, w = 64, 24
    v = np.full((h, w), 0.52)
    for y in range(6, h - 6, 6):
        v[y, 4:-4] += 0.22
        v[y + 4, 4:-4] -= 0.20
        v[y + 5, 4:-4] -= 0.34
    v[:, 0] = v[:, -1] = v[0] = v[-1] = 0.08
    v[1:-1, 1] += 0.2
    v[1, 1:-1] += 0.2
    v[h // 2 - 2:h // 2 + 2, 1:-1] = 0.5
    return opaque(shaded(v, ROOF_GREEN, 0))


def banner(field, seed=62):
    """A long banner, 1.5 x 4 units, with a gold border and a winged sun; cut to a swallowtail."""
    r = rng(seed)
    h, w = 128, 48
    yy, xx = np.mgrid[0:h, 0:w]
    v = 0.5 + 0.13 * np.sin(xx / w * 2 * math.pi * 1.5 + yy / 26) + 0.08 * (fbm(h, w, 12, r, 2) - 0.5) - 0.10 * (yy < 5)
    img = shaded(v, field)
    side = np.minimum(xx, w - 1 - xx)
    tail = h - 1 - 14 + np.abs(xx - w / 2 + 0.5) / (w / 2) * 14
    gold = shaded(v + 0.08, BRASS)
    inner = (side >= 3) & (side < 6) | (np.abs(tail - yy - 4) < 1.6) & (side > 2)
    img = np.where(inner[..., None], gold, img)
    d = np.hypot(xx - 23.5, yy - 46)
    ray = (d > 9.5) & (d < 14) & (np.abs(((np.degrees(np.arctan2(yy - 46, xx - 23.5)) + 22.5) % 45) - 22.5) < 9)
    wings = (np.abs(yy - 66 - np.abs(xx - 23.5) * -0.42) < 3.4 - np.abs(xx - 23.5) * 0.10) & (np.abs(xx - 23.5) < 16) & (np.abs(xx - 23.5) > 2)
    img = np.where((((d < 8) & (d > 4.5)) | (d < 2.6) | ray | wings)[..., None], gold, img)
    return cut(img, yy <= tail)


def awning(colors, seed=63):
    """Striped cloth, 4 x 2 units, with a scalloped front edge."""
    r = rng(seed)
    h, w = 64, T
    yy, xx = np.mgrid[0:h, 0:w]
    v = 0.62 + 0.10 * (fbm(h, w, 14, r, 2) - 0.5) - 0.20 * (yy > h - 13) - 0.1 * (yy == h - 13)
    stripe = (xx // 16) % 2 == 0
    v += np.where((xx % 16 < 2), 0.08, np.where(xx % 16 > 13, -0.10, 0))
    img = np.where(stripe[..., None], shaded(v, colors), shaded(v, CREAM))
    drop = h - 8 + 7 * np.sin((xx % 16 + 0.5) / 16 * math.pi)
    return cut(img, yy <= drop)


def crate_side():
    """One face of a 1-unit crate: planks in a frame with a brace across."""
    r = rng(64)
    s = PX
    v = grain(s, s, r) + 0.02
    for x in range(5, s, 7):
        v[:, x] = 0.12
        v[:, min(x + 1, s - 1)] += 0.1
    yy, xx = np.mgrid[0:s, 0:s]
    brace = np.abs(xx - (s - 1 - yy)) < 4
    v = np.where(brace, 0.60 + 0.1 * (r.random() - 0.5), v)
    v = np.where(np.abs(xx - (s - 1 - yy)) == 4, 0.16, v)
    frame = np.minimum(np.minimum(xx, s - 1 - xx), np.minimum(yy, s - 1 - yy))
    v = np.where(frame < 5, 0.64 + 0.10 * (fbm(s, s, 5, r, 2) - 0.5), v)
    v = np.where(frame == 5, 0.12, v)
    v = np.where((frame == 1) & ((yy < s // 2) | (xx < s // 2)), v + 0.13, v)
    v = np.where(frame == 0, 0.20, v)
    for x in (2, s - 3):
        for y in (2, s - 3):
            v[y, x] = 0.05
    return opaque(shaded(v, WOOD, 0))


def barrel_side():
    """Barrel staves with two iron hoops, 2 x 1.5 units (wraps round the barrel)."""
    r = rng(65)
    h, w = 48, 64
    v = grain(h, w, r)
    for x in range(0, w, 8):
        v[:, x:x + 8] += (r.random() - 0.5) * 0.18
        v[:, x] = 0.12
        v[:, x + 1] += 0.1
    img = shaded(v, WOOD)
    for y in (7, h - 13):
        img[y:y + 6] = IRON[3]
        img[y] = IRON[5]
        img[y + 5] = IRON[0]
        img[y + 6] = TIMBER[1]
    return opaque(img)


SIGNS = {
    # The inn: a bed.
    "inn": ["....................", "....................", ".bb.................", ".bB.................", ".bB.................",
            ".bB.cccc............", ".bBcCCCCrrrrrrr.....", ".bBCCCCCrRRRRRRrr...", ".bBrrrrrrRRRRRRRRbb.", ".bBrrrrrrrrrrrrrrbB.",
            ".bBBBBBBBBBBBBBBBbB.", ".bBbbbbbbbbbbbbbbbB.", ".bB.............bbB.", ".bB..............bB.", "...................."],
    # The smith: a hammer over an anvil.
    "smith": ["....................", ".....iiiii..........", "....iIIIIIib........", "....iIIIIIiBbb......", ".....iiiii..bBbb....",
              "..............bBb...", "....................", "..iiiiiiiiiiiiii....", "..iIIIIIIIIIIIIIi...", "....iIIIIIIIIii.....",
              "......iIIIIi........", "......iIIIIi........", "....iiIIIIIIii......", "....iiiiiiiiii......", "...................."],
    # The healer: a round flask.
    "potion": ["....................", ".........bb.........", "........bBBb........", ".........cc.........", ".........cc.........",
               "........cccc........", ".......cwwwwc.......", "......cwwwwwwc......", ".....crrrrrrrrc.....", ".....crRRrrrrrc.....",
               ".....crRrrrrrrc.....", ".....crrrrrrrrc.....", "......crrrrrrc......", ".......cccccc.......", "...................."],
}


def sign(kind):
    """A hanging shop sign, 1.25 x 1 units."""
    r = rng(66)
    h, w = 32, 40
    img = shaded(0.72 + 0.12 * (fbm(h, w, 10, r, 2) - 0.5), CREAM)
    key = {"b": TIMBER[2], "B": WOOD[4], "c": BLUE[2], "C": CREAM[7], "r": RED[3], "R": RED[5], "i": IRON[1], "I": IRON[4], "w": BLUE[6]}
    if kind == "inn":
        key["c"] = CREAM[4]
    art = rows_to_picture(SIGNS[kind], key)
    art = np.repeat(np.repeat(art, 2, 0), 2, 1)[1:29]
    area = img[2:30, :]
    on = art[..., 3] > 0
    area[on] = art[on][:, :3]
    yy, xx = np.mgrid[0:h, 0:w]
    frame = np.minimum(np.minimum(xx, w - 1 - xx), np.minimum(yy, h - 1 - yy))
    img[frame < 3] = WOOD[3]
    img[(frame == 1) & (yy < h // 2)] = WOOD[5]
    img[(frame == 0) | (frame == 3)] = TIMBER[0]
    return opaque(img)


def rug(h, w, field=RED, seed=67):
    r = rng(seed)
    yy, xx = np.mgrid[0:h, 0:w]
    v = 0.5 + 0.12 * (fbm(h, w, 12, r, 2) - 0.5) + 0.05 * ((xx + yy) % 2)
    img = shaded(v, field, 0)
    frame = np.minimum(np.minimum(xx, w - 1 - xx), np.minimum(yy, h - 1 - yy))
    img[(frame > 2) & (frame < 8)] = shaded(v, BLUE, 0)[(frame > 2) & (frame < 8)]
    gold = shaded(v + 0.05, BRASS, 0)
    lattice = (np.abs(xx - w // 2) % 24 + np.abs(yy - h // 2) % 24)
    img = np.where(((frame == 2) | (frame == 8) | ((frame > 11) & ((lattice == 12) | (lattice < 2))))[..., None], gold, img)
    img[frame == 0] = field[1]
    return opaque(img)


def painting():
    """A small landscape for the inn's wall."""
    r = rng(68)
    h, w = 38, 51
    yy, xx = np.mgrid[0:h, 0:w]
    img = shaded(0.95 - 0.5 * yy / h + 0.1 * (fbm(h, w, 14, r, 2) - 0.5), BLUE)
    hills = h * 0.55 - 7 * np.sin(xx / w * 4.4) - 3 * np.sin(xx / 5)
    img = np.where((yy > hills)[..., None], shaded(0.75 - 0.5 * (yy - hills) / h, BLUE[:6]), img)
    near = h * 0.72 + 3 * np.sin(xx / w * 7 + 1)
    img = np.where((yy > near)[..., None], shaded(0.7 - (yy - near) / h + 0.15 * (fbm(h, w, 5, r, 2) - 0.5), GRASS), img)
    img[int(h * 0.62):int(h * 0.78), 34:40] = CREAM[6]
    img[int(h * 0.54):int(h * 0.62), 33:41] = ROOF_RED[4]
    return opaque(img)


def bottles():
    """Six glass bottles in a row, 2 x 0.75 units."""
    out = np.zeros((24, 64, 4), np.uint8)
    for i, (colors, tall, wide) in enumerate([(ROOF_GREEN, 20, 6), (RED, 16, 8), (BRASS, 22, 6), (BLUE, 15, 8), (LEAF_ROSE, 19, 6), (BRASS, 17, 8)]):
        x = 2 + i * 10 + (8 - wide) // 2
        top = 24 - tall
        out[top + 6:24, x:x + wide] = [*colors[3], 255]
        out[top + 7:23, x + 1] = [*colors[6], 255]
        out[top + 6:24, x + wide - 1] = [*colors[1], 255]
        out[23, x:x + wide] = [*colors[1], 255]
        out[top + 2:top + 6, x + wide // 2 - 1:x + wide // 2 + 1] = [*colors[4], 255]
        out[top:top + 2, x + wide // 2 - 1:x + wide // 2 + 1] = [*WOOD[5], 255]
    return out


def books():
    """A shelf's worth of books, 2 x 0.75 units."""
    r = rng(69)
    out = np.zeros((24, 64, 4), np.uint8)
    x = 0
    while x < 62:
        wide, tall = int(r.integers(4, 7)), int(r.integers(16, 24))
        colors = [RED, BLUE, ROOF_GREEN, TIMBER, BRASS][int(r.integers(0, 5))]
        out[24 - tall:, x:x + wide] = [*colors[3], 255]
        out[24 - tall:, x] = [*colors[5], 255]
        out[24 - tall:, min(x + wide - 1, 63)] = [*colors[1], 255]
        out[24 - tall + 3, x + 1:x + wide - 1] = out[20, x + 1:x + wide - 1] = [*BRASS[5], 255]
        x += wide
    return out


def fire():
    """A flame, 1 x 1 units, bright at its heart."""
    colors = ramp("b8432f", "dd6a35", "f29a45", "fcc865", "fff0b0")
    r = rng(70)
    s = PX
    yy, xx = np.mgrid[0:s, 0:s]
    t = 1 - yy / (s - 1)
    wobble = 2.5 * np.sin(yy / 4.2) * t
    width = 11 * np.sqrt(np.clip(1 - t, 0, 1)) * (0.5 + 0.5 * np.minimum(1, (yy > s - 5) * -0.3 + 1))
    d = np.abs(xx - s / 2 + 0.5 + wobble) / np.maximum(width, 0.3)
    v = 1.0 - 0.55 * d - 0.45 * t + 0.1 * (fbm(s, s, 5, r, 2) - 0.5)
    return cut(shaded(v, colors), (d < 1) & (t < 0.95))


def ripples():
    """What the game's water shader (assets/shaders/water.wgsl) draws ripples, foam and sparkles
    from. Not a picture: red is a web of light, green and blue two soft noises spread evenly over
    0..1 (so a threshold of 0.8 marks a fifth of the water), alpha a third as fine as a strand."""
    r = rng(97)
    edge, _, _, _ = cells(T, T, 5, 5, r, 0.95)
    web = np.clip(1 - edge / 9.0, 0, 1) ** 1.5

    def even(v):
        order = np.empty(v.size)
        order[np.argsort(v, axis=None, kind="stable")] = np.linspace(0, 1, v.size)
        return order.reshape(v.shape)

    return np.dstack([(np.clip(v, 0, 1) * 255).astype(np.uint8) for v in (
        web, even(fbm(T, T, 20, r, 3)), even(fbm(T, T, 11, r, 2)), even(fbm(T, T, 2.4, r, 1)))])


def waterfall():
    """Threads of falling water, 2 x 4 units (the game makes it run)."""
    r = rng(73)
    h, w = 128, 64
    v = 0.74 + 0.9 * (fbm(h, w, 3, r, 2, 9.0) - 0.5) + 0.2 * (fbm(h, w, 9, r, 2, 3.0) - 0.5)
    return cut(shaded(v, WATERFALL, 0), fbm(h, w, 5, r, 2, 9.0) > 0.54)


def waterfall_sheet():
    """The body of a waterfall behind its threads, 4 x 4 units."""
    r = rng(74)
    v = 0.40 + 0.85 * (fbm(T, T, 7, r, 3, 8.0) - 0.5) + 0.2 * (fbm(T, T, 3, r, 1, 7.0) - 0.5)
    return opaque(shaded(v, WATERFALL, 0))


def catalogue() -> dict[str, np.ndarray]:
    """Every shared texture by name. Names ending in `_cut` have see-through parts."""
    out = {
        "grass": opaque(shaded(grass_value(2 * T, 2 * T, rng(11)), GRASS)),
        "grass_dry": opaque(shaded(grass_value(T, T, rng(12)), GRASS_DRY)),
        "dirt": opaque(shaded(dirt_value(T, T, rng(13)), DIRT)),
        "mud": opaque(shaded(dirt_value(T, T, rng(14)), MUD)),
        "cobble": cobble(),
        "paving_stone": paving(),
        "castle_stone": ashlar(CASTLE, 23),
        "trim_stone": opaque(shaded(0.66 + 0.2 * (fbm(T, T, 18, rng(25), 3) - 0.5), CASTLE)),
        "rubble_stone": rubble(),
        "plaster": plaster(PLASTER, 34),
        "plaster_warm": plaster(ramp("8f7466", "a98b74", "c0a383", "d3b993", "e2cba4", "edd9b6", "f4e5c8", "faf0dc"), 35),
        "timber": timber(),
        "planks": boards(WOOD, 27),
        "crate_wood": boards(WOOD, 37, 8),
        "roof_red": roof(ROOF_RED, 38),
        "roof_blue": roof(ROOF_BLUE, 39),
        "roof_green": roof(ROOF_GREEN, 40),
        "cliff_rock": cliff(),
        "boulder_rock": boulder(),
        "bark": bark(),
        "water": water(),
        "straw": thatch(),
        "iron": solid(IRON, 51),
        "steel": solid(IRON[3:], 52, 0.6),
        "brass": solid(BRASS, 53, 0.6),
        "linen": solid(CREAM, 54, 0.75),
        "blanket_red": solid(RED, 55, 0.5),
        "canvas_red": canvas(RED, 57),
        "canvas_blue": canvas(BLUE, 58),
        "blanket_blue": solid(BLUE, 56, 0.5),
        "dark": solid(ramp("17131f", "1e1926", "26202e"), 57),
        "soil": opaque(shaded(0.34 + 0.7 * (fbm(T, T, 6, rng(58), 2) - 0.5) + 0.16 * np.sin(np.arange(T) / 16 * 2 * math.pi)[:, None], MUD)),
        "produce_gold": solid(LEAF_GOLD, 59, 0.62, 0.3),
        "produce_red": solid(RED, 71, 0.6, 0.3),
        "door": door(),
        "window": window(False),
        "window_glow": window(True),
        "shutter": shutter(),
        "crate": crate_side(),
        "barrel": barrel_side(),
        "sign_inn": sign("inn"),
        "sign_smith": sign("smith"),
        "sign_potion": sign("potion"),
        "rug": rug(102, 154),
        "door_mat": rug(32, 58, TIMBER, 72),
        "painting": painting(),
        "banner_blue_cut": banner(BLUE),
        "banner_red_cut": banner(RED),
        "awning_red_cut": awning(RED),
        "awning_blue_cut": awning(BLUE),
        "bottles_cut": bottles(),
        "books_cut": books(),
        "fire_cut": fire(),
        "glow_lamp": solid(ramp("f2b45e", "fbd587", "ffecb4", "fff8dc"), 74, 0.7, 0.5),
        "glow_coal": solid(ramp("7a2c26", "b8432f", "ee7a3c", "fdc060"), 75, 0.5, 1.2),
        "glow_orb": solid(ramp("5c79c4", "86a9e6", "bcd8f8", "eef8ff"), 76, 0.7, 0.5),
        "waterfall_cut": waterfall(),
        "waterfall_sheet": waterfall_sheet(),
        "ivy_cut": ivy(),
        "pine_cut": pine_card(),
        "pine": leaf_mass(PINE, 43),
        "fringe_cut": fringe(),
        "sway_grass_tall": grass_tall(),
        "sway_grass_short": grass_short(),
        "sway_flowers": flower_cards(),
        "sway_reeds": reeds(),
    }
    for i, (name, colors) in enumerate((("green", LEAF), ("olive", LEAF_OLIVE), ("gold", LEAF_GOLD), ("rose", LEAF_ROSE))):
        out[f"leaf_{name}"] = leaf_mass(colors, 80 + i)
        out[f"leaf_{name}_cut"] = leaf_cards(colors, 90 + i)
    return out


def paint_all(folder) -> dict[str, np.ndarray]:
    pictures = catalogue()
    for name, picture in pictures.items():
        write_png(folder / f"{name}.png", picture)
    write_png(folder.parents[1] / "assets" / "textures" / "water_ripples.png", ripples())
    return pictures


def contact_sheet(pictures, path, width=1500, zoom=2):
    """Every texture side by side, to look at."""
    x = y = row = 0
    spots = []
    for name, p in pictures.items():
        h, w = p.shape[:2]
        if (x + w) * zoom > width:
            x, y, row = 0, y + row + 6, 0
        spots.append((x, y, p))
        x, row = x + w + 6, max(row, h)
    sheet = np.full((y + row, width // zoom, 4), (70, 70, 84, 255), np.uint8)
    for x, y, p in spots:
        h, w = p.shape[:2]
        on = p[..., 3] > 0
        sheet[y:y + h, x:x + w][on] = p[on]
    write_png(path, np.repeat(np.repeat(sheet, zoom, 0), zoom, 1))


if __name__ == "__main__":
    import sys
    import time
    from pathlib import Path

    start = time.time()
    root = Path(__file__).resolve().parents[2]
    pictures = paint_all(root / "art" / "textures")
    size = sum(f.stat().st_size for f in (root / "art" / "textures").glob("*.png"))
    print(f"painted {len(pictures)} textures, {size // 1024} KiB, {time.time() - start:.1f} s")
    if "--sheet" in sys.argv:
        contact_sheet(pictures, Path(sys.argv[sys.argv.index("--sheet") + 1]))
