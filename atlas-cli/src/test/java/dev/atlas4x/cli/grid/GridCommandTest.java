package dev.atlas4x.cli.grid;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import dev.atlas4x.core.grid.Hex;
import dev.atlas4x.core.grid.HexGrid;
import io.quarkus.test.junit.main.LaunchResult;
import io.quarkus.test.junit.main.QuarkusMainLauncher;
import io.quarkus.test.junit.main.QuarkusMainTest;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

@QuarkusMainTest
class GridCommandTest {

    @TempDir
    Path tmp;

    @Test
    void tilesForFixtureBbox(QuarkusMainLauncher launcher) throws Exception {
        Path out = tmp.resolve("tiles.json");
        LaunchResult result = launcher.launch("grid", "tiles", "--bbox", "4271000,2631000,4352000,2724000",
                "--out", out.toString());
        assertEquals(0, result.exitCode(), result.getErrorOutput());
        JsonNode root = new ObjectMapper().readTree(out.toFile());
        List<Hex> expected = HexGrid.eu3035().hexesIntersecting(4271000, 2631000, 4352000, 2724000);
        assertEquals("eu3035-hex5k-v1", root.get("grid").asText());
        assertEquals(expected.size(), root.get("count").asInt());
        assertEquals(expected.size(), root.get("q").size());
        assertEquals(expected.size(), root.get("r").size());
        for (int i = 0; i < expected.size(); i++) {
            assertEquals(expected.get(i), new Hex(root.get("q").get(i).asInt(), root.get("r").get(i).asInt()));
        }
        assertTrue(result.getOutput().contains(expected.size() + " tiles"));
    }

    @Test
    void invalidBboxIsAUsageError(QuarkusMainLauncher launcher) {
        Path out = tmp.resolve("bad.json");
        assertEquals(2, launcher.launch("grid", "tiles", "--bbox", "1,2,3", "--out", out.toString()).exitCode());
        assertEquals(2, launcher.launch("grid", "tiles", "--bbox", "5,0,1,1", "--out", out.toString()).exitCode());
        assertEquals(2, launcher.launch("grid", "tiles", "--bbox", "a,0,1,1", "--out", out.toString()).exitCode());
        assertTrue(Files.notExists(out));
    }

    @Test
    void vectorsCommandWritesTheCommittedFixture(QuarkusMainLauncher launcher) throws Exception {
        Path out = tmp.resolve("vectors.json");
        LaunchResult result = launcher.launch("grid", "vectors", "--out", out.toString());
        assertEquals(0, result.exitCode(), result.getErrorOutput());
        assertEquals(Files.readString(GridVectorsTest.FIXTURE), Files.readString(out));
    }
}
