"""Atlas4X relief: bake Cycles shade and compute normal and AO maps on the same DEM tile pyramid.

Run through tools/relief/build.sh, which prepares the DEM grid and passes the arguments. Directly:

    scripts/blender.sh -b --factory-startup --python-exit-code 1 -P tools/relief/render.py -- --dem data/relief/work/<digest>/dem50.bil \
        --coverage X0,Y0,X1,Y1 --out data/relief/at --input-sha256 <hex> [--preview X0,Y0,X1,Y1] [--gpu N|all|cpu]

Pipeline: the coverage rectangle is split into render windows; each window gets a terrain mesh (DEM cell centres
as vertices, heights times the vertical exaggeration) with a margin for shadows and sky occlusion from outside, is
rendered at the DEM resolution in one-sample passes summed in numpy (byte-identical across runs), averaged 2 x 2
to the base pixel size, and divided by the radiance of flat open ground. The ratio image is quantised (neutral 128)
into a pyramid of lossless WebP tiles. The normal and AO maps share that grid. `atlas publish` consumes all three
layers through the generator's relief.json index.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import os
import re
import shutil
import sys
import time

import bpy  # only importable inside Blender
import numpy as np

sys.dont_write_bytecode = True  # no __pycache__ in the repository
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from rgen import lighting, pyramid, scene  # noqa: E402

REPO = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", ".."))
GENERATOR_VERSION = "3"
SCHEME = "relief-rect-v1"

# Every parameter that changes the output bytes; recorded in relief.json.
PARAMS = {
    "renderPixelM": 50.0,  # DEM grid and render pixel; averaged 2 x 2 to the base pixel
    "basePixelM": 100.0,  # level 0
    "levels": 3,  # 100, 200, 400 m
    "tileSize": 512,
    "verticalExaggeration": 1.5,
    "smoothM": 0.0,  # Gaussian generalisation of the heights (sigma, metres)
    "sunAzimuthDeg": 315.0,
    "sunElevationDeg": 45.0,
    "sunAngleDeg": 3.0,  # angular diameter: soft shadow edges
    "sunShare": 0.6,  # share of the key light in the illumination of flat ground; the rest is the sky
    "albedo": 0.6,
    "bounces": 1,
    "skyAsLight": False,  # cosine-sampled sky only: open flat ground is noise-free
    "passes": 48,
    "windowPx": 2048,  # render window (render pixels)
    "marginM": 24000.0,  # terrain around each window that casts shadows and occludes the sky
}


def parse_args():
    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    p = argparse.ArgumentParser(prog="render.py", description=__doc__.split("\n\n")[0])
    p.add_argument("--dem", required=True, help="ENVI Float32 DEM (.bil with .hdr) on the render grid, EPSG:3035")
    p.add_argument("--coverage", required=True, help="X0,Y0,X1,Y1 in EPSG:3035 metres (multiples of the base pixel)")
    p.add_argument("--out", required=True, help="product directory (relief.json and shade, normal and AO tiles)")
    p.add_argument("--work", default=os.path.join(REPO, "data", "relief", "work"), help="render cache")
    p.add_argument("--world", default="at")
    p.add_argument("--input-name", default="dem_25m.tif", help="staged DEM product the grid was made from")
    p.add_argument("--input-sha256", required=True, help="SHA-256 of that staged DEM file")
    p.add_argument("--input-grid", default="", help="how the render grid was made from the input (recorded)")
    p.add_argument("--gpu", default=os.environ.get("ATLAS_BLENDER_GPU") or "cpu",
                   help="GPU index in PCI order, 'all' or 'cpu' (ATLAS_BLENDER_GPU; default cpu)")
    p.add_argument("--backend", default=os.environ.get("ATLAS_BLENDER_BACKEND") or "cuda", choices=("optix", "cuda"),
                   help="Cycles GPU backend (ATLAS_BLENDER_BACKEND; default cuda)")
    p.add_argument("--preview", default="", help="X0,Y0,X1,Y1: render only this rectangle into <work>/preview-*.npy")
    p.add_argument("--reuse-shade", help="use the verified shade tiles of an existing product on the same DEM/grid")
    p.add_argument("--set", action="append", default=[], help="override a parameter, e.g. --set passes=16")
    return p.parse_args(argv)


def read_envi(path: str):
    hdr = {}
    with open(os.path.splitext(path)[0] + ".hdr", encoding="utf-8") as f:
        text = f.read()
    for line in text.splitlines():
        if "=" in line:
            k, v = line.split("=", 1)
            hdr[k.strip()] = v.strip()
    if hdr.get("data type") != "4" or hdr.get("byte order") != "0" or hdr.get("interleave") != "bsq":
        raise SystemExit("expected little-endian Float32 BSQ ENVI")
    nx, ny = int(hdr["samples"]), int(hdr["lines"])
    info = [s.strip() for s in hdr["map info"].strip("{}").split(",")]
    # {projection, ref px x, ref px y, easting, northing, size x, size y, ...}; reference pixel (1, 1) = top-left
    if info[1] != "1" or info[2] != "1":
        raise SystemExit("unexpected ENVI reference pixel")
    west, north, dx, dy = float(info[3]), float(info[4]), float(info[5]), float(info[6])
    data = np.memmap(path, dtype="<f4", mode="r", shape=(ny, nx))
    return data, west, north, dx, dy


def parse_rect(s: str):
    v = [float(t) for t in s.split(",")]
    if len(v) != 4 or v[0] >= v[2] or v[1] >= v[3]:
        raise SystemExit(f"bad rectangle: {s}")
    return v


def windows(cov, cell: float, win: int):
    """Render windows over the coverage, north to south then west to east: (col0, row0, cols, rows) in cells."""
    cols, rows = round((cov[2] - cov[0]) / cell), round((cov[3] - cov[1]) / cell)
    out = []
    for r0 in range(0, rows, win):
        for c0 in range(0, cols, win):
            out.append((c0, r0, min(win, cols - c0), min(win, rows - r0)))
    return cols, rows, out


def render_window(dem, west, north, cell, cov, w, p, work, key, log):
    """Ratio image (float64, base pixels) of one window; cached in `work` by `key`."""
    cache = os.path.join(work, f"win-{key}.npy")
    if os.path.exists(cache):
        return np.load(cache)
    c0, r0, nc, nr = w
    # window in DEM cells
    dc0 = round((cov[0] - west) / cell) + c0
    dr0 = round((north - cov[3]) / cell) + r0
    m = round(p["marginM"] / cell)
    ny, nx = dem.shape
    a0, b0 = max(0, dr0 - m), max(0, dc0 - m)
    a1, b1 = min(ny, dr0 + nr + m), min(nx, dc0 + nc + m)
    if dr0 < 0 or dc0 < 0 or dr0 + nr > ny or dc0 + nc > nx:
        raise SystemExit("coverage exceeds the DEM grid")
    heights = np.array(dem[a0:a1, b0:b1], dtype=np.float64)
    # Preserve the original mask for the neutral shade pixels after rendering.
    missing = ~np.isfinite(heights) | (heights == -9999)
    lighting.fill_missing_heights(heights, missing)
    cell_km = cell / 1000.0
    # local frame: origin at the window's centre
    cx = west + (dc0 + nc / 2) * cell
    cy = north - (dr0 + nr / 2) * cell
    x0_km = (west + b0 * cell - cx) / 1000.0
    ytop_km = (north - a0 * cell - cy) / 1000.0
    heights = lighting.smooth(heights, p["smoothM"] / cell)
    hk = (heights * p["verticalExaggeration"] / 1000.0).astype(np.float32)
    t = time.time()
    scene.build_terrain(hk, cell_km, x0_km, ytop_km)
    top = float(hk.max()) + 5.0
    scene.frame(nc, nr, cell_km, 0.0, 0.0, top)
    tmp = os.path.join("/dev/shm" if os.path.isdir("/dev/shm") else work, f"relief-pass-{os.getpid()}.exr")
    radiance = scene.render_passes(tmp, p["passes"])
    ratio = radiance / scene.flat_radiance(p)
    ratio[missing[dr0 - a0 : dr0 - a0 + nr, dc0 - b0 : dc0 - b0 + nc]] = 1.0
    # 2 x 2 to base pixels (render pixel centres sit on DEM cell centres, so render pixel = DEM cell)
    f = round(p["basePixelM"] / p["renderPixelM"])
    ratio = ratio.reshape(nr // f, f, nc // f, f).mean(axis=(1, 3))
    np.save(cache, ratio)
    log(f"window {key}: {nc}x{nr} px, mesh {b1 - b0}x{a1 - a0}, {time.time() - t:.1f} s")
    return ratio


def render_shade(args, p, dem, west, north, cov, shape, wins, log):
    sun = p["sunShare"]
    flat_target = 1.0  # radiance of flat ground before the albedo
    p_render = dict(p)
    p_render["sunStrength"] = sun * flat_target * math.pi / math.sin(math.radians(p["sunElevationDeg"]))
    p_render["skyStrength"] = (1.0 - sun) * flat_target

    cell, base = p["renderPixelM"], p["basePixelM"]
    scene.clear_scene()
    device = scene.setup_render(args.gpu, args.backend.upper(), p_render)
    log(f"device: {device}")
    scene.build_studio(p_render)

    digest = hashlib.sha256(json.dumps({"p": p, "input": args.input_sha256, "dem": os.path.basename(args.dem),
                                        "v": GENERATOR_VERSION, "device": re.sub(r" \[[^]]*\]", "", device)},
                                       sort_keys=True).encode()).hexdigest()[:16]
    work = os.path.join(args.work, "render-" + digest)
    os.makedirs(work, exist_ok=True)
    f = round(base / cell)
    ratio = np.ones(shape, dtype=np.float64)
    t0 = time.time()
    times = {}
    for w in wins:
        key = f"{round(cov[0] + w[0] * cell)}_{round(cov[3] - w[1] * cell)}_{w[2]}x{w[3]}"
        t = time.time()
        part = render_window(dem, west, north, cell, cov, w, p_render, work, key, log)
        times[key] = round(time.time() - t, 1)
        ratio[w[1] // f : (w[1] + w[3]) // f, w[0] // f : (w[0] + w[2]) // f] = part
    log(f"rendered {len(wins)} windows in {time.time() - t0:.1f} s")
    stats = np.percentile(ratio, [0.1, 1, 5, 50, 95, 99, 99.9])
    log("ratio percentiles 0.1/1/5/50/95/99/99.9: " + " ".join(f"{s:.3f}" for s in stats))

    if args.preview:
        name = "preview-" + "_".join(str(round(v)) for v in cov) + ".npy"
        np.save(os.path.join(args.work, name), ratio)
        log(f"preview written: {os.path.join(args.work, name)}")
        return None, None, None

    np.save(os.path.join(work, "ratio-base.npy"), ratio)
    levels = pyramid.write_levels(ratio, cov, base, p["tileSize"], p["levels"], args.out, log)
    generator = {"tool": "tools/relief", "version": GENERATOR_VERSION, "blender": blender_version(),
                 "device": re.sub(r" \[[^]]*\]", "", device), "parameters": p}
    return levels, generator, {"device": device, "windows": times, "totalSeconds": round(time.time() - t0, 1)}


def blender_version():
    return ".".join(str(v) for v in bpy.app.version)


def copy_shade(source, out, expected, parameters):
    if os.path.realpath(source) == os.path.realpath(out):
        raise SystemExit("--reuse-shade requires a separate output directory")
    with open(os.path.join(source, "relief.json"), encoding="utf-8") as fh:
        index = json.load(fh)
    for field, value in expected.items():
        if index[field] != value:
            raise SystemExit(f"existing shade does not match {field}")
    generator = index["generator"]
    if generator["parameters"] != parameters:
        raise SystemExit("existing shade does not match the render parameters")
    levels = index["levels"]
    for k, level in enumerate(levels):
        if level["level"] != k or any(re.fullmatch(r"-?\d+_-?\d+", key) is None for key in level["tiles"]):
            raise SystemExit(f"invalid existing shade level {k}")
        level["files"] = {}
        os.makedirs(os.path.join(out, str(k)), exist_ok=True)
        for key in level["tiles"]:
            rel = f"{k}/{key}.webp"
            src = os.path.join(source, rel)
            info = {"sha256": pyramid.sha256(src), "bytes": os.path.getsize(src)}
            if info != index["files"][rel]:
                raise SystemExit(f"existing shade tile differs from its index: {rel}")
            dst = os.path.join(out, rel)
            shutil.copyfile(src, dst + ".part")
            os.replace(dst + ".part", dst)
            level["files"][rel] = info
    return levels, generator


def main() -> None:
    args = parse_args()
    p = dict(PARAMS)
    for s in args.set:
        k, v = s.split("=", 1)
        if k not in p:
            raise SystemExit(f"unknown parameter {k}")
        p[k] = (v.lower() in ("1", "true", "yes")) if isinstance(p[k], bool) else type(p[k])(v)
    if args.preview and args.reuse_shade:
        raise SystemExit("--reuse-shade cannot be combined with --preview")

    def log(msg: str) -> None:
        print(f"[relief] {msg}", flush=True)

    dem, west, north, dx, dy = read_envi(args.dem)
    cell, base = p["renderPixelM"], p["basePixelM"]
    if abs(dx - cell) > 1e-9 or abs(dy - cell) > 1e-9:
        raise SystemExit(f"DEM grid is {dx} x {dy} m, expected {cell}")
    cov = parse_rect(args.preview or args.coverage)
    if any(abs(v / base - round(v / base)) > 1e-9 for v in cov):
        raise SystemExit("coverage must be on the base pixel grid")
    offset = (north - cov[3]) / cell, (cov[0] - west) / cell
    if any(abs(v - round(v)) > 1e-9 for v in offset):
        raise SystemExit("DEM grid and coverage are not aligned")
    row, col = map(round, offset)
    cols, rows, wins = windows(cov, cell, p["windowPx"])
    if row < 0 or col < 0 or row + rows > dem.shape[0] or col + cols > dem.shape[1]:
        raise SystemExit("coverage exceeds the DEM grid")
    f = round(base / cell)
    if f < 1 or abs(base / cell - f) > 1e-9 or p["windowPx"] % f:
        raise SystemExit("the base pixel and window sizes must align with the DEM grid")
    if not math.isfinite(p["verticalExaggeration"]) or p["verticalExaggeration"] <= 0:
        raise SystemExit("verticalExaggeration must be finite and positive")
    shape = (rows // f, cols // f)
    os.makedirs(args.work, exist_ok=True)
    index = {
        "scheme": SCHEME,
        "world": args.world,
        "crs": "EPSG:3035",
        "coverage": [round(v) for v in cov],
        "tileSize": p["tileSize"],
        "format": "webp-lossless-grey",
        "neutral": pyramid.NEUTRAL,
        "input": {"source": "copernicus-dem-glo30", "product": args.input_name, "sha256": args.input_sha256,
                  "grid": args.input_grid},
    }
    t0 = time.perf_counter()
    if args.reuse_shade:
        levels, generator = copy_shade(args.reuse_shade, args.out, index, p)
        shade = {"reused": True, "totalSeconds": round(time.perf_counter() - t0, 1)}
    else:
        levels, generator, shade = render_shade(args, p, dem, west, north, cov, shape, wins, log)
        if args.preview:
            return
    files = {}
    for lv in levels:
        files.update(lv.pop("files"))

    t = time.perf_counter()
    normal = np.empty((*shape, 3), dtype=np.float32)
    ao = np.empty(shape, dtype=np.float32)
    for c0, r0, nc, nr in wins:
        part = np.s_[r0 // f : (r0 + nr) // f, c0 // f : (c0 + nc) // f]
        normal[part], ao[part] = lighting.bake_window(dem, row + r0, col + c0, nr, nc, p)
    times = {"shade": shade, "computeLightingSeconds": round(time.perf_counter() - t, 1)}
    for name, array, neutral, encode in (("normal", normal, lighting.UP, lighting.encode_normal),
                                         ("ao", ao, 1.0, lighting.encode_ao)):
        t = time.perf_counter()
        layer = pyramid.write_levels(array, cov, base, p["tileSize"], p["levels"], args.out, log,
                                     layer=name, neutral=neutral, encode=encode)
        for lv in layer:
            files.update(lv.pop("files"))
        if layer != levels:
            raise SystemExit(f"{name} tile grid does not match shade")
        times[f"encode{name.capitalize()}Seconds"] = round(time.perf_counter() - t, 1)
    generator["lighting"] = {"version": "1", "numpy": np.__version__, "blender": blender_version(),
                              "aoRadiusM": lighting.RADIUS_M, "aoRays": len(lighting.RAYS), "aoSteps": lighting.STEPS}
    index.update(levels=levels, layers=lighting.LAYERS, generator=generator, files=dict(sorted(files.items())))
    with open(os.path.join(args.out, "relief.json.part"), "w", encoding="utf-8") as fh:
        json.dump(index, fh, indent=1, sort_keys=False)
        fh.write("\n")
    os.replace(os.path.join(args.out, "relief.json.part"), os.path.join(args.out, "relief.json"))
    with open(os.path.join(args.work, "render-times.json"), "w", encoding="utf-8") as fh:
        json.dump({**times, "totalSeconds": round(time.perf_counter() - t0, 1)}, fh, indent=1)
    log(f"wrote {args.out}/relief.json ({sum(v['bytes'] for v in files.values())} bytes in {len(files)} tiles)")


if __name__ == "__main__":
    main()
