"""The add-on's settings: the level's (on the scene) and each marker's (on its object)."""

from __future__ import annotations

import bpy
from bpy.props import (
    BoolProperty,
    EnumProperty,
    FloatProperty,
    IntProperty,
    IntVectorProperty,
    PointerProperty,
    StringProperty,
)

from . import catalog, level_io


def assets_dir(context=None):
    """The game's `assets/` folder: from the add-on preferences, or found above this .blend file
    or above the add-on itself (it lives in the game's repository)."""
    prefs = preferences(context)
    for start in (prefs.project_dir if prefs else "", bpy.data.filepath, __file__):
        project = catalog.find_project(bpy.path.abspath(start) if start else "")
        if project:
            return project / "assets"
    return None


def preferences(context=None):
    context = context or bpy.context
    addon = context.preferences.addons.get(__package__)
    return addon.preferences if addon else None


def _search(listing):
    """A `search=` callback for a text field: the matching entries of `listing(assets)`."""

    def search(self, context, edit_text):
        assets = assets_dir(context)
        if not assets:
            return []
        needle = edit_text.lower()
        return [entry for entry in listing(assets) if needle in entry.lower()]

    return search


def _refresh(self, context):
    from . import markers

    obj = getattr(self, "id_data", None)
    if isinstance(obj, bpy.types.Object):
        markers.refresh_picture(obj, context)


KINDS = [
    ("NONE", "None", "Not a marker", "BLANK1", 0),
    ("PLAYER_SPAWN", "Player Spawn", "Where the player starts", "ARMATURE_DATA", 1),
    ("SPAWNER", "Monster Spawner", "Monsters appear around it and respawn", "GHOST_ENABLED", 2),
    ("WARP", "Warp", "Walking onto its cell goes to another level", "FORCE_VORTEX", 3),
    ("NPC", "NPC", "Someone to talk to", "USER", 4),
    ("INTERIOR", "Interior", "A building's room: standing inside takes the view indoors", "HOME", 5),
]
FACINGS = [(d, d, f"Facing {d}") for d in level_io.DIRECTIONS]
ROLES = [("NONE", "None", "No bubble over the head")] + [(r, r, f"Shows the {r} bubble") for r in level_io.ROLES]


class ROLevelSettings(bpy.types.PropertyGroup):
    level_id: StringProperty(
        name="Level ID",
        description="Folder and file name under assets/levels: <id>/<id>.level.ron and <id>.glb",
    )
    level_name: StringProperty(name="Name", description="Shown when entering the level")
    builtin: StringProperty(
        name="Built-in scenery",
        description="A level whose scenery is built in code (test_field): only the .level.ron is written",
    )
    max_step: FloatProperty(
        name="Max step", default=level_io.DEFAULT_MAX_STEP, min=0.05, max=5.0, step=10,
        description="Highest step between neighbouring cells' floors that can be walked (ramps and stairs); higher is a cliff",
    )
    walkmap: StringProperty(
        name="Walkmap", description="Optional walkmap.png next to the level file (replaces the col_ boxes)",
    )
    music: StringProperty(name="Music", search=_search(catalog.music), description="Background music (.wav)")
    indoor_music: StringProperty(
        name="Indoor music", search=_search(catalog.music),
        description="Music inside the level's buildings (empty: the outdoor music carries on)",
    )
    grid_min: IntVectorProperty(name="Grid min", size=2, default=(-20, -20), description="North-west cell (x, z)")
    grid_size: IntVectorProperty(name="Grid size", size=2, default=(40, 40), min=1, description="Cells across (x, z)")
    export_on_save: BoolProperty(
        name="Export when saving", default=True,
        description="Saving the .blend also exports the level, so a running game rebuilds it",
    )
    show_overlay: BoolProperty(name="Overlay", default=True, description="Draw the grid, spawn areas and warps")
    show_labels: BoolProperty(name="Labels", default=True, description="Name the markers in the viewport")
    play_at_cursor: BoolProperty(
        name="Start at the 3D cursor", default=True,
        description="Play starts the player on the cell under the 3D cursor (else at the player spawn)",
    )
    # The file's comments that don't belong to a marker (JSON), written back on export.
    notes: StringProperty(options={"HIDDEN"})


class ROMarker(bpy.types.PropertyGroup):
    kind: EnumProperty(name="Marker", items=KINDS, default="NONE")
    order: IntProperty(options={"HIDDEN"}, description="Keeps entries in their file order")
    note: StringProperty(name="Note", description="Written as a comment above the entry in the .level.ron")
    # Other comments kept from the file (JSON).
    extra_notes: StringProperty(options={"HIDDEN"})

    # Spawner.
    mob: StringProperty(
        name="Monster", search=_search(lambda a: [m for m, _ in catalog.mobs(a)]), update=_refresh,
        description="assets/mobs/<id>.mob.ron",
    )
    count: IntProperty(name="Count", default=5, min=1, max=200)
    radius: IntProperty(name="Radius", default=6, min=0, max=200, description="Cells around the centre they appear in")
    respawn_secs: FloatProperty(name="Respawn", default=6.0, min=0.0, unit="TIME_ABSOLUTE", description="Seconds")

    # Warp.
    warp_to: StringProperty(name="To", search=_search(catalog.levels), description="The level it goes to")
    warp_spawn: IntVectorProperty(name="Arrive at", size=2, description="The cell (x, z) the player arrives on there")

    # NPC.
    npc_name: StringProperty(name="Name", default="Villager")
    sprite: StringProperty(
        name="Body", search=_search(lambda a: catalog.sprites(a, heads=False)), update=_refresh,
        default="sprites/gm_female_body.sprite.ron",
    )
    head: StringProperty(
        name="Head", search=_search(lambda a: catalog.sprites(a, heads=True)), update=_refresh,
        description="For bodies drawn without a head",
    )
    hair: IntProperty(name="Hair", default=0, min=0, max=40, update=_refresh, description="Hairstyle row on the head sheet")
    facing: EnumProperty(name="Facing", items=FACINGS, default="S", update=_refresh)
    dialogue: StringProperty(
        name="Dialogue", search=_search(catalog.dialogues), default="guide",
        description="assets/npcs/<id>.dialogue.ron",
    )
    role: EnumProperty(name="Role", items=ROLES, default="Talk")
    guard: BoolProperty(name="Guard", description="Posted here, fighting monsters that come near")
    guard_watch: FloatProperty(name="Watch", default=7.0, min=0.5, description="Monsters this close to the post get fought")
    guard_leash: FloatProperty(name="Leash", default=12.0, min=0.5, description="A chase ends this far from the post")
    guard_atk: IntVectorProperty(name="Attack", size=2, default=(30, 45), min=0)
    guard_attack_delay: FloatProperty(name="Attack delay", default=1.2, min=0.1)
    guard_speed: FloatProperty(name="Speed", default=5.0, min=0.1)

    # Interior (a box: its footprint is the room's floor cells, its height how high it's lit).
    room_name: StringProperty(name="Name", default="Room")
    cutaway: StringProperty(
        name="Cut-away", default="",
        description="Comma-separated name prefixes of the objects that fade away inside (the roof, the walls in front)",
    )
    cam_yaw: FloatProperty(name="Yaw", default=0.0, min=-360.0, max=360.0, description="Degrees; 0 looks north")
    cam_pitch: FloatProperty(name="Pitch", default=38.0, min=10.0, max=80.0)
    cam_view_height: FloatProperty(name="View height", default=9.0, min=3.0, max=35.0)
    cam_follow: FloatProperty(name="Follow", default=0.25, min=0.0, max=1.0)
    sun: FloatProperty(name="Sun", default=0.15, min=0.0, max=1.0, description="Daylight indoors, as a share of outdoors")
    ambient: FloatProperty(name="Ambient", default=0.5, min=0.0, max=1.0)

    # Lamp (on point lights).
    lamp_range: FloatProperty(name="Range", default=14.0, min=0.5, max=200.0)
    lamp_shadows: BoolProperty(name="Shadows", default=False)


class ROPreferences(bpy.types.AddonPreferences):
    bl_idname = __package__

    project_dir: StringProperty(
        name="Game project",
        subtype="DIR_PATH",
        description="The game's folder (with Cargo.toml and assets/); found on its own when the add-on or the .blend is inside it",
    )

    def draw(self, context):
        self.layout.prop(self, "project_dir")
        assets = assets_dir(context)
        self.layout.label(text=f"Assets: {assets}" if assets else "Game project not found: set it above", icon="FILE_FOLDER")


CLASSES = (ROLevelSettings, ROMarker, ROPreferences)


def register():
    for cls in CLASSES:
        bpy.utils.register_class(cls)
    bpy.types.Scene.ro_level = PointerProperty(type=ROLevelSettings)
    bpy.types.Object.ro = PointerProperty(type=ROMarker)


def unregister():
    del bpy.types.Object.ro
    del bpy.types.Scene.ro_level
    for cls in reversed(CLASSES):
        bpy.utils.unregister_class(cls)
