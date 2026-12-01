"""The figure studio: the landmark studio (camera, sun, sky, shadow catcher) at one fixed scale for every figure.

Pictograms stand side by side in rows, so every figure is rendered at the same world-to-pixel scale and in the
same vertical frame: the ground point under the figure (the origin) always lands on the same render row, a child
is smaller than an adult, and a cell of the atlas is always exactly one tier tall. Only the horizontal extent is
fitted to each figure (and snapped to whole render pixels).

Three renders per figure, each as one-sample passes summed in numpy (bit-identical GPU output, see
tools/landmarks/README.md):
  * beauty: everything, with the shadow catcher;
  * object mask: everything, no catcher (alpha = figure coverage);
  * accent mask: the accent parts only, every other part a holdout (alpha = visible accent coverage).
"""

from __future__ import annotations

import math
import os

import bpy
import numpy as np

from lmgen import scene

PPU = 224.0  # render pixels per world unit (the 56 px tier is reduced about 9x)
V_TOP = 1.96  # frame top above the ground origin, in camera-up units (world units seen on screen)
V_BOTTOM = 0.28  # frame bottom below the ground origin
U_MARGIN = 0.10  # horizontal margin around the figure and its (faded) shadow
SAMPLES = 32  # one-sample beauty passes (each output pixel averages ~80 render pixels at the largest tier)
MASK_SAMPLES = 8


def frame_height_px() -> int:
    return int(round((V_TOP + V_BOTTOM) * PPU))


def frame_camera(shadow_radius: float) -> dict:
    """Frame the orthographic camera: fixed vertical range and scale, horizontal range fitted to the figure.

    Returns the frame parameters (also used to map render pixels back onto the ground plane)."""
    sc = bpy.context.scene
    cam = sc.camera
    d, right, up = scene.camera_axes()
    pts = scene.model_points(shadow_radius)
    us = [p.dot(right) for p in pts]
    u0 = math.floor((min(us) - U_MARGIN) * PPU) / PPU
    u1 = math.ceil((max(us) + U_MARGIN) * PPU) / PPU
    res_x = max(16, int(round((u1 - u0) * PPU)))
    res_y = frame_height_px()
    w, h = res_x / PPU, res_y / PPU
    sc.render.resolution_x = res_x
    sc.render.resolution_y = res_y
    sc.render.pixel_aspect_x = sc.render.pixel_aspect_y = 1.0
    cam.data.ortho_scale = max(w, h)
    cam.data.sensor_fit = "AUTO"
    v1 = res_y / PPU - V_BOTTOM  # top edge, snapped so the frame is a whole number of pixels
    cx, cy = u0 + w / 2, v1 - h / 2
    cam.location = right * cx + up * cy - d * 50.0
    bpy.context.view_layer.update()
    vs = [(ob.matrix_world @ v.co).dot(up) for ob in sc.objects if ob.type == "MESH" and ob.name != "ground"
          for v in ob.data.vertices]
    return {"x0": u0, "y1": v1, "ppu": PPU, "d": list(d), "right": list(right), "up": list(up),
            "vmax": max(vs), "vmin": min(vs)}


def _load_exr(path: str) -> np.ndarray:
    img = bpy.data.images.load(path, check_existing=False)
    img.colorspace_settings.name = "Non-Color"  # raw scene-linear, premultiplied values as rendered
    w, h = img.size
    buf = np.empty(w * h * 4, dtype=np.float32)
    img.pixels.foreach_get(buf)
    bpy.data.images.remove(img)
    return buf.reshape(h, w, 4)[::-1]


def render_passes(tmp_path: str, passes: int, hidden: list, holdout: list) -> np.ndarray:
    """Mean of `passes` one-sample passes: premultiplied linear RGBA, row 0 at the top.

    Objects in `hidden` are left out; objects in `holdout` still occlude but cut the alpha to zero."""
    sc = bpy.context.scene
    for ob in sc.objects:
        if ob.type == "MESH":
            ob.hide_render = ob in hidden
            ob.is_holdout = ob in holdout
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
