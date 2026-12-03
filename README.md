# Atlas4X

**Explore Austria, hex by hex.** An interactive atlas on a 5 km hex grid, built from open geographic and statistical data and styled like a 4X strategy map. Every value carries its date, method and source.

**[Open the atlas →](https://atlas4x.pages.dev)** · [Database download (ODbL)](https://github.com/FJrepo/atlas4x/releases/tag/at-2026.16%2Brules-0.4.1.r3-public) · [What's new](CHANGELOG.md) · German and English · no accounts, no tracking

[![Atlas4X: the hex map of Austria](docs/brand/readme-hero.webp)](https://atlas4x.pages.dev)

**Watch the 34-second tour:** from a population column on a miniature board to the live atlas, its sources and Salzburg up close.

https://github.com/user-attachments/assets/6a29d921-1d81-4072-bd99-b2957a4d64a3

## What you can do

- **Take the 90-second tour.** Five stops take you from Vienna’s population map to the modelled view from the top cabin of the Wiener Riesenrad.
- **Switch between 27 data views.** Explore terrain, population, GDP, jobs, education, climate, protected land, monuments and tourism. See the relief in day, evening or night light, then zoom in to find settlements and landmarks.
- **Ask a hex where its number comes from.** Select a population estimate to see its date, source and how residents were allocated to that tile. The ≈ symbol marks modelled values.
- **Compare all 2,092 Austrian municipalities.** Open a profile for national and state ranks. Choose from 84 municipal indicators in Explorer, sort the table, or draw a box on the scatter plot to filter it to those places.
- **Find 71 wonders.** Locate peaks, lakes, glaciers and World Heritage sites, or open a landmark’s map pin to see where it stands.
- **Play the geography.** Inspect a hex’s six yields, use Movement range to see where the game rules let you go in each turn, or close a pass or tunnel in Chokepoints to see which towns face a detour or lose access.
- **Hear from nine fictional advisors.** Choose Austria or a federal state and listen to a briefing in German or English.

| Salzburg up close | Explorer selection | Arlberg detours |
| --- | --- | --- |
| [<img src="docs/brand/readme-closeup.webp" width="400" alt="Hohensalzburg Fortress above the red roofs of Salzburg on the terrain map">](docs/brand/readme-closeup.webp) | [<img src="docs/brand/readme-explorer.webp" width="400" alt="A box selects municipalities by population and density on the scatter plot and filters the adjacent table">](docs/brand/readme-explorer.webp) | [<img src="docs/brand/readme-strategy.webp" width="400" alt="The closed Arlberg crossing on the route map, with longer journeys for St. Anton am Arlberg and Lech">](docs/brand/readme-strategy.webp) |

Share a link pinned to the edition and view you explored. The atlas remembers your language choice as you revisit map views. It works on phones, supports keyboard navigation and offers light and dark themes.

On phones, closing a sheet or tour note refits the map if you’ve left the view where it was. Panning or zooming interrupts the refit.

## Data you can check

The public edition covers 8,843 hexes across Austria and its surroundings. Its `credits.json` lists 22 open data sources, including Statistics Austria, BEV, Eurostat, Copernicus, GeoSphere Austria and OpenStreetMap. A municipal population count is a measured observation. To estimate how many residents live in each hex, the atlas distributes that count using the GHSL population grid, falling back to area where the grid shows no residents.

Each edition is an immutable snapshot. Its inventory records a SHA-256 checksum for every data file, and its manifest pins every source input by SHA-256. The ZIP linked above contains the ODbL 1.0 database and its source credits. With the CLI built and the public edition installed, run the read-only verifier from the checkout root.

```bash
scripts/atlas.sh verify --release at-public --strict --no-db
```

See the [source audit](docs/sources-audit.md) for coverage and attribution, the [release format](docs/release-format.md) for file integrity, and the [map rules](docs/ruleset.md) for how terrain and yields are derived.

<a name="quick-start"></a>

## Run it locally

On Linux x86_64, install Git, Bash, GNU Make, GNU coreutils, Node.js and npm using the [supported versions](docs/development.md#toolchain).

```bash
make setup
make mock
make web
```

Open the URL printed by the dev server to explore a small map with synthetic data.

## Development

To build an edition from source data, follow the [data pipeline](docs/pipeline.md). The [development guide](docs/development.md) covers setup, tests and publishing. See the [architecture](docs/ARCHITECTURE.md), [grid specification](docs/grid.md) and [web guide](web/README.md) for implementation details and map controls.

Run `make e2e` for the browser release gate. For local NVIDIA WebGL testing, see the [opt-in GPU runner](docs/development.md#local-e2e-with-nvidia-webgl).

## Contributing

See the [contribution guide](CONTRIBUTING.md) to propose a change and the [security policy](SECURITY.md) to report a vulnerability.

## Licences

| Scope | Licence or terms |
| --- | --- |
| Code, technical documentation and hand-authored synthetic fixtures | [MIT](LICENSE) |
| Published derivative atlas database | [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/), with source terms and notices in `credits.json` |
| Original artwork, brand art, wonder descriptions, advisor prose and UI text | [CC BY 4.0](LICENSES/CC-BY-4.0.txt) |
| AI-generated advisor portraits and voice recordings | [CC0 1.0](LICENSES/CC0-1.0.txt) where rights exist. Provider terms apply to recordings. |
| Third-party fonts and software | [Third-party notices](THIRD-PARTY-NOTICES.md) |

See [LICENSE-ASSETS](LICENSE-ASSETS) for asset attribution and recording terms, and [sources.yaml](sources.yaml) for upstream data terms.
