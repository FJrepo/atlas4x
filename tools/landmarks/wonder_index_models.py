"""Original index vignettes. All distances in the landmark kit's local model space."""

import math
import random
from lmgen.kit import mat, fbm
from lmgen.signature import (
    STONE,
    STONE_DARK,
    SLATE,
    RED_ROOF,
    GRASS,
    FOREST,
    TRUNK,
    ROCK,
    SNOW,
    ICE,
)

PAPER, GOLD, DOOR = "#f3e9cd", "#ddb66e", "#424b4c"
MOSS, LIME, LEAF, REED = "#698349", "#a8af52", "#537d37", "#b18d4f"


def oval(m, x, y, rx, ry, base, top, colour, side=None, seed=1):
    rng = random.Random(seed)
    loop = []
    for i in range(19):
        a = math.tau * i / 19
        r = rng.uniform(0.95, 1.04)
        loop.append((x + rx * r * math.cos(a), y + ry * r * math.sin(a)))
    return m.prism(loop, base, top, m=mat(side or colour), m_top=mat(colour))


def hall(m, x, y, z, w, d, h, wall=PAPER, roof=RED_ROOF, pitch=0.16, windows=3):
    m.box(w, d, h, (x, y, z), mat(wall))
    m.gable(w + 0.04, d + 0.04, pitch, (x, y, z + h), mat(roof), hip=0.08)
    for i in range(windows):
        xx = x + w * ((i + 0.5) / windows - 0.5)
        m.box(
            min(0.09, w / windows * 0.49),
            0.014,
            h * 0.32,
            (xx, y - d / 2, z + h * 0.43),
            mat(DOOR),
        )


def tree(m, x, y, z, h, green, seed):
    """Smooth light stem, high fork and overlapping lobes make a deciduous crown."""
    rng = random.Random(seed)
    bark = mat("#a29882")
    m.cyl(0.082 * h, 0.68 * h, (x, y, z), bark, n=9, r_top=0.054 * h)
    for k in range(3):
        a = k * math.tau / 3 + rng.random() * 0.55
        xx, yy = x + 0.21 * h * math.cos(a), y + 0.21 * h * math.sin(a)
        m.rod((x, y, z + 0.38 * h), (xx, yy, z + 0.69 * h), 0.035 * h, bark)
        m.ico(
            0.25 * h,
            (xx, yy, z + 0.59 * h + rng.random() * 0.08 * h),
            mat(green),
            sub=2,
            squash=0.82,
        )
    m.ico(0.28 * h, (x, y, z + 0.79 * h), mat(green), sub=2, squash=0.77)


def beech(m):
    oval(m, 0, 0, 1.16, 0.84, 0, 0.11, MOSS, TRUNK)
    plants = [
        (-0.59, 0.2, 1.24),
        (0.06, 0.4, 1.62),
        (0.68, 0.22, 1.33),
        (-0.41, -0.42, 0.93),
        (0.49, -0.3, 1.02),
    ]
    for i, (x, y, h) in enumerate(plants):
        tree(m, x, y, 0.11, h, [LEAF, "#809540", FOREST, "#719042"][i % 4], 43 + i)


def wachau(m):
    oval(m, 0, -0.16, 1.35, 0.87, 0, 0.085, "#538ea5", STONE_DARK)
    for k in range(3):
        y = 0.08 + 0.12 * k
        rx, ry = 1.22 - k * 0.15, 0.58 - k * 0.073
        top = 0.24 + 0.19 * k
        offset = 0.075 * k
        outline = [
            (offset + rx * x, y + ry * s)
            for x, s in [
                (-1, -0.37),
                (-0.66, -0.87),
                (-0.12, -1),
                (0.48, -0.74),
                (0.94, -0.33),
                (1, 0.27),
                (0.77, 0.76),
                (0.22, 1),
                (-0.67, 0.87),
                (-0.97, 0.48),
            ]
        ]
        m.prism(
            outline,
            0.08 if k == 0 else top - 0.19,
            top,
            m=mat("#b4a180"),
            m_top=mat("#a6ac65"),
        )
        for stripe in range(3):
            xx = offset + (stripe - 1) * rx * 0.39
            m.ribbon(
                [
                    (xx - 0.12, y - ry * 0.41),
                    (xx - 0.06, y),
                    (xx + 0.12, y + ry * 0.54),
                ],
                0.077,
                top + 0.008,
                mat("#6b8541"),
            )
        for j in range(13 - k):
            t = j / (12 - k)
            xx = offset + rx * (1.71 * t - 0.86)
            yy = y - ry * (0.36 + 0.45 * math.sin(math.pi * t))
            m.cyl(0.015, 0.12, (xx, yy, top), mat(TRUNK), n=5)
            m.ico(
                0.074,
                (xx, yy, top + 0.035),
                mat([LEAF, MOSS, FOREST][j % 3]),
                sub=1,
                squash=0.82,
            )
        # Dark separations break the long dry-stone face into masonry courses.
        for j in range(8):
            t = j / 7
            xx = offset + rx * (-0.63 + 1.03 * t)
            yy = y - ry * (0.87 + 0.11 * math.sin(t * math.pi))
            m.box(0.042, 0.018, 0.05, (xx, yy, top - 0.086), mat("#8c8372"))
    for x, y in [(-0.9, -0.52), (-0.16, -0.73), (0.43, -0.60)]:
        m.ribbon([(x - 0.14, y), (x + 0.12, y + 0.015)], 0.018, 0.092, mat("#a5c2bf"))
    hall(m, 0.24, 0.24, 0.62, 0.49, 0.32, 0.23, pitch=0.14)
    hall(m, -0.21, 0.28, 0.62, 0.28, 0.27, 0.19, GOLD, pitch=0.13, windows=2)


def hallstatt(m):
    oval(m, 0, -0.16, 1.3, 0.91, 0, 0.09, "#39869c", ROCK)

    def terrain(x, y):
        # A broken limestone ridge with a high shoulder and a buttress.
        edge = max(0, 1 - ((x - 0.04) / 1.22) ** 4 - ((y - 0.43) / 0.64) ** 4)
        crest = 0.72 + 0.23 * math.cos(x * 4.2) + 0.16 * math.sin(x * 10 + 0.6)
        spine = 0.48 + 0.13 * math.sin(x * 3)
        rise = max(0, 1 - abs(y - spine) * 1.85)
        h = crest * (rise**0.73) + 0.21 * fbm(x * 8 + y * 3, y * 6, 87)
        return max(0, edge * h * 1.24)

    m.terrain(
        terrain,
        [mat(FOREST), mat(ROCK), mat("#beb8a8")],
        lambda x, y, z, n: 0 if z < 0.38 else (2 if z > 0.79 else 1),
        center=(0, 0.45),
        r_max=2,
        rings=22,
    )
    oval(m, -0.56, -0.09, 0.64, 0.31, 0.055, 0.14, MOSS)
    for i, (x, y) in enumerate([(-0.92, -0.12), (-0.58, -0.17), (-0.28, -0.08)]):
        hall(
            m,
            x,
            y,
            0.14,
            0.27,
            0.17,
            0.15,
            [PAPER, GOLD, STONE][i],
            pitch=0.11,
            windows=1,
        )
    m.box(0.17, 0.16, 0.4, (-0.65, 0.04, 0.14), mat(PAPER))
    m.pyramid(0.21, 0.2, 0.34, (-0.65, 0.04, 0.54), mat(SLATE))
    for x, y, w in [(0, -0.55, 0.54), (0.42, -0.30, 0.36), (-0.42, -0.66, 0.23)]:
        m.ribbon(
            [(x - w / 2, y), (x, y + 0.02), (x + w / 2, y)],
            0.025,
            0.095,
            mat("#9abfc4"),
        )


def reeds(m):
    oval(m, 0, 0, 1.28, 0.88, 0, 0.085, "#5f9fa4", STONE_DARK)
    rng = random.Random(706)
    islands = [(-0.56, 0.16, 0.62, 0.40), (0.59, 0.25, 0.47, 0.35)]
    for x, y, rx, ry in islands:
        oval(m, x, y, rx, ry, 0.08, 0.115, "#989952")
        for i in range(31):
            a = rng.random() * math.tau
            r = math.sqrt(rng.random())
            xx, yy = x + rx * 0.91 * r * math.cos(a), y + ry * 0.88 * r * math.sin(a)
            h = rng.uniform(0.19, 0.65)
            col = [REED, "#d3b975", "#87924d"][i % 3]
            m.rod((xx, yy, 0.11), (xx + 0.09 * h, yy, 0.11 + h), 0.017, mat(col), n=5)
            # A branched, leaning panicle rather than a cylindrical cattail head.
            for k in range(3):
                tail = 0.11 + h + k * 0.042
                m.rod(
                    (xx + 0.09 * h + k * 0.028, yy, tail),
                    (xx + 0.09 * h + 0.1 + k * 0.019, yy + 0.019, tail + 0.052),
                    0.015,
                    mat("#c1a066"),
                    n=5,
                )
            m.rod(
                (xx + 0.09 * h, yy, 0.11 + h),
                (xx + 0.09 * h + 0.12, yy + 0.02, 0.28 + h),
                0.012,
                mat("#d0b980"),
                n=5,
            )
            m.slab_xz(
                [(-0.024, 0), (0.024, 0), (0.14, h * 0.82)],
                0.018,
                (xx, yy, 0.12),
                mat(LEAF),
                rot_z=i * 41,
            )
    for x, y, w in [(-0.22, -0.48, 0.68), (0.28, -0.66, 0.41), (0.84, 0.06, 0.24)]:
        m.ribbon(
            [(x - w / 2, y), (x, y + 0.025), (x + w / 2, y)],
            0.026,
            0.09,
            mat("#bad6ce"),
        )


def piles(m):
    oval(m, 0, 0, 1.22, 0.8, 0, 0.07, "#55949f", STONE_DARK)
    huts = [(-0.47, 0.06), (0.43, 0.25)]
    for x, y in huts:
        for dx in [-0.24, 0.24]:
            for dy in [-0.17, 0.17]:
                m.cyl(0.049, 0.59, (x + dx, y + dy, 0.045), mat(TRUNK), n=7)
        m.box(0.65, 0.51, 0.065, (x, y, 0.59), mat("#8c6a49"))
        hall(m, x, y, 0.655, 0.55, 0.38, 0.29, "#be9a6e", "#9c783f", 0.28, 1)
        for dx in [-0.23, 0, 0.23]:
            m.box(0.032, 0.025, 0.28, (x + dx, y - 0.195, 0.655), mat("#896a49"))
        m.rod((x - 0.23, y - 0.201, 0.68), (x, y - 0.201, 0.91), 0.018, mat("#987650"))
        m.rod((x - 0.23, y - 0.17, 0.23), (x + 0.23, y - 0.17, 0.59), 0.024, mat(TRUNK))
    m.box(1.32, 0.11, 0.065, (-0.04, -0.22, 0.55), mat("#b49a72"))
    for x in [-0.59, 0.38]:
        m.cyl(0.035, 0.54, (x, -0.22, 0.035), mat(TRUNK), n=7)


def limes(m):
    oval(m, 0, 0, 1.16, 0.78, 0, 0.10, MOSS, STONE_DARK)
    # Low excavated foundations enclose the broken tower.
    for x in [-0.74, 0.64]:
        m.box(0.14, 0.97, 0.20, (x, 0.02, 0.1), mat(STONE))
    for y in [-0.43, 0.5]:
        m.box(1.51, 0.16, 0.23, (0, y, 0.1), mat(STONE_DARK))
    for i in range(7):
        m.box(0.18, 0.20, 0.09, (-0.68 + i * 0.208, 0.50, 0.33), mat(STONE))
    # Broken fan tower: individual coursed stones with a stepped, uneven top.
    for k in range(4):
        start = 2 + k
        end = 13 - (k // 2)
        for j in range(start, end):
            a = -26 + (j + (k % 2) * 0.5) * 14
            m.arc_wall(
                0.40,
                0.145,
                0.111,
                a + 0.8,
                a + 13.2,
                (0.07, 0.42, 0.25 + k * 0.11),
                mat([STONE, "#c8b99e", "#bcaf94"][(j + k) % 3]),
                n=3,
            )
    for x, y in [(-0.47, -0.22), (0.55, 0.10), (-0.57, 0.27)]:
        m.box(0.16, 0.10, 0.08, (x, y, 0.103), mat(STONE), rot_z=x * 79)
    for x in [-0.38, 0.25]:
        m.box(0.12, 0.7, 0.15, (x, -0.02, 0.1), mat(STONE))


def train(m, x, y, z):
    m.box(0.87, 0.24, 0.075, (x, y, z + 0.065), mat("#4a4440"))
    m.rod((x - 0.33, y, z + 0.26), (x + 0.15, y, z + 0.26), 0.12, mat("#3d514c"), n=12)
    m.box(0.26, 0.27, 0.26, (x + 0.23, y, z + 0.14), mat("#785140"))
    m.box(0.33, 0.34, 0.05, (x + 0.23, y, z + 0.40), mat(SLATE))
    for xx in [-0.03, 0.08]:
        m.box(0.07, 0.018, 0.12, (x + 0.19 + xx, y - 0.14, z + 0.25), mat("#c1b38a"))
    m.cyl(0.065, 0.065, (x - 0.25, y, z + 0.48), mat("#383e3c"), n=10)
    m.cyl(0.056, 0.058, (x - 0.03, y, z + 0.37), mat("#ad9165"), n=10)
    m.cyl(0.042, 0.17, (x - 0.25, y, z + 0.34), mat(DOOR), n=10)
    for dx in [-0.25, -0.01, 0.24]:
        m.rod(
            (x + dx, y - 0.145, z + 0.08),
            (x + dx, y + 0.145, z + 0.08),
            0.079,
            mat("#884732"),
            n=12,
        )


def viaduct(m):
    pitch = 0.52
    for i in range(5):
        x = (i - 2) * pitch
        m.box(0.145, 0.29, 0.60, (x, 0, 0), mat(STONE_DARK), taper=0.79)
        m.box(0.16, 0.32, 0.04, (x, 0, 0.57), mat(PAPER))
        m.box(0.12, 0.26, 0.37, (x, 0, 0.61), mat(STONE))
    for i in range(4):
        x = (i - 1.5) * pitch
        m.arch(0.52, 0.27, 0.35, 0.62, (x, 0, 0), mat(STONE), rise=0.21)
        m.arch(0.52, 0.26, 0.78, 1.03, (x, 0, 0), mat("#ccb993"), rise=0.19)
        for k in range(7):
            angle = (k + 0.5) * math.pi / 7
            xx = x + 0.255 * math.cos(angle)
            zz = 0.78 + 0.204 * math.sin(angle)
            m.box(0.032, 0.025, 0.04, (xx, -0.141, zz), mat(STONE_DARK))
    m.box(2.32, 0.33, 0.065, (0, 0, 1.03), mat(SLATE))
    train(m, -0.22, 0, 1.10)


def glacier(m):
    def icewidth(y):
        return 0.17 + 0.28 * max(0, 1 - ((y - 0.33) / 0.98) ** 2)

    def center(y):
        return 0.13 * math.sin(y * 3.4)

    def height(x, y):
        r = math.hypot(x / 0.99, y / 1.34)
        if r >= 1:
            return 0
        ice = icewidth(y)
        across = abs(x - center(y))
        moraine = max(0, min(1, (across - ice) * 3.9))
        ridge = (
            0.46 + 0.27 * math.sin(y * 7 + x * 2) + fbm(x * 9, y * 7, 24) * 0.43
        ) * moraine
        return max(
            0, (1 - r**2.6) * (0.26 + 0.21 * y + ridge + 0.055 * fbm(x * 9, y * 9, 8))
        )

    def pick(x, y, z, n):
        mid = x - center(y)
        if abs(mid) > icewidth(y):
            return 2 if n < 0.87 else 3
        crease = math.sin(y * 29 + mid**2 * 33 + math.sin(x * 13) * 0.7)
        return 1 if crease > 0.81 or (y < -0.55 and crease > -0.45) else 0

    m.terrain(
        height,
        [mat(SNOW), mat(ICE), mat(ROCK), mat("#93887d")],
        pick,
        r_max=1.5,
        rings=54,
        segs=104,
    )
    m.root.rotation_euler.z = math.radians(-18)


def cloister(m):
    m.box(2.1, 1.58, 0.065, (0, 0, 0), mat("#a3aa76"))
    for x in [-0.78, 0.78]:
        hall(m, x, 0, 0.065, 0.32, 1.24, 0.34, GOLD, SLATE, 0.13, 2)
    for y in [-0.5, 0.5]:
        hall(m, 0, y, 0.065, 1.30, 0.27, 0.33, PAPER, RED_ROOF, 0.15, 6)
    hall(m, -0.37, 0.35, 0.07, 0.50, 0.82, 0.59, PAPER, SLATE, 0.27, 3)
    for x in [-0.57, -0.19]:
        m.box(0.21, 0.23, 0.90, (x, -0.065, 0.07), mat(PAPER))
        m.pyramid(0.26, 0.28, 0.53, (x, -0.065, 0.97), mat(SLATE))


def spa(m):
    oval(m, 0, 0, 1.21, 0.85, 0, 0.09, "#a1ad75", STONE_DARK)
    for i in range(6):
        x = (i - 2.5) * 0.265
        m.cyl(0.057, 0.49, (x, 0.01, 0.12), mat(PAPER), n=10)
        m.cyl(0.078, 0.05, (x, 0.01, 0.59), mat(PAPER))
    m.box(1.6, 0.53, 0.09, (0, 0.19, 0.61), mat(GOLD))
    m.gable(1.70, 0.61, 0.20, (0, 0.19, 0.70), mat("#687b73"), hip=0.18)
    m.box(1.61, 0.59, 0.05, (0, 0.18, 0.09), mat(STONE))
    m.slab_xz([(-0.38, 0), (0.38, 0), (0, 0.20)], 0.1, (0, -0.113, 0.67), mat(PAPER))
    m.slab_xz([(-0.26, 0), (0.26, 0), (0, 0.13)], 0.01, (0, -0.169, 0.70), mat(GOLD))
    for x in [-0.73, 0.73]:
        m.cyl(0.09, 0.09, (x, -0.04, 0.09), mat(STONE), n=12)
    for x in [-0.5, -0.25, 0, 0.25, 0.5]:
        m.box(0.09, 0.016, 0.25, (x, 0.352, 0.22), mat(SLATE))
    m.box(1.47, 0.12, 0.52, (0, 0.43, 0.12), mat("#d7bd90"))
    oval(m, 0, -0.42, 0.50, 0.21, 0.09, 0.15, STONE)
    oval(m, 0, -0.42, 0.43, 0.16, 0.15, 0.16, "#669ba4")
    for x in [-0.95, 0.94]:
        m.broadleaf(x, 0.25, 0.77, mat(LEAF), mat(TRUNK), z=0.09)


def riverbend(m):
    path = [
        (-1.30, -0.31),
        (-0.80, -0.32),
        (-0.51, -0.20),
        (-0.28, 0.15),
        (-0.10, 0.39),
        (0.18, 0.51),
        (0.47, 0.44),
        (0.60, 0.24),
        (0.60, -0.04),
        (0.42, -0.30),
        (0.13, -0.58),
        (0.03, -1),
    ]

    def dist(x, y):
        best = 4
        for (a, b), (c, d) in zip(path, path[1:]):
            t = max(
                0,
                min(
                    1,
                    ((x - a) * (c - a) + (y - b) * (d - b))
                    / ((c - a) ** 2 + (d - b) ** 2),
                ),
            )
            best = min(best, math.hypot(x - a - t * (c - a), y - b - t * (d - b)))
        return best

    def hm(x, y):
        r = math.hypot(x / 1.27, y / 0.95)
        shore = min(1, max(0, (dist(x, y) - 0.13) * 3.6))
        return max(0, min(1, (1 - r) * 5)) * (
            0.044
            + shore * (0.25 + 0.15 * math.cos(x * 5 + y) + 0.09 * fbm(x * 3, y * 3, 5))
        )

    m.terrain(
        hm,
        [mat("#4f92a4"), mat(MOSS), mat(FOREST)],
        lambda x, y, z, n: 0 if dist(x, y) < 0.145 else (1 if n > 0.77 else 2),
        r_max=1.52,
        rings=59,
        segs=116,
    )


def rack(m):
    m.prism(
        [(-1, -0.32), (1, -0.32), (1, 0.38), (-1, 0.38)],
        0,
        0.14,
        m=mat(ROCK),
        m_top=mat(MOSS),
    )
    for y in [-0.11, 0.11]:
        m.box(2, 0.034, 0.05, (0, y, 0.15), mat(SLATE))
    for i in range(10):
        m.box(0.074, 0.34, 0.027, (-0.9 + 0.2 * i, 0, 0.143), mat(TRUNK))
    train(m, -0.29, 0, 0.20)
    hall(m, 0.49, 0, 0.31, 0.49, 0.25, 0.23, "#a24e39", SLATE, 0.045, 3)
    m.root.rotation_euler.y = math.radians(-10)


def tunnel(m):
    oval(m, 0, 0.09, 1.12, 0.70, 0, 0.12, MOSS, ROCK)
    m.ico(0.87, (0, 0.23, 0.065), mat(ROCK), sub=2, squash=0.66)
    m.arch(0.86, 0.31, 0.35, 1.04, (0, -0.38, 0.065), mat(STONE), rise=0.39)
    for x in [-0.51, 0.51]:
        m.box(0.19, 0.36, 0.97, (x, -0.38, 0.065), mat(STONE_DARK))
    m.arch(0.82, 0.035, 0.32, 0.83, (0, -0.55, 0.065), mat("#aaa598"), rise=0.39)
    outline = [(-0.41, 0), (0.41, 0), (0.41, 0.32)] + [
        (0.41 * math.cos(a * math.pi / 10), 0.32 + 0.39 * math.sin(a * math.pi / 10))
        for a in range(1, 11)
    ]
    m.slab_xz(outline, 0.024, (0, -0.55, 0.065), mat("#343c3d"))
    m.box(0.88, 0.65, 0.055, (0, -0.68, 0.055), mat(SLATE))
    m.box(0.030, 0.49, 0.01, (0, -0.71, 0.11), mat(PAPER))


def clock(m):
    oval(m, 0, 0, 0.84, 0.66, 0, 0.10, MOSS)
    m.box(0.65, 0.57, 0.75, (0, 0, 0.1), mat(PAPER), taper=0.93)
    for axis in ["x", "y"]:
        a = (-0.331, 0, 0.59) if axis == "x" else (0, -0.292, 0.59)
        b = (-0.344, 0, 0.59) if axis == "x" else (0, -0.307, 0.59)
        m.rod(a, b, 0.17, mat("#493d32"), n=20)
        xx, yy, zz = b
        m.rod((xx, yy, zz), (xx - 0.014, yy - 0.014, zz + 0.132), 0.015, mat(GOLD))
        m.rod(
            (xx, yy, zz),
            (
                xx + 0.070 if axis == "y" else xx - 0.014,
                yy + 0.078 if axis == "x" else yy - 0.014,
                zz + 0.046,
            ),
            0.015,
            mat(GOLD),
        )
    m.box(0.79, 0.72, 0.16, (0, 0, 0.85), mat("#825e40"))
    m.gable(0.88, 0.8, 0.43, (0, 0, 1.0), mat(RED_ROOF), hip=0.27)


def goldenroof(m):
    hall(m, 0, 0.16, 0.03, 1.16, 0.60, 0.92, PAPER, RED_ROOF, 0.32, 5)
    m.box(0.66, 0.32, 0.49, (0, -0.30, 0.03), mat("#b09d82"))
    for x in [-0.26, 0, 0.26]:
        m.cyl(0.042, 0.31, (x, -0.41, 0.52), mat(PAPER))
    m.gable(0.79, 0.46, 0.26, (0, -0.29, 0.82), mat("#e6b641", rough=0.37), hip=0.25)
    m.box(0.76, 0.46, 0.07, (0, -0.29, 0.48), mat("#c8b481"))


def colourhouse(m):
    for i, (h, c) in enumerate(
        [(0.77, "#b66645"), (0.99, "#d7bb67"), (0.90, "#759a8b"), (0.68, "#b46c51")]
    ):
        x = (i - 1.5) * 0.37
        hall(m, x, 0.025 * (i % 2), 0, 0.37, 0.54, h, c, SLATE, 0.04, 2)
        for j in range(2):
            m.box(
                0.13,
                0.026,
                0.105,
                (x + (0.04 if j else -0.03), -0.253 + 0.025 * (i % 2), 0.12 + 0.23 * j),
                mat(DOOR),
            )
        for j in range(3):
            col = [PAPER, "#a0a192", "#c7ac73"][j % 3]
            off = 0.055 * math.sin(i * 2.4 + j * 1.3)
            m.box(
                0.37,
                0.035,
                0.023,
                (x, -0.257 + 0.025 * (i % 2), h * (j + 1) / 4 + off),
                mat(col),
                rot_z=3.2 * (i % 2),
            )
        if i in [1, 2]:
            tree(m, x, 0.09, h + 0.04, 0.44, LEAF, 73 + i)
        if i == 0:
            for z in [0.26, 0.46]:
                m.box(0.20, 0.09, 0.042, (x, -0.28, z), mat(PAPER))


def roadbridge(m):
    for i, x in enumerate([-0.77, -0.27, 0.27, 0.77]):
        m.box(
            0.13,
            0.21,
            [0.59, 0.87, 0.9, 0.65][i],
            (x, 0, [0.31, 0.03, 0, 0.25][i]),
            mat("#b8b6a9"),
            taper=0.88,
        )
    m.box(2.22, 0.32, 0.14, (0, 0, 0.90), mat("#8b9996"))
    m.box(2.3, 0.37, 0.045, (0, 0, 1.04), mat(SLATE))
    for y in [-0.18, 0.18]:
        m.box(2.29, 0.026, 0.046, (0, y, 1.08), mat(STONE))


def plateau(m):
    def height(x, y):
        r = math.hypot(x / 1.29, y / 0.79)
        shoulder = max(0, 1 - (math.hypot((x + 0.15) / 0.98, (y - 0.05) / 0.51)) ** 5)
        return max(0, min(1, (1 - r) * 6)) * (
            0.13
            + 0.23 * (1 - min(1, r))
            + 0.45 * shoulder
            + 0.086 * fbm(x * 5, y * 5, 96)
        )

    m.terrain(
        height,
        [mat(ROCK), mat("#879356"), mat("#b3a38c")],
        lambda x, y, z, n: 1 if n > 0.78 else (2 if n > 0.44 else 0),
        r_max=1.6,
        rings=30,
    )


# Reviewed model IDs from the Wonders index study.
MODELS = {
    "beech-1": beech,
    "wachau-2": wachau,
    "hallstatt-2": hallstatt,
    "reeds-1": reeds,
    "piles-1": piles,
    "limes-2": limes,
    "viaduct-1": viaduct,
    "spa-1": spa,
    "cloister-1": cloister,
    "glacier-1": glacier,
    "riverbend-1": riverbend,
    "rack-1": rack,
    "tunnel-1": tunnel,
    "clock-1": clock,
    "goldenroof-1": goldenroof,
    "colourhouse-1": colourhouse,
    "roadbridge-1": roadbridge,
    "plateau-1": plateau,
}
