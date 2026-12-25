"""Puts a level together in Blender: places kit pieces, blocks cells, checks that everything can be
reached, then saves the .blend and exports the .glb the game loads."""

from __future__ import annotations

import math
import sys
from pathlib import Path

import bpy
import numpy as np

import kit
import shapes
from ground import Ground, still
from paint import write_png
from shapes import Mesh, churned

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "tools" / "blender"))

import ro_level_tools  # noqa: E402
from ro_level_tools import level_io, markers  # noqa: E402

ART = ROOT / "art"
TEXTURES = ART / "textures"
ROADS = ("dirt", "cobble", "plaza", "paving")


def to_blender(p):
    """Game coordinates (Y up, north -Z) as Blender's (Z up, north +Y)."""
    p = np.asarray(p, float)
    return np.stack([p[..., 0], -p[..., 2], p[..., 1]], axis=-1)


def unlit(name):
    return name.startswith(("glow_", "fire"))


class Level:
    def __init__(self, level_id, seed, margin=8):
        self.id, self.r = level_id, np.random.default_rng(seed)
        self.ron = level_io.read(ROOT / "assets" / "levels" / level_id / f"{level_id}.level.ron")
        g = self.ron["grid"]
        self.gmin, self.gsize = g["min"], g["size"]
        self.ground = Ground(g["min"], g["size"], margin, seed)
        self.scene = bpy.data.scenes.new(level_id)
        self.scenery = bpy.data.collections.new("Scenery")
        self.scene.collection.children.link(self.scenery)
        self.colliders = bpy.data.collections.new("Collision")
        self.scenery.children.link(self.colliders)
        self.materials, self.meshes, self.counts = {}, {}, {}
        self.blocked = set()
        self.kept = set()       # cells nothing may be scattered on
        self.bare = set()       # cells without even short grass: floors of buildings
        self.pending = []       # placements waiting for the ground's height
        self.water = {}         # cells under deep water -> surface height
        # Room to stand and arrive: NPCs, warps and spawns stay clear.
        for c in [self.ron["player_spawn"], *(w["cell"] for w in self.ron["warps"]), *(n["cell"] for n in self.ron["npcs"])]:
            self.keep(c[0] - 1, c[1] - 1, c[0] + 2, c[1] + 2)

    # ---- cells
    def block(self, x0, z0, x1, z1):
        """Blocks every cell whose centre is inside a rectangle."""
        for z in range(math.floor(z0), math.ceil(z1)):
            for x in range(math.floor(x0), math.ceil(x1)):
                if x0 <= x + 0.5 <= x1 and z0 <= z + 0.5 <= z1:
                    self.blocked.add((x, z))

    def block_disc(self, cx, cz, radius):
        for z in range(math.floor(cz - radius), math.ceil(cz + radius)):
            for x in range(math.floor(cx - radius), math.ceil(cx + radius)):
                if math.hypot(x + 0.5 - cx, z + 0.5 - cz) <= radius:
                    self.blocked.add((x, z))

    def keep(self, x0, z0, x1, z1):
        for z in range(math.floor(z0), math.ceil(z1)):
            for x in range(math.floor(x0), math.ceil(x1)):
                self.kept.add((x, z))

    def inside(self, x, z, edge=0):
        return (self.gmin[0] + edge <= x < self.gmin[0] + self.gsize[0] - edge
                and self.gmin[1] + edge <= z < self.gmin[1] + self.gsize[1] - edge)

    def free(self, x, z, room=0.0):
        n = math.ceil(room)
        cx, cz = math.floor(x), math.floor(z)
        return all((cx + i, cz + j) not in self.kept and (cx + i, cz + j) not in self.blocked and (cx + i, cz + j) not in self.water
                   for i in range(-n, n + 1) for j in range(-n, n + 1))

    # ---- things
    def place(self, name, x, z, build, *args, yaw=0.0, key=None, y=None, block=None, shade=None, keep=None, sink=0.0, **kw):
        """Stands a kit piece at (x, z). Pieces with the same `key` share one mesh. `block`: a
        radius, or (width, depth) of the footprint before turning; `shade`: how far its soft
        shadow on the ground reaches."""
        n = self.counts[name] = self.counts.get(name, -1) + 1
        label = f"{name}_{n}" if n else name
        self.pending.append((label, key, build, args, kw, x, z, yaw, y, sink))
        if block is not None:
            if isinstance(block, tuple):
                w, d = block
                a = math.radians(yaw)
                ex, ez = abs(math.cos(a)) * w / 2 + abs(math.sin(a)) * d / 2, abs(math.sin(a)) * w / 2 + abs(math.cos(a)) * d / 2
                self.block(x - ex, z - ez, x + ex, z + ez)
                self.keep(x - ex - 0.5, z - ez - 0.5, x + ex + 0.5, z + ez + 0.5)
                self.ground.shade_box(x - ex, z - ez, x + ex, z + ez, shade or 1.3)
            else:
                self.block_disc(x, z, block)
                self.keep(x - block, z - block, x + block, z + block)
                self.ground.shade_disc(x, z, shade or block * 1.7 + 0.4)
        elif shade:
            self.ground.shade_disc(x, z, shade)
        if keep:
            self.keep(x - keep, z - keep, x + keep, z + keep)

    def tree(self, x, z, kind="green", size=None, variants=3, block=True):
        """One of a few ready-made trees, turned at random."""
        r = self.r
        size = size or float(r.choice([0.88, 1.0, 1.14]))
        v = int(r.integers(0, variants))
        if kind == "pine":
            args, build = (size,), kit.pine
        elif kind == "dead":
            args, build = (size,), kit.dead_tree
        else:
            args, build = (kind, size), kit.tree
        self.place(f"tree_{kind}", x, z, build, *args, key=f"tree_{kind}_{size:.2f}_{v}", yaw=float(r.uniform(0, 360)),
                   block=0.75 if block else None, shade={"dead": 1.6}.get(kind, 3.0) * size, seed=v * 17 + 5)

    # ---- grass
    def patches(self, x, z, cover=0.4, shift=0.0):
        """0..1 in patches that cover about `cover` of the ground, for tall grass and flowers.
        (Thick tall grass hides whoever stands in it, so it should read as patches.)"""
        n = 0.5 + 0.55 * float(self.ground.wobble(x * 1.6 + 40 + shift, z * 1.6 + shift))
        return float(np.clip((n - (1 - cover)) * 4, 0, 1))

    def scatter_grass(self, tall, short, flowers=None, chunk=16):
        """Tufts by chance per cell: `tall(x, z)`, `short(x, z)` and `flowers(x, z)` give how many
        to expect in a cell. Only on grass, off paths, water, walls and kept cells."""
        r = self.r
        groups = {}
        for z in range(self.gmin[1], self.gmin[1] + self.gsize[1]):
            for x in range(self.gmin[0], self.gmin[0] + self.gsize[0]):
                for name, chance in (("sway_grass_tall", tall), ("sway_grass_short", short), ("sway_flowers", flowers)):
                    if chance is None:
                        continue
                    want = float(chance(x + 0.5, z + 0.5))
                    for _ in range(int(want) + (r.random() < want % 1)):
                        px, pz = x + r.uniform(0.1, 0.9), z + r.uniform(0.1, 0.9)
                        if (x, z) in self.blocked or (x, z) in self.water or (x, z) in self.bare or (name != "sway_grass_short" and (x, z) in self.kept):
                            continue
                        if self.ground.kind_at(px, pz) not in ("grass", "lush", "dry"):
                            continue
                        c = self.ground.corners(x, z)
                        if max(c) - min(c) > 0.9:
                            continue
                        key = (name, x // chunk, z // chunk)
                        if key not in groups:
                            groups[key] = Mesh()
                        self.tuft(groups[key], name, px, self.ground.height(px, pz), pz)
        for (name, cx, cz), m in groups.items():
            self.add(f"{name}_{cx}_{cz}", m, (0, 0, 0))
        return sum(len(m.faces) for m in groups.values())

    def tuft(self, m, name, x, y, z):
        r = m.r
        if name == "sway_flowers":
            with m.at(0, y - 0.03, 0):
                kit.flower(m, x, z, int(r.integers(0, 4)), size=float(r.uniform(0.9, 1.15)))
            return
        w, h = (1.5, 1.5) if name.endswith("tall") else (1.0, 0.625)
        part = int(r.integers(0, 4))
        tw = shapes.SIZES[name][0] // 4
        k = float(r.uniform(0.85, 1.15))
        for a in (r.uniform(-28, 28), 90 + r.uniform(-28, 28)):
            with m.at(x, y - 0.03, z, a):
                m.picture(name, (0, 0, 0), w * k, h * k, part=(part * tw, 0, tw, shapes.SIZES[name][1]), sway=True,
                          normals=[(0, 1, 0.18)] * 4, shade=[0.62, 0.62, 1, 1])

    # ---- Blender data
    def material(self, name):
        if name in self.materials:
            return self.materials[name]
        file = TEXTURES / (f"{self.id}_ground.png" if name.startswith("ground_") else f"{name}.png")
        image = bpy.data.images.load(str(file), check_existing=True)
        mat = bpy.data.materials.new(name)
        if mat.node_tree is None:
            mat.use_nodes = True
        tree = mat.node_tree
        nodes, links = tree.nodes, tree.links
        nodes.clear()
        out = nodes.new("ShaderNodeOutputMaterial")
        tex = nodes.new("ShaderNodeTexImage")
        tex.image, tex.interpolation = image, "Closest"
        if unlit(name):
            # The way the glTF add-on writes "unlit": only the camera sees the glow.
            path, clear, glow, mix = (nodes.new(f"ShaderNode{n}") for n in ("LightPath", "BsdfTransparent", "Emission", "MixShader"))
            links.new(path.outputs["Is Camera Ray"], mix.inputs[0])
            links.new(clear.outputs[0], mix.inputs[1])
            links.new(glow.outputs[0], mix.inputs[2])
            links.new(tex.outputs["Color"], glow.inputs["Color"])
            links.new(mix.outputs[0], out.inputs["Surface"])
            if name.endswith("_cut"):
                see, cutoff, both = nodes.new("ShaderNodeBsdfTransparent"), nodes.new("ShaderNodeMath"), nodes.new("ShaderNodeMixShader")
                cutoff.operation = "ROUND"
                links.new(tex.outputs["Alpha"], cutoff.inputs[0])
                links.new(cutoff.outputs[0], both.inputs[0])
                links.new(see.outputs[0], both.inputs[1])
                links.new(mix.outputs[0], both.inputs[2])
                links.new(both.outputs[0], out.inputs["Surface"])
        else:
            bsdf = nodes.new("ShaderNodeBsdfPrincipled")
            bsdf.inputs["Metallic"].default_value = 0.0
            bsdf.inputs["Roughness"].default_value = 0.25 if name.startswith("water") else 1.0
            shade, mix = nodes.new("ShaderNodeVertexColor"), nodes.new("ShaderNodeMix")
            shade.layer_name = "Shade"
            mix.data_type, mix.blend_type = "RGBA", "MULTIPLY"
            mix.inputs[0].default_value = 1.0
            links.new(tex.outputs["Color"], mix.inputs[6])
            links.new(shade.outputs["Color"], mix.inputs[7])
            links.new(mix.outputs[2], bsdf.inputs["Base Color"])
            links.new(bsdf.outputs[0], out.inputs["Surface"])
            if name.endswith("_cut") or name.startswith("sway_"):
                cutoff = nodes.new("ShaderNodeMath")
                cutoff.operation = "ROUND"
                links.new(tex.outputs["Alpha"], cutoff.inputs[0])
                links.new(cutoff.outputs[0], bsdf.inputs["Alpha"])
        mat.use_backface_culling = not (name.endswith("_cut") or name.startswith("sway_"))
        self.materials[name] = mat
        return mat

    def blender_mesh(self, name, m):
        """A Blender mesh from gathered faces: corners at the same spot are joined."""
        index, verts, loops, starts, mats, slots = {}, [], [], [], [], {}
        pos = to_blender(np.concatenate([f[1] for f in m.faces]))
        keys = np.round(pos, 4)
        uvs = np.concatenate([f[2] for f in m.faces])
        cols = np.concatenate([f[3] for f in m.faces])
        nrms = to_blender(np.concatenate([f[4] for f in m.faces]))
        i, polys = 0, []
        for f in m.faces:
            poly = []
            for _ in range(len(f[1])):
                k = tuple(keys[i])
                if k not in index:
                    index[k] = len(verts)
                    verts.append(k)
                poly.append(index[k])
                i += 1
            polys.append(poly)
            mats.append(slots.setdefault(f[0], len(slots)))
        good = [k for k, poly in enumerate(polys) if len(set(poly)) == len(poly)]
        if len(good) < len(polys):
            starts = np.concatenate([[0], np.cumsum([len(p) for p in polys])])
            keep = np.concatenate([np.arange(starts[k], starts[k + 1]) for k in good])
            uvs, cols, nrms = uvs[keep], cols[keep], nrms[keep]
            polys, mats = [polys[k] for k in good], [mats[k] for k in good]
        mesh = bpy.data.meshes.new(name)
        mesh.from_pydata(verts, [], polys)
        for mat in slots:
            mesh.materials.append(self.material(mat))
        mesh.polygons.foreach_set("material_index", mats)
        mesh.polygons.foreach_set("use_smooth", [True] * len(polys))
        layer = mesh.uv_layers.new(name="UVMap")
        layer.data.foreach_set("uv", uvs.astype(np.float32).ravel())
        color = mesh.color_attributes.new("Shade", "FLOAT_COLOR", "CORNER")
        color.data.foreach_set("color", np.column_stack([np.clip(cols, 0, 1), np.ones(len(cols))]).astype(np.float32).ravel())
        if any(f[5] is not None for f in m.faces) and all(f[5] is not None for f in m.faces):
            layer = mesh.uv_layers.new(name="Motion")
            layer.data.foreach_set("uv", np.concatenate([f[5] for f in m.faces]).astype(np.float32).ravel())
        mesh.update()
        mesh.normals_split_custom_set(nrms.astype(np.float32))
        if mesh.validate(verbose=False):
            print(f"  {name}: some faces were repaired")
        return mesh

    def add(self, name, m, at=(0, 0, 0), yaw=0.0, collection=None):
        mesh = m if isinstance(m, bpy.types.Mesh) else self.blender_mesh(name, m)
        obj = bpy.data.objects.new(name, mesh)
        obj.location = to_blender(at)
        obj.rotation_euler = (0, 0, math.radians(yaw))
        (collection or self.scenery).objects.link(obj)
        return obj

    # ---- finishing
    def finish(self, tall=None, short=None, flowers=None, outer=60):
        g = self.ground
        cliffs = g.cliff_runs()
        for chain, _ in cliffs:
            for a, b in zip(chain, chain[1:]):
                if a[2] - a[3] > 0.7:
                    g.shade_box(min(a[0], b[0]), min(a[1], b[1]), max(a[0], b[0]), max(a[1], b[1]), 1.5, 0.20)
        picture = g.picture()
        write_png(TEXTURES / f"{self.id}_ground.png", picture)
        shapes.SIZES.update({n: (picture.shape[1], picture.shape[0]) for n in ("ground_grass", "ground_dirt", "ground_cobble")})
        floor = self.add("floor_ground", g.floor_mesh())
        floor.data.name = "floor_ground"
        for i, (chain, closed) in enumerate(cliffs):
            self.add(f"cliff_{i}", g.cliff_mesh(chain, closed))
        self.add("cliff_skirts", g.skirts())
        self.outer_ground(outer)
        for label, key, build, args, kw, x, z, yaw, y, sink in self.pending:
            height = g.height(x, z) if y is None else y
            seed = kw.pop("seed", None)
            if key is None or key not in self.meshes:
                m = Mesh(seed if seed is not None else abs(hash_name(label)))
                build(m, *args, **kw)
                mesh = self.blender_mesh(key or label, m)
                if key:
                    self.meshes[key] = mesh
            else:
                mesh = self.meshes[key]
            self.add(label, mesh, (x, height - sink, z), yaw)
        blades = self.scatter_grass(tall or (lambda x, z: 0), short or (lambda x, z: 0), flowers)
        self.add_colliders()
        problems = self.check()
        faces = sum(len(o.data.polygons) for o in self.scenery.all_objects if o.type == "MESH")
        print(f"{self.id}: {len(self.scenery.all_objects)} objects, {faces} faces drawn, {blades} grass cards, {len(self.materials)} materials")
        for p in problems:
            print(f"  PROBLEM {p}")
        return problems

    def outer_ground(self, reach):
        """The land beyond the painted ground: its edge carried on, shelves and all, `reach` units."""
        g = self.ground
        m = Mesh()
        x0, z0, x1, z1 = g.x0, g.z0, g.x0 + g.w, g.z0 + g.d
        up = [(0, 1, 0)] * 4

        def top(q, kind="grass"):
            m.face(kind, q, uv=[(p[0], -p[2]) for p in q], shade=0.96, normals=up)

        def runs(at):
            """Which ground reaches the edge along one cell, as (kind, from, to) with 0..1 along
            it: roads go on over the edge, as wide as they were painted there."""
            kinds = [self.ground.kind_at(*at((i + 0.5) / 8)) for i in range(8)]
            kinds = [k if k in ("dirt", "cobble") else "grass" for k in kinds]
            starts = [i for i in range(8) if i == 0 or kinds[i] != kinds[i - 1]]
            return [(kinds[i], i / 8, j / 8) for i, j in zip(starts, starts[1:] + [8])]

        def step(near, far, a, b):
            """The wall between two strips along near -> far, where their heights (near, far) differ."""
            for (ha, hb), flip in (((a, b), False), ((b, a), True)):
                if max(ha[0] - hb[0], ha[1] - hb[1]) > 0.02:
                    q = [(near[0], hb[0], near[1]), (far[0], hb[1], far[1]), (far[0], max(ha[1], hb[1]), far[1]), (near[0], max(ha[0], hb[0]), near[1])]
                    long = abs(near[0] - far[0]) + abs(near[1] - far[1])
                    uv = [(0, q[0][1]), (long, q[1][1]), (long, q[2][1]), (0, q[3][1])]
                    m.face("cliff_rock", q[::-1] if flip else q, uv=uv[::-1] if flip else uv, shade=0.75)

        for west in (True, False):
            edge, out, cx = (x0, x0 - reach, x0) if west else (x1, x1 + reach, x1 - 1)
            north, south = (0, 3) if west else (1, 2)  # the cell's corners on the edge
            for z in range(z0, z1):
                c, h = g.corners(cx, z), float(g.shelf[z - z0, cx - x0])
                inside = edge + (0.05 if west else -0.05)
                for kind, a, b in runs(lambda t, z=z, inside=inside: (inside, z + t)):
                    ha, hb = (c[north] + (c[south] - c[north]) * t for t in (a, b))
                    q = [(out, h, z + b), (edge, hb, z + b), (edge, ha, z + a), (out, h, z + a)]
                    top(q if west else [q[1], q[0], q[3], q[2]], kind)
                if z + 1 < z1:
                    d, k = g.corners(cx, z + 1), float(g.shelf[z + 1 - z0, cx - x0])
                    if west:
                        step((out, z + 1), (edge, z + 1), (h, c[south]), (k, d[north]))
                    else:
                        step((edge, z + 1), (out, z + 1), (c[south], h), (d[north], k))
        for back in (True, False):
            edge, out, cz = (z0, z0 - reach, z0) if back else (z1, z1 + reach, z1 - 1)
            west, east = (0, 1) if back else (3, 2)
            for x in range(x0, x1):
                c, h = g.corners(x, cz), float(g.shelf[cz - z0, x - x0])
                inside = edge + (0.05 if back else -0.05)
                for kind, a, b in runs(lambda t, x=x, inside=inside: (x + t, inside)):
                    ha, hb = (c[west] + (c[east] - c[west]) * t for t in (a, b))
                    q = [(x + a, ha, edge), (x + b, hb, edge), (x + b, h, out), (x + a, h, out)]
                    top(q if back else [q[3], q[2], q[1], q[0]], kind)
                if x + 1 < x1:
                    d, k = g.corners(x + 1, cz), float(g.shelf[cz - z0, x + 1 - x0])
                    if back:
                        step((x + 1, edge), (x + 1, out), (c[east], h), (d[west], k))
                    else:
                        step((x + 1, out), (x + 1, edge), (h, c[east]), (k, d[west]))
        for (xa, xb, cx) in ((x0 - reach, x0, 0), (x1, x1 + reach, -1)):
            for (za, zb, cz) in ((z0 - reach, z0, 0), (z1, z1 + reach, -1)):
                h = float(g.shelf[cz, cx])
                top([(xa, h, zb), (xb, h, zb), (xb, h, za), (xa, h, za)])
        self.add("floor_outer", m)

    def add_colliders(self):
        """The blocked cells as few boxes as possible (`col_*`, hidden in the game)."""
        left = {c for c in self.blocked | set(self.water) if self.inside(*c)}
        unit = Mesh()
        shapes.SIZES.setdefault("collision", (32, 32))
        unit.box("collision", (0, -0.5, 0), (1, 1, 1), 0.0, bottom=True)
        name = "col_unit_box"
        if not (TEXTURES / "collision.png").is_file():
            write_png(TEXTURES / "collision.png", np.full((32, 32, 4), (255, 0, 255, 255), np.uint8))
        mesh = self.blender_mesh(name, unit)
        n = 0
        while left:
            x, z = min(left, key=lambda c: (c[1], c[0]))
            w = 1
            while (x + w, z) in left:
                w += 1
            d = 1
            while all((x + i, z + d) in left for i in range(w)):
                d += 1
            hs = []
            for j in range(d):
                for i in range(w):
                    left.discard((x + i, z + j))
                    hs += self.ground.walk(x + i, z + j)
            low, high = min(hs) - 0.3, max(hs) + 2.0
            obj = self.add(f"col_{n}", mesh, (x + w / 2, (low + high) / 2, z + d / 2), collection=self.colliders)
            obj.scale = (w, d, high - low)
            obj.display_type = "WIRE"
            n += 1

    def bridge(self, name, x0, z0, x1, z1, y0, y1, along="z", **kw):
        """A plank bridge over the cells x0..x1, z0..z1. It climbs from y0 to y1 going north
        (`along` z) or east (`along` x)."""
        cx, cz = (x0 + x1) / 2, (z0 + z1) / 2
        if along == "z":
            long, wide, yaw = z1 - z0, x1 - x0, 0
            fn = lambda x, z: y0 + (y1 - y0) * (z1 - z) / long  # noqa: E731
        else:
            long, wide, yaw = x1 - x0, z1 - z0, -90
            fn = lambda x, z: y0 + (y1 - y0) * (x - x0) / long  # noqa: E731
        self.ground.deck(x0, z0, x1, z1, fn)
        self.keep(x0 - 1, z0 - 1, x1 + 1, z1 + 1)
        for z in range(z0, z1):
            for x in range(x0, x1):
                self.water.pop((x, z), None)
        self.place(name, cx, cz, kit.bridge, float(long), float(wide), y1 - y0, yaw=yaw, y=y0, **kw)
        m = Mesh()  # the walkable surface itself, just under the boards
        for i in range(long):
            if along == "z":
                a, b = z1 - i, z1 - i - 1
                q = [(x0, fn(0, a) - 0.02, a), (x1, fn(0, a) - 0.02, a), (x1, fn(0, b) - 0.02, b), (x0, fn(0, b) - 0.02, b)]
            else:
                a, b = x0 + i, x0 + i + 1
                q = [(a, fn(a, 0) - 0.02, z1), (b, fn(b, 0) - 0.02, z1), (b, fn(b, 0) - 0.02, z0), (a, fn(a, 0) - 0.02, z0)]
            m.face("planks", q, shade=0.5)
        self.add(f"floor_{name}", m)

    def lake(self, shape, name, level, where=None, flow=still, churn=None):
        """A sheet of water over a hollow in the ground (`shape`: distance to its shore). Cells
        too deep to wade are blocked. `where(x, z)` limits it to some cells. `flow(x, z)`: how the
        water runs there, (x, z) units per second; `churn(x, z)`: how much it foams, 0..1."""
        m = Mesh()
        g = self.ground
        churn = churn or (lambda x, z: 0.0)
        zz, xx = np.meshgrid(np.arange(2 * g.d + 1) / 2 + g.z0, np.arange(2 * g.w + 1) / 2 + g.x0, indexing="ij")
        far = np.broadcast_to(shape(xx, zz), xx.shape)
        near = np.minimum.reduce([far[j:2 * g.d - 1 + j:2, i:2 * g.w - 1 + i:2] for i in range(3) for j in range(3)])
        for z in range(g.z0, g.z0 + g.d):
            for x in range(g.x0, g.x0 + g.w):
                if where and not where(x + 0.5, z + 0.5):
                    continue
                if near[z - g.z0, x - g.x0] < 1.2 and min(g.corners(x, z)) < level + 0.1:
                    at = [(x, z + 1), (x + 1, z + 1), (x + 1, z), (x, z)]
                    m.face("water", [(a, level, b) for a, b in at], shade=churned([churn(*p) for p in at]), flow=[flow(*p) for p in at])
                    if sum(g.corners(x, z)) / 4 < level - 0.02 and not g.on_deck(x, z):
                        self.water[(x, z)] = level
        self.add(name, m)

    def woods(self, inside, spacing, kinds, size=None, beyond=8):
        """Fills an area nobody walks in with trees, `spacing` or more apart, up to `beyond` units
        past the painted ground."""
        g, r = self.ground, self.r
        spots = []
        w, d = g.w + 2 * beyond, g.d + 2 * beyond
        for _ in range(int(w * d / spacing ** 2 * 5)):
            x, z = r.uniform(g.x0 - beyond, g.x0 - beyond + w), r.uniform(g.z0 - beyond, g.z0 - beyond + d)
            if inside(x, z) and self.free(x, z, 1) and all(math.hypot(x - a, z - b) > spacing for a, b in spots):
                spots.append((x, z))
                self.tree(x, z, str(r.choice(kinds)), size, block=self.inside(x, z))

    def grove(self, cx, cz, spread, count, kinds, room=3.4):
        """A few trees round a point, clear of paths and each other, and not where their crowns
        would hang between the camera and a road to their north."""
        spots = getattr(self, "_grove_spots", [])
        self._grove_spots = spots
        for _ in range(count * 14):
            if count <= 0:
                break
            x, z = self.r.normal(cx, spread / 2), self.r.normal(cz, spread / 2)
            if not self.inside(x, z, 1) or not self.free(x, z, 1) or any(math.hypot(x - a, z - b) < room for a, b in spots):
                continue
            if any(self.ground.kind_at(x + i, z + j) not in ("grass", "lush", "dry") for i in (-1.2, 1.2) for j in (-1.2, 1.2)):
                continue
            if any(self.ground.kind_at(x + i, z - j) in ROADS for i in (-2, 0, 2) for j in (2.5, 4.5, 6.5, 8.5, 10.5)):
                continue
            c = self.ground.corners(math.floor(x), math.floor(z))
            if max(c) - min(c) > 0.5:
                continue
            spots.append((x, z))
            self.tree(x, z, str(self.r.choice(kinds)))
            count -= 1

    def check(self):
        """Walks the cells from the player's spawn and reports what can't be reached."""
        def level_of(c):
            h = self.floor_of(c)
            return h

        step = self.ron["max_step"]
        solid = self.blocked | set(self.water)
        spawn = tuple(self.ron["player_spawn"])
        problems = []
        if spawn in solid:
            return [f"the player's spawn {spawn} is blocked"]
        seen, todo = {spawn}, [spawn]
        while todo:
            c = todo.pop()
            for dx, dz in ((1, 0), (-1, 0), (0, 1), (0, -1)):
                q = (c[0] + dx, c[1] + dz)
                if q in seen or q in solid or not self.inside(*q):
                    continue
                if abs(level_of(q) - level_of(c)) <= step:
                    seen.add(q)
                    todo.append(q)
        for w in self.ron["warps"]:
            if tuple(w["cell"]) not in seen:
                problems.append(f"warp {w['cell']} can't be reached")
        for n in self.ron["npcs"]:
            c = tuple(n["cell"])
            if c in solid:
                problems.append(f"{n['name']} at {c} stands in something")
            elif not any((c[0] + i, c[1] + j) in seen for i in range(-2, 3) for j in range(-2, 3)):
                problems.append(f"{n['name']} at {c} can't be reached")
        for s in self.ron["spawners"]:
            cx, cz = s["center"]
            around = [(x, z) for x in range(cx - s["radius"], cx + s["radius"] + 1) for z in range(cz - s["radius"], cz + s["radius"] + 1)]
            share = sum(c in seen for c in around) / len(around)
            if share < 0.55:
                problems.append(f"only {share:.0%} of the {s['mob']} ground at {s['center']} can be walked")
        self.walkable = seen
        print(f"{self.id}: {len(seen)} of {self.gsize[0] * self.gsize[1]} cells can be walked")
        return problems

    def floor_of(self, c):
        return sum(self.ground.walk(*c)) / 4

    def save(self):
        """Adds the markers from the level file, saves art/levels/<id>.blend, exports the glb."""
        scene = self.scene
        bpy.context.window.scene = scene
        for other in list(bpy.data.scenes):
            if other != scene and not other.ro_level.level_id:
                bpy.data.scenes.remove(other)
        scene.ro_level.level_id = self.id
        bpy.context.view_layer.update()
        markers.apply_level(bpy.context, self.ron)
        blend = ART / "levels" / f"{self.id}.blend"
        blend.parent.mkdir(parents=True, exist_ok=True)
        glb = ROOT / "assets" / "levels" / self.id / f"{self.id}.glb"
        changed = markers.export_glb(bpy.context, glb)
        scene.ro_level.export_on_save = False
        bpy.context.preferences.filepaths.save_version = 0
        bpy.ops.wm.save_as_mainfile(filepath=str(blend), compress=True, relative_remap=True)
        print(f"{self.id}: {glb.name} {glb.stat().st_size // 1024} KiB{'' if changed else ' (unchanged)'}, {blend.name} {blend.stat().st_size // 1024} KiB")


def hash_name(s):
    """The same number for a name every run (Python's own hash changes)."""
    out = 7
    for ch in s:
        out = (out * 31 + ord(ch)) % 1_000_003
    return out
