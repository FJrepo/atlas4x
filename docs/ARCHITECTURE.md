# Atlas4X architecture

Atlas4X publishes an interactive hex atlas from geographic features and statistical observations.
PostGIS is the build workbench. A visitor opens an immutable directory of release files with a
static browser app. Looking up a municipality, drawing a map or calculating a route requires no
connection to the build database.

## From sources to a map

```text
source registry + world definition + lock
                  |
                fetch  →  cached source bytes and provenance
                  |
                stage  →  projected tables and raster generations
                  |
             reconcile →  observations, fragments, allocations and tile facts
                  |
                derive ←  ruleset
                  |
               publish →  immutable edition, catalogue and aliases
                  |
                verify →  inventory, geography, canaries and optional offline rebuild
```

The [pipeline](pipeline.md) specifies each command and its inputs. Country-specific source
interpretation belongs in the CLI country modules. The Java 25 core contains the grid and
movement rules. The Quarkus CLI uses Picocli for commands and Jackson 3 for JSON and YAML.
GDAL and osmium prepare raster and vector inputs. The Angular 22 app uses PixiJS for the map,
Angular CDK for virtual lists and ECharts for scatter plots. Versions are pinned in the
[Maven build](../pom.xml), [web package](../web/package.json) and [container definitions](../docker/compose.yml).

## Geography and reconciliation

The address `q_r` identifies a pointy-top hex 5,000 m across on the EPSG:3035 grid. The
centre of (0,0) is the projected origin. Edges shared by two tiles have one canonical address.
Java, TypeScript and SQL use the same direction order and boundary tie-breaks.
See the [normative formulas and test vectors](grid.md).

A fragment is the intersection of a tile with an administrative unit. A hex on a border can
contain residents from several municipalities or countries. The largest area share determines
its displayed country, while the individual fragments retain their contributions. World order
resolves overlapping national geometries. The Obersee of Lake Constance has an explicit
undetermined area. Coverage also determines where the map mutes neighbouring terrain.

Municipal population and NUTS-3 GDP are observations on different geographies. Allocation
distributes extensive values across fragments and accounts for the off-map remainder.
Workplace employment and non-residential built-up area weight the Austrian GDP allocation.
Rates are calculated from the appropriate numerator and denominator. Explorer retains
municipal observations and unrounded allocations for its own aggregates. Zero, missing,
suppressed and unreported values have distinct meanings.

## Sources and publication

The Austrian edition combines BEV, swisstopo and Natural Earth boundaries with
population, employment, education and tourism statistics. It also includes Copernicus elevation,
GHSL built-up area, OSM land and transport features, national parks, Natura 2000, climate normals,
listed monuments and Wikidata points. See the [source audit](sources-audit.md) for coverage
limitations and the reuse terms recorded for each input.

The world supplies the facts ID. The facts registry binds it to a digest of its data basis.
The default ruleset derives terrain, corridors, passability and six yields. A named lake
qualifies by the summed area of its connected, same-name fragments. Its published land-tile
records may each be smaller than the 2 km² threshold. The [ruleset](ruleset.md) gives the
thresholds and explains how to reproduce a result.

Local and public editions have separate aliases. The public publisher checks the credited
inputs, notices and database licence. The Austrian rules editions at revision 3 carry both
overview lake geometry and canonical lake shapes, plus a separate relief tile inventory.
A change to presentation bytes under the same facts and rules IDs requires a new revision.
The [release contract](release-format.md) defines these files and integrity checks.

## Browser

The release loader resolves the alias, validates the manifest and opens the columns needed
for the initial map. The renderer projects tile centres into screen coordinates and picks a
tile with the inverse camera transform. Zoom controls which line chunks, labels, artwork
and relief tiles need to be drawn. Optional downloads can follow the first terrain frame.
After a transient line-chunk fetch failure, the retry builds alone to give it the
available geometry budget.

On portrait phones, tile reveal and wonder centring use the map strip between the
controls and the inspector. Closing a sheet refits the free map area when the camera
has received no pan or zoom input since the sheet opened. The same rule applies to
explicitly dismissing the tour note. Dismissal checks for camera input again after
layout, and any pan or zoom interrupts an active refit. With reduced motion enabled,
the refit completes without animation.

The map, Explorer, municipality profiles and Wonders share the edition and selection. Austria
publishes official status for 2,092 municipalities. The Cities filter includes 15 statutory cities
and 190 towns. A separate population filter includes municipalities of any status with at
least 5,000 residents. Rendered labels and sprites lead to the underlying places and data.

Explorer keeps one committed scatter range for the plot rectangle, table filter and share URL.
The range fields hold local drafts until Enter or blur commits them. If a commit fills the
next focused field with its default bound, that update preserves a full text selection.

The strategy worker computes reachability, routes and the effect of closing a tile or edge.
Advisors generate their briefings from edition data and bilingual templates. Optional voice
packs match recordings to the exact statement. The Zwentendorf and Wiener Riesenrad interactions
load on demand. See the [web guide](../web/README.md) for navigation and map behaviour.

## Development and distribution

Use the [development guide](development.md) to start the stack or assemble the public site.
The web app and release ZIP are built from the same verified public edition. The static site
carries the source credits and links to the database download. Keep a copy of the exact inputs
and published artifacts needed to reproduce an edition. The [maintenance guide](MAINTAINING.md)
describes the deployment and recovery steps.
