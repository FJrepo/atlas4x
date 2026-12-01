package dev.atlas4x.cli.facts;

import dev.atlas4x.cli.country.CountryModules;
import java.util.List;

/**
 * The per-tile facts computed by {@code atlas reconcile} and published by {@code atlas publish} (one
 * {@code tiles/<id>.json} each), with their catalogue entries for {@code metrics.json} and the number of decimals
 * written to release files. Terrain classes and corridor costs are ruleset outputs and not part of this catalogue.
 */
public final class MetricCatalog {

    private MetricCatalog() {
    }

    /** One metric. {@code decimals}: fixed rounding in release files (persons 1, metres 1, shares 4, money 2). */
    public static final MetricDef WORKPLACE_GDP = new MetricDef(
            "gdp.total", "Bruttoinlandsprodukt", "Gross domestic product", "MIO EUR", "extensive", "EU", "modelled",
            "Das regionale BIP 2023 (Eurostat, laufende Preise) wird nach Beschäftigten am Arbeitsort "
                    + "(Statistik Austria, AEST 2024) auf Gemeinden verteilt. Fehlt die Beschäftigtenzahl, dient "
                    + "die Fläche von Nichtwohngebäuden aus GHSL als Ersatz. Innerhalb der Gemeinde wird das BIP "
                    + "nach dieser Gebäudefläche auf die Kartenfelder verteilt, ersatzweise nach Bevölkerung. "
                    + "Das BIP gilt für den österreichischen Teil des Kartenfelds.",
            "Regional GDP for 2023 (Eurostat, current prices) is allocated to municipalities by workplace employment "
                    + "(Statistics Austria, AEST 2024). GHSL non-residential built-up area supplies a proxy where "
                    + "employment is unavailable. Within each municipality that area allocates GDP to tile fragments, "
                    + "with population as a fallback. GDP covers the Austrian part of the tile.",
            "2023", List.of("ghsl", "statat-aest-municipal"), 2);

    public record MetricDef(String id, String labelDe, String labelEn, String unit, String kind, String comparability,
            String method, String methodDe, String methodEn, String referencePeriod, List<String> sources,
            int decimals) {
    }

    /** One lens of {@code lenses.json} (display order). */
    public record LensDef(String id, String labelDe, String labelEn, String metric, String palette) {
    }

    static final List<String> DEM = List.of("copernicus-dem-glo30");
    static final List<String> GHSL = List.of("ghsl");
    static final List<String> OSM = List.of("osm");
    static final String DEM_DE = "Copernicus DEM GLO-30 (Oberflächenmodell), bilinear auf 25 m im EPSG:3035-Raster; "
            + "alle 25-m-Zellen, deren Mittelpunkt im Kartenfeld liegt";
    static final String DEM_EN = "Copernicus DEM GLO-30 (surface model), bilinear to 25 m on the EPSG:3035 grid; "
            + "all 25 m cells whose centre lies in the tile";
    static final String SLOPE_DE = "Hangneigung in Grad (gdaldem slope, Horn) aus dem 25-m-DEM; ";
    static final String SLOPE_EN = "Slope in degrees (gdaldem slope, Horn) from the 25 m DEM; ";
    static final String OSM_DE = "Vorläufig, bis CORINE verfügbar ist: Fläche der OSM-Polygone ";
    static final String OSM_EN = "Interim until CORINE is available: area of the OSM polygons ";

    public static final List<MetricDef> METRICS = List.of(
            new MetricDef("pop.total", "Bevölkerung", "Population", "persons", "extensive", "EU", "modelled",
                    "Voll abgedeckte Länder: Gemeindebevölkerung je "
                            + "Gemeinde auf ihre Kartenfeldanteile verteilt nach GHSL-Bevölkerungsraster 2020 (ohne "
                            + "GHSL-Bevölkerung: nach Fläche); Summe je Gemeinde bleibt erhalten. Nachbarländer mit "
                            + "Grenzdaten: Zensusraster 2021 (1 km), flächengewichtet auf ihre Kartenfeldanteile.",
                    "Full countries: municipal population allocated to tile "
                            + "fragments by the GHSL 2020 population grid (by area where GHSL has no population); "
                            + "municipal totals are conserved. Fog countries with boundaries: 2021 census grid (1 km), "
                            + "area-weighted onto their tile fragments.",
                    "See reference periods by area",
                    List.of("eurostat-geostat-2021", "ghsl"), 1),
            new MetricDef("pop.density", "Bevölkerungsdichte", "Population density", "persons/km²", "intensive", "EU",
                    "modelled",
                    "Bevölkerung je km² des Kartenfeldanteils der Länder mit Bevölkerungsdaten (Seefläche der Kantone "
                            + "eingeschlossen; ungeklärte und unbekannte Flächen ausgenommen)",
                    "Population per km² of the tile area in countries with population data (cantonal lake areas "
                            + "included; undetermined and unknown areas excluded)",
                    "See reference periods by area",
                    List.of("eurostat-geostat-2021", "ghsl"), 1),
            new MetricDef("gdp.total", "Bruttoinlandsprodukt", "Gross domestic product", "MIO EUR", "extensive", "EU",
                    "modelled",
                    "Das BIP 2023 der NUTS-3-Region (Eurostat, laufende Preise) wird auf ihre Gemeinden und deren "
                            + "Kartenfeldanteile verteilt. Die Verteilung richtet sich nach der Fläche von "
                            + "Nichtwohngebäuden, ersatzweise nach der Bevölkerungszahl. GHSL liefert die "
                            + "Gebäudeflächen als Näherung für Arbeitsplätze. Die Summe je NUTS-3-Region bleibt "
                            + "erhalten. Das BIP gilt für den österreichischen Teil des Kartenfelds.",
                    "2023 GDP (Eurostat, current prices) is allocated from each NUTS-3 region to its municipalities "
                            + "and their tile fragments. Allocation uses non-residential building area from GHSL "
                            + "as a proxy for workplaces, or population where that area is unavailable. NUTS-3 "
                            + "totals are conserved. GDP covers the Austrian part of the tile.",
                    "2023", List.of("ghsl"), 2),
            new MetricDef("built.area", "Bebaute Fläche", "Built-up area", "m²", "extensive", "EU", "measured",
                    "GHS-BUILT-S 2020: Summe der bebauten Fläche aller 100-m-Zellen, deren Mittelpunkt im Kartenfeld liegt",
                    "GHS-BUILT-S 2020: sum of built-up surface of all 100 m cells whose centre lies in the tile",
                    "2020", GHSL, 0),
            new MetricDef("built.nres.area", "Nichtwohn-Bebauung", "Non-residential built-up area", "m²", "extensive",
                    "EU", "measured",
                    "GHS-BUILT-S 2020 (NRES): Summe der Nichtwohn-Bebauung aller 100-m-Zellen mit Mittelpunkt im Kartenfeld",
                    "GHS-BUILT-S 2020 (NRES): sum of non-residential built-up surface of all 100 m cells whose centre "
                            + "lies in the tile",
                    "2020", GHSL, 0),
            new MetricDef("built.share", "Bebauungsanteil", "Built-up share", "share", "intensive", "EU", "measured",
                    "Bebaute Fläche (GHS-BUILT-S 2020) geteilt durch die Fläche des Kartenfelds",
                    "Built-up area (GHS-BUILT-S 2020) divided by the tile area", "2020", GHSL, 4),
            new MetricDef("ghsl.pop", "GHSL-Bevölkerung (Gewicht)", "GHSL population (weight)", "persons", "extensive",
                    "EU", "modelled",
                    "GHS-POP 2020, Summe aller 100-m-Zellen mit Mittelpunkt im Kartenfeld; nur als Verteilungsgewicht "
                            + "gedacht, nicht als amtliche Zahl",
                    "GHS-POP 2020, sum of all 100 m cells whose centre lies in the tile; an allocation weight, not an "
                            + "official count",
                    "2020", GHSL, 1),
            new MetricDef("elev.mean", "Mittlere Seehöhe", "Mean elevation", "m", "intensive", "EU", "measured",
                    "Mittlere Seehöhe: " + DEM_DE, "Mean elevation: " + DEM_EN, "2011–2015", DEM, 1),
            new MetricDef("elev.min", "Tiefster Punkt", "Lowest elevation", "m", "intensive", "EU", "measured",
                    "Niedrigste Seehöhe: " + DEM_DE, "Minimum elevation: " + DEM_EN, "2011–2015", DEM, 1),
            new MetricDef("elev.max", "Höchster Punkt", "Highest elevation", "m", "intensive", "EU", "measured",
                    "Höchste Seehöhe: höchster Wert im Originalraster mit rund 30 m Auflösung "
                            + "(Copernicus DEM GLO-30) je 100-m-Zelle "
                            + "(dem_max_100m), über alle 100-m-Zellen, deren Mittelpunkt im Kartenfeld liegt; "
                            + "Oberflächenmodell, Gipfel bleiben erhalten",
                    "Maximum elevation: the highest value on the original Copernicus DEM GLO-30 grid "
                            + "(about 30 m resolution) per 100 m cell "
                            + "(dem_max_100m), over all 100 m cells whose centre lies in the tile; surface model, "
                            + "summits are kept",
                    "2011–2015", DEM, 1),
            new MetricDef("elev.p10", "Seehöhe (10. Perzentil)", "Elevation (10th percentile)", "m", "intensive", "EU",
                    "measured", "10. Perzentil (linear interpoliert): " + DEM_DE,
                    "10th percentile (linear interpolation): " + DEM_EN, "2011–2015", DEM, 1),
            new MetricDef("elev.p50", "Seehöhe (Median)", "Elevation (median)", "m", "intensive", "EU", "measured",
                    "Median: " + DEM_DE, "Median: " + DEM_EN, "2011–2015", DEM, 1),
            new MetricDef("elev.p90", "Seehöhe (90. Perzentil)", "Elevation (90th percentile)", "m", "intensive", "EU",
                    "measured", "90. Perzentil (linear interpoliert): " + DEM_DE,
                    "90th percentile (linear interpolation): " + DEM_EN, "2011–2015", DEM, 1),
            new MetricDef("slope.mean", "Mittlere Hangneigung", "Mean slope", "°", "intensive", "EU", "measured",
                    SLOPE_DE + "Mittelwert über die 25-m-Zellen des Kartenfelds",
                    SLOPE_EN + "mean over the tile's 25 m cells", "2011–2015", DEM, 2),
            new MetricDef("slope.share.lt5", "Anteil flach (< 5°)", "Share flat (< 5°)", "share", "intensive", "EU",
                    "measured", SLOPE_DE + "Anteil der 25-m-Zellen mit Neigung unter 5°",
                    SLOPE_EN + "share of 25 m cells with slope below 5°", "2011–2015", DEM, 4),
            new MetricDef("slope.share.lt12", "Anteil sanft (< 12°)", "Share gentle (< 12°)", "share", "intensive",
                    "EU", "measured", SLOPE_DE + "Anteil der 25-m-Zellen mit Neigung unter 12°",
                    SLOPE_EN + "share of 25 m cells with slope below 12°", "2011–2015", DEM, 4),
            new MetricDef("slope.share.gt30", "Anteil steil (> 30°)", "Share steep (> 30°)", "share", "intensive",
                    "EU", "measured", SLOPE_DE + "Anteil der 25-m-Zellen mit Neigung über 30°",
                    SLOPE_EN + "share of 25 m cells with slope above 30°", "2011–2015", DEM, 4),
            new MetricDef("lowland.share", "Talboden-Anteil", "Valley-floor share", "share", "intensive", "EU",
                    "modelled",
                    "Anteil der 25-m-Zellen mit Seehöhe ≤ 10. Perzentil des Kartenfelds + 100 m und Neigung < 12° "
                            + "(Näherung für Talböden)",
                    "Share of 25 m cells with elevation ≤ the tile's 10th percentile + 100 m and slope < 12° "
                            + "(valley-floor proxy)",
                    "2011–2015", DEM, 4),
            new MetricDef("water.share", "Wasseranteil", "Water share", "share", "intensive", "EU", "measured",
                    OSM_DE + "natural=water oder water=* (vereinigt) im Kartenfeld, geteilt durch die Fläche des Kartenfelds",
                    OSM_EN + "natural=water or water=* (dissolved) in the tile, divided by the tile area",
                    "OSM snapshot", OSM, 4),
            new MetricDef("glacier.share", "Gletscheranteil", "Glacier share", "share", "intensive", "EU", "measured",
                    OSM_DE + "natural=glacier (vereinigt) im Kartenfeld, geteilt durch die Fläche des Kartenfelds",
                    OSM_EN + "natural=glacier (dissolved) in the tile, divided by the tile area",
                    "OSM snapshot", OSM, 4),
            new MetricDef("forest.share", "Waldanteil", "Forest share", "share", "intensive", "EU", "measured",
                    OSM_DE + "landuse=forest oder natural=wood (vereinigt) im Kartenfeld, geteilt durch die Fläche des Kartenfelds",
                    OSM_EN + "landuse=forest or natural=wood (dissolved) in the tile, divided by the tile area",
                    "OSM snapshot", OSM, 4));

    public static final List<LensDef> LENSES = List.of(
            new LensDef("population", "Bevölkerung", "Population", "pop.total", "sequential"),
            new LensDef("density", "Bevölkerungsdichte", "Population density", "pop.density", "sequential"),
            new LensDef("built-up", "Bebauung", "Built-up", "built.share", "sequential"),
            new LensDef("elevation", "Seehöhe", "Elevation", "elev.mean", "sequential"),
            new LensDef("slope", "Hangneigung", "Slope", "slope.mean", "sequential"),
            new LensDef("gdp", "Wirtschaftsleistung", "GDP", "gdp.total", "sequential"),
            new LensDef("water", "Wasser", "Water", "water.share", "sequential"),
            new LensDef("glacier", "Gletscher", "Glacier", "glacier.share", "sequential"),
            new LensDef("forest", "Wald", "Forest", "forest.share", "sequential"));

    public static final String DEFAULT_LENS = "population";

    public static MetricDef metric(String id) {
        return java.util.stream.Stream.concat(METRICS.stream(), CountryModules.all().stream()
                .flatMap(c -> c.metrics().stream()))
                .filter(m -> m.id().equals(id)).findFirst()
                .orElseThrow(() -> new IllegalArgumentException("Unknown metric " + id));
    }
}
