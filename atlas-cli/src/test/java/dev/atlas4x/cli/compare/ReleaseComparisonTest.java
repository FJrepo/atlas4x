package dev.atlas4x.cli.compare;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import dev.atlas4x.cli.release.Release;
import dev.atlas4x.cli.release.ReleaseReader;
import dev.atlas4x.cli.release.SyntheticRelease;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.function.Consumer;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import tools.jackson.databind.node.ArrayNode;
import tools.jackson.databind.node.ObjectNode;

class ReleaseComparisonTest {

    @TempDir
    Path tmp;

    Path a;
    Path b;
    int center;

    @BeforeEach
    void setUp() throws Exception {
        a = SyntheticRelease.write(tmp.resolve("a"));
        b = SyntheticRelease.write(tmp.resolve("b"));
        center = ReleaseReader.read(a).indexOf(SyntheticRelease.CENTER).getAsInt();
        // fragments with the allocated persons and GDP per fragment (pop, gdp columns): popWeight × the tile value;
        // gdp.total = 0.01 × pop.total on Austrian tiles, not reported elsewhere
        for (Path p : new Path[] {a, b}) {
            Release r = ReleaseReader.read(p);
            ObjectNode gdpFile = SyntheticRelease.readObject(p.resolve("tiles/pop.total.json"));
            gdpFile.put("metric", "gdp.total");
            ArrayNode gv = (ArrayNode) gdpFile.get("values");
            ObjectNode gs = gdpFile.putObject("status");
            for (int t = 0; t < gv.size(); t++) {
                if (!"AT".equals(r.country(t)) || gv.get(t).isNull()) {
                    gv.set(t, gv.nullNode());
                    gs.put(String.valueOf(t), r.country(t) == null ? "outside" : "not_reported");
                } else {
                    gv.set(t, gv.numberNode(Math.round(gv.get(t).asDouble()) / 100.0));
                }
            }
            SyntheticRelease.writeJson(p.resolve("tiles/gdp.total.json"), gdpFile);
            tools.jackson.databind.node.ArrayNode metrics = (ArrayNode) SyntheticRelease.readJson(
                    p.resolve("metrics.json"));
            ObjectNode gdpMetric = ((ObjectNode) metrics.get(2)).deepCopy();
            gdpMetric.put("id", "gdp.total");
            gdpMetric.put("unit", "MIO EUR");
            metrics.add(gdpMetric);
            SyntheticRelease.writeJson(p.resolve("metrics.json"), metrics);
            edit(p.resolve("manifest.json"), m -> ((ObjectNode) m.get("files")).put("tiles/gdp.total.json", "sha256:0"));
            edit(p.resolve("tiles/fragments.json"), o -> {
                ArrayNode pop = o.putArray("pop");
                ArrayNode gdp = o.putArray("gdp");
                for (int i = 0; i < o.path("tile").size(); i++) {
                    int t = o.path("tile").get(i).asInt();
                    var v = r.values("pop.total");
                    if (v.isNull(t)) {
                        pop.addNull();
                        gdp.addNull();
                    } else {
                        double w = o.path("popWeight").get(i).asDouble();
                        pop.add(Math.round(w * v.number(t) * 10) / 10.0);
                        gdp.add(Math.round(w * Math.round(v.number(t)) / 100.0 * 100) / 100.0);
                    }
                }
            });
        }
    }

    static void edit(Path file, Consumer<ObjectNode> change) throws Exception {
        ObjectNode o = SyntheticRelease.readObject(file);
        change.accept(o);
        SyntheticRelease.writeJson(file, o);
    }

    ReleaseComparison.Result compare() throws Exception {
        return ReleaseComparison.compare(ReleaseReader.read(a), ReleaseReader.read(b), "AT");
    }

    @Test
    void identicalReleasesPass() throws Exception {
        ReleaseComparison.Result r = compare();
        assertTrue(r.ok(), r.json().toString());
        assertTrue(r.geography().compared() > 0 && r.contributions().compared() > 0);
        assertEquals(0L, r.composition().get("popTotalTiles"));
        assertEquals("tiles/fragments.json pop", r.contributions().details().get("populationFrom"));
    }

    @Test
    void anotherCountrysPopulationOnAMixedTileIsOnlyCounted() throws Exception {
        // B adds 500 persons of another country to the centre tile: pop.total differs, AT's part does not
        edit(b.resolve("tiles/pop.total.json"), o -> {
            ArrayNode v = (ArrayNode) o.get("values");
            v.set(center, v.numberNode(v.get(center).asDouble() + 500));
        });
        ReleaseComparison.Result r = compare();
        assertTrue(r.ok(), r.json().toString());
        assertEquals(1L, r.composition().get("popTotalTiles"));
    }

    @Test
    void geographyDifferencesFail() throws Exception {
        edit(b.resolve("tiles/elev.mean.json"), o -> {
            ArrayNode v = (ArrayNode) o.get("values");
            v.set(center, v.numberNode(1234.5));
        });
        ReleaseComparison.Result r = compare();
        assertFalse(r.ok());
        assertEquals(1, r.geography().differing());
        assertTrue(r.geography().samples().getFirst().startsWith("elev.mean " + SyntheticRelease.CENTER.key()),
                r.geography().samples().toString());
        assertTrue(r.contributions().identical());
    }

    @Test
    void contributionDifferencesFail() throws Exception {
        edit(b.resolve("tiles/fragments.json"), o -> {
            ArrayNode v = (ArrayNode) o.get("pop");
            v.set(0, v.numberNode(1.0));
        });
        ReleaseComparison.Result r = compare();
        assertFalse(r.ok());
        assertTrue(r.geography().identical());
        assertTrue(r.contributions().samples().getFirst().startsWith("AT population"),
                r.contributions().samples().toString());
    }

    @Test
    void gdpContributionDifferencesFail() throws Exception {
        edit(b.resolve("tiles/fragments.json"), o -> {
            ArrayNode v = (ArrayNode) o.get("gdp");
            v.set(0, v.numberNode(v.get(0).asDouble() + 0.01));
        });
        ReleaseComparison.Result r = compare();
        assertFalse(r.ok());
        assertTrue(r.contributions().samples().getFirst().startsWith("AT gdp"), r.contributions().samples().toString());
    }

    @Test
    void aTileGdpThatDiffersOnlyByStatusIsCompositionDependent() throws Exception {
        // B: the centre tile is majority lake there (gdp.total outside); its AT GDP stays in the fragments
        edit(b.resolve("tiles/gdp.total.json"), o -> {
            ((ArrayNode) o.get("values")).set(center, ((ArrayNode) o.get("values")).nullNode());
            ((ObjectNode) o.get("status")).put(String.valueOf(center), "outside");
        });
        ReleaseComparison.Result r = compare();
        assertTrue(r.ok(), r.json().toString());
        assertEquals(1L, r.composition().get("gdpTotalTiles"));
    }

    @Test
    void missingEvidenceFailsInsteadOfPassing() throws Exception {
        // without the gdp column (or gdp.total, or the pop column) there is nothing to compare: (b) fails
        edit(b.resolve("tiles/fragments.json"), o -> o.remove("gdp"));
        ReleaseComparison.Result r = compare();
        assertFalse(r.ok());
        assertTrue(r.contributions().samples().contains("required evidence missing in B: tiles/fragments.json column gdp"),
                r.contributions().samples().toString());
        edit(a.resolve("tiles/fragments.json"), o -> o.remove("pop"));
        r = compare();
        assertTrue(r.contributions().samples().contains("required evidence missing in A: tiles/fragments.json column pop"),
                r.contributions().samples().toString());
    }

    @Test
    void missingGdpMetricFails() throws Exception {
        tools.jackson.databind.node.ArrayNode metrics = (ArrayNode) SyntheticRelease.readJson(a.resolve("metrics.json"));
        metrics.remove(metrics.size() - 1);
        SyntheticRelease.writeJson(a.resolve("metrics.json"), metrics);
        ReleaseComparison.Result r = compare();
        assertFalse(r.ok());
        assertTrue(r.contributions().samples().contains("required evidence missing in A: metric gdp.total"),
                r.contributions().samples().toString());
    }

    @Test
    void missingAdminUnitsInBothReleasesCannotHideMissingOwnership() throws Exception {
        for (Path dir : List.of(a, b)) {
            edit(dir.resolve("manifest.json"), o -> ((ObjectNode) o.get("files")).remove("admin/units.json"));
            Files.delete(dir.resolve("admin/units.json"));
        }
        var result = compare();
        assertFalse(result.ok());
        for (String side : List.of("A", "B")) {
            assertTrue(result.contributions().samples().contains(
                    "required evidence missing in " + side + ": admin/units.json"), result.contributions().toString());
        }
    }

    @Test
    void toleranceIsRelative() {
        assertTrue(ReleaseComparison.same(1e6, 1e6 + 1e-4));
        assertFalse(ReleaseComparison.same(1e6, 1e6 + 1e-2));
        assertTrue(ReleaseComparison.same(0, 0));
        assertFalse(ReleaseComparison.same(0, 1e-12));
        assertTrue(ReleaseComparison.geographic("elev.p10") && ReleaseComparison.geographic("terrain.passable"));
        assertFalse(ReleaseComparison.geographic("pop.total") || ReleaseComparison.geographic("gdp.total"));
    }
}
