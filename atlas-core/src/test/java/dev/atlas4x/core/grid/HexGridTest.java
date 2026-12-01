package dev.atlas4x.core.grid;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Random;
import java.util.Set;
import org.junit.jupiter.api.Test;

class HexGridTest {

    private static final HexGrid GRID = HexGrid.eu3035();
    private static final double W = 5000.0;
    private static final double R = 5000.0 / Math.sqrt(3.0);
    private static final double EPS = 1e-6;

    // ---------------------------------------------------------------- spec

    @Test
    void closedBoundingBoxIncludesEveryProjectedVertex() {
        var grid = HexGrid.eu3035();
        var hex = new Hex(549, 616);
        var vertices = grid.vertices(hex);
        for (var v : vertices) {
            assertTrue(grid.hexesIntersecting(v.x(), v.y(), v.x(), v.y()).contains(hex), v.toString());
        }
        var north = vertices.getFirst();
        assertTrue(grid.hexesIntersecting(north.x() - 10, north.y(), north.x() + 10, north.y() + 10).contains(hex));
        assertFalse(grid.hexesIntersecting(north.x() - 10, Math.nextUp(north.y()),
                north.x() + 10, north.y() + 10).contains(hex));
    }

    @Test
    void specDerivedValues() {
        GridSpec s = GridSpec.EU3035_HEX5K_V1;
        assertEquals("eu3035-hex5k-v1", s.id());
        assertEquals(2886.7513459481, s.edgeLength(), 1e-9);
        assertEquals(4330.1270189222, s.rowSpacing(), 1e-9);
        assertEquals(21_650_635.094611, s.cellArea(), 1e-3);
        // area of the hexagon from its vertices (shoelace) equals the spec's cell area
        List<Point> v = GRID.vertices(new Hex(0, 0));
        double a = 0;
        for (int i = 0; i < 6; i++) {
            Point p = v.get(i);
            Point n = v.get((i + 1) % 6);
            a += p.x() * n.y() - n.x() * p.y();
        }
        assertEquals(s.cellArea(), Math.abs(a) / 2.0, 1e-3);
    }

    @Test
    void specRejectsInvalidParameters() {
        assertThrows(IllegalArgumentException.class, () -> new GridSpec("x", 0, 0, 0));
        assertThrows(IllegalArgumentException.class, () -> new GridSpec("x", Double.NaN, 0, 0));
        assertThrows(IllegalArgumentException.class, () -> new GridSpec(" ", 5000, 0, 0));
        assertThrows(IllegalArgumentException.class, () -> new GridSpec("x", 5000, Double.POSITIVE_INFINITY, 0));
    }

    // ---------------------------------------------------------------- centres

    @Test
    void originIsCentreOfHexZero() {
        assertEquals(new Point(0, 0), GRID.center(new Hex(0, 0)));
        assertEquals(new Hex(0, 0), GRID.hexAt(0, 0));
    }

    @Test
    void centreFormula() {
        Point c = GRID.center(new Hex(3, 2));
        assertEquals(W * 4, c.x(), 0);
        assertEquals(1.5 * R * 2, c.y(), 1e-9);
        Point n = GRID.center(new Hex(-7, -3));
        assertEquals(W * (-7 - 1.5), n.x(), 0);
        assertEquals(-3 * 1.5 * R, n.y(), 1e-9);
    }

    @Test
    void rIncreasesNorthward() {
        assertTrue(GRID.center(new Hex(0, 1)).y() > GRID.center(new Hex(0, 0)).y());
        assertTrue(GRID.center(new Hex(1, 0)).x() > GRID.center(new Hex(0, 0)).x());
    }

    @Test
    void centreHexAtRoundTrip() {
        for (int q = -60; q <= 60; q += 3) {
            for (int r = -60; r <= 60; r += 3) {
                Hex h = new Hex(q, r);
                assertEquals(h, GRID.hexAt(GRID.center(h)));
            }
        }
        Random rnd = new Random(42);
        for (int i = 0; i < 20_000; i++) {
            Hex h = new Hex(rnd.nextInt(4000) - 500, rnd.nextInt(2000) - 500);
            assertEquals(h, GRID.hexAt(GRID.center(h)));
        }
    }

    @Test
    void pointsInsideCellMapBack() {
        Random rnd = new Random(7);
        for (int i = 0; i < 20_000; i++) {
            Hex h = new Hex(rnd.nextInt(2000) - 200, rnd.nextInt(1400) - 200);
            Point c = GRID.center(h);
            // random point strictly inside the inscribed circle (radius w/2) minus a margin
            double ang = rnd.nextDouble() * 2 * Math.PI;
            double rad = rnd.nextDouble() * (W / 2 - 0.01);
            assertEquals(h, GRID.hexAt(c.x() + rad * Math.cos(ang), c.y() + rad * Math.sin(ang)));
        }
    }

    // ---------------------------------------------------------------- point -> hex vs brute force

    @Test
    void randomPointsMatchBruteForceNearestCentre() {
        Random rnd = new Random(20261126L);
        for (int i = 0; i < 50_000; i++) {
            double x = i % 5 == 0 ? -2e5 + rnd.nextDouble() * 4e5 : 2.5e6 + rnd.nextDouble() * 5e6;
            double y = i % 5 == 0 ? -2e5 + rnd.nextDouble() * 4e5 : 1.3e6 + rnd.nextDouble() * 4.2e6;
            assertEquals(bruteForce(x, y), GRID.hexAt(x, y), () -> "point " + x + ", " + y);
        }
    }

    /** Oracle: nearest centre over a 7x7 axial window around a naive estimate; ties by larger q, then larger r. */
    static Hex bruteForce(double x, double y) {
        int r0 = (int) Math.round(y / (1.5 * R));
        int q0 = (int) Math.round(x / W - r0 / 2.0);
        double best = Double.POSITIVE_INFINITY;
        List<Hex> all = new ArrayList<>();
        List<Double> dist = new ArrayList<>();
        for (int dq = -3; dq <= 3; dq++) {
            for (int dr = -3; dr <= 3; dr++) {
                Hex h = new Hex(q0 + dq, r0 + dr);
                double cx = W * (h.q() + h.r() / 2.0);
                double cy = 1.5 * R * h.r();
                double d = Math.hypot(x - cx, y - cy);
                all.add(h);
                dist.add(d);
                best = Math.min(best, d);
            }
        }
        Hex pick = null;
        for (int i = 0; i < all.size(); i++) {
            if (dist.get(i) - best <= 1e-6) {
                Hex h = all.get(i);
                if (pick == null || h.q() > pick.q() || (h.q() == pick.q() && h.r() > pick.r())) {
                    pick = h;
                }
            }
        }
        return pick;
    }

    // ---------------------------------------------------------------- tie-breaks

    @Test
    void tieOnEachEdgeGoesToLargerQThenLargerR() {
        for (Hex h : List.of(new Hex(0, 0), new Hex(857, 616), new Hex(-13, -29), new Hex(1200, 300))) {
            List<Point> v = GRID.vertices(h);
            for (double t : new double[] {0.1, 0.25, 0.5, 0.75, 0.9}) {
                for (Direction d : Direction.values()) {
                    Edge e = new Edge(h, d);
                    List<Point> ends = GRID.edgeEndpoints(e);
                    Point p = lerp(ends.get(0), ends.get(1), t);
                    Hex a = h;
                    Hex b = h.neighbour(d);
                    Hex expected = (a.q() > b.q() || (a.q() == b.q() && a.r() > b.r())) ? a : b;
                    assertEquals(expected, GRID.hexAt(p), () -> "edge " + e + " t=" + t);
                }
            }
            // explicit expectations per direction (from the tie rule)
            Point mid = lerp(v.get(1), v.get(2), 0.5); // E edge
            assertEquals(h.neighbour(Direction.E), GRID.hexAt(mid));
            assertEquals(h.neighbour(Direction.NE), GRID.hexAt(lerp(v.get(0), v.get(1), 0.5)));
            assertEquals(h, GRID.hexAt(lerp(v.get(5), v.get(0), 0.5))); // NW edge: larger q is h
            assertEquals(h, GRID.hexAt(lerp(v.get(4), v.get(5), 0.5))); // W edge
            assertEquals(h, GRID.hexAt(lerp(v.get(3), v.get(4), 0.5))); // SW edge: same q, larger r is h
            assertEquals(h.neighbour(Direction.SE), GRID.hexAt(lerp(v.get(2), v.get(3), 0.5)));
        }
    }

    @Test
    void exactVerticalEdgePointUsesTieBreak() {
        // x = 2500 is exactly representable: equidistant from (0,0) and (1,0)
        assertEquals(new Hex(1, 0), GRID.hexAt(2500.0, 0.0));
        assertEquals(new Hex(1, 0), GRID.hexAt(2500.0, 1000.0));
        assertEquals(new Hex(0, 0), GRID.hexAt(-2500.0, 0.0));
        // centre of (-2,-2) is x = -15000; its E edge is at x = -12500, shared with (-1,-2)
        assertEquals(-15000.0, GRID.center(new Hex(-2, -2)).x());
        assertEquals(new Hex(-1, -2), GRID.hexAt(-12500.0, GRID.center(new Hex(-2, -2)).y()));
    }

    @Test
    void tieAtEachVertexGoesToLargerQThenLargerR() {
        for (Hex h : List.of(new Hex(0, 0), new Hex(857, 616), new Hex(-13, -29))) {
            List<Point> v = GRID.vertices(h);
            Hex[] expected = {
                h.neighbour(Direction.NE),          // N: h, (q,r+1), (q-1,r+1)
                h.neighbour(Direction.E),           // NE: h, (q+1,r), (q,r+1)
                h.neighbour(Direction.E),           // SE: h, (q+1,r), (q+1,r-1)
                h.neighbour(Direction.SE),          // S: h, (q,r-1), (q+1,r-1)
                h,                                  // SW: h, (q-1,r), (q,r-1)
                h,                                  // NW: h, (q-1,r), (q-1,r+1)
            };
            for (int k = 0; k < 6; k++) {
                int kk = k;
                assertEquals(expected[k], GRID.hexAt(v.get(k)), () -> "vertex " + kk + " of " + h);
                assertEquals(bruteForce(v.get(k).x(), v.get(k).y()), GRID.hexAt(v.get(k)));
            }
        }
    }

    @Test
    void nearTiesAreResolvedByDistanceNotTieBreak() {
        // 1 mm off the E edge, on the west side: belongs to (0,0) although (1,0) wins exact ties
        assertEquals(new Hex(0, 0), GRID.hexAt(2500.0 - 1e-3, 0.0));
        assertEquals(new Hex(1, 0), GRID.hexAt(2500.0 + 1e-3, 0.0));
        Hex h = new Hex(857, 616);
        Point n = GRID.vertices(h).get(0);
        assertEquals(h, GRID.hexAt(n.x(), n.y() - 1e-3));
    }

    @Test
    void hexAtRejectsNonFinite() {
        assertThrows(IllegalArgumentException.class, () -> GRID.hexAt(Double.NaN, 0));
        assertThrows(IllegalArgumentException.class, () -> GRID.hexAt(0, Double.POSITIVE_INFINITY));
        assertThrows(IllegalArgumentException.class, () -> GRID.hexAt(1e300, 0));
    }

    // ---------------------------------------------------------------- vertices and edges

    @Test
    void verticesAreClockwiseFromNorthAtDistanceR() {
        Hex h = new Hex(12, -5);
        Point c = GRID.center(h);
        List<Point> v = GRID.vertices(h);
        double[] angles = {90, 30, -30, -90, -150, 150};
        for (int k = 0; k < 6; k++) {
            double th = Math.toRadians(angles[k]);
            assertEquals(c.x() + R * Math.cos(th), v.get(k).x(), 1e-6);
            assertEquals(c.y() + R * Math.sin(th), v.get(k).y(), 1e-6);
            assertEquals(R, c.distance(v.get(k)), 1e-6);
        }
    }

    @Test
    void neighboursShareTwoVertices() {
        Random rnd = new Random(3);
        for (int i = 0; i < 2000; i++) {
            Hex h = new Hex(rnd.nextInt(3000) - 1000, rnd.nextInt(3000) - 1000);
            for (Direction d : Direction.values()) {
                Edge e = new Edge(h, d);
                Hex n = h.neighbour(d);
                List<Point> mine = GRID.vertices(h);
                List<Point> theirs = GRID.vertices(n);
                Point a = mine.get(d.firstVertexIndex());
                Point b = mine.get(d.secondVertexIndex());
                Edge back = new Edge(n, d.opposite());
                // the neighbour sees the same edge with its vertices in reverse order
                Point a2 = theirs.get(back.dir().secondVertexIndex());
                Point b2 = theirs.get(back.dir().firstVertexIndex());
                assertTrue(a.distance(a2) <= EPS, () -> "edge " + e);
                assertTrue(b.distance(b2) <= EPS, () -> "edge " + e);
                // the edge is perpendicular to the centre-centre line and its midpoint is the midpoint of the centres
                Point mid = lerp(a, b, 0.5);
                Point cmid = lerp(GRID.center(h), GRID.center(n), 0.5);
                assertTrue(mid.distance(cmid) <= EPS);
                assertEquals(R, a.distance(b), 1e-6);
                assertEquals(GRID.edgeEndpoints(e), GRID.edgeEndpoints(back));
            }
        }
    }

    @Test
    void edgeEndpointsOfCanonicalDirections() {
        Hex h = new Hex(4, 9);
        List<Point> v = GRID.vertices(h);
        assertEquals(List.of(v.get(1), v.get(2)), GRID.edgeEndpoints(new Edge(h, Direction.E)));
        assertEquals(List.of(v.get(0), v.get(1)), GRID.edgeEndpoints(new Edge(h, Direction.NE)));
        assertEquals(List.of(v.get(5), v.get(0)), GRID.edgeEndpoints(new Edge(h, Direction.NW)));
    }

    // ---------------------------------------------------------------- hexesIntersecting

    @Test
    void fixtureBboxIsCoveredAndOrdered() {
        double minX = 4271000, minY = 2631000, maxX = 4352000, maxY = 2724000;
        List<Hex> hexes = GRID.hexesIntersecting(minX, minY, maxX, maxY);
        assertOrdered(hexes);
        assertCoversAndTight(hexes, minX, minY, maxX, maxY, new Random(1), 20_000);
    }

    @Test
    void randomBboxesAreCoveredExactly() {
        Random rnd = new Random(99);
        for (int i = 0; i < 300; i++) {
            double minX = -1e5 + rnd.nextDouble() * 5e6;
            double minY = -1e5 + rnd.nextDouble() * 5e6;
            double maxX = minX + rnd.nextDouble() * (i % 3 == 0 ? 3000 : 60000);
            double maxY = minY + rnd.nextDouble() * (i % 3 == 0 ? 3000 : 60000);
            List<Hex> hexes = GRID.hexesIntersecting(minX, minY, maxX, maxY);
            assertOrdered(hexes);
            assertCoversAndTight(hexes, minX, minY, maxX, maxY, rnd, 400);
        }
    }

    @Test
    void degenerateAndTouchingBboxes() {
        // a single point inside hex (0,0)
        assertEquals(List.of(new Hex(0, 0)), GRID.hexesIntersecting(10, 10, 10, 10));
        // a box touching the E edge of (0,0) from the east (x = 2500 exactly) touches both (0,0) and (1,0)
        List<Hex> touching = GRID.hexesIntersecting(2500, -10, 2600, 10);
        assertEquals(List.of(new Hex(0, 0), new Hex(1, 0)), touching);
        assertThrows(IllegalArgumentException.class, () -> GRID.hexesIntersecting(1, 0, 0, 1));
        assertThrows(IllegalArgumentException.class, () -> GRID.hexesIntersecting(0, 0, Double.NaN, 1));
    }

    private static void assertOrdered(List<Hex> hexes) {
        for (int i = 1; i < hexes.size(); i++) {
            Hex a = hexes.get(i - 1);
            Hex b = hexes.get(i);
            assertTrue(a.r() < b.r() || (a.r() == b.r() && a.q() < b.q()), () -> "order " + a + " then " + b);
        }
    }

    private static void assertCoversAndTight(List<Hex> hexes, double minX, double minY, double maxX, double maxY,
            Random rnd, int samples) {
        Set<Hex> set = new HashSet<>(hexes);
        assertEquals(hexes.size(), set.size(), "duplicates");
        // coverage: every sampled point of the bbox (incl. corners) lies in a returned hex
        double[][] corners = {{minX, minY}, {minX, maxY}, {maxX, minY}, {maxX, maxY}};
        for (double[] c : corners) {
            assertTrue(set.contains(GRID.hexAt(c[0], c[1])), "corner not covered");
        }
        for (int i = 0; i < samples; i++) {
            double x = minX + rnd.nextDouble() * (maxX - minX);
            double y = minY + rnd.nextDouble() * (maxY - minY);
            assertTrue(set.contains(GRID.hexAt(x, y)), () -> "point not covered: " + x + "," + y);
        }
        // tightness: every returned hex overlaps the bbox (independent oracle: polygon clipping)
        for (Hex h : hexes) {
            assertTrue(clippedArea(h, minX, minY, maxX, maxY) > 0, () -> "hex disjoint from bbox: " + h);
        }
        // completeness against the oracle: hexes adjacent to the result but not in it are disjoint
        for (Hex h : hexes) {
            for (Hex n : h.neighbours()) {
                if (!set.contains(n)) {
                    assertFalse(clippedArea(n, minX, minY, maxX, maxY) > 0, () -> "overlapping hex missing: " + n);
                }
            }
        }
    }

    /** Sutherland–Hodgman clip of the hex polygon against the bbox; returns the clipped area. */
    static double clippedArea(Hex h, double minX, double minY, double maxX, double maxY) {
        List<Point> poly = new ArrayList<>(GRID.vertices(h));
        poly = clip(poly, p -> p.x() - minX, (a, b) -> cut(a, b, a.x() - minX, b.x() - minX));
        poly = clip(poly, p -> maxX - p.x(), (a, b) -> cut(a, b, maxX - a.x(), maxX - b.x()));
        poly = clip(poly, p -> p.y() - minY, (a, b) -> cut(a, b, a.y() - minY, b.y() - minY));
        poly = clip(poly, p -> maxY - p.y(), (a, b) -> cut(a, b, maxY - a.y(), maxY - b.y()));
        double a = 0;
        for (int i = 0; i < poly.size(); i++) {
            Point p = poly.get(i);
            Point n = poly.get((i + 1) % poly.size());
            a += p.x() * n.y() - n.x() * p.y();
        }
        return Math.abs(a) / 2.0;
    }

    private interface Side {
        double eval(Point p);
    }

    private interface Cut {
        Point at(Point a, Point b);
    }

    private static Point cut(Point a, Point b, double da, double db) {
        double t = da / (da - db);
        return lerp(a, b, t);
    }

    private static List<Point> clip(List<Point> in, Side side, Cut cut) {
        List<Point> out = new ArrayList<>();
        for (int i = 0; i < in.size(); i++) {
            Point cur = in.get(i);
            Point prev = in.get((i + in.size() - 1) % in.size());
            boolean curIn = side.eval(cur) >= 0;
            boolean prevIn = side.eval(prev) >= 0;
            if (curIn) {
                if (!prevIn) {
                    out.add(cut.at(prev, cur));
                }
                out.add(cur);
            } else if (prevIn) {
                out.add(cut.at(prev, cur));
            }
        }
        return out;
    }

    static Point lerp(Point a, Point b, double t) {
        return new Point(a.x() + (b.x() - a.x()) * t, a.y() + (b.y() - a.y()) * t);
    }

    // ---------------------------------------------------------------- known value

    @Test
    void vaduzKnownValue() {
        double x = 4284628.4956;
        double y = 2669833.2614;
        Hex h = GRID.hexAt(x, y);
        assertEquals(bruteForce(x, y), h);
        assertTrue(GRID.center(h).distance(new Point(x, y)) <= R);
        assertEquals(new Hex(VADUZ_Q, VADUZ_R), h);
        assertEquals(VADUZ_Q + "_" + VADUZ_R, h.key());
    }

    static final int VADUZ_Q = 549;
    static final int VADUZ_R = 616;
}
