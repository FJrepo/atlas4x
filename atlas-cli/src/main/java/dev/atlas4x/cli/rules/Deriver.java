package dev.atlas4x.cli.rules;

import dev.atlas4x.cli.common.Mappers;
import dev.atlas4x.cli.facts.FactsSchema;
import dev.atlas4x.cli.stage.Db;
import dev.atlas4x.cli.stage.DbLease;
import dev.atlas4x.core.grid.Direction;
import dev.atlas4x.core.grid.Edge;
import dev.atlas4x.core.grid.Hex;
import dev.atlas4x.core.rules.CorridorRules;
import dev.atlas4x.core.rules.CorridorRules.Corridor;
import dev.atlas4x.core.rules.CorridorRules.Crossing;
import dev.atlas4x.core.rules.Passability;
import dev.atlas4x.core.rules.TerrainClass;
import dev.atlas4x.core.rules.TerrainClassifier;
import dev.atlas4x.core.rules.TileFacts;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import java.util.function.Consumer;

/**
 * {@code atlas derive}: facts schema {@code w_<world>} + ruleset → derived tables in the same schema. Terrain class and
 * passability per tile ({@code derived_tile_metric}), corridors per canonical edge ({@code derived_corridor}) and the
 * run with the ruleset hash ({@code derived_run}). Rows of other rulesets are kept; re-running replaces the rows of this
 * ruleset in one transaction. {@code atlas reconcile} drops the schema, so derive runs after every reconcile.
 */
public final class Deriver {

    public static final String TERRAIN = "terrain.class";
    public static final String PASSABLE = "terrain.passable";

    private final Db db;
    private final String schema;
    private final Ruleset ruleset;
    private final Consumer<String> log;

    public Deriver(Db db, String schema, Ruleset ruleset, Consumer<String> log) {
        this.db = db;
        this.schema = FactsSchema.check(schema);
        this.ruleset = ruleset;
        this.log = log;
    }

    /** One crossed canonical edge (facts). */
    public record CrossingRow(int tile, Direction dir, Crossing crossing) {
    }

    /**
     * The derived world view.
     *
     * @param tiles     tiles in release order
     * @param terrain   class per tile (null without facts)
     * @param rules     deciding rule per tile
     * @param corridors corridor per canonical edge, in tile order then E, NE, NW
     * @param graph     passability graph and components
     */
    public record Result(List<Hex> tiles, TerrainClass[] terrain, TerrainClassifier.Rule[] rules,
            Map<Edge, Corridor> corridors, Passability graph) {

        /** Number of tiles per class, in legend order. */
        public Map<String, Integer> classCounts() {
            Map<String, Integer> m = new LinkedHashMap<>();
            for (TerrainClass c : TerrainClass.values()) {
                m.put(c.code(), 0);
            }
            int none = 0;
            for (TerrainClass c : terrain) {
                if (c == null) {
                    none++;
                } else {
                    m.merge(c.code(), 1, Integer::sum);
                }
            }
            if (none > 0) {
                m.put("none", none);
            }
            return m;
        }

        /** Corridor count per kind and cost, e.g. {@code road/1 → 120}. */
        public Map<String, Integer> corridorCounts() {
            Map<String, Integer> m = new TreeMap<>();
            corridors.values().forEach(c -> m.merge(c.kind() + "/" + c.cost(), 1, Integer::sum));
            return m;
        }
    }

    /** Pure derivation (no database): facts in {@link TileFacts#METRIC_IDS} order per tile. */
    public static Result compute(Ruleset ruleset, List<Hex> tiles, double[][] facts, List<CrossingRow> crossings) {
        TerrainClassifier classifier = new TerrainClassifier(ruleset.terrain());
        CorridorRules corridorRules = new CorridorRules(ruleset.corridors());
        CorridorRules passRoadRules = ruleset.tertiaryImpassableCost() == null ? null : new CorridorRules(
                new CorridorRules.Params(Map.of("tertiary", ruleset.tertiaryImpassableCost()),
                        ruleset.corridors().railCost()));
        int n = tiles.size();
        TerrainClass[] terrain = new TerrainClass[n];
        TerrainClassifier.Rule[] rules = new TerrainClassifier.Rule[n];
        boolean[] passable = new boolean[n];
        List<TileFacts> tileFacts = new ArrayList<>(n);
        Map<Hex, Integer> index = new HashMap<>();
        for (double[] f : facts) {
            tileFacts.add(TileFacts.of(f));
        }
        // neighbour-aware since rules-0.2.0 (enclosure of narrow valley floors)
        TerrainClassifier.Result[] results = classifier.evaluateAll(tiles, tileFacts);
        for (int i = 0; i < n; i++) {
            TerrainClassifier.Result r = results[i];
            terrain[i] = r.terrain();
            rules[i] = r.rule();
            passable[i] = r.terrain() != null && r.terrain().passable();
            index.put(tiles.get(i), i);
        }
        List<CrossingRow> sorted = new ArrayList<>(crossings);
        sorted.sort((a, b) -> a.tile() != b.tile() ? Integer.compare(a.tile(), b.tile())
                : Integer.compare(a.dir().ordinal(), b.dir().ordinal()));
        Map<Edge, Corridor> corridors = new LinkedHashMap<>();
        for (CrossingRow c : sorted) {
            Edge edge = new Edge(tiles.get(c.tile()), c.dir());
            Integer neighbour = index.get(edge.otherTile());
            boolean usePassRule = passRoadRules != null && "tertiary".equals(c.crossing().road())
                    && neighbour != null && (impassable(terrain[c.tile()]) || impassable(terrain[neighbour]));
            Corridor corridor = (usePassRule ? passRoadRules : corridorRules).corridor(c.crossing());
            if (corridor != null) {
                corridors.put(edge, corridor);
            }
        }
        Passability graph = Passability.compute(tiles, passable, corridors);
        return new Result(List.copyOf(tiles), terrain, rules, java.util.Collections.unmodifiableMap(corridors), graph);
    }

    private static boolean impassable(TerrainClass terrain) {
        return terrain != null && !terrain.passable();
    }

    /** Reads the facts, derives, writes the derived tables and returns the result. */
    public Result run() throws Exception {
        try (var lease = DbLease.exclusive(db, schema)) {
            return derive();
        }
    }

    private Result derive() throws Exception {
        if (!db.tableExists(schema, "run")) {
            throw new IllegalStateException("no reconciled facts in schema " + schema + ": run atlas reconcile first");
        }
        if (ruleset.lakeMinAreaKm2() != null && !db.tableExists(schema, "lake_tile_area")) {
            throw new IllegalStateException("no reconciled lake areas in " + schema + ": run atlas reconcile again");
        }
        if (ruleset.lakeTotalArea() && db.count("""
                SELECT count(*) FROM information_schema.columns
                WHERE table_schema = ? AND table_name = 'lake_tile_area' AND column_name = 'geom'
                """, schema) == 0) {
            throw new IllegalStateException("no reconciled lake geometry in " + schema + ": run atlas reconcile again");
        }
        List<Hex> tiles = new ArrayList<>();
        for (Map<String, Object> r : db.query("SELECT idx, q, r FROM " + schema + ".tile ORDER BY idx")) {
            if (((Number) r.get("idx")).intValue() != tiles.size()) {
                throw new IllegalStateException("tile indices are not 0..n-1");
            }
            tiles.add(new Hex(((Number) r.get("q")).intValue(), ((Number) r.get("r")).intValue()));
        }
        double[][] facts = new double[tiles.size()][TileFacts.METRIC_IDS.size()];
        for (double[] row : facts) {
            Arrays.fill(row, Double.NaN);
        }
        Map<String, Integer> col = new HashMap<>();
        for (int i = 0; i < TileFacts.METRIC_IDS.size(); i++) {
            col.put(TileFacts.METRIC_IDS.get(i), i);
        }
        int rows = 0;
        for (Map<String, Object> r : db.query("SELECT tile_idx, metric_id, value FROM " + schema
                + ".tile_metric WHERE metric_id = ANY (?::text[]) AND value IS NOT NULL",
                "{" + String.join(",", TileFacts.METRIC_IDS) + "}")) {
            facts[((Number) r.get("tile_idx")).intValue()][col.get((String) r.get("metric_id"))] =
                    ((Number) r.get("value")).doubleValue();
            rows++;
        }
        if (rows == 0) {
            throw new IllegalStateException("schema " + schema + " has none of the facts " + TileFacts.METRIC_IDS);
        }
        List<CrossingRow> crossings = new ArrayList<>();
        for (Map<String, Object> r : db.query("SELECT tile_idx, dir, road, rail, tunnel, bridge FROM " + schema
                + ".edge_crossing")) {
            crossings.add(new CrossingRow(((Number) r.get("tile_idx")).intValue(),
                    Direction.valueOf((String) r.get("dir")), new Crossing((String) r.get("road"),
                    Boolean.TRUE.equals(r.get("rail")), Boolean.TRUE.equals(r.get("tunnel")),
                    Boolean.TRUE.equals(r.get("bridge")))));
        }
        Result res = compute(ruleset, tiles, facts, crossings);
        write(res);
        return res;
    }

    private void write(Result res) throws Exception {
        String id = Db.lit(ruleset.id());
        StringBuilder sql = new StringBuilder();
        sql.append("""
                BEGIN;
                CREATE TABLE IF NOT EXISTS S.derived_run (ruleset_id text PRIMARY KEY, ruleset_sha256 text NOT NULL,
                    params jsonb NOT NULL, summary jsonb NOT NULL);
                CREATE TABLE IF NOT EXISTS S.derived_tile_metric (ruleset_id text NOT NULL, tile_idx int NOT NULL,
                    metric_id text NOT NULL, code text, rule text, PRIMARY KEY (ruleset_id, tile_idx, metric_id));
                CREATE TABLE IF NOT EXISTS S.derived_corridor (ruleset_id text NOT NULL, tile_idx int NOT NULL,
                    dir text NOT NULL CHECK (dir IN ('E', 'NE', 'NW')), kind text NOT NULL, cost int NOT NULL,
                    PRIMARY KEY (ruleset_id, tile_idx, dir));
                CREATE TABLE IF NOT EXISTS S.derived_lake (ruleset_id text NOT NULL, tile_idx int NOT NULL,
                    name text NOT NULL, area_km2 numeric NOT NULL, PRIMARY KEY (ruleset_id, tile_idx, name));
                CREATE TABLE IF NOT EXISTS S.derived_lake_shape (ruleset_id text NOT NULL, name text NOT NULL,
                    area_km2 numeric NOT NULL, label geometry(Point, 3035) NOT NULL,
                    water_tiles int[] NOT NULL,
                    overview geometry(MultiPolygon, 3035) NOT NULL, detail geometry(MultiPolygon, 3035) NOT NULL,
                    PRIMARY KEY (ruleset_id, name));
                """.replace("S.", schema + "."));
        for (String t : List.of("derived_run", "derived_tile_metric", "derived_corridor", "derived_lake",
                "derived_lake_shape")) {
            sql.append("DELETE FROM ").append(schema).append('.').append(t).append(" WHERE ruleset_id = ")
                    .append(id).append(";\n");
        }
        Map<Hex, Integer> index = new HashMap<>();
        for (int i = 0; i < res.tiles().size(); i++) {
            index.put(res.tiles().get(i), i);
        }
        List<String> values = new ArrayList<>();
        for (int i = 0; i < res.tiles().size(); i++) {
            TerrainClass c = res.terrain()[i];
            String rule = Db.lit(res.rules()[i].name().toLowerCase(java.util.Locale.ROOT));
            values.add("(" + id + ", " + i + ", " + Db.lit(TERRAIN) + ", " + (c == null ? "NULL" : Db.lit(c.code()))
                    + ", " + rule + ")");
            values.add("(" + id + ", " + i + ", " + Db.lit(PASSABLE) + ", "
                    + (c == null ? "NULL" : Db.lit(res.graph().tilePassable(i) ? "yes" : "no")) + ", " + rule + ")");
        }
        sql.append("INSERT INTO ").append(schema).append(".derived_tile_metric (ruleset_id, tile_idx, metric_id, code, "
                + "rule) VALUES\n").append(String.join(",\n", values)).append(";\n");
        if (!res.corridors().isEmpty()) {
            List<String> cv = new ArrayList<>();
            res.corridors().forEach((e, c) -> cv.add("(" + id + ", " + index.get(e.tile()) + ", "
                    + Db.lit(e.dir().name()) + ", " + Db.lit(c.kind()) + ", " + c.cost() + ")"));
            sql.append("INSERT INTO ").append(schema).append(".derived_corridor (ruleset_id, tile_idx, dir, kind, cost) "
                    + "VALUES\n").append(String.join(",\n", cv)).append(";\n");
        }
        if (ruleset.lakeMinAreaKm2() != null) {
            String lakeTable = schema + ".lake_tile_area";
            String thresholdColumn = "area_km2";
            if (ruleset.lakeTotalArea()) {
                // A centimetre absorbs hex-edge rounding while keeping distant lakes with the same name apart.
                sql.append("""
                        WITH fragments AS (
                            SELECT l.*, ST_ClusterDBSCAN(t.geom, 0.01, 1)
                                OVER (PARTITION BY l.name ORDER BY l.tile_idx) AS component
                            FROM %1$s.lake_tile_area l JOIN %1$s.tile t ON t.idx = l.tile_idx
                        ), lake_areas AS (
                            SELECT *, sum(area_km2::numeric) OVER (PARTITION BY name, component) AS lake_area
                            FROM fragments
                        )
                        """.formatted(schema));
                lakeTable = "lake_areas";
                thresholdColumn = "lake_area";
            }
            String landFeatures = """
                    INSERT INTO %1$s.derived_lake (ruleset_id, tile_idx, name, area_km2)
                    SELECT t.ruleset_id, l.tile_idx, l.name, greatest(0.001, round(l.area_km2::numeric, 3))
                    FROM %2$s l JOIN %1$s.derived_tile_metric t USING (tile_idx)
                    WHERE t.ruleset_id = %3$s AND t.metric_id = 'terrain.class' AND t.code <> 'water'
                      AND l.%4$s >= %5$s
                    """.formatted(schema, lakeTable, id, thresholdColumn, ruleset.lakeMinAreaKm2());
            if (ruleset.lakeTotalArea()) {
                sql.append(", land_features AS (").append(landFeatures).append(" RETURNING tile_idx, name)\n");
                LakeShapeDerivation.append(sql, schema, id);
            } else {
                sql.append(landFeatures).append(";\n");
            }
        }
        YieldDerivation.append(db, schema, ruleset, res.tiles().size(), sql);
        Map<String, Object> summary = new LinkedHashMap<>();
        summary.put("classes", res.classCounts());
        summary.put("corridors", res.corridorCounts());
        summary.put("passableTiles", res.graph().passableTileCount());
        summary.put("components", res.graph().componentCount());
        Map<String, Object> params = new LinkedHashMap<>();
        params.put("terrain", ruleset.terrain());
        params.put("corridors", ruleset.corridors());
        if (ruleset.tertiaryImpassableCost() != null) {
            params.put("tertiaryImpassableCost", ruleset.tertiaryImpassableCost());
        }
        if (ruleset.lakeMinAreaKm2() != null) {
            params.put("lakeMinAreaKm2", ruleset.lakeMinAreaKm2());
            if (ruleset.lakeTotalArea()) params.put("lakeTotalArea", true);
        }
        if (!ruleset.yields().isEmpty()) {
            params.put("yields", ruleset.yields());
        }
        sql.append("INSERT INTO ").append(schema).append(".derived_run (ruleset_id, ruleset_sha256, params, summary) "
                + "VALUES (").append(id).append(", ").append(Db.lit(ruleset.sha256())).append(", ")
                .append(Db.lit(Mappers.JSON.writeValueAsString(params))).append("::jsonb, ")
                .append(Db.lit(Mappers.JSON.writeValueAsString(summary))).append("::jsonb);\nCOMMIT;\n");
        db.exec(sql.toString());
        log.accept("  derived " + res.tiles().size() + " tiles, " + res.corridors().size() + " corridors into "
                + schema + ".derived_* (ruleset " + ruleset.id() + ")");
    }

    /** sha256 of the ruleset the schema was derived with, or null if this ruleset was never derived there. */
    public static String derivedSha256(Db db, String schema, String rulesetId) throws Exception {
        FactsSchema.check(schema);
        if (!db.tableExists(schema, "derived_run")) {
            return null;
        }
        List<Map<String, Object>> r = db.query("SELECT ruleset_sha256 FROM " + schema
                + ".derived_run WHERE ruleset_id = ?", rulesetId);
        return r.isEmpty() ? null : (String) r.getFirst().get("ruleset_sha256");
    }
}
