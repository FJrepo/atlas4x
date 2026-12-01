package dev.atlas4x.cli.verify;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import dev.atlas4x.cli.common.Files2;
import dev.atlas4x.cli.common.Mappers;
import dev.atlas4x.cli.facts.FactsSchema;
import dev.atlas4x.cli.release.Release;
import dev.atlas4x.cli.release.ReleaseReader;
import dev.atlas4x.cli.release.SyntheticRelease;
import dev.atlas4x.cli.verify.Canaries.Canary;
import dev.atlas4x.cli.verify.Canaries.Outcome;
import dev.atlas4x.cli.verify.Canaries.Target;
import dev.atlas4x.core.grid.Hex;
import dev.atlas4x.core.grid.Point;
import dev.atlas4x.core.rules.Passability;
import dev.atlas4x.core.rules.TerrainClass;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.junit.jupiter.api.io.TempDir;
import tools.jackson.databind.node.ArrayNode;
import tools.jackson.databind.node.ObjectNode;

/**
 * Canary evaluation on the synthetic release, turned into a small world view: the centre (Bregenz) is a valley, its
 * west neighbour plains, its east neighbour a mountain pass and the next tile east a valley again; a road crosses the
 * pass ({@code edges/corridors.json}). Everything else keeps the synthetic terrain.
 */
class CanariesTest {

    static final Hex C = SyntheticRelease.CENTER;
    static final Hex WEST = new Hex(C.q() - 1, C.r());
    static final Hex PASS = new Hex(C.q() + 1, C.r());
    static final Hex EAST = new Hex(C.q() + 2, C.r());

    @TempDir
    Path tmp;

    Path dir;
    Release rel;

    @BeforeEach
    void setUp() throws Exception {
        dir = SyntheticRelease.write(tmp.resolve("rel"));
        List<Hex> hexes = SyntheticRelease.baseHexes();
        List<String> terrain = new ArrayList<>();
        for (Hex h : hexes) {
            terrain.add(h.equals(C) || h.equals(EAST) ? "valley" : h.equals(WEST) ? "plains"
                    : h.equals(PASS) ? "mountains" : SyntheticRelease.terrain(h));
        }
        ObjectNode t = SyntheticRelease.readObject(dir.resolve("tiles/terrain.class.json"));
        ArrayNode values = t.putArray("values");
        terrain.forEach(values::add);
        SyntheticRelease.writeJson(dir.resolve("tiles/terrain.class.json"), t);
        var metrics = (ArrayNode) Mappers.JSON
                .readTree(dir.resolve("metrics.json"));
        metrics.add(Mappers.JSON.readTree("""
                {"id":"terrain.passable","label":{"de":"Passierbarkeit","en":"Passability"},
                 "kind":"categorical","method":"rule","sources":[],
                 "methodText":{"de":"Geländeregel","en":"Terrain rule"},
                 "scale":{"type":"categorical","categories":[
                 {"code":"yes","label":{"de":"Ja","en":"Yes"},"color":"#00ff00"},
                 {"code":"no","label":{"de":"Nein","en":"No"},"color":"#ff0000"}]}}
                """));
        SyntheticRelease.writeJson(dir.resolve("metrics.json"), metrics);
        SyntheticRelease.writeJson(dir.resolve("tiles/terrain.passable.json"), Map.of("metric", "terrain.passable",
                "values", terrain.stream().map(code -> TerrainClass.ofCode(code).passable() ? "yes" : "no").toList()));
        Files.createDirectories(dir.resolve("edges"));
        Files.writeString(dir.resolve("edges/corridors.json"), String.format(
                "{\"tile\": [%d, %d], \"dir\": [\"E\", \"E\"], \"kind\": [\"road\", \"road\"], \"cost\": [1, 2]}",
                hexes.indexOf(C), hexes.indexOf(PASS)));
        updateManifest("metrics.json", "tiles/terrain.class.json", "tiles/terrain.passable.json", "edges/corridors.json");
        rel = ReleaseReader.read(dir);
    }

    private void updateManifest(String... files) throws IOException {
        ObjectNode m = SyntheticRelease.readObject(dir.resolve("manifest.json"));
        for (String f : files) {
            ((ObjectNode) m.get("files")).put(f, "sha256:" + Files2.sha256(dir.resolve(f)));
        }
        SyntheticRelease.writeJson(dir.resolve("manifest.json"), m);
    }

    static Canary canary(String type, Target at, List<Target> places, String metric, List<String> in,
            List<String> notIn, Boolean corridors, Boolean expect, List<Double> point, Double km, String country,
            Double min, Double max, String iso) {
        return new Canary("t", null, type, at, places, metric, in, notIn, corridors, expect, point, km, country, min,
                max, iso);
    }

    static Target place(String name) {
        return new Target(name, "populous", null, null);
    }

    static Target tile(Hex h) {
        return new Target(null, null, h.key(), null);
    }

    static List<Double> xy(Hex h) {
        Point p = SyntheticRelease.GRID.center(h);
        return List.of(p.x(), p.y());
    }

    Outcome eval(Canary c) throws Exception {
        return new Canaries(rel, dir, null, null).evaluate(c);
    }

    @Test
    void austriaCurrentFactsCarryForwardLabourAndVisitorCanaries() throws IOException {
        Path base = Path.of("..", "canaries");
        var current = Canaries.load(base.resolve("at-2026.7.yaml"));
        assertTrue(current.canaries().containsAll(Canaries.load(base.resolve("at-2026.4.yaml")).canaries()));
        assertTrue(current.canaries().containsAll(Canaries.load(base.resolve("at-2026.6.yaml")).canaries()));
        assertTrue(current.canaries().stream().anyMatch(c -> "native-dem-maximum".equals(c.id())));
    }

    @Test
    void categoryByPlaceTileAndPoint() throws Exception {
        Outcome ok = eval(canary("category", place("Bregenz"), null, null, List.of("valley"), null, null, null, null,
                null, null, null, null, null));
        assertTrue(ok.ok(), ok.detail());
        assertTrue(ok.detail().contains(C.key()), ok.detail());
        Outcome bad = eval(canary("category", tile(PASS), null, null, null, List.of("mountains", "water"), null, null,
                null, null, null, null, null, null));
        assertFalse(bad.ok());
        Outcome water = eval(canary("category", new Target(null, null, null, xy(SyntheticRelease.NULL_COUNTRY)), null,
                null, List.of("water"), null, null, null, null, null, null, null, null, null));
        assertTrue(water.ok(), water.detail());
    }

    @Test
    void ruleCanariesFailWhenFactsOnlyPayloadClaimsToBeARulesEdition() throws Exception {
        // Remove the synthetic rule payload and its catalogue entries to model a facts-only release.
        var metrics = (ArrayNode) Mappers.JSON
                .readTree(dir.resolve("metrics.json"));
        metrics.remove(metrics.size() - 1);
        metrics.remove(0);
        SyntheticRelease.writeJson(dir.resolve("metrics.json"), metrics);
        var lenses = (ArrayNode) Mappers.JSON
                .readTree(dir.resolve("lenses.json"));
        for (int i = lenses.size() - 1; i >= 0; i--) {
            if ("terrain.class".equals(lenses.get(i).path("metric").asString())) {
                lenses.remove(i);
            }
        }
        SyntheticRelease.writeJson(dir.resolve("lenses.json"), lenses);
        ObjectNode manifest = SyntheticRelease.readObject(dir.resolve("manifest.json"));
        var files = (ObjectNode) manifest.get("files");
        for (String path : List.of("tiles/terrain.class.json", "tiles/terrain.passable.json", "edges/corridors.json")) {
            files.remove(path);
            Files.delete(dir.resolve(path));
        }
        String ruleset = manifest.path("ruleset").asString();
        manifest.put("ruleset", FactsSchema.FACTS_ONLY_RULESET);
        manifest.put("defaultLens", lenses.get(0).path("id").asString());
        SyntheticRelease.writeJson(dir.resolve("manifest.json"), manifest);
        updateManifest("metrics.json", "lenses.json");
        rel = ReleaseReader.read(dir);
        List<Target> endpoints = List.of(tile(C), tile(PASS));
        List<Canary> checks = List.of(
                canary("category", tile(C), null, null, List.of("valley"), null, null, null,
                        null, null, null, null, null, null),
                canary("connected", null, endpoints, null, null, null, null, null,
                        null, null, null, null, null, null),
                canary("edge", null, endpoints, null, List.of("road"), null, null, null,
                        null, null, null, null, null, null));
        for (Canary check : checks) {
            assertTrue(eval(check).skipped(), check.type());
        }
        manifest = SyntheticRelease.readObject(dir.resolve("manifest.json"));
        manifest.put("ruleset", ruleset);
        SyntheticRelease.writeJson(dir.resolve("manifest.json"), manifest);
        rel = ReleaseReader.read(dir);
        for (Canary check : checks) {
            Outcome result = eval(check);
            assertFalse(result.ok(), check.type());
            assertFalse(result.skipped(), result.detail());
            assertTrue(result.detail().startsWith("rules edition has no "), result.detail());
        }
    }

    @Test
    @EnabledIfEnvironmentVariable(named = "ATLAS_TEST_AT_RELEASE", matches = ".+")
    void innValleyRouteFailsWithTelfsInnsbruckCutEvenWhenComponentStaysConnected() throws Exception {
        Path austria = Path.of(System.getenv("ATLAS_TEST_AT_RELEASE"));
        Release release = ReleaseReader.read(austria);
        Canaries canaries = new Canaries(release, austria, null, null);
        Canary inn = Canaries.load(Path.of("..", "canaries", "at.yaml")).canaries().stream()
                .filter(c -> c.id().equals("inn-valley-by-terrain")).findFirst().orElseThrow();
        Outcome intact = canaries.evaluate(inn);
        assertTrue(intact.ok(), intact.detail());
        var terrain = canaries.graph(false);
        List<Hex> tiles = new ArrayList<>();
        boolean[] passable = new boolean[release.tileCount()];
        int blocked = 0;
        for (int i = 0; i < passable.length; i++) {
            Hex tile = release.hex(i);
            tiles.add(tile);
            boolean cut = tile.q() == 572 && tile.r() >= 615 && tile.r() <= 625;
            passable[i] = terrain.tilePassable(i) && !cut;
            if (terrain.tilePassable(i) && cut) {
                blocked++;
            }
        }
        assertTrue(blocked > 0);
        Passability modified = Passability.compute(tiles, passable, Map.of());
        int landeck = canaries.resolve(inn.places().getFirst());
        assertTrue(inn.places().stream().allMatch(p -> modified.connected(landeck, canaries.resolve(p))));
        Outcome broken = canaries.route(inn, modified);
        assertFalse(broken.ok(), broken.detail());
        assertTrue(broken.detail().startsWith("Telfs") && broken.detail().contains("Innsbruck"), broken.detail());
    }

    @Test
    void populousPicksTheTileWithMostOfTheUnitsPeople() {
        Canaries c = new Canaries(rel, dir, null, null);
        // Hörbranz covers the northern tiles; pop.total = k² · 60 grows with the position k, so the last one wins
        List<Hex> hexes = SyntheticRelease.baseHexes();
        Hex north = hexes.stream().filter(h -> h.r() > C.r() && h.q() - C.q() < 2).reduce((a, b) -> b).orElseThrow();
        assertEquals(hexes.indexOf(north), c.resolve(place("Hörbranz")));
        assertEquals(rel.indexOf(C).getAsInt(), c.resolve(new Target("Bregenz", null, null, null)));
        assertThrows(IllegalArgumentException.class, () -> c.resolve(place("Nowhere")));
        assertThrows(IllegalArgumentException.class, () -> c.resolve(new Target("Bregenz", null, C.key(), null)));
        assertThrows(IllegalArgumentException.class, () -> c.resolve(new Target("Bregenz", "largest", null, null)));
    }

    @Test
    void connectivityWithAndWithoutCorridors() throws Exception {
        List<Target> places = List.of(tile(WEST), place("Bregenz"), tile(EAST));
        Outcome with = eval(canary("connected", null, places, null, null, null, null, null, null, null, null, null,
                null, null));
        assertTrue(with.ok(), with.detail());
        Outcome without = eval(canary("connected", null, places, null, null, null, false, null, null, null, null,
                null, null, null));
        // the synthetic terrain around the strip may link west and east another way; the pass itself must matter
        Outcome barrier = eval(canary("connected", null, List.of(tile(PASS), tile(EAST)), null, null, null, false,
                false, null, null, null, null, null, null));
        assertTrue(barrier.ok(), barrier.detail());
        assertTrue(with.detail().contains("with corridors") && without.detail().contains("terrain only"));
        Outcome negativeFails = eval(canary("connected", null, List.of(tile(C), tile(PASS)), null, null, null, null,
                false, null, null, null, null, null, null));
        assertFalse(negativeFails.ok(), "a corridor joins the centre and the pass tile");
    }

    @Test
    void edgeCanaryChecksOneCanonicalCorridorEdge() throws Exception {
        // corridors: C → PASS (E of C) and PASS → EAST (E of PASS), both "road"
        Outcome ok = eval(canary("edge", null, List.of(tile(C), tile(PASS)), null, List.of("road"), null, null, null,
                null, null, null, null, null, null));
        assertTrue(ok.ok(), ok.detail());
        assertTrue(ok.detail().contains("canonical " + C.key() + " E"), ok.detail());
        // given in the other direction (W of PASS) it is the same canonical edge
        Outcome reversed = eval(canary("edge", null, List.of(tile(PASS), tile(C)), null, List.of("road"), null, null,
                null, null, null, null, null, null, null));
        assertTrue(reversed.ok(), reversed.detail());
        Outcome wrongKind = eval(canary("edge", null, List.of(tile(C), tile(PASS)), null, List.of("road+rail"), null,
                null, null, null, null, null, null, null, null));
        assertFalse(wrongKind.ok(), wrongKind.detail());
        // drop the C → PASS corridor: the edge canary fails although nothing else changed
        Files.writeString(dir.resolve("edges/corridors.json"), String.format(
                "{\"tile\": [%d], \"dir\": [\"E\"], \"kind\": [\"road\"], \"cost\": [2]}",
                SyntheticRelease.baseHexes().indexOf(PASS)));
        updateManifest("edges/corridors.json");
        rel = ReleaseReader.read(dir);
        Outcome gone = eval(canary("edge", null, List.of(tile(C), tile(PASS)), null, List.of("road"), null, null, null,
                null, null, null, null, null, null));
        assertFalse(gone.ok());
        assertTrue(gone.detail().contains("is not a corridor"), gone.detail());
        Outcome notNeighbours = eval(canary("edge", null, List.of(tile(C), tile(EAST)), null, List.of("road"), null,
                null, null, null, null, null, null, null, null));
        assertFalse(notNeighbours.ok());
    }

    @Test
    void superlativesCountsCountriesAndRanges() throws Exception {
        List<Hex> hexes = SyntheticRelease.baseHexes();
        Hex highest = hexes.getLast(); // elev.mean = 400 + 100 k
        assertTrue(eval(canary("maxNear", null, null, "elev.mean", null, null, null, null, xy(highest), 1.0, null,
                null, null, null)).ok());
        assertFalse(eval(canary("maxNear", null, null, "elev.mean", null, null, null, null, xy(C), 1.0, null, null,
                null, null)).ok());
        assertTrue(eval(canary("maxNear", null, List.of(new Target(null, null, null, xy(C)),
                new Target(null, null, null, xy(highest))), "elev.mean", null, null, null, null, null, 1.0, null,
                null, null, null)).ok());
        Outcome at = eval(canary("maxNear", null, null, "elev.mean", null, null, null, null, xy(C), 30.0, "AT", null,
                null, null));
        assertTrue(at.ok() && at.detail().contains("in AT"), at.detail());

        assertTrue(eval(canary("countNear", null, null, null, List.of("water"), null, null, null,
                xy(SyntheticRelease.NULL_COUNTRY), 1.0, null, 1.0, null, null)).ok());
        assertFalse(eval(canary("countNear", null, null, null, List.of("water"), null, null, null, xy(C), 1.0, null,
                1.0, null, null)).ok());

        assertTrue(eval(canary("country", place("Bregenz"), null, null, null, null, null, null, null, null, null,
                null, null, "AT")).ok());
        assertFalse(eval(canary("country", tile(PASS), null, null, null, null, null, null, null, null, null, null,
                null, "CH")).ok(), "dq = 1 tiles are 60 % AT");
        assertTrue(eval(canary("country", tile(PASS), null, null, null, null, null, null, null, null, null, 0.4, null,
                "CH")).ok());
        assertFalse(eval(canary("country", tile(PASS), null, null, null, null, null, null, null, null, null, 0.5,
                null, "CH")).ok());

        double pop = SyntheticRelease.pop(C);
        assertTrue(eval(canary("range", tile(C), null, "pop.total", null, null, null, null, null, null, null,
                pop - 1, pop + 1, null)).ok());
        assertFalse(eval(canary("range", tile(C), null, "pop.total", null, null, null, null, null, null, null,
                pop + 1, null, null)).ok());
        assertTrue(eval(canary("populationTotal", null, null, null, null, null, null, null, null, null, null, null,
                null, null)).skipped());
    }

    static Canary state(String id, Target at, String metric, String value, String status,
            java.util.Map<String, Double> shares, List<String> popFrom, List<String> terrain) {
        return new Canary(id, null, "state", at, null, metric, terrain, null, null, null, null, null, null, null, null,
                null, value, status, shares, popFrom, null, null);
    }

    @Test
    void statesAndDistinctStates() throws Exception {
        Canaries c = new Canaries(rel, dir, null, null);
        Canary settled = state("settled", tile(C), "pop.total", "positive", "none", java.util.Map.of("AT", 0.5),
                List.of("AT"), List.of("valley"));
        Canary outside = state("outside", tile(SyntheticRelease.NULL_COUNTRY), "pop.total", "null", "outside",
                java.util.Map.of("undetermined", 0.2), null, null);
        Canary wrong = state("wrong", tile(C), "pop.total", "zero", "none", null, null, null);
        Canary noCh = state("no-ch", tile(C), "pop.total", "positive", "none", null, List.of("CH"), null);
        for (Canary s : List.of(settled, outside, wrong, noCh)) {
            c.register(s);
        }
        Outcome ok = c.evaluate(settled);
        assertTrue(ok.ok(), ok.detail());
        assertTrue(ok.detail().contains("population by country {AT="), ok.detail());
        Outcome out = c.evaluate(outside);
        assertTrue(out.ok(), out.detail());
        assertFalse(c.evaluate(wrong).ok());
        assertFalse(c.evaluate(noCh).ok());
        Outcome distinct = c.evaluate(new Canary("d", null, "distinct", null, null, null, null, null, null, null, null,
                null, null, null, null, null, null, null, null, null, List.of("settled", "outside"), null));
        assertTrue(distinct.ok(), distinct.detail());
        Outcome same = c.evaluate(new Canary("d2", null, "distinct", null, null, null, null, null, null, null, null,
                null, null, null, null, null, null, null, null, null, List.of("settled", "no-ch"), null));
        assertFalse(same.ok(), same.detail());
        assertTrue(same.detail().contains("same result"), same.detail());
    }

    @Test
    void evaluateRecordsOneCheckPerCanaryAndFailsOnErrors() {
        Canaries.CanaryFile f = new Canaries.CanaryFile(1, "synthetic", List.of(
                new Canary("ok", null, "category", tile(C), null, null, List.of("valley"), null, null, null, null,
                        null, null, null, null, null),
                new Canary("unknown-place", null, "category", place("Atlantis"), null, null, List.of("valley"), null,
                        null, null, null, null, null, null, null, null)));
        Verifier v = new Verifier(c -> { });
        new Canaries(rel, dir, null, null).evaluate(f, v);
        assertEquals(2, v.checks().size());
        assertTrue(v.checks().get(0).ok());
        assertEquals("canary unknown-place", v.checks().get(1).name());
        assertFalse(v.checks().get(1).ok());
        assertTrue(v.checks().get(1).detail().contains("Atlantis"));
    }

    @Test
    void fixtureCanaryFileIsValid() throws Exception {
        Canaries.CanaryFile f = Canaries.load(Path.of("..", "canaries", "fixture.yaml"));
        assertEquals("fixture", f.world());
        assertTrue(f.canaries().size() >= 30, "about 30 canaries: " + f.canaries().size());
        Path bad = tmp.resolve("bad.yaml");
        Files.writeString(bad, "schemaVersion: 1\nworld: x\ncanaries:\n  - {id: a, type: nonsense}\n");
        assertThrows(IOException.class, () -> Canaries.load(bad));
        Files.writeString(bad, "schemaVersion: 1\nworld: x\ncanaries:\n  - {id: a, type: range, typo: 1}\n");
        assertThrows(IOException.class, () -> Canaries.load(bad));
    }

    @Test
    void worldViewCheckCatchesInconsistentCorridors() throws Exception {
        Verifier v = new Verifier(c -> { });
        v.verifyFiles(dir);
        Verifier.Check c = v.checks().stream().filter(x -> x.name().equals("world view")).findFirst().orElseThrow();
        assertTrue(c.ok(), c.detail());
        assertTrue(c.detail().contains("crossing comparison skipped (needs both"), c.detail());
        Files.writeString(dir.resolve("edges/crossings.json"), """
                {"tile":[],"dir":[],"road":[],"rail":[],"tunnel":[],"bridge":[],"count":[]}
                """);
        updateManifest("edges/crossings.json");
        Verifier inconsistent = new Verifier(x -> { });
        inconsistent.verifyFiles(dir);
        var missing = inconsistent.checks().stream().filter(x -> x.name().equals("world view")).findFirst().orElseThrow();
        assertFalse(missing.ok());
        assertTrue(missing.detail().contains("has no crossing"), missing.detail());
        Files.writeString(dir.resolve("edges/crossings.json"), String.format("{\"tile\": [%d, %d], \"dir\": [\"E\", "
                + "\"E\"], \"road\": [\"primary\", \"secondary\"], \"rail\": [false, false], \"tunnel\": [false, false], "
                + "\"bridge\": [false, false], \"count\": [1, 1]}", rel.indexOf(C).getAsInt(),
                rel.indexOf(PASS).getAsInt()));
        updateManifest("edges/crossings.json");
        Verifier ok = new Verifier(x -> { });
        ok.verifyFiles(dir);
        Verifier.Check c2 = ok.checks().stream().filter(x -> x.name().equals("world view")).findFirst().orElseThrow();
        assertTrue(c2.ok(), c2.detail());
    }
}
