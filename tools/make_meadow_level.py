"""Builds assets/levels/meadow/meadow.glb: a second test level, written the way Blender's glTF
exporter would (Y up, 1 unit = 1 cell, -Z north, nearest-filtered 32 px/m textures, `floor_*`
walkable surfaces, `col_*` collision boxes next to the visible meshes). It stands in for a
Blender-made level until one exists, and exercises the level pipeline: scene loading, floor
heights (a plateau with cliffs, ramps and a raised walkway over the pond), `col_` baking
(including a box turned 45 degrees) and warps.

    python tools/make_meadow_level.py
"""
import io
import json
import math
import random
import struct
import sys
from pathlib import Path

from PIL import Image

OUT = Path(__file__).resolve().parent.parent / "assets" / "levels" / "meadow" / "meadow.glb"
TILE = 2.0  # metres per texture repeat (64 px textures at 32 px per metre)
rng = random.Random(7)


# ---------------------------------------------------------------- textures (pixel art)

def noise_texture(base, spots, size=64, density=0.35):
    img = Image.new("RGB", (size, size), base)
    px = img.load()
    for y in range(size):
        for x in range(size):
            if rng.random() < density:
                px[x, y] = rng.choice(spots)
    return img


def grass():
    img = noise_texture((84, 138, 60), [(64, 112, 48), (100, 158, 72), (54, 98, 42)], density=0.45)
    px = img.load()
    for _ in range(40):  # blades
        x, y = rng.randrange(64), rng.randrange(1, 64)
        px[x, y], px[x, y - 1] = (112, 170, 78), (124, 182, 86)
    return img


def outer_grass():
    return noise_texture((64, 104, 52), [(56, 94, 46), (72, 114, 58)])


def dirt():
    img = noise_texture((150, 118, 82), [(128, 98, 66), (170, 138, 98), (114, 88, 60)], density=0.45)
    px = img.load()
    for _ in range(18):  # pebbles
        x, y = rng.randrange(63), rng.randrange(63)
        px[x, y], px[x + 1, y] = (176, 160, 140), (120, 104, 88)
    return img


def bricks(base, mortar):
    img = Image.new("RGB", (64, 64), mortar)
    px = img.load()
    for row in range(8):
        offset = 0 if row % 2 == 0 else 8
        for col in range(-1, 4):
            x0 = col * 16 + offset
            shade = rng.randint(-14, 14)
            color = tuple(max(0, min(255, c + shade)) for c in base)
            for y in range(row * 8 + 1, row * 8 + 8):
                for x in range(x0 + 1, x0 + 16):
                    if 0 <= x < 64:
                        px[x, y] = color if rng.random() > 0.1 else tuple(c - 18 for c in color)
    return img


def hedge():
    return noise_texture((46, 92, 44), [(36, 76, 36), (58, 108, 52), (30, 64, 30)], density=0.55)


def wood():
    img = Image.new("RGB", (64, 64), (128, 88, 52))
    px = img.load()
    for y in range(64):
        for x in range(64):
            if y % 16 == 0 or x % 32 == 0:
                px[x, y] = (84, 56, 32)
            elif rng.random() < 0.25:
                px[x, y] = (116, 78, 46)
    return img


def water():
    img = noise_texture((58, 104, 156), [(66, 118, 170), (52, 94, 142)], density=0.3)
    px = img.load()
    for _ in range(14):  # ripples
        x, y = rng.randrange(56), rng.randrange(64)
        for i in range(6):
            px[x + i, y] = (150, 196, 230)
    return img


def rock():
    img = noise_texture((122, 112, 98), [(104, 96, 84), (138, 128, 112), (92, 84, 74)], density=0.5)
    px = img.load()
    for _ in range(10):  # cracks
        x, y = rng.randrange(60), rng.randrange(64)
        for i in range(4):
            px[x + i, (y + i // 2) % 64] = (70, 64, 56)
    return img


def planks():
    img = Image.new("RGB", (64, 64), (146, 104, 64))
    px = img.load()
    for y in range(64):
        for x in range(64):
            if x % 16 == 0:
                px[x, y] = (88, 60, 36)  # gaps between boards (boards run along the walkway)
            elif rng.random() < 0.2:
                px[x, y] = (128, 90, 54)
            elif (y + (x // 16) * 23) % 64 == 0:
                px[x, y] = (96, 66, 40)  # board ends
    return img


def flat(color):
    return Image.new("RGB", (8, 8), color)


# ---------------------------------------------------------------- geometry

def box(size):
    """Box centred on the origin with outward normals and UVs in metres / TILE."""
    sx, sy, sz = size
    h = (sx / 2, sy / 2, sz / 2)
    faces = [  # normal, u axis, v axis (u x v = normal)
        ((1, 0, 0), (0, 0, -1), (0, 1, 0)),
        ((-1, 0, 0), (0, 0, 1), (0, 1, 0)),
        ((0, 1, 0), (1, 0, 0), (0, 0, -1)),
        ((0, -1, 0), (1, 0, 0), (0, 0, 1)),
        ((0, 0, 1), (1, 0, 0), (0, 1, 0)),
        ((0, 0, -1), (-1, 0, 0), (0, 1, 0)),
    ]
    pos, nrm, uv, idx = [], [], [], []
    for n, u, v in faces:
        c = [n[i] * h[i] for i in range(3)]
        hu = sum(abs(u[i]) * h[i] for i in range(3))
        hv = sum(abs(v[i]) * h[i] for i in range(3))
        base = len(pos)
        for a, b in ((-1, -1), (1, -1), (1, 1), (-1, 1)):
            pos.append([c[i] + u[i] * a * hu + v[i] * b * hv for i in range(3)])
            nrm.append(list(n))
            uv.append([(a * hu + hu) / TILE, (hv - b * hv) / TILE])
        idx += [base, base + 1, base + 2, base, base + 2, base + 3]
    return pos, nrm, uv, idx


def wedge(width, length, height):
    """A ramp centred on the origin, rising from 0 at +Z to `height` at -Z (yaw it to turn)."""
    hw, hl = width / 2, length / 2
    top = [[-hw, 0, hl], [hw, 0, hl], [hw, height, -hl], [-hw, height, -hl]]
    slope = math.hypot(length, height)
    n_top = [0, length / slope, height / slope]
    pos, nrm, uv, idx = [], [], [], []

    def face(points, normal, uvs, tris):
        base = len(pos)
        pos.extend(points)
        nrm.extend([normal] * len(points))
        uv.extend(uvs)
        idx.extend(base + i for i in tris)

    face(top, n_top, [[0, slope / TILE], [width / TILE, slope / TILE], [width / TILE, 0], [0, 0]], [0, 1, 2, 0, 2, 3])
    back = [[-hw, 0, -hl], [hw, 0, -hl], [hw, height, -hl], [-hw, height, -hl]]
    face(back, [0, 0, -1], [[0, height / TILE], [width / TILE, height / TILE], [width / TILE, 0], [0, 0]], [0, 2, 1, 0, 3, 2])
    for side in (-1, 1):
        x = side * hw
        tri = [[x, 0, hl], [x, 0, -hl], [x, height, -hl]]
        tris = [0, 1, 2] if side == 1 else [0, 2, 1]
        face(tri, [side, 0, 0], [[0, height / TILE], [length / TILE, height / TILE], [length / TILE, 0]], tris)
    return pos, nrm, uv, idx


def plane(width, depth):
    hw, hd = width / 2, depth / 2
    pos = [[-hw, 0, hd], [hw, 0, hd], [hw, 0, -hd], [-hw, 0, -hd]]
    uv = [[(p[0] + hw) / TILE, (p[2] + hd) / TILE] for p in pos]
    return pos, [[0, 1, 0]] * 4, uv, [0, 1, 2, 0, 2, 3]


def octahedron(radius, height):
    top, bottom = (0, height, 0), (0, -height, 0)
    ring = [(radius, 0, 0), (0, 0, radius), (-radius, 0, 0), (0, 0, -radius)]
    pos, nrm, uv, idx = [], [], [], []
    for i in range(4):
        a, b = ring[i], ring[(i + 1) % 4]
        for tri in ((top, a, b), (bottom, b, a)):
            p0, p1, p2 = tri
            e1 = [p1[k] - p0[k] for k in range(3)]
            e2 = [p2[k] - p0[k] for k in range(3)]
            n = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]]
            centroid = [sum(p[k] for p in tri) / 3 for k in range(3)]
            if sum(n[k] * centroid[k] for k in range(3)) < 0:
                p1, p2 = p2, p1
                n = [-c for c in n]
            length = math.sqrt(sum(c * c for c in n))
            base = len(pos)
            for p, t in ((p0, (0.5, 0)), (p1, (0, 1)), (p2, (1, 1))):
                pos.append(list(p))
                nrm.append([c / length for c in n])
                uv.append(list(t))
            idx += [base, base + 1, base + 2]
    return pos, nrm, uv, idx


# ---------------------------------------------------------------- glTF writer

class Gltf:
    def __init__(self):
        self.bin = bytearray()
        self.doc = {
            "asset": {"version": "2.0", "generator": "tools/make_meadow_level.py"},
            "scene": 0,
            "scenes": [{"name": "Meadow", "nodes": []}],
            "nodes": [], "meshes": [], "materials": [], "textures": [], "images": [],
            "samplers": [{"magFilter": 9728, "minFilter": 9728, "wrapS": 10497, "wrapT": 10497}],
            "accessors": [], "bufferViews": [], "buffers": [],
        }
        self.materials = {}
        self.mesh_cache = {}

    def view(self, data, target=None):
        while len(self.bin) % 4:
            self.bin.append(0)
        view = {"buffer": 0, "byteOffset": len(self.bin), "byteLength": len(data)}
        if target:
            view["target"] = target
        self.bin += data
        self.doc["bufferViews"].append(view)
        return len(self.doc["bufferViews"]) - 1

    def accessor(self, values, kind, components):
        flat_values = [c for v in values for c in v] if components > 1 else values
        if kind == "index":
            data = struct.pack(f"<{len(values)}H", *values)
            acc = {"componentType": 5123, "type": "SCALAR", "count": len(values),
                   "bufferView": self.view(data, 34963)}
        else:
            data = struct.pack(f"<{len(flat_values)}f", *flat_values)
            acc = {"componentType": 5126, "type": {2: "VEC2", 3: "VEC3"}[components],
                   "count": len(values), "bufferView": self.view(data, 34962)}
            if kind == "position":
                acc["min"] = [min(v[i] for v in values) for i in range(3)]
                acc["max"] = [max(v[i] for v in values) for i in range(3)]
        self.doc["accessors"].append(acc)
        return len(self.doc["accessors"]) - 1

    def material(self, name, image, roughness=0.95, tint=(1, 1, 1, 1)):
        if name in self.materials:
            return self.materials[name]
        png = io.BytesIO()
        image.save(png, "PNG")
        self.doc["images"].append({"bufferView": self.view(png.getvalue()), "mimeType": "image/png", "name": name})
        self.doc["textures"].append({"sampler": 0, "source": len(self.doc["images"]) - 1})
        self.doc["materials"].append({
            "name": name,
            "pbrMetallicRoughness": {
                "baseColorTexture": {"index": len(self.doc["textures"]) - 1},
                "baseColorFactor": list(tint),
                "metallicFactor": 0.0,
                "roughnessFactor": roughness,
            },
        })
        self.materials[name] = len(self.doc["materials"]) - 1
        return self.materials[name]

    def mesh(self, key, geometry, material):
        if key in self.mesh_cache:
            return self.mesh_cache[key]
        pos, nrm, uv, idx = geometry
        primitive = {
            "attributes": {
                "POSITION": self.accessor(pos, "position", 3),
                "NORMAL": self.accessor(nrm, "normal", 3),
                "TEXCOORD_0": self.accessor(uv, "uv", 2),
            },
            "indices": self.accessor(idx, "index", 1),
            "material": material,
        }
        self.doc["meshes"].append({"name": key, "primitives": [primitive]})
        self.mesh_cache[key] = len(self.doc["meshes"]) - 1
        return self.mesh_cache[key]

    def node(self, name, mesh=None, translation=(0, 0, 0), yaw_deg=0.0, scale=(1, 1, 1), children=None, root=True):
        node = {"name": name, "translation": list(translation)}
        if mesh is not None:
            node["mesh"] = mesh
        if yaw_deg:
            half = math.radians(yaw_deg) / 2
            node["rotation"] = [0.0, math.sin(half), 0.0, math.cos(half)]
        if scale != (1, 1, 1):
            node["scale"] = list(scale)
        if children:
            node["children"] = children
        self.doc["nodes"].append(node)
        index = len(self.doc["nodes"]) - 1
        if root:
            self.doc["scenes"][0]["nodes"].append(index)
        return index

    def write(self, path):
        while len(self.bin) % 4:
            self.bin.append(0)
        self.doc["buffers"].append({"byteLength": len(self.bin)})
        text = json.dumps(self.doc, separators=(",", ":")).encode()
        text += b" " * (-len(text) % 4)
        total = 12 + 8 + len(text) + 8 + len(self.bin)
        out = struct.pack("<III", 0x46546C67, 2, total)
        out += struct.pack("<I4s", len(text), b"JSON") + text
        out += struct.pack("<I4s", len(self.bin), b"BIN\x00") + bytes(self.bin)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(out)


# ---------------------------------------------------------------- the level

def main():
    g = Gltf()
    m_grass = g.material("grass", grass())
    m_outer = g.material("outer_grass", outer_grass())
    m_dirt = g.material("dirt", dirt())
    m_wall = g.material("stone_wall", bricks((150, 146, 132), (96, 92, 84)))
    m_ruin = g.material("ruin_brick", bricks((168, 120, 96), (110, 80, 66)))
    m_hedge = g.material("hedge", hedge())
    m_wood = g.material("crate_wood", wood())
    m_water = g.material("water", water(), roughness=0.2)
    m_bark = g.material("bark", flat((92, 64, 40)))
    m_leaves = g.material("leaves", flat((60, 122, 56)))
    m_iron = g.material("iron", flat((34, 34, 38)))
    m_rock = g.material("cliff_rock", rock())
    m_planks = g.material("planks", planks())
    m_col = g.material("collision", flat((255, 0, 255)))
    unit = g.mesh("col_unit_box", box((1, 1, 1)), m_col)

    def collider(name, center, size, yaw=0.0):
        # Collision helpers are a shared unit cube scaled by the node, as Blender exports them.
        g.node(f"col_{name}", unit, center, yaw, size)

    def solid(name, size, center, material, yaw=0.0, collide=True):
        g.node(name, g.mesh(f"{name}_{size}", box(size), material), center, yaw)
        if collide:
            collider(name, center, size, yaw)

    # Ground: the 40 x 24 cell field, a darker field around it, and a dirt path west to east.
    # `floor_*` meshes are what can be walked on; their height under each cell is baked.
    g.node("floor_ground", g.mesh("ground", plane(40, 24), m_grass))
    g.node("outer_ground", g.mesh("outer_ground", plane(160, 160), m_outer), (0, -0.02, 0))
    g.node("path", g.mesh("path", plane(34, 3), m_dirt), (0, 0.004, 0.5))

    # Low stone walls around the field.
    solid("wall_north", (40, 1.4, 1), (0, 0.7, -11.5), m_wall)
    solid("wall_south", (40, 1.4, 1), (0, 0.7, 11.5), m_wall)
    solid("wall_west", (1, 1.4, 22), (-19.5, 0.7, 0), m_wall)
    solid("wall_east", (1, 1.4, 22), (19.5, 0.7, 0), m_wall)

    # Pond (north-east): water you can't walk into.
    g.node("pond", g.mesh("pond", plane(6, 5), m_water), (9, 0.01, -6.5))
    collider("pond", (9, 0.5, -6.5), (6, 1, 5))

    # A hedge turned 45 degrees: its col_ box is rotated too (oriented collision).
    solid("hedge", (6, 1.2, 1), (-6.5, 0.6, 6.5), m_hedge, yaw=45.0)

    # Crates and ruined pillars.
    for i, (x, z) in enumerate([(2, 5), (3, 5), (2, 6)]):
        solid(f"crate_{i}", (1, 1, 1), (x + 0.5, 0.5, z + 0.5), m_wood)
    for i, (x, z) in enumerate([(12, 6), (14, 6), (12, 8), (14, 8)]):
        solid(f"pillar_{i}", (1, 2.2 + 0.6 * (i % 2), 1), (x + 0.5, 1.1 + 0.3 * (i % 2), z + 0.5), m_ruin)

    # Trees: trunk + foliage, one blocked cell each. A ring outside the walls adds depth.
    trunk = g.mesh("trunk", box((0.36, 1.4, 0.36)), m_bark)
    crown = g.mesh("crown", octahedron(1.1, 1.3), m_leaves)

    def tree(name, x, z, scale, collide):
        foliage = g.node(f"{name}_crown", crown, (0, 2.1, 0), yaw_deg=rng.uniform(0, 90), root=False)
        g.node(name, trunk, (x, 0.7 * scale, z), scale=(scale, scale, scale), children=[foliage])
        if collide:
            collider(name, (x, 0.5, z), (1, 1, 1))

    for i, (x, z) in enumerate([(-14, -8), (-4, -9), (3, -8), (16, 8), (-16, 8), (0, 9), (18, 2)]):
        tree(f"tree_{i}", x + 0.5, z + 0.5, 1.0 + rng.uniform(0, 0.3), True)
    for i in range(46):
        angle = i / 46 * math.tau
        radius = 25 + rng.uniform(0, 12)
        x, z = math.cos(angle) * radius, math.sin(angle) * radius * 0.75
        tree(f"far_tree_{i}", x, z, 1.4 + rng.uniform(0, 0.6), False)

    # Plateau (north-east, cells x 13..17, z -10..-5): 2 units up, with rocky cliff sides that
    # can't be climbed. Its box is a floor (only the top counts: rays come from above).
    PLATEAU_H = 2.0
    g.node("floor_plateau", g.mesh("plateau", box((5, PLATEAU_H, 6)), m_rock), (15.5, PLATEAU_H / 2, -7))
    g.node("plateau_grass", g.mesh("plateau_grass", plane(5, 6), m_grass), (15.5, PLATEAU_H + 0.004, -7))
    # Ramp up from the path on the south side (x 15..17, z -4..0).
    g.node("floor_ramp_south", g.mesh("ramp_south", wedge(2, 4, PLATEAU_H), m_dirt), (16, 0, -2))
    # Two stone posts on the plateau's far corners (they block the cells they stand on).
    for i, x in enumerate((13.5, 17.5)):
        solid(f"plateau_post_{i}", (0.8, 1.4, 0.8), (x, PLATEAU_H + 0.7, -9.5), m_ruin)

    # Raised walkway west from the plateau over the pond (x 5..13, z -7..-5), with a ramp down
    # at its west end (x 1..5). The pond's collider sits at ground level, so it blocks the water
    # but not the deck above it.
    g.node("floor_walkway", g.mesh("walkway", box((8, 0.3, 2)), m_planks), (9, PLATEAU_H - 0.15, -6))
    g.node("floor_ramp_west", g.mesh("ramp_west", wedge(2, 4, PLATEAU_H), m_planks), (3, 0, -6), yaw_deg=-90)
    post = g.mesh("walkway_post", box((0.25, PLATEAU_H - 0.3, 0.25)), m_bark)
    rail_post = g.mesh("rail_post", box((0.1, 0.55, 0.1)), m_bark)
    rail = g.mesh("rail", box((8, 0.08, 0.08)), m_bark)
    for side, z in enumerate((-6.9, -5.1)):
        for i, x in enumerate((5.4, 7.5, 9.5, 11.5, 12.7)):
            g.node(f"walkway_post_{side}_{i}", post, (x, (PLATEAU_H - 0.3) / 2, z))
            g.node(f"rail_post_{side}_{i}", rail_post, (x, PLATEAU_H + 0.27, z))
        g.node(f"rail_{side}", rail, (9, PLATEAU_H + 0.5, z))

    # Lamp post by the west warp (the light itself is a lamp in meadow.level.ron).
    solid("lamp_post", (0.14, 3.0, 0.14), (-16.5, 1.5, -1.5), m_iron, collide=False)
    solid("lamp_arm", (0.7, 0.08, 0.08), (-16.2, 2.95, -1.5), m_iron, collide=False)
    collider("lamp_post", (-16.5, 0.5, -1.5), (1, 1, 1))

    g.write(OUT)
    print(f"wrote {OUT} ({OUT.stat().st_size // 1024} KiB, {len(g.doc['nodes'])} nodes)")


if __name__ == "__main__":
    if "--replace-the-new-level" not in sys.argv:
        sys.exit("Superseded: tools/levels/build.py builds this level now. Running this would overwrite its .glb.")
    main()
