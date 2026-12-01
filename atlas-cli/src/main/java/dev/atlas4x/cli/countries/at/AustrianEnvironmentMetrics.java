package dev.atlas4x.cli.countries.at;

import static dev.atlas4x.cli.facts.EnvironmentMetrics.*;

import dev.atlas4x.cli.countries.at.SpartacusStager.Variable;
import dev.atlas4x.cli.facts.MetricCatalog.LensDef;
import dev.atlas4x.cli.facts.MetricCatalog.MetricDef;
import java.util.List;

/** Austrian protected-area and climate measurements. */
final class AustrianEnvironmentMetrics {


    public record Climate(String id, Variable variable) {
    }

    public static final List<Climate> CLIMATE = List.of(
            new Climate(TEMPERATURE, Variable.TEMPERATURE),
            new Climate(PRECIPITATION, Variable.PRECIPITATION),
            new Climate(SUNSHINE, Variable.SUNSHINE));

    public static final List<MetricDef> METRICS = List.of(
            new MetricDef(PARKS, "Nationalparkanteil", "National park coverage",
                    "share", "intensive", "NATIONAL", "measured",
                    "Anteil der österreichischen Fläche in einem Nationalpark (überlappende Zonen nur einmal).",
                    "Share of the Austrian area within a national park, counting overlapping zones once.",
                    "2025-12-31", List.of(NationalParksStager.SOURCE), 4),
            new MetricDef(NATURA_2000, "Natura-2000-Flächenanteil", "Natura 2000 coverage",
                    "share", "intensive", "NATIONAL", "measured",
                    "Anteil der österreichischen Fläche in Natura-2000-Gebieten laut Zusammenstellung des "
                            + "Umweltbundesamts. Überlappungen von FFH- und Vogelschutzgebieten zählen einmal.",
                    "Share of Austrian area in Natura 2000 sites from the Austrian Environment Agency compilation. "
                            + "Overlapping Habitats and Birds designations count once.",
                    "2025-12-31", List.of(Natura2000Stager.SOURCE), 4),
            climate(TEMPERATURE, "Mittlere Jahrestemperatur", "Mean annual temperature", "°C",
                    "Jahresmittel der Lufttemperatur (TM)", "Annual mean air temperature (TM)", 2),
            climate(PRECIPITATION, "Jahresniederschlag", "Annual precipitation", "mm",
                    "Jährliche Niederschlagssumme (RR)", "Annual precipitation total (RR)", 1),
            climate(SUNSHINE, "Jährliche Sonnenscheindauer", "Annual sunshine duration", "h",
                    "Jährliche Sonnenscheinsumme (SA)", "Annual sunshine total (SA)", 1));

    public static final List<LensDef> LENSES = METRICS.stream()
            .map(m -> new LensDef(PARKS.equals(m.id()) ? "national-parks" : m.id().replace('.', '-'), m.labelDe(), m.labelEn(), m.id(),
                    TEMPERATURE.equals(m.id()) ? "diverging" : "sequential")).toList();

    private AustrianEnvironmentMetrics() {
    }

    private static MetricDef climate(String id, String de, String en, String unit, String methodDe, String methodEn,
            int decimals) {
        return new MetricDef(id, de, en, unit, "intensive", "NATIONAL", "measured",
                methodDe + ", Mittel der Jahre 1991–2020 aus SPARTACUS v3. Flächengewichtet, mindestens 50 % Abdeckung.",
                methodEn + ", averaged over 1991–2020 from SPARTACUS v3. Area-weighted, with at least 50% coverage.",
                "1991–2020", List.of(SpartacusStager.SOURCE), decimals);
    }
}
