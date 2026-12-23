"""Builds assets/levels/training_area/training_area.glb: the Training Area, an 80 x 136 cell map
after RO's training-ground layout (laid out at 40 x 68 and built twice as big; see S). A castle gatehouse stands at the north edge of a raised
plateau, a river runs across the middle in a rocky ravine (the wooden bridge is the only way
over), and a long crenellated wall with a gate closes the lower meadow to the south. Forest
lines both sides, and tufts of tall and short grass wave in the wind. By the south gate, an inn
you can walk into (Octopath-style cutaway; see INN_* below) faces the road from the west, and a
weapon yard with a rack faces it from the east.

Written the way Blender's glTF exporter would, like tools/make_meadow_level.py (whose writer
and some textures it reuses): Y up, 1 unit = 1 cell, -Z north, `floor_*` walkable surfaces
(the plateau, the meadow, the sloping bridge deck, the river bed), `col_*` collision boxes.

Pixel density matches the characters: their sprites are 32 px per unit, and so is every
texture here (64 px per TILE of 2 units, nearest-filtered). UVs are world-scaled on every face
and sizes are baked into the meshes instead of node scales, so no surface stretches its pixels.

Grass tufts use materials named `sway_*`: the game makes those wave in the wind, by how far
each vertex is above its blade's base (stored in the second UV map, TEXCOORD_1.x). See
src/world_curve.rs.

    python tools/make_training_area_level.py
"""
import math
import random
import sys
from pathlib import Path

from PIL import Image

from make_meadow_level import TILE, Gltf, box, bricks, dirt, flat, grass, noise_texture, planks, plane, rock, water

OUT = Path(__file__).resolve().parent.parent / "assets" / "levels" / "training_area" / "training_area.glb"
rng = random.Random(11)

# Scale. The map is laid out in design units (the numbers below and in main(), a 40 x 68 board)
# and written S times bigger, so trees, buildings, cliffs and distances are in proportion to the
# characters, who are about 3 units tall: the world is 80 x 136 cells. Positions, sizes and
# texture UVs all scale (textures stay 32 px per world unit). Grass has its own size
# (GRASS_SIZE), and walls keep one-cell-thick collision so you can walk right up to them.
S = 2.0
GRASS_SIZE = 1.3

# Layout (design cells; x -20..20, z -34..34; north is -z). Everything on the path is centred on CX so
# the 3-cell-wide path, bridge and gates line up with cells -1, 0 and 1.
CX = 0.5
HALF_W = 20
NORTH, SOUTH = -34, 34
PLATEAU_H = 1.5        # the north half is raised; its cliff drops to the river
RIVER_N, RIVER_S = -6, -1
RIVER_Y = -0.6         # water surface (and river-bed floor): too deep a step from either bank
BASE = -1.0            # bottom of the board
# Paths sit this far above the grass: the curved world bends each mesh along its own vertices,
# so two surfaces closer than a couple of centimetres stripe through each other in the distance.
PATH_LIFT = 0.03

# Design cells kept clear of trees and grass: the level file's cells are these times S.
SPAWN = (0, 30)
WARPS = [(0, 33), (0, -30)]
ARRIVALS = [(0, -28)]
# The Instructor, the Innkeeper, the four gate guards and the Weapon Master. (The Job Master, at
# design (-5, 28.5), stands in the inn's clear margin.)
NPCS = [(3, 29), (-7, 22), (-3, 31), (3, 31), (-3, -28), (3, -28), (6, 23)]

# The inn stands west of the road by the south gate, facing it. It's modelled facing south in
# its own frame: floor cells INN_X0..INN_X1-1 by INN_Z0..INN_Z1-1, walls on the ring of cells
# around the floor, and the door in the south wall at x = INN_DOOR. Then the whole building is
# turned INN_YAW degrees (south becomes east) and moved by INN_PLACE. That puts its floor on
# design cells x -9..-5, z 21..27, with the door on the east wall at z 24, facing the road.
# Indoors the camera looks in through that front (yaw 90 in the level file), so the game cuts
# away the roof and the front wall (inn_roof*, inn_front*). The room only has to look right
# from that side.
INN_X0, INN_X1 = -11, -4
INN_Z0, INN_Z1 = 24, 29
INN_DOOR = -8
INN_WALL_H = 2.6
INN_WALL_T = 0.25
INN_YAW = 90.0
INN_PLACE = (-33.0, 0.0, 17.0)

# The weapon yard across the road from the inn: design cells x YARD_X0..YARD_X1-1,
# z YARD_Z0..YARD_Z1-1, with a weapon rack along its north side.
YARD_X0, YARD_X1 = 4, 10
YARD_Z0, YARD_Z1 = 22, 27


# ---------------------------------------------------------------- pixel-art textures (64 px = 2 units)

def shade(color, amount):
    return tuple(max(0, min(255, round(c * amount))) for c in color)


def leaves(base):
    """A leafy canopy: lit leaf clusters over a darker mass, with shadow pixels under each."""
    dark, light, lighter = shade(base, 0.72), shade(base, 1.18), shade(base, 1.32)
    img = noise_texture(base, [dark], density=0.3)
    px = img.load()
    shapes = [((0, 0), (1, 0), (0, 1), (1, 1)), ((0, 0), (1, 0), (2, 0), (1, 1)), ((1, 0), (0, 1), (1, 1), (2, 1))]
    for _ in range(110):
        x, y = rng.randrange(64), rng.randrange(64)
        for dx, dy in rng.choice(shapes):
            px[(x + dx) % 64, (y + dy) % 64] = light
        px[x % 64, y % 64] = lighter
        px[(x + 1) % 64, (y + 2) % 64] = dark
    return img


def needles(base):
    """Pine boughs: short slanted needle strokes, light and dark."""
    dark, light = shade(base, 0.7), shade(base, 1.25)
    img = noise_texture(base, [shade(base, 0.85)], density=0.3)
    px = img.load()
    for _ in range(170):
        x, y = rng.randrange(64), rng.randrange(64)
        color = light if rng.random() < 0.45 else dark
        step = rng.choice((-1, 1))
        for i in range(rng.randint(2, 4)):
            px[(x + i * step) % 64, (y + i // 2) % 64] = color
    return img


def bark():
    img = Image.new("RGB", (64, 64))
    px = img.load()
    for x in range(64):
        column = rng.choice([(86, 62, 40), (98, 70, 46), (92, 66, 44)])
        for y in range(64):
            px[x, y] = column if rng.random() > 0.12 else (104, 76, 50)
    for _ in range(40):  # grooves
        x, y = rng.randrange(64), rng.randrange(64)
        for i in range(rng.randint(3, 8)):
            px[x, (y + i) % 64] = (58, 40, 26)
    return img


def blade_texture(rows, tip, base, lit_edge, crease_from):
    """A grass blade, 8 px (0.25 units) across and `rows` px tall, tip at the top: colour bands
    from a bright tip to a dark base, a lit left edge and (from `crease_from` down) a darker
    crease down the middle, like the reference tufts."""
    img = Image.new("RGB", (8, rows))
    px = img.load()
    bands = 6
    for y in range(rows):
        t = min(bands - 1, y * bands // rows) / (bands - 1)
        color = tuple(round(a + (b - a) * t) for a, b in zip(tip, base))
        for x in range(8):
            c = color
            if x <= 2 and lit_edge:
                c = shade(color, 1.16)
            elif x == 4 and y >= crease_from:
                c = shade(color, 0.8)
            px[x, y] = c
    if not lit_edge:  # short cards: a bright top edge
        for x in range(8):
            px[x, 0] = shade(tip, 1.12)
    return img


def plaster():
    img = noise_texture((206, 192, 160), [(194, 180, 148), (216, 204, 174)], density=0.5)
    px = img.load()
    for _ in range(6):  # hairline cracks
        x, y = rng.randrange(64), rng.randrange(64)
        for i in range(rng.randint(3, 6)):
            px[(x + i) % 64, (y + rng.choice((0, 0, 1))) % 64] = (170, 156, 128)
    return img


def dark_wood():
    img = Image.new("RGB", (64, 64))
    px = img.load()
    for x in range(64):
        column = rng.choice([(70, 46, 30), (78, 52, 34), (64, 42, 28)])
        for y in range(64):
            px[x, y] = column if rng.random() > 0.08 else (92, 64, 42)
    for y in range(0, 64, 16):  # board joints
        for x in range(64):
            px[x, y] = (44, 28, 18)
    return img


def roof_tiles():
    img = Image.new("RGB", (64, 64))
    px = img.load()
    for y in range(64):
        row, in_row = divmod(y, 8)
        for x in range(64):
            if in_row == 7:
                color = (70, 36, 28)  # the shadow under each row
            elif (x + (4 if row % 2 else 0)) % 8 == 0:
                color = (92, 48, 36)  # seams between tiles, staggered
            elif in_row == 0:
                color = (152, 84, 60)  # the lit top edge
            else:
                color = rng.choice([(124, 64, 46), (118, 60, 44), (130, 68, 48)])
            px[x, y] = color
    return img


def rug(w, h):
    """A w x h px patterned rug (32 px per unit): border, stripes and diamonds."""
    img = Image.new("RGB", (w, h))
    px = img.load()
    for y in range(h):
        for x in range(w):
            edge = min(x, y, w - 1 - x, h - 1 - y)
            if edge == 0:
                color = (60, 30, 26)
            elif edge in (2, 3):
                color = (52, 74, 130)
            elif edge == 5:
                color = (226, 204, 150)
            elif (abs(x - w // 2) % 12) + (abs(y - h // 2) % 12) == 6:
                color = (226, 204, 150)
            else:
                color = (146, 42, 40) if (x + y) % 2 else (136, 38, 36)
            px[x, y] = color
    return img


def landscape(w, h):
    """A tiny painting: sky, a blue mountain, green hills."""
    img = Image.new("RGB", (w, h))
    px = img.load()
    horizon = int(h * 0.5)
    for y in range(h):
        for x in range(w):
            if y < horizon:
                color = (126, 166, 204) if rng.random() > 0.1 else (156, 186, 216)
            elif y < int(h * 0.75):
                color = (88, 124, 72)
            else:
                color = (64, 96, 54)
            px[x, y] = color
    for x in range(w):
        top = int(horizon - 4 * math.sin(x / (w - 1) * math.pi))
        for y in range(top, horizon):
            px[x, y] = (96, 108, 134)
    return img


def bed_sign(w, h):
    """The inn's sign: a little bed on cream."""
    img = Image.new("RGB", (w, h), (228, 210, 162))
    px = img.load()
    ink = (60, 40, 28)
    for x in range(w):
        px[x, 0] = px[x, h - 1] = ink
    for y in range(h):
        px[0, y] = px[w - 1, y] = ink
    for x in range(4, w - 4):  # mattress and blanket
        for y in range(h - 6, h - 3):
            px[x, y] = (150, 50, 46) if x > 8 else (240, 236, 220)
    for y in range(3, h - 3):  # headboard and foot
        px[4, y] = ink
    for y in range(h - 7, h - 2):
        px[w - 5, y] = ink
    return img


def flat_noise(base, spread=0.12):
    return noise_texture(base, [shade(base, 1 - spread), shade(base, 1 + spread)], density=0.4)


# ---------------------------------------------------------------- geometry (world-scaled UVs)

def project_uv(p, n):
    """UVs in units / TILE, so every texel covers 1/32 unit: tops map x and z, sides map their
    horizontal run and height."""
    if abs(n[1]) > 0.7:
        return [p[0] / TILE, p[2] / TILE]
    h = math.hypot(n[0], n[2]) or 1.0
    tx, tz = -n[2] / h, n[0] / h
    return [(p[0] * tx + p[2] * tz) / TILE, -p[1] / TILE]


def _cross(a, b):
    return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]


def _tri(out, p0, p1, p2, outward):
    """Appends a triangle facing `outward` (counter-clockwise seen from outside)."""
    pos, nrm, uv, idx = out
    e1 = [p1[k] - p0[k] for k in range(3)]
    e2 = [p2[k] - p0[k] for k in range(3)]
    n = _cross(e1, e2)
    if sum(n[k] * outward[k] for k in range(3)) < 0:
        p1, p2 = p2, p1
        n = [-c for c in n]
    length = math.sqrt(sum(c * c for c in n)) or 1.0
    n = [c / length for c in n]
    base = len(pos)
    for p in (p0, p1, p2):
        pos.append(list(p))
        nrm.append(n)
        uv.append(project_uv(p, n))
    idx += [base, base + 1, base + 2]


def merged(parts):
    """One mesh from several (geometry, offset) parts."""
    pos, nrm, uv, idx = [], [], [], []
    for (p, n, u, i), (ox, oy, oz) in parts:
        base = len(pos)
        pos += [[x + ox, y + oy, z + oz] for x, y, z in p]
        nrm += n
        uv += u
        idx += [base + k for k in i]
    return pos, nrm, uv, idx


def prism(radius, height, sides=10):
    """An upright n-sided column standing on y = 0, with a top cap (towers)."""
    out = ([], [], [], [])
    ring = [(radius * math.cos(i / sides * math.tau), radius * math.sin(i / sides * math.tau)) for i in range(sides)]
    for i in range(sides):
        (x0, z0), (x1, z1) = ring[i], ring[(i + 1) % sides]
        mid = ((x0 + x1) / 2, 0, (z0 + z1) / 2)
        a, b, c, d = (x0, 0, z0), (x1, 0, z1), (x1, height, z1), (x0, height, z0)
        _tri(out, a, b, c, mid)
        _tri(out, a, c, d, mid)
        _tri(out, (0, height, 0), (x0, height, z0), (x1, height, z1), (0, 1, 0))
    return out


def cone(radius, height, sides=7):
    """A cone standing on y = 0 (pine tiers), with an underside."""
    out = ([], [], [], [])
    apex = (0, height, 0)
    for i in range(sides):
        a0, a1 = i / sides * math.tau, (i + 1) / sides * math.tau
        p0 = (radius * math.cos(a0), 0, radius * math.sin(a0))
        p1 = (radius * math.cos(a1), 0, radius * math.sin(a1))
        am = (a0 + a1) / 2
        _tri(out, p0, p1, apex, (math.cos(am), 0.3, math.sin(am)))
        _tri(out, p0, p1, (0, 0, 0), (0, -1, 0))
    return out


def gem(radius, up, down, sides=5):
    """A faceted lump around the origin (crowns, bushes, boulders): `up` above, `down` below."""
    out = ([], [], [], [])
    ring = [(radius * math.cos(i / sides * math.tau), 0, radius * math.sin(i / sides * math.tau)) for i in range(sides)]
    for i in range(sides):
        a, b = ring[i], ring[(i + 1) % sides]
        for tip in ((0, up, 0), (0, -down, 0)):
            centroid = [(a[k] + b[k] + tip[k]) / 3 for k in range(3)]
            _tri(out, tip, a, b, centroid)
    return out


def quad_uv01(w, h):
    """A vertical w x h quad facing +Z (south), standing on y = 0, with the whole texture on it
    (pictures, signs: give them a texture of w*32 x h*32 px)."""
    hw = w / 2
    pos = [[-hw, 0, 0], [hw, 0, 0], [hw, h, 0], [-hw, h, 0]]
    return pos, [[0, 0, 1]] * 4, [[0, 1], [1, 1], [1, 0], [0, 0]], [0, 1, 2, 0, 2, 3]


def floor_uv01(w, d):
    """A flat w x d quad facing up with the whole texture on it (rugs, mats)."""
    hw, hd = w / 2, d / 2
    pos = [[-hw, 0, hd], [hw, 0, hd], [hw, 0, -hd], [-hw, 0, -hd]]
    return pos, [[0, 1, 0]] * 4, [[0, 1], [1, 1], [1, 0], [0, 0]], [0, 1, 2, 0, 2, 3]


def gable(depth, rise, thick):
    """The triangle of wall under a gable roof's end, `depth` along Z, `rise` high."""
    out = ([], [], [], [])
    for side in (-1, 1):
        x = side * thick / 2
        _tri(out, (x, 0, -depth / 2), (x, 0, depth / 2), (x, rise, 0), (side, 0, 0))
    return out


def pitch_quat(radians):
    """Rotation about +X: a positive angle raises the -Z (north) end."""
    return [math.sin(radians / 2), 0.0, 0.0, math.cos(radians / 2)]


def nearest(value, choices):
    return min(choices, key=lambda c: abs(c - value))


# ---------------------------------------------------------------- the scaled writer

class ScaledGltf(Gltf):
    """The glTF writer, taking design units and writing world units S times bigger: mesh
    positions, node offsets and texture UVs (so textures keep 32 px per world unit). Meshes with
    whole-texture UVs (`uv01=True`: rugs, pictures, signs) keep their UVs; size their textures
    for their world size."""

    def mesh(self, key, geometry, material, uv01=False):
        if key in self.mesh_cache:
            return self.mesh_cache[key]
        pos, nrm, uv, idx = geometry
        pos = [[c * S for c in p] for p in pos]
        if not uv01:
            uv = [[c * S for c in t] for t in uv]
        return super().mesh(key, (pos, nrm, uv, idx), material)

    def node(self, name, mesh=None, translation=(0, 0, 0), yaw_deg=0.0, scale=(1, 1, 1), children=None, root=True):
        translation = tuple(c * S for c in translation)
        return super().node(name, mesh, translation, yaw_deg, scale, children, root)


# ---------------------------------------------------------------- grass tufts

TALL_TEX_UNITS = 1.0   # the tall blade texture is 32 px = 1 unit tall
SHORT_TEX_UNITS = 0.5  # the short card texture is 16 px
BLADE_TEX_WIDTH = 0.25


class Tufts:
    """Blades of one kind, gathered into one mesh per 16 x 16 cell chunk (one draw each). Each
    vertex carries its height above the blade's base in TEXCOORD_1.x: the sway weight. Works in
    world units (grass doesn't scale with the map)."""

    CHUNK = 16

    def __init__(self):
        self.chunks = {}

    def _chunk(self, x, z):
        key = (math.floor(x / self.CHUNK), math.floor(z / self.CHUNK))
        if key not in self.chunks:
            self.chunks[key] = ([], [], [], [], [])
        return key, self.chunks[key]

    def blade(self, base, side, lean_dir, height, width, lean, tex_units, segments):
        """A blade from `base`, `width` across along `side`, bending `lean` units along `lean_dir`
        at the tip. With `segments` > 1 it tapers to a point and curves (tall grass); with 1 it's
        a flat card (short grass)."""
        key, (pos, nrm, uv, uv1, idx) = self._chunk(base[0], base[2])
        ox, oz = (key[0] + 0.5) * self.CHUNK, (key[1] + 0.5) * self.CHUNK
        # Lit like the ground (nearly straight up), so tufts read as part of the field.
        n = [lean_dir[0] * 0.35, 1.0, lean_dir[1] * 0.35]
        length = math.sqrt(sum(c * c for c in n))
        n = [c / length for c in n]
        start = len(pos)
        pointed = segments > 1
        for i in range(segments + 1):
            t = i / segments
            y = height * t
            bend = lean * t * t
            half = width / 2 * ((1 - t) ** 0.8 if pointed else 1.0)
            cx, cz = base[0] + lean_dir[0] * bend, base[2] + lean_dir[1] * bend
            sides = (0,) if pointed and i == segments else (-1, 1)
            for s in sides:
                pos.append([cx + side[0] * half * s - ox, base[1] + y, cz + side[1] * half * s - oz])
                nrm.append(n)
                uv.append([0.5 + s * half / BLADE_TEX_WIDTH, (height - y) / tex_units])
                uv1.append([y, 0.0])
        for i in range(segments):
            a = start + 2 * i
            if pointed and i == segments - 1:
                idx += [a, a + 1, a + 2]  # the tip
            else:
                idx += [a, a + 1, a + 3, a, a + 3, a + 2]

    def write(self, g, name, material):
        for (kx, kz), (pos, nrm, uv, uv1, idx) in sorted(self.chunks.items()):
            meshes = g.doc["meshes"]
            meshes.append({"name": f"{name}_{kx}_{kz}", "primitives": [{
                "attributes": {
                    "POSITION": g.accessor(pos, "position", 3),
                    "NORMAL": g.accessor(nrm, "normal", 3),
                    "TEXCOORD_0": g.accessor(uv, "uv", 2),
                    "TEXCOORD_1": g.accessor(uv1, "uv", 2),
                },
                "indices": g.accessor(idx, "index", 1),
                "material": material,
            }]})
            Gltf.node(g, f"{name}_{kx}_{kz}", len(meshes) - 1, ((kx + 0.5) * self.CHUNK, 0, (kz + 0.5) * self.CHUNK))

    def vertices(self):
        return sum(len(c[0]) for c in self.chunks.values())


def tall_tuft(tufts, x, y, z):
    """5-9 long blades curving out from the middle (the reference's tall grass); world units."""
    k = GRASS_SIZE
    for _ in range(rng.randint(5, 9)):
        a = rng.uniform(0, math.tau)
        r = rng.uniform(0.02, 0.2) * k
        bx, bz = x + math.cos(a) * r, z + math.sin(a) * r
        # Blades mostly face the camera (south): their width runs east-west, give or take.
        turn = rng.uniform(-0.9, 0.9)
        side = (math.cos(turn), math.sin(turn))
        out = 1 if (bx - x) * -side[1] + (bz - z) * side[0] >= 0 else -1
        lean_dir = (-side[1] * out, side[0] * out)
        tufts.blade((bx, y, bz), side, lean_dir, rng.uniform(0.45, 0.85) * k, rng.uniform(0.11, 0.16) * k,
                    rng.uniform(0.08, 0.26) * k, TALL_TEX_UNITS, 3)


def short_tuft(tufts, x, y, z):
    """6-11 little square-topped cards at odd angles (the reference's short grass); world units."""
    k = GRASS_SIZE
    for _ in range(rng.randint(6, 11)):
        a = rng.uniform(0, math.tau)
        r = rng.uniform(0, 0.36) * k
        turn = rng.uniform(0, math.pi)
        side = (math.cos(turn), math.sin(turn))
        lean_dir = (-side[1], side[0]) if rng.random() < 0.5 else (side[1], -side[0])
        tufts.blade((x + math.cos(a) * r, y, z + math.sin(a) * r), side, lean_dir,
                    rng.uniform(0.12, 0.3) * k, rng.uniform(0.09, 0.15) * k, rng.uniform(0.0, 0.07) * k, SHORT_TEX_UNITS, 1)


# ---------------------------------------------------------------- the level

def main():
    g = ScaledGltf()
    g.doc["asset"]["generator"] = "tools/make_training_area_level.py"
    g.doc["scenes"][0]["name"] = "Training Area"

    m_grass = g.material("grass", grass())
    m_dirt = g.material("dirt", dirt())
    m_rock = g.material("cliff_rock", rock())
    m_water = g.material("water", water(), roughness=0.15)
    m_planks = g.material("planks", planks())
    m_castle = g.material("castle_stone", bricks((178, 174, 162), (118, 114, 104)))
    m_castle_top = g.material("castle_top", noise_texture((164, 160, 150), [(150, 146, 136), (176, 172, 160)]))
    m_dark = g.material("gate_dark", flat_noise((26, 22, 20), 0.3))
    m_bark = g.material("bark", bark())
    m_forest_floor = g.material("forest_floor", noise_texture((40, 66, 38), [(34, 56, 32), (48, 76, 44)]))
    m_boulder = g.material("boulder", noise_texture((128, 126, 116), [(110, 108, 100), (146, 144, 134)], density=0.5))
    m_leaf = {name: g.material(name, needles(color) if name.startswith("pine") else leaves(color)) for name, color in {
        "pine_dark": (34, 78, 50), "pine": (46, 94, 56),
        "leaf_green": (76, 124, 52), "leaf_olive": (124, 138, 54),
        "leaf_yellow": (178, 158, 56), "leaf_orange": (176, 108, 46),
    }.items()}
    m_tall = g.material("sway_grass_tall", blade_texture(32, (150, 214, 92), (32, 82, 34), True, 6))
    m_short = g.material("sway_grass_short", blade_texture(16, (112, 182, 70), (40, 96, 40), False, 99))
    for m in (m_tall, m_short):  # thin blades are seen from both sides
        g.doc["materials"][m]["doubleSided"] = True
    m_plaster = g.material("plaster", plaster())
    m_beam = g.material("dark_wood", dark_wood())
    m_roof = g.material("roof_tiles", roof_tiles())
    m_rug = g.material("rug", rug(154, 102))
    m_mat = g.material("door_mat", rug(58, 32))
    m_painting = g.material("painting", landscape(51, 38))
    m_sign = g.material("inn_sign", bed_sign(44, 28))
    m_blanket = g.material("blanket", flat_noise((140, 54, 48), 0.1))
    m_linen = g.material("linen", flat_noise((226, 218, 196), 0.06))
    m_bottles = [g.material(f"bottle_{i}", flat_noise(c, 0.15)) for i, c in
                 enumerate([(70, 130, 80), (176, 120, 40), (70, 96, 160), (150, 48, 52)])]
    # Light sources look lit from inside: unlit materials keep their colour in any light.
    m_fire = g.material("fire", noise_texture((255, 150, 46), [(255, 206, 90), (236, 96, 30)], density=0.5))
    m_flame = g.material("candle_flame", flat((255, 226, 130)))
    m_glass = g.material("window_glass", flat_noise((120, 150, 196), 0.08))
    m_steel = g.material("steel", flat_noise((184, 190, 202), 0.08))
    m_gold = g.material("brass", flat_noise((206, 164, 70), 0.1))
    m_straw = g.material("straw", noise_texture((204, 172, 96), [(184, 150, 78), (222, 194, 120)], density=0.5))
    for m in (m_fire, m_flame, m_glass):
        g.doc["materials"][m]["extensions"] = {"KHR_materials_unlit": {}}
    g.doc.setdefault("extensionsUsed", []).append("KHR_materials_unlit")
    m_col = g.material("collision", Image.new("RGB", (8, 8), (255, 0, 255)))
    unit = g.mesh("col_unit_box", box((1, 1, 1)), m_col)

    def collider(name, center, size, yaw=0.0):
        g.node(f"col_{name}", unit, center, yaw, size)

    def solid(name, size, center, material, collide=True):
        g.node(name, g.mesh(f"{name}_{size}", box(size), material), center)
        if collide:
            collider(name, center, size)

    blocked = set()  # cells taken by scenery or kept clear, so trees and grass stay off them

    def take(x, z):
        blocked.add((math.floor(x), math.floor(z)))

    # ---- the board: plateau (north), river ravine, meadow (south), forest floor around
    g.node("forest_floor", g.mesh("forest_floor", plane(240, 240), m_forest_floor), (0, BASE - 0.02, 0))
    depth_n = RIVER_N - NORTH
    g.node("floor_plateau", g.mesh("plateau", box((2 * HALF_W, PLATEAU_H - BASE, depth_n)), m_rock),
           (0, (PLATEAU_H + BASE) / 2, (NORTH + RIVER_N) / 2))
    g.node("plateau_grass", g.mesh("plateau_grass", plane(2 * HALF_W, depth_n), m_grass),
           (0, PLATEAU_H + 0.004, (NORTH + RIVER_N) / 2))
    depth_s = SOUTH - RIVER_S
    g.node("floor_meadow", g.mesh("meadow", box((2 * HALF_W, -BASE, depth_s)), m_rock),
           (0, BASE / 2, (RIVER_S + SOUTH) / 2))
    g.node("meadow_grass", g.mesh("meadow_grass", plane(2 * HALF_W, depth_s), m_grass),
           (0, 0.004, (RIVER_S + SOUTH) / 2))
    river_w = RIVER_S - RIVER_N
    g.node("floor_river", g.mesh("river", box((2 * HALF_W + 0.02, RIVER_Y - BASE, river_w)), m_water),
           (0, (RIVER_Y + BASE) / 2, (RIVER_N + RIVER_S) / 2))
    # The water is deep: blocked at its own height (the bridge deck above it stays walkable).
    collider("river", (0, (BASE + RIVER_Y + 0.2) / 2, (RIVER_N + RIVER_S) / 2), (2 * HALF_W, RIVER_Y + 0.2 - BASE, river_w))

    # ---- paths: south gate -> bridge, bridge -> castle gate
    g.node("path_south", g.mesh("path_south", plane(3, SOUTH - 1 - RIVER_S), m_dirt), (CX, PATH_LIFT, (RIVER_S + SOUTH - 1) / 2))
    g.node("path_north", g.mesh("path_north", plane(3, RIVER_N + 30), m_dirt), (CX, PLATEAU_H + PATH_LIFT, (RIVER_N - 30) / 2))
    g.node("gate_yard", g.mesh("gate_yard", plane(9, 3), m_dirt), (CX, PLATEAU_H + PATH_LIFT, -28.5))
    for z in range(NORTH, SOUTH):
        for x in (-1, 0, 1):
            take(x, z)
    for x in range(-4, 5):
        for z in range(-30, -27):
            take(x, z)
    for cx, cz in [SPAWN, *WARPS, *ARRIVALS, *NPCS]:
        for dx in (-1, 0, 1):
            for dz in (-1, 0, 1):
                take(cx + dx, cz + dz)

    # ---- the bridge: a plank deck sloping from the south bank (0) up to the plateau (1.5)
    run = RIVER_S - RIVER_N
    angle = math.atan2(PLATEAU_H, run)
    deck_len, deck_t = math.hypot(run, PLATEAU_H) + 0.6, 0.25
    mid_z = (RIVER_N + RIVER_S) / 2

    def top_y(z):
        return PLATEAU_H * (RIVER_S - z) / run  # deck surface height over z

    deck = g.node("floor_bridge", g.mesh("bridge_deck", box((3.0, deck_t, deck_len)), m_planks),
                  (CX, top_y(mid_z) - deck_t / 2 * math.cos(angle), mid_z - deck_t / 2 * math.sin(angle)))
    g.doc["nodes"][deck]["rotation"] = pitch_quat(angle)
    rail = g.mesh("bridge_rail", box((0.09, 0.09, deck_len - 0.4)), m_bark)
    rail_post = g.mesh("bridge_rail_post", box((0.11, 0.62, 0.11)), m_bark)
    for side, x in enumerate((CX - 1.42, CX + 1.42)):
        node = g.node(f"bridge_rail_{side}", rail, (x, top_y(mid_z) + 0.58, mid_z))
        g.doc["nodes"][node]["rotation"] = pitch_quat(angle)
        for i, z in enumerate((-1.25, -2.4, -3.5, -4.6, -5.75)):
            g.node(f"bridge_post_{side}_{i}", rail_post, (x, top_y(z) + 0.31, z))
        for i, z in enumerate((-2.3, -4.7)):
            height = top_y(z) - deck_t - BASE
            g.node(f"bridge_pile_{side}_{i}", g.mesh(f"pile_{height:.2f}", box((0.28, height, 0.28)), m_bark),
                   (x - 0.1 * (1 if side else -1), BASE + height / 2, z))

    # ---- castle gatehouse at the north edge, on the plateau
    top = PLATEAU_H
    body = (13.0, 3.8, 3.4)
    body_c = (CX, top + body[1] / 2, -31.7)
    solid("gatehouse", body, body_c, m_castle)
    g.node("gatehouse_roof", g.mesh("gatehouse_roof", plane(body[0], body[2]), m_castle_top), (CX, top + body[1] + 0.005, body_c[2]))
    merlon = g.mesh("merlon", box((0.55, 0.5, 0.35)), m_castle)
    for i in range(11):
        x = CX - 5.9 + i * 1.18
        for z in (body_c[2] - body[2] / 2 + 0.18, body_c[2] + body[2] / 2 - 0.18):
            g.node(f"gatehouse_merlon_{i}_{z:.1f}", merlon, (x, top + body[1] + 0.25, z))
    g.node("gate_opening", g.mesh("gate_opening", box((2.4, 2.5, 0.12)), m_dark), (CX, top + 1.25, body_c[2] + body[2] / 2 + 0.01))
    g.node("gate_lintel", g.mesh("gate_lintel", box((3.0, 0.35, 0.3)), m_castle_top), (CX, top + 2.65, body_c[2] + body[2] / 2 + 0.1))

    def tower(name, x, z, radius, height, base_y, window=True):
        g.node(name, g.mesh(f"tower_{radius}_{height}", prism(radius, height), m_castle), (x, base_y, z))
        g.node(f"{name}_top", g.mesh(f"tower_top_{radius}", prism(radius + 0.18, 0.35), m_castle_top), (x, base_y + height, z))
        for k in range(8):
            a = k / 8 * math.tau
            g.node(f"{name}_merlon_{k}", merlon, (x + math.cos(a) * radius, base_y + height + 0.6, z + math.sin(a) * radius),
                   yaw_deg=-math.degrees(a))
        if window:
            g.node(f"{name}_window", g.mesh("tower_window", box((0.3, 0.6, 0.1)), m_dark),
                   (x, base_y + height * 0.62, z + radius * 0.98))
        collider(name, (x, base_y + height / 2, z), (2 * radius, height, 2 * radius))
        for cx in range(math.floor(x - radius), math.ceil(x + radius)):
            for cz in range(math.floor(z - radius), math.ceil(z + radius)):
                take(cx, cz)

    tower("tower_west", CX - 6.6, -31.4, 1.8, 5.6, top)
    tower("tower_east", CX + 6.6, -31.4, 1.8, 5.6, top)
    tower("keep", CX + 3.6, -33.2, 1.3, 7.2, top)
    tower("tower_gate_west", CX - 2.3, -29.9, 0.75, 4.4, top, window=False)
    tower("tower_gate_east", CX + 2.3, -29.9, 0.75, 4.4, top, window=False)
    for cx in range(math.floor(CX - 6.5), math.ceil(CX + 6.5)):
        for cz in range(-34, -29):
            take(cx, cz)

    # ---- the south wall with its gate
    wall_h, wall_t, wall_z = 2.6, 1.2, 33.4
    for name, x0, x1 in (("wall_west", -18.4, CX - 2.1), ("wall_east", CX + 2.1, 18.4)):
        size = (x1 - x0, wall_h, wall_t)
        solid(name, size, ((x0 + x1) / 2, wall_h / 2, wall_z), m_castle)
        g.node(f"{name}_walk", g.mesh(f"{name}_walk", plane(x1 - x0, wall_t), m_castle_top), ((x0 + x1) / 2, wall_h + 0.005, wall_z))
        steps = int((x1 - x0) / 1.18)
        for i in range(steps):
            x = x0 + 0.6 + i * 1.18
            g.node(f"{name}_merlon_{i}", merlon, (x, wall_h + 0.25, wall_z - wall_t / 2 + 0.18))
            g.node(f"{name}_merlon_out_{i}", merlon, (x, wall_h + 0.25, wall_z + wall_t / 2 - 0.18))
    tower("tower_south_gate_west", CX - 2.8, wall_z, 1.15, 3.9, 0.0)
    tower("tower_south_gate_east", CX + 2.8, wall_z, 1.15, 3.9, 0.0)
    tower("tower_south_west", -18.6, wall_z - 0.2, 1.5, 4.3, 0.0)
    tower("tower_south_east", 18.6, wall_z - 0.2, 1.5, 4.3, 0.0)
    for cx in range(-HALF_W, HALF_W):
        if not -1 <= cx <= 1:
            take(cx, 33)

    # ---- the inn (see INN_* at the top). Every part is a child of one "inn" node that turns it
    # to face the road, so the coordinates below are in the inn's own frame (front = south).
    x0, x1, z0, z1, h, th = INN_X0, INN_X1, INN_Z0, INN_Z1, INN_WALL_H, INN_WALL_T
    xm, zm = (x0 + x1) / 2, (z0 + z1) / 2
    inn_parts = []

    def inn_part(name, mesh, translation, yaw_deg=0.0, scale=(1, 1, 1)):
        inn_parts.append(g.node(name, mesh, translation, yaw_deg, scale, root=False))
        return inn_parts[-1]

    def inn_collider(name, center, size):
        inn_part(f"col_{name}", unit, center, scale=size)

    def inn_solid(name, size, center, material, collide=True):
        inn_part(name, g.mesh(f"{name}_{size}", box(size), material), center)
        if collide:
            inn_collider(name, center, size)

    # Its turned footprint (design cells x -9..-5, z 21..27) and a margin stay clear of trees.
    for cx in range(-11, -2):
        for cz in range(19, 31):
            take(cx, cz)
    # The little path from its door to the road, and the yard's across the road.
    for cx in (-3, -2, 2, 3):
        take(cx, 24)
    g.node("inn_path", g.mesh("inn_path", plane(2.5, 1), m_dirt), (-2.25, PATH_LIFT, 24.5))
    inn_part("inn_floor", g.mesh("inn_floor", plane(x1 - x0 + 2 * th, z1 - z0 + 2 * th), m_planks), (xm, 0.035, zm))
    # Walls: plaster slabs on the inner edge of the ring cells; the ring cells are blocked.
    inn_solid("inn_wall_back", (x1 - x0 + 2 * th, h, th), (xm, h / 2, z0 - th / 2), m_plaster, collide=False)
    inn_solid("inn_wall_west", (th, h, z1 - z0), (x0 - th / 2, h / 2, zm), m_plaster, collide=False)
    inn_solid("inn_wall_east", (th, h, z1 - z0), (x1 + th / 2, h / 2, zm), m_plaster, collide=False)
    left, right = INN_DOOR - (x0 - th), (x1 + th) - (INN_DOOR + 1)
    inn_solid("inn_front_wall_left", (left, h, th), (x0 - th + left / 2, h / 2, z1 + th / 2), m_plaster, collide=False)
    inn_solid("inn_front_wall_right", (right, h, th), (x1 + th - right / 2, h / 2, z1 + th / 2), m_plaster, collide=False)
    inn_solid("inn_front_lintel", (1.0, 0.5, th), (INN_DOOR + 0.5, h - 0.25, z1 + th / 2), m_plaster, collide=False)
    # One world cell thick (half a design cell), right against the floor, so you can walk up to
    # the walls from outside.
    ring = 1 / S
    inn_collider("inn_ring_north", (xm, 1.0, z0 - ring / 2), (x1 - x0 + 2 * ring, 2.0, ring))
    inn_collider("inn_ring_west", (x0 - ring / 2, 1.0, zm), (ring, 2.0, z1 - z0))
    inn_collider("inn_ring_east", (x1 + ring / 2, 1.0, zm), (ring, 2.0, z1 - z0))
    inn_collider("inn_ring_south_west", ((x0 - ring + INN_DOOR) / 2, 1.0, z1 + ring / 2), (INN_DOOR - (x0 - ring), 2.0, ring))
    inn_collider("inn_ring_south_east", ((INN_DOOR + 1 + x1 + ring) / 2, 1.0, z1 + ring / 2), (x1 + ring - (INN_DOOR + 1), 2.0, ring))
    # Timber frame: corner posts, beams along the tops, a dark wainscot inside.
    post = (th + 0.1, h + 0.05, th + 0.1)
    for name, px_, pz in (("inn_post_nw", x0 - th / 2, z0 - th / 2), ("inn_post_ne", x1 + th / 2, z0 - th / 2),
                          ("inn_front_post_sw", x0 - th / 2, z1 + th / 2), ("inn_front_post_se", x1 + th / 2, z1 + th / 2)):
        inn_solid(name, post, (px_, h / 2, pz), m_beam, collide=False)
    inn_solid("inn_beam_back", (x1 - x0 + 2 * th, 0.18, th + 0.06), (xm, h - 0.09, z0 - th / 2), m_beam, collide=False)
    inn_solid("inn_beam_west", (th + 0.06, 0.18, z1 - z0), (x0 - th / 2, h - 0.09, zm), m_beam, collide=False)
    inn_solid("inn_beam_east", (th + 0.06, 0.18, z1 - z0), (x1 + th / 2, h - 0.09, zm), m_beam, collide=False)
    inn_solid("inn_front_beam", (x1 - x0 + 2 * th, 0.18, th + 0.06), (xm, h - 0.09, z1 + th / 2), m_beam, collide=False)
    inn_solid("inn_front_beam_mid", (x1 - x0 + 2 * th, 0.14, 0.06), (xm, 1.15, z1 + th + 0.03), m_beam, collide=False)
    for side, x in (("left", INN_DOOR + 0.07), ("right", INN_DOOR + 0.93)):
        inn_solid(f"inn_front_door_post_{side}", (0.14, h - 0.5, th + 0.12), (x, (h - 0.5) / 2, z1 + th / 2), m_beam, collide=False)
    inn_solid("inn_wainscot_back", (x1 - x0, 0.8, 0.05), (xm, 0.4, z0 + 0.025), m_beam, collide=False)
    inn_solid("inn_wainscot_west", (0.05, 0.8, z1 - z0), (x0 + 0.025, 0.4, zm), m_beam, collide=False)
    inn_solid("inn_wainscot_east", (0.05, 0.8, z1 - z0), (x1 - 0.025, 0.4, zm), m_beam, collide=False)
    # Windows: two in the front, one over the beds (glass through the wall, seen from both sides).
    for i, x in enumerate((x0 + 1.2, x1 - 1.4)):
        inn_solid(f"inn_front_window_{i}", (0.8, 0.7, th + 0.04), (x, 1.65, z1 + th / 2), m_glass, collide=False)
        inn_solid(f"inn_front_window_sill_{i}", (1.0, 0.08, th + 0.2), (x, 1.27, z1 + th / 2), m_beam, collide=False)
    inn_solid("inn_window_west", (th + 0.04, 0.7, 0.8), (x0 - th / 2, 1.7, z0 + 2.0), m_glass, collide=False)
    # The sign by the door, and a mat outside it.
    inn_solid("inn_front_sign_board", (0.82, 0.56, 0.05), (INN_DOOR + 1.75, 2.0, z1 + th + 0.05), m_beam, collide=False)
    inn_part("inn_front_sign", g.mesh("inn_sign", quad_uv01(0.69, 0.44), m_sign, uv01=True), (INN_DOOR + 1.75, 1.78, z1 + th + 0.08))
    inn_part("inn_door_mat", g.mesh("inn_door_mat", floor_uv01(0.9, 0.5), m_mat, uv01=True), (INN_DOOR + 0.5, PATH_LIFT + 0.01, z1 + th + 0.4))
    # Gable roof, ridge along X, overhanging the walls.
    over = 0.35
    half_depth = (z1 - z0) / 2 + th + over
    rise = 1.5
    slope = math.atan2(rise, half_depth)
    slab = (x1 - x0 + 2 * th + 2 * over, 0.12, math.hypot(half_depth, rise))
    roof = g.mesh("inn_roof_slab", box(slab), m_roof)
    north = inn_part("inn_roof_north", roof, (xm, h + rise / 2 + 0.06, zm - half_depth / 2))
    g.doc["nodes"][north]["rotation"] = pitch_quat(-slope)
    south = inn_part("inn_roof_south", roof, (xm, h + rise / 2 + 0.06, zm + half_depth / 2))
    g.doc["nodes"][south]["rotation"] = pitch_quat(slope)
    gable_mesh = g.mesh("inn_gable", gable(z1 - z0 + 2 * th, rise, th), m_plaster)
    inn_part("inn_roof_gable_west", gable_mesh, (x0 - th / 2, h, zm))
    inn_part("inn_roof_gable_east", gable_mesh, (x1 + th / 2, h, zm))
    inn_solid("inn_roof_ridge", (slab[0], 0.16, 0.2), (xm, h + rise + 0.12, zm), m_beam, collide=False)
    inn_solid("inn_roof_chimney", (0.7, 1.6, 0.6), (-9.5, h + 1.0, z0 + 0.4), m_castle, collide=False)
    # Fireplace on the back wall, with a fire that glows on its own.
    inn_solid("inn_fireplace", (1.6, 2.3, 0.6), (-9.5, 1.15, z0 + 0.3), m_castle)
    inn_solid("inn_hearth_opening", (0.9, 0.85, 0.06), (-9.5, 0.5, z0 + 0.62), m_dark, collide=False)
    inn_solid("inn_fire", (0.62, 0.3, 0.05), (-9.5, 0.26, z0 + 0.66), m_fire, collide=False)
    inn_solid("inn_mantel", (1.9, 0.1, 0.75), (-9.5, 1.45, z0 + 0.35), m_beam, collide=False)
    inn_solid("inn_hearth_stone", (1.8, 0.06, 0.5), (-9.5, 0.06, z0 + 0.85), m_castle_top, collide=False)
    # A painting between the fireplace and the shelves.
    inn_solid("inn_painting_frame", (0.92, 0.72, 0.05), (-7.4, 1.75, z0 + 0.03), m_beam, collide=False)
    inn_part("inn_painting", g.mesh("inn_painting", quad_uv01(0.8, 0.6), m_painting, uv01=True), (-7.4, 1.45, z0 + 0.06))
    # The counter, with shelves of bottles behind it (the innkeeper stands between them).
    inn_solid("inn_counter", (2.2, 0.8, 0.5), (-6.0, 0.4, 26.6), m_planks)
    inn_solid("inn_counter_top", (2.34, 0.08, 0.62), (-6.0, 0.84, 26.6), m_beam, collide=False)
    for level, y in enumerate((1.25, 1.75)):
        inn_solid(f"inn_shelf_{level}", (2.0, 0.06, 0.32), (-5.4, y, z0 + 0.16), m_beam, collide=False)
        for i in range(6):
            x = -6.25 + i * 0.32 + rng.uniform(-0.05, 0.05)
            tall = rng.uniform(0.18, 0.3)
            bottle = g.mesh(f"bottle_{tall:.2f}", box((0.11, tall, 0.11)), rng.choice(m_bottles))
            inn_part(f"inn_bottle_{level}_{i}", bottle, (x, y + 0.03 + tall / 2, z0 + 0.16))
    # A round table with a candle, and two stools.
    inn_solid("inn_table_leg", (0.12, 0.72, 0.12), (-8.5, 0.36, 27.5), m_beam, collide=False)
    inn_part("inn_table_top", g.mesh("inn_table_top", prism(0.5, 0.06, sides=12), m_planks), (-8.5, 0.72, 27.5))
    inn_collider("inn_table", (-8.5, 0.4, 27.5), (0.9, 0.8, 0.9))
    inn_solid("inn_candle", (0.06, 0.16, 0.06), (-8.45, 0.86, 27.45), m_linen, collide=False)
    inn_solid("inn_candle_flame", (0.04, 0.07, 0.04), (-8.45, 0.975, 27.45), m_flame, collide=False)
    stool = g.mesh("inn_stool", prism(0.18, 0.45, sides=8), m_beam)
    inn_part("inn_stool_0", stool, (-9.25, 0.0, 27.95))
    inn_part("inn_stool_1", stool, (-7.75, 0.0, 27.15))
    # Two beds along the west wall.
    for i, zc in enumerate((26.0, 28.0)):
        inn_solid(f"inn_bed_frame_{i}", (0.9, 0.35, 1.8), (x0 + 0.5, 0.175, zc), m_beam, collide=False)
        inn_solid(f"inn_bed_blanket_{i}", (0.86, 0.12, 1.35), (x0 + 0.5, 0.41, zc + 0.2), m_blanket, collide=False)
        inn_solid(f"inn_bed_pillow_{i}", (0.6, 0.1, 0.3), (x0 + 0.5, 0.42, zc - 0.62), m_linen, collide=False)
        inn_solid(f"inn_bed_head_{i}", (0.9, 0.8, 0.08), (x0 + 0.5, 0.4, zc - 0.88), m_beam, collide=False)
        inn_collider(f"inn_bed_{i}", (x0 + 0.5, 0.3, zc), (0.9, 0.6, 1.8))
    # A rug, and barrels in the south-east corner.
    inn_part("inn_rug", g.mesh("inn_rug", floor_uv01(2.4, 1.6), m_rug, uv01=True), (-7.9, 0.045, 25.9))
    barrel = g.mesh("inn_barrel", prism(0.3, 0.75, sides=10), m_planks)
    for i, (x, z) in enumerate(((x1 - 0.45, z1 - 0.5), (x1 - 0.45, z1 - 1.4))):
        inn_part(f"inn_barrel_{i}", barrel, (x, 0.0, z))
        inn_collider(f"inn_barrel_{i}", (x, 0.4, z), (0.6, 0.8, 0.6))
    g.node("inn", None, INN_PLACE, yaw_deg=INN_YAW, children=inn_parts)

    # ---- the weapon yard across the road: a dirt yard, a rack of one weapon of each kind along its
    # north side (the Weapon Master stands in front of it), and two straw dummies (only for
    # show: practice is on the meadow's Drops).
    for cx in range(YARD_X0 - 1, YARD_X1 + 1):
        for cz in range(YARD_Z0 - 1, YARD_Z1 + 1):
            take(cx, cz)
    yard_w, yard_d = YARD_X1 - YARD_X0, YARD_Z1 - YARD_Z0
    g.node("yard", g.mesh("yard", plane(yard_w, yard_d), m_dirt), (YARD_X0 + yard_w / 2, PATH_LIFT, YARD_Z0 + yard_d / 2))
    g.node("yard_path", g.mesh("yard_path", plane(YARD_X0 - 2, 1), m_dirt), ((YARD_X0 + 2) / 2, PATH_LIFT, 24.5))
    rz = YARD_Z0 + 0.4
    rx0, rx1 = YARD_X0 + 1.2, YARD_X1 - 1.2
    for i, x in enumerate((rx0, rx1)):
        solid(f"rack_post_{i}", (0.12, 1.3, 0.12), (x, 0.65, rz), m_beam, collide=False)
    for i, y in enumerate((0.35, 1.1)):
        solid(f"rack_bar_{i}", (rx1 - rx0, 0.08, 0.08), ((rx0 + rx1) / 2, y, rz + 0.05), m_beam, collide=False)
    collider("rack", ((rx0 + rx1) / 2, 0.65, rz), (rx1 - rx0 + 0.2, 1.3, 0.4))
    slot = (rx1 - rx0) / 5
    # A dagger, a sword, a halberd, a rod and a bow, standing in the rack.
    x = rx0 + slot * 0.5
    solid("rack_dagger_blade", (0.06, 0.45, 0.02), (x, 0.6, rz), m_steel, collide=False)
    solid("rack_dagger_guard", (0.2, 0.04, 0.05), (x, 0.36, rz), m_gold, collide=False)
    solid("rack_dagger_grip", (0.05, 0.2, 0.05), (x, 0.24, rz), m_beam, collide=False)
    x += slot
    solid("rack_sword_blade", (0.08, 0.95, 0.02), (x, 0.95, rz), m_steel, collide=False)
    solid("rack_sword_guard", (0.3, 0.05, 0.06), (x, 0.46, rz), m_gold, collide=False)
    solid("rack_sword_grip", (0.05, 0.28, 0.05), (x, 0.3, rz), m_beam, collide=False)
    x += slot
    solid("rack_halberd_pole", (0.05, 1.8, 0.05), (x, 0.9, rz), m_beam, collide=False)
    solid("rack_halberd_axe", (0.25, 0.22, 0.03), (x + 0.12, 1.6, rz), m_steel, collide=False)
    solid("rack_halberd_spike", (0.05, 0.3, 0.03), (x, 1.92, rz), m_steel, collide=False)
    x += slot
    solid("rack_rod_pole", (0.05, 1.35, 0.05), (x, 0.68, rz), m_beam, collide=False)
    g.node("rack_rod_orb", g.mesh("rack_rod_orb", gem(0.09, 0.1, 0.1, sides=6), m_bottles[2]), (x, 1.44, rz))
    x += slot
    for i, (dy, dz_, tall) in enumerate(((0.95, -0.1, 0.5), (0.5, -0.16, 0.42), (1.4, -0.16, 0.42))):
        solid(f"rack_bow_limb_{i}", (0.05, tall, 0.05), (x, dy, rz + dz_), m_beam, collide=False)
    solid("rack_bow_string", (0.015, 1.3, 0.015), (x, 0.95, rz + 0.02), m_linen, collide=False)
    for i, zc in enumerate((YARD_Z0 + 1.6, YARD_Z0 + 3.3)):
        xc = YARD_X1 - 0.6
        solid(f"dummy_post_{i}", (0.1, 1.5, 0.1), (xc, 0.75, zc), m_bark, collide=False)
        g.node(f"dummy_body_{i}", g.mesh("dummy_body", prism(0.26, 0.7, sides=8), m_straw), (xc, 0.75, zc))
        solid(f"dummy_arms_{i}", (1.0, 0.08, 0.08), (xc, 1.25, zc), m_bark, collide=False)
        g.node(f"dummy_head_{i}", g.mesh("dummy_head", gem(0.2, 0.22, 0.2, sides=6), m_straw), (xc, 1.7, zc))
        collider(f"dummy_{i}", (xc, 0.6, zc), (0.5, 1.2, 0.5))

    # ---- hills: a wooded mound beside the castle, a smaller one west on the plateau
    def hill(name, x, z, w, d, h, base_y):
        g.node(f"floor_{name}", g.mesh(name, box((w, h, d)), m_rock), (x, base_y + h / 2, z))
        g.node(f"{name}_grass", g.mesh(f"{name}_grass", plane(w, d), m_grass), (x, base_y + h + 0.004, z))
        return base_y + h

    hill_ne_top = hill("hill_ne", 14.5, -27.0, 10, 11, 1.6, top)
    hill_w_top = hill("hill_w", -15.0, -14.0, 9, 7, 1.0, top)

    # ---- trees: pines in tiers and leafy trees in autumn colours. Sizes come in a few steps,
    # each its own mesh, so the texture keeps its 32 px per unit at every size.
    def crown_mesh(kind, s):
        if kind.startswith("pine"):
            geometry = merged([(cone(1.15 * s, 1.5 * s), (0, 0, 0)), (cone(0.9 * s, 1.3 * s), (0, 0.8 * s, 0)),
                               (cone(0.6 * s, 1.1 * s), (0, 1.5 * s, 0))])
        else:
            geometry = merged([(gem(1.0 * s, 0.9 * s, 0.9 * s), (0, 0, 0)),
                               (gem(0.75 * s, 0.7 * s, 0.7 * s), (0.45 * s, 0.7 * s, 0.2 * s)),
                               (gem(0.7 * s, 0.65 * s, 0.65 * s), (-0.4 * s, 0.55 * s, -0.3 * s))])
        return g.mesh(f"{kind}_{s}", geometry, m_leaf[kind])

    def tree(name, x, z, base_y, sizes, collide=True):
        s = nearest(rng.uniform(sizes[0], sizes[-1]), sizes)
        kind = rng.choices(["pine_dark", "pine", "leaf_green", "leaf_olive", "leaf_yellow", "leaf_orange"], [5, 4, 3, 2, 2, 1])[0]
        crown_y = 0.9 * s if kind.startswith("pine") else 1.9 * s
        crown = g.node(f"{name}_crown", crown_mesh(kind, s), (0, crown_y, 0), yaw_deg=rng.uniform(0, 72), root=False)
        trunk = g.mesh(f"trunk_{s}", box((0.3 * s, 1.2 * s, 0.3 * s)), m_bark)
        g.node(name, trunk, (x, base_y + 0.6 * s, z), children=[crown])
        if collide:
            collider(name, (x, base_y + 0.5, z), (0.55, 1.0, 0.55))
            take(x, z)

    def ground_at(x, z):
        if RIVER_N <= z < RIVER_S:
            return None  # the river
        if z < RIVER_N:
            if 9.5 <= x < 19.5 and -32.5 <= z < -21.5:
                return hill_ne_top
            if -19.5 <= x < -10.5 and -17.5 <= z < -10.5:
                return hill_w_top
            return top
        return 0.0

    def free(x, z):
        return (math.floor(x), math.floor(z)) not in blocked

    board_trees = (0.95, 1.15, 1.35)
    count = 0

    def plant(x, z):
        nonlocal count
        y = ground_at(x, z)
        if y is None or not free(x, z) or not (-HALF_W + 0.5 <= x < HALF_W - 0.5 and NORTH + 0.5 <= z < SOUTH - 0.5):
            return
        tree(f"tree_{count}", x, z, y, board_trees)
        count += 1

    # Forest bands along both sides, thinning towards the middle.
    for z in range(NORTH + 1, SOUTH - 1):
        for x in range(-HALF_W, HALF_W):
            edge = min(x + HALF_W, HALF_W - 1 - x)
            chance = {0: 0.85, 1: 0.7, 2: 0.45, 3: 0.25, 4: 0.12}.get(edge, 0.0)
            if rng.random() < chance:
                plant(x + 0.5 + rng.uniform(-0.2, 0.2), z + 0.5 + rng.uniform(-0.2, 0.2))
    # Groves and lone trees in the open, on the hills, and along the river banks.
    groves = [(-9, 22, 3, 7), (10, 14, 3, 6), (8, 26, 2, 4), (-11, 9, 2, 4), (-8, -22, 3, 6), (7, -16, 2, 4),
              (14, -27, 4, 12), (-15, -14, 3, 7), (-5, -10, 2, 3), (12, -9, 2, 3)]
    for gx, gz, spread, n in groves:
        for _ in range(n):
            plant(gx + rng.uniform(-spread, spread), gz + rng.uniform(-spread, spread))

    # ---- boulders (block their cell) and bushes (walk-through), in a few baked sizes
    def lump(prefix, material, radius, up, down, s):
        return g.mesh(f"{prefix}_{s}", gem(radius * s, up * s, down * s, sides=6), material)

    rocks = [(-6, 18), (5, 7), (-13, 3), (12, 28), (4, -12), (-10, -27), (9, -21), (-4, 2), (6, 1), (-14, -8), (15, -8)]
    for i, (x, z) in enumerate(rocks):
        y = ground_at(x + 0.5, z + 0.5)
        if y is not None and free(x + 0.5, z + 0.5):
            s = nearest(rng.uniform(0.9, 1.5), (0.9, 1.2, 1.5))
            g.node(f"boulder_{i}", lump("boulder", m_boulder, 0.6, 0.36, 0.2, s), (x + 0.5, y, z + 0.5), yaw_deg=rng.uniform(0, 72))
            collider(f"boulder_{i}", (x + 0.5, y + 0.4, z + 0.5), (0.9, 0.8, 0.9))
            take(x, z)
    # Rocks along the cliff foot and in the water break up the flat ravine walls (decor only).
    for i in range(26):
        x = rng.uniform(-HALF_W + 0.5, HALF_W - 0.5)
        if abs(x - CX) < 2.2:
            continue
        z = rng.choice([RIVER_N + rng.uniform(0.1, 0.6), RIVER_S - rng.uniform(0.1, 0.5)])
        s = nearest(rng.uniform(0.6, 1.3), (0.7, 1.0, 1.3))
        g.node(f"river_rock_{i}", lump("river_rock", m_boulder, 0.6, 0.45, 0.45, s), (x, RIVER_Y + 0.1, z), yaw_deg=rng.uniform(0, 72))
    bush_kinds = ("leaf_green", "leaf_olive", "leaf_yellow")
    for i in range(40):
        x, z = rng.uniform(-HALF_W + 1, HALF_W - 1), rng.uniform(NORTH + 1, SOUTH - 1)
        y = ground_at(x, z)
        if y is None or abs(x - CX) < 2.0 or not free(x, z):
            continue
        s = nearest(rng.uniform(0.8, 1.6), (0.8, 1.2, 1.6))
        kind = rng.choice(bush_kinds)
        g.node(f"bush_{i}", lump(f"bush_{kind}", m_leaf[kind], 0.5, 0.35, 0.1, s), (x, y + 0.04, z), yaw_deg=rng.uniform(0, 72))

    # ---- grass: tall tufts in lush patches, short ones scattered wider
    def lushness(x, z):
        return 0.5 + 0.3 * math.sin(x * 0.43 + 1.3) * math.sin(z * 0.37 - 0.7) + 0.2 * math.sin((x - z) * 0.19 + 2.1)

    def grass_floor(x, z):
        """The floor under a tuft at (x, z), or None on paths, water, scenery or near a ledge."""
        y = ground_at(x, z)
        if y is None or not free(x, z) or not (-HALF_W + 0.4 < x < HALF_W - 0.4 and NORTH + 0.4 < z < SOUTH - 0.4):
            return None
        if any(ground_at(x + dx, z + dz) != y for dx, dz in ((0.4, 0), (-0.4, 0), (0, 0.4), (0, -0.4))):
            return None
        return y

    tall, short = Tufts(), Tufts()
    for cz in range(NORTH, SOUTH):
        for cx in range(-HALF_W, HALF_W):
            lush = lushness(cx, cz)
            p_tall = max(0.0, min(0.9, (lush - 0.5) * 2.4))
            p_short = max(0.0, min(0.8, 0.2 + lush * 0.55))
            rolls = ((p_tall, tall_tuft, tall), (p_tall * 0.45, tall_tuft, tall), (p_short, short_tuft, short)) * 2
            for chance, add, tufts in rolls:
                if rng.random() < chance:
                    x, z = cx + rng.uniform(0.15, 0.85), cz + rng.uniform(0.15, 0.85)
                    y = grass_floor(x, z)
                    if y is not None:
                        add(tufts, x * S, y * S, z * S)
    tall.write(g, "grass_tall", m_tall)
    short.write(g, "grass_short", m_short)

    # ---- the forest beyond the board, for depth
    for i in range(90):
        a = i / 90 * math.tau
        rx, rz = 26 + rng.uniform(0, 14), 40 + rng.uniform(0, 12)
        tree(f"far_tree_{i}", math.cos(a) * rx, math.sin(a) * rz, BASE, (1.45, 1.75, 2.0), collide=False)

    g.write(OUT)
    print(f"wrote {OUT} ({OUT.stat().st_size // 1024} KiB, {len(g.doc['nodes'])} nodes, {count} trees on the board, "
          f"grass {tall.vertices()} + {short.vertices()} vertices in {len(tall.chunks) + len(short.chunks)} chunks)")


if __name__ == "__main__":
    if "--replace-the-new-level" not in sys.argv:
        sys.exit("Superseded: tools/levels/build.py builds this level now. Running this would overwrite its .glb.")
    main()
