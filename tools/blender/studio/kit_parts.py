"""The kit's parts for Blender's Asset Browser: doors, windows, roofs, barrels, to drag into a piece.

    blender --background --factory-startup --disable-autoexec --python kit_parts.py -- <job.json>

The job: `{"category": one of the kit's, "out": an empty folder}`. Writes `parts.blend` there, with a picture of each part, and
`blender_assets.cats.txt`, the Asset Browser's list of folders, always for the whole kit.
One category at a time, so that a piece that's saved meanwhile needn't wait for all of them.
"""

from __future__ import annotations

import json
import os
import re
import struct
import sys
import uuid
from pathlib import Path

sys.dont_write_bytecode = True
HERE = Path(__file__).resolve().parent
sys.path[:0] = [str(HERE), str(HERE.parent), str(HERE.parents[1] / "levels")]

import bpy  # noqa: E402
import numpy as np  # noqa: E402

import export_kit as kit  # noqa: E402
import scene_setup  # noqa: E402
import shapes  # noqa: E402
import variant  # noqa: E402
from level import TEXTURES  # noqa: E402
from ro_level_tools import pieces, props  # noqa: E402

PICTURE = 128


def shelf(category):
    """The Asset Browser knows its folders by such numbers."""
    return str(uuid.uuid5(uuid.NAMESPACE_URL, f"ro-kit/{category}"))


def main(job):
    props.register()
    pieces.register_settings()
    scene_setup.empty_scene("Kit")
    kit.THUMB = PICTURE
    kit.list_all()
    for file in TEXTURES.glob("*.png"):
        shapes.SIZES[file.stem] = struct.unpack(">II", file.read_bytes()[16:24])
    stage = kit.Stage()
    camera = kit.Camera(stage)
    made, seen = {}, set()

    def slots(name):
        if name not in made:
            made[name] = variant.material(name, (TEXTURES / f"{name}.png").read_bytes())
        return made[name]

    for id, entry in variant.catalog().items():
        if entry["category"] != job["category"] or id not in kit.PIECES:
            continue
        groups = variant.parts_of(kit.PIECES[id])
        for name, _floor, _opens, moves, faces in groups:
            obj = variant.build(name, faces, moves, slots)
            mesh = obj.data
            spots = np.empty(len(mesh.vertices) * 3, np.float32)
            mesh.vertices.foreach_get("co", spots)
            # The same barrel stands in many pieces: once is enough.
            key = np.round(spots, 2).tobytes(), tuple(m.name for m in mesh.materials)
            if key in seen:
                bpy.data.objects.remove(obj)
                bpy.data.meshes.remove(mesh)
                continue
            seen.add(key)
            obj.name = mesh.name = entry["name"] if len(groups) == 1 else f"{re.sub(' [0-9]+$', '', name)} - {entry['name']}"
            stage.scenery.objects.link(obj)
            rgba = photo(camera, obj)
            stage.scenery.objects.unlink(obj)
            # It's held where it's dropped, turned as it was on its piece.
            obj.location = (0, 0, 0)
            obj.asset_mark()
            obj.asset_data.catalog_id = shelf(entry["category"])
            obj.asset_data.description = f"From \"{entry['name']}\""
            for tag in dict.fromkeys([id, *entry["tags"]]):
                obj.asset_data.tags.new(tag, skip_if_exists=True)
            preview = obj.preview_ensure()
            preview.image_size = (PICTURE, PICTURE)
            preview.image_pixels_float.foreach_set(rgba[::-1].astype(np.float32).ravel())
    empty = bpy.data.scenes.new("Kit parts")
    bpy.context.window.scene = empty
    for scene in [s for s in bpy.data.scenes if s != empty]:
        bpy.data.scenes.remove(scene)
    scene_setup.save(Path(job["out"]) / "parts.blend")
    folders = "".join(f"{shelf(c)}:{c}:{c}\n" for c in dict.fromkeys(e["category"] for e in variant.catalog().values()))
    Path(job["out"], "blender_assets.cats.txt").write_text(f"VERSION 1\n\n{folders}", encoding="utf-8")


def photo(camera, obj):
    bpy.context.view_layer.update()
    p = np.array([(obj.matrix_world @ v.co)[:] for v in obj.data.vertices])
    p = np.stack([p[:, 0], p[:, 2], -p[:, 1]], 1)
    x, y = p @ camera.side, p @ camera.up
    middle = camera.side * (x.min() + x.max()) / 2 + camera.up * (y.min() + y.max()) / 2
    return camera.look(middle, float(max(np.ptp(x), np.ptp(y), 0.05)) * 1.05, 16)


if __name__ == "__main__":
    main(json.loads(Path(sys.argv[sys.argv.index("--") + 1]).read_text(encoding="utf-8")))
    sys.stdout.flush()
    sys.stderr.flush()
    os._exit(0)
