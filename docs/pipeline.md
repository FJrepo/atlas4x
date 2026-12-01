# Data pipeline

Fetch records the inputs. Stage turns them into reusable geospatial layers. Reconcile allocates
observations to hexes. Derive interprets the facts using the selected ruleset. Publish writes an
immutable edition, and verify checks its files and provenance. [Source audit](sources-audit.md) ·
[Release contract](release-format.md) · [Terrain and yield rules](ruleset.md)

## Running it

From the repository root, build and verify a local fixture edition:

```bash
make setup && make up
./mvnw -B -q -DskipTests package
atlas() { scripts/atlas.sh "$@"; }
atlas fetch --world fixture
atlas stage --world fixture
atlas reconcile --world fixture
atlas derive --world fixture --ruleset default
atlas publish --world fixture --ruleset default
atlas verify --release fixture --rebuild --strict
```

With a matching cache, use `fetch --offline` to verify the locked inputs. For Austria, use
`--world at`. The `fixture-at` world reuses fixture staging. Run reconcile, derive and publish
for it separately to compare Austrian contributions across the two fixture worlds.

### Rebuild from current upstream inputs

Use a separate checkout for a local snapshot. The committed locks describe the releases' original inputs.
Geofabrik `*-latest.osm.pbf`, live Wikidata queries and AMS downloads can change in place. The pinned
downloads total about 8.6 GB for `at` and 2.6 GB for `fixture`. Allow extra disk space for staging.

```bash
export ATLAS_CACHE_DIR="$PWD/data/local-cache"
make setup
make up
./mvnw -B -DskipTests package
world=at  # or fixture
scripts/atlas.sh fetch --world "$world" --force
```

`--force` re-downloads inputs and accepts new upstream hashes into the local `worlds/<world>.lock.json`.
The separate cache keeps those bytes apart from other checkouts' pinned inputs. Upstream download and
staging still require the providers to be available and to serve compatible data. The CLI skips authenticated
CLMS acquisition. OSM supplies the land-cover and hydrographic inputs.

In `worlds/<world>.yaml`, set `release.facts` to a fresh ID with two numeric components, for example `at-local-20261129.1`
or `fixture-local-20261129.1`, and set `snapshotDate` to the date you fetched the sources. Remove any
top-level `releaseRevision` to start at revision 1. For `at`, append the new ID to
`reconcile.municipalityStatusFacts` to keep the published municipality status fields. Leave the
existing `relief` entries intact and **leave the local facts ID out of the relief map**. Publish
omits the extension for an unpinned ID, so the local build needs neither Blender nor an archived
relief bundle. A publish under a pinned ID still requires the exact matching bundle.

```bash
scripts/atlas.sh stage --world "$world"
scripts/atlas.sh reconcile --world "$world"
scripts/atlas.sh derive --world "$world" --ruleset default
scripts/atlas.sh publish --world "$world" --ruleset default --audience local --register
scripts/atlas.sh verify --release "$world" --strict --no-db --no-canaries
make web
```

Registration writes the new facts ID and digest to the local `worlds/facts-registry.json`. Strict
file verification still checks the recorded release identity and relief policy. The committed
canaries describe the original snapshots, so the command above skips them for this new input set.
Keep the re-pinned locks, world edits and registration in this local checkout. Open `?release=at`
or `?release=fixture` on the dev server to view the rules edition. Use a new local facts ID after a
subsequent re-fetch changes its digest.

## World definition (`worlds/<id>.yaml`)

| Field | Meaning |
|---|---|
| `id`, `name`, `gridId` | world id (file name), label, grid (`eu3035-hex5k-v1`) |
| `bbox.epsg3035` | normative release footprint `[minX, minY, maxX, maxY]` (x = easting) |
| `bbox.wgs84` | nominal WGS84 bbox from the registry (informational) |
| `bbox.wgs84WithHalo` | outward-rounded WGS84 envelope of `epsg3035` + halo; used for WGS84 queries (osmium, Wikidata). `atlas stage` re-checks that it covers the halo |
| `stagingHaloM` | grow `epsg3035` by this many metres (fixture: 10 km). The expanded extent must cover every retained hex completely, including those touching the release bbox |
| `countries` | `code`, `role` (`full` or `fog`), `boundarySource` (registry id). Countries without a boundary source are outside coverage. List order determines precedence at overlaps. Austria uses BEV, Switzerland and Liechtenstein use swissBOUNDARIES3D, and the six other neighbours in `at` use Natural Earth |
| `inputs` | `source` + `asset` from `sources.yaml`, expanded by `items`. `requiresCredential: clms` marks inputs skipped without a CLMS service key. `reuseSource` uses another direct input with the same asset, URL, method and file list, and has its own staging identity and credit. Omit `items` and `requiresCredential` on a reused input. |
| `stagingWorld` | optional: reuse the staged data and lock of that world (same `bbox.epsg3035` and `stagingHaloM`, no `inputs`); `atlas fetch/stage` refuse such a world. [`worlds/fixture-at.yaml`](../worlds/fixture-at.yaml) is the fixture with Austria only, for `atlas compare` |
| `reconcile.gdpByWorkplace` | enables the two-stage workplace-weighted GDP model for this world |
| `releaseRevision` | optional top-level integer, default 1. Increase it for a presentation change with the same facts and ruleset |
| `relief` | optional top-level map from facts revision (`<factsId>` for revision 1, `<factsId>.r<N>` thereafter) to the `sha256:<digest>` of the relief bundle. All editions for a pinned revision require that product. Revisions without a pin omit relief |

An item is one cache file:

- `params`: values for the braced placeholders of the asset URL. A list value is only allowed as a whole query
  parameter value and repeats it (`geo={nuts3}` with `[AT331, AT334]` → `geo=AT331&geo=AT334`).
- `file`: cache file name (default: last URL path segment). Must be listed in the asset's `files` when the
  registry lists any.
- `sparql`: a query file (repository-relative, `worlds/queries/*.rq`) POSTed to the asset URL; `{west}`,
  `{south}`, `{east}`, `{north}` are filled from `bbox.wgs84WithHalo`.

## Fetch

- Cache: `$ATLAS_CACHE_DIR/raw/<source>/<asset>/<file>` (default `~/.cache/atlas4x`, shared by all worktrees).
  Downloads stream into `.<file>.part-<pid>` in the same directory, are hashed on the fly (sha256) and moved into
  place atomically. A stalled response body times out after 180 seconds without a completed read and retries.
  HTTP 429/503 honour `Retry-After`.
- `<file>.provenance.json` next to each file: url, method and query (POST), fetchedAt (null when an existing file
  was adopted), size, sha256, ETag, Last-Modified, Content-Type, licence name and URL, User-Agent.
- Lock `worlds/<id>.lock.json` (committed): per input `source, asset, file, url, size, sha256` (+ `method`,
  `requestSha256` for POST queries); sorted, no timestamps, so identical inputs give a byte-identical file.
- Decision table:

| Cache | Lock | Result |
|---|---|---|
| present, sha matches | pinned, same request | `CACHED`, nothing downloaded |
| present, sidecar absent or same request and digest | not pinned | `ADOPTED` (hashed, pinned) |
| present, same request but bytes differ from the sidecar | not pinned | `FAILED`: provenance kept; `--force` re-downloads and pins the response |
| present, sidecar records a different request | not pinned | download and pin the current response |
| present, sha differs | pinned | `FAILED`: corrupted cache or stale lock; `--force` re-downloads and re-pins |
| missing | pinned | download; must match the pin, else `FAILED` (upstream changed, e.g. a daily OSM extract); `--force` accepts and re-pins (`UPDATED`) |
| any | request changed (URL/query) | download and re-pin |

- For a legacy cache file without a sidecar, adoption creates the provenance using an atomic hard link in the cache directory.
- `--offline`: never downloads, never writes the lock; fails if anything is missing or unpinned.
- API sources are files too: the Eurostat JSON-stat response and the three Wikidata result files are cached and
  pinned like downloads, so staging is offline. Wikidata requests run one at a time with the User-Agent
  `Atlas4X/0.1 (non-commercial open-data atlas)` (no personal data), as the WDQS policy in `sources.yaml` asks.
- Fetch skips authenticated CLMS inputs. The published land-cover and hydrographic layers use OSM.
- `atlas sources check` HEADs every input URL of the world: `OK`, `CHANGED` (size differs from the lock or
  ETag/Last-Modified from the provenance), `UNPINNED`, `HTTP <code>`, `ERROR`, `SKIP` (POST queries, CLMS).

## Stage

`atlas stage` compares the lock to the complete fetch plan, including expanded query texts, before loading any
data. It refuses unpinned targets, changed requests and orphaned entries. Run `atlas fetch` to update the lock.
It hashes the raw inputs while copying them and checks the copies against the lock before moving them into the
new generation.
GDAL and osmium read those copies even if another worktree replaces an entry in the shared cache. The wrappers
`scripts/gdal.sh` and `scripts/osmium.sh` use pinned images, `OSR_DEFAULT_AXIS_MAPPING_STRATEGY=TRADITIONAL_GIS_ORDER`
and `PROJ_NETWORK=OFF`. Staging writes into the database of `ATLAS_JDBC_URL` via JDBC and GDAL.

- One stage run per world holds a PostgreSQL advisory lock. At the start of a run it removes abandoned
  building schemas and their generation directories for that world and marks their runs failed.
- Each source builds a new generation. Once successful, it switches the stable `stg_<source>` views and records
  the snapshot in one transaction. Rasters and intermediate files live under the generation directory.
  Raw copies are removed after staging unless a durable product references them. The native DEM VRT keeps
  its verified source tiles for summit sampling during reconciliation.

- The JSONB `stage_config` records world settings, the stager's `stageVersion` and the same-world
  upstream generation IDs the stager reads. Bump `stageVersion` when stager code or resources change its
  output. Reconciliation refuses old configurations. Restage downstream sources after restaging an upstream
  dependency.

- All geometries are EPSG:3035, x = easting. Statistics in the report verify the SRID per table.
- Spatial scope: bbox + halo (`stagingHaloM`). **Admin units are kept complete** (selected by intersection, not
  cut) so that reconciliation has full allocation denominators; `in_core` marks units/features intersecting
  the release bbox. Line and polygon features (OSM) are cut at bbox + halo. Census cells are whole 1 km cells.
- Flyway (`atlas-cli/src/main/resources/db/migration`) owns schema `meta`: `meta.stage_run` (one row per run),
  `meta.source_snapshot` (per source and run: status, pinned inputs from the lock, the report as jsonb) and the
  view `meta.current_source_snapshot` (latest successful snapshot per world and source).
- Report: per source tables (rows, extent, declared/actual SRID, NULL, empty and invalid geometries, features
  outside bbox + halo), rasters (size, resolution, bounds, min/max/mean, sums) and checks, on stdout and in
  `data/staging/<world>/stage-report.json` (merged per source when `--source` is used).

### Staging schemas and outputs

The stage report checks geometry SRIDs, raster coverage and resolution, population matches by GKZ,
and GDP coverage by NUTS-3 region. The [world definition](../worlds/at.yaml) names the Austrian
inputs and country order. Each source produces its own staging generation. The facts run records
which generations it used.

## Adding a source

1. Audit it and add it to `sources.yaml` (licence, access, assets with URL templates and file names).
2. Add an input to the world (`worlds/<id>.yaml`) with the items to fetch; `atlas fetch --world <id> --source <id>`
   pins it in the lock (commit the lock).
3. Implement a `SourceStager`. Add country-specific stagers to the country's `CountryModule.stagers()` list in
   dependency order. Register EU/global stagers in `Stagers`. Use `StageContext.rawFiles/rawFile` (pinned files
   only), `ogrToPostgis` (EPSG:3035, `geom`), `CsvLoader`, `Rasters` and `SourceReport.check/warn`.
   Keep complete admin units and cut other geometries at bbox + halo.
4. Add a unit test for any parsing and run `atlas stage --world fixture --source <id>`; update this file.

## Adding a country

1. Implement `dev.atlas4x.cli.country.CountryModule` under `dev.atlas4x.cli.countries.<cc>`. Add its class name to
   `atlas-cli/src/main/resources/META-INF/services/dev.atlas4x.cli.country.CountryModule`. The CLI discovers these
   providers through Java’s service loader. Implementations can supply shared staging sources once, as the Swiss boundary
   stager does for Switzerland and Liechtenstein.
2. Declare the boundary source and any admin dependencies. Load rows into the common `admin_unit` schema and
   declare any additional allocation polygons using `extraFragments()`. A full country supplies a population query
   with columns `id` and `population`, its source ID, and its ISO reference date. The generic pipeline allocates
   those totals to fragments. GDP and other national metrics can declare their own staged inputs, catalogue entries,
   vintages, reconcile steps, and per-layer lineage. Liechtenstein is the minimal full-country example.
3. Audit and pin the sources in the registry and world lock. Set the world's country `code`, `role: full`, and
   `boundarySource`. Add canaries for the new coverage and run `atlas verify --rebuild --strict` for each edition.
   A fog country can use Natural Earth with the shared census grid, or a registered national boundary provider.
   A fog entry without a boundary source stays outside coverage.

The ArchUnit test enforces the dependency direction from country implementations to the shared contract.
`make check` and the CI repository-guards job scan generic production Java for quoted ISO alpha-2 codes,
including in SQL text blocks and admin ID prefixes. The path-and-token exceptions in
`scripts/check-iso-literals.sh` preserve the existing compass directions, byte unit, and ID header or placeholder.

## Reconcile

Reconcile and derive hold an exclusive advisory lock for their destination facts schema. Reconcile keeps it
through scratch-directory cleanup. Publish and the database-backed checks in verify hold a shared lock while
reading that schema. Distinct destination schemas have independent locks.

`atlas reconcile --world <id>` drops and rebuilds the schema `w_<id>` (dashes → underscores). The schema is created
by the command, not by Flyway: it is derived data without history, and `atlas verify --rebuild` builds a scratch copy
(`w_<id>_rebuild_<random>`) next to it. Before leasing any generation, reconcile checks each required source's successful
snapshot against the staging world's lock and configuration. The identity covers the source/asset/file/digest
tuples, grid, bboxes, halo, asset settings, and the country selection for generalized country layers. An absent or mismatched identity
requires restaging that source. The world selects the country modules and their required sources. Reconcile rechecks
the snapshots after acquiring the lease. Raster exports go to
`data/staging/<id>/reconcile/<schema>/` and are deleted afterwards (`--keep-work` keeps them). World settings:
`release` (facts id, title) and `reconcile.undeterminedWaters` (OSM key of Lake Constance's Obersee) in
`worlds/<id>.yaml`.

### Tables in `w_<id>`

| Table | Contents |
|---|---|
| `tile` | `idx` (position in grid order: r ascending, then q), `q`, `r`, centre, `geom` (hex from `atlas-core`, vertices snapped to 1 mm so shared edges are identical), `area_m2` |
| `edge` | canonical edges `(tile_idx, dir ∈ E/NE/NW)` between two release tiles, `nb_idx`, segment geometry |
| `admin_unit` | `id` per the contract (`AT:gem:2026:<gkz>`, `AT:bez:2026:<code>`, `AT:state:2026:<code>`, `AT:nuts3:2024:<code>`, `LI:gem:2026:<bfs>`, `CH:gem:2026:<bfs>`, `CH:canton:2026:<code>`), `iso`, `level` (cantons are `state`), `code`, `name`, `parents text[]` (municipality → district + NUTS-3; district → state + all NUTS-3 regions from `district_nuts3`; CH municipality → canton), `in_core`, `source`, `geom` |
| `frag_src` | allocation units: AT, LI and CH municipalities, Swiss cantonal areas such as "Bodensee (SG)", and Natural Earth country footprints for the other fog countries. `uidx` is the raster burn value |
| `country_area`, `country_area_sub` | dissolved areas for loaded countries, with subdivided copies for overlays |
| `fragment` | `tile ∩ unit`: `area_raw`, `area_m2`, `area_share` (of the tile), `pop_weight` (GHSL persons), `job_weight` (GHSL non-residential m²), `geom` |
| `tile_country_share` | `(tile_idx, iso, share, area_m2)`; `iso` may be `undetermined` |
| `unit_raster` | per unit: 100 m cells, GHSL population and non-residential area inside the rasters and outside the release tiles |
| `tile_metric` | `(tile_idx, metric_id, value, status)`; status ∈ `suppressed`, `not_reported`, `missing`, `outside` |
| `observation` | source values per zone (municipality, NUTS-3 region, census cell) with source and period |
| `allocation` | `(metric_id, zone_id, unit_id, tile_idx, method, weight, value)`; `tile_idx IS NULL` is the part of the zone outside the release tiles |
| `census_cell` | 2021 census cells feeding fog fragments, with their land denominator |
| `edge_crossing` | per crossed canonical edge: highest road class, rail, tunnel, bridge, number of crossing points |
| `lake_tile_area` | per tile and named OSM lake: clipped area in km² |
| `monument_match`, `monument_municipality` | verified point or rejection reason per unique BDA HERIS-ID, and membership in named municipalities |
| `unesco_feature` | one validated Wikidata point, name and tile per published UNESCO component |
| `tourism_member`, `tourism_zone` | statistical reporting areas (including joint Obertauern), member municipalities, total and built-up areas and 2026 resident denominator |
| `tourism_unit_metric`, `heritage_unit_metric` | municipal Explorer values |
| `line_feature` | line layers (`layer`, `name`, `class`, LineString) |
| `run` | `inputs.layers` maps published facts paths to the pinned tuples consumed by each layer, based on the leased snapshots. Also stores access dates, snapshots, toolchain, checks and timings |

### Fragments and country shares

- `frag_src` holds the units of the **loaded** countries only (world `countries` with a `boundarySource`).
- Fragment overlays spatially index `ST_Subdivide` pieces (up to 256 vertices) and assemble intersections per
  tile and unit. Pieces under 1,000 m² are dropped after assembling the unit intersection.
- **Precedence across countries.** Where AT and CH/LI boundaries overlap by a metre or two, the country listed first
  in the world keeps the area: the pieces of a later country lose the union of all earlier countries' pieces in the
  tile (`ST_Difference`; pieces then under 1,000 m² are dropped). Within one country, its pieces are scaled so that
  they sum to the area of their union. The allocation units are rasterized in the same order (the earlier country is
  burned last and keeps the overlap cells). So the first country's fragments, shares, weights and allocations do not
  depend on which other countries the world loads (fixture: the 15,800 m² of overlap go to AT; `atlas compare`).
- Country share = Σ fragment area per ISO / tile area. `undetermined` = the part of a tile inside the configured
  water polygons (OSM Bodensee) that no unit covers (pieces ≥ 1,000 m²). Everything else is outside all known
  countries (including Germany in the fixture).

### Raster facts (Java)

The staged EPSG:3035 rasters are exported with `gdal_translate -of ENVI` (DEM Float32, GHSL Float64), memory-mapped,
and every cell is assigned to a tile by `hexAt(cell centre)`, the grid's point → hex rule. Slope comes from
`gdaldem slope -compute_edges` (Horn, degrees) on `dem_25m`. The allocation units are burned into the GHSL grid with
`gdal_rasterize` (cell centre, `uidx`).

RasterFacts processes bands of hex rows and checks that tile `r` is nondecreasing. A tile strictly inside the
release bbox must receive 34,641 ± 200 pixel centres at 25 m resolution. Reconcile fails if either guard trips.

| Metric | Definition |
|---|---|
| `elev.mean`, `elev.min`, `elev.p10`, `elev.p50`, `elev.p90` | over the 25 m DEM cells of the tile; percentiles with linear interpolation (type 7) |
| `elev.max` | maximum of `dem_max_100m` (the highest native ~30 m value per 100 m cell) over the 100 m cells of the tile |
| `slope.mean`, `slope.share.lt5`, `slope.share.lt12`, `slope.share.gt30` | 25 m slope cells of the tile |
| `lowland.share` | share of 25 m cells with elevation ≤ tile p10 + 100 m and slope < 12° (valley-floor proxy) |
| `built.area`, `built.nres.area`, `ghsl.pop` | sums of the GHSL 100 m cells of the tile (m², m², persons; GHSL population is a weight only) |
| `built.share` | `built.area` / tile area |
| `fragment.pop_weight`, `fragment.job_weight` | GHSL population and non-residential built-up per (tile, unit) |

A cross-check compares three tiles (Vaduz, the most populous GHSL tile, the highest tile) with
`gdal raster zonal-stats`: it records centre-based and fractional comparisons in `run.checks` (`rasterCrossCheck`). The centre-based results must match within 1e-6 relative
(`RasterFacts.CENTRE_TOLERANCE`); reconcile fails beyond it.

### Allocations

| Metric | Source zone → fragments | Conservation |
|---|---|---|
| `pop.total` (full countries) | municipal total from the country module (currently Statistik Austria 1 Jan 2026; Liechtenstein 31 Dec 2025) by the GHSL population of the fragments. The part of the municipality outside the release tiles is a remainder row; where the municipality extends beyond the staged rasters, its GHSL weight there is extrapolated with the municipality's mean GHSL density. Without any GHSL population: by area | per municipality, `abs(Σ − source) ≤ 1e-6 · source` |
| `pop.total` (fog) | 2021 census grid, weighted by each fragment's share of the cell's land across all countries in `CNTR_ID`. Use canonical land for loaded countries (excluding separate cantonal lake areas) and staged Natural Earth footprints for additional countries. Emit only loaded fog-fragment contributions. `-8888` → `suppressed`, `-9999` → `missing` | none (fog) |
| `gdp.total` | Divide regional NUTS-3 GDP by municipal AEST 2024 workplace employment. If a municipality lacks employment, use its GHSL non-residential built-up area scaled by the regional ratio of reported jobs to the corresponding area. Within each municipality distribute GDP to fragments and the off-map remainder by non-residential built-up area, with allocated population as fallback for zero weight or missing GHSL coverage. For regions without usable workplace totals, use the existing region-wide GHSL weighting and population fallback | per NUTS-3 region |
| `workplace.total` (AT) | AEST workers at workplaces (31 Oct 2024), allocated by GHSL non-residential built-up area. Falls back to the resident allocation for a zero or incomplete non-residential weight | per municipality |
| `unemployment.ams` (AT) | AMS registered unemployed (31 Oct 2026, status AL), allocated by the resident allocation | per municipality |
| Education and AEST rate components (AT) | Allocate each numerator and its eligible denominator with the same resident allocation, then divide the summed components for the tile | per municipality and component |

Tile values: `pop.total` = Σ allocations of the tile; `outside` when the tile has no share of a loaded country.
`pop.density` = `pop.total` / (tile area × Σ shares of the loaded countries) in persons/km². `gdp.total` = Σ AT
allocations on **every** tile with an AT share: the GDP of the Austrian part of the tile (LI/CH not reported), so
Austrian GDP does not depend on which other countries a world loads (fixture: 43 mixed tiles carry 5,788 MIO EUR);
`not_reported` for tiles with a known country but no AT share, `outside` otherwise.

**Suppression and missing cells.** A census cell published as `-8888` (confidential) becomes an observation without
value and status `suppressed`, `-9999` one with status `missing`; their allocations have no value. A tile with such an
allocation has no `pop.total`/`pop.density` value and carries that status, so the cell is in no tile value, total or
class break (ranking), and the published files carry the status. In `tiles/fragments.json` the fragments of such a
tile have `popWeight` 0, a fragment fed by the cell has `pop` null, and a complete fragment (e.g. the Austrian part of
the tile, from municipal totals) keeps its own value. **Subtraction:** nothing we publish contains a suppressed cell,
so no published aggregate minus other published values can reveal it: there are no CH or census-level totals in a
release, the tile is withheld as a whole, and the Austrian municipal totals do not include census cells. We never
know the suppressed number ourselves (the source publishes only the code). `atlas verify` and the `populationTotal`
canary compare release totals with the facts on the tiles that have a value.

For the Austrian neighbouring area, the mask uses detailed BEV and swisstopo outlines first.
It clips generalized Natural Earth polygons against them and assigns residual border patches
to neighbouring countries. The undetermined Obersee water area has its own treatment.

### Labour and education

Both sources cover Austria in all three worlds. The Austria and fixture locks pin the full AEST OGD CSV,
the STATatlas activity-rate CSV and the full AMS municipal CSV. The fixture-at world reuses fixture staging.
The AEST and AMS snapshots use separate dates. Stage keeps the input GKZ keys, combines the 23 Vienna districts
into 90001, and maps the 2024 Fürstenfeld (62267) and Söchau (62252) records to 2026 municipality 62280. The
resulting keys must match the national 2026 municipality register.

- **Workplace employment.** `BESCH_AST` gives 4,884,763 workers on 31 Oct 2024, including 1,192,163 in Vienna.
  Workplace density divides allocated workers by Austrian fragment km². Explorer values use the full
  area and counts of each visible municipality and district membership.
- **Education.** `EDU_15_SEK` and `EDU_15_TER` give the shares of residents aged 15+ whose highest qualification
  falls in the respective AEST category. Estimate the eligible population from same-date `BEV_ABSOLUT ×
  (1 − BEV_UNTER15/100)`. `BEV_UNTER15` is rounded to a tenth of a percentage point. Multiply the published
  shares by this denominator before the Vienna and Fürstenfeld rollups. The national estimate is 7,871,704
  residents aged 15+, compared with the published 7,871,909. The estimated national shares round to 58.6%
  secondary and 17.6% tertiary, matching the independent Austrian AEST aggregates.
- **AEST unemployment.** Weight the published `ALQ_15PLUS` shares by same-date STATatlas `Erwerbspersonen`
  (4,862,042 nationally). The numerator inherits the source rate's rounding. This register-based rate has
  reference date 31 Oct 2024. The national weighted result is 6.549%, within 0.1 percentage points of the
  independently rounded published 6.6%.
- **AMS registered unemployed.** Read disjoint October 2026 AL categories from the Windows-1252 CSV.
  The 4,207 unique rows total 314,499, including 121,892 in Vienna. The raw nonnegative stock cells reconcile
  to both published sex-category totals (150,647 and 163,852). After checking the complete current GKZ partition,
  the remaining stock is zero. Infer omitted cells for this month only. The stage keeps how many categories
  were reported per key so the 15 one-category keys and the three fully absent keys remain traceable.

The resident weights come from the existing GHSL population allocation and its area fallback. Tiles with Austrian
fragments and a zero allocated eligible population publish the corresponding share as `missing`. Known
non-Austrian tiles use `not_reported`. Observations and allocations retain each component at full precision.
Municipalities outside a fixture are retained as off-map allocations, and district Explorer values combine
the full totals of their visible member municipalities. Reconcile fails if any count or component fails per-zone
conservation. Explorer also publishes municipal comparison shares by country using the same eligible
denominators over its covered municipality rows. Published decimals and exact source/asset lineage are
recorded in the release.

### Protected areas and climate normals

Austria pins the Umweltbundesamt 2026 archive and two SPARTACUS v3 annual NetCDF windows in
`worlds/at.lock.json`.

- **National parks.** Load the `NP_AT_2026` layer, including whole park (`NP`) and park zone (`NPZ`)
  records. Some Länder only supply zones. Repair invalid polygons, dissolve records across Länder by
  park, then union the entire category. Intersect the disjoint union pieces with each zone and divide
  by the zone area. Tiles use the union of their Austrian fragments and Explorer uses complete BEV
  municipal geometry. Within Austria, no intersection gives a real zero. Tiles without Austrian
  fragments are `outside`. The stage report records raw and dissolved areas per park. Reconcile records
  the clipped area and the number of covered tiles.
- **Natura 2000 (Austrian compilation).** Reuse the lock entry and cached ZIP from `at-national-parks`.
  Stage `ESG_FFH_AT_2026` (Habitats SCI/SAC) and `ESG_VSR_AT_2026` (Birds SPA) from the UBA archive
  with reference date 2025-12-31. The `site` table retains directive, name, state, site code and source FID.
  Repair invalid polygons with `ST_MakeValid` in EPSG:3035, keep the polygonal parts, and dissolve touching
  or overlapping parts within each repair. Discard collapsed lines and points. Keep all positive-area
  polygonal pieces, including slivers and records with blank site codes. Staging rejects an unusable polygon
  or coverage missing from a Land and reports the repair counts and signed area deltas by directive.
  Dissolve in FID order within each directive and then union both directives before subdividing for
  intersections. `protected.natura2000` uses the same tile and municipal denominators and zero/`outside`
  semantics as the park share. The release credits the Austrian compilation under CC BY 4.0. The EEA
  vector distribution remains pending for harmonised cross-border coverage.
- **Natura 2000 area check.** The staged union is 12,899.710 km². Intersecting it with the Austrian tile
  fragments gives 12,897.342 km². This is 0.372 km² (0.0029%) above the UBA *Europaschutzgebiete* figure
  of 12,896.97 km² for 2025. Reconcile on `at` enforces a 0.1% tolerance (12.897 km²) to allow for different
  boundary outlines and reporting extents.
  [Umweltbundesamt protected area statistics](https://www.umweltbundesamt.at/umweltthemen/naturschutz/schutzgebiete)
- **SPARTACUS v3.** Decode the packed NetCDF-4 fields and verify the 30 dates, units and native EPSG:3416
  1 km lattice. A native pixel needs all 30 years for its variable. Average annual `TM` (°C), annual
  `RR` (kg/m² water equivalent, expressed as mm), and annual `SA` (seconds converted to hours). Mosaic
  the two windows on their native lattice and warp the normals to the aligned EPSG:3035 1 km grid with
  GDAL's average kernel, `-et 0 -tap -wm 256 -ovr NONE`, retaining NoData.
- **Climate zonal means.** Intersect each valid EPSG:3035 cell with the same Austrian tile zones and
  complete municipal zones. Weight by the exact intersection area, including partial pixels. Require at
  least 50% valid area per variable and zone. Report `missing` below that threshold and `outside` for a
  tile without Austrian fragments. Reconcile records the tile extrema and national mean weighted over
  all valid Austrian pixel coverage.

### Heritage and tourism

Austria pins nine BDA provincial CSVs, two Wikidata SELECT responses and two STATatlas seasonal
tables.

- **BDA listed monuments.** A world that declares BDA also needs the pinned `wikidata-heritage-at`
  source. Reconcile checks and leases both generations before reading either and records the BDA and
  Wikidata HERIS inputs in the monument tile lineage. CSVs specify HERIS-ID, municipality and cadastral community. Join the
  current ID to Wikidata P9154 and take best-rank P625 coordinates. A point must have a unique
  item and coordinate and fall in a BEV municipality given by the listing. Assign it to one hex
  with the canonical point-to-hex rule. Across the nine files, count a cross-Land HERIS-ID once
  per tile nationally and once per named municipality in the Explorer. Resolve municipal IDs by
  the listed cadastral codes or the municipality name within its Land. Listings with a municipal
  assignment alone count toward Explorer totals. Reconcile reports matches, ambiguous candidates,
  spatial rejects, no points and unlocated objects per Land and for unique national IDs.
- **World Heritage.** The [Wikidata query](../worlds/queries/wikidata-unesco-components.rq) maps
  current UNESCO component IDs to reviewed Wikidata QIDs. Each accepted P625 point must be
  inside Austria and map to a release tile. Both editions publish the optional
  `tiles/unesco-features.json` sidecar. The locked SPARQL response is UTF-8 and already contains a corrupted
  German label for `1363-061`. Staging repairs that specific binding to `Mondsee–See` before reconcile.

  The [source audit](sources-audit.md#heritage)
  records component coverage and omissions.
- **Seasonal nights.** Join `ID` (GKZ) and `V1` against the 2026 municipality partition, including
  Vienna once as 90001. Store nullable observations for May–October 2025 and November
  2024–April 2025. Collapse both Obertauern source rows by their municipal codes so the report
  stays joint even when the staging footprint contains only one member. The staging report counts
  reporting zones, including Obertauern once per season. Allocate each report by GHSL built-up area in each municipal
  fragment, matched by the centre of the 100 m GHSL cells. Use area shares only for a reporting zone
  without any built-up area, masking water with the staged OSM polygons. The off-map remainder
  includes built-up area estimated from each member's measured GHSL density on the part beyond the
  staging footprint. The tile intensity divides reported nights by the January 2026
  residents allocated by the same shares from the same reporting municipalities. A tile
  with Austrian area and no reporting fragment is missing. Mixed tiles describe the
  reporting fragments. Tiles without Austrian fragments are outside. Explorer uses the
  unallocated municipal values and full municipal population. The municipal overnight-stay columns omit
  the joint Obertauern counts to avoid duplicating them. The municipal tourism yield uses the
  zone's reported availability and each member's own tile shares. Reconcile checks the
  conservation of each reported observation, including the remainder. The municipality profile combines the two seasons
  for its per-resident comparison only where both reports are available.

For country-module Explorer columns, a null value is `not_reported` when the municipality's country
has no reporting module for that metric. A missing value in a reporting country is `missing`.

### Wonders

`reconcile.wonders: true` enables Austrian wonder facts in `worlds/at.yaml`. The staging world must declare
the national parks and Wikidata UNESCO inputs as well as the other wonder sources. Reconcile calculates
them from the leased staged inputs and `curation/wonders.yaml`. Both local editions publish the
same file. Verify checks it against the reconciled facts. `verify --rebuild --strict` reruns the
native raster scan and spatial calculations and compares every byte of the release.

- **Summit.** Scan the native Copernicus GLO-30 1 arc-second EPSG:4326 mosaic at its original
  pixel spacing. Burn the BEV Austrian municipal union on that exact grid using pixel centres
  (the projected boundary is densified at 25 m before transforming it to EPSG:4326).
  Choose the greatest valid original elevation inside the mask. Exact ties take the
  northernmost, then westernmost cell. Project its centre back to EPSG:3035 for the marker.
  The value is a Copernicus surface-model sample above EGM2008.

- **Recorded summit.** Rank elevation claims from the pinned Wikidata mountains layer at
  points covered by the BEV Austrian area. This gives Großglockner at 3,798 m, confirmed in
  the [BEV survey report](https://www.bev.gv.at/dam/jcr%3A2954ccff-2c2f-4fe6-a42b-e05b7fb647ef/Leistungsbericht_2017_extern.pdf).
  The reported summit point and native-cell maximum are independently canaried.
- **Lake.** Evaluate staged OSM `water=lake` polygons. Intersect with the BEV Austrian area and
  dissolve same-name pieces before ranking unrounded EPSG:3035 areas. The Austrian share of
  Neusiedler See is eligible and its Hungarian share is excluded. Bodensee's undetermined
  Obersee polygon (`r1156846`) is excluded. Reservoirs and river polygons are outside the
  OSM lake selection. Exact area ties use the name in byte order.
- **Glacier.** Use the staged OSM `natural=glacier` polygons that feed glacier coverage. Group
  and rank the Austrian portions in the same way as lakes. The areas describe the pinned
  OSM snapshot and reflect its mapped names and footprints. In the Austrian edition, Gepatschferner is the
  largest mapped Austrian footprint. OSM maps Pasterze and Oberster Pasterzenboden under
  separate names, and their combined area in this snapshot is also smaller.
- **National parks.** Take the six Umweltbundesamt unions of park and zone polygons.
  Each named park gets its full union area and a point on its surface. Lakes and glaciers also
  use points on the winning geometry.
- **World Heritage.** Use the Austrian component records and group them under their UNESCO property
  identifier. Serial parent names are for display, with each component point retained as a marker.
- **Curated landmarks.** Maintain the Wikidata labels, WGS84 coordinates and original bilingual
  reasons in [curation/wonders.yaml](../curation/wonders.yaml). Record the pinned claims, municipality
  verification, tiers, types and surveyed peak heights in the
  [landmark curation inventory](landmark-curation.md). Reconcile records each pinned entity revision and
  its raw SHA-256 in the wonder layer lineage. Publish lists those tuples as `wikidata/curated-revision`
  inputs and credits Wikidata contributors (CC0).

Area-feature municipalities are computed using positive-area intersections with their actual
boundaries. A point feature is assigned to all Austrian municipalities covering that point.
Changes to the curated facts or measurement results require a new facts ID.

### Land cover, edges, lines

- `water.share`, `glacier.share`, `forest.share`: area of the union of the staged OSM polygons (`water`, `glaciers`,
  `forest`) in the tile / tile area. The overlay uses indexed subdivision pieces for polygons above 1,024 vertices.
- Named lake areas use polygons tagged `water=lake` with a nonblank OSM `name`. Reconcile clips them to each
  intersected tile and dissolves overlaps for the same name before measuring area in EPSG:3035.
- Edge crossings: for every canonical edge between two release tiles, the OSM roads (motorway, trunk, primary,
  secondary, tertiary) and railways (`railway` = rail or narrow_gauge, `usage` = main or branch, no `service`) that cross the
  edge segment: highest road class, rail yes/no, any tunnel, any bridge (tag present and not `no`), and the number
  of distinct crossing points (snapped to 1 m, so a way split exactly on the edge counts once).
- Line layers, clipped to the envelope of the release tiles: `rivers` (waterway=river merged per name; class 1 for
  rivers with ≥ 50 km inside the extent, fixture: Rhein, Ill, Bregenzer Ach; simplified 100 m), `borders-country`
  (outline of the dissolved AT, LI, CH areas; 25 m), `borders-municipality` (AT + LI, each shared boundary once;
  25 m), `roads-major` (motorway 1, trunk 2, primary 3; merged per class and ref/name; 50 m), `rail` (main 1,
  branch 2; 50 m).

## Derive

Run `atlas derive --world at --ruleset default` after reconciliation. It writes the terrain,
passability, corridors, named lakes and yields, and records the ruleset hash in the facts schema.
Publish checks that the YAML matches the derived rules. See the [yield traces](release-format.md#yields-optional-rules-output)
for the score, thresholds and sources behind each pip.

## Publish

`atlas publish --world <id>` writes `data/releases/<facts>+facts/` (ruleset `facts-only`, no terrain lens,
`defaultLens` population) per [release-format.md](release-format.md): manifest (with `world`, the sorted union of
`run.inputs.layers`, toolchain, per-file SHA-256 and sizes), `tiles/index.json` (majority country by area; `null` if
the outside or undetermined area is larger; role from the world), `tiles/country-shares.json`, `metrics.json`
(labels, units, kind, method and method text de/en, sources, quantile breaks rounded to two significant digits;
zero-inflated metrics get a class of their own for the minimum), `lenses.json`, `tiles/<metric>.json`,
`tiles/fragments.json` (`popWeight` = the unit's share of the tile's allocated population; `pop` = the fragment's own
allocated persons, 0.1, null when an allocation has no value: additive column), `admin/units.json` (units
with fragments and their ancestors; `centroid` = point on surface), Explorer tables, canonical lines and their
LOD files, `edges/crossings.json` and `credits.json` (one credit per consumed source from `sources.yaml`,
`{accessDate}` from the pinned snapshot date, OSM linked to its
copyright page, `licenceUrl`, the source's `requiredNotices` verbatim as `notices`, and the change note
`changes: "Clipped, reprojected and aggregated by Atlas4X."`).
Each Explorer column lists the distinct sources of its own recorded input layer in `run.inputs.layers`.

New editions also publish the optional v1 [map view sidecars](release-format.md#map-view-sidecars-optional-v1-extension).
The publisher reads back the written canonical files and regional LOD to make the signed 32 × 32 regional and detail
line chunks and the aligned hover and settlement summary. All sidecars are indexed by `manifest.extensions.mapView`
and inventoried with their sizes and hashes. They are outside the facts digest. Use a new release revision when
republishing existing facts with the sidecars.

**Shaded relief and terrain lighting** ([release format](release-format.md#shaded-relief-optional-v1-extension)).
The separate generator writes shade, normal and ambient-occlusion tiles. Cycles bakes the shade on the selected
device, with the CPU as default. NumPy computes the additional layers from the same DEM and Blender encodes them. `atlas publish`
consumes the product:

```bash
scripts/atlas.sh reconcile --world at
tools/relief/build.sh --world at            # facts run's dem_25m.tif → data/relief/at/
scripts/atlas.sh relief --world at --pin     # validate the product and print the pin for the world file
scripts/atlas.sh publish --world at         # uses the committed pin for this facts revision
```

The current product directory is `$ATLAS_RELIEF_DIR/<world>` (default `<repository root>/data/relief/<world>`),
shared by isolated publishes and rebuilds. For a pinned revision, publish prefers `<world>/bundles/<hex digest>`
under the same root when that directory exists. This lets the same checkout rebuild revisions with different
bundles. Archive `relief.json` and every tile it lists under that digest and retain them as long as any world
revision uses the pin.

Publish requires the pinned product for the requested facts revision and
fails if it is absent, has different bytes, misses the bbox plus 5 km, or names a DEM digest different from the
generation in `run.stage_snapshots`. A world revision without a relief pin omits the extension. Raise
`releaseRevision` to add, remove or change relief for the same facts. To add lighting layers to an existing shade product,
pass `--reuse-shade` with its directory and a separate `--out`. The generator checks the DEM digest, grid, shade
parameters and tile inventory before publishing the combined index. Generator details are in
[the relief README](../tools/relief/README.md).

Deterministic: fixed ordering, no timestamps, numbers rounded half-up to fixed decimals (persons and metres 0.1,
money 0.01, m² 1, degrees 0.01, coordinates 0.1 m). Country shares (4 decimals) are rounded in the world's country
precedence (`undetermined` last): each share half-up on its own, and if the tile's shares then sum to more than 1, the
excess units come off the last ones, so a country's published share never depends on the countries after it.
Fragment `areaShare`/`popWeight` use largest-remainder rounding per tile. Publish writes to a temporary sibling
directory, validates the format and manifest hashes, checks the licence gate for public releases, then renames
the directory. An invalid, refused or failed publish keeps the previous release. A new facts registration is saved
after the release directory, index and any alias are in place.

The installed directory id is `<factsId>+<edition>[.r<N>][-public]`. Register a new facts id for changed data,
give changed rules a new ruleset id, and raise `releaseRevision` for presentation changes. Reset the revision when
changing the facts id. Revision 1 has no suffix or manifest field. A collision exits 3. For an existing release
id it reports the differing files. It also refuses a different ruleset hash under an installed ruleset id across
facts ids, revisions and audiences.

Under the publish lock, the installer updates `index.json` before moving an eligible alias in `aliases.json`.
Publishing the default ruleset moves the local or public alias, including on an identical republish. Keep the
local `.release-rulesets.json` inventory with the installation for future publishes. It stores ruleset hashes
for collision checks and default-ruleset provenance for alias validation. See [release-format.md](release-format.md#release-revisions-and-aliases).

Serve `index.json` and `aliases.json` with `Cache-Control: no-cache`. In the browser, `?release=at` keeps
the alias in the URL and shows the resolved id. After publishing a new release directory, restart a running
Angular dev server so it serves the directory.

### Installed rules editions

| World | Local alias and edition | Public alias and edition |
| --- | --- | --- |
| Austria | `at` → `at-2026.16+rules-0.4.1.r3` | `at-public` → `at-2026.16+rules-0.4.1.r3-public` |
| Fixture | `fixture` → `fixture-2026.5+rules-0.4.1.r3` | `fixture-public` → `fixture-2026.5+rules-0.4.1.r3-public` |
| Austria-only fixture | `fixture-at` → `fixture-at-2026.5+rules-0.4.1.r3` | `fixture-at-public` → `fixture-at-2026.5+rules-0.4.1.r3-public` |

Each pair shares its world’s facts digest. The lake overview carries coarse polygons and a
compact lookup for exact picking. The Austrian editions also inventory the relief tiles in
`relief-tiles.json`. The public relief index omits the render device and uses its public pin.

### Audience and licence gate

`atlas publish --audience local|public` (default `local`) is recorded in `manifest.audience`. A **public** release gets the id suffix `-public`
(`data/releases/fixture-2026.5+rules-0.4.1.r3-public/`, index title "… · public"), and the licence gate
(`LicenceGate`) checks the written files against `sources.yaml` before the release is installed; `atlas verify`
runs it again on every public release. The gate checks sources from `manifest.inputs`, metric metadata,
Explorer column descriptors and `credits.json`.

| Rule | Refused when |
|---|---|
| registry and audit | the source is not in `sources.yaml`, or its `audit.status` is not `verified` |
| redistribution | `redistribution: no` (or missing) |
| GISCO boundaries | a GISCO administrative boundary product (`gisco-services.ec.europa.eu/distribution/…`, source ids `gisco*`) is an input; never in a public release. The 2021 census grid (`…/census/`) is a separate CC BY 4.0 product and allowed |
| attribution | the credit's `attribution` differs from the registry text (`{accessDate}` = a date) |
| required notices | an entry of the source's `requiredNotices` is not verbatim in the credit's `notices` (fixture: the Copernicus DEM liability notice, the OSM/ODbL notice) |
| change note | a `conditional` source's credit lacks the registry `changes` note or the legacy default "Clipped, reprojected and aggregated by Atlas4X." |
| ODbL | the public manifest lacks `"databaseLicence": "ODbL-1.0"`, a `shareAlike: odbl` credit lacks the ODbL link, or an OSM credit lacks https://www.openstreetmap.org/copyright |

`local` releases are not gated (`verify` prints a PASS note). `databaseLicence`, `notices` and `changes` are
additive fields of format v1.

Publish the default public edition and verify its alias:

```bash
scripts/atlas.sh publish --world at --ruleset default --audience public
scripts/atlas.sh verify --release at-public --strict
```

See [site assembly](development.md#publishing) to create the public ZIP and its checksum.

## Austrian municipal status

The `statat-municipality-register-2026` stager reads `Gemeinden.Status` from the
pinned Statistik Austria workbook. It checks all four official counts at the 1 January 2026
reference date. The totals count 2,092 municipal rows, with Vienna represented by GKZ `90001`.
Reconcile joins the BEV municipalities to the register by
five-digit GKZ and reports unmatched codes in either direction for a national build. It maps
`SR` to `statutory-city`, `ST` to `town`, `M` to `market`, and a matched blank to `municipality`.

The world’s `reconcile.municipalityStatusFacts` list enables the field for the selected facts ID.
The [unit contract](release-format.md#adminunitsjson) defines its four values.

## Austrian municipal structure

The Austria pipeline builds five municipality distributions and a resident population series for
all 2,092 Austrian municipalities. Reconcile checks exact current-GKZ coverage and requires the
age and birthplace counts to match the 2026 trend endpoint. Municipal profiles consume the
ordinary numeric Explorer columns. Neighbour rows carry `not_reported`.

| Topic | Source and denominator |
|---|---|
| Age | The existing CC BY 4.0 population-by-single-year OGD file for 1 January 2026. Sum the sex and age partition into ages 0–17, 18–34, 35–64 and 65+. For median age, locate both central ranks in the completed-age histogram and average them. Austria's median comes from the pooled histogram. |
| Sector | AEST employed residents on 31 October 2024, by ÖNACE 2008 section of the workplace. Use A, B–E, F, G–H, I, J–N, O–Q and R–U/XX. XX includes unassigned industry. O–Q includes providers in those industries across ownership types. |
| Commute | AEST actively employed residents on 31 October 2024. Within municipality combines the publisher's non-commuters and within-municipality commuters. Remaining destinations are other municipality in the same district, another district in the state, another state and abroad. Temporarily absent workers are outside the denominator. |
| Attainment | AEST highest completed education of residents aged 15+ on 31 October 2024. Combine AHS with BHS, and combine Kolleg, Akademie and Hochschule as tertiary. The existing tile and broad education measures keep their original sources and methods. |
| Birthplace | Resident population on 1 January 2026. The publisher combines the UK and associated European territories with EU/EFTA. Other Europe includes Türkiye. Outside Europe adds Africa, the Americas, Asia and Oceania. Keep unknown birthplace as a separate count and share in the full resident denominator. |
| Trend | The published `Insgesamt` workbook gives 1 January population on 2026 boundaries. Select 2020–2026 directly, including the retabulated Fürstenfeld series. Its 2026 endpoint equals the release population. |

The AEST tables use the 1 January 2026 geography with merged Fürstenfeld GKZ 62280. For age,
sectors and education aggregate Vienna's 23 districts into GKZ 90001. For commuting use Vienna's
published state total and outflows. Trips across Vienna's districts remain within the municipality.
The population workbooks supply GKZ 90001 directly. Preserve the official AEST disclosure treatment
and interpret very small cells with the publisher's record-swapping caveat.

`worlds/at.lock.json` pins every input. The AEST WFS requests batch three published tables
for each of 15 municipality or Vienna district keys. The stager admits only the total rows,
checks Vienna's repeated state counts, and rejects incomplete coverage. The source and release
checks are documented in the [source audit](sources-audit.md#municipal-structure) and
[release format](release-format.md#municipal-structure-columns-and-population-trend-optional-v1-extension).

## Verify

`atlas verify --release <id-or-alias> --strict` checks the inventory and registered facts identity.
Run database-backed checks against the publishing database with its reconciled facts and stage
snapshots. Use `--no-db` for file-only verification. An offline rebuild additionally requires
the pinned raw inputs, stage generations and any pinned relief product.

- contract (the `ReleaseReader` of `atlas render`), integrity (every file listed in the manifest, hashes equal),
  grid (tile count and order = `hexesIntersecting(manifest.bbox)`), country shares per tile ≤ 1 + 1e-9, fragments
  (Σ `areaShare` = the tile's covered share within rounding; Σ `popWeight` ∈ {0, 1}), admin units (parents resolve),
  edges (canonical, unique, both tiles in the release), credits (every metric source, Explorer source and manifest input);
- release id, manifest revision and alias targets. Release arguments to compare and diff also accept aliases;
- published place and feature names, including UNESCO labels and wonder sites, must be free of common
  UTF-8-as-Windows-1252 sequences such as `â€` in `Mondseeâ€“See` or `Ã¼` in `BÃ¼rs`;
- map view, when advertised. Re-derive the line index and places from the canonical release, validate that the
  partitions cover each source LOD and compare the sidecar inventory and file bytes;
- yields, when the release's ruleset defines them or the release includes yield outputs. Match each trace
  against the installed ruleset, check the inputs that are shipped as
  facts, then recalculate every score and pip. The strict rebuild also checks the allocated education count
  and the municipal sums by reproducing the release files. Strict verification also bounds each published municipal
  yield by the sum of the pips on that municipality's published tile indices. In current editions, a
  numeric total requires a scored tile and a country that reports the required national inputs;
- relief: check the world pin, then for a release with relief check the extension object, the bbox plus 5 km
  margin, the index against the tile grid implied by its coverage, the
  inventory (every shade tile and, if declared, its normal and AO counterparts, with size and hash),
  lossless-WebP headers of the tile size and the
  Copernicus DEM credit. With the database (`relief input`), check the recorded digest against the facts run's
  `dem_25m.tif`. `--rebuild` republishes with the same world pin;
- With `--strict`, the release world's YAML must be available to check the relief policy. A loaded world with
  no pin for the revision explicitly omits relief. A rules edition requires `terrain.class`,
  `terrain.passable` and `edges/corridors.json`, with empty corridor columns when there are no corridors;
- with the facts schema (world from `--world` or `manifest.world`): population conservation per municipality, GDP
  conservation per NUTS-3 region, matching tile and fragment counts, and per-tile values and statuses for
  `gdp.total`, `pop.density` and `pop.total` after release rounding;
- licence gate: public releases must pass it against `sources.yaml` (see above);
- canaries from `canaries/<world>.yaml` and, when present, `canaries/<factsId>.yaml` and
  `canaries/<world>-<ruleset-id>.yaml`. A canary file can list sibling YAML files under `includes`.
  Use this to carry forward the checks for retained source vintages, such as labour and visitor checks. Includes must use the same world and unique canary IDs.
  The types in
  `Canaries` include `edge` with optional cost bounds, `lake` with a name and minimum tile area,
  `unesco` with component IDs and an optional bilingual name, and `wonder` with a feature ID, name,
  statistic bounds or marker proximity.
  `state` checks a metric value and status on a tile along with shares, population by country and terrain.
  `distinct` checks that several `state` canaries give different results, such as the four fixture states for
  a border settlement, unassigned water, a missing source and a genuine zero.
- `--rebuild`: reconcile into a unique `w_<id>_rebuild_<random>` schema, derive (world views) and write a
  release for the same audience under `data/staging/<id>/reconcile/<schema>/release/`. Compare its file hashes
  with the published release, then remove the rebuild's schema and scratch tree unless `--keep` is set.
  Long world IDs are shortened in the schema name to fit PostgreSQL's identifier limit. Rebuilds include map
  view sidecars when the original release advertises them.

## Compare

`atlas compare --a <release> --b <release> --iso AT [--json]` compares one country in two releases of the same grid,
typically `fixture` (AT + LI + CH) and `fixture-at` (AT only). Exit 1 if (a) or (b) differ by more than 1e-9
relative as published; (c) is only counted.

| Category | Compared on | Must be |
|---|---|---|
| (a) geography | the country's tile addresses and their order; on every tile in both: `elev.*`, `slope.*`, `lowland.share`, water/glacier/forest share, `built.*`, `ghsl.pop`, `terrain.class`, `terrain.passable` (value and status); `edges/corridors.json` and `edges/crossings.json` by tile address | identical |
| (b) contributions | on the country's tiles: its share, the population allocated from its units (Σ `tiles/fragments.json` → `pop` of its units; popWeight × pop.total for releases without that column), `gdp.total` | identical |
| (c) composition | `pop.total`, `pop.density`, majority country, role, other countries' shares | counted only |

## Reproducibility checks

- **Staging generations:**
  - each source is staged into `stg_<source>__g<id>`, with rasters under
    `data/staging/<world>/generations/<source>__g<id>/`;
  - the raw SHA-256 is checked against the lock first;
  - on success `stg_<source>` becomes views onto the generation, in one transaction under an advisory lock;
  - reconcile leases exactly its snapshot's generations;
  - superseded generations are dropped after each stage run. A completed facts run retains its recorded DEM
    generation for relief until the run is replaced or removed.
- **`snapshotDate`** (world field): the access date used in credits (`{accessDate}`), instead of the local
  cache's `fetchedAt`. Release hashes therefore do not depend on when a machine downloaded the data.
- **Publish:** checks the facts id against the committed `worlds/facts-registry.json` (`--register [--note]` for a
  new id; exit code 3 for retired, other-digest or other-world ids). Registrations hold
  `worlds/.facts-registry.json.lock` from registry read through validation and atomic replacement across all
  release destinations. Publish installs an immutable directory and updates the index under the destination's
  `.publish.lock`. The next identical publish adopts an unindexed directory left by a crash.
- **Verify** checks "facts digest", "facts id", "facts registry" and "inputs lineage". Manifest inputs must
  match the consumed tuples and have credits. Each tuple resolves to a direct lock entry, a lock entry via the
  world's `reuseSource` declaration, or a repository curation pin.
  `--strict` turns `LEGACY` warnings into failures. Yield verification checks trace provenance and missing
  reasons against the released facts. With PostGIS it also compares every input at published precision to
  the reconciled facts, including the allocation behind the science yield.
- **`scripts/repro-check.sh`:** two isolated builds, each with its own DB and data directory, from the pinned
  raw cache through stage, reconcile, derive and publish; it compares all release file hashes. A difference to the
  installed releases is a failure (`--builds-only` skips that comparison, so the result only compares the two builds).
  `repro.json` records `commit`, `dirty`, the CLI jar hash and the per-release comparison.
