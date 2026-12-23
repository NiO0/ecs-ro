"""Tests for the add-on's plain-Python parts (no Blender needed):

    py tools/blender/tests/test_pure.py

Every RON file under assets/ must parse; every level must survive being read and written back
(same contents, comments kept); every NPC and monster in the levels must have a picture.
"""

import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "tools" / "blender"))

from ro_level_tools import catalog, level_io, ron  # noqa: E402

ASSETS = ROOT / "assets"


def test_every_ron_file_parses():
    files = [p for p in ASSETS.rglob("*.ron")]
    assert files
    for path in files:
        try:
            ron.load(path)
        except Exception as e:  # noqa: BLE001
            raise AssertionError(f"{path.relative_to(ROOT)}: {e}") from e


def test_levels_round_trip_with_their_comments():
    for path in catalog.levels(ASSETS):
        level = level_io.read(ASSETS / path)
        text = level_io.to_ron(level)
        again = level_io.from_ron(ron.loads(text))
        assert level_io.without_notes(again) == level_io.without_notes(level), path
        assert again == level, f"{path}: comments changed"
    training = level_io.read(ASSETS / "levels/training_area/training_area.level.ron")
    assert training["spawners"][0]["_note"].startswith("Meadow: passive Drops")
    assert training["spawners"][0]["_trailing"] == "kept clear of the inn"
    assert training["npcs"][4]["guard"] == {"watch": 7.0, "leash": 12.0, "atk": (30, 45), "attack_delay": 1.2, "speed": 5.0}


def test_numbers_read_back_as_floats():
    assert ron.number(240000.0, 0) == "240000.0"
    assert ron.number(6.0) == "6.0"
    assert ron.number(-15.95, 2) == "-15.95"
    assert ron.number(-0.0001) == "0.0"
    assert ron.loads('(a: Some((1, 2)), b: Gltf("x.glb"), c: SW, d: [], e: {"k": 1.5})') == {
        "a": (1, 2), "b": ron.Enum("Gltf", "x.glb"), "c": "SW", "d": [], "e": {"k": 1.5},
    }


def test_coordinates():
    assert level_io.cell_of((3.2, -5.7, 1.0)) == (3, 5)
    assert level_io.cell_center((3, 5)) == (3.5, -5.5, 0.0)
    assert level_io.blender_to_game((1.0, 2.0, 3.0)) == (1.0, 3.0, -2.0)
    assert level_io.game_to_blender(level_io.blender_to_game((1.0, 2.0, 3.0))) == (1.0, 2.0, 3.0)


def test_every_character_has_a_picture():
    for path in catalog.levels(ASSETS):
        level = level_io.read(ASSETS / path)
        for npc in level["npcs"]:
            layers = catalog.picture(ASSETS, npc["sprite"], npc["head"], npc["hair"], npc["facing"])
            assert layers and all(l.image.is_file() for l in layers), npc["name"]
            assert len(layers) == (2 if npc["head"] else 1), npc["name"]
            # The head sits above the feet, over the body.
            if npc["head"]:
                assert layers[1].at[1] < 0, npc["name"]
        for spawner in level["spawners"]:
            sprite = catalog.mob_sprite(ASSETS, spawner["mob"])
            assert catalog.picture(ASSETS, sprite), spawner["mob"]
    for facing in level_io.DIRECTIONS:
        assert catalog.picture(ASSETS, "sprites/gm_female_body.sprite.ron", "sprites/female_heads.sprite.ron", 3, facing)


def test_write_skips_unchanged_files():
    level = level_io.read(ASSETS / "levels/meadow/meadow.level.ron")
    with tempfile.TemporaryDirectory() as tmp:
        out = Path(tmp) / "meadow.level.ron"
        assert level_io.write(out, level)
        assert not level_io.write(out, level)


if __name__ == "__main__":
    failed = 0
    for name, fn in list(globals().items()):
        if name.startswith("test_") and callable(fn):
            try:
                fn()
                print(f"ok   {name}")
            except Exception as e:  # noqa: BLE001
                failed += 1
                print(f"FAIL {name}: {e}")
    sys.exit(1 if failed else 0)
