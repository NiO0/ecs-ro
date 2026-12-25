"""The add-on's buttons."""

from __future__ import annotations

import math

import bpy
from bpy.props import EnumProperty, IntProperty, StringProperty
from mathutils import Vector

from . import catalog, game, level_io, markers
from .props import assets_dir


def _levels(self, context):
    assets = assets_dir(context)
    items = [(p, p.split("/")[1], p) for p in catalog.levels(assets)] if assets else []
    _levels.cache = items or [("", "(no levels found)", "")]
    return _levels.cache


def _cursor_cell(context) -> tuple[int, int]:
    return level_io.cell_of(context.scene.cursor.location)


def _fresh_scene(context, name: str):
    """A new, empty scene, made the active one."""
    scene = bpy.data.scenes.new(name)
    if context.window is not None:
        context.window.scene = scene
    return scene


def _set_up_views(context, scene) -> None:
    """Shows textures in solid view and frames the level from above."""
    screen = context.screen
    if screen is None:
        return
    s = scene.ro_level
    for area in screen.areas:
        if area.type != "VIEW_3D":
            continue
        space = area.spaces.active
        space.shading.color_type = "TEXTURE"
        space.clip_end = max(space.clip_end, 2000.0)
        view = space.region_3d
        if view is not None:
            cx = s.grid_min[0] + s.grid_size[0] / 2
            cy = -(s.grid_min[1] + s.grid_size[1] / 2)
            view.view_location = (cx, cy, 0.0)
            view.view_distance = max(s.grid_size) * 1.2


class RO_OT_open_level(bpy.types.Operator):
    """Open one of the game's levels in a new scene: its scenery (.glb) and its markers (.level.ron)"""

    bl_idname = "ro.open_level"
    bl_label = "Open Level"
    bl_options = {"REGISTER", "UNDO"}

    level: EnumProperty(name="Level", items=_levels)

    def invoke(self, context, event):
        return context.window_manager.invoke_props_dialog(self)

    def execute(self, context):
        assets = assets_dir(context)
        if assets is None or not self.level:
            self.report({"ERROR"}, "Game project not found: set it in the add-on preferences")
            return {"CANCELLED"}
        level_id = self.level.split("/")[1]
        level = level_io.read(assets / self.level)
        others = [s.ro_level.level_id for s in bpy.data.scenes if s.ro_level.level_id]
        if others:
            self.report({"WARNING"}, f"This file already holds {', '.join(others)}: repeated object names get .001 "
                                     "suffixes (harmless, but one level per .blend is tidier: File > New first)")
        scene = _fresh_scene(context, level_id)
        with context.temp_override(scene=scene, view_layer=scene.view_layers[0]):
            kind, source = level["source"]
            if kind == "Gltf":
                glb = assets / "levels" / level_id / source
                bpy.ops.import_scene.gltf(filepath=str(glb))
                # The scenery goes in its own collection, apart from the markers.
                scenery = bpy.data.collections.new("Scenery")
                scene.collection.children.link(scenery)
                for obj in list(scene.collection.objects):
                    scenery.objects.link(obj)
                    scene.collection.objects.unlink(obj)
                    # Collision boxes are hidden in game: wireframes here, so the walls show.
                    if obj.name.startswith(markers.COLLISION_PREFIX):
                        obj.display_type = "WIRE"
            scene.ro_level.level_id = level_id
            markers.apply_level(bpy.context, level)
        _set_up_views(context, scene)
        self.report({"INFO"}, f"Opened {level['name']}: save the .blend (as art/levels/{level_id}.blend) to keep it")
        return {"FINISHED"}


class RO_OT_new_level(bpy.types.Operator):
    """Start a new level in a new scene: a grass floor, a player spawn and the level settings"""

    bl_idname = "ro.new_level"
    bl_label = "New Level"
    bl_options = {"REGISTER", "UNDO"}

    level_id: StringProperty(name="ID", default="new_level", description="Folder and file name under assets/levels")
    level_name: StringProperty(name="Name", default="New Level")
    width: IntProperty(name="Width", default=40, min=4, max=512)
    depth: IntProperty(name="Depth", default=40, min=4, max=512)

    def invoke(self, context, event):
        return context.window_manager.invoke_props_dialog(self)

    def execute(self, context):
        level_id = bpy.path.clean_name(self.level_id).lower()
        assets = assets_dir(context)
        if assets is not None and (assets / "levels" / level_id).exists():
            self.report({"ERROR"}, f"assets/levels/{level_id} already exists: use Open Level")
            return {"CANCELLED"}
        scene = _fresh_scene(context, level_id)
        s = scene.ro_level
        s.level_id, s.level_name = level_id, self.level_name
        s.grid_min = (-(self.width // 2), -(self.depth // 2))
        s.grid_size = (self.width, self.depth)
        with context.temp_override(scene=scene, view_layer=scene.view_layers[0]):
            # Ground over the whole grid: Blender y runs north, the game's z south.
            x0, z0 = s.grid_min
            x1, z1 = x0 + self.width, z0 + self.depth
            mesh = bpy.data.meshes.new("floor_ground")
            mesh.from_pydata([(x0, -z1, 0), (x1, -z1, 0), (x1, -z0, 0), (x0, -z0, 0)], [], [(0, 1, 2, 3)])
            mesh.uv_layers.new(name="UVMap")
            for loop in mesh.loops:
                v = mesh.vertices[loop.vertex_index].co
                mesh.uv_layers[0].data[loop.index].uv = (v.x / 2, v.y / 2)
            # "grass" in the name: grass footsteps (see markers.classify).
            material = bpy.data.materials.new("grass")
            material.diffuse_color = (0.2, 0.42, 0.13, 1.0)
            if material.node_tree and "Principled BSDF" in material.node_tree.nodes:
                bsdf = material.node_tree.nodes["Principled BSDF"]
                bsdf.inputs["Base Color"].default_value = (0.2, 0.42, 0.13, 1.0)
                bsdf.inputs["Roughness"].default_value = 0.95
            mesh.materials.append(material)
            ground = bpy.data.objects.new("floor_ground", mesh)
            scenery = bpy.data.collections.new("Scenery")
            scene.collection.children.link(scenery)
            scenery.objects.link(ground)
            markers.new_marker(bpy.context, "PLAYER_SPAWN", Vector(level_io.cell_center((0, 0))))
            sun = bpy.data.objects.new("Sun (Blender only)", bpy.data.lights.new("Sun", "SUN"))
            sun.rotation_euler = (math.radians(50), 0, math.radians(30))
            scenery.objects.link(sun)
        _set_up_views(context, scene)
        self.report({"INFO"}, f"New level {level_id}: export it to create assets/levels/{level_id}/")
        return {"FINISHED"}


class RO_OT_export_level(bpy.types.Operator):
    """Write the level: its scenery as <id>.glb and its markers as <id>.level.ron (a running game rebuilds it)"""

    bl_idname = "ro.export_level"
    bl_label = "Export Level"

    def execute(self, context):
        if context.scene.get("ro_map_copy"):
            self.report({"ERROR"}, "This is a copy of a map. The map itself is changed in the Map Builder")
            return {"CANCELLED"}
        try:
            written, problems = markers.export_level(context)
        except RuntimeError as e:
            self.report({"ERROR"}, str(e))
            return {"CANCELLED"}
        for problem in problems:
            self.report({"WARNING"}, problem)
        what = ", ".join(written) if written else "nothing changed"
        self.report({"INFO"}, f"Exported {context.scene.ro_level.level_id}: {what}")
        return {"FINISHED"}


class RO_OT_play(bpy.types.Operator):
    """Export the level and play it in the game (if the game is already running, it rebuilds the level instead)"""

    bl_idname = "ro.play"
    bl_label = "Play"

    def execute(self, context):
        result = bpy.ops.ro.export_level()
        if result != {"FINISHED"}:
            return {"CANCELLED"}
        if game.running():
            self.report({"INFO"}, "The game is running: it rebuilds the level now")
            return {"FINISHED"}
        assets = assets_dir(context)
        at = _cursor_cell(context) if context.scene.ro_level.play_at_cursor else None
        try:
            game.play(assets.parent, markers.level_asset_path(context), at)
        except (RuntimeError, OSError) as e:
            self.report({"ERROR"}, str(e))
            return {"CANCELLED"}
        self.report({"INFO"}, "Starting the game (the first build takes a while: see its console)")
        return {"FINISHED"}


class RO_OT_validate(bpy.types.Operator):
    """Export, then run the game's content check (cargo run -- --validate) on every asset"""

    bl_idname = "ro.validate"
    bl_label = "Check Level"

    def execute(self, context):
        if bpy.ops.ro.export_level() != {"FINISHED"}:
            return {"CANCELLED"}
        assets = assets_dir(context)
        try:
            ok, lines = game.validate(assets.parent)
        except Exception as e:  # noqa: BLE001
            self.report({"ERROR"}, f"Couldn't run the check: {e}")
            return {"CANCELLED"}
        for line in lines:
            self.report({"INFO" if ok else "WARNING"}, line)
        self.report({"INFO"} if ok else {"ERROR"}, "No problems found" if ok else f"{len(lines)} line(s): see the Info log")
        return {"FINISHED"}


class RO_OT_add_marker(bpy.types.Operator):
    """Place a level marker on the cell under the 3D cursor"""

    bl_idname = "ro.add_marker"
    bl_label = "Add Marker"
    bl_options = {"REGISTER", "UNDO"}

    kind: EnumProperty(
        items=[
            ("PLAYER_SPAWN", "Player Spawn", ""),
            ("SPAWNER", "Monster Spawner", ""),
            ("WARP", "Warp", ""),
            ("NPC", "NPC", ""),
            ("INTERIOR", "Interior", ""),
            ("LAMP", "Lamp", ""),
        ]
    )

    def execute(self, context):
        cell = _cursor_cell(context)
        at = markers.on_cell(context, cell)
        if self.kind == "LAMP":
            obj = markers.new_lamp(context, at + Vector((0, 0, 2.5)))
        elif self.kind == "PLAYER_SPAWN" and markers.markers(context.scene, "PLAYER_SPAWN"):
            obj = markers.markers(context.scene, "PLAYER_SPAWN")[0]
            obj.location = at
        elif self.kind == "INTERIOR":
            # The cursor's cell is the room's north-west corner; it reaches 6 cells east, 5 south.
            corner = Vector((cell[0], -(cell[1] + 5), at.z))
            obj = markers.new_marker(context, "INTERIOR", corner, room_name="Room", cutaway="")
            obj.scale = (6, 5, 3.2)
        else:
            values = {}
            if self.kind == "SPAWNER":
                mobs = catalog.mobs(assets_dir(context)) if assets_dir(context) else []
                values["mob"] = mobs[0][0] if mobs else ""
            obj = markers.new_marker(context, self.kind, at, **values)
        for other in context.selected_objects:
            other.select_set(False)
        obj.select_set(True)
        context.view_layer.objects.active = obj
        return {"FINISHED"}


class RO_OT_fit_grid(bpy.types.Operator):
    """Fit the level's grid to its floor_ meshes"""

    bl_idname = "ro.fit_grid"
    bl_label = "Fit Grid to Floors"
    bl_options = {"REGISTER", "UNDO"}

    def execute(self, context):
        floors = [o for o in context.scene.objects if o.type == "MESH" and o.name.startswith(markers.FLOOR_PREFIX)]
        if not floors:
            self.report({"ERROR"}, "No floor_ meshes in the scene")
            return {"CANCELLED"}
        los, his = zip(*(markers._bounds(o) for o in floors))
        x0, x1 = math.floor(min(v.x for v in los)), math.ceil(max(v.x for v in his))
        z0, z1 = math.floor(-max(v.y for v in his)), math.ceil(-min(v.y for v in los))
        s = context.scene.ro_level
        s.grid_min, s.grid_size = (x0, z0), (x1 - x0, z1 - z0)
        return {"FINISHED"}


class RO_OT_snap_markers(bpy.types.Operator):
    """Move the selected markers (or all of them) to the middle of their cells, on the floor"""

    bl_idname = "ro.snap_markers"
    bl_label = "Snap to Cells"
    bl_options = {"REGISTER", "UNDO"}

    def execute(self, context):
        chosen = [o for o in context.selected_objects if o.ro.kind not in ("NONE", "INTERIOR")]
        for obj in chosen or [o for o in markers.markers(context.scene) if o.ro.kind != "INTERIOR"]:
            obj.location = markers.on_cell(context, level_io.cell_of(obj.location))
        return {"FINISHED"}


class RO_OT_mark(bpy.types.Operator):
    """Name the selected meshes for the game"""

    bl_idname = "ro.mark"
    bl_label = "Mark"
    bl_options = {"REGISTER", "UNDO"}

    as_: EnumProperty(
        name="As",
        items=[
            ("FLOOR", "Floor", "Walkable: name it floor_*"),
            ("COLLISION", "Collision", "Blocks the cells under it: name it col_* (hidden in game)"),
            ("PLAIN", "Scenery", "Neither floor nor collision"),
        ],
    )

    def execute(self, context):
        prefixes = (markers.FLOOR_PREFIX, markers.COLLISION_PREFIX)
        for obj in context.selected_objects:
            if obj.type != "MESH":
                continue
            base = obj.name
            for p in prefixes:
                if base.startswith(p):
                    base = base[len(p):]
            prefix = {"FLOOR": markers.FLOOR_PREFIX, "COLLISION": markers.COLLISION_PREFIX, "PLAIN": ""}[self.as_]
            obj.name = prefix + base
            obj.display_type = "WIRE" if self.as_ == "COLLISION" else "TEXTURED"
        return {"FINISHED"}


class RO_OT_cut_away(bpy.types.Operator):
    """Make the selected objects fade away while the player is inside the active interior"""

    bl_idname = "ro.cut_away"
    bl_label = "Cut Away Selected"
    bl_options = {"REGISTER", "UNDO"}

    room: StringProperty(name="Interior")

    def execute(self, context):
        room = context.scene.objects.get(self.room)
        if room is None or room.ro.kind != "INTERIOR":
            self.report({"ERROR"}, "Pick an interior")
            return {"CANCELLED"}
        names = [c.strip() for c in room.ro.cutaway.split(",") if c.strip()]
        for obj in context.selected_objects:
            if obj != room and obj.ro.kind == "NONE" and not any(obj.name.startswith(n) for n in names):
                names.append(obj.name)
        room.ro.cutaway = ", ".join(names)
        return {"FINISHED"}


class RO_OT_sway(bpy.types.Operator):
    """Make the selected grass meshes sway in the wind: a Sway UV map (height above each blade's base) and a sway_ material name"""

    bl_idname = "ro.sway"
    bl_label = "Grass Sway"
    bl_options = {"REGISTER", "UNDO"}

    def execute(self, context):
        done = 0
        for obj in context.selected_objects:
            if obj.type != "MESH":
                continue
            markers.sway_uvs(obj)
            for slot in obj.material_slots:
                if slot.material and not slot.material.name.startswith(markers.SWAY_PREFIX):
                    slot.material.name = markers.SWAY_PREFIX + slot.material.name
            done += 1
        self.report({"INFO"}, f"{done} mesh(es) sway; name their materials *grass_tall* or *grass_short* to hide players / brush the pad")
        return {"FINISHED"}


class RO_OT_pixel_textures(bpy.types.Operator):
    """Set every image texture to Closest (nearest) filtering, so pixel art stays sharp in the game"""

    bl_idname = "ro.pixel_textures"
    bl_label = "Pixel-Sharp Textures"
    bl_options = {"REGISTER", "UNDO"}

    def execute(self, context):
        changed = 0
        for material in bpy.data.materials:
            if not material.node_tree:
                continue
            for node in material.node_tree.nodes:
                if node.type == "TEX_IMAGE" and node.interpolation != "Closest":
                    node.interpolation = "Closest"
                    changed += 1
        self.report({"INFO"}, f"{changed} texture(s) set to Closest")
        return {"FINISHED"}


class RO_OT_save_blend(bpy.types.Operator):
    """Save this file as art/levels/<id>.blend in the game project"""

    bl_idname = "ro.save_blend"
    bl_label = "Save to art/levels"

    def execute(self, context):
        assets = assets_dir(context)
        level_id = context.scene.ro_level.level_id
        if assets is None or not level_id:
            self.report({"ERROR"}, "Set the level ID first")
            return {"CANCELLED"}
        folder = assets.parent / "art" / "levels"
        folder.mkdir(parents=True, exist_ok=True)
        bpy.ops.wm.save_as_mainfile(filepath=str(folder / f"{level_id}.blend"))
        return {"FINISHED"}


CLASSES = (
    RO_OT_open_level,
    RO_OT_new_level,
    RO_OT_export_level,
    RO_OT_play,
    RO_OT_validate,
    RO_OT_add_marker,
    RO_OT_fit_grid,
    RO_OT_snap_markers,
    RO_OT_mark,
    RO_OT_cut_away,
    RO_OT_sway,
    RO_OT_pixel_textures,
    RO_OT_save_blend,
)


@bpy.app.handlers.persistent
def export_on_save(_dummy=None):
    """Saving the .blend exports the level too (see the "Export when saving" setting)."""
    context = bpy.context
    scene = context.scene
    if scene is None or not scene.ro_level.level_id or not scene.ro_level.export_on_save:
        return
    if scene.get("ro_map_copy"):  # a map of the Map Builder, opened to look at: never written back
        return
    try:
        markers.export_level(context)
    except Exception as e:  # noqa: BLE001 - never stop a save
        print(f"RO Level Tools: export failed: {e}")


def register():
    for cls in CLASSES:
        bpy.utils.register_class(cls)
    bpy.app.handlers.save_post.append(export_on_save)


def unregister():
    if export_on_save in bpy.app.handlers.save_post:
        bpy.app.handlers.save_post.remove(export_on_save)
    for cls in reversed(CLASSES):
        bpy.utils.unregister_class(cls)
