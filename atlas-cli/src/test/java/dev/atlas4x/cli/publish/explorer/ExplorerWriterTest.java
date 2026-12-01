package dev.atlas4x.cli.publish.explorer;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.junit.jupiter.api.Assumptions.assumeTrue;

import dev.atlas4x.cli.common.InputLineage;
import dev.atlas4x.cli.country.CountryModules;
import dev.atlas4x.cli.common.Mappers;
import dev.atlas4x.cli.publish.FactsDigest;
import dev.atlas4x.cli.publish.JsonText;
import dev.atlas4x.cli.rules.Ruleset;
import dev.atlas4x.cli.stage.Db;
import dev.atlas4x.cli.world.World;
import java.math.BigDecimal;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Properties;
import java.util.TreeMap;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.postgresql.ds.PGSimpleDataSource;
import tools.jackson.databind.JsonNode;

class ExplorerWriterTest {

    @Test
    void rejectsUnsortedDuplicateAndUnanchoredRows() {
        var a = Map.<String, Object>of("id", "a", "tiles", List.of(0), "label_tile", 0);
        var b = Map.<String, Object>of("id", "b", "tiles", List.of(0), "label_tile", 0);
        var c = Map.<String, Object>of("id", "c", "tiles", List.of(0), "label_tile", 1);
        assertThrows(IllegalStateException.class, () -> ExplorerWriter.unitColumns(List.of(b, a)));
        assertThrows(IllegalStateException.class, () -> ExplorerWriter.unitColumns(List.of(a, a)));
        assertThrows(IllegalStateException.class, () -> ExplorerWriter.unitColumns(List.of(a, c)));
        assertEquals(List.of("a", "b"), ExplorerWriter.unitColumns(List.of(a, b)).get("id"));
    }

    @Test
    void comparisonWeightsOnlyMatchedEligibleResidentsInEachCountry() {
        var rows = List.<Map<String, Object>>of(
                Map.of("iso", "AT", "count", BigDecimal.valueOf(4), "eligible", BigDecimal.TEN),
                Map.of("iso", "AT", "count", BigDecimal.valueOf(6), "eligible", BigDecimal.valueOf(30)),
                Map.of("iso", "AT", "eligible", BigDecimal.valueOf(100)),
                Map.of("iso", "AT", "count", BigDecimal.ZERO, "eligible", BigDecimal.ZERO),
                Map.of("iso", "LI", "count", BigDecimal.ONE, "eligible", BigDecimal.valueOf(2)));
        assertEquals(Map.of("AT", new BigDecimal("0.250000000000"), "LI", new BigDecimal("0.500000000000")),
                ExplorerWriter.comparisons(rows, "count", "eligible"));
    }

    @Test
    void municipalColumnStatusesFollowTheCountryModule() {
        var at = CountryModules.find("AT").orElseThrow();
        var li = CountryModules.find("LI").orElseThrow();
        var level = new ExplorerWriter.Level("municipality", "Gemeinden", "Municipalities");
        List<Map<String, Object>> rows = List.of(Map.of("iso", "AT"), Map.of("iso", "LI"));
        for (var metric : at.municipalMetrics()) {
            var column = ExplorerWriter.Column.metric(metric.id(), metric.id(), metric.aggregation());
            assertEquals(Map.of("0", "missing", "1", "not_reported"),
                    ExplorerWriter.columnFile(level, column, rows, rows.size(), List.of(at, li)).get("status"),
                    metric.id());
        }
        var shared = ExplorerWriter.Column.metric("built.share", "built", "area-mean");
        assertEquals(Map.of("0", "missing", "1", "missing"),
                ExplorerWriter.columnFile(level, shared, rows, rows.size(), List.of(at, li)).get("status"));
    }

    @Test
    void yieldsWeightEveryFragmentAndOnlyRoundTheTotal() throws Exception {
        Db db = worktreeDb();
        String schema = "w_explorer_yields_" + UUID.randomUUID().toString().replace("-", "");
        try {
            db.exec("""
                    CREATE SCHEMA {s};
                    CREATE TABLE {s}.admin_unit (id text, level text);
                    INSERT INTO {s}.admin_unit VALUES ('a', 'municipality'), ('b', 'municipality'),
                        ('c', 'municipality'), ('d', 'municipality'), ('e', 'municipality'), ('f', 'municipality');
                    CREATE TABLE {s}.tourism_member (unit_id text, zone_id text);
                    INSERT INTO {s}.tourism_member VALUES ('a', 'AT:tourism:obertauern'),
                        ('b', 'AT:tourism:obertauern'), ('d', 'd');
                    CREATE TABLE {s}.observation (zone_id text, metric_id text, value double precision, status text);
                    INSERT INTO {s}.observation VALUES ('AT:tourism:obertauern', 'tourism.summer.nights', 0, NULL);
                    CREATE TABLE {s}.fragment (unit_id text, tile_idx int, area_share double precision);
                    INSERT INTO {s}.fragment VALUES ('a', 1, .6), ('a', 2, .6), ('a', 3, .5),
                        ('b', 1, .4), ('b', 2, .4), ('c', 2, .4), ('d', 2, .3),
                        ('e', 3, .3), ('f', 4, .3);
                    CREATE TABLE {s}.derived_yield (tile_idx int, metric_id text, ruleset_id text, pips int, status text);
                    INSERT INTO {s}.derived_yield VALUES (1, 'yield.gold', 'demo', 1, NULL),
                        (2, 'yield.gold', 'demo', 1, NULL), (3, 'yield.gold', 'demo', NULL, 'outside'),
                        (4, 'yield.gold', 'demo', 0, NULL),
                        (1, 'yield.tourism', 'demo', 5, NULL), (2, 'yield.tourism', 'demo', 5, NULL),
                        (3, 'yield.science', 'demo', NULL, 'suppressed');
                    """.replace("{s}", schema));
            List<Map<String, Object>> rows = new ArrayList<>();
            for (String id : List.of("a", "b", "c", "d", "e", "f")) {
                rows.add(new HashMap<>(Map.of("id", id, "iso", id.equals("c") ? "CH" : "AT")));
            }
            var a = rows.get(0);
            var b = rows.get(1);
            var c = rows.get(2);
            var d = rows.get(3);
            var e = rows.get(4);
            var f = rows.get(5);
            var level = new ExplorerWriter.Level("municipality", "Gemeinden", "Municipalities");
            var paths = dev.atlas4x.cli.common.AtlasPaths.resolve(null);
            var rules = Ruleset.load(paths.root().resolve("rulesets/default/ruleset.yaml"));
            ExplorerWriter.addMunicipalYields(db, schema, rows, "demo", rules.yields(),
                    List.of(CountryModules.find("AT").orElseThrow()));
            var gold = new ExplorerWriter.Column("yield.gold", "yield.gold", "", "", "pips", "extensive", "rule",
                    "sum", 0);
            assertEquals(List.of(BigDecimal.ONE, BigDecimal.ONE),
                    ExplorerWriter.columnFile(level, gold, rows.subList(0, 2), 2, List.of()).get("values"));
            assertNull(a.get("yield.science"));
            assertEquals("missing", b.get("yield.science.status"));
            assertEquals(6, ((Number) a.get("yield.tourism")).intValue());
            assertEquals(4, ((Number) b.get("yield.tourism")).intValue());
            assertNull(c.get("yield.gold"));
            assertEquals("not_reported", c.get("yield.gold.status"));
            assertNull(d.get("yield.tourism"));
            assertEquals("missing", d.get("yield.tourism.status"));
            assertEquals("outside", e.get("yield.gold.status"));
            assertEquals("suppressed", e.get("yield.science.status"));
            assertEquals(0, ((Number) f.get("yield.gold")).intValue());
            assertNull(f.get("yield.gold.status"));
        } finally {
            db.exec("DROP SCHEMA IF EXISTS " + schema + " CASCADE");
        }
    }

    @Test
    void fixtureMatchesDatabaseAndIsDeterministic() throws Exception {
        Db db = fixtureDb();
        String rulesetId = currentRulesetId();
        assumeTrue(db.scalar("SELECT count(*) FROM w_fixture.derived_tile_metric WHERE ruleset_id = ?", rulesetId)
                instanceof Number n && n.longValue() > 0, "w_fixture is not derived with " + rulesetId);
        Map<String, String> rules = write(db, rulesetId);
        assertEquals(rules, write(db, rulesetId));
        Map<String, String> facts = write(db, null);
        var basis = new FactsDigest.Basis(rules, Mappers.JSON.createArrayNode(), null, null);
        assertFalse(FactsDigest.projection(basis, source -> null).contains("\nfile "));
        facts.forEach((path, text) -> {
            if (!path.equals("explorer/catalog.json")) {
                assertEquals(text, rules.get(path), path);
            }
        });
        assertFalse(facts.keySet().stream().anyMatch(path -> path.endsWith("terrain.dominant.json")));

        String muni = "explorer/municipality/";
        JsonNode units = json(rules, muni + "units.json");
        JsonNode pop = json(rules, muni + "pop.total.json");
        JsonNode gdp = json(rules, muni + "gdp.total.json");
        double total = 0;
        for (int i = 0; i < units.get("id").size(); i++) {
            String id = units.get("id").get(i).asString();
            if (id.startsWith("AT:")) {
                total += pop.get("values").get(i).doubleValue();
            } else {
                assertTrue(gdp.get("values").get(i).isNull());
                assertEquals("not_reported", gdp.get("status").get(Integer.toString(i)).asString());
            }
        }
        assertEquals(number(db.scalar("""
                SELECT sum(o.value) FROM w_fixture.observation o
                WHERE o.metric_id = 'pop.total' AND o.zone_id LIKE 'AT:%'
                AND EXISTS (SELECT 1 FROM w_fixture.fragment f WHERE f.unit_id = o.zone_id)
                """)), total);

        String bregenz = "AT:gem:2026:80207";
        int row = indexOf(units.get("id"), bregenz);
        double area = number(db.scalar("SELECT ST_Area(geom) / 1000000 FROM w_fixture.admin_unit WHERE id = ?", bregenz));
        double population = number(db.scalar("""
                SELECT value FROM w_fixture.observation WHERE metric_id = 'pop.total' AND zone_id = ?
                """, bregenz));
        assertEquals(population, value(rules, muni, "pop.total", row));
        assertEquals(area, value(rules, muni, "area.km2", row), 0.005);
        assertEquals(population / area, value(rules, muni, "pop.density", row), 0.05);
        assertEquals(number(db.scalar("""
                SELECT sum(value) FROM w_fixture.allocation WHERE metric_id = 'gdp.total' AND unit_id = ?
                """, bregenz)), value(rules, muni, "gdp.total", row), 0.005);
        for (String metric : List.of("built.share", "elev.mean")) {
            double mean = number(db.scalar("""
                    SELECT sum(t.value * f.area_m2) / sum(f.area_m2)
                    FROM w_fixture.fragment f JOIN w_fixture.tile_metric t USING (tile_idx)
                    WHERE f.unit_id = ? AND t.metric_id = ? AND t.value IS NOT NULL
                    """, bregenz, metric));
            assertEquals(mean, value(rules, muni, metric, row), metric.equals("built.share") ? 0.00005 : 0.05);
        }
        List<Integer> tiles = new ArrayList<>();
        units.get("tiles").get(row).forEach(t -> tiles.add(t.intValue()));
        assertEquals(db.query("SELECT tile_idx FROM w_fixture.fragment WHERE unit_id = ? ORDER BY tile_idx", bregenz)
                .stream().map(t -> t.get("tile_idx")).toList(), tiles);
        assertEquals(db.scalar("""
                SELECT tile_idx FROM w_fixture.allocation
                WHERE metric_id = 'pop.total' AND unit_id = ? AND tile_idx IS NOT NULL
                ORDER BY value DESC, tile_idx LIMIT 1
                """, bregenz), units.get("labelTile").get(row).intValue());
        assertEquals(db.scalar("""
                SELECT t.code FROM w_fixture.fragment f JOIN w_fixture.derived_tile_metric t USING (tile_idx)
                WHERE f.unit_id = ? AND t.metric_id = 'terrain.class' AND t.ruleset_id = ?
                      AND t.code IS NOT NULL
                GROUP BY t.code ORDER BY sum(f.area_m2) DESC, t.code COLLATE "C" LIMIT 1
                """, bregenz, rulesetId), json(rules, muni + "terrain.dominant.json").get("values").get(row).asString());

        String district = "explorer/district/";
        JsonNode districtUnits = json(rules, district + "units.json");
        String bregenzDistrict = "AT:bez:2026:802";
        int districtRow = indexOf(districtUnits.get("id"), bregenzDistrict);
        assertEquals(3, districtUnits.get("parents").get(districtRow).size());
        assertEquals(number(db.scalar("""
                SELECT sum(o.value) FROM w_fixture.admin_unit u JOIN w_fixture.observation o ON o.zone_id = u.id
                WHERE ? = ANY(u.parents) AND u.level = 'municipality' AND o.metric_id = 'pop.total'
                  AND EXISTS (SELECT 1 FROM w_fixture.fragment f WHERE f.unit_id = u.id)
                """, bregenzDistrict)), value(rules, district, "pop.total", districtRow));
    }

    /** The id of the default ruleset in the repository, so the test follows ruleset bumps. */
    private static String currentRulesetId() throws Exception {
        return Files.readAllLines(Path.of("..", "rulesets", "default", "ruleset.yaml")).stream()
                .filter(line -> line.startsWith("id: ")).map(line -> line.substring(4).trim()).findFirst()
                .orElseThrow();
    }

    private static Db fixtureDb() throws Exception {
        Db db = worktreeDb();
        assumeTrue(db.tableExists("w_fixture", "derived_run"), "reconcile and derive the fixture before verification");
        return db;
    }

    private static Db worktreeDb() throws Exception {
        String url = System.getenv("ATLAS_JDBC_URL");
        assumeTrue(url != null && !url.isBlank(), "ATLAS_JDBC_URL is unset");
        Properties env = new Properties();
        Path dotEnv = Path.of("..", ".env");
        if (Files.isRegularFile(dotEnv)) {
            try (var input = Files.newInputStream(dotEnv)) {
                env.load(input);
            }
        }
        PGSimpleDataSource ds = new PGSimpleDataSource();
        ds.setURL(url);
        ds.setUser(System.getenv().getOrDefault("ATLAS_DB_USER", env.getProperty("POSTGRES_USER", "atlas")));
        ds.setPassword(System.getenv().getOrDefault("ATLAS_DB_PASSWORD", env.getProperty("POSTGRES_PASSWORD", "")));
        return new Db(ds);
    }

    private static Map<String, String> write(Db db, String ruleset) throws Exception {
        Map<String, String> out = new TreeMap<>();
        var lineage = InputLineage.read(Mappers.JSON.readTree((String) db.scalar("SELECT inputs::text FROM w_fixture.run")));
        ExplorerWriter.write(db, "w_fixture", World.load(Path.of("..", "worlds", "fixture.yaml")), ruleset, lineage, Map.of(),
                (path, content) -> out.put(path, JsonText.write(content)));
        for (JsonNode column : json(out, "explorer/catalog.json").path("columns")) {
            String path = "explorer/" + column.path("level").asString() + "/" + column.path("id").asString() + ".json";
            assertEquals(Mappers.JSON.valueToTree(lineage.sourcesFor(path)), column.path("sources"), path);
        }
        return out;
    }

    private static JsonNode json(Map<String, String> files, String path) {
        assertNotNull(files.get(path), path);
        return Mappers.JSON.readTree(files.get(path));
    }

    private static int indexOf(JsonNode ids, String id) {
        for (int i = 0; i < ids.size(); i++) {
            if (id.equals(ids.get(i).asString())) {
                return i;
            }
        }
        throw new AssertionError("id not found: " + id);
    }

    private static double value(Map<String, String> files, String dir, String metric, int row) {
        return json(files, dir + metric + ".json").get("values").get(row).doubleValue();
    }

    private static double number(Object value) {
        return ((Number) value).doubleValue();
    }
}
