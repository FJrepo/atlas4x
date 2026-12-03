# Atlas4X web

The atlas opens an edition of geographic and statistical data on a north-up hex map.
The browser reads static files. German and English labels, source credits and
reference periods travel with the edition.

## Run locally

From the repository root, use a Node version supported by [package.json](package.json).

```bash
make setup
make mock
make web
```

Open the URL printed by the dev server. The generated mock has a small synthetic
map, so a first checkout can run the app without staging source data.
With real releases installed, the development app opens the local Austria alias
`at` by default. To choose the fixture explicitly, append `?release=fixture`.

The dev server maps the release store to `/releases/` and the voice store to
`/voice-packs/`. Restart it after installing a new edition. For a public build,
follow the [site assembly instructions](../docs/development.md#publishing).

On the assembled site, the map footer, About & sources dialog and static share previews
link to the bilingual imprint and privacy page. See [imprint and privacy configuration](../docs/development.md#imprint-and-privacy-configuration)
for the build input and preview behaviour.

## Choosing an edition

The public site opens `at-public`. Its resolved edition is
`at-2026.16+rules-0.4.1.r3-public`. Select the edition in the masthead to open
**Data & edition**. **Details** shows the immutable identifier.

The data dates are specific to observations. For example, the Austrian population
is measured on 1 January 2026, while the two tourism seasons span November 2024
through October 2025. Expand a topic to see its periods and geographic coverage.

Population totals come from administrative observations. The edition panel also
uses administrative GDP totals where available. A total with incomplete reporting
in a full-coverage country is labelled partial.

Open **About & sources** for the contributing datasets, attributions, notices
and adaptations. On Pages, it also links to the software and asset licences,
third-party notices and the ODbL database download.
The edition archive lists retained public editions. A shared link can open
a different edition from the current default.

On the public overview, source details and some map features load after the first frame.
Panels that need those details show their loading progress and offer **Try again** if a read fails.
If a language download fails, the atlas keeps the current language and offers to reload the page.
If the entry bundle fails, the page offers German and English links to reload the atlas home page.
If the map controls fail to load after the first frame, the map offers to reload the current page.

## Moving around the map

Drag to pan. Scroll, pinch or use the zoom buttons to move between the national
overview and individual hexes. **Show the whole map** fits the covered area in
the space available beside an open panel.

A hex is 5 km across. Its address stays the same in every view on this grid.
A place label marks a representative point. Select its text, badge or anchor
dot to inspect the place. Selecting open ground inspects that hex instead.

Place search accepts local names and available English names. Accents are optional.
Use the result's administrative context to distinguish places with similar names.
Selecting a district or federal state opens area details.

With keyboard focus on the map, the first movement key selects the centre tile
or, if the centre is outside the release, the first indexed tile. Subsequent
presses move to an adjacent hex.

| Direction | Key         |
| --------- | ----------- |
| East      | Right arrow |
| Northeast | E           |
| Northwest | Q           |
| West      | Left arrow  |
| Southwest | Z           |
| Southeast | C           |

Escape clears the selection or closes the active dialog. Browser Back and Forward
revisit selections and changes between view groups. Camera movements update the
current history entry. Changing language applies to all views revisited in the
current page. Opening a shared link can set the language for that visit.

On phones in portrait, selecting a hex opens a sheet that scrolls from the tile
heading through its actions and categories. The selected tile remains visible
between the legend and zoom row and the top of the sheet. With focus on the
sheet, Home and End scroll to its start and end. Use the close button to return to the map.

## Views, layers and the legend

A map view determines what the hex fill means. Terrain assigns a class to each
tile. A statistical view colours it by a metric such as population density.
Check the unit before comparing views: persons, persons per square kilometre
and a share of residents describe different quantities.

The legend shows the active classes or continuous scale. Temperature uses
the mean of the edition's tile values at the centre of its colour ramp.
**Map signs** identifies visible symbols and gives access to method notes.
On phones the legend opens above the dock. **Views** opens at the current view. Use its close button to return to the map.

Open **Layers** to choose overlays. Major transport routes draw roads and railways
along their mapped paths. Tile crossings mark the shared hex edges they cross.
A tunnel can therefore give access across an otherwise impassable mountain edge.
On desktop, the dock buttons for motorways and rail, wonders, and relief toggle those layers directly.

The neighbouring area uses muted colours. A tile with at least one quarter of
its area in full-coverage countries keeps its value colour. Missing values and
areas outside coverage have separate legend entries. The
[palette specification](../docs/map-palettes.md) gives the breaks and reference colours.

## Reading a hex

The inspector starts with the active view's reading. Open a topic for related
metrics, then **Method & sources** for the observation period, method and inputs.
The address identifies the geographic scope of the reading.
The population method details include the GHSL model for comparison. When a chosen
municipality differs from the one with the largest share of the tile, its own status,
district and state appear first, with the largest share named below.

On phones, the header, actions and details scroll together above the map dock.
The phone scale bar spans 70–105 CSS pixels to leave room for the footer links.

A measured municipal observation can become a modelled tile estimate when the
pipeline allocates it across hexes. The approximation sign identifies a modelled
reading at or above the display precision. Tile details and municipality
profiles show lower non-zero amounts as bounds in the displayed unit, such as
`< 1 m²`, `< €1` or `< 0.1 people/km²`. A bound carries only its comparison sign.
A displayed zero is exact. An unavailable reading has a status, such as missing,
suppressed or outside coverage.

A selected place can share its representative hex with another municipality.
Open the profile for the selected municipality's totals. This matters at borders
and in the Alps, where a municipality can extend over several very different
terrain classes.

## Municipality profile and Cities index

**Cities** starts from official municipal status. Austria has 205 municipalities
with city or town status in this edition, including the 15 statutory cities.
The market-town, population and all-municipality filters offer different ways in.
The population threshold is 5,000 residents regardless of status.

A directory row opens the municipality profile. Its map pin frames the
municipality and inspects its representative tile. Inside the profile, use
**Show on the map** to see the outline and return to field details.

Use the profile tabs to compare population, economic activity, climate and
nature, culture and tourism. The population trend uses a common municipal
boundary vintage across the displayed years. A share names its denominator:
commuting patterns refer to actively employed residents, for example.

Comparisons use the municipality's country and the observations available
there. A missing comparison or an unavailable topic can reflect source coverage.
Small ratios retain significant digits, and the Overview orders standouts
by their proportional difference from the comparison, largest first.
The sources tab identifies the datasets used in the profile.

## Explorer

Explorer reads the levels and columns declared by the edition. Austria has
municipality and district tables. A column's availability depends on the level.
For example, the municipal structure distributions appear at municipality level.

Filter by name or region and select a column set. Sort using the column heading.
The region filter groups states, neighbouring areas (CH/LI), and districts.
The terrain column sorts by the category labels in the current language.
On phones, an empty result in Explorer or Cities shows the search text and offers **Reset filters**.
The table keeps the names visible while you scroll through metrics.
Open a column's information control to see its full name, method and unit.

Use the pin to locate a row on the map. A municipality opens its profile.
On desktop the profile stays alongside Explorer while you work with the table.
For a district, the area panel gives the published aggregate. A dash or a
reporting-status marker in the table has a different meaning from numeric zero.

### Scatter plot

At municipality level, choose two numeric columns for the axes. The initial
plot compares population with density. A log axis helps separate small and
large values across a wide range. Points need a usable value on both axes.

Colour points by state, municipal status or another metric. When a matching map
view exists, the metric uses its palette and **Colour the map by this** opens it.
Population sizing scales the dots by area.

Dashed reference lines mark the medians of Austrian municipalities with published
values for the corresponding axis. Changing the table filter or selecting points
does not recalculate those national reference lines.

Drag an area of the chart or open **Enter range** to filter the table. Use Enter
or Tab to commit a bound, and Escape to undo an edit or close the range fields.
The rectangle and share link use the same committed bounds as the table.
Blank bounds use the plotted extrema. Erase all four bounds or use **Clear
selection** to clear the brush. Enter values in the axis units even on a log
scale, and enter shares as percentages. Filtering uses exact published values,
which can have more precision than the table or range fields display.

On a phone, open **Plot options** for the brush controls and switch between
**Plot** and **Table** to inspect the selected municipalities.

## Landmarks on the map

The Wonders index includes measured features, World Heritage components and
curated sites. A summit's recorded elevation and the highest sampled DEM cell
are separate statistics. A lake or glacier area describes the mapped footprint.

Select a feature for its statistic or editorial description, its location and
its sources. A serial World Heritage property can have several mapped sites.
Opening **Details** from Wonders expands the chosen wonder card and moves keyboard
focus to the inspector reading area. The pin focuses the map at the wonder's location.
Choosing a wonder centres its location in the available map area. On portrait phones,
that is the strip below the legend and zoom row and above the inspector. The map zooms in
when the coverage edge blocks centring and briefly highlights the tile if it
still cannot reach the centre. Reduced motion uses a steady highlight.
The [curation inventory](../docs/landmark-curation.md) links curated points
and elevations to their source records.

The map gives prominent landmarks priority in the overview and reveals more
as you zoom in. National parks have area overlays. The index has its own
illustrations for selected features. The source figures and descriptions
remain available in the interface independently of the sprites.

## Lakes and relief

Named lakes use the release's clipped OSM polygons. The overview draws a
simplified shoreline and carries enough detail to distinguish islands and
water when picking. At close zoom a visitor can inspect the detailed shore.

The land-tile records report the lake area inside each hex. The ruleset applies
its minimum area to each connected group of fragments with the same name.
A small fragment can therefore belong to a qualifying lake.

### Relief

Use **Relief** in the layer controls to show terrain shading where the edition
provides it. The Austrian edition supplies shade, surface normals and ambient
occlusion. Light direction changes how a slope reads without changing its
elevation value. The light menu includes night, day and evening lighting.

The renderer chooses a relief level for the current zoom and loads visible
tiles. The [release contract](../docs/release-format.md#shaded-relief-optional-v1-extension)
defines their projected grid, orientation and inventory.

## Yields

Food, production, gold, science, culture and tourism are game scores.
One pip means the tile crossed one fixed threshold. Select a yield to see
its score separately, or compare the combined scores in **All yields**.

Inspect a pip's explanation for the input values and the threshold. The tourism
formula shows seasonal stays and their sum at the published decimal precision.
An unavailable input leaves a tile unscored. Municipal totals weight each scored
tile by the municipality's share of its area, then round the sum.
The [ruleset](../docs/ruleset.md#yields) gives the six formulas.

## Strategic geography

**Movement range** starts from the selected tile. The bands show the game
cost in turns, with three movement points per turn. The origin stays fixed
while you inspect another tile. The legend distinguishes places beyond the
ten-turn range from disconnected or impassable terrain.
Press Escape on desktop, or use the legend's close button, to end the view.
On phones the view stays active after you close the tile sheet.

The chokepoint view shows where routes between settlement anchors concentrate.
Close a crossing or tile to see which municipalities lose access or face a
longer trip to a major town. Expand the affected places for individual results.
Reopen the crossing to clear the simulation.

The graph uses terrain passability and published corridor costs. It models
movement on the hex grid. Real timetables and road travel times use different
inputs.

## Advisors

The council draws its observations from published municipality rankings.
Choose Austria or a Land, open a topic and inspect the named municipality,
value, rank and source. Municipal profiles also have a local briefing.

Nine fictional advisors have illustrated portraits. An optional edition voice
pack supplies recordings in German and English for national and Land briefings.
Playback starts on request. The text, language and advisor must match a clip
in the pack. The [asset guide](../tools/adv/README.md) explains generation.

## Sharing and accessibility

**Share** copies the current language, resolved edition and map state. Unrelated
query parameters and URL fragments stay private.
A municipality profile link can open the selected tab. Scatter links preserve
the plot settings. A strategic link can include the reach origin and closure.
A typed plus sign in an edition ID works in the `release` query parameter.

On the public site, fixed preview cards are available for selected views in
both languages. The **Preview** action copies the preview link. Newly generated
pages show the edition number and year above the technical ID. Retained pages
keep their original edition text. The map link works with JavaScript disabled.

The tour is available from Help and on eligible first visits. Map input pauses
the presentation. The app respects reduced-motion preferences. Dialogs,
search results and profile tabs are accessible by keyboard.

## How the web app reads a release

The [loader](src/app/core/release/release-loader.ts) resolves the edition,
checks the manifest and validates data as it is loaded. Tile arrays share a
stable index. The map can use a place summary before it needs full fragment
memberships or the municipal Explorer tables.

The public overview binds its small startup summary to the manifest digest.
After the first terrain frame, it reads the full country shares, credits and
feature records. A transient failure triggers one automatic retry. If those sources
remain unavailable, the map stays open and offers **Try again**. An integrity error
closes the map. A missing language or panel download offers **Neu laden / Reload**.
Direct links that need a complete selection request its
inputs immediately. Relief tiles have a separately hashed inventory. The
lake overview and canonical shapes are independently inventoried.

Camera, line visibility and texture demand depend on the viewport.
The map retries visible line geometry if its worker fails to load or crashes.
The [map code](src/app/map) handles drawing and picking. The
[Explorer](src/app/explorer) and [municipality profile](src/app/city) use
the same release and place selection as the map.

## Checks

GitHub Actions runs the web unit tests, grid parity tests, production build and the mock
browser tests tagged `@smoke`. From the repository root, run `make test-web` for the
unit suite and `make e2e-smoke` for the smoke tier. Install Chromium
from the web directory with `npx playwright install chromium` before the first browser run.

Use a fresh worktree with no installed editions to reproduce the GitHub Actions
web job locally. From `web/`, with the Node version from the CI workflow, run

```bash
export CI=true PLAYWRIGHT_HTML_OPEN=never
npm ci
npm run mock-release
ATLAS_GRID_VECTORS="$PWD/../fixtures/grid/eu3035-hex5k-v1.vectors.json" npm test
npm run build
npx playwright install chromium
npm run e2e-smoke -- --reporter=line,html
```

The smoke command also builds the public mock edition. The full browser suite and
the public-site suite are release checks on local hardware. Run `make e2e`
with the required editions installed. After assembling the site with `scripts/build-site.sh`,
run `ATLAS_E2E_PUBLIC=1 make e2e`. See the [local release gate](../docs/development.md#local-browser-release-gate)
for the public release integrity checks.

For opt-in local NVIDIA WebGL testing with `make e2e-gpu`, see the [GPU runner setup](../docs/development.md#local-e2e-with-nvidia-webgl).

The accessibility suite covers both themes and languages, wide and phone
viewports, keyboard focus and dialog behaviour. The [contribution guide](../CONTRIBUTING.md)
lists the checks for each kind of change.
