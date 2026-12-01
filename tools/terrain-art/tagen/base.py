"""Base art per terrain class (three variants each): what a hex of that class looks like before trees and towns.

Translucent ground textures (meadow, ice, scree) let the map's terrain fill show through; peaks, hills and the odd
barn or boat are objects with the landmark outline.
"""

from __future__ import annotations

import math

from lmgen.kit import Rng, fbm, mat, stripe_mat

from . import cellkit as ck
from . import hexscene as hs
from .cellkit import Cell


def _hex_path(C: Cell, pts, width: float, model, m, z: float = 0.005, widths=None):
    """A flat ribbon along a path given in hex coordinates; width in world units."""
    world = [C.at(x, y)[:2] for x, y in pts]
    return model.ribbon(world, width, z, m, widths=widths)


def _smooth(t: float) -> float:
    t = min(max(t, 0.0), 1.0)
    return t * t * (3 - 2 * t)


def _spline(points, per: int = 6):
    pts = [points[0]] + list(points) + [points[-1]]
    out = []
    for i in range(1, len(pts) - 2):
        p0, p1, p2, p3 = pts[i - 1], pts[i], pts[i + 1], pts[i + 2]
        for k in range(per):
            t = k / per
            t2, t3 = t * t, t * t * t
            out.append(tuple(0.5 * (2 * p1[j] + (-p0[j] + p2[j]) * t + (2 * p0[j] - 5 * p1[j] + 4 * p2[j] - p3[j]) * t2
                                    + (-p0[j] + 3 * p1[j] - 3 * p2[j] + p3[j]) * t3) for j in range(2)))
    out.append(tuple(points[-1]))
    return out


# ---------------------------------------------------------------------------------------------------------------
# Peaks and hills (objects)


def peak(C: Cell, x: float, y: float, h: float, r: float, seed: int, snow_line: float = 1.25,
         rocks=("#8c7563", "#6e5b4d", "#a08a77")):
    """A rugged low-poly peak with its base centred at hex (x, y): world height h, base radius r.

    Ridges come from an angular wobble of the base radius plus ridged noise on the slopes; a coarse polar mesh
    keeps the facets large (the low-poly diorama look of the landmark sprites)."""
    cx, cy, _ = C.at(x * 0.88, y)
    rng = Rng(seed)
    p1, p2 = rng.uniform(0, 2 * math.pi), rng.uniform(0, 2 * math.pi)
    sa = rng.uniform(0, 2 * math.pi)
    sx, sy = cx + math.cos(sa) * r * 0.42, cy + math.sin(sa) * r * 0.42
    shoulder = rng.uniform(0.45, 0.65)

    def height(px, py):
        dx, dy = px - cx, (py - cy) * 1.05
        d = math.hypot(dx, dy)
        th = math.atan2(dy, dx)
        rr = r * (1.0 + 0.22 * math.cos(3 * th + p1) + 0.12 * math.cos(5 * th + p2))
        t = max(0.0, 1.0 - d / rr)
        if t <= 0:
            return 0.0
        hh = h * t ** 1.35
        hh = max(hh, h * shoulder * max(0.0, 1.0 - math.hypot(px - sx, py - sy) / (0.5 * r)) ** 1.4)
        ridged = (0.5 - abs(fbm(px * 1.8, py * 1.8, seed, octaves=3))) * 0.5 * h * t
        return max(hh + ridged * (1.0 - t * 0.6), 0.0)

    rock, rock_dark, rock_light = (ck.mat(c) for c in rocks)
    snow, meadow = ck.mat(ck.SNOW), ck.mat("#7b8f5a")
    top = h

    def pick(px, py, pz, nz):
        jag = fbm(px * 5.0, py * 5.0, seed + 3) * 0.2 * h
        if h >= snow_line and (pz + jag > top * 0.66 or (pz + jag > top * 0.5 and nz > 0.66)):
            return 3
        if nz > 0.86 and pz < 0.12 * top:
            return 4
        if nz < 0.45:
            return 1
        # faces turned towards the north-west sun are lighter
        return 2 if fbm(px * 3.0, py * 3.0, seed + 9) > 0.08 else 0

    ck.facet_terrain(C.obj, height, [rock, rock_dark, rock_light, snow, meadow], pick, cx, cy, r * 1.4,
                     step=0.15 * max(r, 0.8), seed=seed)


def hill(C: Cell, x: float, y: float, h: float, r: float, seed: int, materials=None, pick=None):
    """A rounded grassy hill at hex (x, y)."""
    cx, cy, _ = C.at(x, y)
    rng = Rng(seed)
    stretch = rng.uniform(1.1, 1.5)
    ang = rng.uniform(0, math.pi)
    ca, sa = math.cos(ang), math.sin(ang)

    def height(px, py):
        dx, dy = px - cx, py - cy
        u, v = (dx * ca + dy * sa) / stretch, -dx * sa + dy * ca
        d = math.hypot(u, v) / r
        if d >= 1.0:
            return 0.0
        return h * (math.cos(d * math.pi) * 0.5 + 0.5) ** 0.9 + fbm(px * 2.2, py * 2.2, seed) * 0.06 * (1 - d)

    mats = materials or [ck.mat("#bba862"), ck.mat("#a99d55"), ck.mat("#9daa5c")]

    def default_pick(px, py, pz, nz):
        n = fbm(px * 1.6, py * 1.6, seed + 4)
        return 2 if n > 0.12 else (1 if n < -0.14 else 0)

    ck.facet_terrain(C.obj, height, mats, pick or default_pick, cx, cy, r * stretch * 1.05, step=0.17, seed=seed)
    return height


# ---------------------------------------------------------------------------------------------------------------
# Classes


def water(C: Cell, variant: int) -> dict:
    rng = Rng(300 + variant)
    light = ck.mat("#eaf5ff", rough=0.4, spec=0.5)
    deep = ck.mat("#2c6ea8", rough=0.4)
    rows = [(-0.42, 0.0), (-0.27, 0.13), (-0.12, 0.02), (0.03, 0.16), (0.18, 0.04), (0.33, 0.14)]
    if variant == 2:
        rows = [(y * 0.95 + 0.02, off) for y, off in rows]
    for i, (y, off) in enumerate(rows):
        x = -0.36 + off + rng.uniform(-0.03, 0.03)
        while x < 0.42:
            length = rng.uniform(0.07, 0.12)
            amp = 0.012
            pts = [(x + length * t / 6, y + amp * math.sin(t / 6 * 2 * math.pi) + rng.uniform(-0.003, 0.003))
                   for t in range(7)]
            if all(C.inside(px, py, 0.05) for px, py in pts):
                _hex_path(C, pts, 0.05, C.dec, light)
                _hex_path(C, [(px, py + 0.014) for px, py in pts[1:-1]], 0.035, C.dec, deep, z=0.003)
            x += length + rng.uniform(0.1, 0.2)
    if variant == 1:
        # a small sailing boat
        bx, by, _ = C.at(0.12, -0.08)
        C.obj.box(0.36, 0.11, 0.06, (bx, by, 0.0), ck.mat("#f2ede2"), rot_z=-45, taper=0.85)
        C.obj.box(0.02, 0.02, 0.62, (bx, by, 0.06), ck.mat(ck.WOOD_DARK))
        C.obj.slab_xz([(0.0, 0.0), (0.24, 0.0), (0.0, 0.52)], 0.012, (bx + 0.01, by - 0.01, 0.1), ck.mat("#fbfbf6"),
                      rot_z=-45)
        C.obj.slab_xz([(0.0, 0.0), (-0.14, 0.0), (0.0, 0.36)], 0.012, (bx - 0.02, by + 0.02, 0.1),
                      ck.mat("#d9533c"), rot_z=-45)
    if variant == 2:
        # a rowing boat by a buoy
        bx, by, _ = C.at(-0.16, 0.18)
        C.obj.box(0.26, 0.09, 0.05, (bx, by, 0.0), ck.mat("#9a6a44"), rot_z=30, taper=0.8)
        ux, uy, _ = C.at(0.2, 0.3)
        C.obj.cyl(0.03, 0.08, (ux, uy, 0.0), ck.mat("#e0553a"), n=8)
    return {"decal_alpha": 0.7}


def glacier(C: Cell, variant: int) -> dict:
    tones = [ck.mat(c, rough=0.35, spec=0.45) for c in ("#d2eef9", "#b6e3f5", "#9dd8f1", "#e6f6fc")]

    def pick(x, y):
        n = fbm(x * 0.45, y * 0.45, 410 + variant) + fbm(x * 1.6, y * 1.6, 420 + variant) * 0.35
        return min(3, max(0, int((n + 0.45) * 4.2)))

    ck.grid_ground(C.gnd, tones, pick, step=0.32, seed=401 + variant)
    # crevasses: thin dark-blue wedges across the flow
    rng = Rng(430 + variant)
    crev = ck.mat("#3f7fa3", rough=0.5)
    for _ in range(26):
        x, y = rng.uniform(-0.42, 0.42), rng.uniform(-0.1, 0.42)
        if not C.inside(x, y, 0.07):
            continue
        a = rng.uniform(-0.4, 0.4)
        length = rng.uniform(0.05, 0.1)
        dx, dy = math.cos(a) * length / 2, math.sin(a) * length / 2
        _hex_path(C, [(x - dx, y - dy), (x, y), (x + dx, y + dy)], 0.06, C.dec, crev,
                  widths=[0.01, rng.uniform(0.05, 0.08), 0.01])
    layouts = [
        [(-0.13, 0.02, 1.8, 1.1), (0.21, 0.1, 1.3, 0.9)],
        [(0.1, 0.0, 2.0, 1.2), (-0.24, 0.14, 1.1, 0.8)],
        [(-0.05, -0.02, 1.55, 1.0), (0.25, 0.22, 1.0, 0.7), (-0.27, 0.24, 0.85, 0.6)],
    ]
    for i, (x, y, h, r) in enumerate(layouts[variant]):
        peak(C, x, y, h, r, seed=450 + variant * 7 + i, snow_line=0.8, rocks=(ck.ROCK, ck.ROCK_DARK, ck.ROCK_LIGHT))
    return {"ground_alpha": 0.5, "decal_alpha": 0.75}


def mountains(C: Cell, variant: int) -> dict:
    tones = [ck.mat(c) for c in ("#8a6a55", "#977560", "#7c5f4c", "#7b7f50")]

    def pick(x, y):
        n = fbm(x * 0.6, y * 0.6, 510 + variant)
        if n > 0.18:
            return 3
        return min(2, max(0, int((fbm(x * 2.0, y * 2.0, 520 + variant) + 0.5) * 3)))

    ck.grid_ground(C.gnd, tones, pick, step=0.26, seed=501 + variant)
    layouts = [
        [(-0.14, 0.1, 2.05, 1.2), (0.2, 0.18, 1.6, 1.0), (0.0, 0.36, 1.05, 0.8)],
        [(0.04, 0.08, 2.2, 1.25), (-0.26, 0.22, 1.4, 0.9), (0.27, 0.28, 1.25, 0.85)],
        [(-0.13, 0.04, 1.75, 1.05), (0.17, 0.1, 2.0, 1.15), (-0.2, 0.33, 1.0, 0.75)],
    ]
    # back to front: higher on screen first
    for i, (x, y, h, r) in enumerate(sorted(layouts[variant], key=lambda p: p[1])):
        peak(C, x, y, h, r, seed=550 + variant * 11 + i)
    return {"ground_alpha": 0.42}


def hills(C: Cell, variant: int) -> dict:
    tones = [ck.mat(c) for c in ("#c8a965", "#b99a58", "#d4b874")]
    ck.grid_ground(C.gnd, tones, lambda x, y: min(2, max(0, int((fbm(x * 0.9, y * 0.9, 610 + variant) + 0.5) * 3))),
                   step=0.3, seed=601 + variant)
    layouts = [
        [(-0.17, 0.02, 0.85, 1.25), (0.19, 0.13, 0.7, 1.1), (-0.03, 0.32, 0.55, 0.95)],
        [(0.0, 0.0, 0.95, 1.35), (-0.25, 0.25, 0.55, 0.95), (0.24, 0.28, 0.5, 0.9)],
        [(-0.12, -0.02, 0.75, 1.15), (0.18, 0.06, 0.9, 1.25), (-0.15, 0.3, 0.5, 0.9)],
    ]
    vine = stripe_mat(f"vineyard{variant}", ["#5d7f34", "#c4b07a"], axis_u="x", axis_v="y", freq_v=9.0,
                      zig_freq=0.0, zig_amp=0.0, rough=0.9)
    for i, (x, y, h, r) in enumerate(sorted(layouts[variant], key=lambda p: p[1])):
        if variant == 1 and i == 1:
            mats = [ck.mat("#b9a65c"), vine, ck.mat("#a7ad5e")]

            def pick(px, py, pz, nz):
                return 1 if nz < 0.97 and pz > 0.06 else 0

            hill(C, x, y, h, r, seed=650 + variant * 5 + i, materials=mats, pick=pick)
        else:
            height = hill(C, x, y, h, r, seed=650 + variant * 5 + i)
            if variant == 2 and i == 1:
                # a small white chapel on the top of the higher hill
                cx, cy, _ = C.at(x, y)
                ck.church(C.obj, cx, cy, scale=0.7, rot=0, onion=False, roof=ck.ROOFS_RED[0],
                          tower_roof=ck.ROOFS_RED[1], z=height(cx, cy) - 0.03)
    return {"ground_alpha": 0.4}


def _row(C: Cell, a, b, n: int, place) -> None:
    """Calls place(px, py, k) at n points spaced evenly between hex points a and b (world coordinates)."""
    for k in range(n):
        t = (k + 0.5) / n
        place(*C.at(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t)[:2], k)


def _orchard(C: Cell, x: float, y: float, cols: int, rows: int, spacing: float, rot: float, rng: Rng) -> None:
    """A small orchard: fruit trees in rows around hex (x, y), spacing in hex widths, rotated by rot degrees."""
    ca, sa = math.cos(math.radians(rot)), math.sin(math.radians(rot))
    greens = ("#5f9a43", "#6a9a3e", "#56913f")
    for j in range(rows):
        for i in range(cols):
            u, v = (i - (cols - 1) / 2) * spacing, (j - (rows - 1) / 2) * spacing * 0.8
            hx, hy = x + u * ca - v * sa, y + u * sa + v * ca
            h = rng.uniform(0.27, 0.33)
            if C.inside(hx, hy, 0.05) and C.inside(hx, hy - hs.lift(h), 0.03):
                px, py, _ = C.at(hx, hy)
                ck.deciduous(C.obj, px, py, h, greens[(i + j) % 3], rng=rng)


def valley(C: Cell, variant: int) -> dict:
    """Valley floor: hay meadows, a farm track, hedgerows and a small orchard. No water: the map draws the real
    rivers, and a stream repeated on every valley hex read as a waterway."""
    tones = [ck.mat(c) for c in ("#469f52", "#3d9149", "#52a95c", "#378843")]
    ck.grid_ground(C.gnd, tones, lambda x, y: min(3, max(0, int((fbm(x * 0.8, y * 0.8, 710 + variant) + 0.5) * 4))),
                   step=0.3, seed=701 + variant)
    rng = Rng(720 + variant)
    # hay meadows: lighter strips along the valley
    strip = stripe_mat(f"hay{variant}", ["#6db36a", "#5fa95f"], axis_u="x", axis_v="y", freq_v=6.0, zig_freq=0.0,
                       zig_amp=0.0)
    for i in range(5):
        x, y = rng.uniform(-0.3, 0.3), rng.uniform(-0.3, 0.35)
        if not C.inside(x, y, 0.12):
            continue
        cx, cy, _ = C.at(x, y)
        C.dec.box(rng.uniform(0.9, 1.4), rng.uniform(0.45, 0.7), 0.004, (cx, cy, 0.0), strip,
                  rot_z=rng.uniform(-30, 30) + (90 if i % 2 else 0))
    # a grass-and-gravel farm track that starts at the hex edge and ends on the valley floor, so the tracks of
    # neighbouring hexes never join into a line
    track_mat = ck.mat("#b3ad80")
    tracks = [
        [(-0.52, 0.2), (-0.32, 0.1), (-0.12, 0.13), (0.04, 0.04)],
        [(-0.06, 0.6), (-0.04, 0.38), (0.02, 0.18), (0.1, 0.02)],
        [(0.52, -0.08), (0.34, 0.02), (0.18, -0.02), (0.06, 0.08)],
    ]
    track = _spline(tracks[variant], 6)
    _hex_path(C, [p for p in track if C.inside(*p, -0.02)], 0.1, C.dec, track_mat, z=0.005)
    hedge = ck.BROADLEAF_GREENS[3]

    def bush_at(px, py, k):
        ck.bush(C.obj, px, py, rng.uniform(0.055, 0.075), hedge if k % 3 else ck.BROADLEAF_GREENS[0])

    if variant == 0:
        _row(C, (-0.36, -0.06), (-0.06, -0.2), 9, bush_at)
        _orchard(C, 0.24, 0.22, 3, 3, 0.085, 12, rng)
        ck.hay_barn(C.obj, *C.at(0.26, -0.26)[:2], 0.22, rot=15)
    if variant == 1:
        _row(C, (0.12, 0.2), (0.38, 0.06), 8, bush_at)
        _orchard(C, -0.24, -0.2, 3, 2, 0.09, -18, rng)
        ck.hay_barn(C.obj, *C.at(0.14, 0.0)[:2], 0.24, rot=-10)
    if variant == 2:
        _row(C, (-0.38, 0.0), (-0.12, 0.26), 8, bush_at)
        _row(C, (0.1, -0.34), (0.34, -0.22), 6, bush_at)
        _orchard(C, -0.2, -0.24, 2, 3, 0.085, 25, rng)
        ck.hay_barn(C.obj, *C.at(0.26, 0.3)[:2], 0.2, rot=-15)
    return {"ground_alpha": 0.45, "decal_alpha": 0.85}


def plains(C: Cell, variant: int) -> dict:
    """Field patchwork in calm, close tones near the plains fill; the fields fade towards the hex edge
    (`edge_fade` in build.py) so neighbouring hexes join without a seam."""
    ck.grid_ground(C.gnd, [ck.mat("#c9c77e"), ck.mat("#bfc076")],
                   lambda x, y: 0 if fbm(x, y, 810 + variant) > 0 else 1, step=0.4, seed=801 + variant)
    crops = [
        ("wheat", ["#dbc05a", "#d1b650"]),
        ("barley", ["#e3d692", "#dbcd88"]),
        ("stubble", ["#d6cc98", "#cdc38f"]),
        ("green", ["#aebd68", "#a4b45f"]),
        ("rapeseed", ["#e4d35a", "#dbca52"]),
        ("ploughed", ["#bca274", "#b2986b"]),
    ]
    mats = [stripe_mat(f"{name}{variant}", cols, axis_u="x", axis_v="y", freq_v=11.0, zig_freq=0.0, zig_amp=0.0,
                       rough=0.9) for name, cols in crops]
    rng = Rng(820 + variant)
    angle = [15.0, -20.0, 40.0][variant]
    ca, sa = math.cos(math.radians(angle)), math.sin(math.radians(angle))
    x0, x1, y0, y1 = ck.world_bounds(0.05)
    span = max(x1 - x0, y1 - y0) * 0.75
    cx, cy = (x0 + x1) / 2, (y0 + y1) / 2
    v = -span
    hedges = []
    while v < span:
        depth = rng.uniform(0.55, 0.95)
        u = -span + rng.uniform(0, 0.4)
        while u < span:
            length = rng.uniform(0.7, 1.6)
            fx, fy = cx + (u + length / 2) * ca - (v + depth / 2) * sa, cy + (u + length / 2) * sa + (v + depth / 2) * ca
            hx, hy = hs.to_hex((fx, fy, 0))
            if C.inside(hx, hy, -0.08):
                crop = int(rng.uniform(0, len(mats)))
                C.dec.box(length - 0.06, depth - 0.06, 0.004, (fx, fy, 0.0), mats[crop], rot_z=angle)
                if rng.uniform() < 0.22:
                    hedges.append((u, v, length))
            u += length
        v += depth
    # hedgerows and tree rows along some field edges, kept off the faded rim
    for u, v, length in hedges:
        n = int(length / 0.16)
        for k in range(n):
            uu = u + (k + 0.5) * length / n
            px, py = cx + uu * ca - v * sa, cy + uu * sa + v * ca
            hx, hy = hs.to_hex((px, py, 0))
            if C.inside(hx, hy, 0.1) and math.hypot(hx, hy * 1.4) > 0.12:
                ck.bush(C.obj, px, py, rng.uniform(0.06, 0.085), ck.BROADLEAF_GREENS[k % 3])
    # a farm track across the fields
    track = _spline([(-0.6, 0.25 - variant * 0.1), (-0.2, 0.12), (0.15, 0.18 - variant * 0.05), (0.6, 0.02)], 6)
    _hex_path(C, track, 0.12, C.dec, ck.mat("#d9c9a0"), z=0.006)
    return {"ground_alpha": 0.32, "decal_alpha": 0.72, "edge_fade": [0.12, 0.35]}


def grassland(C: Cell, variant: int) -> dict:
    """Meadow: mown and unmown patches, grass clumps, flower patches, bushes and a few boulders."""
    tones = [ck.mat(c) for c in ("#a7d17c", "#9bc871", "#b2d887", "#98c46c")]
    ck.grid_ground(C.gnd, tones, lambda x, y: min(3, max(0, int((fbm(x * 0.7, y * 0.7, 910 + variant) + 0.5) * 4))),
                   step=0.28, seed=901 + variant)
    rng = Rng(920 + variant)
    # mown strips (lighter) on part of the meadow
    mown = stripe_mat(f"mown{variant}", ["#b8db90", "#acd384"], axis_u="x", axis_v="y", freq_v=7.0, zig_freq=0.0,
                      zig_amp=0.0)
    for k in range(2):
        x, y = rng.uniform(-0.25, 0.25), rng.uniform(-0.3, 0.3)
        cx, cy, _ = C.at(x, y)
        C.dec.box(rng.uniform(1.0, 1.5), rng.uniform(0.7, 1.0), 0.004, (cx, cy, 0.0), mown,
                  rot_z=[20, -35, 60][variant] + k * 90)
    clump = [ck.mat("#4f8a35"), ck.mat("#5f9a3c"), ck.mat("#6aa543")]
    flowers = [ck.mat("#fbf8e8"), ck.mat("#f2d54a"), ck.mat("#e9a0b8")]
    for i in range(46):
        x, y = rng.uniform(-0.45, 0.45), rng.uniform(-0.55, 0.55)
        if not C.inside(x, y, 0.05):
            continue
        px, py, _ = C.at(x, y)
        for k in range(4):
            C.dec.cone(0.035, rng.uniform(0.07, 0.12), (px + rng.uniform(-0.07, 0.07), py + rng.uniform(-0.07, 0.07),
                                                        0.0), clump[(i + k) % 3], n=4)
    for i in range(10):
        x, y = rng.uniform(-0.4, 0.4), rng.uniform(-0.5, 0.5)
        if not C.inside(x, y, 0.06):
            continue
        px, py, _ = C.at(x, y)
        colour = flowers[i % 3]
        for k in range(7):
            C.dec.ico(0.024, (px + rng.uniform(-0.12, 0.12), py + rng.uniform(-0.12, 0.12), 0.0), colour, sub=1,
                      squash=0.5)
    for _ in range(5):
        x, y = rng.uniform(-0.35, 0.35), rng.uniform(-0.35, 0.4)
        if C.inside(x, y, 0.08) and math.hypot(x, y * 1.4) > 0.15:
            px, py, _ = C.at(x, y)
            ck.bush(C.obj, px, py, rng.uniform(0.08, 0.11), ck.BROADLEAF_GREENS[3])
    for _ in range(3):
        x, y = rng.uniform(-0.35, 0.35), rng.uniform(-0.3, 0.4)
        if C.inside(x, y, 0.08):
            px, py, _ = C.at(x, y)
            C.obj.ico(rng.uniform(0.05, 0.08), (px, py, -0.02), ck.mat(ck.ROCK_LIGHT), sub=1, squash=0.6)
    if variant == 1:
        ck.hay_barn(C.obj, *C.at(0.2, -0.2)[:2], 0.26, rot=-25)
        # a wooden fence with posts and two rails
        fence = ck.mat(ck.WOOD)
        posts = [C.at(-0.34 + k * 0.055, 0.3 - k * 0.012) for k in range(10)]
        for px, py, _ in posts:
            C.obj.box(0.02, 0.02, 0.1, (px, py, 0.0), fence)
        for (ax, ay, _), (bx, by, _) in zip(posts, posts[1:]):
            ang = math.degrees(math.atan2(by - ay, bx - ax))
            for z in (0.04, 0.08):
                C.obj.box(math.hypot(bx - ax, by - ay), 0.012, 0.012, ((ax + bx) / 2, (ay + by) / 2, z), fence,
                          rot_z=ang)
    if variant == 2:
        for k, (x, y) in enumerate(((-0.2, -0.22), (-0.13, -0.2), (-0.17, -0.15), (0.24, 0.3))):
            px, py, _ = C.at(x, y)
            C.obj.cyl(0.06, 0.08, (px, py, 0.0), ck.mat("#d9c27a"), n=10)
    return {"ground_alpha": 0.42, "decal_alpha": 0.75}


BUILDERS = {
    "water": water,
    "glacier": glacier,
    "mountains": mountains,
    "hills": hills,
    "valley": valley,
    "plains": plains,
    "grassland": grassland,
}
