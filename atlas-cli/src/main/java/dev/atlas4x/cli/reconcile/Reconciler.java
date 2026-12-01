package dev.atlas4x.cli.reconcile;

import dev.atlas4x.cli.country.CountryModule;
import dev.atlas4x.cli.country.CountryModules;
import dev.atlas4x.cli.stage.StageContext;
import dev.atlas4x.cli.common.Mappers;
import dev.atlas4x.cli.fetch.LockFile;
import dev.atlas4x.cli.stage.Db;
import dev.atlas4x.cli.stage.DbLease;
import dev.atlas4x.cli.stage.StagingGenerations;
import dev.atlas4x.cli.stage.sources.CountryFootprintStager;
import dev.atlas4x.cli.world.World;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.TreeMap;

/**
 * {@code atlas reconcile}: staged data ({@code stg_*}, {@code data/staging/<world>/}) → the facts schema
 * {@code w_<world>}: tiles, admin units, fragments and country shares, per-tile facts ({@code tile_metric}),
 * observations and allocations, edge crossings, line layers and a lineage record ({@code run}). The schema is dropped
 * and rebuilt on every run, so the result depends only on the staged inputs. It reads exactly the staging generations
 * recorded in the current snapshots of its (staging) world and holds them for the whole run
 * ({@link StagingGenerations#lease}), so a concurrent restage cannot change them underneath.
 */
public final class Reconciler {

    private static final List<String> SHARED_SOURCES = List.of("copernicus-dem-glo30", "ghsl", "osm");

    private record Staging(World world, Map<String, Object> snapshots, Map<String, List<LockFile.Entry>> inputs) {
    }

    private final ReconcileContext ctx;
    private final Map<String, Double> timings = new LinkedHashMap<>();

    public Reconciler(ReconcileContext ctx) {
        this.ctx = ctx;
    }

    public ReconcileContext context() {
        return ctx;
    }

    public Map<String, Double> timings() {
        return timings;
    }

    public void run() throws Exception {
        run(true);
    }

    public void run(boolean keepWork) throws Exception {
        try (var lease = DbLease.exclusive(ctx.db(), ctx.schema())) {
            try {
                reconcile();
            } finally {
                if (!keepWork) {
                    cleanWorkDir();
                }
            }
        }
    }

    private void reconcile() throws Exception {
        long t0 = System.nanoTime();
        String started = ctx.db().scalar("SELECT now()::text").toString();
        long checkStart = System.nanoTime();
        ctx.log("[checks]");
        Staging staging = checkStaging();
        timings.put("checks", (System.nanoTime() - checkStart) / 1e9);
        Map<String, Object> snapshots = staging.snapshots();
        Map<String, Long> wanted = new TreeMap<>();
        snapshots.forEach((source, s) -> wanted.put(source, (Long) ((Map<?, ?>) s).get("generationId")));
        // read exactly the staging generations of the snapshots, and keep them from being switched while reading
        try (StagingGenerations.ReadLease lease = StagingGenerations.lease(ctx.db(), wanted, ctx::log)) {
            ctx.log("  staging generations " + lease.generations());
            if (!checkStaging().equals(staging)) {
                throw new IllegalStateException("the staged snapshots changed while reconcile started; run it again");
            }
            build(t0, started, staging);
        }
    }

    private void build(long t0, String started, Staging staging) throws Exception {
        step("schema", () -> ctx.db().exec(ctx.sql("DROP SCHEMA IF EXISTS {s} CASCADE; CREATE SCHEMA {s}")));
        List<dev.atlas4x.core.grid.Hex> hexes = SpatialSteps.releaseHexes(ctx);
        TileIndex tiles = new TileIndex(ctx.grid(), hexes);
        step("tiles", () -> SpatialSteps.tiles(ctx));
        step("admin units", () -> SpatialSteps.adminUnits(ctx));
        step("fragments", () -> SpatialSteps.fragments(ctx));
        step("metric table", () -> {
            TileMetrics.create(ctx);
            Allocations.createTables(ctx);
        });
        step("raster facts", () -> RasterFacts.run(ctx, tiles));
        Map<String, Allocations.UnitAllocation> pop = new TreeMap<>();
        String censusFootprints = CountryFootprintStager.PROVIDERS.stream()
                .filter(provider -> staging.inputs().containsKey(provider.source()))
                .map(provider -> provider.schema() + ".census_footprint").findFirst().orElse(null);
        step("population", () -> pop.putAll(Allocations.population(ctx, tiles.size(), censusFootprints)));
        step("gdp", () -> Allocations.gdp(ctx, tiles.size(), pop));
        for (var country : CountryModules.full(ctx.world())) {
            country.reconcile(ctx, tiles, pop, staging.inputs().keySet(), this::step);
        }
        step("land cover", () -> SpatialSteps.landCover(ctx));
        step("lake areas", () -> SpatialSteps.lakeAreas(ctx));
        step("edge crossings", () -> SpatialSteps.edgeCrossings(ctx));
        step("line layers", () -> SpatialSteps.lines(ctx));
        step("lineage", () -> lineage(started, staging));
        timings.put("total", (System.nanoTime() - t0) / 1e9);
    }

    private void step(String name, CountryModule.Step s) throws Exception {
        long t = System.nanoTime();
        ctx.log("[" + name + "]");
        try {
            s.run();
        } catch (Exception e) {
            throw new IllegalStateException("reconcile step '" + name + "' failed: " + e.getMessage(), e);
        }
        double sec = (System.nanoTime() - t) / 1e9;
        timings.put(name, sec);
        ctx.log(String.format(Locale.ROOT, "  done in %.1f s", sec));
    }

    /** Every required source is staged (latest successful snapshot) and its pinned inputs equal the lock. */
    private Staging checkStaging() throws Exception {
        Db db = ctx.db();
        World world = ctx.world();
        String sw = world.stagingWorldId();
        World staging = world;
        if (!sw.equals(ctx.world().id())) {
            staging = World.load(ctx.paths().worldFile(sw));
            if (!staging.bbox().epsg3035().equals(ctx.world().bbox().epsg3035())
                    || staging.stagingHaloM() != ctx.world().stagingHaloM()) {
                throw new IllegalStateException("World " + ctx.world().id() + " reuses the staging of " + sw
                        + " but its bbox.epsg3035 or stagingHaloM differ");
            }
        }
        Map<String, LockFile.Entry> lock = LockFile.withReusedInputs(staging,
                LockFile.read(ctx.paths().lockFile(sw), sw).byKey());
        Map<String, Object> out = new TreeMap<>();
        Map<String, List<LockFile.Entry>> inputs = new TreeMap<>();
        List<String> problems = new ArrayList<>();
        var required = new java.util.LinkedHashSet<>(SHARED_SOURCES);
        world.countries().stream().map(World.Country::boundarySource).filter(java.util.Objects::nonNull)
                .forEach(required::add);
        CountryModules.boundaries(world).forEach(country -> required.addAll(country.adminSources()));
        for (var country : CountryModules.full(world)) {
            required.add(country.population().orElseThrow().source());
            country.gdp().ifPresent(gdp -> {
                required.add(gdp.source());
                if (world.gdpByWorkplace() && gdp.workplaceSource() != null) {
                    required.add(gdp.workplaceSource());
                }
            });
            required.addAll(country.factSources(world, staging));
        }
        if (!Allocations.fogCountries(world).isEmpty()) {
            required.add("eurostat-geostat-2021");
            staging.inputsOrEmpty().stream().map(World.Input::source)
                    .filter(CountryFootprintStager::supplies).forEach(required::add);
        }
        for (String source : required) {
            List<Map<String, Object>> rows = db.query("SELECT s.id, s.stage_run_id, s.staged_at::text AS staged_at, "
                    + "s.generation_id, g.schema_name AS generation_schema, g.input_digest "
                    + "FROM meta.current_source_snapshot s LEFT JOIN meta.staging_generation g ON g.id = s.generation_id "
                    + "WHERE s.world = ? AND s.source_id = ?", sw, source);
            if (rows.isEmpty()) {
                problems.add(source + " is not staged (run atlas stage --world " + sw + ")");
                continue;
            }
            Map<String, Object> r = rows.getFirst();
            if (r.get("generation_id") == null) {
                problems.add(source + " was staged before staging generations (run atlas stage --world " + sw + ")");
                continue;
            }
            long generationId = ((Number) r.get("generation_id")).longValue();
            List<LockFile.Entry> pinned = lock.values().stream().filter(e -> e.source().equals(source)).toList();
            try {
                StagingGenerations.requireIdentity(db, generationId, staging, source, pinned);
            } catch (IllegalStateException e) {
                problems.add(e.getMessage());
                continue;
            }
            if (CountryFootprintStager.supplies(source) && !Allocations.fogCountries(world).isEmpty()
                    && !db.tableExists((String) r.get("generation_schema"), "census_footprint")) {
                problems.add("Census footprints are not staged (run atlas stage --world " + sw
                        + " --source " + source + ")");
                continue;
            }
            Map<String, Object> s = new LinkedHashMap<>();
            s.put("snapshotId", r.get("id"));
            s.put("stageRunId", r.get("stage_run_id"));
            s.put("stagedAt", r.get("staged_at"));
            s.put("generationId", generationId);
            s.put("generationSchema", r.get("generation_schema"));
            s.put("inputDigest", r.get("input_digest"));
            out.put(source, s);
            inputs.put(source, pinned);
        }
        if (!problems.isEmpty()) {
            throw new IllegalStateException(String.join("; ", problems));
        }
        return new Staging(staging, out, inputs);
    }

    private void lineage(String started, Staging staging) throws Exception {
        var inputs = FactInputs.record(ctx, staging.inputs());
        // {accessDate} of the credits: the pinned snapshot date of the staging world (worlds/<id>.yaml snapshotDate),
        // never the local cache's fetchedAt, so identical pinned bytes give identical releases on every machine
        String snapshotDate = staging.world().snapshotDate();
        Map<String, String> accessDates = new TreeMap<>();
        if (snapshotDate == null) {
            ctx.log("  warning: worlds/" + staging.world().id() + ".yaml has no snapshotDate: credits use n.d.");
        } else {
            inputs.consumed().forEach(input -> accessDates.put(input.source(), snapshotDate));
        }
        Map<String, Object> toolchain = toolchain(staging.inputs().keySet());
        ctx.db().exec(ctx.sql("""
                CREATE TABLE {s}.run (world text NOT NULL, schema_name text NOT NULL, atlas_version text NOT NULL,
                    started_at timestamptz NOT NULL, finished_at timestamptz NOT NULL, inputs jsonb NOT NULL,
                    access_dates jsonb NOT NULL, stage_snapshots jsonb NOT NULL, toolchain jsonb NOT NULL,
                    checks jsonb NOT NULL, timings jsonb NOT NULL)
                """));
        ctx.db().update(ctx.sql("INSERT INTO {s}.run VALUES (?, ?, ?, ?::timestamptz, now(), ?::jsonb, ?::jsonb, "
                        + "?::jsonb, ?::jsonb, ?::jsonb, ?::jsonb)"),
                ctx.world().id(), ctx.schema(), "atlas 0.1.0-SNAPSHOT", started,
                Mappers.JSON.writeValueAsString(inputs), Mappers.JSON.writeValueAsString(accessDates),
                Mappers.JSON.writeValueAsString(staging.snapshots()), Mappers.JSON.writeValueAsString(toolchain),
                Mappers.JSON.writeValueAsString(ctx.checks()), Mappers.JSON.writeValueAsString(timings));
        // intermediate tables that are only needed while reconciling
        ctx.db().exec(ctx.sql("DROP TABLE {s}.frag_piece, {s}.edge_crossing_point; DROP TABLE IF EXISTS {s}.census_land"));
        ctx.log("  toolchain " + toolchain);
    }

    /**
     * The pinned Docker images of {@code docker/compose.yml} ({@code image: name:tag@sha256:…}), as toolchain entries
     * {@code image.<service>}. Images without a digest are recorded as they are (the manifest then shows the gap).
     */
    static Map<String, String> images(Path composeFile) throws java.io.IOException {
        Map<String, String> out = new TreeMap<>();
        if (!java.nio.file.Files.isRegularFile(composeFile)) {
            return out;
        }
        String service = null;
        boolean inServices = false;
        for (String line : java.nio.file.Files.readAllLines(composeFile)) {
            if (line.matches("^[A-Za-z].*")) {
                inServices = line.startsWith("services:");
                service = null;
                continue;
            }
            java.util.regex.Matcher s = java.util.regex.Pattern.compile("^  ([a-z0-9_-]+):\\s*$").matcher(line);
            if (inServices && s.matches()) {
                service = s.group(1);
                continue;
            }
            java.util.regex.Matcher i = java.util.regex.Pattern.compile("^    image:\\s*\"?([^\"\\s#]+)\"?").matcher(line);
            if (inServices && service != null && i.find()) {
                out.put("image." + service, i.group(1));
            }
        }
        return out;
    }

    /** Versions of the tools that produced the facts (no build times, so stable for a given installation). */
    private Map<String, Object> toolchain(java.util.Set<String> staged) throws Exception {
        Map<String, Object> t = new LinkedHashMap<>();
        t.put("java", System.getProperty("java.version"));
        String gdal = ctx.tools().gdal("gdal", "--version").trim();
        t.put("gdal", gdal.replaceFirst("^GDAL ([0-9.]+).*$", "$1"));
        String build = ctx.tools().gdal("gdalinfo", "--build");
        t.put("proj", build.lines().filter(l -> l.startsWith("PROJ_RUNTIME_VERSION=")).map(l -> l.substring(21))
                .findFirst().orElse(null));
        t.put("postgis", ctx.db().scalar("SELECT postgis_lib_version()"));
        t.put("geos", String.valueOf(ctx.db().scalar("SELECT postgis_geos_version()")).replaceFirst("-.*$", ""));
        t.put("postgres", String.valueOf(ctx.db().scalar("SHOW server_version")).split(" ")[0]);
        var rasterSchemas = new ArrayList<>(List.of("stg_copernicus_dem_glo30", "stg_ghsl"));
        CountryModules.full(ctx.world()).stream().flatMap(c -> c.rasterSources().stream())
                .filter(staged::contains).distinct().map(StageContext::schemaFor).forEach(rasterSchemas::add);
        for (String schema : rasterSchemas) {
            for (Map<String, Object> raster : ctx.db().query("SELECT name, metadata->>'warpOptions' AS options FROM "
                    + schema + ".raster_product ORDER BY name")) {
                t.put("gdalwarp." + raster.get("name"), raster.get("options"));
            }
        }
        Map<String, String> images = images(ctx.paths().root().resolve("docker").resolve("compose.yml"));
        for (String service : List.of("postgis", "gdal", "osmium")) {
            if (images.containsKey("image." + service)) {
                t.put("image." + service, images.get("image." + service));
            }
        }
        return t;
    }

    /** Work directory of the raster exports (removed by {@link #cleanWorkDir()}). */
    public Path workDir() {
        return ctx.workDir();
    }

    public void cleanWorkDir() throws Exception {
        RasterFacts.deleteTree(ctx.workDir());
    }
}
