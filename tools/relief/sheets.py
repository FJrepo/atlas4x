"""Review sheets for the relief product (evidence only, never release input).

    python3 -I tools/relief/sheets.py --product data/relief/at --out data/relief/sheets \
        [--baseline data/relief/work/at-<digest>/gdaldem-md.bil]

Reads the published-format product (relief.json + WebP tiles) with Pillow, so the sheets show exactly the shipped
pixels. Writes one PNG per region (whole coverage at level 2, regions at level 0) and, with --baseline, the same
region from the `gdaldem hillshade -multidirectional` baseline side by side (normalised so flat ground = 128, the
product's neutral value), plus the product with its contrast matched to the baseline. Needs numpy and Pillow (WebP).
"""

from __future__ import annotations

import argparse
import json
import os

import numpy as np
from PIL import Image, ImageDraw

REGIONS = {  # name: (level, x0, y0, x1, y1) in EPSG:3035
    "austria": (2, None, None, None, None),
    "tyrol": (0, 4370000, 2640000, 4490000, 2730000),
    "hohe-tauern": (0, 4480000, 2630000, 4580000, 2700000),
    "vienna-basin": (0, 4740000, 2740000, 4860000, 2830000),
    "neusiedler-see": (0, 4790000, 2730000, 4870000, 2790000),
    "salzkammergut": (0, 4560000, 2700000, 4660000, 2770000),
}


def mosaic(product: str, index: dict, level: int):
    lv = index["levels"][level]
    t, px = index["tileSize"], lv["pixelSize"]
    tx0, ty0, tx1, ty1 = lv["bounds"]
    img = np.full(((ty1 - ty0 + 1) * t, (tx1 - tx0 + 1) * t), index["neutral"], np.uint8)
    for key in lv["tiles"]:
        tx, ty = (int(v) for v in key.split("_"))
        a = np.asarray(Image.open(os.path.join(product, str(level), key + ".webp")).convert("RGB"))[..., 0]
        r0 = (ty1 - ty) * t
        c0 = (tx - tx0) * t
        img[r0 : r0 + t, c0 : c0 + t] = a
    span = t * px
    return img, tx0 * span, (ty1 + 1) * span, px  # image, west, north, pixel size


def read_envi(path: str):
    hdr = {}
    with open(os.path.splitext(path)[0] + ".hdr", encoding="utf-8") as f:
        for line in f:
            if "=" in line:
                k, v = line.split("=", 1)
                hdr[k.strip()] = v.strip()
    nx, ny = int(hdr["samples"]), int(hdr["lines"])
    info = [s.strip() for s in hdr["map info"].strip("{}").split(",")]
    dtype = {"1": "u1", "4": "<f4"}[hdr["data type"]]
    return np.memmap(path, dtype=dtype, mode="r", shape=(ny, nx)), float(info[3]), float(info[4]), float(info[5])


def crop(img, west, north, px, rect):
    c0, c1 = round((rect[0] - west) / px), round((rect[2] - west) / px)
    r0, r1 = round((north - rect[3]) / px), round((north - rect[1]) / px)
    return np.asarray(img[r0:r1, c0:c1])


def label(img: Image.Image, text: str) -> Image.Image:
    out = Image.new("L", (img.width, img.height + 18), 255)
    out.paste(img, (0, 18))
    ImageDraw.Draw(out).text((4, 3), text, fill=0)
    return out


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    p.add_argument("--product", required=True)
    p.add_argument("--out", required=True)
    p.add_argument("--baseline", default="")
    p.add_argument("--baseline-flat", type=float, default=181.0,
                   help="gdaldem value of flat ground (multidirectional, altitude 45 deg: 181)")
    args = p.parse_args()
    with open(os.path.join(args.product, "relief.json"), encoding="utf-8") as f:
        index = json.load(f)
    os.makedirs(args.out, exist_ok=True)
    base = read_envi(args.baseline) if args.baseline else None
    levels = {}
    for name, (level, *rect) in REGIONS.items():
        if level not in levels:
            levels[level] = mosaic(args.product, index, level)
        img, west, north, px = levels[level]
        if rect[0] is None:
            rect = index["coverage"]
        ours = Image.fromarray(crop(img, west, north, px, rect))
        panels = [label(ours, f"Blender/Cycles relief, level {level} ({px:g} m/px)")]
        if base is not None:
            b, bw, bn, bpx = base
            g = crop(b, bw, bn, bpx, rect).astype(np.float64)
            g = np.clip(np.floor(g / args.baseline_flat * 128 + 0.5), 0, 255).astype(np.uint8)
            gi = Image.fromarray(g).resize(ours.size, Image.BOX)
            panels.append(label(gi, f"gdaldem hillshade -multidirectional ({bpx:g} m/px, flat = 128)"))
            # the same Cycles pixels with their deviation from neutral scaled to the baseline's contrast: what a
            # client-side strength above 1 would show (separates lighting quality from contrast)
            o = np.asarray(ours, dtype=np.float64) - 128
            k = float(np.asarray(gi, dtype=np.float64).std() / max(o.std(), 1e-9))
            matched = Image.fromarray(np.clip(np.floor(128 + k * o + 0.5), 0, 255).astype(np.uint8))
            panels.insert(1, label(matched, f"Cycles relief, contrast x{k:.2f} (matched to the baseline)"))
        w = sum(i.width for i in panels) + 8 * (len(panels) - 1)
        sheet = Image.new("L", (w, max(i.height for i in panels)), 255)
        x = 0
        for i in panels:
            sheet.paste(i, (x, 0))
            x += i.width + 8
        sheet.save(os.path.join(args.out, f"compare-{name}.png"))
        print(f"{name}: {ours.size[0]}x{ours.size[1]}")


if __name__ == "__main__":
    main()
