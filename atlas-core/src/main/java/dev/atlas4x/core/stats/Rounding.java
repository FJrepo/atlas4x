package dev.atlas4x.core.stats;

import java.math.BigDecimal;
import java.math.RoundingMode;
import java.util.Arrays;
import java.util.Comparator;

/** Deterministic decimal rounding for release files. */
public final class Rounding {

    private Rounding() {
    }

    /** Half-up rounding to {@code decimals} places, via the shortest decimal representation of {@code v}. */
    public static BigDecimal round(double v, int decimals) {
        return decimal(v).setScale(decimals, RoundingMode.HALF_UP);
    }

    private static BigDecimal decimal(double v) {
        if (!Double.isFinite(v)) {
            throw new IllegalArgumentException("not finite: " + v);
        }
        return BigDecimal.valueOf(v);
    }

    /**
     * Like {@link #round}, but a non-zero value never rounds to zero: a value whose half-up rounding is 0 is published
     * as the smallest representable step {@code ±10^-decimals} with its own sign (0.04 persons → 0.1 persons at one
     * decimal). An exact 0 stays 0. A published 0 is therefore always a real zero (release-format.md, rounding rule).
     */
    public static BigDecimal roundPositive(double v, int decimals) {
        return roundPositive(decimal(v), decimals);
    }

    private static BigDecimal roundPositive(BigDecimal v, int decimals) {
        BigDecimal b = v.setScale(decimals, RoundingMode.HALF_UP);
        if (b.signum() == 0 && v.signum() != 0) {
            return BigDecimal.valueOf(v.signum(), decimals);
        }
        return b;
    }

    /** {@link #roundPositive} in units of {@code 10^-decimals}. */
    public static long roundPositiveUnits(double v, int decimals) {
        return roundPositive(v, decimals).unscaledValue().longValueExact();
    }

    /**
     * Apportions a rounded total over non-negative parts that sum (before rounding) to about that total, in groups with
     * a precedence order, so that the rounded parts sum exactly to {@code totalUnits}:
     *
     * <ol>
     *   <li>every group gets {@link #roundPositive} of its own sum (in units), independent of the other groups;</li>
     *   <li>if the group amounts do not sum to {@code totalUnits}, the difference is settled on the groups of lowest
     *       precedence first (missing units go to the last positive group; excess units are taken from the last groups first,
     *       never below 0), so the first group's amount never depends on the groups after it;</li>
     *   <li>within a group, the parts get the group amount by largest remainder (lower index first on ties); a
     *       positive part gets at least one unit when the group has enough. If units are scarce, the largest positive
     *       parts get one unit each (lower index first on ties), and the remaining parts get zero.</li>
     * </ol>
     *
     * With {@code totalUnits} null there is no tile total to match (e.g. a tile published without value): every group
     * keeps step 1 and is apportioned within itself.
     *
     * @param parts non-negative, finite
     * @param group precedence rank of each part's group (smaller = earlier), same length as {@code parts}
     * @return the rounded parts in units of {@code 10^-decimals}
     */
    public static long[] apportion(Long totalUnits, double[] parts, int[] group, int decimals) {
        if (group.length != parts.length) {
            throw new IllegalArgumentException("parts and group differ in length");
        }
        java.util.TreeMap<Integer, java.util.List<Integer>> members = new java.util.TreeMap<>();
        for (int i = 0; i < parts.length; i++) {
            if (!(parts[i] >= 0) || Double.isInfinite(parts[i])) {
                throw new IllegalArgumentException("part " + i + " is not finite and non-negative: " + parts[i]);
            }
            members.computeIfAbsent(group[i], k -> new java.util.ArrayList<>()).add(i);
        }
        int g = members.size();
        int[] ranks = members.keySet().stream().mapToInt(Integer::intValue).toArray();
        long[] groupUnits = new long[g];
        long sum = 0;
        int lastPositive = -1;
        for (int k = 0; k < g; k++) {
            BigDecimal s = BigDecimal.ZERO;
            for (int i : members.get(ranks[k])) {
                s = s.add(BigDecimal.valueOf(parts[i]));
            }
            groupUnits[k] = roundPositive(s, decimals).unscaledValue().longValueExact();
            sum += groupUnits[k];
            if (s.signum() > 0) {
                lastPositive = k;
            }
        }
        if (totalUnits != null) {
            long diff = totalUnits - sum;
            if (diff > 0) {
                if (lastPositive < 0) {
                    throw new IllegalArgumentException("cannot apportion a positive total without positive parts");
                }
                groupUnits[lastPositive] += diff;
            }
            for (int k = g - 1; k >= 0 && diff < 0; k--) {
                long cut = Math.min(groupUnits[k], -diff);
                groupUnits[k] -= cut;
                diff += cut;
            }
            if (diff < 0) {
                throw new IllegalArgumentException("negative total " + totalUnits);
            }
        }
        long[] out = new long[parts.length];
        for (int k = 0; k < g; k++) {
            java.util.List<Integer> idx = members.get(ranks[k]);
            double[] v = new double[idx.size()];
            for (int j = 0; j < v.length; j++) {
                v[j] = parts[idx.get(j)];
            }
            long[] u = toUnits(v, groupUnits[k], decimals);
            for (int j = 0; j < v.length; j++) {
                out[idx.get(j)] = u[j];
            }
        }
        return out;
    }

    /**
     * Largest remainder of {@code values} (scaled to units) to exactly {@code target} units: floors, then missing
     * units to the largest remainders (positive parts still at 0 first), excess units off the smallest remainders
     * (parts above one unit first); finally positive parts at 0 take one unit from the largest part above one unit.
     * When there are fewer units than positive parts, the largest parts get one each.
     */
    static long[] toUnits(double[] values, long target, int decimals) {
        int n = values.length;
        BigDecimal scale = BigDecimal.TEN.pow(decimals);
        long[] units = new long[n];
        BigDecimal[] rem = new BigDecimal[n];
        long floorSum = 0;
        for (int i = 0; i < n; i++) {
            BigDecimal x = BigDecimal.valueOf(values[i]).multiply(scale);
            BigDecimal fl = x.setScale(0, RoundingMode.FLOOR);
            units[i] = fl.longValueExact();
            rem[i] = x.subtract(fl);
            floorSum += units[i];
        }
        if (target == 0) {
            return new long[n];
        }
        Integer[] positive = java.util.stream.IntStream.range(0, n)
                .filter(i -> values[i] > 0).boxed().toArray(Integer[]::new);
        if (target < positive.length) {
            Arrays.sort(positive, Comparator.<Integer>comparingDouble(i -> values[i]).reversed()
                    .thenComparing(Comparator.naturalOrder()));
            Arrays.fill(units, 0);
            for (int i = 0; i < target; i++) {
                units[positive[i]] = 1;
            }
            return units;
        }
        long diff = target - floorSum;
        Integer[] order = new Integer[n];
        for (int i = 0; i < n; i++) {
            order[i] = i;
        }
        if (diff > 0) {
            // positive parts still at 0 first, then by remainder (descending), then index
            Arrays.sort(positive, Comparator.<Integer>comparingInt(i -> units[i] == 0 ? 0 : 1)
                    .thenComparing(Comparator.<Integer, BigDecimal>comparing(i -> rem[i]).reversed())
                    .thenComparing(Comparator.naturalOrder()));
            for (int k = 0; diff > 0; k = (k + 1) % positive.length) {
                units[positive[k]]++;
                diff--;
            }
        } else if (diff < 0) {
            // parts above one unit first (they stay positive), then by remainder (ascending), then the last index
            Arrays.sort(order, Comparator.<Integer>comparingInt(i -> units[i] > 1 ? 0 : 1)
                    .thenComparing(i -> rem[i]).thenComparing(Comparator.<Integer>reverseOrder()));
            while (diff < 0) {
                boolean cut = false;
                for (int k = 0; k < n && diff < 0; k++) {
                    if (units[order[k]] > 0) {
                        units[order[k]]--;
                        diff++;
                        cut = true;
                    }
                }
                if (!cut) {
                    throw new IllegalArgumentException("cannot apportion a negative target " + target);
                }
            }
        }
        // a positive part with 0 units takes one from the largest part above one unit (lowest index on ties)
        for (int i = 0; i < n; i++) {
            if (units[i] == 0 && values[i] > 0) {
                int donor = -1;
                for (int j = 0; j < n; j++) {
                    if (units[j] > 1 && (donor < 0 || units[j] > units[donor])) {
                        donor = j;
                    }
                }
                if (donor < 0) {
                    break;
                }
                units[donor]--;
                units[i]++;
            }
        }
        return units;
    }

    /**
     * Rounding of non-negative shares that sum to at most 1, in precedence order: every value is rounded with
     * {@link #roundPositive} on
     * its own; if the rounded values then sum to more than 1, the excess units are taken from the last values first.
     * Unlike {@link #largestRemainder}, the rounded value of an entry never depends on the entries after it, so the
     * first entry is always {@code roundPositive(values[0], decimals)} whatever else the list holds.
     *
     * @return the rounded values as integers in units of {@code 10^-decimals}
     */
    public static long[] precedence(double[] values, int decimals) {
        long one = BigDecimal.TEN.pow(decimals).longValueExact();
        long[] units = new long[values.length];
        long sum = 0;
        for (int i = 0; i < values.length; i++) {
            if (!(values[i] >= 0) || Double.isInfinite(values[i])) {
                throw new IllegalArgumentException("value " + i + " is not finite and non-negative: " + values[i]);
            }
            units[i] = roundPositiveUnits(values[i], decimals);
            sum += units[i];
        }
        for (int i = values.length - 1; i >= 0 && sum > one; i--) {
            long cut = Math.min(units[i], sum - one);
            units[i] -= cut;
            sum -= cut;
        }
        return units;
    }

    /**
     * Largest-remainder (Hamilton) rounding of non-negative values to {@code decimals} places: every value is rounded
     * down and apportioned to exactly {@code round(Σ values)} by {@link #toUnits}. Positive parts receive at least
     * one unit when the rounded sum permits it, so shares can retain small contributors without exceeding the sum.
     *
     * @return the rounded values as integers in units of {@code 10^-decimals}
     */
    public static long[] largestRemainder(double[] values, int decimals) {
        BigDecimal scale = BigDecimal.TEN.pow(decimals);
        BigDecimal exactSum = BigDecimal.ZERO;
        for (int i = 0; i < values.length; i++) {
            if (!(values[i] >= 0) || Double.isInfinite(values[i])) {
                throw new IllegalArgumentException("value " + i + " is not finite and non-negative: " + values[i]);
            }
            exactSum = exactSum.add(BigDecimal.valueOf(values[i]).multiply(scale));
        }
        return toUnits(values, exactSum.setScale(0, RoundingMode.HALF_UP).longValueExact(), decimals);
    }
}
