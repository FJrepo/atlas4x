package dev.atlas4x.cli.inspect;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import dev.atlas4x.cli.release.SyntheticRelease;
import dev.atlas4x.core.grid.Hex;
import dev.atlas4x.core.grid.Point;
import io.quarkus.test.junit.main.LaunchResult;
import io.quarkus.test.junit.main.QuarkusMainLauncher;
import io.quarkus.test.junit.main.QuarkusMainTest;
import java.nio.file.Path;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

@QuarkusMainTest
class InspectCommandTest {

    @TempDir
    Path tmp;

    @Test
    void tileText(QuarkusMainLauncher launcher) throws Exception {
        Path rel = SyntheticRelease.write(tmp.resolve("rel"));
        String key = SyntheticRelease.CENTER.key();
        LaunchResult r = launcher.launch("inspect", "--release", rel.toString(), "--tile", key);
        assertEquals(0, r.exitCode(), r.getErrorOutput());
        String s = r.getOutput();
        assertTrue(s.startsWith("Tile " + key + "  (index "), s);
        assertTrue(s.contains("Country: AT (full)  shares: AT 100 %"), s);
        assertTrue(s.contains("terrain.class — Terrain: valley (Valley)"), s);
        assertTrue(s.contains("pop.total — Population: 4,860 persons"), s);
        assertTrue(s.contains("method: Synthetic values for tests"), s);
        assertTrue(s.contains("sources: statat-population-2026 (CC BY 4.0), ghsl-pop (CC BY 4.0)"), s);
        assertTrue(s.contains("Bregenz (AT:gem:2026:80207)  area 70 %, population 90 %"), s);
        assertTrue(s.contains("Hörbranz (AT:gem:2026:80215)  area 30 %, population 10 %"), s);
        assertTrue(s.contains("E  " + SyntheticRelease.CENTER.neighbour(dev.atlas4x.core.grid.Direction.E).key()
                + "  index "), s);
    }

    @Test
    void tileJsonWithStatus(QuarkusMainLauncher launcher) throws Exception {
        Path rel = SyntheticRelease.write(tmp.resolve("rel"));
        Hex nullTile = SyntheticRelease.NULL_COUNTRY;
        LaunchResult r = launcher.launch("inspect", "--release", rel.toString(), "--tile", nullTile.key(), "--json",
                "--lang", "de");
        assertEquals(0, r.exitCode(), r.getErrorOutput());
        JsonNode j = new ObjectMapper().readTree(r.getOutput());
        assertEquals(nullTile.key(), j.get("tile").get("key").asString());
        assertTrue(j.get("tile").get("country").isNull());
        JsonNode pop = j.get("metrics").get(2);
        assertEquals("pop.total", pop.get("id").asString());
        assertEquals("Bevölkerung", pop.get("label").asString());
        assertTrue(pop.get("value").isNull());
        assertEquals("outside", pop.get("status").asString());
        assertEquals("undetermined", j.get("countryShares").get(0).get("iso").asString());
        assertEquals(6, j.get("neighbours").size());
        assertEquals(5, j.get("metrics").size());
    }

    @Test
    void placeIsCaseAndDiacriticsInsensitive(QuarkusMainLauncher launcher) throws Exception {
        Path rel = SyntheticRelease.write(tmp.resolve("rel"));
        LaunchResult r = launcher.launch("inspect", "--release", rel.toString(), "--place", "HORBRANZ");
        assertEquals(0, r.exitCode(), r.getErrorOutput());
        Hex hoerbranz = new Hex(SyntheticRelease.CENTER.q(), SyntheticRelease.CENTER.r() + 1);
        assertTrue(r.getOutput().startsWith("Tile " + hoerbranz.key()), r.getOutput());
        assertTrue(r.getOutput().contains("Place: Hörbranz (municipality, AT:gem:2026:80215)"), r.getOutput());

        // district and municipality share the name: the municipality wins
        r = launcher.launch("inspect", "--release", rel.toString(), "--place", "bregenz");
        assertEquals(0, r.exitCode(), r.getErrorOutput());
        assertTrue(r.getOutput().contains("Place: Bregenz (municipality"), r.getOutput());

        r = launcher.launch("inspect", "--release", rel.toString(), "--place", "alt");
        assertEquals(1, r.exitCode());
        assertTrue(r.getErrorOutput().contains("'alt' is ambiguous; candidates:"), r.getErrorOutput());
        assertTrue(r.getErrorOutput().contains("Altach  (municipality, AT:gem:2026:80401"), r.getErrorOutput());
        assertTrue(r.getErrorOutput().contains("Altenstadt  (municipality, AT:gem:2026:80499"), r.getErrorOutput());

        r = launcher.launch("inspect", "--release", rel.toString(), "--place", "Wien");
        assertEquals(1, r.exitCode());
        assertTrue(r.getErrorOutput().contains("no admin unit matches 'Wien'"), r.getErrorOutput());
    }

    @Test
    void placeReportsTheSettlementTileAndPointOnSurface(QuarkusMainLauncher launcher) {
        Path release = Path.of("..", "fixtures", "release-conformance", "render-coverage");
        LaunchResult text = launcher.launch("inspect", "--release", release.toString(), "--place", "Tie");
        assertEquals(0, text.exitCode(), text.getErrorOutput());
        assertTrue(text.getOutput().startsWith("Tile 0_0 "), text.getOutput());
        assertTrue(text.getOutput().contains("Point-on-surface tile: 2_0"), text.getOutput());

        LaunchResult json = launcher.launch("inspect", "--release", release.toString(), "--place", "Tie", "--json");
        assertEquals(0, json.exitCode(), json.getErrorOutput());
        JsonNode report = new ObjectMapper().readTree(json.getOutput());
        assertEquals("0_0", report.path("tile").path("key").asString());
        assertEquals("2_0", report.path("query").path("pointOnSurfaceTile").asString());
    }

    @Test
    void xyAndErrors(QuarkusMainLauncher launcher) throws Exception {
        Path rel = SyntheticRelease.write(tmp.resolve("rel"));
        Point c = SyntheticRelease.GRID.center(SyntheticRelease.CENTER);
        LaunchResult r = launcher.launch("inspect", "--release", rel.toString(), "--xy",
                (c.x() + 1000) + "," + (c.y() - 1000));
        assertEquals(0, r.exitCode(), r.getErrorOutput());
        assertTrue(r.getOutput().startsWith("Tile " + SyntheticRelease.CENTER.key()), r.getOutput());

        r = launcher.launch("inspect", "--release", rel.toString(), "--tile", "0_0");
        assertEquals(1, r.exitCode());
        assertTrue(r.getErrorOutput().contains("tile 0_0 is not part of release"), r.getErrorOutput());
        assertEquals(2, launcher.launch("inspect", "--release", rel.toString()).exitCode());
        assertEquals(2, launcher.launch("inspect", "--release", rel.toString(), "--tile", "1_2", "--place", "x")
                .exitCode());
        assertEquals(2, launcher.launch("inspect", "--release", rel.toString(), "--tile", "abc").exitCode());
    }
}
