package dev.atlas4x.core.stats;

import static org.junit.jupiter.api.Assertions.assertArrayEquals;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.Arrays;
import java.util.Random;
import org.junit.jupiter.api.Test;

/** The rounding rules of the release (positive never 0, apportioned parts) and the lake rule. */
class RoundingRulesTest {

    @Test
    void aPositiveValueNeverRoundsToZero() {
        assertEquals("0.1", Rounding.roundPositive(0.04, 1).toPlainString());
        assertEquals("0.1", Rounding.roundPositive(1e-12, 1).toPlainString());
        assertEquals("0.01", Rounding.roundPositive(0.004, 2).toPlainString());
        assertEquals("-0.1", Rounding.roundPositive(-0.01, 1).toPlainString());
        assertEquals("0.0", Rounding.roundPositive(0.0, 1).toPlainString(), "a real zero stays zero");
        assertEquals("0.3", Rounding.roundPositive(0.25, 1).toPlainString(), "otherwise half-up as round()");
        assertEquals(1L, Rounding.roundPositiveUnits(0.04, 1));
    }

    @Test
    void apportionedPartsSumExactlyToTheTileTotal() {
        // three fragments 10.04 + 5.04 + 5.04 = 20.12 → 20.1: the parts sum to 201 units, not 200 or 202
        long[] u = Rounding.apportion(201L, new double[] {10.04, 5.04, 5.04}, new int[] {0, 1, 2}, 1);
        assertEquals(201, Arrays.stream(u).sum());
        assertEquals(100, u[0], "the first country keeps round(10.04) = 10.0 whatever the others hold");
        Random rnd = new Random(7);
        for (int k = 0; k < 2000; k++) {
            int n = 1 + rnd.nextInt(6);
            double[] p = new double[n];
            int[] g = new int[n];
            double sum = 0;
            for (int i = 0; i < n; i++) {
                p[i] = rnd.nextInt(4) == 0 ? rnd.nextDouble() * 0.2 : rnd.nextDouble() * 500;
                g[i] = rnd.nextInt(3);
                sum += p[i];
            }
            long total = Rounding.roundPositiveUnits(sum, 1);
            long[] r = Rounding.apportion(total, p, g, 1);
            assertEquals(total, Arrays.stream(r).sum(), Arrays.toString(p));
            for (long x : r) {
                assertTrue(x >= 0);
            }
        }
    }

    @Test
    void theFirstCountrysPartsDoNotDependOnTheOthers() {
        // AT fragments (group 0) alone, and with LI and CH fragments on the same tile: identical AT values
        double[] at = {12.34, 0.06, 7.55};
        long[] alone = Rounding.apportion(Rounding.roundPositiveUnits(12.34 + 0.06 + 7.55, 1), at, new int[] {0, 0, 0},
                1);
        double[] mixed = {12.34, 0.06, 7.55, 3.04, 0.04, 2.97};
        long[] withOthers = Rounding.apportion(Rounding.roundPositiveUnits(Arrays.stream(mixed).sum(), 1), mixed,
                new int[] {0, 0, 0, 1, 2, 2}, 1);
        assertArrayEquals(alone, Arrays.copyOf(withOthers, 3));
        assertEquals(1, alone[1], "a positive fragment keeps at least one unit when the group has enough");
    }

    @Test
    void withoutATileTotalEachGroupIsRoundedOnItsOwn() {
        long[] u = Rounding.apportion(null, new double[] {0.04, 0.03, 2.26}, new int[] {0, 0, 1}, 1);
        assertArrayEquals(new long[] {1, 0, 23}, u, "group 0: 0.07 → 0.1 (one unit, to the larger remainder)");
    }

    @Test
    void residualNeverGoesToAZeroCountryOrFragment() {
        assertArrayEquals(new long[] {10, 11, 0},
                Rounding.apportion(21L, new double[] {1.04, 1.04, 0}, new int[] {0, 1, 2}, 1));
        assertArrayEquals(new long[] {3, 0, 0},
                Rounding.apportion(3L, new double[] {0.04, 0, 0}, new int[] {0, 0, 1}, 1));
    }

    @Test
    void decimalHalfStepsRoundUpInBothApportionmentMethods() {
        assertArrayEquals(new long[] {2}, Rounding.largestRemainder(new double[] {0.15}, 1));
        assertArrayEquals(new long[] {1, 1}, Rounding.apportion(null, new double[] {0.04, 0.11}, new int[] {0, 0}, 1));
        assertArrayEquals(new long[] {2, 2}, Rounding.toUnits(new double[] {0.15, 0.25}, 4, 1));
    }

    @Test
    void subStepSharesKeepTheirUnitsWhenTheTotalAllowsIt() {
        assertArrayEquals(new long[] {9999, 1, 0},
                Rounding.largestRemainder(new double[] {0.99997, 0.00003, 0}, 4));
        assertArrayEquals(new long[] {1, 0, 0},
                Rounding.largestRemainder(new double[] {0.00003, 0.00003, 0.00002}, 4));
        assertArrayEquals(new long[] {0, 1, 0},
                Rounding.largestRemainder(new double[] {0.00002, 0.00004, 0.00003}, 4));
        assertArrayEquals(new long[] {0}, Rounding.largestRemainder(new double[] {0.00003}, 4));
        assertArrayEquals(new long[] {9999, 1, 0},
                Rounding.precedence(new double[] {0.99994, 0.00003, 0}, 4));
    }

    @Test
    void lakeRule() {
        assertTrue(TileState.majorityUnassignedWater(0.5721, 0.0245));
        assertFalse(TileState.majorityUnassignedWater(0.4476, 0.5523));
        assertFalse(TileState.majorityUnassignedWater(0, 0), "no lake, no country: outside, but not lake");
        assertEquals("outside", TileState.outsideStatus(0, 0));
        assertEquals("outside", TileState.outsideStatus(0.7524, 0.2476));
        assertEquals(null, TileState.outsideStatus(0.3286, 0.6714));
    }
}
