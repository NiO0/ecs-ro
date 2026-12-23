"""The building kit: trees, rocks, houses, walls and furniture, all from the shared textures.

Characters are about 3.3 units tall, so a door is 4 units, a storey about 4.5 and a tree 7 to 9.
Each function adds one thing to a `shapes.Mesh`, standing on y = 0 around the origin and facing
south (towards the camera); the levels decide where it goes and what it blocks.
"""

from __future__ import annotations

import math

import numpy as np

import shapes
from shapes import Mesh, norm, spin

# ---------------------------------------------------------------- trees and rocks


def crown(m: Mesh, kind, blobs, center, cards=1.0, low=0.34):
    """A leafy crown: solid lumps of leaves with sprays of leaf cards standing out all round."""
    c = np.asarray(center, float)
    ys = [b[1] - b[3] for b in blobs] + [b[1] + b[3] for b in blobs]
    y0, y1 = min(ys), max(ys)

    def lit(p):
        t = (np.asarray(p)[..., 1] - y0) / (y1 - y0)
        return low + (1.02 - low) * np.clip(t, 0, 1) ** 0.8

    for bx, by, bz, br in blobs:
        def lump(v, seed=m.r.integers(1 << 30)):
            k = np.random.default_rng(seed).normal(size=(4, 3))
            return v * (1 + 0.07 * np.sin(v @ k.T * 1.7).sum(1, keepdims=True) / 2) * [1, 0.9, 1]

        m.ball(f"leaf_{kind}", (bx, by, bz), br * 0.9, lambda p: lit(p) * 0.82, 1, lump, normal_from=c - [0, br * 0.4, 0])
        n = max(6, int(cards * 13 * br * br / 1.6))
        for i in range(n):
            t = (i + 0.5) / n
            phi = i * 2.399963 + m.r.uniform(-0.3, 0.3)
            y = 1 - 1.75 * t
            ring = math.sqrt(max(0.0, 1 - y * y))
            d = np.array([ring * math.cos(phi), y, ring * math.sin(phi)])
            p = np.array([bx, by, bz]) + d * br * 0.93
            if any(np.linalg.norm(p - np.array(o[:3])) < o[3] * 0.80 for o in blobs if o[:3] != (bx, by, bz)):
                continue
            face = norm(d + m.r.uniform(-0.45, 0.45, 3))
            up = norm(np.array([0, 1.0, 0]) - face[1] * face + m.r.uniform(-0.35, 0.35, 3))
            up = norm(up - np.dot(up, face) * face)
            side = np.cross(up, face)
            s = 1.0  # the card is 2 units across
            q = [p - side * s - up * s, p + side * s - up * s, p + side * s + up * s, p - side * s + up * s]
            u = 2.0 * int(m.r.integers(0, 2))
            ns = [norm(k - c) + [0, 0.3, 0] for k in q]
            m.face(f"leaf_{kind}_cut", q, uv=[(u, 0), (u + 2, 0), (u + 2, 2), (u, 2)], normals=ns,
                   shade=np.clip([lit(k) + 0.03 for k in q], 0, 1))


def trunk(m: Mesh, height, radius, lean=(0.0, 0.0), material="bark"):
    """A tapering trunk with a flared foot, bent a little."""
    rows = [(0.0, 1.75), (0.07, 1.25), (0.22, 1.0), (0.6, 0.82), (1.0, 0.66)]
    sides = 8
    rings = []
    for t, k in rows:
        bend = t * t
        rings.append([(lean[0] * bend + radius * k * (1.12 if (i % 3 == 0 and t < 0.1) else 1) * math.sin(2 * math.pi * i / sides),
                       t * height,
                       lean[1] * bend + radius * k * (1.12 if (i % 3 == 0 and t < 0.1) else 1) * math.cos(2 * math.pi * i / sides))
                      for i in range(sides + 1)])
    for (t0, _), (t1, _), r0, r1 in zip(rows, rows[1:], rings, rings[1:]):
        for i in range(sides):
            def n(k):
                a = 2 * math.pi * k / sides
                return (math.sin(a), 0.1, math.cos(a))

            w = 2 * math.pi * radius / sides
            m.face(material, [r0[i], r0[i + 1], r1[i + 1], r1[i]], normals=[n(i), n(i + 1), n(i + 1), n(i)],
                   uv=[(i * w, t0 * height), ((i + 1) * w, t0 * height), ((i + 1) * w, t1 * height), (i * w, t1 * height)],
                   shade=[0.55 + 0.4 * min(1, t0 * 3) - 0.35 * max(0, t0 - 0.7)] * 2 + [0.55 + 0.4 * min(1, t1 * 3) - 0.35 * max(0, t1 - 0.7)] * 2)


def branch(m: Mesh, a, b, r0, material="bark"):
    m.beam(material, a, b, r0, r0, bevel=r0 * 0.3, foot=0.7, head=0.7)


def tree(m: Mesh, kind="green", size=1.0, wide=1.0):
    """A broad, round-headed tree, about 7.5 units tall."""
    r = m.r
    h = 3.1 * size
    lean = r.uniform(-0.35, 0.35, 2)
    trunk(m, h + 0.5, 0.42 * size, lean)
    top = np.array([lean[0], h, lean[1]])
    k = size * wide
    blobs = [(top[0], h + 1.75 * size, top[2], 1.95 * k)]
    turn = r.uniform(0, 6.28)
    for i in range(5):
        a = turn + i * 2 * math.pi / 5 + r.uniform(-0.25, 0.25)
        d, rad = r.uniform(1.25, 1.6) * k, r.uniform(1.15, 1.45) * k
        blobs.append((top[0] + d * math.cos(a), h + r.uniform(0.7, 1.35) * size, top[2] + d * math.sin(a), rad))
    blobs.append((top[0] + r.uniform(-0.5, 0.5), h + 3.0 * size, top[2] + r.uniform(-0.4, 0.4), 1.25 * k))
    for b in blobs[1:4]:
        branch(m, top * [1, 0.8, 1], (np.array(b[:3]) + top) / 2 + [0, 0.1, 0], 0.22 * size)
    crown(m, kind, blobs, (top[0], h + 1.0 * size, top[2]))


def pine(m: Mesh, size=1.0):
    """A tall fir in drooping tiers, about 9 units."""
    trunk(m, 7.0 * size, 0.36 * size)
    tiers = [(2.0, 2.7), (3.5, 2.25), (4.9, 1.8), (6.2, 1.3), (7.3, 0.8)]
    for i, (y, reach) in enumerate(tiers):
        y, reach = y * size, reach * size
        rise = 2.0 * size
        t = i / (len(tiers) - 1)
        m.lathe("pine", [(reach * 0.72, -0.1), (reach * 0.40, rise * 0.55), (0.0, rise * 1.1)], 9, (0, y, 0),
                shade=lambda _, s, t=t: 0.30 + 0.30 * t + 0.22 * s, turn_by=m.r.uniform(0, 40))
        n = 9 - i
        for k in range(n):
            a = 2 * math.pi * (k + m.r.uniform(-0.15, 0.15)) / n + i
            out = np.array([math.sin(a), 0, math.cos(a)])
            side = np.array([math.cos(a), 0, -math.sin(a)])
            wide, drop = 1.5 * min(1.0, 0.55 + reach / 3.4), 1.5
            up_p = out * reach * 0.42 + [0, y + 1.05 * size, 0]
            low_p = out * (reach + 0.12) + [0, y + 1.05 * size - math.sqrt(max(0.1, drop ** 2 - (reach * 0.58) ** 2)), 0]
            q = [low_p - side * wide, low_p + side * wide, up_p + side * wide, up_p - side * wide]
            lit = 0.55 + 0.36 * t
            u0 = (3.0 - 2 * wide) / 2
            m.face("pine_cut", q, uv=[(u0, 0), (3 - u0, 0), (3 - u0, 1.5), (u0, 1.5)],
                   normals=[out + [0, 0.55, 0]] * 4, shade=[lit + 0.08, lit + 0.08, lit - 0.16, lit - 0.16])


def dead_tree(m: Mesh, size=1.0):
    r = m.r
    lean = r.uniform(-0.6, 0.6, 2)
    h = 4.6 * size
    trunk(m, h, 0.44 * size, lean)
    for i in range(6):
        t = r.uniform(0.45, 0.98)
        a = i * 2.4 + r.uniform(-0.3, 0.3)
        base = np.array([lean[0] * t * t, h * t, lean[1] * t * t])
        out = np.array([math.cos(a), r.uniform(0.5, 1.0), math.sin(a)])
        mid = base + out * r.uniform(0.8, 1.3) * size
        branch(m, base, mid, 0.2 * size)
        for _ in range(2):
            tip = mid + norm(out + r.uniform(-0.7, 0.7, 3)) * r.uniform(0.6, 1.1) * size
            branch(m, mid, tip, 0.11 * size)


def bush(m: Mesh, kind="green", size=1.0):
    r = m.r
    blobs = [(0.0, 0.55 * size, 0.0, 0.95 * size)]
    for i in range(3):
        a = i * 2.1 + r.uniform(-0.3, 0.3)
        blobs.append((0.75 * size * math.cos(a), 0.4 * size, 0.6 * size * math.sin(a), 0.7 * size))
    crown(m, kind, blobs, (0, 0.1, 0), cards=0.9, low=0.42)


def hedge(m: Mesh, length, kind="green", height=1.3, deep=1.0, blossoms=None):
    """A clipped hedge along X."""
    n = max(2, round(length / 0.95))
    blobs = [((i + 0.5) / n * length - length / 2, height * 0.5, m.r.uniform(-0.06, 0.06), 0.74 * max(deep, height) / 1.3 * 1.0) for i in range(n)]
    m.box(f"leaf_{kind}", (0, 0, 0), (length - 0.2, height * 0.92, deep * 0.9), 0.12, foot=0.35, head=0.75, edge=0.9)
    crown(m, kind, blobs, (0, -1.0, 0), cards=0.55, low=0.42)
    if blossoms:
        for i in range(int(length * 2.2)):
            x, z = m.r.uniform(-length / 2, length / 2), deep * m.r.uniform(0.35, 0.62)
            y = m.r.uniform(0.35, 1.0) * height
            m.picture("sway_flowers", (x, y - 0.55, z), 0.5, 0.62, part=(blossoms * 32 + 6, 2, 16, 20), shade=1.0, normals=[(0, 1, 0.6)] * 4)


def rock(m: Mesh, size=1.0, flat=0.7, detail=2):
    """A boulder: a ball cut by a few planes into broad worn faces."""
    r = m.r
    planes = [(norm(r.normal(size=3)), r.uniform(0.66, 0.88)) for _ in range(11)]

    def carve(v):
        p = v.copy()
        for n, d in planes:
            over = np.maximum(0, p @ n - d)
            p = p - over[:, None] * n
        return p * [1.15, flat, 1.0]

    m.ball("boulder_rock", (0, 0.32 * size * flat, 0), size,
           lambda p: np.clip(0.48 + 0.5 * (p[:, 1] / (size * flat)), 0.4, 1.0), detail, carve)


def rocks(m: Mesh, size=1.0):
    rock(m, size)
    for _ in range(2):
        a = m.r.uniform(0, 6.28)
        with m.at(1.25 * size * math.cos(a), 0, 1.05 * size * math.sin(a)):
            rock(m, size * m.r.uniform(0.3, 0.5), detail=1)


def flower_patch(m: Mesh, count=6, reach=0.8, colors=(0, 1, 2, 3)):
    for _ in range(count):
        x, z = m.r.uniform(-reach, reach, 2)
        flower(m, x, z, int(m.r.choice(colors)))


def flower(m: Mesh, x, z, color, y=0.0, size=1.0):
    for a in (m.r.uniform(-25, 25), 90 + m.r.uniform(-25, 25)):
        with m.at(x, y, z, a):
            m.picture("sway_flowers", (0, 0, 0), size, size, part=(color * 32, 0, 32, 32), sway=True,
                      normals=[(0, 1, 0.25)] * 4, shade=[0.75, 0.75, 1, 1])


# ---------------------------------------------------------------- walls, towers and stonework


def castle_wall(m: Mesh, length, height=4.0, deep=1.6, merlons=True, plinth=True):
    """A stretch of castle wall along X, with a plinth, a string course and battlements."""
    m.box("castle_stone", (0, 0, 0), (length, height, deep), 0.05, top="trim_stone", foot=0.55, head=0.95)
    if plinth:
        m.box("castle_stone", (0, 0, 0), (length + 0.02, 0.8, deep + 0.4), 0.12, top="trim_stone", foot=0.55, head=0.85)
    m.box("trim_stone", (0, height - 0.12, 0), (length + 0.02, 0.3, deep + 0.3), 0.07, foot=0.7, bottom=True)
    if merlons:
        n = max(1, round(length / 2.0))
        for i in range(n):
            x = (i + 0.5) / n * length - length / 2
            for z in (-deep / 2 + 0.1, deep / 2 - 0.1):
                m.box("castle_stone", (x, height + 0.15, z), (1.05, 0.95, 0.5), 0.05, foot=0.75, head=0.95)
                m.box("trim_stone", (x, height + 1.05, z), (1.17, 0.16, 0.62), 0.05, foot=0.85)


def tower(m: Mesh, radius, height, roof=None, windows=True, sides=14):
    """A round tower with a corbelled head, battlements, and a cone roof if `roof` names one."""
    m.lathe("castle_stone", [(radius + 0.3, 0), (radius + 0.3, 0.7), (radius, 1.0), (radius, height - 1.2)], sides,
            shade=lambda y, t: 0.55 + 0.38 * min(1, y / 3))
    m.lathe("trim_stone", [(radius, height - 1.2), (radius + 0.45, height - 0.75), (radius + 0.45, height - 0.45)], sides,
            shade=lambda y, t: 0.62 + 0.36 * t)
    m.lathe("castle_stone", [(radius + 0.4, height - 0.45), (radius + 0.4, height)], sides, cap="trim_stone", shade=lambda y, t: 0.85 + 0.1 * t)
    n = max(6, round(radius * 3.4))
    if roof:
        rise = radius * 1.9
        m.lathe(roof, [(radius + 0.95, height - 0.15), (radius * 0.62, height + rise * 0.42), (0.0, height + rise)], sides,
                shade=lambda y, t: 0.72 + 0.28 * t)
        m.lathe("timber", [(radius + 0.4, height - 0.25), (radius + 0.95, height - 0.15)], sides, shade=lambda y, t: 0.35)
        m.lathe("brass", [(0.10, 0), (0.05, 0.6), (0.18, 0.75), (0.0, 1.1)], 8, (0, height + rise - 0.12, 0))
    else:
        for i in range(n):
            with m.at(yaw=360 * i / n):
                m.box("castle_stone", (0, height, radius + 0.12), (0.95, 0.95, 0.5), 0.05, foot=0.75, head=0.95)
                m.box("trim_stone", (0, height + 0.92, radius + 0.12), (1.07, 0.16, 0.62), 0.05, foot=0.85)
    if windows:
        for a in (0, 120, 240):
            with m.at(yaw=a):
                slit(m, 0, height * 0.52, radius + 0.02)


def slit(m: Mesh, x, y, z, w=0.45, h=1.5):
    """A narrow castle window with stone surrounds."""
    m.box("dark", (x, y, z), (w, h, 0.12), 0.0, foot=1, head=1)
    m.box("trim_stone", (x, y - 0.22, z), (w + 0.5, 0.22, 0.4), 0.05)
    m.box("trim_stone", (x, y + h, z), (w + 0.5, 0.25, 0.4), 0.05, bottom=True)
    for s in (-1, 1):
        m.box("trim_stone", (x + s * (w / 2 + 0.11), y, z), (0.22, h, 0.3), 0.04)


def arch(m: Mesh, x, z, width, height, deep=0.7, reveal="dark", stones=9):
    """A round-headed gateway on a wall's south face: voussoirs, jambs and a dark opening."""
    rad = width / 2
    spring = height - rad
    pts = [(x - rad, 0, z + 0.03), (x + rad, 0, z + 0.03)]
    pts += [(x + rad * math.cos(a), spring + rad * math.sin(a), z + 0.03) for a in np.linspace(0, math.pi, 13)]
    m.face(reveal, pts, shade=1.0)
    for i in range(stones):
        a = math.pi * (i + 0.5) / stones
        c = np.array([x + (rad + 0.30) * math.cos(a), spring + (rad + 0.30) * math.sin(a), z])
        rot = spin((0, 0, 1), math.degrees(a) - 90)
        wide = math.pi * (rad + 0.62) / stones - 0.03
        tall = 0.85 if i == stones // 2 else 0.68
        m.box("trim_stone", c - [0, tall / 2, 0], (wide, tall, deep * (1.25 if i == stones // 2 else 1)), 0.06, rot=rot,
              foot=0.84, head=0.95, bottom=True)
    n = max(2, round(spring / 0.75))
    for i in range(n):
        for s in (-1, 1):
            w = 0.72 if i % 2 else 0.56
            m.box("trim_stone", (x + s * (rad + w / 2 - 0.02), spring * i / n, z), (w, spring / n - 0.02, deep), 0.06, foot=0.8)


def portcullis(m: Mesh, x, z, width, height, bottom=2.2):
    for i in range(int(width / 0.55)):
        px = x - width / 2 + 0.3 + i * 0.55
        m.box("iron", (px, bottom, z), (0.12, height - bottom, 0.12), 0.02, bottom=True)
    for y in np.arange(bottom + 0.4, height, 0.6):
        m.box("iron", (x, y, z), (width, 0.12, 0.1), 0.02, bottom=True)


def gatehouse(m: Mesh, width=10.0, height=8.4, deep=5.0):
    """The castle's gate: a tall block with a deep arch and a raised portcullis, facing south."""
    f = deep / 2
    m.box("castle_stone", (0, 0, 0), (width, height, deep), 0.05, top="trim_stone", foot=0.5, head=0.95)
    m.box("trim_stone", (0, height - 1.0, 0), (width + 0.1, 0.35, deep + 0.5), 0.08, foot=0.7, bottom=True)
    m.box("castle_stone", (0, height - 0.65, 0), (width + 0.06, 0.7, deep + 0.4), 0.05, top="trim_stone", foot=0.8, bottom=True)
    arch(m, 0, f, 5.0, 6.0, 1.0, stones=11)
    portcullis(m, 0, f + 0.12, 4.9, 5.6, 3.9)
    n = round(width / 1.9)
    for i in range(n):
        x = (i + 0.5) / n * width - width / 2
        for z in (-f, f):
            m.box("castle_stone", (x, height + 0.05, z), (1.1, 1.05, 0.55), 0.05, foot=0.75, head=0.95)
            m.box("trim_stone", (x, height + 1.05, z), (1.24, 0.18, 0.7), 0.05, foot=0.85)


def castle_hall(m: Mesh, w=24.0, d=8.0, height=11.0, roof="roof_blue"):
    """The great hall behind the walls: stone, tall windows, a steep tiled roof."""
    m.box("castle_stone", (0, 0, 0), (w, height, d), 0.05, foot=0.7)
    m.box("trim_stone", (0, height - 0.35, 0), (w + 0.4, 0.4, d + 0.4), 0.08, foot=0.75, bottom=True)
    for x in np.arange(-w / 2 + 2.4, w / 2 - 1, 3.2):
        slit(m, x, height - 4.4, d / 2, 0.9, 2.6)
    gable_roof(m, roof, w, d / 2, d * 0.62, height)
    for s in (-1, 1):
        gable_wall(m, "castle_stone", s * (w / 2 - 0.02), d / 2, d * 0.62, height, s)


def statue(m: Mesh):
    """A knight at arms on a plinth, worn by the weather (about 5 units tall)."""
    m.box("castle_stone", (0, 0, 0), (2.0, 0.5, 2.0), 0.08, top="trim_stone", foot=0.55)
    m.box("trim_stone", (0, 0.5, 0), (1.5, 1.2, 1.5), 0.08, foot=0.75)
    m.box("trim_stone", (0, 1.7, 0), (1.75, 0.22, 1.75), 0.06, foot=0.8, bottom=True)
    top = 1.92
    grey = "castle_stone"
    for s in (-1, 1):
        m.lathe(grey, [(0.2, top), (0.17, top + 0.55), (0.23, top + 1.1)], 8, (s * 0.23, 0, 0), shade=lambda y, t: 0.7 + 0.2 * t)
        m.lathe(grey, [(0.15, top + 1.05), (0.17, top + 1.9)], 7, (s * 0.52, 0, 0.12), shade=lambda y, t: 0.75 + 0.2 * t)
        m.ball(grey, (s * 0.5, top + 1.98, 0), 0.27, lambda p: np.full(len(p), 0.95), 1)
    m.lathe(grey, [(0.34, top + 1.0), (0.32, top + 1.35), (0.46, top + 1.85), (0.2, top + 2.12)], 9, shade=lambda y, t: 0.8 + 0.2 * t, cap=grey)
    m.ball(grey, (0, top + 2.42, 0.02), (0.27, 0.32, 0.29), lambda p: np.full(len(p), 1.0), 1)
    m.beam(grey, (0, top + 2.6, -0.05), (0, top + 2.95, -0.2), 0.12)
    m.box("trim_stone", (0, top + 0.02, 0.5), (0.2, 1.45, 0.1), 0.02, foot=0.8)
    m.box("trim_stone", (0, top + 1.3, 0.5), (0.62, 0.12, 0.16), 0.03, bottom=True)


def banner(m: Mesh, x, y, z, color="blue"):
    """A banner hung from a pole on a south face; y is its top."""
    m.picture(f"banner_{color}_cut", (x, y - 4.0, z + 0.12), 1.5, 4.0, shade=[0.9, 0.9, 1, 1])
    m.beam("timber", (x - 0.95, y + 0.02, z + 0.12), (x + 0.95, y + 0.02, z + 0.12), 0.14)
    for s in (-1, 1):
        m.box("brass", (x + s * 1.0, y - 0.09, z + 0.12), (0.2, 0.22, 0.22), 0.06, bottom=True)


def column(m: Mesh, height=5.0, broken=False, radius=0.55):
    """An old column on a square base; broken ones end in a jagged stump."""
    m.box("trim_stone", (0, 0, 0), (radius * 3.0, 0.42, radius * 3.0), 0.08, foot=0.6)
    m.box("trim_stone", (0, 0.42, 0), (radius * 2.5, 0.26, radius * 2.5), 0.08, foot=0.75)
    if broken:
        n = 10
        tops = height + m.r.uniform(-0.45, 0.45, n)
        for i in range(n):
            a0, a1 = 2 * math.pi * i / n, 2 * math.pi * (i + 1) / n
            t0, t1 = tops[i], tops[(i + 1) % n]
            p = [(radius * math.sin(a0), 0.68, radius * math.cos(a0)), (radius * math.sin(a1), 0.68, radius * math.cos(a1)),
                 (radius * math.sin(a1), t1, radius * math.cos(a1)), (radius * math.sin(a0), t0, radius * math.cos(a0))]
            m.face("castle_stone", p, normals=[(math.sin(a), 0, math.cos(a)) for a in (a0, a1, a1, a0)], shade=[0.6, 0.6, 0.95, 0.95],
                   uv=[(a0 * radius, 0), (a1 * radius, 0), (a1 * radius, t1), (a0 * radius, t0)])
            m.face("trim_stone", [p[3], p[2], (0, float(tops.mean()) - 0.12, 0)], shade=[1, 1, 0.8])
        return
    m.lathe("castle_stone", [(radius, 0.68), (radius * 0.9, height - 0.8)], 12, shade=lambda y, t: 0.6 + 0.35 * t)
    m.box("trim_stone", (0, height - 0.8, 0), (radius * 2.4, 0.3, radius * 2.4), 0.1, bottom=True, foot=0.75)
    m.box("trim_stone", (0, height - 0.5, 0), (radius * 3.0, 0.4, radius * 3.0), 0.08, bottom=True, foot=0.8)


def ruin_wall(m: Mesh, length, height=3.0, deep=1.0, jag=0.35):
    """An old wall along X, crumbled into steps along its top, with ivy and fallen blocks."""
    n = max(1, round(length / 1.0))
    w = length / n
    tall = height * (1 - jag * m.r.random(n))
    for i in range(n):
        x = -length / 2 + (i + 0.5) * w
        h = max(0.6, round(tall[i] * 2) / 2)
        m.box("castle_stone", (x, 0, 0), (w + 0.01, h, deep), 0.05, top="trim_stone", foot=0.52, head=0.92)
        if m.r.random() < 0.45:
            m.box("castle_stone", (x + m.r.uniform(-0.2, 0.2), h, m.r.uniform(-0.1, 0.1)), (w * 0.55, 0.45, deep * 0.6), 0.07, foot=0.85)
    m.box("castle_stone", (0, 0, 0), (length + 0.1, 0.45, deep + 0.3), 0.12, foot=0.5, head=0.8)


def fallen_block(m: Mesh, size=1.0):
    """A squared block fallen from a ruin."""
    m.box("castle_stone", (0, -0.12, 0), (1.5 * size, 0.95 * size, 0.95 * size), 0.09, top="trim_stone", foot=0.5, head=0.9)


def ivy(m: Mesh, x, top, z, part=1.0):
    """Ivy down a south face from height `top`."""
    h = 3.0 * part
    m.picture("ivy_cut", (x, top - h, z + 0.06), 2.0, h, part=(0, 0, 64, round(96 * part)), shade=[0.8, 0.8, 1, 1])


def low_wall(m: Mesh, length, height=1.1, deep=0.8):
    """A garden wall of field stones with flat caps, along X."""
    m.box("rubble_stone", (0, 0, 0), (length, height, deep), 0.06, foot=0.55, head=0.92)
    n = max(1, round(length / 1.3))
    for i in range(n):
        x = -length / 2 + (i + 0.5) * length / n
        m.box("trim_stone", (x, height - 0.02, m.r.uniform(-0.03, 0.03)), (length / n - 0.03, 0.22, deep + 0.22), 0.07, foot=0.8)


def pier(m: Mesh, height=1.9, size=1.1):
    """A square gatepost with a ball on top."""
    m.box("castle_stone", (0, 0, 0), (size, height, size), 0.06, foot=0.55)
    m.box("trim_stone", (0, height, 0), (size + 0.3, 0.26, size + 0.3), 0.08, foot=0.8, bottom=True)
    m.ball("trim_stone", (0, height + 0.6, 0), 0.38, lambda p: np.clip(0.75 + 0.4 * (p[:, 1] - height - 0.5), 0.6, 1), 1,
           normal_from=(0, height + 0.6, 0), lift=0)


def steps(m: Mesh, width, count=2, rise=0.22, run=0.5):
    """Low steps coming out south from z = 0."""
    for i in range(count):
        d = run * (count - i)
        m.box("trim_stone", (0, i * rise, d / 2), (width - 0.3 * i, rise, d), 0.05, foot=0.75)


def fountain(m: Mesh):
    """The square's fountain: an eight-sided basin, two bowls and falling water (5.6 across)."""
    m.lathe("trim_stone", [(3.15, 0), (3.15, 0.22), (2.9, 0.24)], 8, smooth=False, turn_by=22.5, shade=lambda y, t: 0.62 + 0.35 * t)
    m.lathe("castle_stone", [(2.75, 0.2), (2.75, 0.95)], 8, smooth=False, turn_by=22.5, shade=lambda y, t: 0.62 + 0.3 * t)
    m.lathe("trim_stone", [(2.95, 0.9), (2.95, 1.16), (2.35, 1.16), (2.35, 0.5)], 8, smooth=False, turn_by=22.5,
            shade=lambda y, t: 0.8 + 0.2 * t)
    m.lathe("water", [(2.4, 0.86), (0.0, 0.861)], 8, smooth=False, turn_by=22.5, shade=lambda y, t: 1.0)
    m.lathe("trim_stone", [(0.72, 0.5), (0.62, 1.1), (0.42, 1.3), (0.38, 2.0), (0.62, 2.3), (1.45, 2.62), (1.5, 2.86), (1.32, 2.86), (1.25, 2.7)], 14,
            shade=lambda y, t: 0.6 + 0.4 * t)
    m.lathe("water", [(1.36, 2.74), (0.0, 2.741)], 14, shade=lambda y, t: 1.0)
    m.lathe("trim_stone", [(0.34, 2.7), (0.24, 3.3), (0.4, 3.5), (0.82, 3.72), (0.86, 3.9), (0.72, 3.9), (0.68, 3.8)], 12, shade=lambda y, t: 0.7 + 0.3 * t)
    m.lathe("water", [(0.75, 3.82), (0.0, 3.821)], 12, shade=lambda y, t: 1.0)
    m.lathe("brass", [(0.2, 3.7), (0.12, 4.1), (0.3, 4.4), (0.34, 4.62), (0.2, 4.9), (0.0, 5.05)], 10)
    for i in range(8):
        with m.at(yaw=45 * i + 22.5):
            m.picture("waterfall_cut", (0, 0.86, 1.66), 0.75, 1.95, part=(0, 0, 24, 62), tilt=5, shade=1.0)
    for i in range(6):
        with m.at(yaw=60 * i):
            m.picture("waterfall_cut", (0, 2.72, 0.95), 0.5, 1.12, part=(4, 0, 16, 36), tilt=4, shade=1.0)


# ---------------------------------------------------------------- houses


def gable_roof(m: Mesh, material, length, half, rise, y, over=0.8, ends=0.7, thick=0.34, kick=0.30):
    """A gable roof with its ridge along X, `length` long over walls `half` from the ridge line:
    steep above, flaring out over the eaves, with timber edges and a ridge of cap tiles."""
    lx = length / 2 + ends
    slope = rise / half
    knee = half * 0.60
    prof = [(0.0, y + rise), (knee, y + rise - knee * slope), (half + over, y - over * slope * (1 - kick) + kick * 0.35)]
    for s in (-1, 1):
        run = 0.0
        for (d0, y0), (d1, y1) in zip(prof, prof[1:]):
            long = math.hypot(d1 - d0, y1 - y0)
            a, b = (lx * s, y0, s * d0), (-lx * s, y0, s * d0)
            c, d = (-lx * s, y1, s * d1), (lx * s, y1, s * d1)
            top = [(p[0], p[1] + thick / 2, p[2]) for p in (c, d, a, b)]
            m.face(material, top, uv=[(0, -run - long), (2 * lx, -run - long), (2 * lx, -run), (0, -run)],
                   shade=[0.90, 0.90, 1.0, 1.0] if run == 0 else [0.96, 0.96, 0.92, 0.92])
            under = [(p[0], p[1] - thick / 2, p[2]) for p in (d, c, b, a)]
            m.face("timber", under, shade=0.32)
            for e in (-1, 1):  # barge boards along the gable ends
                p0, p1 = np.array([e * (lx + 0.02), y0, s * d0]), np.array([e * (lx + 0.02), y1, s * d1])
                m.beam("timber", p0, p1 + (p1 - p0) / long * 0.05, 0.2, thick + 0.2, foot=0.85, head=0.95)
            run += long
        d, ye = prof[-1]
        m.beam("timber", (-lx, ye - 0.02, s * d), (lx, ye - 0.02, s * d), thick + 0.10, 0.16, foot=0.85, head=0.85)
    n = round(2 * lx / 0.7)
    for i in range(n):
        x = -lx + (i + 0.5) * 2 * lx / n
        m.box(material, (x, y + rise + 0.02, 0), (2 * lx / n - 0.04, 0.36, 0.62), 0.13, foot=0.85, head=0.95)


def gable_wall(m: Mesh, material, x, half, rise, y, s):
    """The triangle of wall under a roof's end at x, facing s (1 east, -1 west)."""
    p = [(x, y, s * half), (x, y, -s * half), (x, y + rise, 0)]
    m.face(material, p, shade=[0.78, 0.78, 0.6])


def pane(m: Mesh, x, y, z, glow=False, shutters=True, box=True, w=1.5, h=2.0):
    """A window on a south wall: glass, sill, lintel, shutters and a box of flowers."""
    m.picture("window_glow" if glow else "window", (x, y, z + 0.05), w, h, shade=1.0)
    m.box("timber", (x, y + h - 0.02, z + 0.08), (w + 0.4, 0.24, 0.34), 0.05, grain=0, bottom=True)
    m.box("timber", (x, y - 0.2, z + 0.12), (w + 0.3, 0.2, 0.42), 0.05, grain=0, bottom=True)
    if shutters:
        for s in (-1, 1):
            with m.at(x + s * (w / 2 + 0.42), y, z + 0.09, -14 * s):
                m.picture("shutter", (0, 0, 0.05), 0.75, 2.0, shade=1.0)
                m.box("timber", (0, 0.02, -0.02), (0.72, 1.96, 0.1), 0.0)
    if box:
        m.box("planks", (x, y - 0.52, z + 0.42), (w + 0.1, 0.42, 0.5), 0.05, grain=0, bottom=True)
        for i in range(4):
            m.picture("sway_flowers", (x - w / 2 + 0.25 + i * (w - 0.4) / 3, y - 0.28, z + 0.5 + 0.04 * (i % 2)), 0.8, 0.8,
                      part=(int(m.r.choice([0, 0, 1, 3])) * 32 + 3, 0, 26, 26), normals=[(0, 1, 0.6)] * 4)


def doorway(m: Mesh, x, z, hood=None, y=0.0, sill=True):
    """A door on a south wall in a stone surround, with steps and maybe a little tiled hood."""
    w, h = 2.25, 4.0
    m.picture("door", (x, y, z + 0.05), w, h, shade=1.0)
    for s in (-1, 1):
        for i in range(5):
            wide = 0.5 if i % 2 else 0.38
            m.box("trim_stone", (x + s * (w / 2 + wide / 2 - 0.03), y + i * 0.78, z + 0.06), (wide, 0.77, 0.36), 0.05, foot=0.8)
    m.box("trim_stone", (x, y + 3.88, z + 0.08), (w + 0.95, 0.48, 0.44), 0.06, bottom=True)
    if sill:
        with m.at(x, 0, z + 0.05):
            steps(m, w + 1.1, 2 if y > 0.3 else 1, max(0.2, y / 2 if y > 0.3 else 0.2))
    if hood:
        with m.at(x, y + 4.75, z + 0.65):
            porch_hood(m, hood)


def porch_hood(m: Mesh, material):
    """A little gabled roof on brackets, for over a door."""
    for s in (-1, 1):
        m.face(material, [(s * 1.9, 0.0, 0.75), (s * 1.9, 0.0, -0.75), (0, 1.0, -0.75), (0, 1.0, 0.75)][::s],
               up=(-s, 0.55, 0), shade=[0.9, 0.9, 1, 1][::s])
        m.face("timber", [(s * 1.9, -0.12, 0.72), (s * 1.9, -0.12, -0.75), (0, 0.88, -0.75), (0, 0.88, 0.72)][::-s], shade=0.4)
        m.beam("timber", (s * 1.92, -0.06, 0.78), (0, 0.96, 0.78), 0.24, 0.14)
        m.beam("timber", (s * 1.45, -1.25, -0.6), (s * 1.45, -0.15, 0.55), 0.18)
    m.face("plaster", [(-1.7, -0.02, 0.70), (1.7, -0.02, 0.70), (0, 0.9, 0.70)], shade=0.85)


def framing(m: Mesh, x0, x1, y0, y1, z, posts, braces=True, mid=None):
    """Timbers on a south wall: plates, posts at the given x, a rail at `mid` and corner braces."""
    t = 0.32
    m.beam("timber", (x0, y0 + t / 2, z), (x1, y0 + t / 2, z), t, 0.24)
    m.beam("timber", (x0, y1 - t / 2, z), (x1, y1 - t / 2, z), t, 0.28)
    for x in [x0 + t / 2, *posts, x1 - t / 2]:
        m.beam("timber", (x, y0, z), (x, y1, z), t, 0.26)
    if mid:
        for a, b in zip([x0, *posts], [*posts, x1]):
            m.beam("timber", (a, mid, z), (b, mid, z), 0.24, 0.2)
    if braces:
        reach = min(1.5, (posts[0] if posts else x1) - x0 - 0.3)
        for x, s in ((x0 + t, 1), (x1 - t, -1)):
            m.beam("timber", (x, y1 - t - 1.5, z - 0.01), (x + s * reach, y1 - t, z - 0.01), 0.24, 0.2)


def house(m: Mesh, w=9.0, d=7.0, wall=4.9, upper=0.0, roof="roof_red", wall_mat="plaster", rise=None, door=0.0, windows=(), upper_windows=(),
          chimney=None, sign=None, hood=True, gable_front=None, glow=False, posts=None, awning=None, ivy_at=None):
    """A timber-framed house facing south: stone footing, plastered walls, tiled gable roof.

    `upper` > 0 adds a jettied upper storey that tall. `gable_front` = (x, width) adds a gabled
    bay over the front. The footprint is w x d around the origin; the front wall is at z = d/2."""
    foot = 0.95
    hw, hd = w / 2, d / 2
    m.box("rubble_stone", (0, 0, 0), (w + 0.3, foot, d + 0.3), 0.08, top="trim_stone", foot=0.5, head=0.85)
    m.box(wall_mat, (0, foot, 0), (w, wall - foot, d), 0.0, foot=0.74, head=0.92)
    default = [x for x in np.arange(-hw + 2.4, hw - 1.6, 2.4) if abs(x - door) > 1.7 and all(abs(x - q) > 1.1 for q in windows)]
    framing(m, -hw, hw, foot, wall, hd + 0.02, list(posts) if posts is not None else default)
    for s in (-1, 1):  # side walls
        with m.at(yaw=90 * s):
            framing(m, -hd, hd, foot, wall, hw + 0.02, [0.0], mid=foot + (wall - foot) * 0.52)
    top, deep, wide = wall, hd, hw
    if upper:
        jut = 0.42
        deep, wide = hd + jut, hw + jut
        for x in np.arange(-hw + 0.4, hw, 1.05):  # joist ends under the jetty
            m.box("timber", (x, wall - 0.02, hd + jut / 2), (0.26, 0.28, jut + 0.35), 0.05, grain=2, bottom=True)
        m.box(wall_mat, (0, wall + 0.24, 0), (2 * wide, upper - 0.24, 2 * deep), 0.0, foot=0.80, head=0.95, bottom=True)
        ups = [x for x in np.arange(-wide + 2.2, wide - 1.4, 2.2) if all(abs(x - q) > 1.1 for q in upper_windows)]
        framing(m, -wide, wide, wall + 0.24, wall + upper, deep + 0.02, ups)
        for s in (-1, 1):
            with m.at(yaw=90 * s):
                framing(m, -deep, deep, wall + 0.24, wall + upper, wide + 0.02, [0.0], mid=wall + upper * 0.55)
        top = wall + upper
        for x in upper_windows:
            pane(m, x, wall + 0.24 + (upper - 0.24 - 2.0) * 0.55, deep, glow)
    for x in windows:
        pane(m, x, foot + (wall - foot - 2.0) * 0.52, hd, glow)
    if door is not None:
        doorway(m, door, hd, hood=roof if hood and not upper else None)
    rise = rise or deep * 1.02
    gable_roof(m, roof, 2 * wide, deep, rise, top)
    for s in (-1, 1):
        gable_wall(m, wall_mat, s * (wide - 0.02), deep, rise, top, s)
        with m.at(yaw=90 * s):
            m.beam("timber", (0, top, wide), (0, top + rise * 0.9, wide), 0.3, 0.22)
            m.beam("timber", (-deep * 0.5, top + rise * 0.46, wide), (deep * 0.5, top + rise * 0.46, wide), 0.26, 0.2)
    if gable_front:
        gx, gw = gable_front
        gh = gw / 2 * 1.02
        with m.at(gx, top, deep):
            m.box(wall_mat, (0, -0.4, -1.2), (gw, 0.9, 2.9), 0.0, foot=0.85)
            m.face(wall_mat, [(-gw / 2, 0.5, 0.25), (gw / 2, 0.5, 0.25), (0, 0.5 + gh, 0.25)], shade=[0.9, 0.9, 0.75])
            pane(m, 0, 0.55, 0.25, glow, shutters=False, box=False, w=1.5, h=2.0)
            m.beam("timber", (-gw / 2, 0.45, 0.3), (gw / 2, 0.45, 0.3), 0.3, 0.24)
            with m.at(0, 0, -1.6, 90):
                gable_roof(m, roof, 3.4, gw / 2, gh, 0.5, over=0.55, ends=0.6, thick=0.28, kick=0.15)
    if chimney is not None:
        cx, cz = chimney
        base = top + rise * (1 - abs(cz) / deep) - 0.6
        m.box("castle_stone", (cx, base, cz), (1.35, 2.4, 1.2), 0.06, foot=0.7)
        m.box("trim_stone", (cx, base + 2.4, cz), (1.65, 0.28, 1.5), 0.07, foot=0.8, bottom=True)
        for s in (-0.3, 0.3):
            m.lathe("roof_red", [(0.2, 0), (0.16, 0.5)], 8, (cx + s, base + 2.66, cz), cap="dark")
    if sign:
        kind, sx = sign
        hang_sign(m, kind, sx, min(wall - 0.2, 4.6), hd)
    if awning:
        color, ax, aw = awning
        y = 3.9
        m.face(f"awning_{color}_cut", [(ax - aw / 2, y - 0.75, hd + 2.0), (ax + aw / 2, y - 0.75, hd + 2.0), (ax + aw / 2, y, hd + 0.05), (ax - aw / 2, y, hd + 0.05)],
               uv=[(0, 0), (aw, 0), (aw, 2), (0, 2)], shade=[0.95, 0.95, 1, 1])
        for s in (-1, 1):
            m.beam("timber", (ax + s * (aw / 2 - 0.15), 0, hd + 1.7), (ax + s * (aw / 2 - 0.15), y - 0.62, hd + 1.7), 0.18)
    if ivy_at is not None:
        ivy(m, ivy_at, wall - 0.3, hd + 0.12)


INN = dict(w=14.0, d=10.0, h=5.2, t=0.6)  # the inn's room: width, depth, wall height and thickness


def inn_floor(m: Mesh):
    w, d = INN["w"] / 2 + 0.3, INN["d"] / 2 + 0.6
    m.face("planks", [(-w, 0.05, d), (w, 0.05, d), (w, 0.05, -d), (-w, 0.05, -d)], shade=1.0)
    m.face("rug", [(-6.0, 0.07, 0.0), (-1.2, 0.07, 0.0), (-1.2, 0.07, -3.2), (-6.0, 0.07, -3.2)], uv=[(0, 0), (4.8, 0), (4.8, 3.2), (0, 3.2)], shade=1.0)


def inn_room(m: Mesh):
    """The inn without its roof and front: back and side walls, and everything in the room. It
    faces south; the floor is INN's w x d around the origin."""
    w, d, h, t = INN["w"] / 2, INN["d"] / 2, INN["h"], INN["t"]
    foot = 0.95
    m.box("plaster_warm", (0, 0, -d - t / 2), (2 * w + 2 * t, h, t), 0.0, top="timber", foot=0.62, head=0.95)
    m.box("rubble_stone", (0, 0, -d - t - 0.08), (2 * w + 2 * t + 0.3, foot, 0.2), 0.05, top="trim_stone", foot=0.5, head=0.85)
    for s in (-1, 1):
        m.box("plaster_warm", (s * (w + t / 2), 0, 0), (t, h, 2 * d + 0.02), 0.0, top="timber", foot=0.62, head=0.95)
        m.box("rubble_stone", (s * (w + t + 0.08), 0, 0), (0.2, foot, 2 * d + 2 * t + 0.3), 0.05, top="trim_stone", foot=0.5, head=0.85)
        with m.at(yaw=90 * s):  # the outside
            framing(m, -d - t, d + t, foot, h, w + t + 0.02, [-0.9, 0.9] if s < 0 else [-1.9, 1.9], mid=None)
            for x in (-3.1, 3.1) if s < 0 else (0.0,):
                pane(m, x, 2.2, w + t, glow=True)
        with m.at(s * w, 0, 0, yaw=-90 * s):  # the inside
            m.box("planks", (0, 0, 0.05), (2 * d, 1.35, 0.1), 0.0, top="timber", foot=0.6, head=0.9, grain=1)
            m.beam("timber", (-d, h - 0.16, 0.08), (d, h - 0.16, 0.08), 0.32, 0.2)
            m.beam("timber", (0, 0, 0.08), (0, h, 0.08), 0.3, 0.2)
            for x in (-3.1, 3.1) if s < 0 else ():
                m.picture("window", (x, 2.2, 0.06), 1.5, 2.0, shade=1.0)
                m.box("timber", (x, 4.18, 0.08), (1.9, 0.22, 0.22), 0.04, grain=0, bottom=True)
                m.box("timber", (x, 2.0, 0.12), (1.8, 0.2, 0.3), 0.04, grain=0, bottom=True)
    with m.at(0, 0, -d):  # the back wall, inside
        m.box("planks", (0, 0, 0.05), (2 * w, 1.35, 0.1), 0.0, top="timber", foot=0.6, head=0.9, grain=1)
        m.beam("timber", (-w, h - 0.16, 0.08), (w, h - 0.16, 0.08), 0.32, 0.2)
        for x in (-w + 0.15, -1.4, 1.55, w - 0.15):
            m.beam("timber", (x, 0, 0.09), (x, h, 0.09), 0.32, 0.22)
        # The hearth.
        with m.at(-4, 0, 0):
            for s in (-1, 1):
                m.box("castle_stone", (s * 1.35, 0, 0.6), (0.9, 2.5, 1.2), 0.06, foot=0.6)
            m.box("castle_stone", (0, 2.1, 0.6), (3.6, 0.9, 1.24), 0.06, bottom=True, foot=0.75)
            m.face("dark", [(-0.95, 0, 0.12), (0.95, 0, 0.12), (0.95, 2.15, 0.12), (-0.95, 2.15, 0.12)], shade=1.0)
            m.box("trim_stone", (0, 0, 0.85), (3.4, 0.14, 1.9), 0.05)
            m.box("timber", (0, 3.0, 0.62), (4.0, 0.26, 1.5), 0.06, bottom=True, grain=0)
            m.box("castle_stone", (0, 3.26, 0.42), (2.5, h - 3.26, 0.84), 0.05, foot=0.8)
            for x, r in ((-0.35, 14), (0.3, -10), (0.0, 80)):
                with m.at(x, 0.24, 0.62, r):
                    m.beam("bark", (-0.5, 0, 0), (0.5, 0.06, 0), 0.22)
            m.box("glow_coal", (0, 0.14, 0.6), (1.2, 0.1, 0.6), 0.02, foot=1, head=1)
            for x, k, z in ((-0.35, 1.0, 0.55), (0.3, 1.15, 0.62), (0.0, 0.8, 0.8)):
                m.picture("fire_cut", (x, 0.2, z), 0.85 * k, 1.0 * k, shade=1.0)
            m.lathe("brass", [(0.16, 0), (0.07, 0.12), (0.06, 0.45), (0.12, 0.5)], 8, (-1.5, 3.26, 0.8))
            m.lathe("linen", [(0.07, 0.5), (0.07, 0.8)], 6, (-1.5, 3.26, 0.8), cap="linen")
            m.picture("books_cut", (0.9, 3.26, 0.95), 1.0, 0.75, part=(0, 0, 32, 24), shade=1.0)
        # A painting, and lamps either side of the shelves.
        m.box("timber", (0.08, 2.35, 0.1), (1.95, 1.55, 0.14), 0.04, bottom=True)
        m.picture("painting", (0.08, 2.53, 0.2), 1.6, 1.2, shade=1.0)
        # Shelves behind the counter.
        with m.at(4.2, 0, 0):
            m.box("planks", (0, 0, 0.45), (4.5, 1.25, 0.9), 0.05, top="timber", foot=0.55, grain=1)
            for y in (2.1, 3.15, 4.2):
                m.box("timber", (0, y, 0.35), (4.4, 0.13, 0.66), 0.03, bottom=True, grain=0)
            for s in (-1, 1):
                m.box("timber", (s * 2.2, 1.25, 0.35), (0.16, 3.1, 0.7), 0.03, grain=1)
            for y, name in ((1.25, "bottles_cut"), (2.23, "books_cut"), (3.28, "bottles_cut")):
                tw, th = shapes.SIZES[name]
                for x in (-1.6, -0.55, 0.5, 1.55):
                    k = int(m.r.integers(0, max(1, tw // 32)))
                    m.picture(name, (x, y, 0.5), 1.0, min(th, 27) / 32, part=(k * 32, 0, 32, min(th, 27)), shade=0.95)
    # The counter.
    m.box("planks", (3.3, 0, 0.5), (4.6, 1.62, 0.8), 0.05, foot=0.55, grain=1)
    m.box("timber", (3.3, 1.62, 0.5), (4.9, 0.18, 1.05), 0.05, bottom=True, grain=0)
    for x in (1.0, 5.6):
        m.box("timber", (x, 0, 0.5), (0.24, 1.62, 0.9), 0.04, grain=1, foot=0.55)
    m.picture("bottles_cut", (5.0, 1.8, 0.45), 1.0, 0.84, part=(0, 0, 32, 27), shade=1.0)
    m.lathe("brass", [(0.2, 0), (0.22, 0.06), (0.1, 0.2), (0.0, 0.24)], 8, (1.9, 1.8, 0.6))
    # A round table with a candle, and stools.
    with m.at(-1.9, 0, 1.9):
        m.lathe("timber", [(0.5, 0), (0.16, 0.2), (0.16, 1.4)], 8)
        m.lathe("crate_wood", [(1.12, 1.4), (1.12, 1.56)], 12, cap="crate_wood", shade=lambda y, t: 0.8, cap_shade=1.0)
        m.lathe("linen", [(0.09, 1.56), (0.09, 1.95)], 6, cap="linen")
        m.ball("glow_lamp", (0, 2.08, 0), (0.07, 0.14, 0.07), lambda p: np.ones(len(p)), 1, normal_from=(0, 2, 0))
        for px, pz in ((0.5, 0.35), (-0.45, -0.4)):
            m.lathe("trim_stone", [(0.12, 1.56), (0.26, 1.62)], 8, (px, 0, pz), cap="linen")
        for a in (35, 150, 270):
            with m.at(yaw=a), m.at(0, 0, 1.55):
                for k in range(3):
                    m.beam("timber", (0.3 * math.cos(k * 2.1), 0, 0.3 * math.sin(k * 2.1)), (0.16 * math.cos(k * 2.1), 0.85, 0.16 * math.sin(k * 2.1)), 0.13)
                m.lathe("crate_wood", [(0.42, 0.85), (0.42, 0.98)], 9, cap="crate_wood", shade=lambda y, t: 0.75)
    # Two beds with their heads to the west wall.
    for z, cover in ((1.35, "blanket_red"), (3.75, "blanket_blue")):
        with m.at(-w + 1.95, 0, z):
            m.box("timber", (0, 0.35, 0), (3.6, 0.4, 1.8), 0.05, grain=0, bottom=True, foot=0.6)
            for s in (-1, 1):
                m.box("planks", (s * 1.78, 0, 0), (0.18, 1.9 if s < 0 else 1.15, 1.95), 0.05, grain=1, foot=0.55)
            m.box("linen", (-0.1, 0.72, 0), (3.3, 0.34, 1.6), 0.12)
            m.box(cover, (0.42, 0.76, 0), (2.4, 0.36, 1.74), 0.1)
            m.box("linen", (-1.28, 1.0, 0), (0.72, 0.3, 1.25), 0.13)
    for x, z in ((6.2, 4.0), (5.0, 4.25)):
        with m.at(x, 0, z):
            barrel(m)
    with m.at(6.1, 0, 2.6, 20):
        sack(m)
    for x in (-w + 0.12, w - 0.12):
        m.beam("timber", (x, 0, d - 0.1), (x, h, d - 0.1), 0.3)


def inn_front(m: Mesh):
    """The inn's front wall, with the door standing open."""
    w, d, h, t = INN["w"] / 2, INN["d"] / 2, INN["h"], INN["t"]
    foot, gap, high = 0.95, 1.12, 4.0
    z = d + t / 2
    for s in (-1, 1):
        long = w + t - gap
        x = s * (gap + long / 2)
        m.box("plaster_warm", (x, 0, z), (long, h, t), 0.0, top="timber", foot=0.62, head=0.95)
        m.box("rubble_stone", (s * (gap + 0.5 + (long - 0.4) / 2), 0, z + t / 2 + 0.08), (long - 0.4, foot, 0.2), 0.05, top="trim_stone", foot=0.5, head=0.85)
        x0, x1 = sorted((s * (gap + 0.4), s * (w + t)))
        framing(m, x0, x1, foot, h, d + t + 0.02, [], braces=False)
        pane(m, s * 4.5, 2.2, d + t, glow=True)
        for i in range(5):
            wide = 0.5 if i % 2 else 0.38
            m.box("trim_stone", (s * (gap + wide / 2 - 0.03), i * 0.8, z + 0.06), (wide, 0.79, t + 0.3), 0.05, foot=0.8)
    m.box("plaster_warm", (0, high, z), (2 * gap, h - high, t), 0.0, top="timber", bottom=True)
    m.box("trim_stone", (0, high - 0.1, z + 0.06), (2 * gap + 1.0, 0.48, t + 0.34), 0.06, bottom=True)
    with m.at(-gap + 0.05, 0, d + t + 0.2, -118):  # the open door
        m.picture("door", (gap, 0.06, 0.07), 2.25, 4.0, shade=1.0)
        m.box("planks", (gap, 0.06, 0), (2.2, 3.9, 0.12), 0.0, grain=1)
    with m.at(0, 0, d + t):
        steps(m, 3.4, 1, 0.12)
        m.face("door_mat", [(-0.9, 0.03, 1.9), (0.9, 0.03, 1.9), (0.9, 0.03, 0.9), (-0.9, 0.03, 0.9)], uv=[(0, 0), (1.8, 0), (1.8, 1), (0, 1)], shade=1.0)
        hang_sign(m, "inn", 2.75, 4.5, 0)
        wall_lantern(m, -2.2, 3.6, 0.05)


def inn_roof(m: Mesh):
    w, d, h, t = INN["w"] / 2, INN["d"] / 2, INN["h"], INN["t"]
    half, rise = d + t, 5.4
    gable_roof(m, "roof_red", 2 * (w + t), half, rise, h)
    for s in (-1, 1):
        gable_wall(m, "plaster_warm", s * (w + t - 0.02), half, rise, h, s)
        with m.at(yaw=90 * s):
            z = w + t
            m.beam("timber", (-half, h + 0.16, z), (half, h + 0.16, z), 0.32, 0.26)
            m.beam("timber", (-half * 0.5, h + rise * 0.5, z), (half * 0.5, h + rise * 0.5, z), 0.28, 0.22)
            for x in (-1.2, 1.2):
                m.beam("timber", (x, h, z), (x, h + rise * (0.98 - abs(x) / half), z), 0.28, 0.22)
            pane(m, 0, h + 0.5, z, glow=True, shutters=False, box=s < 0)
    base = h + rise * 0.42
    m.box("castle_stone", (-4, base, -d * 0.55), (1.7, 4.0, 1.5), 0.06, foot=0.7)
    m.box("trim_stone", (-4, base + 4.0, -d * 0.55), (2.0, 0.3, 1.8), 0.07, foot=0.8, bottom=True)
    for s in (-0.38, 0.38):
        m.lathe("roof_red", [(0.24, 0), (0.19, 0.6)], 8, (-4 + s, base + 4.28, -d * 0.55), cap="dark")
    with m.at(0, 4.85, d + t + 0.65):
        porch_hood(m, "roof_red")


def hang_sign(m: Mesh, kind, x, y, z):
    """A shop sign hanging from an iron bracket, facing the street (south)."""
    m.beam("iron", (x, y, z), (x, y, z + 0.95), 0.12)
    m.beam("iron", (x - 0.75, y - 0.02, z + 0.75), (x + 0.75, y - 0.02, z + 0.75), 0.1)
    m.box("timber", (x, y - 1.25, z + 0.7), (1.33, 1.06, 0.12), 0.03, bottom=True)
    m.picture(f"sign_{kind}", (x, y - 1.22, z + 0.835), 1.25, 1.0, shade=1.0)
    for s in (-0.5, 0.5):
        m.beam("iron", (x + s, y - 0.25, z + 0.75), (x + s, y, z + 0.75), 0.06)


# ---------------------------------------------------------------- street furniture and props


def crate(m: Mesh, size=1.0):
    n = round(size)
    for x, z, y in [(x, z, y) for x in range(n) for z in range(n) for y in range(n)]:
        with m.at(x - (n - 1) / 2, y, z - (n - 1) / 2):
            s = 0.98
            for yaw in (0, 90, 180, 270):
                with m.at(yaw=yaw):
                    m.picture("crate", (0, 0, s / 2), s, 1.0, shade=[0.62, 0.62, 0.95, 0.95] if y == 0 else [0.85, 0.85, 0.97, 0.97])
            m.face("crate", [(-s / 2, 1, s / 2), (s / 2, 1, s / 2), (s / 2, 1, -s / 2), (-s / 2, 1, -s / 2)],
                   uv=[(0, 0), (1, 0), (1, 1), (0, 1)], shade=1.0)


def barrel(m: Mesh, size=1.0):
    k = size
    prof = [(0.44 * k, 0), (0.54 * k, 0.45 * k), (0.54 * k, 0.95 * k), (0.44 * k, 1.42 * k)]
    m.lathe("barrel", prof, 12, wrap=2.0 * 2, shade=lambda y, t: 0.62 + 0.33 * t)
    m.lathe("timber", [(0.44 * k, 1.42 * k), (0.36 * k, 1.42 * k), (0.36 * k, 1.34 * k)], 12, cap="crate_wood", cap_shade=0.8, shade=lambda y, t: 1.0)


def sack(m: Mesh, size=1.0):
    m.lathe("linen", [(0.42 * size, 0), (0.52 * size, 0.3 * size), (0.42 * size, 0.7 * size), (0.14 * size, 0.88 * size), (0.24 * size, 1.05 * size)], 9,
            shade=lambda y, t: 0.55 + 0.35 * t, cap="straw")


def lamp_post(m: Mesh, height=4.6):
    """A street lamp; its light is a `lamps` entry in the level file (at `height` - 0.35)."""
    m.box("trim_stone", (0, 0, 0), (0.9, 0.35, 0.9), 0.08, foot=0.65)
    m.lathe("iron", [(0.26, 0.35), (0.2, 0.75), (0.1, 0.95), (0.09, height - 0.9), (0.2, height - 0.75)], 8)
    lantern(m, (0, height - 0.75, 0))


def lantern(m: Mesh, at, size=1.0):
    x, y, z = at
    k = size
    m.box("iron", (x, y, z), (0.62 * k, 0.1 * k, 0.62 * k), 0.03, bottom=True)
    m.box("glow_lamp", (x, y + 0.1 * k, z), (0.42 * k, 0.62 * k, 0.42 * k), 0.0, foot=1, head=1)
    for sx in (-1, 1):
        for sz in (-1, 1):
            m.box("iron", (x + sx * 0.25 * k, y + 0.1 * k, z + sz * 0.25 * k), (0.07 * k, 0.62 * k, 0.07 * k), 0.0)
    m.lathe("iron", [(0.5 * k, 0), (0.12 * k, 0.32 * k), (0.06 * k, 0.5 * k), (0.0, 0.55 * k)], 4, (x, y + 0.72 * k, z), smooth=False, turn_by=45)


def wall_lantern(m: Mesh, x, y, z):
    m.beam("iron", (x, y + 0.9, z), (x, y + 0.9, z + 0.55), 0.1)
    lantern(m, (x, y - 0.35, z + 0.5), 0.85)


def fence(m: Mesh, length, height=1.35):
    """A rail fence along X, posts at both ends."""
    n = max(1, round(length / 2.0))
    for i in range(n + 1):
        x = -length / 2 + i * length / n
        m.box("timber", (x, 0, 0), (0.28, height + m.r.uniform(-0.06, 0.08), 0.28), 0.07, grain=1, foot=0.55)
    for y in (0.5, 1.02):
        for i in range(n):
            x0 = -length / 2 + i * length / n
            m.beam("crate_wood", (x0, y + m.r.uniform(-0.04, 0.04), 0.1), (x0 + length / n, y + m.r.uniform(-0.04, 0.04), 0.1), 0.2, 0.1)


def signpost(m: Mesh):
    """A fingerpost: boards pointing east and west."""
    m.box("timber", (0, 0, 0), (0.3, 3.2, 0.3), 0.06, grain=1, foot=0.55)
    for y, s, tilt in ((2.45, 1, 3), (1.8, -1, -4)):
        with m.at(0, y, 0.2, rot=spin((0, 0, 1), tilt)):
            p = [(-0.35 * s, 0), (1.35 * s, 0), (1.75 * s, 0.26), (1.35 * s, 0.52), (-0.35 * s, 0.52)]
            m.face("crate_wood", [(x, yy, 0.09) for x, yy in (p if s > 0 else p[::-1])], shade=1.0, up=(1, 0, 0))
            m.face("timber", [(x, yy, -0.05) for x, yy in (p[::-1] if s > 0 else p)], shade=0.6)
            for a, b in zip(p, p[1:] + p[:1]):
                q = [(a[0], a[1], -0.05), (b[0], b[1], -0.05), (b[0], b[1], 0.09), (a[0], a[1], 0.09)]
                m.face("timber", q if s > 0 else q[::-1], shade=0.9)


def notice_board(m: Mesh):
    for s in (-1, 1):
        m.box("timber", (s * 1.35, 0, 0), (0.28, 3.4, 0.28), 0.06, grain=1, foot=0.55)
    m.box("crate_wood", (0, 1.2, 0), (2.6, 1.8, 0.16), 0.03, grain=1, bottom=True)
    for x, y, w, h, tilt in ((-0.75, 1.5, 0.62, 0.85, 4), (0.1, 1.75, 0.7, 0.95, -3), (0.8, 1.4, 0.55, 0.7, 6), (0.75, 2.3, 0.5, 0.5, -5)):
        with m.at(x, y, 0.1, rot=spin((0, 0, 1), tilt)):
            m.box("linen", (0, 0, 0), (w, h, 0.03), 0.0, foot=0.95, head=1)
            for k in range(int(h / 0.16) - 1):
                m.box("timber", (0, 0.1 + k * 0.16, 0.02), (w * 0.7, 0.035, 0.012), 0.0)
    for s in (-1, 1):
        m.face("roof_blue", [(-1.75, 3.15, s * 0.6), (1.75, 3.15, s * 0.6), (1.75, 3.7, 0), (-1.75, 3.7, 0)][::s], shade=1.0)
        m.face("timber", [(-1.75, 3.05, s * 0.6), (1.75, 3.05, s * 0.6), (1.75, 3.6, 0), (-1.75, 3.6, 0)][::-s], shade=0.4)


def bench(m: Mesh):
    for s in (-1, 1):
        m.box("trim_stone", (s * 0.95, 0, 0), (0.3, 0.62, 0.7), 0.05, foot=0.6)
    for z in (-0.22, 0.02, 0.26):
        m.box("planks", (0, 0.62, z), (2.5, 0.12, 0.2), 0.03, grain=0, bottom=True)


def well(m: Mesh):
    m.lathe("rubble_stone", [(1.35, 0), (1.3, 1.05)], 12, shade=lambda y, t: 0.55 + 0.35 * t)
    m.lathe("trim_stone", [(1.45, 1.0), (1.45, 1.22), (1.0, 1.22), (1.0, 0.4)], 12, shade=lambda y, t: 0.75 + 0.25 * t)
    m.lathe("dark", [(1.02, 0.5), (0, 0.501)], 12, shade=lambda y, t: 1.0)
    for s in (-1, 1):
        m.box("timber", (s * 1.2, 1.1, 0), (0.24, 2.4, 0.24), 0.05, grain=1)
    m.beam("timber", (-1.2, 2.75, 0), (1.2, 2.75, 0), 0.26)
    m.lathe("linen", [(0.2, -0.35), (0.2, 0.35)], 8, (0, 2.75, 0))
    m.beam("linen", (0.15, 1.75, 0), (0.15, 2.7, 0), 0.06)
    m.lathe("barrel", [(0.24, 0), (0.3, 0.5)], 9, (0.15, 1.28, 0), cap="dark", wrap=2.0)
    with m.at(0, 0, 0):
        gable_roof(m, "roof_red", 2.6, 1.0, 0.95, 3.35, over=0.45, ends=0.3, thick=0.2, kick=0.1)


def stall(m: Mesh, color="red", goods="fruit"):
    """A market stall under striped cloth, 4 wide and 2.4 deep."""
    for x in (-1.85, 1.85):
        m.box("timber", (x, 0, 0.95), (0.2, 3.3, 0.2), 0.04, grain=1, foot=0.55)
        m.box("timber", (x, 0, -0.95), (0.2, 4.0, 0.2), 0.04, grain=1, foot=0.55)
    m.box("crate_wood", (0, 0.15, 0.62), (3.6, 1.25, 0.9), 0.05, grain=1, top="planks", foot=0.6)
    m.box("planks", (0, 1.4, 0.62), (3.9, 0.14, 1.15), 0.04, grain=0, bottom=True)
    m.face(f"awning_{color}_cut", [(-2.0, 3.1, 1.35), (2.0, 3.1, 1.35), (2.0, 3.95, -0.55), (-2.0, 3.95, -0.55)],
           uv=[(0, 0), (4, 0), (4, 2), (0, 2)], shade=[0.95, 0.95, 1, 1])
    m.face(f"awning_{color}_cut", [(2.0, 3.15, -1.45), (-2.0, 3.15, -1.45), (-2.0, 3.95, -0.55), (2.0, 3.95, -0.55)],
           uv=[(0, 0.8), (4, 0.8), (4, 2), (0, 2)], shade=0.8)
    if goods == "fruit":
        for i, mat in enumerate(("produce_red", "produce_gold", "leaf_green")):
            x = -1.2 + i * 1.2
            m.box("crate_wood", (x, 1.54, 0.7), (1.0, 0.3, 0.8), 0.04, grain=0)
            for k in range(8):
                p = (x - 0.32 + 0.21 * (k % 4) + m.r.uniform(-0.03, 0.03), 1.92 + 0.05 * (k // 4 == 0), 0.52 + 0.32 * (k // 4))
                m.ball(mat, p, 0.15, lambda q, c=p: np.clip(0.8 + 1.4 * (q[:, 1] - c[1]), 0.5, 1), 0, normal_from=p, lift=0)
    else:
        for i in range(2):
            m.picture("bottles_cut", (-0.95 + 1.9 * i, 1.54, 0.72 - 0.0), 2.0 * 0.85, 0.75, shade=1.0)
        m.picture("books_cut", (0, 1.54, 0.35), 2.0, 0.75, shade=0.9)


def hay(m: Mesh):
    m.lathe("straw", [(1.35, 0), (1.45, 0.5), (1.1, 1.25), (0.45, 1.85), (0.0, 2.05)], 11, shade=lambda y, t: 0.6 + 0.4 * t)


def dummy(m: Mesh):
    """A straw training dummy on a post, sword-marked."""
    m.box("timber", (0, 0, 0), (0.26, 3.1, 0.26), 0.05, grain=1, foot=0.55)
    m.beam("timber", (-1.15, 2.15, 0), (1.15, 2.15, 0), 0.2)
    m.lathe("straw", [(0.35, 0.85), (0.58, 1.15), (0.6, 2.0), (0.38, 2.4)], 10, shade=lambda y, t: 0.62 + 0.35 * t)
    for y in (1.2, 1.95):
        m.lathe("timber", [(0.62, y), (0.62, y + 0.14)], 10, shade=lambda y, t: 0.8)
    m.ball("linen", (0, 2.85, 0), 0.42, lambda p: np.clip(0.65 + 0.5 * (p[:, 1] - 2.6), 0.5, 1), 1, normal_from=(0, 2.85, 0), lift=0)
    m.lathe("iron", [(0.46, 2.9), (0.36, 3.2), (0.0, 3.36)], 9)
    for s in (-1, 1):
        m.lathe("straw", [(0.16, 0), (0.24, 0.35), (0.2, 0.5)], 7, (s * 1.05, 1.9, 0), shade=lambda y, t: 0.7 + 0.25 * t)


def planter(m: Mesh, length=3.0, deep=1.2, colors=(0, 1, 2, 3)):
    """A stone flower bed along X."""
    for z in (-1, 1):
        m.box("trim_stone", (0, 0, z * (deep / 2 - 0.12)), (length, 0.5, 0.26), 0.07, foot=0.6)
    for x in (-1, 1):
        m.box("trim_stone", (x * (length / 2 - 0.13), 0, 0), (0.26, 0.5, deep), 0.07, foot=0.6)
    m.box("mud", (0, 0, 0), (length - 0.4, 0.36, deep - 0.4), 0.0, edge=0.8)
    n = round(length * 2.4)
    for i in range(n):
        x = -length / 2 + 0.45 + (length - 0.9) * i / max(1, n - 1)
        flower(m, x, m.r.uniform(-0.25, 0.25) * deep, colors[int(i * len(colors) / n)], 0.34)


def cabbages(m: Mesh, length, rows=3):
    """Vegetable rows along X over a `soil` patch."""
    for j in range(rows):
        z = (j - (rows - 1) / 2) * 1.25
        for i in range(int(length / 0.95)):
            x = -length / 2 + 0.6 + i * 0.95 + m.r.uniform(-0.08, 0.08)
            kind = "leaf_green" if j % 2 == 0 else "leaf_olive"
            m.ball(kind, (x, 0.24, z), (0.27, 0.25, 0.27), lambda p: np.clip(0.62 + 0.9 * p[:, 1], 0.4, 1), 1, normal_from=(x, 0, z))
            for k in range(6):  # outer leaves, folded back
                with m.at(x, 0, z, 60 * k + 25 * i):
                    leaf = [(0, 0.06, 0.12), (0.2, 0.26, 0.32), (0, 0.40, 0.50), (-0.2, 0.26, 0.32)]
                    m.face(kind, leaf, normals=[(0, 1, 0.5)] * 4, shade=[0.45, 0.85, 1.0, 0.85])


def log(m: Mesh, length=2.4, radius=0.34):
    """A felled log lying along X."""
    with m.at(0, radius * 0.92, 0, rot=spin((0, 0, 1), 90)):
        m.lathe("bark", [(radius, -length / 2), (radius * 0.94, length / 2)], 9, shade=lambda y, t: 0.85, cap="crate_wood", cap_shade=0.95)
        m.face("crate_wood", [(radius * math.sin(a), -length / 2, radius * math.cos(a)) for a in np.linspace(0, 2 * math.pi, 10)[:-1]][::-1], shade=0.95)


def campfire(m: Mesh):
    """A ring of stones round burning logs."""
    for i in range(9):
        with m.at(0.95 * math.cos(i * 0.698), -0.08, 0.95 * math.sin(i * 0.698), 40 * i):
            rock(m, 0.27, 0.8, 1)
    for i in range(4):
        a = i * 1.57 + 0.4
        m.beam("bark", (0.62 * math.cos(a), 0.08, 0.62 * math.sin(a)), (-0.1 * math.cos(a), 0.62, -0.1 * math.sin(a)), 0.2)
    m.lathe("glow_coal", [(0.55, 0.05), (0.0, 0.16)], 8, shade=lambda y, t: 1.0)
    for a in (0, 60, 120):
        with m.at(yaw=a):
            m.picture("fire_cut", (0, 0.1, 0.0), 1.15, 1.35, shade=1.0)


def sign_post(m: Mesh, kind):
    """A post by the road with a hanging shop sign, facing south."""
    m.box("trim_stone", (0, 0, 0), (0.8, 0.25, 0.8), 0.06)
    m.box("timber", (0, 0.2, 0), (0.3, 3.5, 0.3), 0.06, grain=1, foot=0.6)
    m.beam("timber", (-0.15, 3.45, 0), (1.75, 3.45, 0), 0.2)
    m.beam("timber", (0.1, 2.75, 0), (0.75, 3.4, 0), 0.14)
    with m.at(0.98, 0, -0.75):
        hang_sign(m, kind, 0, 3.4, 0)


def tent(m: Mesh, color="canvas_blue"):
    """A ridge tent, open to the south, 4 wide and 4.4 deep."""
    h, w, d = 2.9, 2.0, 2.2
    for s in (-1, 1):
        q = [(s * w, 0.02, d), (s * w, 0.02, -d), (0.0, h, -d), (0.0, h, d)]
        m.face(color, q[::s], shade=[0.72, 0.72, 1, 1] if s > 0 else [1, 1, 0.72, 0.72])
        m.face("linen", [(x * 0.985, y - 0.03, z) for x, y, z in q][::-s], shade=0.42)
        m.beam("timber", (s * w * 1.04, 0, d - 0.05), (-s * 0.16, h + 0.32, d - 0.05), 0.15)
        m.beam("linen", (s * w, 0.05, d * 0.4), (s * (w + 0.9), 0.0, d * 0.4), 0.05)
    m.face(color, [(w, 0.02, -d), (-w, 0.02, -d), (0, h, -d)], shade=0.7)
    m.box("blanket_red", (-0.7, 0, -0.3), (1.1, 0.16, 2.8), 0.05)
    m.box("linen", (-0.7, 0.14, -1.35), (0.8, 0.2, 0.5), 0.08)


def target(m: Mesh):
    """An archery butt: straw with painted rings."""
    for s in (-1, 1):
        m.beam("timber", (s * 0.95, 0, 0.35), (s * 0.3, 2.9, -0.2), 0.18)
    m.beam("timber", (0, 0, -1.1), (0, 2.8, -0.15), 0.18)
    with m.at(0, 1.6, 0.25, rot=spin((1, 0, 0), 82)):
        m.lathe("straw", [(1.05, -0.15), (1.05, 0.15)], 14, shade=lambda y, t: 0.85, cap="straw")
        for r, mat, y in ((0.86, "linen", 0.16), (0.60, "blanket_red", 0.17), (0.34, "linen", 0.18), (0.14, "blanket_red", 0.19)):
            m.face(mat, [(r * math.sin(a), y, r * math.cos(a)) for a in np.linspace(0, 2 * math.pi, 15)[:-1]], shade=1.0)


def cart(m: Mesh):
    """A two-wheeled hand cart loaded with hay."""
    m.box("crate_wood", (0, 0.95, 0), (3.0, 0.18, 1.6), 0.04, grain=0, bottom=True)
    for s in (-1, 1):
        m.box("crate_wood", (0, 1.1, s * 0.78), (3.0, 0.6, 0.12), 0.03, grain=0)
        m.beam("timber", (1.4, 1.02, s * 0.6), (3.2, 0.55, s * 0.6), 0.16)
        with m.at(-0.3, 0.8, s * 1.0):
            for k in range(10):
                a0, a1 = 2 * math.pi * k / 10, 2 * math.pi * (k + 1) / 10
                m.beam("timber", (0.78 * math.cos(a0), 0.78 * math.sin(a0), 0), (0.78 * math.cos(a1), 0.78 * math.sin(a1), 0), 0.16, 0.16)
            for k in range(3):
                a = math.pi * k / 3
                m.beam("timber", (-0.75 * math.cos(a), -0.75 * math.sin(a), 0), (0.75 * math.cos(a), 0.75 * math.sin(a), 0), 0.1)
    m.ball("straw", (0, 1.4, 0), (1.35, 0.75, 0.75), lambda p: np.clip(0.55 + 0.4 * (p[:, 1] - 1.0), 0.5, 1), 1, normal_from=(0, 0.8, 0))


def weapon_rack(m: Mesh, length=7.0):
    """A long rack with a dagger, a sword, a halberd, a rod and a bow."""
    for x in (-length / 2, length / 2):
        m.box("timber", (x, 0, 0), (0.3, 2.7, 0.3), 0.06, grain=1, foot=0.55)
    for y in (0.7, 2.2):
        m.beam("timber", (-length / 2, y, 0.05), (length / 2, y, 0.05), 0.2)
    slot = length / 5
    z = 0.2

    def bar(mat, x, y, w, h, d=0.08, zz=z):
        m.box(mat, (x, y, zz), (w, h, d), 0.02, foot=0.85, bottom=True)

    x = -length / 2 + slot / 2
    bar("steel", x, 0.95, 0.18, 1.0)
    bar("brass", x, 0.85, 0.5, 0.12, 0.14)
    bar("timber", x, 0.42, 0.14, 0.45, 0.14)
    x += slot
    bar("steel", x, 1.0, 0.24, 2.0)
    bar("brass", x, 0.88, 0.8, 0.14, 0.16)
    bar("timber", x, 0.32, 0.14, 0.58, 0.14)
    x += slot
    bar("timber", x, 0.1, 0.14, 3.6, 0.14)
    m.face("steel", [(x + 0.05, 2.9, z + 0.05), (x + 0.75, 2.7, z + 0.05), (x + 0.75, 3.5, z + 0.05), (x + 0.05, 3.3, z + 0.05)], shade=1.0)
    bar("steel", x, 3.6, 0.14, 0.7)
    x += slot
    bar("timber", x, 0.1, 0.16, 2.6, 0.16)
    m.lathe("brass", [(0.1, 0), (0.24, 0.2), (0.16, 0.3)], 8, (x, 2.65, z))
    m.ball("glow_orb", (x, 3.1, z), 0.24, lambda p: np.ones(len(p)), 1, normal_from=(x, 3.1, z))
    x += slot
    pts = [(x - 0.45 * math.cos(t) + 0.45, 1.6 + 1.35 * math.sin(t), z) for t in np.linspace(-1.35, 1.35, 8)]
    for a, b in zip(pts, pts[1:]):
        m.beam("timber", a, b, 0.13)
    m.beam("linen", pts[0], pts[-1], 0.03)


def anvil(m: Mesh):
    m.lathe("timber", [(0.55, 0), (0.5, 0.75)], 10, cap="crate_wood")
    m.box("iron", (0, 0.75, 0), (0.75, 0.2, 0.5), 0.05)
    m.box("iron", (0, 0.95, 0), (0.4, 0.25, 0.32), 0.04)
    m.box("iron", (0, 1.2, 0), (1.15, 0.32, 0.5), 0.06, bottom=True)
    m.beam("iron", (0.5, 1.4, 0), (0.95, 1.42, 0), 0.22)


def forge(m: Mesh):
    """A smith's hearth with a hood and glowing coals, 2.8 wide."""
    m.box("rubble_stone", (0, 0, 0), (2.8, 1.35, 1.9), 0.08, foot=0.55)
    m.box("trim_stone", (0, 1.35, 0), (3.0, 0.18, 2.1), 0.06)
    m.box("glow_coal", (0, 1.52, 0.1), (1.7, 0.12, 1.1), 0.03, foot=1, head=1)
    for x in (-0.4, 0.15, 0.5):
        m.picture("fire_cut", (x, 1.6, 0.1 + 0.2 * x), 0.8, 0.9 + 0.2 * x, shade=1.0)
    for s in (-1, 1):
        m.box("castle_stone", (s * 1.2, 1.53, -0.6), (0.4, 1.8, 0.7), 0.05)
    m.lathe("castle_stone", [(1.9, 3.3), (0.85, 4.7), (0.7, 6.4)], 4, (0, 0, -0.2), smooth=False, turn_by=45)
    m.lathe("trim_stone", [(1.0, 6.4), (1.0, 6.7)], 4, (0, 0, -0.2), smooth=False, turn_by=45, cap="dark")


def bridge(m: Mesh, length, width=6.0, rise=0.0, thick=0.35, rails=True, posts=5, legs=0.0):
    """A plank bridge along Z from z = +length/2 (y = 0) up to z = -length/2 (y = rise). Its deck
    top is the walkable surface."""
    n = round(length / 0.5)

    def y(z):
        return rise * (0.5 - z / length)

    for i in range(n):
        z = length / 2 - (i + 0.5) * length / n
        with m.at(m.r.uniform(-0.05, 0.05), y(z) - thick * 0.6, z):
            m.box("planks", (0, 0, 0), (width + m.r.uniform(-0.12, 0.12), thick * 0.6 - 0.005 * (i % 2), length / n - 0.035), 0.05, grain=0,
                  bottom=True, foot=0.7, edge=1.0 - 0.10 * m.r.random())
    for s in (-1, 1):
        x = s * (width / 2 - 0.35)
        a, b = np.array([x, y(length / 2) - thick, length / 2]), np.array([x, y(-length / 2) - thick, -length / 2])
        m.beam("timber", a, b, 0.4, 0.4, foot=0.6, head=0.6)
        for i in range(1, posts - 1) if legs else ():
            z = length / 2 - 0.3 - (length - 0.6) * i / (posts - 1)
            m.box("timber", (x, y(z) - thick - legs, z), (0.44, legs, 0.44), 0.08, grain=1, foot=0.45, head=0.7)
            if s > 0:
                m.beam("timber", (-x, y(z) - thick - 0.45, z), (x, y(z) - thick - 0.45, z), 0.3)
        if rails:
            x = s * (width / 2 - 0.05)
            for i in range(posts):
                z = length / 2 - 0.3 - (length - 0.6) * i / (posts - 1)
                m.box("timber", (x, y(z) - 0.5, z), (0.32, 2.0, 0.32), 0.07, grain=1, bottom=True, foot=0.6)
            for h, w in ((1.30, 0.24), (0.75, 0.16)):
                m.beam("timber", (x, y(length / 2 - 0.2) + h, length / 2 - 0.2), (x, y(-length / 2 + 0.2) + h, -length / 2 + 0.2), w)
