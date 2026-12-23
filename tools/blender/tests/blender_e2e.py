"""End-to-end test of the add-on in Blender (no window):

    blender --background --factory-startup --python tools/blender/tests/blender_e2e.py -- <out_dir>

Opens the Meadow, the Training Area and the Test Field, exports them again as `blender_rt_<id>`
levels, starts a new level and places markers on it, and saves NPC pictures into <out_dir> to
look at. The `blender_rt_*` levels are deleted at the end, unless `--keep` comes after `--` (to
check them with `cargo dev -- --validate` or play them).
"""

import json
import re
import shutil
import struct
import sys
import traceback
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "tools" / "blender"))

import bpy  # noqa: E402

import ro_level_tools  # noqa: E402
from ro_level_tools import level_io, markers  # noqa: E402

ASSETS = ROOT / "assets"
ARGS = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
OUT = Path(next((a for a in ARGS if not a.startswith("--")), ROOT))
failures = []


def check(ok, what):
    print(("ok   " if ok else "FAIL ") + what)
    if not ok:
        failures.append(what)


def glb_json(path: Path) -> dict:
    data = path.read_bytes()
    length = struct.unpack_from("<I", data, 12)[0]
    return json.loads(data[20:20 + length])


def comparable(level: dict) -> dict:
    """A level without its comments, name and source (which a re-export changes)."""
    out = level_io.without_notes(level)
    out.pop("name"), out.pop("source")
    out["lamps"] = [dict(l, position=tuple(round(v, 1) for v in l["position"]),
                         color=tuple(round(c, 2) for c in l["color"])) for l in out["lamps"]]
    return out


def round_trip(level_path: str):
    original = level_io.read(ASSETS / level_path)
    level_id = level_path.split("/")[1]
    result = bpy.ops.ro.open_level(level=level_path)
    check(result == {"FINISHED"}, f"open {level_id}")
    scene = bpy.context.scene
    check(scene.name.startswith(level_id), f"{level_id}: opened in its own scene ({scene.name})")
    counts = {k: len(markers.markers(scene, k)) for k in ("PLAYER_SPAWN", "SPAWNER", "WARP", "NPC", "INTERIOR")}
    want = {"PLAYER_SPAWN": 1, "SPAWNER": len(original["spawners"]), "WARP": len(original["warps"]),
            "NPC": len(original["npcs"]), "INTERIOR": len(original["interiors"])}
    check(counts == want, f"{level_id}: markers {counts}")
    check(len(markers.lamps(scene)) == len(original["lamps"]), f"{level_id}: lamps")
    npcs = markers.markers(scene, "NPC")
    check(all(o.empty_display_type == "IMAGE" and o.data is not None for o in npcs), f"{level_id}: NPCs show their sprites")

    scene.ro_level.level_id = f"blender_rt_{level_id}"
    result = bpy.ops.ro.export_level()
    check(result == {"FINISHED"}, f"{level_id}: export")
    folder = ASSETS / "levels" / f"blender_rt_{level_id}"
    exported = level_io.read(folder / f"blender_rt_{level_id}.level.ron")
    a, b = comparable(original), comparable(exported)
    for key in a:
        check(a[key] == b[key], f"{level_id}: {key} survives the round trip" + ("" if a[key] == b[key] else f"\n  {a[key]}\n  {b[key]}"))
    notes = lambda lv: [e.get("_note") for section in ("spawners", "warps", "npcs", "lamps") for e in lv[section]]  # noqa: E731
    check(notes(original) == notes(exported), f"{level_id}: entry comments kept")
    check(original.get("_header") == exported.get("_header"), f"{level_id}: header comment kept")
    if original["source"][0] == "Gltf":
        check_glb(scene, level_id, original, folder)
    # Exporting again with nothing changed writes nothing (so a running game isn't disturbed).
    written, _ = markers.export_level(bpy.context)
    check(written == [], f"{level_id}: a second export changes nothing ({written})")
    return scene


def check_glb(scene, level_id, original, folder):
    old = glb_json(ASSETS / "levels" / level_id / original["source"][1])
    new = glb_json(folder / f"blender_rt_{level_id}.glb")
    # Levels opened into one .blend share its object names, so later ones get .001 suffixes.
    plain = lambda name: re.sub(r"\.\d{3}$", "", name or "")  # noqa: E731
    old_names = {plain(n.get("name")) for n in old["nodes"]}
    new_names = {plain(n.get("name")) for n in new["nodes"]}
    for prefix in ("floor_", "col_"):
        check({n for n in old_names if n.startswith(prefix)} <= new_names, f"{level_id}: every {prefix} object exported")
    marker_names = {plain(o.name) for o in scene.objects if o.ro.kind != "NONE" or o.type == "LIGHT"}
    check(not (marker_names & new_names), f"{level_id}: markers and lamps left out of the glb")
    check(all(s.get("magFilter") == 9728 for s in new.get("samplers", [])), f"{level_id}: textures stay nearest-filtered")
    old_uv1 = sum("TEXCOORD_1" in p["attributes"] for m in old["meshes"] for p in m["primitives"])
    new_uv1 = sum("TEXCOORD_1" in p["attributes"] for m in new["meshes"] for p in m["primitives"])
    check(new_uv1 >= old_uv1, f"{level_id}: sway UVs kept ({old_uv1} -> {new_uv1} primitives)")
    if "KHR_materials_unlit" in (old.get("extensionsUsed") or []):
        check("KHR_materials_unlit" in (new.get("extensionsUsed") or []), f"{level_id}: unlit materials kept")
    old_sway = sorted(plain(m["name"]) for m in old.get("materials", []) if m["name"].startswith("sway_"))
    new_sway = sorted(plain(m["name"]) for m in new.get("materials", []) if m["name"].startswith("sway_"))
    check(old_sway == new_sway, f"{level_id}: sway_ materials keep their names")


def new_level():
    result = bpy.ops.ro.new_level(level_id="blender_rt_new", level_name="Blender Test", width=24, depth=20)
    check(result == {"FINISHED"}, "new level")
    scene = bpy.context.scene
    for kind, cell in (("SPAWNER", (4, 3)), ("NPC", (-3, -2)), ("WARP", (10, 0)), ("LAMP", (0, 4)), ("INTERIOR", (-8, 4))):
        scene.cursor.location = level_io.cell_center(cell)
        check(bpy.ops.ro.add_marker(kind=kind) == {"FINISHED"}, f"place {kind}")
    warp = markers.markers(scene, "WARP")[0]
    warp.ro.warp_to = "levels/meadow/meadow.level.ron"
    warp.ro.warp_spawn = (-30, 2)
    npc = markers.markers(scene, "NPC")[0]
    npc.ro.npc_name, npc.ro.head, npc.ro.hair, npc.ro.facing = "Tester", "sprites/female_heads.sprite.ron", 5, "SE"
    npc.ro.note = "Placed by the Blender test."
    room = markers.markers(scene, "INTERIOR")[0]
    room.ro.cutaway = "floor_ground"
    check(npc.empty_display_type == "IMAGE", "a new NPC shows its sprite")
    written, problems = markers.export_level(bpy.context)
    check("blender_rt_new.level.ron" in written and "blender_rt_new.glb" in written, f"new level written ({written})")
    check(not problems, f"new level has no problems {problems}")
    level = level_io.read(ASSETS / "levels/blender_rt_new/blender_rt_new.level.ron")
    check(level["spawners"][0]["center"] == (4, 3), f"spawner on its cell {level['spawners'][0]['center']}")
    check(level["npcs"][0]["cell"] == (-3, -2) and level["npcs"][0]["facing"] == "SE", "NPC on its cell, facing SE")
    check(level["npcs"][0].get("_note") == "Placed by the Blender test.", "a marker's note becomes a comment")
    check(level["interiors"][0]["area"] == {"min": (-8, 4), "size": (6, 5)}, f"interior area {level['interiors'][0]['area']}")
    check(level["lamps"][0]["intensity"] == 60000.0, f"lamp lumens {level['lamps'][0]['intensity']}")


def pictures():
    for name, body, head, hair, facing in (
        ("innkeeper_E", "sprites/gm_female_body.sprite.ron", "sprites/female_heads.sprite.ron", 9, "E"),
        ("instructor_SW", "sprites/archer_male_body.sprite.ron", "sprites/male_heads.sprite.ron", 2, "SW"),
        ("guard_S", "sprites/guard.sprite.ron", None, 0, "S"),
        ("job_master_N", "sprites/priest_female_body.sprite.ron", "sprites/female_heads.sprite.ron", 6, "N"),
    ):
        from ro_level_tools import catalog

        layers = catalog.picture(ASSETS, body, head, hair, facing)
        image, _, _ = markers.picture_image(f"test {name}", layers)
        image.filepath_raw = str(OUT / f"picture_{name}.png")
        image.file_format = "PNG"
        image.save()
    print(f"pictures saved in {OUT}")


try:
    for old in (ASSETS / "levels").glob("blender_rt_*"):
        shutil.rmtree(old)
    ro_level_tools.register()
    round_trip("levels/meadow/meadow.level.ron")
    round_trip("levels/training_area/training_area.level.ron")
    round_trip("levels/test_field/test_field.level.ron")
    new_level()
    pictures()
except Exception:  # noqa: BLE001
    traceback.print_exc()
    failures.append("exception")
if "--keep" not in sys.argv:
    for old in (ASSETS / "levels").glob("blender_rt_*"):
        shutil.rmtree(old)
print(f"RESULT {'FAIL' if failures else 'PASS'} ({len(failures)} failure(s))")
sys.stdout.flush()
# Blender's own exit code doesn't reflect the script's.
import os  # noqa: E402

os._exit(1 if failures else 0)
