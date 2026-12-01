package dev.atlas4x.cli.facts;

import dev.atlas4x.cli.common.AtlasPaths;
import dev.atlas4x.cli.release.ReleaseId;
import dev.atlas4x.cli.world.World;
import java.nio.file.Path;

/**
 * Names shared by {@code atlas reconcile}, {@code publish} and {@code verify}: the per-world facts schema
 * {@code w_<world>} (created by {@code atlas reconcile}, not by Flyway, because it is derived data that is dropped and
 * rebuilt on every run), the release id and directories.
 */
public final class FactsSchema {

    /** Suffix of facts-only releases (no ruleset yet): {@code <facts>+facts}. */
    public static final String FACTS_ONLY_RULESET = "facts-only";

    private FactsSchema() {
    }

    /** {@code w_<world id with underscores>}. */
    public static String schemaFor(String worldId) {
        String s = "w_" + worldId.replace('-', '_');
        check(s);
        return s;
    }

    /** Guards dynamic schema names used in SQL. */
    public static String check(String schema) {
        if (!schema.matches("w_[a-z0-9_]+")) {
            throw new IllegalArgumentException("Not a facts schema name: " + schema);
        }
        return schema;
    }

    public static String releaseId(World world) {
        return releaseId(world, null);
    }

    /** {@code <facts>+<rulesetId>}, e.g. {@code fixture-2026.0+rules-0.1.0}; facts-only without a ruleset (null). */
    public static String releaseId(World world, String rulesetId) {
        return new ReleaseId(factsId(world), rulesetId == null ? "facts" : rulesetId, world.releaseRevision(), false)
                .toString();
    }

    public static String factsId(World world) {
        if (world.release() == null) {
            throw new IllegalStateException("World " + world.id() + " has no release section (facts id, title)");
        }
        return world.release().facts();
    }

    public static Path releasesDir(AtlasPaths paths) {
        return paths.dataDir().resolve("releases");
    }

    /** Scratch directory of a reconcile run: {@code data/staging/<world>/reconcile/<schema>/}. */
    public static Path workDir(AtlasPaths paths, String worldId, String schema) {
        return paths.stagingDir(worldId).resolve("reconcile").resolve(schema);
    }
}
