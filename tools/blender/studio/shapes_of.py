"""Reads a Blender file: which pieces it holds, and each one's triangles, blocked cells and lights."""

from __future__ import annotations

import math
import re
from dataclasses import dataclass, field, replace
from pathlib import Path

import bpy
import numpy as np

import looks
from looks import Trouble

GEOMETRY = {"MESH", "CURVE", "SURFACE", "FONT", "META"}
MOST_TRIANGLES = 300_000
MANY_TRIANGLES = 30_000  # a big house of the kit has a third of that
MOST_CELLS = 120
LUMENS_PER_WATT = 683.0
MOST_LUMENS = 360_000  # the hearth in the inn, the strongest the kit has
# How much of a thing is in a walker's way: what's lower is stepped over, what's higher is passed under.
LOW, HIGH = 0.25, 1.7
ELBOW = 0.3  # half as wide as a person
SMALLEST, LARGEST = 0.05, float(MOST_CELLS)
# The second UV map of the kit's water (how it runs) and grass (how high above its root), as in tools/levels/level.py.
MOTION = "Motion"
# On a variant's collection: where it comes from (see variant.py).
VARIANT = "ro_variant"


@dataclass
class Found:
    """A piece as it is in the file."""

    name: str
    objects: list
    collection: object = None
    guide: object = None
    notes: list = field(default_factory=list)

    def note(self, text):
        if text not in self.notes:
            self.notes.append(text)


@dataclass
class Chunk:
    """Triangles with one look, in Blender's directions."""

    role: str  # "", "floor_" or "col_"
    look: looks.Look
    p: np.ndarray  # n x 3 x 3
    n: np.ndarray
    uv: np.ndarray  # n x 3 x 2
    c: np.ndarray  # n x 3 x 3
    back: bool = False  # the other side of faces that are there already
    motion: np.ndarray = None  # n x 3 x 2, see MOTION
    opens: str = ""  # what of a house you can walk into is hidden while someone is inside: "front" or "roof"


# ---------------------------------------------------------------- opening it


def open_file(file: Path, folder: Path):
    try:
        bpy.ops.wm.open_mainfile(filepath=str(file), load_ui=False, use_scripts=False)
    except RuntimeError as e:
        said = str(e)
        if re.search(r"newer|version", said, re.I):
            raise Trouble("This file was saved by a newer Blender than the one Studio uses. Install the newest Blender, and Studio finds it by itself.") from e
        raise Trouble("Blender can't read this file. It may be broken or only half copied. Open it in Blender and save it again.") from e
    # Paths written from the file's place on (`//wood.png`) were meant from where the original is.
    lost = [lib for lib in bpy.data.libraries if lib.filepath.startswith("//")]
    for lib in lost:
        lib.filepath = str(folder / lib.filepath[2:])
        try:
            lib.reload()
        except RuntimeError:
            raise Trouble(f"It uses things from another file, {Path(lib.filepath).name}, which can't be found.") from None
    for image in bpy.data.images:
        if image.filepath_raw.startswith("//") and not image.packed_file and image.library is None:
            image.filepath_raw = str(folder / image.filepath_raw[2:])


# ---------------------------------------------------------------- which pieces there are


def is_default(name):
    return re.fullmatch(r"collection([ ._]*\d+)?", name.strip().lower()) is not None


def drawn(collection):
    """A collection's objects that aren't switched off for rendering (the camera icon)."""
    if collection.hide_render or collection.get("ro_markers"):
        return []
    out = [o for o in collection.objects if not o.hide_render]
    for child in collection.children:
        out += drawn(child)
    return list(dict.fromkeys(out))


def has_shape(o):
    return o.type in GEOMETRY or o.instance_type != "NONE" or any(m.type in ("NODES", "PARTICLE_SYSTEM") for m in o.modifiers)


def is_shape(o):
    return has_shape(o) and not o.get("ro_guide_part")


def guide_in(collection):
    return next((o for o in collection.all_objects if o.get("ro_guide")), None)


def pieces_in(scene, file_name):
    """The rule: a file is a piece with the file's name; named collections are a piece each."""
    top = [c for c in scene.collection.children if not c.hide_render and not c.get("ro_markers")]
    named = [c for c in top if not is_default(c.name)]
    full = [c for c in named if any(is_shape(o) for o in drawn(c))]
    notes = []
    if full:
        out = [Found(c.name.strip(), drawn(c), c, guide_in(c)) for c in full]
        loose = [o for o in scene.collection.objects if not o.hide_render and is_shape(o)]
        beside = [c.name for c in top if is_default(c.name) and any(is_shape(o) for o in drawn(c))]
        if beside or loose:
            where = f"in \"{beside[0]}\"" if beside else "outside the collections"
            notes.append(f"What is {where} was left out. Move it into a collection with a name of its own if it should be a piece too.")
        return out, notes
    objects = list(dict.fromkeys([o for o in scene.collection.objects if not o.hide_render] + [o for c in top for o in drawn(c)]))
    if not any(is_shape(o) for o in objects):
        return [], notes
    guide = next((g for g in map(guide_in, [scene.collection]) if g), None)
    return [Found(file_name, objects, top[0] if len(top) == 1 else None, guide)], notes


def show_everything(view_layer):
    """Hidden with the eye or the screen icon doesn't matter, only the camera icon does."""

    def open_up(layer):
        layer.exclude = False
        layer.hide_viewport = False
        layer.collection.hide_viewport = False
        for child in layer.children:
            open_up(child)

    open_up(view_layer.layer_collection)
    for o in view_layer.objects:
        o.hide_viewport = False
        o.hide_set(False)
        for m in o.modifiers:
            m.show_viewport = m.show_render
    view_layer.update()


# ---------------------------------------------------------------- triangles


def read_shapes(pieces):
    """The chunks of every piece, by its place in `pieces`."""
    owner = {o.name_full: i for i, f in enumerate(pieces) for o in f.objects}
    made = [[] for _ in pieces]
    opens = {o.name_full: c["ro_opens"] for f in pieces if f.collection for c in f.collection.children_recursive if c.get("ro_opens") in ("front", "roof") for o in c.all_objects}
    known = {}
    total = [0] * len(pieces)
    depsgraph = bpy.context.evaluated_depsgraph_get()
    for inst in depsgraph.object_instances:
        obj = inst.object
        source = inst.parent.original if inst.is_instance and inst.parent else obj.original
        i = owner.get(source.name_full)
        if i is None or obj.type not in GEOMETRY or obj.original.get("ro_guide_part") or source.get("ro_guide_part"):
            continue
        if not inst.is_instance and not inst.show_self:
            continue
        found = pieces[i]
        names = (source.name.lower(), obj.original.name.lower())
        role = next((r for r in ("col_", "floor_") for n in names if n.startswith(r)), "")
        try:
            mesh = obj.to_mesh()
        except RuntimeError:
            continue
        if mesh is None:
            continue
        try:
            mesh.calc_loop_triangles()
            total[i] += len(mesh.loop_triangles)
            if total[i] > MOST_TRIANGLES:
                raise Trouble(f"\"{found.name}\" has more than {MOST_TRIANGLES:,} triangles, which is too heavy for the game. A Decimate modifier makes it lighter; {MANY_TRIANGLES:,} is a lot already.")
            chunks = chunks_of(obj, mesh, np.array(inst.matrix_world), role, found, known)
            for c in chunks:
                c.opens = opens.get(source.name_full, "")
            made[i] += chunks
        finally:
            obj.to_mesh_clear()
    for i, found in enumerate(pieces):
        if total[i] > MANY_TRIANGLES:
            found.note(f"It has {total[i]:,} triangles. Many of them on one map make the game slow; a Decimate modifier helps.")
    return made


def grab(items, name, width, kind=np.float32):
    out = np.empty(len(items) * width, kind)
    items.foreach_get(name, out)
    return out.reshape(-1, width) if width > 1 else out


def chunks_of(obj, mesh, world, role, found, known):
    count = len(mesh.loop_triangles)
    if not count:
        return []
    corners = grab(mesh.loop_triangles, "loops", 3, np.int32)
    slot = grab(mesh.loop_triangles, "material_index", 1, np.int32)
    vertex = grab(mesh.loops, "vertex_index", 1, np.int32)
    co = grab(mesh.vertices, "co", 3).astype(float)
    normals = grab(mesh.corner_normals, "vector", 3).astype(float)
    turn, move = world[:3, :3], world[:3, 3]
    flipped = np.linalg.det(turn) < 0
    if flipped:  # mirrored: its triangles would face inwards
        corners = corners[:, [0, 2, 1]]
    flat = corners.ravel()
    local = co[vertex[flat]]
    p = local @ turn.T + move
    if not np.isfinite(p).all():
        raise Trouble(f"\"{found.name}\" has a point that is nowhere (a number that isn't one) in \"{obj.name}\". Apply its scale or delete that point.")
    try:
        n = normals[flat] @ np.linalg.inv(turn)
    except np.linalg.LinAlgError:  # flattened by its scale
        n = np.zeros_like(p)
    size = np.linalg.norm(n, axis=1)
    tri = p.reshape(-1, 3, 3)
    cross = np.cross(tri[:, 1] - tri[:, 0], tri[:, 2] - tri[:, 0])
    area = np.linalg.norm(cross, axis=1)
    face = (cross / np.maximum(area, 1e-12)[:, None]).repeat(3, axis=0)
    n = np.where((size > 1e-9)[:, None], n / np.maximum(size, 1e-9)[:, None], face)

    uv_layers = {layer.name: layer for layer in mesh.uv_layers}
    active = next((layer for layer in mesh.uv_layers if layer.active_render), mesh.uv_layers.active)
    motion = mesh.uv_layers.get(MOTION)
    if motion is not None and active is not None and active.name == MOTION and len(mesh.uv_layers) > 1:
        active = next(layer for layer in mesh.uv_layers if layer.name != MOTION)
    uv_of = lambda layer: grab(layer.data, "uv", 2).astype(float)[flat] if layer and len(layer.data) else None  # noqa: E731
    low, extent = co.min(0), np.ptp(co, axis=0)
    slots = [s.material for s in obj.material_slots] or list(mesh.materials)
    out = []
    for index in np.unique(slot):
        material = slots[index] if index < len(slots) else (slots[-1] if slots else None)
        # What a col_ box looks like is never seen, so nothing is said about it.
        hidden = role == "col_"
        key = (material.name_full if material else None, id(found), hidden)
        if key not in known:
            known[key] = looks.read_look(material, (lambda words: None) if hidden else found.note)
        look = known[key]
        faces = (slot == index) & (area > 1e-10)
        if (look.unseen and not hidden) or not faces.any():
            continue
        pick = faces.repeat(3)
        paint = look.paint if look.paint.image is not None else look.holes
        uv = np.zeros((pick.sum(), 2))
        if paint is not None and paint.image is not None:
            where = paint.where
            layers = {k: uv_of(v)[pick] for k, v in uv_layers.items() if k == where.uv_map}
            uv = uv_of(active)
            local_n = np.cross(*(local.reshape(-1, 3, 3)[faces][:, k] - local.reshape(-1, 3, 3)[faces][:, 0] for k in (1, 2))).repeat(3, axis=0)
            uv = looks.place_uvs(where, paint.image, local[pick], local_n, layers, None if uv is None else uv[pick], low, extent, (p[pick], n[pick]), found.note,
                                 f"\"{material.name}\"")
        color = np.ones((pick.sum(), 3))
        if look.paint.shade:
            layer = mesh.color_attributes.get(look.paint.shade) if look.paint.shade != "*" else mesh.color_attributes.active_color
            if layer is None and not material.get("ro_kit"):
                found.note(f"\"{material.name}\" asks for vertex colours called \"{look.paint.shade}\", which \"{obj.name}\" doesn't have.")
            elif layer is not None:
                values = grab(layer.data, "color", 4)
                color = values[flat if layer.domain == "CORNER" else vertex[flat]][pick, :3]
                if material.get("ro_kit"):  # black is a face that was added and has no shade (variant.py)
                    color = np.where((color <= 0).all(1, keepdims=True), 1.0, color)
        moves = uv_of(motion)[pick].reshape(-1, 3, 2) if motion is not None and (look.sway or look.means == "water") else None
        out.append(Chunk(role, look, p[pick].reshape(-1, 3, 3), n[pick].reshape(-1, 3, 3), uv.reshape(-1, 3, 2), color.reshape(-1, 3, 3), motion=moves))
    return out


# ---------------------------------------------------------------- both sides


def weld(p):
    """Numbers for points: the same for corners at the same place."""
    _, index = np.unique(np.round(p.reshape(-1, 3), 4), axis=0, return_inverse=True)
    return index.reshape(-1, 3)


def outward(chunks):
    """Blender shows a face from both sides, the game only from the front. So a closed shape is turned
    the right way out, and anything open (a flag, a house without a floor) gets a back."""
    if not chunks:
        return []
    p = np.concatenate([c.p for c in chunks])
    index = weld(p)
    a, b = index.ravel(), index[:, [1, 2, 0]].ravel()
    base = index.max() + 1
    there, back = a.astype(np.int64) * base + b, b.astype(np.int64) * base + a
    values, counts = np.unique(there, return_counts=True)
    at = np.searchsorted(values, there)
    other = np.searchsorted(values, back).clip(0, len(values) - 1)
    # Good: every edge is walked once each way.
    good = (counts[at] == 1) & (values[other] == back) & (counts[other] == 1)
    # Which triangles hang together.
    group = np.arange(base)
    while True:
        low = np.minimum(group[a], group[b])
        new = group.copy()
        np.minimum.at(new, group[a], low)
        np.minimum.at(new, group[b], low)
        new = new[new]
        if (new == group).all():
            break
        group = new
    of = group[index[:, 0]]
    is_open = np.zeros(base, bool)
    is_open[group[a[~good]]] = True
    volume = np.zeros(base)
    np.add.at(volume, of, np.einsum("ij,ij->i", p[:, 0], np.cross(p[:, 1], p[:, 2])))
    inside_out = ~is_open & (volume < 0)
    out, start = [], 0
    for c in chunks:
        mine = of[start:start + len(c.p)]
        start += len(c.p)
        if c.look.holes is not None or c.look.sway or not c.look.two_sided:
            out.append(c)  # drawn from both sides as it is, or meant to be seen from one
            continue
        turn = inside_out[mine]
        order = np.where(turn[:, None], [0, 2, 1], [0, 1, 2])
        rows = np.arange(len(c.p))[:, None]
        sign = np.where(turn, -1.0, 1.0)[:, None, None]
        out.append(replace(c, p=c.p[rows, order], n=c.n[rows, order] * sign, uv=c.uv[rows, order], c=c.c[rows, order], motion=None))
        more = is_open[mine]
        if more.any():
            q = [0, 2, 1]
            out.append(replace(c, p=c.p[more][:, q], n=-c.n[more][:, q], uv=c.uv[more][:, q], c=c.c[more][:, q], back=True, motion=None))
    return out


# ---------------------------------------------------------------- standing and walking


def standing_place(chunks, guide):
    """The point that stands on the map: the guide's, or else the middle of where the model touches
    the ground."""
    if guide is not None:
        return np.array(guide.matrix_world.translation)
    p = np.concatenate([c.p for c in chunks]).reshape(-1, 3)
    low = p[:, 2].min()
    foot = p[p[:, 2] < low + HIGH]
    middle = (foot.min(0) + foot.max(0)) / 2
    return np.array([middle[0], middle[1], low])


def cells_of(p):
    """How many cells it takes, across and deep. A model may stick out of its cells a little."""
    foot = p[p[:, 2] < HIGH] if (p[:, 2] < HIGH).any() else p
    reach = np.abs(foot[:, :2]).max(0) * 2
    return [max(1, math.ceil(v - 0.42)) for v in reach]


def points_in_the_way(tris, step=0.12):
    """Points all over the parts of triangles that a walker would bump into."""
    out = []
    while len(tris):
        z = tris[:, :, 2]
        tris = tris[(z.max(1) > LOW) & (z.min(1) < HIGH)]
        if not len(tris):
            break
        long = np.linalg.norm(tris - np.roll(tris, 1, axis=1), axis=2).max(1) > step
        out.append(tris[~long].reshape(-1, 3))
        t = tris[long]
        ab, bc, ca = (t[:, 0] + t[:, 1]) / 2, (t[:, 1] + t[:, 2]) / 2, (t[:, 2] + t[:, 0]) / 2
        tris = np.concatenate([np.stack(k, 1) for k in ((t[:, 0], ab, ca), (ab, t[:, 1], bc), (ca, bc, t[:, 2]), (ab, bc, ca))])
    p = np.concatenate(out) if out else np.empty((0, 3))
    return p[(p[:, 2] > LOW) & (p[:, 2] < HIGH)]


def grown(grid, by):
    """Every square within `by` squares of a marked one, corners too."""
    for axis in (0, 1):
        grown_ = grid.copy()
        for k in range(1, by + 1):
            ahead = np.roll(grid, k, axis)
            behind = np.roll(grid, -k, axis)
            grown_ |= ahead | behind
        grid = grown_
    return grid


def blocked_cells(tris, cells, step=0.125):
    """Cells whose middle nobody can get to or stand on: rectangles, in game directions."""
    p = points_in_the_way(tris)
    if not len(p):
        return []
    at = np.floor(np.column_stack([p[:, 0], -p[:, 1]]) / step).astype(int)
    edge = math.ceil((ELBOW + 0.5) / step) + 1
    lo, hi = at.min(0) - edge, at.max(0) + edge + 1
    walls = np.zeros(hi - lo, bool)
    walls[tuple((at - lo).T)] = True
    # Too close to something, for somebody as wide as a person.
    near = grown(walls, round(ELBOW / step))
    outside = np.zeros_like(near)
    outside[0, :] = outside[-1, :] = outside[:, 0] = outside[:, -1] = True
    while True:  # wherever one can walk to from around it
        new = outside.copy()
        new[1:] |= outside[:-1]
        new[:-1] |= outside[1:]
        new[:, 1:] |= outside[:, :-1]
        new[:, :-1] |= outside[:, 1:]
        new &= ~near
        if (new == outside).all():
            break
        outside = new
    # The middles of cells: at whole numbers if there is an odd number of cells, and at halves if even.
    middles = [np.arange(-MOST_CELLS, MOST_CELLS + 1) + (0.0 if c % 2 else 0.5) for c in cells]
    index = [np.floor(m / step + 1e-6).astype(int) - l for m, l in zip(middles, lo)]
    fits = [(i > 0) & (i < n - 1) for i, n in zip(index, walls.shape)]
    middles, index = [m[f] for m, f in zip(middles, fits)], [i[f] for i, f in zip(index, fits)]
    todo = ~outside[np.ix_(*index)]
    out = []
    for a in range(todo.shape[0]):
        for b in range(todo.shape[1]):
            if not todo[a, b]:
                continue
            w = d = 1
            while a + w < todo.shape[0] and todo[a + w, b]:
                w += 1
            while b + d < todo.shape[1] and todo[a:a + w, b + d].all():
                d += 1
            todo[a:a + w, b:b + d] = False
            # A little less than whole cells, or a turned piece would reach into those beside it.
            out.append(dict(x=middles[0][a] + (w - 1) / 2, z=middles[1][b] + (d - 1) / 2, w=w - 0.2, d=d - 0.2))
    return out


def boxes_of(chunks):
    """What `col_` objects block: the ground each of them covers."""
    out = []
    for c in chunks:
        p = c.p.reshape(-1, 3)
        lo, hi = p.min(0), p.max(0)
        out.append(dict(x=(lo[0] + hi[0]) / 2, z=-(lo[1] + hi[1]) / 2, w=hi[0] - lo[0], d=hi[1] - lo[1]))
    return out


# ---------------------------------------------------------------- lights


def lights_of(found, origin, low, high, inside=False):
    """`inside`: instead, those that light the room of a house you can walk into."""
    out = []
    for o in found.objects:
        if o.type != "LIGHT" or o.get("ro_guide_part") or bool(o.get("ro_inside")) != inside:
            continue
        at = np.array(o.matrix_world.translation) - origin
        if o.data.type != "POINT":
            found.note(f"The light \"{o.name}\" isn't a point light, the only kind the game has, so it was left out.")
            continue
        if (at < low - 1).any() or (at > high + 1).any():
            continue  # such as the one every new Blender file has: it lights the picture, not the piece
        lumens = o.data.energy * LUMENS_PER_WATT
        if lumens > MOST_LUMENS:
            found.note(f"The light \"{o.name}\" is very strong ({o.data.energy:.0f} W); it was turned down to {MOST_LUMENS / LUMENS_PER_WATT:.0f} W. A street lamp has {60_000 / LUMENS_PER_WATT:.0f} W.")
            lumens = MOST_LUMENS
        color = np.array(o.data.color)
        out.append(dict(at=[at[0], at[2], -at[1]], color=list(looks.to_srgb(color)), intensity=round(lumens), range=reach_of(o, lumens)))
    return out


def reach_of(o, lumens):
    ro = getattr(o, "ro", None)
    if ro is not None and ro.is_property_set("lamp_range"):
        return round(ro.lamp_range, 1)
    return round(min(20.0, max(4.0, 7 * math.sqrt(lumens / 25_000))), 1)


# ---------------------------------------------------------------- all of it


def walk_mode(found):
    settings = getattr(found.collection, "ro_piece", None) if found.collection else None
    return settings.walk if settings else "AUTO"


def shape_up(found, chunks):
    """One piece's chunks with its standing place at 0, and what the catalogue says about it."""
    if not chunks:
        raise Trouble(f"\"{found.name}\" has nothing to see: its models are empty, or see-through all over.")
    solid = [c for c in chunks if c.role != "col_"]
    if not solid:
        raise Trouble(f"\"{found.name}\" has only col_ boxes, which are never seen. Add the model itself.")
    origin = standing_place(solid, found.guide)
    for c in chunks:
        c.p = c.p - origin
    p = np.concatenate([c.p for c in solid]).reshape(-1, 3)
    low, high = p.min(0), p.max(0)
    size = high - low
    if size.max() < SMALLEST:
        raise Trouble(f"\"{found.name}\" is only {size.max() * 100:.1f} cm big, too small to see. A person is 2 m tall.")
    if size.max() > LARGEST:
        raise Trouble(f"\"{found.name}\" is {size.max():.0f} m big. One cell of a map is 1 m, and a person is 2 m tall. Scale it down (S), then apply the scale (Ctrl+A).")
    if size.max() < 0.3:
        found.note(f"It is very small: {size.max():.2f} m. A person is 2 m tall.")
    if found.guide is not None:
        away = float(np.hypot(*((low + high) / 2)[:2]))
        if away > max(3.0, size[:2].max()):
            found.note(f"It stands {away:.0f} m away from its guide, so on the map it will stand that far from where you click.")
        if found.collection and found.collection.get(VARIANT):
            pass  # some of the kit's own things hang, or reach down into water
        elif low[2] > 0.3:
            found.note(f"It floats {low[2]:.1f} m above the ground of its guide.")
        elif low[2] < -0.5 and high[2] < 0.1:
            found.note("It is below the ground of its guide, so nobody will see it.")

    walk = walk_mode(found)
    if walk == "ON":
        for c in solid:
            if not c.look.sway:
                c.role = "floor_"
    floor = any(c.role == "floor_" for c in solid)
    cells = cells_of(p)
    boxes = [c for c in chunks if c.role == "col_"]
    if boxes:
        blocks = boxes_of(boxes)
    elif walk == "AUTO":
        stiff = [c.p for c in solid if not c.look.sway and c.role != "floor_"]
        blocks = blocked_cells(np.concatenate(stiff), cells) if stiff else []
    else:
        blocks = []
    to_game = lambda lo, hi: ([lo[0], lo[2], -hi[1]], [hi[0], hi[2], -lo[1]])  # noqa: E731
    small, big = to_game(low, high)
    small, big = np.floor(np.array(small) * 100 + 0.01) / 100, np.ceil(np.array(big) * 100 - 0.01) / 100
    lights, inside = (lights_of(found, origin, low, high, room) for room in (False, True))
    about = dict(size=list(big - small), min=list(small), cells=cells, blocks=blocks, floor=floor, lights=lights, inside=inside)
    return outward(solid), about
