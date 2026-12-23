"""Builds the levels' scenery with Blender:

    blender --background --factory-startup --python tools/levels/build.py -- [level ...]

With no level named it builds all three. Each one is painted and modelled from its own script
(test_field.py, meadow.py, training_area.py) with the shared textures and kit, checked (every
warp, NPC and monster ground must be reachable), saved as art/levels/<id>.blend and exported to
assets/levels/<id>/<id>.glb. The level files (`.level.ron`: spawns, warps, NPCs) are only read.

Building a level again replaces its .blend and .glb: once you edit one by hand in Blender, stop
building it here. Options: `--no-save` checks without writing the level.
"""

import importlib
import sys
import time
from pathlib import Path

sys.dont_write_bytecode = True
HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
sys.path.insert(0, str(HERE.parent / "blender"))

import bpy  # noqa: E402

import ro_level_tools  # noqa: E402
import shapes  # noqa: E402
import textures  # noqa: E402
from level import TEXTURES  # noqa: E402

LEVELS = ("test_field", "meadow", "training_area")


def main():
    args = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    wanted = [a for a in args if not a.startswith("--")] or list(LEVELS)
    start = time.time()
    pictures = textures.paint_all(TEXTURES)
    shapes.SIZES.update({n: (p.shape[1], p.shape[0]) for n, p in pictures.items()})
    ro_level_tools.register()
    failed = False
    for level_id in wanted:
        bpy.ops.wm.read_factory_settings(use_empty=True)
        if not hasattr(bpy.types.Scene, "ro_level"):
            ro_level_tools.register()
        level = importlib.import_module(level_id).build()
        problems = level.finish(**level.grass)
        failed |= bool(problems)
        if "--no-save" not in args:
            level.save()
        print(f"{level_id}: {time.time() - start:.0f} s")
    sys.exit(1 if failed else 0)


main()
