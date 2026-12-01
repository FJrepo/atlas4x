package dev.atlas4x.cli.reconcile;

import dev.atlas4x.cli.common.Workspace;
import dev.atlas4x.cli.facts.FactsSchema;
import dev.atlas4x.cli.stage.Db;
import dev.atlas4x.cli.stage.Tools;
import io.agroal.api.AgroalDataSource;
import jakarta.enterprise.inject.Instance;
import jakarta.inject.Inject;
import java.nio.file.Path;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.Callable;
import org.eclipse.microprofile.config.inject.ConfigProperty;
import picocli.CommandLine.Command;
import picocli.CommandLine.Option;

/** {@code atlas reconcile}: staged data → facts schema {@code w_<world>} (see {@link Reconciler}). */
@Command(name = "reconcile", mixinStandardHelpOptions = true,
        description = {"Reconcile the staged data of a world into the facts schema w_<world>: tiles, admin units,",
            "fragments, country shares, per-tile facts (population, GDP, built-up, elevation, slope, land cover),",
            "allocations with lineage, edge crossings and line layers. Rebuilds the schema from scratch.",
            "Needs atlas stage first. Exit codes: 0 ok, 1 failure."})
public class ReconcileCommand implements Callable<Integer> {

    @Option(names = "--world", defaultValue = "fixture", description = "World id. Default: ${DEFAULT-VALUE}")
    String worldId;

    @Option(names = "--root", description = "Repository root (default: $ATLAS_ROOT or the nearest parent with sources.yaml)")
    Path root;

    @Option(names = "--keep-work", description = "Keep the raster exports under data/staging/<world>/reconcile/")
    boolean keepWork;

    @Inject
    Instance<AgroalDataSource> dataSource;

    @ConfigProperty(name = "quarkus.datasource.jdbc.url")
    String jdbcUrl;

    @Override
    public Integer call() throws Exception {
        Workspace ws = Workspace.load(root, worldId);
        Reconciler r = create(ws, new Db(dataSource.get()), jdbcUrl, FactsSchema.schemaFor(ws.world().id()));
        try {
            r.run(keepWork);
        } catch (Exception e) {
            System.err.println("ERROR " + e.getMessage());
            return 1;
        }
        printSummary(r);
        return 0;
    }

    public static Reconciler create(Workspace ws, Db db, String jdbcUrl, String schema) {
        Tools tools = new Tools(ws.paths().root(), Tools.dbNameOf(jdbcUrl), ReconcileCommand::log);
        return new Reconciler(new ReconcileContext(ws.world(), ws.paths(), db, tools, schema, ReconcileCommand::log));
    }

    static void printSummary(Reconciler r) {
        System.out.println();
        System.out.println("Reconcile summary (" + r.context().schema() + ")");
        for (Map.Entry<String, Object> e : r.context().checks().entrySet()) {
            String v = String.valueOf(e.getValue());
            System.out.printf("  %-28s %s%n", e.getKey(), v.length() > 600 ? v.substring(0, 600) + " …" : v);
        }
        StringBuilder t = new StringBuilder();
        r.timings().forEach((k, v) -> t.append(String.format(Locale.ROOT, "%s %.1fs, ", k, v)));
        System.out.println("  timings: " + t.substring(0, Math.max(0, t.length() - 2)));
    }

    static synchronized void log(String line) {
        System.out.println(line);
    }
}
