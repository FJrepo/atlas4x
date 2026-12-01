"""The relief studio: Cycles settings, GPU selection, one terrain mesh per render window, an orthographic top-down
camera, a north-west key light, a uniform sky fill, and deterministic one-sample passes.

Blender units are kilometres in a local frame centred on the render window (EPSG:3035 metres would lose precision in
single-precision floats). x = east, y = north, z = up.
"""

from __future__ import annotations

import math
import os
import re

import bpy
import numpy as np
from mathutils import Vector

SEED = 1729


def clear_scene() -> None:
    for coll in (bpy.data.objects, bpy.data.meshes, bpy.data.materials, bpy.data.lights, bpy.data.cameras,
                 bpy.data.worlds, bpy.data.images, bpy.data.node_groups):
        for block in list(coll):
            coll.remove(block)


def select_devices(gpu: str, backend: str) -> str:
    """Enable Cycles devices: 'N' = the N-th GPU of `backend` ('CUDA' or 'OPTIX') in PCI bus order (the numbering of
    nvidia-smi); 'all' = every such GPU; 'cpu' = CPU only. Returns a description for the log."""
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


def setup_render(gpu: str, backend: str, p: dict) -> str:
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    desc = select_devices(gpu, backend)
    c = scene.cycles
    c.use_adaptive_sampling = False
    c.sampling_pattern = "TABULATED_SOBOL"
    c.seed = SEED
    c.use_animated_seed = False
    c.use_denoising = False
    c.max_bounces = p["bounces"]
    c.diffuse_bounces = p["bounces"]
    c.glossy_bounces = 0
    c.transmission_bounces = 0
    c.transparent_max_bounces = 0
    c.volume_bounces = 0
    c.caustics_reflective = False
    c.caustics_refractive = False
    c.sample_clamp_direct = 0.0
    c.sample_clamp_indirect = 0.0
    c.pixel_filter_type = "BOX"
    c.filter_width = 1.0
    scene.render.film_transparent = False
    scene.render.use_persistent_data = True  # keep the BVH between the one-sample passes
    scene.render.resolution_percentage = 100
    scene.render.pixel_aspect_x = scene.render.pixel_aspect_y = 1.0
    scene.view_settings.view_transform = "Standard"
    scene.view_settings.look = "None"
    scene.view_settings.exposure = 0.0
    scene.view_settings.gamma = 1.0
    s = scene.render.image_settings
    s.file_format = "OPEN_EXR"
    s.color_mode = "RGB"
    s.color_depth = "32"
    s.exr_codec = "NONE"
    return desc


def sun_vector(azimuth_deg: float, elevation_deg: float) -> Vector:
    """Unit vector pointing towards the sun (azimuth clockwise from north)."""
    el, az = math.radians(elevation_deg), math.radians(azimuth_deg)
    return Vector((math.sin(az) * math.cos(el), math.cos(az) * math.cos(el), math.sin(el)))


def flat_radiance(p: dict) -> float:
    """Radiance of an unoccluded horizontal diffuse surface under the studio lights (the neutral value)."""
    return p["albedo"] * (p["sunStrength"] * math.sin(math.radians(p["sunElevationDeg"])) / math.pi
                          + p["skyStrength"])


def build_studio(p: dict) -> None:
    scene = bpy.context.scene
    world = bpy.data.worlds.new("sky")
    world.use_nodes = True
    bg = world.node_tree.nodes.get("Background")
    bg.inputs["Color"].default_value = (1.0, 1.0, 1.0, 1.0)
    bg.inputs["Strength"].default_value = p["skyStrength"]
    world.cycles.sampling_method = "AUTOMATIC" if p["skyAsLight"] else "NONE"
    scene.world = world

    sun_data = bpy.data.lights.new("key", "SUN")
    sun_data.energy = p["sunStrength"]
    sun_data.angle = math.radians(p["sunAngleDeg"])
    sun_data.color = (1.0, 1.0, 1.0)
    sun = bpy.data.objects.new("key", sun_data)
    sun.rotation_euler = (-sun_vector(p["sunAzimuthDeg"], p["sunElevationDeg"])).to_track_quat("-Z", "Y").to_euler()
    scene.collection.objects.link(sun)

    mat = bpy.data.materials.new("ground")
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes.get("Principled BSDF")
    bsdf.inputs["Base Color"].default_value = (p["albedo"], p["albedo"], p["albedo"], 1.0)
    bsdf.inputs["Roughness"].default_value = 1.0
    for name in ("Specular IOR Level", "Specular"):
        if name in bsdf.inputs:
            bsdf.inputs[name].default_value = 0.0
    if "Coat Weight" in bsdf.inputs:
        bsdf.inputs["Coat Weight"].default_value = 0.0
    if "Sheen Weight" in bsdf.inputs:
        bsdf.inputs["Sheen Weight"].default_value = 0.0

    cam_data = bpy.data.cameras.new("top")
    cam_data.type = "ORTHO"
    cam_data.clip_start = 0.1
    cam_data.clip_end = 100.0
    cam = bpy.data.objects.new("top", cam_data)
    cam.rotation_euler = (0.0, 0.0, 0.0)  # looks down -Z, image up = +Y (north)
    scene.collection.objects.link(cam)
    scene.camera = cam


def build_terrain(heights_km: np.ndarray, cell_km: float, x0_km: float, y_top_km: float) -> None:
    """Replace the terrain object by a grid mesh: vertex (r, c) at the centre of DEM cell (r, c) of `heights_km`
    (row 0 = north), x = x0_km + (c + 0.5) * cell_km, y = y_top_km - (r + 0.5) * cell_km. Smooth shaded quads."""
    scene = bpy.context.scene
    old = bpy.data.objects.get("terrain")
    if old is not None:
        mesh = old.data
        bpy.data.objects.remove(old)
        bpy.data.meshes.remove(mesh)
    ny, nx = heights_km.shape
    xs = (x0_km + (np.arange(nx, dtype=np.float64) + 0.5) * cell_km).astype(np.float32)
    ys = (y_top_km - (np.arange(ny, dtype=np.float64) + 0.5) * cell_km).astype(np.float32)
    co = np.empty((ny, nx, 3), dtype=np.float32)
    co[..., 0] = xs[None, :]
    co[..., 1] = ys[:, None]
    co[..., 2] = heights_km
    idx = np.arange(ny * nx, dtype=np.int32).reshape(ny, nx)
    # counter-clockwise seen from above: (r+1,c) south-west, (r+1,c+1), (r,c+1), (r,c) north-west
    quads = np.stack([idx[1:, :-1], idx[1:, 1:], idx[:-1, 1:], idx[:-1, :-1]], axis=-1).reshape(-1)
    nq = (ny - 1) * (nx - 1)
    me = bpy.data.meshes.new("terrain")
    me.vertices.add(ny * nx)
    me.vertices.foreach_set("co", co.reshape(-1))
    me.loops.add(nq * 4)
    me.loops.foreach_set("vertex_index", quads)
    me.polygons.add(nq)
    me.polygons.foreach_set("loop_start", np.arange(0, nq * 4, 4, dtype=np.int32))
    me.update(calc_edges=True)
    me.shade_smooth()
    me.materials.append(bpy.data.materials["ground"])
    ob = bpy.data.objects.new("terrain", me)
    scene.collection.objects.link(ob)


def frame(width_px: int, height_px: int, cell_km: float, cx_km: float, cy_km: float, top_km: float) -> None:
    scene = bpy.context.scene
    scene.render.resolution_x = width_px
    scene.render.resolution_y = height_px
    cam = scene.camera
    cam.data.ortho_scale = max(width_px, height_px) * cell_km
    cam.data.sensor_fit = "AUTO"
    cam.location = (cx_km, cy_km, top_km)
    bpy.context.view_layer.update()


def _load_exr(path: str) -> np.ndarray:
    img = bpy.data.images.load(path, check_existing=False)
    img.colorspace_settings.name = "Non-Color"  # raw scene-linear values as rendered
    w, h = img.size
    buf = np.empty(w * h * 4, dtype=np.float32)
    img.pixels.foreach_get(buf)
    bpy.data.images.remove(img)
    return buf.reshape(h, w, 4)[::-1, :, 0]


def render_passes(tmp_path: str, passes: int) -> np.ndarray:
    """Render `passes` one-sample passes (sample k of an n-sample sequence each) and return their mean radiance as
    float64, row 0 at the top. One sample per pass keeps every pass, and so the sum, bit-identical on the GPU."""
    scene = bpy.context.scene
    scene.cycles.samples = passes
    scene.cycles.use_sample_subset = True
    scene.cycles.sample_subset_length = 1
    scene.render.filepath = tmp_path
    acc = None
    for k in range(passes):
        scene.cycles.sample_offset = k
        bpy.ops.render.render(write_still=True)
        px = _load_exr(tmp_path).astype(np.float64)
        acc = px if acc is None else acc + px
    os.remove(tmp_path)
    return acc / passes
