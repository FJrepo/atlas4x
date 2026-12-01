package dev.atlas4x.cli.verify;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import dev.atlas4x.cli.common.AtlasPaths;
import dev.atlas4x.cli.common.Files2;
import dev.atlas4x.cli.common.Mappers;
import dev.atlas4x.cli.release.ReleaseFormatException;
import dev.atlas4x.cli.release.ReleaseReader;
import dev.atlas4x.cli.release.SyntheticRelease;
import dev.atlas4x.cli.rules.Ruleset;
import dev.atlas4x.cli.rules.YieldRule;
import dev.atlas4x.cli.stage.Db;
import java.math.BigDecimal;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Collections;
import org.junit.jupiter.api.Assumptions;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.postgresql.ds.PGSimpleDataSource;
import tools.jackson.databind.node.ArrayNode;
import tools.jackson.databind.node.ObjectNode;

class YieldLineageTest {
    private static final String SCIENCE = "tiles/yield.science.json";
    private static final String SHARE = "tiles/education.tertiary.json";
    private static final String SCHEMA = "w_yield_lineage_test";
    private static final int TILES = SyntheticRelease.baseHexes().size();
    private static final Path ROOT = Path.of("..").toAbsolutePath().normalize();

    @TempDir
    Path release;
    private Ruleset ruleset;
    private ObjectNode manifest;

    @BeforeEach
    void setUp() throws Exception {
        ruleset = Ruleset.load(AtlasPaths.resolve(ROOT), "default");
        SyntheticRelease.write(release);
        manifest = SyntheticRelease.readObject(release.resolve("manifest.json"));
        manifest.put("ruleset", ruleset.id());
        manifest.put("releaseId", "synthetic-2026.0+" + ruleset.id());
        Files.createDirectories(release.resolve("yields"));
        var metrics = (ArrayNode) SyntheticRelease.readJson(release.resolve("metrics.json"));
        addMetric(metrics, "education.tertiary", "share", "intensive", "modelled");
        for (String name : YieldRule.NAMES) {
            var rule = ruleset.yields().get(name);
            String metric = YieldRule.metric(name);
            addMetric(metrics, metric, "pips", "extensive", "rule");
            var trace = Mappers.JSON.createObjectNode().put("metric", metric).put("ruleId", ruleset.id() + "/" + metric)
                    .put("transform", rule.transform().name());
            trace.set("thresholds", Mappers.JSON.valueToTree(rule.thresholds()));
            var inputs = trace.putArray("inputs");
            for (String input : rule.inputs()) {
                var descriptor = inputs.addObject().put("metric", input).put("method", YieldRule.inputMethod(input))
                        .put("unit", YieldRule.inputUnit(input));
                var values = nullColumn(descriptor, "values");
                if (YieldRule.TERTIARY_COUNT.equals(input)) {
                    descriptor.put("factFile", SHARE);
                    values.set(0, new BigDecimal("49.9"));
                } else if ("built.share".equals(input)) {
                    descriptor.put("factFile", YieldRule.path(input));
                    descriptor.set("values", SyntheticRelease.readJson(release.resolve(YieldRule.path(input))).get("values"));
                }
            }
            var pips = Mappers.JSON.createObjectNode().put("metric", metric);
            var pipValues = nullColumn(pips, "values");
            var statuses = pips.putObject("status");
            for (int tile = 0; tile < TILES; tile++) {
                statuses.put(Integer.toString(tile), "science".equals(name) ? "outside" : "not_reported");
            }
            var scores = nullColumn(trace, "score");
            if ("science".equals(name)) {
                pipValues.set(0, 0);
                scores.set(0, new BigDecimal("49.9"));
                statuses.remove("0");
            }
            write("tiles/" + metric + ".json", pips);
            write(YieldRule.lineagePath(name), trace);
        }
        var share = Mappers.JSON.createObjectNode().put("metric", "education.tertiary");
        nullColumn(share, "values").set(0, new BigDecimal("0.15"));
        share.set("status", SyntheticRelease.readJson(release.resolve(SCIENCE)).get("status"));
        write(SHARE, share);
        write("metrics.json", metrics);
    }

    private static void addMetric(ArrayNode metrics, String id, String unit, String kind, String method) {
        var metric = metrics.addObject().put("id", id).put("unit", unit).put("kind", kind).put("method", method);
        metric.putObject("label").put("de", id).put("en", id);
        metric.putObject("methodText").put("de", id).put("en", id);
        metric.putArray("sources");
        metric.putObject("scale").put("type", "linear");
    }

    @Test
    void strictChecksMunicipalYieldsAgainstPublishedTilesEvenWithValidHashes() throws Exception {
        String column = "explorer/municipality/yield.science.json";
        var published = municipalScience("AT:gem:2026:80207", 0);
        write(column, published);
        assertTrue(verifyMunicipalScience().checks().stream().anyMatch(c -> c.name().equals("municipal yields") && c.ok()));
        published.withArray("values").set(0, 1_000_000);
        write(column, published);
        assertBadMunicipalYield("AT:gem:2026:80207");
    }

    @Test
    void strictRejectsZeroForAnUnscoredMunicipalityOrNonReportingCountry() throws Exception {
        String column = "explorer/municipality/yield.science.json";
        manifest.put("facts", "at-2026.16");
        manifest.put("releaseId", "at-2026.16+" + ruleset.id());
        var pips = SyntheticRelease.readObject(release.resolve(SCIENCE));
        pips.withObjectProperty("status").put("1", "missing");
        write(SCIENCE, pips);
        for (var scenario : java.util.List.of(
                new Object[] {"AT:gem:2026:80207", 1, "missing"},
                new Object[] {"CH:gem:2026:3203", 0, "not_reported"})) {
            String id = (String) scenario[0];
            var published = municipalScience(id, (int) scenario[1]);
            published.withArray("values").setNull(0);
            published.putObject("status").put("0", (String) scenario[2]);
            write(column, published);
            assertTrue(verifyMunicipalScience().checks().stream().noneMatch(
                    c -> c.name().equals("municipal yields") && !c.ok()));
            published.withArray("values").set(0, 0);
            published.remove("status");
            write(column, published);
            assertBadMunicipalYield(id);
        }
    }

    @Test
    void strictChecksMissingReasonAndResolvesTheMunicipalityCountry() throws Exception {
        String column = "explorer/municipality/yield.science.json";
        var published = municipalScience("AT:gem:2026:80207", 1);
        published.withArray("values").setNull(0);
        published.putObject("status").put("0", "not_reported");
        write(column, published);
        assertBadMunicipalYield("AT:gem:2026:80207");

        write(column, municipalScience("test:unknown", 0));
        assertBadMunicipalYield("test:unknown");

        var scored = municipalScience("AT:gem:2026:80207", 0);
        scored.withArray("values").setNull(0);
        scored.putObject("status").put("0", "missing");
        write(column, scored);
        assertBadMunicipalYield("AT:gem:2026:80207");
    }

    @ParameterizedTest
    @ValueSource(strings = {"both-seasons", "single-season-rule", "unstated-reason"})
    void zeroOnASharedTileCannotReplaceMissingMunicipalTourismReports(String scenario) throws Exception {
        String id = "AT:gem:2026:80207";
        String column = "explorer/municipality/yield.tourism.json";
        var published = municipalScience(id, 0).put("column", "yield.tourism");
        var catalogue = SyntheticRelease.readObject(release.resolve("explorer/catalog.json"));
        var columns = catalogue.withArray("columns");
        var yield = (ObjectNode) columns.get(0);
        yield.put("id", "yield.tourism");
        for (String input : java.util.List.of("tourism.summer.nights", "tourism.winter.nights")) {
            columns.add(yield.deepCopy().put("id", input).put("unit", "nights")
                    .put("method", "measured").put("aggregation", "observation"));
            var observation = Mappers.JSON.createObjectNode().put("level", "municipality").put("column", input);
            observation.putArray("values").addNull();
            if (!"unstated-reason".equals(scenario)) {
                observation.putObject("status").put("0", "missing");
            }
            write("explorer/municipality/" + input + ".json", observation);
        }
        write("explorer/catalog.json", catalogue);
        if ("single-season-rule".equals(scenario)) {
            String path = YieldRule.lineagePath("tourism");
            var trace = SyntheticRelease.readObject(release.resolve(path));
            trace.withArray("inputs").remove(1);
            write(path, trace);
        }
        var pips = SyntheticRelease.readObject(release.resolve("tiles/yield.tourism.json"));
        pips.withArray("values").set(0, 0);
        pips.withObjectProperty("status").remove("0");
        write("tiles/yield.tourism.json", pips);
        published.withArray("values").setNull(0);
        published.putObject("status").put("0", "missing");
        write(column, published);
        assertTrue(verifyMunicipalScience().checks().stream().anyMatch(c -> c.name().equals("municipal yields") && c.ok()));

        published.withArray("values").set(0, 0);
        published.remove("status");
        write(column, published);
        assertBadMunicipalYield(id);
    }

    private ObjectNode municipalScience(String id, int tile) throws Exception {
        String catalogue = "explorer/catalog.json";
        String units = "explorer/municipality/units.json";
        Files.createDirectories(release.resolve("explorer/municipality"));
        write(catalogue, Mappers.JSON.readTree("""
                {"levels":[{"id":"municipality","label":{"de":"Gemeinde","en":"Municipality"},"count":1}],
                 "columns":[{"id":"yield.science","level":"municipality","label":{"de":"Wissen","en":"Science"},
                  "unit":"pips","kind":"extensive","method":"rule","aggregation":"sum","sources":[]}]}
                """));
        write(units, Mappers.JSON.readTree("""
                {"id":["%s"],"name":["Test"],"parents":[[]],"tiles":[[%d]],"labelTile":[%d]}
                """.formatted(id, tile, tile)));
        var published = Mappers.JSON.createObjectNode().put("level", "municipality").put("column", "yield.science");
        published.putArray("values").add(0);
        return published;
    }

    private Verifier verifyMunicipalScience() throws Exception {
        var verifier = new Verifier(c -> { });
        SyntheticRelease.writeJson(release.resolve("manifest.json"), manifest);
        verifier.verifyFiles(release, true);
        return verifier;
    }

    private void assertBadMunicipalYield(String id) throws Exception {
        var invalid = verifyMunicipalScience();
        assertTrue(invalid.checks().stream().anyMatch(c -> c.name().equals("integrity") && c.ok()));
        assertTrue(invalid.checks().stream().anyMatch(c -> c.name().equals("municipal yields") && !c.ok()
                && c.detail().contains(id)));
    }

    @Test
    void rulesetWithYieldsRequiresOutputsEvenWhenBothPipAndLineageFilesAreAbsent() throws Exception {
        Path root = release.resolve("custom-root");
        Path yaml = root.resolve("rulesets/custom/ruleset.yaml");
        Files.createDirectories(yaml.getParent());
        String id = "rules-7.0.0";
        Files.writeString(yaml, Files.readString(ruleset.file()).replace("id: " + ruleset.id(), "id: " + id));
        Path bareRelease = SyntheticRelease.write(release.resolve("missing-yields"));
        Path manifestPath = bareRelease.resolve("manifest.json");
        var bareManifest = SyntheticRelease.readObject(manifestPath);
        bareManifest.put("ruleset", id);
        bareManifest.put("releaseId", "synthetic-2026.0+" + id);
        SyntheticRelease.writeJson(manifestPath, bareManifest);

        var verifier = new Verifier(c -> { });
        verifier.verifyYields(ReleaseReader.read(bareRelease), new AtlasPaths(root, root, root), null, null);
        var result = verifier.checks().stream().filter(c -> c.name().equals("yield lineage")).findFirst().orElseThrow();
        assertTrue(!result.ok() && result.detail().contains("yield.food"), result.detail());
    }

    @Test
    void missingReasonMustMatchInputCoverage() throws Exception {
        assertEquals(0, check(null));
        var pips = SyntheticRelease.readObject(release.resolve(SCIENCE));
        pips.withObjectProperty("status").put("1", "invalid");
        write(SCIENCE, pips);
        assertTrue(assertThrows(ReleaseFormatException.class, () -> check(null))
                .getMessage().contains("status 'invalid'"));

        pips.withObjectProperty("status").put("1", "missing");
        write(SCIENCE, pips);
        assertTrue(assertThrows(IllegalArgumentException.class, () -> check(null))
                .getMessage().contains("status outside"));
    }

    @Test
    void factFileMustNameTheInventoriedOperand() throws Exception {
        assertEquals(0, check(null));
        String path = YieldRule.lineagePath("culture");
        var trace = SyntheticRelease.readObject(release.resolve(path));
        ((ObjectNode) trace.path("inputs").get(0)).put("factFile", YieldRule.path("heritage.monuments"));
        write(path, trace);
        assertTrue(assertThrows(IllegalArgumentException.class, () -> check(null)).getMessage().contains("invalid factFile"));
    }

    @Test
    void reconciledScienceNumeratorRejectsAConsistentForgedTraceAndPipColumn() throws Exception {
        String url = System.getenv("ATLAS_JDBC_URL");
        Assumptions.assumeTrue(url != null && !url.isBlank(), "ATLAS_JDBC_URL not set");
        var source = new PGSimpleDataSource();
        source.setURL(url);
        source.setUser(System.getenv("ATLAS_DB_USER"));
        String password = System.getenv("ATLAS_DB_PASSWORD");
        if (password == null && Files.isRegularFile(ROOT.resolve(".env"))) {
            try (var lines = Files.lines(ROOT.resolve(".env"))) {
                password = lines.filter(line -> line.startsWith("POSTGRES_PASSWORD="))
                        .map(line -> line.substring("POSTGRES_PASSWORD=".length()).trim()).findFirst().orElse("");
            }
        }
        source.setPassword(password);
        var db = new Db(source);
        try {
            db.exec("""
                    CREATE SCHEMA %s;
                    CREATE TABLE S.run (id int);
                    CREATE TABLE S.tile_metric (tile_idx int, metric_id text, value float8, status text);
                    INSERT INTO S.tile_metric VALUES (0, 'education.tertiary', 0.15, NULL);
                    INSERT INTO S.tile_metric SELECT i, 'education.tertiary', NULL, 'outside' FROM generate_series(1, 19) i;
                    INSERT INTO S.tile_metric SELECT i, 'built.share', i / 20.0, NULL FROM generate_series(0, 19) i;
                    CREATE TABLE S.allocation (tile_idx int, zone_id text, metric_id text, value float8);
                    INSERT INTO S.allocation VALUES (0, 'a', 'education.tertiary.estimated', 49.87),
                        (0, 'b', 'education.tertiary.estimated', 0.02), (1, 'b', 'education.tertiary.estimated', 100);
                    """.formatted(SCHEMA).replace("S.", SCHEMA + "."));
            assertEquals(0, check(db));
            String path = YieldRule.lineagePath("science");
            var trace = SyntheticRelease.readObject(release.resolve(path));
            ((ArrayNode) trace.path("inputs").get(0).get("values")).set(0, 16000);
            ((ArrayNode) trace.get("score")).set(0, 16000);
            write(path, trace);
            var pips = SyntheticRelease.readObject(release.resolve(SCIENCE));
            ((ArrayNode) pips.get("values")).set(0, 5);
            write(SCIENCE, pips);
            assertEquals(5, check(null));
            assertTrue(assertThrows(IllegalArgumentException.class, () -> check(db))
                    .getMessage().contains("expected 49.9"));
        } finally {
            db.exec("DROP SCHEMA IF EXISTS " + SCHEMA + " CASCADE");
        }
    }

    private int check(Db db) throws Exception {
        SyntheticRelease.writeJson(release.resolve("manifest.json"), manifest);
        return YieldLineage.check(ReleaseReader.read(release), ruleset, db, SCHEMA);
    }

    private void write(String file, Object value) throws Exception {
        Path path = release.resolve(file);
        SyntheticRelease.writeJson(path, value);
        manifest.withObjectProperty("files").put(file, "sha256:" + Files2.sha256(path));
    }

    private static ArrayNode nullColumn(ObjectNode document, String key) {
        document.set(key, Mappers.JSON.valueToTree(Collections.nCopies(TILES, null)));
        return (ArrayNode) document.get(key);
    }
}
