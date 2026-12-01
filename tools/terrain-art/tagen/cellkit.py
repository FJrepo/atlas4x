"""Building blocks shared by the cell builders: the three layers of a cell, hex-coordinate helpers, the palette
and a few composite objects (houses, roofs, trees) on top of the landmark kit.

Builders place things in hex coordinates (x east, y south, in hex widths, origin at the hex centre; see
hexscene.py) and size them in world units (one hex width is K = 4 world units across). Randomness only through
`Rng` with fixed seeds.
"""

from __future__ import annotations

import math

import bmesh
import bpy

from lmgen import kit
from lmgen.kit import Model, Rng, fbm, mat

from . import hexscene as hs

# shared palette (sRGB), close to the landmark sprites
WALLS = ["#f1ece0", "#efe3c4", "#e8cf98", "#f0d9c8", "#f4f1ea", "#dfe3cf", "#ead7a6", "#e9e4da"]
ROOFS_RED = ["#b4482f", "#a63f2c", "#c05a34", "#9b4a36", "#b8603a"]
ROOFS_GREY = ["#5b626c", "#4f5763", "#6b6560"]
ROOF_SHINGLE = "#6a4a36"  # dark weathered wood shingles (alpine farmhouses)
WOOD = "#8a5a3a"
WOOD_DARK = "#6a4630"
WINDOW = "#34404c"
STONE = "#d6ccb4"
PAVING = "#c9bfae"
STREET = "#9b958c"
COPPER = "#5aa98c"
GRASS = "#5f9a43"
FOREST = "#2f6b3a"
TRUNK = "#5b4030"
ROCK = "#857a6e"
ROCK_DARK = "#6a6159"
ROCK_LIGHT = "#9d9184"
SNOW = "#f3f6fa"
WATER = "#3f86c8"
ICE = "#cfeaf6"


class Cell:
    """The three layers of one cell plus helpers."""

    def __init__(self, cell_id: str, seed: int):
        self.id = cell_id
        self.obj = Model(f"{cell_id}-obj")
        self.dec = Model(f"{cell_id}-dec")
        self.gnd = Model(f"{cell_id}-gnd")
        self.rng = Rng(seed)
        self.seed = seed

    # -- coordinates ---------------------------------------------------------------------------------------

    @staticmethod
    def at(x: float, y: float, z: float = 0.0) -> tuple[float, float, float]:
        gx, gy = hs.ground(x, y)
        return gx, gy, z

    @staticmethod
    def inside(x: float, y: float, margin: float = 0.0) -> bool:
        """Whether hex coordinates (x, y) lie inside the hex shrunk by `margin` hex widths."""
        r = hs.HALF_H - margin / math.cos(math.radians(30))
        ax, ay = abs(x), abs(y)
        return ax <= r * math.cos(math.radians(30)) and ay + ax * math.tan(math.radians(30)) <= r

    def objects(self):
        """(objects, decals, ground) mesh objects of this cell."""

        def of(model):
            return [ob for ob in model.root.children_recursive if ob.type == "MESH"]

        return of(self.obj), of(self.dec), of(self.gnd)


def world_bounds(margin: float = 0.12):
    """Axis-aligned world (X, Y) bounds of the ground the hex shows (plus a margin in hex widths)."""
    xs, ys = [], []
    for x in (-0.5 - margin, 0.5 + margin):
        for y in (-hs.HALF_H - margin, hs.HALF_H + margin):
            gx, gy = hs.ground(x, y)
            xs.append(gx)
            ys.append(gy)
    return min(xs), max(xs), min(ys), max(ys)


def grid_ground(model: Model, materials: list, pick, step: float = 0.18, z: float = 0.0015, jitter: float = 0.35,
                seed: int = 0, height=None):
    """A ground sheet over the visible ground: a jittered triangle grid, each face coloured by
    `pick(x, y)` (world coordinates of the face centre) -> material index. `height(x, y)` lifts vertices."""
    x0, x1, y0, y1 = world_bounds()
    nx, ny = int(math.ceil((x1 - x0) / step)), int(math.ceil((y1 - y0) / step))
    bm = bmesh.new()
    rng = Rng(seed + 5)
    verts = []
    for j in range(ny + 1):
        row = []
        for i in range(nx + 1):
            jx = (rng.uniform(-1, 1) * jitter * step) if 0 < i < nx else 0.0
            jy = (rng.uniform(-1, 1) * jitter * step) if 0 < j < ny else 0.0
            x, y = x0 + i * step + jx, y0 + j * step + jy
            row.append(bm.verts.new((x, y, z + (height(x, y) if height else 0.0))))
        verts.append(row)
    for j in range(ny):
        for i in range(nx):
            a, b, c, d = verts[j][i], verts[j][i + 1], verts[j + 1][i + 1], verts[j + 1][i]
            tris = ((a, b, c), (a, c, d)) if (i + j) % 2 == 0 else ((a, b, d), (b, c, d))
            for t in tris:
                f = bm.faces.new(t)
                cx = sum(v.co.x for v in t) / 3
                cy = sum(v.co.y for v in t) / 3
                f.material_index = pick(cx, cy)
    return model.add(bm, materials, (0, 0, 0), 0.0, "grid")


def flat_poly(model: Model, outline, m, z: float = 0.004, name: str = "poly"):
    """A flat polygon at height z from world (x, y) points, counter-clockwise."""
    bm = bmesh.new()
    vs = [bm.verts.new((x, y, z)) for x, y in outline]
    bm.faces.new(vs)
    return model.add(bm, m, (0, 0, 0), 0.0, name)


def ellipse_pts(cx: float, cy: float, rx: float, ry: float, n: int = 24, rot: float = 0.0, wobble: float = 0.0,
                seed: int = 0):
    pts = []
    c, s = math.cos(rot), math.sin(rot)
    for i in range(n):
        a = 2 * math.pi * i / n
        k = 1.0 + wobble * fbm(math.cos(a) * 1.7 + seed, math.sin(a) * 1.7, seed)
        x, y = rx * math.cos(a) * k, ry * math.sin(a) * k
        pts.append((cx + x * c - y * s, cy + x * s + y * c))
    return pts


# ---------------------------------------------------------------------------------------------------------------
# Buildings


_FACADES: dict = {}


def facade(wall: str, floor_h: float = 0.13, spacing: float = 0.085, win_w: float = 0.034, win_h: float = 0.06,
           window: str = WINDOW, ground_floor: bool = True) -> bpy.types.Material:
    """Wall material with a grid of windows in object space (one row per floor of height `floor_h`).

    Boxes from the kit keep their size in the mesh, so object coordinates are metric and the windows have the same
    size on every building. Windows only on vertical faces."""
    key = (wall, floor_h, spacing, win_w, win_h, window, ground_floor)
    if key in _FACADES:
        return _FACADES[key]
    m = bpy.data.materials.new(f"facade{len(_FACADES):02d}_{wall.lstrip('#')}")
    m.use_nodes = True
    nt = m.node_tree
    bsdf = nt.nodes.get("Principled BSDF")
    bsdf.inputs["Roughness"].default_value = 0.8
    bsdf.inputs["Specular IOR Level"].default_value = 0.25
    tc = nt.nodes.new("ShaderNodeTexCoord")
    pos = nt.nodes.new("ShaderNodeSeparateXYZ")
    nrm = nt.nodes.new("ShaderNodeSeparateXYZ")
    nt.links.new(tc.outputs["Object"], pos.inputs[0])
    nt.links.new(tc.outputs["Normal"], nrm.inputs[0])

    def op(name, a, b=None):
        n = nt.nodes.new("ShaderNodeMath")
        n.operation = name
        for i, v in enumerate((a, b)):
            if v is None:
                continue
            if isinstance(v, (int, float)):
                n.inputs[i].default_value = v
            else:
                nt.links.new(v, n.inputs[i])
        return n.outputs[0]

    ax, ay, az = (op("ABSOLUTE", nrm.outputs[c]) for c in "XYZ")
    u = op("ADD", op("MULTIPLY", pos.outputs["X"], ay), op("MULTIPLY", pos.outputs["Y"], ax))
    fu = op("ABSOLUTE", op("SUBTRACT", op("FRACT", op("DIVIDE", u, spacing)), 0.5))
    fz = op("ABSOLUTE", op("SUBTRACT", op("FRACT", op("DIVIDE", pos.outputs["Z"], floor_h)), 0.45))
    in_u = op("LESS_THAN", fu, win_w / spacing / 2)
    in_z = op("LESS_THAN", fz, win_h / floor_h / 2)
    vertical = op("LESS_THAN", az, 0.5)
    win = op("MULTIPLY", op("MULTIPLY", in_u, in_z), vertical)
    if not ground_floor:
        win = op("MULTIPLY", win, op("GREATER_THAN", pos.outputs["Z"], floor_h))
    mix = nt.nodes.new("ShaderNodeMix")
    mix.data_type = "RGBA"
    nt.links.new(win, mix.inputs["Factor"])
    mix.inputs["A"].default_value = kit.rgb(wall)
    mix.inputs["B"].default_value = kit.rgb(window)
    nt.links.new(mix.outputs["Result"], bsdf.inputs["Base Color"])
    _FACADES[key] = m
    return m


def reset() -> None:
    kit.reset_materials()
    _FACADES.clear()


def house(M: Model, x: float, y: float, w: float, d: float, h: float, wall: str, roof: str, rot: float = 0.0,
          pitch: float = 0.55, hip: float = 0.0, windows: bool = True, chimney: bool = False, z: float = 0.0,
          overhang: float = 0.025, floor_h: float = 0.13):
    """A house with its base centre at world (x, y, z): walls w x d x h (ridge along local X), pitched roof."""
    M.box(w, d, h, (x, y, z), facade(wall, floor_h) if windows else mat(wall), rot_z=rot)
    roof_h = min(w, d) * pitch
    M.gable(w, d, roof_h, (x, y, z + h), mat(roof), rot_z=rot, hip=hip, overhang=overhang)
    if chimney:
        c, s = math.cos(math.radians(rot)), math.sin(math.radians(rot))
        ox, oy = w * 0.22, d * 0.12
        M.box(0.035, 0.035, roof_h * 0.85, (x + ox * c - oy * s, y + ox * s + oy * c, z + h + roof_h * 0.3),
              mat("#7a5b4c"), rot_z=rot)


def flat_block(M: Model, x, y, w, d, h, wall, roof="#8d8f93", rot=0.0, windows=True, z=0.0, floor_h=0.12,
               window=WINDOW):
    """A flat-roofed block (offices, apartment slabs): body and a roof slab."""
    M.box(w, d, h, (x, y, z), facade(wall, floor_h, window=window) if windows else mat(wall), rot_z=rot)
    M.box(w * 0.92, d * 0.92, 0.025, (x, y, z + h), mat(roof), rot_z=rot)


def perimeter_block(M: Model, cx, cy, w, d, depth, h, wall, roof, rot=0.0, court=None, seed=0):
    """A city block of houses around an inner courtyard (hipped roofs), as four wings."""
    c, s = math.cos(math.radians(rot)), math.sin(math.radians(rot))

    def place(lx, ly):
        return cx + lx * c - ly * s, cy + lx * s + ly * c

    rng = Rng(seed)
    wings = [
        (0, -d / 2 + depth / 2, w, depth, 0.0),
        (0, d / 2 - depth / 2, w, depth, 0.0),
        (-w / 2 + depth / 2, 0, d - 2 * depth, depth, 90.0),
        (w / 2 - depth / 2, 0, d - 2 * depth, depth, 90.0),
    ]
    for lx, ly, length, dd, r in wings:
        if length <= 0.02:
            continue
        # split each wing into 2-3 houses of slightly different height and colour
        n = 2 if length < 0.5 else 3
        for k in range(n):
            seg = length / n
            off = -length / 2 + seg * (k + 0.5)
            hx, hy = (lx + off, ly) if r == 0 else (lx, ly + off)
            px, py = place(hx, hy)
            hh = h * rng.uniform(0.88, 1.12)
            wall_k = wall if isinstance(wall, str) else wall[(k + int(rng.uniform(0, 7))) % len(wall)]
            house(M, px, py, seg + 0.002, dd, hh, wall_k, roof, rot=rot + r, pitch=0.42, hip=0.12,
                  overhang=0.012)
    if court:
        court(place(0, 0))


def church(M: Model, x, y, scale=1.0, rot=0.0, onion=True, wall="#f2eee4", roof=None, tower_roof=None,
           z: float = 0.0):
    """Parish church: nave with a pitched roof, apse, west tower with an onion dome or a pointed spire."""
    roof = roof or ROOFS_RED[1]
    c, s = math.cos(math.radians(rot)), math.sin(math.radians(rot))
    k = scale

    def at(lx, ly, lz=0.0):
        return x + (lx * c - ly * s) * k, y + (lx * s + ly * c) * k, z + lz * k

    nave = facade(wall, 0.32 * k, 0.12 * k, 0.04 * k, 0.16 * k)
    M.box(0.62 * k, 0.28 * k, 0.32 * k, at(0.05, 0), nave, rot_z=rot)
    M.gable(0.62 * k, 0.28 * k, 0.2 * k, at(0.05, 0, 0.32), mat(roof), rot_z=rot, overhang=0.015 * k)
    M.cyl(0.13 * k, 0.28 * k, at(0.38, 0), mat(wall), n=10)
    M.cone(0.15 * k, 0.17 * k, at(0.38, 0, 0.28), mat(roof), n=10)
    M.box(0.17 * k, 0.17 * k, 0.78 * k, at(-0.32, 0), facade(wall, 0.26 * k, 0.17 * k, 0.045 * k, 0.09 * k), rot_z=rot)
    M.box(0.19 * k, 0.19 * k, 0.03 * k, at(-0.32, 0, 0.78), mat("#d9cfb8"), rot_z=rot)
    if onion:
        M.onion(0.095 * k, 0.42 * k, at(-0.32, 0, 0.81), mat(tower_roof or COPPER), n=12)
    else:
        M.pyramid(0.19 * k, 0.19 * k, 0.5 * k, at(-0.32, 0, 0.81), mat(tower_roof or ROOFS_GREY[1]), rot_z=rot)


def vierkanthof(M: Model, x, y, size, rot=0.0, wall="#efe3c4", roof=None, seed=0):
    """A four-sided farm (Vierkanthof): four wings around a square yard."""
    roof = roof or ROOFS_RED[0]
    depth = size * 0.26
    h = size * 0.24
    c, s = math.cos(math.radians(rot)), math.sin(math.radians(rot))

    def place(lx, ly):
        return x + lx * c - ly * s, y + lx * s + ly * c

    for lx, ly, length, r in ((0, -size / 2 + depth / 2, size, 0), (0, size / 2 - depth / 2, size, 0),
                              (-size / 2 + depth / 2, 0, size - 2 * depth, 90),
                              (size / 2 - depth / 2, 0, size - 2 * depth, 90)):
        house(M, *place(lx, ly), length, depth, h, wall, roof, rot=rot + r, pitch=0.6, overhang=0.015)


def paarhof(M: Model, x, y, size, rot=0.0, seed=0, alpine=False):
    """A farmhouse with a separate barn at right angles (common in the Alps and the hills)."""
    rng = Rng(seed)
    wall = WALLS[int(rng.uniform(0, len(WALLS)))]
    roof = ROOF_SHINGLE if alpine else ROOFS_RED[int(rng.uniform(0, len(ROOFS_RED)))]
    c, s = math.cos(math.radians(rot)), math.sin(math.radians(rot))

    def place(lx, ly):
        return x + lx * c - ly * s, y + lx * s + ly * c

    house(M, *place(-size * 0.2, 0), size * 0.5, size * 0.4, size * 0.3, wall, roof, rot=rot, pitch=0.5,
          chimney=True)
    # barn: wooden upper part on a stone base
    bx, by = place(size * 0.32, size * 0.18)
    M.box(size * 0.36, size * 0.62, size * 0.12, (bx, by, 0), mat("#d8d0bf"), rot_z=rot)
    M.box(size * 0.36, size * 0.62, size * 0.16, (bx, by, size * 0.12), mat(WOOD), rot_z=rot)
    M.gable(size * 0.62, size * 0.36, size * 0.2, (bx, by, size * 0.28), mat(roof), rot_z=rot + 90,
            overhang=0.02)


def hay_barn(M: Model, x, y, size, rot=0.0):
    """A small wooden hay barn (Heustadel) on an alpine meadow."""
    M.box(size, size * 0.75, size * 0.55, (x, y, 0), mat(WOOD_DARK), rot_z=rot)
    M.gable(size, size * 0.75, size * 0.42, (x, y, size * 0.55), mat(ROOF_SHINGLE), rot_z=rot, overhang=0.015)


# ---------------------------------------------------------------------------------------------------------------
# Vegetation (richer than the landmark kit's single cone or ball)

CONIFER_GREENS = ["#1f5634", "#245f3a", "#2c6a40", "#1b4d31"]
BROADLEAF_GREENS = ["#3f7f3a", "#4b8a3c", "#5a9440", "#356f35", "#6a9a3e"]


def spruce(M: Model, x, y, h, green: str, z: float = 0.0, tiers: int = 3):
    """A spruce/fir: trunk and stacked six-sided cones."""
    M.cyl(h * 0.05, h * 0.2, (x, y, z), mat(TRUNK), n=5)
    leaf = mat(green)
    for t in range(tiers):
        f = t / max(tiers - 1, 1)
        r = h * (0.27 - 0.12 * f)
        cz = z + h * (0.14 + 0.27 * f)
        M.cone(r, h * (0.5 - 0.12 * f), (x, y, cz), leaf, n=7)


def deciduous(M: Model, x, y, h, green: str, z: float = 0.0, rng: Rng | None = None):
    """A broadleaf tree: trunk and a crown of two or three overlapping low-poly blobs."""
    rng = rng or Rng(int(x * 1000) ^ int(y * 1000))
    M.cyl(h * 0.06, h * 0.42, (x, y, z), mat(TRUNK), n=5)
    leaf = mat(green)
    M.ico(h * 0.3, (x, y, z + h * 0.32), leaf, sub=1, squash=0.95)
    for _ in range(2):
        a = rng.uniform(0, 2 * math.pi)
        dx, dy = math.cos(a) * h * 0.14, math.sin(a) * h * 0.14
        M.ico(h * rng.uniform(0.18, 0.23), (x + dx, y + dy, z + h * rng.uniform(0.42, 0.55)), leaf, sub=1,
              squash=0.9)


def bush(M: Model, x, y, r, green: str, z: float = 0.0):
    M.ico(r, (x, y, z), mat(green), sub=1, squash=0.7)


def facet_terrain(M: Model, height, materials: list, pick, cx: float, cy: float, r_max: float, step: float = 0.16,
                  seed: int = 0, jitter: float = 0.38, min_h: float = 0.004):
    """A height field on a jittered triangle grid around (cx, cy): big irregular facets, the low-poly look.

    Only triangles that rise above `min_h` are kept; their base vertices sit on z = 0, so the island gets a
    ragged, natural outline. `pick(x, y, z, nz)` returns the material index of a face."""
    rng = Rng(seed + 11)
    n = int(math.ceil(2 * r_max / step))
    bm = bmesh.new()
    grid = []
    for j in range(n + 1):
        row = []
        for i in range(n + 1):
            edge = i in (0, n) or j in (0, n)
            x = cx - r_max + i * step + (0.0 if edge else rng.uniform(-1, 1) * jitter * step)
            y = cy - r_max + j * step + (0.0 if edge else rng.uniform(-1, 1) * jitter * step)
            row.append((x, y, 0.0 if edge else max(height(x, y), 0.0)))
        grid.append(row)
    verts = {}

    def vert(j, i):
        if (j, i) not in verts:
            verts[(j, i)] = bm.verts.new(grid[j][i])
        return verts[(j, i)]

    for j in range(n):
        for i in range(n):
            q = [(j, i), (j, i + 1), (j + 1, i + 1), (j + 1, i)]
            tris = ((q[0], q[1], q[2]), (q[0], q[2], q[3])) if (i + j) % 2 == 0 else ((q[0], q[1], q[3]),
                                                                                     (q[1], q[2], q[3]))
            for t in tris:
                if max(grid[a][b][2] for a, b in t) <= min_h:
                    continue
                f = bm.faces.new([vert(a, b) for a, b in t])
                f.normal_update()
                c = f.calc_center_median()
                f.material_index = pick(c.x, c.y, c.z, f.normal.z)
    return M.add(bm, materials, (0, 0, 0), 0.0, "facets")


__all__ = ["Cell", "kit", "Model", "Rng", "fbm", "mat"]
