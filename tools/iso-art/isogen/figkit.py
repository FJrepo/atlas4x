"""Figure kit: the neutral palette, the accent material, a chunky low-poly person and the props and vehicles.

Conventions (as in tools/landmarks/lmgen/kit.py): Blender units, +Z up, a figure stands on z = 0 at the origin.
A person is modelled facing -Y (its local +X ends up on the right of the picture). The whole
figure is then turned on its root (`FACING_DEG`) so its front catches some of the north-west key light. An adult
is about 1.8 units tall; heads are large (toy proportions) so the figures still read at 18 px.

Colours: every part is one of the neutral tones (`LIGHT`, `MID`, `DARK`, `METAL`, `WOOD`, `GLASS`) or the accent
material `ACC`. Accent parts are rendered in a neutral grey and recoloured in post-processing (and by the web
app), so `ACC` marks the parts that carry the category colour: the garment of a person, the body of a vehicle.
"""

from __future__ import annotations

import math

import bmesh
import bpy
from mathutils import Matrix, Vector

from lmgen import kit

# Neutral base tones (sRGB). Cool greys with a slight warmth in the props; no skin tones, no real-world liveries.
LIGHT = "#e4e8ed"  # heads, hands, light parts (walls, fuselage)
MID = "#aab4c0"  # neutral clothing, luggage, roofs of neutral objects
DARK = "#6a768a"  # trousers, hair, shoes, wheels, handles
METAL = "#8b96a4"  # tool heads, rims
WOOD = "#b9aa93"  # handles, straw hat, cardboard (a muted warm neutral)
GLASS = "#3d4859"  # windows
PAGE = "#f3f1ea"  # book pages
ACCENT_GREY = "#8e8e8e"  # the accent material as rendered (recoloured later)

FACING_DEG = -55.0  # person root turn: front from -Y towards the west-south-west (partly in the key light)
VEHICLE_DEG = -40.0  # vehicles: long axis close to the camera's right axis (seen side-on, a little from the front)


class Fig:
    """One figure: a kit.Model plus the bookkeeping of which objects carry the accent."""

    def __init__(self, name: str):
        kit.reset_materials()
        self.M = kit.Model(name)
        self.root = self.M.root
        self.acc = kit.mat(ACCENT_GREY, rough=0.8, spec=0.2)
        self.models = [self.M]

    def m(self, colour: str):
        return self.acc if colour == "ACC" else kit.mat(colour, rough=0.85, spec=0.2)

    def sub(self, name: str) -> kit.Model:
        """A second model with its own root (e.g. the book stack under a person, which is not scaled)."""
        M = kit.Model(f"{self.M.name}-{name}")
        self.models.append(M)
        return M

    def accent_objects(self) -> list:
        return [ob for ob in bpy.context.scene.objects
                if ob.type == "MESH" and ob.data.materials and ob.data.materials[0] == self.acc]


# ---------------------------------------------------------------------------------------------------------------
# Generic shapes


def place(ob, loc=None, rot=None, scale=None):
    if loc is not None:
        ob.location = loc
    if rot is not None:
        ob.rotation_euler = tuple(math.radians(a) for a in rot)
    if scale is not None:
        ob.scale = scale
    return ob


def cbox(M: kit.Model, size, loc, m, rot=(0, 0, 0)):
    """Box centred on `loc` (not base-centred), rotated by `rot` degrees (XYZ euler)."""
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    for v in bm.verts:
        v.co = Vector((v.co.x * size[0], v.co.y * size[1], v.co.z * size[2]))
    return place(M.add(bm, m, name="cbox"), loc, rot)


def ball(M: kit.Model, r, centre, m, sub=2, scale=(1, 1, 1)):
    bm = bmesh.new()
    bmesh.ops.create_icosphere(bm, subdivisions=sub, radius=r)
    return place(M.add(bm, m, name="ball"), centre, None, scale)


def tube(M: kit.Model, p1, p2, r, m, n=8, r2=None):
    """Cylinder (or frustum with `r2`) from p1 to p2 in the model's local coordinates."""
    p1, p2 = Vector(p1), Vector(p2)
    d = p2 - p1
    bm = bmesh.new()
    bmesh.ops.create_cone(bm, cap_ends=True, cap_tris=False, segments=n, radius1=r,
                          radius2=r if r2 is None else r2, depth=d.length,
                          matrix=Matrix.Translation((0, 0, d.length / 2)))
    rot = Vector((0, 0, 1)).rotation_difference(d.normalized()).to_matrix().to_4x4()
    bmesh.ops.transform(bm, matrix=rot, verts=bm.verts)
    return M.add(bm, m, tuple(p1), 0.0, "tube")


def lathe_x(M: kit.Model, profile, m, loc=(0, 0, 0), n=12, rot=(0, 0, 0)):
    """Surface of revolution around the local X axis from (radius, x) pairs (fuselages)."""
    ob = M.lathe([(r, x) for r, x in profile], (0, 0, 0), m, n)
    return place(ob, loc, (rot[0], rot[1] + 90.0, rot[2]))


def disc_y(M: kit.Model, r, thickness, centre, m, n=16):
    """Disc in the XZ plane (wheels seen from the side), axis along local Y."""
    c = Vector(centre)
    return tube(M, c - Vector((0, thickness / 2, 0)), c + Vector((0, thickness / 2, 0)), r, m, n=n)


# ---------------------------------------------------------------------------------------------------------------
# The person


class Person:
    """A chunky toy-like person. Coordinates are local to the person (before the root turn and scale).

    Joints are exposed (`hand_l`, `hand_r`, `head_top`, `back`, …) so props can be attached."""

    def __init__(self, F: Fig, *, scale=1.0, head_r=0.245, shoulder=0.25, slim=1.0, hair="short", hair_colour=DARK,
                 torso="ACC", legs=DARK, lean=0.0, hand_l=None, hand_r=None, elbow_l=None, elbow_r=None,
                 gown=False, lift=0.0):
        self.F = F
        M = F.M
        self.M = M
        F.root.scale = (scale, scale, scale)
        F.root.rotation_euler = (math.radians(lean), 0.0, math.radians(FACING_DEG))
        F.root.location = (0.0, 0.0, lift)
        mt = F.m(torso)
        ml = F.m(legs)
        skin = F.m(LIGHT)
        w = slim
        # feet and legs (short legs, toy proportions)
        for sx in (-1, 1):
            cbox(M, (0.13 * w, 0.23, 0.08), (sx * 0.10 * w, -0.035, 0.04), F.m(DARK))
            tube(M, (sx * 0.10 * w, 0.0, 0.06), (sx * 0.10 * w, 0.0, 0.64), 0.09 * w, ml)
        cbox(M, (0.36 * w, 0.24, 0.14), (0, 0, 0.60), ml)
        # torso: a flattened 8-sided lathe, wider at the shoulders
        if gown:
            prof = [(0.29, 0.22), (0.26, 0.52), (0.23 * w, 0.76), (0.26 * w, 1.07), (0.22 * w, 1.20), (0.09, 1.25)]
        else:
            prof = [(0.19 * w, 0.56), (0.21 * w, 0.76), (0.26 * w, 1.07), (0.22 * w, 1.20), (0.09, 1.25)]
        torso_ob = M.lathe(prof, (0, 0, 0), mt, n=8)
        torso_ob.scale = (1.0, 0.70, 1.0)
        tube(M, (0, 0, 1.19), (0, 0, 1.29), 0.068, skin, n=8)
        # head
        self.head_c = Vector((0.0, -0.01, 1.29 + head_r * 0.90))
        ball(M, head_r, self.head_c, skin, sub=2)
        self.head_r = head_r
        self.head_top = self.head_c + Vector((0, 0, head_r))
        self.back = Vector((0.0, 0.18, 0.92))
        self.chest_y = -0.70 * 0.26 * w  # front of the torso at shoulder height
        # arms: shoulder -> elbow -> hand, sleeves in the torso material, round hands
        sh = shoulder * w
        self.shoulder_l, self.shoulder_r = Vector((-sh, 0.0, 1.13)), Vector((sh, 0.0, 1.13))
        self.hand_l = Vector(hand_l or (-sh - 0.06, -0.02, 0.68))
        self.hand_r = Vector(hand_r or (sh + 0.06, -0.02, 0.68))
        el = Vector(elbow_l) if elbow_l else (self.shoulder_l + self.hand_l) / 2 + Vector((-0.02, 0.02, 0))
        er = Vector(elbow_r) if elbow_r else (self.shoulder_r + self.hand_r) / 2 + Vector((0.02, 0.02, 0))
        for s, e, h in ((self.shoulder_l, el, self.hand_l), (self.shoulder_r, er, self.hand_r)):
            ball(M, 0.082 * w, s, mt, sub=1)
            tube(M, s, e, 0.076 * w, mt)
            ball(M, 0.072 * w, e, mt, sub=1)
            tube(M, e, h, 0.068 * w, mt)
            ball(M, 0.074, h, skin, sub=1)
        self.hair(hair, hair_colour)

    def hair(self, style, colour):
        if style is None:
            return
        M, F, c, r = self.M, self.F, self.head_c, self.head_r
        mh = F.m(colour)
        if style in ("short", "bun", "ponytail", "bob", "pigtails"):
            # a cap of hair over the top and back of the head
            ball(M, r * 1.07, c + Vector((0, 0.035, 0.07)), mh, sub=2, scale=(1.0, 1.0, 0.74))
        if style == "bob":
            ball(M, r * 1.0, c + Vector((0, 0.05, -0.06)), mh, sub=2, scale=(1.08, 0.95, 0.9))
        if style == "bun":
            ball(M, r * 0.42, c + Vector((0, 0.13, 0.17)), mh, sub=1)
        if style == "ponytail":
            ball(M, r * 0.32, c + Vector((0, 0.21, 0.02)), mh, sub=1)
            tube(M, c + Vector((0, 0.24, 0.0)), c + Vector((0, 0.27, -0.24)), r * 0.2, mh, n=6, r2=r * 0.1)
        if style == "pigtails":
            for sx in (-1, 1):
                ball(M, r * 0.3, c + Vector((sx * r * 1.0, 0.06, -0.02)), mh, sub=1)
        if style == "grey":
            ball(M, r * 1.05, c + Vector((0, 0.05, -0.02)), mh, sub=2, scale=(1.02, 0.95, 0.72))


# ---------------------------------------------------------------------------------------------------------------
# Headwear


def brim_hat(P: Person, colour=WOOD):
    F, M, t = P.F, P.M, P.head_top
    m = F.m(colour)
    tube(M, t + Vector((0, 0.01, -0.10)), t + Vector((0, 0.01, -0.08)), P.head_r * 1.75, m, n=12)
    tube(M, t + Vector((0, 0.01, -0.09)), t + Vector((0, 0.01, 0.05)), P.head_r * 0.9, m, n=10, r2=P.head_r * 0.8)


def flat_cap(P: Person, colour=DARK):
    F, M, c, r = P.F, P.M, P.head_c, P.head_r
    m = F.m(colour)
    ball(M, r * 1.08, c + Vector((0, 0.02, 0.05)), m, sub=2, scale=(1.02, 1.05, 0.62))
    cbox(M, (r * 1.3, r * 0.75, 0.035), c + Vector((0, -r * 1.0, r * 0.52)), m, rot=(-12, 0, 0))


def hard_hat(P: Person, colour=LIGHT):
    F, M, c, r = P.F, P.M, P.head_c, P.head_r
    m = F.m(colour)
    M.lathe([(r * 1.32, 0.0), (r * 1.32, 0.02), (r * 1.1, 0.03), (r * 1.06, 0.10), (r * 0.85, 0.22),
             (r * 0.45, 0.29), (0.0, 0.31)], tuple(c + Vector((0, 0.0, r * 0.25))), m, n=12)


def mortarboard(P: Person):
    F, M, c, r = P.F, P.M, P.head_c, P.head_r
    dark = F.m(DARK)
    ball(M, r * 1.05, c + Vector((0, 0.02, 0.04)), dark, sub=2, scale=(1.0, 1.0, 0.72))
    top = c + Vector((0, 0.0, r * 0.88))
    cbox(M, (r * 2.1, r * 2.1, 0.04), top, dark, rot=(0, 0, 45))
    # tassel hanging over the front-left corner
    tube(M, top + Vector((0, 0, 0.02)), top + Vector((-r * 1.1, -r * 0.6, -0.01)), 0.012, F.m(WOOD), n=4)
    tube(M, top + Vector((-r * 1.1, -r * 0.6, -0.01)), top + Vector((-r * 1.15, -r * 0.62, -0.17)), 0.02,
         F.m(WOOD), n=5)


# ---------------------------------------------------------------------------------------------------------------
# Props held by a person


def pitchfork(P: Person):
    F, M, h = P.F, P.M, P.hand_r
    wood, metal = F.m(WOOD), F.m(METAL)
    base = Vector((h.x + 0.02, h.y - 0.02, 0.02))
    top = Vector((h.x + 0.04, h.y - 0.04, 1.62))
    tube(M, base, top, 0.026, wood, n=6)
    cross_z = top.z
    tube(M, top + Vector((-0.12, 0, 0)), top + Vector((0.12, 0, 0)), 0.024, metal, n=6)
    for dx in (-0.11, 0.0, 0.11):
        tube(M, Vector((top.x + dx, top.y, cross_z)), Vector((top.x + dx, top.y, cross_z + 0.26)), 0.018, metal, n=5,
             r2=0.008)


def shovel(P: Person):
    F, M, h = P.F, P.M, P.hand_r
    wood, metal = F.m(WOOD), F.m(METAL)
    top = Vector((h.x + 0.03, h.y - 0.02, 1.22))
    blade = Vector((h.x + 0.06, h.y + 0.08, 0.26))
    tube(M, blade, top, 0.026, wood, n=6)
    cbox(M, (0.16, 0.05, 0.08), top + Vector((0, 0, 0.03)), wood)  # D-grip
    M.slab_xz([(-0.12, 0.0), (0.12, 0.0), (0.13, 0.22), (-0.13, 0.22)], 0.035,
              (blade.x, blade.y, 0.02), metal, rot_z=0.0)


def gear(P: Person):
    """A large cog wheel held in front of the chest with both hands."""
    F, M = P.F, P.M
    metal, dark = F.m(METAL), F.m(DARK)
    n, r0, r1 = 8, 0.27, 0.36
    pts = []
    for i in range(n * 4):
        a = 2 * math.pi * (i + 0.5) / (n * 4)
        r = r1 if (i % 4) in (1, 2) else r0
        pts.append((r * math.cos(a), r * math.sin(a)))
    cz = 0.90
    M.slab_xz([(x, z + cz) for x, z in pts], 0.10, (0, -0.28, 0), metal)
    tube(M, (0, -0.33, cz), (0, -0.345, cz), 0.10, dark, n=10)


def parcel(P: Person):
    F, M = P.F, P.M
    cbox(M, (0.50, 0.38, 0.38), (0.0, -0.31, 0.86), F.m(WOOD))
    cbox(M, (0.51, 0.07, 0.385), (0.0, -0.31, 0.86), F.m(LIGHT))  # tape band


def tray(P: Person):
    F, M, h = P.F, P.M, P.hand_r
    light, metal = F.m(LIGHT), F.m(METAL)
    t = Vector((h.x + 0.02, h.y - 0.02, h.z + 0.07))
    tube(M, t, t + Vector((0, 0, 0.03)), 0.24, metal, n=14)
    tube(M, t + Vector((-0.08, 0.02, 0.03)), t + Vector((-0.08, 0.02, 0.15)), 0.05, light, n=10, r2=0.06)
    # a stemmed glass
    g = t + Vector((0.09, -0.04, 0.03))
    tube(M, g, g + Vector((0, 0, 0.09)), 0.012, light, n=5)
    tube(M, g + Vector((0, 0, 0.09)), g + Vector((0, 0, 0.19)), 0.03, light, n=8, r2=0.05)


def towel(P: Person):
    F, M, h = P.F, P.M, P.hand_l
    cbox(M, (0.06, 0.13, 0.28), h + Vector((-0.02, -0.02, -0.12)), F.m(LIGHT))


def bow_tie(P: Person):
    F, M = P.F, P.M
    d = F.m(DARK)
    c = Vector((0.0, P.chest_y + 0.005, 1.16))
    for sx in (-1, 1):
        M.slab_xz([(0, 0), (sx * 0.10, -0.05), (sx * 0.10, 0.05)], 0.04, tuple(c), d)


def neck_tie(P: Person):
    F, M = P.F, P.M
    M.slab_xz([(-0.04, 1.19), (0.04, 1.19), (0.06, 0.84), (0.0, 0.76), (-0.06, 0.84)], 0.04, (0, P.chest_y + 0.01, 0),
              F.m(DARK))


def headphones(P: Person):
    F, M, c, r = P.F, P.M, P.head_c, P.head_r
    m = F.m(LIGHT)  # light headphones: dark ones vanish against dark hair
    M.torus(r * 1.08, 0.036, tuple(c + Vector((0, 0.01, 0.0))), m, n_major=20, n_minor=5, axis=(0, 1, 0))
    for sx in (-1, 1):
        tube(M, c + Vector((sx * r * 0.92, 0.0, -0.02)), c + Vector((sx * r * 1.26, 0.0, -0.02)), 0.12, m, n=10)


def phone(P: Person):
    F, M, h = P.F, P.M, P.hand_l
    cbox(M, (0.10, 0.03, 0.17), h + Vector((0.0, -0.06, 0.06)), F.m(GLASS), rot=(-30, 0, 0))


def shoulder_bag(P: Person):
    """A bag on a strap across the chest, hanging at the right hip."""
    F, M = P.F, P.M
    d, mid = F.m(DARK), F.m(MID)
    cy = P.chest_y - 0.01
    tube(M, (-0.20, cy * 0.6, 1.14), (0.22, cy, 0.66), 0.03, d, n=5)
    tube(M, (-0.20, 0.13, 1.14), (0.24, 0.13, 0.70), 0.03, d, n=5)
    cbox(M, (0.12, 0.34, 0.28), (0.33, 0.0, 0.58), mid)
    cbox(M, (0.125, 0.30, 0.11), (0.33, -0.01, 0.66), d)


def briefcase(P: Person):
    F, M, h = P.F, P.M, P.hand_r
    d = F.m(DARK)
    c = Vector((h.x + 0.03, h.y - 0.02, h.z - 0.22))
    cbox(M, (0.10, 0.40, 0.28), c, d)
    tube(M, c + Vector((0, -0.07, 0.14)), c + Vector((0, 0.07, 0.14)), 0.02, d, n=5)


def open_book(P: Person):
    """An open book held in front of the chest."""
    F, M = P.F, P.M
    page, cover = F.m(PAGE), F.m(MID)
    c = Vector((0.0, -0.35, 0.92))
    for sx in (-1, 1):
        cbox(M, (0.25, 0.03, 0.34), c + Vector((sx * 0.12, 0.0, 0.0)), cover, rot=(-25, 0, sx * -12))
        cbox(M, (0.23, 0.03, 0.32), c + Vector((sx * 0.115, -0.02, 0.005)), page, rot=(-25, 0, sx * -12))


def backpack(P: Person, colour=MID, big=False):
    F, M, b = P.F, P.M, P.back
    m = F.m(colour)
    s = 1.25 if big else 1.0
    cbox(M, (0.34 * s, 0.18 * s, 0.40 * s), b + Vector((0, 0.08 * s, 0.02)), m)
    cbox(M, (0.28 * s, 0.07, 0.16 * s), b + Vector((0, 0.19 * s, -0.08)), m)
    for sx in (-1, 1):
        tube(M, b + Vector((sx * 0.12, -0.05, 0.2)), b + Vector((sx * 0.13, -0.02, -0.16)), 0.022, F.m(DARK), n=5)


def wrench(P: Person):
    F, M, h = P.F, P.M, P.hand_r
    metal = F.m(METAL)
    a, b = h + Vector((0.0, -0.02, -0.12)), h + Vector((0.02, -0.04, 0.34))
    tube(M, a, b, 0.032, metal, n=6)
    # open-ended jaw: a C-shaped slab at the top end
    jaw = []
    for i in range(9):
        t = math.radians(-50 + 280 * i / 8)
        jaw.append((0.10 * math.cos(t + math.pi / 2), 0.10 * math.sin(t + math.pi / 2)))
    for i in range(8, -1, -1):
        t = math.radians(-50 + 280 * i / 8)
        jaw.append((0.05 * math.cos(t + math.pi / 2), 0.05 * math.sin(t + math.pi / 2)))
    M.slab_xz([(x, z) for x, z in jaw], 0.045, (b.x, b.y, b.z + 0.06), metal)


def folder(P: Person):
    """A ring binder held against the chest by the left arm."""
    F, M, h = P.F, P.M, P.hand_l
    cbox(M, (0.06, 0.34, 0.42), h + Vector((-0.02, -0.04, 0.18)), F.m(MID), rot=(0, -8, 0))
    cbox(M, (0.065, 0.3, 0.38), h + Vector((-0.005, -0.04, 0.185)), F.m(PAGE), rot=(0, -8, 0))


def scroll(P: Person, hand="r"):
    F, M = P.F, P.M
    h = P.hand_r if hand == "r" else P.hand_l
    a, b = h + Vector((-0.04, -0.04, -0.04)), h + Vector((0.05, -0.02, 0.36))
    tube(M, a, b, 0.055, F.m(PAGE), n=10)
    mid = (a + b) / 2 + (b - a) * 0.08
    tube(M, mid - (b - a).normalized() * 0.025, mid + (b - a).normalized() * 0.025, 0.06, F.m(DARK), n=10)


def walking_stick(P: Person):
    F, M, h = P.F, P.M, P.hand_r
    w = F.m(WOOD)
    tube(M, Vector((h.x + 0.06, h.y + 0.02, 0.0)), h + Vector((0.01, 0, 0.0)), 0.038, w, n=6)
    tube(M, h + Vector((-0.08, 0.0, 0.05)), h + Vector((0.04, 0, 0.05)), 0.04, w, n=6)


def suitcase(P: Person, size="m"):
    """Luggage at the person's right hand: 's' cabin trolley, 'm' suitcase carried by the handle, 'l' large
    trolley (handle extended)."""
    F, M, h = P.F, P.M, P.hand_r
    body, dark = F.m(MID), F.m(DARK)
    if size == "m":
        c = Vector((h.x + 0.09, h.y + 0.04, h.z - 0.29))
        cbox(M, (0.18, 0.60, 0.42), c, body)
        for dy in (-0.22, 0.22):  # straps
            cbox(M, (0.185, 0.05, 0.425), c + Vector((0, dy, 0)), dark)
        tube(M, c + Vector((0, -0.08, 0.21)), c + Vector((0, 0.08, 0.21)), 0.028, dark, n=5)
        tube(M, c + Vector((0, -0.08, 0.21)), c + Vector((0, -0.08, 0.27)), 0.024, dark, n=5)
        tube(M, c + Vector((0, 0.08, 0.21)), c + Vector((0, 0.08, 0.27)), 0.024, dark, n=5)
        return
    if size == "s":
        sx, sy, sz, off = 0.19, 0.32, 0.46, 0.13
    else:
        sx, sy, sz, off = 0.28, 0.50, 0.66, 0.22
    base = Vector((h.x + off, h.y + 0.16, 0.05))
    cbox(M, (sx, sy, sz), base + Vector((0, 0, sz / 2)), body)
    for dz in (0.25, 0.5, 0.75):  # ribs
        cbox(M, (sx + 0.006, sy + 0.006, 0.025), base + Vector((0, 0, sz * dz)), F.m(METAL))
    for dy in (-sy * 0.35, sy * 0.35):  # wheels
        disc_y(M, 0.045, 0.03, base + Vector((sx * 0.3, dy, 0.0)) + Vector((0, 0, 0.0)), dark, n=10)
    top = base + Vector((0, 0, sz))
    for dy in (-0.06, 0.06):
        tube(M, top + Vector((0, dy, 0)), Vector((h.x + 0.01, h.y + dy * 0.4, h.z + 0.02)), 0.016, dark, n=5)
    tube(M, Vector((h.x + 0.01, h.y - 0.05, h.z + 0.02)), Vector((h.x + 0.01, h.y + 0.05, h.z + 0.02)), 0.024, dark,
         n=5)


def book_stack(F: Fig, n: int) -> float:
    """A stack of n books under the person (education level); returns its height."""
    M = F.sub("books")
    M.root.location = (0.04, 0.07, 0.0)  # a little back, so the front corners stay inside the frame
    tones = (MID, LIGHT, DARK, WOOD, MID)
    z = 0.0
    th = 0.045
    for i in range(n):
        w, d = 0.62 - 0.03 * (i % 2), 0.44 - 0.02 * ((i + 1) % 3)
        rz = FACING_DEG + (6.0 if i % 2 else -4.0)
        M.box(w, d, th, (0.0, 0.0, z), F.m(tones[i % len(tones)]), rot_z=rz)
        M.box(w - 0.05, d + 0.012, th * 0.6, (0.035 if i % 2 else -0.035, 0.0, z + th * 0.2), F.m(PAGE), rot_z=rz)
        z += th
    return z


# ---------------------------------------------------------------------------------------------------------------
# Objects (commute)


def house(F: Fig):
    M = F.M
    F.root.rotation_euler = (0, 0, math.radians(-30))
    F.root.location = (0.24, 0.24, 0.0)  # a little back, so its front corner stays inside the frame
    light, dark, mid = F.m(LIGHT), F.m(GLASS), F.m(MID)
    M.box(0.92, 0.80, 0.62, (0, 0, 0), light)
    M.gable(0.92, 0.80, 0.44, (0, 0, 0.62), F.acc, rot_z=0.0, overhang=0.06)
    M.box(0.12, 0.12, 0.32, (0.24, 0.12, 0.78), mid)
    # door and windows on the front (-Y) face
    cbox(M, (0.18, 0.03, 0.34), (-0.18, -0.405, 0.17), F.m(DARK))
    for x in (0.12, 0.32):
        cbox(M, (0.15, 0.03, 0.15), (x, -0.405, 0.40), dark)
    # windows on the west (-X) face
    cbox(M, (0.03, 0.18, 0.16), (-0.465, 0.10, 0.40), dark)
    cbox(M, (0.03, 0.18, 0.16), (-0.465, -0.18, 0.40), dark)


def bicycle(F: Fig):
    M = F.M
    F.root.rotation_euler = (0, 0, math.radians(VEHICLE_DEG + 180.0))
    dark, metal = F.m(DARK), F.m(METAL)
    r, z = 0.34, 0.36
    for x in (-0.52, 0.52):
        M.torus(r, 0.04, (x, 0.0, z), dark, n_major=24, n_minor=6, axis=(0, 1, 0))
        M.torus(r * 0.86, 0.012, (x, 0.0, z), metal, n_major=20, n_minor=4, axis=(0, 1, 0))
        tube(M, (x, -0.03, z), (x, 0.03, z), 0.05, metal, n=8)
    rear, front = Vector((-0.52, 0, z)), Vector((0.52, 0, z))
    crank = Vector((-0.04, 0, z - 0.02))
    seat = Vector((-0.20, 0, z + 0.48))
    head = Vector((0.36, 0, z + 0.50))
    for a, b in ((rear, crank), (rear, seat), (crank, seat), (crank, head), (seat + Vector((0.03, 0, -0.05)), head),
                 (head, front)):
        tube(M, a, b, 0.04, F.acc, n=6)
    cbox(M, (0.24, 0.10, 0.06), seat + Vector((-0.02, 0, 0.06)), dark)
    tube(M, head, head + Vector((-0.02, 0, 0.14)), 0.03, dark, n=6)
    tube(M, head + Vector((-0.02, -0.2, 0.14)), head + Vector((-0.02, 0.2, 0.14)), 0.03, dark, n=6)
    tube(M, crank + Vector((0, -0.12, 0)), crank + Vector((0, 0.12, 0)), 0.05, dark, n=8)
    cbox(M, (0.10, 0.05, 0.03), crank + Vector((0.07, -0.14, -0.06)), dark)


def car(F: Fig):
    M = F.M
    F.root.rotation_euler = (0, 0, math.radians(VEHICLE_DEG + 180.0))
    F.root.location = (0.2, 0.2, 0.0)  # set back, so the near wheels stay inside the frame
    glass, dark, light = F.m(GLASS), F.m(DARK), F.m(LIGHT)
    L, W = 1.42, 0.70
    # lower body with sloped bonnet: an XZ outline extruded along Y
    body = [(-L / 2, 0.14), (L / 2, 0.14), (L / 2, 0.36), (L / 2 - 0.08, 0.46), (0.18, 0.50), (-L / 2 + 0.04, 0.52),
            (-L / 2, 0.46)]
    M.slab_xz(body, W, (0, 0, 0), F.acc)
    # cabin: glass with an accent roof
    cab = [(-0.56, 0.50), (0.22, 0.50), (0.04, 0.80), (-0.50, 0.80)]
    M.slab_xz(cab, W - 0.08, (0, 0, 0), glass)
    M.slab_xz([(-0.52, 0.79), (0.06, 0.79), (0.04, 0.84), (-0.50, 0.84)], W - 0.06, (0, 0, 0), F.acc)
    # wheels
    for x in (-0.44, 0.44):
        for y in (-W / 2 + 0.06, W / 2 - 0.06):
            disc_y(M, 0.16, 0.12, (x, y, 0.16), dark, n=14)
            disc_y(M, 0.08, 0.13, (x, y, 0.16), F.m(METAL), n=10)
    for y in (-0.22, 0.22):  # head lights
        cbox(M, (0.03, 0.12, 0.06), (L / 2 + 0.005, y, 0.38), light)
    cbox(M, (0.06, W + 0.01, 0.06), (L / 2 - 0.02, 0, 0.17), dark)  # bumpers
    cbox(M, (0.06, W + 0.01, 0.06), (-L / 2 + 0.02, 0, 0.17), dark)


def train(F: Fig):
    M = F.M
    F.root.rotation_euler = (0, 0, math.radians(VEHICLE_DEG + 180.0))
    F.root.location = (0.12, 0.12, 0.0)
    light, glass, dark, mid = F.m(LIGHT), F.m(GLASS), F.m(DARK), F.m(MID)
    L, W, z0 = 2.2, 0.56, 0.16
    x0, x1 = -L / 2, L / 2
    # body with a sloped, rounded cab at the front (+X)
    prof = [(x0, z0), (x1 - 0.06, z0), (x1, z0 + 0.10), (x1, z0 + 0.30), (x1 - 0.22, z0 + 0.62), (x0, z0 + 0.62)]
    M.slab_xz(prof, W, (0, 0, 0), light)
    M.slab_xz([(x0, z0 + 0.62), (x1 - 0.22, z0 + 0.62), (x1 - 0.30, z0 + 0.68), (x0, z0 + 0.68)], W - 0.08, (0, 0, 0),
              mid)
    # accent band below the windows, and the windscreen
    M.slab_xz([(x0 - 0.002, z0 + 0.14), (x1 + 0.002, z0 + 0.14), (x1 + 0.002, z0 + 0.26), (x0 - 0.002, z0 + 0.26)],
              W + 0.012, (0, 0, 0), F.acc)
    M.slab_xz([(x1 - 0.03, z0 + 0.34), (x1 + 0.004, z0 + 0.34), (x1 - 0.18, z0 + 0.58), (x1 - 0.24, z0 + 0.58)],
              W - 0.10, (0, 0, 0), glass)
    # side windows (both sides) and a door
    for y in (-W / 2 - 0.004, W / 2 + 0.004):
        for i in range(5):
            x = x0 + 0.20 + i * 0.32
            if i == 2:
                cbox(M, (0.16, 0.012, 0.44), (x, y, z0 + 0.30), glass)
            else:
                cbox(M, (0.22, 0.012, 0.18), (x, y, z0 + 0.44), glass)
    cbox(M, (0.10, 0.012, 0.18), (x1 - 0.30, -W / 2 - 0.004, z0 + 0.44), glass)
    # bogies and wheels
    for xb in (x0 + 0.38, x1 - 0.42):
        cbox(M, (0.46, W - 0.12, 0.10), (xb, 0, z0 - 0.02), dark)
        for dx in (-0.14, 0.14):
            for y in (-W / 2 + 0.08, W / 2 - 0.08):
                disc_y(M, 0.08, 0.05, (xb + dx, y, 0.09), dark, n=10)
    # pantograph
    tube(M, (0.10, 0, z0 + 0.68), (0.28, 0, z0 + 0.84), 0.015, dark, n=4)
    tube(M, (0.28, 0, z0 + 0.84), (0.12, 0, z0 + 0.92), 0.015, dark, n=4)
    tube(M, (0.12, -0.14, z0 + 0.92), (0.12, 0.14, z0 + 0.92), 0.018, dark, n=4)


def plane(F: Fig):
    M = F.M
    F.root.rotation_euler = (0, math.radians(-7), math.radians(VEHICLE_DEG + 180.0))
    F.root.location = (0.0, 0.0, 0.72)
    light, glass, mid = F.m(LIGHT), F.m(GLASS), F.m(MID)
    # fuselage along +X (nose at +X)
    prof = [(0.0, -1.0), (0.06, -0.98), (0.12, -0.82), (0.16, -0.55), (0.17, 0.0), (0.17, 0.62), (0.15, 0.80),
            (0.10, 0.92), (0.04, 0.98), (0.0, 1.0)]
    lathe_x(M, prof, light, (0, 0, 0), n=12)
    # wings (swept, thin) and engines
    wing = [(0.20, -0.06), (0.06, -0.06), (-0.26, -0.92), (-0.12, -0.92)]
    for sy in (-1, 1):
        outline = [(x, y * sy) for x, y in wing]
        if sy > 0:
            outline = list(reversed(outline))
        M.prism(outline, -0.03, 0.0, (0, 0, 0), mid)
        tube(M, (0.22, sy * 0.40, -0.10), (-0.06, sy * 0.40, -0.10), 0.07, F.acc, n=10)
    # tail fin (accent) and stabilisers
    M.slab_xz([(-0.62, 0.10), (-0.94, 0.10), (-1.02, 0.52), (-0.88, 0.52)], 0.04, (0, 0, 0), F.acc)
    stab = [(-0.70, -0.02), (-0.84, -0.02), (-0.98, -0.34), (-0.90, -0.34)]
    for sy in (-1, 1):
        outline = [(x, y * sy) for x, y in stab]
        if sy > 0:
            outline = list(reversed(outline))
        M.prism(outline, 0.02, 0.045, (0, 0, 0), mid)
    # cheat line of windows and the cockpit
    for sy in (-1, 1):
        for i in range(9):
            cbox(M, (0.05, 0.02, 0.04), (0.50 - i * 0.12, sy * 0.165, 0.05), glass)
    cbox(M, (0.10, 0.18, 0.05), (0.84, 0.0, 0.07), glass, rot=(0, -25, 0))
