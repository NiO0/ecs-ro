"""A level's ground: its shape, and one picture painted over all of it.

The picture has the same 32 px per unit as everything else. Painting it whole, instead of laying
tiles, lets paths wander, cobbles end stone by stone, shores dampen and grass lean over every
edge, with no repeating pattern; it also carries the soft shade under trees and along walls.

Heights: each cell belongs to a flat `shelf` (0 unless raised), plus a smooth height function
shared by all. Where neighbouring cells' shelves differ there is a cliff, and its rock face is
built here too.
"""

from __future__ import annotations

import math

import numpy as np

from kit import rock
from paint import (
    COBBLE, DIRT, GRASS, GRASS_DRY, GRASS_LUSH, MUD, PX, STRAW, cells, fbm, pick, ramp, relief, rng, stamp, tidy, value_noise,
)
from shapes import Mesh, norm
from textures import TUFT_LEVELS, TUFTS, dirt_value, grass_value, stones_value

SAND = ramp("6a5a58", "806e66", "978474", "ad9a85", "c1af97", "d1c2aa", "dfd2bd", "eae0cf")
RAMPS = {"grass": GRASS, "dirt": DIRT, "mud": MUD, "cobble": COBBLE, "plaza": COBBLE, "paving": COBBLE, "soil": MUD, "sand": SAND,
         "dry": GRASS_DRY, "lush": GRASS_LUSH, "den": MUD, "straw": STRAW}
# What each kind is called as a material: the game reads footsteps from these (ground.rs).
MATERIALS = {"grass": "ground_grass", "dry": "ground_grass", "lush": "ground_grass", "dirt": "ground_dirt", "mud": "ground_dirt", "den": "ground_dirt",
             "soil": "ground_dirt", "sand": "ground_dirt", "cobble": "ground_cobble", "plaza": "ground_cobble", "paving": "ground_cobble", "straw": "ground_dirt"}


# Ramps: how steep the grassy banks beside them are, and what share of its length each end takes to get from level to its slope.
BANK = 0.9
EASE = 0.25
# A cliff that is lower than this at its end fades out there.
FADES = 0.9


def eased(t):
    """How far up a ramp is at a share of its way: straight in the middle, its foot and top ease in and out."""
    t, slope = min(max(t, 0.0), 1.0), 1 / (1 - EASE)
    if t < EASE:
        return slope * t * t / (2 * EASE)
    if t > 1 - EASE:
        return 1 - slope * (1 - t) ** 2 / (2 * EASE)
    return slope * (t - EASE / 2)


def smooth(t):
    t = np.clip(t, 0, 1)
    return t * t * (3 - 2 * t)


class Ground:
    def __init__(self, grid_min, grid_size, margin, seed):
        self.gmin, self.gsize, self.margin, self.seed = grid_min, grid_size, margin, seed
        self.x0, self.z0 = grid_min[0] - margin, grid_min[1] - margin
        self.w, self.d = grid_size[0] + 2 * margin, grid_size[1] + 2 * margin
        self.shelf = np.zeros((self.d, self.w))
        self.hills = []          # functions (x, z arrays) -> height, added up
        self.decks = []          # the same for bridges: walked on, but not part of the ground itself
        self.ramps = []          # (x0, z0, x1, z1, function): cells whose heights come from the function
        self.layers = []         # (kind, distance function, rough) in painting order
        self.shades = []         # functions (x, z) -> darkening 0..1
        self.holes = set()
        self._swells = (-1, None)  # the hills' height at every cell corner, and how many hills it holds
        r = rng(seed + 900)
        self.wob = [fbm(256, 256, c, r, 3) - 0.5 for c in (64, 20)]

    # ---- shape
    def raise_(self, x0, z0, x1, z1, height):
        self.shelf[z0 - self.z0:z1 - self.z0, x0 - self.x0:x1 - self.x0] = height

    def raise_where(self, inside, height):
        """Raises every cell whose centre `inside(x, z)` accepts."""
        for j in range(self.d):
            for i in range(self.w):
                if inside(self.x0 + i + 0.5, self.z0 + j + 0.5):
                    self.shelf[j, i] = height

    def ramp(self, x0, z0, x1, z1, fn):
        """Lets these cells climb as `fn` says, with eased ends. The ground around them comes up (or down) to it in soft banks."""
        ends = [float(fn(x, z)) for x in (x0, x1) for z in (z0, z1)]
        low, rise = min(ends), max(ends) - min(ends)
        self.ramps.append((x0, z0, x1, z1, lambda x, z: low + rise * eased((float(fn(x, z)) - low) / rise)))

    def _banked(self, x, z, height):
        """What is left of a height beside the ramps: no further from theirs than their banks reach."""
        for x0, z0, x1, z1, fn in self.ramps:
            px, pz = min(max(x, x0), x1), min(max(z, z0), z1)
            free, there = BANK * math.hypot(x - px, z - pz), fn(px, pz)
            height = min(max(height, there - free), there + free)
        return height

    def swell(self, x, z):
        return sum((np.asarray(h(x, z), float) for h in self.hills), np.zeros(np.shape(x)))

    def swell_at(self, cx, cz):
        """`swell` at a cell's corner, looked up (it is asked for over and over)."""
        if self._swells[0] != len(self.hills):
            zz, xx = np.meshgrid(np.arange(self.d + 1.0) + self.z0, np.arange(self.w + 1.0) + self.x0, indexing="ij")
            self._swells = (len(self.hills), np.asarray(self.swell(xx, zz)))
        i, j = cx - self.x0, cz - self.z0
        if 0 <= i <= self.w and 0 <= j <= self.d:
            return float(self._swells[1][j, i])
        return float(self.swell(cx, cz))

    def _ramp_at(self, cx, cz):
        for x0, z0, x1, z1, fn in reversed(self.ramps):
            if x0 <= cx < x1 and z0 <= cz < z1:
                return fn
        return None

    def corners(self, cx, cz):
        """The heights of a cell's corners: NW, NE, SE, SW."""
        pts = [(cx, cz), (cx + 1, cz), (cx + 1, cz + 1), (cx, cz + 1)]
        fn = self._ramp_at(cx, cz)
        if fn:
            return [float(fn(x, z)) + self.swell_at(x, z) for x, z in pts]
        j, i = cz - self.z0, cx - self.x0
        base = self.shelf[min(max(j, 0), self.d - 1), min(max(i, 0), self.w - 1)]
        return [self._banked(x, z, float(base)) + self.swell_at(x, z) for x, z in pts]

    def deck(self, x0, z0, x1, z1, fn):
        """A bridge over these cells: people walk at `fn(x, z)`, over whatever is below."""
        self.decks.append((x0, z0, x1, z1, fn))

    def on_deck(self, cx, cz):
        return next((fn for x0, z0, x1, z1, fn in self.decks if x0 <= cx < x1 and z0 <= cz < z1), None)

    def walk(self, cx, cz):
        """The heights people walk at on a cell's corners: a bridge's deck, or the ground."""
        fn = self.on_deck(cx, cz)
        if fn:
            return [float(fn(x, z)) for x, z in ((cx, cz), (cx + 1, cz), (cx + 1, cz + 1), (cx, cz + 1))]
        return self.corners(cx, cz)

    def height(self, x, z):
        cx, cz = math.floor(x), math.floor(z)
        h = self.corners(cx, cz)
        fx, fz = x - cx, z - cz
        return (h[0] * (1 - fx) + h[1] * fx) * (1 - fz) + (h[3] * (1 - fx) + h[2] * fx) * fz

    # ---- painting
    def paint(self, kind, distance, rough=0.35):
        """Lays `kind` where `distance(x, z)` (units, negative inside) is below zero, with an edge
        that wanders by about `rough` units."""
        self.layers.append((kind, distance, rough))

    def path(self, kind, points, width, rough=0.35):
        """A road along a smooth curve through `points`."""
        self.paint(kind, path_distance(points, width / 2), rough)

    def wobble(self, x, z):
        """Slow wandering noise, about -1..1, the same for every layer."""
        ix, iz = (np.asarray(x) * 8).astype(int), (np.asarray(z) * 8).astype(int)
        return self.wob[0][iz % 256, ix % 256] * 2.4 + self.wob[1][iz % 256, ix % 256] * 1.3

    def shade_disc(self, x, z, radius, strength=0.22):
        def f(px, pz):
            return strength * smooth(1.25 - np.hypot(px - x, (pz - z) * 1.15) / radius)

        self.shades.append((x - radius * 1.3, z - radius * 1.3, x + radius * 1.3, z + radius * 1.3, f))

    def shade_box(self, x0, z0, x1, z1, soft=1.2, strength=0.26):
        def f(px, pz):
            dx, dz = np.maximum(np.maximum(x0 - px, px - x1), 0), np.maximum(np.maximum(z0 - pz, pz - z1), 0)
            return strength * smooth(1 - np.hypot(dx, dz) / soft)

        self.shades.append((x0 - soft, z0 - soft, x1 + soft, z1 + soft, f))

    def kind_at(self, x, z):
        """The kind painted at a point (as painted, wandering edges included)."""
        out = "grass"
        for kind, distance, rough in self.layers:
            if float(distance(np.float64(x), np.float64(z))) + float(self.wobble(x, z)) * rough < 0:
                out = kind
        return out

    def picture(self):
        """The whole ground as an RGBA picture, and each texel's kind."""
        h, w = self.d * PX, self.w * PX
        r = rng(self.seed)
        zz, xx = np.meshgrid((self.z0 + (np.arange(h) + 0.5) / PX).astype(np.float32),
                             (self.x0 + (np.arange(w) + 0.5) / PX).astype(np.float32), indexing="ij")
        big = 512

        def spread(tile):
            return np.tile(tile.astype(np.float32), (h // tile.shape[0] + 1, w // tile.shape[1] + 1))[:h, :w]

        wander = self.wobble(xx, zz).astype(np.float32)
        fine = spread(value_noise(big, big, big // 3, big // 3, r) - 0.5) * 0.16
        names = ["grass"]
        v = spread(grass_value(big, big, r)) + 0.16 * (spread(fbm(big, big, 170, r, 2)) - 0.5)
        kind = np.zeros((h, w), np.uint8)
        edge, ident, ox, oy = cells(256, 256, 17, 15, r, 0.6)
        stones = {"tile": stones_value(edge, ident, r)}
        dirt = spread(dirt_value(big, big, r))
        for name, distance, rough in self.layers:
            code = len(names)
            names.append(name)
            if name in ("cobble", "paving"):
                # A stone is laid when its middle is inside, so the road ends stone by stone.
                cx, cz = xx - spread(ox) / PX, zz - spread(oy) / PX
                inside = distance(cx, cz) + self.wobble(cx, cz) * rough < 0
                value = spread(stones["tile"])
                near = distance(xx, zz) + wander * rough
                bed = (near < 0.35) & ~inside  # bare earth between the last stones
                v = np.where(bed, dirt - 0.10, v)
                dirt_code = len(names)
                names.append("dirt")
                kind = np.where(bed, dirt_code, kind).astype(np.uint8)
            elif name == "plaza":
                value, inside = self.rings(distance.center, distance.radius, xx, zz, r)
            else:
                d = distance(xx, zz) + wander * rough + fine
                inside = d < 0
                if name in ("grass", "dry", "lush"):
                    value = spread(grass_value(big, big, r)) + (0.10 if name == "dry" else -0.02)
                elif name == "soil":
                    value = 0.34 + 0.8 * (dirt - 0.6) + 0.17 * np.sin(zz * 2 * math.pi / 0.625)
                elif name == "straw":
                    value = 0.5 + 0.8 * (spread(fbm(big, big, 4, r, 2, 3.0)) - 0.5)
                elif name == "sand":
                    value = dirt * 0.8 + 0.16
                else:
                    value = dirt
                if name in ("dirt", "mud", "den", "soil", "sand"):
                    value = value - 0.10 * smooth(1 + d / 0.5)  # a worn, darker rim
            v = np.where(inside, value, v)
            kind = np.where(inside, code, kind).astype(np.uint8)
        grassy = np.isin(kind, [i for i, n in enumerate(names) if n in ("grass", "dry", "lush")])
        # Grass leans over the edges of whatever it meets, and shades it.
        bare = ~grassy
        lip = bare & np.roll(grassy, 2, 0)
        v = np.where(bare & (np.roll(grassy, 3, 0) | np.roll(grassy, 2, 1)), v - 0.13, v)
        kind_up = np.roll(kind, 2, 0)
        pick_lip = lip & (r.random((h, w)) < 0.55)
        v = np.where(pick_lip, np.roll(v, 2, 0) - 0.05, v)
        kind = np.where(pick_lip, kind_up, kind)
        ys, xs = np.nonzero(grassy & np.roll(bare, -2, 0))
        if len(ys):
            take = r.random(len(ys)) < 0.09
            for i, tuft in enumerate(TUFTS):
                part = np.nonzero(take)[0][i::len(TUFTS)]
                stamp(v, tuft, np.maximum(xs[part] - 2, 0), np.maximum(ys[part] - 3, 0), {k: s * 1.2 for k, s in TUFT_LEVELS.items()})
        # Soft shade, broken up a little so it doesn't band.
        total = np.zeros((h, w), np.float32)
        for bx0, bz0, bx1, bz1, f in self.shades:
            i0, i1 = (int(np.clip((b - self.x0) * PX, 0, w)) for b in (bx0, bx1))
            j0, j1 = (int(np.clip((b - self.z0) * PX, 0, h)) for b in (bz0, bz1))
            if i1 > i0 and j1 > j0:
                part = f(xx[j0:j1, i0:i1], zz[j0:j1, i0:i1])
                total[j0:j1, i0:i1] = 1 - (1 - total[j0:j1, i0:i1]) * (1 - part)
        v = v - total * (0.85 + 1.6 * fine)
        out = np.zeros((h, w, 4), np.uint8)
        out[..., 3] = 255
        steps = tidy(pick(v, GRASS))
        for i, name in enumerate(names):
            on = kind == i
            out[..., :3][on] = RAMPS[name][steps[on]]
        self.kinds, self.names = kind, names
        return out

    def rings(self, center, radius, xx, zz, r):
        """A round plaza: rings of set stones around `center`, with paler bands between."""
        dx, dz = xx - center[0], zz - center[1]
        d, a = np.hypot(dx, dz), np.arctan2(dz, dx)
        band = 0.62
        ring = np.floor(d / band).astype(int)
        count = np.maximum(6, np.round((ring + 0.5) * band * 2 * math.pi / 0.74)).astype(int)
        shift = (ring * 0.37) % 1.0
        pos = (a / (2 * math.pi) + 0.5) * count + shift
        num = np.floor(pos)
        fa = pos - num
        across = np.minimum(fa, 1 - fa) * ((ring + 0.5) * band * 2 * math.pi / count) * PX
        along = np.minimum(d / band - ring, 1 - (d / band - ring)) * band * PX
        rough = np.tile(fbm(256, 256, 9, r, 2) - 0.5, (xx.shape[0] // 256 + 1, xx.shape[1] // 256 + 1))[:xx.shape[0], :xx.shape[1]]
        edge = np.minimum(across, along) + 2.0 * rough
        corner = np.where((across < 3) & (along < 3), 0, edge)
        table = r.random(4096)
        ident = ((ring * 131 + num.astype(int) * 7919) % 4096).astype(int)
        lit = np.clip(corner - 1.0, 0, 3.5) / 3.5
        v = 0.55 + 0.20 * (table[ident] - 0.5) + relief(lit, 0.62) + 0.16 * rough
        pale = (ring % 5 == 4)
        v = np.where(pale, v + 0.13, v)
        v = np.where(corner < 1.0, 0.12 + 0.06 * table[ident], np.clip(v, 0.22, 0.98))
        middle = (ring + 0.5) * band
        ma = ((num + 0.5 - shift) / count - 0.5) * 2 * math.pi
        cx, cz = center[0] + middle * np.cos(ma), center[1] + middle * np.sin(ma)
        return v, middle + self.wobble(cx, cz) * 0.9 < radius

    # ---- meshes
    def floor_mesh(self):
        """The walkable surface: one square per cell, textured with the painted picture."""
        m = Mesh()
        h = np.array([[self.corners(self.x0 + i, self.z0 + j) for i in range(self.w)] for j in range(self.d)])
        kinds = [MATERIALS[n] for n in self.names]
        eps = 0.25
        zz, xx = np.meshgrid(np.arange(self.d + 1.0) + self.z0, np.arange(self.w + 1.0) + self.x0, indexing="ij")
        lean_x = (self.swell(xx + eps, zz) - self.swell(xx - eps, zz)) / (2 * eps)
        lean_z = (self.swell(xx, zz + eps) - self.swell(xx, zz - eps)) / (2 * eps)
        flat = np.array([[self.shelf[j, i]] * 4 for j in range(self.d) for i in range(self.w)]).reshape(self.d, self.w, 4)
        flat = flat + np.array([[[self.swell_at(self.x0 + i + a, self.z0 + j + b) for a, b in ((0, 0), (1, 0), (1, 1), (0, 1))] for i in range(self.w)] for j in range(self.d)])
        sloped = np.abs(h - flat).max(2) > 1e-6

        def lean(cx, cz, y):
            """Which way the ground leans at a corner, seen from a cell that is `y` high there. At ramps it is the mean of the
            cells that meet at that height, so light runs over their foot, their top and their banks without a seam."""
            i, j = cx - self.x0, cz - self.z0
            around = [(j + b, i + a) for a in (-1, 0) for b in (-1, 0) if 0 <= j + b < self.d and 0 <= i + a < self.w]
            if not any(sloped[c] for c in around):
                return lean_x[j, i], lean_z[j, i]
            sx, sz = [], []
            for b, a in around:
                nw, ne, se, sw = h[b, a]
                if abs((nw, sw, ne, se)[(i - a) * 2 + j - b] - y) < 0.05:
                    sx.append(ne - nw if j == b else se - sw)
                    sz.append(sw - nw if i == a else se - ne)
            # Half as steep as it is: the light would else fall off too much on a slope.
            return 0.5 * sum(sx) / len(sx), 0.5 * sum(sz) / len(sz)
        for j in range(self.d):
            for i in range(self.w):
                x, z = self.x0 + i, self.z0 + j
                if (x, z) in self.holes:
                    continue
                cell = self.kinds[j * PX + 8:(j + 1) * PX - 8:4, i * PX + 8:(i + 1) * PX - 8:4].ravel()
                mat = kinds[int(np.bincount(cell).argmax())]
                y = h[j, i]
                pts = [(x, y[3], z + 1), (x + 1, y[2], z + 1), (x + 1, y[1], z), (x, y[0], z)]
                uv = [(px - self.x0, self.d - (pz - self.z0)) for px, _, pz in pts]
                ns = [(-a, 1.0, -b) for a, b in (lean(px, pz, py) for px, py, pz in pts)]
                if abs(y[0] + y[2] - y[1] - y[3]) < 1e-6:
                    m.face(mat, pts, uv=uv, shade=1.0, normals=ns)
                else:
                    for tri in ((0, 1, 2), (0, 2, 3)):
                        m.face(mat, [pts[k] for k in tri], uv=[uv[k] for k in tri], shade=1.0, normals=None if ns is None else [ns[k] for k in tri])
        return m

    def skirts(self):
        """Plain rock under every edge between cells of different heights: it closes the gaps that
        are too low for a cliff, and stands behind the cliffs."""
        m = Mesh()
        for j in range(self.d):
            for i in range(self.w):
                x, z = self.x0 + i, self.z0 + j
                a = self.corners(x, z)
                for nx, nz, p, pk, q, qk, npk, nqk in ((x, z + 1, (x, z + 1), 3, (x + 1, z + 1), 2, 0, 1), (x + 1, z, (x + 1, z + 1), 2, (x + 1, z), 1, 3, 0),
                                                       (x, z - 1, (x + 1, z), 1, (x, z), 0, 2, 3), (x - 1, z, (x, z), 0, (x, z + 1), 3, 1, 2)):
                    if not (self.x0 <= nx < self.x0 + self.w and self.z0 <= nz < self.z0 + self.d):
                        continue
                    b = self.corners(nx, nz)
                    if max(a[pk] - b[npk], a[qk] - b[nqk]) < 0.02:
                        continue
                    u = p[0] + p[1]
                    lo, hi = (min(a[pk], b[npk]), min(a[qk], b[nqk])), (a[pk], a[qk])
                    m.face("cliff_rock", [(p[0], lo[0] - 0.02, p[1]), (q[0], lo[1] - 0.02, q[1]), (q[0], hi[1], q[1]), (p[0], hi[0], p[1])],
                           uv=[(u, lo[0]), (u + 1, lo[1]), (u + 1, hi[1]), (u, hi[0])], shade=0.7)
        return m

    def cliff_runs(self, least=0.7):
        """Chains of cell edges where the ground drops by more than `least`, high side on the
        left. Each is a list of (x, z, top height, bottom height) and whether it closes."""
        edges = {}
        c = {}

        def at(x, z):
            if not (self.x0 <= x < self.x0 + self.w and self.z0 <= z < self.z0 + self.d):
                return None
            if (x, z) not in c:
                c[x, z] = self.corners(x, z)
            return c[x, z]

        for j in range(self.d):
            for i in range(self.w):
                x, z = self.x0 + i, self.z0 + j
                a = at(x, z)
                # Neighbour, this cell's two corners on the shared edge (walking with this cell on
                # the left, seen from above), and the neighbour's matching corners.
                for nx, nz, (p, pk), (q, qk), (npk, nqk) in (
                    (x, z + 1, ((x, z + 1), 3), ((x + 1, z + 1), 2), (0, 1)),
                    (x + 1, z, ((x + 1, z + 1), 2), ((x + 1, z), 1), (3, 0)),
                    (x, z - 1, ((x + 1, z), 1), ((x, z), 0), (2, 3)),
                    (x - 1, z, ((x, z), 0), ((x, z + 1), 3), (1, 2)),
                ):
                    b = at(nx, nz)
                    if b is None:
                        continue
                    if max(a[pk] - b[npk], a[qk] - b[nqk]) > least:
                        edges.setdefault(p, []).append((q, a[pk], a[qk], b[npk], b[nqk]))
        runs = []
        incoming = {}
        for p, outs in edges.items():
            for q, *_ in outs:
                incoming[q] = incoming.get(q, 0) + 1
        starts = [p for p in edges if incoming.get(p, 0) == 0] + list(edges)
        for start in starts:
            while edges.get(start):
                chain, p = [], start
                while edges.get(p):
                    q, tp, tq, bp, bq = edges[p].pop(0)
                    if not chain:
                        chain.append([*p, tp, bp])
                    else:
                        chain[-1][2] = max(chain[-1][2], tp)
                        chain[-1][3] = min(chain[-1][3], bp)
                    chain.append([*q, tq, bq])
                    p = q
                    if p == start:
                        break
                closed = p == start
                if closed:
                    chain[0][2], chain[0][3] = max(chain[0][2], chain[-1][2]), min(chain[0][3], chain[-1][3])
                    chain[-1] = list(chain[0])
                if len(chain) > 3 or max(top - low for _, _, top, low in chain) > 1.2:  # lone steps are left to the skirts
                    runs.append((chain, closed))
        return runs

    def cliff_mesh(self, chain, closed, material="cliff_rock", fringe=True, bulge=0.38):
        """The rock face under one run of cliff edge: it swells out over the low ground, broken by
        ledges, with a lip of turf and hanging grass along the top."""
        m = Mesh(seed=len(chain))
        pts = np.array(chain, float)
        n = len(pts)
        d = np.diff(pts[:, :2], axis=0)
        side = np.stack([-d[:, 1], d[:, 0]], axis=1)  # to the right of the walk: the low side
        side = side / np.linalg.norm(side, axis=1, keepdims=True)
        if closed:
            out = np.stack([side[i % (n - 1)] + side[(i - 1) % (n - 1)] for i in range(n)])
        else:
            out = np.stack([side[min(i, n - 2)] + side[max(i - 1, 0)] for i in range(n)])
        out = out / np.maximum(np.linalg.norm(out, axis=1, keepdims=True), 0.75)
        # Which way is down? `side` must point at the low ground.
        run = np.concatenate([[0], np.cumsum(np.linalg.norm(d, axis=1))])

        def push(i, t):
            x, z = pts[i, 0], pts[i, 1]
            slow = float(self.wobble(x * 1.7 + 31 * t, z * 1.7 + 17 * t))
            return max(0.06, bulge * (0.75 + 0.75 * slow) * (0.55 + 0.75 * (1 - t)) + (0.22 * (1 - t) ** 3))

        levels = [1.0, 0.93, 0.62, 0.30, 0.0]
        grid = []
        for i in range(n):
            x, z, top, low = pts[i]
            col = []
            for t in levels:
                o = push(i, t) if t < 1.0 else push(i, 1.0) * 0.8
                y = low - 0.12 + (top - low + 0.12) * t - (0.05 if t == 1.0 else 0.0)
                col.append((x + out[i, 0] * o, y, z + out[i, 1] * o))
            grid.append(col)
        for i in range(n - 1):
            drop = max(pts[i, 2] - pts[i, 3], pts[i + 1, 2] - pts[i + 1, 3])
            if drop < 0.05:
                continue
            for k in range(len(levels) - 1):
                a, b = grid[i][k + 1], grid[i + 1][k + 1]
                c, e = grid[i + 1][k], grid[i][k]
                sh = [0.50 + 0.45 * levels[k + 1], 0.50 + 0.45 * levels[k + 1], 0.50 + 0.45 * levels[k], 0.50 + 0.45 * levels[k]]
                if k == 0:
                    sh = [0.80, 0.80, 0.62, 0.62]
                ns = [norm(np.array([out[q, 0], 0.12 + 0.2 * (1 - levels[k]), out[q, 1]])) for q in (i, i + 1, i + 1, i)]
                fn = norm(np.cross(np.subtract(b, a), np.subtract(c, b)))
                if np.dot(fn, [out[i, 0], 0, out[i, 1]]) < 0:
                    fn = -fn
                ns = [norm(0.45 * q + 0.55 * fn) for q in ns]
                uv = [(run[i], a[1]), (run[i + 1], b[1]), (run[i + 1], c[1]), (run[i], e[1])]
                m.face(material, [a, b, c, e], uv=uv, shade=sh, normals=ns)
            # The turf lip, painted like the ground beside it.
            p0, p1 = (pts[i, 0], pts[i, 2], pts[i, 1]), (pts[i + 1, 0], pts[i + 1, 2], pts[i + 1, 1])
            q0, q1 = grid[i][0], grid[i + 1][0]
            quad = [q0, q1, p1, p0]
            uv = [(x - self.x0, self.d - (z - self.z0)) for x, _, z in quad]
            m.face("ground_grass", quad, uv=uv, shade=[0.95, 0.95, 1, 1], normals=[(0, 1, 0.05)] * 4)
            if fringe and drop > 0.9:
                o = 0.07
                f0, f1 = (q0[0] + out[i, 0] * o, q0[1] + 0.05, q0[2] + out[i, 1] * o), (q1[0] + out[i + 1, 0] * o, q1[1] + 0.05, q1[2] + out[i + 1, 1] * o)
                l0, l1 = (f0[0] + out[i, 0] * 0.12, f0[1] - 1.0, f0[2] + out[i, 1] * 0.12), (f1[0] + out[i + 1, 0] * 0.12, f1[1] - 1.0, f1[2] + out[i + 1, 1] * 0.12)
                m.face("fringe_cut", [l0, l1, f1, f0], uv=[(run[i], 0), (run[i + 1], 0), (run[i + 1], 1), (run[i], 1)],
                       normals=[(out[i, 0] * 0.5, 0.9, out[i, 1] * 0.5)] * 4, shade=[0.85, 0.85, 1, 1])
        if not closed:
            for line in (range(n), range(n - 1, -1, -1)):
                self._end_stones(m, pts, out, line)
        return m

    def _end_stones(self, m, pts, out, line):
        """Boulders where a cliff fades into a bank: its rock begins with them instead of a thin wedge."""
        if pts[line[0], 2] - pts[line[0], 3] > FADES:
            return  # it goes on beyond the map, or stands free
        for a, b in zip(line, line[1:]):
            if pts[a, 2] - pts[a, 3] > 2 * FADES:
                return
            for t in (0.15, 0.65):
                x, z, top, low = pts[a] + (pts[b] - pts[a]) * t
                size = min(0.34 + 0.3 * (top - low), 0.8) * m.r.uniform(0.85, 1.15)
                aside = 0.2 + 0.25 * size
                with m.at(x + out[a, 0] * aside, low - 0.12 * size, z + out[a, 1] * aside, m.r.uniform(0, 360)):
                    rock(m, size, detail=1)


# ---------------------------------------------------------------- shapes to paint with


def curve(points, steps=14):
    """A smooth curve through points (Catmull-Rom)."""
    p = [np.asarray(q, float) for q in points]
    p = [2 * p[0] - p[1], *p, 2 * p[-1] - p[-2]]
    out = []
    for i in range(1, len(p) - 2):
        for k in range(steps):
            t = k / steps
            out.append(0.5 * (2 * p[i] + (p[i + 1] - p[i - 1]) * t + (2 * p[i - 1] - 5 * p[i] + 4 * p[i + 1] - p[i + 2]) * t * t
                              + (3 * p[i] - p[i - 1] - 3 * p[i + 1] + p[i + 2]) * t ** 3))
    out.append(p[-2])
    return np.array(out)


def path_distance(points, half, smooth_curve=True):
    line = curve(points) if smooth_curve and len(points) > 2 else np.asarray(points, float)
    lo, hi = line.min(0) - half - 3, line.max(0) + half + 3
    starts, runs = line[:-1], np.diff(line, axis=0)
    long2 = (runs ** 2).sum(1) + 1e-12

    def at_point(x, z):
        off = np.array([x, z]) - starts
        t = np.clip((off * runs).sum(1) / long2, 0, 1)
        return np.sqrt((((off - runs * t[:, None]) ** 2).sum(1)).min()) - half

    def f(x, z):
        if np.ndim(x) == 0 and np.ndim(z) == 0:
            return at_point(float(x), float(z)) if lo[0] < x < hi[0] and lo[1] < z < hi[1] else np.float64(9.0)
        x, z = np.asarray(x, float), np.asarray(z, float)
        best = np.full(np.broadcast(x, z).shape, 9.0)
        near = (x > lo[0]) & (x < hi[0]) & (z > lo[1]) & (z < hi[1])
        if not near.any():
            return best
        px, pz = (x[near], z[near]) if best.shape else (x, z)
        b = np.full(np.shape(px), 1e9)
        for (ax, az), (bx, bz) in zip(line, line[1:]):
            dx, dz = bx - ax, bz - az
            t = np.clip(((px - ax) * dx + (pz - az) * dz) / (dx * dx + dz * dz + 1e-12), 0, 1)
            b = np.minimum(b, np.hypot(px - ax - t * dx, pz - az - t * dz))
        if best.shape:
            best[near] = b - half
            return best
        return b - half

    return f


# ---------------------------------------------------------------- how water runs


def still(x, z):
    return (0.0, 0.0)


def current(points, half, speed, fade=0.8):
    """Water running along a curve at up to `speed` units per second: fastest in the middle, slower
    to `half` units either side, gone `fade` units beyond."""
    line = curve(points) if len(points) > 2 else np.asarray(points, float)
    runs = np.diff(line, axis=0)
    long2 = (runs ** 2).sum(1) + 1e-12

    def f(x, z):
        off = np.array([x, z]) - line[:-1]
        t = np.clip((off * runs).sum(1) / long2, 0, 1)
        d = np.sqrt(((off - runs * t[:, None]) ** 2).sum(1))
        # The directions of all the stretches nearby, so bends turn the water smoothly.
        w = np.exp(-(((d - d.min()) / 0.5) ** 2))
        way = (runs * w[:, None]).sum(0)
        near = d.min()
        v = speed * (1 - 0.45 * smooth(near / half)) * (1 - smooth((near - half) / fade))
        return tuple(way / (np.linalg.norm(way) or 1.0) * v)

    return f


def splash(cx, cz, radius, speed):
    """Water spreading out from where a fall lands."""
    def f(x, z):
        dx, dz = x - cx, z - cz
        d = math.hypot(dx, dz)
        v = speed * smooth(d / (0.3 * radius)) * (1 - smooth((d - 0.4 * radius) / (0.6 * radius))) / max(d, 1e-6)
        return (dx * v, dz * v)

    return f


def flows(*parts):
    def f(x, z):
        return tuple(np.sum([p(x, z) for p in parts], axis=0))

    return f


def disc(cx, cz, radius, stretch=1.0):
    def f(x, z):
        return np.hypot((np.asarray(x) - cx) / stretch, np.asarray(z) - cz) - radius

    f.center, f.radius = (cx, cz), radius
    return f


def rect(x0, z0, x1, z1):
    def f(x, z):
        dx, dz = np.maximum(x0 - x, x - x1), np.maximum(z0 - z, z - z1)
        return np.where((dx < 0) & (dz < 0), np.maximum(dx, dz), np.hypot(np.maximum(dx, 0), np.maximum(dz, 0)))

    return f


def union(*shapes):
    def f(x, z):
        out = shapes[0](x, z)
        for s in shapes[1:]:
            out = np.minimum(out, s(x, z))
        return out

    return f


def mound(cx, cz, radius, height, stretch=1.0):
    """A smooth round hill (or hollow, with a negative height)."""
    def f(x, z):
        return height * smooth(1 - np.hypot((np.asarray(x) - cx) / stretch, np.asarray(z) - cz) / radius)

    return f
