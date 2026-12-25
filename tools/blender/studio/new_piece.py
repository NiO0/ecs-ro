"""Makes the file a new piece starts from: cells to build on, a figure as tall as a person, daylight.

    blender --background --factory-startup --disable-autoexec --python new_piece.py -- <job.json>

The job: `{"name": what the person called it, "out": an empty folder}`, and for a variant what it starts as: `"from"`, the
id of a piece of the kit, or of one of the owner's own, and then also `"file"` (a copy of its .blend), `"folder"` (where the
original is) and `"called"` (the original's name without .blend). Writes `new.blend`, which Studio then moves to
`art/pieces/`, where no file may be of that name yet, and `result.json`: `{"error": null, or why it couldn't be done}`.
"""

from __future__ import annotations

import json
import os
import sys
import traceback
from pathlib import Path

sys.dont_write_bytecode = True
HERE = Path(__file__).resolve().parent
sys.path[:0] = [str(HERE), str(HERE.parent), str(HERE.parents[1] / "levels")]

import bpy  # noqa: E402

import looks  # noqa: E402
import scene_setup  # noqa: E402
import shapes_of  # noqa: E402
import variant  # noqa: E402
from looks import Trouble  # noqa: E402
from ro_level_tools import pieces, props  # noqa: E402


def register():
    props.register()
    pieces.register_settings()


def fresh(name, cells=(1, 1)):
    """An empty file with a collection to build in, and light."""
    scene = scene_setup.empty_scene("Piece")
    # The light has a collection of its own that isn't rendered, so it never gets into a piece.
    light = bpy.data.collections.new("Daylight (not in the piece)")
    scene.collection.children.link(light)
    light.hide_render = True
    scene_setup.daylight(scene, light)
    return scene, pieces.new_piece(scene, name, cells)


def from_kit(name, id):
    entry = variant.catalog().get(id)
    scene, collection = fresh(name, entry["cells"] if entry else (1, 1))
    entry = variant.take_apart(id, collection)
    if not entry["blocks"]:  # grass, a rug, a bridge: nothing of it is in anybody's way
        collection.ro_piece.walk = "THROUGH"
    return scene, collection, id


def from_own(name, id, job):
    """The same file once more, with only that piece in it, under a new name."""
    shapes_of.open_file(Path(job["file"]), Path(job["folder"]))
    scene = bpy.context.scene
    if scene.get("ro_map_copy") or scene.ro_level.level_id:
        raise Trouble("Its file is a whole map, not a piece.")
    shapes_of.show_everything(bpy.context.view_layer)
    found = next((f for f in shapes_of.pieces_in(scene, job["called"])[0] if f"my_{looks.slug(f.name, 'piece')[:60]}" == id), None)
    if found is None:
        raise Trouble("Its Blender file doesn't have this piece any more.")
    collection = found.collection
    keep = set(collection.all_objects if collection else found.objects)
    for other in [c for c in scene.collection.children if c != collection and not c.hide_render]:
        for o in [o for o in other.all_objects if o not in keep]:
            bpy.data.objects.remove(o)
        if not other.all_objects:
            bpy.data.collections.remove(other)
    for o in [o for o in scene.collection.objects if o not in keep and o.type != "EMPTY"]:
        bpy.data.objects.remove(o)
    if collection is None:  # its things lay about loose
        collection = bpy.data.collections.new(name)
        scene.collection.children.link(collection)
        for o in keep:
            for c in list(o.users_collection):
                c.objects.unlink(o)
            collection.objects.link(o)
    collection.name = name
    bpy.ops.outliner.orphans_purge(do_recursive=True)
    # Copies of its pictures: painting on them must not change the original's.
    for image in bpy.data.images:
        if image.source == "FILE" and not image.packed_file and image.library is None and not image.filepath_raw.startswith("\\\\"):
            try:
                image.pack()
            except RuntimeError:
                continue  # it can't be found; making the piece says so
            image.filepath_raw = f"//{looks.slug(image.name.rsplit('.', 1)[0])}.png"
    note = variant.note_of(collection)
    return scene, collection, note["kit"] if note else ""


def main(job):
    name, of = job["name"], job.get("from")
    register()
    if not of:
        scene, collection = fresh(name)
    else:
        scene, collection, kit = from_kit(name, of) if not job.get("file") else from_own(name, of, job)
        bpy.context.view_layer.update()
        found = next((f for f in shapes_of.pieces_in(scene, name)[0] if f.collection == collection), None)
        if found is None:
            raise Trouble("There is nothing to see in it.")
        chunks, about = shapes_of.shape_up(found, shapes_of.read_shapes([found])[0])
        if not job.get("file"):
            variant.remember(collection, of, kit, about)
        else:
            variant.renote(collection, of)
        size, low = about["size"], about["min"]
    layer = next((c for c in bpy.context.view_layer.layer_collection.children if c.collection == collection), None)
    if layer:
        bpy.context.view_layer.active_layer_collection = layer
    # Nothing chosen: the first click should say what is being worked on.
    for o in bpy.context.view_layer.objects:
        o.select_set(False)
    bpy.context.view_layer.objects.active = None
    scene_setup.look_at((0, 0, 1) if not of else middle_of(collection, low, size), 13 if not of else max(9.0, 2.1 * max(size[0], size[1], size[2] * 0.8)))
    scene_setup.save(Path(job["out"]) / "new.blend")


def middle_of(collection, low, size):
    guide = next((o.matrix_world.translation for o in collection.all_objects if o.get("ro_guide")), (0, 0, 0))
    return guide[0], guide[1], guide[2] + low[1] + size[1] * 0.4


if __name__ == "__main__":
    job = json.loads(Path(sys.argv[sys.argv.index("--") + 1]).read_text(encoding="utf-8"))
    error = None
    try:
        main(job)
    except Trouble as e:
        error = str(e)
    except Exception as e:  # noqa: BLE001 - the person hears about it, and Studio's window has the rest
        traceback.print_exc()
        error = f"Something in it is more than Studio can handle ({type(e).__name__}: {e})."
    Path(job["out"], "result.json").write_text(json.dumps(dict(error=error), ensure_ascii=False), encoding="utf-8")
    sys.stdout.flush()
    sys.stderr.flush()
    os._exit(0)
