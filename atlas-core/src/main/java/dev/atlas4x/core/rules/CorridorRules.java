package dev.atlas4x.core.rules;

import java.util.Map;
import java.util.Objects;

/**
 * Corridor rules: the road and rail crossings of one tile edge (facts, {@code edges/crossings.json}) → a corridor with
 * a kind and a movement cost ({@code edges/corridors.json}), or none.
 *
 * <p>A corridor exists if a road of a class listed in {@link Params#roadCost()} or a railway crosses the edge.
 * Tunnels and bridges count like any other crossing: the Arlberg road and rail tunnels are corridors. The cost is the
 * cheapest of the crossing road's class cost and the rail cost.
 */
public final class CorridorRules {

    /** Corridor kinds as written to {@code edges/corridors.json}. */
    public static final String ROAD = "road";
    public static final String RAIL = "rail";
    public static final String ROAD_RAIL = "road+rail";

    /**
     * Parameters.
     *
     * @param roadCost cost per OSM highway class (e.g. motorway 1 … secondary 2); classes not listed make no corridor
     * @param railCost cost of a railway crossing (main or branch line)
     */
    public record Params(Map<String, Integer> roadCost, int railCost) {

        public Params {
            roadCost = Map.copyOf(Objects.requireNonNull(roadCost, "roadCost"));
            roadCost.forEach((k, v) -> {
                if (v < 1) {
                    throw new IllegalArgumentException("road cost of " + k + " must be ≥ 1: " + v);
                }
            });
            if (railCost < 1) {
                throw new IllegalArgumentException("rail cost must be ≥ 1: " + railCost);
            }
        }
    }

    /**
     * The facts of one crossed edge.
     *
     * @param road   highest road class crossing the edge (motorway, trunk, primary, secondary) or null
     * @param rail   true if a main or branch railway crosses the edge
     * @param tunnel true if any crossing is a tunnel
     * @param bridge true if any crossing is a bridge
     */
    public record Crossing(String road, boolean rail, boolean tunnel, boolean bridge) {
    }

    /** A corridor: kind ({@link #ROAD}, {@link #RAIL} or {@link #ROAD_RAIL}) and movement cost (≥ 1). */
    public record Corridor(String kind, int cost) {
    }

    private final Params params;

    public CorridorRules(Params params) {
        this.params = Objects.requireNonNull(params, "params");
    }

    public Params params() {
        return params;
    }

    /** The corridor over an edge with these crossings, or null if none of them qualifies. */
    public Corridor corridor(Crossing c) {
        Integer road = c.road() == null ? null : params.roadCost().get(c.road());
        if (road == null && !c.rail()) {
            return null;
        }
        if (road == null) {
            return new Corridor(RAIL, params.railCost());
        }
        if (!c.rail()) {
            return new Corridor(ROAD, road);
        }
        return new Corridor(ROAD_RAIL, Math.min(road, params.railCost()));
    }
}
