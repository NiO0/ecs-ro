"""Markers: the Blender objects that stand for a level's gameplay entries, and the level they make.

- **Player spawn, warps:** empties on their cell.
- **Monster spawners, NPCs:** empties showing the monster's or character's sprite, standing on
  their cell (the picture follows the NPC's facing).
- **Interiors:** wire boxes over the room's floor cells, as tall as the lit room.
- **Lamps:** Blender point lights (watts × 683 = the game's lumens).

They live in the scene's "RO Markers" collection, hidden from rendering, so the glTF export
(renderable objects only) leaves them out: they go into the `.level.ron` instead.
"""

from __future__ import annotations

import json
import math
import shutil
import tempfile
from pathlib import Path

import bpy
import numpy as np
from mathutils import Vector

from . import catalog, level_io
from .props import assets_dir

LUMENS_PER_WATT = 683.0
COLLISION_PREFIX = "col_"
FLOOR_PREFIX = "floor_"
SWAY_PREFIX = "sway_"
COMMENT_KEYS = ("_note", "_trailing")


# ---------------------------------------------------------------- the markers collection

def markers_collection(scene) -> bpy.types.Collection:
    for coll in scene.collection.children:
        if coll.get("ro_markers"):
            return coll
    coll = bpy.data.collections.new("RO Markers")
    coll["ro_markers"] = True
    coll.hide_render = True
    scene.collection.children.link(coll)
    return coll


def markers(scene, kind: str | None = None) -> list[bpy.types.Object]:
    """The scene's markers (of one kind), in file order."""
    found = [o for o in scene.objects if o.ro.kind != "NONE" and (kind is None or o.ro.kind == kind)]
    return sorted(found, key=lambda o: (o.ro.order, o.name))


def lamps(scene) -> list[bpy.types.Object]:
    found = [o for o in scene.objects if o.type == "LIGHT" and o.data.type == "POINT"]
    return sorted(found, key=lambda o: (o.ro.order, o.name))


def _next_order(scene) -> int:
    return max((o.ro.order for o in scene.objects), default=0) + 1


# ---------------------------------------------------------------- the ground

def floor_height(context, x: float, y: float, default: float = 0.0) -> float:
    """The height of the highest `floor_` surface over Blender point (x, y)."""
    depsgraph = context.evaluated_depsgraph_get()
    origin = Vector((x, y, 1000.0))
    down = Vector((0.0, 0.0, -1.0))
    for _ in range(64):
        hit, location, _normal, _index, obj, _matrix = context.scene.ray_cast(depsgraph, origin, down)
        if not hit:
            return default
        if obj.name.startswith(FLOOR_PREFIX):
            return location.z
        origin = location + down * 0.001
    return default


def on_cell(context, cell) -> Vector:
    x, y, _ = level_io.cell_center(cell)
    return Vector((x, y, floor_height(context, x, y)))


# ---------------------------------------------------------------- sprite pictures

_sheets: dict[str, np.ndarray] = {}


def _sheet_pixels(path: Path) -> np.ndarray:
    """A sprite sheet's pixels, rows top first (RGBA floats)."""
    key = str(path)
    if key not in _sheets:
        image = bpy.data.images.load(key, check_existing=True)
        w, h = image.size
        flat = np.empty(w * h * 4, dtype=np.float32)
        image.pixels.foreach_get(flat)
        _sheets[key] = flat.reshape(h, w, 4)[::-1].copy()
        if image.users == 0:
            bpy.data.images.remove(image)
    return _sheets[key]


def compose(layers: list[catalog.Layer]) -> tuple[np.ndarray, tuple[float, float]]:
    """The layers drawn one over the other: the picture (rows top first) and where the feet are
    in it (px from its top-left corner)."""
    min_x = min(l.at[0] for l in layers)
    min_y = min(l.at[1] for l in layers)
    max_x = max(l.at[0] + l.rect[2] for l in layers)
    max_y = max(l.at[1] + l.rect[3] for l in layers)
    width, height = max(1, math.ceil(max_x - min_x)), max(1, math.ceil(max_y - min_y))
    canvas = np.zeros((height, width, 4), dtype=np.float32)
    for layer in layers:
        x, y, w, h = layer.rect
        src = _sheet_pixels(layer.image)[y:y + h, x:x + w]
        if layer.mirrored:
            src = src[:, ::-1]
        ox, oy = round(layer.at[0] - min_x), round(layer.at[1] - min_y)
        h, w = min(src.shape[0], height - oy), min(src.shape[1], width - ox)
        if h <= 0 or w <= 0:
            continue
        src = src[:h, :w]
        dst = canvas[oy:oy + h, ox:ox + w]
        a, da = src[..., 3:4], dst[..., 3:4]
        out_a = a + da * (1 - a)
        dst[..., :3] = (src[..., :3] * a + dst[..., :3] * da * (1 - a)) / np.maximum(out_a, 1e-6)
        dst[..., 3:4] = out_a
    return canvas, (-min_x, -min_y)


def picture_image(key: str, layers: list[catalog.Layer]):
    """A packed image of the picture (made once per look), its feet (px) and size."""
    name = f"RO {key}"
    image = bpy.data.images.get(name)
    if image is not None and "ro_feet" in image:
        return image, tuple(image["ro_feet"]), tuple(image.size)
    canvas, feet = compose(layers)
    height, width = canvas.shape[:2]
    image = bpy.data.images.new(name, width, height, alpha=True)
    image.pixels.foreach_set(canvas[::-1].ravel())
    image.pack()
    image["ro_feet"] = feet
    return image, feet, (width, height)


def refresh_picture(obj, context=None) -> None:
    """Shows the monster's or NPC's sprite on its marker (an empty)."""
    ro = obj.ro
    if obj.type != "EMPTY" or ro.kind not in ("NPC", "SPAWNER"):
        return
    assets = assets_dir(context)
    if assets is None:
        return
    if ro.kind == "NPC":
        body, head, hair, facing = ro.sprite, ro.head or None, ro.hair, ro.facing
    else:
        body, head, hair, facing = catalog.mob_sprite(assets, ro.mob), None, 0, "S"
    try:
        layers = catalog.picture(assets, body, head, hair, facing)
    except Exception:  # noqa: BLE001 - a missing or broken sheet shows a plain marker
        obj.empty_display_type = "CONE"
        obj.empty_display_size = 0.5
        return
    image, feet, (width, height) = picture_image(f"{body}|{head}|{hair}|{facing}", layers)
    ppu = catalog.pixels_per_unit(assets, body)
    obj.empty_display_type = "IMAGE"
    obj.data = image
    obj.empty_display_size = max(width, height) / ppu
    obj.empty_image_offset = (-feet[0] / width, -(height - feet[1]) / height)
    obj.empty_image_side = "DOUBLE_SIDED"
    obj.use_empty_image_alpha = True
    obj.color[3] = 1.0
    # Standing up, facing the game's camera (which looks north, from the south).
    obj.rotation_euler = (math.pi / 2, 0.0, 0.0)
    obj.lock_rotation = (True, True, True)


# ---------------------------------------------------------------- making markers

def _box_mesh() -> bpy.types.Mesh:
    mesh = bpy.data.meshes.get("RO Interior Box")
    if mesh is None:
        mesh = bpy.data.meshes.new("RO Interior Box")
        v = [(x, y, z) for x in (0, 1) for y in (0, 1) for z in (0, 1)]
        faces = [(0, 1, 3, 2), (4, 6, 7, 5), (0, 4, 5, 1), (2, 3, 7, 6), (0, 2, 6, 4), (1, 5, 7, 3)]
        mesh.from_pydata(v, [], faces)
    return mesh


_NAMES = {"PLAYER_SPAWN": "Player Spawn", "SPAWNER": "Spawner", "WARP": "Warp", "NPC": "NPC", "INTERIOR": "Interior"}


def new_marker(context, kind: str, location, **values) -> bpy.types.Object:
    """A marker of `kind` at `location` (Blender), with `values` for its settings."""
    scene = context.scene
    coll = markers_collection(scene)
    name = _NAMES[kind]
    if kind == "INTERIOR":
        obj = bpy.data.objects.new(values.get("room_name", name), _box_mesh().copy())
        obj.display_type = "WIRE"
        obj.show_name = True
    else:
        obj = bpy.data.objects.new(name, None)
    coll.objects.link(obj)
    obj.hide_render = True
    obj.location = location
    obj.ro.kind = kind
    obj.ro.order = _next_order(scene)
    for key, value in values.items():
        setattr(obj.ro, key, value)
    if kind == "PLAYER_SPAWN":
        obj.empty_display_type = "SINGLE_ARROW"
        obj.empty_display_size = 1.5
    elif kind == "WARP":
        obj.empty_display_type = "SPHERE"
        obj.empty_display_size = 0.45
    elif kind in ("NPC", "SPAWNER"):
        refresh_picture(obj, context)
    rename(obj)
    return obj


def rename(obj) -> None:
    """Names a marker after what it is (Blender adds .001 for repeats)."""
    ro = obj.ro
    name = {
        "PLAYER_SPAWN": "Player Spawn",
        "SPAWNER": f"Spawner {ro.mob or '?'}",
        "WARP": f"Warp to {Path(ro.warp_to).stem.split('.')[0] if ro.warp_to else '?'}",
        "NPC": f"NPC {ro.npc_name}",
        "INTERIOR": f"Interior {ro.room_name}",
    }.get(ro.kind)
    if name and not obj.name.startswith(name):
        obj.name = name


def new_lamp(context, location, color=(1.0, 0.8, 0.55), lumens=60000.0, range_=14.0, shadows=False):
    """A point light; `color` is sRGB, as in the `.level.ron`."""
    light = bpy.data.lights.new("Lamp", "POINT")
    light.color = [level_io.srgb_to_linear(c) for c in color]
    light.energy = lumens / LUMENS_PER_WATT
    light.use_shadow = shadows
    light.shadow_soft_size = 0.1
    obj = bpy.data.objects.new("Lamp", light)
    markers_collection(context.scene).objects.link(obj)
    obj.location = location
    obj.ro.order = _next_order(context.scene)
    obj.ro.lamp_range = range_
    obj.ro.lamp_shadows = shadows
    return obj


def _set_notes(obj, entry: dict) -> None:
    obj.ro.note = "\n".join(t for t in (entry.get("_note"),) if t)
    extra = {k: v for k, v in entry.items() if k.startswith("_") and k != "_note"}
    obj.ro.extra_notes = json.dumps(extra) if extra else ""


def _get_notes(obj) -> dict:
    out = json.loads(obj.ro.extra_notes) if obj.ro.extra_notes else {}
    if obj.ro.note:
        out["_note"] = obj.ro.note
    return out


# ---------------------------------------------------------------- level ↔ scene

def apply_level(context, level: dict) -> None:
    """Fills the scene's settings from a level dict and places its markers (the scenery, if any,
    should be in the scene already so the markers stand on its floors)."""
    s = context.scene.ro_level
    s.level_name = level["name"]
    kind, source = level["source"]
    s.builtin = source if kind == "Builtin" else ""
    s.grid_min = level["grid"]["min"]
    s.grid_size = level["grid"]["size"]
    s.max_step = level["max_step"]
    s.walkmap = level.get("walkmap") or ""
    s.music = level.get("music") or ""
    s.indoor_music = level.get("indoor_music") or ""
    s.notes = json.dumps({k: v for k, v in level.items() if k.startswith("_")})

    new_marker(context, "PLAYER_SPAWN", on_cell(context, level["player_spawn"]))
    for entry in level["spawners"]:
        obj = new_marker(context, "SPAWNER", on_cell(context, entry["center"]), mob=entry["mob"], count=entry["count"],
                         radius=entry["radius"], respawn_secs=entry["respawn_secs"])
        _set_notes(obj, entry)
    for entry in level["warps"]:
        obj = new_marker(context, "WARP", on_cell(context, entry["cell"]), warp_to=entry["to"], warp_spawn=entry["spawn"])
        _set_notes(obj, entry)
    for entry in level["npcs"]:
        guard = entry.get("guard")
        values = dict(
            npc_name=entry["name"], sprite=entry["sprite"], head=entry.get("head") or "", hair=entry["hair"],
            facing=entry["facing"], dialogue=entry["dialogue"], role=entry.get("role") or "NONE", guard=guard is not None,
        )
        if guard:
            values.update(guard_watch=guard["watch"], guard_leash=guard["leash"], guard_atk=guard["atk"],
                          guard_attack_delay=guard["attack_delay"], guard_speed=guard["speed"])
        obj = new_marker(context, "NPC", on_cell(context, entry["cell"]), **values)
        _set_notes(obj, entry)
    for entry in level["interiors"]:
        (mx, mz), (sx, sz) = entry["area"]["min"], entry["area"]["size"]
        floor = floor_height(context, mx + sx / 2, -(mz + sz / 2))
        cam = entry["camera"]
        obj = new_marker(
            context, "INTERIOR", Vector((mx, -(mz + sz), floor)), room_name=entry["name"],
            cutaway=", ".join(entry["cutaway"]), cam_yaw=cam["yaw"], cam_pitch=cam["pitch"],
            cam_view_height=cam["view_height"], cam_follow=cam["follow"], sun=entry["sun"], ambient=entry["ambient"],
        )
        obj.scale = (sx, sz, entry["height"])
        _set_notes(obj, entry)
    for entry in level["lamps"]:
        obj = new_lamp(context, Vector(level_io.game_to_blender(entry["position"])), entry["color"],
                       entry["intensity"], entry["range"], entry["shadows"])
        _set_notes(obj, entry)


def _bounds(obj) -> tuple[Vector, Vector]:
    corners = [obj.matrix_world @ Vector(c) for c in obj.bound_box]
    lo = Vector((min(c.x for c in corners), min(c.y for c in corners), min(c.z for c in corners)))
    hi = Vector((max(c.x for c in corners), max(c.y for c in corners), max(c.z for c in corners)))
    return lo, hi


def collect_level(context) -> tuple[dict, list[str]]:
    """The scene as a level dict, and what's wrong with it (to warn about)."""
    scene = context.scene
    s = scene.ro_level
    assets = assets_dir(context)
    problems: list[str] = []
    level: dict = json.loads(s.notes) if s.notes else {}
    level.update(
        name=s.level_name or s.level_id,
        source=("Builtin", s.builtin) if s.builtin else ("Gltf", f"{s.level_id}.glb"),
        grid={"min": tuple(s.grid_min), "size": tuple(s.grid_size)},
        max_step=s.max_step,
        walkmap=s.walkmap or None,
        music=s.music or None,
        indoor_music=s.indoor_music or None,
        spawners=[], warps=[], lamps=[], npcs=[], interiors=[],
    )
    lo, size = level["grid"]["min"], level["grid"]["size"]

    def inside(cell) -> bool:
        return lo[0] <= cell[0] < lo[0] + size[0] and lo[1] <= cell[1] < lo[1] + size[1]

    def exists(path: str | None) -> bool:
        return not path or assets is None or (assets / path).is_file()

    spawns = markers(scene, "PLAYER_SPAWN")
    if not spawns:
        problems.append("No player spawn: add one (Place > Player Spawn)")
        level["player_spawn"] = (lo[0] + size[0] // 2, lo[1] + size[1] // 2)
    else:
        if len(spawns) > 1:
            problems.append(f"{len(spawns)} player spawns: using {spawns[0].name}")
        level["player_spawn"] = level_io.cell_of(spawns[0].matrix_world.translation)

    for obj in markers(scene):
        ro, at = obj.ro, obj.matrix_world.translation
        cell = level_io.cell_of(at)
        entry = _get_notes(obj)
        if ro.kind == "SPAWNER":
            entry.update(mob=ro.mob, count=ro.count, center=cell, radius=ro.radius, respawn_secs=ro.respawn_secs)
            level["spawners"].append(entry)
            if not ro.mob or not exists(f"mobs/{ro.mob}.mob.ron"):
                problems.append(f"{obj.name}: unknown monster {ro.mob!r}")
        elif ro.kind == "WARP":
            entry.update(cell=cell, to=ro.warp_to, spawn=tuple(ro.warp_spawn))
            level["warps"].append(entry)
            if not ro.warp_to or not exists(ro.warp_to):
                problems.append(f"{obj.name}: pick the level it goes to")
            if cell == level["player_spawn"]:
                problems.append(f"{obj.name} sits on the player spawn")
        elif ro.kind == "NPC":
            guard = None
            if ro.guard:
                guard = {"watch": ro.guard_watch, "leash": ro.guard_leash, "atk": tuple(ro.guard_atk),
                         "attack_delay": ro.guard_attack_delay, "speed": ro.guard_speed}
            entry.update(name=ro.npc_name, sprite=ro.sprite, head=ro.head or None, hair=ro.hair, cell=cell,
                         facing=ro.facing, dialogue=ro.dialogue, role=None if ro.role == "NONE" else ro.role, guard=guard)
            level["npcs"].append(entry)
            for path in (ro.sprite, ro.head or None):
                if not path or not exists(path):
                    problems.append(f"{obj.name}: sprite {path!r} not found")
            if not exists(f"npcs/{ro.dialogue}.dialogue.ron"):
                problems.append(f"{obj.name}: dialogue {ro.dialogue!r} not found")
            if cell == level["player_spawn"]:
                problems.append(f"{obj.name} stands on the player spawn")
        elif ro.kind == "INTERIOR":
            b_lo, b_hi = _bounds(obj)
            x0, x1 = round(b_lo.x), round(b_hi.x)
            z0, z1 = round(-b_hi.y), round(-b_lo.y)
            entry.update(
                name=ro.room_name, area={"min": (x0, z0), "size": (max(1, x1 - x0), max(1, z1 - z0))},
                cutaway=[c.strip() for c in ro.cutaway.split(",") if c.strip()],
                camera={"yaw": ro.cam_yaw, "pitch": ro.cam_pitch, "view_height": ro.cam_view_height, "follow": ro.cam_follow},
                height=round(b_hi.z - b_lo.z, 2), sun=ro.sun, ambient=ro.ambient,
            )
            level["interiors"].append(entry)
            if not entry["cutaway"]:
                problems.append(f"{obj.name}: no cut-away objects (the roof would hide the room)")
            cell = (x0, z0)
        else:
            continue
        if not inside(cell):
            problems.append(f"{obj.name} is outside the grid")

    for obj in lamps(scene):
        entry = _get_notes(obj)
        entry.update(
            position=tuple(round(v, 2) for v in level_io.blender_to_game(obj.matrix_world.translation)),
            color=tuple(round(level_io.linear_to_srgb(c), 3) for c in obj.data.color),
            intensity=float(round(obj.data.energy * LUMENS_PER_WATT)),
            range=obj.ro.lamp_range,
            shadows=obj.ro.lamp_shadows,
        )
        level["lamps"].append(entry)
    return level, problems


# ---------------------------------------------------------------- export

def level_folder(context) -> Path | None:
    assets = assets_dir(context)
    s = context.scene.ro_level
    if assets is None or not s.level_id:
        return None
    return assets / "levels" / s.level_id


def level_asset_path(context) -> str:
    s = context.scene.ro_level
    return f"levels/{s.level_id}/{s.level_id}.level.ron"


def export_glb(context, target: Path) -> bool:
    """Exports the scene's renderable objects as the level's `.glb`. False when it didn't change
    (so a running game isn't made to rebuild the level for nothing)."""
    with tempfile.TemporaryDirectory() as tmp:
        out = Path(tmp) / target.name
        bpy.ops.export_scene.gltf(
            filepath=str(out),
            check_existing=False,
            export_format="GLB",
            use_renderable=True,
            use_active_scene=True,
            export_yup=True,
            export_apply=True,
            export_lights=False,
            export_cameras=False,
            export_extras=False,
        )
        if target.is_file() and target.read_bytes() == out.read_bytes():
            return False
        shutil.copyfile(out, target)
        return True


def export_level(context) -> tuple[list[str], list[str]]:
    """Writes the level's `.glb` (unless its scenery is built in code) and `.level.ron`. Returns
    what was written and the problems found."""
    s = context.scene.ro_level
    folder = level_folder(context)
    if folder is None:
        raise RuntimeError("Set the level ID (and the game project in the add-on preferences)")
    folder.mkdir(parents=True, exist_ok=True)
    level, problems = collect_level(context)
    written = []
    # The scenery first: the game rebuilds when the level file changes, and should find the
    # new glb by then.
    if not s.builtin and export_glb(context, folder / f"{s.level_id}.glb"):
        written.append(f"{s.level_id}.glb")
    if level_io.write(folder / f"{s.level_id}.level.ron", level):
        written.append(f"{s.level_id}.level.ron")
    return written, problems


# ---------------------------------------------------------------- what a mesh is to the game

def surface_notes(obj) -> list[str]:
    """What the game reads a mesh as, from its name and materials (src/level/bake.rs, ground.rs,
    world_curve.rs, interior.rs)."""
    notes = []
    if obj.name.startswith(COLLISION_PREFIX):
        notes.append("Collision box: blocks the cells under it, hidden in game")
        return notes
    if obj.name.startswith(FLOOR_PREFIX):
        notes.append("Floor: units walk on it (its height sets the cells')")
    for slot in obj.material_slots:
        if slot.material is None:
            continue
        name = slot.material.name.lower()
        if name.startswith(SWAY_PREFIX):
            notes.append(f"'{slot.material.name}': sways in the wind (needs the Sway UV map)")
        if "grass_tall" in name:
            notes.append(f"'{slot.material.name}': tall grass (players can hide in it)")
        elif "grass_short" in name:
            notes.append(f"'{slot.material.name}': short grass")
        elif any(w in name for w in ("leaf", "leaves", "pine", "needle", "canopy")):
            notes.append(f"'{slot.material.name}': tree crown")
        elif "fire" in name or "flame" in name:
            notes.append(f"'{slot.material.name}': fire (crackles nearby)")
        else:
            ground = classify(name)
            if ground:
                notes.append(f"'{slot.material.name}': {ground} ground (footsteps)")
    for room in markers(bpy.context.scene, "INTERIOR"):
        prefixes = [c.strip() for c in room.ro.cutaway.split(",") if c.strip()]
        if any(obj.name.startswith(p) for p in prefixes):
            notes.append(f"Fades away inside {room.ro.room_name}")
    return notes


def classify(material: str) -> str | None:
    """The ground a material name means (keep in step with `classify` in src/level/ground.rs)."""
    has = lambda words: any(w in material for w in words)  # noqa: E731
    if has(["water", "river", "pond", "lake"]):
        return "water"
    if has(["rug", "carpet", "mat", "blanket", "linen", "straw"]):
        return "cloth"
    if has(["plank", "wood", "deck", "bridge", "crate"]):
        return "wood"
    if has(["stone", "rock", "brick", "cobble", "tile", "plaza", "slab", "pave", "marble", "castle"]):
        return "stone"
    if has(["dirt", "path", "mud", "soil", "sand", "gravel"]):
        return "dirt"
    if has(["grass", "meadow", "moss", "forest_floor", "lawn"]):
        return "grass"
    return None


def sway_uvs(obj) -> None:
    """Gives a grass mesh its "Sway" UV map (the second): each vertex's height above the base of
    its blade (the connected piece it belongs to), which is how far the wind moves it."""
    mesh = obj.data
    while len(mesh.uv_layers) < 1:
        mesh.uv_layers.new(name="UVMap")
    sway = mesh.uv_layers[1] if len(mesh.uv_layers) > 1 else mesh.uv_layers.new(name="Sway")
    # Blades: connected pieces (union-find over the edges).
    parent = list(range(len(mesh.vertices)))

    def root(i):
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    for edge in mesh.edges:
        a, b = root(edge.vertices[0]), root(edge.vertices[1])
        if a != b:
            parent[a] = b
    world = obj.matrix_world
    heights = [(world @ v.co).z for v in mesh.vertices]
    base: dict[int, float] = {}
    for i, h in enumerate(heights):
        r = root(i)
        base[r] = min(base.get(r, h), h)
    for loop in mesh.loops:
        i = loop.vertex_index
        sway.data[loop.index].uv = (heights[i] - base[root(i)], 0.0)
