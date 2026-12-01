"""Render the reviewed Wonders index models, or pack their saved passes."""

import argparse
import json
import math
import os
import sys
from pathlib import Path

import bpy
import numpy as np

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))
from lmgen import imaging, kit, scene
from wonder_index_models import MODELS

PIXELS = 1024
SAMPLES = 64
TIERS = {
    64: (1.0, 1.0, 0.24, 0.45),
    160: (1.7, 1.4, 0.20, 0.25),
}


def render_passes(passes, gpu, backend):
    passes.mkdir(parents=True, exist_ok=True)
    scene.RENDER_TARGET_PX = PIXELS
    for key, build in MODELS.items():
        scene.clear_scene()
        kit.reset_materials()
        device = scene.setup_render(gpu, backend.upper())

        scene.build_studio()
        model = kit.Model(key)
        model.root.rotation_euler.z = math.radians(-22)
        build(model)
        scene.frame_camera(0, margin=0.045)
        sc = bpy.context.scene
        sc.objects["ground"].hide_render = True
        sc.cycles.samples = SAMPLES
        sc.render.image_settings.file_format = "PNG"
        sc.render.image_settings.color_mode = "RGBA"
        sc.render.image_settings.color_depth = "8"
        sc.render.filepath = str(passes / f"{key}.png")
        bpy.ops.render.render(write_still=True)
        metadata = dict(
            device=device,
            version=bpy.app.version_string,
            samples=SAMPLES,
            pixels=PIXELS,
        )
        (passes / f"{key}.json").write_text(
            json.dumps(metadata, indent=2) + "\n", encoding="utf-8"
        )


def load_pass(path):
    metadata = json.loads(path.with_suffix(".json").read_text(encoding="utf-8"))
    device = metadata["device"]
    if (
        (device != "CPU" and not device.endswith((" (OPTIX)", " (CUDA)")))
        or metadata["pixels"] != PIXELS
        or metadata["samples"] != SAMPLES
    ):
        raise ValueError(
            f"{path}: expected a CPU, OptiX or CUDA master pass at {PIXELS} px and {SAMPLES} samples"
        )
    rgba = imaging.load_png(str(path))
    top, bottom, left, right = imaging.alpha_bbox(rgba[..., 3])
    rgba = rgba[top:bottom, left:right].copy()
    rgba[..., :3] = imaging.srgb_to_linear(rgba[..., :3]) * rgba[..., 3:4]
    return rgba


def thumbnail(rgba, tier):
    rim, halo, opacity, sharpness = TIERS[tier]
    pad = math.ceil(rim + halo) + 1
    alpha = rgba[..., 3]
    height, width = alpha.shape
    scale = min((tier - 2 * pad) / height, (1.6 * tier - 2 * pad) / width)
    target_height = math.ceil(height * scale - 1e-6) + 2 * pad
    target_width = math.ceil(width * scale - 1e-6) + 2 * pad
    wy = imaging.area_weights(height, target_height, scale, pad)
    wx = imaging.area_weights(width, target_width, scale, pad)
    image = imaging.unsharp(imaging.resample(rgba, wy, wx), sharpness)
    mask = imaging.resample(alpha[..., None], wy, wx)[..., 0]
    outline = imaging.flat_layer(imaging.dilate(mask, rim), "#0b1424")
    highlight = imaging.flat_layer(imaging.dilate(mask, rim + halo), "#e4ebf3", opacity)
    return imaging.to_straight_srgb8(
        imaging.over(image, imaging.over(outline, highlight))
    )


def write_sheets(passes, out):
    renders = {key: load_pass(passes / f"{key}.png") for key in sorted(MODELS)}
    manifest = {"atlases": {}, "sprites": {key: {"sizes": {}} for key in renders}}
    out.mkdir(parents=True, exist_ok=True)
    for tier in TIERS:
        sprites = {key: thumbnail(rgba, tier) for key, rgba in renders.items()}
        gutter = 2
        columns = 6
        rows = math.ceil(len(sprites) / columns)
        cell_width = max(sprite.shape[1] for sprite in sprites.values()) + gutter
        cell_height = max(sprite.shape[0] for sprite in sprites.values()) + gutter
        width, height = columns * cell_width + gutter, rows * cell_height + gutter
        sheet = np.zeros((height, width, 4), dtype=np.uint8)
        for i, (key, sprite) in enumerate(sprites.items()):
            row, column = divmod(i, columns)
            x, y = column * cell_width + gutter, row * cell_height + gutter
            h, w = sprite.shape[:2]
            sheet[y : y + h, x : x + w] = sprite
            manifest["sprites"][key]["sizes"][tier] = dict(x=x, y=y, w=w, h=h)
        filename = f"wonders-{tier}.png"
        imaging.write_png(str(out / filename), sheet)
        manifest["atlases"][tier] = dict(image=filename, width=width, height=height)
    (out / "wonders.json").write_text(
        json.dumps(manifest, indent=2) + "\n", encoding="utf-8"
    )


def parse_args(argv):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--gpu",
        default=os.environ.get("ATLAS_BLENDER_GPU") or "cpu",
        help="GPU index in PCI order, 'all' or 'cpu' (ATLAS_BLENDER_GPU; default cpu)",
    )
    parser.add_argument(
        "--backend",
        default=os.environ.get("ATLAS_BLENDER_BACKEND") or "cuda",
        choices=("optix", "cuda"),
        help="Cycles GPU backend (ATLAS_BLENDER_BACKEND; default cuda)",
    )
    parser.add_argument(
        "--work",
        type=Path,
        default=Path("data/wonder-index-art"),
        help="local directory for full-resolution master passes",
    )
    parser.add_argument(
        "--out",
        type=Path,
        default=Path("web/src/assets/wonders"),
        help="directory for the index sheets and frame metadata",
    )
    parser.add_argument(
        "--from-passes",
        type=Path,
        metavar="DIR",
        help="pack existing 1024 px master passes and metadata without rendering",
    )
    args = parser.parse_args(argv)
    if args.gpu not in ("all", "cpu") and not (args.gpu.isascii() and args.gpu.isdecimal()):
        parser.error("--gpu must be a non-negative GPU index, 'all' or 'cpu'")
    return args


def main():
    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else sys.argv[1:]
    args = parse_args(argv)
    passes = args.from_passes
    if passes is None:
        passes = args.work / "passes"
        render_passes(passes, args.gpu, args.backend)
    write_sheets(passes, args.out)


if __name__ == "__main__":
    main()
