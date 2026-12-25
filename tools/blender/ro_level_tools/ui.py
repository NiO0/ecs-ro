"""The "RO Level" tab in the 3D view's sidebar (N)."""

from __future__ import annotations

import bpy

from . import game, markers
from .pieces import say
from .props import assets_dir


class _Panel:
    bl_space_type = "VIEW_3D"
    bl_region_type = "UI"
    bl_category = "RO Level"


class RO_PT_level(_Panel, bpy.types.Panel):
    bl_label = "Level"

    def draw(self, context):
        layout = self.layout
        s = context.scene.ro_level
        copy_of = context.scene.get("ro_map_copy")
        if copy_of:
            box = layout.box()
            say(box, context, f"A copy of the map \"{copy_of}\".", "INFO")
            say(box, context, "What you change here does not change the map in the Map Builder.")
            return
        assets = assets_dir(context)
        if assets is None:
            layout.label(text="Game project not found", icon="ERROR")
            layout.label(text="Set it in Preferences > Add-ons > RO Level Tools")
        row = layout.row(align=True)
        row.operator("ro.open_level", icon="FILE_FOLDER")
        row.operator("ro.new_level", icon="ADD")
        if not s.level_id:
            layout.label(text="Open a level, or start a new one", icon="INFO")
            return
        col = layout.column(align=True)
        col.prop(s, "level_id")
        col.prop(s, "level_name")
        col = layout.column(align=True)
        col.prop(s, "music", icon="SOUND")
        col.prop(s, "indoor_music", icon="HOME")
        layout.prop(s, "max_step")
        layout.prop(s, "walkmap", icon="IMAGE_DATA")
        box = layout.box()
        box.label(text="Walk grid (cells)", icon="GRID")
        row = box.row(align=True)
        row.prop(s, "grid_min", text="")
        row = box.row(align=True)
        row.prop(s, "grid_size", text="")
        box.operator("ro.fit_grid", icon="FULLSCREEN_ENTER")

        col = layout.column(align=True)
        row = col.row(align=True)
        row.scale_y = 1.4
        row.operator("ro.export_level", icon="EXPORT")
        row.operator("ro.play", icon="PLAY", text="Rebuild in Game" if game.running() else "Play")
        col.operator("ro.validate", icon="CHECKMARK")
        col = layout.column(align=True)
        col.prop(s, "play_at_cursor")
        col.prop(s, "export_on_save")
        row = layout.row(align=True)
        row.prop(s, "show_overlay", toggle=True, icon="OVERLAY")
        row.prop(s, "show_labels", toggle=True, icon="SMALL_CAPS")
        if assets is not None and not bpy.data.filepath:
            layout.operator("ro.save_blend", icon="FILE_TICK")


class RO_PT_place(_Panel, bpy.types.Panel):
    bl_label = "Place"
    bl_parent_id = "RO_PT_level"

    @classmethod
    def poll(cls, context):
        return bool(context.scene.ro_level.level_id)

    def draw(self, context):
        layout = self.layout
        layout.label(text="At the 3D cursor (Shift + right-click to move it):")
        grid = layout.grid_flow(columns=2, align=True)
        for kind, label, icon in (
            ("PLAYER_SPAWN", "Player Spawn", "ARMATURE_DATA"),
            ("SPAWNER", "Monsters", "GHOST_ENABLED"),
            ("NPC", "NPC", "USER"),
            ("WARP", "Warp", "FORCE_VORTEX"),
            ("LAMP", "Lamp", "LIGHT_POINT"),
            ("INTERIOR", "Interior", "HOME"),
        ):
            grid.operator("ro.add_marker", text=label, icon=icon).kind = kind
        layout.operator("ro.snap_markers", icon="SNAP_GRID")


class RO_PT_selected(_Panel, bpy.types.Panel):
    bl_label = "Selected"
    bl_parent_id = "RO_PT_level"

    @classmethod
    def poll(cls, context):
        return bool(context.scene.ro_level.level_id) and context.active_object is not None

    def draw(self, context):
        layout = self.layout
        obj = context.active_object
        ro = obj.ro
        layout.label(text=obj.name, icon="OBJECT_DATA")
        if ro.kind == "SPAWNER":
            layout.prop(ro, "mob")
            row = layout.row(align=True)
            row.prop(ro, "count")
            row.prop(ro, "radius")
            layout.prop(ro, "respawn_secs")
        elif ro.kind == "WARP":
            layout.prop(ro, "warp_to")
            layout.prop(ro, "warp_spawn")
        elif ro.kind == "NPC":
            layout.prop(ro, "npc_name")
            layout.prop(ro, "sprite")
            layout.prop(ro, "head")
            if ro.head:
                layout.prop(ro, "hair")
            layout.prop(ro, "facing")
            layout.prop(ro, "dialogue")
            layout.prop(ro, "role")
            layout.prop(ro, "guard")
            if ro.guard:
                col = layout.column(align=True)
                col.prop(ro, "guard_watch")
                col.prop(ro, "guard_leash")
                col.prop(ro, "guard_atk")
                col.prop(ro, "guard_attack_delay")
                col.prop(ro, "guard_speed")
        elif ro.kind == "INTERIOR":
            layout.prop(ro, "room_name")
            layout.label(text="Scale the box over the room's floor cells")
            layout.prop(ro, "cutaway")
            layout.operator("ro.cut_away", icon="MOD_BOOLEAN").room = obj.name
            box = layout.box()
            box.label(text="Camera indoors", icon="CAMERA_DATA")
            col = box.column(align=True)
            col.prop(ro, "cam_yaw")
            col.prop(ro, "cam_pitch")
            col.prop(ro, "cam_view_height")
            col.prop(ro, "cam_follow")
            col = layout.column(align=True)
            col.prop(ro, "sun")
            col.prop(ro, "ambient")
        elif obj.type == "LIGHT" and obj.data.type == "POINT":
            layout.label(text=f"Lamp: {obj.data.energy * markers.LUMENS_PER_WATT:,.0f} lumens in game", icon="LIGHT_POINT")
            layout.prop(obj.data, "color")
            layout.prop(obj.data, "energy", text="Power (W)")
            layout.prop(ro, "lamp_range")
            layout.prop(ro, "lamp_shadows")
        elif obj.type == "MESH":
            for note in markers.surface_notes(obj) or ["Scenery: drawn, not walked on"]:
                layout.label(text=note)
            row = layout.row(align=True)
            for as_, label in (("FLOOR", "Floor"), ("COLLISION", "Collision"), ("PLAIN", "Scenery")):
                row.operator("ro.mark", text=label).as_ = as_
            layout.operator("ro.sway", icon="FORCE_WIND")
            rooms = markers.markers(context.scene, "INTERIOR")
            for room in rooms:
                layout.operator("ro.cut_away", text=f"Fade inside {room.ro.room_name}", icon="MOD_BOOLEAN").room = room.name
            return
        else:
            layout.label(text="Not part of the level's data")
            return
        if ro.kind != "NONE" or obj.type == "LIGHT":
            layout.prop(ro, "note", icon="TEXT")


class RO_PT_tools(_Panel, bpy.types.Panel):
    bl_label = "Tools"
    bl_parent_id = "RO_PT_level"
    bl_options = {"DEFAULT_CLOSED"}

    @classmethod
    def poll(cls, context):
        return bool(context.scene.ro_level.level_id)

    def draw(self, context):
        layout = self.layout
        layout.operator("ro.pixel_textures", icon="TEXTURE")
        col = layout.column()
        col.label(text="Conventions (PLAN.md §6.1):")
        for line in (
            "1 m = 1 cell; north = +Y (top view)",
            "floor_*: walkable surfaces",
            "col_*: blocking boxes (hidden in game)",
            "Materials: grass_tall / grass_short / water,",
            "  stone, wood, dirt... set ground & sounds",
            "sway_* materials wave in the wind",
            "Hidden from render = not exported",
        ):
            col.label(text=line)


CLASSES = (RO_PT_level, RO_PT_place, RO_PT_selected, RO_PT_tools)


def register():
    for cls in CLASSES:
        bpy.utils.register_class(cls)


def unregister():
    for cls in reversed(CLASSES):
        bpy.utils.unregister_class(cls)
