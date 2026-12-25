"""What the files that Studio makes for the owner have in common: a quiet way to see them well."""

from __future__ import annotations

import math

import bpy
from mathutils import Quaternion, Vector


def empty_scene(name):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.name = name
    scene.unit_settings.system, scene.unit_settings.scale_length = "METRIC", 1.0
    # Blender's own look (AgX) is paler than the game's colours; this one shows them as they are.
    scene.view_settings.view_transform, scene.view_settings.look = "Standard", "None"
    return scene


def daylight(scene, collection):
    """The game's sun and sky (src/look.rs), for looking at things in Blender."""
    world = bpy.data.worlds.new("Sky")
    if world.node_tree is None:
        world.use_nodes = True
    back = next(n for n in world.node_tree.nodes if n.type == "BACKGROUND")
    back.inputs[0].default_value, back.inputs[1].default_value = (0.86, 0.90, 1.0, 1), 0.46
    scene.world = world
    light = bpy.data.lights.new("Sun (Blender only)", "SUN")
    light.color, light.energy, light.angle = (1.0, 0.93, 0.80), 0.98 * math.pi, math.radians(2)
    sun = bpy.data.objects.new("Sun (Blender only)", light)
    a, b = math.radians(-35), math.radians(52)
    towards = Vector((math.sin(a) * math.cos(b), -math.cos(a) * math.cos(b), math.sin(b)))
    sun.rotation_mode = "QUATERNION"
    sun.rotation_quaternion = (-towards).to_track_quat("-Z", "Y")
    sun.location = (0, 0, 20)
    sun.hide_render = False
    collection.objects.link(sun)
    return sun


def look_at(middle, distance, yaw=20):
    """Every 3D view looks at a place from the south, slanting down as the game does."""
    turn = Quaternion((0, 0, 1), math.radians(yaw)) @ Quaternion((1, 0, 0), math.radians(58))
    for screen in bpy.data.screens:
        for area in screen.areas:
            if area.type != "VIEW_3D":
                continue
            space = area.spaces.active
            space.shading.type = "MATERIAL"
            space.shading.color_type = "TEXTURE"
            space.shading.use_scene_lights = space.shading.use_scene_world = True
            space.clip_end = 2000.0
            # The guide has cells of its own, in colours of its own, where Blender's lines would only confuse.
            space.shading.wireframe_color_type = "OBJECT"
            space.overlay.show_floor = space.overlay.show_axis_x = space.overlay.show_axis_y = False
            space.overlay.show_relationship_lines = False
            space.show_region_ui = True
            view = space.region_3d
            view.view_perspective = "PERSP"
            view.view_location, view.view_distance, view.view_rotation = middle, distance, turn


def save(path):
    bpy.ops.wm.save_as_mainfile(filepath=str(path), compress=True, check_existing=False)
