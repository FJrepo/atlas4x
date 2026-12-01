"""Deterministic terrain normals and approximate tangent-relative horizon occlusion."""

from __future__ import annotations

import math

import numpy as np

UP = (0.0, 0.0, 1.0)
LAYERS = {
    "normal": {"format": "webp-lossless-rgb", "encoding": "east-north-up-snorm8",
               "neutral": [128, 128, 255], "path": "relief/normal/{level}/{tx}_{ty}.webp"},
    "ao": {"format": "webp-lossless-grey", "encoding": "visibility-unorm8",
           "neutral": 255, "path": "relief/ao/{level}/{tx}_{ty}.webp"},
}
RADIUS_M = 12000
STEPS = (1, 2, 3, 4, 6, 8, 12, 17, 24, 34, 48, 68, 96, 120)
RAYS = tuple((dr, dc) for dr in range(-2, 3) for dc in range(-2, 3) if math.gcd(dr, dc) == 1)


def fill_missing_heights(heights: np.ndarray, missing: np.ndarray) -> None:
    """Fill in place with the nearest valid cell by Manhattan distance, including the window margin."""
    if not missing.any():
        return
    if missing.all():
        heights.fill(0.0)  # a completely missing window has no valid heights
        return

    # Two passes on each axis propagate the closest known height. The second axis includes the
    # distance already travelled on the first. A strict comparison preserves every valid height.
    distance = np.zeros(heights.shape, dtype=np.int32)
    distance[missing] = sum(heights.shape)
    for z, d in ((heights, distance), (heights.T, distance.T)):
        for values, steps in ((z, d), (z[::-1], d[::-1])):
            for i in range(1, len(values)):
                candidate = steps[i - 1] + 1
                closer = candidate < steps[i]
                steps[i, closer] = candidate[closer]
                values[i, closer] = values[i - 1, closer]


def smooth(a: np.ndarray, sigma: float) -> np.ndarray:
    """Separable Gaussian (radius 4 sigma, edge values repeated)."""
    if sigma <= 0:
        return a
    r = max(1, math.ceil(4 * sigma))
    k = np.exp(-0.5 * (np.arange(-r, r + 1) / sigma) ** 2)
    k /= k.sum()
    for axis in (0, 1):
        pad = [(0, 0), (0, 0)]
        pad[axis] = (r, r)
        b = np.pad(a, pad, mode="edge")
        out = np.zeros_like(a)
        n = a.shape[axis]
        for i, w in enumerate(k):
            out += w * (b[i : i + n] if axis == 0 else b[:, i : i + n])
        a = out
    return a


def blocks(a, factor):
    h, w, *channels = a.shape
    return a.reshape(h // factor, factor, w // factor, factor, *channels)


def normals(z, valid, cell):
    """Central differences in east/north, one-sided beside NoData, with one halo cell on each edge."""
    z0, ok = z[1:-1, 1:-1], valid[1:-1, 1:-1]

    def difference(a, b, av, bv):
        count = av.astype(np.float32) + bv
        return (np.where(av, a - z0, 0) + np.where(bv, z0 - b, 0)) / (cell * np.maximum(count, 1))

    east = difference(z[1:-1, 2:], z[1:-1, :-2], valid[1:-1, 2:], valid[1:-1, :-2])
    north = difference(z[:-2, 1:-1], z[2:, 1:-1], valid[:-2, 1:-1], valid[2:, 1:-1])
    v = np.stack((-east, -north, np.ones_like(east)), axis=-1)
    v[~ok] = UP
    return v / np.linalg.norm(v, axis=-1, keepdims=True)


def occlusion(z, counts, normal, px, halo):
    """Approximate sky visibility by averaging cos² of the obstructed angle above the local tangent."""
    h, w = normal.shape[:2]
    rs, cs = slice(halo, halo + h), slice(halo, halo + w)
    center = z[rs, cs]
    east, north = -normal[..., 0] / normal[..., 2], -normal[..., 1] / normal[..., 2]
    blocked = np.zeros_like(center)
    for dr, dc in RAYS:
        length = math.hypot(dr, dc)
        tangent = (dc * east - dr * north) / length
        horizon = tangent.copy()
        for step in STEPS:
            distance = step * length * px
            if distance > RADIUS_M:
                break
            rr, cc = halo + dr * step, halo + dc * step
            target = z[rr : rr + h, cc : cc + w]
            valid = counts[rr : rr + h, cc : cc + w] > 0
            np.maximum(horizon, (target - center) / distance, out=horizon, where=valid)
        angle = np.arctan(horizon) - np.arctan(tangent)
        blocked += np.sin(np.minimum(angle, np.pi / 2)) ** 2
    return 1 - blocked / len(RAYS)


def bake_window(dem, row, col, rows, cols, p):
    cell, px = p["renderPixelM"], p["basePixelM"]
    factor = round(px / cell)
    halo = math.ceil(RADIUS_M / px)
    sigma = p["smoothM"] / cell
    edge = max(1, math.ceil(4 * sigma))
    margin = halo * factor + edge
    r0, c0 = row - margin, col - margin
    r1, c1 = row + rows + margin, col + cols + margin
    h, w = dem.shape
    z = np.asarray(dem[max(0, r0) : min(h, r1), max(0, c0) : min(w, c1)], dtype=np.float32)
    pad = ((max(0, -r0), max(0, r1 - h)), (max(0, -c0), max(0, c1 - w)))
    valid = np.isfinite(z) & (z != -9999)
    if sigma > 0:
        z = z.copy()
        fill_missing_heights(z, ~valid)
    else:
        z = np.where(valid, z, 0)
    z = smooth(z, sigma) * p["verticalExaggeration"]
    z = np.pad(z, pad)
    valid = np.pad(valid, pad)

    inner = margin - 1
    region = np.s_[inner : inner + rows + 2, inner : inner + cols + 2]
    normal = blocks(normals(z[region], valid[region], cell), factor).mean(axis=(1, 3))

    region = np.s_[edge:-edge, edge:-edge]
    counts = blocks(valid[region], factor).sum(axis=(1, 3), dtype=np.float32)
    total = blocks(np.where(valid[region], z[region], 0), factor).sum(axis=(1, 3))
    averaged = total / np.maximum(counts, 1)
    visible = occlusion(averaged, counts, normal, px, halo)
    fraction = counts[halo : halo + rows // factor, halo : halo + cols // factor] / factor**2
    return normal, 1 - fraction * (1 - visible)


def encode_normal(normal):
    unit = normal / np.linalg.norm(normal, axis=-1, keepdims=True)
    return np.floor(np.clip(unit, -1, 1) * 127 + 128.5).astype(np.uint8)


def encode_ao(visibility):
    return np.floor(np.clip(visibility, 0, 1) * 255 + 0.5).astype(np.uint8)
