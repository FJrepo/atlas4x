"""The signature landmarks, one real place each. Stylised and simplified on purpose: recognisable at 64 px, not
photoreal.

Each builder receives a `Model` and creates its parts around the origin (+X east, +Y north). The camera looks
from the south-west, the key light comes from the north-west, so west faces are lit and south faces shaded.
"""

from __future__ import annotations

import math

from .kit import Model, Rng, fbm, mat, stripe_mat

# shared palette (sRGB hex)
STONE = "#d6ccb4"
STONE_DARK = "#b3a68c"
SLATE = "#4f5763"
COPPER = "#5aa98c"
RED_ROOF = "#ad4a31"
GRASS = "#5f9a43"
FOREST = "#2f6b3a"
TRUNK = "#5b4030"
ROCK = "#857a6e"
ROCK_DARK = "#6a6159"
WATER = "#3f86c8"
SNOW = "#f3f6fa"
ICE = "#a8d9ee"


def _smooth(t: float) -> float:
    t = min(max(t, 0.0), 1.0)
    return t * t * (3 - 2 * t)


# ---------------------------------------------------------------------------------------------------------------


def stephansdom(M: Model) -> None:
    wall, wall_dark = mat(STONE), mat(STONE_DARK)
    roof = stripe_mat("tiles", ["#2a2e38", "#e3b53c", "#3c7d55", "#e3b53c", "#efe8d6", "#e3b53c"],
                      axis_u="x", axis_v="z", freq_v=1.3, zig_freq=3.2, zig_amp=0.9)
    roof_plain = mat("#3f6f55")
    # nave (west) and choir (east)
    M.box(1.25, 0.78, 0.62, (-0.18, 0, 0), wall)
    M.gable(1.25, 0.78, 0.78, (-0.18, 0, 0.62), roof, overhang=0.02)
    M.box(0.85, 0.62, 0.58, (0.85, 0, 0), wall)
    M.gable(0.85, 0.62, 0.62, (0.85, 0, 0.58), roof, hip=0.0, overhang=0.02)
    M.cyl(0.31, 0.58, (1.27, 0, 0), wall, n=8)  # apse
    M.cone(0.33, 0.5, (1.27, 0, 0.58), roof_plain, n=8)
    # west front with the two small octagonal towers and the giant door
    M.box(0.14, 0.86, 0.95, (-0.85, 0, 0), wall_dark)
    for y in (-0.3, 0.3):
        M.cyl(0.085, 1.15, (-0.86, y, 0), wall_dark, n=8)
        M.cone(0.095, 0.32, (-0.86, y, 1.15), mat(SLATE), n=8)
    # south tower: square stages tapering into a tall octagonal spire
    tx, ty = 0.05, -0.62
    M.box(0.4, 0.4, 0.95, (tx, ty, 0), wall_dark, taper=0.92)
    M.box(0.34, 0.34, 0.55, (tx, ty, 0.95), wall_dark, taper=0.85)
    M.cyl(0.17, 0.45, (tx, ty, 1.5), wall_dark, n=8, r_top=0.13)
    M.cone(0.14, 1.25, (tx, ty, 1.95), wall_dark, n=8)
    for dx, dy in ((-1, -1), (1, -1), (1, 1), (-1, 1)):  # corner pinnacles
        M.cone(0.04, 0.3, (tx + dx * 0.15, ty + dy * 0.15, 1.5), wall_dark, n=4)
    # unfinished north tower with its small renaissance cap
    nx, ny = 0.05, 0.6
    M.box(0.36, 0.36, 1.05, (nx, ny, 0), wall_dark, taper=0.95)
    M.lathe([(0.16, 0.0), (0.17, 0.08), (0.12, 0.18), (0.05, 0.24), (0.05, 0.3), (0.0, 0.38)],
            (nx, ny, 1.05), mat(COPPER), n=8)


def riesenrad(M: Model, spin: float = 0.0) -> None:
    """The giant wheel in the Prater. `spin` (radians) turns the wheel clockwise as the camera sees it: spokes and
    cabins move, the cabins stay upright, the rims (48-fold symmetric), axle, trestles and station stay still. The
    spin frames of `build.py --spin` use it; spin = 0 is the regular sprite."""
    steel = mat("#a3aab5", rough=0.6)
    steel_dark = mat("#6c7380", rough=0.6)
    red = mat("#c9332a", rough=0.6)
    hub_z, radius, half = 1.36, 1.2, 0.14
    axis = (0, 1, 0)
    for y in (-half, half):
        M.torus(radius, 0.045, (0, y, hub_z), steel, n_major=48, n_minor=6, axis=axis)
        M.torus(radius * 0.9, 0.025, (0, y, hub_z), steel, n_major=48, n_minor=5, axis=axis)
    M.rod((0, -0.32, hub_z), (0, 0.32, hub_z), 0.07, steel_dark, n=10)
    n_spokes = 30
    for i in range(n_spokes):
        a = 2 * math.pi * (i + 0.5) / n_spokes - spin
        x, z = math.cos(a) * radius * 0.97, hub_z + math.sin(a) * radius * 0.97
        for y in (-half, half):
            M.rod((0, y * 1.6, hub_z), (x, y, z), 0.011, steel, n=4)
    # 15 cabins hanging between the rims (the classic red wagons)
    for i in range(15):
        a = 2 * math.pi * i / 15 + 0.11 - spin
        x, z = math.cos(a) * radius, hub_z + math.sin(a) * radius
        M.box(0.22, 0.32, 0.16, (x, 0, z - 0.15), red)
        M.box(0.24, 0.34, 0.03, (x, 0, z), mat("#efe9dc"))
    # two A-frame trestles and the cross beam
    for y in (-0.42, 0.42):
        for x in (-0.62, 0.62):
            M.rod((x, y, 0), (0, y * 0.7, hub_z), 0.045, steel_dark, n=6)
        M.rod((-0.38, y * 0.88, hub_z * 0.38), (0.38, y * 0.88, hub_z * 0.38), 0.025, steel_dark, n=5)
    # station building and a small plaza
    M.box(1.5, 1.05, 0.03, (0, 0, 0), mat("#b9b4a7"))
    M.box(0.5, 0.36, 0.2, (0, -0.42, 0.03), mat("#e6dfcf"))
    M.gable(0.5, 0.36, 0.1, (0, -0.42, 0.23), mat(RED_ROOF))
    # the wheel faces the viewer, turned a little towards the key light
    M.root.rotation_euler.z = math.radians(-20)


def _mound(cx, cy, rx, ry, height, plateau, seed, rough=0.08, steep=1.6):
    def h(x, y):
        dx, dy = (x - cx) / rx, (y - cy) / ry
        d = max(math.sqrt(dx * dx + dy * dy) + fbm(x * 3.0, y * 3.0, seed) * rough * 2, 0.0)
        if d >= 1.0:
            return 0.0
        v = height * (1.0 - d ** steep) ** 0.7
        return min(v, plateau) + fbm(x * 6.0, y * 6.0, seed + 7) * rough * min(v / height, 1.0)
    return h


def hohensalzburg(M: Model) -> None:
    top = 0.62
    hill = _mound(0.0, 0.0, 1.35, 0.85, 0.78, top, seed=11, rough=0.05, steep=1.4)
    rock, grass, forest = mat(ROCK), mat(GRASS), mat(FOREST)

    def pick(x, y, z, nz):
        if z > top - 0.03 and nz > 0.9:
            return 1
        if nz < 0.6:
            return 0
        return 2 if fbm(x * 5, y * 5, 3) > -0.05 else 1

    M.terrain(hill, [rock, grass, forest], pick, r_max=1.6)
    rng = Rng(5)
    for _ in range(26):
        a, r = rng.uniform(0, 2 * math.pi), rng.uniform(0.75, 0.98)
        x, y = math.cos(a) * 1.35 * r, math.sin(a) * 0.85 * r
        z = hill(x, y)
        if 0.05 < z < top - 0.1:
            M.broadleaf(x, y, rng.uniform(0.16, 0.24), forest, mat(TRUNK), z=z - 0.02)
    white, white_dark = mat("#f1eee6"), mat("#d9d4c8")
    slate, red = mat(SLATE), mat(RED_ROOF)
    z0 = top - 0.04
    # curtain wall along the plateau edge
    ring = [(-0.95, -0.2), (-0.7, -0.5), (0.1, -0.6), (0.75, -0.42), (1.0, -0.05), (0.8, 0.38), (0.1, 0.52),
            (-0.65, 0.42), (-0.98, 0.15)]
    M.prism(ring, z0, z0 + 0.2, (0, 0, 0), white_dark, m_top=mat("#a39d91"))
    # Hoher Stock (the main palace block) with its tower, plus other wings
    M.box(0.62, 0.36, 0.42, (0.05, 0.02, z0 + 0.2), white)
    M.gable(0.62, 0.36, 0.2, (0.05, 0.02, z0 + 0.62), slate, overhang=0.02)
    M.box(0.17, 0.17, 0.62, (-0.2, -0.12, z0 + 0.2), white)
    M.pyramid(0.2, 0.2, 0.22, (-0.2, -0.12, z0 + 0.82), red)
    M.box(0.5, 0.2, 0.26, (0.62, 0.1, z0 + 0.2), white, rot_z=-20)
    M.gable(0.5, 0.2, 0.12, (0.62, 0.1, z0 + 0.46), red, rot_z=-20)
    M.box(0.45, 0.22, 0.22, (-0.55, 0.15, z0 + 0.2), white, rot_z=15)
    M.gable(0.45, 0.22, 0.12, (-0.55, 0.15, z0 + 0.42), slate, rot_z=15)
    M.box(0.3, 0.18, 0.2, (-0.45, -0.3, z0 + 0.2), white)
    M.gable(0.3, 0.18, 0.1, (-0.45, -0.3, z0 + 0.4), red)
    # round bastion towers
    for x, y in ((-0.93, -0.03), (0.92, -0.25), (0.35, -0.55), (-0.62, -0.45)):
        M.cyl(0.11, 0.33, (x, y, z0), white_dark, n=10)
        M.cone(0.13, 0.16, (x, y, z0 + 0.33), slate, n=10)


def stift_melk(M: Model) -> None:
    plateau = 0.42
    rock_fn = _mound(0.1, 0.05, 1.25, 0.72, 0.55, plateau, seed=23, rough=0.05, steep=2.2)
    rock, grass, forest = mat(ROCK), mat(GRASS), mat(FOREST)

    def pick(x, y, z, nz):
        if z > plateau - 0.03 and nz > 0.9:
            return 1
        if nz < 0.65:
            return 0
        return 2

    M.terrain(rock_fn, [rock, grass, forest], pick, center=(0.1, 0.05), r_max=1.5)
    # the Danube curving round the west and south foot of the rock
    path = [(-1.45, 0.45), (-1.38, 0.0), (-1.22, -0.42), (-0.88, -0.74), (-0.35, -0.9), (0.25, -0.9),
            (0.75, -0.8)]
    M.ribbon(path, 0.26, 0.006, mat(WATER, rough=0.3, spec=0.5), widths=[0.08, 0.2, 0.26, 0.26, 0.26, 0.2, 0.08])
    yellow, white, roof, copper = mat("#e7b347"), mat("#f2ede0"), mat("#a24d33"), mat(COPPER)
    z0 = plateau - 0.03
    # long south and north wings, east wing and the cross wing
    for y in (-0.36, 0.36):
        M.box(1.55, 0.15, 0.3, (0.22, y, z0), yellow)
        M.gable(1.55, 0.15, 0.1, (0.22, y, z0 + 0.3), roof, overhang=0.015)
    M.box(0.15, 0.87, 0.3, (0.98, 0, z0), yellow)
    M.gable(0.87, 0.15, 0.1, (0.98, 0, z0 + 0.3), roof, rot_z=90)
    M.box(0.13, 0.6, 0.26, (0.5, 0, z0), yellow)
    M.gable(0.6, 0.13, 0.09, (0.5, 0, z0 + 0.26), roof, rot_z=90)
    # west wings reaching to the curved terrace (Altane)
    for y in (-0.36, 0.36):
        M.box(0.35, 0.15, 0.26, (-0.72, y * 0.92, z0), yellow)
        M.gable(0.35, 0.15, 0.09, (-0.72, y * 0.92, z0 + 0.26), roof)
    M.arc_wall(0.33, 0.07, 0.12, 100, 260, (-0.85, 0, z0), white, n=14)
    # the church: nave, twin-tower west front and the dome
    M.box(0.75, 0.24, 0.36, (-0.05, 0, z0), yellow)
    M.gable(0.75, 0.24, 0.13, (-0.05, 0, z0 + 0.36), roof)
    M.box(0.12, 0.42, 0.44, (-0.46, 0, z0), yellow)
    for y in (-0.15, 0.15):
        M.box(0.13, 0.13, 0.58, (-0.46, y, z0), yellow)
        M.box(0.14, 0.14, 0.04, (-0.46, y, z0 + 0.58), white)
        M.onion(0.075, 0.3, (-0.46, y, z0 + 0.62), copper, n=10)
    M.cyl(0.14, 0.18, (0.08, 0, z0 + 0.36), yellow, n=12)
    M.lathe([(0.15, 0.0), (0.145, 0.06), (0.11, 0.14), (0.05, 0.18), (0.045, 0.24), (0.02, 0.29), (0.0, 0.31)],
            (0.08, 0, z0 + 0.54), copper, n=12)
    rng = Rng(9)
    for _ in range(16):
        a, r = rng.uniform(0, 2 * math.pi), rng.uniform(0.78, 0.97)
        x, y = 0.1 + math.cos(a) * 1.25 * r, 0.05 + math.sin(a) * 0.72 * r
        z = rock_fn(x, y)
        if 0.04 < z < plateau - 0.08:
            M.broadleaf(x, y, rng.uniform(0.13, 0.2), forest, mat(TRUNK), z=z - 0.02)


def erzberg(M: Model) -> None:
    risers = [mat("#9c4a2e"), mat("#b8603a")]
    treads = [mat("#cf9466"), mat("#c27e50")]
    rng = Rng(31)
    n_pts = 34
    jitter = [rng.uniform(-0.06, 0.06) for _ in range(n_pts)]
    levels = 10
    dz = 0.1
    for k in range(levels):
        s = 1.0 - k / levels * 0.6
        ox, oy = 0.035 * k, 0.04 * k  # the summit sits towards the north-east: wide terraces face the viewer
        outline = []
        for i in range(n_pts):
            a = 2 * math.pi * i / n_pts
            r = 1.0 * s * (1.0 + jitter[i] * (0.4 + k / levels) + 0.1 * math.cos(a - 0.6))
            outline.append((ox + r * math.cos(a) * 1.1, oy + r * math.sin(a)))
        M.prism(outline, k * dz, (k + 1) * dz, (0, 0, 0), risers[k % 2], m_top=treads[k % 2], scale_top=0.97)
    top = levels * dz
    M.lathe([(0.32, 0.0), (0.26, 0.1), (0.12, 0.2), (0.0, 0.24)], (0.035 * levels + 0.05, 0.04 * levels + 0.05, top),
            mat("#8a4a30"), n=9)
    # the green, unmined back of the mountain
    forest = mat(FOREST)
    for i in range(14):
        a = math.radians(15 + i * 8)
        r = 1.08 + rng.uniform(-0.05, 0.05)
        M.conifer(math.cos(a) * r * 1.1, math.sin(a) * r, rng.uniform(0.2, 0.28), forest, mat(TRUNK))
    # haul trucks on the terraces
    yellow = mat("#f2c21b")
    for k, a in ((1, 200), (3, 235), (5, 262), (2, 296), (7, 230)):
        s = 1.0 - (k + 0.6) / levels * 0.6
        x = 0.035 * (k + 1) + math.cos(math.radians(a)) * s * 1.1
        y = 0.04 * (k + 1) + math.sin(math.radians(a)) * s
        M.box(0.11, 0.065, 0.065, (x, y, (k + 1) * dz), yellow, rot_z=a + 90)


def grossglockner(M: Model) -> None:
    peak = (-0.25, 0.3)
    p0, p1 = (0.1, -0.05), (0.75, -1.05)  # the Pasterze: head below the summit, tongue towards the viewer

    def glacier_info(x, y):
        """Distance to the glacier centre line, position t along it (0 = head, 1 = snout) and half width."""
        vx, vy = p1[0] - p0[0], p1[1] - p0[1]
        t = ((x - p0[0]) * vx + (y - p0[1]) * vy) / (vx * vx + vy * vy)
        tc = min(max(t, 0.0), 1.0)
        cx, cy = p0[0] + vx * tc, p0[1] + vy * tc
        return math.hypot(x - cx, y - cy), t, 0.36 - 0.16 * tc

    def massif(x, y):
        d = math.hypot(x - peak[0], y - peak[1])
        h = 2.1 * max(0.0, 1.0 - d / 1.0) ** 1.3
        h = max(h, 1.2 * max(0.0, 1.0 - math.hypot(x + 0.68, y - 0.5) / 0.6) ** 1.3)  # Glocknerwand
        h = max(h, 1.15 * max(0.0, 1.0 - math.hypot(x - 0.75, y - 0.45) / 0.7) ** 1.3)  # Johannisberg side
        return h

    def height(x, y):
        r = math.hypot(x * 0.85, y * 0.8)
        island = 1.0 - _smooth((r - 0.95) / 0.3)
        if island <= 0:
            return 0.0
        h = massif(x, y) + 0.3 + fbm(x * 3.5, y * 3.5, 41) * 0.16
        dist, t, half = glacier_info(x, y)
        if -0.3 < t < 1.2:
            tc = min(max(t, 0), 1)
            surf = 0.8 - 0.55 * tc + fbm(x * 5, y * 5, 43) * 0.03
            w = _smooth(1.0 - (dist - half) / 0.2) if dist > half else 1.0
            h = h * (1 - w) + min(h, surf) * w
        return max(h * island, 0.0)

    rock, rock_dark, snow, meadow = mat(ROCK), mat(ROCK_DARK), mat(SNOW), mat("#6e8f4c")
    ice, crevasse = mat("#8fcdea", rough=0.4), mat("#5f9fc4", rough=0.4)

    def pick(x, y, z, nz):
        dist, t, half = glacier_info(x, y)
        if -0.05 < t < 1.0 and z < 0.95:
            if dist < half * 0.92:
                return 5 if (t * 7.0) % 1.0 < 0.2 and dist < half * 0.7 else 3
            if dist < half * 1.2:
                return 1  # lateral moraine
        if z > 1.3 or (z > 0.85 and nz > 0.7):
            return 2
        if nz > 0.85 and z < 0.45:
            return 4
        return 1 if nz < 0.55 else 0

    M.terrain(height, [rock, rock_dark, snow, ice, meadow, crevasse], pick, center=peak, r_max=2.0, rings=28,
              segs=84)


def zwentendorf(M: Model) -> None:
    """The nuclear power plant that never went on line: the tall reactor block, the turbine hall and the slim
    exhaust stack on the flat south bank of the Danube."""
    M.box(2.1, 1.75, 0.03, (0, -0.05, 0), mat("#7ea957"))
    M.box(1.55, 0.95, 0.012, (0.12, -0.08, 0.03), mat("#b3ada2"))  # concrete yard
    # the Danube along the north side (flowing east), with a strip of riverside trees
    M.ribbon([(-1.15, 0.86), (-0.3, 0.88), (0.5, 0.84), (1.15, 0.8)], 0.32, 0.034, mat(WATER, rough=0.3, spec=0.5))
    concrete, concrete_dark = mat("#e4e0d6"), mat("#c3beb2")
    band, roof = mat("#5b6675"), mat("#8e8a82")
    # reactor building: a tall block with a dark band of windows below the roof edge and a stepped roof
    rx, ry = -0.12, 0.12
    M.box(0.62, 0.56, 0.98, (rx, ry, 0.03), concrete)
    M.box(0.63, 0.57, 0.09, (rx, ry, 0.79), band)
    M.box(0.64, 0.58, 0.04, (rx, ry, 1.01), concrete_dark)
    M.box(0.4, 0.34, 0.08, (rx + 0.04, ry + 0.04, 1.05), roof)
    # turbine hall to the east, lower annexes to the south
    M.box(0.95, 0.42, 0.44, (0.62, 0.02, 0.03), concrete_dark)
    M.box(0.97, 0.44, 0.04, (0.62, 0.02, 0.47), roof)
    M.box(0.6, 0.24, 0.22, (0.32, -0.4, 0.03), concrete)
    M.box(0.61, 0.25, 0.03, (0.32, -0.4, 0.25), roof)
    M.box(0.3, 0.3, 0.3, (-0.1, -0.42, 0.03), concrete_dark)
    # exhaust stack west of the reactor block, joined by a pipe bridge, with two platform rings
    sx, sy = -0.8, 0.3
    M.cyl(0.085, 1.85, (sx, sy, 0.03), concrete, n=14, r_top=0.06)
    for z in (1.12, 1.72):
        M.cyl(0.095 - 0.017 * (z - 1.12) / 0.6, 0.04, (sx, sy, z), band, n=14)
    M.cyl(0.075, 0.035, (sx, sy, 1.85), band, n=14)
    M.rod((sx + 0.06, sy, 0.62), (rx - 0.31, sy, 0.62), 0.03, concrete_dark, n=6)
    rng = Rng(127)
    for x in (-0.95, -0.7, -0.45, -0.2, 0.05, 0.3, 0.55, 0.8, 1.0):
        M.broadleaf(x + rng.uniform(-0.06, 0.06), 0.62 + rng.uniform(-0.03, 0.03), rng.uniform(0.18, 0.24),
                    mat(FOREST), mat(TRUNK), z=0.03)
    for x, y in ((-0.95, -0.6), (0.95, -0.55), (-0.55, -0.75)):
        M.broadleaf(x, y, rng.uniform(0.2, 0.26), mat(FOREST), mat(TRUNK), z=0.03)
