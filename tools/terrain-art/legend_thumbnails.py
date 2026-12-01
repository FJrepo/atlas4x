"""Generate the seven-cell legend sprite from the packed terrain-art atlas.

Run with the pinned Blender, without rendering the dioramas again:
  scripts/blender.sh -b --factory-startup --python-exit-code 1 -P tools/terrain-art/legend_thumbnails.py
"""

import json
import math
from pathlib import Path
import sys

import numpy as np

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "landmarks"))
from lmgen import imaging as im  # noqa: E402

# Same lowland-to-highland order as the terrain legend, with water at the end.
CELLS = ("plains-0", "grassland-0", "hills-0", "valley-0", "mountains-0", "glacier-0", "water-0")
TIER = 128
WIDTH = 48
HEIGHT = math.ceil(2 * WIDTH / math.sqrt(3))
BYTE_LIMIT = 30_000


def write_thumbnails(directory: Path) -> None:
    manifest = json.loads((directory / "terrain-art.json").read_text())
    pages = {}
    thumbnails = []
    for key in CELLS:
        cell = manifest["cells"][key]
        page, x, y, w, h, ox, oy = cell["tiers"][str(TIER)]
        filename = manifest["groups"][cell["group"]][str(TIER)]["pages"][page]["image"]
        if filename not in pages:
            pages[filename] = im.load_png(str(directory / filename))
        art = pages[filename][y : y + h, x : x + w]
        # Keep straight-alpha art on a transparent hex. The legend supplies the release's class fill.
        a = art[..., 3:4]
        premul = np.concatenate([im.srgb_to_linear(art[..., :3]) * a, a], axis=-1)
        scale = WIDTH / TIER
        wx = im.area_weights(w, WIDTH, scale, src0=ox)
        wy = im.area_weights(h, HEIGHT, scale, src0=oy)
        thumbnails.append(im.to_straight_srgb8(im.resample(premul, wy, wx)))

    output = directory / "terrain-legend.png"
    im.write_png(str(output), np.concatenate(thumbnails, axis=1))
    size = output.stat().st_size
    if size > BYTE_LIMIT:
        raise ValueError(f"{output} is {size} bytes, limit is {BYTE_LIMIT}")
    print(f"[terrain-art] {output.name}: {size} bytes")


if __name__ == "__main__":
    write_thumbnails(Path(__file__).resolve().parents[2] / "web" / "src" / "assets" / "terrain-art")
