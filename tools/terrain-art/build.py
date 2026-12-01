"""Atlas4X terrain art: model each terrain-art cell in Blender, render it in the landmark studio, pack atlases.

Run headless through the pinned Blender (see README.md in this directory):

    scripts/blender.sh -b --factory-startup --python-exit-code 1 -P tools/terrain-art/build.py -- \
        --out web/src/assets/terrain-art [--only mountains-0,settlement-2-1] [--gpu N|all|cpu] [--backend optix|cuda]
        [--work DIR] [--sheets DIR] [--no-sheets]

A cell is one map hex as the landmark camera sees it (orthographic from the south-west, 30 degrees down, sun from
the north-west). Per cell: build the model (tagen/), render one-sample beauty passes plus three coverage masks
(objects, objects + decals, objects + decals + ground), then in numpy: split the layers, clip to the hex,
area-resample to each tier (128, 256 and 512 px per hex width), outline the objects like the landmark sprites,
crop and pack one atlas per group and tier, and write terrain-art.json. Same script + same Blender version =
byte-identical outputs.
"""

from __future__ import annotations

import argparse
import json
import math
import os
from pathlib import Path
import sys
import time

import bpy  # only importable inside Blender
import numpy as np

sys.dont_write_bytecode = True  # no __pycache__ in the repository (it is not git-ignored)
HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.abspath(os.path.join(HERE, "..", ".."))
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.join(REPO, "tools", "landmarks"))  # the shared studio, kit and imaging

from legend_thumbnails import write_thumbnails  # noqa: E402
from lmgen import imaging as im  # noqa: E402
from lmgen import scene  # noqa: E402
from tagen import cellkit, hexscene as hs, placement  # noqa: E402
from tagen.registry import BY_ID, CELLS, GROUPS  # noqa: E402
from tagen.industry import INDUSTRY  # noqa: E402
from tagen.regional import REGIONAL  # noqa: E402

FORMAT_VERSION = 1
TIERS = (128, 256, 512)  # atlas pixels per hex width
# Tiers each group ships. 256 px covers the largest zoom (240 CSS px per hex) on 1x screens. Settlements, the
# finest art, also get 512 px for 2x screens; the other groups would not fit the web app's 24 MiB texture budget
# at 512 px, so there they are magnified from 256 px.
GROUP_TIERS = {"ground": (128, 256), "relief": (128, 256), "trees": (128, 256), "settlements": (128, 256, 512)}
# Mipmaps for the tiers that are drawn minified; the 512 px tier is only used near 1:1 (see pickTier in the app).
MIPMAPS = {128: True, 256: True, 512: False}
OUTLINE = {128: 0.75, 256: 1.1, 512: 1.9}  # outline radius (px) per tier
HALO = {128: (0.6, 0.12), 256: (0.9, 0.15), 512: (1.4, 0.15)}  # light rim outside the outline: (extra px, opacity)
SHARPEN = {128: 0.35, 256: 0.25, 512: 0.18}
GUTTER = {128: 6, 256: 4, 512: 4}
PAGE_LIMIT = 1000 * 1024  # atlas PNGs stay under the repository's 1 MB file limit (split into pages above)
OUTLINE_COLOUR = "#0b1424"  # the night-atlas label halo colour, as on the landmark sprites
HALO_COLOUR = "#e4ebf3"
SHADOW_OPACITY = 0.6
HEX_INSET = 0.006  # the art stays this far (hex widths) inside the hex edge
DEFAULTS = {"ground_alpha": 0.45, "decal_alpha": 0.85}
COMPACT_CELLS = REGIONAL.keys() | INDUSTRY.keys()
NIGHT_BG = "#0f1b2d"
LIGHT_BG = "#f4f6f8"
# terrain class fills of the release palette (contact sheets only)
FILLS = {"water": "#3b78b8", "glacier": "#74c7ec", "mountains": "#8a6a55", "hills": "#c9a464",
         "valley": "#3f9a4c", "plains": "#e6dd8c", "grassland": "#a7d17c"}


def parse_args():
    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    p = argparse.ArgumentParser(prog="build.py", description=__doc__.split("\n\n")[0])
    p.add_argument("--out", required=True, help="output directory for the atlases and terrain-art.json")
    p.add_argument("--only", default="", help="comma-separated cell ids to re-render; others reuse cached renders")
    p.add_argument("--gpu", default=os.environ.get("ATLAS_BLENDER_GPU") or "cpu",
                   help="GPU index in PCI order, 'all' or 'cpu' (ATLAS_BLENDER_GPU; default cpu)")
    p.add_argument("--backend", default=os.environ.get("ATLAS_BLENDER_BACKEND") or "cuda", choices=("optix", "cuda"),
                   help="Cycles GPU backend (ATLAS_BLENDER_BACKEND; default cuda)")
    p.add_argument("--reuse-atlas", type=Path,
                   help="with --only: reuse unselected cells from an existing terrain-art package")
    p.add_argument("--work", default=os.path.join(REPO, "data", "terrain-art", "work"), help="render cache")
    p.add_argument("--sheets", default=os.path.join(REPO, "data", "terrain-art"), help="contact sheet directory")
    p.add_argument("--no-sheets", action="store_true", help="skip the contact sheets")
    p.add_argument("--render-only", action="store_true", help="render into the cache, write no atlases")
    p.add_argument("--preview", action="store_true",
                   help="with --only: render those cells and write preview-<id>.png sheets, no atlases")
    p.add_argument("--placement-only", action="store_true",
                   help="generate placement metadata from geometry without rendering")
    p.add_argument("--smoke", action="store_true", help="CPU-only low-sample preview or render cache")
    args = p.parse_args(argv)
    if args.gpu not in ("all", "cpu") and not (args.gpu.isascii() and args.gpu.isdecimal()):
        p.error("--gpu must be a non-negative GPU index, 'all' or 'cpu'")
    if args.reuse_atlas and not args.only:
        p.error("--reuse-atlas requires --only")
    if args.smoke and (args.gpu != "cpu" or not (args.preview or args.render_only)):
        p.error("--smoke requires CPU and --preview or --render-only")
    return args


# ---------------------------------------------------------------------------------------------------------------
# Rendering


def build_model(spec):
    C = cellkit.Cell(spec.id, spec.seed)
    params = dict(DEFAULTS)
    params.update(spec.build(C) or {})
    return C, params


def render_cell(spec, work: str, gpu: str, backend: str) -> dict:
    scene.clear_scene()
    cellkit.reset()
    desc = scene.setup_render(gpu, backend.upper())
    scene.build_studio()
    hs.frame_camera()
    C, params = build_model(spec)
    objs, decals, grounds = C.objects()
    catcher = [bpy.context.scene.objects["ground"]]
    os.makedirs(work, exist_ok=True)
    tmp = os.path.join(work, f"{spec.id}-pass.exr")
    t0 = time.perf_counter()
    beauty = hs.render_passes(tmp, hs.SAMPLES, hidden=catcher if spec.id in COMPACT_CELLS else [])
    t1 = time.perf_counter()
    masks = {"o": hs.render_passes(tmp, hs.MASK_SAMPLES, hidden=decals + grounds + catcher)[..., 3]}
    if decals:
        masks["od"] = hs.render_passes(tmp, hs.MASK_SAMPLES, hidden=grounds + catcher)[..., 3]
    if grounds:
        masks["odg"] = hs.render_passes(tmp, hs.MASK_SAMPLES, hidden=catcher)[..., 3]
    t2 = time.perf_counter()
    np.savez_compressed(os.path.join(work, f"{spec.id}-render.npz"), beauty=beauty, **masks)
    meta = {
        "id": spec.id,
        "params": params,
        "objects": [len(objs), len(decals), len(grounds)],
        "resolution": [bpy.context.scene.render.resolution_x, bpy.context.scene.render.resolution_y],
        "seconds": {"beauty": round(t1 - t0, 2), "masks": round(t2 - t1, 2)},
        "device": desc,
    }
    with open(os.path.join(work, f"{spec.id}-meta.json"), "w") as f:
        json.dump(meta, f, indent=2)
    return meta


# ---------------------------------------------------------------------------------------------------------------
# Post-processing


_HEX_MASK = {}


def hex_mask_render() -> np.ndarray:
    if "render" not in _HEX_MASK:
        _HEX_MASK["render"] = hs.hex_mask(HEX_INSET)
    return _HEX_MASK["render"]


def edge_fade_render(width: float, floor: float) -> np.ndarray:
    """Per render pixel: 1 inside, easing to `floor` at the (inset) hex edge over `width` hex widths. Cells that
    set `edge_fade` [width, floor] fade their decals and ground towards the edge so neighbouring hexes join."""
    key = ("fade", width, floor)
    if key not in _HEX_MASK:
        res_x, res_y = hs.render_size()
        x = np.abs((np.arange(res_x)[None, :] + 0.5 - hs.MARGIN_PX) / hs.RENDER_PX - 0.5)
        y = np.abs((np.arange(res_y)[:, None] + 0.5 - hs.MARGIN_PX) / hs.RENDER_PX - hs.HALF_H)
        # distance to the nearest edge: vertical sides at |x| = 1/2, slanted edges with normals at +-60 degrees
        d = 0.5 - np.maximum(x, 0.5 * x + math.sqrt(3) / 2 * y) - HEX_INSET
        t = np.clip(d / width, 0.0, 1.0)
        _HEX_MASK[key] = floor + (1.0 - floor) * t * t * (3 - 2 * t)
    return _HEX_MASK[key]


def tier_weights(tier: int):
    """Area-resampling matrices from the render raster to a tier raster (origin at the hex box's top-left)."""
    res_x, res_y = hs.render_size()
    scale = tier / hs.RENDER_PX
    off = -hs.MARGIN_PX * scale
    out_w, out_h = tier, math.ceil(2 * hs.HALF_H * tier)
    return im.area_weights(res_y, out_h, scale, off), im.area_weights(res_x, out_w, scale, off)


def contact_shadow(alpha: np.ndarray, tier: int) -> np.ndarray:
    """A short soft shadow under the approved compact parcels, without full-hex transparent tails."""
    offset = max(1, round(tier / 256))
    h, w = alpha.shape
    edge = im.dilate(alpha, OUTLINE[tier] + 1)
    shadow = np.pad(edge, ((offset, 0), (offset, 0)))[:h, :w]
    return shadow * 0.24


def make_cell(spec, work: str) -> dict:
    """The cell at every tier: {tier: {"rgba": uint8 (h, w, 4) cropped, "offset": (ox, oy)}}."""
    with open(os.path.join(work, f"{spec.id}-meta.json")) as f:
        meta = json.load(f)
    with np.load(os.path.join(work, f"{spec.id}-render.npz")) as data:
        beauty = data["beauty"].astype(np.float64)
        mo = np.clip(data["o"].astype(np.float64), 0, 1)
        mod = np.clip(data["od"].astype(np.float64), 0, 1) if "od" in data else mo
        modg = np.clip(data["odg"].astype(np.float64), 0, 1) if "odg" in data else mod
    mod = np.maximum(mod, mo)
    modg = np.maximum(modg, mod)
    params = meta["params"]
    hm = hex_mask_render()
    colour = np.clip(beauty[..., :3] / np.maximum(modg, 1e-4)[..., None], 0.0, 1.0)  # geometry colour, straight
    a_obj = mo * hm
    a_rest = ((mod - mo) * params["decal_alpha"] + (modg - mod) * params["ground_alpha"]) * hm
    if params.get("edge_fade"):
        a_rest = a_rest * edge_fade_render(*params["edge_fade"])
    compact = spec.id in COMPACT_CELLS
    a_shadow = None if compact else np.clip(beauty[..., 3] - modg, 0.0, 1.0) * SHADOW_OPACITY * hm
    obj = np.concatenate([colour * a_obj[..., None], a_obj[..., None]], axis=-1)
    rest = np.concatenate([colour * a_rest[..., None], a_rest[..., None]], axis=-1)
    out = {}
    for tier in GROUP_TIERS[spec.group]:
        wy, wx = tier_weights(tier)
        o = im.unsharp(im.resample(obj, wy, wx), SHARPEN[tier])
        r = im.resample(rest, wy, wx)
        hm_t = im.resample(hm[..., None], wy, wx)[..., 0]
        oa = o[..., 3]
        sh = (im.resample(a_shadow[..., None], wy, wx)[..., 0] if a_shadow is not None
              else contact_shadow(oa, tier) * hm_t)
        layers = [r, im.flat_layer(np.clip(im.dilate(oa, OUTLINE[tier] + HALO[tier][0]), 0, 1) * hm_t, HALO_COLOUR,
                                   HALO[tier][1]),
                  im.flat_layer(sh, "#000000"),
                  im.flat_layer(np.clip(im.dilate(oa, OUTLINE[tier]), 0, 1) * hm_t, OUTLINE_COLOUR), o]
        img = layers[0]
        for layer in layers[1:]:
            img = im.over(layer, img)
        rgba = im.to_straight_srgb8(img)
        alpha = rgba[..., 3]
        rows = np.where(alpha.max(axis=1) > 0)[0]
        cols = np.where(alpha.max(axis=0) > 0)[0]
        if len(rows) == 0:
            r0 = r1 = c0 = c1 = 0
        else:
            r0, r1 = max(int(rows[0]) - 1, 0), min(int(rows[-1]) + 2, rgba.shape[0])
            c0, c1 = max(int(cols[0]) - 1, 0), min(int(cols[-1]) + 2, rgba.shape[1])
        crop = rgba[r0:max(r1, r0 + 1), c0:max(c1, c0 + 1)]
        out[tier] = {"rgba": crop, "offset": (c0, r0), "full": rgba}
    return out


# ---------------------------------------------------------------------------------------------------------------
# Atlases, manifest, contact sheets


def _shelf(images: list, order: list, width: int, g: int):
    x = y = g
    row_h = 0
    places = [None] * len(images)
    for i in order:
        h, w = images[i].shape[:2]
        if x + w + g > width:
            x, y = g, y + row_h + g
            row_h = 0
        places[i] = (x, y)
        x += w + g
        row_h = max(row_h, h)
    return places, y + row_h + g


def pack(images: list, tier: int):
    """Shelf packing, tallest first (ties in registry order), at the width that gives the smallest atlas.
    Returns placements [(x, y)] in input order, width and height."""
    g = GUTTER[tier]
    order = sorted(range(len(images)), key=lambda i: (-images[i].shape[0], i))
    widest = max(im_.shape[1] for im_ in images) + 2 * g
    area = sum((im_.shape[0] + g) * (im_.shape[1] + g) for im_ in images)
    best = None
    for width in range(widest, max(widest, int(math.sqrt(area) * 2.2)) + 1, 4):
        places, height = _shelf(images, order, width, g)
        # smallest area, but no side over 2048 px where possible (texture size limits of small GPUs)
        key = (max(width, height) > 2048, width * height, width)
        if best is None or key < best[0]:
            best = (key, places, width, height)
    return best[1], best[2], best[3]


def write_pages(out: str, group: str, tier: int, specs: list, cells: dict) -> list:
    """Packs a group's cells at one tier into one atlas PNG, split into pages (contiguous runs of cells) while a
    PNG would exceed PAGE_LIMIT. Returns [(name, width, height, bytes, specs, places)]."""
    tmp = os.path.join(out, f".terrain-{group}-{tier}.tmp.png")

    def split(part: list) -> list:
        imgs = [cells[spec.id][tier]["rgba"] for spec in part]
        places, width, height = pack(imgs, tier)
        atlas = np.zeros((height, width, 4), dtype=np.uint8)
        for (x, y), rgba in zip(places, imgs):
            atlas[y : y + rgba.shape[0], x : x + rgba.shape[1]] = rgba
        im.write_png(tmp, atlas)
        size = os.path.getsize(tmp)
        if size <= PAGE_LIMIT or len(part) == 1:
            with open(tmp, "rb") as f:
                return [(f.read(), width, height, size, part, places)]
        half = (len(part) + 1) // 2
        return split(part[:half]) + split(part[half:])

    # At 256 px only the smaller page has to coexist with the complete 512 px tier.
    # Group urban settlements together so the rural page fits in the remaining residency budget.
    if group == "settlements":
        standard = [spec for spec in specs if spec.id.startswith("settlement-")]
        regional = [spec for spec in specs if spec.id in REGIONAL]
        industry = [spec for spec in specs if spec.id in INDUSTRY]
        if tier == 256:
            city = [spec for spec in regional if spec.id.startswith(("gruenderzeit-", "housing-estate-"))]
            farms = [spec for spec in regional if spec not in city]
            banks = [standard + industry + city, farms]
        else:
            banks = [standard, industry, regional]
    else:
        banks = [specs]
    pages = [page for bank in banks for page in split(bank)]
    os.remove(tmp)
    written = []
    for index, (data, width, height, size, part, places) in enumerate(pages):
        single_name = len(pages) == 1 or (group == "settlements" and tier < 512 and index == 0)
        name = f"terrain-{group}-{tier}.png" if single_name else f"terrain-{group}-{tier}-p{index}.png"
        with open(os.path.join(out, name), "wb") as f:
            f.write(data)
        written.append((name, width, height, size, part, places))
    return written


def hex_rgba(h: int, w: int, colour: str, tier: int) -> np.ndarray:
    """A filled hex of the cell raster size (for the contact sheets)."""
    c = colour.lstrip("#")
    out = np.zeros((h, w, 4), dtype=np.uint8)
    yy, xx = np.mgrid[0:h, 0:w]
    x = np.abs((xx + 0.5) / tier - 0.5)
    y = np.abs((yy + 0.5) / tier - hs.HALF_H)
    inside = (x <= 0.5) & (y + x * math.tan(math.radians(30)) <= hs.HALF_H)
    out[inside] = (int(c[0:2], 16), int(c[2:4], 16), int(c[4:6], 16), 255)
    return out


def write_sheets(sheet_dir: str, cells: dict) -> list:
    """Per tier: every cell on the night and light backgrounds, and over its terrain fill (base cells) or a neutral
    fill (detail cells)."""
    os.makedirs(sheet_dir, exist_ok=True)
    written = []
    for tier in TIERS:
        items = [(spec, cells[spec.id][tier]) for spec in CELLS if tier in cells[spec.id]]
        cw, ch = tier + 12, math.ceil(2 * hs.HALF_H * tier) + 12
        cols = 9
        rows = math.ceil(len(items) / cols)
        for name in ("night", "light", "fill"):
            bg = NIGHT_BG if name == "night" else LIGHT_BG
            sheet = np.zeros((rows * ch, cols * cw, 4), dtype=np.uint8)
            c = bg.lstrip("#")
            sheet[...] = (int(c[0:2], 16), int(c[2:4], 16), int(c[4:6], 16), 255)
            for i, (spec, item) in enumerate(items):
                x0, y0 = (i % cols) * cw + 6, (i // cols) * ch + 6
                full = item["full"]
                if name == "fill":
                    _composite(sheet, hex_rgba(*full.shape[:2], _fill(spec), tier), x0, y0)
                _composite(sheet, full, x0, y0)
            path = os.path.join(sheet_dir, f"sheet-{tier}-{name}.png")
            im.write_png(path, sheet)
            written.append(path)
    return written


def _composite(bg8: np.ndarray, sprite8: np.ndarray, x: int, y: int) -> None:
    h, w = sprite8.shape[:2]
    region = bg8[y : y + h, x : x + w].astype(np.float64) / 255.0
    sp = sprite8.astype(np.float64) / 255.0
    a = sp[..., 3:4]
    rgb = im.linear_to_srgb(im.srgb_to_linear(sp[..., :3]) * a + im.srgb_to_linear(region[..., :3]) * (1 - a))
    bg8[y : y + h, x : x + w, :3] = np.floor(rgb * 255 + 0.5).astype(np.uint8)


def prettier_json(value, indent: int = 0) -> str:
    """JSON in the web app's Prettier style (`make check`): objects expanded, two-space indent; arrays of
    numbers on one line; arrays of objects expanded."""
    pad, inner = "  " * indent, "  " * (indent + 1)
    if isinstance(value, dict):
        if not value:
            return "{}"
        items = [f"{inner}{json.dumps(k)}: {prettier_json(v, indent + 1)}" for k, v in value.items()]
        return "{\n" + ",\n".join(items) + "\n" + pad + "}"
    if isinstance(value, list):
        if all(not isinstance(v, (dict, list)) for v in value):
            return "[" + ", ".join(json.dumps(v) for v in value) + "]"
        return "[\n" + ",\n".join(inner + prettier_json(v, indent + 1) for v in value) + "\n" + pad + "]"
    return json.dumps(value)


def write_previews(sheet_dir: str, specs: list, work: str) -> None:
    """One image per cell: every tier on its terrain fill, on night and on light."""
    os.makedirs(sheet_dir, exist_ok=True)
    for spec in specs:
        cell = make_cell(spec, work)
        tiers = sorted(cell)
        widths = [t + 12 for t in tiers]
        h = math.ceil(2 * hs.HALF_H * tiers[-1]) + 12
        sheet = np.zeros((3 * h, sum(widths), 4), dtype=np.uint8)
        for row, bg in enumerate((None, NIGHT_BG, LIGHT_BG)):
            x = 0
            for t, w in zip(tiers, widths):
                full = cell[t]["full"]
                if bg is None:
                    sheet[row * h:(row + 1) * h, x:x + w] = (40, 40, 40, 255)
                    _composite(sheet, hex_rgba(*full.shape[:2], _fill(spec), t), x + 6, row * h + 6)
                else:
                    c = bg.lstrip("#")
                    sheet[row * h:(row + 1) * h, x:x + w] = (int(c[0:2], 16), int(c[2:4], 16), int(c[4:6], 16), 255)
                _composite(sheet, full, x + 6, row * h + 6)
                x += w
        path = os.path.join(sheet_dir, f"preview-{spec.id}.png")
        im.write_png(path, sheet)
        print(f"[terrain-art] preview {path}")


def _fill(spec) -> str:
    if spec.group in ("ground", "relief"):
        return FILLS[spec.id.rsplit("-", 1)[0]]
    if spec.id.startswith("conifer"):
        return FILLS["mountains"]
    if spec.id.startswith("broadleaf"):
        return FILLS["grassland"]
    return FILLS["plains"]


def reuse_cells(source: Path, specs) -> dict:
    """Read previously baked cells losslessly, keeping their offsets in the untrimmed hex."""
    with (source / "terrain-art.json").open() as f:
        manifest = json.load(f)
    images = {}
    cells = {}
    for spec in specs:
        entry = manifest["cells"].get(spec.id, {})
        tiers = {}
        for tier in GROUP_TIERS[spec.group]:
            level = str(tier)
            rect = entry.get("tiers", {}).get(level)
            if rect is None or entry.get("group") != spec.group:
                raise SystemExit(f"{spec.id}: no {tier} px cell in {source}; include it in --only")
            page, x, y, w, h, ox, oy = rect
            name = manifest["groups"][spec.group][level]["pages"][page]["image"]
            if name not in images:
                images[name] = np.floor(im.load_png(str(source / name)) * 255 + 0.5).astype(np.uint8)
            rgba = images[name][y : y + h, x : x + w]
            full = np.zeros((math.ceil(2 * hs.HALF_H * tier), tier, 4), dtype=np.uint8)
            full[oy : oy + h, ox : ox + w] = rgba
            tiers[tier] = {"rgba": rgba, "offset": (ox, oy), "full": full}
        cells[spec.id] = tiers
    return cells


def write_placement(out):
    records = {}
    for spec in CELLS:
        scene.clear_scene()
        cellkit.reset()
        cell, _ = build_model(spec)
        records[spec.id] = placement.describe(cell, spec.group)
    os.makedirs(out, exist_ok=True)
    with open(os.path.join(out, "terrain-placement.json"), "w") as f:
        f.write(prettier_json({"formatVersion": 1, "cells": records}) + "\n")


def main() -> None:
    args = parse_args()
    only = [s for s in args.only.split(",") if s]
    for s in only:
        if s not in BY_ID:
            raise SystemExit(f"unknown cell id {s!r}; known: {', '.join(BY_ID)}")
    if args.placement_only:
        write_placement(args.out)
        return
    if args.smoke:
        hs.RENDER_PX, hs.MARGIN_PX, hs.SAMPLES, hs.MASK_SAMPLES = 768, 16, 8, 4
    work = os.path.abspath(args.work)
    timings = {}
    device = ""
    for spec in CELLS:
        cached = os.path.isfile(os.path.join(work, f"{spec.id}-meta.json"))
        if only and spec.id not in only:
            if not cached and not (args.reuse_atlas or args.render_only or args.preview):
                raise SystemExit(f"{spec.id}: no cached render in {work}; run once without --only")
            continue
        t0 = time.perf_counter()
        meta = render_cell(spec, work, args.gpu, args.backend)
        device = meta["device"]
        timings[spec.id] = {**meta["seconds"], "total": round(time.perf_counter() - t0, 2)}
        print(f"[terrain-art] {spec.id:16s} beauty {meta['seconds']['beauty']:6.2f} s  masks "
              f"{meta['seconds']['masks']:5.2f} s  objects {meta['objects']}  on {device}", flush=True)
    if args.render_only:
        return
    if args.preview:
        write_previews(os.path.abspath(args.sheets), [BY_ID[s] for s in only], work)
        return

    cells = (
        reuse_cells(args.reuse_atlas.resolve(), [spec for spec in CELLS if spec.id not in only])
        if args.reuse_atlas else {}
    )
    cells.update({spec.id: make_cell(spec, work) for spec in CELLS if spec.id not in cells})
    out = os.path.abspath(args.out)
    os.makedirs(out, exist_ok=True)
    manifest = {
        "formatVersion": FORMAT_VERSION,
        "generator": "tools/terrain-art/build.py",
        "blender": bpy.app.version_string,
        "projection": f"orthographic, looking north-east, {scene.CAM_ELEVATION_DEG:g} deg down; "
                      f"sun from the north-west, {scene.SUN_ELEVATION_DEG:g} deg up",
        "cell": "tier = atlas pixels per hex width; a cell raster spans the hex box (width 1, height 2/sqrt(3)) "
                "from its top-left corner; rect = [page, x, y, w, h, offsetX, offsetY]: the atlas page, the cropped "
                "art in it and its offset in the cell raster",
        "groups": {},
        "cells": {},
    }
    for name in os.listdir(out):
        if name.startswith("terrain-") and name.endswith(".png"):
            os.remove(os.path.join(out, name))  # pages of an earlier layout
    total = 0
    for group in GROUPS:
        specs = [spec for spec in CELLS if spec.group == group]
        manifest["groups"][group] = {}
        for tier in GROUP_TIERS[group]:
            pages = write_pages(out, group, tier, specs, cells)
            manifest["groups"][group][str(tier)] = {
                "mipmaps": MIPMAPS[tier],
                "pages": [{"image": name, "width": width, "height": height, "bytes": size}
                          for name, width, height, size, _, _ in pages],
            }
            for page, (name, width, height, size, part, places) in enumerate(pages):
                total += size
                for spec, (x, y) in zip(part, places):
                    rgba = cells[spec.id][tier]["rgba"]
                    entry = manifest["cells"].setdefault(spec.id, {"group": group, "tiers": {}})
                    ox, oy = cells[spec.id][tier]["offset"]
                    entry["tiers"][str(tier)] = [page, x, y, int(rgba.shape[1]), int(rgba.shape[0]), ox, oy]
                print(f"[terrain-art] {name:30s} {width}x{height}  {size / 1024:7.1f} KiB", flush=True)
    # keep the cells in registry order in the manifest
    manifest["cells"] = {spec.id: manifest["cells"][spec.id] for spec in CELLS}
    with open(os.path.join(out, "terrain-art.json"), "w") as f:
        f.write(prettier_json(manifest))
        f.write("\n")
    write_thumbnails(Path(out))
    write_placement(out)
    print(f"[terrain-art] wrote {out} ({total / 1024:.1f} KiB of atlases)")

    if not args.no_sheets:
        sheet_dir = os.path.abspath(args.sheets)
        for path in write_sheets(sheet_dir, cells):
            print(f"[terrain-art] sheet {path}")
        if timings:
            with open(os.path.join(sheet_dir, "render-times.json"), "w") as f:
                json.dump({"device": device, "samples": hs.SAMPLES, "maskSamples": hs.MASK_SAMPLES,
                           "seconds": timings}, f, indent=2)


if __name__ == "__main__":
    main()
