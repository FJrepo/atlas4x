"""Shared studio: Cycles settings, GPU selection, the one isometric camera, the key light and the shadow catcher.

Every sprite is rendered with exactly these settings; landmarks differ only in their geometry.
"""

from __future__ import annotations

import math
import os
import re

import bpy
import numpy as np
from mathutils import Vector

# The camera looks from the south-west towards the north-east, 30 degrees below the horizon (2:1 "game isometric").
CAM_ELEVATION_DEG = 30.0
CAM_AZIMUTH_DEG = 45.0  # direction the camera looks at, clockwise from north (45 = north-east)
# One key light from the north-west (map convention), 50 degrees above the horizon.
SUN_FROM_AZIMUTH_DEG = 315.0
SUN_ELEVATION_DEG = 50.0
SUN_STRENGTH = 3.2
SUN_ANGLE_DEG = 6.0  # angular diameter: slightly soft shadow edges
SKY_COLOUR = (0.42, 0.50, 0.62)  # cool fill from the sky (linear)
SKY_STRENGTH = 0.85

# Samples are rendered as separate one-sample passes (sample_offset 0..n-1) and summed in numpy. On the GPU, several
# samples of one pixel in flight at once are accumulated with float atomics in a varying order, which makes a normal
# multi-sample GPU render differ in the last bits from run to run; one sample per pass keeps every pass, and so the
# sum, bit-identical. The passes are the same stratified samples a single n-sample render would use.
SAMPLES = 128
MASK_SAMPLES = 16
SEED = 1729
RENDER_TARGET_PX = 960  # long side of the high-resolution render that is later reduced to the sprite sizes


def view_dir() -> Vector:
    el, az = math.radians(CAM_ELEVATION_DEG), math.radians(CAM_AZIMUTH_DEG)
    return Vector((math.sin(az) * math.cos(el), math.cos(az) * math.cos(el), -math.sin(el)))


def light_dir() -> Vector:
    """Direction in which the sunlight travels."""
    el, az = math.radians(SUN_ELEVATION_DEG), math.radians(SUN_FROM_AZIMUTH_DEG)
    towards_sun = Vector((math.sin(az) * math.cos(el), math.cos(az) * math.cos(el), math.sin(el)))
    return -towards_sun


def camera_axes():
    d = view_dir().normalized()
    right = d.cross(Vector((0, 0, 1))).normalized()
    up = right.cross(d).normalized()
    return d, right, up


def clear_scene() -> None:
    for coll in (bpy.data.objects, bpy.data.meshes, bpy.data.materials, bpy.data.lights, bpy.data.cameras,
                 bpy.data.worlds, bpy.data.images, bpy.data.node_groups):
        for block in list(coll):
            coll.remove(block)


def select_devices(gpu: str, backend: str) -> str:
    """Enable Cycles devices: 'N' = the N-th GPU of `backend` ('CUDA' or 'OPTIX') in PCI bus order, which is
    how nvidia-smi numbers them; 'all' = every such GPU; 'cpu' = CPU only. Returns a description for the log."""
    scene = bpy.context.scene
    if gpu == "cpu":
        scene.cycles.device = "CPU"
        return "CPU"
    prefs = bpy.context.preferences.addons["cycles"].preferences
    prefs.compute_device_type = backend
    prefs.get_devices()

    def bus(dev) -> str:
        m = re.search(r"([0-9a-fA-F]{4}:[0-9a-fA-F]{2}:[0-9a-fA-F]{2})", dev.id)
        return m.group(1).lower() if m else dev.id

    gpus = sorted((d for d in prefs.devices if d.type == backend), key=bus)
    if not gpus:
        raise SystemExit(f"no {backend} device found; use --gpu cpu")
    if gpu == "all":
        chosen = gpus
    else:
        idx = int(gpu)
        if idx >= len(gpus):
            raise SystemExit(f"--gpu {idx}: only {len(gpus)} {backend} device(s) found")
        chosen = [gpus[idx]]
    for d in prefs.devices:
        d.use = d in chosen
    scene.cycles.device = "GPU"
    return ", ".join(f"{d.name} [{bus(d)}]" for d in chosen) + f" ({backend})"


def setup_render(gpu: str, backend: str = "OPTIX") -> str:
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    desc = select_devices(gpu, backend)
    c = scene.cycles
    c.samples = SAMPLES
    c.use_adaptive_sampling = False
    c.sampling_pattern = "TABULATED_SOBOL"
    c.seed = SEED
    c.use_animated_seed = False
    c.use_denoising = False
    c.max_bounces = 4
    c.diffuse_bounces = 2
    c.glossy_bounces = 1
    c.transmission_bounces = 2
    c.transparent_max_bounces = 4
    c.sample_clamp_indirect = 5.0
    c.pixel_filter_type = "BLACKMAN_HARRIS"
    c.filter_width = 1.5
    scene.render.film_transparent = True
    scene.render.use_persistent_data = True  # keep the BVH between the one-sample passes
    scene.render.resolution_percentage = 100
    scene.view_settings.view_transform = "Standard"
    scene.view_settings.look = "None"
    scene.view_settings.exposure = 0.0
    scene.view_settings.gamma = 1.0
    scene.display_settings.display_device = "sRGB"
    s = scene.render.image_settings
    s.file_format = "OPEN_EXR"
    s.color_mode = "RGBA"
    s.color_depth = "32"
    s.exr_codec = "ZIP"
    return desc


def build_studio() -> None:
    """Camera placeholder, sun, sky and shadow catcher (the camera is framed later per model)."""
    scene = bpy.context.scene
    world = bpy.data.worlds.new("sky")
    world.use_nodes = True
    bg = world.node_tree.nodes.get("Background")
    bg.inputs["Color"].default_value = (*SKY_COLOUR, 1.0)
    bg.inputs["Strength"].default_value = SKY_STRENGTH
    scene.world = world

    sun_data = bpy.data.lights.new("key", "SUN")
    sun_data.energy = SUN_STRENGTH
    sun_data.angle = math.radians(SUN_ANGLE_DEG)
    sun_data.color = (1.0, 0.97, 0.92)
    sun = bpy.data.objects.new("key", sun_data)
    sun.rotation_euler = light_dir().to_track_quat("-Z", "Y").to_euler()
    scene.collection.objects.link(sun)

    me = bpy.data.meshes.new("ground")
    s = 30.0
    me.from_pydata([(-s, -s, 0), (s, -s, 0), (s, s, 0), (-s, s, 0)], [], [(0, 1, 2, 3)])
    ground = bpy.data.objects.new("ground", me)
    ground.is_shadow_catcher = True
    scene.collection.objects.link(ground)

    cam_data = bpy.data.cameras.new("iso")
    cam_data.type = "ORTHO"
    cam_data.clip_start = 0.01
    cam_data.clip_end = 200.0
    cam = bpy.data.objects.new("iso", cam_data)
    cam.rotation_euler = view_dir().to_track_quat("-Z", "Y").to_euler()
    scene.collection.objects.link(cam)
    scene.camera = cam


def model_points(shadow_radius: float):
    """World-space vertices of all model meshes plus their sun-shadow on z = 0 (for framing).

    Shadow points are clamped to `shadow_radius` around the origin, where the post-process fades the shadow out."""
    bpy.context.view_layer.update()
    ld = light_dir()
    pts = []
    for ob in bpy.context.scene.objects:
        if ob.type != "MESH" or ob.name == "ground":
            continue
        mw = ob.matrix_world
        for v in ob.data.vertices:
            p = mw @ v.co
            pts.append(p)
            if p.z > 1e-4:
                s = p + ld * (p.z / -ld.z)
                if s.length > shadow_radius:
                    s = s * (shadow_radius / s.length)
                pts.append(s)
    return pts


def frame_camera(shadow_radius: float, margin: float = 0.04):
    """Fit the orthographic camera to the model and its shadow.

    Returns (to_px, frame): a world -> render pixel projector and the frame parameters needed to map render
    pixels back onto the ground plane."""
    scene = bpy.context.scene
    cam = scene.camera
    d, right, up = camera_axes()
    pts = model_points(shadow_radius)
    xs = [p.dot(right) for p in pts]
    ys = [p.dot(up) for p in pts]
    x0, x1, y0, y1 = min(xs), max(xs), min(ys), max(ys)
    w, h = x1 - x0, y1 - y0
    pad = margin * max(w, h)
    x0, x1, y0, y1 = x0 - pad, x1 + pad, y0 - pad, y1 + pad
    w, h = x1 - x0, y1 - y0
    ppu = RENDER_TARGET_PX / max(w, h)
    res_x, res_y = max(16, math.ceil(w * ppu)), max(16, math.ceil(h * ppu))
    w, h = res_x / ppu, res_y / ppu  # snap the frame to whole pixels
    scene.render.resolution_x = res_x
    scene.render.resolution_y = res_y
    scene.render.pixel_aspect_x = scene.render.pixel_aspect_y = 1.0
    cam.data.ortho_scale = max(w, h)
    cam.data.sensor_fit = "AUTO"
    cx, cy = x0 + w / 2, y0 + h / 2
    cam.location = right * cx + up * cy - d * 50.0
    bpy.context.view_layer.update()

    def to_px(p: Vector):
        """World point -> (x, y) render pixel coordinates, origin top-left."""
        px = (p.dot(right) - x0) * ppu
        py = (y1 - p.dot(up)) * ppu
        return px, py

    frame = {"x0": x0, "y1": y1, "ppu": ppu, "d": list(d), "right": list(right), "up": list(up)}
    return to_px, frame


def _load_exr(path: str) -> np.ndarray:
    img = bpy.data.images.load(path, check_existing=False)
    img.colorspace_settings.name = "Non-Color"  # raw scene-linear, premultiplied values as rendered
    w, h = img.size
    buf = np.empty(w * h * 4, dtype=np.float32)
    img.pixels.foreach_get(buf)
    bpy.data.images.remove(img)
    return buf.reshape(h, w, 4)[::-1]


def render_passes(tmp_path: str, passes: int, with_catcher: bool) -> np.ndarray:
    """Render `passes` one-sample passes and return their mean: premultiplied linear RGBA, row 0 at the top.

    Colours are clipped like the Standard view transform does for display (straight colour to [0, 1])."""
    scene = bpy.context.scene
    # sample k of an n-sample sequence per pass (Cycles' sample subset, made for splitting renders across machines)
    scene.cycles.samples = passes
    scene.cycles.use_sample_subset = True
    scene.cycles.sample_subset_length = 1
    scene.objects["ground"].hide_render = not with_catcher
    scene.render.filepath = tmp_path
    acc = None
    for k in range(passes):
        scene.cycles.sample_offset = k
        bpy.ops.render.render(write_still=True)
        px = _load_exr(tmp_path).astype(np.float64)
        acc = px if acc is None else acc + px
    os.remove(tmp_path)
    acc /= passes
    a = np.clip(acc[..., 3:4], 0.0, 1.0)
    rgb = np.clip(acc[..., :3], 0.0, None)
    straight = np.where(a > 1e-8, rgb / np.maximum(a, 1e-8), 0.0)
    out = np.concatenate([np.clip(straight, 0.0, 1.0) * a, a], axis=-1)
    return out.astype(np.float32)
