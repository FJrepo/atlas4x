"""Atlas4X landmark sprites: model procedurally in Blender, render isometric sprites, pack an atlas + manifest.

Run headless through the pinned Blender (see README.md in this directory):

    scripts/blender.sh -b --factory-startup --python-exit-code 1 -P tools/landmarks/build.py -- --out web/src/assets/landmarks \
        [--only stephansdom,riesenrad] [--gpu N|all|cpu] [--backend optix|cuda] [--work DIR] [--sheets DIR]
        [--no-sheets]
    scripts/blender.sh -b --factory-startup --python-exit-code 1 -P tools/landmarks/build.py -- --out web/src/assets/landmarks \
        --spin riesenrad [--frames 12]

Pipeline per landmark: build the model (lmgen/), frame the shared isometric camera, render twice with Cycles in
one-sample passes (beauty with a shadow catcher, then an object-only alpha mask), then in numpy: split object and
ground shadow,
fade the shadow out, crop, area-resample to each sprite height, add the outline. Finally pack one atlas PNG per
size and write landmarks.json. Same script + same Blender version = byte-identical outputs.

`--spin ID` renders a rotation sequence of one landmark instead (the wheel of the Riesenrad): every frame with frame
0's camera, scale and anchor, packed into `<id>-spin-<size>.png` plus `<id>-spin.json`; landmarks.json and the
landmark atlases are not touched.
"""

from __future__ import annotations

import argparse
import json
import math
import os
import sys
import time

import bpy  # only importable inside Blender
import numpy as np

sys.dont_write_bytecode = True  # no __pycache__ in the repository (it is not git-ignored)
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from lmgen import imaging as im  # noqa: E402
from lmgen import kit, scene  # noqa: E402
from lmgen.registry import BY_ID, LANDMARKS  # noqa: E402

REPO = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", ".."))
FORMAT_VERSION = 1
SIZES = (64, 160)  # sprite heights in px
OUTLINE = {64: 1.0, 160: 1.7}  # outline radius in px per size
SHARPEN = {64: 0.45, 160: 0.25}
ATLAS_WIDTH = {64: 512, 160: 1024}
GUTTER = 2
OUTLINE_COLOUR = "#0b1424"  # the night-atlas label halo colour
HALO = {64: (1.0, 0.24), 160: (1.4, 0.2)}  # faint light rim outside the outline: (extra radius px, opacity)
HALO_COLOUR = "#e4ebf3"
SHADOW_OPACITY = 0.75
NIGHT_BG = "#0f1b2d"
LIGHT_BG = "#f4f6f8"
SCREENS = os.path.join(REPO, "data", "landmarks-screens")
SPIN_FRAMES = 12  # frames per revolution of a --spin sequence
SPIN_COLUMNS = 4  # frames per atlas row


def parse_args():
    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    p = argparse.ArgumentParser(prog="build.py", description=__doc__.split("\n\n")[0])
    p.add_argument("--out", required=True, help="output directory for the atlases and landmarks.json")
    p.add_argument("--only", default="", help="comma-separated ids to re-render; others reuse cached renders")
    p.add_argument("--gpu", default=os.environ.get("ATLAS_BLENDER_GPU") or "cpu",
                   help="GPU index in PCI order, 'all' or 'cpu' (ATLAS_BLENDER_GPU; default cpu)")
    p.add_argument("--backend", default=os.environ.get("ATLAS_BLENDER_BACKEND") or "cuda", choices=("optix", "cuda"),
                   help="Cycles GPU backend (ATLAS_BLENDER_BACKEND; default cuda)")
    p.add_argument("--work", default=os.path.join(REPO, "data", "lm-art", "work"), help="render cache")
    p.add_argument("--sheets", default=os.path.join(REPO, "data", "lm-art"), help="contact sheet directory")
    p.add_argument("--no-sheets", action="store_true", help="skip the contact sheets")
    p.add_argument("--screens", default=os.environ.get("ATLAS_LM_SCREENS", SCREENS),
                   help="night-atlas screenshots used as composite backgrounds (optional)")
    p.add_argument("--spin", default="", help="render only the rotation sequence of this id (e.g. riesenrad)")
    p.add_argument("--frames", type=int, default=SPIN_FRAMES,
                   help=f"frames per revolution for --spin (default {SPIN_FRAMES})")
    return p.parse_args(argv)


# ---------------------------------------------------------------------------------------------------------------
# Rendering


def render_landmark(lm, work: str, gpu_desc_holder: list, gpu: str, backend: str, key: str = "",
                    spin: float = 0.0, camera: dict | None = None) -> dict:
    """Render one landmark into the cache under `key` (default: its id). `spin` turns a spinning model (radians);
    `camera` reuses the camera of an earlier render (its meta["camera"]) instead of fitting one to this model."""
    from mathutils import Vector

    key = key or lm.id
    scene.clear_scene()
    kit.reset_materials()
    desc = scene.setup_render(gpu, backend.upper())
    gpu_desc_holder[:] = [desc]
    scene.build_studio()
    model = kit.Model(lm.id)
    if lm.spins:
        lm.build(model, spin=spin)
    else:
        lm.build(model)
    sc = bpy.context.scene
    if camera is None:
        to_px, frame = scene.frame_camera(lm.shadow_radius)
        anchor = to_px(Vector((0, 0, 0)))
    else:
        sc.render.resolution_x, sc.render.resolution_y = camera["resolution"]
        sc.render.pixel_aspect_x = sc.render.pixel_aspect_y = 1.0
        sc.camera.data.ortho_scale = camera["orthoScale"]
        sc.camera.data.sensor_fit = "AUTO"
        sc.camera.location = Vector(camera["location"])
        bpy.context.view_layer.update()
        frame, anchor = camera["frame"], camera["anchor"]
    cam_state = {"resolution": [sc.render.resolution_x, sc.render.resolution_y],
                 "orthoScale": sc.camera.data.ortho_scale, "location": list(sc.camera.location),
                 "frame": frame, "anchor": list(anchor)}
    os.makedirs(work, exist_ok=True)
    tmp = os.path.join(work, f"{key}-pass.exr")
    t0 = time.perf_counter()
    beauty = scene.render_passes(tmp, scene.SAMPLES, with_catcher=True)
    t1 = time.perf_counter()
    mask = scene.render_passes(tmp, scene.MASK_SAMPLES, with_catcher=False)[..., 3]
    t2 = time.perf_counter()
    np.savez_compressed(os.path.join(work, f"{key}-render.npz"), beauty=beauty, mask=mask)
    meta = {
        "id": key,
        "anchor": list(anchor),
        "frame": frame,
        "resolution": [bpy.context.scene.render.resolution_x, bpy.context.scene.render.resolution_y],
        "seconds": {"beauty": round(t1 - t0, 2), "mask": round(t2 - t1, 2)},
        "device": desc,
        "camera": cam_state,
    }
    with open(os.path.join(work, f"{key}-meta.json"), "w") as f:
        json.dump(meta, f, indent=2)
    return meta


# ---------------------------------------------------------------------------------------------------------------
# Post-processing


def ground_distance(frame: dict, h: int, w: int) -> np.ndarray:
    """Distance from the origin of the ground point (z = 0) seen by each render pixel."""
    d, right, up = (np.array(frame[k]) for k in ("d", "right", "up"))
    u = frame["x0"] + (np.arange(w) + 0.5) / frame["ppu"]
    v = frame["y1"] - (np.arange(h) + 0.5) / frame["ppu"]
    uu, vv = np.meshgrid(u, v)
    p = uu[..., None] * right + vv[..., None] * up
    t = -p[..., 2] / d[2]
    g = p + t[..., None] * d
    return np.hypot(g[..., 0], g[..., 1])


def load_layers(lm, key: str, work: str):
    """Cached render -> (meta, object RGBA, object alpha, faded ground-shadow alpha), all at render size."""
    with open(os.path.join(work, f"{key}-meta.json")) as f:
        meta = json.load(f)
    with np.load(os.path.join(work, f"{key}-render.npz")) as data:
        beauty = data["beauty"].astype(np.float64)
        a_mask = np.clip(data["mask"].astype(np.float64), 0.0, 1.0)
    a_all = beauty[..., 3]
    obj = beauty.copy()
    obj[..., 3] = a_mask
    obj[..., :3] = np.minimum(obj[..., :3], a_mask[..., None])
    a_shadow = np.clip((a_all - a_mask) / np.maximum(1.0 - a_mask, 1e-3), 0.0, 1.0)
    a_shadow[a_mask > 0.999] = 0.0
    dist = ground_distance(meta["frame"], *a_all.shape)
    r = lm.shadow_radius
    fade = 1.0 - np.clip((dist - 0.75 * r) / (0.25 * r), 0.0, 1.0)
    a_shadow *= fade * fade * (3 - 2 * fade) * SHADOW_OPACITY
    return meta, obj, a_mask, a_shadow


def size_params(lm, bh: int, bw: int, size: int):
    """Scale, border and output size of a sprite whose cropped render is bh x bw pixels."""
    pad = int(math.ceil(OUTLINE[size] + HALO[size][0])) + 1
    s = (size - 2 * pad) / bh
    max_w = lm.max_aspect * size - 2 * pad
    if bw * s > max_w:
        s = max_w / bw
    out_h = int(math.ceil(bh * s - 1e-6)) + 2 * pad
    out_w = int(math.ceil(bw * s - 1e-6)) + 2 * pad
    return s, pad, out_h, out_w


def finish_sprite(obj, a_mask, a_shadow, wy, wx, size: int) -> np.ndarray:
    """Resample the layers and add shadow, outline and halo: premultiplied linear RGBA at sprite size."""
    o = im.unsharp(im.resample(obj, wy, wx), SHARPEN[size])
    am = im.resample(a_mask[..., None], wy, wx)[..., 0]
    sh = im.resample(a_shadow[..., None], wy, wx)[..., 0]
    outline = im.flat_layer(np.clip(im.dilate(am, OUTLINE[size]), 0, 1), OUTLINE_COLOUR)
    halo = im.flat_layer(np.clip(im.dilate(am, OUTLINE[size] + HALO[size][0]), 0, 1), HALO_COLOUR, HALO[size][1])
    shadow = im.flat_layer(sh, "#000000")
    return im.over(o, im.over(outline, im.over(shadow, halo)))


def make_sprites(lm, work: str) -> dict:
    meta, obj, a_mask, a_shadow = load_layers(lm, lm.id, work)
    r0, r1, c0, c1 = im.alpha_bbox(np.maximum(a_mask, a_shadow))
    obj, a_mask, a_shadow = obj[r0:r1, c0:c1], a_mask[r0:r1, c0:c1], a_shadow[r0:r1, c0:c1]
    bh, bw = r1 - r0, c1 - c0
    out = {}
    for size in SIZES:
        s, pad, out_h, out_w = size_params(lm, bh, bw, size)
        wy = im.area_weights(bh, out_h, s, pad)
        wx = im.area_weights(bw, out_w, s, pad)
        sprite = finish_sprite(obj, a_mask, a_shadow, wy, wx, size)
        ax = (meta["anchor"][0] - c0) * s + pad
        ay = (meta["anchor"][1] - r0) * s + pad
        out[size] = {"rgba": im.to_straight_srgb8(sprite), "anchor": (round(ax, 1), round(ay, 1))}
    return out


# ---------------------------------------------------------------------------------------------------------------
# Atlas, manifest and contact sheets


def pack(sprites: list, width: int):
    """Row packing in registry order. Returns placements [(x, y)] and the atlas height."""
    x = y = GUTTER
    row_h = 0
    places = []
    for rgba in sprites:
        h, w = rgba.shape[:2]
        if x + w + GUTTER > width:
            x, y = GUTTER, y + row_h + GUTTER
            row_h = 0
        places.append((x, y))
        x += w + GUTTER
        row_h = max(row_h, h)
    return places, y + row_h + GUTTER


def composite_onto(bg_straight8: np.ndarray, sprite8: np.ndarray, x: int, y: int) -> None:
    h, w = sprite8.shape[:2]
    H, W = bg_straight8.shape[:2]
    if x < 0 or y < 0 or x + w > W or y + h > H:
        return
    region = bg_straight8[y : y + h, x : x + w].astype(np.float64) / 255.0
    sp = sprite8.astype(np.float64) / 255.0
    a = sp[..., 3:4]
    rgb = im.linear_to_srgb(im.srgb_to_linear(sp[..., :3]) * a + im.srgb_to_linear(region[..., :3]) * (1 - a))
    bg_straight8[y : y + h, x : x + w, :3] = np.floor(rgb * 255 + 0.5).astype(np.uint8)


def solid(h: int, w: int, hex_colour: str) -> np.ndarray:
    c = hex_colour.lstrip("#")
    out = np.zeros((h, w, 4), dtype=np.uint8)
    out[..., 0], out[..., 1], out[..., 2] = (int(c[i : i + 2], 16) for i in (0, 2, 4))
    out[..., 3] = 255
    return out


def write_sheets(sheet_dir: str, sprites: dict, screens: str) -> list:
    os.makedirs(sheet_dir, exist_ok=True)
    written = []
    for size in SIZES:
        items = [sprites[lm.id][size] for lm in LANDMARKS]
        cell_w = max(it["rgba"].shape[1] for it in items) + 16
        cell_h = size + 16
        cols = 7
        rows = math.ceil(len(items) / cols)
        for name, colour in (("night", NIGHT_BG), ("light", LIGHT_BG), ("terrain", "#7a5a44")):
            sheet = solid(rows * cell_h, cols * cell_w, colour)
            for i, it in enumerate(items):
                cx, cy = (i % cols) * cell_w, (i // cols) * cell_h
                h, w = it["rgba"].shape[:2]
                composite_onto(sheet, it["rgba"], cx + (cell_w - w) // 2, cy + (cell_h - h) // 2)
                ax, ay = it["anchor"]  # anchor marker
                px, py = cx + (cell_w - w) // 2 + int(ax), cy + (cell_h - h) // 2 + int(ay)
                if name == "light" and 0 <= py < sheet.shape[0] and 0 <= px < sheet.shape[1]:
                    sheet[py, max(px - 2, 0) : px + 3] = (255, 0, 160, 255)
            path = os.path.join(sheet_dir, f"sheet-{size}-{name}.png")
            im.write_png(path, sheet)
            written.append(path)
    # composites over real night-atlas screenshots
    # grid of anchor points per sprite size on the 1600 x 1000 screenshots: columns, x0, y0, step x, step y
    grids = {160: (6, 170, 150, 250, 235), 64: (7, 200, 260, 154, 192)}
    plans = (("dark-en-1600x1000-terrain-tyrol-close.png", 160),
             ("dark-en-1600x1000-terrain-overview.png", 64),
             ("dark-en-1600x1000-terrain-tyrol.png", 64),
             ("dark-en-1600x1000-city-wien.png", 64))
    for fname, size in plans:
        path = os.path.join(screens, fname)
        if not os.path.isfile(path):
            continue
        bg = np.floor(im.load_png(path) * 255 + 0.5).astype(np.uint8)
        bg[..., 3] = 255
        cols, x0, y0, step_x, step_y = grids[size]
        for i, lm in enumerate(LANDMARKS):
            it = sprites[lm.id][size]
            col, row = i % cols, i // cols
            ax, ay = it["anchor"]
            composite_onto(bg, it["rgba"], int(x0 + col * step_x - ax), int(y0 + row * step_y - ay))
        out = os.path.join(sheet_dir, f"composite-{size}-{fname}")
        im.write_png(out, bg)
        written.append(out)
    return written


# ---------------------------------------------------------------------------------------------------------------
# Spin sequences (--spin): one landmark turning, every frame on frame 0's camera, scale and anchor


def spin_key(lm, k: int) -> str:
    return f"{lm.id}-spin{k:02d}"


def make_spin_sprites(lm, frames: int, work: str) -> dict:
    """Post-process the cached spin frames onto one shared pixel grid per size.

    Frame 0 is cropped and scaled exactly like the regular sprite. Each frame is cropped to its own alpha box like
    the regular sprite, then resampled onto frame 0's grid, extended by whole sprite pixels where another frame
    reaches further; so all frames have one size and one anchor, and frame 0 contains the regular sprite unchanged
    at offset (baseX, baseY)."""
    layers = [load_layers(lm, spin_key(lm, k), work) for k in range(frames)]
    boxes = []
    for k, (_, _, am, sh) in enumerate(layers):
        edge = max(am[:2].max(), am[-2:].max(), am[:, :2].max(), am[:, -2:].max())
        if edge > 1.5 / 255.0:
            raise SystemExit(f"{spin_key(lm, k)}: the model leaves frame 0's camera frame (edge alpha {edge:.3f})")
        boxes.append(im.alpha_bbox(np.maximum(am, sh)))
    r0, r1, c0, c1 = boxes[0]
    u0, u1 = min(b[0] for b in boxes), max(b[1] for b in boxes)
    v0, v1 = min(b[2] for b in boxes), max(b[3] for b in boxes)
    bh, bw = r1 - r0, c1 - c0
    anchor = layers[0][0]["anchor"]
    out = {}
    for size in SIZES:
        s, pad, out_h, out_w = size_params(lm, bh, bw, size)
        kt, kb = math.ceil((r0 - u0) * s - 1e-9), math.ceil((u1 - r1) * s - 1e-9)
        kl, kr = math.ceil((c0 - v0) * s - 1e-9), math.ceil((v1 - c1) * s - 1e-9)
        wy = im.area_weights(u1 - u0, out_h + kt + kb, s, pad + kt, src0=u0 - r0)
        wx = im.area_weights(v1 - v0, out_w + kl + kr, s, pad + kl, src0=v0 - c0)
        imgs = []
        for (_, obj, am, sh), (f0, f1, g0, g1) in zip(layers, boxes):
            keep = np.zeros(am.shape)
            keep[f0:f1, g0:g1] = 1.0  # crop to the frame's own box, as the regular sprite is
            crop = (slice(u0, u1), slice(v0, v1))
            sprite = finish_sprite((obj * keep[..., None])[crop], (am * keep)[crop], (sh * keep)[crop], wy, wx, size)
            imgs.append(im.to_straight_srgb8(sprite))
        ax = round(round((anchor[0] - c0) * s + pad, 1) + kl, 1)
        ay = round(round((anchor[1] - r0) * s + pad, 1) + kt, 1)
        out[size] = {"frames": imgs, "anchor": (ax, ay), "base": (kl, kt), "baseSize": (out_w, out_h)}
    return out


def png_bytes(path: str) -> np.ndarray:
    return np.floor(im.load_png(path) * 255.0 + 0.5).astype(np.uint8)


def compare_base(out: str, lm, spin: dict) -> dict:
    """Frame 0 against the landmark's sprite in landmarks.json (if present in `out`): placement and pixels."""
    path = os.path.join(out, "landmarks.json")
    if not os.path.isfile(path):
        return {}
    with open(path) as f:
        manifest = json.load(f)
    entry = manifest.get("sprites", {}).get(lm.id)
    result = {}
    for size in SIZES:
        if entry is None or str(size) not in entry["sizes"]:
            continue
        r = entry["sizes"][str(size)]
        atlas = png_bytes(os.path.join(out, manifest["atlases"][str(size)]["image"]))
        ref = atlas[r["y"] : r["y"] + r["h"], r["x"] : r["x"] + r["w"]]
        sp = spin[size]
        bx, by = sp["base"]
        f0 = sp["frames"][0]
        sub = f0[by : by + r["h"], bx : bx + r["w"]]
        outside = f0.copy()
        outside[by : by + r["h"], bx : bx + r["w"]] = 0
        diff = np.abs(sub.astype(np.int16) - ref.astype(np.int16)) if sub.shape == ref.shape else None
        result[str(size)] = {
            "sizeMatches": sub.shape == ref.shape and tuple(sp["baseSize"]) == (r["w"], r["h"]),
            "anchorMatches": (round(sp["anchor"][0] - bx, 1), round(sp["anchor"][1] - by, 1))
            == (r["anchorX"], r["anchorY"]),
            "pixelsDiffering": None if diff is None else int((diff.max(axis=-1) > 0).sum()),
            "maxChannelDiff": None if diff is None else int(diff.max()),
            "maxAlphaOutsideBase": int(outside[..., 3].max()),
        }
    return result


def write_spin_sheet(sheet_dir: str, lm, spin: dict) -> str:
    """All frames per size in a row, on the night and the light map colour (anchor ticked on light)."""
    rows = []
    for size in SIZES:
        frames = spin[size]["frames"]
        h, w = frames[0].shape[:2]
        for name, colour in (("night", NIGHT_BG), ("light", LIGHT_BG)):
            row = solid(h + 16, len(frames) * (w + 16), colour)
            for i, rgba in enumerate(frames):
                x, y = i * (w + 16) + 8, 8
                composite_onto(row, rgba, x, y)
                if name == "light":
                    px, py = x + int(spin[size]["anchor"][0]), y + int(spin[size]["anchor"][1])
                    row[py, px - 2 : px + 3] = (255, 0, 160, 255)
            rows.append(row)
    width = max(r.shape[1] for r in rows)
    sheet = np.concatenate([np.pad(r, ((0, 0), (0, width - r.shape[1]), (0, 0)), mode="edge") for r in rows])
    os.makedirs(sheet_dir, exist_ok=True)
    path = os.path.join(sheet_dir, f"spin-{lm.id}-sheet.png")
    im.write_png(path, sheet)
    return path


def run_spin(args) -> None:
    lm = BY_ID.get(args.spin)
    if lm is None or not lm.spins:
        raise SystemExit(f"--spin {args.spin!r}: not a spinning landmark; spinning: "
                         f"{', '.join(x.id for x in LANDMARKS if x.spins)}")
    if args.frames < 1:
        raise SystemExit("--frames must be at least 1")
    work = os.path.abspath(args.work)
    device = [""]
    timings = {}
    camera = None
    t_all = time.perf_counter()
    for k in range(args.frames):
        t0 = time.perf_counter()
        meta = render_landmark(lm, work, device, args.gpu, args.backend, key=spin_key(lm, k),
                               spin=2 * math.pi * k / args.frames, camera=camera)
        camera = camera or meta["camera"]
        timings[spin_key(lm, k)] = {**meta["seconds"], "total": round(time.perf_counter() - t0, 2)}
        print(f"[landmarks] {spin_key(lm, k)} beauty {meta['seconds']['beauty']:5.2f} s  mask "
              f"{meta['seconds']['mask']:5.2f} s  {meta['resolution'][0]}x{meta['resolution'][1]}  on {device[0]}",
              flush=True)
    render_seconds = round(time.perf_counter() - t_all, 2)

    spin = make_spin_sprites(lm, args.frames, work)
    out = os.path.abspath(args.out)
    os.makedirs(out, exist_ok=True)
    manifest = {
        "formatVersion": FORMAT_VERSION,
        "generator": f"tools/landmarks/build.py --spin {lm.id}",
        "blender": bpy.app.version_string,
        "sprite": lm.id,
        "frames": args.frames,
        "rotation": f"one full turn in {args.frames} frames ({360 / args.frames:g} deg each), clockwise as the camera "
                    "sees it; only the wheel turns, the cabins stay upright",
        "anchor": "pixel in each frame where the landmark's ground centre is (the same in every frame); place it on "
                  "the hex centre",
        "base": "offset of the landmarks.json sprite inside a frame: frame 0 drawn at the anchor equals that sprite",
        "atlases": {},
        "sizes": {},
    }
    names = []
    for size in SIZES:
        frames = spin[size]["frames"]
        h, w = frames[0].shape[:2]
        cols = min(SPIN_COLUMNS, len(frames))
        n_rows = math.ceil(len(frames) / cols)
        atlas = np.zeros((GUTTER + n_rows * (h + GUTTER), GUTTER + cols * (w + GUTTER), 4), dtype=np.uint8)
        rects = []
        for i, rgba in enumerate(frames):
            x, y = GUTTER + (i % cols) * (w + GUTTER), GUTTER + (i // cols) * (h + GUTTER)
            atlas[y : y + h, x : x + w] = rgba
            rects.append({"x": x, "y": y, "w": w, "h": h})
        name = f"{lm.id}-spin-{size}.png"
        names.append(name)
        im.write_png(os.path.join(out, name), atlas)
        manifest["atlases"][str(size)] = {"image": name, "width": int(atlas.shape[1]), "height": int(atlas.shape[0])}
        ax, ay = spin[size]["anchor"]
        bx, by = spin[size]["base"]
        manifest["sizes"][str(size)] = {"w": w, "h": h, "anchorX": ax, "anchorY": ay, "baseX": bx, "baseY": by,
                                        "frames": rects}
    name = f"{lm.id}-spin.json"
    names.append(name)
    with open(os.path.join(out, name), "w") as f:
        json.dump(manifest, f, indent=2)
        f.write("\n")
    for n in names:
        print(f"[landmarks] wrote {os.path.join(out, n)} ({os.path.getsize(os.path.join(out, n)) / 1024:.1f} KiB)")
    check = compare_base(out, lm, spin)
    for size, c in check.items():
        print(f"[landmarks] frame 0 vs landmarks.json {lm.id} @{size}: {c}")
    print(f"[landmarks] spin render {render_seconds:.1f} s for {args.frames} frames on {device[0]}")
    if not args.no_sheets:
        sheet_dir = os.path.abspath(args.sheets)
        print(f"[landmarks] sheet {write_spin_sheet(sheet_dir, lm, spin)}")
        with open(os.path.join(sheet_dir, f"spin-{lm.id}-report.json"), "w") as f:
            json.dump({"device": device[0], "samples": scene.SAMPLES, "maskSamples": scene.MASK_SAMPLES,
                       "renderSeconds": render_seconds, "seconds": timings, "frame0VsSprite": check}, f, indent=2)


def main() -> None:
    args = parse_args()
    if args.spin:
        if args.only:
            raise SystemExit("--spin and --only exclude each other")
        run_spin(args)
        return
    only = [s for s in args.only.split(",") if s]
    for s in only:
        if s not in BY_ID:
            raise SystemExit(f"unknown landmark id {s!r}; known: {', '.join(BY_ID)}")
    work = os.path.abspath(args.work)
    timings = {}
    device = [""]
    for lm in LANDMARKS:
        cached = os.path.isfile(os.path.join(work, f"{lm.id}-meta.json"))
        if only and lm.id not in only:
            if not cached:
                raise SystemExit(f"{lm.id}: no cached render in {work}; run once without --only")
            continue
        t0 = time.perf_counter()
        meta = render_landmark(lm, work, device, args.gpu, args.backend)
        timings[lm.id] = {**meta["seconds"], "total": round(time.perf_counter() - t0, 2),
                          "resolution": meta["resolution"]}
        print(f"[landmarks] {lm.id:14s} beauty {meta['seconds']['beauty']:5.2f} s  mask "
              f"{meta['seconds']['mask']:5.2f} s  {meta['resolution'][0]}x{meta['resolution'][1]}  on {device[0]}",
              flush=True)

    sprites = {lm.id: make_sprites(lm, work) for lm in LANDMARKS}

    out = os.path.abspath(args.out)
    os.makedirs(out, exist_ok=True)
    manifest = {
        "formatVersion": FORMAT_VERSION,
        "generator": "tools/landmarks/build.py",
        "blender": bpy.app.version_string,
        "projection": {"camera": f"orthographic, looking north-east, {scene.CAM_ELEVATION_DEG:g} deg down",
                       "light": f"sun from the north-west, {scene.SUN_ELEVATION_DEG:g} deg up"},
        "anchor": "pixel in the sprite where the landmark's ground centre is; place it on the hex centre",
        "footprint": "nominal number of hexes the landmark covers (1, 3 or 7: centre hex plus rings)",
        "atlases": {},
        "sprites": {},
    }
    for size in SIZES:
        imgs = [sprites[lm.id][size]["rgba"] for lm in LANDMARKS]
        places, height = pack(imgs, ATLAS_WIDTH[size])
        atlas = np.zeros((height, ATLAS_WIDTH[size], 4), dtype=np.uint8)
        for (x, y), rgba in zip(places, imgs):
            atlas[y : y + rgba.shape[0], x : x + rgba.shape[1]] = rgba
        name = f"landmarks-{size}.png"
        im.write_png(os.path.join(out, name), atlas)
        manifest["atlases"][str(size)] = {"image": name, "width": ATLAS_WIDTH[size], "height": height}
        for lm, (x, y), rgba in zip(LANDMARKS, places, imgs):
            entry = manifest["sprites"].setdefault(lm.id, {"kind": lm.kind, "footprint": lm.footprint, "sizes": {}})
            ax, ay = sprites[lm.id][size]["anchor"]
            entry["sizes"][str(size)] = {"x": x, "y": y, "w": int(rgba.shape[1]), "h": int(rgba.shape[0]),
                                         "anchorX": ax, "anchorY": ay}
    with open(os.path.join(out, "landmarks.json"), "w") as f:
        json.dump(manifest, f, indent=2)
        f.write("\n")
    total = sum(os.path.getsize(os.path.join(out, f)) for f in os.listdir(out))
    print(f"[landmarks] wrote {out} ({total / 1024:.1f} KiB)")

    if not args.no_sheets:
        sheet_dir = os.path.abspath(args.sheets)
        for path in write_sheets(sheet_dir, sprites, args.screens):
            print(f"[landmarks] sheet {path}")
        if timings:
            with open(os.path.join(sheet_dir, "render-times.json"), "w") as f:
                json.dump({"device": device[0], "samples": scene.SAMPLES, "maskSamples": scene.MASK_SAMPLES,
                           "seconds": timings}, f, indent=2)


main()
