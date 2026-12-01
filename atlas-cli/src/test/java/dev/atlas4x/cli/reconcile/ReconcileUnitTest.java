package dev.atlas4x.cli.reconcile;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import dev.atlas4x.cli.facts.FactsSchema;
import dev.atlas4x.cli.registry.Registry;
import dev.atlas4x.cli.stage.sources.OsmStager;
import dev.atlas4x.cli.world.RegistryAndWorldTest;
import dev.atlas4x.cli.world.World;
import dev.atlas4x.core.grid.Hex;
import dev.atlas4x.core.grid.HexGrid;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;

class ReconcileUnitTest {

    @Test
    void enviHeaderParses() {
        Map<String, String> h = EnviRaster.parseHeader("""
                ENVI
                description = {
                dem_25m}
                samples = 4040
                lines   = 4520
                bands   = 1
                header offset = 0
                data type = 4
                byte order = 0
                """);
        assertEquals("4040", h.get("samples"));
        assertEquals("4520", h.get("lines"));
        assertEquals("4", h.get("data type"));
        assertEquals("0", h.get("byte order"));
    }

    @Test
    void tileIndexMatchesGridOrder() {
        HexGrid g = HexGrid.eu3035();
        List<Hex> hexes = g.hexesIntersecting(4271000, 2631000, 4352000, 2724000);
        TileIndex idx = new TileIndex(g, hexes);
        assertEquals(390, idx.size());
        for (int i = 0; i < hexes.size(); i++) {
            assertEquals(i, idx.indexOf(hexes.get(i)));
            assertEquals(i, idx.indexAt(g.center(hexes.get(i)).x(), g.center(hexes.get(i)).y()));
        }
        assertEquals(-1, idx.indexOf(new Hex(0, 0)));
    }

    @Test
    void osmFilterRetainsEveryClassUsedByReconcile() {
        assertTrue(SpatialSteps.ROAD_CLASSES.contains("tertiary"));
        for (String highway : SpatialSteps.ROAD_CLASSES) {
            assertOsmRetained('w', "highway", highway);
        }
        for (String highway : SpatialSteps.LINE_ROAD_CLASSES) {
            assertOsmRetained('w', "highway", highway);
        }
        for (String railway : SpatialSteps.RAIL_CLASSES) {
            assertOsmRetained('w', "railway", railway);
        }
        assertOsmRetained('w', "waterway", SpatialSteps.RIVER_CLASS);
        for (char type : new char[] {'w', 'r'}) {
            assertOsmRetained(type, "natural", "water");
            assertOsmRetained(type, "water", "reservoir");
            assertOsmRetained(type, "water", "lake");
            assertOsmRetained(type, "natural", "glacier");
            assertOsmRetained(type, "natural", "wood");
            assertOsmRetained(type, "landuse", "forest");
        }
        assertOsmRetained('r', "type", "multipolygon");
        assertOsmRetained('r', "type", "boundary");
    }

    private static void assertOsmRetained(char type, String key, String value) {
        assertTrue(OsmStager.filterExpressions().stream().anyMatch(filter -> {
            String[] parts = filter.split("/", 2);
            String[] tag = parts[1].split("=", 2);
            return parts[0].indexOf(type) >= 0 && tag[0].equals(key)
                    && (tag.length == 1 || List.of(tag[1].split(",")).contains(value));
        }), () -> "OSM filter drops " + type + "/" + key + "=" + value + " used by reconcile");
    }

    @Test
    void schemaNamesAreGuarded() {
        assertEquals("w_fixture", FactsSchema.schemaFor("fixture"));
        assertEquals("w_dach_lite", FactsSchema.schemaFor("dach-lite"));
        assertThrows(IllegalArgumentException.class, () -> FactsSchema.check("public; drop"));
    }

    @Test
    void fixtureWorldHasReleaseAndReconcileSettings() throws Exception {
        Registry r = Registry.load(RegistryAndWorldTest.ROOT.resolve("sources.yaml"));
        World w = World.load(RegistryAndWorldTest.ROOT.resolve("worlds/fixture.yaml"), r);
        assertNotNull(w.release());
        assertEquals("fixture-2026.5+facts.r3", FactsSchema.releaseId(w));
        World at = World.load(RegistryAndWorldTest.ROOT.resolve("worlds/fixture-at.yaml"), r);
        assertEquals("fixture-at-2026.5+facts.r3", FactsSchema.releaseId(at));
        assertEquals("r1156846", w.reconcile().undeterminedWatersOrEmpty().getFirst().osmKey());
    }
}
