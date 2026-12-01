package dev.atlas4x.cli.publish;

import dev.atlas4x.cli.common.InputLineage;
import dev.atlas4x.cli.common.Mappers;
import dev.atlas4x.cli.facts.MetricCatalog;
import dev.atlas4x.cli.publish.explorer.ExplorerWriter;
import dev.atlas4x.cli.rules.Ruleset;
import dev.atlas4x.cli.rules.YieldRule;
import dev.atlas4x.cli.stage.Db;
import java.io.IOException;
import java.sql.SQLException;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

final class YieldData {

    private YieldData() {
    }

    static void write(Db db, String schema, Ruleset ruleset, int tiles, InputLineage lineage,
            Set<String> inventory, List<Map<String, Object>> catalogue, ExplorerWriter.Output out)
            throws SQLException, IOException {
        if (ruleset.yields().isEmpty()) {
            return;
        }
        for (String name : YieldRule.NAMES) {
            YieldRule rule = ruleset.yields().get(name);
            String metric = YieldRule.metric(name);
            var rows = db.query("""
                    SELECT tile_idx, pips, status, score, input_values FROM %s.derived_yield
                    WHERE ruleset_id = ? AND metric_id = ? ORDER BY tile_idx
                    """.formatted(schema), ruleset.id(), metric);
            if (rows.size() != tiles) {
                throw new IllegalStateException(metric + " needs " + tiles + " derived rows, got " + rows.size());
            }
            List<Object> pips = new ArrayList<>();
            List<Object> scores = new ArrayList<>();
            List<List<Object>> inputs = rule.inputs().stream().<List<Object>>map(id -> new ArrayList<>()).toList();
            Map<String, Object> statuses = new LinkedHashMap<>();
            for (var row : rows) {
                int tile = (Integer) row.get("tile_idx");
                var values = Mappers.JSON.readTree((String) row.get("input_values"));
                if (tile != pips.size() || !values.isArray() || values.size() != inputs.size()) {
                    throw new IllegalStateException("misaligned " + metric + " derive row at " + tile);
                }
                pips.add(row.get("pips"));
                scores.add(row.get("score"));
                if (row.get("status") != null) {
                    statuses.put(Integer.toString(tile), row.get("status"));
                }
                for (int i = 0; i < inputs.size(); i++) {
                    var value = values.get(i);
                    inputs.get(i).add(value.isNull() ? null : value.decimalValue());
                }
            }
            Map<String, Object> tileFile = object("metric", metric, "values", pips);
            if (!statuses.isEmpty()) {
                tileFile.put("status", statuses);
            }
            out.write("tiles/" + metric + ".json", tileFile);

            String ruleId = ruleset.id() + "/" + metric;
            List<Map<String, Object>> inputColumns = new ArrayList<>();
            for (int i = 0; i < inputs.size(); i++) {
                String id = rule.inputs().get(i);
                String path = YieldRule.path(id);
                var descriptor = object("metric", id);
                if (inventory.contains(path)) {
                    descriptor.put("factFile", path);
                }
                descriptor.putAll(object("method", YieldRule.inputMethod(id), "unit", YieldRule.inputUnit(id),
                        "values", inputs.get(i)));
                inputColumns.add(descriptor);
            }
            out.write(YieldRule.lineagePath(name), object("metric", metric, "ruleId", ruleId,
                    "transform", rule.transform().name(), "thresholds", rule.thresholds(),
                    "inputs", inputColumns, "score", scores));

            List<String> periods = rule.inputs().stream()
                    .map(id -> YieldRule.UNESCO_COUNT.equals(id) ? "Wikidata snapshot"
                            : MetricCatalog.metric(YieldRule.sourceMetric(id)).referencePeriod())
                    .distinct().toList();
            String postfix = " (" + ruleId + " · " + String.join(", ", rule.inputs()) + ")";
            catalogue.add(object("id", metric, "label", label(rule.label()), "unit", "pips",
                    "kind", "extensive", "comparability", comparability(rule), "method", "rule",
                    "methodText", Publisher.label(rule.description().get("de") + postfix,
                            rule.description().get("en") + postfix),
                    "referencePeriod", String.join("; ", periods), "sources", rule.sources(lineage),
                    "scale", object("type", "linear", "breaks",
                            java.util.stream.IntStream.rangeClosed(0, rule.thresholds().size()).boxed().toList())));
        }
    }

    private static String comparability(YieldRule rule) {
        return rule.inputs().stream().allMatch(id -> !YieldRule.UNESCO_COUNT.equals(id)
                && "EU".equals(MetricCatalog.metric(YieldRule.sourceMetric(id)).comparability())) ? "EU" : "NATIONAL";
    }

    private static Map<String, Object> label(Map<String, String> label) {
        return Publisher.label(label.get("de"), label.get("en"));
    }

    private static Map<String, Object> object(Object... pairs) {
        Map<String, Object> result = new LinkedHashMap<>();
        for (int i = 0; i < pairs.length; i += 2) {
            result.put((String) pairs[i], pairs[i + 1]);
        }
        return result;
    }
}
