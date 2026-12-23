"""Opens Blender's window on a level with the add-on's sidebar showing, takes a screenshot of it
and quits (checks the panels and the viewport overlay draw without errors):

    blender --factory-startup --python tools/blender/tests/ui_check.py -- <screenshot.png> [level]
"""

import sys
import traceback
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "tools" / "blender"))

import bpy  # noqa: E402

import ro_level_tools  # noqa: E402
from ro_level_tools import markers  # noqa: E402

args = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
SHOT = args[0] if args else str(ROOT / "ui_check.png")
LEVEL = args[1] if len(args) > 1 else "levels/meadow/meadow.level.ron"


def view3d():
    for window in bpy.context.window_manager.windows:
        for area in window.screen.areas:
            if area.type == "VIEW_3D":
                return window, area
    return None, None


def step_open():
    try:
        window, area = view3d()
        with bpy.context.temp_override(window=window, area=area):
            bpy.ops.ro.open_level(level=LEVEL)
        scene = window.scene
        npc = markers.markers(scene, "NPC")[-1]
        for obj in scene.objects:
            obj.select_set(False)
        npc.select_set(True)
        window.view_layer.objects.active = npc
        space = area.spaces.active
        space.show_region_ui = True
        view = space.region_3d
        view.view_rotation = (0.92, 0.38, 0.0, 0.0)  # tilted, looking north
        view.view_perspective = "PERSP"
        bpy.context.window_manager.windows[0].screen  # noqa: B018
    except Exception:  # noqa: BLE001
        traceback.print_exc()
    return None


def step_shot():
    try:
        window, area = view3d()
        with bpy.context.temp_override(window=window, area=area):
            bpy.ops.screen.screenshot(filepath=SHOT)
        print("UI_SHOT", SHOT)
    except Exception:  # noqa: BLE001
        traceback.print_exc()
    bpy.ops.wm.quit_blender()
    return None


# Scripts can't pick the sidebar tab, so the panels go on the tab that's open (Item).
from ro_level_tools import ui  # noqa: E402

ui._Panel.bl_category = "Item"
ro_level_tools.register()
bpy.app.timers.register(step_open, first_interval=1.5)
bpy.app.timers.register(step_shot, first_interval=6.0)
