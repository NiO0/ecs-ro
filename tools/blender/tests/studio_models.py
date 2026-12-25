"""Small models for Studio's tests (tools/studio/tests/blender.test.mjs), made when they're needed so that none has to be
kept in the project; and a look into a copy of a map, to see what's in it.

    blender -b --factory-startup --python tools/blender/tests/studio_models.py -- make <folder>
    blender -b --factory-startup --python tools/blender/tests/studio_models.py -- read <file.blend> <out.json>

and the hands of somebody who changes a variant of the kit's red house:

    blender -b --factory-startup --python tools/blender/tests/studio_models.py -- change <variant.blend> <changed.blend>
"""

import json
import math
import sys
from pathlib import Path

import bpy
import numpy as np

ROOT = Path(__file__).resolve().parents[3]


def start(name):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    collection = bpy.data.collections.new(name)
    bpy.context.scene.collection.children.link(collection)
    return collection


def material(name, colour, image=None):
    made = bpy.data.materials.new(name)
    if made.node_tree is None:
        made.use_nodes = True
    base = made.node_tree.nodes["Principled BSDF"].inputs["Base Color"]
    base.default_value = (*colour, 1)
    if image:
        node = made.node_tree.nodes.new("ShaderNodeTexImage")
        node.image = image
        made.node_tree.links.new(node.outputs["Color"], base)
    return made


def box(collection, size, at, look):
    bpy.ops.mesh.primitive_cube_add(size=1, location=at)
    made = bpy.context.object
    made.scale = size
    made.data.materials.append(look)
    for old in list(made.users_collection):
        old.objects.unlink(made)
    collection.objects.link(made)
    return made


def make(folder):
    def save(name):
        bpy.ops.wm.save_as_mainfile(filepath=str(folder / name))

    for name, colour, height in (("house.blend", (0.8, 0.1, 0.1), 3), ("house_blue.blend", (0.1, 0.1, 0.8), 5)):
        group = start("Red House")
        box(group, (3, 2, height), (0, 0, height / 2), material("House wall", colour))
        save(name)

    group = start("Crate")
    picture = bpy.data.images.new("planks", 64, 64)
    picture.pixels = [c for y in range(64) for x in range(64) for c in ((0.6, 0.35, 0.1, 1) if y % 16 else (0.1, 0.05, 0, 1))]
    picture.pack()
    box(group, (1, 1, 1), (0, 0, 0.5), material("Planks", (1, 1, 1), picture))
    save("crate.blend")

    # Its picture was beside it and is gone now.
    group = start("Lost")
    lost = bpy.data.images.new("lost", 8, 8)
    lost.source, lost.filepath = "FILE", "//lost.png"
    box(group, (1, 1, 1), (0, 0, 0.5), material("Lost", (1, 1, 1), lost))
    save("lost.blend")

    # A file from a stranger: it would run a script when it's opened, if it was let.
    group = start("Stranger")
    thing = box(group, (1, 1, 1), (0, 0, 0.5), material("Stone", (0.5, 0.5, 0.5)))
    text = bpy.data.texts.new("start.py")
    text.write(f"open({str(folder / 'the script ran.txt')!r}, 'w').close()\n")
    text.use_module = True
    thing.driver_add("location", 0).driver.expression = f"open({str(folder / 'the driver ran.txt')!r}, 'w').close() or 0"
    save("stranger.blend")


def read(file, out):
    sys.path.insert(0, str(ROOT / "tools" / "blender"))
    import ro_level_tools

    ro_level_tools.register()
    bpy.ops.wm.open_mainfile(filepath=str(file))
    scene = bpy.context.scene
    out.write_text(json.dumps({
        "collections": {c.name: sorted(o.name for o in c.objects) for c in scene.collection.children},
        "at": {o.name: [round(v, 3) for v in o.matrix_world.translation] for o in scene.objects},
        "copy_of": scene.get("ro_map_copy"),
        "level": getattr(scene.ro_level, "level_id", ""),
        "exports": scene.ro_level.export_on_save,
        "texts": [t.as_string() for t in bpy.data.texts],
        "missing": [i.name for i in bpy.data.images if i.source == "FILE" and not i.packed_file],
    }), encoding="utf-8")


def change(file, out):
    """What the parts are for: each step is what a person would do with the mouse."""
    sys.path.insert(0, str(ROOT / "tools" / "blender"))
    import ro_level_tools

    ro_level_tools.register()
    bpy.ops.wm.open_mainfile(filepath=str(file))
    things = bpy.data.objects
    collection = things["Roof"].users_collection[0]

    def choose(*chosen):
        for o in bpy.context.view_layer.objects:
            o.select_set(o in chosen)
        bpy.context.view_layer.objects.active = chosen[0]

    # A steeper roof: its parts are held at the same height.
    for name in ("Roof", "Left gable", "Right gable"):
        things[name].scale.z = 1.35
    things["Chimney"].location.z += 0.9
    # The window once more, on the right side.
    front = things["Window"]
    side = front.copy()
    side.rotation_euler.z += math.radians(90)
    wall = max((things["Walls"].matrix_world @ v.co).x for v in things["Walls"].data.vertices)
    side.location = (wall, 0.0, front.location.z)
    collection.objects.link(side)
    # A shelf of the timber that's there.
    bpy.ops.mesh.primitive_cube_add(size=1, location=(0.35, -3.4, 0.25))
    shelf = bpy.context.object
    shelf.name, shelf.scale = "Bench", (1.6, 0.5, 0.5)
    shelf.data.materials.append(things["Front timbers"].data.materials[0])
    for old in list(shelf.users_collection):
        old.objects.unlink(shelf)
    collection.objects.link(shelf)
    choose(shelf)
    bpy.ops.ro.lay_pictures()
    # A block added to the wall itself, in Edit Mode.
    choose(things["Footing"])
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.primitive_cube_add(size=0.8, location=(3.6, -3.6, 0.4))
    bpy.ops.object.mode_set(mode="OBJECT")
    # Paint on the door, and another picture for the walls.
    door = bpy.data.images["Door"]
    pixels = np.array(door.pixels[:]).reshape(-1, 4)
    pixels[:, :3] = pixels[:, [1, 2, 0]]
    door.pixels = pixels.ravel().tolist()
    door.update()
    walls = things["Walls"].data.materials[0]
    planks = bpy.data.images.new("My planks", 32, 32)
    planks.pixels = [c for y in range(32) for x in range(32) for c in ((0.35, 0.5, 0.65, 1) if y % 8 else (0.2, 0.28, 0.4, 1))]
    next(n for n in walls.node_tree.nodes if n.type == "TEX_IMAGE").image = planks
    # Plain saving, as with Ctrl+S: what was painted has to be in it.
    bpy.ops.wm.save_as_mainfile(filepath=str(out))


def parts(file, out, report):
    """Opens a piece as the person does and takes a part of the kit from the library that's there then."""
    settings = bpy.context.preferences
    before = settings.is_dirty
    bpy.ops.wm.open_mainfile(filepath=str(file))
    project = bpy.data.project
    libraries, found = [], []
    for library in project.asset_libraries if project else []:
        folder = Path(library.path.replace("{project_root}", project.root_path))
        libraries.append([library.name, library.enabled, library.import_method, folder.is_dir()])
        shelves = dict(line.split(":")[:2] for line in (folder / "blender_assets.cats.txt").read_text(encoding="utf-8").splitlines() if line.count(":") == 2)
        for blend in folder.glob("*.blend"):
            with bpy.data.libraries.load(str(blend), assets_only=True) as (there, here):
                here.objects = list(there.objects)
            found += [(o, shelves.get(o.asset_data.catalog_id)) for o in here.objects]
    told = [{"name": o.name, "shelf": shelf, "picture": tuple(o.preview.image_size) == (128, 128)} for o, shelf in found]
    report.write_text(json.dumps({"libraries": libraries, "parts": told, "settings": [before, settings.is_dirty]}), encoding="utf-8")
    group = bpy.context.scene.collection.children[0]
    group.name = "With part"
    group.objects.link(found[0][0])
    bpy.ops.wm.save_as_mainfile(filepath=str(out))


what, *paths = sys.argv[sys.argv.index("--") + 1:]
{"make": make, "read": read, "change": change, "parts": parts}[what](*[Path(p) for p in paths])
