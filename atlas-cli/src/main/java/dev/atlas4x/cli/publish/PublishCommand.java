package dev.atlas4x.cli.publish;

import dev.atlas4x.cli.common.Workspace;
import dev.atlas4x.cli.facts.FactsSchema;
import dev.atlas4x.cli.rules.Ruleset;
import dev.atlas4x.cli.stage.Db;
import io.agroal.api.AgroalDataSource;
import jakarta.enterprise.inject.Instance;
import jakarta.inject.Inject;
import java.nio.file.Path;
import java.util.concurrent.Callable;
import picocli.CommandLine.Command;
import picocli.CommandLine.Option;

/** {@code atlas publish}: facts schema → release directory (see {@link Publisher}). */
@Command(name = "publish", mixinStandardHelpOptions = true,
        description = {"Publish the reconciled facts of a world (schema w_<world>) as a release directory",
            "data/releases/<facts>+facts/ per docs/release-format.md, or with --ruleset the world view",
            "data/releases/<facts>+<ruleset id>/ (facts + terrain, passability, corridors from atlas derive).",
            "manifest.factsDigest hashes the tile facts basis, the metric semantics,",
            "the grid, the consumed inputs and their licence flags. The facts id (release.facts of the world file)",
            "must be registered in the committed worlds/facts-registry.json as active with this digest. A retired",
            "id, an id registered with another digest and (without --register) an unregistered id are refused.",
            "A change to this basis needs a new facts id in the world file (e.g. fixture-2026.1 -> fixture-2026.2).",
            "Releases are immutable: written to a temporary directory, validated, renamed into a NEW directory,",
            "then listed in data/releases/index.json. Aliases for default rules editions move after the index.",
            "Identical releases are kept. Different content under an existing release id is refused.",
            "Set releaseRevision >= 2 in the world file to publish presentation changes with a .rN suffix.",
            "--audience public writes <id>-public/ and refuses it unless the licence gate passes.",
            "Needs atlas reconcile (and atlas derive for --ruleset) first. Exit codes: 0 ok, 1 failure,",
            "3 facts identity or release collision refused."})
public class PublishCommand implements Callable<Integer> {

    @Option(names = "--world", defaultValue = "fixture", description = "World id. Default: ${DEFAULT-VALUE}")
    String worldId;

    @Option(names = "--ruleset", paramLabel = "<name|path>",
            description = "Publish the world view of this ruleset (directory under rulesets/ or a ruleset.yaml); "
                    + "it must have been derived with atlas derive. Default: facts only.")
    String rulesetName;

    @Option(names = "--audience", defaultValue = "local", paramLabel = "local|public",
            description = {"Audience, recorded in manifest.audience. local (default): may use every lawfully obtained",
                "source. public: release id gets the suffix -public, and the licence gate (sources.yaml: redistribution,",
                "attribution, required notices, change notes, ODbL database licence, no GISCO boundaries) must pass,",
                "else nothing is installed."})
    String audience;

    @Option(names = "--register",
            description = {"When the world's facts id is not in worlds/facts-registry.json yet, add it (status active,",
                "this digest) and publish; commit the changed file. An id that is already registered is never changed:",
                "with the same digest --register is a no-op, otherwise the publish is refused."})
    boolean register;

    @Option(names = "--note", paramLabel = "<text>", description = "Note of a new registry entry (with --register).")
    String note;

    @Option(names = "--out", paramLabel = "<dir>", description = "Releases directory (default: data/releases)")
    Path out;

    @Option(names = "--root", description = "Repository root (default: $ATLAS_ROOT or the nearest parent with sources.yaml)")
    Path root;

    @Inject
    Instance<AgroalDataSource> dataSource;

    @Override
    public Integer call() throws Exception {
        if (!LicenceGate.AUDIENCES.contains(audience)) {
            System.err.println("ERROR --audience must be local or public, not " + audience);
            return 2;
        }
        if (note != null && !register) {
            System.err.println("ERROR --note needs --register");
            return 2;
        }
        Workspace ws = Workspace.load(root, worldId);
        String schema = FactsSchema.schemaFor(ws.world().id());
        Db db = new Db(dataSource.get());
        if (!db.tableExists(schema, "run")) {
            System.err.println("ERROR no reconciled facts in schema " + schema + ": run atlas reconcile --world "
                    + ws.world().id());
            return 1;
        }
        long t0 = System.nanoTime();
        Path dir = out != null ? out : FactsSchema.releasesDir(ws.paths());
        try {
            Ruleset ruleset = rulesetName == null ? null : Ruleset.load(ws.paths(), rulesetName);
            Path release = new Publisher(ws, db, schema, ruleset, audience, System.out::println)
                    .publish(dir, new Publisher.Registration(FactsRegistry.file(ws.paths().root()), register, note));
            System.out.printf("Published %s in %.1f s%n", release, (System.nanoTime() - t0) / 1e9);
            return 0;
        } catch (FactsRegistry.Refused e) {
            System.err.println("ERROR publish refused (" + e.decision() + "): " + e.getMessage());
            return 3;
        } catch (ReleaseInstaller.Collision e) {
            System.err.println("ERROR publish refused: " + e.getMessage());
            return 3;
        } catch (Exception e) {
            System.err.println("ERROR publish failed: " + e.getMessage());
            return 1;
        }
    }
}
