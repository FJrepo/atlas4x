package dev.atlas4x.core.stats;

import java.math.BigDecimal;
import java.math.MathContext;
import java.math.RoundingMode;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;

/**
 * Quantile class breaks rounded to "nice" numbers (two significant digits), as class lower bounds per
 * docs/release-format.md ({@code breaks[i] ≤ v < breaks[i+1]}).
 *
 * <ul>
 *   <li>{@code breaks[0]} is the minimum rounded down; the others are the quantiles {@code k/classes}
 *       ({@link Percentiles}, type 7) rounded half-up to two significant digits.</li>
 *   <li>Zero-inflated data (at least {@code 1/classes} of the values equal the minimum, for example glacier share):
 *       the minimum gets a class of its own, and the remaining {@code classes − 1} classes are quantiles of the values
 *       above it, starting with their minimum rounded down.</li>
 *   <li>Breaks that are not strictly increasing after rounding are dropped, so there may be fewer classes.</li>
 * </ul>
 */
public final class ClassBreaks {

    private static final MathContext TWO_DIGITS_HALF_UP = new MathContext(2, RoundingMode.HALF_UP);
    private static final MathContext TWO_DIGITS_FLOOR = new MathContext(2, RoundingMode.FLOOR);

    private ClassBreaks() {
    }

    public static double[] niceQuantiles(double[] values, int classes) {
        if (classes < 1) {
            throw new IllegalArgumentException("classes must be >= 1");
        }
        double[] v = Arrays.stream(values).filter(Double::isFinite).sorted().toArray();
        if (v.length == 0) {
            return new double[0];
        }
        double min = v[0];
        List<Double> out = new ArrayList<>();
        out.add(niceFloor(min));
        int atMin = 0;
        while (atMin < v.length && v[atMin] == min) {
            atMin++;
        }
        if (atMin == v.length || classes == 1) {
            return toArray(out);
        }
        if (atMin * (double) classes >= v.length) {
            double[] upper = Arrays.copyOfRange(v, atMin, v.length);
            add(out, niceFloor(upper[0]));
            for (int k = 1; k < classes - 1; k++) {
                add(out, nice(Percentiles.sorted(upper, k / (double) (classes - 1))));
            }
        } else {
            for (int k = 1; k < classes; k++) {
                add(out, nice(Percentiles.sorted(v, k / (double) classes)));
            }
        }
        return toArray(out);
    }

    /** Rounds half-up to two significant digits (0 stays 0). */
    public static double nice(double x) {
        if (x == 0 || !Double.isFinite(x)) {
            return x == 0 ? 0 : x;
        }
        return new BigDecimal(Double.toString(x)).round(TWO_DIGITS_HALF_UP).doubleValue();
    }

    /** Rounds towards −∞ to two significant digits (0 stays 0). */
    public static double niceFloor(double x) {
        if (x == 0 || !Double.isFinite(x)) {
            return x == 0 ? 0 : x;
        }
        return new BigDecimal(Double.toString(x)).round(TWO_DIGITS_FLOOR).doubleValue();
    }

    private static void add(List<Double> out, double b) {
        if (b > out.getLast()) {
            out.add(b);
        }
    }

    private static double[] toArray(List<Double> l) {
        return l.stream().mapToDouble(Double::doubleValue).toArray();
    }
}
