package dev.atlas4x.cli.countries.at;

import static dev.atlas4x.cli.facts.VisitorMetrics.*;

import dev.atlas4x.cli.countries.at.TourismStager.Season;
import dev.atlas4x.cli.facts.MetricCatalog.LensDef;
import dev.atlas4x.cli.facts.MetricCatalog.MetricDef;
import java.util.List;
import java.util.stream.Stream;

final class AustrianVisitorMetrics {

    public static final List<MetricDef> METRICS = Stream.concat(Stream.of(
            new MetricDef(MONUMENTS, "Baudenkmale (BDA)", "Listed monuments (BDA)",
                    "monuments", "extensive", "NATIONAL", "measured",
                    "BDA-Denkmalliste 2026. Pro Kartenfeld nur räumlich geprüfte Wikidata-HERIS-Treffer, "
                    + "pro Gemeinde auch Einträge mit Gemeindeangabe ohne geprüfte Koordinate.",
                    "BDA 2026 list. Tiles count spatially verified Wikidata HERIS matches. Municipalities also "
                    + "count listings that name the municipality and lack a verified point.",
                    "2026", List.of(BdaMonumentsStager.SOURCE, WikidataHeritageStager.SOURCE), 0)),
            TourismStager.SEASONS.stream().flatMap(s -> Stream.of(tourism(s, false), tourism(s, true)))).toList();

    public static final List<LensDef> LENSES = METRICS.stream()
            .map(m -> new LensDef(MONUMENTS.equals(m.id()) ? "heritage" : m.id().replace('.', '-'),
                    m.labelDe(), m.labelEn(), m.id(), "sequential")).toList();

    private AustrianVisitorMetrics() {
    }

    private static MetricDef tourism(Season season, boolean intensity) {
        String de = intensity ? "Nächtigungen je Einwohner" : "Nächtigungen";
        String en = intensity ? "Nights per resident" : "Overnight stays";
        return new MetricDef(intensity ? season.intensity() : season.nights(), de + " · " + season.de(),
                en + " · " + season.en(), intensity ? "nights/resident" : "nights",
                intensity ? "intensive" : "extensive", "NATIONAL", "modelled",
                "STATatlas-Meldungen, nach bebauter Fläche (GHSL) auf Kartenfelder verteilt. Ohne bebaute "
                + "Fläche im gesamten Meldegebiet zählt die Landfläche. Fehlende Meldungen bleiben fehlend. "
                + "Für die Intensität zählt die Bevölkerung am 1.1.2026 derselben Meldegebiete.",
                "STATatlas reports, allocated to tiles by GHSL built-up area, or by land area where the entire "
                + "reporting area has no built-up area. Missing reports remain missing. "
                + "Intensity uses the 1 Jan 2026 population of the same reporting areas.",
                season.period(), intensity ? List.of(TourismStager.SOURCE, "statat-population-2026", "bev-boundaries", "ghsl")
                        : List.of(TourismStager.SOURCE, "bev-boundaries", "ghsl"), intensity ? 2 : 1);
    }
}
