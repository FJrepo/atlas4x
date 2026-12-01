"""Settlement cells by built-up level (three variants each).

Level 1 (>= 3 % built up): scattered farmsteads, a village with a church tower, a hamlet around a chapel.
Level 2 (>= 7 %): a small town with a market square, a street-market town, dense town blocks.
Level 3 (>= 15 %): city blocks with a few towers, an old town core with a domed church, a river city.

Streets run along the world axes (the isometric diagonals), so the buildings sit square to the camera like the
landmark sprites. Coordinates here are world units relative to the hex centre (`C.at(0, y0)`); the usable
area is a diamond of about +-2.2 units along each axis. Austrian roofs: red and brown tiles on gable roofs,
slate grey on the bigger blocks, copper onion domes.
"""

from __future__ import annotations

import math

from lmgen.kit import Rng

from . import cellkit as ck
from . import hexscene as hs
from .cellkit import Cell

TOWN_WALLS = ["#f0d9a8", "#f2e6cf", "#e9c79a", "#efe0d0", "#dfe6d4", "#f4efe4", "#e6c4b4", "#f1e0b8"]
CITY_WALLS = ["#efe3c4", "#e9dcc4", "#e8cf9e", "#e4ded2", "#d8d0bf", "#f0dcc4", "#dfe2d6"]


class Town:
    """World-space layout helper around the hex centre with a list of occupied footprints."""

    def __init__(self, C: Cell, rng: Rng, y0: float = 0.04):
        self.C = C
        self.rng = rng
        self.ox, self.oy, _ = C.at(0.0, y0)
        self.occupied: list[tuple[float, float, float, float]] = []  # x, y, half-size x, half-size y

    def w(self, x: float, y: float) -> tuple[float, float]:
        return self.ox + x, self.oy + y

    def fits(self, x, y, h=0.35, margin=0.035) -> bool:
        hx, hy = hs.to_hex((*self.w(x, y), 0))
        return self.C.inside(hx, hy, margin) and self.C.inside(hx, hy - hs.lift(h + 0.12), margin * 0.5)

    def free(self, x, y, hx, hy, gap=0.03) -> bool:
        return all(abs(x - ox) > hx + ex + gap or abs(y - oy) > hy + ey + gap for ox, oy, ex, ey in self.occupied)

    def claim(self, x, y, hx, hy):
        self.occupied.append((x, y, hx, hy))

    # -- decals ------------------------------------------------------------------------------------------------

    def street(self, pts, width=0.16, colour=ck.STREET, z=0.006):
        self.C.dec.ribbon([self.w(x, y) for x, y in pts], width, z, ck.mat(colour))

    def rect(self, x0, y0, x1, y1, colour, z=0.005):
        ck.flat_poly(self.C.dec, [self.w(x0, y0), self.w(x1, y0), self.w(x1, y1), self.w(x0, y1)], ck.mat(colour), z=z)

    def patch(self, rx, ry, colour, seed=0, x=0.0, y=0.0):
        """A soft ground patch (gardens, yards, paving) under the place, so it reads at small sizes."""
        pts = []
        for i in range(28):
            a = 2 * math.pi * i / 28
            k = 1.0 + 0.16 * math.sin(3 * a + seed) + 0.07 * math.cos(5 * a + seed * 2)
            pts.append(self.w(x + rx * math.cos(a) * k, y + ry * math.sin(a) * k))
        ck.flat_poly(self.C.dec, pts, ck.mat(colour), z=0.002)

    # -- buildings ---------------------------------------------------------------------------------------------

    def house(self, x, y, w, d, h, rot=0.0, wall=None, roof=None, force=False, **kw) -> bool:
        hx, hy = (w / 2, d / 2) if rot % 180 == 0 else (d / 2, w / 2)
        if not force and (not self.fits(x, y, h) or not self.free(x, y, hx, hy)):
            return False
        rng = self.rng
        ck.house(self.C.obj, *self.w(x, y), w, d, h, wall or TOWN_WALLS[int(rng.uniform(0, len(TOWN_WALLS)))],
                 roof or ck.ROOFS_RED[int(rng.uniform(0, len(ck.ROOFS_RED)))], rot=rot, **kw)
        self.claim(x, y, hx, hy)
        return True

    def row(self, x0, y0, x1, y1, side, setback=0.12, size=(0.22, 0.3), depth=(0.2, 0.25), height=(0.22, 0.3),
            spacing=0.03, eaves=False, **kw):
        """Houses along a straight street from (x0, y0) to (x1, y1) on one side (+1 = left of the direction)."""
        length = math.hypot(x1 - x0, y1 - y0)
        dx, dy = (x1 - x0) / length, (y1 - y0) / length
        nx, ny = -dy * side, dx * side
        along = math.degrees(math.atan2(dy, dx))
        t = 0.0
        rng = self.rng
        while t < length:
            w = rng.uniform(*size)
            d = rng.uniform(*depth)
            h = rng.uniform(*height)
            cx, cy = x0 + dx * (t + w / 2), y0 + dy * (t + w / 2)
            off = setback + d / 2
            # eaves to the street (ridge along the street) or gable to the street (ridge across)
            rot = along if eaves else along + 90
            ww, dd = (w, d) if eaves else (d, w)
            self.house(cx + nx * off, cy + ny * off, ww, dd, h, rot=round(rot / 90) * 90, **kw)
            t += w + spacing * rng.uniform(0.5, 2.5)

    def tree(self, x, y, h=0.34, k=0):
        if self.fits(x, y, h + 0.1) and self.free(x, y, 0.08, 0.08, gap=0.0):
            ck.deciduous(self.C.obj, *self.w(x, y), h, ck.BROADLEAF_GREENS[k % len(ck.BROADLEAF_GREENS)],
                         rng=self.rng)
            self.claim(x, y, 0.08, 0.08)

    def church(self, x, y, scale=1.0, rot=0.0, **kw):
        ck.church(self.C.obj, *self.w(x, y), scale=scale, rot=rot, **kw)
        r = 0.42 * scale
        self.claim(x, y, r if rot % 180 == 0 else 0.18 * scale, 0.18 * scale if rot % 180 == 0 else r)

    def block(self, x, y, size, h, roof=None, court_tree=True, walls=None):
        """A perimeter block (wings of houses around a courtyard)."""
        if not self.fits(x, y, h, margin=0.05) or not self.free(x, y, size / 2, size / 2, gap=0.0):
            return False
        rng = self.rng
        roof = roof or (ck.ROOFS_GREY[int(rng.uniform(0, 3))] if rng.uniform() < 0.45 else
                        ck.ROOFS_RED[int(rng.uniform(0, 5))])

        def court(p):
            if court_tree and rng.uniform() < 0.5:
                ck.deciduous(self.C.obj, p[0], p[1], 0.3, ck.BROADLEAF_GREENS[1], rng=rng)

        ck.perimeter_block(self.C.obj, *self.w(x, y), size, size, 0.22, h, walls or CITY_WALLS, roof, court=court,
                           seed=int(rng.uniform(0, 1e6)))
        self.claim(x, y, size / 2, size / 2)
        return True

    def tower(self, x, y, w, d, h, glass=True):
        if not self.fits(x, y, h, margin=0.04):
            return False
        wall = "#c9d3dc" if glass else "#e6e2da"
        window = "#4d6b85" if glass else ck.WINDOW
        ck.flat_block(self.C.obj, *self.w(x, y), w, d, h, wall, roof="#7d8389", floor_h=0.1, window=window)
        self.claim(x, y, w / 2, d / 2)
        return True

    def park(self, x, y, size):
        self.rect(x - size / 2, y - size / 2, x + size / 2, y + size / 2, "#7fae55", z=0.006)
        for k in range(6):
            px = x + self.rng.uniform(-0.32, 0.32) * size
            py = y + self.rng.uniform(-0.32, 0.32) * size
            ck.deciduous(self.C.obj, *self.w(px, py), self.rng.uniform(0.3, 0.38), ck.BROADLEAF_GREENS[k % 5],
                         rng=self.rng)
        self.claim(x, y, size / 2, size / 2)

    def orchard(self, x, y, n=4):
        for k in range(n):
            self.tree(x + (k % 2) * 0.2, y + (k // 2) * 0.2, self.rng.uniform(0.28, 0.34), k)


# ---------------------------------------------------------------------------------------------------------------
# Level 1


def farmsteads(C: Cell) -> dict:
    T = Town(C, Rng(2101))
    T.street([(-2.2, -0.15), (-0.6, -0.15), (0.2, 0.25), (2.0, 0.25)], 0.1, "#d4c19a")
    T.street([(0.2, -2.0), (0.2, 2.0)], 0.08, "#d4c19a")
    farms = [(-1.15, 0.45, "vier", 0), (0.95, -0.55, "vier", 90), (-0.55, -0.95, "paar", 0),
             (0.85, 1.0, "paar", 90), (-1.6, -0.75, "paar", 90)]
    for i, (x, y, kind, rot) in enumerate(farms):
        if not T.fits(x, y, 0.4):
            continue
        T.patch(0.42, 0.42, "#b3c07e", seed=i, x=x, y=y)
        if kind == "vier":
            ck.vierkanthof(C.obj, *T.w(x, y), 0.62, rot=rot, wall=ck.WALLS[i % 3 + 1], roof=ck.ROOFS_RED[i % 3])
        else:
            ck.paarhof(C.obj, *T.w(x, y), 0.58, rot=rot, seed=2110 + i)
        T.claim(x, y, 0.36, 0.36)
        T.orchard(x + 0.42, y - 0.5, n=3)
    return {"decal_alpha": 0.8}


def church_village(C: Cell) -> dict:
    """A street village: houses gable-on along a main street and a side lane, the church with an onion tower."""
    T = Town(C, Rng(2201))
    T.patch(1.5, 1.2, "#a9b97a", seed=1)
    T.street([(-2.2, 0.0), (2.2, 0.0)], 0.16)
    T.street([(0.35, 0.0), (0.35, 2.0)], 0.11)
    T.church(-0.15, 0.42, scale=0.9, rot=0.0, onion=True)
    T.row(-2.0, 0.0, 2.0, 0.0, side=1, setback=0.12)
    T.row(-2.0, 0.0, 2.0, 0.0, side=-1, setback=0.12)
    T.row(0.35, 0.2, 0.35, 2.0, side=-1, setback=0.1)
    T.orchard(-1.1, -0.85, n=4)
    T.orchard(1.15, 0.9, n=4)
    return {"decal_alpha": 0.85}


def hamlet(C: Cell) -> dict:
    """A cluster village (Haufendorf) around a chapel, farmhouses with barns, a four-sided farm at the edge."""
    T = Town(C, Rng(2301))
    T.patch(1.2, 1.0, "#b0bd7c", seed=2)
    T.street([(-1.8, -0.5), (-0.4, -0.1), (0.3, 0.1), (1.8, 0.7)], 0.11, "#cdbb94")
    T.street([(0.0, -1.8), (0.0, 0.0), (-0.3, 1.6)], 0.09, "#cdbb94")
    T.church(0.45, -0.45, scale=0.62, rot=90.0, onion=False, roof=ck.ROOFS_RED[0], tower_roof=ck.ROOFS_RED[1])
    for i, (x, y, rot) in enumerate(((-0.75, 0.45, 0), (0.85, 0.75, 90), (-0.95, -0.75, 90), (0.6, -1.25, 0))):
        if T.fits(x, y, 0.35) and T.free(x, y, 0.32, 0.32):
            ck.paarhof(C.obj, *T.w(x, y), 0.55, rot=rot, seed=2310 + i, alpine=i % 2 == 0)
            T.claim(x, y, 0.32, 0.32)
    if T.fits(1.45, -0.2, 0.3):
        ck.vierkanthof(C.obj, *T.w(1.45, -0.2), 0.6, roof=ck.ROOFS_RED[2])
        T.claim(1.45, -0.2, 0.32, 0.32)
    T.orchard(-0.3, 1.0, n=4)
    return {"decal_alpha": 0.85}


# ---------------------------------------------------------------------------------------------------------------
# Level 2


def market_square(C: Cell) -> dict:
    """A small town around a rectangular market square with a plague column and the parish church."""
    T = Town(C, Rng(2401))
    T.patch(1.9, 1.6, "#c8c0b0", seed=3)
    hw, hd = 0.62, 0.48
    T.rect(-hw, -hd, hw, hd, ck.PAVING)
    for pts in ([(-2.2, 0.0), (-hw, 0.0)], [(hw, 0.0), (2.2, 0.0)], [(0.0, -2.2), (0.0, -hd)], [(0.0, hd), (0.0, 2.2)]):
        T.street(pts, 0.15)
    sx, sy = T.w(0.1, -0.1)
    C.obj.cyl(0.05, 0.05, (sx, sy, 0.0), ck.mat("#d8d2c4"), n=8)
    C.obj.cyl(0.018, 0.32, (sx, sy, 0.05), ck.mat("#e8e1cf"), n=8)
    C.obj.ico(0.035, (sx, sy, 0.36), ck.mat("#e3b53c"), sub=1)
    fx, fy = T.w(-0.32, 0.18)
    C.obj.cyl(0.07, 0.04, (fx, fy, 0.0), ck.mat("#9aa3ad"), n=10)
    T.claim(0.0, 0.0, hw, hd)
    # the church at the back (north-east) of the square; three-storey houses with eaves to the square,
    # lower ones at the front so the square stays visible
    T.church(0.25, hd + 0.3, scale=0.95, rot=0.0, onion=True)
    T.row(-hw, hd, hw, hd, side=1, setback=0.04, eaves=True, height=(0.36, 0.42), spacing=0.0, size=(0.24, 0.3))
    T.row(hw, -hd, hw, hd, side=1, setback=0.04, eaves=True, height=(0.36, 0.42), spacing=0.0, size=(0.24, 0.3))
    T.row(-hw, -hd, hw, -hd, side=-1, setback=0.04, eaves=True, height=(0.2, 0.26), spacing=0.0, size=(0.24, 0.3))
    T.row(-hw, -hd, -hw, hd, side=1, setback=0.04, eaves=True, height=(0.2, 0.26), spacing=0.0, size=(0.24, 0.3))
    for x0, y0, x1, y1 in ((-hw, 0.0, -2.2, 0.0), (hw, 0.0, 2.2, 0.0), (0.0, -hd, 0.0, -2.2), (0.0, hd, 0.0, 2.2)):
        for side in (-1, 1):
            T.row(x0, y0, x1, y1, side=side, setback=0.1, height=(0.24, 0.32))
    for x, y in ((-1.3, -1.0), (1.2, 1.1), (-1.0, 1.3), (1.3, -1.2)):
        T.orchard(x, y, n=3)
    return {"decal_alpha": 0.85}


def street_market(C: Cell) -> dict:
    """A street-market town: a long, widened main street lined with tall houses, the church at one end."""
    T = Town(C, Rng(2501))
    T.patch(2.0, 1.4, "#c8c0b0", seed=4)
    T.rect(-1.9, -0.24, 1.6, 0.24, ck.PAVING)
    T.claim(-0.15, 0.0, 1.75, 0.24)
    T.church(1.95, 0.0, scale=0.95, rot=0.0, onion=True)
    T.row(-1.9, 0.24, 1.6, 0.24, side=1, setback=0.02, eaves=False, height=(0.34, 0.44), spacing=0.0,
          size=(0.2, 0.26), depth=(0.3, 0.36), pitch=0.65)
    T.row(-1.9, -0.24, 1.6, -0.24, side=-1, setback=0.02, eaves=False, height=(0.3, 0.38), spacing=0.0,
          size=(0.2, 0.26), depth=(0.3, 0.36), pitch=0.65)
    for y in (-1.05, 1.05):
        T.street([(-2.0, y), (1.6, y)], 0.1)
        for side in (-1, 1):
            T.row(-2.0, y, 1.6, y, side=side, setback=0.08, height=(0.22, 0.28))
    for x in (-0.9, 0.6):
        T.street([(x, -2.0), (x, 2.0)], 0.1)
    return {"decal_alpha": 0.85}


def town_blocks(C: Cell) -> dict:
    """Dense town blocks: perimeter blocks with courtyards on a street grid, a church with a spire."""
    T = Town(C, Rng(2601))
    T.patch(1.7, 1.5, "#bdb5a6", seed=5)
    pitch, size = 0.92, 0.72
    T.rect(-size / 2, -size / 2, size / 2, size / 2, ck.PAVING, z=0.006)
    T.church(0.0, 0.0, scale=0.95, rot=0.0, onion=False, roof=ck.ROOFS_GREY[0])
    T.claim(0.0, 0.0, size / 2, size / 2)
    for k in (-1.5, -0.5, 0.5, 1.5):
        T.street([(-1.6, k * pitch), (1.6, k * pitch)], 0.13)
        T.street([(k * pitch, -1.6), (k * pitch, 1.6)], 0.13)
    for i in range(-1, 2):
        for j in range(-1, 2):
            if (i, j) != (0, 0):
                T.block(i * pitch, j * pitch, size, T.rng.uniform(0.3, 0.4),
                        roof=ck.ROOFS_RED[int(T.rng.uniform(0, 5))] if T.rng.uniform() < 0.8 else None,
                        walls=TOWN_WALLS)
    # suburbs: detached houses along the roads out of town
    for x0, y0, x1, y1 in ((-1.4, 0.0, -2.3, 0.0), (1.4, 0.0, 2.3, 0.0), (0.0, -1.4, 0.0, -2.3), (0.0, 1.4, 0.0, 2.3)):
        T.street([(x0, y0), (x1, y1)], 0.11)
        for side in (-1, 1):
            T.row(x0, y0, x1, y1, side=side, setback=0.1, spacing=0.12)
    return {"decal_alpha": 0.8}


# ---------------------------------------------------------------------------------------------------------------
# Level 3


def _grid_streets(T: Town, pitch: float, colour="#a39d93"):
    for k in (-2.5, -1.5, -0.5, 0.5, 1.5, 2.5):
        T.street([(-2.4, k * pitch), (2.4, k * pitch)], 0.15, colour)
        T.street([(k * pitch, -2.4), (k * pitch, 2.4)], 0.15, colour)


def city_towers(C: Cell) -> dict:
    """Gründerzeit perimeter blocks, a park, a cathedral on its square and a cluster of modern towers."""
    T = Town(C, Rng(2701))
    T.patch(2.2, 2.0, "#b5ada0", seed=6)
    pitch, size = 0.9, 0.72
    _grid_streets(T, pitch)
    T.rect(-size / 2, -size / 2, size / 2, size / 2, ck.PAVING, z=0.007)
    T.church(0.0, 0.0, scale=1.2, rot=0.0, onion=False, roof=ck.ROOFS_GREY[1], tower_roof=ck.ROOFS_GREY[0])
    T.claim(0.0, 0.0, size / 2, size / 2)
    T.park(pitch, -pitch, size)
    T.tower(-pitch - 0.12, pitch - 0.1, 0.32, 0.32, 1.25)
    T.tower(-pitch + 0.2, pitch + 0.18, 0.26, 0.28, 0.85, glass=False)
    T.tower(pitch, pitch, 0.34, 0.3, 1.0)
    T.claim(-pitch, pitch, size / 2, size / 2)
    T.claim(pitch, pitch, size / 2, size / 2)
    for i in range(-2, 3):
        for j in range(-2, 3):
            T.block(i * pitch, j * pitch, size, T.rng.uniform(0.46, 0.6))
    return {"decal_alpha": 0.8}


def old_town(C: Cell) -> dict:
    """A dense old-town core of narrow houses around a baroque domed church, Gründerzeit blocks around it."""
    T = Town(C, Rng(2801))
    T.patch(2.2, 2.0, "#b8afa2", seed=7)
    pitch, size = 0.9, 0.72
    _grid_streets(T, pitch)
    T.rect(-1.2, -1.0, 0.75, 0.8, ck.PAVING, z=0.007)
    # baroque church: nave, drum and copper dome, two west towers with onion caps
    dx, dy = T.w(-0.2, -0.1)
    C.obj.box(0.62, 0.34, 0.38, (dx, dy, 0.0), ck.facade("#efe3c4", 0.19, 0.12, 0.05, 0.11))
    C.obj.cyl(0.19, 0.17, (dx + 0.1, dy, 0.38), ck.mat("#efe3c4"), n=14)
    C.obj.lathe([(0.2, 0.0), (0.2, 0.04), (0.17, 0.13), (0.1, 0.21), (0.0, 0.25)], (dx + 0.1, dy, 0.55),
                ck.mat(ck.COPPER), n=14)
    C.obj.cyl(0.035, 0.12, (dx + 0.1, dy, 0.8), ck.mat(ck.COPPER), n=8)
    for side in (-1, 1):
        C.obj.box(0.13, 0.13, 0.6, (dx - 0.3, dy + side * 0.13, 0.0), ck.facade("#efe3c4", 0.2, 0.13, 0.04, 0.08))
        C.obj.onion(0.07, 0.3, (dx - 0.3, dy + side * 0.13, 0.6), ck.mat(ck.COPPER), n=10)
    T.claim(-0.25, -0.1, 0.42, 0.24)
    # narrow old-town houses along crooked lanes inside the core
    for y in (-0.72, -0.42, 0.28, 0.58):
        T.row(-1.15, y, 0.7, y, side=1, setback=0.0, eaves=False, size=(0.16, 0.22), depth=(0.22, 0.26),
              height=(0.3, 0.42), spacing=0.0, pitch=0.7)
    for x in (-1.0, 0.5):
        T.row(x, -0.95, x, 0.75, side=-1, setback=0.0, eaves=False, size=(0.16, 0.22), depth=(0.22, 0.26),
              height=(0.3, 0.4), spacing=0.0, pitch=0.7)
    T.tower(1.45, 1.2, 0.34, 0.34, 1.05)
    for i in range(-2, 3):
        for j in range(-2, 3):
            if -1 <= i <= 0 and -1 <= j <= 0:
                continue
            T.block(i * pitch, j * pitch, size, T.rng.uniform(0.44, 0.56))
    return {"decal_alpha": 0.8}


def dry_city(C: Cell) -> dict:
    """Dense blocks, a church with an onion tower and two towers along a central open strip."""
    T = Town(C, Rng(2901))
    T.patch(2.2, 2.0, "#b5ada0", seed=8)
    pitch, size = 0.9, 0.72
    _grid_streets(T, pitch)
    T.church(-pitch, -pitch, scale=1.1, rot=0.0, onion=True)
    T.claim(-pitch, -pitch, size / 2, size / 2)
    T.tower(pitch, pitch, 0.34, 0.34, 1.05)
    T.tower(pitch + 0.25, pitch * 2 - 0.2, 0.28, 0.28, 0.8, glass=False)
    T.claim(pitch, pitch, size / 2, size / 2)
    for i in range(-2, 3):
        for j in (-2, -1, 1, 2):
            T.block(i * pitch, j * pitch, size, T.rng.uniform(0.46, 0.6))
    return {"decal_alpha": 0.85}


BUILDERS = {
    (1, 0): farmsteads,
    (1, 1): church_village,
    (1, 2): hamlet,
    (2, 0): market_square,
    (2, 1): street_market,
    (2, 2): town_blocks,
    (3, 0): city_towers,
    (3, 1): old_town,
    (3, 2): dry_city,
}


def housing_estate(C: Cell) -> dict:
    """Post-war residential slabs around shared lawns and a pedestrian court."""
    T = Town(C, Rng(3011))
    T.patch(1.8, 1.55, "#96aa78", seed=3)
    T.street([(-1.55, -0.32), (0.35, -0.32), (0.35, 1.5)], 0.11, "#ccbfab")
    for x, y, w, d, h, wall in [
        (-0.76, 0.60, 1.10, 0.30, 0.54, "#d7d4bb"),
        (0.54, 0.65, 0.35, 1.05, 0.72, "#e3d9c7"),
        (-0.58, -0.68, 1.03, 0.32, 0.42, "#e3c2a1"),
        (0.84, -0.58, 0.55, 0.36, 0.36, "#c5cfc9"),
    ]:
        wx, wy = T.w(x, y)
        ck.flat_block(C.obj, wx, wy, w, d, h, wall, roof="#707f80", floor_h=0.14)
        for floor in range(1, round(h / 0.14)):
            C.obj.box(w * 0.78, 0.08, 0.023, (wx, wy - d / 2, floor * 0.14), ck.mat("#eee5ce"))
        T.claim(x, y, w / 2, d / 2)
    for i, (x, y) in enumerate([(-1.35, 0), (-0.88, 0), (-0.3, 0.1), (0.1, -1.1), (1.1, 0.1)]):
        T.tree(x, y, 0.32, i)
    return {"decal_alpha": 0.53}
