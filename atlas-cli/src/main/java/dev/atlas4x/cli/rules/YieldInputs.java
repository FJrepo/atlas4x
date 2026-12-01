package dev.atlas4x.cli.rules;

import dev.atlas4x.cli.facts.MetricCatalog;
import dev.atlas4x.cli.stage.Db;
import dev.atlas4x.core.stats.Rounding;
import java.math.BigDecimal;
import java.sql.SQLException;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/** Reads yield operands from reconciled facts at the precision used in a release. */
public final class YieldInputs {

    public record Input(BigDecimal value, String status) {
    }

    public static final Input UNAVAILABLE = new Input(null, "not_reported");
    private static final List<String> STATUSES = List.of("suppressed", "missing", "not_reported", "outside");

    private YieldInputs() {
    }

    /** Returns the documented reason in derivation precedence when the score is unavailable. */
    public static String missingStatus(List<String> statuses) {
        return STATUSES.stream().filter(statuses::contains).findFirst().orElse("missing");
    }

    /** Within a reporting country, an unavailable tile input counts as missing for the municipal total. */
    public static String municipalMissingStatus(List<String> statuses) {
        return missingStatus(statuses.stream().map(s -> "not_reported".equals(s) ? "missing" : s).toList());
    }

    public static Map<Integer, Input> read(Db db, String schema, String id) throws SQLException {
        if (YieldRule.UNESCO_COUNT.equals(id)) {
            if (!db.tableExists(schema, "unesco_feature")) {
                return Map.of();
            }
            Map<Integer, Input> counts = new HashMap<>();
            for (var row : db.query("""
                    SELECT t.idx AS tile_idx, count(u.id) AS value
                    FROM %1$s.tile t LEFT JOIN %1$s.unesco_feature u ON u.tile_idx = t.idx GROUP BY t.idx
                    """.formatted(schema))) {
                counts.put((Integer) row.get("tile_idx"), new Input(BigDecimal.valueOf((Long) row.get("value")), null));
            }
            return counts;
        }
        boolean tertiaryCount = YieldRule.TERTIARY_COUNT.equals(id);
        var metric = MetricCatalog.metric(YieldRule.sourceMetric(id));
        String query = tertiaryCount ? """
                SELECT t.tile_idx, CASE WHEN t.value IS NOT NULL THEN counts.value END AS value, t.status
                FROM %1$s.tile_metric t LEFT JOIN (
                    SELECT tile_idx, sum(value ORDER BY zone_id) AS value
                    FROM %1$s.allocation WHERE metric_id = '%2$s' AND tile_idx IS NOT NULL GROUP BY tile_idx
                ) counts USING (tile_idx)
                WHERE t.metric_id = ?
                """.formatted(schema, YieldRule.TERTIARY_COUNT)
                : "SELECT tile_idx, value, status FROM " + schema + ".tile_metric WHERE metric_id = ?";
        Map<Integer, Input> inputs = new HashMap<>();
        for (var row : db.query(query, metric.id())) {
            String status = (String) row.get("status");
            BigDecimal value = status == null && row.get("value") instanceof Number n
                    ? Rounding.roundPositive(n.doubleValue(), tertiaryCount ? 1 : metric.decimals()) : null;
            inputs.put((Integer) row.get("tile_idx"), new Input(value, status));
        }
        return inputs;
    }
}
