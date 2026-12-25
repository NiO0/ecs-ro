"""Building meshes in the game's coordinates (1 unit = 1 cell, Y up, north = -Z).

Every surface is textured by its real size, `paint.PX` pixels to a unit, so texels are the same
size on everything. Faces also carry a shade colour (darker towards the ground and into corners)
that multiplies the texture: the soft baked light of the classic maps.
"""

from __future__ import annotations

import functools
import inspect
import math

import numpy as np

from paint import PX

SIZES: dict[str, tuple[int, int]] = {}  # texture name -> (width, height) in pixels (set by build.py)


def tone(s):
    """A shade 0 (deep shadow, violet) .. 1 (full light) as a colour to multiply with."""
    s = np.clip(np.asarray(s, dtype=float), 0.0, 1.0)[..., None]
    return np.array([0.42, 0.38, 0.50]) * (1 - s) + s


def churned(c):
    """Water's vertex colour: white where it is calm (0), without red where it churns to foam (1)."""
    c = np.clip(np.asarray(c, dtype=float), 0.0, 1.0)
    return np.stack([1 - c, np.ones_like(c), np.ones_like(c)], axis=-1)


def flow_uv(flow):
    """A flow (x, z) as UV coordinates; the glTF export turns V upside down."""
    f = np.asarray(flow, dtype=float)
    return np.column_stack([f[:, 0], 1 - f[:, 1]])


def norm(v):
    v = np.asarray(v, dtype=float)
    return v / (np.linalg.norm(v) or 1.0)


def turn(yaw):
    """Rotation about the up axis: yaw 90 turns something facing south to face east."""
    a = math.radians(yaw)
    return np.array([[math.cos(a), 0, math.sin(a)], [0, 1, 0], [-math.sin(a), 0, math.cos(a)]])


def spin(axis, degrees):
    """Rotation about any axis."""
    x, y, z = norm(axis)
    a = math.radians(degrees)
    c, s, t = math.cos(a), math.sin(a), 1 - math.cos(a)
    return np.array([[t * x * x + c, t * x * y - s * z, t * x * z + s * y],
                     [t * x * y + s * z, t * y * y + c, t * y * z - s * x],
                     [t * x * z - s * y, t * y * z + s * x, t * z * z + c]])


class Part:
    """A piece of a model with a name of its own, such as a house's door. The levels and the kit don't need it; whoever
    takes a model apart in Blender does (tools/blender/studio/variant.py). `hold`: the point it is moved and turned by,
    in the mesh's own space (None: the middle of its foot); `turn`: how what's in it is turned."""

    def __init__(self, name, hold=None, turn=None):
        self.name, self.hold, self.turn = name, hold, turn


class Face(tuple):
    """(material, points, uv, colours, normals, motion), and the `Part` it belongs to."""

    def __new__(cls, values, part=None):
        self = super().__new__(cls, values)
        self.part = part
        return self


def named(name, hold=None):
    """For a function that adds one thing to a mesh: all of its faces are a part called `name`, or what `called=` says
    in the call. `hold` gets the function's own arguments and says where to hold the part."""

    def wrap(build):
        takes = inspect.signature(build)

        @functools.wraps(build)
        def inside(m, *args, called=None, **kw):
            given = takes.bind(m, *args, **kw)
            given.apply_defaults()
            before = m.now
            m.part(called or name, hold and hold(given.arguments))
            try:
                return build(m, *args, **kw)
            finally:
                m.now = before

        return inside

    return wrap


class Mesh:
    """Faces gathered for one object. `at` moves what is added inside its `with` block."""

    def __init__(self, seed=0):
        self.faces = []
        self.r = np.random.default_rng(seed)
        self._stack = [(np.eye(3), np.zeros(3))]
        self.now = None

    # ---- names
    def part(self, name, hold=None, same=False):
        """What is added from here on belongs to a new part (or, with `same`, to the last one of that name)."""
        if same:
            old = next((f.part for f in reversed(self.faces) if f.part and f.part.name == name), None)
            if old:
                self.now = old
                return
        rot, move = self._stack[-1]
        self.now = Part(name, None if hold is None else rot @ np.asarray(hold, float) + move, rot)

    # ---- placing
    def at(self, x=0.0, y=0.0, z=0.0, yaw=0.0, rot=None):
        mesh = self

        class Placed:
            def __enter__(self):
                r0, t0 = mesh._stack[-1]
                mesh._stack.append((r0 @ (turn(yaw) if rot is None else rot), t0 + r0 @ np.array([x, y, z], float)))
                return mesh

            def __exit__(self, *_):
                mesh._stack.pop()

        return Placed()

    # ---- faces
    def face(self, material, points, uv=None, shade=0.9, normals=None, sway=None, grain=False, offset=(0.0, 0.0), up=None, flow=None):
        """A flat polygon, counter-clockwise seen from its front. Without `uv` it is textured by
        its size; `grain` turns the texture a quarter so its lines run along the first edge.
        `sway`: each corner's height above its blade's base; `flow`: how fast the water runs at
        each corner, (x, z) units per second. (Both travel in the mesh's second UV map.)"""
        p = np.asarray(points, float)
        n = np.zeros(3)
        for i in range(len(p)):
            a, b = p[i], p[(i + 1) % len(p)]
            n += np.cross(a, b)
        if np.linalg.norm(n) < 1e-9:
            return
        n = norm(n)
        if uv is None:
            if up is not None:
                v_axis = norm(np.asarray(up, float) - np.dot(up, n) * n)
                u_axis = np.cross(v_axis, n)
            elif grain:
                v_axis = norm(p[1] - p[0])
                u_axis = np.cross(v_axis, n)
            elif abs(n[1]) > 0.99:
                u_axis, v_axis = np.array([1.0, 0, 0]), np.array([0, 0, -1.0 if n[1] > 0 else 1.0])
            else:
                u_axis = norm(np.cross([0, 1, 0], n))
                v_axis = np.cross(n, u_axis)
            uv = np.stack([p @ u_axis + offset[0], p @ v_axis + offset[1]], axis=1)
        else:
            uv = np.asarray(uv, float)
        w, h = SIZES[material]
        uv = uv * PX / np.array([w, h])
        rot, move = self._stack[-1]
        shade = np.broadcast_to(np.asarray(shade, float), (len(p),)) if np.ndim(shade) < 2 else np.asarray(shade, float)
        colors = tone(shade) if shade.ndim == 1 else shade
        ns = np.broadcast_to(n, p.shape) if normals is None else np.asarray(normals, float)
        ns = ns / np.maximum(np.linalg.norm(ns, axis=1, keepdims=True), 1e-9)
        self.faces.append(Face((material, p @ rot.T + move, uv, colors, ns @ rot.T,
                                flow_uv(flow) if flow is not None else None if sway is None else np.column_stack([sway, np.zeros(len(p))])), self.now))

    def picture(self, material, center, width, height, shade=1.0, part=None, tilt=0.0, sway=False, normals=None):
        """An upright picture facing south with its bottom edge at `center`; `part` = the piece of
        the texture to show, (x, y, w, h) in pixels from its top left."""
        tw, th = SIZES[material]
        x0, y0, w, h = part or (0, 0, tw, th)
        u0, u1 = x0 / PX, (x0 + w) / PX
        v0, v1 = (th - y0 - h) / PX, (th - y0) / PX
        cx, cy, cz = center
        lean = math.sin(math.radians(tilt)) * height
        pts = [(cx - width / 2, cy, cz), (cx + width / 2, cy, cz),
               (cx + width / 2, cy + height, cz - lean), (cx - width / 2, cy + height, cz - lean)]
        self.face(material, pts, uv=[(u0, v0), (u1, v0), (u1, v1), (u0, v1)], shade=shade, normals=normals,
                  sway=[0, 0, height, height] if sway else None)

    def box(self, material, center, size, bevel=0.06, top=None, front=None, foot=0.72, head=0.92, edge=1.0, grain=None,
            bottom=False, rot=None):
        """A box standing on `center` (the middle of its underside) with worn edges that catch
        the light. `grain`: the axis (0, 1, 2) wood grain runs along. `foot`/`head`: how lit its
        sides are at the bottom and the top. `top`/`front`: other materials for those sides."""
        sx, sy, sz = (float(s) for s in size)
        b = min(bevel, sx * 0.3, sy * 0.3, sz * 0.3)
        hx, hz = sx / 2, sz / 2
        off = np.round(self.r.uniform(0, 4, 2) * PX) / PX
        rot = np.eye(3) if rot is None else rot
        move = np.asarray(center, float) + np.array([0, sy / 2, 0])

        def p(x, y, z):
            return rot @ np.array([x, y, z]) + move

        def lit(y):
            return foot + (head - foot) * (y / sy + 0.5)

        sides = [  # axis, sign, u axis, v axis
            (0, 1, 2, 1), (0, -1, 2, 1), (2, 1, 0, 1), (2, -1, 0, 1), (1, 1, 0, 2), (1, -1, 0, 2),
        ]
        half = (hx, sy / 2, hz)
        for axis, sign, ua, va in sides:
            if axis == 1 and sign < 0 and not bottom:
                continue
            mat = top if (axis == 1 and sign > 0 and top) else front if (axis == 2 and sign > 0 and front) else material
            corners = []
            for u, v in ((-1, -1), (1, -1), (1, 1), (-1, 1)):
                q = [0.0, 0.0, 0.0]
                q[axis] = sign * half[axis]
                q[ua] = u * (half[ua] - b)
                q[va] = v * (half[va] - b)
                corners.append(q)
            flip = np.dot(np.cross(np.subtract(corners[1], corners[0]), np.subtract(corners[2], corners[1])),
                          [sign if k == axis else 0 for k in range(3)]) < 0
            if flip:
                corners.reverse()
            if grain is not None and grain != axis:
                # Start at the corner whose first edge runs along the grain.
                e = np.subtract(corners[1], corners[0])
                if abs(e[grain]) < 1e-9:
                    corners = corners[1:] + corners[:1]
            self.face(mat, [p(*q) for q in corners], shade=[edge if axis == 1 and sign > 0 else lit(q[1]) for q in corners],
                      grain=grain is not None and grain != axis, offset=off)
        if b <= 0:
            return
        # Chamfers: the twelve edges, a touch brighter where they face up.
        for a0, a1 in ((0, 1), (1, 2), (0, 2)):
            along = 3 - a0 - a1
            for s0 in (-1, 1):
                for s1 in (-1, 1):
                    up = s0 if a0 == 1 else s1 if a1 == 1 else 0
                    if up < 0 and not bottom:
                        continue
                    q = []
                    for (i, j, k) in ((0, 1, -1), (0, 1, 1), (1, 0, 1), (1, 0, -1)):
                        c = [0.0, 0.0, 0.0]
                        c[a0] = s0 * (half[a0] - (0 if i == 0 else b))
                        c[a1] = s1 * (half[a1] - (0 if j == 0 else b))
                        c[along] = k * (half[along] - b)
                        q.append(c)
                    out = np.zeros(3)
                    out[a0], out[a1] = s0, s1
                    n = np.cross(np.subtract(q[1], q[0]), np.subtract(q[2], q[1]))
                    if np.dot(n, out) < 0:
                        q.reverse()
                    self.face(material if not (top and up > 0) else top, [p(*c) for c in q],
                              shade=[1.0 if up > 0 else min(1.0, lit(c[1]) + 0.08) for c in q], grain=grain == along, offset=off)

    def beam(self, material, a, b, wide=0.3, deep=None, bevel=0.04, foot=0.8, head=0.95):
        """A timber from point a to point b (their middles), grain along it."""
        a, b = np.asarray(a, float), np.asarray(b, float)
        d = b - a
        long = np.linalg.norm(d)
        y = d / long
        side = norm(np.cross(y, [0, 0, 1.0])) if abs(y[2]) < 0.99 else np.array([1.0, 0, 0])
        fwd = np.cross(side, y)
        rot = np.stack([side, y, fwd], axis=1)
        mid = (a + b) / 2
        self.box(material, mid - np.array([0, long / 2, 0]), (wide, long, deep or wide), bevel, foot=foot, head=head, grain=1,
                 rot=rot, bottom=True, edge=head)

    def lathe(self, material, profile, sides=12, center=(0, 0, 0), smooth=True, shade=None, cap=None, cap_shade=1.0, turn_by=0.0,
              wrap=None):
        """A turned shape: `profile` = (radius, height) from the bottom up."""
        cx, cy, cz = center
        angles = [2 * math.pi * i / sides + math.radians(turn_by) for i in range(sides + 1)]
        run = 0.0
        shade = shade or (lambda y, t: 0.74 + 0.2 * t)
        lo, hi = min(y for _, y in profile), max(y for _, y in profile)
        for (r0, y0), (r1, y1) in zip(profile, profile[1:]):
            slope = math.hypot(r1 - r0, y1 - y0)
            if slope < 1e-6:
                continue
            nr, ny = (y1 - y0) / slope, (r0 - r1) / slope
            around = max(r0, r1) * 2 * math.pi if wrap is None else wrap
            for i in range(sides):
                a0, a1 = angles[i], angles[i + 1]
                am = (a0 + a1) / 2

                def q(r, y, a):
                    return (cx + r * math.sin(a), cy + y, cz + r * math.cos(a))

                def n(a):
                    a = a if smooth else am
                    return (nr * math.sin(a), ny, nr * math.cos(a))

                u0, u1 = around * i / sides, around * (i + 1) / sides
                t0, t1 = ((y - lo) / max(hi - lo, 1e-6) for y in (y0, y1))
                pts = [q(r0, y0, a0), q(r0, y0, a1), q(r1, y1, a1), q(r1, y1, a0)]
                uv = [(u0, run), (u1, run), (u1, run + slope), (u0, run + slope)]
                ns, ss = [n(a0), n(a1), n(a1), n(a0)], [shade(y0, t0), shade(y0, t0), shade(y1, t1), shade(y1, t1)]
                if r1 < 1e-6:
                    pts, uv, ns, ss = pts[:3], uv[:3], ns[:3], ss[:3]
                elif r0 < 1e-6:
                    pts, uv, ns, ss = pts[1:], uv[1:], ns[1:], ss[1:]
                self.face(material, pts, uv=uv, normals=ns, shade=ss)
            run += slope
        if cap:
            r, y = profile[-1]
            self.face(cap, [(cx + r * math.sin(a), cy + y, cz + r * math.cos(a)) for a in angles[:-1]], shade=cap_shade)

    def ball(self, material, center, radius, shade, detail=1, bend=None, normal_from=None, lift=0.25, normals=None):
        """A lumpy ball (crowns, rocks): `bend(points)` reshapes the unit sphere's points. Its
        faces are flat unless they get smooth normals: pointing away from `normal_from`, or
        whatever `normals(points)` says."""
        v, f = icosphere(detail)
        p = v if bend is None else bend(v)
        c = np.asarray(center, float)
        q = p * np.asarray(radius, float) + c
        for tri in f:
            pts = q[tri]
            n = norm(np.cross(pts[1] - pts[0], pts[2] - pts[0]))
            ns = None if normals is None else normals(pts)
            if normal_from is not None:
                ns = pts - np.asarray(normal_from, float)
                ns = ns / np.linalg.norm(ns, axis=1, keepdims=True) + [0, lift, 0]
            axis = int(np.argmax(np.abs(n)))
            uv = {0: pts[:, [2, 1]], 1: pts[:, [0, 2]], 2: pts[:, [0, 1]]}[axis]
            self.face(material, pts, uv=uv, shade=shade(pts), normals=ns)

    def bounds(self):
        p = np.concatenate([f[1] for f in self.faces])
        return p.min(0), p.max(0)


def icosphere(detail):
    t = (1 + math.sqrt(5)) / 2
    v = [(-1, t, 0), (1, t, 0), (-1, -t, 0), (1, -t, 0), (0, -1, t), (0, 1, t), (0, -1, -t), (0, 1, -t),
         (t, 0, -1), (t, 0, 1), (-t, 0, -1), (-t, 0, 1)]
    v = [tuple(norm(p)) for p in v]
    f = [(0, 11, 5), (0, 5, 1), (0, 1, 7), (0, 7, 10), (0, 10, 11), (1, 5, 9), (5, 11, 4), (11, 10, 2), (10, 7, 6), (7, 1, 8),
         (3, 9, 4), (3, 4, 2), (3, 2, 6), (3, 6, 8), (3, 8, 9), (4, 9, 5), (2, 4, 11), (6, 2, 10), (8, 6, 7), (9, 8, 1)]
    for _ in range(detail):
        cache, nf = {}, []

        def mid(a, b):
            key = (min(a, b), max(a, b))
            if key not in cache:
                v.append(tuple(norm(np.add(v[a], v[b]))))
                cache[key] = len(v) - 1
            return cache[key]

        for a, b, c in f:
            ab, bc, ca = mid(a, b), mid(b, c), mid(c, a)
            nf += [(a, ab, ca), (b, bc, ab), (c, ca, bc), (ab, bc, ca)]
        f = nf
    return np.array(v), np.array(f)
