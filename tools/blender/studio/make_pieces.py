"""Makes pieces for the Map Builder from a Blender file. Studio starts it, in the background:

    blender --background --factory-startup --disable-autoexec --python make_pieces.py -- <job.json>

The job: `{"file": a copy of the .blend, "folder": where the original is, "name": the file's name
without .blend, "out": an empty folder}`. It writes `<id>.glb` and `<id>.png` for each piece there and
`result.json`, which says what was made or why not. The original is never opened: Blender keeps files
open while it reads them, and a person saving at that moment would be told it can't be written.

The models come out just as the kit's do (tools/levels/export_kit.py), whose camera and exporter it uses.
"""

from __future__ import annotations

import json
import os
import sys
import traceback
from pathlib import Path

sys.dont_write_bytecode = True
HERE = Path(__file__).resolve().parent
sys.path[:0] = [str(HERE), str(HERE.parent), str(HERE.parents[1] / "levels")]

import bpy  # noqa: E402
import numpy as np  # noqa: E402

import export_kit as kit  # noqa: E402
import level  # noqa: E402
import looks  # noqa: E402
import paint  # noqa: E402
import shapes_of  # noqa: E402
import variant  # noqa: E402
from looks import Trouble  # noqa: E402
from ro_level_tools import markers  # noqa: E402
from ro_level_tools import pieces as addon_pieces  # noqa: E402
from ro_level_tools import props  # noqa: E402

CATEGORY = "My pieces"


def paint_all(chunks, found, folder, write_png):
    """Makes the pictures. Chunks that end up in one object, with one picture, are together: {((which part hides, role,
    what moves), picture's name): chunks}."""
    groups = {}

    def sort(name, chunks):
        for c in chunks:
            wet = name.startswith("water") and not name.startswith("waterfall")
            # The kit's own flowers only wave where the kit's do.
            waves = c.look.sway and (c.motion is not None or not c.look.kit)
            groups.setdefault(((c.opens, c.role, "water" if wet else "sway" if waves else ""), name), []).append(c)

    folder.mkdir(parents=True, exist_ok=True)
    for look in {id(c.look): c.look for c in chunks}.values():
        mine = [c for c in chunks if c.look is look]
        if look.kit:
            image = look.paint.image
            if image.packed_file and image.packed_file.data[:4] == b"\x89PNG":
                (folder / f"{look.kit}.png").write_bytes(image.packed_file.data)
            else:
                write_png(folder / f"{look.kit}.png", (looks.pixels_of(image) * 255).round().astype(np.uint8))
            sort(look.kit, mine)
            continue
        density = 0.0
        image = look.paint.image or (look.holes.image if look.holes else None)
        if image is not None:
            looks.pixels_of(image)  # says so if it's missing
            tri, uv = np.concatenate([c.p for c in mine]), np.concatenate([c.uv for c in mine]) * np.array(image.size[:])
            space = np.linalg.norm(np.cross(tri[:, 1] - tri[:, 0], tri[:, 2] - tri[:, 0]), axis=1).sum()
            u, v = uv[:, 1] - uv[:, 0], uv[:, 2] - uv[:, 0]
            density = float(np.sqrt(np.abs(u[:, 0] * v[:, 1] - u[:, 1] * v[:, 0]).sum() / max(space, 1e-9)))
        rgba = looks.picture_of(look, density, found.note)
        name = looks.game_name(look, rgba)
        write_png(folder / f"{name}.png", rgba)
        sort(name, mine)
    return groups


def blender_mesh(name, parts, material, flowing=False):
    """`parts`: {material's name: chunks}. Corners at the same spot are joined, as the exporter likes it."""
    chunks = [c for cs in parts.values() for c in cs]
    slot = np.concatenate([np.full(len(c.p), i) for i, cs in enumerate(parts.values()) for c in cs])
    p, n, uv, color = (np.concatenate([getattr(c, k) for c in chunks]) for k in ("p", "n", "uv", "c"))
    # A face and its back can't share their corners: Blender would take one for a mistake.
    side = np.concatenate([np.full(len(c.p) * 3, c.back) for c in chunks])
    spots, index = np.unique(np.column_stack([np.round(p.reshape(-1, 3), 5), side]), axis=0, return_inverse=True)
    spots, index = spots[:, :3], index.reshape(-1, 3)
    good = (index[:, 0] != index[:, 1]) & (index[:, 1] != index[:, 2]) & (index[:, 2] != index[:, 0])
    index, slot, n, uv, color = index[good], slot[good], n[good], uv[good], color[good]
    count = len(index)
    mesh = bpy.data.meshes.new(name)
    mesh.vertices.add(len(spots))
    mesh.vertices.foreach_set("co", spots.astype(np.float32).ravel())
    mesh.loops.add(count * 3)
    mesh.loops.foreach_set("vertex_index", index.astype(np.int32).ravel())
    mesh.polygons.add(count)
    mesh.polygons.foreach_set("loop_start", np.arange(0, count * 3, 3, dtype=np.int32))
    for called in parts:
        mesh.materials.append(material(called))
    mesh.polygons.foreach_set("material_index", slot.astype(np.int32))
    mesh.polygons.foreach_set("use_smooth", np.ones(count, bool))
    mesh.uv_layers.new(name="UVMap").data.foreach_set("uv", uv.astype(np.float32).ravel())
    if flowing:
        # What has no current of its own is still water. (V is upside down in the game: 1 is none.)
        motion = np.concatenate([np.full(c.uv.shape, (0.0, 1.0)) if c.motion is None else c.motion for c in chunks])[good]
        mesh.uv_layers.new(name=shapes_of.MOTION).data.foreach_set("uv", motion.astype(np.float32).ravel())
    shade = mesh.color_attributes.new("Shade", "FLOAT_COLOR", "CORNER")
    shade.data.foreach_set("color", np.dstack([np.clip(color, 0, 1), np.ones(color.shape[:2])]).astype(np.float32).ravel())
    mesh.update(calc_edges=True)
    mesh.normals_split_custom_set(n.reshape(-1, 3).astype(np.float32))
    return mesh


def make(job, result):
    out, name = Path(job["out"]), job["name"]
    shapes_of.open_file(Path(job["file"]), Path(job["folder"]))
    # Only so that what the add-on's panel stored in the file can be read.
    props.register()
    addon_pieces.register_settings()
    scene = bpy.context.scene
    if scene.get("ro_map_copy") or scene.ro_level.level_id:
        raise Trouble("This is a whole map, not a piece. Copy the model you want from it into a file of its own.")
    shapes_of.show_everything(bpy.context.view_layer)
    pieces, notes = shapes_of.pieces_in(scene, name)
    result["notes"] += notes
    if not pieces:
        result["empty"] = True
        return

    ready = []
    for found, chunks in zip(pieces, shapes_of.read_shapes(pieces)):
        try:
            id = f"my_{looks.slug(found.name, 'piece')[:60]}"
            if id in {r[0] for r in ready}:
                raise Trouble(f"Two pieces of this file are called \"{found.name}\". Give one of them another name.")
            chunks, about = shapes_of.shape_up(found, chunks)
            about.update(variant.recall(found, id, about))
            pictures = out / "pictures" / id
            groups = paint_all(chunks, found, pictures, paint.write_png)
            ready.append((id, found, about, groups, pictures))
        except Trouble as e:
            result["failed"].append(dict(name=found.name, message=str(e)))

    ready = [(id, found.name, found.notes, *rest) for id, found, *rest in ready]
    for piece in ready:
        # In an empty file, so that no name or setting of the person's gets in.
        bpy.ops.wm.read_factory_settings(use_empty=True)
        write(*piece, out, result)


def write(id, name, notes, about, groups, pictures, out, result):
    level.TEXTURES = pictures
    stage = kit.Stage()
    objects, points = [], []
    roles = {}
    for ((opens, role, moves), called), chunks in groups.items():
        # What moves is an object of its own: its second UV map is for a whole object or none of it. What is hidden
        # while someone is inside must start with the names the catalogue gives for that.
        whole = f"{id}_{opens}" if opens else id
        name_ = f"{whole}_{moves}" if moves == "water" or moves and opens else f"sway_{whole}" if moves else role + whole
        roles.setdefault((name_, moves), {}).setdefault(called, []).extend(chunks)
        points += [c.p.reshape(-1, 3) for c in chunks]
    for (called, moves), parts in sorted(roles.items()):
        obj = bpy.data.objects.new(called, blender_mesh(called, parts, stage.material, moves == "water"))
        stage.scenery.objects.link(obj)
        if moves == "sway":
            markers.sway_uvs(obj)
        objects.append(obj)
    markers.export_glb(bpy.context, out / f"{id}.glb")
    p = np.concatenate(points)
    kit.Camera(stage).shoot(np.stack([p[:, 0], p[:, 2], -p[:, 1]], 1), objects, kit.thumb_materials(stage), out / f"{id}.png")
    result["pieces"].append(kit.tidy_number(dict(id=id, name=name, category=CATEGORY, **about, notes=notes)))


def main():
    job = json.loads(Path(sys.argv[sys.argv.index("--") + 1]).read_text(encoding="utf-8"))
    result = dict(pieces=[], failed=[], notes=[], empty=False, error=None)
    try:
        make(job, result)
    except Trouble as e:
        result["error"] = str(e)
    except Exception as e:  # noqa: BLE001 - the person hears about it, and Studio's window has the rest
        traceback.print_exc()
        result["error"] = f"Something in this file is more than Studio can handle ({type(e).__name__}: {e})."
    Path(job["out"], "result.json").write_text(json.dumps(result, ensure_ascii=False), encoding="utf-8")


if __name__ == "__main__":
    main()
    # Blender takes a second to tidy up before it ends. Nothing here needs that, and somebody is waiting.
    sys.stdout.flush()
    sys.stderr.flush()
    os._exit(0)
