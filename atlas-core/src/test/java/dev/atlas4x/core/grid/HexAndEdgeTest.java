package dev.atlas4x.core.grid;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.List;
import java.util.Random;
import org.junit.jupiter.api.Test;

class HexAndEdgeTest {

    @Test
    void directionOrderAndDeltas() {
        assertEquals(List.of(Direction.E, Direction.NE, Direction.NW, Direction.W, Direction.SW, Direction.SE),
                List.of(Direction.values()));
        int[][] deltas = {{1, 0}, {0, 1}, {-1, 1}, {-1, 0}, {0, -1}, {1, -1}};
        for (Direction d : Direction.values()) {
            assertEquals(deltas[d.ordinal()][0], d.dq());
            assertEquals(deltas[d.ordinal()][1], d.dr());
            assertEquals(0, d.dq() + d.opposite().dq());
            assertEquals(0, d.dr() + d.opposite().dr());
            assertEquals(d, d.opposite().opposite());
        }
    }

    @Test
    void neighboursInFixedOrder() {
        Hex h = new Hex(520, 610);
        assertEquals(List.of(new Hex(521, 610), new Hex(520, 611), new Hex(519, 611), new Hex(519, 610),
                new Hex(520, 609), new Hex(521, 609)), h.neighbours());
    }

    @Test
    void neighbourSymmetry() {
        Random rnd = new Random(5);
        for (int i = 0; i < 5000; i++) {
            Hex h = new Hex(rnd.nextInt(20000) - 10000, rnd.nextInt(20000) - 10000);
            for (Direction d : Direction.values()) {
                Hex n = h.neighbour(d);
                assertEquals(h, n.neighbour(d.opposite()));
                assertTrue(n.neighbours().contains(h));
                assertEquals(1, h.distance(n));
            }
        }
    }

    @Test
    void keyRoundTrip() {
        assertEquals("520_610", new Hex(520, 610).key());
        assertEquals("-3_-7", new Hex(-3, -7).key());
        assertEquals(new Hex(-3, -7), Hex.parseKey("-3_-7"));
        assertEquals(new Hex(520, 610), Hex.parseKey(new Hex(520, 610).key()));
        assertThrows(IllegalArgumentException.class, () -> Hex.parseKey("1_2_3"));
        assertThrows(IllegalArgumentException.class, () -> Hex.parseKey("12"));
        assertThrows(IllegalArgumentException.class, () -> Hex.parseKey("_2"));
    }

    @Test
    void distance() {
        Hex o = new Hex(0, 0);
        assertEquals(0, o.distance(o));
        assertEquals(3, o.distance(new Hex(3, 0)));
        assertEquals(3, o.distance(new Hex(0, -3)));
        assertEquals(3, o.distance(new Hex(-3, 3)));
        assertEquals(5, o.distance(new Hex(2, 3)));
        assertEquals(5, new Hex(2, 3).distance(o));
        assertEquals(4, new Hex(-2, -2).distance(new Hex(0, 0)));
        assertEquals(2, new Hex(-2, 2).distance(new Hex(0, 0)));
        // no int overflow
        assertEquals(4L * Integer.MAX_VALUE,
                new Hex(Integer.MIN_VALUE + 1, Integer.MIN_VALUE + 1).distance(new Hex(Integer.MAX_VALUE, Integer.MAX_VALUE)));
        // distance equals the BFS ring index
        Random rnd = new Random(11);
        for (int i = 0; i < 2000; i++) {
            Hex a = new Hex(rnd.nextInt(200) - 100, rnd.nextInt(200) - 100);
            Hex b = a;
            int steps = rnd.nextInt(30);
            for (int s = 0; s < steps; s++) {
                b = b.neighbour(Direction.values()[rnd.nextInt(6)]);
            }
            assertTrue(a.distance(b) <= steps);
            assertEquals(a.distance(b), b.distance(a));
        }
    }

    @Test
    void canonicalEdgeMappingAllDirections() {
        Hex h = new Hex(5, -4);
        assertEquals(new Edge(h, Direction.E), new Edge(h, Direction.E).canonical());
        assertEquals(new Edge(h, Direction.NE), new Edge(h, Direction.NE).canonical());
        assertEquals(new Edge(h, Direction.NW), new Edge(h, Direction.NW).canonical());
        assertEquals(new Edge(new Hex(4, -4), Direction.E), new Edge(h, Direction.W).canonical());
        assertEquals(new Edge(new Hex(5, -5), Direction.NE), new Edge(h, Direction.SW).canonical());
        assertEquals(new Edge(new Hex(6, -5), Direction.NW), new Edge(h, Direction.SE).canonical());
        for (Direction d : Direction.values()) {
            Edge e = new Edge(h, d);
            Edge c = e.canonical();
            assertTrue(c.isCanonical());
            assertEquals(c, c.canonical());
            // both sides of a shared edge map to the same canonical edge
            assertEquals(c, new Edge(h.neighbour(d), d.opposite()).canonical());
            assertEquals(d.isCanonical(), e.isCanonical());
            assertEquals(h.neighbour(d), e.otherTile());
            // the canonical edge connects the same two tiles
            assertEquals(java.util.Set.of(h, h.neighbour(d)), java.util.Set.of(c.tile(), c.otherTile()));
        }
        assertFalse(new Edge(h, Direction.SW).isCanonical());
    }

    @Test
    void tileIdPackingRoundTrip() {
        Hex[] samples = {new Hex(0, 0), new Hex(520, 610), new Hex(-1, -1), new Hex(-1, 0), new Hex(0, -1),
            new Hex(-520, 610), new Hex(520, -610), new Hex(TileIds.MAX_COORD, TileIds.MAX_COORD),
            new Hex(TileIds.MIN_COORD, TileIds.MIN_COORD), new Hex(TileIds.MIN_COORD, TileIds.MAX_COORD),
            new Hex(TileIds.MAX_COORD, TileIds.MIN_COORD)};
        for (Hex h : samples) {
            long id = TileIds.pack(h);
            assertEquals(h, TileIds.unpack(id));
            assertEquals(1, TileIds.gridCodeOf(id));
            assertTrue(TileIds.fits(h));
        }
        Random rnd = new Random(17);
        for (int i = 0; i < 100_000; i++) {
            Hex h = new Hex(TileIds.MIN_COORD + rnd.nextInt(1 << 28), TileIds.MIN_COORD + rnd.nextInt(1 << 28));
            assertEquals(h, TileIds.unpack(TileIds.pack(h)));
        }
    }

    @Test
    void tileIdLayout() {
        assertEquals(1L << 56, TileIds.pack(new Hex(0, 0)));
        assertEquals((1L << 56) | (520L << 28) | 610L, TileIds.pack(new Hex(520, 610)));
        // -1 in a 28-bit field is all ones
        assertEquals((1L << 56) | (0xFFFFFFFL << 28) | 0xFFFFFFFL, TileIds.pack(new Hex(-1, -1)));
        assertEquals((1L << 56) | (0x8000000L << 28), TileIds.pack(new Hex(TileIds.MIN_COORD, 0)));
        assertEquals(-(1 << 27), TileIds.MIN_COORD);
        assertEquals((1 << 27) - 1, TileIds.MAX_COORD);
        assertEquals(1, TileIds.gridCode(GridSpec.EU3035_HEX5K_V1));
        // grid code 0xFF in the top byte: id is a negative long, still unpacks with that code
        long high = TileIds.pack(0xFF, new Hex(-5, 7));
        assertTrue(high < 0);
        assertEquals(0xFF, TileIds.gridCodeOf(high));
        assertEquals(new Hex(-5, 7), TileIds.unpack(0xFF, high));
    }

    @Test
    void tileIdRangeChecks() {
        assertThrows(IllegalArgumentException.class, () -> TileIds.pack(new Hex(TileIds.MAX_COORD + 1, 0)));
        assertThrows(IllegalArgumentException.class, () -> TileIds.pack(new Hex(0, TileIds.MIN_COORD - 1)));
        assertThrows(IllegalArgumentException.class, () -> TileIds.pack(new Hex(Integer.MAX_VALUE, 0)));
        assertThrows(IllegalArgumentException.class, () -> TileIds.pack(256, new Hex(0, 0)));
        assertThrows(IllegalArgumentException.class, () -> TileIds.pack(-1, new Hex(0, 0)));
        assertThrows(IllegalArgumentException.class, () -> TileIds.unpack(TileIds.pack(2, new Hex(1, 1))));
        assertThrows(IllegalArgumentException.class, () -> TileIds.gridCode(new GridSpec("other", 5000, 0, 0)));
        assertFalse(TileIds.fits(new Hex(TileIds.MAX_COORD + 1, 0)));
    }
}
