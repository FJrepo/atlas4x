package dev.atlas4x.cli.render;

import static org.junit.jupiter.api.Assertions.assertArrayEquals;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import dev.atlas4x.cli.release.Model.AdminUnit;
import dev.atlas4x.cli.release.ReleaseReader;
import dev.atlas4x.cli.release.SyntheticRelease;
import java.nio.file.Path;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import tools.jackson.databind.ObjectMapper;
import tools.jackson.databind.node.ArrayNode;
import tools.jackson.databind.node.ObjectNode;

class AdminAreaTest {
    @TempDir
    Path tmp;

    @Test
    void prefersStatesAndReportsAmbiguousDistrictAndMunicipalityNames() {
        AdminUnit district = named("Lienz", "district", "AT:bez:2026:707");
        AdminUnit municipality = named("Lienz", "municipality", "AT:gem:2026:70716");
        var ambiguous = assertThrows(IllegalArgumentException.class,
                () -> AdminArea.find(List.of(municipality, district), "Lienz"));
        assertTrue(ambiguous.getMessage().contains("district, " + district.id()));
        assertTrue(ambiguous.getMessage().contains("municipality, " + municipality.id()));
        assertEquals(municipality, AdminArea.find(List.of(district, municipality), municipality.id()));

        AdminUnit state = named("Kärnten", "state", "AT:state:2026:2");
        assertEquals(state, AdminArea.find(List.of(named("Kärnten", "district", "test"), state), " karnten "));
    }

    @Test
    void framesAllDescendantTilesAndCountsOnlyUniqueFullCoverageMembers() throws Exception {
        Path dir = SyntheticRelease.write(tmp.resolve("rel"));
        var mapper = new ObjectMapper();
        Path path = dir.resolve("admin/units.json");
        var units = (ArrayNode) mapper.readTree(path);
        AdminUnit state = named("Testland", "state", "AT:state:test");
        units.add(mapper.valueToTree(state));
        for (var node : units) {
            if (List.of("AT:bez:2026:802", "AT:gem:2026:80401").contains(node.get("id").asString())) {
                ((ObjectNode) node).putArray("parents").add(state.id());
            }
        }
        mapper.writeValue(path.toFile(), units);
        var release = ReleaseReader.read(dir);
        var area = AdminArea.from(release, AdminArea.find(release.units(), "Testland"));
        var grid = SyntheticRelease.GRID;
        var memberHexes = SyntheticRelease.baseHexes().stream()
                .filter(h -> h.q() - SyntheticRelease.CENTER.q() < 2 && !h.equals(SyntheticRelease.NULL_COUNTRY))
                .filter(h -> h.r() > SyntheticRelease.CENTER.r() || h.q() < SyntheticRelease.CENTER.q()
                        || h.equals(SyntheticRelease.CENTER))
                .toList();
        assertEquals(memberHexes, area.tiles().stream().mapToObj(release::hex).toList());
        var bounds = area.bbox(release, 0.0);
        var vertices = memberHexes.stream().flatMap(h -> grid.vertices(h).stream()).toList();
        assertTrue(vertices.stream().allMatch(p -> p.x() >= bounds[0] && p.y() >= bounds[1]
                && p.x() <= bounds[2] && p.y() <= bounds[3]));
        double[] padded = area.bbox(release, 20_000.0);
        assertArrayEquals(new double[] {bounds[0] - 20_000, bounds[1] - 20_000, bounds[2] + 20_000, bounds[3] + 20_000},
                padded);
        Scene scene = LensScene.build(release, release.lens("terrain"),
                new LensScene.Options("en", padded, false, List.of(), null, null, "testland", null, area));
        var legend = scene.legend().getFirst();
        assertTrue(scene.title().endsWith(" · Testland"));
        assertTrue(legend.note().startsWith("Tiles in Testland (full coverage only). Each tile counts for the unit "
                + "with the largest share of its area"), legend.note());
        assertEquals(memberHexes, scene.area().tiles());
        assertEquals(memberHexes.size(), legend.entries().stream().mapToInt(e -> Integer.parseInt(e.count())).sum());
    }

    @Test
    void eachTileCountsForTheStateWithTheLargestAreaShare() throws Exception {
        Path dir = SyntheticRelease.write(tmp.resolve("split"));
        var mapper = new ObjectMapper();
        Path path = dir.resolve("admin/units.json");
        var units = (ArrayNode) mapper.readTree(path);
        AdminUnit west = named("West", "state", "AT:state:west");
        AdminUnit east = named("East", "state", "AT:state:east");
        AdminUnit canton = new AdminUnit("CH:canton:test", "CH", "state", "test", "Canton", List.of(), null, null);
        units.add(mapper.valueToTree(west));
        units.add(mapper.valueToTree(east));
        units.add(mapper.valueToTree(canton));
        for (var node : units) {
            String id = node.get("id").asString();
            // the centre tile is 70 % Bregenz (west) and 30 % Hörbranz (east)
            if (List.of("AT:gem:2026:80207", "AT:gem:2026:80301").contains(id)) {
                ((ObjectNode) node).putArray("parents").add(west.id());
            } else if (List.of("AT:gem:2026:80215", "AT:gem:2026:80401", "AT:gem:2026:80499").contains(id)) {
                ((ObjectNode) node).putArray("parents").add(east.id());
            } else if ("CH:gem:2026:3203".equals(id)) {
                ((ObjectNode) node).putArray("parents").add(canton.id());
            }
        }
        mapper.writeValue(path.toFile(), units);
        var release = ReleaseReader.read(dir);
        int centre = release.indexOf(SyntheticRelease.CENTER).getAsInt();
        var westArea = AdminArea.from(release, AdminArea.find(release.units(), "West"));
        var eastArea = AdminArea.from(release, AdminArea.find(release.units(), "East"));
        assertTrue(westArea.tiles().get(centre));
        assertFalse(eastArea.tiles().get(centre), "the minority state does not count the shared tile");
        assertTrue(eastArea.touched().get(centre), "but its view still frames it");
        assertFalse(westArea.tiles().intersects(eastArea.tiles()));

        int national = counted(release, null);
        assertEquals(national, counted(release, westArea) + counted(release, eastArea),
                "state counts add up to the national count");
        String[] owner = AdminArea.assign(release, "state");
        for (int i = 0; i < owner.length; i++) {
            assertNotEquals(canton.id(), owner[i], "only full-coverage units compete");
        }
    }

    private static int counted(dev.atlas4x.cli.release.Release release, AdminArea area) {
        Scene scene = LensScene.build(release, release.lens("terrain"), new LensScene.Options("en",
                area == null ? null : area.bbox(release, null), false, List.of(), null, null, null, null, area));
        return scene.legend().getFirst().entries().stream().mapToInt(e -> Integer.parseInt(e.count())).sum();
    }

    private static AdminUnit named(String name, String level, String id) {
        return new AdminUnit(id, "AT", level, id, name, List.of(), null, null);
    }
}
