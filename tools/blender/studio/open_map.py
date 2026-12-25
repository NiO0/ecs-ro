"""Makes a Blender file of a map, to look at and to try things in.

    blender --background --factory-startup --disable-autoexec --python open_map.py -- <job.json>

The job: `{"map": its id, "name": its name, "project": the project's folder, "glb": the built level, whose
pieces carry their number in `extras.piece`, "level": its .level.ron, "pieces": [names], "out": an empty
folder}`. Writes `copy.blend` there; Studio then moves it to a name nobody has used yet.

It is a copy and nothing leads back: neither to the map nor to a level. In particular the scene has no
level id, or the RO Level Tools add-on would export it over the game's level when it's saved.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

sys.dont_write_bytecode = True
HERE = Path(__file__).resolve().parent
sys.path[:0] = [str(HERE), str(HERE.parent)]

import bpy  # noqa: E402

import ro_level_tools  # noqa: E402
import scene_setup  # noqa: E402
from ro_level_tools import level_io, markers  # noqa: E402

COPY_NOTE = "This is a copy of the map \"{0}\".\nWhat you change here does not change the map in the Map Builder."
GROUPS = (  # by the start of an object's name (tools/studio/lib/map/export.js)
    ("Ground", ("floor_ground", "floor_steps", "floor_outer", "cliff")),
    ("Water", ("water_", "waterfall_")),
    ("Grass and flowers", ("sway_",)),
    ("Cells nobody walks on", ("col_",)),
)


def group_of(obj, collections, scene):
    name = "Pieces" if "piece" in obj else next((g for g, starts in GROUPS if obj.name.startswith(starts)), "Pieces")
    if name not in collections:
        collections[name] = bpy.data.collections.new(name)
        scene.collection.children.link(collections[name])
    return collections[name]


def bring_in(scene, job):
    bpy.ops.import_scene.gltf(filepath=job["glb"], import_pack_images=True)
    collections, first = {}, {}
    for obj in list(bpy.data.objects):
        root = obj
        while root.parent is not None:
            root = root.parent
        group = group_of(root, collections, scene)
        for old in list(obj.users_collection):
            old.objects.unlink(obj)
        group.objects.link(obj)
        if obj is not root:
            continue
        number = obj.get("piece")
        if number is None:
            continue
        name = job["pieces"][number]
        if number not in first:
            first[number] = obj
            obj.name = name
        else:  # what people walk on is an object of its own: it goes along when the piece is moved
            obj.name = f"{name} (walked on)" if obj.name.startswith("floor_") else f"{name} (more)"
            keep = obj.matrix_world.copy()
            obj.parent = first[number]
            obj.matrix_parent_inverse = first[number].matrix_world.inverted()
            obj.matrix_world = keep
        del obj["piece"]
    cells = collections.get("Cells nobody walks on")
    if cells:
        cells.hide_render = cells.hide_viewport = True
        for obj in cells.objects:
            obj.display_type = "WIRE"
    # Pieces of the same kind share their mesh, as in the map; the ground and what's laid out stays put.
    for name in ("Ground", "Water", "Grass and flowers"):
        for obj in collections[name].objects if name in collections else ():
            obj.hide_select = name != "Water"
    return collections


def put_note(scene, job, grid):
    """Says what this file is where nobody can miss it: on the ground in front of the map."""
    text = COPY_NOTE.format(job["name"])
    page = bpy.data.texts.new("READ ME")
    page.write(text + "\n\nTo change the map itself, use the Map Builder. A model made here can become a piece of its own:\n"
                      "copy it into a file in art/pieces and save.\n")
    curve = bpy.data.curves.new("A copy of the map", "FONT")
    curve.body, curve.align_x = text, "CENTER"
    note = bpy.data.objects.new("A copy of the map", curve)
    (x0, z0), (w, d) = grid["min"], grid["size"]
    curve.size = max(0.8, w / 46)
    note.location = (x0 + w / 2, -(z0 + d) - 10, 0.1)
    ink = bpy.data.materials.new("Note")
    ink.diffuse_color = (1, 0.8, 0.2, 1)
    if ink.node_tree is None:
        ink.use_nodes = True
    ink.node_tree.nodes["Principled BSDF"].inputs["Emission Color"].default_value = (1, 0.8, 0.2, 1)
    ink.node_tree.nodes["Principled BSDF"].inputs["Emission Strength"].default_value = 1.0
    curve.materials.append(ink)
    note.hide_select = True
    scene.collection.objects.link(note)


def main():
    job = json.loads(Path(sys.argv[sys.argv.index("--") + 1]).read_text(encoding="utf-8"))
    scene = scene_setup.empty_scene(f"{job['name']} (copy)"[:60])
    ro_level_tools.register()
    # The pictures of people and monsters come from the project the map is in.
    markers.assets_dir = lambda context=None: Path(job["project"]) / "assets"
    bring_in(scene, job)
    level = level_io.read(Path(job["level"]))
    scene.ro_level.export_on_save = False
    scene["ro_map_copy"] = job["name"]
    markers.apply_level(bpy.context, level)
    light = bpy.data.collections.new("Daylight")
    scene.collection.children.link(light)
    scene_setup.daylight(scene, light)
    grid = level["grid"]
    put_note(scene, job, grid)
    # Everything is chosen after an import: the first careless drag would move the whole map.
    for obj in scene.objects:
        obj.select_set(False)
    bpy.context.view_layer.objects.active = None
    (x0, z0), (w, d) = grid["min"], grid["size"]
    scene_setup.look_at((x0 + w / 2, -(z0 + d / 2) - d * 0.12, 0), max(w, d) * 1.35, yaw=0)
    scene_setup.save(Path(job["out"]) / "copy.blend")


main()
