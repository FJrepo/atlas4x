package dev.atlas4x.cli.render;

import static org.junit.jupiter.api.Assertions.assertArrayEquals;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import dev.atlas4x.cli.render.LineChains.Poly;
import java.util.List;
import org.junit.jupiter.api.Test;

class LineChainsTest {

    @Test
    void aParallelDoubleTrackIsDrawnOnce() {
        Poly a = new Poly(1, new double[] {0, 0, 100, 0});
        Poly b = new Poly(1, new double[] {5, 0.8, 95, 0.8}); // second track 0.8 px away, other dash phase
        List<Poly> out = LineChains.prepare(List.of(b, a), 3, 1.5);
        assertEquals(1, out.size());
        assertEquals(100, out.getFirst().length(), 1e-9, "the longer track is kept whole");
    }

    @Test
    void aCrossingLineIsKept() {
        Poly a = new Poly(1, new double[] {0, 0, 100, 0});
        Poly b = new Poly(1, new double[] {50, -50, 50, 50});
        List<Poly> out = LineChains.prepare(List.of(a, b), 3, 1.5);
        assertEquals(2, out.size());
        assertEquals(200, out.stream().mapToDouble(Poly::length).sum(), 1e-9);
    }

    @Test
    void onlyThePartAlongsideAnotherLineIsDropped() {
        Poly main = new Poly(1, new double[] {0, 0, 100, 0});
        Poly branch = new Poly(2, new double[] {40, 1, 80, 1, 80, 60}); // runs along main for 40 px, then turns away
        List<Poly> out = LineChains.prepare(List.of(branch, main), 3, 1.5);
        Poly kept = out.stream().filter(p -> p.lineClass() == 2).findFirst().orElseThrow();
        assertTrue(kept.length() > 59 && kept.length() < 65, "kept " + kept.length());
    }

    @Test
    void splitWaysAreJoinedSoTheDashPatternContinues() {
        Poly a = new Poly(1, new double[] {0, 0, 10, 0});
        Poly b = new Poly(1, new double[] {30, 0, 10, 0}); // reversed, meets a at (10, 0)
        Poly c = new Poly(1, new double[] {30, 0, 30, 20});
        List<Poly> out = LineChains.join(List.of(a, b, c));
        assertEquals(1, out.size());
        assertArrayEquals(new double[] {0, 0, 10, 0, 30, 0, 30, 20}, out.getFirst().xy(), 1e-9);
    }

    @Test
    void junctionsAndClassesBreakChains() {
        Poly a = new Poly(1, new double[] {0, 0, 10, 0});
        Poly b = new Poly(1, new double[] {10, 0, 20, 0});
        Poly c = new Poly(1, new double[] {10, 0, 10, 10}); // three ends meet at (10, 0)
        Poly d = new Poly(2, new double[] {20, 0, 30, 0}); // other class
        assertEquals(4, LineChains.join(List.of(a, b, c, d)).size());
    }
}
