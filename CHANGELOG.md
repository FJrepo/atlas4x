# Changelog

This file records notable changes to the Atlas4X app and site. It follows
[Keep a Changelog 1.1.0](https://keepachangelog.com/en/1.1.0/) and
[Semantic Versioning 2.0.0](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [1.1.1] - 2026-12-03

**Your zoom wins: the phone map no longer undoes a pan or zoom right after a sheet or the tour closes.**

- 📱 Panning or zooming right after closing a sheet or the tour note is no longer reset by the automatic refit.

### Fixed

- On phones, panning or zooming takes priority over automatic map refits after dismissing a sheet or the tour note.

## [1.1.0] - 2026-12-02

**Clearer first visits on phones and desktop, keyboard range filters in Explorer, and a more reliable startup.**

- 📱 On phones the inspector opens taller and scrolls as one sheet, and the map recentres when a sheet or the tour closes.
- 🏔️ **Show on map** centres a wonder in the free map area, and **Details** opens the wonder itself.
- 🧭 **Movement range** (formerly Reachability) says what it is: a game rule in turns, not a travel time.
- ⌨️ Enter exact scatter-plot bounds in Explorer with the keyboard.
- 🎬 Watch the 34-second launch trailer in the [README](README.md).

### Data & sources

- The site still uses `at-2026.16+rules-0.4.1.r3-public`, with the same data and source credits.

### Changed

- Explorer's **Enter range** fields drive the same scatter-plot selection and table filter as dragging. Shared links keep the bounds.
- The introductory tour works on links with campaign parameters, and the states legend uses English labels in English mode.
- **Reachability** is now **Movement range**: the legend reads "Reachable in 3 turns" with the note "Game rule, not travel time". Esc ends the view on desktop; on phones the legend's close button does.
- Explorer's region filter groups the nine states, the neighbouring areas in Switzerland and Liechtenstein, and the districts.
- The map-sign chips next to **Layers** switch their layer on and off.
- A tile shows one population figure up front; the GHSL model value moved into the method details as a comparison. Hovering a tile names the place first and the tile ID second.
- Browser smoke checks now run on GitHub Actions. The [full browser suite](docs/development.md#local-browser-release-gate) runs locally before release.

### Fixed

- The phone inspector and legal links fit narrow screens, footer credits wrap, and Wonders source links have larger tap targets.
- **Show on map** centres a wonder in the free map area and zooms in or marks its pin when the camera is constrained.
- The inspector shows tiny nonzero areas and amounts as bounds such as **< 1 m²** or **< €1**. Initial load keeps the error message hidden during a healthy startup and offers a reload if the app fails to start.
- The map offers recovery if its controls fail to load, and dragging or pinching recovers after an interrupted gesture.
- City View keeps small comparison ratios visible. Tourism yield explanations show addends and totals at consistent precision.
- Explorer uses the correct German age unit and sorts terrain by its displayed name.
- Map links with an empty city field still open the named place. Typed edition IDs with a literal `+` open correctly, and the public database download uses the working ZIP link.
- Back and Forward restore the map view and keep your chosen language. Map line layers retry after a transient load failure.
- On phones the map recentres after the tour or a sheet closes; a profile opened from Explorer gets the full panel height on desktop.
- State and district panels show styled actions on desktop, the footer's legal link fits at 1440 px, and the **Views** button keeps its menu arrow on phones.
- Counts use the singular where needed ("1 Denkmal"), and a chosen municipality shows its own district and state.
- Typing a range bound right after Tab replaces the default value instead of appending to it.

### Security

- Public editions accept only data files in the expected formats. The site checks the manifest digest against the edition it was built to serve while allowing the edition alias to advance.
- Local path checks report file locations without printing the matching text. The local performance server parses compression headers without excessive backtracking.

## [1.0.0] - 2026-12-01

**Atlas4X launches as an interactive atlas of Austria on a 5 km hex grid.**

- 🗺️ Explore 27 views of terrain, population, the economy, and more.
- 🔎 Select a hex to see where its numbers come from and how estimates were made.
- 📊 Compare 2,092 municipalities across 84 indicators in Explorer.
- 🏔️ Discover 71 wonders, take a guided tour, and hear regional briefings in German or English.
- 🧭 Read terrain yields, plan routes, and see which towns face detours when a crossing closes.

### Data & sources

- The site ships with `at-2026.16+rules-0.4.1.r3-public`. The inaugural edition covers 8,843 hexes and credits 22 open data sources. See the [source audit](docs/sources-audit.md).

[Unreleased]: https://github.com/FJrepo/atlas4x/compare/v1.1.1...main
[1.1.1]: https://github.com/FJrepo/atlas4x/compare/v1.1.0...v1.1.1
[1.1.0]: https://github.com/FJrepo/atlas4x/compare/v1.0.0...v1.1.0
[1.0.0]: https://github.com/FJrepo/atlas4x/releases/tag/v1.0.0
