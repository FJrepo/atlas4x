package dev.atlas4x.cli.verify;

import dev.atlas4x.cli.common.AtlasPaths;
import dev.atlas4x.cli.facts.FactsSchema;
import dev.atlas4x.cli.stage.Db;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.SQLException;
import java.util.Comparator;
import java.util.UUID;

/** The resources owned by one verify rebuild. Reconcile derives its raster directory from the target schema. */
record RebuildScratch(Db db, String schema, Path rasterDir) {

    private static final int MAX_SCHEMA_LENGTH = 63; // PostgreSQL's identifier limit in bytes (names are ASCII).
    private static final String SUFFIX_PREFIX = "_rebuild_";
    private static final int RANDOM_LENGTH = 24;

    static String schemaFor(String world) {
        String base = FactsSchema.schemaFor(world);
        int maxBaseLength = MAX_SCHEMA_LENGTH - SUFFIX_PREFIX.length() - RANDOM_LENGTH;
        String suffix = UUID.randomUUID().toString().replace("-", "").substring(0, RANDOM_LENGTH);
        return base.substring(0, Math.min(base.length(), maxBaseLength)) + SUFFIX_PREFIX + suffix;
    }

    static RebuildScratch create(Db db, AtlasPaths paths, String world) throws IOException, SQLException {
        String schema = schemaFor(world);
        Path rasterDir = FactsSchema.workDir(paths, world, schema);
        Files.createDirectories(rasterDir.getParent());
        Files.createDirectory(rasterDir);
        try {
            // Claim the schema before asking reconcile to reset it. An existing schema belongs to another run.
            db.exec("CREATE SCHEMA " + schema);
        } catch (SQLException | RuntimeException e) {
            try {
                Files.delete(rasterDir);
            } catch (IOException cleanup) {
                e.addSuppressed(cleanup);
            }
            throw e;
        }
        return new RebuildScratch(db, schema, rasterDir);
    }

    Path releaseDir() {
        return rasterDir.resolve("release");
    }

    void clean() throws IOException, SQLException {
        try {
            db.exec("DROP SCHEMA IF EXISTS " + schema + " CASCADE");
        } finally {
            if (!Files.notExists(rasterDir)) {
                try (var paths = Files.walk(rasterDir)) {
                    for (Path path : paths.sorted(Comparator.reverseOrder()).toList()) {
                        Files.delete(path);
                    }
                }
            }
        }
    }
}
