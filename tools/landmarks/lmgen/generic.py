"""Generic landmark types for every wonder without a signature model."""

from __future__ import annotations

import math

from .kit import Model, Rng, fbm, mat, polar
from .signature import (COPPER, FOREST, GRASS, RED_ROOF, ROCK, ROCK_DARK, SLATE, SNOW, TRUNK, WATER, _mound,
                        _smooth)


def castle(M: Model) -> None:
    top = 0.42
    hill = _mound(0.0, 0.0, 1.0, 0.85, 0.55, top, seed=51, rough=0.06, steep=1.5)
    M.terrain(hill, [mat(ROCK), mat(GRASS)], lambda x, y, z, nz: 1 if nz > 0.75 else 0, r_max=1.3)
    stone, stone_dark, roof = mat("#c4bcae"), mat("#a69e90"), mat(RED_ROOF)
    z0 = top - 0.04
    corners = polar(5, 0.62, phase=0.3)
    for (x0, y0), (x1, y1) in zip(corners, corners[1:] + corners[:1]):
        cx, cy = (x0 + x1) / 2, (y0 + y1) / 2
        length = math.hypot(x1 - x0, y1 - y0)
        M.box(length, 0.08, 0.26, (cx, cy, z0), stone_dark, rot_z=math.degrees(math.atan2(y1 - y0, x1 - x0)))
    for x, y in corners:
        M.cyl(0.12, 0.42, (x, y, z0), stone, n=10)
        M.cone(0.15, 0.26, (x, y, z0 + 0.42), roof, n=10)
    M.box(0.36, 0.36, 0.92, (0.05, 0.08, z0), stone, taper=0.95)
    M.pyramid(0.42, 0.42, 0.34, (0.05, 0.08, z0 + 0.92), roof)
    M.box(0.5, 0.26, 0.34, (-0.2, -0.22, z0), stone, rot_z=10)
    M.gable(0.5, 0.26, 0.18, (-0.2, -0.22, z0 + 0.34), roof, rot_z=10)


def abbey(M: Model) -> None:
    M.box(2.1, 1.6, 0.04, (0, 0, 0), mat("#7ea957"))
    white, ochre, roof, copper = mat("#f1ece0"), mat("#e3c27a"), mat(RED_ROOF), mat(COPPER)
    # church: nave east-west, tower on the west front with an onion dome
    M.box(1.0, 0.42, 0.5, (0.1, 0, 0.04), white)
    M.gable(1.0, 0.42, 0.34, (0.1, 0, 0.54), roof, overhang=0.02)
    M.cyl(0.21, 0.5, (0.6, 0, 0.04), white, n=10)
    M.cone(0.23, 0.3, (0.6, 0, 0.54), roof, n=10)
    M.box(0.3, 0.3, 1.05, (-0.52, 0, 0.04), white)
    M.box(0.32, 0.32, 0.05, (-0.52, 0, 1.09), ochre)
    M.onion(0.15, 0.62, (-0.52, 0, 1.14), copper, n=12)
    # monastery wings around a cloister to the south
    M.box(1.2, 0.26, 0.36, (0.15, -0.6, 0.04), ochre)
    M.gable(1.2, 0.26, 0.16, (0.15, -0.6, 0.4), roof)
    M.box(0.26, 0.4, 0.36, (0.62, -0.3, 0.04), ochre)
    M.gable(0.4, 0.26, 0.16, (0.62, -0.3, 0.4), roof, rot_z=90)
    rng = Rng(61)
    for x, y in ((-0.85, 0.55), (-0.95, -0.4), (0.95, 0.5), (-0.6, -0.65)):
        M.broadleaf(x, y, rng.uniform(0.28, 0.36), mat(FOREST), mat(TRUNK), z=0.04)


def waterfall(M: Model) -> None:
    def height(x, y):
        r = math.hypot(x / 1.15, y / 1.0)
        island = 1.0 - _smooth((r - 0.85) / 0.25)
        if island <= 0:
            return 0.0
        cliff = 1.25 * _smooth((y + 0.05) / 0.22) + fbm(x * 4, y * 4, 71) * 0.12
        notch = 0.25 * max(0.0, 1.0 - abs(x) / 0.28) * _smooth((y + 0.1) / 0.5)
        base = 0.08 + fbm(x * 5, y * 5, 73) * 0.05
        return max((base + cliff - notch) * island, 0.0)

    rock, grass, forest = mat(ROCK_DARK), mat(GRASS), mat(FOREST)
    M.terrain(height, [rock, grass], lambda x, y, z, nz: 1 if nz > 0.7 else 0, r_max=1.4)
    foam, water = mat("#e8f6ff", rough=0.5), mat(WATER, rough=0.3, spec=0.5)
    top_z = height(0.0, 0.3)
    M.ribbon([(0.0, 0.95), (0.05, 0.6), (0.0, 0.25)], 0.2, top_z + 0.02, water)
    # falling water in three overlapping sheets, widening downwards
    for w, dy, sh in ((0.22, 0.0, 0.0), (0.3, -0.04, 0.08), (0.18, -0.07, 0.25)):
        M.box(w, 0.05, top_z - sh, (0.0, 0.02 + dy, sh * 0.5), foam, taper=0.8)
    M.ico(0.2, (0.0, -0.18, 0.02), foam, sub=1, squash=0.55)
    M.ribbon([(0.0, -0.2), (0.05, -0.55), (-0.05, -0.9), (0.05, -1.2)], 0.28, 0.1, water)
    rng = Rng(77)
    for _ in range(14):
        x, y = rng.uniform(-0.95, 0.95), rng.uniform(0.25, 0.85)
        if abs(x) > 0.25:
            M.conifer(x, y, rng.uniform(0.22, 0.32), forest, mat(TRUNK), z=height(x, y) - 0.02)
    for _ in range(6):
        x, y = rng.uniform(-0.9, 0.9), rng.uniform(-0.7, -0.3)
        if abs(x) > 0.3:
            M.conifer(x, y, rng.uniform(0.2, 0.28), forest, mat(TRUNK), z=height(x, y) - 0.02)


def peak(M: Model) -> None:
    summit = (0.0, 0.1)

    def height(x, y):
        r = math.hypot(x, y)
        island = 1.0 - _smooth((r - 0.85) / 0.3)
        if island <= 0:
            return 0.0
        d = math.hypot(x - summit[0], (y - summit[1]) * 1.1)
        h = 1.7 * max(0.0, 1.0 - d / 0.95) ** 1.35
        h = max(h, 0.9 * max(0.0, 1.0 - math.hypot(x - 0.55, y + 0.1) / 0.55) ** 1.3)
        h = max(h, 0.7 * max(0.0, 1.0 - math.hypot(x + 0.6, y - 0.3) / 0.5) ** 1.3)
        return max((h + 0.12 + fbm(x * 4, y * 4, 81) * 0.14) * island, 0.0)

    rock, rock_dark, snow, meadow = mat(ROCK), mat(ROCK_DARK), mat(SNOW), mat("#6e8f4c")

    def pick(x, y, z, nz):
        if z > 1.05 or (z > 0.75 and nz > 0.7):
            return 2
        if nz > 0.85 and z < 0.35:
            return 3
        return 1 if nz < 0.55 else 0

    M.terrain(height, [rock, rock_dark, snow, meadow], pick, center=summit, r_max=1.3, rings=24)
    zt = height(*summit)
    M.box(0.015, 0.015, 0.16, (summit[0], summit[1], zt + 0.1), mat("#3a2f28"))
    M.box(0.09, 0.015, 0.015, (summit[0], summit[1], zt + 0.21), mat("#3a2f28"))


def lake(M: Model) -> None:
    def shore(x, y):
        return math.hypot(x / 1.0, y / 0.62)

    def height(x, y):
        r = math.hypot(x / 1.3, y / 0.95)
        island = 1.0 - _smooth((r - 0.85) / 0.25)
        if island <= 0:
            return 0.0
        s = shore(x + 0.05, y + 0.05)
        bank = 0.05 + 0.08 * _smooth((s - 0.9) / 0.3)
        hills = 0.7 * _smooth((y - 0.25) / 0.6) * (0.6 + fbm(x * 2.5, y * 2.5, 91))
        return max((bank + max(hills, 0) + fbm(x * 5, y * 5, 93) * 0.04) * island, 0.0)

    M.terrain(height, [mat(GRASS), mat(FOREST), mat(ROCK)],
              lambda x, y, z, nz: 2 if nz < 0.6 else (1 if z > 0.3 else 0), r_max=1.7)
    water = mat("#3b83c4", rough=0.2, spec=0.6)
    outline = [(-0.05 + 0.98 * math.cos(a), -0.05 + 0.6 * math.sin(a)) for a in
               (2 * math.pi * i / 40 for i in range(40))]
    M.prism(outline, 0.0, 0.07, (0, 0, 0), water)
    rng = Rng(97)
    for _ in range(30):
        a = rng.uniform(0, 2 * math.pi)
        r = rng.uniform(1.1, 1.35)
        x, y = -0.05 + math.cos(a) * 1.0 * r, -0.05 + math.sin(a) * 0.62 * r
        z = height(x, y)
        if z > 0.03:
            M.conifer(x, y, rng.uniform(0.18, 0.26), mat(FOREST), mat(TRUNK), z=z - 0.02)
    # a small boat house on the near shore
    M.box(0.18, 0.14, 0.1, (0.55, -0.62, 0.05), mat("#8a5a3c"))
    M.gable(0.18, 0.14, 0.07, (0.55, -0.62, 0.15), mat(RED_ROOF))


def mine(M: Model) -> None:
    M.box(2.0, 1.5, 0.03, (0, 0, 0), mat("#8c8270"))
    steel, wheel = mat("#5c6572", rough=0.6), mat("#3d444e", rough=0.6)
    # headframe: two legs, a back strut and the sheave wheels
    hx, hy, top = -0.1, 0.0, 1.35
    for y in (-0.16, 0.16):
        M.rod((hx - 0.18, y, 0.03), (hx, y * 0.6, top), 0.035, steel)
        M.rod((hx + 0.18, y, 0.03), (hx, y * 0.6, top), 0.035, steel)
        M.rod((hx + 0.75, y * 1.5, 0.03), (hx + 0.02, y * 0.6, top - 0.05), 0.035, steel)
    for z in (0.45, 0.9):
        M.rod((hx - 0.15, -0.14, z), (hx - 0.15, 0.14, z), 0.02, steel)
    M.box(0.24, 0.28, 0.04, (hx, 0, top - 0.02), steel)
    for y in (-0.07, 0.07):
        M.torus(0.2, 0.025, (hx, y, top + 0.18), wheel, n_major=20, n_minor=5, axis=(0, 1, 0))
        M.rod((hx, y, top + 0.18), (hx + 0.2, y, top + 0.18), 0.008, wheel, n=4)
        M.rod((hx, y, top + 0.18), (hx, y, top + 0.38), 0.008, wheel, n=4)
    # winding house and spoil heap
    M.box(0.55, 0.45, 0.42, (0.62, 0.15, 0.03), mat("#b5654a"))
    M.gable(0.55, 0.45, 0.2, (0.62, 0.15, 0.45), mat(SLATE))
    M.cyl(0.05, 0.75, (0.82, 0.32, 0.03), mat("#8f4b3a"), n=8)
    M.lathe([(0.55, 0.0), (0.45, 0.15), (0.25, 0.42), (0.08, 0.52), (0.0, 0.53)], (-0.7, 0.35, 0.03),
            mat("#5a524b"), n=9)
    # mine cart on its track
    M.box(0.9, 0.12, 0.012, (0.1, -0.5, 0.03), mat("#3d3a36"))
    M.box(0.18, 0.13, 0.1, (0.2, -0.5, 0.05), mat("#7a4a2a"))


def dam(M: Model) -> None:
    water_z, crest = 0.74, 0.8

    def height(x, y):
        r = math.hypot(x / 1.3, y / 1.2)
        island = 1.0 - _smooth((r - 0.6) / 0.5)
        if island <= 0:
            return 0.0
        ax = abs(x)
        flank = min(2.2 * max(0.0, ax - 0.15), 0.88)
        back = 0.9 * _smooth((y - 0.45) / 0.35)
        rough = fbm(x * 4, y * 4, 101) * 0.12 * min(1.0, ax / 0.4)
        return max((0.05 + flank + back + rough) * island, 0.0)

    M.terrain(height, [mat(ROCK), mat(GRASS), mat(FOREST)],
              lambda x, y, z, nz: 0 if nz < 0.6 else (1 if z < 0.5 else 2), r_max=1.6)
    concrete = mat("#e9e8e2")
    # arch dam, convex towards the reservoir (north)
    M.arc_wall(1.3, 0.1, crest, 66, 114, (0, -1.3, 0.0), concrete, n=16, batter=0.12)
    water = mat("#3577b8", rough=0.2, spec=0.6)
    M.prism([(-0.62, 0.0), (0.62, 0.0), (0.5, 0.85), (-0.5, 0.85)], water_z - 0.05, water_z, (0, 0, 0), water)
    # power house at the foot and the outflow
    M.box(0.3, 0.2, 0.18, (0.2, -0.32, 0.05), concrete)
    M.gable(0.3, 0.2, 0.06, (0.2, -0.32, 0.23), mat(SLATE))
    M.ribbon([(0.0, -0.12), (0.0, -0.5), (0.06, -0.85), (0.0, -1.2)], 0.16, 0.075, mat(WATER, rough=0.3, spec=0.5))
    # the valley runs away from the viewer so the dam faces the camera
    M.root.rotation_euler.z = math.radians(-45)


def old_town(M: Model) -> None:
    M.box(2.0, 1.6, 0.03, (0, 0, 0), mat("#a89f8d"))
    walls = ["#efe6d2", "#e8c98e", "#e9b9a6", "#f4f1ea", "#d9d3a8", "#c9d6d2"]
    roofs = ["#b14a2f", "#c0592f", "#9f4130", "#b8622f"]
    rng = Rng(113)
    houses = [(-0.7, 0.45), (-0.3, 0.55), (0.15, 0.6), (0.6, 0.5), (-0.75, 0.0), (0.7, 0.05), (-0.6, -0.45),
              (-0.2, -0.55), (0.25, -0.5), (0.68, -0.42)]
    for i, (x, y) in enumerate(houses):
        sx, sy = rng.uniform(0.3, 0.4), rng.uniform(0.26, 0.32)
        h = rng.uniform(0.28, 0.45)
        rot = 90 if i % 3 == 1 else 0
        M.box(sx, sy, h, (x, y, 0.03), mat(walls[i % len(walls)]), rot_z=rot)
        M.gable(sx, sy, 0.2, (x, y, 0.03 + h), mat(roofs[i % len(roofs)]), rot_z=rot, overhang=0.02)
    # parish church in the square with a tall pointed tower
    M.box(0.55, 0.26, 0.42, (0.02, 0.05, 0.03), mat("#f2eee4"))
    M.gable(0.55, 0.26, 0.22, (0.02, 0.05, 0.45), mat(SLATE))
    M.box(0.18, 0.18, 0.95, (-0.32, 0.05, 0.03), mat("#f2eee4"))
    M.pyramid(0.2, 0.2, 0.5, (-0.32, 0.05, 0.98), mat(SLATE))
    M.cyl(0.06, 0.12, (0.18, -0.18, 0.03), mat("#9aa3ad"), n=8)  # fountain


def _spline(points, per_segment: int = 8):
    """Catmull-Rom curve through (x, y) control points, sampled evenly per segment (hairpins, paths)."""
    pts = [points[0]] + list(points) + [points[-1]]
    out = []
    for i in range(1, len(pts) - 2):
        p0, p1, p2, p3 = pts[i - 1], pts[i], pts[i + 1], pts[i + 2]
        for k in range(per_segment):
            t = k / per_segment
            t2, t3 = t * t, t * t * t
            out.append(tuple(0.5 * (2 * p1[j] + (-p0[j] + p2[j]) * t + (2 * p0[j] - 5 * p1[j] + 4 * p2[j] - p3[j]) * t2
                                    + (-p0[j] + 3 * p1[j] - 3 * p2[j] + p3[j]) * t3) for j in range(2)))
    out.append(tuple(points[-1]))
    return out


def palace(M: Model) -> None:
    """A baroque palace front in imperial yellow: main block, risalits with a pediment, a parterre garden."""
    M.box(2.2, 1.7, 0.03, (0, -0.1, 0), mat("#d6ccb2"))
    yellow, white, roof = mat("#eec35a"), mat("#f5f1e6"), mat(SLATE)
    window = mat("#3d4b56", rough=0.4, spec=0.4)
    z0, h, yb = 0.03, 0.36, 0.35
    # main block, the projecting centre and the end pavilions
    M.box(1.8, 0.34, h, (0, yb, z0), yellow)
    M.gable(1.8, 0.34, 0.14, (0, yb, z0 + h), roof, hip=0.04, overhang=0.015)
    M.box(0.46, 0.44, h + 0.08, (0, yb - 0.03, z0), yellow)
    M.gable(0.46, 0.44, 0.16, (0, yb - 0.03, z0 + h + 0.08), roof, hip=0.2, overhang=0.015)
    M.slab_xz([(-0.25, 0.0), (0.25, 0.0), (0.0, 0.12)], 0.03, (0, yb - 0.26, z0 + h + 0.08), white)
    for x in (-0.86, 0.86):
        M.box(0.28, 0.42, h + 0.03, (x, yb - 0.02, z0), yellow)
        M.gable(0.28, 0.42, 0.14, (x, yb - 0.02, z0 + h + 0.03), roof, hip=0.3, overhang=0.015)
    # court wings reaching forward
    for x in (-0.86, 0.86):
        M.box(0.24, 0.5, 0.26, (x, yb - 0.46, z0), yellow)
        M.gable(0.5, 0.24, 0.1, (x, yb - 0.46, z0 + 0.26), roof, rot_z=90, overhang=0.015)
    # white cornice, pilasters and two rows of windows on the garden front
    M.box(1.82, 0.36, 0.025, (0, yb, z0 + h - 0.04), white)
    front = yb - 0.17
    for i in range(13):
        x = -0.72 + i * 0.12
        if abs(x) < 0.24:
            continue
        M.box(0.022, 0.012, h - 0.04, (x, front - 0.005, z0), white)
        if x + 0.06 < 0.7:
            for z in (0.08, 0.22):
                M.box(0.05, 0.01, 0.08, (x + 0.06, front - 0.004, z0 + z), window)
    cfront = yb - 0.25
    for x in (-0.15, 0.0, 0.15):
        for z in (0.08, 0.24):
            M.box(0.06, 0.01, 0.1, (x, cfront - 0.004, z0 + z), window)
    for x in (-0.22, 0.22, -0.075, 0.075):
        M.box(0.025, 0.012, h + 0.04, (x, cfront - 0.005, z0), white)
    # parterre: lawn beds around a round fountain, clipped trees along the sides
    lawn, water = mat("#6fa34f"), mat(WATER, rough=0.2, spec=0.6)
    for sx in (-1, 1):
        for sy in (0, 1):
            M.box(0.42, 0.22, 0.025, (sx * 0.3, -0.38 - sy * 0.3, 0.03), lawn)
    M.cyl(0.12, 0.04, (0, -0.53, 0.03), mat("#e8e2d2"), n=16)
    M.cyl(0.1, 0.045, (0, -0.53, 0.03), water, n=16)
    for i in range(5):
        for x in (-0.72, 0.72):
            M.cone(0.06, 0.2, (x, -0.2 - i * 0.16, 0.03), mat(FOREST), n=8)
    # the garden front faces the viewer, turned a little towards the key light
    M.root.rotation_euler.z = math.radians(-60)


def pass_road(M: Model) -> None:
    """A serpentine road climbing to a saddle between two snowy summits, with a pass hut on top."""
    saddle_y = 0.38

    def height(x, y):
        r = math.hypot(x / 1.25, y / 1.0)
        island = 1.0 - _smooth((r - 0.85) / 0.3)
        if island <= 0:
            return 0.0
        ridge = 0.78 * max(0.0, 1.0 - abs(y - saddle_y) / 1.35) ** 1.15
        h = max(ridge, 1.55 * max(0.0, 1.0 - math.hypot(x + 0.78, y - 0.42) / 0.72) ** 1.25)
        h = max(h, 1.3 * max(0.0, 1.0 - math.hypot(x - 0.8, y - 0.48) / 0.68) ** 1.25)
        return max((h + 0.06 + fbm(x * 4, y * 4, 131) * 0.1) * island, 0.0)

    rock, rock_dark, snow, grass, forest = mat(ROCK), mat(ROCK_DARK), mat(SNOW), mat("#6e8f4c"), mat(GRASS)

    def pick(x, y, z, nz):
        if z > 1.1 or (z > 0.95 and nz > 0.6):
            return 2
        if nz < 0.55:
            return 1
        if z < 0.32:
            return 4
        return 3 if z < 0.85 and nz > 0.72 else 0

    M.terrain(height, [rock, rock_dark, snow, grass, forest], pick, r_max=1.45, rings=30, segs=84)
    # hairpins on the slope that faces the viewer, then over the saddle
    ctrl = [(0.32, -1.02), (0.05, -0.86), (-0.38, -0.74), (-0.42, -0.62), (0.32, -0.5), (0.38, -0.38),
            (-0.3, -0.22), (-0.34, -0.1), (0.2, 0.04), (0.22, 0.16), (0.0, saddle_y), (-0.05, 0.62)]
    path = [(x, y, height(x, y) + 0.03) for x, y in _spline(ctrl, 10)]
    M.strip(path, 0.085, mat("#dcd5c4", rough=0.9), thickness=0.03, name="road")
    # pass hut with a red roof beside the road on the saddle
    hz = height(0.2, saddle_y + 0.05)
    M.box(0.2, 0.15, 0.13, (0.2, saddle_y + 0.05, hz - 0.03), mat("#efe8da"))
    M.gable(0.2, 0.15, 0.09, (0.2, saddle_y + 0.05, hz + 0.1), mat(RED_ROOF), overhang=0.015)
    rng = Rng(137)
    for _ in range(40):
        x, y = rng.uniform(-1.1, 1.1), rng.uniform(-1.0, -0.2)
        z = height(x, y)
        if 0.04 < z < 0.4 and (abs(x) > 0.48 or y < -0.95):
            M.conifer(x, y, rng.uniform(0.18, 0.26), mat(FOREST), mat(TRUNK), z=z - 0.02)
    # the valley runs away from the viewer, the saddle faces the camera
    M.root.rotation_euler.z = math.radians(-50)


def bridge(M: Model) -> None:
    """A two-tier stone viaduct across a wooded gorge with a river."""
    deck = 0.9

    def height(x, y):
        r = math.hypot(x / 1.3, y / 0.8)
        island = 1.0 - _smooth((r - 0.75) / 0.35)
        if island <= 0:
            return 0.0
        ax = abs(x + 0.04 * math.sin(y * 3))
        flank = 0.95 * _smooth((ax - 0.42) / 0.55)
        rough = fbm(x * 4, y * 4, 141) * 0.12 * min(1.0, ax / 0.4)
        return max((0.05 + flank + rough) * island, 0.0)

    M.terrain(height, [mat(ROCK), mat(GRASS), mat(FOREST)],
              lambda x, y, z, nz: 0 if nz < 0.62 else (1 if z < 0.45 else 2), r_max=1.6, rings=26)
    M.ribbon([(0.02, -1.0), (-0.04, -0.5), (0.05, 0.0), (-0.02, 0.5), (0.04, 1.0)], 0.2, 0.065,
             mat(WATER, rough=0.3, spec=0.5))
    stone, stone_dark, trim = mat("#dccfb2"), mat("#bfae8e"), mat("#9d8f78")
    pitch, pier, th = 0.27, 0.075, 0.13
    xs = [pitch * (k - 3) for k in range(7)]  # pier centres
    for x in xs:
        M.box(pier, th + 0.02, 0.6, (x, 0, 0.0), stone_dark, taper=0.9)
    for x0, x1 in zip(xs, xs[1:]):
        cx = (x0 + x1) / 2
        if abs(cx) < 0.5:  # lower tier only over the gorge
            M.arch(pitch - pier, th, 0.24, 0.5, (cx, 0, 0), stone, n=10)
        M.arch(pitch - pier, th, 0.62, deck - 0.04, (cx, 0, 0), stone, n=10)
    M.box(pitch * 6 + 0.1, th + 0.04, 0.05, (0, 0, 0.5), trim)  # string course between the tiers
    for x in (xs[0] - 0.22, xs[-1] + 0.22):  # abutments into the flanks
        M.box(0.36, th + 0.02, deck - 0.04, (x, 0, 0.0), stone_dark)
    M.box(pitch * 6 + 0.8, th + 0.06, 0.05, (0, 0, deck - 0.04), trim)  # deck slab and parapets
    for y in (-(th + 0.06) / 2 + 0.012, (th + 0.06) / 2 - 0.012):
        M.box(pitch * 6 + 0.8, 0.024, 0.05, (0, y, deck + 0.01), stone_dark)
    rng = Rng(149)
    for _ in range(36):
        x, y = rng.uniform(-1.2, 1.2), rng.uniform(-0.8, 0.8)
        z = height(x, y)
        if z > 0.3 and abs(y) > 0.14:
            M.conifer(x, y, rng.uniform(0.2, 0.28), mat(FOREST), mat(TRUNK), z=z - 0.02)
    # the viaduct spans the picture, turned a little towards the key light
    M.root.rotation_euler.z = math.radians(-58)


def cave(M: Model) -> None:
    """A dark cave mouth in a rock face, a path up to it and a small hut at its foot."""
    def height(x, y):
        r = math.hypot(x / 1.15, y / 1.0)
        island = 1.0 - _smooth((r - 0.85) / 0.28)
        if island <= 0:
            return 0.0
        wall = 1.0 * _smooth((y + 0.02) / 0.2) + 0.4 * _smooth((y - 0.25) / 0.6)
        wall *= 0.75 + 0.25 * _smooth(1.0 - abs(x) / 0.9)
        return max((0.08 + wall + fbm(x * 4, y * 4, 151) * 0.12) * island, 0.0)

    M.terrain(height, [mat(ROCK), mat(ROCK_DARK), mat(GRASS), mat(FOREST)],
              lambda x, y, z, nz: 1 if nz < 0.4 else (0 if nz < 0.7 else (2 if z < 0.3 else 3)),
              r_max=1.45, rings=34, segs=84)
    rng = Rng(157)
    n = 14
    outline = [(-0.33, 0.06), (0.33, 0.06)]
    for i in range(n + 1):
        a = math.pi * i / n
        rr = 1.0 + rng.uniform(-0.08, 0.08) if 0 < i < n else 1.0
        outline.append((0.33 * math.cos(a) * rr, 0.28 + 0.34 * math.sin(a) * rr))
    rim = [(x * 1.16, 0.06 + (z - 0.06) * 1.1) for x, z in outline]
    y0 = -0.07
    M.slab_xz(rim, 0.02, (0, y0 + 0.015, 0), mat("#4d463f"))
    M.slab_xz(outline, 0.02, (0, y0, 0), mat("#0d1016", rough=1.0, spec=0.0))
    # path from the mouth down to the meadow, a hut at its foot
    path = _spline([(0.0, y0 - 0.04), (0.05, -0.3), (-0.12, -0.55), (0.02, -0.82)], 8)
    M.ribbon(path, 0.1, 0.1, mat("#d8cfba", rough=0.9))
    M.box(0.24, 0.17, 0.16, (0.42, -0.45, 0.06), mat("#8a5a3c"))
    M.gable(0.24, 0.17, 0.1, (0.42, -0.45, 0.22), mat(RED_ROOF), overhang=0.015)
    for _ in range(34):
        x, y = rng.uniform(-1.0, 1.0), rng.uniform(-0.9, 0.9)
        z = height(x, y)
        on_top = y > 0.22 and z > 0.7
        on_meadow = y < -0.35 and abs(x) > 0.35 and z > 0.04
        if on_top or on_meadow:
            M.conifer(x, y, rng.uniform(0.2, 0.28), mat(FOREST), mat(TRUNK), z=z - 0.02)
    # the rock face turned towards the viewer and the key light
    M.root.rotation_euler.z = math.radians(-60)


def ski_jump(M: Model) -> None:
    """A ski jump seen from the side: tower, in-run down the hill, take-off and the white landing hill."""
    def ground(x):
        if x <= -0.95:
            return 0.04
        if x <= 0.05:
            return 0.04 + 0.72 * _smooth((x + 0.95) / 1.0)  # landing hill: knoll, steep middle, outrun
        return 0.76 + 0.7 * (x - 0.05)

    def height(x, y):
        r = math.hypot(x / 1.25, y / 0.85)
        island = 1.0 - _smooth((r - 0.8) / 0.3)
        if island <= 0:
            return 0.0
        side = 1.0 - 0.35 * _smooth((abs(y) - 0.3) / 0.5)
        return max((ground(x) * side + fbm(x * 4, y * 4, 161) * 0.05 * min(1.0, abs(y) / 0.3)) * island, 0.0)

    snow, grass, forest, rock = mat(SNOW), mat(GRASS), mat(FOREST), mat(ROCK)

    def pick(x, y, z, nz):
        if abs(y) < 0.2 and x < 0.1:
            return 0
        if nz < 0.3:
            return 3
        return 1 if z < 0.5 else 2

    M.terrain(height, [snow, grass, forest, rock], pick, r_max=1.5, rings=28, segs=84)
    # in-run: steep at the top, flattening into the take-off table above the knoll
    x_edge, z_edge, length = 0.06, 0.92, 0.8
    pts = []
    for i in range(13):
        d = length * (1 - i / 12)
        pts.append((x_edge + d, 0.0, z_edge + 0.85 * d - 0.3 * d * (length - d) / length))
    concrete, white = mat("#8f949b"), mat("#f6f8fa", rough=0.5)
    M.strip([(x, y, z - 0.012) for x, y, z in pts], 0.17, concrete, thickness=0.06, name="inrun")
    M.strip(pts, 0.12, white, name="track")
    # a solid concrete wedge under the in-run, so the ramp reads as one profile
    wedge = [(x, ground(x) - 0.06) for x, _, _ in pts] + [(x, z - 0.06) for x, _, z in reversed(pts)]
    M.slab_xz(wedge, 0.13, (0, 0, 0), mat("#a3a8af"))
    # tower with a wide glazed head at the top of the in-run
    zt = pts[0][2]
    M.box(0.16, 0.16, zt + 0.12 - ground(0.95), (0.95, 0, ground(0.95) - 0.02), mat("#9aa0a8"), taper=0.85)
    M.box(0.34, 0.26, 0.14, (0.97, 0, zt + 0.08), mat("#3f4a58", rough=0.4, spec=0.5))
    M.box(0.36, 0.28, 0.03, (0.97, 0, zt + 0.22), mat("#e6e3dc"))
    rng = Rng(167)
    for _ in range(40):
        x, y = rng.uniform(-1.1, 1.1), rng.uniform(-0.85, 0.85)
        if abs(y) < 0.32:
            continue
        z = height(x, y)
        if z > 0.06:
            M.conifer(x, y, rng.uniform(0.2, 0.28), forest, mat(TRUNK), z=z - 0.02)
    # side view of the profile, turned a little towards the key light
    M.root.rotation_euler.z = math.radians(-60)
