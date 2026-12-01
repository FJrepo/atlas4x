"""The relief product: shade ratio -> 8-bit values, the level pyramid on the relief tile grid, lossless WebP tiles.

Tile grid (`relief-rect-v1`): level k has square pixels of `pixelSize = basePixel * 2**k` metres in EPSG:3035 and
`tileSize` x `tileSize` pixel tiles. Tile (tx, ty) covers x in [tx * span, (tx + 1) * span) and y in
[ty * span, (ty + 1) * span) with span = tileSize * pixelSize; row 0 of the image is the north edge. Keys are the
signed decimal pair "tx_ty". The grid is anchored at the CRS origin, so one level-(k+1) tile covers exactly 2 x 2
level-k tiles.
"""

from __future__ import annotations

import hashlib
import math
import os

import bpy
import numpy as np

NEUTRAL = 128  # value of flat, unoccluded ground: shade factor = value / NEUTRAL


def quantise(ratio: np.ndarray) -> np.ndarray:
    return np.clip(np.floor(ratio * NEUTRAL + 0.5), 0, 255).astype(np.uint8)


def tile_range(lo: float, hi: float, span: float) -> range:
    """Tiles of size `span` intersecting the half-open interval [lo, hi)."""
    return range(math.floor(lo / span), math.ceil(hi / span))


def build_canvas(image: np.ndarray, coverage, base_px: float, tile: int, levels: int, neutral):
    """Place the north-up level-0 image on a canvas aligned to the coarsest level's tiles."""
    top_span = tile * base_px * 2 ** (levels - 1)
    tx = tile_range(coverage[0], coverage[2], top_span)
    ty = tile_range(coverage[1], coverage[3], top_span)
    x0, x1 = tx.start * top_span, tx.stop * top_span
    y0, y1 = ty.start * top_span, ty.stop * top_span
    w, h = round((x1 - x0) / base_px), round((y1 - y0) / base_px)
    canvas = np.empty((h, w, *image.shape[2:]), dtype=image.dtype)
    canvas[...] = neutral
    c0 = round((coverage[0] - x0) / base_px)
    r0 = round((y1 - coverage[3]) / base_px)
    canvas[r0 : r0 + image.shape[0], c0 : c0 + image.shape[1]] = image
    return canvas, x0, y1


def halve(a: np.ndarray) -> np.ndarray:
    h, w, *channels = a.shape
    return a.reshape(h // 2, 2, w // 2, 2, *channels).mean(axis=(1, 3))


def save_webp(path: str, values: np.ndarray) -> None:
    """Lossless 8-bit WebP, grey (R = G = B) or RGB, no alpha. Blender's encoder, quality 100."""
    h, w = values.shape[:2]
    img = bpy.data.images.new("relief-tile", w, h, alpha=False, float_buffer=False)
    img.colorspace_settings.name = "Non-Color"
    rgb = values[::-1].astype(np.float32) / 255.0
    rgba = np.empty((h, w, 4), dtype=np.float32)
    rgba[..., :3] = rgb[..., None] if values.ndim == 2 else rgb
    rgba[..., 3] = 1.0
    img.pixels.foreach_set(rgba.reshape(-1))
    scene = bpy.context.scene
    s = scene.render.image_settings
    s.file_format = "WEBP"
    s.color_mode = "RGB"
    s.quality = 100  # 100 = lossless
    s.color_management = "OVERRIDE"
    s.view_settings.view_transform = "Standard"
    s.view_settings.look = "None"
    s.view_settings.exposure = 0.0
    s.view_settings.gamma = 1.0
    s.display_settings.display_device = "sRGB"
    tmp = path + ".part.webp"
    img.save_render(tmp, scene=scene)
    bpy.data.images.remove(img)
    os.replace(tmp, path)


def sha256(path: str) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for block in iter(lambda: f.read(1 << 20), b""):
            h.update(block)
    return h.hexdigest()


def write_levels(image: np.ndarray, coverage, base_px: float, tile: int, levels: int, out: str, log,
                 *, layer="", neutral=1.0, encode=quantise) -> list:
    """Write every level's tiles that intersect the coverage. Returns the level descriptors with keys, bounds,
    per-file SHA-256 and sizes."""
    canvas, x0, y_top = build_canvas(image, coverage, base_px, tile, levels, neutral)
    result = []
    for k in range(levels):
        px = base_px * 2 ** k
        span = tile * px
        values = encode(canvas)
        tx = tile_range(coverage[0], coverage[2], span)
        ty = tile_range(coverage[1], coverage[3], span)
        directory = os.path.join(layer, str(k))
        os.makedirs(os.path.join(out, directory), exist_ok=True)
        keys, files = [], {}
        for x in tx:
            for y in ty:
                c0 = round((x * span - x0) / px)
                r0 = round((y_top - (y + 1) * span) / px)
                block = values[r0 : r0 + tile, c0 : c0 + tile]
                assert block.shape[:2] == (tile, tile), (k, x, y, block.shape)
                key = f"{x}_{y}"
                rel = f"{directory}/{key}.webp"
                path = os.path.join(out, rel)
                save_webp(path, block)
                keys.append(key)
                files[rel] = {"sha256": sha256(path), "bytes": os.path.getsize(path)}
        result.append({"level": k, "pixelSize": px, "tiles": keys,
                       "bounds": [tx.start, ty.start, tx.stop - 1, ty.stop - 1], "files": files})
        log(f"{layer or 'shade'} level {k}: {px:g} m/px, {len(keys)} tiles, {sum(f['bytes'] for f in files.values())} bytes")
        if k + 1 < levels:
            canvas = halve(canvas)
    return result
