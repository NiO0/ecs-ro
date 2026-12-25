"""Test of the add-on's "Map Builder Pieces" panel in Blender (no window, in a temporary project):

    blender --background --factory-startup --python tools/blender/tests/pieces_test.py

What Studio then makes of the files is tested in tools/studio/tests/blender.test.mjs.
"""

import json
import os
import shutil
import sys
import tempfile
import time
import traceback
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "tools" / "blender"))

import bpy  # noqa: E402

import ro_level_tools  # noqa: E402
from ro_level_tools import pieces  # noqa: E402

PROJECT = Path(tempfile.mkdtemp(prefix="ro-pieces-"))
failures = []


def check(ok, what):
    print(("ok   " if ok else "FAIL ") + what)
    if not ok:
        failures.append(what)


def refused(run, words, what):
    """An operator that reports an error raises it when it's called from a script."""
    try:
        run()
    except RuntimeError as e:
        check(words in str(e), f"{what}: {str(e).strip()}")
    else:
        check(False, f"{what}: it wasn't refused")


def answer(**told):
    """What Studio writes about the file (server/pieces.mjs)."""
    built = PROJECT / "art/pieces/built"
    built.mkdir(exist_ok=True)
    text = json.dumps({"files": {pieces.Sending.path: {"hash": pieces.Sending.hash, "pieces": [], **told}}})
    (built / "pieces.json").write_text(text, encoding="utf-8")
    return pieces.look(PROJECT)


def painted(tower):
    """A picture of 64 x 32 on a wall of 4 x 2 m, painted on, and laid at the game's size."""
    planks = bpy.data.images.new("Planks", 64, 32)
    planks.pack()
    look = bpy.data.materials.new("Planks")
    if look.node_tree is None:
        look.use_nodes = True
    node = look.node_tree.nodes.new("ShaderNodeTexImage")
    node.image = planks
    check(pieces.picture_node(look) == node, "a material's picture is found")
    wall = tower.objects["Cube"]
    wall.data.materials.append(look)
    wall.scale = (4, 0.5, 2)
    bpy.context.view_layer.update()
    wall.select_set(True)
    bpy.context.view_layer.objects.active = wall

    def spread(facing):
        face = max(wall.data.polygons, key=lambda f: f.normal.dot(facing))
        uvs = [wall.data.uv_layers.active.data[i].uv for i in face.loop_indices]
        return [round(max(uv[k] for uv in uvs) - min(uv[k] for uv in uvs), 3) for k in (0, 1)]

    bpy.ops.ro.lay_pictures()
    check(spread((0, -1, 0)) == [2, 2], f"a wall of 4 x 2 m shows a picture of 2 x 1 m four times {spread((0, -1, 0))}")
    check(spread((0, 0, 1)) == [2, 0.5], f"its top is laid by its own size {spread((0, 0, 1))}")
    bpy.ops.ro.lay_pictures(turned=True)
    check(spread((0, -1, 0)) == [1, 4], f"turned a quarter {spread((0, -1, 0))}")
    planks.pixels[0:4] = (0.8, 0.2, 0.2, 1)
    planks.update()
    check(planks.is_dirty, "painting isn't saved by itself")


def main():
    (PROJECT / "assets").mkdir()
    pieces.assets_dir = lambda context=None: PROJECT / "assets"
    ro_level_tools.register()
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene

    check(bpy.ops.ro.new_piece(piece_name="Old Tower") == {"FINISHED"}, "a new piece")
    tower = scene.collection.children.get("Old Tower")
    guide = [o for o in tower.objects if o.get("ro_guide")]
    parts = [o for o in tower.all_objects if o.get("ro_guide") or o.get("ro_guide_part")]
    check(len(guide) == 1 and all(o.hide_render for o in parts), "its guide stays out of the piece")
    person = next(o for o in parts if o.type == "MESH" and len(o.data.vertices) > 40)
    check(abs(person.dimensions.z - 2) < 0.05, f"the person is 2 m tall ({person.dimensions.z:.2f})")
    refused(lambda: bpy.ops.ro.new_piece(piece_name="old tower"), "already a collection", "the same name again")
    bpy.ops.mesh.primitive_cube_add(size=1, location=(0, 0, 0.5))
    check(bpy.context.object.users_collection[0] == tower, "what's added goes into it")
    bpy.ops.ro.new_piece(piece_name="Gate")
    gate = next(o for o in scene.collection.children["Gate"].objects if o.get("ro_guide"))
    check(gate.location.x > 5, "a second one stands beside the first")

    check(bpy.ops.ro.send_piece(file_name="../../Old Tower?") == {"FINISHED"}, "sent")
    file = PROJECT / "art/pieces/old_tower.blend"
    there = [p.relative_to(PROJECT).as_posix() for p in PROJECT.rglob("*.blend")]
    check(len(there) == 1 and there[0].startswith("art/pieces/"), f"it's saved in the folder {there}")
    file = PROJECT / there[0]
    check(pieces.Sending.path == there[0] and pieces.Sending.state == "waiting", "waits for Studio")

    check(answer(pieces=[{"id": "my_old_tower", "name": "Old Tower", "notes": ["A note."]}]) and pieces.Sending.state == "done", f"it worked: {pieces.Sending.lines}")
    check(answer(error="It's broken.") and pieces.Sending.state == "failed" and pieces.Sending.lines == ["It's broken."], "it didn't work")
    pieces.Sending.hash = "another version"
    check(not pieces.look(PROJECT), "an answer about an older version isn't one")
    pieces.Sending.since = time.monotonic() - pieces.NOBODY_THERE - 1
    check(pieces.look(PROJECT) and pieces.Sending.state == "nobody", f"nobody there: {pieces.Sending.lines}")

    painted(tower)
    before = file.stat().st_mtime_ns
    bpy.ops.wm.save_mainfile()
    check(file.stat().st_mtime_ns != before and pieces.Sending.state == "waiting", "Ctrl+S sends it too")

    bpy.ops.wm.open_mainfile(filepath=str(file))
    planks = bpy.data.images["Planks"]
    check(planks.packed_file is not None and abs(planks.pixels[0] - 0.8) < 0.01, "what was painted is saved with the file")

    bpy.ops.wm.read_factory_settings(use_empty=True)
    refused(lambda: bpy.ops.ro.send_piece(file_name=file.stem), "already a piece file", "a taken file name")
    bpy.context.scene["ro_map_copy"] = "Meadow"
    refused(lambda: bpy.ops.ro.send_piece(file_name="map"), "whole map", "a copy of a map")
    refused(lambda: bpy.ops.ro.export_level(), "", "a copy of a map isn't exported")
    check(len(list(PROJECT.rglob("*.blend"))) == 1, "nothing else was written")


try:
    main()
except Exception:  # noqa: BLE001
    traceback.print_exc()
    failures.append("it stopped early")
finally:
    shutil.rmtree(PROJECT, ignore_errors=True)
print(f"RESULT {'FAIL' if failures else 'PASS'} ({len(failures)} failure(s))")
sys.stdout.flush()
os._exit(1 if failures else 0)
