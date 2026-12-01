package dev.atlas4x.core.stats;

/**
 * Proportional allocation of an extensive total (a count, money) over weights, conserving the total.
 *
 * <p>{@code value[i] = total · w[i] / Σw}. The floating-point residual {@code total − Σ value} is added to the entry
 * with the largest weight (first one on ties), so the sum of the result equals {@code total} up to the rounding of
 * that final addition. When all weights are zero (or there are none) the fallback weights are used; when they are
 * zero too, nothing is allocated ({@link Result#ok()} is false).
 */
public final class Allocation {

    private Allocation() {
    }

    /** Allocated values, whether the fallback weights were used, and whether anything could be allocated. */
    public record Result(double[] values, boolean usedFallback, boolean ok) {
    }

    /**
     * Allocates {@code total} by {@code weights}, or by {@code fallback} if the weights sum to zero.
     *
     * @param weights non-negative, finite
     * @param fallback non-negative, finite, same length as {@code weights}; may be null (no fallback)
     */
    public static Result allocate(double total, double[] weights, double[] fallback) {
        if (fallback != null && fallback.length != weights.length) {
            throw new IllegalArgumentException("weights and fallback differ in length");
        }
        double[] v = proportional(total, weights);
        if (v != null) {
            return new Result(v, false, true);
        }
        if (fallback != null) {
            v = proportional(total, fallback);
            if (v != null) {
                return new Result(v, true, true);
            }
        }
        return new Result(new double[weights.length], fallback != null, false);
    }

    /** {@code total · w[i] / Σw} with the residual on the largest weight; null if {@code Σw = 0}. */
    public static double[] proportional(double total, double[] weights) {
        double sum = 0;
        int largest = -1;
        for (int i = 0; i < weights.length; i++) {
            double w = weights[i];
            if (!(w >= 0) || Double.isInfinite(w)) {
                throw new IllegalArgumentException("weight " + i + " is not a finite non-negative number: " + w);
            }
            sum += w;
            if (largest < 0 || w > weights[largest]) {
                largest = i;
            }
        }
        if (sum <= 0) {
            return null;
        }
        double[] v = new double[weights.length];
        double allocated = 0;
        for (int i = 0; i < weights.length; i++) {
            v[i] = total * (weights[i] / sum);
            allocated += v[i];
        }
        v[largest] += total - allocated;
        return v;
    }
}
