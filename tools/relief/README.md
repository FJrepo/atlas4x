# Terrain relief and lighting maps

A reproducible generator for the map's shaded relief. It renders the Copernicus DEM GLO-30 recorded in the
world's completed facts run with the pinned Blender (Cycles, orthographic, top-down) and cuts a three-level
image pyramid of lossless WebP tiles. It also computes tangent-space normals and ambient occlusion on the same
tile grid. When the facts revision has a relief pin, `atlas publish` copies the matching
product into the release as the optional
`relief` extension. The web app uses it to draw [terrain shading](../../web/README.md#relief).
See the [release format](../../docs/release-format.md#shaded-relief-optional-v1-extension).

Outputs (git-ignored, under `data/relief/`):

| Path | Content |
|---|---|
| `data/relief/<world>/relief.json` | generator index: grid, levels, tile keys, per-file SHA-256 and size, input DEM digest, generator version, device and all parameters |
| `data/relief/<world>/<level>/<tx>_<ty>.webp` | 512 × 512 tiles, 8-bit grey (R = G = B), neutral 128 |
| `data/relief/<world>/normal/<level>/<tx>_<ty>.webp` | east, north and up vector in RGB, neutral `[128,128,255]` |
| `data/relief/<world>/ao/<level>/<tx>_<ty>.webp` | one 8-bit sky visibility value (R = G = B), neutral 255 |
| `data/relief/<world>/bundles/<hex digest>/` | archived generator index and tiles for a pinned facts revision |
| `data/relief/work/<world>-<digest>/` | 50 m DEM grid (`dem50.bil`), render cache per window, `render-times.json`, optional gdaldem baseline |

## Usage

```bash
make up
scripts/atlas.sh reconcile --world at             # run after staging, or reuse the existing completed facts run
tools/relief/build.sh --world at                   # CPU by default; GPU timing depends on your device
tools/relief/build.sh --world at --baseline        # also the gdaldem multidirectional baseline for comparison
tools/relief/build.sh --world at --preview 4380000,2640000,4480000,2720000 --set verticalExaggeration=1.3
scripts/atlas.sh relief --world at --pin            # validate the current product and print its digest
# Save the digest under the facts revision in worlds/at.yaml, then publish.
scripts/atlas.sh publish --world at
```

| Option | Default | Meaning |
|---|---|---|
| `--world ID` | `at` | world; coverage = `bbox.epsg3035` of `worlds/<id>.yaml` plus 5 km on every side |
| `--out DIR` | `${ATLAS_RELIEF_DIR:-data/relief}/<world>` | product directory; the default is also where `atlas publish` reads the product |
| `--work DIR` | `data/relief/work` | DEM grid and render cache (reused per input digest and parameter set) |
| `--gpu N\|all\|cpu` | `ATLAS_BLENDER_GPU` or `cpu` | render device; GPU numbering as in `nvidia-smi` |
| `--backend optix\|cuda` | `ATLAS_BLENDER_BACKEND` or `cuda` | Cycles GPU backend |
| `--set key=value` | | override a parameter of `render.py` (`PARAMS`); recorded in `relief.json` |
| `--preview X0,Y0,X1,Y1` | | render only this EPSG:3035 rectangle into `<work>/preview-*.npy` (shade ratio, float64) |
| `--baseline` | off | `gdaldem hillshade -multidirectional -z 1.5` of `dem_100m.tif` into the work directory |
| `--reuse-shade DIR` | off | create normal and AO maps for a verified shade product from the same DEM, coverage and parameters. Requires a separate output directory |

## Pinned bundles

Publish and rebuild prefer `<world>/bundles/<hex digest>/` under the relief root, falling back to
`<world>/` if the archive directory is absent. Both locations are checked against the same world pin and
the facts run's DEM. Keep each bundle's original `relief.json` and all files it lists. Copy the bundle store
with releases when transferring an installation or preparing an isolated rebuild. Archive any pinned current
product before rendering into that directory.

Build a new bundle in a separate directory. Set `ATLAS_RELIEF_DIR` to the parent of its world directory
when validating it, then install the verified product under its pin.

```bash
tools/relief/build.sh --world at --reuse-shade data/relief/at --out data/relief2/at
pin=$(ATLAS_RELIEF_DIR=data/relief2 scripts/atlas.sh relief --world at --pin)
bundle="data/relief/at/bundles/${pin#sha256:}"
mkdir -p "$bundle"
cp -a data/relief2/at/. "$bundle/"
```

## How the relief is made

1. `build.sh` uses `atlas relief --world <id>` to find `dem_25m.tif` in the generation recorded by
   `run.stage_snapshots`. It hashes the file and averages it to a 50 m grid with the pinned GDAL.
   Publish and DB verification compare the recorded digest against that same facts generation.
2. `render.py` (inside Blender) splits the coverage into 2048 × 2048 render windows. Each window gets a terrain
   mesh of the DEM cell centres with a 24 km margin (shadows and sky occlusion from outside the window, so there
   are no seams), heights × 1.5 vertical exaggeration, a white diffuse material (albedo 0.6, one diffuse bounce).
   Before smoothing and meshing, fill NoData with the nearest valid height by grid distance, including in the
   shadow margin. The original NoData mask still contributes neutral shade in the rendered output.
3. Lighting: a sun from the north-west (azimuth 315°, elevation 45°, 3° wide for soft shadow edges) providing 60 %
   of the light on flat ground, and a uniform sky for the other 40 % (sampled only by cosine-weighted BSDF rays,
   so open flat ground is noise-free). The orthographic camera looks straight down; one render pixel = one 50 m
   DEM cell.
4. Every window is rendered in 48 one-sample passes summed in numpy (as in the [landmark renderer](../landmarks/README.md)): byte-identical output across runs on the same device. The mean radiance is
   averaged 2 × 2 to 100 m and divided by the radiance of flat open ground, giving the shade ratio (1 = flat).
5. `rgen/lighting.py` computes normals with central differences of the same 50 m elevations, scaled by the
   same vertical exaggeration. With smoothing enabled, it fills missing elevations from the nearest valid
   cell before filtering. It retains the original validity mask for one-sided differences beside missing cells, averages the unit vectors
   to 100 m and stores the direction of the mean. This gives Blender's terrain convention (east, north, up)
   directly from the height field, without sampling noise or dependence on a render device.
6. AO is a deterministic horizon approximation on the 100 m grid. Along 16 fixed integer-grid directions it
   samples progressively more distant heights up to 12 km and takes the highest angle relative to the local
   tangent. It averages the cosine-squared visibility across directions. An uninterrupted planar slope yields
   full visibility. NoData contributes flat normals and open sky. Each window includes the AO halo, so horizons
   cross window boundaries. The horizon estimates sky occlusion at map scale without another Cycles pass.
7. `rgen/pyramid.py` puts all three layers on the same canvas aligned to the coarsest tiles, with neutral padding.
   It averages 2 × 2 for each coarser level and encodes the files in Blender's lossless WebP (quality 100).
   Shade uses `round(128 · ratio)`, normals use `round(128 + 127 · component)` after normalising and visibility
   uses `round(255 · visibility)`. `relief.json` records the shared grid plus the file hashes and sizes.

Austria has 600 × 327 km of relief coverage. Sizes use decimal MB and exclude the index.

| Layer | Level 0 (91 tiles) | Level 1 (28 tiles) | Level 2 (12 tiles) | Total |
| --- | ---: | ---: | ---: | ---: |
| Shade | 10.75 MB | 2.92 MB | 0.74 MB | 14.41 MB |
| Normal | 34.68 MB | 8.87 MB | 2.20 MB | 45.75 MB |
| AO | 8.64 MB | 2.22 MB | 0.58 MB | 11.44 MB |

Tile grid (`relief-rect-v1`): level k has `100 · 2^k` m pixels; tile `(tx, ty)` of 512 × 512 pixels covers
`[tx · span, (tx + 1) · span) × [ty · span, (ty + 1) · span)` with `span = 512 · pixelSize`, anchored at the
EPSG:3035 origin; image row 0 is north. One level-(k+1) tile covers 2 × 2 level-k tiles.

### Determinism

Keep the generator versions, device and parameters with the bundle. Publish verifies
the pin before installing the bytes. A new render on a different device can change
the shade and the index even with the same DEM.

The CPU regression checks for flat normals and open sky around a NoData hole with `smoothM=50`.

```bash
scripts/blender.sh -b -t 4 --factory-startup --python-exit-code 1 -P tools/relief/test_render.py
```

### Dynamic lighting preview

| Preset | Azimuth / elevation | Ambient / direct | Ambient RGB gain | Direct RGB gain | Blend strength |
| --- | --- | --- | --- | --- | --- |
| Night, cool NW moonlight | 315° / 35° | 0.48 / 0.52 | (0.94, 0.99, 1.07) | (0.83, 0.95, 1.13) | 0.85 |
| Day, warm SW alpine light | 225° / 52° | 0.45 / 0.55 | (1.02, 1.00, 0.97) | (1.10, 1.03, 0.86) | 0.75 |
| Evening, low W sun | 270° / 12° | 0.62 / 0.38 | (1.04, 1.00, 0.95) | (1.18, 0.95, 0.68) | 0.80 |

Azimuth runs clockwise from grid north. In east/north/up coordinates, `L = (sin(az) cos(el), cos(az) cos(el), sin(el))`.
The preview computes `gain = (ambient * AO * ambientRgb + direct * max(dot(N,L),0) * directRgb) / (ambient + direct * L.z)`
and multiplies the hex fill by `mix(1, gain, strength)`.
See the [reader contract](../../docs/release-format.md#shaded-relief-optional-v1-extension) for data texture sampling
and the lazy-load fallback.

### Parameters

`render.py` `PARAMS` (all recorded): `renderPixelM` 50, `basePixelM` 100, `levels` 3, `tileSize` 512,
`verticalExaggeration` 1.5, `smoothM` 0, `sunAzimuthDeg` 315, `sunElevationDeg` 45, `sunAngleDeg` 3, `sunShare`
0.6, `albedo` 0.6, `bounces` 1, `skyAsLight` false, `passes` 48, `windowPx` 2048, `marginM` 24000. Changing any of
them (or the DEM) can change the product. Pin the new bundle under a higher `releaseRevision` for a presentation
change, or under the new facts id at revision 1 when the facts change.
