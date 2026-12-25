"""The Meadow: a field map between the town and the castle.

A road winds from the town's gate in the west to the castle road in the east, over a stream. The
stream falls from the northern cliffs into a pond; a raised walkway crosses it from a little hill
to the plateau where Sandra keeps watch. Old ruins lie to the south-east. The south side drops
away, so nothing stands between the camera and the field.
"""

import math

import numpy as np

import kit
from ground import current, disc, flows, mound, path_distance, smooth, splash, union
from level import Level
from shapes import Mesh
from test_field import basin, deep, reeds

ROAD = [(-46, 2), (-36, 2), (-29, 2.6), (-21, 0.2), (-13, -0.8), (-5, 1.6), (0, 2.5), (8, 2.5), (13, 2.2), (20, -0.8), (28, -2.4), (36, -1.6), (46, -1.6)]
STREAM = [(1, -9), (3.2, -4), (4, 2.5), (5.4, 9), (3.0, 16), (4.4, 22), (4.4, 30)]


def build():
    lv = Level("meadow", seed=8, margin=8)
    g, r = lv.ground, lv.r

    # ---- the lie of the land
    def north(x):
        if abs(x + 1.6) < 3:
            return -20.2  # straight where the water comes over
        return -21.2 + 1.0 * math.sin(x * 0.31 + 2) + 0.7 * math.sin(x * 0.13)

    def south(x):
        return 22.4 + 0.9 * math.sin(x * 0.27)

    def plateau(x, z):
        front = -10.0 if 22 < x < 30 else -9.6 + 1.1 * math.sin(x * 0.5)
        side = 13.0 if -19 < z < -13 else 13.6 + 1.0 * math.sin(z * 0.8)
        return x > side and z < front

    def hill(x, z):
        return -18 < x < -9 and z < -13

    g.raise_where(lambda x, z: x < -34 + 0.55 * math.sin(z * 0.4) and abs(z - 2) > 4.5, 3.0)
    g.raise_where(lambda x, z: x > 34 + 0.55 * math.sin(z * 0.4) and abs(z + 1.6) > 4.5, 3.0)
    g.raise_where(plateau, 3.0)
    g.raise_where(hill, 1.5)
    g.raise_where(lambda x, z: z < north(x), 5.0)
    g.raise_where(lambda x, z: z < north(x) - 5 + math.sin(x * 0.4), 7.5)
    g.raise_where(lambda x, z: z > south(x), -3.0)
    g.ramp(24, -10, 28, -3, lambda x, z: 3.0 * (-3 - z) / 7)
    g.ramp(-15, -13, -11, -9, lambda x, z: 1.5 * (-9 - z) / 4)
    pond = union(disc(-1.6, -13.2, 5.6, 1.45), disc(-1.6, -19.2, 2.6, 1.3))
    stream = path_distance(STREAM, 1.7)
    wet = union(pond, stream)
    # The stream above the cliffs, down two steps.
    top = path_distance([(-3.4, -36), (-2.4, -29), (-1.2, -23.5), (-1.6, -18)], 1.4)
    g.hills += [lambda x, z: np.where(np.asarray(z) > -20, -0.90 * basin(wet(x, z)) - 1.1 * deep(wet(x, z)), -0.90 * basin(top(x, z))), mound(-24, 14, 9, 0.8), mound(-14, 16, 7, 0.5), mound(14, 15, 5, 0.35), mound(28, 14, 7, 0.6),
                mound(-27, -13, 7, 0.6)]

    # ---- the painted ground
    g.paint("lush", union(disc(-14, 10, 9, 1.4), disc(24, 4, 6), disc(-26, -12, 6)), 1.8)
    g.paint("dry", union(disc(27, 14, 6, 1.2), disc(-27, 17, 5), disc(12, 18, 4)), 1.5)
    g.paint("sand", lambda x, z: np.where(np.asarray(z) > -20, wet(x, z), top(x, z)) - 0.75, 0.6)
    g.path("dirt", [(-18, -0.4), (-14.5, -4), (-13, -9), (-13, -14)], 2.4)
    g.path("dirt", [(23, -1.5), (26, -3), (26, -10), (24, -14), (19, -15)], 2.6)
    g.path("dirt", [(15, 1.6), (18, 5), (19.6, 9)], 2.2)
    g.path("dirt", [(-27, 2), (-26.5, -1), (-25, -3.5)], 2.0)
    g.paint("dirt", disc(-24.4, -5.2, 3.2, 1.2), 0.8)
    g.paint("dirt", path_distance(ROAD, 1.9), 0.55)
    g.paint("paving", disc(20, 11.4, 5.6), 0.9)

    # ---- water: the fall, the pond, the stream, and two ways over
    # It lands in the north of the pond, crosses it slowly and leaves by the stream.
    run = flows(current([(-1.6, -19.5), (-1.8, -14), (0.2, -10.6), (1, -9)], 2.6, 0.45, 2.5), current(STREAM, 1.7, 1.15),
                splash(-1.6, -19.0, 3.2, 0.9))
    lip = flows(run, lambda x, z: (0.0, 1.4 * float(smooth((z - 20.5) / 2))))
    lv.lake(wet, "water_pond", -0.36, lambda x, z: z < south(x), flow=lip,
            churn=lambda x, z: max(1.0 - 0.5 * math.hypot((x + 1.6) / 1.3, z + 19.0), 0.5 * float(smooth((z - 21.4) / 1.6))))
    lv.lake(stream, "water_lower", -3.36, lambda x, z: z > south(x), flow=flows(current(STREAM, 1.7, 1.15), splash(4.4, 24.0, 2.6, 0.9)),
            churn=lambda x, z: 1.0 - 0.5 * math.hypot((x - 4.4) / 1.3, z - 24.0))
    down = current([(-3.4, -36), (-2.4, -29), (-1.2, -23.5), (-1.6, -18)], 1.4, 1.1)
    lv.lake(top, "water_brook", 7.14, lambda x, z: z < -26, flow=down, churn=lambda x, z: 0.5 * float(smooth((z + 27.4) / 1.4)))
    lv.lake(top, "water_step", 4.64, lambda x, z: -26 < z < -20, flow=down,
            churn=lambda x, z: max(1.0 - 0.6 * math.hypot(x + 1.9, z + 25.0), 0.5 * float(smooth((z + 21.4) / 1.4))))
    for name, x, z, w, high, low in (("waterfall_step", -1.8, -26, 2.4, 7.14, 4.64), ("waterfall", -1.5, -20, 2.9, 4.64, -0.36),
                                     ("waterfall_south", 4.4, 23, 3.3, -0.36, -3.36)):
        fall = Mesh()
        kit.waterfall(fall, w, high, low)
        lv.add(name, fall, (x, 0, z))
    for x, z, s in ((-4.6, -19.2, 1.0), (1.8, -19.4, 1.2), (-6.6, -17.8, 0.7)):
        lv.place("rock", x, z, kit.rock, s, y=-0.5)
    lv.bridge("road_bridge", 0, 0, 8, 5, 0.12, 0.12, "x", posts=5, legs=0.8)
    lv.bridge("walkway", -9, -17, 13, -14, 1.5, 3.0, "x", posts=9, legs=2.6)
    for x, z in ((-9.2, -9.4), (6.2, -9.0), (7.0, -12.6), (-10.0, -12), (6.4, 6.4), (1.6, 12), (6.6, 14.5), (2.2, 19.2)):
        lv.place("reeds", x, z, reeds, key=f"reeds_{int(abs(x)) % 3}", y=-0.35)

    # ---- the ranger's camp by the west road
    lv.place("tent", -27.6, -8.4, kit.tent, yaw=24, block=(4.2, 4.2), shade=1.4)
    lv.place("campfire", -24.4, -5.0, kit.campfire, block=0.9, shade=0.6)
    lv.place("log", -21.6, -5.4, kit.log, yaw=80, block=(2.2, 0.7))
    lv.place("log", -24.2, -7.8, kit.log, yaw=6, block=(2.2, 0.7))
    lv.place("crate", -30.6, -5.2, kit.crate, key="crate", block=(0.9, 0.9), yaw=12)
    lv.place("barrel", -30.8, -3.9, kit.barrel, key="barrel", block=0.5)
    lv.place("target", -20.4, -9.8, kit.target, yaw=12, block=(1.8, 1.2))
    lv.place("signpost", -29.6, 5.3, kit.signpost, block=0.45)
    for x, z in ((-32.6, 5.4), (31.6, -4.8)):
        lv.place("lamp_post", x, z, kit.lamp_post, key="lamp_post", block=0.55)

    # ---- the ruins
    for i in range(9):
        a = 0.35 + i * 2 * math.pi / 9
        x, z = 20 + 6.6 * math.cos(a), 11.4 + 6.0 * math.sin(a)
        broken = i % 3 != 1 or z > 14
        lv.place("ruin_column", x, z, kit.column, float(r.uniform(0.9, 2.6)) if broken else 5.0, broken, block=(1.4, 1.4))
    lv.place("ruin_altar", 20, 11.4, kit.castle_wall, 2.6, 0.9, 1.4, False, False, block=(2.6, 1.4))
    lv.place("ruin_wall", 14.6, 17.2, kit.ruin_wall, 5.0, 1.6, yaw=-24, block=(4.2, 1.6))
    lv.place("ruin_wall", 27.6, 6.6, kit.ruin_wall, 5.0, 3.0, yaw=8, block=(5.0, 1.2))
    lv.place("ruin_block", 24.4, 13.4, kit.fallen_block, 1.1, yaw=30, block=0.7)
    lv.place("ruin_block", 16.4, 7.6, kit.fallen_block, 0.8, yaw=70, block=0.6)

    # ---- Sandra's plateau
    lv.place("shrine_column", 16.4, -17.2, kit.column, 4.4, block=(1.5, 1.5))
    lv.place("shrine_column", 21.6, -17.2, kit.column, 4.4, block=(1.5, 1.5))
    lv.place("shrine_bed", 19, -17.6, kit.planter, 3.4, 1.2, key="bed", block=(3.4, 1.1))
    lv.place("bench", 29.6, -13.4, kit.bench, key="bench", yaw=-20, block=(2.2, 0.9))

    # ---- rocks, bushes and trees
    for x, z, s in ((-31, 12, 1.2), (-6.6, 11.6, 1.0), (10.6, 8.0, 0.9), (31, 19, 1.3), (-19, 20, 1.1), (10.8, -5.6, 1.2), (-30.6, -17.4, 1.3), (30.6, 3.2, 1.0)):
        lv.place("rocks", x, z, kit.rocks, s, key=f"rocks_{s}", block=1.1 * s)
    for x, z in ((-21.4, 4.6), (-8.4, -5.4), (9.6, -1.6), (-16.6, 13.2), (25.4, 1.6), (12.4, 11.0), (-3.2, 20.4), (29.8, 9.8), (-31.4, 9.6), (15, -5.8), (9.4, 20.0)):
        lv.place("bush", x, z, kit.bush, "green" if int(x) % 2 else "olive", key=f"bush_{int(x) % 2}", block=0.8, shade=1.6)
    lv.grove(-25, 16, 7, 6, ("green", "olive", "green"))
    lv.grove(-20, -14, 5, 4, ("green", "pine"))
    lv.grove(-8, 18, 7, 5, ("green", "olive", "gold"))
    lv.grove(13, 14, 5, 3, ("gold", "olive"))
    lv.grove(29, 16, 5, 4, ("gold", "green", "olive"))
    lv.grove(29, -16, 4, 3, ("pine", "green"))
    lv.grove(-5, 8, 5, 2, ("rose",))
    lv.grove(11, -7, 3, 2, ("green",))
    lv.grove(-28, -17, 4, 3, ("pine", "green"))
    lv.woods(lambda x, z: z < north(x) - 1.6 and abs(x + 1.6) > 3.5, 3.0, ("pine", "pine", "green", "olive"))
    lv.woods(lambda x, z: abs(x) > 35.6 and z < south(x) and not -4 < z < 13, 3.4, ("green", "olive", "pine"))
    lv.woods(lambda x, z: z > south(x) + 4.5, 3.6, ("green", "olive", "green", "gold"))

    lv.grass = dict(tall=lambda x, z: 0.10 + 1.25 * lv.patches(x, z, 0.42), short=lambda x, z: 0.45 + 0.8 * lv.patches(x, z, 0.6),
                    flowers=lambda x, z: 0.04 + 0.45 * lv.patches(x, z, 0.3, 90))
    return lv
