package dev.atlas4x.cli.rules;

import dev.atlas4x.cli.common.InputLineage;
import dev.atlas4x.cli.facts.MetricCatalog;
import dev.atlas4x.cli.release.UnescoFeature;
import java.math.BigDecimal;
import java.util.List;
import java.util.Map;

/** One yield's inputs, transformation and inclusive pip thresholds. */
public record YieldRule(Map<String, String> label, Transform transform, List<String> inputs,
        List<BigDecimal> thresholds, Map<String, String> description) {

    public static final String TERTIARY_COUNT = "education.tertiary.estimated";
    public static final String UNESCO_COUNT = "heritage.unesco.components";
    public static final List<String> NAMES = List.of("food", "production", "gold", "science", "culture", "tourism");

    public enum Transform {
        OPEN_GENTLE_SHARE, IDENTITY, SUM
    }

    public YieldRule {
        Ruleset.label(label, "yield label");
        Ruleset.label(description, "yield description");
        if (thresholds == null || thresholds.isEmpty() || thresholds.size() > 5) {
            throw new IllegalArgumentException("a yield needs 1–5 thresholds");
        }
        BigDecimal previous = BigDecimal.ZERO;
        for (BigDecimal threshold : thresholds) {
            if (threshold == null || threshold.compareTo(previous) <= 0 || !Double.isFinite(threshold.doubleValue())) {
                throw new IllegalArgumentException("yield thresholds must be finite, positive and strictly increasing");
            }
            previous = threshold;
        }
        if (inputs == null || transform == null || inputs.stream().distinct().count() != inputs.size()
                || switch (transform) {
                    case OPEN_GENTLE_SHARE -> !inputs.equals(List.of("slope.share.lt5", "lowland.share",
                            "forest.share", "built.share", "water.share", "glacier.share"));
                    case IDENTITY -> inputs.size() != 1;
                    case SUM -> inputs.size() < 2;
                }) {
            throw new IllegalArgumentException("invalid yield inputs for " + transform + ": " + inputs);
        }
        inputs.forEach(YieldRule::path);
        label = Map.copyOf(label);
        description = Map.copyOf(description);
        inputs = List.copyOf(inputs);
        thresholds = List.copyOf(thresholds);
    }

    public static String metric(String name) {
        return "yield." + name;
    }

    public static String lineagePath(String name) {
        return "yields/" + name + ".json";
    }

    public static String sourceMetric(String id) {
        return TERTIARY_COUNT.equals(id) ? "education.tertiary" : id;
    }

    public static String path(String id) {
        return UNESCO_COUNT.equals(id) ? UnescoFeature.FILE
                : "tiles/" + MetricCatalog.metric(sourceMetric(id)).id() + ".json";
    }

    public static String inputMethod(String id) {
        return UNESCO_COUNT.equals(id) ? "measured" : MetricCatalog.metric(sourceMetric(id)).method();
    }

    public static String inputUnit(String id) {
        return switch (id) {
            case UNESCO_COUNT -> "components";
            case TERTIARY_COUNT -> "persons";
            default -> MetricCatalog.metric(id).unit();
        };
    }

    public List<String> sources(InputLineage lineage) {
        return inputs.stream().map(YieldRule::path).filter(lineage.layers()::containsKey)
                .flatMap(path -> lineage.sourcesFor(path).stream()).distinct().sorted().toList();
    }

    public BigDecimal score(List<BigDecimal> values) {
        if (values.stream().anyMatch(java.util.Objects::isNull)) {
            return null;
        }
        return switch (transform) {
            case IDENTITY -> values.getFirst();
            case SUM -> sum(values);
            case OPEN_GENTLE_SHARE -> values.get(0).max(values.get(1)).multiply(BigDecimal.ONE
                    .subtract(sum(values.subList(2, values.size()))).max(BigDecimal.ZERO));
        };
    }

    public int pips(BigDecimal score) {
        int pips = 0;
        for (BigDecimal threshold : thresholds) {
            if (score.compareTo(threshold) < 0) {
                break;
            }
            pips++;
        }
        return pips;
    }

    private static BigDecimal sum(List<BigDecimal> values) {
        return values.stream().reduce(BigDecimal.ZERO, BigDecimal::add);
    }
}
