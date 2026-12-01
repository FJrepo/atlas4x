# Wabengipfel

Wabengipfel stacks six pointy-top map cells in rows of one, two and three, with a gold summit.
The original artwork is licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
Credit it as “Wabengipfel by Atlas4X contributors, CC BY 4.0” and indicate changes when adapting it.
See the [third-party notices](../../THIRD-PARTY-NOTICES.md) for the typefaces used in the outlines.

## Use

| Surface | Asset |
| --- | --- |
| Night and the forest-green masthead in light mode | [Dark mark](mark-dark.svg) or [dark lockup](lockup-dark.svg) |
| Paper backgrounds | [Paper mark](mark-paper.svg) or [paper lockup](lockup-paper.svg) |
| One-colour printing, stamping or masking | [Dark ink on light](mark-mono-light.svg) or [light ink on dark](mark-mono-dark.svg), with matching [light-background](lockup-mono-light.svg) and [dark-background](lockup-mono-dark.svg) lockups |
| Browser tab | [Single-palette favicon](../../web/public/favicon.svg) and [16 px cut](favicon-16.svg) for the ICO's smallest frame |
| GitHub repository settings | [English social preview, 1280 × 640](github-social-preview.png) |
| Website Open Graph and Twitter cards | [German social preview, 1200 × 630](../../web/public/og-image.png) |

Leave at least one cell width of clear space around the artwork (20 units on the 64-unit master
grid). The minimum mark size is 16 px. Use the mark alone below 20 px signet height. Keep the
Atlas4X wordmark as one word and use the supplied Lato Heavy outlines. Keep the six cells, gaps
and aspect ratio intact. Avoid stretching, recolouring, outlines, drop shadows and decorative frames.

| Colour | Night | Paper |
| --- | --- | --- |
| Background | `#0b1424` | `#f7f8f2` |
| Summit | `#f6cf55` | `#dba62a` |
| Middle row, left to right | `#86dcc8` · `#56bfae` | `#4fbda8` · `#35a08f` |
| Base row, left to right | `#4795b8` · `#2f76a0` · `#2b5c90` | `#3b86ab` · `#2a6a94` · `#244e7d` |
| Wordmark “4X” | `#f6cf55` | `#a8791f` |
| Monochrome ink | `#ffffff` | `#10161f` |

The masthead uses the dark mark on night navy (`#0a1424`) and forest green (`#182e26`).

## Exports and hosting

The ICO uses the 16 px cut and the dark master at 32 and 48 px. App icons place the dark master on
solid `#0b1424` with 66% visible width and a proportional upward offset (3 px at 180 px). The maskable
icon uses 56% width.

The build copies these files from `web/public/` into the browser output root. Serve
these paths directly and use the following content types where the host needs explicit mappings.

| Site paths | Content type |
| --- | --- |
| `/favicon.svg` | `image/svg+xml` |
| `/favicon.ico` | `image/vnd.microsoft.icon` (or `image/x-icon`) |
| `/apple-touch-icon.png`, `/icon-192.png`, `/icon-512.png`, `/icon-maskable-512.png`, `/og-image.png` | `image/png` |
| `/manifest.webmanifest` | `application/manifest+json` |
| `/map-credits.txt` | `text/plain; charset=utf-8` |

At publish time, resolve `og:image` and `twitter:image` in the built HTML to the chosen public
HTTPS origin plus `/og-image.png` so social crawlers get absolute image URLs.

## Social cards

The two 1280 × 640 masters share the [layout template](social-preview.svg.in) and the original
[dark lockup](lockup-dark.svg). GitHub uses the full English master. The website takes 40 px off
each side and 5 px off the top and bottom of the German master. Both keep the wordmark and the
central Alps in a centre-square crop. Use the landscape exports when the full headline, silhouette
and attribution must be visible.

### Rebuild

From the repository root, install the locked web dependencies and Playwright Chromium, and make the
public edition `at-2026.16+rules-0.4.1.r3-public` available in `data/releases/`. The renderer uses
Python 3, PyGObject with librsvg 2 and its Cairo integration, Pillow with libimagequant, and the
Lato and Noto Serif Bold fonts.

```bash
npm --prefix web run build -- --configuration e2e
node tools/brand/capture.mjs
python3 tools/brand/render.py
```

The [capture script](../../tools/brand/capture.mjs) starts a worktree-local server. In each language
it fits Austria with the Terrain lens, collapses the legend and captures the settled Pixi canvas at
2×. The city labels and population badges come from the app. The
[renderer](../../tools/brand/render.py) projects the edition’s Austrian coverage into each captured
camera, preserves the border labels, and feathers the outer edge into the navy background. It also
writes both self-contained SVG masters, live captures, 400 px previews and native centre-square
crops to the ignored `data/evidence/social-cards/` directory.

### Map attribution

Both exports print the OSM credit and copyright URL, the other visible data providers and the
address of the [full map credits](../../web/public/map-credits.txt). The PNGs also embed those notices
in their Copyright metadata. The renderer copies the edition’s attribution, source links, terms
and modification notices from `credits.json`. The [source registry](../../sources.yaml) records the
input terms. [LICENSE-ASSETS](../../LICENSE-ASSETS) covers the original cartography and brand artwork.

| Visible on the card | Credit and reason |
| --- | --- |
| Roads, rivers, lakes and land-cover inputs | © OpenStreetMap contributors. The image is a produced work from the ODbL database. The printed copyright URL works when a PNG is shared on its own. [OSMF guidance for static images](https://osmfoundation.org/wiki/Licence/Attribution_Guidelines#Static_images) |
| Terrain classes and relief | Copernicus WorldDEM-30 supplies the elevation. The full credits retain the required adapted-product wording and liability notice. GHSL built-up surface from the European Commission Joint Research Centre also enters the terrain classification at developed lake shores. [Copernicus DEM terms](https://dataspace.copernicus.eu/explore-data/data-collections/copernicus-contributing-missions/collections-description/COP-DEM) · [Terrain rules](../ruleset.md) |
| Country shape and the feathered border | BEV supplies Austrian boundaries. The western rim includes Swiss and Liechtenstein boundary ink from swisstopo. Other neighbouring outlines use public-domain Natural Earth. [Austria world definition](../../worlds/at.yaml) |
| City names, badge values and placement | Statistik Austria supplies the municipality register and January 2026 resident totals. The app anchors labels to the most populous fragment of each municipality, using GHSL population weights. The foreign census grid is used for fog-country population and the card displays Austrian city badges. [Allocation rules](../pipeline.md#allocations) |
