"""Measure the last untextured render against pixels from the public application."""

import argparse
import json
import math
from collections import Counter, defaultdict
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFont

parser = argparse.ArgumentParser()
parser.add_argument("work", type=Path)
parser.add_argument("out", type=Path)
a = parser.parse_args()
a.out.mkdir(exist_ok=True, parents=True)


def load(file):
    return json.loads(file.read_text())


info = load(a.work / "capture.json")
release = Path("data/releases") / info["edition"]
grid = load(release / "tiles/index.json")
pops = load(release / "tiles/pop.total.json")["values"]
shares = load(release / "tiles/country-shares.json")
inside = {
    t
    for t, iso, s in zip(shares["tile"], shares["iso"], shares["share"])
    if iso == "AT" and s >= 0.25
}
frames = [
    np.array(Image.open(path).convert("RGB"))
    for path in (
        a.work / "render/119.png",
        a.work / "canvas.png",
        a.work / "flat-app.png",
    )
]
if any(im.shape != (1080, 1920, 3) for im in frames):
    raise ValueError("Registration requires full-resolution raster inputs")
render, app, flat = frames


def centre(q, r):
    return np.array(
        [
            960 + (q - 634 + (r - 649) / 2) * info["zoom"],
            540 - (r - 649) * math.sqrt(3) / 2 * info["zoom"],
        ]
    )


def sample(im, x, y):
    # Screen coordinates are measured from pixel boundaries.
    x, y = x - 0.5, y - 0.5
    i, j = np.floor(x).astype(int), np.floor(y).astype(int)
    u, v = (x - i)[..., None], (y - j)[..., None]
    return (1 - v) * ((1 - u) * im[j, i] + u * im[j, i + 1]) + v * (
        (1 - u) * im[j + 1, i] + u * im[j + 1, i + 1]
    )


def edge_position(im, p, tangent, normal, same_band):
    # Across each transect, locate the midpoint of the change in hue.
    # Normalising intensity lets the dark outline and local illumination coexist with the step.
    along = np.linspace(-0.37, 0.37, 61) * (info["zoom"] / math.sqrt(3))
    across = np.linspace(-6, 6, 97)
    xy = p + along[:, None, None] * tangent + across[None, :, None] * normal
    colors = sample(im, xy[:, :, 0], xy[:, :, 1])
    if same_band:
        # Locate a narrow dark seam between equal colours from its intensity centroid.
        # Discard broad objects (labels, roads) and transects with multiple dark strokes.
        luma = colors @ [0.2126, 0.7152, 0.0722]
        baseline = np.minimum(luma[:, :12].mean(axis=1), luma[:, -12:].mean(axis=1))
        depth = np.maximum(0, baseline[:, None] - luma)
        peaks = depth.max(axis=1)
        core = depth > peaks[:, None] / 2
        single = ((~core[:, :-1]) & core[:, 1:]).sum(axis=1) == 1
        valid = (
            single & (peaks > 3) & (core.sum(axis=1) < 23) & ~core[:, 0] & ~core[:, -1]
        )
        if valid.sum() < 36:
            return None
        weights = (depth * core)[valid]
        positions = (weights @ across) / weights.sum(axis=1)
        center = float(np.median(positions))
        return center if np.median(np.abs(positions - center)) <= 0.6 else None
    colors /= np.maximum(1, np.linalg.norm(colors, axis=2, keepdims=True))
    left, right = colors[:, :12].mean(axis=1), colors[:, -12:].mean(axis=1)
    delta = right - left
    contrast = np.linalg.norm(delta, axis=1)
    f = ((colors - left[:, None, :]) * delta[:, None, :]).sum(axis=2) / np.maximum(
        1e-8, contrast[:, None] ** 2
    )
    crosses = (f[:, :-1] < 0.5) & (f[:, 1:] >= 0.5)
    valid = (contrast > 0.09) & (crosses.sum(axis=1) == 1)
    if valid.sum() < 36:
        return None
    cols = np.argmax(crosses[valid], axis=1)
    rows = np.arange(len(cols))
    profile = f[valid]
    pos = across[cols] + (0.5 - profile[rows, cols]) / (
        profile[rows, cols + 1] - profile[rows, cols]
    ) * (across[1] - across[0])
    # Straight edge must persist across the transects, despite roads and labels.
    midpoint = float(np.median(pos))
    if np.median(np.abs(pos - midpoint)) > 0.60:
        return None
    return midpoint


def lab(rgb):
    c = np.asarray(rgb) / 255.0
    c = np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)
    xyz = (
        np.array(
            [
                [0.4124564, 0.3575761, 0.1804375],
                [0.2126729, 0.7151522, 0.0721750],
                [0.0193339, 0.1191920, 0.9503041],
            ]
        )
        @ c
    )
    t = xyz / [0.95047, 1, 1.08883]
    f = np.where(t > (6 / 29) ** 3, np.cbrt(t), t / (3 * (6 / 29) ** 2) + 4 / 29)
    return np.array([116 * f[1] - 16, 500 * (f[0] - f[1]), 200 * (f[1] - f[2])])


def band(i):
    return int(np.searchsorted(info["breaks"][1:], pops[i] or 0, side="right"))


lookup = dict(zip(zip(grid["q"], grid["r"]), range(grid["count"])))
patches = defaultdict(list)
measured = []
detailed = []
eligible = 0
same_count = 0
twin_px = None
for (q, r), i in lookup.items():
    c = centre(q, r)
    if i not in inside or not (25 < c[0] < 1895 and 25 < c[1] < 1000):
        continue
    for dy in (-19, -8, 3, 14, 22):
        for dx in (-24, -12, 0, 12, 24):
            x, y = np.round(c + [dx, dy]).astype(int)
            patch = flat[y - 3 : y + 4, x - 3 : x + 4]
            if np.all(patch == patch[0, 0]):
                patches[band(i)].append((tuple(int(v) for v in patch[0, 0]), x, y))
    for dq, dr in ((1, 0), (0, 1), (-1, 1)):
        j = lookup.get((q + dq, r + dr))
        if j not in inside:
            continue
        d = centre(q + dq, r + dr) - c
        midpoint = c + d / 2
        if not (24 < midpoint[0] < 1895 and 24 < midpoint[1] < 1005):
            continue
        eligible += 1
        normal = d / np.linalg.norm(d)
        tangent = np.array([-normal[1], normal[0]])
        rr, live, reference = [
            edge_position(frame, midpoint, tangent, normal, band(i) == band(j))
            for frame in (render, app, flat)
        ]
        if rr is not None and reference is not None:
            same_count += int(band(i) == band(j))
            if {(q, r), (q + dq, r + dr)} == {(634, 649), (635, 648)}:
                twin_px = abs(rr - reference)
            measured.append((midpoint, tangent, normal, rr, reference))
        if rr is not None and live is not None:
            detailed.append((midpoint, tangent, normal, rr, live))
if len(measured) < 30 or len(patches) < 4:
    raise RuntimeError("Too few independently measurable edges or flat patches")

# Choose the modal flat app colour per band before looking at the Blender pixels.
colors = []
for k, values in sorted(patches.items()):
    color, count = Counter(rgb for rgb, x, y in values).most_common(1)[0]
    points = [(x, y) for rgb, x, y in values if rgb == color]
    differences = [
        float(
            np.linalg.norm(
                lab(np.median(render[y - 3 : y + 4, x - 3 : x + 4], axis=(0, 1)))
                - lab(color)
            )
        )
        for x, y in points
    ]
    colors.append(
        {"band": k, "app": color, "patches": count, "max_delta_e76": max(differences)}
    )

residuals = np.array([abs(r - b) for _, _, _, r, b in measured])
detail_residuals = np.array([abs(r - b) for _, _, _, r, b in detailed])
result = {
    "detailed_edges": len(detailed),
    "detailed_max_px": detail_residuals.max(),
    "detailed_p95_px": np.percentile(detail_residuals, 95),
    "detailed_exceed_one": int(sum(detail_residuals > 1)),
    "candidate_edges": eligible,
    "equal_color_edges": same_count,
    "hero_twin_px": twin_px,
    "measured_edges": len(measured),
    "max_px": residuals.max(),
    "p95_px": np.percentile(residuals, 95),
    "median_px": np.median(residuals),
    "exceed_one": int(sum(residuals > 1)),
    "colors": colors,
}
(a.work / "diagnostic.json").write_text(json.dumps(result, indent=2))
# Two additive masks: overlapping strokes are white, separated strokes retain their colours.
masks = [Image.new("L", (1920, 1080)) for _ in range(2)]
for p, t, n, r, b in measured:
    for m, offset in zip(masks, (r, b)):
        center = p + n * offset
        ImageDraw.Draw(m).line(
            [tuple(center - t * 18), tuple(center + t * 18)], fill=255, width=2
        )
back = flat * 0.34
red, blue = [np.asarray(mask, dtype=float) / 255 for mask in masks]
overlay = Image.fromarray(
    np.uint8(
        np.clip(
            back + red[:, :, None] * [250, 35, 75] + blue[:, :, None] * [38, 220, 246],
            0,
            255,
        )
    )
)
draw = ImageDraw.Draw(overlay)
font = ImageFont.truetype("DejaVuSans.ttf", 20)
draw.rectangle((0, 1017, 1920, 1080), fill="#0b1424")
draw.text(
    (26, 1037),
    f"RENDER  /  red     APP BASE GRID  /  cyan     OVERLAP  /  white       {len(measured)} measured boundaries     max {result['max_px']:.2f} px     1920 × 1080",
    font=font,
    fill="white",
)
overlay.save(a.out / "grid-diagnostic.png")
print(json.dumps(result, indent=2))
