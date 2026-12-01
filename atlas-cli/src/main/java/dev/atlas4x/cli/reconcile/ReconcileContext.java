package dev.atlas4x.cli.reconcile;

import dev.atlas4x.cli.common.AtlasPaths;
import dev.atlas4x.cli.common.InputLineage.Input;
import dev.atlas4x.cli.facts.FactsSchema;
import dev.atlas4x.cli.stage.Db;
import dev.atlas4x.cli.stage.StageContext;
import dev.atlas4x.cli.world.World;
import dev.atlas4x.core.grid.HexGrid;
import java.nio.file.Path;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.function.Consumer;

/**
 * State shared by the reconcile steps: world, database, tools, the target schema ({@code w_<world>}, or a scratch
 * schema for {@code atlas verify --rebuild}), the scratch directory for raster exports, and the checks collected for
 * the lineage record.
 */
public final class ReconcileContext {

    private final World world;
    private final AtlasPaths paths;
    private final Db db;
    private final dev.atlas4x.cli.stage.Tools tools;
    private final String schema;
    private final Path workDir;
    private final Consumer<String> log;
    private final HexGrid grid = HexGrid.eu3035();
    private final Map<String, Object> checks = new LinkedHashMap<>();
    private final Map<String, List<Input>> layerInputs = new LinkedHashMap<>();

    public ReconcileContext(World world, AtlasPaths paths, Db db, dev.atlas4x.cli.stage.Tools tools, String schema,
            Consumer<String> log) {
        this.world = world;
        this.paths = paths;
        this.db = db;
        this.tools = tools;
        this.schema = FactsSchema.check(schema);
        this.workDir = FactsSchema.workDir(paths, world.id(), schema);
        this.log = log;
    }

    public World world() {
        return world;
    }

    public AtlasPaths paths() {
        return paths;
    }

    public Db db() {
        return db;
    }

    public dev.atlas4x.cli.stage.Tools tools() {
        return tools;
    }

    /** Target schema, already validated ({@code w_[a-z0-9_]+}). */
    public String schema() {
        return schema;
    }

    public Path workDir() {
        return workDir;
    }

    public HexGrid grid() {
        return grid;
    }

    public void log(String line) {
        log.accept(line);
    }

    /** Checks and totals recorded in the lineage table ({@code run.checks}) and printed in the summary. */
    public Map<String, Object> checks() {
        return checks;
    }

    public void check(String key, Object value) {
        checks.put(key, value);
    }

    /** Record a layer's pinned repository inputs read directly by a reconcile step. */
    public void recordLayerInputs(String layer, List<Input> inputs) {
        layerInputs.put(layer, List.copyOf(inputs));
    }

    Map<String, List<Input>> layerInputs() {
        return layerInputs;
    }

    /** Release bbox (EPSG:3035). */
    public double[] bbox() {
        List<Double> b = world.bbox().epsg3035();
        return new double[] {b.get(0), b.get(1), b.get(2), b.get(3)};
    }

    /** Staging bbox (bbox + halo), the extent of the staged rasters. */
    public double[] stagingBbox() {
        return world.bbox().epsg3035WithHalo(world.stagingHaloM());
    }

    public String stagingEnvelopeSql() {
        return StageContext.envelopeSql(stagingBbox());
    }

    /** SQL array of the loaded countries in precedence order. */
    public String loadedCountriesSql() {
        return countryArraySql(world.loadedCountries());
    }

    public static String countryArraySql(List<String> codes) {
        for (String c : codes) {
            if (!c.matches("[A-Z]{2}")) {
                throw new IllegalStateException("country code " + c);
            }
        }
        return codes.isEmpty() ? "ARRAY[]::text[]"
                : "ARRAY['" + String.join("', '", codes) + "']::text[]";
    }

    /** SQL rank of an ISO column in the precedence order (1 = first country; unknown codes last). */
    public String precedenceSql(String isoColumn) {
        return "coalesce(array_position(" + loadedCountriesSql() + ", " + isoColumn + "), 1000)";
    }

    /** Replaces every {@code {s}} in an SQL template by the schema name. */
    public String sql(String template) {
        return template.replace("{s}", schema);
    }
}
