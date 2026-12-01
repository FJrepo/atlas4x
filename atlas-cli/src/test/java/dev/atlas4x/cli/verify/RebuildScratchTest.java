package dev.atlas4x.cli.verify;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.junit.jupiter.api.Assumptions.assumeTrue;

import dev.atlas4x.cli.common.AtlasPaths;
import dev.atlas4x.cli.facts.FactsSchema;
import dev.atlas4x.cli.stage.Db;
import dev.atlas4x.cli.world.RegistryAndWorldTest;
import java.nio.file.Files;
import java.nio.file.Path;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.postgresql.ds.PGSimpleDataSource;

class RebuildScratchTest {

    @Test
    void schemaNamesAreUniqueAndFitPostgres() {
        assertTrue(RebuildScratch.schemaFor("fixture-at").matches("w_fixture_at_rebuild_[a-f0-9]{24}"));
        String world = "x".repeat(64);
        String first = RebuildScratch.schemaFor(world);
        String second = RebuildScratch.schemaFor(world);
        assertEquals(63, FactsSchema.check(first).length());
        assertNotEquals(first, second);
    }

    @Test
    void cleaningOneRebuildPreservesTheOtherSchemaAndFiles(@TempDir Path data) throws Exception {
        Db db = connect();
        AtlasPaths paths = new AtlasPaths(data, data.resolve("cache"), data);
        String world = "rebuild-isolation-test";
        RebuildScratch other = RebuildScratch.create(db, paths, world);
        try {
            RebuildScratch first = RebuildScratch.create(db, paths, world);
            try {
                assertNotEquals(other.schema(), first.schema());
                assertNotEquals(other.rasterDir(), first.rasterDir());
                assertEquals(FactsSchema.workDir(paths, world, first.schema()), first.rasterDir());
                addScratchContents(db, first);
                addScratchContents(db, other);
            } finally {
                first.clean();
            }
            assertEquals(0L, db.count("SELECT count(*) FROM pg_namespace WHERE nspname = ?", first.schema()));
            assertFalse(Files.exists(first.rasterDir()));
            assertTrue(db.tableExists(other.schema(), "scratch"));
            assertTrue(Files.isRegularFile(other.rasterDir().resolve("raster")));
            assertTrue(Files.isRegularFile(other.releaseDir().resolve("manifest.json")));
        } finally {
            other.clean();
        }
    }

    private static void addScratchContents(Db db, RebuildScratch scratch) throws Exception {
        db.exec("CREATE TABLE " + scratch.schema() + ".scratch (id int)");
        Files.createFile(scratch.rasterDir().resolve("raster"));
        Files.createFile(Files.createDirectory(scratch.releaseDir()).resolve("manifest.json"));
    }

    private static Db connect() throws Exception {
        String url = System.getenv("ATLAS_JDBC_URL");
        assumeTrue(url != null && !url.isBlank(), "ATLAS_JDBC_URL not set: run source <(scripts/worktree-env.sh)");
        var source = new PGSimpleDataSource();
        source.setURL(url);
        source.setUser(System.getenv().getOrDefault("ATLAS_DB_USER", "atlas"));
        String password = System.getenv("ATLAS_DB_PASSWORD");
        Path env = RegistryAndWorldTest.ROOT.resolve(".env");
        if (password == null && Files.isRegularFile(env)) {
            try (var lines = Files.lines(env)) {
                password = lines.filter(line -> line.startsWith("POSTGRES_PASSWORD="))
                        .map(line -> line.substring("POSTGRES_PASSWORD=".length()).trim()).findFirst().orElse("");
            }
        }
        source.setPassword(password);
        return new Db(source);
    }
}
