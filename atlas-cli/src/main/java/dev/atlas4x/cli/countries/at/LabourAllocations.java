package dev.atlas4x.cli.countries.at;

import dev.atlas4x.cli.reconcile.ReconcileContext;
import dev.atlas4x.cli.reconcile.Allocations;
import dev.atlas4x.cli.facts.LabourMetrics;
import dev.atlas4x.core.stats.Allocation;
import java.io.StringReader;
import java.util.List;
import java.util.Map;

/** Allocates municipal labour statistics and the components of intensive measures. */
final class LabourAllocations {

    private LabourAllocations() {
    }

    static void run(ReconcileContext ctx, Map<String, Allocations.UnitAllocation> population, boolean aest, boolean ams)
            throws Exception {
        if (aest) {
            observe(ctx, "stg_statat_aest_municipal.municipality", AestMunicipalStager.SOURCE,
                    AestMunicipalStager.PERIOD, """
                    ('workplace.total', workers),
                    ('education.residents15', residents15),
                    ('education.secondary.estimated', secondary_estimate),
                    ('education.tertiary.estimated', tertiary_estimate),
                    ('unemployment.labourforce15', labour_force),
                    ('unemployment.aest.estimated', unemployed_estimate)
                    """);
        }
        if (ams) {
            observe(ctx, "stg_ams_unemployment.municipality", AmsUnemploymentStager.SOURCE,
                    AmsUnemploymentStager.PERIOD, "('unemployment.ams', persons)");
        }
        allocate(ctx, population);
        if (aest) {
            tileMetric(ctx, LabourMetrics.WORKERS, LabourMetrics.WORKERS, null);
            tileMetric(ctx, LabourMetrics.DENSITY, LabourMetrics.WORKERS, "area");
            tileMetric(ctx, LabourMetrics.SECONDARY, "education.secondary.estimated", "education.residents15");
            tileMetric(ctx, LabourMetrics.TERTIARY, "education.tertiary.estimated", "education.residents15");
            tileMetric(ctx, LabourMetrics.AEST_RATE, "unemployment.aest.estimated", "unemployment.labourforce15");
        }
        if (ams) {
            tileMetric(ctx, LabourMetrics.AMS_COUNT, LabourMetrics.AMS_COUNT, null);
        }
    }

    private static void observe(ReconcileContext ctx, String staged, String source, String period, String components)
            throws Exception {
        var db = ctx.db();
        var gaps = db.query("""
                SELECT coalesce(m.gkz, r.gkz) AS gkz
                FROM %s m FULL JOIN
                    (SELECT gkz FROM stg_statat_municipality_register_2026.municipality WHERE kind = 'municipality') r
                    USING (gkz)
                WHERE m.gkz IS NULL OR r.gkz IS NULL ORDER BY 1
                """.formatted(staged));
        if (!gaps.isEmpty()) {
            throw new IllegalStateException(source + " municipality keys differ from the 2026 partition: " + gaps);
        }
        db.update(ctx.sql("""
                INSERT INTO {s}.observation (metric_id, zone_id, value, source, period)
                SELECT c.metric, 'AT:gem:2026:' || m.gkz, c.value, ?, ?
                FROM %s m CROSS JOIN LATERAL (VALUES %s) c(metric, value)
                """.formatted(staged, components)), source, period);
    }

    private static void allocate(ReconcileContext ctx, Map<String, Allocations.UnitAllocation> population)
            throws Exception {
        var db = ctx.db();
        var units = Allocations.unitInfo(ctx, List.of("AT"));
        var fragments = Allocations.fragments(ctx, List.of("AT"));
        StringBuilder copy = new StringBuilder();
        // The existing population allocations supply consistent resident weights, including the area fallback
        // and the remainder. Unstaged municipalities retain their entire observations as an off-map row.
        for (var row : db.query(ctx.sql("""
                SELECT zone_id, metric_id, value FROM {s}.observation
                WHERE source IN (?, ?) ORDER BY zone_id, metric_id
                """), AestMunicipalStager.SOURCE, AmsUnemploymentStager.SOURCE)) {
            String unit = (String) row.get("zone_id");
            String metric = (String) row.get("metric_id");
            double value = ((Number) row.get("value")).doubleValue();
            var pop = population.get(unit);
            var fs = fragments.getOrDefault(unit, List.of());
            if (fs.isEmpty()) {
                copy.append(Allocations.row(metric, unit, unit, null, "outside-release", 1, value));
                continue;
            }
            var info = units.get(unit);
            boolean workplace = LabourMetrics.WORKERS.equals(metric);
            boolean ghslGap = info.ghslMissingCells() > 0;
            int remainder = fs.size();
            double[] residents = new double[remainder + 1];
            double[] jobs = new double[remainder + 1];
            for (int i = 0; i < remainder; i++) {
                Allocations.Frag fragment = fs.get(i);
                residents[i] = pop.byTile().getOrDefault(fragment.tile(), 0.0);
                jobs[i] = fragment.jobWeight();
            }
            residents[remainder] = pop.remainder();
            jobs[remainder] = info.nresOutsideRelease() + info.nresDensity() * info.areaOutsideRaster();
            double[] primary = workplace && !ghslGap ? jobs : residents;
            Allocation.Result result = Allocation.allocate(value, primary, residents);
            if (!result.ok()) {
                throw new IllegalStateException("Cannot allocate " + metric + " for " + unit);
            }
            String method = workplace && !ghslGap && !result.usedFallback() ? "ghsl-nres" : "resident-allocation";
            double[] weights = result.usedFallback() ? residents : primary;
            for (int i = 0; i < weights.length; i++) {
                Integer tile = i == remainder ? null : fs.get(i).tile();
                copy.append(Allocations.row(metric, unit, unit, tile, method, weights[i], result.values()[i]));
            }
        }
        db.copyIn(ctx.schema() + ".allocation", "(FORMAT text)", new StringReader(copy.toString()));
        var checks = db.query(ctx.sql("""
                SELECT o.metric_id, count(*) AS zones, sum(o.value ORDER BY o.zone_id) AS source_total,
                       sum(b.allocated ORDER BY o.zone_id) AS allocated_total,
                       coalesce(sum(b.on_map ORDER BY o.zone_id), 0) AS on_map,
                       count(*) FILTER (WHERE b.allocated IS NULL
                           OR abs(o.value - b.allocated) > 1e-9 * greatest(1, o.value)) AS mismatches
                FROM {s}.observation o LEFT JOIN LATERAL (
                    SELECT sum(a.value ORDER BY a.tile_idx) AS allocated,
                           sum(a.value ORDER BY a.tile_idx) FILTER (WHERE a.tile_idx IS NOT NULL) AS on_map
                    FROM {s}.allocation a WHERE a.metric_id = o.metric_id AND a.zone_id = o.zone_id
                ) b ON true
                WHERE o.source IN (?, ?) GROUP BY o.metric_id ORDER BY o.metric_id
                """), AestMunicipalStager.SOURCE, AmsUnemploymentStager.SOURCE);
        if (checks.stream().anyMatch(row -> ((Number) row.get("mismatches")).longValue() != 0)) {
            throw new IllegalStateException("Labour and education allocations do not conserve source observations: "
                    + checks);
        }
        ctx.check("labourConservation", checks);
    }

    static void tileMetric(ReconcileContext ctx, String metric, String numerator, String denominator)
            throws java.sql.SQLException {
        ctx.db().update(ctx.sql("""
                INSERT INTO {s}.tile_metric (tile_idx, metric_id, value, status)
                WITH amounts AS (
                    SELECT tile_idx, sum(value ORDER BY zone_id) FILTER (WHERE metric_id = ?) AS numerator,
                           sum(value ORDER BY zone_id) FILTER (WHERE metric_id = ?) AS denominator
                    FROM {s}.allocation WHERE tile_idx IS NOT NULL AND metric_id IN (?, ?)
                    GROUP BY tile_idx
                ), at_area AS (
                    SELECT tile_idx, sum(area_m2 ORDER BY unit_id) / 1000000 AS km2
                    FROM {s}.fragment WHERE iso = 'AT' GROUP BY tile_idx
                ), values_by_tile AS (
                    SELECT t.idx, a.km2, t.idx IN (SELECT tile_idx FROM {s}.tile_country_share
                               WHERE iso <> 'undetermined') AS known,
                           CASE WHEN a.km2 IS NOT NULL THEN %s END AS value
                    FROM {s}.tile t LEFT JOIN amounts n ON n.tile_idx = t.idx
                    LEFT JOIN at_area a ON a.tile_idx = t.idx
                )
                SELECT idx, ?, value,
                       CASE WHEN value IS NOT NULL THEN NULL
                            WHEN km2 IS NOT NULL THEN 'missing'
                            WHEN known THEN 'not_reported' ELSE 'outside' END
                FROM values_by_tile
                """.formatted(denominator == null ? "n.numerator" : denominator.equals("area")
                        ? "n.numerator / nullif(a.km2, 0)" : "n.numerator / nullif(n.denominator, 0)")),
                numerator, denominator, numerator, denominator, metric);
    }
}
