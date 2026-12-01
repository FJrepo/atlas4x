"""Atlas4X isotype figures: model pictogram figures in Blender, render them in the landmark studio, pack atlases.

Run headless through the pinned Blender (see README.md in this directory):

    scripts/blender.sh -b --factory-startup --python-exit-code 1 -P tools/iso-art/build.py -- \
        --out web/src/assets/iso-art [--only occupation-industry,commute-car] [--gpu N|all|cpu]
        [--backend optix|cuda] [--work DIR] [--sheets DIR] [--no-sheets]

Per figure: build the model (isogen/), frame the shared camera at one fixed scale, render one-sample passes
(beauty with a shadow catcher, an object mask, an accent mask with every non-accent part as a holdout), then in
numpy: split figure and contact shadow, area-resample to each tier (cell height in px), outline like the landmark
sprites, and build three layers: `neutral` (the figure with its accent parts in grey), `accent` (the accent parts'
shading as grey, alpha = accent coverage; multiply by any colour to recolour) and `colour` (neutral + accent in
the figure's default accent). One PNG per tier holds the three layers as bands; iso-art.json maps keys to cells.
Same script + same Blender version = byte-identical outputs.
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
HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.abspath(os.path.join(HERE, "..", ".."))
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.join(REPO, "tools", "landmarks"))  # the shared studio, kit and imaging

from lmgen import imaging as im  # noqa: E402
from lmgen import scene  # noqa: E402
from isogen import studio  # noqa: E402
from isogen.figkit import Fig  # noqa: E402
from isogen.registry import BY_KEY, FIGURES, GROUPS  # noqa: E402

FORMAT_VERSION = 1
# Cell heights in px. 1x screens: 20, 24, 28 (figures shown 18-28 CSS px tall); 2x screens: 40, 48, 56.
TIERS = (20, 24, 28, 40, 48, 56)
INSPECT = 120  # a large size for the inspection sheet only (not in the atlas)
OUTLINE = {20: 0.7, 24: 0.8, 28: 0.9, 40: 1.15, 48: 1.3, 56: 1.45, 120: 2.4}  # outline radius in px
HALO = {20: (0.6, 0.32), 24: (0.65, 0.3), 28: (0.7, 0.28), 40: (0.8, 0.24), 48: (0.9, 0.22), 56: (1.0, 0.2),
        120: (1.6, 0.2)}
SHARPEN = {20: 0.5, 24: 0.45, 28: 0.4, 40: 0.32, 48: 0.28, 56: 0.25, 120: 0.15}
ATLAS_WIDTH = {20: 320, 24: 384, 28: 448, 40: 640, 48: 768, 56: 896}
GUTTER = 2
LAYERS = ("colour", "neutral", "accent")
OUTLINE_COLOUR = "#0b1424"  # the night-atlas label halo colour, as on the landmark sprites
HALO_COLOUR = "#e4ebf3"
SHADOW_OPACITY = 0.5
# Linear luminance of the accent grey in full key light: the accent layer maps it to 1.0 (white), so a recolour
# shows the chosen colour on lit faces and darker shades of it on faces turned away from the sun.
ACCENT_FULL_LIGHT = 0.40
PAGE_LIMIT = 1000 * 1024  # repository limit for a single file (1 MB)
# Contact sheet backgrounds: night panel, light paper, light theme panel (web/src/styles.scss)
BACKGROUNDS = {"night": "#132238", "paper": "#f7f8f2", "light": "#fffef9"}
# Recolour demo on the sheets: a categorical row as the web app might tint it (night tokens + Viridis anchors)
DEMO_TINTS = ("#6fd3c1", "#d8b45a", "#ff8a7a", "#5aa6e0", "#8cf0b6", "#ffd166", "#3b528b", "#21918c", "#b2182b",
              "#fde725")
PROBLEMS: list = []  # cells whose art touches the top or bottom edge (reported after the sheets are written)


def parse_args():
    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    p = argparse.ArgumentParser(prog="build.py", description=__doc__.split("\n\n")[0])
    p.add_argument("--out", required=True, help="output directory for the atlases and iso-art.json")
    p.add_argument("--only", default="", help="comma-separated keys to re-render; others reuse cached renders")
    p.add_argument("--gpu", default=os.environ.get("ATLAS_BLENDER_GPU") or "cpu",
                   help="GPU index in PCI order, 'all' or 'cpu' (ATLAS_BLENDER_GPU; default cpu)")
    p.add_argument("--backend", default=os.environ.get("ATLAS_BLENDER_BACKEND") or "cuda", choices=("optix", "cuda"),
                   help="Cycles GPU backend (ATLAS_BLENDER_BACKEND; default cuda)")
    p.add_argument("--work", default=os.path.join(REPO, "data", "iso-art", "work"), help="render cache")
    p.add_argument("--sheets", default=os.path.join(REPO, "data", "iso-art"), help="contact sheet directory")
    p.add_argument("--no-sheets", action="store_true", help="skip the contact sheets")
    return p.parse_args(argv)


# ---------------------------------------------------------------------------------------------------------------
# Rendering


def render_figure(fig, work: str, gpu: str, backend: str) -> dict:
    scene.clear_scene()
    desc = scene.setup_render(gpu, backend.upper())
    scene.build_studio()
    F = Fig(fig.key)
    fig.build(F)
    frame = studio.frame_camera(fig.shadow_radius)
    if frame["vmax"] > studio.V_TOP - 0.02 or frame["vmin"] < -studio.V_BOTTOM + 0.02:
        raise SystemExit(f"{fig.key}: model spans {frame['vmin']:.2f}..{frame['vmax']:.2f} camera units, outside the "
                         f"fixed frame -{studio.V_BOTTOM}..{studio.V_TOP}; make it smaller")
    sc = bpy.context.scene
    catcher = [sc.objects["ground"]]
    accent = F.accent_objects()
    others = [ob for ob in sc.objects if ob.type == "MESH" and ob.name != "ground" and ob not in accent]
    os.makedirs(work, exist_ok=True)
    tmp = os.path.join(work, f"{fig.key}-pass.exr")
    t0 = time.perf_counter()
    beauty = studio.render_passes(tmp, studio.SAMPLES, hidden=[], holdout=[])
    t1 = time.perf_counter()
    obj = studio.render_passes(tmp, studio.MASK_SAMPLES, hidden=catcher, holdout=[])[..., 3]
    acc = studio.render_passes(tmp, studio.MASK_SAMPLES, hidden=catcher, holdout=others)[..., 3]
    t2 = time.perf_counter()
    np.savez_compressed(os.path.join(work, f"{fig.key}-render.npz"), beauty=beauty, obj=obj, acc=acc)
    meta = {
        "key": fig.key,
        "frame": {k: v for k, v in frame.items() if k not in ("vmax", "vmin")},
        "anchor": [-frame["x0"] * studio.PPU, frame["y1"] * studio.PPU],
        "resolution": [sc.render.resolution_x, sc.render.resolution_y],
        "objects": {"accent": len(accent), "other": len(others)},
        "seconds": {"beauty": round(t1 - t0, 2), "masks": round(t2 - t1, 2)},
        "device": desc,
    }
    with open(os.path.join(work, f"{fig.key}-meta.json"), "w") as f:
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


def srgb8_tint(accent8: np.ndarray, tint: str) -> np.ndarray:
    """The accent layer multiplied by a colour, as the web app does it (sRGB values times the sRGB tint)."""
    c = tint.lstrip("#")
    t = np.array([int(c[i : i + 2], 16) for i in (0, 2, 4)], dtype=np.float64) / 255.0
    out = accent8.astype(np.float64) / 255.0
    out[..., :3] *= t
    return out


def over_srgb(top: np.ndarray, bottom8: np.ndarray) -> np.ndarray:
    """Straight-alpha `top` (floats) over straight-alpha `bottom8` (uint8), blended in sRGB like a browser."""
    b = bottom8.astype(np.float64) / 255.0
    at, ab = top[..., 3:4], b[..., 3:4]
    a = at + ab * (1 - at)
    rgb = np.where(a > 1e-9, (top[..., :3] * at + b[..., :3] * ab * (1 - at)) / np.maximum(a, 1e-9), 0.0)
    out = np.floor(np.concatenate([rgb, a], axis=-1) * 255.0 + 0.5).astype(np.uint8)
    out[out[..., 3] == 0] = 0
    return out


def make_cells(fig, work: str, stats: dict) -> dict:
    with open(os.path.join(work, f"{fig.key}-meta.json")) as f:
        meta = json.load(f)
    with np.load(os.path.join(work, f"{fig.key}-render.npz")) as data:
        beauty = data["beauty"].astype(np.float64)
        a_obj = np.clip(data["obj"].astype(np.float64), 0.0, 1.0)
        a_acc = np.minimum(np.clip(data["acc"].astype(np.float64), 0.0, 1.0), a_obj)
    H, W = a_obj.shape
    obj = beauty.copy()
    obj[..., 3] = a_obj
    obj[..., :3] = np.minimum(obj[..., :3], a_obj[..., None])
    a_shadow = np.clip((beauty[..., 3] - a_obj) / np.maximum(1.0 - a_obj, 1e-3), 0.0, 1.0)
    a_shadow[a_obj > 0.999] = 0.0
    r = fig.shadow_radius
    fade = 1.0 - np.clip((ground_distance(meta["frame"], H, W) - 0.6 * r) / (0.4 * r), 0.0, 1.0)
    a_shadow *= fade * fade * (3 - 2 * fade) * SHADOW_OPACITY
    # shadows that reach the bottom of the fixed frame (wing tips of the plane) ease out over its last rows
    ramp = np.clip((H - 1 - np.arange(H)) / (0.1 * H), 0.0, 1.0)
    a_shadow *= ramp[:, None]

    # accent shading statistics (for tuning ACCENT_FULL_LIGHT): luminance of fully covered accent pixels
    lum_w = np.array([0.2126, 0.7152, 0.0722])
    inner = a_acc > 0.999
    if inner.any():
        lum = (obj[inner][:, :3] / np.maximum(a_obj[inner][:, None], 1e-6)) @ lum_w
        stats[fig.key] = [round(float(np.percentile(lum, q)), 4) for q in (5, 50, 95, 99)]

    out = {}
    for T in TIERS + (INSPECT,):
        s = T / H
        out_w = int(math.ceil(W * s - 1e-6))
        wy = im.area_weights(H, T, s)
        wx = im.area_weights(W, out_w, s)
        o = im.unsharp(im.resample(obj, wy, wx), SHARPEN[T])
        ao = np.clip(im.resample(a_obj[..., None], wy, wx)[..., 0], 0.0, 1.0)
        aa = np.clip(im.resample(a_acc[..., None], wy, wx)[..., 0], 0.0, 1.0)
        sh = im.resample(a_shadow[..., None], wy, wx)[..., 0]
        outline = im.flat_layer(np.clip(im.dilate(ao, OUTLINE[T]), 0, 1), OUTLINE_COLOUR)
        halo = im.flat_layer(np.clip(im.dilate(ao, OUTLINE[T] + HALO[T][0]), 0, 1), HALO_COLOUR, HALO[T][1])
        neutral = im.over(o, im.over(outline, im.over(im.flat_layer(sh, "#000000"), halo)))
        for row, name in ((0, "top"), (T - 1, "bottom")):
            if outline[row, :, 3].max() > 0.1:
                PROBLEMS.append(f"{fig.key}: figure touches the {name} of the {T} px cell")
        # accent layer: grey shading (1.0 = accent grey in full light), alpha = accent coverage
        straight = np.where(ao[..., None] > 1e-6, o[..., :3] / np.maximum(ao[..., None], 1e-6), 0.0)
        shade = np.clip((straight @ lum_w) / ACCENT_FULL_LIGHT, 0.0, 1.0)
        g = np.floor(im.linear_to_srgb(shade) * 255.0 + 0.5)
        accent8 = np.zeros((T, out_w, 4), dtype=np.uint8)
        accent8[..., 0] = accent8[..., 1] = accent8[..., 2] = g.astype(np.uint8)
        accent8[..., 3] = np.floor(aa * 255.0 + 0.5).astype(np.uint8)
        accent8[accent8[..., 3] == 0] = 0
        neutral8 = im.to_straight_srgb8(neutral)
        # crop columns to the art (all rows kept: every cell is exactly T px tall, the ground line at a fixed row)
        cols = np.where(neutral8[..., 3].max(axis=0) > 1)[0]
        c0, c1 = max(int(cols[0]) - 1, 0), min(int(cols[-1]) + 2, out_w)
        neutral8, accent8 = neutral8[:, c0:c1], accent8[:, c0:c1]
        colour8 = over_srgb(srgb8_tint(accent8, fig.colour), neutral8)
        out[T] = {"colour": colour8, "neutral": neutral8, "accent": accent8,
                  "anchorX": round(meta["anchor"][0] * s - c0, 1), "baseline": round(meta["anchor"][1] * s, 1)}
    return out


# ---------------------------------------------------------------------------------------------------------------
# Atlas, manifest and contact sheets


def prettier_json(value, indent: int = 0, prefix: int = 0) -> str:
    """JSON in the web app's Prettier style (`make check`, print width 100): objects expanded, two-space
    indent; arrays of scalars on one line when they fit (`prefix` = columns before the value), else one item
    per line."""
    pad, inner = "  " * indent, "  " * (indent + 1)

    def dump(v) -> str:
        return json.dumps(v, ensure_ascii=False)

    if isinstance(value, dict):
        if not value:
            return "{}"
        items = [f"{inner}{dump(k)}: {prettier_json(v, indent + 1, len(inner) + len(dump(k)) + 2)}"
                 for k, v in value.items()]
        return "{\n" + ",\n".join(items) + "\n" + pad + "}"
    if isinstance(value, list):
        if all(not isinstance(v, (dict, list)) for v in value):
            flat = "[" + ", ".join(dump(v) for v in value) + "]"
            if prefix + len(flat) + 1 <= 100:
                return flat
            return "[\n" + ",\n".join(inner + dump(v) for v in value) + "\n" + pad + "]"
        return "[\n" + ",\n".join(inner + prettier_json(v, indent + 1, len(inner)) for v in value) + "\n" + pad + "]"
    return dump(value)


def pack(widths: list, T: int, width: int):
    """Row packing in registry order of cells T px tall. Returns placements [(x, y)] and the band height."""
    x = y = GUTTER
    places = []
    for w in widths:
        if x + w + GUTTER > width:
            x, y = GUTTER, y + T + GUTTER
        places.append((x, y))
        x += w + GUTTER
    return places, y + T + GUTTER


def solid(h: int, w: int, hex_colour: str) -> np.ndarray:
    c = hex_colour.lstrip("#")
    out = np.zeros((h, w, 4), dtype=np.uint8)
    out[..., 0], out[..., 1], out[..., 2] = (int(c[i : i + 2], 16) for i in (0, 2, 4))
    out[..., 3] = 255
    return out


def paste(bg8: np.ndarray, sprite8: np.ndarray, x: int, y: int) -> None:
    """Composite a straight-alpha sprite onto an opaque background, in sRGB like a browser."""
    h, w = sprite8.shape[:2]
    region = bg8[y : y + h, x : x + w]
    bg8[y : y + h, x : x + w] = over_srgb(sprite8.astype(np.float64) / 255.0, region)


def write_sheets(sheet_dir: str, cells: dict) -> list:
    """Per screen density (1x: 20/24/28 px, 2x: 40/48/56 px) and background: for each tier, the groups in their
    colours, then every group recoloured per figure with the demo tints (the accent layer over the neutral layer)."""
    os.makedirs(sheet_dir, exist_ok=True)
    groups = list(GROUPS)
    written = []
    for density, tiers in (("1x", (20, 24, 28)), ("2x", (40, 48, 56))):
        blocks = []
        for T in tiers:
            gap = max(4, T // 4)
            rows = []
            for tinted in (False, True):
                for g in groups:
                    row = []
                    for i, fig in enumerate(f for f in FIGURES if f.group == g):
                        c = cells[fig.key][T]
                        if tinted:
                            tint = DEMO_TINTS[(i + groups.index(g)) % len(DEMO_TINTS)]
                            row.append(over_srgb(srgb8_tint(c["accent"], tint), c["neutral"]))
                        else:
                            row.append(c["colour"])
                    rows.append(row)
            blocks.append((T, gap, rows))
        width = max(sum(c.shape[1] + gap for c in row) + 2 * gap for T, gap, rows in blocks for row in rows)
        height = sum(len(rows) * (T + gap) + 3 * gap for T, gap, rows in blocks) + gap
        for bg_name, colour in BACKGROUNDS.items():
            sheet = solid(height, width, colour)
            y = gap
            for T, gap_t, rows in blocks:
                y += gap_t
                for row in rows:
                    x = 2 * gap_t
                    for c in row:
                        paste(sheet, c, x, y)
                        x += c.shape[1] + gap_t
                    y += T + gap_t
                y += 2 * gap_t
            path = os.path.join(sheet_dir, f"sheet-{density}-{bg_name}.png")
            im.write_png(path, sheet)
            written.append(path)
    # inspection sheet: every figure large, in colour and recoloured, on the night and the light panel
    for bg_name in ("night", "light"):
        rows = [[cells[f.key][INSPECT]["colour"] for f in FIGURES[i : i + 9]] for i in range(0, len(FIGURES), 9)]
        rows += [[over_srgb(srgb8_tint(cells[f.key][INSPECT]["accent"], DEMO_TINTS[(i + j) % len(DEMO_TINTS)]),
                            cells[f.key][INSPECT]["neutral"]) for j, f in enumerate(FIGURES[i : i + 9])]
                 for i in range(0, len(FIGURES), 9)]
        w = max(sum(c.shape[1] + 8 for c in row) for row in rows) + 8
        sheet = solid(len(rows) * (INSPECT + 8) + 8, w, BACKGROUNDS[bg_name])
        for ri, row in enumerate(rows):
            x = 8
            for c in row:
                paste(sheet, c, x, 8 + ri * (INSPECT + 8))
                x += c.shape[1] + 8
        path = os.path.join(sheet_dir, f"inspect-{bg_name}.png")
        im.write_png(path, sheet)
        written.append(path)
    # magnified (4x, nearest neighbour) views of the small 1x tiers on the night panel and the light panel
    for T in (20, 28):
        for bg_name in ("night", "light"):
            row = [cells[f.key][T]["colour"] for f in FIGURES]
            per_line = 13
            lines = [row[i : i + per_line] for i in range(0, len(row), per_line)]
            w = max(sum(c.shape[1] + 3 for c in line) for line in lines) + 3
            sheet = solid(len(lines) * (T + 3) + 3, w, BACKGROUNDS[bg_name])
            for li, line in enumerate(lines):
                x = 3
                for c in line:
                    paste(sheet, c, x, 3 + li * (T + 3))
                    x += c.shape[1] + 3
            big = np.repeat(np.repeat(sheet, 4, axis=0), 4, axis=1)
            path = os.path.join(sheet_dir, f"zoom-{T}-{bg_name}.png")
            im.write_png(path, big)
            written.append(path)
    return written


def main() -> None:
    args = parse_args()
    only = [s for s in args.only.split(",") if s]
    for s in only:
        if s not in BY_KEY:
            raise SystemExit(f"unknown figure key {s!r}; known: {', '.join(BY_KEY)}")
    work = os.path.abspath(args.work)
    timings = {}
    device = ""
    t_all = time.perf_counter()
    for fig in FIGURES:
        if only and fig.key not in only:
            if not os.path.isfile(os.path.join(work, f"{fig.key}-meta.json")):
                raise SystemExit(f"{fig.key}: no cached render in {work}; run once without --only")
            continue
        t0 = time.perf_counter()
        meta = render_figure(fig, work, args.gpu, args.backend)
        device = meta["device"]
        timings[fig.key] = {**meta["seconds"], "total": round(time.perf_counter() - t0, 2),
                            "resolution": meta["resolution"]}
        print(f"[iso-art] {fig.key:34s} beauty {meta['seconds']['beauty']:5.2f} s  masks {meta['seconds']['masks']:5.2f}"
              f" s  {meta['resolution'][0]}x{meta['resolution'][1]}  on {device}", flush=True)
    t_render = time.perf_counter() - t_all

    stats = {}
    cells = {fig.key: make_cells(fig, work, stats) for fig in FIGURES}

    out = os.path.abspath(args.out)
    os.makedirs(out, exist_ok=True)
    manifest = {
        "formatVersion": FORMAT_VERSION,
        "generator": "tools/iso-art/build.py",
        "blender": bpy.app.version_string,
        "projection": {"camera": f"orthographic, looking north-east, {scene.CAM_ELEVATION_DEG:g} deg down",
                       "light": f"sun from the north-west, {scene.SUN_ELEVATION_DEG:g} deg up"},
        "layers": {
            "colour": "ready to draw: the figure in its default accent colour",
            "neutral": "the figure with its accent parts in neutral grey; draw it first when recolouring",
            "accent": "accent shading as grey (white = full light), alpha = accent coverage; draw it over "
                      "`neutral`, multiplied by the category colour (sRGB)",
        },
        "rect": "[x, y, w, h] of the cell in each layer band of the tier's page; add the layer's y offset",
        "baseline": "row (px from the cell top) where the figure stands on the ground; the same for every cell",
        "tiers": {},
        "groups": {g: {"accent": v["accent"], "label": {"de": v["de"], "en": v["en"]},
                       "figures": [f.key for f in FIGURES if f.group == g]} for g, v in GROUPS.items()},
        "figures": {},
    }
    for T in TIERS:
        widths = [cells[f.key][T]["colour"].shape[1] for f in FIGURES]
        places, band_h = pack(widths, T, ATLAS_WIDTH[T])
        page = np.zeros((band_h * len(LAYERS), ATLAS_WIDTH[T], 4), dtype=np.uint8)
        for li, layer in enumerate(LAYERS):
            for fig, (x, y) in zip(FIGURES, places):
                img = cells[fig.key][T][layer]
                page[li * band_h + y : li * band_h + y + T, x : x + img.shape[1]] = img
        name = f"iso-art-{T}.png"
        path = os.path.join(out, name)
        im.write_png(path, page)
        size = os.path.getsize(path)
        if size > PAGE_LIMIT:
            raise SystemExit(f"{name}: {size} bytes, over the repository's 1 MB limit; split into pages")
        manifest["tiers"][str(T)] = {
            "image": name, "width": ATLAS_WIDTH[T], "height": int(page.shape[0]), "bytes": size, "cellHeight": T,
            "baseline": cells[FIGURES[0].key][T]["baseline"],
            "layers": {layer: li * band_h for li, layer in enumerate(LAYERS)},
        }
        for fig, (x, y), w in zip(FIGURES, places, widths):
            entry = manifest["figures"].setdefault(fig.key, {
                "group": fig.group, "accent": fig.colour, "label": {"de": fig.de, "en": fig.en}, "tiers": {}})
            entry["tiers"][str(T)] = [x, y, w, T]
    with open(os.path.join(out, "iso-art.json"), "w") as f:
        f.write(prettier_json(manifest) + "\n")
    total = sum(os.path.getsize(os.path.join(out, n)) for n in os.listdir(out))
    print(f"[iso-art] wrote {out} ({total / 1024:.1f} KiB); rendering took {t_render:.1f} s")
    print("[iso-art] accent luminance p5/p50/p95/p99: " + json.dumps(stats))

    if not args.no_sheets:
        sheet_dir = os.path.abspath(args.sheets)
        for path in write_sheets(sheet_dir, cells):
            print(f"[iso-art] sheet {path}")
        if timings:
            with open(os.path.join(sheet_dir, "render-times.json"), "w") as f:
                json.dump({"device": device, "samples": studio.SAMPLES, "maskSamples": studio.MASK_SAMPLES,
                           "seconds": timings, "totalSeconds": round(t_render, 1)}, f, indent=2)
    if PROBLEMS:
        raise SystemExit("cells clipped by the fixed frame (adjust the model or studio.V_TOP/V_BOTTOM):\n  "
                         + "\n  ".join(PROBLEMS))


main()
