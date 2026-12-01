package dev.atlas4x.cli.countries.at;

import static dev.atlas4x.cli.facts.LabourMetrics.*;

import dev.atlas4x.cli.facts.MetricCatalog.LensDef;
import dev.atlas4x.cli.facts.MetricCatalog.MetricDef;
import java.util.List;

/** Austrian labour and education facts, available in worlds with the corresponding pinned sources. */
final class AustrianLabourMetrics {


    private static final String EDUCATION_DE = "Gewichteter Anteil der Personen ab 15 Jahren. "
            + "Die Zahl der Personen ab 15 Jahren wird aus der AEST-Bevölkerungszahl und dem gerundeten Anteil "
            + "der unter 15-Jährigen geschätzt. Zähler und Nenner werden nach GHSL-Bevölkerungsgewicht verteilt.";
    private static final String EDUCATION_EN = "Weighted share of residents aged 15 or older. "
            + "Their number is estimated from the AEST population count and the rounded share of residents under 15. "
            + "Numerators and denominators are allocated using GHSL population weights.";
    private static final String RESIDENT_WEIGHT_DE = " Auf österreichische Kartenfeldanteile nach GHSL-Bevölkerung "
            + "verteilt (ersatzweise nach Fläche).";
    private static final String RESIDENT_WEIGHT_EN = " Allocated to Austrian fragments by GHSL population "
            + "(area fallback).";

    public static final List<MetricDef> METRICS = List.of(
            metric(WORKERS, "Beschäftigte am Arbeitsort", "Workplace employment", "persons", "extensive",
                    "AEST BESCH_AST. Beschäftigte in Arbeitsstätten, nach GHSL-Nichtwohnbebauung verteilt "
                            + "(ersatzweise Bevölkerung oder Fläche). Gemeindesummen bleiben erhalten.",
                    "AEST BESCH_AST workers at workplaces, allocated by GHSL non-residential built-up area "
                            + "(population or area fallback). Municipal totals are conserved.", 1),
            metric(DENSITY, "Arbeitsplatzdichte", "Workplace employment density", "persons/km²", "intensive",
                    "Beschäftigte am Arbeitsort je km² des österreichischen Kartenfeldanteils.",
                    "Workers at workplaces per km² of the Austrian part of the tile.", 1),
            metric(SECONDARY, "Anteil mit Sekundarabschluss", "Secondary attainment (15+)", "share", "intensive",
                    "Höchster Abschluss Lehre, BMS, AHS oder BHS (EDU_15_SEK). " + EDUCATION_DE,
                    "Highest qualification is an apprenticeship, BMS, AHS or BHS (EDU_15_SEK). " + EDUCATION_EN, 4),
            metric(TERTIARY, "Anteil mit Tertiärabschluss", "Tertiary attainment (15+)", "share", "intensive",
                    "Höchster Abschluss Hochschule, Akademie oder Kolleg (EDU_15_TER). " + EDUCATION_DE,
                    "Highest qualification is a university, academy or Kolleg qualification (EDU_15_TER). "
                            + EDUCATION_EN, 4),
            metric(AEST_RATE, "Arbeitslosenquote (AEST, 15+)", "Unemployment rate (AEST, 15+)", "share", "intensive",
                    "Registerbasierte Arbeitslosenquote (ALQ_15PLUS), gewichtet nach AEST-Erwerbspersonen."
                            + RESIDENT_WEIGHT_DE,
                    "Register-based unemployment rate (ALQ_15PLUS), weighted by AEST labour-force counts."
                            + RESIDENT_WEIGHT_EN, 4),
            new MetricDef(AMS_COUNT, "Vorgemerkte Arbeitslose (AMS)", "Registered unemployed (AMS)",
                    "persons", "extensive", "NATIONAL", "modelled",
                    "Monatsendbestand der beim AMS arbeitslos Vorgemerkten (AL, ohne Schulungsteilnehmende)."
                            + RESIDENT_WEIGHT_DE,
                    "Month-end stock of people registered unemployed with AMS (AL, excluding training participants)."
                            + RESIDENT_WEIGHT_EN,
                    AmsUnemploymentStager.PERIOD, List.of(AmsUnemploymentStager.SOURCE), 1));

    public static final List<LensDef> LENSES = METRICS.stream()
            .map(m -> new LensDef(m.id().replace('.', '-'), m.labelDe(), m.labelEn(), m.id(), "sequential")).toList();

    private AustrianLabourMetrics() {
    }

    private static MetricDef metric(String id, String de, String en, String unit, String kind,
            String methodDe, String methodEn, int decimals) {
        return new MetricDef(id, de, en, unit, kind, "NATIONAL", "modelled", methodDe, methodEn,
                AestMunicipalStager.PERIOD, List.of(AestMunicipalStager.SOURCE), decimals);
    }
}
