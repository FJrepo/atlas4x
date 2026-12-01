package dev.atlas4x.cli.verify;

import dev.atlas4x.cli.common.AtlasPaths;
import dev.atlas4x.cli.common.Workspace;
import dev.atlas4x.cli.facts.FactsSchema;
import dev.atlas4x.cli.publish.FactsRegistry;
import dev.atlas4x.cli.publish.LicenceGate;
import dev.atlas4x.cli.publish.MapView;
import dev.atlas4x.cli.release.LakeShape;
import dev.atlas4x.cli.release.LakeOverview;
import dev.atlas4x.cli.release.ReliefInventory;
import dev.atlas4x.cli.publish.Publisher;
import dev.atlas4x.cli.publish.Relief;
import dev.atlas4x.cli.registry.Registry;
import dev.atlas4x.cli.reconcile.ReconcileCommand;
import dev.atlas4x.cli.release.Release;
import dev.atlas4x.cli.release.ReleaseAliases;
import dev.atlas4x.cli.release.ReleaseId;
import dev.atlas4x.cli.rules.Deriver;
import dev.atlas4x.cli.rules.Ruleset;
import dev.atlas4x.cli.stage.Db;
import dev.atlas4x.cli.stage.DbLease;
import io.agroal.api.AgroalDataSource;
import jakarta.enterprise.inject.Instance;
import jakarta.inject.Inject;
import java.io.IOException;
import java.math.BigInteger;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.concurrent.Callable;
import org.eclipse.microprofile.config.inject.ConfigProperty;
import picocli.CommandLine.Command;
import picocli.CommandLine.Option;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/** {@code atlas verify}: contract validity, invariants and (with --rebuild) reproducibility of a release. */
@Command(name = "verify", mixinStandardHelpOptions = true,
        description = {"Verify a release: contract validity (same reader as atlas render), file hashes, grid, country",
            "shares, fragments, edges, credits; with the facts database (world from --world or manifest.world):",
            "population conservation per municipality, GDP conservation per NUTS-3 region and release = facts.",
            "World views (+rules-…): terrain/passability consistency and corridors. Canaries from",
            "canaries/<world>.yaml (golden facts: terrain of places, connectivity, superlatives, ranges).",
            "--rebuild reconciles (and derives, for a world view) and publishes again into a scratch schema and",
            "directory and compares all file hashes. Public releases (manifest.audience) must pass the licence",
            "gate against sources.yaml. Facts identity: manifest.factsDigest = digest of the facts files, metric",
            "semantics, grid, inputs and licence flags (sources.yaml); the facts id is registered as active with this",
            "digest in worlds/facts-registry.json (retired, unregistered or another digest: FAIL); every release next",
            "to it with the same facts id has the same digest. A legacy v1 release without factsDigest is reported as",
            "LEGACY (warning) unless --strict. With the database: manifest.inputs matches the tuples reconcile",
            "consumed from the staging lock and repository curation pins.",
            "Exit codes: 0 all checks pass (LEGACY warnings allowed), 1 a check failed."})
public class VerifyCommand implements Callable<Integer> {

    @Option(names = "--release", required = true, paramLabel = "<dir|alias>", description = "Release directory or alias.")
    Path release;

    @Option(names = "--world", description = "World id for the database checks (default: manifest.world).")
    String worldId;

    @Option(names = "--rebuild", description = "Rebuild from the staged data into a scratch schema and directory and "
            + "compare all file hashes.")
    boolean rebuild;

    @Option(names = "--no-db", description = "Skip the database checks (release files only).")
    boolean noDb;

    @Option(names = "--canaries", paramLabel = "<file>",
            description = "Canary file (default: canaries/<world>.yaml when it exists).")
    Path canaries;

    @Option(names = "--no-canaries", description = "Do not evaluate canaries.")
    boolean noCanaries;

    @Option(names = "--strict", description = "Require current facts identity and complete pipeline output "
            + "(file inventory, bbox grid and fragment accounting), and the release world's relief policy.")
    boolean strict;

    @Option(names = "--keep", description = "Keep the rebuild schema, raster exports and release files for inspection.")
    boolean keep;

    @Option(names = "--root", description = "Repository root (default: $ATLAS_ROOT or the nearest parent with sources.yaml)")
    Path root;

    @Inject
    Instance<AgroalDataSource> dataSource;

    @ConfigProperty(name = "quarkus.datasource.jdbc.url")
    String jdbcUrl;

    @Override
    public Integer call() throws Exception {
        long t0 = System.nanoTime();
        Path dir;
        try {
            dir = ReleaseAliases.resolve(release, root).toAbsolutePath().normalize();
        } catch (IOException | IllegalArgumentException e) {
            System.err.println("ERROR cannot resolve release " + release + ": " + e.getMessage());
            return 1;
        }
        System.out.println("Verifying " + dir);
        Verifier v = new Verifier(c -> System.out.printf("%s %-24s %s%n", !c.ok() ? "FAIL"
                : c.detail().startsWith("skipped: ") ? "SKIP"
                : c.detail().startsWith(Verifier.LEGACY) ? "LEGACY" : "PASS", c.name(), c.detail()));
        Release rel = v.verifyFiles(dir, strict);
        ReleaseId id = v.verifyReleaseId(dir);
        if (id != null) {
            v.reliefPin(dir, id, AtlasPaths.resolve(root), strict);
        }
        v.verifyAliases(dir.getParent(), root);
        if (rel != null) {
            if (strict || !noDb || rebuild) {
                v.verifyPublishedFiles(dir, rel);
            }
            Registry sources = null;
            try {
                sources = Registry.load(AtlasPaths.resolve(root).registryFile());
                v.licenceGate(dir, rel, sources);
            } catch (Exception e) {
                v.fail("licence gate", "cannot load sources.yaml: " + e.getMessage());
            }
            FactsRegistry facts = null;
            Path factsFile = FactsRegistry.file(AtlasPaths.resolve(root).root());
            try {
                facts = FactsRegistry.load(factsFile);
            } catch (Exception e) {
                v.fail("facts registry", "cannot load " + factsFile + ": " + e.getMessage());
            }
            if (sources != null && facts != null) {
                v.factsIdentity(dir, rel, dir.getParent(), sources, facts, strict);
            }
        }
        String world = worldId != null ? worldId : manifestWorld(dir);
        Db db = world != null && (!noDb || rebuild) ? new Db(dataSource.get()) : null;
        if (world == null && (!noDb || rebuild)) {
            v.fail("facts schema", "no world: pass --world or publish with manifest.world");
        }
        String schema = world == null ? null : FactsSchema.schemaFor(world);
        Db facts = noDb ? null : db;
        try (var lease = facts == null ? null : DbLease.shared(facts, schema)) {
            if (facts != null) {
                v.verifyFacts(rel, facts, schema);
                v.reliefInput(dir, () -> Relief.factsDem(facts, schema, AtlasPaths.resolve(root).root()));
                if (rel != null) {
                    try {
                        Workspace ws = Workspace.load(root, world);
                        v.inputsLineage(dir, rel, facts, schema, ws);
                        v.verifyMunicipalStructureFacts(dir, rel, facts, schema);
                        v.verifyLakeShapeFacts(dir, rel, facts, schema);
                    } catch (Exception e) {
                        v.fail("inputs lineage", "cannot load world " + world + ": " + e.getMessage());
                    }
                }
            }
            if (rel != null) {
                v.verifyYields(rel, AtlasPaths.resolve(root), facts, schema);
                if (!noCanaries) {
                    canaries(v, rel, dir, world, facts);
                }
            }
        }
        if (rebuild && db != null && id != null) {
            rebuild(v, db, world, dir, rel == null ? null : rel.manifest().ruleset(),
                    id.facts(), id.revision(), id.publicRelease() ? LicenceGate.PUBLIC : LicenceGate.LOCAL);
        }
        long failed = v.checks().stream().filter(c -> !c.ok()).count();
        long legacy = v.checks().stream().filter(c -> c.ok() && c.detail().startsWith(Verifier.LEGACY)).count();
        System.out.printf("verify: %d checks, %d failed%s (%.1f s) — %s%n", v.checks().size(), failed,
                legacy == 0 ? "" : ", " + legacy + " legacy", (System.nanoTime() - t0) / 1e9,
                failed == 0 ? "OK" : "FAILED");
        return failed == 0 ? 0 : 1;
    }

    private void canaries(Verifier v, Release rel, Path dir, String world, Db db) {
        try {
            if (canaries != null) {
                runCanaries(v, rel, dir, world, db, canaries);
            } else if (world != null) {
                Path base = AtlasPaths.resolve(root).root().resolve("canaries");
                Path file = base.resolve(world + ".yaml");
                if (Files.isRegularFile(file)) {
                    runCanaries(v, rel, dir, world, db, file);
                } else {
                    System.out.println("(no canaries: " + file + " does not exist)");
                }
                String facts = rel.manifest().facts();
                if (facts != null && facts.matches("[a-z0-9][a-z0-9.-]{0,127}") && !facts.equals(world)) {
                    Path factsCanaries = base.resolve(facts + ".yaml");
                    if (Files.isRegularFile(factsCanaries)) {
                        runCanaries(v, rel, dir, world, db, factsCanaries);
                    }
                }
                String ruleset = rel.manifest().ruleset();
                if (ruleset != null && ruleset.matches("rules-[0-9]+\\.[0-9]+\\.[0-9]+")) {
                    Path edition = base.resolve(world + "-" + ruleset + ".yaml");
                    if (Files.isRegularFile(edition)) {
                        runCanaries(v, rel, dir, world, db, edition);
                    }
                }
            }
        } catch (Exception e) {
            v.fail("canaries", e.getMessage());
        }
    }

    private void runCanaries(Verifier v, Release rel, Path dir, String world, Db db, Path file) {
        try {
            Canaries.CanaryFile f = Canaries.load(file);
            System.out.println("Canaries from " + file + " (" + f.canaries().size() + ")");
            new Canaries(rel, dir, db, db == null || world == null ? null : FactsSchema.schemaFor(world))
                    .evaluate(f, v);
        } catch (Exception e) {
            v.fail("canaries", "cannot evaluate " + file + ": " + e.getMessage());
        }
    }

    private void rebuild(Verifier v, Db db, String world, Path published, String rulesetId, String factsId,
            BigInteger revision, String audience) {
        RebuildScratch scratch = null;
        try {
            Workspace ws = Workspace.load(root, world);
            scratch = RebuildScratch.create(db, ws.paths(), world);
            String schema = scratch.schema();
            Path out = scratch.releaseDir();
            System.out.println("Rebuilding into schema " + schema + " and " + scratch.rasterDir() + " …");
            ReconcileCommand.create(ws, db, jdbcUrl, schema).run();
            Ruleset ruleset = null;
            if (rulesetId != null && !FactsSchema.FACTS_ONLY_RULESET.equals(rulesetId)) {
                ruleset = Ruleset.findById(ws.paths(), rulesetId);
                if (ruleset == null) {
                    throw new IllegalStateException("no rulesets/*/ruleset.yaml has id " + rulesetId);
                }
                new Deriver(db, schema, ruleset, line -> { }).run();
            }
            JsonNode manifest = new ObjectMapper().readTree(published.resolve("manifest.json"));
            JsonNode extensions = manifest.path("extensions");
            boolean legacyReliefDevice = LicenceGate.PUBLIC.equals(audience) && extensions.has(Relief.EXTENSION)
                    && new ObjectMapper().readTree(published.resolve(Relief.INDEX)).path("generator").has("device");
            new Publisher(ws, db, schema, ruleset, audience, line -> { }).factsId(factsId).releaseRevision(revision)
                    .mapView(extensions.has(MapView.EXTENSION)).lakeShapes(manifest.path("files").has(LakeShape.FILE))
                    .presentationIndexes(manifest.path("files").has(LakeOverview.FILE),
                            manifest.path("files").has(ReliefInventory.FILE))
                    .writeTo(out, legacyReliefDevice);
            v.compareReleases(published, out);
        } catch (Exception e) {
            v.fail("rebuild reproducible", "rebuild failed: " + e.getMessage());
        } finally {
            if (scratch != null && keep) {
                System.out.println("Kept rebuild schema " + scratch.schema() + " and directory " + scratch.rasterDir());
            } else if (scratch != null) {
                try {
                    scratch.clean();
                } catch (Exception e) {
                    System.err.println("warning: rebuild clean-up failed: " + e.getMessage());
                }
            }
        }
    }

    private static String manifestWorld(Path dir) {
        try {
            JsonNode m = new ObjectMapper().readTree(dir.resolve("manifest.json").toFile());
            return m.path("world").isString() ? m.path("world").asString() : null;
        } catch (Exception e) {
            return null;
        }
    }
}
