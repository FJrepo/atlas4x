package dev.atlas4x.cli.stage;

import dev.atlas4x.cli.common.Files2;
import dev.atlas4x.cli.common.Mappers;
import dev.atlas4x.cli.common.Workspace;
import dev.atlas4x.cli.fetch.FetchPlan;
import dev.atlas4x.cli.fetch.Fetcher;
import dev.atlas4x.cli.fetch.LockFile;
import dev.atlas4x.cli.world.World;
import io.agroal.api.AgroalDataSource;
import jakarta.enterprise.inject.Instance;
import jakarta.inject.Inject;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.Callable;
import org.eclipse.microprofile.config.inject.ConfigProperty;
import org.flywaydb.core.Flyway;
import picocli.CommandLine.Command;
import picocli.CommandLine.Option;

/**
 * {@code atlas stage}: loads a world's pinned raw inputs (offline) into this worktree's PostGIS database
 * (one schema {@code stg_<source>} per source, EPSG:3035) and rasters under {@code data/staging/<world>/}.
 */
@Command(name = "stage", mixinStandardHelpOptions = true,
        description = {"Stage a world's pinned raw inputs into PostGIS (schemas stg_<source>, EPSG:3035, clipped to",
            "bbox + halo) and data/staging/<world>/ (rasters), and write data/staging/<world>/stage-report.json.",
            "Offline: run atlas fetch first. Database: ATLAS_JDBC_URL / ATLAS_DB_USER (scripts/worktree-env.sh)",
            "and ATLAS_DB_PASSWORD, or POSTGRES_PASSWORD from .env in the working directory."})
public class StageCommand implements Callable<Integer> {

    @Option(names = "--world", defaultValue = "fixture", description = "World id. Default: ${DEFAULT-VALUE}")
    String worldId;

    @Option(names = "--source", description = "Only this source id")
    String source;

    @Option(names = "--root", description = "Repository root (default: $ATLAS_ROOT or the nearest parent with sources.yaml)")
    Path root;

    @Inject
    Instance<AgroalDataSource> dataSource;

    @Inject
    Instance<Flyway> flyway;

    @ConfigProperty(name = "quarkus.datasource.jdbc.url")
    String jdbcUrl;

    @Override
    public Integer call() throws Exception {
        Workspace ws = Workspace.load(root, worldId);
        if (ws.sharedStagingMessage("stage") != null) {
            System.err.println(ws.sharedStagingMessage("stage"));
            return 2;
        }
        World world = ws.world();
        Set<String> worldSources = new LinkedHashSet<>();
        Set<String> credentialSources = new LinkedHashSet<>();
        for (World.Input in : world.inputs()) {
            (in.requiresCredential() != null ? credentialSources : worldSources).add(in.source());
        }
        if (source != null && !worldSources.contains(source) && !credentialSources.contains(source)) {
            System.err.println("World " + world.id() + " has no input from source " + source);
            return 2;
        }
        List<SourceStager> stagers = new ArrayList<>();
        for (SourceStager s : Stagers.ALL) {
            if (worldSources.contains(s.source()) && (source == null || source.equals(s.source()))) {
                stagers.add(s);
            }
        }
        for (String s : credentialSources) {
            if (source == null || source.equals(s)) {
                System.out.println("SKIP " + s + ": needs CLMS service key — see sources.yaml (not fetched)");
            }
        }
        for (String s : worldSources) {
            if (Stagers.ALL.stream().noneMatch(st -> st.source().equals(s))) {
                System.out.println("WARN no stager for source " + s);
            }
        }

        Map<String, LockFile.Entry> lock = LockFile.read(ws.paths().lockFile(world.id()), world.id()).byKey();
        if (lock.isEmpty()) {
            System.err.println("No lock file entries for world " + world.id() + ": run atlas fetch --world " + world.id());
            return 1;
        }
        try {
            requirePlan(world, FetchPlan.plan(world, ws.registry(), ws.paths().root(), null, Set.of()), lock);
        } catch (IllegalStateException e) {
            System.err.println(e.getMessage());
            return 1;
        }
        System.out.println("Migrating meta schema (Flyway) on " + jdbcUrl);
        flyway.get().migrate();
        Db db = new Db(dataSource.get());
        Tools tools = new Tools(ws.paths().root(), Tools.dbNameOf(jdbcUrl), StageCommand::log);
        StageContext ctx = new StageContext(world, ws.paths(), lock, db, tools, StageCommand::log);
        Files.createDirectories(ctx.stagingDir());

        long start = System.nanoTime();
        Map<String, SourceReport> reports = new StageRunner(ctx).run(stagers);
        double seconds = (System.nanoTime() - start) / 1e9;

        Path reportFile = ctx.stagingDir().resolve("stage-report.json");
        writeReport(reportFile, ctx, reports);
        printSummary(reports, seconds, reportFile);
        return reports.values().stream().anyMatch(r -> !r.status().equals("ok")) ? 1 : 0;
    }

    static void requirePlan(World world, FetchPlan.Plan plan, Map<String, LockFile.Entry> lock) {
        var orphaned = new java.util.TreeSet<>(lock.keySet());
        List<String> problems = new ArrayList<>();
        for (var target : plan.targets()) {
            var entry = lock.get(target.key());
            orphaned.remove(target.key());
            if (entry == null || !Fetcher.sameRequest(entry, target)) {
                problems.add((entry == null ? "unpinned " : "changed request ") + target.key());
            }
        }
        orphaned.forEach(key -> problems.add("orphaned " + key));
        if (!problems.isEmpty()) {
            throw new IllegalStateException("Lock differs from the fetch plan (run atlas fetch --world "
                    + world.id() + "): " + String.join(", ", problems));
        }
    }

    @SuppressWarnings("unchecked")
    static void writeReport(Path file, StageContext ctx, Map<String, SourceReport> reports) throws Exception {
        Map<String, Object> sources = new LinkedHashMap<>();
        if (Files.isRegularFile(file)) {
            Map<String, Object> old = Mappers.JSON.readValue(Files.readString(file), Map.class);
            if (old.get("sources") instanceof Map<?, ?> m) {
                sources.putAll((Map<String, Object>) m);
            }
        }
        for (SourceReport r : reports.values()) {
            sources.put(r.source(), r.toMap());
        }
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("world", ctx.world().id());
        out.put("generatedAt", Instant.now().truncatedTo(ChronoUnit.SECONDS).toString());
        out.put("database", ctx.tools().dbName());
        out.put("bboxEpsg3035", ctx.world().bbox().epsg3035());
        out.put("stagingHaloM", ctx.world().stagingHaloM());
        out.put("stagingBboxEpsg3035", ctx.stagingBbox());
        out.put("sources", sources);
        Files2.writeAtomic(file, Mappers.toJson(out));
    }

    @SuppressWarnings("unchecked")
    static void printSummary(Map<String, SourceReport> reports, double seconds, Path reportFile) {
        System.out.println();
        System.out.println("Stage report");
        for (SourceReport r : reports.values()) {
            System.out.printf("%-34s %-6s %s%n", r.source(), r.status(), r.schema());
            for (Map<String, Object> t : r.tables()) {
                String geom = "";
                if (t.get("geometry") instanceof Map<?, ?> g) {
                    geom = String.format("  srid-ok=%s null=%s invalid=%s outside=%s", g.get("crsOk"), g.get("nullGeoms"),
                            g.get("invalidGeoms"), g.get("outsideStagingBbox"));
                }
                System.out.printf("    %-32s %10s rows%s%n", t.get("name"), t.get("rows"), geom);
            }
            for (Map<String, Object> ras : r.rasters()) {
                System.out.printf("    raster %s %s%n", ras.get("name"), ras.getOrDefault("sum", ""));
            }
            for (Map.Entry<String, Object> c : r.checks().entrySet()) {
                String v = String.valueOf(c.getValue());
                System.out.printf("    check %s = %s%n", c.getKey(), v.length() > 200 ? v.substring(0, 200) + " …" : v);
            }
            for (String w : r.warnings()) {
                System.out.println("    WARN " + w);
            }
            Object err = r.toMap().get("error");
            if (err != null) {
                System.out.println("    ERROR " + err);
            }
        }
        System.out.printf("Staged %d sources in %.1f s. Report: %s%n", reports.size(), seconds, reportFile);
    }

    static synchronized void log(String line) {
        System.out.println(line);
    }
}
