"""Geometry registered to the full hex before atlas cropping, in hex widths (east, south)."""
import math

from . import hexscene as hs


def hull(points):
    """Andrew's monotone chain. Input points have already been projected into the hex frame."""
    points = sorted(set(points))
    if len(points) < 3:
        return points

    def half(order):
        out = []
        for c in order:
            while len(out) >= 2:
                a, b = out[-2:]
                if (b[0] - a[0]) * (c[1] - a[1]) > (b[1] - a[1]) * (c[0] - a[0]):
                    break
                out.pop()
            out.append(c)
        return out[:-1]

    return half(points) + half(reversed(points))


def in_hex(polygon, inset):
    """Clip the footprint or visible hull at the inset hex perimeter."""
    for i in range(6):
        angle = math.pi * i / 3
        nx, ny = math.cos(angle), math.sin(angle)
        limit = 0.5 - inset
        result = []
        for a, b in zip(polygon, polygon[1:] + polygon[:1]):
            da = nx * a[0] + ny * a[1] - limit
            db = nx * b[0] + ny * b[1] - limit
            if (da <= 0) != (db <= 0):
                t = da / (da - db)
                result.append(tuple(x + t * (y - x) for x, y in zip(a, b)))
            if db <= 0:
                result.append(b)
        polygon = result
    return polygon


def describe(cell, group):
    """Separate the silhouette of standing objects from ground contact and local decals."""
    import bpy

    bpy.context.view_layer.update()
    objects, decals, grounds = cell.objects()
    standing = []
    contact = []
    for ob in objects + decals + grounds:
        points = [ob.matrix_world @ vertex.co for vertex in ob.data.vertices]
        if not points:
            continue
        if ob in objects:
            standing.extend(hs.to_hex(p) for p in points)
        z = min(p.z for p in points)
        # Discard elevated pieces such as roofs from the contact hull. A small tolerance
        # includes foundations and raised yards, and the hull closes gaps between buildings.
        if z <= 0.06:
            contact.extend(hs.to_hex((p.x, p.y, 0)) for p in points if p.z <= z + 0.06)

    def polygon(points, inset):
        return [[round(x, 5), round(y, 5)] for x, y in in_hex(hull(points), inset)]

    pivot = hs.to_hex(cell.obj.root.matrix_world.translation)
    movable = group == "settlements"
    return {
        "groundPivot": [round(value, 5) for value in pivot],
        "groundFootprint": polygon(contact, 0.025),
        "silhouette": polygon(standing or contact, 0.006),
        "preferredAxis": [1, 0] if movable else None,
        "offsetRange": [-0.08, -0.08, 0.08, 0.08] if movable else [0, 0, 0, 0],
        "scaleRange": [0.8, 1] if movable else [1, 1],
        "intentionalWater": cell.id.startswith("water-"),
    }
