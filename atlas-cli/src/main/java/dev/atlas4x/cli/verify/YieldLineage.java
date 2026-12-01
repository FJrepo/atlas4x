package dev.atlas4x.cli.verify;

import dev.atlas4x.cli.common.Mappers;
import dev.atlas4x.cli.release.Release;
import dev.atlas4x.cli.release.UnescoFeature;
import dev.atlas4x.cli.rules.Ruleset;
import dev.atlas4x.cli.rules.YieldInputs;
import dev.atlas4x.cli.rules.YieldRule;
import dev.atlas4x.cli.stage.Db;
import java.io.IOException;
import java.math.BigDecimal;
import java.sql.SQLException;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import tools.jackson.databind.JsonNode;

/** Verifies every yield pip against the ruleset, the trace and the inputs shipped in the release. */
final class YieldLineage {

    private YieldLineage() {
    }

    static int check(Release rel, Ruleset ruleset, Db db, String schema) throws IOException, SQLException {
        Map<String, Map<Integer, YieldInputs.Input>> reconciled = new HashMap<>();
        if (db != null && db.tableExists(schema, "run")) {
            for (String input : ruleset.yields().values().stream().flatMap(rule -> rule.inputs().stream())
                    .distinct().toList()) {
                reconciled.put(input, YieldInputs.read(db, schema, input));
            }
        }
        int[] unesco = new int[rel.tileCount()];
        for (UnescoFeature feature : rel.unesco()) {
            unesco[feature.tile()]++;
        }
        int pips = 0;
        for (String name : YieldRule.NAMES) {
            pips += check(rel, ruleset.id(), name, ruleset.yields().get(name), unesco, reconciled);
        }
        return pips;
    }

    private static int check(Release rel, String rulesetId, String name, YieldRule rule, int[] unesco,
            Map<String, Map<Integer, YieldInputs.Input>> reconciled) throws IOException {
        String id = YieldRule.metric(name);
        String path = YieldRule.lineagePath(name);
        var metric = rel.metric(id);
        var pips = rel.values(id);
        require(metric != null && "rule".equals(metric.method()) && "pips".equals(metric.unit())
                && pips != null && !pips.categorical(), "invalid " + id + " catalogue or pip column");
        require(rel.manifest().files().containsKey(path), "missing lineage inventory entry " + path);
        var trace = Mappers.JSON.readTree(rel.dir().resolve(path));
        require(id.equals(trace.path("metric").asString())
                && (rulesetId + "/" + id).equals(trace.path("ruleId").asString())
                && rule.transform().name().equals(trace.path("transform").asString()), "invalid rule for " + id);
        var thresholds = trace.path("thresholds");
        require(thresholds.isArray() && thresholds.size() == rule.thresholds().size(), "invalid thresholds for " + id);
        for (int i = 0; i < thresholds.size(); i++) {
            require(thresholds.get(i).isNumber()
                    && thresholds.get(i).decimalValue().compareTo(rule.thresholds().get(i)) == 0,
                    "threshold " + (i + 1) + " differs from the ruleset for " + id);
        }
        var inputs = trace.path("inputs");
        require(inputs.isArray() && inputs.size() == rule.inputs().size(), "invalid inputs for " + id);
        var scores = column(trace, "score", rel.tileCount(), id);
        List<JsonNode> columns = new ArrayList<>();
        List<String[]> inputStatuses = new ArrayList<>();
        for (int i = 0; i < inputs.size(); i++) {
            String input = rule.inputs().get(i);
            var descriptor = inputs.get(i);
            String source = YieldRule.path(input);
            boolean available = rel.manifest().files().containsKey(source);
            var factFile = descriptor.path("factFile");
            require(available ? source.equals(factFile.asString()) : factFile.isMissingNode(),
                    "invalid factFile for " + id + " / " + input);
            require(input.equals(descriptor.path("metric").asString())
                    && YieldRule.inputMethod(input).equals(descriptor.path("method").asString())
                    && YieldRule.inputUnit(input).equals(descriptor.path("unit").asString()),
                    "invalid input metadata for " + id + " / " + input);
            var values = column(descriptor, "values", rel.tileCount(), input);
            inputStatuses.add(checkInput(rel, input, values, unesco, available, reconciled.get(input)));
            columns.add(values);
        }

        int total = 0;
        for (int tile = 0; tile < rel.tileCount(); tile++) {
            List<BigDecimal> values = new ArrayList<>(columns.size());
            for (var col : columns) {
                var value = col.get(tile);
                values.add(value.isNull() ? null : value.decimalValue());
            }
            var expected = rule.score(values);
            var score = scores.get(tile);
            if (expected == null) {
                int index = tile;
                String status = YieldInputs.missingStatus(inputStatuses.stream().map(s -> s[index]).toList());
                require(score.isNull() && pips.isNull(tile) && status.equals(pips.status(tile)),
                        id + " needs null score and pips with status " + status + " at tile " + rel.hex(tile).key());
            } else {
                int earned = rule.pips(expected);
                require(score.isNumber() && score.decimalValue().compareTo(expected) == 0 && !pips.isNull(tile)
                        && pips.number(tile) == earned && pips.status(tile) == null,
                        id + " score or pips differ from the inputs at tile " + tile);
                total += earned;
            }
        }
        return total;
    }

    private static String[] checkInput(Release rel, String input, JsonNode values, int[] unesco, boolean available,
            Map<Integer, YieldInputs.Input> reconciled) {
        var facts = rel.values(YieldRule.sourceMetric(input));
        boolean components = YieldRule.UNESCO_COUNT.equals(input);
        require(!available || components || facts != null && !facts.categorical(), "missing numeric facts for " + input);
        String[] statuses = new String[rel.tileCount()];
        for (int tile = 0; tile < rel.tileCount(); tile++) {
            var value = values.get(tile);
            statuses[tile] = !available ? YieldInputs.UNAVAILABLE.status() : components ? null : facts.status(tile);
            boolean valid;
            if (!available || !components && facts.isNull(tile)) {
                valid = value.isNull();
            } else {
                valid = value.isNumber() && value.decimalValue().signum() >= 0
                        && (components ? value.asDouble() == unesco[tile]
                                : YieldRule.TERTIARY_COUNT.equals(input) || value.asDouble() == facts.number(tile));
            }
            require(valid, input + " trace does not match fact coverage or value at tile " + rel.hex(tile).key());
            if (reconciled != null) {
                var expected = reconciled.getOrDefault(tile, YieldInputs.UNAVAILABLE);
                boolean matches = expected.value() == null ? value.isNull()
                        : value.isNumber() && value.decimalValue().compareTo(expected.value()) == 0;
                require(matches && Objects.equals(expected.status(), statuses[tile]),
                        input + " trace differs from reconciled facts at tile " + rel.hex(tile).key()
                                + ": expected " + expected.value() + "/" + expected.status());
            }
        }
        return statuses;
    }

    private static JsonNode column(JsonNode parent, String field, int tiles, String id) {
        var values = parent.path(field);
        require(values.isArray() && values.size() == tiles, "misaligned " + id + "." + field);
        return values;
    }

    private static void require(boolean condition, String message) {
        if (!condition) {
            throw new IllegalArgumentException(message);
        }
    }
}
