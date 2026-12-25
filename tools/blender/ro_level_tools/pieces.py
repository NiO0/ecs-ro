"""The owner's own models as pieces of the Map Builder: "New Piece" and "Send to Map Builder".

A piece is a Blender file in the project's `art/pieces/`. The Map Builder's server (Studio) sees when
one is saved, makes a piece from it in the background (`tools/blender/studio/make_pieces.py`) and writes
down how it went in `art/pieces/built/pieces.json`, which is where the panel here reads it.
"""

from __future__ import annotations

import hashlib
import json
import math
import re
import time
from pathlib import Path

import bpy
from bpy.props import BoolProperty, EnumProperty, PointerProperty, StringProperty
from mathutils import Vector

from .props import assets_dir

FOLDER = "art/pieces"
GUIDE_CELLS = 7
PIXELS = 32  # to a metre, as everywhere in the game
# Studio looks after a moment, and starts Blender, which takes a few seconds.
NOBODY_THERE = 8.0
TOO_LONG = 150.0


class ROPieceSettings(bpy.types.PropertyGroup):
    walk: EnumProperty(
        name="Walking",
        items=[
            ("AUTO", "Walk around it", "Nobody walks through it. Works out by itself which cells it blocks; gates and arches stay open"),
            ("THROUGH", "Walk through it", "Blocks nothing: grass, a rug, something high up"),
            ("ON", "Walk on it", "People stand on top: a platform, a bridge, stairs"),
        ],
        default="AUTO",
    )


def register_settings():
    bpy.utils.register_class(ROPieceSettings)
    bpy.types.Collection.ro_piece = PointerProperty(type=ROPieceSettings)


# ---------------------------------------------------------------- the guide


def _part(collection, parent, name, data, at=(0, 0, 0), color=(1, 1, 1, 1), wire=True):
    obj = bpy.data.objects.new(name, data)
    obj["ro_guide_part"] = True
    obj.parent = parent
    obj.location = at
    obj.hide_render = obj.hide_select = True  # not part of the piece, and never in the way
    obj.color = color
    if wire and obj.type == "MESH":
        obj.display_type = "WIRE"
    collection.objects.link(obj)
    return obj


def _lines(name, points, edges):
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(points, edges, [])
    return mesh


def _pillar(name, rings):
    """A figure as plain as a chess pawn, to compare sizes with: [(radius, height)] from the ground up."""
    sides = 12
    points = [(r * math.cos(2 * math.pi * i / sides), r * math.sin(2 * math.pi * i / sides), z) for r, z in rings for i in range(sides)]
    faces = [(k * sides + i, k * sides + (i + 1) % sides, (k + 1) * sides + (i + 1) % sides, (k + 1) * sides + i) for k in range(len(rings) - 1) for i in range(sides)]
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(points, [], faces)
    return mesh


def add_guide(collection, at=(0, 0, 0), cells=(1, 1)):
    """Cells to build on, how tall a person is, and where the front is. None of it is in the piece. `cells`: how many it
    takes, across and deep; they are marked. As on the map, its middle is a cell's middle where that number is odd and
    the line between two where it's even."""
    guide = bpy.data.objects.new("Guide", None)
    guide["ro_guide"] = True
    guide.empty_display_type, guide.empty_display_size = "PLAIN_AXES", 0.5
    guide.location = at
    guide.hide_render = True
    collection.objects.link(guide)
    wide, deep = (max(GUIDE_CELLS - 1 + c % 2, c + 4) for c in cells)
    points, edges = [], []
    lines = [((i - wide / 2, -deep / 2, 0), (i - wide / 2, deep / 2, 0)) for i in range(wide + 1)]
    lines += [((-wide / 2, i - deep / 2, 0), (wide / 2, i - deep / 2, 0)) for i in range(deep + 1)]
    for a, b in lines:
        edges.append((len(points), len(points) + 1))
        points += [a, b]
    _part(collection, guide, "Guide cells", _lines("Guide cells", points, edges), color=(0.08, 0.3, 0.12, 1))
    # Its own cells a second time, a little smaller, so they stand out.
    x, y = cells[0] / 2 - 0.04, cells[1] / 2 - 0.04
    square = [(-x, -y, 0), (x, -y, 0), (x, y, 0), (-x, y, 0)]
    _part(collection, guide, "Guide middle", _lines("Guide middle", square, [(0, 1), (1, 2), (2, 3), (3, 0)]), color=(1, 0.45, 0, 1))
    y = -deep / 2 - 0.3
    arrow = [(0, y, 0), (0, y - 1.2, 0), (-0.35, y - 0.8, 0), (0.35, y - 0.8, 0)]
    _part(collection, guide, "Guide front", _lines("Guide front", arrow, [(0, 1), (1, 2), (1, 3)]), color=(1, 0.45, 0, 1))
    person = _pillar("Guide person", [(0.3, 0), (0.26, 0.1), (0.2, 0.9), (0.26, 1.35), (0.1, 1.5), (0.18, 1.6), (0.24, 1.78), (0.16, 1.95), (0.02, 2.0)])
    side = -max(2.0, cells[0] / 2 + 2.2)  # beside it
    front = -max(0.0, cells[1] / 2 - 0.5)
    _part(collection, guide, "Guide person", person, at=(side, front, 0), color=(0.03, 0.2, 0.6, 1))
    for name, text, place, turn in (
        ("Guide front text", "front", (0.5, y - 1.2, 0), (0, 0, 0)),
        ("Guide size text", "a person: 2 m", (side - 0.6, front, 2.15), (math.pi / 2, 0, 0)),
    ):
        curve = bpy.data.curves.new(name, "FONT")
        curve.body, curve.size = text, 0.32
        _part(collection, guide, name, curve, at=place, color=(1, 0.8, 0.2, 1)).rotation_euler = turn
    return guide


def guides(scene):
    return [o for o in scene.objects if o.get("ro_guide")]


def new_piece(scene, name, cells=(1, 1)):
    """A named collection with a guide, beside those already there."""
    collection = bpy.data.collections.new(name)
    scene.collection.children.link(collection)
    x = max((g.location.x + GUIDE_CELLS + 3 for g in guides(scene)), default=0.0)
    add_guide(collection, (x, 0, 0), cells)
    return collection


def piece_collections(scene):
    return [c for c in scene.collection.children if any(o.get("ro_guide") for o in c.objects)]


def active_piece(context):
    """The piece the person is working on: the one with the active object or collection."""
    mine = piece_collections(context.scene)
    chosen = context.view_layer.active_layer_collection.collection
    for c in mine:
        if chosen == c or chosen in c.children_recursive:
            return c
    obj = context.active_object
    for c in mine:
        if obj is not None and obj.name in c.all_objects:
            return c
    return mine[0] if len(mine) == 1 else None


# ---------------------------------------------------------------- how it went


def pieces_folder(context=None):
    assets = assets_dir(context)
    return assets.parent / FOLDER if assets else None


def inside_folder(context=None) -> str | None:
    """The open file as Studio calls it (`art/pieces/tower.blend`), if it is one of its files."""
    folder = pieces_folder(context)
    if folder is None or not bpy.data.filepath:
        return None
    try:
        rel = Path(bpy.data.filepath).resolve().relative_to(folder.resolve())
    except (ValueError, OSError):
        return None
    return None if rel.parts[0].lower() == "built" else f"{FOLDER}/{rel.as_posix()}"


class Sending:
    """What became of the last file sent. (One per Blender: it's about the file on the disk.)"""

    path = ""
    hash = ""
    since = 0.0
    state = ""  # "waiting", "done", "failed", "nobody"
    lines: list = []


def _read(file):
    try:
        return json.loads(file.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None


def look(project: Path) -> bool:
    """Reads how it went; True once that's settled."""
    s = Sending
    listed = (_read(project / FOLDER / "built" / "pieces.json") or {}).get("files", {})
    told = next((v for k, v in listed.items() if k.lower() == s.path.lower()), None)
    if told and told.get("hash") == s.hash:
        pieces = [p["name"] for p in told.get("pieces", [])]
        wrong = [told["error"]] if told.get("error") else []
        wrong += [f["message"] for f in told.get("failed", [])]
        notes = list(told.get("notes", [])) + [n for p in told.get("pieces", []) for n in p.get("notes", [])]
        if told.get("empty"):
            wrong.append("There is nothing in it yet. Make a model, then send it again.")
        s.state = "failed" if wrong else "done"
        s.lines = wrong + ([f"In the Map Builder now, under \"My pieces\": {', '.join(pieces)}"] if pieces else []) + notes
        return True
    waited = time.monotonic() - s.since
    at_work = _read(project / ".studio" / "blender" / "working.json")
    if waited > NOBODY_THERE and not at_work or waited > TOO_LONG:
        s.state = "nobody"
        s.lines = ["It's saved, but the Map Builder isn't running, so nobody has picked it up yet. Start studio.cmd: it does so by itself."]
        return True
    s.lines = ["Saved. The Map Builder is making the piece..."]
    return False


def _redraw():
    for window in bpy.context.window_manager.windows:
        for area in window.screen.areas:
            if area.type == "VIEW_3D":
                area.tag_redraw()


def _watch():
    project = assets_dir()
    settled = project is None or look(project.parent)
    _redraw()
    return None if settled else 0.5


def follow(path):
    """Waits for Studio's answer about the file as it is on the disk now."""
    s = Sending
    s.path, s.state, s.since = path, "waiting", time.monotonic()
    s.hash = hashlib.sha256(Path(bpy.data.filepath).read_bytes()).hexdigest()[:32]
    s.lines = ["Saved. Waiting for the Map Builder..."]
    if not bpy.app.timers.is_registered(_watch):
        bpy.app.timers.register(_watch, first_interval=0.5)


def file_name_for(name):
    """A plain file name, or "" if there's nothing left of it."""
    name = re.sub(r"[\x00-\x1f<>:\"/\\|?*]+", " ", name).strip(" .")
    return re.sub(r"\s+", "_", name.lower())[:60]


# ---------------------------------------------------------------- the buttons


class RO_OT_new_piece(bpy.types.Operator):
    """Start a new piece for the Map Builder: a collection with cells to build on and a figure as tall as a person"""

    bl_idname = "ro.new_piece"
    bl_label = "New Piece"
    bl_options = {"REGISTER", "UNDO"}

    piece_name: StringProperty(name="Name", default="My piece", maxlen=40, description="What the piece is called in the Map Builder")

    def invoke(self, context, event):
        return context.window_manager.invoke_props_dialog(self)

    def execute(self, context):
        name = self.piece_name.strip()
        if not name:
            self.report({"ERROR"}, "Give the piece a name")
            return {"CANCELLED"}
        scene = context.scene
        if any(c.name.lower() == name.lower() for c in scene.collection.children):
            self.report({"ERROR"}, f"There is already a collection called {name}. Choose another name")
            return {"CANCELLED"}
        scene.unit_settings.system, scene.unit_settings.scale_length = "METRIC", 1.0
        collection = new_piece(scene, name)
        # What's added from now on goes into it.
        layer = next((c for c in context.view_layer.layer_collection.children if c.collection == collection), None)
        if layer:
            context.view_layer.active_layer_collection = layer
        scene.cursor.location = next(o for o in collection.objects if o.get("ro_guide")).location
        self.report({"INFO"}, f"Build {name} on the orange cell, then press Send to Map Builder")
        return {"FINISHED"}


class RO_OT_send_piece(bpy.types.Operator):
    """Save this file, so that its models become pieces of the Map Builder, and say whether it worked"""

    bl_idname = "ro.send_piece"
    bl_label = "Send to Map Builder"

    file_name: StringProperty(name="File name", maxlen=60, description="What the file is called in the project's art/pieces folder")

    def invoke(self, context, event):
        if inside_folder(context):
            return self.execute(context)
        # The first time it needs a place to live.
        mine = piece_collections(context.scene)
        self.file_name = file_name_for(mine[0].name if mine else Path(bpy.data.filepath).stem) or "my_piece"
        return context.window_manager.invoke_props_dialog(self, width=380)

    def draw(self, context):
        self.layout.prop(self, "file_name")
        self.layout.label(text="It is saved in the game's art/pieces folder from now on.")

    def execute(self, context):
        folder = pieces_folder(context)
        if folder is None:
            self.report({"ERROR"}, "Game project not found: set it in the add-on preferences")
            return {"CANCELLED"}
        if context.scene.ro_level.level_id or context.scene.get("ro_map_copy"):
            self.report({"ERROR"}, "This file is a whole map, not a piece. Copy the model into a new file first")
            return {"CANCELLED"}
        if context.mode != "OBJECT" and context.active_object:
            bpy.ops.object.mode_set(mode="OBJECT")
        try:
            if inside_folder(context):
                bpy.ops.wm.save_mainfile()
            else:
                name = file_name_for(self.file_name.removesuffix(".blend"))
                if not name:
                    self.report({"ERROR"}, "Give the file a name")
                    return {"CANCELLED"}
                target = folder / f"{name}.blend"
                if target.exists():
                    self.report({"ERROR"}, f"There is already a piece file called {name}.blend. Choose another name")
                    return {"CANCELLED"}
                folder.mkdir(parents=True, exist_ok=True)
                bpy.ops.wm.save_as_mainfile(filepath=str(target))
        except RuntimeError as e:
            self.report({"ERROR"}, f"Couldn't save: {e}")
            return {"CANCELLED"}
        follow(inside_folder(context))
        self.report({"INFO"}, "Saved: the Map Builder makes the piece now")
        return {"FINISHED"}


# ---------------------------------------------------------------- pictures


def picture_node(material):
    """The node with the picture a material shows."""
    tree = material.node_tree if material else None
    nodes = [n for n in tree.nodes if n.type == "TEX_IMAGE"] if tree else []
    return next((n for n in nodes if n == tree.nodes.active), nodes[0] if nodes else None)


def lay_flat(mesh, scale, chosen, turned):
    """Lays the pictures on faces by their size, 32 pixels to a metre and upright, as the kit does it."""
    uv = (mesh.uv_layers.active or mesh.uv_layers.new(name="UVMap")).data
    for face in mesh.polygons:
        if chosen and not face.select:
            continue
        node = picture_node(mesh.materials[face.material_index]) if face.material_index < len(mesh.materials) else None
        w, h = node.image.size if node and node.image and min(node.image.size) > 0 else (PIXELS, PIXELS)
        normal = Vector(n / s if s else 0.0 for n, s in zip(face.normal, scale)).normalized()
        across = Vector((1, 0, 0)) if abs(normal.z) > 0.99 else Vector((0, 0, 1)).cross(normal).normalized()
        up = normal.cross(across)
        if normal.z < -0.99:
            up = Vector((0, 1, 0))
        if turned:
            across, up = up, -across
        for loop in face.loop_indices:
            p = mesh.vertices[mesh.loops[loop].vertex_index].co * scale
            uv[loop].uv = p.dot(across) * PIXELS / w, p.dot(up) * PIXELS / h


class RO_OT_lay_pictures(bpy.types.Operator):
    """Lay the pictures on what is selected with 32 pixels to a metre, like everything else in the game: for new parts, and for those that were stretched. In Edit Mode only on the selected faces"""

    bl_idname = "ro.lay_pictures"
    bl_label = "Lay Pictures at 32 px per Metre"
    bl_options = {"REGISTER", "UNDO"}

    turned: BoolProperty(name="Turned a quarter", description="For the grain of wood that should run the other way")

    @classmethod
    def poll(cls, context):
        return any(o.type == "MESH" for o in context.selected_objects)

    def execute(self, context):
        editing = context.mode == "EDIT_MESH"
        if editing:
            bpy.ops.object.mode_set(mode="OBJECT")
        for mesh, scale in {o.data: o.matrix_world.to_scale() for o in context.selected_objects if o.type == "MESH" and o.data.library is None}.items():
            lay_flat(mesh, scale, editing, self.turned)
        if editing:
            bpy.ops.object.mode_set(mode="EDIT")
        return {"FINISHED"}


@bpy.app.handlers.persistent
def _before_save(_dummy=None):
    """Blender saves a file without what was painted on its pictures, which is lost then. Here it's saved along."""
    try:
        if not inside_folder() and not piece_collections(bpy.context.scene):
            return
        for image in bpy.data.images:
            if image.is_dirty and image.library is None and (image.packed_file or image.source == "GENERATED"):
                image.pack()
    except Exception as e:  # noqa: BLE001 - never stop a save
        print(f"RO Level Tools: {e}")


@bpy.app.handlers.persistent
def _after_save(_dummy=None):
    """Plain Ctrl+S sends it as well, so the panel should tell about that too."""
    try:
        path = inside_folder()
        if path:
            follow(path)
    except Exception as e:  # noqa: BLE001 - never stop a save
        print(f"RO Level Tools: {e}")


# ---------------------------------------------------------------- the panel


def wrapped(text, width):
    """Lines of a text that fit the panel, which doesn't break them itself."""
    lines, line = [], ""
    for word in text.split():
        if line and len(line) + len(word) + 1 > width:
            lines.append(line)
            line = word
        else:
            line = f"{line} {word}".strip()
    return [*lines, line]


def say(layout, context, text, icon="NONE"):
    width = max(18, int(context.region.width / (7.2 * context.preferences.system.ui_scale)) - 6)
    column = layout.column(align=True)
    column.scale_y = 0.85
    for i, line in enumerate(wrapped(text, width)):
        column.label(text=line, icon=icon if i == 0 else "BLANK1" if icon != "NONE" else "NONE")


class RO_PT_pieces(bpy.types.Panel):
    bl_label = "Map Builder Pieces"
    bl_space_type = "VIEW_3D"
    bl_region_type = "UI"
    bl_category = "RO Level"
    bl_order = 0

    @classmethod
    def poll(cls, context):
        # A level or a copy of a map isn't a piece.
        return not context.scene.ro_level.level_id and not context.scene.get("ro_map_copy")

    def draw(self, context):
        layout = self.layout
        if pieces_folder(context) is None:
            say(layout, context, "Game project not found. Set it in Preferences > Add-ons > RO Level Tools.", "ERROR")
            return
        layout.operator("ro.new_piece", icon="ADD")
        row = layout.row()
        row.scale_y = 1.5
        row.operator("ro.send_piece", icon="EXPORT")
        piece = active_piece(context)
        if piece is not None:
            box = layout.box()
            box.label(text=piece.name, icon="OUTLINER_COLLECTION")
            box.prop(piece.ro_piece, "walk", text="")
        obj = context.active_object
        mats = [m for m in dict.fromkeys(slot.material for slot in obj.material_slots) if picture_node(m)] if obj and obj.select_get() and obj.type == "MESH" and not obj.get("ro_guide_part") else []
        if mats:
            box = layout.box()
            box.label(text=f"Pictures of {obj.name}", icon="IMAGE_DATA")
            for mat in mats[:8]:
                column = box.column(align=True)
                column.label(text=mat.name)
                column.template_ID(picture_node(mat), "image", new="image.new", open="image.open")
            box.operator("ro.lay_pictures", text="Lay at 32 px per metre", icon="UV")
        s = Sending
        if s.state and s.path == inside_folder(context):
            box = layout.box()
            icon = {"waiting": "SORTTIME", "done": "CHECKMARK", "failed": "ERROR", "nobody": "INFO"}[s.state]
            for i, line in enumerate(s.lines):
                say(box, context, line, icon if i == 0 else "DOT")


CLASSES = (RO_OT_new_piece, RO_OT_send_piece, RO_OT_lay_pictures, RO_PT_pieces)


def register():
    register_settings()
    for cls in CLASSES:
        bpy.utils.register_class(cls)
    bpy.app.handlers.save_pre.append(_before_save)
    bpy.app.handlers.save_post.append(_after_save)


def unregister():
    if bpy.app.timers.is_registered(_watch):
        bpy.app.timers.unregister(_watch)
    if _before_save in bpy.app.handlers.save_pre:
        bpy.app.handlers.save_pre.remove(_before_save)
    if _after_save in bpy.app.handlers.save_post:
        bpy.app.handlers.save_post.remove(_after_save)
    for cls in reversed(CLASSES):
        bpy.utils.unregister_class(cls)
    del bpy.types.Collection.ro_piece
    bpy.utils.unregister_class(ROPieceSettings)
