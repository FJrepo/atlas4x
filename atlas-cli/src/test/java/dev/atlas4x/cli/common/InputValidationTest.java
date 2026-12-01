package dev.atlas4x.cli.common;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import dev.atlas4x.cli.fetch.LockFile;
import dev.atlas4x.cli.registry.Registry;
import dev.atlas4x.cli.world.RegistryAndWorldTest;
import dev.atlas4x.cli.world.World;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/**
 * Rejections at the import boundary: one safe-basename and root-containment check for cache paths, lock entries and
 * world items (GET and SPARQL), world ids validated before any file is opened, and identifier checks for SQL.
 */
class InputValidationTest {

    static final Path ROOT = RegistryAndWorldTest.ROOT;

    @TempDir
    Path tmp;

    @Test
    void safeNamesAcceptTheFixtureAndRejectTraversal() {
        assertEquals("GHS_POP_E2020_GLOBE_R2023A_54009_100_V1_0_R4_C19.zip",
                SafeNames.basename("GHS_POP_E2020_GLOBE_R2023A_54009_100_V1_0_R4_C19.zip"));
        assertEquals("211.2025.03.1_01_bevoelkerungsstand-2025dez-tabellen.xlsx",
                SafeNames.basename("211.2025.03.1_01_bevoelkerungsstand-2025dez-tabellen.xlsx"));
        for (String bad : List.of("../x.zip", "a/b.zip", "..", ".hidden", "a\\b", "x..zip", "", "a b.zip", "a;rm.zip",
                "x\u0000.zip")) {
            assertThrows(IllegalArgumentException.class, () -> SafeNames.basename(bad), bad);
        }
        for (String bad : List.of("../fixture", "Fixture", "fix ture", "-x", "a/b", "")) {
            assertThrows(IllegalArgumentException.class, () -> SafeNames.worldId(bad), bad);
        }
        assertThrows(IllegalArgumentException.class, () -> SafeNames.basename(null));
        assertEquals("land_surface", SafeNames.sqlIdentifier("land_surface"));
        for (String bad : List.of("t text); DROP TABLE x; --", "a-b", "\"x\"", "1abc", "x".repeat(64), "Upper")) {
            assertThrows(IllegalArgumentException.class, () -> SafeNames.sqlIdentifier(bad), bad);
        }
    }

    @Test
    void cachePathsStayInsideTheRawCache() {
        AtlasPaths p = new AtlasPaths(tmp, tmp.resolve("cache"), tmp.resolve("data"));
        assertEquals(tmp.resolve("cache/raw/ghsl/pop/a.zip"), p.rawFile("ghsl", "pop", "a.zip"));
        assertThrows(IllegalArgumentException.class, () -> p.rawFile("ghsl", "pop", "../../../etc/passwd"));
        assertThrows(IllegalArgumentException.class, () -> p.rawFile("..", "pop", "a.zip"));
        assertThrows(IllegalArgumentException.class, () -> p.rawFile("ghsl", "../..", "a.zip"));
        assertThrows(IllegalArgumentException.class, () -> p.worldFile("../sources"));
        assertThrows(IllegalArgumentException.class, () -> p.lockFile("a/../../b"));
        assertThrows(IllegalArgumentException.class, () -> p.stagingDir(".."));
        assertThrows(IllegalArgumentException.class, () -> SafeNames.within(tmp, "a", "../../b"));
        assertEquals(tmp.resolve("worlds/queries/x.rq"), SafeNames.within(tmp, "worlds/queries/x.rq"));
    }

    @Test
    void cachePathsRejectEscapingAndDanglingSymlinks() throws IOException {
        AtlasPaths p = new AtlasPaths(tmp, tmp.resolve("cache"), tmp.resolve("data"));
        Path source = Files.createDirectories(p.rawDir().resolve("ghsl"));
        Path outside = Files.createDirectory(tmp.resolve("outside"));
        Files.createSymbolicLink(source.resolve("pop"), outside);
        assertThrows(IllegalArgumentException.class, () -> p.rawFile("ghsl", "pop", "new.zip"));
        Path asset = Files.createDirectory(source.resolve("built-s"));
        Files.createSymbolicLink(asset.resolve("present.zip"), Files.createFile(outside.resolve("present.zip")));
        Files.createSymbolicLink(asset.resolve("absent.zip"), outside.resolve("absent.zip"));
        assertThrows(IllegalArgumentException.class, () -> p.rawFile("ghsl", "built-s", "present.zip"));
        assertThrows(IllegalArgumentException.class, () -> p.rawFile("ghsl", "built-s", "absent.zip"));
        assertEquals(asset.resolve("normal.zip"), p.rawFile("ghsl", "built-s", "normal.zip"));
    }

    @Test
    void worldIdIsValidatedBeforeTheYamlIsOpened() {
        IllegalArgumentException e = assertThrows(IllegalArgumentException.class,
                () -> Workspace.load(ROOT, "../sources"));
        assertTrue(e.getMessage().contains("world id"), e.getMessage());
        assertThrows(IllegalArgumentException.class, () -> Workspace.load(ROOT, "fixture/../fixture"));
    }

    @Test
    void lockEntriesWithUnsafeNamesAreRejected() throws IOException {
        for (String[] bad : new String[][] {{"ghsl", "pop", "../../x.zip"}, {"../ghsl", "pop", "x.zip"},
                {"ghsl", "a/b", "x.zip"}}) {
            Path f = tmp.resolve("w.lock.json");
            Files.writeString(f, LockFile.of("w", List.of(new LockFile.Entry(bad[0], bad[1], bad[2], "https://h/x",
                    null, null, 1, "ab".repeat(32)))).toJson());
            IOException e = assertThrows(IOException.class, () -> LockFile.read(f, "w"), String.join("/", bad));
            assertTrue(e.getMessage().contains("unsafe lock entry"), e.getMessage());
        }
    }

    @Test
    void worldItemsNeedPlainFileNamesAndQueryFiles() throws IOException {
        Registry r = Registry.load(ROOT.resolve("sources.yaml"));
        String yaml = Files.readString(ROOT.resolve("worlds/fixture.yaml"));
        // a SPARQL target with a traversing cache file name, and a query outside worlds/queries
        String bad = yaml.replace("file: mountains.json", "file: ../../mountains.json")
                .replace("sparql: worlds/queries/wikidata-heritage.rq", "sparql: ../outside.rq");
        Path f = tmp.resolve("fixture.yaml");
        Files.writeString(f, bad);
        IOException e = assertThrows(IOException.class, () -> World.load(f, r));
        assertTrue(e.getMessage().contains("file must be a plain file name") && e.getMessage().contains("../../mountains"),
                e.getMessage());
        assertTrue(e.getMessage().contains("sparql must be a query file"), e.getMessage());
    }
}
