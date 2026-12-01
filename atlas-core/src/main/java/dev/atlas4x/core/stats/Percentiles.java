package dev.atlas4x.core.stats;

/**
 * Percentiles of sorted samples with linear interpolation between closest ranks (Hyndman and Fan type 7, the default
 * of R and NumPy): {@code h = (n − 1)·p}, {@code v = x[⌊h⌋] + (h − ⌊h⌋)·(x[⌊h⌋+1] − x[⌊h⌋])}.
 */
public final class Percentiles {

    private Percentiles() {
    }

    /** Percentile {@code p ∈ [0, 1]} of the first {@code n} values of an ascending array; NaN if {@code n == 0}. */
    public static double sorted(float[] ascending, int n, double p) {
        check(p);
        if (n <= 0) {
            return Double.NaN;
        }
        double h = (n - 1) * p;
        int lo = (int) Math.floor(h);
        if (lo >= n - 1) {
            return ascending[n - 1];
        }
        double f = h - lo;
        return ascending[lo] + f * ((double) ascending[lo + 1] - ascending[lo]);
    }

    /** Percentile of an ascending double array (same definition); NaN if empty. */
    public static double sorted(double[] ascending, double p) {
        check(p);
        int n = ascending.length;
        if (n == 0) {
            return Double.NaN;
        }
        double h = (n - 1) * p;
        int lo = (int) Math.floor(h);
        if (lo >= n - 1) {
            return ascending[n - 1];
        }
        double f = h - lo;
        return ascending[lo] + f * (ascending[lo + 1] - ascending[lo]);
    }

    private static void check(double p) {
        if (!(p >= 0 && p <= 1)) {
            throw new IllegalArgumentException("p must be in [0, 1]: " + p);
        }
    }
}
