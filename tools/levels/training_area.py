"""The Training Area: a castle's drill ground on both banks of a river.

South: a meadow with the recruits' camp, the Wayside Inn (you can walk in; see `interiors` in the
level file), the weapon yard, an archery range and a pond. A bridge, the only crossing, climbs over
the ravine to the castle's plateau: a road lined with banners up to the gatehouse, a spring that
falls into the river, ruins where the Deviling prowls, and a terrace with a view.
"""

import math

import numpy as np

import kit
from ground import current, disc, flows, mound, path_distance, rect, smooth, splash, union
from level import Level
from shapes import Mesh
from test_field import basin, deep, reeds

HIGH = 3.0       # the plateau
RIVER = -1.2     # the river's surface
INN = (-13, 49)  # the middle of the inn's floor; its front faces east


def build():
    lv = Level("training_area", seed=12, margin=8)
    g, r = lv.ground, lv.r

    # ---- the lie of the land. Under the bridge (|x| < 5) the banks are straight.
    def away(x):
        return np.clip((np.abs(x) - 5) / 5, 0, 1)

    def north_bank(x):
        return -12.0 + away(x) * (-0.9 + 1.0 * np.sin(np.asarray(x) * 0.31))

    def south_bank(x):
        return -2.0 + away(x) * (0.2 + 1.2 * np.sin(np.asarray(x) * 0.27 + 1.0))

    def river(x, z):
        return np.maximum(north_bank(x) - z, z - south_bank(x))

    def terrace(x, z):
        return x > 19 + math.sin(z * 0.6) and z < -46 + 0.7 * math.sin(x * 0.7) * (0 if 24 < x < 31 else 1)

    g.raise_where(lambda x, z: abs(x) > 34.6 + 0.8 * math.sin(z * 0.23), 3.0)
    g.raise_where(lambda x, z: z < -12, HIGH)
    g.raise_where(lambda x, z: z < -12 and abs(x) > 34.6 + 0.8 * math.sin(z * 0.23 + 1), HIGH + 3.0)
    g.raise_where(terrace, HIGH + 2.0)
    g.raise_where(lambda x, z: river(x, z) < 0, RIVER - 0.5)
    g.ramp(25, -46, 30, -40, lambda x, z: HIGH + 2.0 * (-40 - z) / 6)
    spring = union(disc(-21, -24, 3.4, 1.2), path_distance([(-21, -22), (-20, -17), (-21, -11)], 1.3))
    pond = disc(-25, 8.5, 4.4, 1.2)

    def bed(x, z):  # shoals along the banks, a deep channel down the middle
        d = river(x, z)
        return -1.7 * smooth((-0.8 - d) / 3.2) * (0.72 + 0.4 * np.sin(np.asarray(x) * 0.43) * np.sin(np.asarray(x) * 0.17 + 1.3)) * smooth((40 - np.abs(x)) / 6)

    g.hills += [lambda x, z: np.where(np.asarray(z) <= -12, -0.90, 0.0) * basin(spring(x, z)) - 0.7 * np.where(np.asarray(z) < -18, deep(spring(x, z)), 0.0),
                lambda x, z: -0.85 * basin(pond(x, z)) - 1.0 * deep(pond(x, z)), bed,
                mound(-24, 25, 8, 0.7), mound(24, 33, 8, 0.6), mound(-24, -40, 8, 0.7), mound(12, -24, 7, 0.5), mound(26, 6, 6, 0.4)]

    # ---- the painted ground
    g.paint("lush", union(disc(-18, 23, 9), disc(22, 34, 8), disc(-14, -40, 9), disc(-24, 9, 8, 1.2)), 1.8)
    g.paint("dry", union(disc(22, 12, 9, 1.2), disc(24, 61, 6), disc(26, -20, 7), disc(-28, 40, 4)), 1.5)
    g.paint("den", disc(15, -30, 6.4, 1.2), 1.4)
    g.paint("sand", lambda x, z: np.minimum(river(x, z) - 0.4, np.minimum(spring(x, z), pond(x, z)) - 0.75), 0.4)
    g.path("dirt", [(-1, 49), (-4, 49), (-7.5, 49)], 3.2)
    g.path("dirt", [(1, 47), (5, 49), (9, 49.5)], 3.0)
    g.paint("dirt", rect(8.2, 45, 20.4, 54), 0.5)
    g.path("dirt", [(2, 57), (9, 60), (16, 62), (22, 61)], 2.4)
    g.paint("dirt", disc(17, 62, 3.6, 1.3), 0.8)
    g.path("dirt", [(1, 17), (8, 16), (14, 15), (26, 15)], 2.2)
    g.path("dirt", [(0, 21), (-7, 18), (-14, 12.5), (-18.5, 10)], 2.0)
    g.path("dirt", [(-1, 38), (-5, 38.5), (-8, 38)], 1.8)
    g.path("dirt", [(1, -21.6), (6, -22.4), (11, -27), (14, -30)], 2.2)
    g.path("dirt", [(1, -36), (12, -38), (24, -37), (27.5, -40), (27.5, -47), (27.5, -52)], 2.4)
    g.path("dirt", [(0, -44), (-8, -46), (-18, -47), (-27, -45)], 2.2)
    g.path("dirt", [(0.5, 60), (2.0, 50), (0.6, 40), (-1.4, 29), (0.6, 17), (0.4, 7), (0, 0), (0, -2)], 4.4)
    g.paint("soil", rect(-18.6, 35.4, -9.4, 39.8), 0.12)
    g.paint("cobble", path_distance([(0.5, 78), (0.5, 66), (0.5, 57)], 3.2), 0.45)
    g.paint("cobble", path_distance([(0, -12), (0, -70)], 2.9), 0.45)
    g.paint("paving", union(rect(-11, -61.5, 11, -52), rect(-4, -14.5, 4, -12)), 0.2)
    g.paint("paving", disc(-9.6, 58.6, 2.5), 0.4)

    # ---- water: the river, the spring's stream and its fall, the pond
    fx = -20.9
    edge = float(math.ceil(north_bank(fx)))

    def run(x, z):  # the river runs east, along its banks and slower beside them
        ahead = [float(north_bank(x + i) + south_bank(x + i)) / 2 for i in (-0.5, 0.5)]
        v = 0.95 * (0.45 + 0.55 * float(smooth(-river(x, z) / 2.5)))
        return (v, v * (ahead[1] - ahead[0]))

    lv.lake(river, "water_river", RIVER, flow=flows(run, splash(fx, edge + 0.9, 3.0, 0.9)),
            churn=lambda x, z: 1.0 - 0.5 * math.hypot((x - fx) / 1.3, z - edge - 1.0))
    lv.lake(spring, "water_spring", HIGH - 0.36, lambda x, z: z < north_bank(x), flow=current([(-21, -24.5), (-21, -22), (-20, -17), (-21, -11)], 1.4, 1.0),
            churn=lambda x, z: 0.6 * float(smooth((z - edge + 2.2) / 1.6)))
    lv.lake(pond, "water_pond", -0.34)
    fall = Mesh()
    kit.waterfall(fall, 2.6, HIGH - 0.36, RIVER)
    lv.add("waterfall", fall, (fx, 0, edge))
    for s in (-1, 1):  # the river goes on past the edges of the map
        far = Mesh()
        x0, x1 = sorted((s * 48, s * 110))
        for x in np.arange(x0, x1, 2):
            for z in range(-15, 1, 2):
                far.face("water", [(x, RIVER, z + 2), (x + 2, RIVER, z + 2), (x + 2, RIVER, z), (x, RIVER, z)], shade=1.0, flow=[(0.95, 0)] * 4)
        lv.add("water_far", far)
    lv.bridge("river_bridge", -3, -12, 3, -2, 0.0, HIGH, posts=6, legs=3.4)
    for x, z in ((-30.4, -3.4), (-15.2, -2.6), (9.6, -3.2), (19, -2.4), (30.5, -4.2), (-29.6, 5.8), (-20.8, 5.2), (-20.2, 11.6), (-29.8, 11.4), (-25.4, -21.4), (-17.2, -26.4)):
        lv.place("reeds", x, z, reeds, key=f"reeds_{int(abs(x)) % 3}", y=(RIVER if z > -5 and z < -1 else HIGH - 0.4 if z < -12 else -0.4) - 0.05)
    for x, z, s in ((-9, -9.2, 1.1), (13.5, -5.6, 1.3), (25, -9.5, 1.2), (-27, -7.4, 1.0), (7.4, -11, 0.8), (-22.8, -10.6, 0.9), (-18.8, -10.2, 0.7)):
        lv.place("rock", x, z, kit.rock, s, y=RIVER - 0.25)

    # ---- the south gate and the wall round the meadow
    lv.block(-40, 67, 40, 68)
    for x0, x1 in ((-34.6, -3.0), (4.0, 34.6)):
        n = round((x1 - x0) / 8)
        for i in range(n):
            w = (x1 - x0) / n
            lv.place("south_wall", x0 + (i + 0.5) * w, 67.5, kit.low_wall, w, 1.3)
    for x in (-3.4, 4.4):
        lv.place("gate_pier", x, 67.4, kit.pier, 2.7, 1.4, key="pier_south", block=(1.2, 1.0))
        lv.place("lamp_post", x - 1.4 if x < 0 else x + 1.4, 62.6, kit.lamp_post, key="lamp_post", block=0.55)

    # ---- the Wayside Inn
    ix, iz = INN
    lv.block(ix - 6, iz - 8, ix + 6, iz + 8)
    for x in range(-18, -7):  # its floor, and the two cells of the doorway
        for z in range(42, 56):
            if x < -8 or z in (48, 49):
                lv.blocked.discard((x, z))
    lv.bare |= {(x, z) for x in range(-19, -7) for z in range(41, 57)}
    lv.keep(ix - 7, iz - 9, ix + 10, iz + 9)
    g.shade_box(ix - 6, iz - 8, ix + 5.6, iz + 8, 1.8)
    for name, build_part in (("floor_inn", kit.inn_floor), ("inn_room", kit.inn_room), ("inn_front", kit.inn_front), ("inn_roof", kit.inn_roof)):
        lv.place(name, ix, iz, build_part, yaw=90, y=0)
    for x0, z0, x1, z1 in kit.INN_BLOCKS:  # what stands in the room, turned with it
        lv.block(ix + z0, iz - x1, ix + z1, iz - x0)
    lv.place("sign_post", -4.2, 52.4, kit.sign_post, "inn", block=0.5, keep=1)
    lv.place("inn_bench", -6.0, 53.4, kit.bench, key="bench", yaw=90, block=(2.2, 0.9))
    lv.place("inn_bed_flowers", -6.2, 45.0, kit.planter, 3.4, 1.1, key="bed", yaw=90, block=(3.4, 1.1))
    lv.place("well", -4.6, 41.6, kit.well, block=1.4)
    lv.place("job_banner", -11.8, 57.0, kit.banner, 0, 4.6, 0, "red", y=0)
    for x in (-13.4, -6.0):
        lv.place("job_urn", x, 58.6, kit.planter, 1.2, 1.2, key="urn", block=(1.2, 1.2))

    # ---- the inn's garden to the north
    lv.place("cabbages", -14, 37.6, kit.cabbages, 8.4, 3, block=(8.8, 4.0), shade=0.5)
    for x, z, w, yaw in ((-14, 34.9, 10, 0), (-19.2, 37.6, 5.4, 90)):
        lv.place("fence", x, z, kit.fence, w, yaw=yaw, block=(w, 0.8), key=f"fence_{w}")
    lv.place("cart", -23.4, 47.6, kit.cart, block=(3.2, 2.2), yaw=70)
    lv.place("hay", -22.8, 51.6, kit.hay, key="hay", block=1.2)
    lv.place("hay", -24.6, 53.4, kit.hay, key="hay", block=1.2, yaw=60)

    # ---- the weapon yard
    lv.place("weapon_rack", 14, 44.4, kit.weapon_rack, 8.0, block=(8.4, 0.8))
    for x, z, yaw in ((10.4, 51.6, 0), (17.6, 51.8, -14)):
        lv.place("dummy", x, z, kit.dummy, key="dummy", yaw=yaw, block=0.6)
    lv.place("forge", 22.6, 45.6, kit.forge, block=(3.0, 2.2))
    lv.place("anvil", 20.2, 47.4, kit.anvil, block=0.6, yaw=20)
    lv.place("barrel", 20.0, 44.8, kit.barrel, key="barrel", block=0.5)
    lv.place("crate", 8.2, 44.6, kit.crate, key="crate", block=(0.9, 0.9), yaw=10)
    for x, z, w, yaw in ((14.4, 55.0, 9, 0), (21.6, 52.0, 6, 90)):
        lv.place("fence", x, z, kit.fence, w, yaw=yaw, block=(w, 0.8), key=f"fence_{w}")

    # ---- the recruits' camp by the gate
    lv.place("notice_board", 9.4, 56.9, kit.notice_board, block=(3.2, 0.9), yaw=-12)
    lv.place("tent", 13.4, 58.8, kit.tent, "canvas_blue", yaw=16, block=(4.2, 4.0), shade=1.4)
    lv.place("tent", 21.4, 58.6, kit.tent, "canvas_red", yaw=-14, block=(4.2, 4.0), shade=1.4)
    lv.place("campfire", 17.2, 62.2, kit.campfire, block=0.9, shade=0.6)
    lv.place("log", 14.2, 63.2, kit.log, yaw=68, block=(0.9, 2.0))
    lv.place("log", 20.4, 63.4, kit.log, yaw=-64, block=(0.9, 2.0))
    lv.place("crate", 25.4, 58.4, kit.crate, key="crate", block=(0.9, 0.9), yaw=30)
    lv.place("barrel", 26.4, 59.6, kit.barrel, key="barrel", block=0.5)
    lv.place("sack", 24.6, 60.4, kit.sack, key="sack", block=0.5)

    # ---- the archery range and the pond
    for x, yaw in ((14.4, 0), (18.8, 4), (23.2, -4), (27.6, 0)):
        lv.place("target", x, 5.2, kit.target, key="target", yaw=yaw, block=(1.8, 1.2))
    for x in (13.5, 21.5, 29.5):
        lv.place("fence", x, 2.6, kit.fence, 8.0, key="fence_8.0", block=(8.0, 0.8))
    lv.place("bench", 17.6, 18.4, kit.bench, key="bench", block=(2.2, 0.9))
    lv.place("bench", 23.4, 18.4, kit.bench, key="bench", block=(2.2, 0.9))
    lv.place("hay", 30.6, 7.4, kit.hay, key="hay", block=1.2)
    lv.place("bench", -18.2, 7.0, kit.bench, key="bench", yaw=-90, block=(2.2, 0.9))
    lv.place("signpost", 4.6, 4.2, kit.signpost, block=0.45, keep=1)

    # ---- the castle: walls and gatehouse, the hall behind
    lv.block(-40, -68, 40, -61)
    lv.place("gatehouse", 0.5, -64.0, kit.gatehouse, yaw=0, shade=1.6, y=HIGH)
    for x in (-7.2, 8.2):
        lv.place("gate_tower", x, -63.6, kit.tower, 2.7, 10.2, "roof_blue", key="gate_tower", block=3.0, y=HIGH)
        lv.place("gate_banner", x, -60.82, kit.banner, 0, 7.6, 0, "blue", key="gate_banner", y=HIGH)
    for x0, x1 in ((-41, -9.6), (10.6, 42)):
        n = 3
        w = (x1 - x0) / n
        for i in range(n):
            lv.place("castle_wall", x0 + (i + 0.5) * w, -63.2, kit.castle_wall, w, 5.4, 1.8, shade=None, y=HIGH if x1 < 0 or i == 0 else HIGH + (2.0 if i else 0))
    for x in (-20, 21.0):
        lv.place("wall_tower", x, -63.4, kit.tower, 2.1, 7.4, key="wall_tower", y=HIGH)
    g.shade_box(-41, -64, 42, -62.2, 1.8, 0.3)
    lv.place("castle_hall", 0.5, -73, kit.castle_hall, 26.0, 7.0, 12.0, y=HIGH)
    for x in (-13.5, 14.5):
        lv.place("hall_tower", x, -72.0, kit.tower, 2.6, 16.0, "roof_blue", key="hall_tower", y=HIGH)
    for x in (-8.6, 9.6):
        lv.place("lamp_post", x, -57.4, kit.lamp_post, key="lamp_post", block=0.55)
        lv.place("gate_bed", x, -53.6, kit.planter, 3.4, 1.2, key="bed", block=(3.4, 1.1))
    for x in (-5.4, 5.4):
        for z in (-48, -34, -20):
            lv.place("road_statue", x, z, kit.statue, key="statue", block=(2.0, 2.0))
        for z in (-41, -27):
            lv.place("hedge", x, z, kit.hedge, 6.0, "green", key="hedge", yaw=90, blossoms=0 if x < 0 else 3, block=(6.0, 0.9))

    # ---- the ruins in the east, where the Deviling is
    for x, z, h, broken in ((21, -33.6, 5.0, False), (24.4, -30.4, 2.4, True), (22.4, -25.6, 1.2, True), (17.6, -37.0, 3.0, True)):
        lv.place("ruin_column", x, z, kit.column, h, broken, block=(1.4, 1.4))
    lv.place("ruin_wall", 27, -34.0, kit.ruin_wall, 6.0, 3.0, yaw=70, block=(2.0, 5.6))
    lv.place("ruin_wall", 24.4, -22.0, kit.ruin_wall, 5.0, 1.7, yaw=-10, block=(5.0, 1.2))
    lv.place("ruin_block", 20.0, -28.4, kit.fallen_block, 1.1, yaw=30, block=0.7)
    lv.place("ruin_block", 26.2, -26.6, kit.fallen_block, 0.8, yaw=70, block=0.6)
    for x, z in ((9.6, -35.2), (20.4, -22.4), (18.8, -39.6)):
        lv.tree(x, z, "dead", 1.0)

    # ---- the terrace: an old watchtower with a view over the river
    lv.place("old_tower", 31.4, -55.6, kit.tower, 2.6, 6.2, None, block=2.9, shade=4.0)
    lv.place("bench", 23.0, -50.0, kit.bench, key="bench", block=(2.2, 0.9))
    lv.place("ruin_wall", 26.0, -57.6, kit.ruin_wall, 5.0, 2.4, block=(5.0, 1.2))

    # ---- rocks, bushes and trees
    for x, z, s in ((-30.8, 28, 1.3), (30.8, 25, 1.2), (-7.6, 5.6, 1.0), (9.4, 26.4, 0.9), (30.4, 41, 1.2), (-31.4, -16.4, 1.3), (-9.4, -17.4, 1.0),
                    (30.8, -16.6, 1.3), (-31, -56, 1.3), (12.4, -44.8, 1.0)):
        lv.place("rocks", x, z, kit.rocks, s, key=f"rocks_{s}", block=1.1 * s)
    for x, z in ((-6.4, 27.4), (6.6, 34.6), (-28.4, 20.6), (6.2, 11.6), (31, 50.6), (-21.4, 42.2), (28.4, 28.0), (-31, 14.4), (-8.6, -32), (-30, -30.6),
                 (17.6, -16.4), (-14.8, -57.6), (15.6, -57.4), (-26.2, 60.4), (31.4, 63.4), (-11.4, -13.8), (9.2, -15.2), (4.8, 24.6)):
        lv.place("bush", x, z, kit.bush, "green" if int(x) % 2 else "olive", key=f"bush_{int(x) % 2}", block=0.8, shade=1.6)
    lv.grove(-29, 56, 6, 7, ("green", "olive", "green"))
    lv.grove(-29, 34, 6, 5, ("green", "gold"))
    lv.grove(-10, 28, 7, 4, ("green", "olive"))
    lv.grove(26, 40, 5, 4, ("gold", "olive"))
    lv.grove(18, 26, 7, 4, ("green", "gold"))
    lv.grove(-13, 2.5, 5, 3, ("rose", "green"))
    lv.grove(31, 56, 4, 3, ("green", "olive"))
    lv.grove(-25, -40, 7, 7, ("green", "pine", "olive"))
    lv.grove(-28, -54, 5, 4, ("pine", "green"))
    lv.grove(-13, -20, 5, 3, ("rose", "green"))
    lv.grove(-10, -52, 4, 2, ("rose",))
    lv.grove(15, -52, 4, 3, ("green", "olive"))
    lv.grove(29, -20, 4, 3, ("gold", "olive"))
    lv.grove(22, -57, 3, 2, ("pine",))

    def side(x, z):
        return abs(x) > 36 and river(x, z) > 2.5 and z < 66

    lv.woods(side, 3.2, ("pine", "pine", "green", "olive"))
    lv.woods(lambda x, z: z > 71 and abs(x - 0.5) > 5, 4.4, ("green", "olive", "green", "gold"))

    lv.grass = dict(tall=lambda x, z: 0.08 + 1.1 * lv.patches(x, z, 0.36), short=lambda x, z: 0.35 + 0.7 * lv.patches(x, z, 0.55),
                    flowers=lambda x, z: 0.03 + 0.35 * lv.patches(x, z, 0.26, 90))
    return lv
