"""Variants: a piece of the kit taken apart for a person to change, and what such a file still knows of the original.

The kit's models are one mesh each, but the scripts they come from (tools/levels) know what they are putting together.
So a variant isn't cut out of the finished model: it's put together once more, with every part (`shapes.Part`) an object
of its own, held where one would hold it. Its pictures are copies inside the file: painting on them changes nothing else.
"""

from __future__ import annotations

import json
import math
import re
import struct
import tempfile
from pathlib import Path

import bpy
import numpy as np
from mathutils import Matrix

import export_kit
import looks
import shapes
import shapes_of
from level import TEXTURES, to_blender, unlit
from looks import Trouble
from ro_level_tools.level_io import srgb_to_linear

KIT = export_kit.OUT
# Normals this close to what Blender makes of smooth and sharp edges aren't worth keeping: they'd be in the way of changes.
SAME_NORMAL = math.cos(math.radians(4))

# Where "roof_red" as "Roof, red" isn't what one would say.
CALLED = {
    "dark": "Darkness", "door_mat": "Doormat", "fire_cut": "Fire", "glow_coal": "Glowing coals", "glow_lamp": "Lamp light", "glow_orb": "Glowing orb",
    "mud": "Soil", "pine": "Needles", "pine_cut": "Needle sprays", "plaster_warm": "Plaster, warm", "sway_flowers": "Flowers", "sway_grass_short": "Short grass",
    "sway_grass_tall": "Tall grass", "sway_reeds": "Reeds", "waterfall_cut": "Falling water, threads", "waterfall_sheet": "Falling water", "window_glow": "Window, lit",
}
KINDS = {"awning": "Awning", "banner": "Banner", "blanket": "Blanket", "canvas": "Canvas", "leaf": "Leaves", "produce": "Fruit", "roof": "Roof tiles", "sign": "Sign"}


def plain_name(name):
    """What a person would call one of the kit's materials."""
    if name in CALLED:
        return CALLED[name]
    base = name.removesuffix("_cut")
    first, _, rest = base.partition("_")
    if rest and first in KINDS:
        return f"{'Leaf sprays' if first == 'leaf' and base != name else KINDS[first]}, {rest.replace('_', ' ')}"
    return base.replace("_", " ").capitalize()


def catalog():
    return {p["id"]: p for p in json.loads((KIT / "catalog.json").read_text(encoding="utf-8"))["pieces"]}


# ---------------------------------------------------------------- materials


def pictures_of(glb: Path):
    """The pictures in one of the kit's models, by the name of their material."""
    data = glb.read_bytes()
    size = struct.unpack_from("<I", data, 12)[0]
    doc, rest = json.loads(data[20:20 + size]), data[20 + size + 8:]
    out = {}
    for mat in doc.get("materials", []):
        texture = mat["pbrMetallicRoughness"]["baseColorTexture"]["index"]
        view = doc["bufferViews"][doc["images"][doc["textures"][texture]["source"]]["bufferView"]]
        start = view.get("byteOffset", 0)
        out[mat["name"]] = rest[start:start + view["byteLength"]]
    return out


def picture(name, png):
    """A copy of one of the kit's pictures, inside the file."""
    with tempfile.TemporaryDirectory() as tmp:
        file = Path(tmp) / f"{name}.png"
        file.write_bytes(png)
        image = bpy.data.images.load(str(file))
        image.pack()
    image.name = plain_name(name)
    # Should somebody unpack it, it lands beside their file and nowhere else.
    image.filepath_raw = f"//{looks.slug(image.name)}.png"
    looks.stamp(image, name)
    return image


def material(name, png):
    """One of the kit's materials, as few nodes as possible: a picture times the light and shade painted on the model."""
    mat = bpy.data.materials.new(plain_name(name))
    mat["ro_kit"] = name
    if mat.node_tree is None:
        mat.use_nodes = True
    nodes, links = mat.node_tree.nodes, mat.node_tree.links
    nodes.clear()

    def node(kind, x, y, label=""):
        n = nodes.new(f"ShaderNode{kind}")
        n.location, n.label = (x, y), label
        return n

    out = node("OutputMaterial", 500, 0)
    tex = node("TexImage", -500, 100, "The picture")
    tex.image, tex.interpolation = picture(name, png), "Closest"
    average = looks.pixels_of(tex.image)
    average = average[average[..., 3] > 0.5][:, :3].mean(0)
    mat.diffuse_color = (*looks.to_linear(average), 1)
    cut = name.endswith("_cut") or name.startswith("sway_")
    if unlit(name):
        shader = node("Emission", 100, 0)
        links.new(tex.outputs["Color"], shader.inputs["Color"])
    else:
        shader = node("BsdfPrincipled", 100, 0)
        shader.inputs["Roughness"].default_value = 0.25 if name.startswith("water") else 1.0
        shade, mix = node("VertexColor", -500, -200, "Light and shade"), node("Mix", -150, 0, "Picture x shade")
        shade.layer_name = "Shade"
        mix.data_type, mix.blend_type = "RGBA", "MULTIPLY"
        # Shaded only where there is a shade: what a person adds has none, which Blender takes for black.
        there = node("Math", -330, -50, "Has a shade")
        there.operation = "GREATER_THAN"
        there.inputs[1].default_value = 0.0
        links.new(shade.outputs["Color"], there.inputs[0])
        links.new(there.outputs[0], mix.inputs[0])
        links.new(tex.outputs["Color"], mix.inputs[6])
        links.new(shade.outputs["Color"], mix.inputs[7])
        links.new(mix.outputs[2], shader.inputs["Base Color"])
    last = shader
    if cut:
        whole = node("Math", -150, -250, "Holes")
        whole.operation = "ROUND"
        links.new(tex.outputs["Alpha"], whole.inputs[0])
        if unlit(name):
            clear, last = node("BsdfTransparent", 100, 150), node("MixShader", 300, 0)
            links.new(whole.outputs[0], last.inputs[0])
            links.new(clear.outputs[0], last.inputs[1])
            links.new(shader.outputs[0], last.inputs[2])
        else:
            links.new(whole.outputs[0], shader.inputs["Alpha"])
    links.new(last.outputs[0], out.inputs["Surface"])
    nodes.active = tex  # what Texture Paint paints on
    mat.use_backface_culling = not cut
    return mat


# ---------------------------------------------------------------- parts


def parts_of(p):
    """A piece's faces by the part they belong to: [(name, walked on, "front"/"roof"/"", what moves, faces)]."""
    opening = {c: c.removeprefix(f"{p['id']}_") for c in (p["interior"] or {}).get("cutaway", [])}
    groups = {}
    for name, mesh in export_kit.model(p).items():
        opens = next((v for k, v in opening.items() if name.startswith(k)), "")
        seen = set()
        for face in mesh.faces:
            spots = frozenset(map(tuple, np.round(face[1], 4)))
            if len(spots) < len(face[1]) or spots in seen:
                continue  # without any size, or there already: the kit's own files leave these out too
            seen.add(spots)
            # A second UV map is for a whole object: what has one is a part of its own.
            groups.setdefault((name.startswith("floor_"), opens, face[5] is not None, id(face.part) if face.part else face[0]), []).append(face)
    out = []
    for (floor, opens, moves, _), faces in groups.items():
        part = faces[0].part
        name = part.name if part else p["name"].partition(",")[0] if len(groups) == 1 else plain_name(faces[0][0])
        out.append([name, floor, opens, moves, faces])
    # Several of a kind are numbered from the ground up and from left to right.
    middle = {id(g): np.concatenate([f[1] for f in g[4]]).mean(0) for g in out}
    for name in {g[0] for g in out}:
        same = sorted((g for g in out if g[0] == name), key=lambda g: (round(middle[id(g)][1] / 1.5), round(middle[id(g)][0], 1), -middle[id(g)][2]))
        if len(same) > 1:
            for i, g in enumerate(same, 1):
                g[0] = f"{name} {i}"
    return out


def build(name, faces, moves, slots):
    """One part as an object. `slots`: gives the material for a name. Corners at one spot are joined, flat faces are flat,
    round ones smooth with sharp edges between them."""
    part = faces[0].part
    points = np.concatenate([f[1] for f in faces])
    low, high = points.min(0), points.max(0)
    hold, turn = np.array([(low[0] + high[0]) / 2, low[1], (low[2] + high[2]) / 2]), np.eye(3)
    if part and part.hold is not None:
        hold, turn = part.hold, part.turn
    index, polys = {}, []
    # As exact as the kit's own files, so that a part put back where it was joins up with the others again.
    for f in faces:
        polys.append([index.setdefault(tuple(co), len(index)) for co in np.round(to_blender((f[1] - hold) @ turn), 4)])
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(list(index), [], polys)
    used = list(dict.fromkeys(f[0] for f in faces))
    for mat in used:
        mesh.materials.append(slots(mat))
    mesh.polygons.foreach_set("material_index", [used.index(f[0]) for f in faces])
    mesh.uv_layers.new(name="UVMap").data.foreach_set("uv", np.concatenate([f[2] for f in faces]).astype(np.float32).ravel())
    if moves:
        mesh.uv_layers.new(name=shapes_of.MOTION).data.foreach_set("uv", np.concatenate([f[5] for f in faces]).astype(np.float32).ravel())
        mesh.uv_layers.active_index = 0
        mesh.uv_layers[0].active_render = True
    colors = np.concatenate([f[3] for f in faces])
    shade = mesh.color_attributes.new("Shade", "FLOAT_COLOR", "CORNER")
    shade.data.foreach_set("color", np.column_stack([np.clip(colors, 0, 1), np.ones(len(colors))]).astype(np.float32).ravel())
    shading(mesh, [to_blender(f[4] @ turn) for f in faces])
    obj = bpy.data.objects.new(name, mesh)
    # The same turn in Blender's directions, whose up is Z.
    axes = to_blender(np.eye(3))
    obj.matrix_world = Matrix.Translation(to_blender(hold)) @ Matrix((axes.T @ turn @ axes).tolist()).to_4x4()
    return obj


def shading(mesh, wanted):
    """Smooth and flat faces and sharp edges in place of the normals the kit gives each corner. Leaves and grass keep
    theirs: they are lit as one soft mass, which no smoothing gives."""
    wanted = [n / np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-9) for n in wanted]
    mesh.update(calc_edges=True)
    flat = [bool((n @ np.array(poly.normal) > 0.9998).all()) for n, poly in zip(wanted, mesh.polygons)]
    mesh.polygons.foreach_set("use_smooth", [not f for f in flat])
    at = {}
    for n, poly in zip(wanted, mesh.polygons):
        for loop, normal in zip(poly.loop_indices, n):
            at.setdefault(mesh.loops[loop].edge_index, []).append((poly.index, loop))
    corner = np.concatenate(wanted)
    where = {}
    for poly in mesh.polygons:
        for loop in poly.loop_indices:
            where[poly.index, mesh.loops[loop].vertex_index] = loop
    for edge in mesh.edges:
        sides = [i for i, _ in at.get(edge.index, ())]
        if len(sides) == 2 and not (flat[sides[0]] or flat[sides[1]]):
            edge.use_edge_sharp = any(corner[where[sides[0], v]] @ corner[where[sides[1], v]] < 0.999 for v in edge.vertices)
    mesh.update()
    now = np.empty(len(mesh.loops) * 3, np.float32)
    mesh.corner_normals.foreach_get("vector", now)
    if (np.einsum("ij,ij->i", now.reshape(-1, 3), corner) < SAME_NORMAL).any():
        mesh.normals_split_custom_set(corner.astype(np.float32))


def lamp(name, light, inside=False):
    data = bpy.data.lights.new(name, "POINT")
    data.color = [srgb_to_linear(c) for c in light["color"]]
    data.energy, data.shadow_soft_size = light["intensity"] / shapes_of.LUMENS_PER_WATT, 0.1
    data.use_shadow = False  # as in the game
    obj = bpy.data.objects.new(name, data)
    x, y, z = light["at"]
    obj.location = (x, -z, y)
    obj.ro.lamp_range = light["range"]
    if inside:
        obj["ro_inside"] = True
    return obj


def take_apart(id, collection):
    """Puts a piece of the kit into a collection, part by part, standing on 0. Returns what the catalog says about it."""
    entry = catalog().get(id)
    if entry is None:
        raise Trouble(f"The kit has no piece \"{id}\".")
    export_kit.list_all()
    p = export_kit.PIECES.get(id)
    if p is None:
        raise Trouble(f"\"{entry['name']}\" is in the kit, but no script makes it any more, so it can't be taken apart.")
    for file in TEXTURES.glob("*.png"):
        shapes.SIZES[file.stem] = struct.unpack(">II", file.read_bytes()[16:24])
    pngs, made = pictures_of(KIT / entry["file"]), {}

    def slots(name):
        if name not in made:
            made[name] = material(name, pngs[name] if name in pngs else (TEXTURES / f"{name}.png").read_bytes())
        return made[name]

    room = entry.get("interior")
    into = {"": collection}
    if room:
        for key, called in (("", "Room"), ("front", "Front (hidden while someone is inside)"), ("roof", "Roof (hidden while someone is inside)")):
            into[key] = bpy.data.collections.new(called)
            collection.children.link(into[key])
            if key:
                into[key]["ro_opens"] = key
    for name, floor, opens, moves, faces in parts_of(p):
        into[opens].objects.link(build(f"floor_{name}" if floor else name, faces, moves, slots))
    for lights, inside in ((entry["lights"], False), (room["lamps"] if room else [], True)):
        for i, light in enumerate(lights, 1):
            name = "Light in the room" if inside else "Light"
            into[""].objects.link(lamp(f"{name} {i}" if len(lights) > 1 else name, light, inside))
    return entry


# ---------------------------------------------------------------- what it still knows


def remember(collection, of, kit, about):
    """Writes down where a variant comes from. `about`: what it blocks as its shape alone tells it. As long as that stays
    so, the original's own cells hold, which were set by hand."""
    collection[shapes_of.VARIANT] = json.dumps(dict(of=of, kit=kit, cells=about["cells"], blocks=tidy(about["blocks"])))


def renote(collection, of):
    """A variant of a piece of the owner's own: whatever that one knew still holds."""
    collection[shapes_of.VARIANT] = json.dumps({**(note_of(collection) or {}), "of": of})


def tidy(blocks):
    return [{k: round(float(b[k]), 3) for k in "xzwd"} for b in blocks]


def note_of(collection):
    """What `remember` wrote. The file may be from anywhere, so nothing in it is taken for granted."""
    try:
        note = json.loads(collection.get(shapes_of.VARIANT) or "null") if collection else None
        return note if isinstance(note, dict) and all(isinstance(note.get(k, ""), str) for k in ("of", "kit")) else None
    except (TypeError, ValueError):
        return None


def line_of(name):
    """What pieces of one line are called together: "Mossy fence, 4 long" and "Mossy fence, 2 long" are both a mossy fence."""
    return f"my_{looks.slug(re.sub(r',?[ ]+[0-9]+[ ]+(cells[ ]+)?long$', '', name.strip(), flags=re.I), 'piece')[:60]}"


def recall(found, id, about):
    """Adds what a variant has from its original to what its shape says about it."""
    inside = about.pop("inside")
    note = note_of(found.collection)
    if note is None:
        return dict(tags=[])
    more = dict(tags=[], variantOf=note["of"]) if re.fullmatch(r"[a-z0-9_]{1,90}", note.get("of", "")) else dict(tags=[])
    old = catalog().get(note.get("kit", ""))
    if old is None:
        return more
    more.update(tags=old["tags"], kind=old["category"])
    boxes = any(o.name.lower().startswith("col_") for o in found.objects)
    settings = getattr(found.collection, "ro_piece", None)
    same = note.get("cells") == about["cells"]
    if same:
        about["cells"] = old["cells"]
        if not boxes and settings.walk == "AUTO" and note.get("blocks") == tidy(about["blocks"]):
            about["blocks"] = old["blocks"]
    if "lay" in old:
        along = old["lay"]["along"]
        length = old["lay"]["length"] if same else about["cells"][0 if along == "x" else 1]
        more.update(lay=dict(along=along, length=length), **(dict(family=line_of(found.name)) if "family" in old else {}))
    if "interior" in old:
        room = old["interior"]
        there = {c.get("ro_opens") for c in found.collection.children_recursive if any(o.type == "MESH" for o in c.all_objects)}
        hides = [c.removeprefix(old["id"] + "_") for c in room["cutaway"]]
        if all(h in there for h in hides):
            more["interior"] = {**room, "name": found.name, "cutaway": [f"{id}_{h}" for h in hides], "lamps": inside}
        else:
            found.note("Its front or its roof is gone, so nobody can go inside any more.")
    return more
