# Isotype figures (Blender-rendered pictograms)

A reproducible generator for the small pictogram figures of the municipality profile: people by occupation
group, generations, education levels, commute destinations and origins, drawn in rows ("each figure ≈ N
people"). Every figure is modelled procedurally with `bpy`/bmesh in the pinned Blender, rendered with Cycles in
the landmark studio (same camera, sun, outline and low-poly diorama look as the landmark and terrain-art sprites)
and packed into one atlas per size plus a JSON manifest. No downloaded models, textures or HDRIs; everything is
our own code. No flags, national symbols, operator liveries or uniforms of real institutions.

Outputs (committed): `web/src/assets/iso-art/`

| File | Content |
|---|---|
| `iso-art-<tier>.png` | atlas of all figures, cells `tier` px tall, three layer bands (`colour`, `neutral`, `accent`), RGBA, straight alpha |
| `iso-art.json` | manifest: per tier the page, cell height, baseline and layer offsets; per figure its group, default accent, DE/EN label and rectangle per tier |

Tiers: **20, 24, 28** px for 1× screens and **40, 48, 56** px for 2× screens (figures shown 18–28 CSS px tall).
Pick the smallest tier at least as tall as the figure in device pixels (`pickIsoTier` in
`web/src/app/iso-art/iso-art.ts`); everything else is a slight downscale. The six pages and the manifest total
about 490 KiB, the largest page (56 px) 143 KiB. The loader in `web/src/app/iso-art/iso-art.ts` has the manifest
types, the tier choice and the sprite rectangles (`isoSprite`, `isoSpriteStyle`); its spec checks the manifest.

## Figures

| Group (accent) | Keys (`<group>-…`) |
|---|---|
| `occupation` (`#6fd3c1`) | `agriculture` (brim hat, hay fork), `industry` (flat cap, cog wheel), `construction` (hard hat, shovel), `trade-transport` (parcel), `hospitality` (tray, bow tie), `office-finance` (tie, briefcase), `public-services` (open book), `other` (plain) |
| `generation` (`#ff8a7a`) | `child`, `young-adult` (headphones, phone), `adult` (shoulder bag), `senior` (grey hair, stooped, walking stick) |
| `education` (`#ffd166`) | `compulsory` (child with school bag), `apprenticeship` (cap, spanner), `bms` (binder), `matura` (diploma scroll), `university` (mortarboard, gown); each stands on 1–5 books, so the row reads as a progression |
| `commute` (`#5aa6e0`) | `same-municipality` (house), `neighbouring-municipality` (bicycle), `same-state` (car), `other-state` (regional train in neutral colours), `abroad` (plane) |
| `origin` (one accent each) | `austria` (waving, `#8cf0b6`), `eu-efta` (cabin trolley, `#5aa6e0`), `other-europe` (suitcase, `#d8b45a`), `outside-europe` (large trolley and backpack, `#ff8a7a`) |

Accents are night-atlas tokens (`web/src/styles.scss`). The labels are the accessible names (`label.de`,
`label.en`); the web app may show the data's own category names next to the figures. Generation labels carry no
age bands and origin labels stay neutral between country of birth and citizenship: both belong to the data.

All figures are drawn at one scale, so a child is smaller than an adult, and every cell of a tier is exactly
`tier` px tall with the ground line at the same row (`baseline`), so figures line up in a row. Widths vary
(people are narrow, the train is the widest).

## Recolouring

Each figure is a neutral base (cool greys, light heads and hands, dark trousers and hair) plus **accent parts**
(the garment of a person, the body of a vehicle, the roof of the house). The page has three bands with the same
packing; a figure's rectangle `[x, y, w, h]` is offset by the band's `layers[layer]` y offset:

- `colour`: ready to draw, accent parts in the figure's default `accent`;
- `neutral`: the same figure with the accent parts in grey (outline and contact shadow included);
- `accent`: the accent parts only, as grey shading (white = full sunlight), alpha = accent coverage.

To show a figure in a category colour, draw `neutral`, then `accent` multiplied by the colour. `colour` is built
exactly that way from the default accent (sRGB multiply, browser-style compositing), so both paths look the same.
In CSS (sizes from `isoSprite`/`isoSpriteStyle`):

```css
.figure        { position: relative; /* + isoSpriteStyle(neutral sprite) */ }
.figure::after { content: ''; position: absolute; inset: 0;
                 /* background-* from isoSpriteStyle(accent sprite), plus: */
                 background-color: var(--tint); background-blend-mode: multiply;
                 mask-image: <same url>; mask-size: <same>; mask-position: <same>; mask-repeat: no-repeat; }
```

On a canvas (Pixi), draw the `neutral` sub-texture, then the `accent` sub-texture with `tint` set to the colour.

## Usage

```bash
# full build: renders all 26 figures and writes atlases + manifest, contact sheets to data/iso-art/
scripts/blender.sh -b --factory-startup --python-exit-code 1 -P tools/iso-art/build.py -- \
    --out web/src/assets/iso-art

# iterate on some figures: re-render only these, reuse the cached renders of the others
scripts/blender.sh -b --factory-startup --python-exit-code 1 -P tools/iso-art/build.py -- \
    --out web/src/assets/iso-art --only occupation-industry,commute-same-state
```

| Option | Default | Meaning |
|---|---|---|
| `--out DIR` | (required) | where the atlases and `iso-art.json` go |
| `--only a,b` | all | re-render only these keys; the others come from the render cache (`--work`) |
| `--gpu N\|all\|cpu` | `ATLAS_BLENDER_GPU` or `cpu` | render device (PCI order as `nvidia-smi` counts) |
| `--backend optix\|cuda` | `ATLAS_BLENDER_BACKEND` or `cuda` | Cycles GPU backend |
| `--work DIR` | `data/iso-art/work` | render cache (`<key>-render.npz`, `<key>-meta.json`), git-ignored |
| `--sheets DIR` | `data/iso-art` | contact sheets and `render-times.json`, git-ignored |
| `--no-sheets` | off | skip the contact sheets |

Cycles renders one fixed-seed pass per sample. The generator sums the passes in order before packing the atlas.

## How a figure is made

1. `isogen/registry.py` lists the figures (key, group, builder, labels, accent) in atlas order.
2. A builder uses `isogen/figkit.py`: `Person` (a chunky toy-like figure with toy proportions: large head, short
   legs; pose by hand and elbow positions; hair styles) plus props (hats, tools, luggage, book stack) and the
   commute objects (house, bicycle, car, train, plane). Parts take a neutral tone (`LIGHT`, `MID`, `DARK`,
   `METAL`, `WOOD`, `GLASS`, `PAGE`) or `"ACC"`, the accent material.
3. `isogen/studio.py` frames the landmark studio (`tools/landmarks/lmgen/scene.py`) at a fixed scale
   (`PPU` render px per world unit) and a fixed vertical range (`V_TOP` above, `V_BOTTOM` below the ground
   point); only the width is fitted to the figure. A model that leaves the vertical range stops the build.
4. Three renders: beauty with the shadow catcher, an object mask, and an accent mask in which every non-accent
   part is a holdout (so occlusion by hands or props is kept).
5. `build.py` splits figure and contact shadow (faded at `shadow_radius`), area-resamples to each tier,
   sharpens slightly, adds the landmark outline (`#0b1424`) and a faint light rim, derives the accent shading
   (`ACCENT_FULL_LIGHT` maps the accent grey in full sun to white), crops each cell to its width and
   row-packs the cells into the three bands of one page per tier. A cell whose outline touches its top or
   bottom edge fails the build after the sheets are written.

## Contact sheets

`data/iso-art/` (git-ignored):

- `sheet-1x-{night,paper,light}.png`: the 20, 24 and 28 px tiers; `sheet-2x-…`: 40, 48 and 56 px. Per tier,
  each group in its colours, then each group recoloured per figure with a demo palette (night tokens and Viridis
  anchors, including dark tints). Backgrounds: night panel `#132238`, light paper `#f7f8f2`, light theme panel
  `#fffef9`.
- `inspect-{night,light}.png`: every figure at 120 px, in colour and recoloured.
- `zoom-{20,28}-{night,light}.png`: the small tiers magnified 4× (nearest neighbour).

Check that each figure is recognisable at 20 px on the night panel, the props read at 28 px and the recoloured
rows keep the figures readable. Run a full build afterwards and commit the generator change and the
regenerated `web/src/assets/iso-art/` together.

## Manifest

```jsonc
{
  "formatVersion": 1,
  "tiers": { "28": { "image": "iso-art-28.png", "width": 448, "height": 186, "bytes": 56286, "cellHeight": 28,
                     "baseline": 24.5, "layers": { "colour": 0, "neutral": 62, "accent": 124 } }, … },
  "groups": { "commute": { "accent": "#5aa6e0", "label": { "de": "Pendeln", "en": "Commuting" },
                           "figures": ["commute-same-municipality", …] }, … },
  "figures": {
    "commute-other-state": { "group": "commute", "accent": "#5aa6e0",
                             "label": { "de": "Pendelt in ein anderes Bundesland", "en": "Commutes to another state" },
                             "tiers": { "28": [x, y, w, h], … } }
  }
}
```
