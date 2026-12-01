# Rulesets — terrain, passability, corridors, lakes and yields

A ruleset turns the facts of a world into its game view ([architecture](ARCHITECTURE.md)). The default
`rules-0.4.1` derives **yields**, a **terrain class** per tile, **passability** per tile and per edge,
**corridors** along roads and railways, and **named lake features**. See the thresholds in
[`rulesets/default/ruleset.yaml`](../rulesets/default/ruleset.yaml). `TerrainClassifier`, `CorridorRules` and
`Passability` live in `atlas-core`. The CLI applies the terrain condition for pass roads and the area threshold
for lake features during derivation.

```bash
scripts/atlas.sh reconcile --world fixture                    # facts → w_fixture (drops derived tables too)
scripts/atlas.sh derive    --world fixture --ruleset default  # w_fixture.derived_*
scripts/atlas.sh publish   --world fixture --ruleset default  # data/releases/fixture-2026.5+rules-0.4.1.r3/
scripts/atlas.sh verify    --release fixture --rebuild --strict
```

`--ruleset` takes a directory name under `rulesets/` or a path to a `ruleset.yaml`. The ruleset id (`rules-<semver>`)
becomes the edition in the release id. The `default` directory controls alias updates.

## Named lakes

`lakes.totalArea: true` applies the 2 km² floor to the recorded OSM area in each connected group
of hexes bearing the same lake name. Distant lakes with the same name qualify separately.
The edition publishes each qualifying fragment on classified land. For example,
Altausseer See spans two hexes with 1.570 and 0.506 km². Both are visible with this ruleset.

The rules publisher writes per-hex areas for classified land and shoreline polygons for
the selected components. The overview sidecar also carries the lookup geometry used for picking.

## Yields

The default ruleset scores six yields. Each pip is one inclusive threshold crossed. A scored zero lies below the first threshold. A missing input leaves the tile without a score.

| Yield | Score and rationale | Thresholds for pips 1–5 | What pip 1 means (DE / EN) |
|---|---|---|---|
| Nahrung / Food | Multiply the larger of the flat (< 5°) and valley-floor shares by the open-area share `max(0, 1 − forest − built − water − glacier)`. The bands represent a small pocket, one quarter, near half, roughly two thirds, and predominantly open gentle terrain. | 10%, 25%, 45%, 65%, 85% | „Der Index für offene, flache Flächen erreicht 10 %.“ / “The open, gentle land index reaches 10%.” |
| Produktion / Production | Use `workplace.total`. The bands progress from a small workplace cluster to a larger cluster, a town, an urban district and a concentrated job centre. | 100, 500, 2,000, 8,000, 32,000 people | „Schätzungsweise mindestens 100 Erwerbstätige am Arbeitsort.“ / “At least 100 estimated employed people by place of work.” |
| Gold / Gold | Use `gdp.total` in millions of euros. The rounded bands span small, medium and larger local allocations, then half a billion and two billion euros for major centres. | 5, 25, 100, 500, 2,000 million EUR | „Mindestens 5 Mio. € zugeordnetes Bruttoinlandsprodukt.“ / “At least €5 million in allocated GDP.” |
| Wissenschaft / Science | Use `education.tertiary.estimated`, the already allocated count behind the published `education.tertiary` share. This uses the age-eligible estimated count from the same reference date. Fourfold steps above 250 distinguish small settlements from large resident concentrations. | 50, 250, 1,000, 4,000, 16,000 residents | „Schätzungsweise mindestens 50 Personen ab 15 Jahren mit Tertiärabschluss.“ / “At least 50 estimated residents aged 15 or over with a tertiary qualification.” |
| Kultur / Culture | Add `heritage.monuments` and the number of UNESCO components on the tile. The bands count one entry, a handful, a local cluster, a dense historic centre and an exceptional concentration. A place listed in both inventories contributes to each. | 1, 5, 20, 75, 250 entries | „Mindestens ein verortetes Baudenkmal oder ein Bestandteil einer Welterbestätte.“ / “At least one geolocated listed monument or World Heritage component.” |
| Tourismus / Tourism | Add `tourism.summer.nights` and `tourism.winter.nights`, covering November 2024 through October 2025. The bands correspond to about 14, 68, 274, 685 and 1,370 stays per day averaged across the year. Both seasonal inputs must have a value. | 5,000, 25,000, 100,000, 250,000, 500,000 stays | „Mindestens 5.000 zugeordnete Nächtigungen im Sommer und Winter zusammen.“ / “At least 5,000 allocated summer and winter overnight stays combined.” |

For later pips, use the same wording with that pip's threshold. The food index is a farmland proxy built
from independent DEM, GHSL and OSM shares. It approximates open, gently sloping terrain. The area
exclusions can overlap. Tourism inherits each season's reporting coverage. The tile inputs use GHSL built-up area, with an area fallback for reporting zones
with no built-up surface. Listed monuments use the geolocated subset
of the BDA inventory. The thresholds are fixed for this ruleset across worlds and audiences.

Derive writes `derived_yield` with one row per ruleset, tile and yield, including score, pips, the input values
and the reason for any missing result. Ordinary operands use facts at their published precision. Science's
numerator is stored in reconciled allocations and is carried to the trace at one decimal place. The trace
keeps the measurement method of each operand, including the modelled job, GDP, education and nights
allocations. Publish writes the pip columns, lineage and municipality totals described in the
[release contract](release-format.md#yields-optional-rules-output). Each municipality receives each scored tile's
pips multiplied by its share of the full hex. Publish rounds the municipal sum half up to a whole
pip with a minimum of one for positive totals. Current editions publish null for non-reporting
countries and municipalities with no scored tiles. For Austrian tourism the most local input
coverage is the joint or individual reporting zone.

## Inputs

Facts of the facts schema `w_<world>.tile_metric` (metric ids as in the facts release, see
[pipeline.md](pipeline.md#raster-facts-java)):

| Fact | Metric | Used for |
|---|---|---|
| water share | `water.share` | water |
| glacier share | `glacier.share` | glacier |
| built-up share | `built.share` | lake-shore towns stay land |
| valley-floor share | `lowland.share` (25 m cells ≤ tile p10 + 100 m with slope < 12°) | valley |
| steep share | `slope.share.gt30` | valley, mountains |
| flat share | `slope.share.lt5` | plains |
| mean slope | `slope.mean` | rugged mountains, hills |
| elevation p10 / p50 / p90 | `elev.p10`, `elev.p50`, `elev.p90` | valley floor, relief, high mountains, plains |

Crossed road and rail edges are recorded in `edges/crossings.json`. OSM supplies the land-cover facts. Terrain classification also runs on tiles outside administrative coverage.

## Terrain classes (by area share)

The rules are tried in this order; the first match wins.

| # | Class | Rule (default values) | Passable |
|---|---|---|---|
| 1 | `water` | water share ≥ 0.5, **unless** the land part is built up: built share / (1 − water share) ≥ 0.15 | no |
| 2 | `glacier` | glacier share ≥ 0.15 | no |
| 3 | `valley` | floor p10 ≤ 1,450 m **and** either (broad: floor share ≥ 0.2, relief ≥ 250 m, steep share ≥ 0.05) or (narrow: floor share ≥ 0.035, relief ≥ 500 m, steep share ≥ 0.22, and enclosure as defined below) | yes |
| 4 | `mountains` | steep share ≥ 0.35 **or** median elevation ≥ 1,700 m **or** (mean slope ≥ 23° **and** median elevation ≥ 1,000 m) | no |
| 5 | `hills` | mean slope ≥ 10° | yes |
| 6 | `plains` | flat share ≥ 0.5 **and** median elevation < 700 m | yes |
| 7 | `grassland` | everything else | yes |

A narrow floor is enclosed when at least 3 of 6 neighbours have p10 at or above the tile's p10 minus 100 m.
The classifier omits neighbours with unknown floors and scales the count to six. With no known neighbours,
the condition passes. Relief is p90 minus p10.

`atlas derive` records the deciding rule in `derived_tile_metric.rule` (`water`, `settled_shore`, `glacier`,
`valley_broad`, `valley_narrow`, `mountains_steep`, `mountains_high`, `mountains_rugged`, `hills`, `plains`,
`grassland`, `no_facts`).

### Palette

Own colours, checked against the map background `#f4f6f8`, the "outside" fill `#efefef` and the fog transform
([map-palettes.md](map-palettes.md)). They are part of the ruleset (`terrain.categories`) and published in
`metrics.json → scale.categories`.

| Class | Colour | | Class | Colour |
|---|---|---|---|---|
| water | `#3b78b8` | | valley | `#3f9a4c` |
| glacier | `#74c7ec` (saturated light ice blue; WCAG contrast 1.7 against `#f4f6f8`) | | plains | `#e6dd8c` |
| mountains | `#8a6a55` | | grassland | `#a7d17c` |
| hills | `#c9a464` | | passable yes / no | `#5aae61` / `#a6503f` |

Valley is a saturated green so that valleys read as corridors through the brown mountains; grassland is a lighter
green, plains a pale straw.

## Corridors and passability

- **Corridor** (`CorridorRules`): an edge crossed by a road listed in `corridors.roadCost` (motorway, trunk, primary,
  secondary) or by a main/branch railway (facts: `edges/crossings.json`). Tunnels and bridges count: the Arlberg road
  and rail tunnels are corridors. Kind `road`, `rail` or `road+rail`; cost: motorway/trunk/primary 1, secondary 2,
  rail 1, a road+rail edge the cheaper of both.
- A tertiary road adds a cost-3 corridor when at least one endpoint is impassable terrain. Rail can still supply a cheaper crossing.
- **Tile passability**: passable unless water, glacier or mountains, also for tiles outside known countries (fog and
  "outside" tiles never cut a link such as the Kleinwalsertal's, which is reached only through Germany).
- **Edge passability**: passable if both tiles are passable **or** a corridor crosses it. Impassable tiles can thus be
  crossed along a corridor: the Arlberg tile is mountains, but its west and east edges are `road+rail` corridors
  (S16 trunk road and Arlberg railway, tunnels included) linking Klösterle with St. Anton, and the Flexen road
  (primary) leads north towards Lech.
- **Components** (`Passability`): connected components over passable edges (union-find; ids ordered by the smallest
  tile index, deterministic).

## Outputs

| Where | What |
|---|---|
| `w_<world>.derived_run` | ruleset id, sha256 of the YAML, parameters, summary (class and corridor counts, components) |
| `w_<world>.derived_tile_metric` | `(ruleset_id, tile_idx, metric_id, code, rule)` for `terrain.class` and `terrain.passable` |
| `w_<world>.derived_corridor` | `(ruleset_id, tile_idx, dir ∈ E/NE/NW, kind, cost)` |
| `w_<world>.derived_lake` | `(ruleset_id, tile_idx, name, area_km2)` for qualifying lake features |
| `w_<world>.derived_yield` | `(ruleset_id, tile_idx, metric_id, pips, status, score, input_values)` when enabled |
| release `tiles/terrain.class.json` | categorical metric, categories and colours from the ruleset; lens `terrain` (default lens) |
| release `tiles/terrain.passable.json` | categorical `yes`/`no`; lens `passable` |
| release `edges/corridors.json` | per [release-format.md](release-format.md#edgescorridorsjson-game-relevant-edges-columnar) |
| release `features/lakes.json` (legacy: `tiles/lake-features.json`) | named lake areas on classified land tiles when enabled |

`atlas derive` replaces only the rows of its ruleset, in one transaction. `atlas reconcile` drops the facts schema, so
derive again after every reconcile. `atlas publish --ruleset` refuses to publish when the YAML changed since the last
derive (sha256 differs) and when the ruleset was not derived. The world-view release contains everything of the facts
release (all fact lenses after `terrain` and `passable`). Publish updates the release index, then the alias for
the default ruleset edition.

## Canaries

[`canaries/<world>.yaml`](../canaries/fixture.yaml) holds golden facts that `atlas verify` evaluates (one check per
canary, `canary <id>`; `--canaries <file>` for another file, `--no-canaries` to skip). Canaries that need what a release
does not have (terrain on a facts-only release, the database with `--no-db`) are reported as `SKIP`.
Verification also runs `canaries/<factsId>.yaml` for that snapshot and `canaries/<world>-<ruleset>.yaml` for
that rules edition when those files exist.

Targets (`at`, `places`): exactly one of `place` (admin unit name/id/code, resolved like `atlas inspect --place`),
`tile` (`q_r`) or `xy` (EPSG:3035). `pick: populous` takes the tile with most of the unit's allocated population: the
town, not the point on surface, which for large Alpine municipalities (Bludenz, Dornbirn, St. Anton, Vaduz) lies in
the mountains.

| Common type | Fields | Passes when |
|---|---|---|
| `category` | `at`, `metric` (default `terrain.class`), `in`, `notIn` | the tile's category is in `in` and not in `notIn` |
| `connected` | `places`, `corridors` (default true), `expect` (default true) | all places share one component; with `expect: false` the first is connected to none of the others |
| `edge` | `places: [{tile: 558_616}, {tile: 559_616}]` (two neighbours), `in` (allowed corridor kinds) | the canonical edge between the two tiles has a corridor whose kind is in `in` (e.g. the two Arlberg edges must be `road+rail`) |
| `maxNear` | `metric`, `point`, `withinKm`, optional `country` | the tile with the highest value (of that country) has its centre within `withinKm` |
| `countNear` | `metric` (default terrain), `in`, `point`, `withinKm`, `min` | at least `min` tiles within `withinKm` are in `in` |
| `country` | `at`, `iso`, optional `min` | majority country is `iso`; with `min`: the share of `iso` on the tile ≥ `min` |
| `range` | `at`, `metric`, `min`, `max` | `min ≤ value ≤ max` |
| `explorerRange` | `at.place` (Explorer unit ID), `metric`, `min`, `max` | the Explorer value is in range |
| `populationTotal` | `metric` (default `pop.total`), optional `min`, `max` | per source zone Σ allocated (tiles + outside) = source, Σ release tile values agrees with Σ facts tile allocations, and the source total is in range |

The base files contain [41 fixture checks](../canaries/fixture.yaml) and [73 Austria checks](../canaries/at.yaml).
Snapshot- and ruleset-specific files add checks for published values, geography and lineage.

## How to tune

1. Change a value in `rulesets/default/ruleset.yaml` (or copy the directory and pass `--ruleset <path>`).
   Assign changed rules a new id before publishing them.
2. `scripts/atlas.sh derive --world fixture --ruleset default` prints the class counts, corridor counts and components.
3. `scripts/atlas.sh publish --world fixture --ruleset default`, then render and look:
   ```bash
   R=fixture   # the alias follows the last published default ruleset
   scripts/atlas.sh render --release $R --lens terrain --lines rivers,borders-country,roads-major,rail --labels \
     --out data/renders/terrain.png
   scripts/atlas.sh render --release $R --lens passable --lines rivers,borders-country,roads-major,rail --labels \
     --out data/renders/passable.png
   scripts/atlas.sh render --release $R --lens terrain --lines rivers,borders-country,roads-major,rail --labels \
     --bbox 4285000,2645000,4345000,2685000 --width 1400 --out data/renders/terrain-zoom.png
   ```
4. `scripts/atlas.sh verify --release $R` runs the canaries; `atlas inspect --release $R --tile q_r` shows the facts
   of a tile. `scripts/psql.sh -c "select rule, count(*) from w_fixture.derived_tile_metric where metric_id =
   'terrain.class' group by 1"` shows which rules fire.
5. When a canary fails, decide whether the rule or the canary is wrong, and say why in the YAML comment.
