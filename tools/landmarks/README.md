# Landmark sprites (mini 3D landmarks)

A reproducible generator for the small isometric landmark sprites for the map. Every model is built procedurally with `bpy`/bmesh and procedural materials in the pinned
Blender, rendered with Cycles and packed into a sprite atlas plus a JSON manifest. No downloaded models, textures or
HDRIs; everything is our own code.

Outputs (committed): `web/src/assets/landmarks/`

| File | Content |
|---|---|
| `landmarks-64.png` | atlas of all sprites, 64 px tall, RGBA (straight alpha) |
| `landmarks-160.png` | the same sprites, 160 px tall |
| `landmarks.json` | manifest: atlas sizes, and per sprite id → kind, footprint, and per size the atlas rect and anchor |
| `riesenrad-spin-64.png`, `riesenrad-spin-160.png` | 12 frames of the Riesenrad wheel turning once (see [Spin sequences](#spin-sequences)) |
| `riesenrad-spin.json` | manifest of the spin frames: atlas sizes, per size the frame rects, one anchor, frame 0's offset |

The [web guide](../../web/README.md#landmarks-on-the-map) covers placement, priorities and zoom thresholds.

## Usage

```bash
# full build: renders every model and writes atlases + manifest, contact sheets to data/lm-art/
scripts/blender.sh -b --factory-startup --python-exit-code 1 -P tools/landmarks/build.py -- --out web/src/assets/landmarks

# iterate on some models: re-render only these, reuse the cached renders of the others
scripts/blender.sh -b --factory-startup --python-exit-code 1 -P tools/landmarks/build.py -- --out web/src/assets/landmarks \
    --only stephansdom,erzberg

# the Riesenrad spin frames (only these files; landmarks.json and the landmark atlases stay as they are)
scripts/blender.sh -b --factory-startup --python-exit-code 1 -P tools/landmarks/build.py -- --out web/src/assets/landmarks \
    --spin riesenrad
```

| Option | Default | Meaning |
|---|---|---|
| `--out DIR` | (required) | where the atlases and `landmarks.json` go |
| `--only a,b` | all | re-render only these ids; the others come from the render cache (`--work`) |
| `--gpu N\|all\|cpu` | `ATLAS_BLENDER_GPU` or `cpu` | render device |
| `--backend optix\|cuda` | `ATLAS_BLENDER_BACKEND` or `cuda` | Cycles GPU backend |
| `--work DIR` | `data/lm-art/work` | render cache (`<id>-render.npz`, `<id>-meta.json`), git-ignored |
| `--sheets DIR` | `data/lm-art` | contact sheets, git-ignored |
| `--no-sheets` | off | skip the contact sheets |
| `--screens DIR` | `ATLAS_LM_SCREENS` or `data/landmarks-screens` | backgrounds for the composite sheets (skipped when missing) |
| `--spin ID` | off | render only the rotation sequence of this landmark (`riesenrad`); see [Spin sequences](#spin-sequences) |
| `--frames N` | `12` | frames per revolution for `--spin` |

The generator uses the CPU by default. Select a render device with `--gpu` and
the corresponding Cycles backend with `--backend`. Keep the device and Blender version
fixed when comparing generated files.

## How a sprite is made

1. `lmgen/registry.py` lists the landmarks; each entry points to a builder in `lmgen/signature.py` (seven real
   places) or `lmgen/generic.py` (types for all other wonders). New entries go at the end, so the existing sprites
   keep their atlas positions.
2. The builder creates the model from `lmgen/kit.py` primitives around the origin (+X east, +Y north, ground at
   z = 0, roughly within x, y ∈ [-1, 1]); the model's root can be turned for a more readable view.
3. `lmgen/scene.py` sets up the shared studio: orthographic camera from the south-west, 30° down (2:1 isometric);
   one sun from the north-west, 50° up, with soft edges; a cool sky fill; a shadow catcher on the ground. The camera
   is fitted to the model and its shadow.
4. Two renders: the beauty pass with the shadow catcher, and an object-only alpha mask.
5. `build.py` separates object and ground shadow, fades the shadow out around `shadow_radius`, crops, area-resamples
   to 64 and 160 px height (width capped at `max_aspect` × height), sharpens a little, and adds the outline: a dark
   `#0b1424` line (the night-atlas label halo colour) plus a faint light rim, so sprites read on the night map, the
   light map and the navy background.
6. Sprites are row-packed into one atlas per size (2 px gutters) and the manifest is written.

## Adding a landmark

1. Write a builder `def my_place(M: Model) -> None` in `lmgen/signature.py` (a real place) or `lmgen/generic.py` (a
   type). Use the kit: `M.box`, `M.cyl`, `M.cone`, `M.pyramid`, `M.gable`, `M.lathe`, `M.onion`, `M.torus`, `M.rod`,
   `M.prism`, `M.ribbon`, `M.strip` (a road or ramp along a 3D path, optionally a slab), `M.slab_xz` (a vertical
   outline extruded along Y: gables, pediments, openings), `M.arch` (one arched bay for arcades and viaducts),
   `M.arc_wall`, `M.terrain`, `M.conifer`, `M.broadleaf`; colours with `mat("#rrggbb")`.
   Randomness only through `Rng(seed)`, `noise2` and `fbm` with fixed seeds.
2. Keep the shared palette and scale: about 2 × 2 units of ground, landmark mass in warm/light colours, terrain in
   the `ROCK`/`GRASS`/`FOREST` tones.
3. Add a `Landmark("my-place", "signature" | "generic", builder, footprint=…, shadow_radius=…)` entry to
   `lmgen/registry.py`. The id is the manifest key (lowercase, hyphenated, no third-party names).
4. Iterate with `--only my-place` and check `data/lm-art/sheet-64-*.png` and the composites: the landmark must be
   recognisable at 64 px on the night and the light background.
5. Run a full build, check the atlas stays well under 1 MB (repository rule), commit the generator change and the
   regenerated `web/src/assets/landmarks/` together.

## Manifest

```jsonc
{
  "formatVersion": 1,
  "atlases": { "64": { "image": "landmarks-64.png", "width": 512, "height": 200 }, "160": { … } },
  "sprites": {
    "stephansdom": {
      "kind": "signature",          // or "generic"
      "footprint": 1,               // nominal hexes covered: 1, 3 or 7 (centre hex plus rings)
      "sizes": {
        "64": { "x": 2, "y": 2, "w": 55, "h": 64, "anchorX": 22.7, "anchorY": 50.0 },
        "160": { … }
      }
    }
  }
}
```

`x`, `y`, `w`, `h` are the sprite's rectangle in the atlas (pixels, origin top-left). `anchorX`/`anchorY` are the
pixel inside the sprite where the model's ground centre is; put it on the hex centre. Contact sheets
(`data/lm-art/sheet-<size>-light.png`) mark the anchor with a magenta tick.

## Spin sequences

A sequence uses one camera, a shared crop and one anchor across its frames.
Frame zero aligns with the static landmark sprite. The manifest supplies the
frame rectangles and the offset of the static sprite within each frame.

## Sprites

Signature: `stephansdom`, `riesenrad`, `hohensalzburg`, `stift-melk`, `erzberg`, `grossglockner` (with the Pasterze
glacier, footprint 3), `zwentendorf` (the reactor block, turbine hall and exhaust stack on the Danube). Generic:
`castle` (castle/fortress), `abbey` (abbey/church), `waterfall`, `peak`, `lake`, `mine`, `dam` (dam/hydro power
plant), `old-town`, `palace` (a baroque palace front with a parterre), `pass-road` (hairpins up to a saddle, for
alpine roads and the Arlberg road tunnel), `bridge` (a two-tier stone viaduct over a gorge, for bridges, viaducts
and the Semmering Railway), `cave` (a cave mouth in a rock face, for show caves), `ski-jump` (tower, in-run and
landing hill seen from the side).

Which wonder gets which sprite (and tier) is decided in the web app's display table,
`web/src/app/map/landmarks/landmark-display.ts`; its spec checks that the table uses only atlas sprites and covers
every wonder of the installed release.

## Wonders index thumbnails

The Wonders index has its own 64 px and 160 px sheets in `web/src/assets/wonders/`.
They contain 18 motifs. Some features reuse existing landmark sprites.
`wonder_index_models.py` defines the procedural models. The builder packs the
rendered PNG passes and their metadata into the web assets. Rendering defaults to
CPU. Use `--gpu N|all|cpu` (`ATLAS_BLENDER_GPU`) and `--backend optix|cuda`
(`ATLAS_BLENDER_BACKEND`, default `cuda`) to select a device. GPU indices start
at zero in PCI order among the devices visible to the selected backend.

To repack saved passes from a directory you supply:

```bash
scripts/blender.sh -b --factory-startup --python-exit-code 1 \
    -P tools/landmarks/build_wonder_index.py -- --from-passes "$passes_dir"
```

Credit the original artwork to The Atlas4X contributors under [CC BY 4.0](../../LICENSES/CC-BY-4.0.txt).
