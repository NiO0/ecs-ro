"""The Test Field: a walled little town square with a zone for each of the game's systems.

        cliffs and woods
    den        town hall       slime meadow
      smith    fountain   healer
    practice   (spawn)   shop      -> east gate (Meadow)
    ruins      square
    orchard      |     garden, pond, cottage
             south gate (Training Area)

Tall things stand north of the open ground, low ones south of it, so the camera (looking north)
always sees where people walk.
"""

import math

import kit
from ground import disc, mound, path_distance, rect, smooth, union
from level import Level


def build():
    lv = Level("test_field", seed=3, margin=8)
    g, r = lv.ground, lv.r

    # ---- the lie of the land: cliffs to the north and west, soft rises in the fields
    def north(x):
        return -28.6 + 1.3 * math.sin(x * 0.33 + 0.8) + 0.8 * math.sin(x * 0.11)

    def west(z):
        return -29.4 + 0.9 * math.sin(z * 0.4)

    g.raise_where(lambda x, z: x < west(z), 3.0)
    g.raise_where(lambda x, z: z < north(x), 4.0)
    g.raise_where(lambda x, z: z < north(x) - 5 + math.sin(x * 0.5), 6.0)
    g.hills += [mound(21, -20, 9, 0.8), mound(13, -25, 5, 0.5), mound(-21, -21, 9, 0.9), mound(-19, 24, 9, 0.7), mound(26, 27, 6, 0.4)]

    # ---- the painted ground
    g.paint("lush", union(disc(22, -21, 10), disc(-20, 23, 8), disc(13, 23, 8)), 1.6)
    g.paint("dry", union(disc(-23, 8, 7, 1.3), disc(8, 27, 3.5), disc(27, 9, 4), disc(-11, 17, 3)), 1.4)
    g.paint("den", disc(-21, -20.5, 7.2, 1.15), 1.3)
    g.path("dirt", [(-8, -13), (-10.5, -17.5), (-16, -20)], 2.6)
    g.path("dirt", [(8, -13), (10.5, -17), (15, -19), (20, -20)], 2.4)
    g.path("dirt", [(-10, -1), (-15, 1), (-19, 4), (-24, 5)], 3.0)
    g.paint("dirt", disc(-20, 5, 5.5, 1.35), 1.2)
    g.path("dirt", [(1, 14), (7, 16.5), (13, 17.8), (20, 17), (24, 23.6)], 2.0)
    g.path("dirt", [(-1, 20), (-8, 20.5), (-14, 19)], 2.0)
    g.paint("soil", rect(8.6, 9.6, 17.4, 14.4), 0.12)
    pond = disc(12.5, 23.6, 4.0, 1.25)
    g.paint("sand", disc(12.5, 23.6, 5.0, 1.22), 0.5)
    g.hills.append(lambda x, z: -0.85 * basin(pond(x, z)) - 1.0 * deep(pond(x, z)))
    g.paint("cobble", path_distance([(8, 1), (17, 3), (24, 3), (46, 3)], 2.5), 0.45)
    g.paint("cobble", path_distance([(0, 3), (0, 12), (0, 46)], 2.6), 0.45)
    g.paint("cobble", rect(-5, -20, 5, -14), 0.4)
    g.paint("paving", union(rect(17.5, -1.2, 26.5, 1.0), rect(-19.4, -8.6, -10.6, -6.4), rect(10.6, -8.6, 19.4, -6.4)), 0.15)
    g.paint("plaza", disc(0, -5.5, 12.2))

    # ---- the square
    lv.place("fountain", 0, -5.5, kit.fountain, block=3.15, shade=4.4)
    for i, (x, z) in enumerate(((-7.4, -14.3), (7.4, -14.3), (-9.0, 4.9), (9.0, 4.9))):
        lv.place("lamp_post", x, z, kit.lamp_post, key="lamp_post", block=0.55)
    for x in (-4.6, 4.6):
        lv.place("flower_bed", x, -17.7, kit.planter, 4.2, 1.3, key="bed_long", block=(4.2, 1.2))
    for x, z, yaw in ((-6.7, -9.6, 40), (6.7, -9.6, -40), (-7.6, -4.4, 90)):
        lv.place("bench", x, z, kit.bench, key="bench", yaw=yaw, block=(2.2, 0.9))
    lv.place("notice_board", -9.7, -12.1, kit.notice_board, block=(3.2, 0.9), yaw=18)
    lv.place("stall", -11.6, 0.4, kit.stall, "red", "fruit", block=(4.0, 2.0))
    lv.place("stall", 11.4, -2.8, kit.stall, "blue", "bottles", block=(4.0, 2.0))
    lv.place("crate", -14.5, 0.3, kit.crate, key="crate", block=(0.9, 0.9), yaw=8)
    lv.place("barrel", 14.4, -3.4, kit.barrel, key="barrel", block=0.5)
    lv.place("sack", 14.6, -2.2, kit.sack, key="sack", block=0.5)

    # ---- buildings
    lv.place("town_hall", 0, -23.6, kit.house, 13.0, 7.6, 5.2, 4.2, "roof_blue", block=(13.4, 7.9), shade=2.0,
             windows=(-4.7, 4.7), upper_windows=(-5.0, -2.2, 2.2, 5.0), gable_front=(0, 5.4), chimney=(-4.4, -1.6), posts=(-2.5, 2.5))
    lv.place("hall_banner", -2.35, -19.65, kit.banner, 0, 4.9, 0.1, "blue", y=0)
    lv.place("hall_banner", 2.35, -19.65, kit.banner, 0, 4.9, 0.1, "blue", y=0)
    lv.place("smithy", -15, -11.8, kit.house, 8.6, 6.4, 4.9, 0.0, "roof_red", "plaster_warm", block=(8.9, 6.7), shade=1.8,
             door=1.6, windows=(-1.8,), chimney=(-2.6, -0.8), sign=("smith", 3.75), hood=True)
    lv.place("forge", -22.2, -10.2, kit.forge, block=(3.0, 2.2))
    lv.place("anvil", -20.6, -7.3, kit.anvil, block=0.6, yaw=20)
    lv.place("barrel", -20.4, -9.4, kit.barrel, key="barrel", block=0.5)
    lv.place("healers_house", 15, -11.8, kit.house, 8.6, 6.4, 4.9, 0.0, "roof_green", block=(8.9, 6.7), shade=1.8,
             door=-1.6, windows=(1.8,), chimney=(2.6, -0.8), sign=("potion", -3.75), ivy_at=3.4)
    lv.place("shop", 22, -4.4, kit.house, 8.2, 5.8, 4.8, 3.6, "roof_red", block=(8.5, 6.1), shade=1.8,
             door=-2.2, windows=(1.9,), upper_windows=(-2.0, 2.0), awning=("red", 1.9, 3.6))
    lv.place("cottage", 25, 21.4, kit.house, 6.8, 5.2, 4.7, 0.0, "roof_green", "plaster_warm", block=(7.1, 5.5), shade=1.6,
             door=-1.2, windows=(1.6,), chimney=(1.9, -0.9))
    for x, z in ((19.2, -8.2), (-10.6, -8.2)):
        lv.place("bush", x, z, kit.bush, "green", 0.8, key="bush_green_s", block=0.6)

    # ---- the smith's yard side: practice ruins to the west
    for x, z in ((-25, 0.5), (-21, 0.5), (-25, 4.5)):
        lv.place("column", x + 0.0, z, kit.column, 5.0, key="column", block=(1.4, 1.4))
    lv.place("column_broken", -21, 4.5, kit.column, 2.2, True, block=(1.4, 1.4))
    for x, z in ((-17.5, 3.5), (-15.5, 5.5), (-14.5, 6.5)):
        lv.place("crate", x, z, kit.crate, key="crate", block=(0.9, 0.9))
    lv.place("crate_stack", -18, 7, kit.crate, 2.0, block=(1.9, 1.9))
    lv.place("ruin", -28.5, 8, kit.ruin_wall, 6.0, 3.2, yaw=90, block=(6.0, 0.9))
    lv.place("ruin", -26, 11.5, kit.ruin_wall, 5.0, 2.6, block=(5.0, 0.9))
    lv.place("ruin", -20, 11.5, kit.ruin_wall, 6.0, 2.4, block=(6.0, 0.9))
    lv.place("ruin", -20, 13.5, kit.ruin_wall, 6.0, 1.6, block=(6.0, 0.9))
    for x, z, yaw in ((-13.5, 11, 0), (-10.5, 12.5, -15), (-7.8, 10.8, 12)):
        lv.place("dummy", x, z, kit.dummy, key="dummy", yaw=yaw, block=0.6)
    lv.place("hay", -11, 15.6, kit.hay, key="hay", block=1.2)

    # ---- garden, pond and orchard to the south
    lv.place("cabbages", 13, 12, kit.cabbages, 8.4, 3, block=(8.8, 4.6), shade=0.5)
    for x, z, w, yaw in ((13, 8.9, 10, 0), (7.8, 12, 6.2, 90), (18.2, 12, 6.2, 90)):
        lv.place("fence", x, z, kit.fence, w, yaw=yaw, block=(w, 0.8), key=f"fence_{w}")
    lv.place("scarecrow", 16.9, 13.9, kit.dummy, key="dummy", yaw=-20)
    lv.place("well", 6.6, 20.4, kit.well, block=1.4)
    lv.place("cart", -7.4, 24.2, kit.cart, block=(3.2, 2.2), yaw=-12)
    lv.place("hay", 20.4, 26.8, kit.hay, key="hay", block=1.2)
    for x, z in ((-24, 20), (-18.5, 21.5), (-13, 22.5), (-25, 26), (-19, 27), (-13, 27.4)):
        lv.tree(x, z, "olive" if (x + z) % 2 else "green", 0.88)
    lv.lake(pond, "water_pond", -0.32)
    for x, z in ((8.4, 20.6), (17.2, 21.0), (8.2, 26.2), (16.6, 26.6), (17.9, 23.6)):
        lv.place("reeds", x, z, reeds, key=f"reeds_{int(x) % 3}", y=-0.35)

    # ---- the slime meadow and the den
    for x, z in ((14, -27.2), (27.6, -26.4), (28.4, -13.6)):
        lv.place("rocks", x, z, kit.rocks, 1.15, key=f"rocks_{int(x) % 2}", block=1.3)
    for x, z in ((-27.2, -25.4), (-14.6, -26.6), (-27.6, -15.4)):
        lv.place("rocks", x, z, kit.rocks, 1.3, key=f"rocks_{int(-x) % 2}", block=1.4)
    for x, z in ((-25.2, -21.4), (-17, -25), (-22.6, -14.6), (-15.6, -16.9)):
        lv.tree(x, z, "dead", 1.0)

    # ---- walls: the east gate (towards the Meadow) and the south gate (Training Area)
    lv.place("east_wall", 31, -14.9, kit.castle_wall, 26.0, 3.4, 1.5, yaw=90, block=(26, 1.6))
    lv.place("east_wall", 31, 19.0, kit.castle_wall, 23.0, 2.2, 1.3, merlons=False, yaw=90, block=(23, 1.6))
    lv.place("gate_tower", 30.8, -1.2, kit.tower, 1.5, 6.4, "roof_red", block=1.9)
    lv.place("gate_pier", 31, 7.0, kit.pier, 2.3, 1.3, key="pier_south", block=(1.3, 1.3))
    lv.place("gate_banner", 30.8, 0.72, kit.banner, 0, 5.0, 0, "red")
    for x0, x1 in ((-29, -3.4), (3.4, 30.4)):
        n = round((x1 - x0) / 9)
        for i in range(n):
            w = (x1 - x0) / n
            lv.place("south_wall", x0 + (i + 0.5) * w, 30.6, kit.low_wall, w, block=(w + 0.02, 1.0))
    for x in (-3.6, 3.6):
        lv.place("gate_pier", x, 30.5, kit.pier, 2.3, 1.3, key="pier_south", block=(1.3, 1.3))
    lv.block(-32, 30, -3, 32)
    lv.block(4, 30, 32, 32)
    lv.block(31, -32, 32, 1)
    lv.block(31, 6, 32, 32)
    for x in (-9.5, -21, 9.8, 22):
        lv.place("hedge", x, 29.2, kit.hedge, 6.0, "green", blossoms=int(abs(x)) % 4, key=f"hedge_{int(abs(x)) % 4}", block=(6.0, 0.9))
    lv.place("signpost", 12.2, 6.9, kit.signpost, block=0.45, keep=1)

    # ---- trees: blossoms by the hall, woods on the cliffs and beyond the walls
    for x in (-9.6, 9.6):
        lv.tree(x, -19.9, "rose", 1.0)
    for x, z, kind in ((-28, -7, "green"), (-26.5, -11.2, "olive"), (27.5, -9.6, "green"), (-28, 16.5, "green"), (28.0, 15.4, "green"),
                       (21.4, 14.8, "olive"), (6.2, 27.4, "gold"), (28.6, 28.0, "green"), (-6.5, 17.2, "green"), (20, -27.4, "gold")):
        lv.tree(x, z, kind)
    lv.woods(lambda x, z: z < north(x) - 1.4 or x < west(z) - 1.4, 3.0, ("pine", "pine", "green", "olive"))
    lv.woods(lambda x, z: x > 33.6 and not 0 < z < 7, 3.8, ("green", "olive", "green", "pine"))
    lv.woods(lambda x, z: z > 36.5 and abs(x) > 4, 4.6, ("green", "olive"))
    for x, z in ((-27.6, -9.0), (12.4, -16.4), (27, -17), (-26.8, 13.4), (4.6, 23.2), (-4.9, 14.0), (19.6, 8.6), (28.2, 24.4), (-9.4, 25.8)):
        lv.place("bush", x, z, kit.bush, "green" if int(x) % 2 else "olive", key=f"bush_{int(x) % 2}", block=0.8, shade=1.6)

    def meadow(x, z):
        return math.hypot(x - 21, z + 20) < 10

    lv.grass = dict(tall=lambda x, z: 0.10 + (1.2 * lv.patches(x, z, 0.5) if meadow(x, z) else 0.15 * lv.patches(x, z)),
                    short=lambda x, z: 0.40 + 0.7 * lv.patches(x, z, 0.55),
                    flowers=lambda x, z: 0.5 * lv.patches(x, z, 0.4, 90) if meadow(x, z) else 0.05)
    return lv


def basin(d):
    """How deep into a pond a point is, 0 at the shore to 1, from its distance to the shore."""
    return smooth((0.7 - d) / 2.0)


def deep(d):
    """The hollow in the middle of a pond, past its shallow rim (add it to `basin`)."""
    return smooth((-0.7 - d) / 2.6)


def reeds(m, count=5):
    for _ in range(count):
        x, z = m.r.uniform(-0.8, 0.8), m.r.uniform(-0.5, 0.5)
        for a in (m.r.uniform(-20, 20), 90):
            with m.at(x, 0, z, a):
                m.picture("sway_reeds", (0, 0, 0), 1.0, 2.0, sway=True, normals=[(0, 1, 0.3)] * 4, shade=[0.6, 0.6, 1, 1])
