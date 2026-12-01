# Release format v1 (contract between `atlas publish` and the web app)


Breaking changes require a new `formatVersion`. Optional additive fields and files can use version 1.
Grid addresses and boundary rules follow the [grid specification](grid.md).

## General rules

- **Location:** a release is a directory `data/releases/<releaseId>/`. The web app takes the release URL as
  its base; all paths below are relative to it.
- **Encoding:** UTF-8 JSON. The server may gzip files. No file may depend on load order.
- **Coordinates:** EPSG:3035 metres with `x` = easting and `y` = northing (north up). The web app flips y
  for screen space.
- **Tile order:** tiles are addressed by their **index** in `tiles/index.json`. Every per-tile array in
  every file has the same length and order.
- **Missing values:** `null` means "no value". Why there is no value is given by the optional `status`
  map (below). `0` is a real zero.
- **Localisation:** labels are objects `{ "de": "...", "en": "..." }`. The browser uses localized place names where available.
- **Identifiers:**
  - metric IDs are dotted lowercase, for example `pop.total`, `elev.mean`;
  - source IDs are kebab-case, for example `bev-boundaries`;
  - ISO country codes are uppercase.

## Files

### `manifest.json`
```json
{
  "formatVersion": 1,
  "releaseId": "fixture-2026.5+rules-0.4.1.r3",
  "title": { "de": "Testregion Vorarlberg–Liechtenstein", "en": "Fixture Vorarlberg–Liechtenstein" },
  "grid": { "id": "eu3035-hex5k-v1", "crs": "EPSG:3035", "orientation": "pointy",
            "widthMeters": 5000, "originX": 0, "originY": 0 },
  "releaseRevision": 3,
  "facts": "fixture-2026.5",
  "ruleset": "rules-0.4.1",
  "audience": "local",
  "bbox": [4271000, 2631000, 4352000, 2724000],
  "countries": [ { "iso": "AT", "role": "full" }, { "iso": "LI", "role": "full" },
                 { "iso": "CH", "role": "fog" }, { "iso": "DE", "role": "fog" } ],
  "defaultLens": "terrain",
  "files": { "tiles/index.json": "sha256:…", "…": "…" },
  "inputs": [ { "source": "bev-boundaries", "asset": "states", "file": "VGD_Vorarlberg_20260402.zip", "sha256": "…" } ],
  "toolchain": { "java": "25.0.5", "gdal": "3.x.y", "proj": "…", "geos": "…", "postgres": "19.x", "postgis": "3.7.x" },
  "world": "fixture"
}
```
`files` inventories the release. A listed `relief-tiles.json` transitively inventories the relief WebP tiles. Hashes must not depend on build time or order.

`databaseLicence` is an optional format v1 field for consumers. Atlas4X public editions declare
`"databaseLicence": "ODbL-1.0"` and the web app displays it in **About & sources**. Older and local
manifests can omit it. See [the public download convention](#public-database-download).

`manifest.inputs` is the deduplicated union of `w_<world>.run.inputs.layers`, sorted by the `source/asset/file` key.
Each entry carries the pinned SHA-256 for that file. With the facts database, `atlas verify` checks that the
listed tuples match the consumed inputs and appear in the staging world's lock or in repository curation pins.

`manifest.toolchain["gdalwarp.<raster filename>"]` records the staged warp options per product, including
resampling, output resolution, pixel alignment and any GHSL sum normalization. DEM resolutions and GHSL
products have separate entries.

### `tiles/index.json`
```json
{ "count": 390,
  "q": [551, 552, …],
  "r": [607, 607, …],
  "country": ["CH", "CH", …],
  "role": ["fog", "fog", …] }
```
- `country` is the **majority** country by area (`null` if the tile is mostly outside all countries).
- `role` is that country's role, and `null` exactly when `country` is `null`. Read the status from each metric column. Elevation and terrain can have values outside administrative coverage.
- Exact shares are in `tiles/country-shares.json`.

### `tiles/country-shares.json`
```json
{ "tile": [0, 0, 5, …], "iso": ["AT", "CH", "AT", …], "share": [0.62, 0.38, 1.0, …] }
```
This file is sparse: one row per published (tile, country) share. Shares of a tile sum to ≤ 1; the
rest is outside all known countries. `iso` may be `"undetermined"`, for example on Lake Constance's Obersee.

### `metrics.json` (catalogue)
```json
[ { "id": "pop.total",
    "label": { "de": "Bevölkerung", "en": "Population" },
    "unit": "persons", "kind": "extensive", "comparability": "EU",
    "method": "modelled",
    "methodText": { "de": "…", "en": "…" },
    "referencePeriod": "…",
    "sources": ["bev-boundaries", "eurostat-geostat-2021", "ghsl", "natural-earth-countries",
                "osm", "statat-population-2026", "swissboundaries3d"],
    "scale": { "type": "quantile", "breaks": [0, 93, 490, 1000, 1800, 3400] } } ]
```
| Field | Values |
|---|---|
| `kind` | `extensive` \| `intensive` \| `categorical` |
| `method` | `measured` \| `modelled` \| `rule` |
| `comparability` | `EU` \| `NATIONAL` |
| `scale.type` | `quantile` \| `linear` \| `categorical`. For categorical metrics, `scale.categories` is a list of `{ "code", "label", "color" }` |

**Class breaks.** `scale.breaks` is an ascending list of class **lower bounds**.
- Class `i` contains values `v` with `breaks[i] ≤ v < breaks[i+1]`.
- Values below `breaks[0]` fall into class 0.
- Values at or above the last break fall into the last class.
- Consumers never extrapolate beyond the classes.
- If `breaks` is missing, consumers derive 6 classes from the data: quantile classes for `quantile`,
  equal-interval classes for `linear`.

### `tiles/<metricId>.json` (one file per metric)
```json
{ "metric": "pop.total", "values": [ 1234, 0, null, … ], "status": { "2": "missing" } }
```
- `values` has length `count`.
- `status` is optional and sparse, keyed by tile index as a canonical decimal string (`"12"`, never `"012"`
  or `"12.0"`). Codes: `suppressed`, `not_reported`, `missing`,
  `outside`.
- For categorical metrics, `values` holds category codes (strings).

### `lenses.json`
```json
[ { "id": "terrain", "label": { "de": "Gelände", "en": "Terrain" }, "metric": "terrain.class",
    "palette": "categorical" },
  { "id": "population", "label": { "de": "Bevölkerung", "en": "Population" }, "metric": "pop.total",
    "palette": "sequential", "perCapitaOf": null } ]
```
Lens order in the file is display order. `palette` is `categorical` \| `sequential` \| `diverging`. Colours
for sequential and diverging palettes follow [the shared map palette contract](map-palettes.md) in
the web app and CLI. Categorical colours come from the metric's `scale.categories`.

**Per-capita lenses.** `perCapitaOf` names a denominator metric, normally `pop.total`. When it is set, the
lens shows `values[i] / denominator[i]`:
- when the numerator or the denominator is `null`, the result is `null` and takes the first status found
  (numerator first, then denominator), for example `outside` or `suppressed`. Without a status it is `missing`;
- when the denominator is `0`, the result is `null` with status `missing`. This takes precedence over the
  operand statuses, even when the numerator is `null`;
- classes are derived from the data, because the metric's `breaks` apply to absolute values.

`null` or a missing field means an absolute lens.

**Required and optional files.**
- **Required:** `manifest.json`, `tiles/index.json`, `metrics.json`, `lenses.json`, one `tiles/<metricId>.json`
  for every metric in `metrics.json`, and `credits.json`.
- **Optional:** `tiles/country-shares.json`, `tiles/fragments.json`, `features/lakes.json`,
  `features/lake-shapes.json`, `admin/units.json`,
  `edges/*.json` and `lines/*.json`. Consumers load optional files only when `manifest.files` lists them, and work without them.
- **Integrity:** strict verification rejects missing or mismatched files. The public web loader rejects a hash mismatch. In local mode the browser warns for ordinary files and requires a valid hash for the relief inventory shard.
- **Credits:** every source referenced in `metrics.json` or in Explorer column descriptors must appear in `credits.json`.
- **Strict verify:** a rules edition requires the `terrain.class` and `terrain.passable` rule metrics and
  `edges/corridors.json`. When the rules produce no corridors, the file has four empty arrays.

### `features/lakes.json` (optional rules output)

```json
[ { "tile": 12, "name": "Zeller See", "areaKm2": 3.757 } ]
```

- `tile` is the index in `tiles/index.json`. A row requires a classified tile with a `terrain.class` other than
  `water`. Several different lake names may appear on a tile, with one row per name.
- `name` is the OSM lake polygon name. `areaKm2` is the positive area inside this tile, rounded to 0.001 km².
  Rows are ordered by tile index and then by name in UTF-8 byte order.
- Rulesets with lake features enabled publish the file, including an empty array when no lakes qualify. Readers
  use it only when it is listed in `manifest.files`. The file is covered by release integrity and rebuild checks,
  and excluded from `manifest.factsDigest`. Readers also accept the legacy path `tiles/lake-features.json`
  and prefer `features/lakes.json` if listed. This optional file keeps `formatVersion` at 1.

### `features/lake-shapes.json` (optional v1 extension)

```json
[ {
  "name": "Example lake",
  "areaKm2": 2.2,
  "label": [4281300, 2651500],
  "waterTiles": [],
  "overview": [[[[4280200, 2650800], [4282400, 2651000], [4281800, 2653000], [4280200, 2650800]]]],
  "detail": [[[[4280200, 2650800], [4282400, 2651000], [4281800, 2653000], [4280200, 2650800]]]]
} ]
```

- There is one record per distinct name in the same edition's `features/lakes.json`, in UTF-8 byte order.
  The connected-area rule selects the same lake components as the fragment file. The shape includes the
  water-classified hexes of those components. Separate qualifying components with the same name share a record.
- Each LOD is an array of polygons, each with an exterior ring followed by any interior rings (islands).
  Positions are `[x, y]` in EPSG:3035 metres. Rings are closed, with at least four positions and no consecutive
  repeats. Each MultiPolygon must be valid and within the envelope of the released hexes to centimetre precision.
- The pipeline intersects the staged named OSM water with the released hexes. It dissolves the selected fragments
  at centimetre precision and simplifies their shorelines with topology preservation at 150 m for `overview`
  and 20 m for `detail`. `areaKm2` is the positive unsimplified clipped area, rounded to 0.001 km².
  The label anchor lies on the largest detail polygon. `waterTiles` lists the water-classified tile indices for
  the selected components in ascending order. Renderers use it to let the shoreline define the water fill.
- `manifest.files` lists and hashes the file. The release inventory records its decoded byte size. The maximum is 2 MiB
  and 100,000 positions across both LODs. The edition carries the OSM credit and ODbL notice under the same
  inputs and licence gate as the other OSM layers. Strict verification checks topology and the release inventory.
  With the database it checks the serialized geometry against the derivation. Rebuild reproduces the file byte for byte.
- Readers use the legacy lake presentation when the geometry file is absent. The file is outside
  `manifest.factsDigest` and leaves `formatVersion` at 1. Existing facts and rules editions use a new
  presentation revision when adding the geometry.

### `features/lake-overview.json` (optional)

When present, this file accompanies `features/lake-shapes.json`. Both files have manifest hashes
and decoded sizes. The overview keeps the same ordered names, label anchors, areas, water tiles
and overview polygons. The `lookup` field replaces `detail`. It has the same polygon and ring
ordering, with each ring represented by one padded standard Base64 string. Decode alternating
x and y signed deltas in centimetres, starting each ring at (0,0). Each delta uses zigzag
encoding followed by unsigned little-endian base-128 varints. Sum in integer centimetres and
divide each coordinate by 100. The original size, extent, closure and vertex limits apply.

Overview drawing uses the coarse polygons. Picking and settlement-label water avoidance use
these exact decoded detail rings, including islands and shoreline boundaries. Direct links at
45 pixels per hex or closer read the canonical shapes. A visitor zooming in from the overview
can draw the detailed shoreline from the verified lookup already in memory. Strict verification
regenerates the complete overview from the canonical file and checks equality. Both files are
presentation data outside the facts digest.

### `tiles/unesco-features.json` (optional)

An array of named point features in both facts and rules editions. The file is listed and
hashed in `manifest.files` when available, with its source entries in the release lineage
and credits. Older releases omit it.

```json
[
  { "id": "1033", "qid": "Q11288310", "tile": 1234,
    "name": { "de": "Historisches Zentrum von Wien", "en": "Historic Centre of Vienna" },
    "x": 4794160.260186054, "y": 2808751.319875451 }
]
```

- `id` is the current UNESCO property or serial component identifier, for example `1363-057`.
  `qid` is its validated Wikidata item. Both are unique in the array. Rows are sorted by `id`.
- `tile` indexes `tiles/index.json`. The finite EPSG:3035 point `(x, y)` belongs to this tile
  by the canonical grid rule. The point identifies a component for map display.
- `name` contains the display label in both languages, falling back to the available name.
  Multiple features may occur on one tile. A serial property's parent is grouping metadata
  in the source audit and contributes no extra point.


### `tiles/wonder-features.json` (optional)

Austria publishes this file in both the facts-only and the rules edition. It is listed and hashed
in `manifest.files` and is included in `manifest.factsDigest`. Older releases can omit it. This is
an additive change to format version 1.

Each row has `id`, `kind` (`peak`, `lake`, `glacier`, `park`, `unesco` or `curated`), a bilingual
`name`, `sources` (IDs in `credits.json`) and at least one marker in `sites`. Rows are sorted by ID.

- `statistic` contains `name`, positive numeric `value`, `unit` (`m`, `km²` or `sites`), `method`
  and `resolution`. Its name, method and resolution are bilingual. Elevation is published to 0.01 m
  and area to 0.001 km². Rounding precision is separate from the source resolution.
- Each site has `id`, bilingual `name`, `tile`, `x` and `y`. The point is in EPSG:3035 and the
  canonical grid rule gives its tile index. `municipalities` lists the Austrian municipality IDs from
  `admin/units.json` that cover the point or have positive-area overlap with an area feature.
  A site's optional `qid` links to its Wikidata item.
- A UNESCO wonder groups the component rows for the property or serial property. A marker copies the
  component's ID, QID, name and coordinates. The statistic counts Austrian entries in the pinned
  snapshot. See the [coverage audit](sources-audit.md#heritage) for gaps in the Danube Limes.
- A curated landmark has a bilingual `reason` in place of a statistic and a single Wikidata-linked
  marker. The repository owns the reasons. Wikidata structured claims are credited under CC0.

See [the wonder calculations](pipeline.md#wonders) for the input and ranking rules.

### `edges/corridors.json` (game-relevant edges, columnar)
```json
{ "tile": [12, 12, 40], "dir": ["E", "NE", "NW"], "kind": ["road", "rail", "road+rail"],
  "cost": [1, 1, 1] }
```
`dir` ∈ {`E`, `NE`, `NW`}. Each shared edge is stored once, on the tile from which it points E, NE or NW.

### `edges/crossings.json` (facts: roads and railways crossing tile edges, columnar)
```json
{ "tile": [12, 40, 41], "dir": ["E", "NE", "NW"], "road": ["motorway", null, "tertiary"], "rail": [true, true, false],
  "tunnel": [false, true, false], "bridge": [false, false, false], "count": [3, 1, 1] }
```
- There is one row per crossed canonical edge only. Edges with no crossing are absent.
- `road` is the highest road class crossing the edge: `motorway` > `trunk` > `primary` > `secondary` > `tertiary`, or `null`.
- `rail` is true for railways (rail, narrow gauge) with usage main or branch.
- `count` is the number of distinct crossing points, snapped to 1 m.
- These are facts. The ruleset turns them into `edges/corridors.json`.

### `lines/<layer>.json` (polylines for drawing)
Published layers include `rivers`, `borders-country`, `borders-municipality`, `roads-major`, `rail`.
```json
{ "layer": "rivers",
  "features": [ { "name": "Rhein", "class": 1, "coords": [[4287000.5, 2650000.0], [4287100.0, 2650500.2]] } ] }
```
- Coordinates are EPSG:3035 metres, simplified for display (tolerance ≤ 100 m).
- `class`: 1 is the most important (widest).

### `admin/units.json`
```json
[ { "id": "AT:gem:2026:80207", "iso": "AT", "level": "municipality", "code": "80207",
    "name": "Bregenz", "parents": ["AT:bez:2026:802", "AT:nuts3:2024:AT342"],
    "centroid": [4302000, 2702000], "tile": 214, "status": "town" } ]
```
`level` ∈ {`country`, `state`, `district`, `municipality`, `nuts3`}. Swiss cantons and their lake areas use
`state`. `parents` may contain several IDs
(multi-parent membership).

`status` is an optional, additive format v1 field for units at `level: "municipality"`.
The Austrian edition publishes it for all Austrian municipalities, using the official five-digit
Gemeindekennziffer (`code`) to join the Statistik Austria register dated 1 January 2026.
The workbook is credited in `credits.json` and the admin layer's input lineage. An absent
field indicates unavailable status. A plain municipality has the explicit value
`municipality`.

| `status` | Deutsch | English |
|---|---|---|
| `statutory-city` | Statutarstadt | Statutory city |
| `town` | Stadtgemeinde | Town |
| `market` | Marktgemeinde | Market town |
| `municipality` | Gemeinde | Municipality |

### `tiles/fragments.json` (lineage of allocations, columnar)
```json
{ "tile": [0, 0, 1], "unit": ["AT:gem:2026:80207", "AT:gem:2026:80217", "…"],
  "areaShare": [0.7, 0.3, 1.0], "popWeight": [0.9, 0.1, 1.0] }
```
- `areaShare` is the share of the **tile's** area in that unit.
- `popWeight` is the share of the tile's allocated population that came from that unit.
- `pop` (optional column) is the population allocated to that fragment in persons. Use it to compare
  contributions exactly: `popWeight × pop.total` cannot match after rounding.
- `gdp` (optional column) is the GDP in MIO EUR (2 decimals) allocated to the fragment; `null` for units
  without GDP (outside Austria).
- **Apportionment:** on a tile with a published value, the fragments' `pop` (and `gdp`) sum exactly to it.
  Each country, in the world's country order, gets the rounded sum of its own fragments; the countries listed
  last absorb any difference; within a country the split is by largest remainder. The first country's values
  therefore never depend on the other countries.

### `credits.json`
```json
[ { "source": "bev-boundaries", "name": "BEV Verwaltungsgrenzen", "licence": "CC BY 4.0",
    "attribution": "© BEV, CC BY 4.0", "url": "https://…" } ]
```
The web app shows these in its "About and sources" panel. The publisher builds one credit from the registry per
distinct source in `manifest.inputs`. Verification requires attribution for each manifest, metric and Explorer source.

### Other field notes

- `metrics.json` → `referencePeriod` is free text. Mixed sources list each period, for example
  `"AT 2026-01-01, LI 2025-12-31, CH 2021-01-01"`.
- `credits.json` entries may carry `licenceUrl`.
- **Release index:** `data/releases/index.json` is an array of `{ "id", "title" }`, ordered newest first
  and outside the release directories. The publisher writes it atomically. The web uses it for edition selection.
- **Validation:** the web app validates catalogues up front and validates metric, edge and line files when
  loaded. `atlas verify --strict` also checks the full inventory, administrative relationships, allocation
  sums, edge uniqueness, facts lineage and public licence requirements. Browser loading can succeed with an
  unresolved admin parent or fragment owner, malformed fragment rows or duplicate edge rows. Strict verification
  rejects those cases.

### Reference periods by area (optional)

A metric can carry `referencePeriodByArea` alongside the existing free-text `referencePeriod`:

```json
{
  "referencePeriod": "Full AT 2026-01-01, full LI 2025-12-31, fog 2021-01-01",
  "referencePeriodByArea": [
    { "scope": "full", "iso": "AT", "date": "2026-01-01" },
    { "scope": "full", "iso": "LI", "date": "2025-12-31" },
    { "scope": "fog", "iso": "CH", "date": "2021-01-01" }
  ]
}
```

When present, the array is non-empty. Each entry gives the coverage scope (`full` or `fog`), the
two-letter uppercase country ISO code and a calendar date in `YYYY-MM-DD` form. For population and
population density, the publisher writes the distinct periods of observations allocated to tiles,
in world country order and then by date. The app localizes country names and dates and groups
neighbouring areas that share a date. Older releases and metrics without the field keep displaying
`referencePeriod` as published.

The optional field is display metadata in format version 1. The facts digest projection still
includes the original `referencePeriod` only. Add the new metadata to an existing release under a
new `releaseRevision`.

### Facts identity and immutable releases

- **`manifest.factsDigest` (definition 2):** `sha256` of a canonical text with one line per item:
  - the header `atlas4x-facts-digest 2`;
  - `grid` with `{id, crs, orientation, widthMeters, originX, originY}`;
  - `file <path> <hex>` for each facts file: `tiles/index.json`, `tiles/country-shares.json`,
    `tiles/fragments.json`, `admin/units.json`, `edges/crossings.json`, `lines/*.json`, and `tiles/<m>.json`
    for every metric listed in `metrics.json` whose method is not `rule`. Include
    `tiles/unesco-features.json` and `tiles/wonder-features.json` when present. Sort by path and use
    the listed SHA-256 hex without its prefix. Verification also checks each file's actual bytes;
  - `metric` with `{id, unit, kind, method, comparability, referencePeriod, sources}` for each non-rule metric;
  - `input <source> <asset> <file> <sha256>` for each manifest input, sorted;
  - `licence <source>` with `{licence, redistribution, shareAlike}` from `sources.yaml` for those sources.

  End every line with LF and encode the projection as UTF-8. Write canonical JSON with the named fields
  in order, strings escaped with Unicode preserved, and numbers in plain decimal without trailing zeros.
  Sort metrics by id, each metric's sources by id, and licence lines by source id.

  The listed paths and catalogue entries define the complete file set. Presentation outputs live outside
  `tiles/` and `lines/` (except rule metric columns). Legacy releases can have `tiles/lake-features.json`.
  Lake fragments and lake shapes are outside definition 2 and the recorded digests of earlier editions still verify.
  The projection also excludes labels, `methodText`, scale/breaks, colours, lenses, credits, corridors,
  Explorer tables and manifest fields such as id, title, audience and toolchain.
- **Facts registry:** `worlds/facts-registry.json` is committed and holds the persistent identity history, one
  entry per facts id: `{factsId, world, digest, status: active|retired, note}`. `atlas publish` decides from it,
  never from the contents of `data/releases/`, so a fresh build and an upgrade choose the same ids:
  - registered active with the same digest: OK;
  - unregistered: refused unless `--register [--note <text>]` adds it;
  - retired, registered with another digest, or registered for another world: refused (exit code 3).

- **Verify:** the "facts registry" check fails for retired, unregistered or differently registered ids. A
  release without `factsDigest`, or with a definition-1 digest, is reported as `LEGACY` (a warning); with
  `--strict` it fails.
- **Immutable directories:** a release directory is never replaced in place. An identical republish is a
  no-op for the directory. The installer updates `index.json` atomically under `data/releases/.publish.lock`,
  before any alias update.
- **`manifest.toolchain`** also records the Docker image digests (`image.postgis`, `image.gdal`,
  `image.osmium`).

### Release revisions and aliases

- **Release id grammar:** `<factsId>+<edition>[.r<N>][-public]`. `<edition>` is `facts` or the ruleset id
  (e.g. `rules-0.4.1`). The revision suffix is omitted for revision 1. Higher revisions use an integer ≥ 2.
- **What bumps what:**
  - changed data → a new **facts id** in the world file (enforced by the facts registry);
  - changed rules → a new **ruleset id** (`rulesets/<name>/ruleset.yaml`). The installer refuses a different
    ruleset hash under the same id as any recorded installed release, across facts ids, revisions and audiences;
  - anything else that changes the bytes of a release while both ids stay the same (labels, Explorer files, line
    levels of detail, credits text, lenses, catalogue texts, publisher code) → **`releaseRevision`**.
- **`releaseRevision`** is an optional integer field (≥ 1, default 1) in `worlds/<world>.yaml`. It applies to
  every edition published from that world file (facts, rules, public) and is reset to 1 when the facts id is
  bumped. It is never counted up automatically: a committed, reviewed number gives the same id on every machine.
- **`manifest.releaseRevision`** is present only when N ≥ 2 (absent means 1) and must match the id suffix. Like
  the id, it is not part of the facts digest.
- **Collisions:** when `data/releases/<id>/` already exists, `atlas publish`
  - with byte-identical content: does nothing to the directory (no-op), but still updates the aliases;
  - with different content: refuses (exit code 3) without touching anything. The message names the differing
    files and the fix: "ruleset changed: bump the ruleset id" if the recorded ruleset sha256 differs, otherwise
    "presentation changed: increase releaseRevision in worlds/<world>.yaml".
- **Local install state:** `data/releases/.release-rulesets.json` sits alongside the release directories.
  It records ruleset hashes for collision checks and default-ruleset provenance for alias
  validation. Retain it when moving an installation for future publication. The sidecar is outside every release
  and contributes no release bytes or hashes.
- **Aliases:** `data/releases/aliases.json` is a JSON object `{ "<alias>": "<releaseId>" }` next to
  `index.json`, written atomically under `data/releases/.publish.lock` after `index.json`, and served `no-cache`.
  - `<world>` (e.g. `at`) → the most recently published **local rules edition built from `rulesets/default`**;
  - `<world>-public` → the most recently published **public rules edition built from `rulesets/default`**.
  The current default is `rules-0.4.1`. Publishing with `--ruleset default` records default-ruleset provenance
  for the Austria and fixture editions. When a target has no provenance record, verification requires its
  ruleset ID to match the current default. A recorded historical default edition remains a valid alias target.
  - Facts editions and other rulesets get no alias. Alias names never contain `+`, so they cannot collide with
    release ids. Every successful publish of a matching edition moves its alias, including an identical
    (no-op) republish; that is also how an alias is pointed back to an older release.
- **Web app:** `?release=<value>` first looks `<value>` up in `aliases.json`, then treats it as a release id.
  The URL keeps the alias (stable bookmarks); the UI shows the resolved release id. The picker lists the
  aliases first. A missing `aliases.json` means no aliases (older installs keep working).
- **Public catalogue:** `/releases/index.json` contains an entry `{ "id": "<releaseId>", "title": { "de": "…", "en": "…" } }`
  for every current and retained public edition. Each entry resolves to a public manifest under that exact ID.
  The Pages build promotes its `at-public` alias with the assembled catalogue after all verification passes.
- **CLI:** options that take a release (`--release`, `--a`, `--b`) also accept an alias.
- **Verify:** checks the id grammar, `manifest.releaseRevision` against the id suffix, and that every alias in
  `aliases.json` points at an installed release of the right kind.

### Audience, licences and rounding

- **Manifest:** `audience` is `local` or `public`. A public release carries `"databaseLicence": "ODbL-1.0"`.
  Its id has the suffix `-public`, and its index title ends with `· public` (de: `· öffentlich`).
- **Credits:** entries may carry `notices` (required legal notices, from `sources.yaml` → `requiredNotices`)
  and `changes` (the adaptation note, which can be source-specific). The licence gate checks required
  notices and conditional-source change notes against the registry. The earlier default change note
  remains valid for existing releases.
- **Country shares** are rounded per country in the world's country order. A country's published share
  therefore never depends on the countries listed after it.
- **Mostly-lake tiles:** a tile whose `undetermined` share is greater than the sum of all known countries'
  shares publishes `pop.total`, `pop.density` and `gdp.total` as `null` with status `outside`, like a tile
  without any known country. Its units' contributions stay in `tiles/fragments.json` (`pop`, `gdp`). There is
  no separate status code; `tiles/country-shares.json` has the `undetermined` share.
- **Rounding:** values are rounded half-up to the metric's decimals, but a non-zero value is never published
  as `0`. It becomes the smallest step instead: 0.1 persons, 0.01 MIO EUR, 0.0001 for shares. A published `0`
  is a real zero.

### Public database download

Serve an unrestricted ZIP of each hosted public edition at `/releases/<releaseId>.zip` on the same
origin as the atlas. Use the exact edition ID from its manifest as the filename (the browser
URL-encodes the ID, including `+`). The archive contains the complete edition directory, including
`manifest.json`, `credits.json` and all inventoried files. Keep the ZIP available at that immutable
URL while the edition is available. **About & sources** links to the archive and the
[ODbL 1.0 text](https://opendatacommons.org/licenses/odbl/1-0/).
The ZIP files contain the installed release bytes verbatim. Serve the checksum at
`/releases/<releaseId>.zip.sha256`. The ZIP URL can answer with a 302 to the publicly accessible asset.

ODbL covers the Atlas4X derivative database. Third-party terms remain in force for the covered
contents. Retain the source credits, CC BY attribution and change notices, and the
[Copernicus WorldDEM-30 Article 6 obligations](https://documentation.dataspace.copernicus.eu/APIs/SentinelHub/Data/DEM/resources/license/License-COPDEM-30.pdf),
including for downstream users of covered DEM material. The project code uses MIT.

### Unknown files and line levels of detail

- **`manifest.files` is an inventory.** Consumers fetch only the files they understand, when they need them.
  They **ignore unknown files and never fetch them**. This is what makes additions truly additive.
- **`manifest.sizes`** (optional): `{ "<path>": <bytes> }` gives the uncompressed size of each file in
  `manifest.files`. When present, `atlas verify` checks the same key set and each size against the file on disk.
- **`lines-lod.json`** (optional): line levels of detail.
  ```json
  { "levels": [
      { "id": "overview", "minPxPerHex": 0,  "tolerance": 300, "layers": { "rivers": "lines-lod/overview/rivers.json", "borders-country": "lines-lod/overview/borders-country.json" } },
      { "id": "regional", "minPxPerHex": 24, "tolerance": 100, "layers": { "…": "…" } },
      { "id": "detail",   "minPxPerHex": 64, "tolerance": 25,  "layers": { "rivers": "lines/rivers.json", "…": "…" } } ] }
  ```
  - Level files have the same schema as `lines/<layer>.json`.
  - A level may omit minor classes; `overview` normally keeps only major rivers, country borders and the top
    road/rail classes.
  - `detail` may point at the canonical `lines/<layer>.json`.
  - Clients pick the level by on-screen hex size, with hysteresis.
  - The facts digest covers the canonical lines. When the LOD catalogue or a LOD layer is present, `atlas verify`
    regenerates the expected catalogue and layers from the canonical lines, compares their hashes and rejects
    extra LOD layers.
- **Compression** happens at the HTTP layer (gzip/brotli), never inside release files, so hashes do not depend on a
  zlib version. Serve release directories with `Cache-Control: immutable` and `index.json` and `aliases.json`
  with `no-cache`.

### Map view sidecars (optional v1 extension)

A release can advertise both sidecars under `manifest.extensions.mapView`. Older consumers can ignore
the entry and use the canonical files and whole-layer LODs. Every sidecar must have an entry in
`manifest.files` and `manifest.sizes`. The extension and its files are derived presentation data and are
excluded from `factsDigest`.

```json
{
  "grid": "eu3035-hex5k-v1",
  "places": "view/places.json",
  "lines": {
    "scheme": "offset-rect-v1",
    "chunkSize": 32,
    "bounds": [-1, 0, 0, 0],
    "levels": {
      "regional": { "rivers": ["-1_0", "0_0"] },
      "detail":   { "rivers": ["-1_0", "0_0"] }
    }
  }
}
```

- `grid` matches `manifest.grid.id`. `lines.levels` maps `regional` and `detail` to layer IDs and lists
  of nonempty chunk keys. Each key is the canonical signed decimal pair `cx_cy` (no leading zeros
  or plus signs), sorted by numeric `cx`, then `cy`. The file path is
  `view/lines/<lod>/<layer>/<cx>_<cy>.json`. Missing keys have no linework. `bounds` is the inclusive
  `[minCx, minCy, maxCx, maxCy]` envelope of the listed keys across layers and levels, or null if
  none are listed. Each source layer is represented, with an empty list when it has no linework.
- For tile `(q,r)`, the offset column is `q + floor(r / 2)`. Chunk indices are
  `floor(offsetColumn / chunkSize)` and `floor(r / chunkSize)`. For line placement and viewport
  selection, use the projected rectangle with west and south sides at
  `originX + (chunkSize * cx - 0.25) * widthMeters` and
  `originY + (chunkSize * cy - 0.5) * rowSpacing`. Compute east and north by evaluating the same
  formulas at `cx + 1` and `cy + 1`. Here `rowSpacing = 1.5 * (widthMeters / sqrt(3))`.
  These rectangles partition the projected plane and group the tile centres. Select present keys
  by intersecting the projected view bounds with these rectangles. The inventory can extend beyond
  the tile-centre extent of the world. Use the LOD thresholds in `lines-lod.json` and its whole-layer
  files for overview.
- Each chunk has the `{layer, features}` shape of the line files. It keeps each source feature's
  class and optional name. Each feature record is a contiguous piece in source coordinate order
  and carries `feature` (its zero-based source feature index in that layer and LOD) and `part`
  (its zero-based piece index across chunks). A file is ordered by `feature`, then `part`.
  Regional pieces subdivide `lines-lod/regional/<layer>.json`; detail pieces subdivide
  `lines/<layer>.json`. A cut inserts an interpolated intersection with the chunk plane. Both
  adjacent pieces share that endpoint. Boundary-collinear segments belong to the east or north
  chunk. Zero-length pieces are omitted. Consecutive source vertices and their joins are retained
  wherever possible. At a source vertex on a seam the new piece includes `previous: [x,y]`, its
  incoming direction point. Use it only to draw the join at the start of the new piece. Draw no
  incoming segment or additional end cap there. At interpolated seams the adjacent butt-ended
  strips meet directly. Join metadata may refer outside the rectangle.
- `view/places.json` contains four aligned arrays. `dominantMunicipality[tileIndex]` is the
  zero-based admin index of the named municipality with the greatest finite positive `areaShare`
  on that tile. Ties keep the earliest canonical fragment row. Null means no qualifying
  fragment. This is the hover lookup, so fog-country fragments can qualify and shares are
  compared per row.
- `settlementTile`, `settlementPopulation` and `populationRank` are aligned to the row order of
  `admin/units.json`. Only named municipalities in full-coverage countries with an anchor have
  non-null entries. Names must contain a character remaining after ECMAScript `trim()`.
  For each municipality, sum finite `pop` values in canonical fragment order using binary64
  arithmetic, including zero and independent of area share. Pick the tile of its greatest
  finite fragment `pop`, breaking ties by lower tile index. With no such fragment, use its
  canonical admin `tile` as the anchor and set population to zero. If both anchors are absent,
  all three entries are null. Labels are located at the centre of the anchor tile. Rank is
  zero-based in descending population order, with name then ID ascending in UTF-16 code unit
  order. Clients use the existing admin ancestry and centroid coverage rules to promote region
  and district winners, assign label tiers and decide overview visibility.
- The publisher and verifier derive the sidecars from the tile index, units, fragments and
  canonical lines (including the reproducible regional simplification). The verifier checks the
  index, file inventory, sizes and hashes. For each source LOD the chunk paths must cover the
  source centre lines in both directions within `10⁻⁶ m`. Byte comparison checks the shipped pieces
  against the verified partition and the place arrays against the canonical inputs.

### Shaded relief (optional v1 extension)

A release can carry a cartographic shaded relief rendered from its facts run's Copernicus DEM by `tools/relief/`
(Blender/Cycles). The same index can additionally describe terrain normals and ambient occlusion for dynamic
lighting. The extension is advertised as

```json
"extensions": { "relief": { "scheme": "relief-rect-v1", "index": "relief/index.json" } }
```

The index is listed in `manifest.files` and `manifest.sizes`. A publisher can put all tile entries
in the separately listed and hashed `relief-tiles.json`. Its `files` and `sizes` objects use the
same keys, release-root-relative paths, SHA-256 digests and decoded byte counts as the manifest.
Only `relief/[normal/|ao/]<level>/<tx>_<ty>.webp` entries belong there. A sharded inventory
must contain at least one entry, fit within 2 MiB and have no tile entries in the root inventory.
Readers authenticate the shard before using a tile entry. Strict verification checks sizes,
hashes, index coverage, WebP headers and the original bundle pin against the expanded inventory.
Editions without a shard retain their inline inventory. The
relief is derived presentation data: it is outside `factsDigest` and carries no facts. It is never needed for
the first paint; clients fetch `relief/index.json` and tiles only when they draw relief.

The world file's `relief` map pins the bundle per facts revision, for example
`at-2026.16.r3: sha256:<digest>` for the Austrian revision 3.
An optional `<factsId>[.r<N>]-public` key overrides the pin for public editions of that revision.
The public publisher omits `generator.device` from the canonical index before hashing it.
Use `atlas relief --world <world> --pin --public` to compute that pin from the current product.
The digest hashes the UTF-8 lines
`<release-relative path> sha256:<file hash>\n`, sorted by path, for `relief/index.json` and every relief tile.
This pins the published form of the generator product and lets file-only verification check it using the
release inventory and file bytes. Publish requires a matching local product when the revision has a pin.
A revision without a pin publishes without relief, even when a local product is installed.
Adding, removing or changing the bundle for the same facts requires a new `releaseRevision`.

Publish and rebuild look first in `$ATLAS_RELIEF_DIR/<world>/bundles/<hex digest>/` using the revision's
local digest when available, with
`<repository root>/data/relief` as the default relief root. If that directory is absent, they check the current
product in `<world>/`. A bundle contains the original generator `relief.json` and all files it lists.
Retain the bundle for every installed pin alongside the releases. See the [bundle installation instructions](../tools/relief/README.md#pinned-bundles).

`relief/index.json`:

```json
{
  "scheme": "relief-rect-v1",
  "crs": "EPSG:3035",
  "coverage": [4270000, 2580000, 4870000, 2907000],
  "tileSize": 512,
  "format": "webp-lossless-grey",
  "neutral": 128,
  "levels": [
    { "level": 0, "pixelSize": 100, "path": "relief/0/{tx}_{ty}.webp", "bounds": [83, 50, 95, 56],
      "tiles": ["83_50", "83_51", "…"] },
    { "level": 1, "pixelSize": 200, "path": "relief/1/{tx}_{ty}.webp", "bounds": [41, 25, 47, 28], "tiles": ["…"] },
    { "level": 2, "pixelSize": 400, "path": "relief/2/{tx}_{ty}.webp", "bounds": [20, 12, 23, 14], "tiles": ["…"] }
  ],
  "sources": ["copernicus-dem-glo30"],
  "input": { "source": "copernicus-dem-glo30", "product": "dem_25m.tif", "sha256": "…", "grid": "…" },
  "generator": { "tool": "tools/relief", "version": "1", "blender": "5.3.0", "device": "…", "parameters": { "…": "…" } }
}
```

- **Grid.** Level `k` has square pixels of `pixelSize` metres (`pixelSize(k) = pixelSize(0) · 2^k`) and tiles of
  `tileSize × tileSize` pixels anchored at the CRS origin. Tile `(tx, ty)` covers
  `x ∈ [tx · span, (tx + 1) · span)` and `y ∈ [ty · span, (ty + 1) · span)` with `span = tileSize · pixelSize`.
  Image row 0 is the north edge, column 0 the west edge, so pixel `(col, row)` of tile `(tx, ty)` covers
  `x ∈ [tx · span + col · pixelSize, … + pixelSize)`, `y ∈ ((ty + 1) · span − (row + 1) · pixelSize, … + pixelSize]`.
  One level-`k+1` tile covers exactly 2 × 2 level-`k` tiles; each level-`k+1` pixel is the mean of its 2 × 2
  level-`k` pixels before quantisation. Normal vectors are averaged component-wise and normalised before encoding.
- **Tiles.** `tiles` lists, per level, exactly the tiles that intersect `coverage`, as canonical signed decimal
  `tx_ty` keys sorted by `tx`, then `ty`. `bounds` is their inclusive `[minTx, minTy, maxTx, maxTy]`. The file is
  `path` with `{tx}` and `{ty}` replaced. Lighting layers use the same `tiles`, `bounds`, `pixelSize`, `coverage`
  and `tileSize`. Only the index and the enumerated tiles may be present under `relief/`.
- **Shade pixels.** Lossless WebP (`VP8L`), 8-bit grey stored as R = G = B, no alpha. The value `v` encodes the shade
  factor `v / neutral` relative to flat, open ground under the same lighting: `128` = flat ground (no change),
  lower = shaded or sky-occluded, higher = slopes facing the light. Samples outside `coverage` or without DEM data
  contribute `neutral` to averaging. Clients may multiply a colour by `mix(1, v / 128, strength)` or use any blend
  whose neutral is mid-grey (overlay, soft light).
- **Level choice.** Pick the coarsest level whose `pixelSize` is at most twice the screen's metres per pixel
  (magnified at most 2×) and fetch only the listed tiles that intersect the view.
  The relief is smooth, so bilinear magnification is fine; fetch tiles as the visible extent changes.
- **Coverage.** The relief must contain the release bbox plus 5 km on every side, so all hexes of the release,
  including the fog ring, are covered. Publish and verify check this independently of the tile inventory.
- **Provenance.** `input` names the staged DEM product and its SHA-256; `generator` records the tool version,
  Blender version, render parameters and, for local editions, the device. `sources` lists the credited source; `credits.json` must have
  its credit (the Copernicus DEM credit with its required notice). The generator and publisher resolve the DEM
  generation from the facts run's `stage_snapshots`.
- **Verify.** `atlas verify` checks the extension object, the index (scheme, CRS, formats, encodings, neutral values,
  level pixel sizes, the tile lists and bounds implied by the coverage, canonical form), the inventory (every tile listed
  with size and hash, nothing else under `relief/`), each tile's WebP header (lossless, `tileSize` square) and the
  credit. It checks the committed pin, including the presence or absence of relief. Strict verification requires
  the release world's YAML even for releases without relief. With the database it checks
  that `input.sha256` equals the SHA-256 of `dem_25m.tif` from the facts run's recorded generation.

**Lighting layers (optional).** The index may add this `layers` object, with both entries. Existing shade fields,
including `levels[].path`, retain their original meaning. The manifest descriptor stays the same and the inventory
adds one file hash and size per tile. Older readers can continue to load the shade alone.

```json
"layers": {
  "normal": {
    "format": "webp-lossless-rgb",
    "encoding": "east-north-up-snorm8",
    "neutral": [128, 128, 255],
    "path": "relief/normal/{level}/{tx}_{ty}.webp"
  },
  "ao": {
    "format": "webp-lossless-grey",
    "encoding": "visibility-unorm8",
    "neutral": 255,
    "path": "relief/ao/{level}/{tx}_{ty}.webp"
  }
}
```

- Substitute `levels[].level`, `tx` and `ty` in both templates. Use the same LOD, tile pair and UVs for both
  textures. Index rows run north to south. In a north-up view, +G points north (screen up), regardless of the
  texture upload API's V convention.
- Sample both WebPs as data textures without sRGB decoding or alpha. For a normal sample `c` with channels
  in `[0, 1]`, compute `N = normalize((255*c - 128) / 127)` after bilinear filtering. R is +easting, G is
  +northing and B is +up in the tangent frame of the projected map plane. Flat open ground is exactly `(0,0,1)`.
  `generator.parameters.verticalExaggeration` is the positive multiplier already applied to elevations (1.5 for
  Austria). A shader uses the resulting normals directly.
- AO is one visibility value `V = R / 255` for a byte-valued R, with G and B equal to R. White is unoccluded.
  Apply `V` to the ambient term. Compute direct light from `max(dot(N,L),0)` with light direction `L` in the
  same frame. AO estimates sky obstruction, so it stays fixed as the sun moves. The normal map responds to the
  moving sun via Lambert lighting and does not encode dynamic cast shadows.
- Keep both fetches off the first-paint path. Use dynamic shading when both textures for a tile are ready.
  Use the existing shade path for releases without `layers` or when a dynamic tile cannot load. Apply one relief
  factor to the hex fill below glyphs and labels. [Lighting presets and mock-ups](../tools/relief/README.md#dynamic-lighting-preview).

### Explorer files (optional)

Municipality-level (and coarser) tables for the Explorer. Definition 2 of `factsDigest` covers the
tile facts basis. Explorer tables, including primary municipal observations and statuses, are covered by
the individual edition's `manifest.files` hashes and the immutable release directory. Many of these
tables use unrounded allocations or observations and require the pinned source inputs and pipeline to
reproduce. Their published columns can change between revisions with the same definition-2 digest.

- `explorer/catalog.json`:
  ```json
  { "levels": [ { "id": "municipality", "label": { "de": "Gemeinden", "en": "Municipalities" }, "count": 2249 } ],
    "columns": [ { "id": "pop.total", "level": "municipality", "label": { "de": "…", "en": "…" }, "unit": "persons",
                   "kind": "extensive", "method": "measured", "aggregation": "observation",
                   "sources": ["statat-population-2026"] } ] }
  ```
  `aggregation` says how a value was obtained:
  - `observation`: the published value for that unit (e.g. municipal population);
  - `sum`: Σ of the unit's exact allocations, not of rounded tiles;
  - `area-mean`: area-weighted mean over the unit's tile fragments;
  - `dominant`: the categorical class with the largest area share;
  - `share` divides summed components to give the area share of a class or the share of an eligible population.
    The corresponding tile metric's metadata describes the denominator when available.
  The descriptor's `method` describes the Explorer value at that level. Observed workplace, AMS and
  seasonal nights counts use `measured`. Their allocated tile columns use `modelled`.

  Municipality share descriptors can include `comparisonByCountry`, an object of ISO country codes
  mapped to a share between 0 and 1. Education and AEST unemployment divide the sum of the
  unrounded numerators by the sum of the paired eligible counts (residents aged 15+ or the AEST
  labour force) across the municipalities present in that country's table. Pairs require a
  reported numerator and a positive denominator. A country with no eligible pairs has no entry.
  This is a national comparison for full national coverage and a coverage comparison for fixtures.
  Older catalogues omit the field.
- `explorer/<level>/units.json`: columnar `{ "id": [...], "name": [...], "parents": [[...], ...], "tiles": [[...], ...],
  "labelTile": [...] }`, sorted by `id`. `tiles` are the tile indices with a fragment of the unit; `labelTile` is
  the most populous tile.
- `explorer/<level>/<columnId>.json`: `{ "column": "pop.total", "level": "municipality", "values": [...],
  "status": { "<row>": "<code>" } }`, aligned with `units.json` order. The status codes are the same as for tiles.
- Rounding as for tiles: a positive value never publishes as 0.
- The publisher derives each column's `sources` from the recorded input lineage for that column file.
  District `area.km2` cites BEV, whose municipal geometries are summed. Public installation and
  verification both check sources named by the column descriptors.
  Explorer readers open the catalogue and its declared tables. Additional files below `explorer/` are
  ignored by the Explorer reader and still covered by the release inventory and integrity checks.

#### Municipal structure columns and population trend (optional v1 extension)

Austria publishes standard municipality Explorer columns. Each listed base ID has
a `.count` column in persons and a `.share` column as a fraction of the matching municipal total.

| Base prefix | Group suffixes |
|---|---|
| `age` | `0to17`, `18to34`, `35to64`, `65plus` |
| `sector` | `agriculture`, `industry`, `construction`, `trade`, `hospitality`, `business`, `publicservices`, `other` |
| `commute` | `within`, `district`, `state`, `otherstate`, `abroad` |
| `attainment` | `compulsory`, `apprenticeship`, `bms`, `ahsbhs`, `tertiary` |
| `birthplace` | `austria`, `euefta`, `othereurope`, `outsideeurope`, `unknown` |

`age.median` is a numeric column in years. The median uses completed ages and can be a half-year
when the two middle ages of the distribution differ. Count columns have `aggregation: "sum"`.
Share columns carry the existing `comparisonByCountry.AT`, computed from pooled national
numerators and denominators. Counts carry optional `nationalReferenceByCountry.AT` with the
national sum. The median carries the same field with the median of the national age distribution.
Each structure descriptor supplies `referencePeriod` (ISO date), bilingual `methodText` and
`coverageByCountry` (ISO code to `{ "reported": 2092, "total": 2092 }` for Austria).
Shares are published to eight decimal places; national comparisons to twelve.
Neighbour rows have null values and status `not_reported`.
See the [definitions and denominators](pipeline.md#austrian-municipal-structure).

`explorer/municipality/population-trend.json` is an optional sidecar discovered through
`manifest.files`. Its rows use the municipality `units.json` order. Each non-null row lists
the resident population on 1 January in `years` order on 1 January 2026 boundaries.
`national.AT` uses the same year order. A null row has an entry in the sparse `status` map.
`sources` lists the credited inputs.

```json
{
  "years": [2020, 2021, 2022, 2023, 2024, 2025, 2026],
  "values": [[101, 103, 102, 107, 104, 106, 108], null],
  "status": { "1": "not_reported" },
  "national": { "AT": [101, 103, 102, 107, 104, 106, 108] },
  "sources": ["statat-population-trend"]
}
```

The sidecar and Explorer columns are covered by the release inventory. Their raw source pins
are included in the existing facts digest inputs. Older editions may omit the entire extension.

### Yields (optional rules output)

Rulesets with yields add six numeric metrics `yield.food`, `yield.production`, `yield.gold`, `yield.science`,
`yield.culture` and `yield.tourism` to `metrics.json` with `method: "rule"` and `unit: "pips"`. Each standard
`tiles/yield.<name>.json` column has integers from zero through the rule's cap (at most five), or `null`
with a status. A value of zero is a scored tile below the first threshold. An absent yield metric means
the edition has no such rule.

Look up `yields/<name>.json` in `manifest.files` for the matching trace. It contains:

| Field | Meaning |
|---|---|
| `metric` | ID of the pip column, e.g. `yield.gold` |
| `ruleId` | Versioned rule ID, e.g. `rules-0.4.1/yield.gold` |
| `transform` | `IDENTITY` (one input), `SUM` (all inputs), or `OPEN_GENTLE_SHARE` (largest of the first two inputs times `max(0, 1 − sum of remaining inputs)`) |
| `thresholds` | Increasing, inclusive thresholds in score units, one per possible pip |
| `inputs` | In rule order. Each has `metric`, `method`, `unit` and `values` aligned to `tiles/index.json`. When the release contains the source file, `factFile` gives its path in `manifest.files`. |
| `score` | Transformed input value per tile, or `null` if any input is unavailable |

For tile index `i`, every earned pip `j` from 1 through `tiles/yield.<name>.json.values[i]` uses the trace's
`ruleId` and input values at index `i`. Its crossed threshold is `thresholds[j - 1]`. Use the pip column's
status for an unavailable score. Build the explanation with the localized catalogue method text and trace
values. Omit `factFile` for a source file the release does not contain. For an unavailable score, take the
first applicable input status in this order: `suppressed`, `missing`, `not_reported`, `outside`. An absent
source contributes `not_reported`. Use `missing` if none of the inputs supplies a status.

Two operands have their own rule-input IDs. `heritage.unesco.components` counts the point records in
`tiles/unesco-features.json` with the matching tile index. `education.tertiary.estimated` is the allocated
estimate of people with tertiary attainment, carried here at one decimal place. Its `factFile` points to
the related published share `tiles/education.tertiary.json`.
Strict verification checks the inventoried paths and derivation statuses. With the reconciled database
available it also compares each trace operand against its value at publication precision.

Explorer lists municipality columns for the same six IDs in `explorer/catalog.json`. Read
`explorer/municipality/yield.<name>.json` aligned to `explorer/municipality/units.json` for the municipality profile total.
Each intersecting hex contributes its pips multiplied by
the municipality's unrounded fragment area divided by the full hex area. Missing tile scores
(including `outside`) contribute nothing. Sum all contributions and apply the Explorer rounding
rule to the whole-pip total. Round half up and preserve any positive sum as at least one pip.
A country must report the rule's country-specific inputs for its municipalities
to receive totals. Other countries publish `null` with `not_reported`. A reporting municipality with no
scored tiles uses `suppressed`, `missing` or `outside` from the intersecting tiles, in that order. A
scored zero remains numeric. For Austrian tourism, the seasonal reports apply to every municipality
in a joint reporting zone, including Tweng and Untertauern in Obertauern. When neither season is
available for the zone, its municipal yield is `null` with the local `missing` or `suppressed` status.
Strict verify bounds each numeric result by the published pips on that municipality's tiles and
enforces reporting coverage and the presence of a scored tile for current editions.
The columns keep `method: "rule"` and `aggregation: "sum"`. District columns are omitted.

These paths are inventoried by size and hash. Their tile metrics and lineage are outside `factsDigest`
under its existing definition. The facts files, input tuples and digest stay the same across editions.
See [the yield rules](ruleset.md#yields) for score units, thresholds and wording.

### Austrian labour and education lenses

Austrian editions expose `workplace.total` (persons), `workplace.density` (persons/km² of Austrian
coverage), `education.secondary` and `education.tertiary` (shares of residents aged 15+), `unemployment.aest`
(share of the AEST labour force aged 15+) and `unemployment.ams` (persons registered unemployed with AMS at
month-end). The same columns are available in Explorer at municipality and district level.
Rates and shares are ratios of summed components, with the eligible denominator defined per metric. The metrics
carry the date of each observation in `referencePeriod`. These lenses use the sequential palette. See
[Labour and education in the pipeline](pipeline.md#labour-and-education) for weighting and coverage.

### Austrian protected-area and climate lenses

Austria publishes five optional metrics and corresponding municipality Explorer columns using the existing
version 1 files.

| Metric | Unit | Reference period | Lens |
|---|---|---|---|
| `protected.nationalpark` | share | 2025-12-31 | `national-parks` |
| `protected.natura2000` | share | 2025-12-31 | `protected-natura2000` |
| `climate.temperature` | °C | 1991–2020 | `climate-temperature` |
| `climate.precipitation` | mm | 1991–2020 | `climate-precipitation` |
| `climate.sunshine` | h | 1991–2020 | `climate-sunshine` |

National park share counts the union of park polygons, divided by the Austrian portion of the tile or
the full municipal area in Explorer. Climate values are valid-area-weighted means. Tiles with no Austrian
fragments carry `outside`. Climate values below 50% valid area carry `missing`. The inputs and method are
described in the [pipeline](pipeline.md#protected-areas-and-climate-normals).

## Versioning

- **Additive changes** (new optional fields, new lenses or metrics) keep `formatVersion` 1.
- **Renaming or removing** a field, or changing its meaning, requires `formatVersion` 2.
- The web app refuses a release whose `formatVersion` it does not know and says so to the user.
