"""Modelling kit: deterministic low-poly primitives, procedural materials and seeded noise.

Every model is built from these helpers only (no imported meshes, textures or HDRIs). All geometry is created
with bmesh in a fixed order, and all randomness comes from `Rng` / `noise2` with explicit seeds, so the same
script gives the same scene on every run.

Conventions: Blender units, +X = east, +Y = north, +Z = up. A model stands on z = 0 around the origin and fits
roughly into x, y in [-1, 1]; the camera frames it automatically. `loc` is the centre of the object's base.
"""

from __future__ import annotations

import math

import bmesh
import bpy
from mathutils import Matrix, Vector

# ---------------------------------------------------------------------------------------------------------------
# Seeded randomness (no use of Python's salted hash() or of global random state)


class Rng:
    """Small deterministic PRNG (xorshift64*), independent of Python's `random` module state."""

    def __init__(self, seed: int):
        self.state = (seed * 0x9E3779B97F4A7C15 + 0x632BE59BD9B4E019) & 0xFFFFFFFFFFFFFFFF or 1

    def next_u64(self) -> int:
        x = self.state
        x ^= (x >> 12) & 0xFFFFFFFFFFFFFFFF
        x ^= (x << 25) & 0xFFFFFFFFFFFFFFFF
        x ^= (x >> 27) & 0xFFFFFFFFFFFFFFFF
        self.state = x
        return (x * 0x2545F4914F6CDD1D) & 0xFFFFFFFFFFFFFFFF

    def uniform(self, a: float = 0.0, b: float = 1.0) -> float:
        return a + (b - a) * (self.next_u64() >> 11) / float(1 << 53)


def _hash01(ix: int, iy: int, seed: int) -> float:
    h = (ix * 374761393 + iy * 668265263 + seed * 2147483647) & 0xFFFFFFFF
    h = ((h ^ (h >> 13)) * 1274126177) & 0xFFFFFFFF
    h ^= h >> 16
    return h / 4294967295.0


def noise2(x: float, y: float, seed: int = 0) -> float:
    """Smooth value noise in [0, 1]."""
    ix, iy = math.floor(x), math.floor(y)
    fx, fy = x - ix, y - iy
    ux, uy = fx * fx * (3 - 2 * fx), fy * fy * (3 - 2 * fy)
    a, b = _hash01(ix, iy, seed), _hash01(ix + 1, iy, seed)
    c, d = _hash01(ix, iy + 1, seed), _hash01(ix + 1, iy + 1, seed)
    return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy


def fbm(x: float, y: float, seed: int = 0, octaves: int = 3) -> float:
    """Fractal value noise, roughly in [-0.5, 0.5]."""
    total, amp, freq, norm = 0.0, 1.0, 1.0, 0.0
    for o in range(octaves):
        total += amp * (noise2(x * freq, y * freq, seed + 17 * o) - 0.5)
        norm += amp
        amp *= 0.5
        freq *= 2.0
    return total / norm


# ---------------------------------------------------------------------------------------------------------------
# Materials


def _srgb_to_linear(c: float) -> float:
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


def rgb(hex_colour: str) -> tuple[float, float, float, float]:
    h = hex_colour.lstrip("#")
    return tuple(_srgb_to_linear(int(h[i : i + 2], 16) / 255.0) for i in (0, 2, 4)) + (1.0,)


_MATERIALS: dict[str, bpy.types.Material] = {}


def reset_materials() -> None:
    _MATERIALS.clear()


def mat(hex_colour: str, rough: float = 0.85, spec: float = 0.25, emit: float = 0.0) -> bpy.types.Material:
    """A flat matte material of one sRGB colour (cached per colour/parameters)."""
    key = f"{hex_colour}|{rough}|{spec}|{emit}"
    if key in _MATERIALS:
        return _MATERIALS[key]
    m = bpy.data.materials.new(f"m{len(_MATERIALS):02d}_{hex_colour.lstrip('#')}")
    m.use_nodes = True
    bsdf = m.node_tree.nodes.get("Principled BSDF")
    bsdf.inputs["Base Color"].default_value = rgb(hex_colour)
    bsdf.inputs["Roughness"].default_value = rough
    bsdf.inputs["Specular IOR Level"].default_value = spec
    if emit > 0:
        bsdf.inputs["Emission Color"].default_value = rgb(hex_colour)
        bsdf.inputs["Emission Strength"].default_value = emit
    _MATERIALS[key] = m
    return m


def stripe_mat(name: str, colours: list[str], axis_u: str, axis_v: str, freq_v: float, zig_freq: float,
               zig_amp: float, rough: float = 0.7) -> bpy.types.Material:
    """Zig-zag (chevron) stripes in object space: bands along `axis_v` that zig-zag along `axis_u`.

    t = v * freq_v + |fract(u * zig_freq) - 0.5| * zig_amp; colour = colours[floor(fract(t) * n)].
    Used for the glazed-tile roof of the Stephansdom.
    """
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    nt = m.node_tree
    bsdf = nt.nodes.get("Principled BSDF")
    bsdf.inputs["Roughness"].default_value = rough
    bsdf.inputs["Specular IOR Level"].default_value = 0.3
    tc = nt.nodes.new("ShaderNodeTexCoord")
    sep = nt.nodes.new("ShaderNodeSeparateXYZ")
    nt.links.new(tc.outputs["Object"], sep.inputs[0])

    def math_node(op, a, b=None):
        n = nt.nodes.new("ShaderNodeMath")
        n.operation = op
        for i, val in enumerate((a, b)):
            if val is None:
                continue
            if isinstance(val, (int, float)):
                n.inputs[i].default_value = val
            else:
                nt.links.new(val, n.inputs[i])
        return n.outputs[0]

    u = sep.outputs[axis_u.upper()]
    v = sep.outputs[axis_v.upper()]
    tri = math_node("ABSOLUTE", math_node("SUBTRACT", math_node("FRACT", math_node("MULTIPLY", u, zig_freq)), 0.5))
    t = math_node("ADD", math_node("MULTIPLY", v, freq_v), math_node("MULTIPLY", tri, zig_amp))
    f = math_node("FRACT", t)
    ramp = nt.nodes.new("ShaderNodeValToRGB")
    ramp.color_ramp.interpolation = "CONSTANT"
    n = len(colours)
    els = ramp.color_ramp.elements
    while len(els) < n:
        els.new(0.5)
    for i, c in enumerate(colours):
        els[i].position = i / n
        els[i].color = rgb(c)
    nt.links.new(f, ramp.inputs["Fac"])
    nt.links.new(ramp.outputs["Color"], bsdf.inputs["Base Color"])
    return m


# ---------------------------------------------------------------------------------------------------------------
# Objects


class Model:
    """Collects the objects of one landmark under a root empty (rotation/scale of the whole model)."""

    def __init__(self, name: str):
        self.name = name
        self.root = bpy.data.objects.new(f"{name}_root", None)
        bpy.context.scene.collection.objects.link(self.root)
        self.count = 0

    def add(self, bm: bmesh.types.BMesh, materials, loc=(0, 0, 0), rot_z: float = 0.0, name: str = "part"):
        self.count += 1
        me = bpy.data.meshes.new(f"{self.name}_{self.count:03d}_{name}")
        bm.normal_update()
        bm.to_mesh(me)
        bm.free()
        if not isinstance(materials, (list, tuple)):
            materials = [materials]
        for m in materials:
            me.materials.append(m)
        ob = bpy.data.objects.new(me.name, me)
        bpy.context.scene.collection.objects.link(ob)
        ob.location = loc
        ob.rotation_euler = (0.0, 0.0, math.radians(rot_z))
        ob.parent = self.root
        return ob

    # -- primitives ------------------------------------------------------------------------------------------

    def box(self, sx, sy, sz, loc=(0, 0, 0), m=None, rot_z=0.0, taper: float = 1.0):
        """Box with its base centred on `loc`; `taper` < 1 shrinks the top face (battered walls, towers)."""
        bm = bmesh.new()
        bmesh.ops.create_cube(bm, size=1.0)
        for v in bm.verts:
            k = taper if v.co.z > 0 else 1.0
            v.co = Vector((v.co.x * sx * k, v.co.y * sy * k, (v.co.z + 0.5) * sz))
        return self.add(bm, m, loc, rot_z, "box")

    def cyl(self, r, h, loc=(0, 0, 0), m=None, n=12, r_top=None, rot_z=0.0):
        bm = bmesh.new()
        bmesh.ops.create_cone(bm, cap_ends=True, cap_tris=False, segments=n, radius1=r,
                              radius2=r if r_top is None else r_top, depth=h,
                              matrix=Matrix.Translation((0, 0, h / 2)))
        return self.add(bm, m, loc, rot_z, "cyl")

    def cone(self, r, h, loc=(0, 0, 0), m=None, n=12, rot_z=0.0):
        bm = bmesh.new()
        bmesh.ops.create_cone(bm, cap_ends=True, cap_tris=True, segments=n, radius1=r, radius2=0.0, depth=h,
                              matrix=Matrix.Translation((0, 0, h / 2)))
        return self.add(bm, m, loc, rot_z, "cone")

    def pyramid(self, sx, sy, h, loc=(0, 0, 0), m=None, rot_z=0.0):
        bm = bmesh.new()
        base = [bm.verts.new((x * sx / 2, y * sy / 2, 0)) for x, y in ((-1, -1), (1, -1), (1, 1), (-1, 1))]
        top = bm.verts.new((0, 0, h))
        bm.faces.new(list(reversed(base)))
        for i in range(4):
            bm.faces.new((base[i], base[(i + 1) % 4], top))
        return self.add(bm, m, loc, rot_z, "pyramid")

    def gable(self, sx, sy, h, loc=(0, 0, 0), m=None, rot_z=0.0, hip: float = 0.0, overhang: float = 0.0):
        """Pitched roof with the ridge along local X; `hip` (0..0.5) shortens the ridge for a hipped roof."""
        bm = bmesh.new()
        hx, hy = sx / 2 + overhang, sy / 2 + overhang
        rx = max(hx - hip * sx, 0.001)
        b = [bm.verts.new(p) for p in ((-hx, -hy, 0), (hx, -hy, 0), (hx, hy, 0), (-hx, hy, 0))]
        r0, r1 = bm.verts.new((-rx, 0, h)), bm.verts.new((rx, 0, h))
        bm.faces.new(list(reversed(b)))
        bm.faces.new((b[0], b[1], r1, r0))
        bm.faces.new((b[2], b[3], r0, r1))
        bm.faces.new((b[1], b[2], r1))
        bm.faces.new((b[3], b[0], r0))
        return self.add(bm, m, loc, rot_z, "gable")

    def lathe(self, profile, loc=(0, 0, 0), m=None, n=12, rot_z=0.0):
        """Surface of revolution from (radius, z) pairs, bottom to top; zero radius closes the ends."""
        bm = bmesh.new()
        rings = []
        for r, z in profile:
            if r <= 1e-6:
                rings.append([bm.verts.new((0, 0, z))])
            else:
                rings.append([bm.verts.new((r * math.cos(2 * math.pi * i / n), r * math.sin(2 * math.pi * i / n), z))
                              for i in range(n)])
        for a, b in zip(rings, rings[1:]):
            if len(a) == 1 and len(b) == 1:
                continue
            for i in range(n):
                j = (i + 1) % n
                if len(a) == 1:
                    bm.faces.new((a[0], b[i], b[j]))
                elif len(b) == 1:
                    bm.faces.new((a[i], a[j], b[0]))
                else:
                    bm.faces.new((a[i], a[j], b[j], b[i]))
        if len(rings[0]) > 1:
            bm.faces.new(list(reversed(rings[0])))
        if len(rings[-1]) > 1:
            bm.faces.new(rings[-1])
        return self.add(bm, m, loc, rot_z, "lathe")

    def onion(self, r, h, loc=(0, 0, 0), m=None, n=12):
        """Baroque onion dome with a small lantern spike, total height h."""
        prof = [(r * 0.85, 0.0), (r * 1.15, 0.22 * h), (r * 1.0, 0.42 * h), (r * 0.45, 0.58 * h),
                (r * 0.18, 0.66 * h), (r * 0.32, 0.74 * h), (r * 0.12, 0.84 * h), (0.0, h)]
        return self.lathe(prof, loc, m, n)

    def ico(self, r, loc=(0, 0, 0), m=None, sub: int = 1, squash: float = 1.0):
        bm = bmesh.new()
        bmesh.ops.create_icosphere(bm, subdivisions=sub, radius=r)
        for v in bm.verts:
            v.co.z = (v.co.z + r) * squash
        return self.add(bm, m, loc, 0.0, "ico")

    def torus(self, big_r, small_r, loc=(0, 0, 0), m=None, n_major=32, n_minor=6, axis=(0, 0, 1)):
        bm = bmesh.new()
        rings = []
        for i in range(n_major):
            a = 2 * math.pi * i / n_major
            c, s = math.cos(a), math.sin(a)
            ring = []
            for j in range(n_minor):
                b = 2 * math.pi * j / n_minor
                rr = big_r + small_r * math.cos(b)
                ring.append(bm.verts.new((rr * c, rr * s, small_r * math.sin(b))))
            rings.append(ring)
        for i in range(n_major):
            a, b = rings[i], rings[(i + 1) % n_major]
            for j in range(n_minor):
                k = (j + 1) % n_minor
                bm.faces.new((a[j], b[j], b[k], a[k]))
        rot = Vector((0, 0, 1)).rotation_difference(Vector(axis)).to_matrix().to_4x4()
        bmesh.ops.transform(bm, matrix=rot, verts=bm.verts)
        return self.add(bm, m, loc, 0.0, "torus")

    def rod(self, p1, p2, r, m=None, n=6):
        """Cylinder from p1 to p2 (world coordinates relative to the model root)."""
        p1, p2 = Vector(p1), Vector(p2)
        d = p2 - p1
        bm = bmesh.new()
        bmesh.ops.create_cone(bm, cap_ends=True, cap_tris=False, segments=n, radius1=r, radius2=r, depth=d.length,
                              matrix=Matrix.Translation((0, 0, d.length / 2)))
        rot = Vector((0, 0, 1)).rotation_difference(d.normalized()).to_matrix().to_4x4()
        bmesh.ops.transform(bm, matrix=rot, verts=bm.verts)
        return self.add(bm, m, tuple(p1), 0.0, "rod")

    def prism(self, outline, z0, z1, loc=(0, 0, 0), m=None, rot_z=0.0, scale_top: float = 1.0, m_top=None):
        """Extruded polygon (counter-clockwise (x, y) outline) from z0 to z1; the top may be scaled about its centre.

        With `m_top` the top face gets its own material (terraces, walls with a walkway)."""
        bm = bmesh.new()
        cx = sum(p[0] for p in outline) / len(outline)
        cy = sum(p[1] for p in outline) / len(outline)
        bot = [bm.verts.new((x, y, z0)) for x, y in outline]
        top = [bm.verts.new((cx + (x - cx) * scale_top, cy + (y - cy) * scale_top, z1)) for x, y in outline]
        bm.faces.new(list(reversed(bot)))
        ftop = bm.faces.new(top)
        if m_top is not None:
            ftop.material_index = 1
        n = len(outline)
        for i in range(n):
            j = (i + 1) % n
            bm.faces.new((bot[i], bot[j], top[j], top[i]))
        return self.add(bm, [m, m_top] if m_top is not None else m, loc, rot_z, "prism")

    def ribbon(self, path, width, z, m=None, widths=None):
        """Flat strip (rivers, roads) along a polyline of (x, y) points at height z."""
        bm = bmesh.new()
        left, right = [], []
        n = len(path)
        for i, (x, y) in enumerate(path):
            a = Vector(path[max(i - 1, 0)])
            b = Vector(path[min(i + 1, n - 1)])
            t = (b - a).normalized()
            nrm = Vector((-t.y, t.x))
            w = (widths[i] if widths else width) / 2
            left.append(bm.verts.new((x + nrm.x * w, y + nrm.y * w, z)))
            right.append(bm.verts.new((x - nrm.x * w, y - nrm.y * w, z)))
        for i in range(n - 1):
            bm.faces.new((right[i], right[i + 1], left[i + 1], left[i]))
        return self.add(bm, m, (0, 0, 0), 0.0, "ribbon")

    def arc_wall(self, radius, thickness, height, a0_deg, a1_deg, loc=(0, 0, 0), m=None, n=16, rot_z=0.0,
                 batter: float = 0.0):
        """Curved wall (arch dam, round terrace) on a circle around `loc`; `batter` thickens the base."""
        bm = bmesh.new()
        r_in, r_out = radius - thickness / 2, radius + thickness / 2
        rings = []
        for i in range(n + 1):
            a = math.radians(a0_deg + (a1_deg - a0_deg) * i / n)
            c, s = math.cos(a), math.sin(a)
            rings.append([bm.verts.new((r * c, r * s, z)) for r, z in
                          ((r_in, 0), (r_out + batter, 0), (r_out, height), (r_in, height))])
        for i in range(n):
            a, b = rings[i], rings[i + 1]
            for k in range(4):
                kk = (k + 1) % 4
                bm.faces.new((a[k], a[kk], b[kk], b[k]))
        bm.faces.new(list(reversed(rings[0])))
        bm.faces.new(rings[-1])
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
        return self.add(bm, m, loc, rot_z, "arc")

    def terrain(self, height, materials, pick, center=(0.0, 0.0), r_max: float = 2.0, rings: int = 22,
                segs: int = 72, min_h: float = 0.004):
        """Height-field island on a polar grid around `center`, so a summit at the centre stays a sharp vertex.

        For every direction the island's edge is found by marching outwards to where `height(x, y)` last exceeds
        `min_h`; the outermost ring sits on that contour at z = 0, which gives a smooth natural outline.
        `pick(cx, cy, cz, nz)` returns the material index of a face from its centre and normal z.
        """
        cx, cy = center
        edge = []
        steps = 160
        for j in range(segs):
            a = 2 * math.pi * j / segs
            ca, sa = math.cos(a), math.sin(a)
            last = 0.05
            for k in range(1, steps + 1):
                r = r_max * k / steps
                if height(cx + ca * r, cy + sa * r) > min_h:
                    last = r
            edge.append(min(last + r_max / steps, r_max))
        # light smoothing of the outline radius (removes single-sample notches)
        edge = [(edge[j - 1] + 2 * edge[j] + edge[(j + 1) % segs]) / 4 for j in range(segs)]
        bm = bmesh.new()
        centre = bm.verts.new((cx, cy, max(height(cx, cy), 0.0)))
        grid = []
        for i in range(1, rings + 1):
            t = i / rings
            ring = []
            for j in range(segs):
                a = 2 * math.pi * j / segs
                r = edge[j] * t
                x, y = cx + math.cos(a) * r, cy + math.sin(a) * r
                z = 0.0 if i == rings else max(height(x, y), 0.0)
                ring.append(bm.verts.new((x, y, z)))
            grid.append(ring)

        def face(vs):
            f = bm.faces.new(vs)
            f.normal_update()
            c = f.calc_center_median()
            f.material_index = pick(c.x, c.y, c.z, f.normal.z)

        for j in range(segs):
            face((centre, grid[0][j], grid[0][(j + 1) % segs]))
        for i in range(rings - 1):
            a, b = grid[i], grid[i + 1]
            for j in range(segs):
                k = (j + 1) % segs
                face((a[j], b[j], b[k]))
                face((a[j], b[k], a[k]))
        return self.add(bm, materials, (0, 0, 0), 0.0, "terrain")

    def strip(self, path, width, m=None, thickness: float = 0.0, name: str = "strip"):
        """Strip along a 3D polyline of (x, y, z) points (roads on a slope, a ski-jump in-run).

        The width is measured horizontally, across the path's direction in plan. With `thickness` > 0 the strip
        becomes a slab hanging below the path (sides and underside closed)."""
        bm = bmesh.new()
        n = len(path)
        top_l, top_r = [], []
        for i, (x, y, z) in enumerate(path):
            a = Vector(path[max(i - 1, 0)][:2])
            b = Vector(path[min(i + 1, n - 1)][:2])
            t = (b - a).normalized()
            nrm = Vector((-t.y, t.x)) * (width / 2)
            top_l.append(bm.verts.new((x + nrm.x, y + nrm.y, z)))
            top_r.append(bm.verts.new((x - nrm.x, y - nrm.y, z)))
        for i in range(n - 1):
            bm.faces.new((top_r[i], top_r[i + 1], top_l[i + 1], top_l[i]))
        if thickness > 0:
            bot_l = [bm.verts.new((v.co.x, v.co.y, v.co.z - thickness)) for v in top_l]
            bot_r = [bm.verts.new((v.co.x, v.co.y, v.co.z - thickness)) for v in top_r]
            for i in range(n - 1):
                bm.faces.new((bot_l[i], bot_l[i + 1], bot_r[i + 1], bot_r[i]))
                bm.faces.new((top_l[i], top_l[i + 1], bot_l[i + 1], bot_l[i]))
                bm.faces.new((bot_r[i], bot_r[i + 1], top_r[i + 1], top_r[i]))
            bm.faces.new((top_l[0], bot_l[0], bot_r[0], top_r[0]))
            bm.faces.new((top_r[-1], bot_r[-1], bot_l[-1], top_l[-1]))
            bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
        return self.add(bm, m, (0, 0, 0), 0.0, name)

    def slab_xz(self, outline, thickness, loc=(0, 0, 0), m=None, rot_z=0.0):
        """Vertical slab: an (x, z) outline (counter-clockwise seen from -Y) extruded along Y, centred on `loc`.

        For facades, gables, pediments and openings seen from the front."""
        bm = bmesh.new()
        h = thickness / 2
        front = [bm.verts.new((x, -h, z)) for x, z in outline]
        back = [bm.verts.new((x, h, z)) for x, z in outline]
        bm.faces.new(front)
        bm.faces.new(list(reversed(back)))
        n = len(outline)
        for i in range(n):
            j = (i + 1) % n
            bm.faces.new((front[j], front[i], back[i], back[j]))
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
        return self.add(bm, m, loc, rot_z, "slab")

    def arch(self, span, thickness, z_spring, z_top, loc=(0, 0, 0), m=None, rot_z=0.0, n=10, rise=None):
        """Spandrel of one arched bay: the solid between a round arch and the deck line, spanning local X.

        `loc` is the centre of the bay at z = 0; the arch springs at `z_spring`, the wall ends at `z_top`;
        `rise` (default span / 2) flattens the arch into a segmental one. Combine with piers (boxes) for an
        arcade or a viaduct."""
        bm = bmesh.new()
        r = span / 2
        rise = r if rise is None else rise
        h = thickness / 2
        arc = [(-r * math.cos(math.pi * i / n), z_spring + rise * math.sin(math.pi * i / n)) for i in range(n + 1)]
        fa = [bm.verts.new((x, -h, z)) for x, z in arc]
        ft = [bm.verts.new((x, -h, z_top)) for x, _ in arc]
        ba = [bm.verts.new((x, h, z)) for x, z in arc]
        bt = [bm.verts.new((x, h, z_top)) for x, _ in arc]
        for i in range(n):
            j = i + 1
            bm.faces.new((fa[i], fa[j], ft[j], ft[i]))  # front
            bm.faces.new((ba[j], ba[i], bt[i], bt[j]))  # back
            bm.faces.new((fa[j], fa[i], ba[i], ba[j]))  # intrados
            bm.faces.new((ft[i], ft[j], bt[j], bt[i]))  # top
        bm.faces.new((fa[0], ft[0], bt[0], ba[0]))
        bm.faces.new((fa[n], ba[n], bt[n], ft[n]))
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
        return self.add(bm, m, loc, rot_z, "arch")

    # -- small composites ------------------------------------------------------------------------------------

    def conifer(self, x, y, h, m_leaf, m_trunk, z=0.0):
        self.cyl(h * 0.06, h * 0.25, (x, y, z), m_trunk, n=5)
        self.cone(h * 0.28, h * 0.6, (x, y, z + h * 0.18), m_leaf, n=6)
        self.cone(h * 0.2, h * 0.45, (x, y, z + h * 0.55), m_leaf, n=6)

    def broadleaf(self, x, y, h, m_leaf, m_trunk, z=0.0):
        self.cyl(h * 0.07, h * 0.4, (x, y, z), m_trunk, n=5)
        self.ico(h * 0.33, (x, y, z + h * 0.3), m_leaf, sub=1, squash=1.0)


def polar(n: int, r: float, phase: float = 0.0, cx: float = 0.0, cy: float = 0.0):
    return [(cx + r * math.cos(phase + 2 * math.pi * i / n), cy + r * math.sin(phase + 2 * math.pi * i / n))
            for i in range(n)]
