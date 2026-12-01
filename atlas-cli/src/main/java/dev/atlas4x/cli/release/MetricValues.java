package dev.atlas4x.cli.release;

import java.util.Map;
import java.util.TreeMap;

/**
 * Per-tile values of one metric ({@code tiles/<metricId>.json}). Numeric metrics hold doubles, categorical metrics
 * hold category codes; {@code null} means "no value", with the reason in the sparse status map.
 */
public final class MetricValues {

    private final String metric;
    private final double[] numbers;
    private final String[] codes;
    private final boolean[] present;
    private final Map<Integer, String> status;

    private MetricValues(String metric, double[] numbers, String[] codes, boolean[] present,
            Map<Integer, String> status) {
        this.metric = metric;
        this.numbers = numbers;
        this.codes = codes;
        this.present = present;
        this.status = new TreeMap<>(status);
    }

    /** Numeric values; {@code present[i] == false} means null. */
    public static MetricValues numeric(String metric, double[] numbers, boolean[] present, Map<Integer, String> status) {
        return new MetricValues(metric, numbers.clone(), null, present.clone(), status);
    }

    /** Categorical codes; a null element means null. */
    public static MetricValues categorical(String metric, String[] codes, Map<Integer, String> status) {
        boolean[] present = new boolean[codes.length];
        for (int i = 0; i < codes.length; i++) {
            present[i] = codes[i] != null;
        }
        return new MetricValues(metric, null, codes.clone(), present, status);
    }

    public String metric() {
        return metric;
    }

    public int size() {
        return present.length;
    }

    public boolean categorical() {
        return codes != null;
    }

    public boolean isNull(int tile) {
        return !present[tile];
    }

    /** Numeric value of a non-null tile of a numeric metric. */
    public double number(int tile) {
        if (numbers == null) {
            throw new IllegalStateException(metric + " is categorical");
        }
        if (!present[tile]) {
            throw new IllegalStateException(metric + ": tile " + tile + " has no value");
        }
        return numbers[tile];
    }

    /** Category code of a tile of a categorical metric, or null. */
    public String code(int tile) {
        if (codes == null) {
            throw new IllegalStateException(metric + " is numeric");
        }
        return codes[tile];
    }

    /** Status code of a tile ({@code suppressed}, {@code not_reported}, {@code missing}, {@code outside}) or null. */
    public String status(int tile) {
        return status.get(tile);
    }

    /** The sparse status map, keyed by tile index (sorted). */
    public Map<Integer, String> statusMap() {
        return java.util.Collections.unmodifiableMap(status);
    }
}
