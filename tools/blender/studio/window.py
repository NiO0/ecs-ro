"""Runs when Studio opens Blender's window. If the RO Level Tools add-on isn't installed, it's there for this
one time, straight from the project: nothing is installed and no setting of the owner's is changed."""

import sys
from pathlib import Path

import bpy

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))


def lend_addon():
    if not hasattr(bpy.types.Object, "ro"):
        import ro_level_tools

        ro_level_tools.register()
    elif not hasattr(bpy.types.Collection, "ro_piece"):  # an older one, from before there were pieces
        from ro_level_tools import pieces

        pieces.register()


def show_tab():
    """Turns the sidebar to the add-on's tab. A moment later: the sidebar must have been drawn once."""
    for window in bpy.context.window_manager.windows:
        for area in window.screen.areas:
            if area.type != "VIEW_3D":
                continue
            area.spaces.active.show_region_ui = True
            for region in area.regions:
                if region.type == "UI":
                    try:
                        region.active_panel_category = "RO Level"
                    except (AttributeError, TypeError):
                        pass
                    region.tag_redraw()
    return None


try:
    lend_addon()
    bpy.app.timers.register(show_tab, first_interval=0.6)
except Exception as e:  # noqa: BLE001 - the file opens all the same
    print(f"RO Level Tools couldn't be shown: {e}")
