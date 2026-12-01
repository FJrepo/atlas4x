package dev.atlas4x.core.stats;

import static org.junit.jupiter.api.Assertions.assertArrayEquals;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.Arrays;
import java.util.Random;
import org.junit.jupiter.api.Test;

class StatsTest {

    @Test
    void allocationConservesTheTotal() {
        Random rnd = new Random(42);
        for (int round = 0; round < 200; round++) {
            double[] w = new double[1 + rnd.nextInt(50)];
            for (int i = 0; i < w.length; i++) {
                w[i] = rnd.nextDouble() < 0.2 ? 0 : rnd.nextDouble() * 1e4;
            }
            double total = rnd.nextDouble() * 1e6;
            Allocation.Result r = Allocation.allocate(total, w, null);
            if (Arrays.stream(w).sum() == 0) {
                assertFalse(r.ok());
                continue;
            }
            assertTrue(r.ok());
            double sum = Arrays.stream(r.values()).sum();
            assertEquals(total, sum, 1e-9 * total);
            for (int i = 0; i < w.length; i++) {
                if (w[i] == 0) {
                    assertEquals(0, r.values()[i]);
                }
            }
        }
    }

    @Test
    void allocationFallsBackWhenWeightsAreZero() {
        Allocation.Result r = Allocation.allocate(100, new double[] {0, 0}, new double[] {1, 3});
        assertTrue(r.ok());
        assertTrue(r.usedFallback());
        assertArrayEquals(new double[] {25, 75}, r.values(), 1e-12);
        assertFalse(Allocation.allocate(100, new double[] {0}, new double[] {0}).ok());
        assertFalse(Allocation.allocate(100, new double[0], null).ok());
    }

    @Test
    void percentilesInterpolateLinearly() {
        float[] x = {1, 2, 3, 4, 5};
        assertEquals(1, Percentiles.sorted(x, 5, 0));
        assertEquals(5, Percentiles.sorted(x, 5, 1));
        assertEquals(3, Percentiles.sorted(x, 5, 0.5));
        assertEquals(1.4, Percentiles.sorted(x, 5, 0.1), 1e-12);
        assertEquals(4.6, Percentiles.sorted(x, 5, 0.9), 1e-12);
        assertEquals(7, Percentiles.sorted(new float[] {7}, 1, 0.3));
        assertTrue(Double.isNaN(Percentiles.sorted(new float[0], 0, 0.5)));
        assertEquals(2.5, Percentiles.sorted(new double[] {1, 2, 3, 4}, 0.5), 1e-12);
    }

    @Test
    void niceNumbers() {
        assertEquals(1200, ClassBreaks.nice(1234));
        assertEquals(1300, ClassBreaks.nice(1250));
        assertEquals(0.057, ClassBreaks.nice(0.0567));
        assertEquals(1200, ClassBreaks.niceFloor(1299));
        assertEquals(-1300, ClassBreaks.niceFloor(-1234));
        assertEquals(0, ClassBreaks.nice(0));
    }

    @Test
    void quantileBreaksAreStrictlyIncreasing() {
        double[] v = new double[600];
        for (int i = 0; i < v.length; i++) {
            v[i] = 400 + i * 4.1;
        }
        double[] b = ClassBreaks.niceQuantiles(v, 6);
        assertEquals(6, b.length);
        assertEquals(400, b[0]);
        for (int i = 1; i < b.length; i++) {
            assertTrue(b[i] > b[i - 1]);
        }
    }

    @Test
    void zeroInflatedDataGetAZeroClass() {
        double[] v = new double[100];
        for (int i = 50; i < 100; i++) {
            v[i] = (i - 49) / 100.0;
        }
        double[] b = ClassBreaks.niceQuantiles(v, 6);
        assertEquals(0, b[0]);
        assertEquals(0.01, b[1]);
        assertEquals(6, b.length);
        assertArrayEquals(new double[] {5}, ClassBreaks.niceQuantiles(new double[] {5, 5, 5}, 6));
        assertArrayEquals(new double[0], ClassBreaks.niceQuantiles(new double[] {Double.NaN}, 6));
    }

    @Test
    void largestRemainderKeepsTheSum() {
        long[] u = Rounding.largestRemainder(new double[] {1 / 3.0, 1 / 3.0, 1 / 3.0}, 4);
        assertArrayEquals(new long[] {3334, 3333, 3333}, u);
        Random rnd = new Random(7);
        for (int round = 0; round < 200; round++) {
            double[] s = new double[1 + rnd.nextInt(6)];
            double sum = 0;
            for (int i = 0; i < s.length; i++) {
                s[i] = rnd.nextDouble();
                sum += s[i];
            }
            for (int i = 0; i < s.length; i++) {
                s[i] /= sum;
            }
            long total = Arrays.stream(Rounding.largestRemainder(s, 4)).sum();
            assertTrue(total <= 10000, "sum " + total);
        }
    }

    @Test
    void roundingIsHalfUpOnTheShortestDecimal() {
        assertEquals("0.3", Rounding.round(0.25, 1).toPlainString());
        assertEquals("2.68", Rounding.round(2.675, 2).toPlainString());
        assertEquals("0.0", Rounding.round(-0.01, 1).toPlainString());
    }

    @Test
    void precedenceRoundingKeepsTheFirstValueIndependentOfTheOthers() {
        // largest remainder gives the spare unit to the larger remainder (CH): AT would depend on CH
        double[] atCh = {0.62346, 0.37647};
        assertArrayEquals(new long[] {6234, 3765}, Rounding.largestRemainder(atCh, 4));
        assertArrayEquals(new long[] {6235, 3765}, Rounding.precedence(atCh, 4));
        assertArrayEquals(new long[] {6235}, Rounding.precedence(new double[] {0.62346}, 4));
        // the sum stays ≤ 1: the excess is taken from the last entries
        assertArrayEquals(new long[] {5000, 5000, 0}, Rounding.precedence(new double[] {0.49996, 0.49995, 0.00005},
                4));
        assertArrayEquals(new long[] {10000, 0}, Rounding.precedence(new double[] {1.0, 0.00004}, 4));
        Random rnd = new Random(7);
        for (int round = 0; round < 500; round++) {
            double[] s = new double[1 + rnd.nextInt(4)];
            double left = 1;
            for (int i = 0; i < s.length; i++) {
                s[i] = rnd.nextDouble() * left;
                left -= s[i];
            }
            long[] u = Rounding.precedence(s, 4);
            assertTrue(Arrays.stream(u).sum() <= 10000);
            assertEquals(Rounding.round(s[0], 4).unscaledValue().longValue(), u[0]);
        }
    }
}
