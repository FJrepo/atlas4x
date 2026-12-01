"""Run with scripts/blender.sh -b -t 4 --factory-startup --python-exit-code 1 -P tools/relief/test_render.py."""

import math
import sys
from pathlib import Path
from tempfile import TemporaryDirectory

import numpy as np

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))

from render import PARAMS, lighting, render_window, scene  # noqa: E402


def test_fill_mesh_heights():
    heights = np.array([[500.0, np.nan, np.nan], [np.nan, np.nan, 800.0]])
    lighting.fill_missing_heights(heights, np.isnan(heights))
    np.testing.assert_array_equal(heights, [[500, 500, 800], [500, 800, 800]])

    missing = np.full((2, 3), np.nan)
    lighting.fill_missing_heights(missing, np.isnan(missing))
    np.testing.assert_array_equal(missing, np.zeros_like(missing))


def test_plateau_with_nodata_hole():
    cell = 50
    width = 80
    margin = 8
    center = width - 2 * margin
    bounds = (margin * cell, margin * cell, (width - margin) * cell, (width - margin) * cell)
    window = (0, 0, center, center)
    p = dict(PARAMS, marginM=margin * cell, passes=8)
    p["sunStrength"] = p["sunShare"] * math.pi / math.sin(math.radians(p["sunElevationDeg"]))
    p["skyStrength"] = 1 - p["sunShare"]
    plateau = np.full((width, width), 1000.0, dtype=np.float32)
    with_hole = plateau.copy()
    with_hole[32:48, 32:48] = -9999
    hole = np.s_[12:20, 12:20]  # same hole in cropped 100 m output pixels

    scene.clear_scene()
    scene.setup_render("cpu", "OPTIX", p)
    scene.build_studio(p)
    with TemporaryDirectory(prefix="atlas-relief-test-") as work:
        intact = render_window(plateau, 0, width * cell, cell, bounds, window, p, work, "intact", print)
        patched = render_window(with_hole, 0, width * cell, cell, bounds, window, p, work, "hole", print)

    valid = np.ones_like(intact, dtype=bool)
    valid[hole] = False
    np.testing.assert_allclose(patched[valid], intact[valid], atol=1e-5, rtol=0)
    np.testing.assert_array_equal(patched[hole], np.ones_like(patched[hole]))


def test_smoothed_lighting_plateau():
    cell = 50
    p = dict(PARAMS, renderPixelM=cell, basePixelM=2 * cell, smoothM=50)
    heights = np.full((80, 80), 1000.0, dtype=np.float32)
    heights[32:48, 32:48] = -9999
    original = heights.copy()
    normal, ao = lighting.bake_window(heights, 8, 8, 64, 64, p)
    np.testing.assert_allclose(normal, np.broadcast_to(lighting.UP, normal.shape), atol=1e-7, rtol=0)
    np.testing.assert_allclose(ao, 1, atol=1e-7, rtol=0)
    np.testing.assert_array_equal(heights, original)


if __name__ == "__main__":
    test_fill_mesh_heights()
    test_plateau_with_nodata_hole()
    test_smoothed_lighting_plateau()
    print("PASS relief NoData fill, Cycles shade and smoothed lighting plateau")
