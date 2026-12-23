"""What the viewport draws over the level: the walk grid's edge, the player spawn and warp
cells, each spawner's area, each NPC's cell and facing, lamp ranges, and labels."""

from __future__ import annotations

import math

import blf
import bpy
import gpu
from bpy_extras.view3d_utils import location_3d_to_region_2d
from gpu_extras.batch import batch_for_shader
from mathutils import Vector

from . import level_io, markers

LIFT = 0.04  # lines float this far over the floor
COLORS = {
    "grid": (1.0, 1.0, 1.0, 0.35),
    "PLAYER_SPAWN": (0.3, 1.0, 0.4, 0.9),
    "SPAWNER": (1.0, 0.55, 0.15, 0.85),
    "WARP": (0.3, 0.85, 1.0, 0.9),
    "NPC": (1.0, 0.9, 0.3, 0.9),
    "INTERIOR": (0.8, 0.5, 1.0, 0.8),
    "LAMP": (1.0, 0.85, 0.5, 0.25),
}

_handles = []


def _cell_square(cell, z) -> list[tuple]:
    x0, y1 = cell[0], -cell[1]
    corners = [(x0, y1, z), (x0 + 1, y1, z), (x0 + 1, y1 - 1, z), (x0, y1 - 1, z)]
    return [p for i in range(4) for p in (corners[i], corners[(i + 1) % 4])]


def _circle(center, radius, z, segments=48) -> list[tuple]:
    points = [
        (center[0] + math.cos(t) * radius, center[1] + math.sin(t) * radius, z)
        for t in (2 * math.pi * i / segments for i in range(segments))
    ]
    return [p for i in range(segments) for p in (points[i], points[(i + 1) % segments])]


def _lines(scene) -> dict[str, list[tuple]]:
    s = scene.ro_level
    out: dict[str, list[tuple]] = {k: [] for k in COLORS}
    (gx, gz), (sx, sz) = s.grid_min, s.grid_size
    corners = [(gx, -gz, LIFT), (gx + sx, -gz, LIFT), (gx + sx, -(gz + sz), LIFT), (gx, -(gz + sz), LIFT)]
    out["grid"] = [p for i in range(4) for p in (corners[i], corners[(i + 1) % 4])]
    for obj in markers.markers(scene):
        at = obj.matrix_world.translation
        cell = level_io.cell_of(at)
        z = at.z + LIFT
        kind = obj.ro.kind
        if kind in ("PLAYER_SPAWN", "WARP", "NPC", "SPAWNER"):
            out[kind] += _cell_square(cell, z)
        if kind == "WARP":
            out[kind] += _circle(level_io.cell_center(cell), 0.42, z)
        elif kind == "SPAWNER":
            out[kind] += _circle(level_io.cell_center(cell), obj.ro.radius + 0.5, z)
        elif kind == "NPC":
            fx, fy = level_io.facing_vector(obj.ro.facing)
            c = Vector(level_io.cell_center(cell, z))
            tip = c + Vector((fx, fy, 0)) * 1.1
            side = Vector((-fy, fx, 0)) * 0.25
            back = c + Vector((fx, fy, 0)) * 0.75
            out[kind] += [tuple(c), tuple(tip), tuple(tip), tuple(back + side), tuple(tip), tuple(back - side)]
        elif kind == "INTERIOR":
            lo, hi = markers._bounds(obj)
            x0, x1, y0, y1 = round(lo.x), round(hi.x), round(lo.y), round(hi.y)
            zz = lo.z + LIFT
            c = [(x0, y0, zz), (x1, y0, zz), (x1, y1, zz), (x0, y1, zz)]
            out[kind] += [p for i in range(4) for p in (c[i], c[(i + 1) % 4])]
    for obj in markers.lamps(scene):
        at = obj.matrix_world.translation
        out["LAMP"] += _circle(at, obj.ro.lamp_range, at.z)
    return out


def _label(obj) -> str:
    ro = obj.ro
    if ro.kind == "PLAYER_SPAWN":
        return "Player spawn"
    if ro.kind == "SPAWNER":
        return f"{ro.mob or '?'} x{ro.count}  (r {ro.radius}, {ro.respawn_secs:g}s)"
    if ro.kind == "WARP":
        to = ro.warp_to.split("/")[1] if ro.warp_to.count("/") >= 2 else "?"
        return f"Warp to {to} {tuple(ro.warp_spawn)}"
    if ro.kind == "NPC":
        role = "" if ro.role == "NONE" else f" [{ro.role}]"
        return f"{ro.npc_name}{role}" + ("  guard" if ro.guard else "")
    if ro.kind == "INTERIOR":
        return f"{ro.room_name} (inside)"
    return ""


def draw_lines():
    scene = bpy.context.scene
    if scene is None or not scene.ro_level.level_id or not scene.ro_level.show_overlay:
        return
    try:
        shader = gpu.shader.from_builtin("POLYLINE_UNIFORM_COLOR")
    except (ValueError, SystemError):
        return
    region = bpy.context.region
    gpu.state.blend_set("ALPHA")
    gpu.state.depth_test_set("LESS_EQUAL")
    shader.bind()
    shader.uniform_float("viewportSize", (region.width, region.height))
    shader.uniform_float("lineWidth", 2.0)
    for kind, points in _lines(scene).items():
        if not points:
            continue
        shader.uniform_float("color", COLORS[kind])
        batch_for_shader(shader, "LINES", {"pos": points}).draw(shader)
    gpu.state.depth_test_set("NONE")
    gpu.state.blend_set("NONE")


def draw_labels():
    context = bpy.context
    scene = context.scene
    if scene is None or not scene.ro_level.level_id or not scene.ro_level.show_overlay or not scene.ro_level.show_labels:
        return
    region, view = context.region, context.region_data
    font = 0
    blf.size(font, 13)
    for obj in markers.markers(scene):
        text = _label(obj)
        at = location_3d_to_region_2d(region, view, obj.matrix_world.translation + Vector((0, 0, 0.1)))
        if not text or at is None:
            continue
        r, g, b, _ = COLORS.get(obj.ro.kind, (1, 1, 1, 1))
        width, _ = blf.dimensions(font, text)
        blf.color(font, 0.0, 0.0, 0.0, 0.8)
        blf.position(font, at.x - width / 2 + 1, at.y - 19, 0)
        blf.draw(font, text)
        blf.color(font, r, g, b, 1.0)
        blf.position(font, at.x - width / 2, at.y - 18, 0)
        blf.draw(font, text)


def register():
    _handles.append(bpy.types.SpaceView3D.draw_handler_add(draw_lines, (), "WINDOW", "POST_VIEW"))
    _handles.append(bpy.types.SpaceView3D.draw_handler_add(draw_labels, (), "WINDOW", "POST_PIXEL"))


def unregister():
    for handle in _handles:
        bpy.types.SpaceView3D.draw_handler_remove(handle, "WINDOW")
    _handles.clear()
