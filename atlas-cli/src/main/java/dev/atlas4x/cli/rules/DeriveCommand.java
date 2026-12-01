package dev.atlas4x.cli.rules;

import dev.atlas4x.cli.common.AtlasPaths;
import dev.atlas4x.cli.common.Workspace;
import dev.atlas4x.cli.facts.FactsSchema;
import dev.atlas4x.cli.stage.Db;
import io.agroal.api.AgroalDataSource;
import jakarta.enterprise.inject.Instance;
import jakarta.inject.Inject;
import java.nio.file.Path;
import java.util.concurrent.Callable;
import picocli.CommandLine.Command;
import picocli.CommandLine.Option;

/** {@code atlas derive}: facts + ruleset → derived terrain, passability and corridors in the world schema. */
@Command(name = "derive", mixinStandardHelpOptions = true,
        description = {"Apply a ruleset (rulesets/<name>/ruleset.yaml) to the reconciled facts of a world: terrain class",
            "and passability per tile, corridors per edge, connected components and optional yields. Writes w_<world>.derived_*",
            "(replacing the rows of this ruleset). Run after atlas reconcile, before atlas publish --ruleset.",
            "Exit codes: 0 ok, 1 failure."})
public class DeriveCommand implements Callable<Integer> {

    @Option(names = "--world", defaultValue = "fixture", description = "World id. Default: ${DEFAULT-VALUE}")
    String worldId;

    @Option(names = "--ruleset", defaultValue = "default", paramLabel = "<name|path>",
            description = "Ruleset directory under rulesets/, or a path to a ruleset.yaml. Default: ${DEFAULT-VALUE}")
    String rulesetName;

    @Option(names = "--root", description = "Repository root (default: $ATLAS_ROOT or the nearest parent with sources.yaml)")
    Path root;

    @Option(names = "--print-id", description = "Print the resolved ruleset id without deriving a world.")
    boolean printId;

    @Inject
    Instance<AgroalDataSource> dataSource;

    @Override
    public Integer call() {
        long t0 = System.nanoTime();
        try {
            Ruleset ruleset = Ruleset.load(AtlasPaths.resolve(root), rulesetName);
            if (printId) {
                System.out.println(ruleset.id());
                return 0;
            }
            Workspace ws = Workspace.load(root, worldId);
            String schema = FactsSchema.schemaFor(ws.world().id());
            System.out.println("Deriving " + ruleset.id() + " (" + ws.paths().root().relativize(ruleset.file())
                    + ") on " + schema);
            Deriver.Result r = new Deriver(new Db(dataSource.get()), schema, ruleset, System.out::println).run();
            System.out.println("  terrain classes: " + r.classCounts());
            System.out.println("  corridors (kind/cost): " + r.corridorCounts());
            int largest = 0;
            for (int c = 0; c < r.graph().componentCount(); c++) {
                largest = Math.max(largest, r.graph().componentSize(c));
            }
            System.out.printf("  passable tiles: %d of %d; components: %d (largest %d tiles)%n",
                    r.graph().passableTileCount(), r.tiles().size(), r.graph().componentCount(), largest);
            System.out.printf("Derived in %.1f s%n", (System.nanoTime() - t0) / 1e9);
            return 0;
        } catch (Exception e) {
            System.err.println("ERROR derive failed: " + e.getMessage());
            return 1;
        }
    }
}
