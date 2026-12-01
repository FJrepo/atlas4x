package dev.atlas4x.cli.stage;

import dev.atlas4x.cli.common.AtlasPaths;
import dev.atlas4x.cli.common.Files2;
import dev.atlas4x.cli.fetch.LockFile;
import dev.atlas4x.cli.world.World;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.security.DigestInputStream;
import java.sql.SQLException;
import java.util.ArrayList;
import java.util.HexFormat;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.function.Consumer;

/**
 * Everything a {@link SourceStager} needs: the world, pinned raw inputs (offline, from the lock; size and SHA-256
 * checked against the lock before use), the database, the GDAL/osmium tools and the staging directories. While
 * {@link StageRunner} stages a source, {@link #stagingDir()} is the raster directory of the source's new staging
 * generation ({@link StagingGenerations}).
 */
public final class StageContext {

    public static final int SRID = 3035;

    private final World world;
    private final AtlasPaths paths;
    private final Map<String, LockFile.Entry> lock;
    private final Db db;
    private final Tools tools;
    private final Consumer<String> log;
    private Path generationDir;
    private Map<String, Long> upstreamGenerations = Map.of();

    public StageContext(World world, AtlasPaths paths, Map<String, LockFile.Entry> lock, Db db, Tools tools,
            Consumer<String> log) {
        this.world = world;
        this.paths = paths;
        this.lock = LockFile.withReusedInputs(world, lock);
        this.db = db;
        this.tools = tools;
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

    public Tools tools() {
        return tools;
    }

    public void log(String line) {
        log.accept(line);
    }

    /** {@code stg_<source id with underscores>}. */
    public static String schemaFor(String sourceId) {
        return "stg_" + sourceId.replace('-', '_');
    }

    /**
     * Where a stager writes its files: the raster directory of the generation being built
     * ({@code data/staging/<world>/generations/<source>__g<id>/}) while a source is staged, else
     * {@link #worldStagingDir()}.
     */
    public Path stagingDir() {
        return generationDir != null ? generationDir : worldStagingDir();
    }

    /** {@code data/staging/<world>/} (stage report, generations). */
    public Path worldStagingDir() {
        return paths.stagingDir(world.id());
    }

    /** Sets (or with null clears) the raster directory of the generation being built. */
    void generationDir(Path dir) {
        this.generationDir = dir;
    }

    void upstreamGenerations(Map<String, Long> generations) {
        upstreamGenerations = generations;
    }

    public boolean hasUpstreamTable(String source, String table) throws java.sql.SQLException {
        return (generationDir == null || upstreamGenerations.containsKey(source)) && db.tableExists(schemaFor(source), table);
    }

    public String requireUpstreamSchema(String source) {
        if (generationDir != null && !upstreamGenerations.containsKey(source)) {
            throw new IllegalStateException("Stage " + source + " for " + world.id() + " first");
        }
        return schemaFor(source);
    }

    /**
     * Copies the pinned inputs to scratch while hashing the same stream the stager will use.
     * An atomic replacement of a cache path cannot change the bytes in the generation.
     */
    void snapshotPinned(String source) throws IOException {
        discardPendingRawSnapshot();
        for (LockFile.Entry e : lockEntries(source)) {
            Path cached = cacheFile(e);
            checkPinSize(e, cached, Files.size(cached));
            Path snapshot = snapshotFile(pendingRawDir(), e);
            Files.createDirectories(snapshot.getParent());
            var digest = Files2.sha256Digest();
            long size;
            try (var in = new DigestInputStream(Files.newInputStream(cached), digest)) {
                size = Files.copy(in, snapshot);
            }
            checkPin(e, cached, size, HexFormat.of().formatHex(digest.digest()));
        }
    }

    void installRawSnapshot() throws IOException {
        Path pending = pendingRawDir();
        if (Files.exists(pending)) {
            Files.createDirectories(generationDir);
            Files.move(pending, generationDir.resolve("raw-inputs"), StandardCopyOption.ATOMIC_MOVE);
        }
    }

    void discardPendingRawSnapshot() throws IOException {
        StagingGenerations.deleteTree(pendingRawDir());
    }

    void discardRawSnapshot() throws IOException {
        StagingGenerations.deleteTree(generationDir.resolve("raw-inputs"));
    }

    /** Scratch space under {@code data/staging/<world>/tmp/<name>} (visible to the tool containers). */
    public Path tmpDir(String name) throws IOException {
        Path p = stagingDir().resolve("tmp").resolve(name);
        Files.createDirectories(p);
        return p;
    }

    /** EPSG:3035 bbox grown by the staging halo. */
    public double[] stagingBbox() {
        return world.bbox().epsg3035WithHalo(world.stagingHaloM());
    }

    public double[] coreBbox() {
        List<Double> b = world.bbox().epsg3035();
        return new double[] {b.get(0), b.get(1), b.get(2), b.get(3)};
    }

    /** SQL envelope of the staging bbox (bbox + halo). */
    public String stagingEnvelopeSql() {
        return envelopeSql(stagingBbox());
    }

    public String coreEnvelopeSql() {
        return envelopeSql(coreBbox());
    }

    public static String envelopeSql(double[] b) {
        return String.format(Locale.ROOT, "ST_MakeEnvelope(%s, %s, %s, %s, %d)", num(b[0]), num(b[1]), num(b[2]),
                num(b[3]), SRID);
    }

    public static String num(double d) {
        return d == Math.rint(d) ? Long.toString((long) d) : Double.toString(d);
    }

    /** {@code -spat} arguments for ogr2ogr: staging bbox in EPSG:3035. */
    public List<String> spatialFilterArgs() {
        double[] b = stagingBbox();
        return List.of("-spat", num(b[0]), num(b[1]), num(b[2]), num(b[3]), "-spat_srs", "EPSG:3035");
    }

    /** Pinned raw files of an asset, in lock order. Fails if not fetched/pinned or if the size differs. */
    public List<Path> rawFiles(String source, String asset) throws IOException {
        List<Path> out = new ArrayList<>();
        for (LockFile.Entry e : lock.values()) {
            if (e.source().equals(source) && e.asset().equals(asset)) {
                out.add(checked(e));
            }
        }
        if (out.isEmpty()) {
            throw new IOException("No pinned input for " + source + "/" + asset + " in the lock: run atlas fetch --world "
                    + world.id() + " --source " + source);
        }
        return out;
    }

    public Path rawFile(String source, String asset, String file) throws IOException {
        LockFile.Entry e = lock.get(source + "/" + asset + "/" + file);
        if (e == null) {
            throw new IOException("Not pinned in the lock: " + source + "/" + asset + "/" + file
                    + " (run atlas fetch --world " + world.id() + " --source " + source + ")");
        }
        return checked(e);
    }

    /** Lock entries of a source (for meta.source_snapshot). */
    public List<LockFile.Entry> lockEntries(String source) {
        return lock.values().stream().filter(e -> e.source().equals(source)).toList();
    }

    private Path cacheFile(LockFile.Entry e) throws IOException {
        String cacheSource = world.input(e.source(), e.asset()).map(World.Input::reuseSource).orElse(e.source());
        Path p = paths.rawFile(cacheSource, e.asset(), e.file());
        if (!Files.isRegularFile(p)) {
            throw new IOException("Missing in the raw cache: " + p + " (run atlas fetch)");
        }
        return p;
    }

    private Path pendingRawDir() {
        return worldStagingDir().resolve(".pending-raw-inputs");
    }

    private static Path snapshotFile(Path directory, LockFile.Entry e) {
        return directory.resolve(e.source()).resolve(e.asset()).resolve(e.file());
    }

    private Path checked(LockFile.Entry e) throws IOException {
        if (generationDir != null) {
            Path snapshot = snapshotFile(generationDir.resolve("raw-inputs"), e);
            if (!Files.isRegularFile(snapshot)) {
                throw new IOException("No verified raw input in this generation for " + e.key());
            }
            return snapshot;
        }
        Path file = cacheFile(e);
        checkPin(e, file, Files.size(file), Files2.sha256(file));
        return file;
    }

    private static void checkPin(LockFile.Entry e, Path file, long size, String sha) throws IOException {
        checkPinSize(e, file, size);
        if (!sha.equalsIgnoreCase(e.sha256())) {
            throw new IOException("SHA-256 of " + file + " differs from the lock (" + sha + " vs " + e.sha256()
                    + "): corrupted cache or stale lock; run atlas fetch --offline to verify");
        }
    }

    private static void checkPinSize(LockFile.Entry e, Path file, long size) throws IOException {
        if (size != e.size()) {
            throw new IOException("Size of " + file + " differs from the lock (" + size + " vs " + e.size()
                    + "): run atlas fetch --offline to verify");
        }
    }

    /** Drops and recreates a staging schema. */
    public void resetSchema(String schema) throws SQLException {
        if (!schema.matches("stg_[a-z0-9_]+")) {
            throw new IllegalArgumentException("Refusing to reset schema " + schema);
        }
        db.exec("DROP SCHEMA IF EXISTS " + schema + " CASCADE; CREATE SCHEMA " + schema);
    }

    /**
     * Loads a vector dataset with ogr2ogr into {@code schema.table}, reprojected to EPSG:3035 (traditional GIS
     * axis order, enforced by scripts/gdal.sh), multi-geometries, geometry column {@code geom}.
     *
     * @param src GDAL dataset name (file path, /vsizip/…)
     * @param layerOrNull layer name, or null for all/first
     * @param extra additional ogr2ogr arguments (-where, -sql, -spat, -s_srs, …)
     */
    public void ogrToPostgis(String src, String layerOrNull, String schema, String table, List<String> extra)
            throws IOException, InterruptedException {
        ogrToPostgis(src, layerOrNull, schema, table, false, extra);
    }

    /** As {@link #ogrToPostgis(String, String, String, String, List)}; {@code append} adds to an existing table. */
    public void ogrToPostgis(String src, String layerOrNull, String schema, String table, boolean append,
            List<String> extra) throws IOException, InterruptedException {
        ogrToPostgis(src, layerOrNull, schema, table, append, false, extra);
    }

    /** Disposable input table, never activated as part of the durable generation. */
    public void ogrScratchToPostgis(String src, String layer, String schema, String table, List<String> extra)
            throws IOException, InterruptedException {
        ogrToPostgis(src, layer, schema, table, false, true, extra);
    }

    private void ogrToPostgis(String src, String layerOrNull, String schema, String table, boolean append,
            boolean scratch, List<String> extra) throws IOException, InterruptedException {
        List<String> args = new ArrayList<>(List.of("ogr2ogr", "-f", "PostgreSQL", "PG:", src));
        if (layerOrNull != null) {
            args.add(layerOrNull);
        }
        args.addAll(List.of("-nln", schema + "." + table, append ? "-append" : "-overwrite", "-t_srs", "EPSG:3035",
                "-lco", "GEOMETRY_NAME=geom", "-lco", "FID=ogc_fid", "-lco", scratch ? "SPATIAL_INDEX=NONE" : "SPATIAL_INDEX=GIST",
                "-lco", "LAUNDER=YES", "-lco", "PRECISION=NO",
                "--config", "PG_USE_COPY", "YES"));
        if (scratch) {
            args.addAll(List.of("-lco", "UNLOGGED=YES"));
        }
        args.addAll(extra);
        tools.gdal(args);
    }

    /** Loads a non-spatial sheet/table with ogr2ogr (all fields as text). */
    public void ogrTableToPostgis(String src, String layer, String schema, String table, List<String> extra)
            throws IOException, InterruptedException {
        List<String> args = new ArrayList<>(List.of("ogr2ogr", "-f", "PostgreSQL", "PG:", src, layer,
                "-nln", schema + "." + table, "-overwrite", "-lco", "FID=ogc_fid", "-lco", "LAUNDER=YES",
                "--config", "PG_USE_COPY", "YES"));
        args.addAll(extra);
        tools.gdal(args);
    }
}
