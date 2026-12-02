"""Render the Vienna regional board. Run inside the pinned Blender (see README)."""

import argparse
import json
import math
import os
import subprocess
import sys
import time
from bisect import bisect_right
from pathlib import Path

import bpy
from mathutils import Vector

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "landmarks"))
from lmgen import signature
from lmgen.kit import Model, mat, rgb


def read(path):
    return json.loads(path.read_text())


def smooth(value):
    t = min(1, max(0, value))
    return t * t * (3 - 2 * t)


def gpu_one():
    if (
        os.getenv("CUDA_VISIBLE_DEVICES") != "1"
        or os.getenv("CUDA_DEVICE_ORDER") != "PCI_BUS_ID"
    ):
        raise RuntimeError(
            "Set CUDA_DEVICE_ORDER=PCI_BUS_ID and CUDA_VISIBLE_DEVICES=1"
        )
    bus = (
        subprocess.check_output(
            [
                "nvidia-smi",
                "-i",
                "1",
                "--query-gpu=pci.bus_id",
                "--format=csv,noheader",
            ],
            text=True,
        )
        .strip()
        .lower()
        .split(":")[-2:]
    )
    address = ":".join(bus).split(".")[0]
    prefs = bpy.context.preferences.addons["cycles"].preferences
    prefs.compute_device_type = "CUDA"
    prefs.refresh_devices()
    selected = [d for d in prefs.devices if d.type == "CUDA"]
    if len(selected) != 1 or not selected[0].id.lower().endswith(":" + address):
        raise RuntimeError(f"CUDA device does not match physical GPU 1 bus {address}")
    for d in prefs.devices:
        d.use = d.id == selected[0].id
    return selected[0].id


def enamel(color):
    m = mat(color, rough=0.46, spec=0.32)
    tree = m.node_tree
    diffuse = tree.nodes.get("Principled BSDF")
    emission = tree.nodes.new("ShaderNodeEmission")
    emission.inputs[0].default_value = rgb(color)
    mixer = tree.nodes.new("ShaderNodeMixShader")
    tree.links.new(diffuse.outputs[0], mixer.inputs[1])
    tree.links.new(emission.outputs[0], mixer.inputs[2])
    tree.links.new(mixer.outputs[0], tree.nodes.get("Material Output").inputs[0])
    flat_controls.append(mixer.inputs[0])
    return m


def prism(color):
    # A narrow chamfer catches the key light. At the endpoint its footprint is subpixel.
    angles = [math.radians(90 + k * 60) for k in range(6)]
    vertices = [
        (math.cos(a) * r / math.sqrt(3), math.sin(a) * r / math.sqrt(3), z)
        for r, z in [(0.997, 0), (0.997, 0.985), (0.988, 1)]
        for a in angles
    ]
    faces = [tuple(reversed(range(6)))]
    for first in (0, 6):
        for k in range(6):
            nxt = (k + 1) % 6
            faces.append((first + k, first + nxt, first + nxt + 6, first + k + 6))
    faces.append(tuple(range(12, 18)))
    mesh = bpy.data.meshes.new(color)
    mesh.from_pydata(vertices, [], faces)
    # The side glaze carries the hue of its top in a darker value.
    side = "#" + "".join(f"{round(c * 0.57):02x}" for c in bytes.fromhex(color[1:]))
    mesh.materials.append(mat(side, rough=0.55))
    mesh.materials.append(enamel(color))
    for poly in list(mesh.polygons)[7:]:
        poly.material_index = 1
    return mesh


def sun(label, direction, energy, color, angle):
    lamp = bpy.data.lights.new(label, "SUN")
    lamp.energy, lamp.color, lamp.angle = energy, color, math.radians(angle)
    obj = bpy.data.objects.new(label, lamp)
    scene.collection.objects.link(obj)
    obj.rotation_euler = (-Vector(direction)).to_track_quat("-Z", "Y").to_euler()


parser = argparse.ArgumentParser()
parser.add_argument("work", type=Path)
parser.add_argument(
    "--frames",
    default="0-119",
    help="Comma-separated frame numbers or inclusive ranges at 30 fps",
)
parser.add_argument("--samples", type=int, default=16)
parser.add_argument("--scale", type=int, default=100)
parser.add_argument(
    "--azimuth", type=float, default=-158, help="Camera bearing from south toward east"
)
parser.add_argument("--folder", default="render")
args = parser.parse_args(sys.argv[sys.argv.index("--") + 1 :])
capture = read(args.work / "capture.json")
release = Path("data/releases") / capture["edition"]
grid = read(release / "tiles/index.json")
pops = read(release / "tiles/pop.total.json")["values"]
shares = read(release / "tiles/country-shares.json")
inside = {
    t
    for t, iso, s in zip(shares["tile"], shares["iso"], shares["share"])
    if iso == "AT" and s >= 0.25
}
hero = capture["population"]
width = capture["width"]
device = gpu_one()
scene = bpy.context.scene
bpy.ops.object.select_all(action="SELECT")
bpy.ops.object.delete(use_global=False)
scene.render.engine = "CYCLES"
scene.cycles.device = "GPU"
scene.cycles.samples = args.samples
scene.cycles.use_denoising = False
scene.cycles.max_bounces = 3
scene.cycles.transparent_max_bounces = 1
scene.render.use_persistent_data = True
scene.render.resolution_x, scene.render.resolution_y = 1920, 1080
scene.render.resolution_percentage = args.scale
scene.render.image_settings.file_format = "PNG"
scene.render.image_settings.color_mode = "RGB"
scene.render.image_settings.compression = 30
scene.view_settings.view_transform = "Standard"
scene.render.dither_intensity = 0
scene.world.use_nodes = True
ambient = scene.world.node_tree.nodes.get("Background")
ambient.inputs[0].default_value = (0.39, 0.48, 0.68, 1)
ambient.inputs[1].default_value = 0.12
sun("Night sky", (-4, 3, 7), 0.23, (0.58, 0.72, 1), 14)


def softbox(name, position, power, size, tint):
    light = bpy.data.lights.new(name, "AREA")
    light.energy, light.shape, light.size, light.color = power, "DISK", size, tint
    obj = bpy.data.objects.new(name, light)
    scene.collection.objects.link(obj)
    obj.location = position
    obj.rotation_euler = (
        (Vector((0, 0, 0.9)) - obj.location).to_track_quat("-Z", "Y").to_euler()
    )


softbox("Amber over the table", (-2.2, 2.1, 5.9), 315, 3.8, (1, 0.83, 0.62))
softbox("Blue edge", (2, -2.8, 4.2), 155, 2.8, (0.45, 0.65, 1))
bpy.ops.mesh.primitive_plane_add(size=2000, location=(0, 0, -0.01))
bpy.context.object.data.materials.append(mat("#0b1424", rough=0.79))
flat_controls = []
tiles, meshes, heights = [], {}, {}
for i, (q, r, pop) in enumerate(zip(grid["q"], grid["r"], pops)):
    x = q - 634 + (r - 649) / 2
    y = (r - 649) * math.sqrt(3) / 2
    if abs(x) > 12.5 or abs(y) > 7.8:
        continue
    active = i in inside
    band = max(0, bisect_right(capture["breaks"], pop or 0) - 1)
    color = capture["palette"][band] if active else "#29394a"
    if color not in meshes:
        meshes[color] = prism(color)
    obj = bpy.data.objects.new(f"{q}_{r}", meshes[color])
    scene.collection.objects.link(obj)
    obj.location = (x, y, 0)
    h = (pop or 0) / hero * 1.65 if active else 0
    tiles.append((obj, h))
    heights[i] = h

tokens = []
for group in read(release / "tiles/wonder-features.json"):
    for site in group["sites"]:
        builder = {
            "curated-stephansdom": signature.stephansdom,
            "curated-wiener-riesenrad": signature.riesenrad,
        }.get(site["id"])
        if not builder:
            continue
        model = Model(site["id"])
        builder(model)
        # A board token is centred on its assigned tile; the app sprite sits at its site coordinates.
        i = site["tile"]
        q, r = grid["q"][i], grid["r"][i]
        model.root.location = (q - 634 + (r - 649) / 2, (r - 649) * math.sqrt(3) / 2, 0)
        tokens.append((model.root, heights[i]))
assert len(tokens) == 2
bpy.ops.object.camera_add()
camera = bpy.context.object
scene.camera = camera
camera.data.clip_end = 2000
output = args.work / args.folder
output.mkdir(exist_ok=True, parents=True)


def pose(frame):
    t = frame / 30
    crane = smooth((t - 1.72) / 2.20)
    rise = (0.12 + 0.88 * smooth(t / 1.26)) * (1 - smooth((t - 1.89) / 1.94))
    flat = smooth((t - 3.18) / 0.70)
    for obj, h in tiles:
        obj.scale.z = 0.14 + h * rise
    for root, h in tokens:
        root.location.z = 0.14 + h * rise
        root.scale = (0.335 * max(0.00001, 1 - smooth((t - 2.59) / 0.94)),) * 3
    for control in flat_controls:
        control.default_value = 0.005 + 0.995 * flat
    # Perspective flattens continuously as focal length and camera distance grow together.
    az = math.radians(args.azimuth + 6 * smooth(t / 1.72)) * (1 - crane)
    elev = math.radians(15 + 8 * smooth(t / 1.65) + 67 * crane)
    direction = Vector(
        (math.sin(az) * math.cos(elev), -math.cos(az) * math.cos(elev), math.sin(elev))
    )
    span = (9.35 - 0.55 * smooth(t / 1.65)) * (1 - crane) + (
        1920 / capture["zoom"]
    ) * crane
    target = Vector(
        (
            0.05 * (1 - crane),
            0,
            (0.72 + 0.35 * smooth(t / 1.65)) * (1 - crane) + 0.14 * crane,
        )
    )
    camera.data.shift_x = -0.065 * (1 - crane)
    camera.data.lens = 47 + 190 * crane**2
    distance = span * camera.data.lens / 36
    camera.location = target + distance * direction
    camera.rotation_euler = (math.pi / 2 - elev, 0, az)
    camera.data.dof.use_dof = crane < 0.92
    camera.data.dof.focus_distance = distance
    camera.data.dof.aperture_fstop = 0.58 + 14 * crane**2
    camera.data.type = "ORTHO" if crane >= 1 else "PERSP"
    camera.data.ortho_scale = span


frames = []
for part in args.frames.split(","):
    ends = [int(f) for f in part.split("-")]
    frames.extend(range(ends[0], ends[-1] + 1))
for frame in frames:
    pose(frame)
    scene.render.filepath = str((output / f"{frame:03}.png").resolve())
    start = time.perf_counter()
    bpy.ops.render.render(write_still=True)
    with (output / "timings.jsonl").open("a") as log:
        print(
            json.dumps(
                {
                    "frame": frame,
                    "seconds": time.perf_counter() - start,
                    "device": device,
                    "samples": args.samples,
                    "scale": args.scale,
                    "prisms": len(tiles),
                }
            ),
            file=log,
        )
