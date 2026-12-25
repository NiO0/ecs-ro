"""Writes the Map Builder's ready-made pieces (tools/studio/kit) with Blender:

    blender --background --factory-startup --python tools/levels/export_kit.py -- [piece ...]

With no piece named it makes them all, and removes files of pieces that are gone. Each piece gets
a `.glb` (the same materials, vertex colours and second UV maps as the levels' own), a thumbnail
and an entry in `catalog.json` (see DESIGN.md §6). Nothing is written when nothing changed, and
nothing outside tools/studio/kit is touched: the textures are read from art/textures as they are.

Options: `--no-thumbs` skips the pictures, `--sheet <file.png>` also puts every thumbnail on one
page, `--check` reports how well each footprint fits its piece.

The pieces are listed at the end of the file. Most come straight from `kit.py`; the ones the levels
never needed (fence corners, open gates, stairs, a windmill...) are modelled here.
"""

from __future__ import annotations

import json
import math
import re
import struct
import sys
import time
from pathlib import Path

sys.dont_write_bytecode = True
HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
sys.path.insert(0, str(HERE.parent / "blender"))

import bpy  # noqa: E402
import numpy as np  # noqa: E402
from mathutils import Matrix, Vector  # noqa: E402

import ground  # noqa: E402
import kit  # noqa: E402
import paint  # noqa: E402
import shapes  # noqa: E402
import textures  # noqa: E402
from level import ROOT, TEXTURES, Level, hash_name, to_blender, unlit  # noqa: E402
from ro_level_tools import markers  # noqa: E402
from shapes import Face, Mesh, named, norm, spin, turn  # noqa: E402
from test_field import reeds  # noqa: E402

OUT = ROOT / "tools" / "studio" / "kit"
THUMB = 256

# ---------------------------------------------------------------- gathering faces


class Steady:
    """Random numbers, except that every box starts its texture at the same place: pieces laid
    end to end then carry on each other's courses, and two posts on one spot look like one."""

    def __init__(self, r):
        self._r = r

    def uniform(self, low=0.0, high=1.0, size=None):
        if (low, high, size) == (0, 4, 2):  # what `Mesh.box` asks for
            return np.zeros(2)
        return self._r.uniform(low, high, size)

    def __getattr__(self, name):
        return getattr(self._r, name)


class KitMesh(Mesh):
    """A Mesh that closes the little gaps `Mesh.box` leaves at a bevelled box's corners, and drops
    what is buried inside its own solid boxes (the backs of the timbers in a wall, mostly): nobody
    can see it, and it is a quarter of a house."""

    def __init__(self, seed=0, steady=False):
        super().__init__(seed)
        if steady:
            self.r = Steady(self.r)
        self._solids = []

    def box(self, material, center, size, bevel=0.06, *args, **kw):
        super().box(material, center, size, bevel, *args, **kw)
        b = min(bevel, *(0.3 * s for s in size))
        if b >= 0.05:
            own = np.eye(3) if kw.get("rot") is None else kw["rot"]
            top = kw.get("top", args[0] if args else None) or material
            h = np.asarray(size, float) / 2
            for x, y, z in ((x, y, z) for y in ((1, -1) if kw.get("bottom") else (1,)) for x in (-1, 1) for z in (-1, 1)):
                corner = [h - b + b * np.eye(3)[k] for k in ((0, 1, 2) if x * y * z > 0 else (2, 1, 0))]
                self.face(top if y > 0 else material, [own @ (c * [x, y, z]) + center + [0, h[1], 0] for c in corner], shade=1.0 if y > 0 else 0.75)
        rot, move = self._stack[-1]
        square = np.allclose(np.abs(rot).max(0), 1, atol=1e-6)
        if kw.get("rot") is not None or not square or material.endswith("_cut"):
            return
        half = np.asarray(size, float) / 2
        middle = rot @ (np.asarray(center, float) + [0, half[1], 0]) + move
        inside = np.abs(rot) @ half - min(bevel, *(half * 0.6)) - 0.003
        if (inside > 0).all():
            self._solids.append((middle - inside, middle + inside))

    def tidy(self):
        if self._solids and self.faces:
            low, high = (np.array(s) for s in zip(*self._solids))
            a = np.array([f[1].min(0) for f in self.faces])[:, None]
            b = np.array([f[1].max(0) for f in self.faces])[:, None]
            buried = ((a >= low) & (b <= high)).all(-1).any(-1)
            self.faces = [f for f, gone in zip(self.faces, buried) if not gone]
        return self

    def graft(self, faces, x=0.0, y=0.0, z=0.0, recolor=None):
        """Adds faces taken from another mesh, moved by (x, y, z)."""
        rot, move = self._stack[-1]
        for face in faces:
            mat, p, uv, col, n, motion = face
            self.faces.append(Face(((recolor or {}).get(mat, mat), (p + [x, y, z]) @ rot.T + move, uv, col, n @ rot.T, motion), face.part))


# ---------------------------------------------------------------- stonework to walk through


def battlements(m, length, height, deep, x=0.0):
    """A string course and merlons on both faces, as on `kit.castle_wall`."""
    m.part("Ledge")
    m.box("trim_stone", (x, height - 0.12, 0), (length + 0.02, 0.3, deep + 0.3), 0.07, foot=0.7, bottom=True)
    m.part("Battlements")
    n = max(1, round(length / 2.0))
    for i in range(n):
        at = x + (i + 0.5) / n * length - length / 2
        for z in (-deep / 2 + 0.1, deep / 2 - 0.1):
            m.box("castle_stone", (at, height + 0.15, z), (1.05, 0.95, 0.5), 0.05, foot=0.75, head=0.95)
            m.box("trim_stone", (at, height + 1.05, z), (1.17, 0.16, 0.62), 0.05, foot=0.85)


def vault(m, material, half, spring, rise, top, deep, foot=0.55, head=0.95, steps=14):
    """Masonry over a round opening `half` to either side, along X: both faces and the ceiling."""
    line = [(-half * math.cos(t), spring + rise * math.sin(t)) for t in np.linspace(0, math.pi, steps + 1)]

    def lit(y):
        return foot + (head - foot) * max(0.0, y) / max(top, 0.1)

    for (x0, y0), (x1, y1) in zip(line, line[1:]):
        for z in (deep / 2, -deep / 2):
            q = [(x0, y0, z), (x1, y1, z), (x1, top, z), (x0, top, z)]
            m.face(material, q if z > 0 else q[::-1], shade=[lit(p[1]) for p in (q if z > 0 else q[::-1])])
        m.face(material, [(x0, y0, -deep / 2), (x1, y1, -deep / 2), (x1, y1, deep / 2), (x0, y0, deep / 2)], shade=0.42)


@named("Arch")
def arch_ring(m, width, height, z, deep=0.7, stones=9):
    """`kit.arch` without the dark filling that makes it a closed gate."""
    first = len(m.faces)
    kit.arch(m, 0, z, width, height, deep, stones=stones)
    del m.faces[first]


def gateway(m, length, height, deep, gap, high, stones=9, crown=True, plinth=True):
    """A stretch of wall along X with a round-headed way through its middle, `gap` wide."""
    side = (length - gap) / 2
    m.part("Walls")
    for s in (-1, 1):
        x = s * (gap / 2 + side / 2)
        m.box("castle_stone", (x, 0, 0), (side, height, deep), 0.04, top="trim_stone", foot=0.55, head=0.95)
        if plinth:
            m.box("castle_stone", (x + s * 0.06, 0, 0), (side - 0.1, 0.8, deep + 0.4), 0.12, top="trim_stone", foot=0.55, head=0.85)
    vault(m, "castle_stone", gap / 2, high - gap / 2, gap / 2, height, deep)
    m.face("trim_stone", [(-gap / 2, height, deep / 2), (gap / 2, height, deep / 2), (gap / 2, height, -deep / 2), (-gap / 2, height, -deep / 2)])
    for yaw in (0, 180):
        with m.at(yaw=yaw):
            arch_ring(m, gap, high, deep / 2, min(0.9, deep * 0.8), stones)
    if crown:
        battlements(m, length, height, deep)
    else:
        m.part("Ledge")
        m.box("trim_stone", (0, height - 0.05, 0), (length + 0.3, 0.34, deep + 0.35), 0.08, bottom=True, foot=0.8)


def castle_corner(m, height=5.4, size=2.0):
    """Two cells square, where castle walls meet: they join it on any side."""
    m.part("Tower")
    m.box("castle_stone", (0, 0, 0), (size, height, size), 0.05, top="trim_stone", foot=0.55, head=0.95)
    m.box("castle_stone", (0, 0, 0), (size + 0.4, 0.8, size + 0.4), 0.12, top="trim_stone", foot=0.55, head=0.85)
    m.part("Ledge")
    m.box("trim_stone", (0, height - 0.12, 0), (size + 0.3, 0.3, size + 0.3), 0.07, foot=0.7, bottom=True)
    m.part("Battlements")
    e = size / 2 - 0.1
    for x, z in ((-e, -e), (e, -e), (-e, e), (e, e)):
        m.box("castle_stone", (x, height + 0.15, z), (0.72, 1.1, 0.72), 0.05, foot=0.75, head=0.95)
        m.box("trim_stone", (x, height + 1.2, z), (0.86, 0.16, 0.86), 0.05, foot=0.85)


def open_gatehouse(m, width=10.0, height=8.4, deep=5.0, gap=4.0, high=5.6):
    """`kit.gatehouse` with a real way through it, the portcullis drawn up."""
    f = deep / 2
    gateway(m, width, height, deep, gap, high, stones=11, crown=False, plinth=True)
    m.part("Ledge")
    m.box("castle_stone", (0, height - 0.65, 0), (width + 0.06, 0.7, deep + 0.4), 0.05, top="trim_stone", foot=0.8, bottom=True)
    m.box("trim_stone", (0, height - 1.0, 0), (width + 0.1, 0.35, deep + 0.5), 0.08, foot=0.7, bottom=True)
    kit.portcullis(m, 0, f - 0.5, gap - 0.1, high - 0.3, high - 1.7)
    m.part("Battlements")
    n = round(width / 1.9)
    for i in range(n):
        x = (i + 0.5) / n * width - width / 2
        for z in (-f, f):
            m.box("castle_stone", (x, height + 0.05, z), (1.1, 1.05, 0.55), 0.05, foot=0.75, head=0.95)
            m.box("trim_stone", (x, height + 1.05, z), (1.24, 0.18, 0.7), 0.05, foot=0.85)
    for s in (-1, 1):
        kit.slit(m, s * 3.5, 4.2, f + 0.02)


def keep(m, size=8.0, height=12.0):
    """The castle's square inner tower, with a door in the south."""
    h = size / 2
    m.part("Walls")
    m.box("castle_stone", (0, 0, 0), (size, height, size), 0.05, top="trim_stone", foot=0.5, head=0.95)
    m.box("castle_stone", (0, 0, 0), (size + 0.6, 1.0, size + 0.6), 0.14, top="trim_stone", foot=0.5, head=0.82)
    m.part("Ledge")
    m.box("trim_stone", (0, 5.2, 0), (size + 0.24, 0.3, size + 0.24), 0.07, bottom=True, foot=0.75)
    for x in (-1, 1):
        for z in (-1, 1):
            m.part("Corner tower")
            m.box("castle_stone", (x * (h - 0.35), 0, z * (h - 0.35)), (1.5, height + 0.9, 1.5), 0.06, top="trim_stone", foot=0.52, head=0.97)
            m.box("trim_stone", (x * (h - 0.35), height + 0.8, z * (h - 0.35)), (1.75, 0.3, 1.75), 0.07, bottom=True, foot=0.8)
            with m.at(x * (h - 0.35), 0, z * (h - 0.35)):
                m.part("Corner roof")
                pyramid(m, "roof_blue", [(0.98, height + 1.08), (0.0, height + 3.1)])
    m.part("Ledge", same=True)
    m.box("trim_stone", (0, height - 0.15, 0), (size + 0.4, 0.35, size + 0.4), 0.07, foot=0.7, bottom=True)
    m.part("Battlements")
    for yaw in (0, 90, 180, 270):
        with m.at(yaw=yaw):
            for x in (-1.3, 1.3):
                m.box("castle_stone", (x, height + 0.15, h - 0.1), (1.05, 0.95, 0.5), 0.05, foot=0.75, head=0.95)
                m.box("trim_stone", (x, height + 1.05, h - 0.1), (1.17, 0.16, 0.62), 0.05, foot=0.85)
            for x in (-1.7, 1.7):
                kit.slit(m, x, 7.2, h + 0.02, 0.6, 2.1)
    kit.doorway(m, 0, h + 0.12, None)


# ---------------------------------------------------------------- fences and garden walls


def fence(m, length, height=1.35):
    """`kit.fence` to lay end to end: the end posts are all alike, so where two pieces meet they
    are one post, and the rails arrive at the same height."""
    n = max(1, round(length / 2.0))
    inner = [0.0] + [float(m.r.uniform(-1, 1)) for _ in range(n - 1)] + [0.0]
    for i, k in enumerate(inner):
        with m.at(-length / 2 + i * length / n):
            m.part("Post")
            m.box("timber", (0, 0, 0), (0.28, height + 0.06 * k, 0.28), 0.07, grain=1, foot=0.55)
    for y, sag in ((0.5, 0.04), (1.02, -0.05)):
        for i in range(n):
            x0 = -length / 2 + i * length / n
            m.part("Rail")
            m.beam("crate_wood", (x0, y + sag * inner[i], 0), (x0 + length / n, y + sag * inner[i + 1], 0), 0.2, 0.12)


def fence_corner(m, height=1.35):
    """One cell: from its west edge to a post in the middle and on to its south edge."""
    m.part("Post")
    m.box("timber", (0, 0, 0), (0.28, height, 0.28), 0.07, grain=1, foot=0.55)
    m.part("Rails")
    for y in (0.5, 1.02):
        m.beam("crate_wood", (-0.5, y, 0), (0, y, 0), 0.2, 0.12)
        m.beam("crate_wood", (0, y, 0), (0, y, 0.5), 0.12, 0.2)


def fence_gate(m):
    """Two cells wide, its gate standing open to the north."""
    for s in (-1, 1):
        m.part("Post")
        m.box("timber", (s * 1.0, 0, 0), (0.34, 1.85, 0.34), 0.08, grain=1, foot=0.55)
        m.box("crate_wood", (s * 1.0, 1.85, 0), (0.46, 0.14, 0.46), 0.05, bottom=True)
    with m.at(-0.86, 0, -0.1, 72):
        m.part("Gate", hold=(0, 0, 0))  # by its hinge
        for y in (0.35, 0.8, 1.2):
            m.beam("crate_wood", (0.05, y, 0), (1.7, y, 0), 0.17, 0.1)
        for x in (0.1, 1.65):
            m.beam("timber", (x, 0.15, 0.02), (x, 1.4, 0.02), 0.16, 0.12)
        m.beam("timber", (0.12, 0.35, 0.05), (1.6, 1.2, 0.05), 0.13, 0.08)


def palisade(m, length, height=3.0):
    """Sharpened logs side by side, bound with two rails."""
    n = round(length * 2)
    m.part("Logs")
    for i in range(n):
        x, h = -length / 2 + 0.25 + 0.5 * i, height + float(m.r.uniform(-0.16, 0.16))
        r = 0.255 + float(m.r.uniform(-0.01, 0.02))
        m.lathe("bark", [(r, 0), (r * 0.96, h - 0.55)], 8, (x, 0, float(m.r.uniform(-0.03, 0.03))), shade=lambda y, t: 0.5 + 0.42 * t, turn_by=20 * i)
        m.lathe("crate_wood", [(r * 0.96, h - 0.55), (0.0, h)], 8, (x, 0, 0), shade=lambda y, t: 0.8 + 0.2 * t, turn_by=20 * i)
    for y in (0.95, 2.05):
        for z in (-0.28, 0.28):
            m.part("Rail")
            m.beam("timber", (-length / 2, y, z), (length / 2, y, z), 0.2, 0.14)


def palisade_corner(m, height=3.4):
    m.part("Post")
    m.lathe("bark", [(0.44, 0), (0.42, height - 0.7)], 10, shade=lambda y, t: 0.5 + 0.42 * t)
    m.lathe("crate_wood", [(0.42, height - 0.7), (0.0, height)], 10, shade=lambda y, t: 0.8 + 0.2 * t)
    for y in (0.9, 2.0):
        m.part("Band")
        m.lathe("timber", [(0.47, y), (0.47, y + 0.2)], 10, shade=lambda y, t: 0.85)


def palisade_gate(m):
    """Four cells: tall logs either side of a two-cell way through, and a beam across."""
    for s in (-1, 1):
        m.part("Gatepost")
        m.lathe("bark", [(0.42, 0), (0.36, 4.7)], 10, (s * 1.45, 0, 0), shade=lambda y, t: 0.5 + 0.45 * t, cap="crate_wood")
        with m.at(s * 1.85):
            m.part("Side log")
            m.lathe("bark", [(0.26, 0), (0.25, 2.6)], 8, shade=lambda y, t: 0.5 + 0.42 * t)
            m.lathe("crate_wood", [(0.25, 2.6), (0.0, 3.1)], 8, shade=lambda y, t: 0.8 + 0.2 * t)
        m.part("Crossbeam", same=True)
        m.beam("timber", (s * 1.45, 3.2, 0), (s * 0.6, 4.05, 0), 0.2)
    m.beam("timber", (-2.2, 4.2, 0), (2.2, 4.2, 0), 0.42, 0.42, bevel=0.08)
    m.part("Board")
    m.box("crate_wood", (0, 3.15, 0.3), (1.7, 0.85, 0.12), 0.04, grain=0, bottom=True)
    for x in (-0.6, 0.6):
        m.beam("iron", (x, 3.95, 0.3), (x, 4.2, 0.24), 0.07)


def village_gate(m):
    """A timber gate over a road, five cells wide with three to walk through, under a little roof."""
    for s in (-1, 1):
        m.part("Post")
        m.box("rubble_stone", (s * 2.0, 0, 0), (0.9, 0.75, 0.9), 0.08, top="trim_stone", foot=0.55)
        m.box("timber", (s * 2.0, 0.7, 0), (0.42, 4.0, 0.42), 0.07, grain=1, foot=0.6)
        m.beam("timber", (s * 2.0, 3.0, 0), (s * 0.95, 4.1, 0), 0.24)
    m.part("Crossbeam")
    m.beam("timber", (-2.9, 4.25, 0), (2.9, 4.25, 0), 0.36, 0.4, bevel=0.07)
    for x in (-1.9, 0.0, 1.9):
        m.beam("timber", (x, 4.4, 0), (x, 5.3, 0), 0.22)
    m.part("Board")
    for s in (-1, 1):  # the sign hangs clear of the eaves, still high enough to walk under
        m.beam("iron", (s * 0.75, 4.1, 0.2), (s * 0.75, 3.5, 0.2), 0.06)
    m.box("crate_wood", (0, 2.75, 0.2), (1.9, 0.8, 0.12), 0.04, grain=0, bottom=True)
    kit.gable_roof(m, "roof_red", 5.0, 0.75, 0.75, 4.75, over=0.35, ends=0.4, thick=0.22, kick=0.12)


def wall_pillar(m):
    """A pillar for where garden walls meet, end or turn."""
    m.part("Pillar")
    m.box("rubble_stone", (0, 0, 0), (1.0, 1.32, 1.0), 0.07, foot=0.55, head=0.92)
    m.part("Cap stone")
    m.box("trim_stone", (0, 1.3, 0), (1.24, 0.22, 1.24), 0.07, foot=0.8, bottom=True)


# ---------------------------------------------------------------- ruins


def ruin_arch(m, gap=3.0, high=4.2, deep=1.0):
    """What is left of a gate: one side stands to the crown of its arch, the other fell."""
    rad = gap / 2
    spring = high - rad
    for s, h in ((-1, spring + 1.35), (1, spring - 0.6)):
        m.part("Pillar")
        m.box("castle_stone", (s * (rad + 0.55), 0, 0), (1.1, h, deep), 0.06, top="trim_stone", foot=0.52, head=0.92)
        m.box("castle_stone", (s * (rad + 0.55), 0, 0), (1.4, 0.5, deep + 0.3), 0.12, foot=0.5, head=0.8)
        m.box("castle_stone", (s * (rad + 0.75), h, 0.05 * s), (0.6, 0.45, deep * 0.7), 0.07, foot=0.85)
    stones = 9
    m.part("Arch")
    for i in range(stones):
        a = math.pi * (i + 0.5) / stones
        if i < 3:
            continue
        c = np.array([(rad + 0.30) * math.cos(a), spring + (rad + 0.30) * math.sin(a), 0])
        m.box("trim_stone", c - [0, 0.36, 0], (math.pi * (rad + 0.62) / stones - 0.03, 0.72, deep * 0.96), 0.07, rot=spin((0, 0, 1), math.degrees(a) - 90),
              foot=0.8, head=0.95, bottom=True)
    kit.ivy(m, -rad - 0.5, spring + 1.2, deep / 2, 0.8)
    with m.at(rad + 0.55, 0, 1.0, 24):
        kit.fallen_block(m, 0.62)


def ruin_corner(m):
    with m.at(0, 0, -1.5):
        kit.ruin_wall(m, 4.0, 3.2, jag=0.3)
    with m.at(-1.5, 0, 0.5, 90):
        kit.ruin_wall(m, 3.0, 2.6, jag=0.5)


def fallen_column(m, radius=0.5):
    """A column lying where it fell, broken into drums."""
    x = -2.1
    for long, turn_, z in ((1.5, 3, 0.0), (1.1, -7, 0.1), (0.9, 12, -0.1)):
        with m.at(x + long / 2, radius * 0.92, z, rot=turn(turn_) @ spin((0, 0, 1), 90)):
            m.part("Drum", hold=(0, 0, 0))
            m.lathe("castle_stone", [(radius, -long / 2), (radius * 0.97, long / 2)], 12, cap="trim_stone", cap_shade=0.85, shade=lambda y, t: 0.82)
            m.face("trim_stone", [(radius * math.sin(a), -long / 2, radius * math.cos(a)) for a in np.linspace(0, 2 * math.pi, 13)[:-1]][::-1], shade=0.8)
        x += long + 0.16
    with m.at(1.95, 0, 0.05, 14):
        m.part("Head")
        m.box("trim_stone", (0, 0, 0), (0.42, 1.3, 1.3), 0.08, foot=0.6)


def rubble_heap(m):
    for x, z, yaw, s in ((-0.7, 0.2, 20, 0.8), (0.6, -0.35, -35, 0.95), (0.35, 0.75, 60, 0.6)):
        with m.at(x, 0, z, yaw):
            kit.fallen_block(m, s)
    with m.at(0.05, 0.62, -0.1, rot=turn(15) @ spin((0, 0, 1), 9)):
        kit.fallen_block(m, 0.7)


# ---------------------------------------------------------------- more buildings


def pyramid(m, material, profile, low=0.76, head=1.0):
    """A square roof: `profile` = (half its width, height) from the eaves up. (`lathe` with four
    sides would do, but it wraps the texture round, and the tiles would lean.)"""
    y0, y1 = profile[0][1], profile[-1][1]
    for yaw in (0, 90, 180, 270):
        with m.at(yaw=yaw):
            for (a, ya), (b, yb) in zip(profile, profile[1:]):
                lit = [low + (head - low) * (y - y0) / (y1 - y0) for y in (ya, ya, yb, yb)]
                q = [(-a, ya, a), (a, ya, a), (b, yb, b), (-b, yb, b)]
                n = 4 if b > 0 else 3
                m.face(material, q[:n], shade=lit[:n])


def eaves(m, half, y, inner, rise):
    """The dark underside of a square roof."""
    for yaw in (0, 90, 180, 270):
        with m.at(yaw=yaw):
            m.face("timber", [(half, y, half), (-half, y, half), (-inner, y + rise, inner), (inner, y + rise, inner)], shade=0.34)


def barn(m):
    """A board barn with wide double doors, one ajar."""
    w, d, wall = 11.0, 8.0, 5.0
    body = KitMesh(m.r.integers(1 << 30))
    kit.house(body, w, d, wall, 0.0, "roof_red", "planks", door=500.0, hood=False, posts=(-2.3, 2.3), rise=4.6)
    m.graft([f for f in body.tidy().faces if f[1][:, 0].max() < 100])  # without its door: it has none of its own
    z = d / 2
    m.part("Doorway", hold=(0, 0, z))
    m.box("dark", (0, 0, z - 0.06), (4.1, 3.9, 0.16), 0.0, foot=1, head=1)
    m.beam("timber", (-2.5, 4.05, z + 0.12), (2.5, 4.05, z + 0.12), 0.34, 0.34)
    for s, open_ in ((-1, 0), (1, 38)):
        with m.at(s * 2.08, 0.06, z + 0.16, -open_ * s if s < 0 else open_):
            m.part("Barn door", hold=(0, 0, 0))  # by its hinge
            x = -s * 1.02
            m.box("crate_wood", (x, 0, 0), (2.0, 3.8, 0.12), 0.02, grain=1, foot=0.66)
            for y in (0.2, 1.8, 3.4):
                m.beam("timber", (x - 0.95, y, 0.09), (x + 0.95, y, 0.09), 0.24, 0.1)
            m.beam("timber", (x - 0.85, 0.3, 0.1), (x + 0.85, 1.7, 0.1), 0.2, 0.08)
            m.beam("timber", (x - 0.85, 1.95, 0.1), (x + 0.85, 3.3, 0.1), 0.2, 0.08)
    with m.at(yaw=90):  # a hay loft's hatch in the east gable
        m.part("Hatch", hold=(0, 5.6, w / 2))
        m.box("dark", (0, 5.6, w / 2 + 0.02), (1.3, 1.5, 0.1), 0.0, foot=1, head=1)
        m.box("timber", (0, 7.05, w / 2 + 0.08), (1.7, 0.2, 0.24), 0.04, bottom=True)
        m.box("straw", (0, 5.55, w / 2 + 0.12), (1.2, 0.5, 0.4), 0.1, bottom=True)


def chapel(m):
    """A small stone chapel, its gable and door to the south, a bell tower on the ridge."""
    w, d, h = 7.0, 11.0, 5.4
    rise = 4.4
    m.part("Walls")
    m.box("castle_stone", (0, 0, 0), (w, h, d), 0.0, foot=0.62, head=0.94)
    m.part("Footing")
    m.box("rubble_stone", (0, 0, 0), (w + 0.35, 0.95, d + 0.35), 0.08, top="trim_stone", foot=0.5, head=0.85)
    m.part("Ledge")
    m.box("trim_stone", (0, h - 0.3, 0), (w + 0.3, 0.32, d + 0.3), 0.06, foot=0.75, bottom=True)
    with m.at(yaw=90):
        kit.gable_roof(m, "roof_blue", d, w / 2, rise, h, over=0.7, ends=0.5)
        for s in (-1, 1):  # this whole block is turned: east is north here
            m.part("Back gable" if s > 0 else "Front gable", hold=(s * d / 2, h, 0))
            kit.gable_wall(m, "castle_stone", s * (d / 2 - 0.02), w / 2, rise, h, s)
        for z in (-w / 2, w / 2):  # buttresses along both sides
            for x in (-d / 2 + 0.4, -1.75, 1.75, d / 2 - 0.4):
                s = 1 if z > 0 else -1
                m.part("Buttress")
                m.box("castle_stone", (x, 0, z + s * 0.3), (0.7, 3.6, 0.75), 0.06, foot=0.55)
                m.box("trim_stone", (x, 3.6, z + s * 0.26), (0.84, 0.26, 0.86), 0.06, foot=0.8)
    for side in (90, -90):
        with m.at(yaw=side):
            for x in (-3.4, 0.0, 3.4):
                kit.pane(m, x, 2.2, w / 2, glow=True, shutters=False, box=False)
    z = d / 2
    kit.doorway(m, 0, z)
    m.part("Round window", hold=(0, 6.9, z))
    ring = [(0.95 * math.cos(a), 6.9 + 0.95 * math.sin(a)) for a in np.linspace(0, 2 * math.pi, 9)[:-1] + math.pi / 8]
    m.face("window_glow", [(x, y, z + 0.06) for x, y in ring], uv=[(x + 0.75, (y - 6.9) + 1.0) for x, y in ring], shade=1.0)
    for i in range(8):
        a = math.pi / 4 * i
        with m.at(0, 6.9, z + 0.06, rot=spin((0, 0, 1), math.degrees(a))):
            m.box("trim_stone", (0, 0.9, 0), (0.86, 0.26, 0.3), 0.05, bottom=True)
    top = h + rise
    with m.at(0, top - 1.2, z - 1.5):
        m.part("Bell tower")
        m.box("castle_stone", (0, 0, 0), (1.9, 3.4, 1.9), 0.05, foot=0.75, head=0.95)
        for yaw in (0, 90, 180, 270):
            with m.at(yaw=yaw):
                m.box("dark", (0, 1.7, 0.93), (0.8, 1.15, 0.08), 0.0, foot=1, head=1)
                m.box("trim_stone", (0, 1.5, 0.95), (1.1, 0.18, 0.24), 0.04, bottom=True)
        m.part("Bell")
        m.lathe("brass", [(0.34, 1.8), (0.28, 2.0), (0.2, 2.35), (0.0, 2.45)], 9, (0, 0, 0.75))
        m.part("Bell tower", same=True)
        m.box("trim_stone", (0, 3.3, 0), (2.25, 0.26, 2.25), 0.06, bottom=True)
        m.part("Bell tower roof")
        pyramid(m, "roof_blue", [(1.28, 3.5), (0.0, 6.0)])
        m.lathe("brass", [(0.1, 5.85), (0.05, 6.5), (0.18, 6.65), (0.0, 7.0)], 8)


def windmill(m):
    """A plastered mill on a stone foot; its sails stand clear of the door."""
    m.part("Stone foot")
    m.lathe("rubble_stone", [(3.0, 0), (2.85, 1.2)], 14, shade=lambda y, t: 0.55 + 0.35 * t)
    m.lathe("trim_stone", [(3.0, 1.15), (3.0, 1.4), (2.6, 1.45)], 14, shade=lambda y, t: 0.85)
    m.part("Tower")
    m.lathe("plaster_warm", [(2.65, 1.4), (2.0, 7.6)], 14, shade=lambda y, t: 0.68 + 0.28 * t)
    for y, r in ((4.5, 2.36), (7.35, 2.08)):
        m.lathe("timber", [(r, y), (r + 0.04, y + 0.06), (r + 0.02, y + 0.3)], 14, shade=lambda y, t: 0.85)
    m.part("Roof")
    m.lathe("roof_red", [(2.75, 7.35), (1.5, 8.9), (0.0, 10.6)], 14, shade=lambda y, t: 0.74 + 0.26 * t)
    m.lathe("timber", [(2.05, 7.3), (2.75, 7.35)], 14, shade=lambda y, t: 0.4)
    m.part("Roof tip")
    m.lathe("brass", [(0.1, 10.5), (0.05, 11.0), (0.17, 11.15), (0.0, 11.45)], 8)
    with m.at(0, 0, 0.25):
        kit.doorway(m, 0, 2.72, None)
    m.part("Porch")
    m.box("rubble_stone", (0, 0, 2.55), (3.2, 4.2, 0.72), 0.06, top="trim_stone", foot=0.55, head=0.92)
    for yaw in (75, -75):
        with m.at(yaw=yaw):
            kit.pane(m, 0, 4.95, 2.32, shutters=False, box=False)
    m.part("Axle")
    m.beam("timber", (0, 8.0, 1.2), (0, 8.0, 3.6), 0.5, 0.5, bevel=0.08)
    for k in range(4):
        with m.at(0, 8.0, 3.4, rot=spin((0, 0, 1), 90 * k + 33)):
            m.part("Sail", hold=(0, 0, 0))  # by the axle
            m.beam("timber", (0, 0, 0), (0, 5.2, 0), 0.24, 0.2)
            for y in np.arange(1.2, 5.2, 0.78):
                m.beam("crate_wood", (0.05, y, 0.02), (1.35, y, 0.02), 0.1, 0.08)
            m.beam("crate_wood", (1.32, 1.1, 0.02), (1.32, 5.15, 0.02), 0.1, 0.08)
            cloth = [(0.1, 1.25, -0.04), (1.3, 1.25, -0.04), (1.3, 5.05, -0.04), (0.1, 5.05, -0.04)]
            m.face("linen", cloth, shade=[0.86, 0.86, 1, 1])
            m.face("linen", [(x, y, z - 0.02) for x, y, z in cloth[::-1]], shade=0.7)


def pavilion_floor(m, size=5.0):
    m.part("Floor")
    m.box("paving_stone", (0, 0, 0), (size, 0.28, size), 0.06, top="paving_stone", foot=0.6)


def pavilion(m, size=5.0):
    """A roofed shelter on four posts, open all round."""
    e = size / 2 - 0.45
    for x in (-e, e):
        for z in (-e, e):
            m.part("Post")
            m.box("trim_stone", (x, 0.26, z), (0.62, 0.5, 0.62), 0.07, foot=0.7)
            m.box("timber", (x, 0.7, z), (0.34, 3.2, 0.34), 0.06, grain=1, foot=0.65)
            m.beam("timber", (x, 2.9, z), (x - math.copysign(0.8, x), 3.75, z), 0.18)
            m.beam("timber", (x, 2.9, z), (x, 3.75, z - math.copysign(0.8, z)), 0.18)
    m.part("Beams")
    for s in (-1, 1):
        m.beam("timber", (-e - 0.4, 3.9, s * e), (e + 0.4, 3.9, s * e), 0.34, 0.3)
        m.beam("timber", (s * e, 3.9, -e - 0.4), (s * e, 3.9, e + 0.4), 0.3, 0.34)
    r = size / 2 + 0.55
    m.part("Roof")
    eaves(m, r, 3.98, r * 0.55, 0.5)
    pyramid(m, "roof_blue", [(r, 4.0), (r * 0.5, 5.35), (0.0, 7.0)], 0.8)
    m.part("Roof tip")
    m.lathe("brass", [(0.14, 6.85), (0.07, 7.4), (0.2, 7.55), (0.0, 7.9)], 8)


def lookout(m):
    """A camp's wooden watchtower: a railed platform on four legs, a ladder, a straw roof."""
    e, h = 1.3, 4.6
    m.part("Frame")
    for x in (-1, 1):
        for z in (-1, 1):
            m.beam("timber", (x * 1.6, 0, z * 1.6), (x * e, h + 3.0, z * e), 0.3)
    for yaw in (0, 90, 180, 270):
        with m.at(yaw=yaw):
            if yaw != 0:
                m.beam("timber", (-1.5, 0.7, 1.5), (1.38, 3.9, 1.38), 0.18)
            m.beam("timber", (-1.45, 2.4, 1.46), (1.45, 2.4, 1.46), 0.2)
            m.beam("timber", (-1.7, h - 0.12, 1.36), (1.7, h - 0.12, 1.36), 0.26)
            m.part("Railing", hold=(0, h + 0.1, 1.42))
            m.beam("crate_wood", (-1.4, h + 1.15, 1.42), (1.4, h + 1.15, 1.42), 0.18, 0.1)
            if yaw != 0:
                m.box("crate_wood", (0, h + 0.1, 1.42), (2.6, 0.75, 0.08), 0.02, grain=1, bottom=True)
            m.part("Frame", same=True)
            m.beam("timber", (-1.6, h + 2.95, e), (1.6, h + 2.95, e), 0.22)
    m.part("Platform")
    for i in range(7):
        m.box("planks", (0, h, -1.53 + i * 0.51), (3.6, 0.14, 0.48), 0.04, grain=0, bottom=True)
    m.part("Roof")
    pyramid(m, "straw", [(1.95, h + 2.7), (0.95, h + 3.7), (0.0, h + 4.9)])
    eaves(m, 1.95, h + 2.68, 1.0, 0.45)
    m.part("Ladder")
    for x in (-0.42, 0.42):
        m.beam("timber", (x, 0, 2.35), (x, h + 0.9, 1.62), 0.15)
    for i in range(10):
        t = (i + 0.6) / 10
        m.beam("crate_wood", (-0.42, t * (h + 0.4), 2.35 - 0.7 * t), (0.42, t * (h + 0.4), 2.35 - 0.7 * t), 0.11)


# ---------------------------------------------------------------- ways up and over


def stairs(m, width, cells, up):
    """Stone stairs climbing north, two steps to a cell. The steps are set so that the edge of
    every cell falls on the middle of a tread: the game walks a straight slope between those."""
    n = cells * 2
    half, rise = cells / 2, up / n
    m.part("Steps")
    for j in range(1, n + 1):
        z1 = half - 0.25 - (j - 1) * 0.5
        z0 = max(z1 - 0.5, -half)
        m.box("castle_stone", (0, 0, (z0 + z1) / 2), (width, j * rise, z1 - z0), 0.04, top="trim_stone", foot=0.62, head=0.62 + 0.3 * j / n)


BANK = 0.1  # how far a bridge's deck lies above the banks, so it is the floor there


def bridge_deck(m, length, width, rise=0.0):
    """The surface people walk on, just under the boards (as in `Level.bridge`)."""
    m.part("Walkway")
    def y(z):
        return BANK + rise * (0.5 - z / length) - 0.02

    for i in range(int(length)):
        a, b = length / 2 - i, length / 2 - i - 1
        m.face("planks", [(-width / 2, y(a), a), (width / 2, y(a), a), (width / 2, y(b), b), (-width / 2, y(b), b)], shade=0.5)


def plank_bridge(m, length, width, rise=0.0, **kw):
    with m.at(0, BANK, 0):
        kit.bridge(m, float(length), float(width), rise, **kw)


def stone_deck(m, length, width):
    m.part("Cobbles")
    for i in range(int(length)):
        a, b = length / 2 - i, length / 2 - i - 1
        m.face("cobble", [(-width / 2, BANK, a), (width / 2, BANK, a), (width / 2, BANK, b), (-width / 2, BANK, b)], shade=1.0)


def stone_bridge(m, length, width):
    """An arched stone bridge along Z, `width` cells to walk on between its parapets."""
    width += 0.9
    with m.at(yaw=90):
        half = length / 2
        low, reach = -2.6, half - 0.7
        m.part("Vault")
        for s in (-1, 1):
            m.box("castle_stone", (s * (half - 0.35), low, 0), (0.7, BANK - low - 0.02, width), 0.04, foot=0.45, head=0.85)
        vault(m, "castle_stone", reach, low, 2.05, BANK - 0.02, width, foot=0.72, head=0.9)
        for z in (-1, 1):
            m.part("Ledge")
            m.box("trim_stone", (0, BANK - 0.3, z * (width / 2 + 0.02)), (length, 0.28, 0.3), 0.06, bottom=True, foot=0.75)
            with m.at(0, BANK - 0.05, z * (width / 2 - 0.22)):
                kit.low_wall(m, length, 0.75, 0.44)
            m.part("Arch stones")
            stones = max(9, round(length * 1.6))
            for i in range(stones):
                t = math.pi * (i + 0.5) / stones
                c = np.array([(reach + 0.18) * math.cos(t), low + (2.05 + 0.18) * math.sin(t), z * (width / 2)])
                lean = math.degrees(math.atan2(math.sin(t) / 2.05, math.cos(t) / reach)) - 90
                long = math.pi * math.sqrt((reach ** 2 * math.sin(t) ** 2 + 2.05 ** 2 * math.cos(t) ** 2)) / stones
                m.box("trim_stone", c - [0, 0.2, 0], (long + 0.02, 0.4, 0.24), 0.05, rot=spin((0, 0, 1), lean), foot=0.8, bottom=True)


# ---------------------------------------------------------------- plants, props and furniture


def tufts(m, name, count, reach):
    """Grass scattered as `Level.scatter_grass` does, evenly over a square `reach` to each side."""
    m.part("Grass")
    n = math.ceil(math.sqrt(count))
    spots = [(i, j) for j in range(n) for i in range(n)]
    for k in m.r.permutation(len(spots))[:count]:
        i, j = spots[int(k)]
        x, z = (((a + 0.5 + m.r.uniform(-0.38, 0.38)) / n * 2 - 1) * reach for a in (i, j))
        Level.tuft(None, m, name, float(x), 0.0, float(z))


def flowers(m, count, reach, colors):
    m.part("Flowers")
    n = math.ceil(math.sqrt(count))
    spots = [(i, j) for j in range(n) for i in range(n)]
    for k in m.r.permutation(len(spots))[:count]:
        x, z = (((a + 0.5 + m.r.uniform(-0.4, 0.4)) / n * 2 - 1) * reach for a in spots[int(k)])
        kit.flower(m, float(x), float(z), int(m.r.choice(colors)), -0.03, float(m.r.uniform(0.9, 1.15)))


def stump(m):
    m.part("Stump")
    m.lathe("bark", [(0.72, 0), (0.52, 0.16), (0.46, 0.7)], 10, cap="crate_wood", cap_shade=1.0, shade=lambda y, t: 0.55 + 0.4 * t)
    for a in (20, 140, 255):
        with m.at(yaw=a):
            tip, top = (0, 0, 1.12), (0, 0.4, 0.36)
            m.face("bark", [(-0.24, 0, 0.5), tip, top], shade=[0.5, 0.6, 0.75])
            m.face("bark", [tip, (0.24, 0, 0.5), top], shade=[0.6, 0.5, 0.75])


def woodpile(m):
    for row, count in enumerate((4, 3, 2)):
        for i in range(count):
            with m.at(float(m.r.uniform(-0.06, 0.06)), row * 0.52, (i - (count - 1) / 2) * 0.62):
                kit.log(m, 2.2, 0.31)


def group(m, things):
    """Several kit pieces together: (build, arguments, x, y, z, yaw)."""
    for build, args, x, y, z, yaw in things:
        with m.at(x, y, z, yaw):
            build(m, *args)


def banner_post(m, color):
    """A banner on a pole of its own, for beside a road."""
    m.part("Foot")
    m.box("trim_stone", (0, 0, 0), (0.95, 0.35, 0.95), 0.08, foot=0.65)
    m.part("Pole")
    m.box("timber", (0, 0.3, 0), (0.24, 5.4, 0.24), 0.05, grain=1, foot=0.6)
    m.lathe("brass", [(0.13, 5.7), (0.2, 5.9), (0.0, 6.2)], 8)
    kit.banner(m, 0, 5.35, 0.08, color)


def sign_post(m, kind):
    """`kit.sign_post` without the bracket that would hold its sign to a wall."""
    first = len(m.faces)
    kit.sign_post(m, kind)
    m.faces[first:] = [f for f in m.faces[first:] if f[0] != "iron" or f[1][:, 2].min() > -0.3]


def wall_lantern(m):
    kit.wall_lantern(m, 0, 3.6, -0.5)
    m.part("Hook")
    m.beam("iron", (0, 4.3, 0), (0, 4.5, 0), 0.07)  # the hook it hangs from


def flower_hedge(m, length, color):
    kit.hedge(m, length)
    m.part("Blossoms")
    for i in range(int(length * 7)):
        x, t = float(m.r.uniform(-length / 2, length / 2)), float(m.r.uniform(0, 1))
        # Over its south face and its top: t runs from the ground up and over to the back.
        y, z = (0.35 + 1.1 * t / 0.6, 0.72) if t < 0.6 else (1.42, 0.72 - 1.3 * (t - 0.6) / 0.4)
        with m.at(x, y - 0.4, z, float(m.r.uniform(-30, 30))):
            m.picture("sway_flowers", (0, 0, 0), 0.5, 0.62, part=(color * 32 + 6, 2, 16, 20), normals=[(0, 1, 0.6)] * 4)


def shrine(m):
    """A little stone altar on two steps, with a candle at each end."""
    m.part("Steps")
    m.box("trim_stone", (0, 0, 0), (4.0, 0.22, 2.6), 0.06, foot=0.65)
    m.box("trim_stone", (0, 0.22, 0), (3.3, 0.2, 2.0), 0.06, foot=0.7)
    with m.at(0, 0.4, 0):
        kit.castle_wall(m, 2.4, 1.0, 1.1, False, False)
        for s in (-1, 1):
            m.part("Candle")
            m.lathe("linen", [(0.09, 1.18), (0.09, 1.55)], 7, (s * 0.85, 0, 0), cap="linen")
            m.ball("glow_lamp", (s * 0.85, 1.68, 0), (0.07, 0.14, 0.07), lambda p: np.ones(len(p)), 1, normal_from=(s * 0.85, 1.6, 0))


def against(m, build, back, *args):
    """Something that kit.py stands with its back to a wall at z = 0, on cells that begin at z = `back`."""
    with m.at(0, 0, back):
        build(m, *args)


# ---------------------------------------------------------------- the list of pieces

CATEGORIES = ["Buildings", "Castle", "Walls and fences", "Ruins", "Trees", "Plants and rocks", "Town", "Camp and smithy", "Bridges and stairs", "Waterfalls", "Interior"]
PIECES: dict[str, dict] = {}


def piece(id, name, category, build, *args, blocks=(), cells=(1, 1), lights=(), tags="", family=None, seed=None, steady=False, parts=None,
          floor=False, interior=None, lay=None, **kw):
    """Adds a piece to the list. `build(mesh, *args, **kw)` models it; `parts` names other objects
    that belong to it. `cells`: the whole cells it is made to stand on; `lay`: how long a stretch
    it makes along X or Z when laid end to end."""
    if category not in CATEGORIES or id in PIECES:
        raise ValueError(f"{id}: no such category, or twice in the list")
    PIECES[id] = dict(id=id, name=name, category=category, parts={id: (build, args, kw)} if build else {}, blocks=list(blocks), cells=list(cells),
                      lights=list(lights), tags=tags.split(), family=family, seed=seed, steady=steady, floor=floor, interior=interior, lay=lay)
    PIECES[id]["parts"].update(parts or {})


def box_block(w, d, x=0.0, z=0.0):
    return [dict(x=x, z=z, w=w, d=d)]


def disc_block(r):
    """A round footprint as a few rectangles. Small ones are a cell square: whatever stands there
    then always blocks the cell it's in, wherever in the cell it stands."""
    if r < 1.0:
        s = max(1.0, round(1.77 * r, 1))
        return box_block(s, s)
    halves = [(1.0, 0.45), (0.45, 1.0), (0.7, 0.7)] if r < 2 else [(1.0, 0.42), (0.87, 0.6), (0.6, 0.87), (0.42, 1.0), (0.7, 0.7)]
    return [dict(x=0, z=0, w=round(2 * r * a, 2), d=round(2 * r * b, 2)) for a, b in halves]


def lamp(x, y, z, kind="lamp"):
    color, intensity, reach = {  # as the levels' own lamps
        "lamp": ([1.0, 0.8, 0.55], 60000.0, 12.0),
        "lantern": ([1.0, 0.75, 0.45], 40000.0, 9.0),
        "window": ([1.0, 0.75, 0.45], 25000.0, 7.0),
        "campfire": ([1.0, 0.6, 0.3], 90000.0, 10.0),
        "forge": ([1.0, 0.6, 0.3], 50000.0, 8.0),
        "hearth": ([1.0, 0.55, 0.25], 360000.0, 14.0),
        "candle": ([1.0, 0.78, 0.45], 100000.0, 9.0),
        "counter": ([1.0, 0.8, 0.55], 140000.0, 11.0),
        "fill": ([1.0, 0.82, 0.6], 180000.0, 14.0),
    }[kind]
    return dict(at=[x, y, z], color=color, intensity=intensity, range=reach)


def house(id, name, w, d, wall=4.9, upper=0.0, roof="roof_red", wall_mat="plaster", tags="", **kw):
    """A `kit.house` on w x d cells. The walls' footing reaches 0.15 past them."""
    lights = [lamp(x, 2.7, d / 2 + 1.0, "window") for x in kw.get("windows", ())] if kw.get("glow") else []
    piece(id, name, "Buildings", kit.house, float(w), float(d), wall, upper, roof, wall_mat, blocks=box_block(w + 0.3, d + 0.3), cells=(w, d),
          lights=lights, tags="house home building roof " + tags, **kw)


def inn():
    """The Wayside Inn, as in training_area.py and its level file, but facing south."""
    walls = [(-8, -6, -7, 6), (7, -6, 8, 6), (-7, -6, 7, -5), (-7, 5, -1, 6), (1, 5, 7, 6)]
    blocks = [dict(x=(a + c) / 2, z=(b + d) / 2, w=c - a, d=d - b) for a, b, c, d in walls + kit.INN_BLOCKS]
    interior = dict(name="Inn", area=dict(min=[-7, -5], size=[14, 10]), cutaway=["inn_roof", "inn_front"],
                    camera=dict(yaw=0.0, pitch=38.0, view_height=13.0, follow=0.1), height=6.4, sun=0.12, ambient=0.27,
                    lamps=[lamp(-3.5, 1.4, -3.0, "hearth"), lamp(-2.0, 1.9, 1.0, "candle"), lamp(4.0, 4.3, -0.6, "counter"), lamp(0.0, 4.8, 4.2, "fill")])
    piece("inn", "Inn you can walk into", "Buildings", None, blocks=blocks, cells=(16, 12), floor=True, interior=interior,
          lights=[lamp(-2.2, 3.6, 6.4, "lantern")], tags="house inside room indoor tavern walk-in roof",
          parts={"floor_inn": (kit.inn_floor, (), {}), "inn_room": (kit.inn_room, (), {}), "inn_front": (kit.inn_front, (), {}), "inn_roof": (kit.inn_roof, (), {})})


def list_buildings():
    house("cottage_green", "Cottage, green roof", 7, 5, 4.7, roof="roof_green", wall_mat="plaster_warm", door=-1.5, windows=(1.75,), chimney=(1.9, -0.9), tags="small")
    house("cottage_red", "Cottage, red roof", 7, 5, 4.7, door=1.5, windows=(-1.75,), chimney=(-1.9, -0.9), tags="small")
    house("cottage_thatched", "Cottage, thatched", 7, 5, 4.6, roof="straw", wall_mat="plaster_warm", door=-1.5, windows=(1.75,), rise=3.3, ivy_at=2.6, hood=False, tags="small farm straw")
    house("house_red", "House, red roof", 9, 7, door=-2.0, windows=(1.9,), chimney=(-2.6, -0.9))
    house("house_blue", "House, blue roof", 9, 7, roof="roof_blue", door=2.0, windows=(-1.9,), chimney=(2.6, -0.9))
    house("house_green", "House, green roof", 9, 6, roof="roof_green", wall_mat="plaster_warm", door=-2.0, windows=(1.9,), gable_front=(1.9, 3.6))
    house("house_long", "Long house, red roof", 11, 7, wall_mat="plaster_warm", door=0.0, windows=(-3.6, 3.6), chimney=(3.0, -1.2), tags="farm big")
    house("house_stone", "Stone house, blue roof", 9, 7, 5.0, roof="roof_blue", wall_mat="castle_stone", door=2.0, windows=(-1.9,), chimney=(-2.4, -0.9), posts=(), tags="wall")
    house("cabin", "Log cabin", 7, 6, 4.6, roof="roof_green", wall_mat="planks", door=1.5, windows=(-1.75,), chimney=(-2.0, -0.9), tags="wood forest hut")
    house("tall_house_red", "Town house, red roof", 9, 6, 4.8, 3.6, door=-2.2, windows=(1.9,), upper_windows=(-2.3, 2.3), chimney=(2.6, -0.9), tags="two floors big")
    house("tall_house_blue", "Narrow town house, blue roof", 7, 6, 4.8, 3.6, roof="roof_blue", wall_mat="plaster_warm", door=1.5, windows=(-1.75,), upper_windows=(-1.7, 1.7),
          chimney=(-1.8, -0.9), tags="two floors")
    house("tall_house_green", "Gabled town house, green roof", 11, 7, 4.9, 3.8, roof="roof_green", door=0.0, windows=(-3.6, 3.6), upper_windows=(-3.9, 0.0, 3.9),
          gable_front=(0, 4.4), chimney=(-3.8, -1.2), tags="two floors manor big")
    house("shop_red", "Shop, red awning", 9, 6, 4.8, 3.6, door=-2.4, windows=(1.9,), upper_windows=(-2.3, 2.3), awning=("red", 1.9, 3.6), tags="two floors market store")
    house("shop_blue", "Shop, blue awning", 9, 6, 4.8, roof="roof_blue", wall_mat="plaster_warm", door=2.4, windows=(-1.9,), awning=("blue", -1.9, 3.6), tags="market store")
    house("smithy", "Smithy", 9, 7, wall_mat="plaster_warm", door=1.8, windows=(-1.9,), chimney=(-2.6, -0.8), sign=("smith", 3.95), tags="blacksmith anvil sign weapon")
    house("healers_house", "Healer's house", 9, 7, roof="roof_green", door=-1.8, windows=(1.9,), chimney=(2.6, -0.8), sign=("potion", -3.95), ivy_at=3.45, tags="potion sign alchemist")
    house("tavern", "Tavern, lights on", 11, 7, 4.9, 3.8, wall_mat="plaster_warm", door=0.0, windows=(-3.6, 3.6), upper_windows=(-3.8, 0.0, 3.8), chimney=(-3.4, -1.2),
          sign=("inn", 1.75), glow=True, tags="inn two floors big light window")
    piece("town_hall", "Town hall", "Buildings", kit.house, 13.0, 8.0, 5.2, 4.2, "roof_blue", blocks=box_block(13.3, 8.3), cells=(13, 8), tags="house building roof two floors big mayor",
          windows=(-4.7, 4.7), upper_windows=(-5.0, -2.2, 2.2, 5.0), gable_front=(0, 5.4), chimney=(-4.4, -1.6), posts=(-2.5, 2.5))
    piece("barn", "Barn", "Buildings", barn, blocks=box_block(11.3, 8.3), cells=(11, 8), tags="farm building wood hay roof")
    piece("windmill", "Windmill", "Buildings", windmill, blocks=disc_block(3.1), cells=(6, 6), tags="farm building mill sails tower")
    piece("chapel", "Chapel", "Buildings", chapel, blocks=box_block(8.0, 11.3), cells=(8, 11), tags="church building stone bell tower",
          lights=[lamp(s * 4.8, 2.9, 0.0, "window") for s in (-1, 1)])
    piece("pavilion", "Pavilion", "Buildings", pavilion, blocks=[b for x in (-2, 2) for z in (-2, 2) for b in box_block(1.0, 1.0, x, z)], cells=(5, 5), floor=True,
          parts={"floor_pavilion": (pavilion_floor, (), {})}, tags="shelter gazebo roof open park")
    inn()


def list_castle():
    for n in (2, 4, 8):
        piece(f"castle_wall_{n}", f"Castle wall, {n} long", "Castle", kit.castle_wall, float(n), 5.4, 2.0, steady=True, blocks=box_block(n, 2.0), cells=(n, 2), lay=("x", n),
              tags="stone battlements", family="castle_wall")
    piece("castle_wall_corner", "Castle wall, corner", "Castle", castle_corner, steady=True, blocks=box_block(2.0, 2.0), cells=(2, 2), tags="stone battlements tower end")
    piece("castle_wall_gate", "Castle wall with a gate", "Castle", gateway, 8.0, 5.4, 2.0, 4.0, 4.4, steady=True, cells=(8, 2), lay=("x", 8), tags="stone arch door way through",
          blocks=box_block(2.0, 2.0, -3) + box_block(2.0, 2.0, 3))
    for n in (4, 8):
        piece(f"castle_wall_low_{n}", f"Low castle wall, {n} long", "Castle", kit.castle_wall, float(n), 3.0, 2.0, steady=True, blocks=box_block(n, 2.0), cells=(n, 2),
              lay=("x", n), tags="stone battlements rampart", family="castle_wall_low")
    piece("castle_wall_low_corner", "Low castle wall, corner", "Castle", castle_corner, 3.0, steady=True, blocks=box_block(2.0, 2.0), cells=(2, 2), tags="stone battlements end rampart")
    piece("gatehouse", "Gatehouse, closed", "Castle", kit.gatehouse, blocks=box_block(10.2, 5.4), cells=(10, 5), tags="gate stone arch portcullis door")
    piece("gatehouse_open", "Gatehouse, open", "Castle", open_gatehouse, cells=(10, 5), tags="gate stone arch portcullis way through",
          blocks=box_block(3.0, 5.4, -3.5) + box_block(3.0, 5.4, 3.5))
    piece("tower_blue", "Tower, blue roof", "Castle", kit.tower, 2.7, 10.2, "roof_blue", blocks=disc_block(3.0), cells=(6, 6), tags="round stone")
    piece("tower_red", "Slim tower, red roof", "Castle", kit.tower, 1.5, 6.4, "roof_red", blocks=disc_block(1.9), cells=(4, 4), tags="round stone small gate")
    piece("tower_tall", "Tall tower, blue roof", "Castle", kit.tower, 2.6, 16.0, "roof_blue", blocks=disc_block(2.9), cells=(6, 6), tags="round stone high")
    piece("tower_battlements", "Tower with battlements", "Castle", kit.tower, 2.6, 7.4, None, blocks=disc_block(2.9), cells=(6, 6), tags="round stone watchtower old")
    piece("castle_keep", "Castle keep", "Castle", keep, blocks=box_block(8.6, 8.6), cells=(8, 8), tags="tower stone square big door")
    piece("castle_hall", "Castle hall", "Castle", kit.castle_hall, 26.0, 7.0, 12.0, blocks=box_block(26.2, 7.2), cells=(26, 7), tags="great hall stone palace big backdrop roof")
    piece("castle_hall_small", "Castle hall, small, red roof", "Castle", kit.castle_hall, 14.0, 7.0, 8.0, "roof_red", blocks=box_block(14.2, 7.2), cells=(14, 7), tags="stone palace roof")
    for color in ("blue", "red"):
        piece(f"banner_{color}", f"Wall banner, {color}", "Castle", kit.banner, 0, 4.9, -0.5, color, tags="flag cloth hang")
    for color in ("blue", "red"):
        piece(f"banner_post_{color}", f"Banner on a pole, {color}", "Castle", banner_post, color, blocks=disc_block(0.5), tags="flag cloth road")
    piece("statue", "Knight's statue", "Castle", kit.statue, blocks=box_block(2.0, 2.0), cells=(2, 2), tags="stone hero monument town")


def list_walls():
    for n in (2, 4, 8):
        piece(f"low_wall_{n}", f"Garden wall, {n} long", "Walls and fences", kit.low_wall, float(n), steady=True, blocks=box_block(n, 1.0), cells=(n, 1), lay=("x", n), tags="stone low", family="low_wall")
    piece("low_wall_pillar", "Garden wall, pillar", "Walls and fences", wall_pillar, steady=True, blocks=box_block(1.0, 1.0), tags="stone low corner end post")
    piece("pier", "Gatepost with a ball", "Walls and fences", kit.pier, 2.3, 1.3, blocks=box_block(1.4, 1.4), tags="stone gate pillar post")
    for n in (2, 4, 8):
        piece(f"fence_{n}", f"Fence, {n} long", "Walls and fences", fence, float(n), steady=True, blocks=box_block(n, 1.0), cells=(n, 1), lay=("x", n), tags="wood rail farm", family="fence")
    piece("fence_corner", "Fence, corner", "Walls and fences", fence_corner, steady=True, blocks=box_block(1.0, 1.0), tags="wood rail farm")
    piece("fence_gate", "Fence with an open gate", "Walls and fences", fence_gate, steady=True, cells=(2, 1), lay=("x", 2), tags="wood rail farm door way through")
    for n in (2, 4, 8):
        piece(f"palisade_{n}", f"Palisade, {n} long", "Walls and fences", palisade, float(n), blocks=box_block(n, 1.0), cells=(n, 1), lay=("x", n), tags="wood logs camp fort", family="palisade")
    piece("palisade_corner", "Palisade, corner post", "Walls and fences", palisade_corner, blocks=box_block(1.0, 1.0), tags="wood logs camp fort end")
    piece("palisade_gate", "Palisade gate", "Walls and fences", palisade_gate, cells=(4, 1), lay=("x", 4), tags="wood logs camp fort door way through",
          blocks=box_block(1.0, 1.0, -1.5) + box_block(1.0, 1.0, 1.5))
    for n in (1, 2, 4, 8):
        piece(f"hedge_{n}", f"Hedge, {n} long", "Walls and fences", kit.hedge, float(n), blocks=box_block(n, 1.0), cells=(n, 1), lay=("x", n), tags="green garden bush leaf" + (" corner end" if n == 1 else ""),
              family="hedge")
    for color, k, word in (("roses", 0, "red"), ("violet", 3, "violet")):
        piece(f"hedge_{color}_4", f"Hedge with {word} flowers, 4 long", "Walls and fences", flower_hedge, 4.0, k, seed=40 + k, blocks=box_block(4.0, 1.0), cells=(4, 1), lay=("x", 4),
              tags="green garden bush leaf blossom")
    piece("village_gate", "Village gate", "Walls and fences", village_gate, cells=(5, 1), tags="wood arch road entrance way through", blocks=box_block(1.0, 1.0, -2) + box_block(1.0, 1.0, 2))
    piece("stone_arch", "Stone arch", "Walls and fences", gateway, 5.0, 4.9, 1.0, 3.0, 3.9, 9, False, steady=True, cells=(5, 1), tags="gate entrance way through",
          blocks=box_block(1.0, 1.0, -2) + box_block(1.0, 1.0, 2))


def list_ruins():
    for id, name, long, high, seed in (("ruin_wall_a", "Ruined wall, 5 long", 5.0, 3.2, 3), ("ruin_wall_b", "Ruined wall, 6 long", 6.0, 3.0, 11),
                                       ("ruin_wall_c", "Ruined wall, 3 long", 3.0, 2.8, 5), ("ruin_wall_low", "Low ruined wall, 5 long", 5.0, 1.7, 8)):
        piece(id, name, "Ruins", kit.ruin_wall, long, high, seed=seed, blocks=box_block(long, 1.0), cells=(int(long), 1), tags="stone old broken", family="ruin_wall")
    piece("ruin_corner", "Ruined corner", "Ruins", ruin_corner, seed=6, cells=(4, 4), tags="stone old broken wall", blocks=box_block(4.0, 1.0, 0, -1.5) + box_block(1.0, 3.0, -1.5, 0.5))
    piece("ruin_arch", "Broken arch", "Ruins", ruin_arch, seed=2, cells=(5, 1), tags="stone old gate way through ivy", blocks=box_block(1.0, 1.0, -2) + box_block(1.0, 1.9, 2, 0.45))
    piece("column", "Column", "Ruins", kit.column, 5.0, blocks=box_block(1.4, 1.4), tags="stone pillar temple")
    piece("column_broken", "Broken column", "Ruins", kit.column, 2.6, True, seed=4, blocks=box_block(1.4, 1.4), tags="stone pillar temple old", family="column_broken")
    piece("column_stump", "Broken column, short", "Ruins", kit.column, 1.3, True, seed=9, blocks=box_block(1.4, 1.4), tags="stone pillar temple old", family="column_broken")
    piece("column_fallen", "Fallen column", "Ruins", fallen_column, blocks=box_block(4.4, 1.0), cells=(5, 1), tags="stone pillar temple old broken")
    piece("ruin_block", "Fallen block", "Ruins", kit.fallen_block, 1.0, seed=1, blocks=disc_block(0.6), tags="stone rubble old")
    piece("ruin_rubble", "Heap of blocks", "Ruins", rubble_heap, seed=5, blocks=box_block(2.0, 1.8), cells=(2, 2), tags="stone rubble old")
    piece("altar", "Altar with candles", "Ruins", shrine, blocks=box_block(4.0, 2.4), cells=(4, 3), lights=[lamp(0, 2.6, 0.6, "lantern")], tags="stone shrine temple light")


def list_trees():
    for kind, word, base in (("green", "Tree", 5), ("olive", "Olive tree", 22), ("gold", "Autumn tree", 39), ("rose", "Blossom tree", 56)):
        for k, (letter, size_name, size) in enumerate((("s", "small", 0.8), ("m", "medium", 1.0), ("l", "big", 1.22))):
            piece(f"tree_{kind}_{letter}", f"{word}, {size_name}", "Trees", kit.tree, kind, size, seed=base + 17 * k, blocks=disc_block(0.7), tags=f"{kind} leaf forest", family=f"tree_{kind}")
    for k, (letter, size_name, size) in enumerate((("s", "small", 0.84), ("m", "medium", 1.0), ("l", "big", 1.18))):
        piece(f"pine_{letter}", f"Pine, {size_name}", "Trees", kit.pine, size, seed=5 + 17 * k, blocks=disc_block(0.7), tags="fir green forest needle tree", family="pine")
    for k, (letter, size_name, size) in enumerate((("s", "small", 0.8), ("m", "medium", 1.0), ("l", "big", 1.2))):
        piece(f"dead_tree_{letter}", f"Dead tree, {size_name}", "Trees", kit.dead_tree, size, seed=5 + 17 * k, blocks=disc_block(0.7), tags="bare branches spooky", family="dead_tree")
    piece("stump", "Tree stump", "Trees", stump, blocks=disc_block(0.55), tags="wood cut forest")
    piece("log", "Log", "Trees", kit.log, blocks=box_block(2.4, 1.0), cells=(3, 1), tags="wood trunk seat forest camp")


def list_plants():
    for kind, word in (("green", "Bush"), ("olive", "Olive bush"), ("gold", "Autumn bush"), ("rose", "Blossom bush")):
        piece(f"bush_{kind}", word, "Plants and rocks", kit.bush, kind, seed={"green": 3, "olive": 4, "gold": 5, "rose": 6}[kind], blocks=disc_block(0.8), cells=(2, 2), tags="shrub leaf", family="bush")
    piece("bush_small", "Small bush", "Plants and rocks", kit.bush, "green", 0.65, seed=9, blocks=disc_block(0.5), tags="shrub leaf green", family="bush")
    for id, name, size, flat, seed, cells in (("rock_small", "Rock, small", 0.6, 0.7, 2, 1), ("rock", "Rock", 1.0, 0.75, 7, 2), ("rock_big", "Rock, big", 1.7, 0.95, 13, 4),
                                              ("rock_flat", "Flat rock", 1.3, 0.4, 21, 3)):
        piece(id, name, "Plants and rocks", kit.rock, size, flat, seed=seed, blocks=disc_block(max(0.55, size)), cells=(cells, cells), tags="stone boulder", family="rock")
    for id, name, size, seed in (("rocks_a", "Rocks", 1.0, 3), ("rocks_b", "Rocks, wide", 1.3, 12)):
        piece(id, name, "Plants and rocks", kit.rocks, size, seed=seed, blocks=disc_block(1.1 * size), cells=(3, 3), tags="stone boulder group", family="rocks")
    for color, k in (("red", 0), ("white", 1), ("gold", 2), ("violet", 3)):
        piece(f"flowers_{color}", f"Flowers, {color}", "Plants and rocks", flowers, 8, 0.75, (k,), seed=20 + k, cells=(2, 2), tags="blossom meadow garden sway", family="flowers")
    piece("flowers_mixed", "Flowers, mixed patch", "Plants and rocks", flowers, 14, 1.8, (0, 1, 2, 3), seed=30, cells=(4, 4), tags="blossom meadow garden sway big", family="flowers")
    piece("grass_tall", "Tall grass", "Plants and rocks", tufts, "sway_grass_tall", 2, 0.36, seed=1, tags="hide sway meadow tuft", family="grass_tall")
    piece("grass_tall_patch", "Tall grass, patch", "Plants and rocks", tufts, "sway_grass_tall", 20, 1.9, seed=2, cells=(4, 4), tags="hide sway meadow big", family="grass_tall_patch")
    piece("grass_short", "Short grass", "Plants and rocks", tufts, "sway_grass_short", 3, 0.4, seed=3, tags="sway meadow tuft", family="grass_short")
    piece("grass_short_patch", "Short grass, patch", "Plants and rocks", tufts, "sway_grass_short", 20, 1.9, seed=4, cells=(4, 4), tags="sway meadow big", family="grass_short_patch")
    piece("reeds", "Reeds", "Plants and rocks", reeds, 5, seed=5, cells=(2, 1), tags="water pond shore sway", family="reeds")
    piece("reeds_thick", "Reeds, thick", "Plants and rocks", reeds, 9, seed=8, cells=(2, 1), tags="water pond shore sway", family="reeds")
    piece("ivy", "Ivy for a wall", "Plants and rocks", kit.ivy, 0, 3.0, -0.5, cells=(2, 1), tags="leaf hang green")


def list_town():
    piece("lamp_post", "Lamp post", "Town", kit.lamp_post, blocks=disc_block(0.55), lights=[lamp(0, 4.25, 0)], tags="light street lantern night")
    piece("wall_lantern", "Lantern for a wall", "Town", wall_lantern, lights=[lamp(0, 3.6, 0.1, "lantern")], tags="light lamp hang night")
    piece("fountain", "Fountain", "Town", kit.fountain, blocks=disc_block(3.15), cells=(6, 6), tags="water square plaza stone")
    piece("well", "Well", "Town", kit.well, blocks=disc_block(1.4), cells=(3, 3), tags="water stone roof")
    piece("signpost", "Fingerpost", "Town", kit.signpost, blocks=disc_block(0.45), tags="sign road direction wood")
    piece("notice_board", "Notice board", "Town", kit.notice_board, blocks=box_block(3.2, 1.0), cells=(3, 1), tags="sign quest paper wood")
    for kind, name in (("inn", "Inn sign"), ("smith", "Smith's sign"), ("potion", "Potion shop's sign")):
        piece(f"sign_{kind}", f"{name} on a post", "Town", sign_post, kind, blocks=disc_block(0.5), tags="shop road wood")
    piece("bench", "Bench", "Town", kit.bench, blocks=box_block(2.4, 1.0), cells=(3, 1), tags="seat sit")
    piece("stall_fruit", "Fruit stall, red awning", "Town", kit.stall, "red", "fruit", blocks=box_block(4.0, 2.0), cells=(4, 2), tags="market shop food")
    piece("stall_potions", "Potion stall, blue awning", "Town", kit.stall, "blue", "bottles", blocks=box_block(4.0, 2.0), cells=(4, 2), tags="market shop bottles books")
    piece("cart", "Hay cart", "Town", kit.cart, blocks=box_block(3.2, 2.2, 0.3), cells=(4, 2), tags="wagon farm wheel")
    piece("hay", "Haystack", "Town", kit.hay, blocks=disc_block(1.3), cells=(3, 3), tags="farm straw")
    piece("crate", "Crate", "Town", kit.crate, blocks=box_block(1.0, 1.0), tags="box wood storage")
    piece("crates", "Crates, stacked", "Town", group, [(kit.crate, (), -0.52, 0, 0.1, 4), (kit.crate, (), 0.54, 0, -0.08, -6), (kit.crate, (), 0.02, 1.0, 0.0, 14)],
          blocks=box_block(2.1, 1.0), cells=(2, 1), tags="box wood storage pile")
    piece("crate_stack", "Crates, big stack", "Town", kit.crate, 2.0, blocks=box_block(2.0, 2.0), cells=(2, 2), tags="box wood storage pile")
    piece("barrel", "Barrel", "Town", kit.barrel, blocks=disc_block(0.5), tags="wood storage keg")
    piece("barrels", "Barrels", "Town", group, [(kit.barrel, (), -0.58, 0, 0.3, 0), (kit.barrel, (), 0.58, 0, 0.36, 50), (kit.barrel, (), 0.02, 0, -0.62, 110)],
          blocks=box_block(2.0, 1.9), cells=(2, 2), tags="wood storage keg group")
    piece("sack", "Sack", "Town", kit.sack, blocks=disc_block(0.5), tags="storage flour grain")
    piece("sacks", "Sacks", "Town", group, [(kit.sack, (1.05,), -0.55, 0, 0.1, 0), (kit.sack, (0.9,), 0.5, 0, 0.3, 40), (kit.sack, (0.95,), 0.15, 0, -0.55, 90)],
          blocks=box_block(2.0, 1.7), cells=(2, 2), tags="storage flour grain group")
    piece("planter", "Flower bed", "Town", kit.planter, 3.0, 1.2, blocks=box_block(3.0, 1.1), cells=(3, 1), tags="flowers garden stone")
    piece("planter_long", "Flower bed, long", "Town", kit.planter, 5.0, 1.3, seed=3, blocks=box_block(5.0, 1.2), cells=(5, 1), tags="flowers garden stone")
    piece("planter_small", "Flower tub", "Town", kit.planter, 1.2, 1.2, blocks=box_block(1.1, 1.1), tags="flowers garden stone pot")
    piece("cabbages", "Cabbage rows", "Town", kit.cabbages, 4.0, 3, blocks=box_block(4.0, 3.4), cells=(4, 4), tags="farm garden vegetables field")
    piece("woodpile", "Firewood", "Town", woodpile, seed=2, blocks=box_block(2.4, 2.4), cells=(3, 3), tags="logs farm wood")


def list_camp():
    piece("tent_blue", "Tent, blue", "Camp and smithy", kit.tent, "canvas_blue", blocks=box_block(4.2, 4.2), cells=(4, 4), tags="canvas")
    piece("tent_red", "Tent, red", "Camp and smithy", kit.tent, "canvas_red", blocks=box_block(4.2, 4.2), cells=(4, 4), tags="canvas")
    piece("campfire", "Campfire", "Camp and smithy", kit.campfire, blocks=disc_block(0.9), cells=(2, 2), lights=[lamp(0, 1.4, 0.4, "campfire")], tags="fire light warm night")
    piece("lookout", "Wooden watchtower", "Camp and smithy", lookout, blocks=box_block(3.6, 3.6), cells=(4, 4), tags="tower ladder guard fort")
    piece("target", "Archery target", "Camp and smithy", kit.target, blocks=box_block(2.0, 1.4), cells=(2, 2), tags="bow training straw range")
    piece("dummy", "Training dummy", "Camp and smithy", kit.dummy, blocks=disc_block(0.6), tags="sword straw scarecrow")
    piece("weapon_rack", "Weapon rack", "Camp and smithy", kit.weapon_rack, 6.0, blocks=box_block(6.3, 1.0), cells=(7, 1), tags="sword bow spear smith training")
    piece("anvil", "Anvil", "Camp and smithy", kit.anvil, blocks=disc_block(0.6), tags="smith iron forge")
    piece("forge", "Forge", "Camp and smithy", kit.forge, blocks=box_block(3.0, 2.2), cells=(3, 3), lights=[lamp(0, 2.4, 1.8, "forge")], tags="smith fire light chimney hearth")


def list_bridges():
    def bridge(id, name, length, width, rise=0.0, tags="", **kw):
        piece(id, name, "Bridges and stairs", plank_bridge, length, width, rise, cells=(width, length), floor=True, lay=("z", length) if not rise else None,
              parts={f"floor_{id}": (bridge_deck, (length, width, rise), {})}, tags="wood planks river walk " + tags, **kw)

    for n, posts in ((4, 3), (6, 4), (10, 6)):
        bridge(f"bridge_narrow_{n}", f"Footbridge, {n} long", n, 3, posts=posts, legs=1.6, family="bridge_narrow")
    for n, posts in ((6, 4), (8, 5), (12, 7)):
        bridge(f"bridge_wide_{n}", f"Wide bridge, {n} long", n, 5, posts=posts, legs=1.6, family="bridge_wide")
    bridge("bridge_climb_6", "Climbing bridge, up 1.5", 6, 4, 1.5, "slope ramp up", posts=4, legs=2.4)
    bridge("bridge_climb_10", "Climbing bridge, up 3", 10, 4, 3.0, "slope ramp up", posts=6, legs=3.4)
    bridge("jetty", "Jetty, 6 long", 6, 3, 0.0, "pier dock boat lake", posts=4, legs=2.0, rails=False)
    for n in (6, 8):
        piece(f"bridge_stone_{n}", f"Stone bridge, {n} long", "Bridges and stairs", stone_bridge, n, 5.0, steady=True, cells=(5, n), floor=True, lay=("z", n), tags="arch river walk cobble",
              parts={f"floor_bridge_stone_{n}": (stone_deck, (n, 5.0), {})}, family="bridge_stone")
    for up, cells in ((1, 2), (2, 4), (3, 6)):
        piece(f"stairs_{up}", f"Stone stairs, up {up}", "Bridges and stairs", None, steady=True, cells=(4, cells), floor=True, tags="steps climb cliff slope", family=None,
              parts={f"floor_stairs_{up}": (stairs, (4.0, cells, float(up)), {})})
    piece("doorstep", "Doorstep", "Bridges and stairs", kit.steps, 3.4, 2, cells=(3, 1), tags="steps stone house stairs")


def list_water():
    def fall(m, width, high):
        with m.at(0, 0, -0.5):  # over the north edge of its cells, where the cliff stands
            kit.waterfall(m, width, high, 0.0)

    for id, name, w, h in (("waterfall_3", "Waterfall, 3 high", 3.0, 3.0), ("waterfall_wide_3", "Wide waterfall, 3 high", 5.0, 3.0), ("waterfall_5", "Waterfall, 5 high", 3.0, 5.0)):
        piece(id, name, "Waterfalls", fall, w, h, cells=(int(w), 1), tags="river cliff fall stream")


def list_interior():
    piece("hearth", "Hearth and chimney", "Interior", against, kit.hearth, -1.0, kit.INN["h"], blocks=box_block(3.0, 1.0, 0.0, -0.5), cells=(3, 2),
          lights=[lamp(0, 1.4, 1.0, "hearth")], tags="fire light room furniture stone")
    piece("table", "Round table and stools", "Interior", kit.round_table, blocks=box_block(1.7, 1.7), cells=(3, 3), lights=[lamp(0, 1.9, 0, "candle")], tags="room furniture seat candle light")
    piece("stool", "Stool", "Interior", kit.stool, blocks=box_block(1.0, 1.0), tags="room furniture seat")
    piece("counter", "Counter", "Interior", kit.counter, blocks=box_block(3.7, 1.0), cells=(4, 1), tags="room furniture shop bar")
    piece("shelves", "Shelves", "Interior", against, kit.shelves, -0.5, blocks=box_block(3.4, 1.0), cells=(4, 1), tags="room furniture shop books bottles cupboard")
    piece("bed_blue", "Bed, blue cover", "Interior", kit.bed, "blanket_blue", blocks=box_block(2.8, 1.5), cells=(3, 2), tags="room furniture sleep")
    piece("bed_red", "Bed, red cover", "Interior", kit.bed, "blanket_red", blocks=box_block(2.8, 1.5), cells=(3, 2), tags="room furniture sleep")
    piece("rug", "Rug", "Interior", kit.rug, cells=(4, 2), tags="room carpet floor cloth")
    piece("side_table", "Small table with a candle", "Interior", kit.side_table, blocks=box_block(1.0, 1.0), lights=[lamp(0, 1.4, 0, "window")], tags="room furniture bed light")
    piece("bench_wood", "Wooden bench", "Interior", kit.settle, blocks=box_block(2.4, 1.0), cells=(3, 1), tags="room furniture seat sit")


def list_all():
    """Fills PIECES, in the order of the catalog."""
    PIECES.clear()
    for fill in (list_buildings, list_castle, list_walls, list_ruins, list_trees, list_plants, list_town, list_camp, list_bridges, list_water, list_interior):
        fill()


# ---------------------------------------------------------------- the ground to paint with


def grounds():
    """What the ground can be painted with, highest first: where two kinds meet, the one named
    earlier laps over the later with its own edge (see ground.py). `edge`: `tufts` lean over
    by a texel or two, `soft` wanders, `stones` ends stone by stone with earth between the last
    ones, `straight` keeps to the cells."""
    kinds = [  # id, name, texture, kind in ground.py, edge
        ("grass", "Grass", "grass", "grass", "tufts"),
        ("grass_lush", "Lush grass", None, "lush", "tufts"),
        ("grass_dry", "Dry grass", "grass_dry", "dry", "tufts"),
        ("straw", "Straw", "straw", "straw", "soft"),
        ("cobble", "Cobbles", "cobble", "cobble", "stones"),
        ("paving", "Paving", "paving_stone", "paving", "stones"),
        ("dirt", "Dirt", "dirt", "dirt", "soft"),
        ("mud", "Mud", "mud", "mud", "soft"),
        ("sand", "Sand", None, "sand", "soft"),
        ("soil", "Tilled soil", "soil", "soil", "soft"),
        ("planks", "Boards", "planks", None, "straight"),
    ]
    made = {
        "grass_lush": lambda: textures.shaded(textures.grass_value(2 * textures.T, 2 * textures.T, paint.rng(15)), paint.GRASS_LUSH),
        "sand": lambda: textures.shaded(textures.dirt_value(textures.T, textures.T, paint.rng(16)) * 0.8 + 0.16, ground.SAND),
    }
    out = []
    for i, (id, name, texture, kind, edge) in enumerate(kinds):
        if texture:
            file = TEXTURES / f"{texture}.png"
        else:  # ground.py paints these straight into a level's picture: they have no file of their own
            file = OUT / "grounds" / f"{id}.png"
            paint.write_png(file, paint.opaque(made[id]()))
        size, color = picture_of(file)
        out.append(dict(id=id, name=name, texture=file.relative_to(ROOT).as_posix(), color=color, tile=[size[0] / paint.PX, size[1] / paint.PX],
                        material=ground.MATERIALS[kind] if kind else "ground_planks", edge=edge, over=[k[0] for k in kinds[i + 1:]]))
    return out


def cliffs():
    """What a rock face can be made of. `tile`: how many units the picture covers, across and up;
    `fringe`: whether grass hangs over its top (`fringe_cut`)."""
    out = []
    for id, name, texture, fringe in (("cliff_rock", "Rock", "cliff_rock", True), ("boulder_rock", "Smooth rock", "boulder_rock", True), ("earth", "Earth bank", "mud", True),
                                      ("rubble_stone", "Field stones", "rubble_stone", False), ("castle_stone", "Stone blocks", "castle_stone", False)):
        size, color = picture_of(TEXTURES / f"{texture}.png")
        out.append(dict(id=id, name=name, texture=f"art/textures/{texture}.png", material=texture, color=color, tile=[size[0] / paint.PX, size[1] / paint.PX], fringe=fringe))
    return out


def picture_of(path):
    """A picture's size and average colour (over what isn't see-through)."""
    image = bpy.data.images.load(str(path))
    w, h = image.size
    rgba = np.empty(w * h * 4, np.float32)
    image.pixels.foreach_get(rgba)
    bpy.data.images.remove(image)
    rgba = rgba.reshape(-1, 4)
    mean = (rgba[rgba[:, 3] > 0.5, :3].mean(0) * 255).round().astype(int)
    return (w, h), "#" + "".join(f"{v:02x}" for v in mean)


# ---------------------------------------------------------------- Blender


class Stage(Level):
    """`Level`'s way of turning gathered faces into Blender objects, without a level round it."""

    def __init__(self):
        self.id = "kit"
        self.materials = {}
        self.scene = bpy.data.scenes.new("kit")
        self.scenery = bpy.data.collections.new("Scenery")
        self.scene.collection.children.link(self.scenery)
        bpy.context.window.scene = self.scene

    def clear(self):
        for obj in list(self.scenery.objects):
            mesh = obj.data
            bpy.data.objects.remove(obj)
            bpy.data.meshes.remove(mesh)


def model(p):
    """A piece's objects as gathered faces: {object name: mesh}."""
    out = {}
    for name, (build, args, kw) in p["parts"].items():
        m = KitMesh(hash_name(name) if p["seed"] is None else p["seed"], p["steady"])
        build(m, *args, **kw)
        m.tidy()
        # A second UV map is for a whole object or none of it (big plain faces must not carry one:
        # the game would not cut them up for its curved world). So what moves in the wind or runs
        # as water becomes an object of its own beside what stands still.
        moving = [f for f in m.faces if f[5] is not None]
        if moving and len(moving) < len(m.faces):
            m.faces = [f for f in m.faces if f[5] is None]
            for kind, start in (("water", "water"), ("flowers", "sway_")):
                part = Mesh()
                part.faces = [f for f in moving if f[0].startswith(start)]
                if part.faces:
                    out[f"{name}_{kind}"] = part
        out[name] = m
    return dict(sorted(out.items()))


def thumb_materials(stage):
    """Materials for the pictures: leaves and grass lit as the game does it, by the normals they
    were given on both of their sides, and without shadows on themselves."""
    made = {}
    sun = to_blender(SUN)

    def get(name):
        if name in made:
            return made[name]
        mat = stage.material(name)
        if name.startswith(("leaf_", "pine", "sway_", "fringe")) or (name.endswith("_cut") and not unlit(name)):
            soft = name.startswith(("leaf_", "pine", "sway_", "fringe"))
            mat = bpy.data.materials.new(f"thumb_{name}")
            if mat.node_tree is None:
                mat.use_nodes = True
            nodes, links = mat.node_tree.nodes, mat.node_tree.links
            nodes.clear()

            def node(kind, op=None, *inputs):
                n = nodes.new(f"ShaderNode{kind}")
                if op:
                    n.operation = op
                for i, value in enumerate(inputs):
                    if isinstance(value, bpy.types.NodeSocket):
                        links.new(value, n.inputs[i])
                    elif value is not None:
                        n.inputs[i].default_value = value
                return n

            tex = node("TexImage")
            tex.image, tex.interpolation = stage.material(name).node_tree.nodes["Image Texture"].image, "Closest"
            shade = node("VertexColor")
            shade.layer_name = "Shade"
            geometry = node("NewGeometry")
            # A back face's normal arrives turned round: turn it back.
            side = node("Math", "MULTIPLY_ADD", geometry.outputs["Backfacing"], -2.0, 1.0)
            facing = node("VectorMath", "DOT_PRODUCT", geometry.outputs["Normal"], tuple(sun))
            lit = node("Math", "MULTIPLY", facing.outputs["Value"], side.outputs[0])
            wrap = 0.3 if soft else 0.1
            light = node("Math", "MAXIMUM", node("Math", "DIVIDE", node("Math", "ADD", lit.outputs[0], wrap).outputs[0], 1 + wrap).outputs[0], 0.0)
            total = node("VectorMath", "MULTIPLY_ADD", light.outputs[0], tuple(SUN_LIGHT), tuple(SKY_LIGHT))
            color = node("VectorMath", "MULTIPLY", tex.outputs["Color"], shade.outputs["Color"])
            color = node("VectorMath", "MULTIPLY", color.outputs[0], total.outputs[0])
            glow, clear, mix = node("Emission"), node("BsdfTransparent"), node("MixShader")
            links.new(color.outputs[0], glow.inputs["Color"])
            links.new(node("Math", "GREATER_THAN", tex.outputs["Alpha"], 0.5).outputs[0], mix.inputs[0])
            links.new(clear.outputs[0], mix.inputs[1])
            links.new(glow.outputs[0], mix.inputs[2])
            links.new(mix.outputs[0], node("OutputMaterial").inputs["Surface"])
        made[name] = mat
        return mat

    return get


# The game's sun (look.rs): behind the camera's left shoulder.
SUN = turn(-35) @ np.array([0, math.sin(math.radians(52)), math.cos(math.radians(52))])
SUN_LIGHT = np.array([1.0, 0.93, 0.80]) * 0.98
SKY_LIGHT = np.array([0.86, 0.90, 1.0]) * 0.46


class Camera:
    """Takes the thumbnails: a view from the south, about as steep as the game's, turned a little so
    the side of things shows. (The pictures go through `paint.write_png`: Blender puts the date
    into its own files, so they would never be the same twice.)"""

    def __init__(self, stage, yaw=24.0, pitch=38.0):
        self.scene = scene = bpy.data.scenes.new("thumbs")
        scene.collection.children.link(stage.scenery)
        scene.render.engine = "BLENDER_EEVEE"
        scene.eevee.use_raytracing, scene.eevee.use_shadows = False, True
        scene.render.filter_size = 0.7
        scene.render.resolution_x = scene.render.resolution_y = THUMB
        scene.render.resolution_percentage = 100
        scene.render.film_transparent = True
        scene.render.use_persistent_data = False
        scene.view_settings.view_transform, scene.view_settings.look = "Standard", "None"
        scene.render.image_settings.file_format, scene.render.image_settings.color_mode = "PNG", "RGBA"
        world = bpy.data.worlds.new("sky")
        if world.node_tree is None:
            world.use_nodes = True
        back = next(n for n in world.node_tree.nodes if n.type == "BACKGROUND")
        back.inputs[0].default_value = (*SKY_LIGHT, 1)
        back.inputs[1].default_value = 1.0
        scene.world = world
        light = bpy.data.lights.new("sun", "SUN")
        light.color, light.energy, light.angle = tuple(SUN_LIGHT / SUN_LIGHT.max()), float(SUN_LIGHT.max() * math.pi), math.radians(2)
        sun = bpy.data.objects.new("sun", light)
        sun.rotation_mode = "QUATERNION"
        sun.rotation_quaternion = Vector(-to_blender(SUN)).to_track_quat("-Z", "Y")
        scene.collection.objects.link(sun)
        a, b = math.radians(yaw), math.radians(pitch)
        self.back = np.array([math.sin(a) * math.cos(b), math.sin(b), math.cos(a) * math.cos(b)])  # towards the camera
        self.side = np.array([math.cos(a), 0, -math.sin(a)])
        self.up = np.cross(self.back, self.side)
        self.data = bpy.data.cameras.new("camera")
        self.data.type, self.data.clip_end = "ORTHO", 500
        self.object = bpy.data.objects.new("camera", self.data)
        scene.collection.objects.link(self.object)
        scene.camera = self.object

    def shoot(self, p, objects, material, path):
        """`p`: the points of everything in the picture, in game coordinates."""
        x, y = p @ self.side, p @ self.up
        middle = self.side * (x.min() + x.max()) / 2 + self.up * (y.min() + y.max()) / 2
        scale = float(max(np.ptp(x), np.ptp(y))) * 1.05
        for obj in objects:
            for slot in obj.material_slots:
                name = slot.material.name
                slot.link = "OBJECT"
                slot.material = material(name)
        # A first look finds what really shows (leaf cards are mostly see-through), a second fills
        # the frame with it.
        ys, xs = np.nonzero(self.look(middle, scale, 4)[..., 3] > 0.05)
        left, right, top, bottom = xs.min(), xs.max() + 1, ys.min(), ys.max() + 1
        middle += self.side * ((left + right) / 2 / THUMB - 0.5) * scale - self.up * ((top + bottom) / 2 / THUMB - 0.5) * scale
        scale *= max(right - left, bottom - top) / THUMB * 1.05
        paint.write_png(path, (self.look(middle, scale, 48) * 255).round().astype(np.uint8))

    def look(self, middle, scale, samples):
        """A picture `scale` units across around `middle`, as rows of RGBA from the top."""
        self.data.ortho_scale = scale
        axes = [Vector(to_blender(v)) for v in (self.side, self.up, self.back)]
        self.object.matrix_world = Matrix.Translation(Vector(to_blender(middle + self.back * 100))) @ Matrix(axes).transposed().to_4x4()
        self.scene.eevee.taa_render_samples = samples
        shot = Path(bpy.app.tempdir) / "thumb.png"
        self.scene.render.filepath = str(shot)
        bpy.ops.render.render(write_still=True, scene=self.scene.name)
        image = bpy.data.images.load(str(shot))
        rgba = np.empty(THUMB * THUMB * 4, np.float32)
        image.pixels.foreach_get(rgba)
        bpy.data.images.remove(image)
        return rgba.reshape(THUMB, THUMB, 4)[::-1]


def write_file(path, data: bytes):
    if not path.is_file() or path.read_bytes() != data:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)
        return True
    return False


def tidy_number(v):
    """Short numbers for the catalog: 9 rather than 9.0, no float noise."""
    if isinstance(v, dict):
        return {k: tidy_number(x) for k, x in v.items()}
    if isinstance(v, (list, tuple)):
        return [tidy_number(x) for x in v]
    if isinstance(v, (float, np.floating)):
        v = round(float(v), 3)
        return int(v) if v == int(v) else v
    return v


def entry(p, meshes, order):
    points = np.concatenate([f[1] for m in meshes.values() for f in m.faces])
    low, high = np.floor(points.min(0) * 100 + 0.01) / 100, np.ceil(points.max(0) * 100 - 0.01) / 100
    out = dict(id=p["id"], name=p["name"], category=p["category"], order=order, file=f"{p['id']}.glb", thumb=f"thumbs/{p['id']}.png", size=list(high - low), min=list(low),
               cells=p["cells"], blocks=p["blocks"], floor=p["floor"], lights=p["lights"], tags=p["tags"])
    if p["family"]:
        out["family"] = p["family"]
    if p["lay"]:
        out["lay"] = dict(along=p["lay"][0], length=p["lay"][1])
    if p["interior"]:
        out["interior"] = p["interior"]
    return tidy_number(out)


def write_catalog(entries):
    """`catalog.json`, one piece to a line, so a change shows up as one line."""
    path = OUT / "catalog.json"
    known = {}
    if path.is_file():
        known = {e["id"]: e for e in json.loads(path.read_text(encoding="utf-8"))["pieces"] if e["id"] in PIECES}
    known.update(entries)
    pieces = sorted(known.values(), key=lambda e: e["order"])

    def lines(rows):
        return "[\n    " + ",\n    ".join(json.dumps(r, ensure_ascii=False) for r in rows) + "\n  ]"

    text = (f'{{\n  "version": 1,\n  "px_per_unit": {paint.PX},\n  "categories": {json.dumps(CATEGORIES)},\n  "pieces": {lines(pieces)},\n'
            f'  "grounds": {lines(tidy_number(grounds()))},\n  "cliffs": {lines(tidy_number(cliffs()))}\n}}\n')
    json.loads(text)
    write_file(path, text.encode("utf-8"))
    return pieces


def footprint_notes(p, meshes):
    """What a walker would bump into that isn't blocked, and blocked ground with nothing on it."""
    if p["category"].startswith(("Bridges", "Waterfalls")) or p["id"] == "inn":
        return []
    step = 0.25
    solid = set()
    for m in meshes.values():
        for f in m.faces:
            if f[0].startswith("sway_"):
                continue
            q = f[1]
            for i in range(1, len(q) - 1):
                tri = q[[0, i, i + 1]]
                n = max(2, math.ceil(max(np.linalg.norm(tri[1] - tri[0]), np.linalg.norm(tri[2] - tri[0]), np.linalg.norm(tri[2] - tri[1])) / 0.2))
                a, b = np.meshgrid(np.arange(n + 1) / n, np.arange(n + 1) / n)
                keep_ = a + b <= 1 + 1e-9
                pts = tri[0] + a[keep_][:, None] * (tri[1] - tri[0]) + b[keep_][:, None] * (tri[2] - tri[0])
                pts = pts[(pts[:, 1] > 0.45) & (pts[:, 1] < 1.7)]
                solid.update((int(math.floor(x / step)), int(math.floor(z / step))) for x, z in pts[:, [0, 2]])

    def blocked(x, z, grow):
        return any(abs(x - b["x"]) <= b["w"] / 2 + grow and abs(z - b["z"]) <= b["d"] / 2 + grow for b in p["blocks"])

    spots = [((i + 0.5) * step, (j + 0.5) * step) for i, j in solid]
    loose = [s for s in spots if not blocked(*s, 0.6)]
    notes = []
    if len(loose) > 3:
        x, z = np.array(loose).T
        notes.append(f"{len(loose) * step * step:.1f} units² stand outside the blocks (x {x.min():.1f}..{x.max():.1f}, z {z.min():.1f}..{z.max():.1f})")
    for b in p["blocks"]:
        near = [s for s in spots if abs(s[0] - b["x"]) <= b["w"] / 2 and abs(s[1] - b["z"]) <= b["d"] / 2]
        if near:
            x, z = np.array(near).T
            gap = max(b["w"] - np.ptp(x) - step, b["d"] - np.ptp(z) - step)
            if gap > 0.9:
                notes.append(f"block {b} is {gap:.1f} wider than what stands in it")
        else:
            notes.append(f"block {b} has nothing in it")
    return notes


def contact_sheet(ids, path, across=12):
    """All thumbnails on one page over two backgrounds, dark and light, to look at."""
    rows = math.ceil(len(ids) / across)
    page = np.zeros((rows * THUMB, across * THUMB, 3), np.float32)
    for i, id in enumerate(ids):
        image = bpy.data.images.load(str(OUT / "thumbs" / f"{id}.png"))
        rgba = np.empty(THUMB * THUMB * 4, np.float32)
        image.pixels.foreach_get(rgba)
        bpy.data.images.remove(image)
        rgba = rgba.reshape(THUMB, THUMB, 4)[::-1]
        r, c = divmod(i, across)
        back = np.array([0.36, 0.42, 0.36] if (r + c) % 2 else [0.30, 0.35, 0.33])
        page[r * THUMB:(r + 1) * THUMB, c * THUMB:(c + 1) * THUMB] = rgba[..., :3] * rgba[..., 3:] + back * (1 - rgba[..., 3:])
    paint.write_png(Path(path), np.dstack([(page * 255).round().astype(np.uint8), np.full(page.shape[:2], 255, np.uint8)]))


def main():
    args = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    sheet = None
    if "--sheet" in args:
        sheet = args.pop(args.index("--sheet") + 1)
    flags, wanted = {a for a in args if a.startswith("--")}, [a for a in args if not a.startswith("--")]
    list_all()
    unknown = [w for w in wanted if w not in PIECES]
    if unknown:
        print(f"No such piece: {', '.join(unknown)}. There are: {', '.join(PIECES)}")
        sys.exit(1)
    start = time.time()
    for file in TEXTURES.glob("*.png"):
        shapes.SIZES[file.stem] = struct.unpack(">II", file.read_bytes()[16:24])
    order = {id: (i + 1) * 10 for i, id in enumerate(PIECES)}
    todo = wanted or list(PIECES)
    stage = Stage()
    camera = None if "--no-thumbs" in flags else Camera(stage)
    material = thumb_materials(stage)
    entries, sizes, faces, changed = {}, {}, {}, 0
    (OUT / "thumbs").mkdir(parents=True, exist_ok=True)
    for id in todo:
        p = PIECES[id]
        meshes = model(p)
        objects = [stage.add(name, m) for name, m in meshes.items()]
        file = OUT / f"{id}.glb"
        bpy.context.window.scene = stage.scene
        changed += markers.export_glb(bpy.context, file)
        entries[id] = entry(p, meshes, order[id])
        sizes[id] = file.stat().st_size
        faces[id] = sum(len(f[1]) - 2 for m in meshes.values() for f in m.faces)
        if camera:
            camera.shoot(np.concatenate([f[1] for m in meshes.values() for f in m.faces]), objects, material, OUT / "thumbs" / f"{id}.png")
        if "--check" in flags:
            for note in footprint_notes(p, meshes):
                print(f"  {id}: {note}")
        stage.clear()
        print(f"{id}: {sizes[id] / 1024:.0f} KiB, {faces[id]} triangles")
    if not wanted:  # a full run leaves nothing behind from pieces that are gone
        for old in [*OUT.glob("*.glb"), *(OUT / "thumbs").glob("*.png")]:
            if old.stem not in PIECES:
                old.unlink()
    write_catalog(entries)
    if sheet:
        contact_sheet([id for id in PIECES if (OUT / "thumbs" / f"{id}.png").is_file()], sheet)
    print(f"{len(todo)} pieces ({changed} changed), {sum(sizes.values()) / 1048576:.1f} MiB of .glb, {time.time() - start:.0f} s")


if __name__ == "__main__":  # tools/blender/studio uses parts of this for the owner's own pieces
    main()
