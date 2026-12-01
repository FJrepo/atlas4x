"""Tree cells: conifer and broadleaf woods at three forest levels, two variants each."""

from __future__ import annotations

import math

from lmgen.kit import Rng

from . import cellkit as ck
from . import hexscene as hs
from .cellkit import Cell

# Cluster centres (hex coordinates), kept off the hex centre where labels and towns sit; one ring per variant.
SPOTS = [
    [(-0.24, -0.2), (0.22, 0.25), (0.27, -0.12), (-0.24, 0.26), (0.02, -0.34), (-0.35, 0.04), (0.36, 0.08),
     (0.02, 0.4), (-0.12, -0.33)],
    [(0.21, -0.23), (-0.26, 0.2), (-0.29, -0.09), (0.25, 0.27), (-0.04, -0.35), (0.37, -0.01), (-0.36, 0.11),
     (-0.04, 0.41), (0.14, 0.35)],
]
# clusters per level and trees per cluster
LEVELS = {1: (1, 5), 2: (3, 6), 3: (9, 8)}


def woods(C: Cell, kind: str, level: int, variant: int) -> dict:
    rng = Rng(1000 + level * 10 + variant + (0 if kind == "conifer" else 500))
    clusters, per = LEVELS[level]
    spots = SPOTS[variant][:clusters]
    floor = ck.mat("#2c5a31" if kind == "conifer" else "#3b6a33")
    greens = ck.CONIFER_GREENS if kind == "conifer" else ck.BROADLEAF_GREENS
    trees = []
    for i, (sx, sy) in enumerate(spots):
        cx, cy, _ = C.at(sx, sy)
        radius = 0.34 + 0.05 * per / 6 + (0.08 if level == 3 else 0.0)
        # a darker forest floor so a wood reads as a patch even when the trees are tiny
        pts = ck.ellipse_pts(cx, cy, radius * 1.15, radius * 0.95, n=20, rot=rng.uniform(0, math.pi), wobble=0.5,
                             seed=i + 7 * variant)
        if all(C.inside(*hs.to_hex((x, y, 0)), 0.02) for x, y in pts[::4]):
            ck.flat_poly(C.dec, pts, floor)
        placed = []
        attempts = 0
        while len(placed) < per and attempts < per * 30:
            attempts += 1
            a, r = rng.uniform(0, 2 * math.pi), radius * math.sqrt(rng.uniform(0.0, 1.0))
            x, y = cx + math.cos(a) * r, cy + math.sin(a) * r
            h = rng.uniform(0.5, 0.78) if kind == "conifer" else rng.uniform(0.46, 0.68)
            if any(math.hypot(x - px, y - py) < 0.17 for px, py, _ in placed):
                continue
            hx, hy = hs.to_hex((x, y, 0))
            if not C.inside(hx, hy, 0.035) or not C.inside(hx, hy - hs.lift(h), 0.02):
                continue
            placed.append((x, y, h))
        trees.extend(placed)
    # a couple of single trees between the clusters on the lowest level
    if level == 1:
        for sx, sy in SPOTS[variant][4:6]:
            x, y, _ = C.at(sx, sy)
            trees.append((x, y, 0.55))
    for k, (x, y, h) in enumerate(trees):
        green = greens[int(rng.uniform(0, len(greens)))]
        if kind == "conifer":
            ck.spruce(C.obj, x, y, h, green, tiers=3 if h > 0.6 else 2)
        else:
            ck.deciduous(C.obj, x, y, h, green, rng=rng)
    return {"decal_alpha": 0.5}
