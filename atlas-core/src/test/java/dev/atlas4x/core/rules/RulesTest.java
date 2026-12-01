package dev.atlas4x.core.rules;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import dev.atlas4x.core.grid.Direction;
import dev.atlas4x.core.grid.Edge;
import dev.atlas4x.core.grid.Hex;
import dev.atlas4x.core.rules.CorridorRules.Corridor;
import dev.atlas4x.core.rules.CorridorRules.Crossing;
import dev.atlas4x.core.rules.TerrainClassifier.Rule;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;

class RulesTest {

    static final TerrainClassifier.Params P = new TerrainClassifier.Params(0.5, 0.15, 0.15, 1450, 500, 0.2, 0.035,
            0.25, 0.35, 1800, 10, 0.5, 700);
    static final TerrainClassifier C = new TerrainClassifier(P);

    /** A gentle lowland tile; tests change one fact at a time. */
    static TileFacts base() {
        return new TileFacts(0, 0, 0.05, 0.3, 6, 0.4, 0.02, 500, 600, 700);
    }

    static TileFacts with(TileFacts f, String field, double v) {
        double[] a = {f.waterShare(), f.glacierShare(), f.builtShare(), f.lowlandShare(), f.slopeMean(),
            f.flatShare(), f.steepShare(), f.elevP10(), f.elevP50(), f.elevP90()};
        a[TileFacts.METRIC_IDS.indexOf(field)] = v;
        return TileFacts.of(a);
    }

    // ------------------------------------------------------------------ terrain

    @Test
    void eachClassHasARepresentativeTile() {
        assertEquals(TerrainClass.WATER, C.classify(new TileFacts(0.9, 0, 0.01, 1, 0, 1, 0, 394, 394, 394)));
        assertEquals(TerrainClass.GLACIER, C.classify(new TileFacts(0, 0.4, 0, 0.03, 25, 0.02, 0.35, 2500, 2800, 3000)));
        // Klostertal-like: narrow floor (5 %) below 1,450 m, 800 m relief
        assertEquals(TerrainClass.VALLEY, C.classify(new TileFacts(0, 0, 0.01, 0.05, 27, 0.03, 0.45, 1000, 1400, 1800)));
        assertEquals(TerrainClass.MOUNTAINS, C.classify(new TileFacts(0, 0, 0, 0.01, 30, 0.01, 0.55, 1500, 2100, 2500)));
        assertEquals(TerrainClass.HILLS, C.classify(new TileFacts(0, 0, 0.02, 0.2, 14, 0.2, 0.1, 600, 750, 900)));
        assertEquals(TerrainClass.PLAINS, C.classify(new TileFacts(0.02, 0, 0.2, 0.9, 2, 0.9, 0, 400, 410, 430)));
        assertEquals(TerrainClass.GRASSLAND, C.classify(base()));
    }

    @Test
    void waterBoundaryAndSettledShore() {
        TileFacts lake = new TileFacts(0.5, 0, 0.0, 1, 0, 1, 0, 394, 394, 394);
        assertEquals(TerrainClass.WATER, C.classify(lake));
        assertEquals(TerrainClass.PLAINS, C.classify(with(lake, "water.share", 0.4999)));
        // Bregenz: 58 % lake, land part 20 % built up → stays land (plains), rule SETTLED_SHORE
        TileFacts bregenz = new TileFacts(0.58, 0, 0.085, 0.97, 2, 0.87, 0, 394, 394, 415);
        assertEquals(new TerrainClassifier.Result(TerrainClass.PLAINS, Rule.SETTLED_SHORE), C.evaluate(bregenz));
        // land part built up just below the threshold → water
        assertEquals(TerrainClass.WATER, C.classify(with(bregenz, "built.share", 0.15 * 0.42 - 1e-6)));
        assertEquals(TerrainClass.PLAINS, C.classify(with(bregenz, "built.share", 0.15 * 0.42 + 1e-6)));
        // a tile that is all water has no land to be built up
        assertEquals(TerrainClass.WATER, C.classify(with(with(lake, "water.share", 1), "built.share", 0.5)));
    }

    @Test
    void glacierBoundaryAndPrecedence() {
        TileFacts ice = new TileFacts(0, 0.15, 0, 0.03, 25, 0.02, 0.35, 2500, 2800, 3000);
        assertEquals(TerrainClass.GLACIER, C.classify(ice));
        assertEquals(TerrainClass.MOUNTAINS, C.classify(with(ice, "glacier.share", 0.1499)));
        // water wins over glacier (a glacier lake tile)
        assertEquals(TerrainClass.WATER, C.classify(with(ice, "water.share", 0.6)));
    }

    @Test
    void valleyNeedsFloorReliefAndLowElevation() {
        TileFacts v = new TileFacts(0, 0, 0.01, 0.035, 27, 0.03, 0.45, 1450, 1700, 1950);
        assertEquals(new TerrainClassifier.Result(TerrainClass.VALLEY, Rule.VALLEY_NARROW), C.evaluate(v));
        assertEquals(TerrainClass.MOUNTAINS, C.classify(with(v, "lowland.share", 0.0349)));
        assertEquals(TerrainClass.MOUNTAINS, C.classify(with(v, "elev.p10", 1450.1)));
        assertEquals(TerrainClass.MOUNTAINS, C.classify(with(v, "elev.p90", 1949.9)));
        // valley wins over the mountain rules: steep sides and a high median do not matter
        assertEquals(TerrainClass.VALLEY, C.classify(with(with(v, "slope.share.gt30", 0.9), "elev.p50", 1900)));
        // narrow floor needs steep sides: pre-Alpine hills with a stream are hills
        TileFacts preAlps = new TileFacts(0, 0, 0.004, 0.13, 20.4, 0.07, 0.2499, 921, 1173, 1428);
        assertEquals(TerrainClass.HILLS, C.classify(preAlps));
        assertEquals(TerrainClass.VALLEY, C.classify(with(preAlps, "slope.share.gt30", 0.25)));
        // broad floor (Walgau): few steep cells, but a wide floor and 550 m relief
        TileFacts walgau = new TileFacts(0, 0, 0.03, 0.2, 17, 0.25, 0.17, 543, 730, 1109);
        assertEquals(new TerrainClassifier.Result(TerrainClass.VALLEY, Rule.VALLEY_BROAD), C.evaluate(walgau));
        assertEquals(TerrainClass.HILLS, C.classify(with(walgau, "lowland.share", 0.1999)));
        // a broad flat floor without relief is not a valley but plains
        TileFacts rhine = new TileFacts(0.02, 0, 0.2, 0.97, 2, 0.84, 0.01, 429, 439, 447);
        assertEquals(TerrainClass.PLAINS, C.classify(rhine));
    }

    @Test
    void mountainsHillsPlainsBoundaries() {
        TileFacts m = new TileFacts(0, 0, 0, 0.01, 25, 0.02, 0.35, 1500, 1700, 1900);
        assertEquals(new TerrainClassifier.Result(TerrainClass.MOUNTAINS, Rule.MOUNTAINS_STEEP), C.evaluate(m));
        TileFacts high = with(m, "slope.share.gt30", 0.3);
        assertEquals(TerrainClass.HILLS, C.classify(high));
        assertEquals(new TerrainClassifier.Result(TerrainClass.MOUNTAINS, Rule.MOUNTAINS_HIGH),
                C.evaluate(with(high, "elev.p50", 1800)));
        TileFacts hills = new TileFacts(0, 0, 0, 0.2, 10, 0.6, 0.1, 400, 500, 600);
        assertEquals(TerrainClass.HILLS, C.classify(hills));
        TileFacts plains = with(hills, "slope.mean", 9.99);
        assertEquals(TerrainClass.PLAINS, C.classify(plains));
        assertEquals(TerrainClass.GRASSLAND, C.classify(with(plains, "slope.share.lt5", 0.4999)));
        assertEquals(TerrainClass.GRASSLAND, C.classify(with(plains, "elev.p50", 700)));
    }

    @Test
    void missingFactsGiveNoClass() {
        assertNull(C.classify(with(base(), "slope.mean", Double.NaN)));
        assertEquals(Rule.NO_FACTS, C.evaluate(with(base(), "elev.p90", Double.NaN)).rule());
    }

    // ------------------------------------------------------------------ terrain, rules-0.2.0 additions

    /** The rules-0.2.0 thresholds (rulesets/default/ruleset.yaml). */
    static final TerrainClassifier.Params P2 = new TerrainClassifier.Params(0.5, 0.15, 0.15, 1450, 500, 0.2, 0.035,
            0.22, 0.35, 1700, 10, 0.5, 700, 250, 0.05, 3, 100, 23, 1000);
    static final TerrainClassifier C2 = new TerrainClassifier(P2);

    static double[] floors(double... v) {
        return v;
    }

    @Test
    void legacyConstructorIsRuleset01() {
        assertEquals(new TerrainClassifier.Params(0.5, 0.15, 0.15, 1450, 500, 0.2, 0.035, 0.25, 0.35, 1800, 10, 0.5,
                700, 500, 0, 0, 0, TerrainClassifier.OFF, 0), P);
    }

    @Test
    void broadFloorNeedsLessReliefButSomeSteepSlopes() {
        // Innsbruck: half the tile is valley floor, 400 m relief inside the tile, 10 % steep (Nordkette)
        TileFacts innsbruck = new TileFacts(0, 0, 0.2, 0.51, 12.4, 0.38, 0.10, 577, 616, 976);
        assertEquals(TerrainClass.HILLS, C.classify(innsbruck)); // rules-0.1.0: relief < 500
        assertEquals(new TerrainClassifier.Result(TerrainClass.VALLEY, Rule.VALLEY_BROAD), C2.evaluate(innsbruck));
        assertEquals(TerrainClass.VALLEY, C2.classify(with(innsbruck, "elev.p90", 577 + 250)));
        assertEquals(TerrainClass.HILLS, C2.classify(with(innsbruck, "elev.p90", 577 + 249.9)));
        // rolling foreland with a broad floor but no steep slopes stays hills
        assertEquals(TerrainClass.HILLS, C2.classify(with(innsbruck, "slope.share.gt30", 0.0499)));
        // the floor elevation limit applies to broad floors too
        assertEquals(TerrainClass.HILLS, C2.classify(with(with(innsbruck, "elev.p10", 1450.1), "elev.p90", 1800)));
    }

    @Test
    void narrowFloorMustBeEnclosedByHigherGround() {
        // Klostertal-like narrow valley: neighbours up and down the valley and the ridges are higher or similar
        TileFacts v = new TileFacts(0, 0, 0.01, 0.06, 26, 0.03, 0.4, 900, 1250, 1600);
        TerrainClassifier.Result valley = new TerrainClassifier.Result(TerrainClass.VALLEY, Rule.VALLEY_NARROW);
        assertEquals(valley, C2.evaluate(v, floors(950, 1400, 800, 1300, 1500, 850)));
        assertEquals(valley, C2.evaluate(v)); // no neighbour information: the condition holds
        // Ötscher-like massif: the "floor" is a gully on the flank, most neighbours lie lower → mountains
        assertEquals(new TerrainClassifier.Result(TerrainClass.MOUNTAINS, Rule.MOUNTAINS_STEEP),
                C2.evaluate(v, floors(700, 600, 720, 710, 902, 935)));
        // exactly 3 enclosing neighbours (tolerance 100 m inclusive) is enough, 2 are not
        assertEquals(valley, C2.evaluate(v, floors(800, 800, 800, 799.9, 799.9, 799.9)));
        assertEquals(TerrainClass.MOUNTAINS, C2.evaluate(v, floors(800, 800, 799.9, 799.9, 799.9, 799.9)).terrain());
        // unknown neighbours (outside the world, no facts) are left out and the count is scaled to six:
        // 2 of 3 known enclose (= 4 of 6) → valley, 1 of 3 (= 2 of 6) → mountains
        double nan = Double.NaN;
        assertEquals(valley, C2.evaluate(v, floors(nan, nan, nan, 950, 1000, 700)));
        assertEquals(TerrainClass.MOUNTAINS, C2.evaluate(v, floors(nan, nan, nan, 950, 700, 700)).terrain());
        assertEquals(valley, C2.evaluate(v, floors(nan, nan, nan, nan, nan, nan)));
        // broad floors have no neighbour condition
        TileFacts broad = with(v, "lowland.share", 0.3);
        assertEquals(new TerrainClassifier.Result(TerrainClass.VALLEY, Rule.VALLEY_BROAD),
                C2.evaluate(broad, floors(1, 1, 1, 1, 1, 1)));
        assertThrows(IllegalArgumentException.class, () -> C2.evaluate(v, floors(1, 2, 3)));
    }

    @Test
    void ruggedMountains() {
        // Rax-like: limestone massif, 30 % steeper than 30° (< 35 %), mean slope 23.7°, median 1,430 m
        TileFacts rax = new TileFacts(0, 0, 0.004, 0.026, 23.7, 0.03, 0.30, 873, 1428, 1706);
        assertEquals(TerrainClass.HILLS, C.classify(rax)); // rules-0.1.0
        assertEquals(new TerrainClassifier.Result(TerrainClass.MOUNTAINS, Rule.MOUNTAINS_RUGGED), C2.evaluate(rax));
        assertEquals(TerrainClass.MOUNTAINS, C2.classify(with(rax, "slope.mean", 23)));
        assertEquals(TerrainClass.HILLS, C2.classify(with(rax, "slope.mean", 22.99)));
        // steep but low (pre-Alpine gorge country below 1,000 m median) stays hills
        assertEquals(TerrainClass.HILLS, C2.classify(with(rax, "elev.p50", 999)));
        // the high-median rule now starts at 1,700 m
        TileFacts plateau = new TileFacts(0, 0, 0, 0.07, 20, 0.06, 0.19, 1539, 1747, 1927);
        assertEquals(new TerrainClassifier.Result(TerrainClass.MOUNTAINS, Rule.MOUNTAINS_HIGH), C2.evaluate(plateau));
        assertEquals(TerrainClass.HILLS, C2.classify(with(plateau, "elev.p50", 1699)));
    }

    @Test
    void evaluateAllUsesNeighbours() {
        // a valley head tile (index 0) at (0,0) with a narrow floor; its ring of neighbours decides
        TileFacts v = new TileFacts(0, 0, 0.01, 0.06, 26, 0.03, 0.4, 900, 1250, 1600);
        TileFacts low = new TileFacts(0, 0, 0.05, 0.6, 5, 0.6, 0.0, 500, 520, 560);
        TileFacts high = new TileFacts(0, 0, 0, 0.01, 30, 0.01, 0.5, 1500, 1900, 2300);
        List<Hex> tiles = new ArrayList<>(List.of(new Hex(0, 0)));
        tiles.addAll(new Hex(0, 0).neighbours());
        // massif: five neighbours lie lower, one is unknown (not in the list) → 0 of 5 enclose → mountains
        List<TileFacts> massif = List.of(v, low, low, low, low, low, low);
        TerrainClassifier.Result[] r = C2.evaluateAll(tiles.subList(0, 6), massif.subList(0, 6));
        assertEquals(TerrainClass.MOUNTAINS, r[0].terrain());
        assertEquals(TerrainClass.PLAINS, r[1].terrain());
        // valley: three neighbours are higher → valley; deterministic in any tile order
        List<TileFacts> valley = List.of(v, high, low, high, low, high, low);
        assertEquals(TerrainClass.VALLEY, C2.evaluateAll(tiles, valley)[0].terrain());
        List<Hex> rev = new ArrayList<>(tiles);
        java.util.Collections.reverse(rev);
        List<TileFacts> revFacts = new ArrayList<>(valley);
        java.util.Collections.reverse(revFacts);
        assertEquals(TerrainClass.VALLEY, C2.evaluateAll(rev, revFacts)[6].terrain());
        assertThrows(IllegalArgumentException.class, () -> C2.evaluateAll(tiles, valley.subList(0, 3)));
        assertThrows(IllegalArgumentException.class,
                () -> C2.evaluateAll(List.of(new Hex(0, 0), new Hex(0, 0)), List.of(v, v)));
    }

    @Test
    void newParamsAreValidated() {
        assertThrows(IllegalArgumentException.class, () -> new TerrainClassifier.Params(0.5, 0.15, 0.15, 1450, 500,
                0.2, 0.035, 0.22, 0.35, 1700, 10, 0.5, 700, 250, 0.05, 7, 100, 23, 1000));
        assertThrows(IllegalArgumentException.class, () -> new TerrainClassifier.Params(0.5, 0.15, 0.15, 1450, 500,
                0.2, 0.035, 0.22, 0.35, 1700, 10, 0.5, 700, 250, 0.05, 3, -1, 23, 1000));
        assertThrows(IllegalArgumentException.class, () -> new TerrainClassifier.Params(0.5, 0.15, 0.15, 1450, 500,
                0.2, 0.035, 0.22, 0.35, 1700, 10, 0.5, 700, 250, 1.5, 3, 100, 23, 1000));
        assertThrows(IllegalArgumentException.class, () -> new TerrainClassifier.Params(0.5, 0.15, 0.15, 1450, 500,
                0.2, 0.035, 0.22, 0.35, 1700, 10, 0.5, 700, 250, 0.05, 3, 100, Double.NaN, 1000));
    }

    @Test
    void paramsAreValidated() {
        assertThrows(IllegalArgumentException.class, () -> new TerrainClassifier.Params(1.5, 0.15, 0.15, 1450, 500,
                0.2, 0.035, 0.25, 0.35, 1800, 10, 0.5, 700));
        assertThrows(IllegalArgumentException.class, () -> new TerrainClassifier.Params(0.5, 0.15, 0.15, Double.NaN,
                500, 0.2, 0.035, 0.25, 0.35, 1800, 10, 0.5, 700));
    }

    @Test
    void passableClasses() {
        for (TerrainClass c : TerrainClass.values()) {
            boolean blocked = c == TerrainClass.WATER || c == TerrainClass.GLACIER || c == TerrainClass.MOUNTAINS;
            assertEquals(!blocked, c.passable(), c.code());
            assertEquals(c, TerrainClass.ofCode(c.code()));
        }
    }

    // ------------------------------------------------------------------ corridors

    static final CorridorRules R = new CorridorRules(new CorridorRules.Params(
            Map.of("motorway", 1, "trunk", 1, "primary", 1, "secondary", 2), 1));

    @Test
    void corridorKindAndCost() {
        assertEquals(new Corridor("road", 1), R.corridor(new Crossing("motorway", false, false, false)));
        assertEquals(new Corridor("road", 1), R.corridor(new Crossing("trunk", false, true, false)));
        assertEquals(new Corridor("road", 1), R.corridor(new Crossing("primary", false, false, true)));
        assertEquals(new Corridor("road", 2), R.corridor(new Crossing("secondary", false, false, false)));
        assertEquals(new Corridor("rail", 1), R.corridor(new Crossing(null, true, true, false)));
        assertEquals(new Corridor("road+rail", 1), R.corridor(new Crossing("secondary", true, false, false)));
        assertEquals(new Corridor("road+rail", 1), R.corridor(new Crossing("motorway", true, true, false)));
        assertNull(R.corridor(new Crossing(null, false, false, false)));
        assertNull(R.corridor(new Crossing("tertiary", false, false, false)));
    }

    @Test
    void railCostCanBeHigher() {
        CorridorRules r = new CorridorRules(new CorridorRules.Params(Map.of("secondary", 2), 3));
        assertEquals(new Corridor("road+rail", 2), r.corridor(new Crossing("secondary", true, false, false)));
        assertEquals(new Corridor("rail", 3), r.corridor(new Crossing("primary", true, false, false)));
        assertThrows(IllegalArgumentException.class, () -> new CorridorRules.Params(Map.of("motorway", 0), 1));
    }

    // ------------------------------------------------------------------ passability

    /**
     * A 5 × 1 strip (q = 0..4, r = 0) plus a row above (q = 0..4, r = 1): valley — mountains — valley in the lower
     * row, all mountains above.
     */
    static List<Hex> strip() {
        List<Hex> t = new ArrayList<>();
        for (int r = 0; r <= 1; r++) {
            for (int q = 0; q < 5; q++) {
                t.add(new Hex(q, r));
            }
        }
        return t;
    }

    @Test
    void mountainsSplitAndCorridorsJoin() {
        List<Hex> tiles = strip();
        boolean[] pass = new boolean[tiles.size()];
        pass[0] = true;
        pass[1] = true;
        pass[3] = true;
        pass[4] = true; // tile 2 (2,0) and the whole upper row are mountains
        Passability split = Passability.compute(tiles, pass, Map.of());
        assertTrue(split.connected(0, 1));
        assertFalse(split.connected(1, 3));
        assertTrue(split.connected(3, 4));
        assertEquals(1 + 1 + 1 + 5, split.componentCount()); // {0,1}, {2}, {3,4}, 5 upper singletons
        assertEquals(0, split.component(0));
        assertEquals(2, split.componentSize(0));
        assertEquals(4, split.passableTileCount());

        // a pass road over the mountain tile: (1,0)→E→(2,0) and (2,0)→E→(3,0)
        Map<Edge, Corridor> corr = new HashMap<>();
        corr.put(new Edge(new Hex(1, 0), Direction.E), new Corridor("road", 1));
        corr.put(new Edge(new Hex(2, 0), Direction.E), new Corridor("road", 1));
        Passability joined = Passability.compute(tiles, pass, corr);
        assertTrue(joined.connected(0, 4));
        assertTrue(joined.edgePassable(new Edge(new Hex(3, 0), Direction.W))); // same edge, other side
        assertFalse(joined.edgePassable(new Edge(new Hex(2, 0), Direction.NE)));
        assertFalse(joined.tilePassable(2));

        // a corridor on only one side of the mountain tile does not connect
        Passability half = Passability.compute(tiles, pass, Map.of(new Edge(new Hex(1, 0), Direction.E), "x"));
        assertTrue(half.connected(1, 2));
        assertFalse(half.connected(1, 3));
    }

    @Test
    void componentsAreDeterministicAndEdgesOutsideIgnored() {
        List<Hex> tiles = strip();
        boolean[] pass = new boolean[tiles.size()];
        java.util.Arrays.fill(pass, true);
        Passability all = Passability.compute(tiles, pass, Map.of(new Edge(new Hex(4, 1), Direction.E), "x"));
        assertEquals(1, all.componentCount());
        assertEquals(10, all.componentSize(0));
        assertFalse(all.edgePassable(new Edge(new Hex(4, 1), Direction.E))); // leads outside
        assertEquals(-1, all.indexOf(new Hex(9, 9)));
        assertThrows(IllegalArgumentException.class, () -> Passability.compute(tiles, pass,
                Map.of(new Edge(new Hex(1, 0), Direction.W), "x")));
        assertThrows(IllegalArgumentException.class, () -> Passability.compute(tiles, new boolean[3], Map.of()));
    }
}
