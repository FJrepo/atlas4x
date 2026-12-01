package dev.atlas4x.core.rules;

import dev.atlas4x.core.grid.Hex;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;

/**
 * Terrain by area share (docs/ruleset.md#terrain-classes-by-area-share). Rules are tried in this order; the first match wins:
 *
 * <ol>
 *   <li><b>water</b>: water share ≥ {@code water.minShare}, unless the land part of the tile is built up
 *       (built share / land share ≥ {@code water.settledLandMinBuiltShare}): lake-shore towns such as Bregenz stay
 *       land;</li>
 *   <li><b>glacier</b>: glacier share ≥ {@code glacier.minShare};</li>
 *   <li><b>valley</b>: a real valley floor with mountains rising inside the tile, the floor (elevation p10) at most
 *       {@code valley.maxFloorElevation}, and either
 *       <ul>
 *         <li>a <b>broad</b> floor: valley-floor share ≥ {@code valley.broadMinLowlandShare}, relief (p90 − p10) ≥
 *             {@code valley.broadMinRelief} and some steep slopes (share of slopes &gt; 30° ≥
 *             {@code valley.broadMinSteepShare}): the Walgau, the Inn valley at Innsbruck, the Wachau; or</li>
 *         <li>a <b>narrow</b> floor between steep slopes: relief ≥ {@code valley.minRelief}, valley-floor share ≥
 *             {@code valley.narrowMinLowlandShare} and steep share ≥ {@code valley.narrowMinSteepShare} (Klostertal,
 *             Montafon, Stanzertal), <b>enclosed</b> by higher ground: at least
 *             {@code valley.narrowMinEnclosingNeighbours} of the six neighbours have a floor no lower than this
 *             tile's floor − {@code valley.enclosingTolerance}. A narrow "floor" above the floors of most neighbours
 *             is the flank or plateau of a massif (Ötscher, Schneeberg, Dobratsch), not a valley. Neighbours outside
 *             the tile list or without facts are left out and the count is scaled to six (enclosing × 6 ≥ minimum ×
 *             known), so a tile at the edge of a world is judged by the neighbours it has and gets the same class as
 *             in a larger world where the missing neighbours resemble the known ones; without any known neighbour
 *             the condition holds;</li>
 *       </ul>
 *   </li>
 *   <li><b>mountains</b>: steep share ≥ {@code mountains.minSteepShare}, or median elevation ≥
 *       {@code mountains.minMedianElevation}, or <b>rugged</b>: mean slope ≥ {@code mountains.ruggedMinMeanSlope} and
 *       median elevation ≥ {@code mountains.ruggedMinMedianElevation} (forested limestone and crystalline ranges whose
 *       slopes are steep on average but rarely above 30°);</li>
 *   <li><b>hills</b>: mean slope ≥ {@code hills.minMeanSlope};</li>
 *   <li><b>plains</b>: flat share ≥ {@code plains.minFlatShare} and median elevation &lt;
 *       {@code plains.maxMedianElevation};</li>
 *   <li><b>grassland</b>: everything else.</li>
 * </ol>
 *
 * Deterministic and pure: the same facts (of the tile and its neighbours) and parameters always give the same class.
 * {@link #evaluateAll} classifies a whole world; {@link #evaluate(TileFacts)} classifies one tile without neighbour
 * information (the enclosure condition then holds).
 */
public final class TerrainClassifier {

    /** Value of a rule threshold that switches the rule off (e.g. no rugged-mountains rule). */
    public static final double OFF = Double.POSITIVE_INFINITY;

    /**
     * Thresholds (see {@code rulesets/default/ruleset.yaml} for the tuned values and their rationale).
     *
     * @param waterMinShare                    water if water share ≥ this
     * @param settledLandMinBuiltShare         …unless built share / land share ≥ this (lake-shore towns stay land)
     * @param glacierMinShare                  glacier if glacier share ≥ this
     * @param valleyMaxFloorElevation          valley needs elevation p10 ≤ this (m)
     * @param valleyMinRelief                  narrow floor: relief p90 − p10 ≥ this (m)
     * @param valleyBroadMinLowlandShare       broad floor: valley-floor share ≥ this
     * @param valleyNarrowMinLowlandShare      narrow floor: valley-floor share ≥ this
     * @param valleyNarrowMinSteepShare        …together with a share of slopes &gt; 30° ≥ this
     * @param mountainsMinSteepShare           mountains if share of slopes &gt; 30° ≥ this
     * @param mountainsMinMedianElevation      …or median elevation ≥ this (m)
     * @param hillsMinMeanSlope                hills if mean slope ≥ this (°)
     * @param plainsMinFlatShare               plains if share of slopes &lt; 5° ≥ this
     * @param plainsMaxMedianElevation         …and median elevation &lt; this (m)
     * @param valleyBroadMinRelief             broad floor: relief ≥ this (m)
     * @param valleyBroadMinSteepShare         broad floor: share of slopes &gt; 30° ≥ this (mountains rise inside)
     * @param valleyNarrowMinEnclosingNeighbours narrow floor: at least this many of the 6 neighbours enclose it (0–6;
     *                                         0 = no neighbour condition)
     * @param valleyEnclosingTolerance         a neighbour encloses if its p10 ≥ this tile's p10 − this (m, ≥ 0)
     * @param mountainsRuggedMinMeanSlope      rugged mountains: mean slope ≥ this (°; {@link #OFF} = no rule)
     * @param mountainsRuggedMinMedianElevation …and median elevation ≥ this (m)
     */
    public record Params(double waterMinShare, double settledLandMinBuiltShare, double glacierMinShare,
            double valleyMaxFloorElevation, double valleyMinRelief, double valleyBroadMinLowlandShare,
            double valleyNarrowMinLowlandShare, double valleyNarrowMinSteepShare,
            double mountainsMinSteepShare, double mountainsMinMedianElevation, double hillsMinMeanSlope,
            double plainsMinFlatShare, double plainsMaxMedianElevation, double valleyBroadMinRelief,
            double valleyBroadMinSteepShare, int valleyNarrowMinEnclosingNeighbours, double valleyEnclosingTolerance,
            double mountainsRuggedMinMeanSlope, double mountainsRuggedMinMedianElevation) {

        public Params {
            share("water.minShare", waterMinShare);
            share("water.settledLandMinBuiltShare", settledLandMinBuiltShare);
            share("glacier.minShare", glacierMinShare);
            share("valley.broadMinLowlandShare", valleyBroadMinLowlandShare);
            share("valley.narrowMinLowlandShare", valleyNarrowMinLowlandShare);
            share("valley.narrowMinSteepShare", valleyNarrowMinSteepShare);
            share("valley.broadMinSteepShare", valleyBroadMinSteepShare);
            share("mountains.minSteepShare", mountainsMinSteepShare);
            share("plains.minFlatShare", plainsMinFlatShare);
            finite("valley.maxFloorElevation", valleyMaxFloorElevation);
            finite("valley.minRelief", valleyMinRelief);
            finite("valley.broadMinRelief", valleyBroadMinRelief);
            finite("mountains.minMedianElevation", mountainsMinMedianElevation);
            finite("hills.minMeanSlope", hillsMinMeanSlope);
            finite("plains.maxMedianElevation", plainsMaxMedianElevation);
            if (valleyNarrowMinEnclosingNeighbours < 0 || valleyNarrowMinEnclosingNeighbours > 6) {
                throw new IllegalArgumentException("valley.narrowMinEnclosingNeighbours must be 0..6: "
                        + valleyNarrowMinEnclosingNeighbours);
            }
            if (!(valleyEnclosingTolerance >= 0) || Double.isInfinite(valleyEnclosingTolerance)) {
                throw new IllegalArgumentException("valley.enclosingTolerance must be a finite number ≥ 0: "
                        + valleyEnclosingTolerance);
            }
            if (Double.isNaN(mountainsRuggedMinMeanSlope) || mountainsRuggedMinMeanSlope == Double.NEGATIVE_INFINITY) {
                throw new IllegalArgumentException("mountains.ruggedMinMeanSlope must be a number or OFF: "
                        + mountainsRuggedMinMeanSlope);
            }
            finite("mountains.ruggedMinMedianElevation", mountainsRuggedMinMedianElevation);
        }

        /**
         * The thresholds of ruleset 0.1 (rules-0.1.0): one relief threshold for broad and narrow floors, no steep
         * share for broad floors, no neighbour condition and no rugged-mountains rule.
         */
        public Params(double waterMinShare, double settledLandMinBuiltShare, double glacierMinShare,
                double valleyMaxFloorElevation, double valleyMinRelief, double valleyBroadMinLowlandShare,
                double valleyNarrowMinLowlandShare, double valleyNarrowMinSteepShare, double mountainsMinSteepShare,
                double mountainsMinMedianElevation, double hillsMinMeanSlope, double plainsMinFlatShare,
                double plainsMaxMedianElevation) {
            this(waterMinShare, settledLandMinBuiltShare, glacierMinShare, valleyMaxFloorElevation, valleyMinRelief,
                    valleyBroadMinLowlandShare, valleyNarrowMinLowlandShare, valleyNarrowMinSteepShare,
                    mountainsMinSteepShare, mountainsMinMedianElevation, hillsMinMeanSlope, plainsMinFlatShare,
                    plainsMaxMedianElevation, valleyMinRelief, 0, 0, 0, OFF, 0);
        }

        private static void share(String name, double v) {
            if (!(v >= 0 && v <= 1)) {
                throw new IllegalArgumentException(name + " must be a share in [0, 1]: " + v);
            }
        }

        private static void finite(String name, double v) {
            if (!Double.isFinite(v)) {
                throw new IllegalArgumentException(name + " must be a finite number: " + v);
            }
        }
    }

    /** Rule ids (which rule decided), for logs and docs. */
    public enum Rule {
        WATER, SETTLED_SHORE, GLACIER, VALLEY_BROAD, VALLEY_NARROW, MOUNTAINS_STEEP, MOUNTAINS_HIGH, MOUNTAINS_RUGGED,
        HILLS, PLAINS, GRASSLAND, NO_FACTS
    }

    /** The class (null without facts) and the rule that decided it. */
    public record Result(TerrainClass terrain, Rule rule) {
    }

    private static final double[] UNKNOWN_NEIGHBOURS = {Double.NaN, Double.NaN, Double.NaN, Double.NaN, Double.NaN,
        Double.NaN};

    private final Params p;

    public TerrainClassifier(Params params) {
        this.p = Objects.requireNonNull(params, "params");
    }

    public Params params() {
        return p;
    }

    /** The terrain class, or null if a fact is missing (no neighbour information). */
    public TerrainClass classify(TileFacts f) {
        return evaluate(f).terrain();
    }

    /** The terrain class and the deciding rule, without neighbour information (the enclosure condition holds). */
    public Result evaluate(TileFacts f) {
        return evaluate(f, UNKNOWN_NEIGHBOURS);
    }

    /**
     * Classifies every tile of a world, using each tile's neighbours for the enclosure condition of narrow valleys.
     *
     * @param tiles tiles (distinct), in any order
     * @param facts facts per tile, same order and size
     * @return the result per tile, same order
     */
    public Result[] evaluateAll(List<Hex> tiles, List<TileFacts> facts) {
        if (tiles.size() != facts.size()) {
            throw new IllegalArgumentException("tiles has " + tiles.size() + " entries, facts " + facts.size());
        }
        Map<Hex, Integer> index = new HashMap<>(tiles.size() * 2);
        for (int i = 0; i < tiles.size(); i++) {
            if (index.put(tiles.get(i), i) != null) {
                throw new IllegalArgumentException("duplicate tile " + tiles.get(i).key());
            }
        }
        Result[] out = new Result[tiles.size()];
        double[] floors = new double[6];
        for (int i = 0; i < tiles.size(); i++) {
            List<Hex> nbs = tiles.get(i).neighbours();
            for (int d = 0; d < 6; d++) {
                Integer j = index.get(nbs.get(d));
                floors[d] = j == null ? Double.NaN : facts.get(j).elevP10();
            }
            out[i] = evaluate(facts.get(i), floors);
        }
        return out;
    }

    /**
     * The terrain class and the deciding rule.
     *
     * @param f              the tile's facts
     * @param neighbourFloors elevation p10 of the six neighbours (any order); {@code NaN} = unknown (left out)
     */
    public Result evaluate(TileFacts f, double[] neighbourFloors) {
        if (neighbourFloors.length != 6) {
            throw new IllegalArgumentException("expected 6 neighbour floors, got " + neighbourFloors.length);
        }
        if (!f.complete()) {
            return new Result(null, Rule.NO_FACTS);
        }
        boolean settledShore = false;
        if (f.waterShare() >= p.waterMinShare()) {
            double land = 1 - f.waterShare();
            settledShore = land > 0 && f.builtShare() / land >= p.settledLandMinBuiltShare();
            if (!settledShore) {
                return new Result(TerrainClass.WATER, Rule.WATER);
            }
        }
        if (f.glacierShare() >= p.glacierMinShare()) {
            return new Result(TerrainClass.GLACIER, Rule.GLACIER);
        }
        Result land = land(f, neighbourFloors);
        return settledShore ? new Result(land.terrain(), Rule.SETTLED_SHORE) : land;
    }

    /**
     * True if the floor is enclosed: of the known neighbours (floor not {@code NaN}), those whose floor is no lower than
     * this tile's floor − tolerance, scaled to six, reach the minimum ({@code enclosing × 6 ≥ minimum × known}); true
     * without any known neighbour.
     */
    boolean enclosed(TileFacts f, double[] neighbourFloors) {
        int known = 0;
        int enclosing = 0;
        for (double floor : neighbourFloors) {
            if (Double.isNaN(floor)) {
                continue;
            }
            known++;
            if (floor >= f.elevP10() - p.valleyEnclosingTolerance()) {
                enclosing++;
            }
        }
        return known == 0 || enclosing * 6 >= p.valleyNarrowMinEnclosingNeighbours() * known;
    }

    private Result land(TileFacts f, double[] neighbourFloors) {
        if (f.elevP10() <= p.valleyMaxFloorElevation()) {
            if (f.lowlandShare() >= p.valleyBroadMinLowlandShare() && f.relief() >= p.valleyBroadMinRelief()
                    && f.steepShare() >= p.valleyBroadMinSteepShare()) {
                return new Result(TerrainClass.VALLEY, Rule.VALLEY_BROAD);
            }
            if (f.lowlandShare() >= p.valleyNarrowMinLowlandShare() && f.relief() >= p.valleyMinRelief()
                    && f.steepShare() >= p.valleyNarrowMinSteepShare()
                    && enclosed(f, neighbourFloors)) {
                return new Result(TerrainClass.VALLEY, Rule.VALLEY_NARROW);
            }
        }
        if (f.steepShare() >= p.mountainsMinSteepShare()) {
            return new Result(TerrainClass.MOUNTAINS, Rule.MOUNTAINS_STEEP);
        }
        if (f.elevP50() >= p.mountainsMinMedianElevation()) {
            return new Result(TerrainClass.MOUNTAINS, Rule.MOUNTAINS_HIGH);
        }
        if (f.slopeMean() >= p.mountainsRuggedMinMeanSlope()
                && f.elevP50() >= p.mountainsRuggedMinMedianElevation()) {
            return new Result(TerrainClass.MOUNTAINS, Rule.MOUNTAINS_RUGGED);
        }
        if (f.slopeMean() >= p.hillsMinMeanSlope()) {
            return new Result(TerrainClass.HILLS, Rule.HILLS);
        }
        if (f.flatShare() >= p.plainsMinFlatShare() && f.elevP50() < p.plainsMaxMedianElevation()) {
            return new Result(TerrainClass.PLAINS, Rule.PLAINS);
        }
        return new Result(TerrainClass.GRASSLAND, Rule.GRASSLAND);
    }
}
