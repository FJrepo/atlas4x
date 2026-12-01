package dev.atlas4x.cli.rules;

import static org.junit.jupiter.api.Assertions.assertArrayEquals;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import dev.atlas4x.cli.common.AtlasPaths;
import dev.atlas4x.core.grid.Direction;
import dev.atlas4x.core.grid.Edge;
import dev.atlas4x.core.grid.Hex;
import dev.atlas4x.core.rules.CorridorRules.Corridor;
import dev.atlas4x.core.rules.CorridorRules.Crossing;
import dev.atlas4x.core.rules.TerrainClass;
import java.io.IOException;
import java.math.BigDecimal;
import java.util.Arrays;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

class RulesetAndDeriveTest {

    static final Path ROOT = Path.of("..").toAbsolutePath().normalize();
    static final Path DEFAULT = ROOT.resolve("rulesets/default/ruleset.yaml");
    static final Path LEGACY = ROOT.resolve("rulesets/rules-0.2.0/ruleset.yaml");

    @TempDir
    Path tmp;

    @Test
    void defaultRulesetLoads() throws Exception {
        Ruleset r = Ruleset.load(DEFAULT);
        assertEquals("rules-0.4.1", r.id());
        assertEquals(Ruleset.load(ROOT.resolve("rulesets/rules-0.4.1/ruleset.yaml")).sha256(), r.sha256());
        assertEquals(64, r.sha256().length());
        assertEquals(0.5, r.terrain().waterMinShare());
        assertEquals(1450, r.terrain().valleyMaxFloorElevation());
        assertEquals(250, r.terrain().valleyBroadMinRelief());
        assertEquals(3, r.terrain().valleyNarrowMinEnclosingNeighbours());
        assertEquals(23, r.terrain().mountainsRuggedMinMeanSlope());
        assertEquals(Map.of("motorway", 1, "trunk", 1, "primary", 1, "secondary", 2), r.corridors().roadCost());
        assertEquals(1, r.corridors().railCost());
        assertEquals(3, r.tertiaryImpassableCost());
        assertEquals(2.0, r.lakeMinAreaKm2());
        assertEquals(List.of("water", "glacier", "mountains", "hills", "valley", "plains", "grassland"),
                r.terrainCategories().stream().map(Ruleset.Category::code).toList());
        assertEquals(List.of("yes", "no"), r.passableCategories().stream().map(Ruleset.Category::code).toList());
        assertEquals(List.of("de", "en"), List.copyOf(r.terrainCategory("glacier").label().keySet()));
        // resolution by name and by id
        AtlasPaths paths = new AtlasPaths(ROOT, tmp, tmp);
        assertEquals(DEFAULT, Ruleset.resolve(paths, "default"));
        assertEquals("rules-0.2.0", Ruleset.findById(paths, "rules-0.2.0").id());
        assertNull(Ruleset.findById(paths, "rules-9.9.9"));
        assertThrows(IllegalArgumentException.class, () -> Ruleset.resolve(paths, "no-such-ruleset"));
    }

    @Test
    void yieldScoresUseInclusiveThresholdsAndPreserveMissingInputs() throws Exception {
        Ruleset base = Ruleset.load(ROOT.resolve("rulesets/rules-0.3.0/ruleset.yaml"));
        Ruleset next = Ruleset.load(DEFAULT);
        assertTrue(base.yields().isEmpty());
        assertEquals(base.terrain(), next.terrain());
        assertEquals(base.corridors(), next.corridors());
        assertEquals(base.lakeMinAreaKm2(), next.lakeMinAreaKm2());
        for (var rule : next.yields().values()) {
            assertEquals(0, rule.pips(BigDecimal.ZERO));
            for (int i = 0; i < rule.thresholds().size(); i++) {
                BigDecimal threshold = rule.thresholds().get(i);
                assertEquals(i + 1, rule.pips(threshold));
                assertEquals(i, rule.pips(threshold.subtract(new BigDecimal("0.00001"))));
            }
            assertEquals(5, rule.pips(rule.thresholds().getLast().multiply(BigDecimal.TWO)));
        }
        var food = next.yields().get("food");
        assertEquals(0, food.score(decimals("0.30", "0.50", "0.40", "0.10", "0", "0"))
                .compareTo(new BigDecimal("0.25")));
        assertEquals(0, food.score(decimals("0.40", "0.50", "0.90", "0.40", "0", "0")).signum());
        var tourism = next.yields().get("tourism");
        assertNull(tourism.score(Arrays.asList(new BigDecimal("500000"), null)));
        assertEquals(4, tourism.pips(tourism.score(decimals("100000", "150000"))));
    }

    private static List<BigDecimal> decimals(String... values) {
        return Arrays.stream(values).map(BigDecimal::new).toList();
    }

    @Test
    void glacierContrastsWithBackgroundAndOutside() throws Exception {
        int glacier = Integer.parseInt(Ruleset.load(DEFAULT).terrainCategory("glacier").color().substring(1), 16);
        for (int bg : new int[] {0xf4f6f8, 0xefefef}) {
            assertTrue(contrast(glacier, bg) >= 1.3, String.format("glacier vs #%06x: %.2f", bg, contrast(glacier, bg)));
        }
        // visibly saturated: max − min channel ≥ 80
        int r = glacier >> 16 & 0xff;
        int g = glacier >> 8 & 0xff;
        int b = glacier & 0xff;
        assertTrue(Math.max(r, Math.max(g, b)) - Math.min(r, Math.min(g, b)) >= 80);
    }

    /** WCAG contrast ratio of two sRGB colours. */
    static double contrast(int a, int b) {
        double la = luminance(a);
        double lb = luminance(b);
        return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
    }

    static double luminance(int rgb) {
        double[] c = new double[3];
        for (int i = 0; i < 3; i++) {
            double v = (rgb >> (16 - 8 * i) & 0xff) / 255.0;
            c[i] = v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
        }
        return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
    }

    @Test
    void strictParsingRejectsTyposAndBadValues() throws Exception {
        String yaml = Files.readString(DEFAULT);
        assertInvalid(yaml.replace("minRelief:", "minRelif:"), "minRelif");
        assertInvalid(yaml.replace("id: rules-0.4.1", "id: rules-0.4"), "id must be");
        assertInvalid(yaml.replace("tertiaryImpassableCost: 3", "tertiaryImpassableCost: 0"),
                "corridors.tertiaryImpassableCost");
        assertInvalid(yaml.replace("minAreaKm2: 2", "minAreaKm2: 0"), "lakes.minAreaKm2");
        assertInvalid(yaml.replace("    ruggedMinMedianElevation: 1000\n", ""), "go together");
        assertInvalid(yaml.replace("narrowMinEnclosingNeighbours: 3", "narrowMinEnclosingNeighbours: 7"),
                "narrowMinEnclosingNeighbours");
        assertInvalid(yaml.replace("\"#74c7ec\"", "\"#74C7EC\""), "color");
        assertInvalid(yaml.replace("    minShare: 0.5\n", ""), "terrain.water.minShare");
        assertInvalid(yaml.replace("railCost: 1", "railCost: 0"), "rail cost");
        assertInvalid(yaml.replace("    \"no\":", "    \"maybe\":"), "passability.categories");
    }

    @Test
    void rulesetWithoutTheNewKeysKeepsTheRules01Logic() throws Exception {
        String yaml = Files.readString(DEFAULT);
        for (String key : List.of("broadMinRelief", "broadMinSteepShare", "narrowMinEnclosingNeighbours",
                "enclosingTolerance", "ruggedMinMeanSlope", "ruggedMinMedianElevation")) {
            yaml = yaml.replaceAll("(?m)^ +" + key + ": .*\n", "");
        }
        Path f = tmp.resolve("legacy.yaml");
        Files.writeString(f, yaml);
        var t = Ruleset.load(f).terrain();
        assertEquals(t.valleyMinRelief(), t.valleyBroadMinRelief());
        assertEquals(0, t.valleyBroadMinSteepShare());
        assertEquals(0, t.valleyNarrowMinEnclosingNeighbours());
        assertEquals(dev.atlas4x.core.rules.TerrainClassifier.OFF, t.mountainsRuggedMinMeanSlope());
    }

    private void assertInvalid(String yaml, String expected) throws IOException {
        Path f = tmp.resolve("bad-" + Math.abs(yaml.hashCode()) + ".yaml");
        Files.writeString(f, yaml);
        IOException e = assertThrows(IOException.class, () -> Ruleset.load(f));
        assertTrue(e.getMessage().contains(expected), e.getMessage());
    }

    // ------------------------------------------------------------------ derive (pure part)

    /** Facts in TileFacts.METRIC_IDS order. */
    static double[] valley() {
        return new double[] {0, 0, 0.01, 0.06, 27, 0.03, 0.45, 1000, 1400, 1800};
    }

    static double[] mountain() {
        return new double[] {0, 0, 0, 0.01, 31, 0.01, 0.55, 1700, 2100, 2500};
    }

    static double[] lake() {
        return new double[] {0.95, 0, 0, 1, 0, 1, 0, 394, 394, 394};
    }

    @Test
    void deriveClassifiesBuildsCorridorsAndConnects() throws Exception {
        Ruleset r = Ruleset.load(DEFAULT);
        // a strip q = 0..4 at r = 0: valley, valley, mountains (pass), valley, lake
        List<Hex> tiles = new ArrayList<>();
        for (int q = 0; q < 5; q++) {
            tiles.add(new Hex(q, 0));
        }
        double[][] facts = {valley(), valley(), mountain(), valley(), lake()};
        List<Deriver.CrossingRow> crossings = List.of(
                new Deriver.CrossingRow(2, Direction.E, new Crossing("primary", true, true, false)),
                new Deriver.CrossingRow(1, Direction.E, new Crossing("secondary", false, false, false)),
                new Deriver.CrossingRow(3, Direction.NE, new Crossing(null, false, false, false)));
        Deriver.Result res = Deriver.compute(r, tiles, facts, crossings);
        assertEquals(List.of(TerrainClass.VALLEY, TerrainClass.VALLEY, TerrainClass.MOUNTAINS, TerrainClass.VALLEY,
                TerrainClass.WATER), List.of(res.terrain()));
        // sorted by tile, the empty crossing makes no corridor
        assertEquals(List.of(new Edge(new Hex(1, 0), Direction.E), new Edge(new Hex(2, 0), Direction.E)),
                List.copyOf(res.corridors().keySet()));
        assertEquals(new Corridor("road", 2), res.corridors().get(new Edge(new Hex(1, 0), Direction.E)));
        assertEquals(new Corridor("road+rail", 1), res.corridors().get(new Edge(new Hex(2, 0), Direction.E)));
        assertTrue(res.graph().connected(0, 3), "the pass road and tunnel link both valleys");
        assertFalse(res.graph().connected(3, 4), "the lake is not entered without a corridor");
        assertEquals(Map.of("road+rail/1", 1, "road/2", 1), res.corridorCounts());
        assertEquals(3, res.classCounts().get("valley"));
        assertFalse(res.classCounts().containsKey("none"));

        // without the pass corridor the valleys are separate
        Deriver.Result cut = Deriver.compute(r, tiles, facts, crossings.subList(1, 3));
        assertFalse(cut.graph().connected(0, 3));
        assertNotNull(cut.graph());
    }

    @Test
    void tertiaryCrossingsOnlyOpenBlockedEdgesAndLegacyDerivationKeepsItsOutputs() throws Exception {
        Ruleset legacy = Ruleset.load(LEGACY);
        Ruleset current = Ruleset.load(DEFAULT);
        assertNull(legacy.tertiaryImpassableCost());
        assertNull(legacy.lakeMinAreaKm2());
        List<Hex> tiles = List.of(new Hex(0, 0), new Hex(1, 0), new Hex(2, 0), new Hex(3, 0), new Hex(4, 0));
        double[][] facts = {valley(), valley(), mountain(), valley(), valley()};
        List<Deriver.CrossingRow> oldFacts = List.of(
                new Deriver.CrossingRow(3, Direction.E, new Crossing(null, true, false, false)));
        List<Deriver.CrossingRow> newFacts = List.of(
                new Deriver.CrossingRow(0, Direction.E, new Crossing("tertiary", false, false, false)),
                new Deriver.CrossingRow(1, Direction.E, new Crossing("tertiary", false, false, false)),
                new Deriver.CrossingRow(2, Direction.E, new Crossing("tertiary", false, false, false)),
                new Deriver.CrossingRow(3, Direction.E, new Crossing("tertiary", true, false, false)));
        Deriver.Result old = Deriver.compute(legacy, tiles, facts, oldFacts);
        Deriver.Result rebuilt = Deriver.compute(legacy, tiles, facts, newFacts);
        Deriver.Result updated = Deriver.compute(current, tiles, facts, newFacts);
        assertArrayEquals(old.terrain(), rebuilt.terrain());
        assertArrayEquals(old.rules(), rebuilt.rules());
        assertEquals(old.corridors(), rebuilt.corridors());
        assertArrayEquals(rebuilt.terrain(), updated.terrain());
        assertEquals(Map.of(
                new Edge(tiles.get(1), Direction.E), new Corridor("road", 3),
                new Edge(tiles.get(2), Direction.E), new Corridor("road", 3),
                new Edge(tiles.get(3), Direction.E), new Corridor("rail", 1)), updated.corridors());
        assertFalse(rebuilt.graph().connected(0, 4));
        assertTrue(updated.graph().connected(0, 4));
    }

    @Test
    void missingFactsGiveNoClassAndAreImpassable() throws Exception {
        Ruleset r = Ruleset.load(DEFAULT);
        double[] holes = valley();
        holes[4] = Double.NaN;
        Deriver.Result res = Deriver.compute(r, List.of(new Hex(0, 0), new Hex(1, 0)), new double[][] {holes, valley()},
                List.of());
        assertNull(res.terrain()[0]);
        assertFalse(res.graph().tilePassable(0));
        assertEquals(1, res.classCounts().get("none"));
    }
}
