# Terrain art (Blender-rendered hex art of the Terrain lens)

A reproducible generator for the art the map draws over each hex on the Terrain lens: base art per terrain class,
woods by forest share and settlements by built-up share, regional building style and industrial activity. Every cell is modelled procedurally with `bpy`/bmesh in
the pinned Blender, rendered with Cycles in the landmark studio and packed into atlases at three resolutions plus
a JSON manifest. No downloaded models, textures or HDRIs; everything is our own code.

Outputs (committed): `web/src/assets/terrain-art/`

| File | Content |
|---|---|
| `terrain-<group>-<tier>.png` | atlas of one group's cells at one tier (texels per hex width), RGBA, straight alpha |
| `terrain-<group>-<tier>-p<n>.png` | the same, split into pages where one PNG would pass the repository's 1 MB limit |
| `terrain-legend.png` | seven transparent terrain cells for the illustrated legend, at most 30 kB |
| `terrain-art.json` | manifest: per group and tier the pages, sizes and mipmap flag, per cell and tier its rectangle |
| `terrain-placement.json` | tier-independent ground pivots, footprints, silhouette hulls and transform limits keyed by cell ID |

Groups: `ground` (water, valley, plains, grassland), `relief` (glacier, mountains, hills), `trees` (conifer and
broadleaf woods), each at tiers 128 and 256, and `settlements` at 128, 256 and 512. On the 256 px tier, ordinary settlements, urban housing and industry share
the larger page. The smaller farm page fits alongside the resident 512 px tier during a downgrade. 256 px covers
the largest zoom (240 CSS px per hex) on 1× screens; on 2× screens only the settlements, the finest art, fit the
web app's 24 MiB texture budget at 512 px, with 128 px ground and relief. The 128 and 256 px tiers are mipmapped, the 512 px tier (used only
near 1:1) is not. The web app loads the atlases after the first paint, on the Terrain lens only, and picks each
group's tier by the hex size in device pixels (see `web/README.md`).

## Legend thumbnails

The terrain-art build regenerates `terrain-legend.png` after writing the atlas pages and manifest.
The generator reads the atlas rectangles and offsets for the first variant of each terrain class,
then downsamples the packed 128 px art to a seven-cell strip. The web composites each cell over the
release's terrain fill. Include the regenerated sprite whenever the terrain atlas changes.

To regenerate the sprite from the existing atlas pages:

```bash
scripts/blender.sh -b --factory-startup --python-exit-code 1 -P tools/terrain-art/legend_thumbnails.py
```

## Usage

```bash
scripts/blender.sh -b --factory-startup --python-exit-code 1 -P tools/terrain-art/build.py -- \
    --out web/src/assets/terrain-art

scripts/blender.sh -b --factory-startup --python-exit-code 1 -P tools/terrain-art/build.py -- \
    --gpu cpu --smoke --only alm-1 --preview --out data/terrain-art/preview \
    --work data/terrain-art/preview/work --sheets data/terrain-art/preview
```

| Option | Default | Meaning |
|---|---|---|
| `--out DIR` | (required) | where the atlases and `terrain-art.json` go |
| `--only a,b` | all | re-render only these cell ids; the others come from the render cache (`--work`) |
| `--reuse-atlas DIR` | off | with `--only`: read every unselected cell from an existing atlas package |
| `--preview` | off | with `--only`: write `preview-<id>.png` (every tier on its terrain fill, night and light) only |
| `--render-only` | off | fill the render cache, write nothing else |
| `--placement-only` | off | generate `terrain-placement.json` from model geometry without a render |
| `--smoke` | off | CPU-only preview or render-only with a 768 px hex, 8 beauty samples and 4 mask samples |
| `--gpu N\|all\|cpu` | `ATLAS_BLENDER_GPU` or `cpu` | render device (zero-based PCI order within the selected backend) |
| `--backend optix\|cuda` | `ATLAS_BLENDER_BACKEND` or `cuda` | Cycles GPU backend |
| `--work DIR` | `data/terrain-art/work` | render cache (`<id>-render.npz`, `<id>-meta.json`), git-ignored |
| `--sheets DIR` | `data/terrain-art` | contact sheets, previews and `render-times.json`, git-ignored |
| `--no-sheets` | off | skip the contact sheets |

## How a cell is made

1. `tagen/registry.py` lists the cells in atlas order; the ids and order must match `cellKey` in
   `web/src/app/map/terrain-art.ts`: 7 terrain classes × 3 variants, conifer and broadleaf woods × 3 levels × 2
   variants, settlements × 3 levels × 3 variants, eight regional variants in `tagen/regional.py`
   and seven industry variant IDs in `tagen/industry.py`. The two latter sets are selected by
   `web/src/app/map/settlement-art.ts`.
2. `tagen/hexscene.py` frames the landmark studio (`tools/landmarks/lmgen/scene.py`: orthographic camera from the
   south-west, 30° down; sun from the north-west, 50° up; sky fill; shadow catcher) on one map hex. The frame is
   fixed, not fitted, so a cell lines up with the hex it is drawn on. Builders place things in hex coordinates
   (`Cell.at(x, y)`, hex widths, y to the south) and size them in world units (a hex is 4 units wide).
3. A builder (`tagen/base.py`, `tagen/trees.py`, `tagen/settlements.py`) fills three layers: **objects** (peaks,
   hills, trees, buildings: opaque and outlined), **decals** (streets, squares, tracks, fields, forest floor:
   flat, `decal_alpha`) and **ground** (meadow, ice, scree: translucent, `ground_alpha`, so the lens fill shows
   through). A builder may also return `edge_fade: [width, floor]`: its decals and ground then ease to `floor`
   times their alpha over the last `width` hex widths before the hex edge, so neighbouring hexes of that class
   join on the lens fill instead of meeting at a seam (used by `plains`). Buildings use `tagen/cellkit.py`: gable-roofed houses with a window-grid facade material, four-sided
   farms, farmhouses with barns, churches with onion domes or spires, perimeter blocks, towers.
4. Renders: 64 one-sample beauty passes at 1,072 × 1,230 px (1,024 px per hex width plus a margin), then three
   16-sample coverage masks (objects; objects + decals; objects + decals + ground).
5. `build.py` splits the layers, clips them to the hex (0.006 hex widths inside the edge), area-resamples to each
   tier, sharpens the objects slightly and adds the landmark outline (`#0b1424`) and faint light rim around them;
   contact shadows fall on the transparent background. The regional and industry cells use a short
   shadow derived from their object mask, which keeps their crops within the atlas budget. Each cell is
   cropped to its art and shelf-packed (gutters
   of 4–6 px for the mipmaps); a tier whose PNG would pass 1 MB is split into pages of whole cells.

## Placement metadata

`terrain-placement.json` uses hex widths from the **untrimmed hex centre**, east right and south
down. `groundPivot` is the registered model origin. `groundFootprint` is a contact hull clipped
0.025 hex widths inside the hex. `silhouette` is a conservative hull of the visible model geometry,
excluding shadows and flat decals on standing objects. Preferred axes, permitted offset
and scale ranges, and `intentionalWater` document the art's constraints for future overlap work.
`offsetRange` is `[minX,minY,maxX,maxY]` in hex widths. `scaleRange` gives the minimum and maximum
size relative to the original, measured about the ground pivot.
The atlas rectangle stays `[page,x,y,w,h,offsetX,offsetY]`. Day art is shared between the light and
night themes, with a single placement record across all themes and tiers.

### Cartographic conventions

The map draws real rivers and lakes. Keep land cells free of decorative streams. Valley floors use meadows, tracks and hedgerows. Keep the plains patchwork close to the published terrain fill.

## Iterating

Check `data/terrain-art/sheet-<tier>-{fill,night,light}.png`: every cell at every tier on its terrain fill, on the
night background and on the light background. Settlements must read as a place at 128 px and show houses, roofs
and windows at 512 px. Run a full build afterwards, check every atlas stays under the repository's 1 MB file
limit, and commit the generator change and the regenerated `web/src/assets/terrain-art/` together.

## Manifest

```jsonc
{
  "formatVersion": 1,
  "groups": { "settlements": { "512": { "mipmaps": false,
                                        "pages": [{ "image": "terrain-settlements-512-p0.png", "width": 1540,
                                                    "height": 1082, "bytes": 1021440 }, … ] }, … }, … },
  "cells": {
    "settlement-2-0": { "group": "settlements",
                        "tiers": { "512": [page, x, y, w, h, offsetX, offsetY], … } }
  }
}
```

A cell raster at tier T spans the hex's bounding box (T × ⌈2T/√3⌉ texels, origin at its top-left corner).
`page` indexes the tier's pages, `x, y, w, h` is the cropped art in that page, `offsetX, offsetY` where the crop
sits in the cell raster, so the
quad on the map runs from `(-0.5 + offsetX / T, -1/√3 + offsetY / T)` (hex widths from the hex centre) over
`w / T × h / T`.
