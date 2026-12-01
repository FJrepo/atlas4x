"""The hex studio: the landmark studio (camera, sun, sky, shadow catcher) with a fixed frame around one map hex.

A terrain-art cell is one pointy-top hex of the map as the landmark camera sees it: orthographic, from the
south-west, 30 degrees down. The camera is not fitted to the model; it always frames the same hex, so every cell
lines up with the hex it is drawn on. Placement works in *hex coordinates*: x to the east (screen right) and y to
the south (screen down), in hex widths, origin at the hex centre; the hex spans x in [-0.5, 0.5] and
y in [-1/sqrt(3), 1/sqrt(3)]. `ground(x, y)` gives the world point on z = 0 that the camera sees there.

Each cell has three layers, built with three `kit.Model`s:
  * objects (houses, trees, peaks): opaque, outlined like the landmark sprites;
  * decals (roads, squares, streams, field patches): flat, opaque or half-transparent, never outlined;
  * ground (meadow, ice, water ripples): a translucent texture over the map's terrain fill.
"""

from __future__ import annotations

import math
import os

import bpy
import numpy as np
from mathutils import Vector

from lmgen import scene

K = 4.0  # world units per hex width (along the camera's right axis)
HALF_H = 1.0 / math.sqrt(3.0)  # half height of the pointy-top hex, in hex widths
RENDER_PX = 1024  # render pixels per hex width (2x the largest atlas tier)
MARGIN_PX = 24  # extra render pixels around the hex bounding box (outline filters, soft edges)
SAMPLES = 64  # one-sample beauty passes (the 512 px tier gets 2 x 2 render pixels per texel)
MASK_SAMPLES = 16


def axes():
    return scene.camera_axes()


def render_size() -> tuple[int, int]:
    return RENDER_PX + 2 * MARGIN_PX, math.ceil(2 * HALF_H * RENDER_PX) + 2 * MARGIN_PX


def ground(x: float, y: float) -> tuple[float, float]:
    """World (X, Y) on z = 0 seen at hex coordinates (x, y)."""
    _, right, up = axes()
    su, sv = x * K, -y * K
    # solve X * right.x + Y * right.y = su, X * up.x + Y * up.y = sv
    a, b, c, d = right.x, right.y, up.x, up.y
    det = a * d - b * c
    return ((su * d - b * sv) / det, (a * sv - su * c) / det)


def to_hex(p) -> tuple[float, float]:
    """Hex coordinates of a world point (where it appears in the cell)."""
    _, right, up = axes()
    p = Vector(p)
    return p.dot(right) / K, -p.dot(up) / K


def lift(h: float) -> float:
    """How far up (in hex widths) an object of world height h reaches on screen."""
    _, _, up = axes()
    return h * up.z / K


def ground_scale() -> tuple[float, float]:
    """World units per hex width along screen x and along screen y (depth is foreshortened)."""
    gx = Vector((*ground(1, 0), 0)) - Vector((*ground(0, 0), 0))
    gy = Vector((*ground(0, 1), 0)) - Vector((*ground(0, 0), 0))
    return gx.length, gy.length


def frame_camera() -> None:
    """Frame the shared orthographic camera on the hex bounding box plus the render margin."""
    sc = bpy.context.scene
    cam = sc.camera
    d, right, up = axes()
    res_x, res_y = render_size()
    sc.render.resolution_x = res_x
    sc.render.resolution_y = res_y
    sc.render.pixel_aspect_x = sc.render.pixel_aspect_y = 1.0
    ppu = RENDER_PX / K  # render pixels per world unit
    w, h = res_x / ppu, res_y / ppu
    cam.data.ortho_scale = max(w, h)
    cam.data.sensor_fit = "AUTO"
    # top-left of the frame in hex coordinates, then the frame centre
    x0 = -0.5 - MARGIN_PX / RENDER_PX
    y0 = -HALF_H - MARGIN_PX / RENDER_PX
    cx = x0 + res_x / (2 * RENDER_PX)
    cy = y0 + res_y / (2 * RENDER_PX)
    cam.location = right * (cx * K) + up * (-cy * K) - d * 50.0
    bpy.context.view_layer.update()


def hex_mask(inset: float, sub: int = 4) -> np.ndarray:
    """Coverage of the hex (inset by `inset` hex widths) per render pixel, supersampled sub x sub."""
    res_x, res_y = render_size()
    r = HALF_H - inset / math.cos(math.radians(30))  # circumradius after moving every edge in by `inset`
    half_w = r * math.cos(math.radians(30))
    tan30 = math.tan(math.radians(30))
    offs = (np.arange(sub) + 0.5) / sub
    acc = np.zeros((res_y, res_x))
    for j in range(sub):
        ay = np.abs((np.arange(res_y)[:, None] + offs[j] - MARGIN_PX) / RENDER_PX - HALF_H)
        for i in range(sub):
            ax = np.abs((np.arange(res_x)[None, :] + offs[i] - MARGIN_PX) / RENDER_PX - 0.5)
            # pointy-top hex: vertical side edges at |x| = r cos30, slanted edges |y| + |x| tan30 = r
            acc += (ax <= half_w) & (ay + ax * tan30 <= r)
    return acc / (sub * sub)


def _load_exr(path: str) -> np.ndarray:
    img = bpy.data.images.load(path, check_existing=False)
    img.colorspace_settings.name = "Non-Color"
    w, h = img.size
    buf = np.empty(w * h * 4, dtype=np.float32)
    img.pixels.foreach_get(buf)
    bpy.data.images.remove(img)
    return buf.reshape(h, w, 4)[::-1]


def render_passes(tmp_path: str, passes: int, hidden: list) -> np.ndarray:
    """Mean of `passes` one-sample passes with the objects in `hidden` left out: premultiplied linear RGBA.

    One sample per pass keeps GPU renders bit-identical between runs (see tools/landmarks/README.md)."""
    sc = bpy.context.scene
    for ob in sc.objects:
        if ob.type == "MESH":
            ob.hide_render = ob in hidden
    sc.cycles.samples = passes
    sc.cycles.use_sample_subset = True
    sc.cycles.sample_subset_length = 1
    sc.render.filepath = tmp_path
    acc = None
    for k in range(passes):
        sc.cycles.sample_offset = k
        bpy.ops.render.render(write_still=True)
        px = _load_exr(tmp_path).astype(np.float64)
        acc = px if acc is None else acc + px
    os.remove(tmp_path)
    acc /= passes
    a = np.clip(acc[..., 3:4], 0.0, 1.0)
    rgb = np.clip(acc[..., :3], 0.0, None)
    straight = np.where(a > 1e-8, rgb / np.maximum(a, 1e-8), 0.0)
    return np.concatenate([np.clip(straight, 0.0, 1.0) * a, a], axis=-1).astype(np.float32)
