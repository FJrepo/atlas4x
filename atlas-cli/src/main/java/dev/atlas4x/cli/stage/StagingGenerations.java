package dev.atlas4x.cli.stage;

import dev.atlas4x.cli.common.Files2;
import dev.atlas4x.cli.common.Mappers;
import dev.atlas4x.cli.fetch.LockFile;
import dev.atlas4x.cli.stage.sources.DemStager;
import dev.atlas4x.cli.stage.sources.CountryFootprintStager;
import dev.atlas4x.cli.world.World;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.TreeSet;
import java.util.function.Consumer;
import java.util.stream.Stream;

/**
 * Staging generations (Flyway V2, docs/pipeline.md "Stage").
 *
 * <ul>
 *   <li>{@code atlas stage} builds a source into a new generation: schema {@code stg_<source>__g<id>} and raster
 *       directory {@code data/staging/<world>/generations/<source>__g<id>/}.</li>
 *   <li>Only after success is it <em>activated</em>: in one transaction, under the exclusive advisory lock
 *       {@link #LOCK_KEY}, the stable schema {@code stg_<source>} is recreated with one view per table of the
 *       generation (simple views: the planner inlines them, indexes of the generation are used), and the snapshot is
 *       recorded. A failed stage drops its generation; the active one is never touched.</li>
 *   <li>{@code atlas reconcile} takes a {@link ReadLease}: it holds the advisory lock in shared mode while it reads, and
 *       first activates exactly the generations recorded in its world's snapshots (when another world's staging is
 *       active). So no reader ever sees a half-restaged source, and activation waits for running readers.</li>
 *   <li>Superseded generations are dropped after a stage run ({@link #collectGarbage}). A completed facts
 *       run keeps its DEM generation for relief even after restaging.</li>
 * </ul>
 */
public final class StagingGenerations {

    /** Advisory lock key of the staging generations of a database ("ATLS" "GEN1"). */
    public static final long LOCK_KEY = 0x41544C5347454E31L;

    /** One generation row. */
    public record Generation(long id, String world, String source, String schema, Path rasterDir) {
    }

    private final Db db;

    public StagingGenerations(Db db) {
        this.db = db;
    }

    /** {@code sha256} over the sorted lines {@code <source>/<asset>/<file> <sha256>} of the pinned inputs. */
    public static String inputDigest(List<LockFile.Entry> entries) {
        TreeSet<String> lines = new TreeSet<>();
        entries.forEach(e -> lines.add(e.key() + " " + e.sha256()));
        return "sha256:" + Files2.sha256(String.join("\n", lines) + "\n");
    }

    static Map<String, Long> upstreamGenerations(Db db, World world, SourceStager stager) throws SQLException {
        Map<String, Long> ids = new java.util.TreeMap<>();
        for (String source : stager.upstreamSources(world)) {
            if (world.inputsOf(source).isEmpty()) {
                continue;
            }
            var id = db.scalar("""
                    SELECT max(generation_id) FROM meta.current_source_snapshot WHERE world = ? AND source_id = ?
                    """, world.id(), source);
            if (id != null) {
                ids.put(source, ((Number) id).longValue());
            }
        }
        return ids;
    }

    /** Stage-affecting settings for one source, compared structurally as JSONB. */
    private static String configuration(World world, String source, int version, Map<String, Long> upstream) {
        var config = Mappers.JSON.createObjectNode();
        config.put("stageVersion", version);
        config.set("upstreamGenerations", Mappers.JSON.valueToTree(upstream));
        config.put("gridId", world.gridId());
        config.set("bbox", Mappers.JSON.valueToTree(world.bbox()));
        config.put("stagingHaloM", world.stagingHaloM());
        if (CountryFootprintStager.supplies(source)) {
            config.set("countryCodes", Mappers.JSON.valueToTree(world.countries().stream()
                    .filter(c -> source.equals(c.boundarySource())).map(World.Country::code).sorted().toList()));
        }
        var assets = config.putArray("assets");
        for (World.Input input : world.inputsOrEmpty()) {
            if (!source.equals(input.source())) {
                continue;
            }
            var asset = assets.addObject();
            asset.put("asset", input.asset());
            asset.put("requiresCredential", input.requiresCredential());
            if (input.reuseSource() != null) {
                asset.put("reuseSource", input.reuseSource());
            }
            asset.set("items", Mappers.JSON.valueToTree(input.itemsOrEmpty()));
        }
        return Mappers.JSON.writeValueAsString(config);
    }

    /**
     * Fails before leasing when the generation belongs to different stage settings or pinned tuples.
     * A missing configuration (old staging database) also requires a restage.
     */
    public static void requireIdentity(Db db, long generationId, World world, String source,
            List<LockFile.Entry> entries) throws SQLException {
        var stager = Stagers.ALL.stream().filter(s -> s.source().equals(source)).findFirst()
                .orElseThrow(() -> new IllegalStateException("No stager for " + source));
        requireIdentity(db, generationId, world, stager, entries);
    }

    static void requireIdentity(Db db, long generationId, World world, SourceStager stager,
            List<LockFile.Entry> entries) throws SQLException {
        String source = stager.source();
        String expected = configuration(world, source, stager.stageVersion(), upstreamGenerations(db, world, stager));
        List<Map<String, Object>> matches = db.query("""
                SELECT stage_config = ?::jsonb AS same_config, input_digest = ? AS same_inputs
                FROM meta.staging_generation WHERE id = ? AND world = ? AND source_id = ?
                """, expected, inputDigest(entries), generationId, world.id(), source);
        String changed;
        if (matches.isEmpty()) {
            changed = "generation identity unavailable";
        } else if (!Boolean.TRUE.equals(matches.getFirst().get("same_config"))) {
            changed = "staging configuration changed or was never recorded";
        } else if (!Boolean.TRUE.equals(matches.getFirst().get("same_inputs"))) {
            changed = "pinned inputs changed";
        } else {
            return;
        }
        throw new IllegalStateException(source + ": " + changed + " (re-run atlas stage --world " + world.id()
                + " --source " + source + ")");
    }

    /** {@code stg_<source>__g<id>}. */
    public static String schemaOf(String source, long id) {
        return StageContext.schemaFor(source) + "__g" + id;
    }

    /** Creates a building generation with the current stage settings and pinned input tuple digest. */
    Generation create(World world, SourceStager stager, List<LockFile.Entry> inputs, Map<String, Long> upstream,
            Long stageRunId, Path worldStagingDir) throws SQLException {
        String source = stager.source();
        return create(world.id(), source, inputDigest(inputs), configuration(world, source, stager.stageVersion(),
                upstream), stageRunId, worldStagingDir);
    }

    private Generation create(String world, String source, String inputDigest, String stageConfig, Long stageRunId,
            Path worldStagingDir) throws SQLException {
        long id = ((Number) db.scalar("INSERT INTO meta.staging_generation (world, source_id, input_digest, "
                + "stage_config, stage_run_id) VALUES (?, ?, ?, ?::jsonb, ?) RETURNING id",
                world, source, inputDigest, stageConfig, stageRunId)).longValue();
        String schema = schemaOf(source, id);
        Path dir = worldStagingDir.resolve("generations").resolve(source + "__g" + id);
        db.update("UPDATE meta.staging_generation SET schema_name = ?, raster_dir = ? WHERE id = ?", schema,
                dir.toString(), id);
        db.exec("DROP SCHEMA IF EXISTS " + checked(schema) + " CASCADE; CREATE SCHEMA " + schema);
        return new Generation(id, world, source, schema, dir);
    }

    /** Work done in the activation transaction (e.g. recording the snapshot). */
    @FunctionalInterface
    public interface InTransaction {
        void run(Connection c) throws SQLException;
    }

    /**
     * Activates a successfully built generation and runs {@code alsoInTransaction} (the snapshot insert) in the same
     * transaction, under the exclusive advisory lock (waits for running reconciles).
     */
    public void activate(Generation g, InTransaction alsoInTransaction) throws SQLException {
        try (Connection c = db.dataSource().getConnection()) {
            boolean auto = c.getAutoCommit();
            c.setAutoCommit(false);
            try {
                exec(c, "SELECT pg_advisory_xact_lock(" + LOCK_KEY + ")");
                pointAlias(c, g.source(), g.id(), g.schema());
                try (PreparedStatement ps = c.prepareStatement("UPDATE meta.staging_generation SET status = 'ready', "
                        + "finished_at = now() WHERE id = ?")) {
                    ps.setLong(1, g.id());
                    ps.executeUpdate();
                }
                alsoInTransaction.run(c);
                c.commit();
            } catch (SQLException | RuntimeException e) {
                c.rollback();
                throw e;
            } finally {
                c.setAutoCommit(auto);
            }
        }
    }

    /** Called under the stage-run lock, so any previous incomplete run belongs to a dead session. */
    void sweepInterrupted(World world, Path worldStagingDir, Consumer<String> log) throws SQLException, IOException {
        for (var row : db.query("""
                SELECT id, source_id, raster_dir FROM meta.staging_generation
                WHERE world = ? AND status = 'building' ORDER BY id
                """, world.id())) {
            long id = ((Number) row.get("id")).longValue();
            String source = (String) row.get("source_id");
            String name = source + "__g" + id;
            Path dir = worldStagingDir.resolve("generations").resolve(name);
            if (row.get("raster_dir") instanceof String recorded) {
                dir = Path.of(recorded).toAbsolutePath().normalize();
                if (!dir.endsWith(Path.of("staging", world.id(), "generations", name))) {
                    throw new IOException("Unexpected raster directory for interrupted generation " + id + ": " + dir);
                }
            }
            Generation generation = new Generation(id, world.id(), source, schemaOf(source, id), dir);
            fail(generation);
            log.accept("Dropped interrupted staging generation " + generation.schema());
        }
        db.update("""
                UPDATE meta.stage_run SET status = 'failed', finished_at = now(), message = 'stage interrupted'
                WHERE world = ? AND status = 'running'
                """, world.id());
    }

    /** Drops a failed generation (schema and raster directory). */
    public void fail(Generation g) throws SQLException, IOException {
        db.exec("DROP SCHEMA IF EXISTS " + checked(g.schema()) + " CASCADE");
        deleteTree(g.rasterDir());
        db.update("UPDATE meta.staging_generation SET status = 'failed', finished_at = now() WHERE id = ?", g.id());
    }

    /**
     * Recreates {@code stg_<source>} as views onto the tables of {@code genSchema} and records the active generation.
     * Runs on {@code c} in the caller's transaction, which must hold the exclusive advisory lock.
     */
    static void pointAlias(Connection c, String source, long id, String genSchema) throws SQLException {
        String alias = checked(StageContext.schemaFor(source));
        checked(genSchema);
        List<String> tables = new ArrayList<>();
        try (PreparedStatement ps = c.prepareStatement("SELECT c.relname FROM pg_class c JOIN pg_namespace n ON "
                + "n.oid = c.relnamespace WHERE n.nspname = ? AND c.relkind IN ('r', 'p', 'v', 'm') ORDER BY c.relname")) {
            ps.setString(1, genSchema);
            try (ResultSet rs = ps.executeQuery()) {
                while (rs.next()) {
                    tables.add(rs.getString(1));
                }
            }
        }
        StringBuilder sql = new StringBuilder("DROP SCHEMA IF EXISTS " + alias + " CASCADE; CREATE SCHEMA " + alias
                + "; COMMENT ON SCHEMA " + alias + " IS " + Db.lit("staging generation " + genSchema
                + " (views; see meta.active_generation)") + ";\n");
        for (String t : tables) {
            sql.append("CREATE VIEW ").append(alias).append('.').append(Db.ident(t)).append(" AS SELECT * FROM ")
                    .append(genSchema).append('.').append(Db.ident(t)).append(";\n");
        }
        exec(c, sql.toString());
        try (PreparedStatement ps = c.prepareStatement("INSERT INTO meta.active_generation (source_id, generation_id) "
                + "VALUES (?, ?) ON CONFLICT (source_id) DO UPDATE SET generation_id = excluded.generation_id, "
                + "activated_at = now()")) {
            ps.setString(1, source);
            ps.setLong(2, id);
            ps.executeUpdate();
        }
    }

    /**
     * Drops the generations of {@code sources} that are ready but neither active nor the generation of a current
     * snapshot of any world (superseded). Also retains DEM generations named by completed facts runs.
     */
    public List<String> collectGarbage(List<String> sources, Consumer<String> log) throws SQLException, IOException {
        List<String> dropped = new ArrayList<>();
        List<Path> dirs = new ArrayList<>();
        try (Connection c = db.dataSource().getConnection()) {
            boolean auto = c.getAutoCommit();
            c.setAutoCommit(false);
            try {
                exec(c, "SELECT pg_advisory_xact_lock(" + LOCK_KEY + ")");
                List<Object[]> rows = new ArrayList<>();
                Long[] factsDem = sources.contains(DemStager.SOURCE) ? factsDemGenerations(c) : new Long[0];
                try (PreparedStatement ps = c.prepareStatement("""
                        SELECT g.id, g.schema_name, g.raster_dir FROM meta.staging_generation g
                        WHERE g.source_id = ANY (?) AND g.status = 'ready'
                          AND g.id NOT IN (SELECT generation_id FROM meta.active_generation)
                          AND g.id NOT IN (SELECT generation_id FROM meta.current_source_snapshot
                                           WHERE generation_id IS NOT NULL)
                          AND g.id <> ALL (?)
                        ORDER BY g.id""")) {
                    ps.setArray(1, c.createArrayOf("text", sources.toArray()));
                    ps.setArray(2, c.createArrayOf("bigint", factsDem));
                    try (ResultSet rs = ps.executeQuery()) {
                        while (rs.next()) {
                            rows.add(new Object[] {rs.getLong(1), rs.getString(2), rs.getString(3)});
                        }
                    }
                }
                for (Object[] r : rows) {
                    exec(c, "DROP SCHEMA IF EXISTS " + checked((String) r[1]) + " CASCADE");
                    try (PreparedStatement ps = c.prepareStatement("UPDATE meta.staging_generation SET status = "
                            + "'dropped' WHERE id = ?")) {
                        ps.setLong(1, (Long) r[0]);
                        ps.executeUpdate();
                    }
                    dropped.add((String) r[1]);
                    if (r[2] != null) {
                        dirs.add(Path.of((String) r[2]));
                    }
                }
                c.commit();
            } catch (SQLException | RuntimeException e) {
                c.rollback();
                throw e;
            } finally {
                c.setAutoCommit(auto);
            }
        }
        for (Path d : dirs) {
            deleteTree(d);
        }
        if (!dropped.isEmpty()) {
            log.accept("Dropped superseded staging generations: " + String.join(", ", dropped));
        }
        return dropped;
    }

    /** Called under the staging lock, which excludes reconcile, including replacement of its facts run. */
    private static Long[] factsDemGenerations(Connection c) throws SQLException {
        var ids = new TreeSet<Long>();
        try (Statement st = c.createStatement(); ResultSet tables = st.executeQuery("""
                SELECT table_schema FROM information_schema.columns
                WHERE table_schema ~ '^w_[a-z0-9_]+$' AND table_name = 'run' AND column_name = 'stage_snapshots'
                  AND data_type = 'jsonb'
                """)) {
            while (tables.next()) {
                String schema = Db.ident(tables.getString(1));
                var savepoint = c.setSavepoint();
                try (PreparedStatement ps = c.prepareStatement("SELECT stage_snapshots -> ? ->> 'generationId' FROM "
                        + schema + ".run")) {
                    ps.setString(1, DemStager.SOURCE);
                    try (ResultSet runs = ps.executeQuery()) {
                        while (runs.next()) {
                            String id = runs.getString(1);
                            if (id != null && id.matches("[1-9][0-9]*")) {
                                ids.add(Long.valueOf(id));
                            }
                        }
                    }
                } catch (SQLException e) {
                    // Verify may remove its scratch schema after reconcile releases the staging lock.
                    if (!"42P01".equals(e.getSQLState()) && !"3F000".equals(e.getSQLState())) {
                        throw e;
                    }
                    c.rollback(savepoint);
                }
                c.releaseSavepoint(savepoint);
            }
        }
        return ids.toArray(Long[]::new);
    }

    // ------------------------------------------------------------------------------------------ readers

    /**
     * A shared hold on the staging generations: while it is open, no generation is activated or dropped. Close it to
     * release the lock and its connection.
     */
    public static final class ReadLease implements AutoCloseable {
        private final Connection c;
        private final Map<String, Long> generations;

        private ReadLease(Connection c, Map<String, Long> generations) {
            this.c = c;
            this.generations = generations;
        }

        /** Source → generation id that {@code stg_<source>} shows during the lease. */
        public Map<String, Long> generations() {
            return generations;
        }

        @Override
        public void close() throws SQLException {
            if (c.isClosed()) {
                return;
            }
            try {
                exec(c, "SELECT pg_advisory_unlock_shared(" + LOCK_KEY + ")");
            } finally {
                c.close();
            }
        }
    }

    /**
     * Makes {@code stg_<source>} show exactly the generation {@code wanted.get(source)} for every source and holds
     * them (shared lock) until the lease is closed. Generations that are not active are activated first (exclusive
     * lock, waits for other readers); a wanted generation that is not ready or whose schema is gone fails.
     */
    public static ReadLease lease(Db db, Map<String, Long> wanted, Consumer<String> log) throws SQLException {
        Connection c = db.dataSource().getConnection();
        try {
            c.setAutoCommit(true);
            exec(c, "SELECT pg_advisory_lock_shared(" + LOCK_KEY + ")");
            if (!active(c).entrySet().containsAll(wanted.entrySet())) {
                exec(c, "SELECT pg_advisory_unlock_shared(" + LOCK_KEY + ")");
                c.setAutoCommit(false);
                try {
                    exec(c, "SELECT pg_advisory_xact_lock(" + LOCK_KEY + ")");
                    Map<String, Long> active = active(c);
                    for (Map.Entry<String, Long> w : wanted.entrySet()) {
                        if (w.getValue().equals(active.get(w.getKey()))) {
                            continue;
                        }
                        String schema = readySchema(c, w.getValue());
                        pointAlias(c, w.getKey(), w.getValue(), schema);
                        log.accept("  activated staging generation " + schema + " (was "
                                + (active.get(w.getKey()) == null ? "none" : "g" + active.get(w.getKey())) + ")");
                    }
                    // session-level shared lock, kept after the commit releases the exclusive one (no self-conflict)
                    exec(c, "SELECT pg_advisory_lock_shared(" + LOCK_KEY + ")");
                    c.commit();
                } catch (SQLException | RuntimeException e) {
                    c.rollback();
                    throw e;
                } finally {
                    c.setAutoCommit(true);
                }
            }
            Map<String, Long> now = active(c);
            if (!now.entrySet().containsAll(wanted.entrySet())) {
                throw new SQLException("staging generations changed while acquiring them: " + now + " vs " + wanted);
            }
            Map<String, Long> held = new LinkedHashMap<>();
            wanted.keySet().stream().sorted().forEach(s -> held.put(s, now.get(s)));
            return new ReadLease(c, held);
        } catch (SQLException | RuntimeException e) {
            try {
                exec(c, "SELECT pg_advisory_unlock_all()");
            } catch (SQLException ignored) {
                // the connection is closed below
            }
            c.close();
            throw e;
        }
    }

    private static Map<String, Long> active(Connection c) throws SQLException {
        Map<String, Long> m = new LinkedHashMap<>();
        try (Statement st = c.createStatement();
                ResultSet rs = st.executeQuery("SELECT source_id, generation_id FROM meta.active_generation")) {
            while (rs.next()) {
                m.put(rs.getString(1), rs.getLong(2));
            }
        }
        return m;
    }

    private static String readySchema(Connection c, long id) throws SQLException {
        try (PreparedStatement ps = c.prepareStatement("SELECT g.schema_name, g.status, EXISTS (SELECT 1 FROM "
                + "pg_namespace n WHERE n.nspname = g.schema_name) FROM meta.staging_generation g WHERE g.id = ?")) {
            ps.setLong(1, id);
            try (ResultSet rs = ps.executeQuery()) {
                if (!rs.next()) {
                    throw new SQLException("staging generation " + id + " does not exist");
                }
                if (!"ready".equals(rs.getString(2)) || !rs.getBoolean(3)) {
                    throw new SQLException("staging generation " + rs.getString(1) + " is " + rs.getString(2)
                            + (rs.getBoolean(3) ? "" : " and its schema is gone") + ": re-run atlas stage");
                }
                return rs.getString(1);
            }
        }
    }

    private static void exec(Connection c, String sql) throws SQLException {
        try (Statement st = c.createStatement()) {
            st.execute(sql);
        }
    }

    private static String checked(String schema) {
        if (!schema.matches("stg_[a-z0-9_]+")) {
            throw new IllegalArgumentException("Not a staging schema: " + schema);
        }
        return schema;
    }

    static void deleteTree(Path dir) throws IOException {
        if (dir == null || !Files.exists(dir)) {
            return;
        }
        try (Stream<Path> s = Files.walk(dir)) {
            for (Path p : s.sorted(Comparator.reverseOrder()).toList()) {
                Files.delete(p);
            }
        }
    }
}
