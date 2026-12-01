package dev.atlas4x.cli.release;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import dev.atlas4x.cli.common.Files2;
import dev.atlas4x.core.grid.Hex;
import dev.atlas4x.core.grid.HexGrid;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.function.Consumer;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import tools.jackson.databind.node.ArrayNode;
import tools.jackson.databind.node.ObjectNode;

class ReleaseReaderTest {

    @TempDir
    Path tmp;

    @Test
    void readsTheSyntheticRelease() throws Exception {
        Release rel = ReleaseReader.read(SyntheticRelease.write(tmp.resolve("rel")));
        assertEquals(List.of(), rel.warnings());
        assertEquals(1, rel.manifest().formatVersion());
        assertEquals("synthetic-2026.0+rules-0.1.0", rel.manifest().releaseId());
        assertEquals("eu3035-hex5k-v1", rel.manifest().gridId());
        assertEquals(20, rel.tileCount());
        assertEquals(5, rel.metrics().size());
        assertEquals(List.of("terrain", "elevation", "population", "pop-change", "built"),
                rel.lenses().stream().map(Model.Lens::id).toList());
        int c = rel.indexOf(SyntheticRelease.CENTER).orElseThrow();
        assertEquals(SyntheticRelease.CENTER, rel.hex(c));
        assertEquals("AT", rel.country(c));
        assertEquals("valley", rel.values("terrain.class").code(c));
        assertEquals(0x9fcf6b, rel.metric("terrain.class").scale().category("valley").rgb());
        MetricValues pop = rel.values("pop.total");
        assertEquals(9 * 9 * 60, pop.number(c));
        int nullTile = rel.indexOf(SyntheticRelease.NULL_COUNTRY).orElseThrow();
        assertTrue(pop.isNull(nullTile));
        assertEquals("outside", pop.status(nullTile));
        assertEquals(null, rel.country(nullTile));
        assertEquals(3, pop.statusMap().size());
        assertTrue(rel.fog(rel.indexOf(SyntheticRelease.EXTRA_EAST).orElseThrow()));
        assertEquals(List.of("borders-country", "borders-municipality", "rail", "rivers", "roads-major"),
                List.copyOf(rel.lines().keySet()));
        assertEquals(2, rel.lines().get("rivers").features().size());
        assertEquals(8, rel.units().size());
        assertNotNull(rel.credit("ghsl-pop"));
        assertTrue(rel.fragments().tile().length >= 15);
        assertTrue(rel.countryShares().tile().length > 20);
        assertTrue(rel.indexOf(new Hex(0, 0)).isEmpty());
    }

    @Test
    void readsExplorerRowsAndColumnsFromTheSharedCorpus() throws Exception {
        Path directory = Path.of("..", "fixtures", "release-conformance", "explorer-valid");
        var expected = SyntheticRelease.readJson(directory.resolve("expect.json")).get("explorer");
        var level = ReleaseReader.read(directory).explorer().levels().getFirst();
        assertEquals(expected.get("level").asString(), level.id());
        var unit = level.units().getFirst();
        assertEquals(expected.get("id").asString(), unit.id());
        assertEquals(expected.get("labelTile").intValue(), unit.labelTile());
        assertEquals(List.of(unit.labelTile()), unit.tiles());
        var population = level.columns().getFirst();
        assertEquals("pop.total", population.id());
        assertEquals(List.of(expected.get("value").doubleValue()), population.values());
    }

    @Test
    void rejectsNonFiniteAdminCentroids() throws Exception {
        Path dir = SyntheticRelease.write(tmp.resolve("non-finite-centroid"));
        Path units = dir.resolve("admin/units.json");
        String text = Files.readString(units).replaceFirst(
                "\"centroid\"\\s*:\\s*\\[[^]]*]", "\"centroid\": [1e400, 0]");
        Files.writeString(units, text);
        var error = assertThrows(ReleaseFormatException.class, () -> ReleaseReader.read(dir));
        assertTrue(error.getMessage().contains("centroid must be [x, y]"));
    }

    @Test
    void readsOptionalMunicipalStatusAndRejectsInvalidAssignments() throws Exception {
        Path dir = SyntheticRelease.write(tmp.resolve("municipality-status"));
        String bregenz = "AT:gem:2026:80207";
        assertEquals(null, ReleaseReader.read(dir).unit(bregenz).status());
        editArray(dir.resolve("admin/units.json"), units -> units.forEach(unit -> {
            if (bregenz.equals(unit.path("id").asString())) {
                ((ObjectNode) unit).put("status", "town");
            }
        }));
        assertEquals("town", ReleaseReader.read(dir).unit(bregenz).status());

        String invalid = broken(release -> editArray(release.resolve("admin/units.json"),
                units -> units.forEach(unit -> {
                    if (bregenz.equals(unit.path("id").asString())) {
                        ((ObjectNode) unit).put("status", "village");
                    } else if ("district".equals(unit.path("level").asString())) {
                        ((ObjectNode) unit).put("status", "market");
                    }
                })));
        assertTrue(invalid.contains("status 'village' is not one of"), invalid);
        assertTrue(invalid.contains("status requires level municipality"), invalid);
    }

    @Test
    void rejectsUnknownFormatVersion() throws Exception {
        String msg = broken(dir -> edit(dir.resolve("manifest.json"), m -> m.put("formatVersion", 2)));
        assertTrue(msg.contains("unsupported formatVersion 2"), msg);
    }

    @ParameterizedTest
    @ValueSource(strings = {LakeFeature.FILE, LakeFeature.LEGACY_FILE})
    void readsOptionalLakeFeaturesAndRejectsWaterTileFeatures(String path) throws Exception {
        Path dir = SyntheticRelease.write(tmp.resolve("lake"));
        Release original = ReleaseReader.read(dir);
        int tile = original.indexOf(SyntheticRelease.CENTER).orElseThrow();
        assertTrue(original.lakes().isEmpty());

        Path file = dir.resolve(path);
        Files.createDirectories(file.getParent());
        Files.writeString(file, "[{\"tile\":" + tile + ",\"name\":\"Test Lake\",\"areaKm2\":2.125}]\n");
        String hash = "sha256:" + Files2.sha256(file);
        edit(dir.resolve("manifest.json"), m -> ((ObjectNode) m.get("files")).put(path, hash));
        LakeFeature lake = ReleaseReader.read(dir).lakes().getFirst();
        assertEquals(tile, lake.tile());
        assertEquals("Test Lake", lake.name());
        assertEquals("2.125", lake.areaKm2().toPlainString());

        edit(dir.resolve("tiles/terrain.class.json"), m -> ((ArrayNode) m.get("values")).set(tile, "water"));
        var error = assertThrows(ReleaseFormatException.class, () -> ReleaseReader.read(dir));
        assertTrue(error.getMessage().contains("expected a classified land tile"), error.getMessage());
    }

    @Test
    void readsNamedLakePolygonsWithHolesAndRejectsInvalidTopology() throws Exception {
        Path dir = SyntheticRelease.write(tmp.resolve("lake-shapes"));
        Release original = ReleaseReader.read(dir);
        int tile = original.indexOf(SyntheticRelease.CENTER).orElseThrow();
        var centre = HexGrid.eu3035().center(SyntheticRelease.CENTER);
        long x = Math.round(centre.x());
        long y = Math.round(centre.y());
        String outer = "[[%d,%d],[%d,%d],[%d,%d],[%d,%d],[%d,%d]]"
                .formatted(x, y, x + 1000, y, x + 1000, y + 1000, x, y + 1000, x, y);
        String island = "[[%d,%d],[%d,%d],[%d,%d],[%d,%d]]"
                .formatted(x + 400, y + 400, x + 600, y + 400, x + 500, y + 600, x + 400, y + 400);
        String lod = "[[" + outer + "," + island + "]]";
        Files.createDirectories(dir.resolve("features"));
        Files.writeString(dir.resolve(LakeFeature.FILE), """
                [{"tile":%d,"name":"Test Lake","areaKm2":0.98}]
                """.formatted(tile));
        editArray(dir.resolve("credits.json"), credits -> credits.addObject()
                .put("source", "osm").put("licence", "ODbL 1.0"));
        Path shapes = dir.resolve(LakeShape.FILE);
        String valid = """
                [{"name":"Test Lake","areaKm2":0.98,"label":[%d,%d],
                  "waterTiles":[],"overview":%s,"detail":%s}]
                """.formatted(x + 100, y + 100, lod, lod);
        Files.writeString(shapes, valid);
        String lakeHash = "sha256:" + Files2.sha256(dir.resolve(LakeFeature.FILE));
        String shapeHash = "sha256:" + Files2.sha256(shapes);
        edit(dir.resolve("manifest.json"), m -> {
            var inventory = (ObjectNode) m.get("files");
            inventory.put(LakeFeature.FILE, lakeHash);
            inventory.put(LakeShape.FILE, shapeHash);
        });
        var lake = ReleaseReader.read(dir).lakeShapes().getFirst();
        assertEquals("Test Lake", lake.name());
        assertEquals(980_000, lake.detail().getArea());

        Files.writeString(shapes, valid.replace(island,
                island.replace(Long.toString(x + 400), Long.toString(x + 1100))));
        assertTrue(assertThrows(ReleaseFormatException.class, () -> ReleaseReader.read(dir))
                .getMessage().contains("intersect"));
        Files.writeString(shapes, valid.replace("Test Lake", "Wrong Lake"));
        assertTrue(assertThrows(ReleaseFormatException.class, () -> ReleaseReader.read(dir))
                .getMessage().contains("unknown or duplicate name"));
    }

    @Test
    void rejectsWrongArrayLength() throws Exception {
        String msg = broken(dir -> edit(dir.resolve("tiles/pop.total.json"),
                m -> ((ArrayNode) m.get("values")).remove(0)));
        assertTrue(msg.contains("tiles/pop.total.json: values has 19 entries, tiles/index.json has 20 tiles"), msg);

        msg = broken(dir -> edit(dir.resolve("tiles/index.json"), m -> ((ArrayNode) m.get("role")).add("full")));
        assertTrue(msg.contains("tiles/index.json: role has 21 entries, expected 20"), msg);
    }

    @Test
    void rejectsUnknownMetricReferences() throws Exception {
        String msg = broken(dir -> editArray(dir.resolve("lenses.json"),
                a -> ((ObjectNode) a.get(1)).put("metric", "elev.nope")));
        assertTrue(msg.contains("lenses.json lens 'elevation': unknown metric 'elev.nope'"), msg);

        msg = broken(dir -> edit(dir.resolve("manifest.json"), m -> m.put("defaultLens", "nope")));
        assertTrue(msg.contains("defaultLens 'nope' is not in lenses.json"), msg);
    }

    @Test
    void rejectsMissingFilesAndBadValues() throws Exception {
        String msg = broken(dir -> Files.delete(dir.resolve("tiles/elev.mean.json")));
        assertTrue(msg.contains("tiles/elev.mean.json: required file is missing"), msg);
        assertTrue(msg.contains("listed file 'tiles/elev.mean.json' is missing"), msg);

        msg = broken(dir -> edit(dir.resolve("tiles/terrain.class.json"),
                m -> ((ArrayNode) m.get("values")).set(0, "lava")));
        assertTrue(msg.contains("'lava' is not a category of terrain.class"), msg);

        msg = broken(dir -> edit(dir.resolve("tiles/pop.total.json"),
                m -> ((ObjectNode) m.get("status")).put("4", "secret")));
        assertTrue(msg.contains("status 'secret' of tile 4"), msg);

        msg = broken(dir -> edit(dir.resolve("tiles/index.json"), m -> {
            ((ArrayNode) m.get("q")).set(1, m.get("q").get(0).intValue());
            ((ArrayNode) m.get("r")).set(1, m.get("r").get(0).intValue());
        }));
        assertTrue(msg.contains("appears twice"), msg);

        msg = broken(dir -> edit(dir.resolve("tiles/country-shares.json"),
                m -> ((ArrayNode) m.get("tile")).set(0, 99)));
        assertTrue(msg.contains("tiles/country-shares.json: tile 99 (row 0) is not a tile index in 0..19"), msg);

        msg = broken(dir -> Files.writeString(dir.resolve("metrics.json"), "[{"));
        assertTrue(msg.contains("metrics.json: invalid JSON"), msg);
    }

    @Test
    void reportsEveryProblemAtOnce() throws Exception {
        String msg = broken(dir -> {
            editArray(dir.resolve("lenses.json"), a -> ((ObjectNode) a.get(0)).put("palette", "rainbow"));
            editArray(dir.resolve("credits.json"), ArrayNode::removeAll);
        });
        assertTrue(msg.contains("palette 'rainbow' is not one of"), msg);
        assertTrue(msg.contains("credits.json: source 'ghsl-pop' of metric 'pop.total' has no credit entry"), msg);
    }

    @Test
    void optionalFilesMayBeMissingAndHashMismatchesWarn() throws Exception {
        Path dir = SyntheticRelease.write(tmp.resolve("opt"));
        Files.delete(dir.resolve("tiles/fragments.json"));
        edit(dir.resolve("manifest.json"), m -> ((ObjectNode) m.get("files")).remove("tiles/fragments.json"));
        edit(dir.resolve("tiles/elev.mean.json"), m -> m.put("metric", "elev.mean"));
        Files.writeString(dir.resolve("tiles/elev.mean.json"), Files.readString(dir.resolve("tiles/elev.mean.json")) + "\n");
        Release rel = ReleaseReader.read(dir);
        assertEquals(0, rel.fragments().tile().length);
        assertTrue(rel.warnings().stream().noneMatch(w -> w.contains("tiles/fragments.json")), rel.warnings().toString());
        assertTrue(rel.warnings().stream().anyMatch(w -> w.contains("sha256 mismatch for 'tiles/elev.mean.json'")),
                rel.warnings().toString());
    }

    @Test
    void rejectsNonDirectory() {
        ReleaseFormatException e = assertThrows(ReleaseFormatException.class,
                () -> ReleaseReader.read(tmp.resolve("nope")));
        assertFalse(e.problems().isEmpty());
    }

    // ---------------------------------------------------------------- helpers

    interface IoConsumer<T> {
        void accept(T t) throws IOException;
    }

    /** Writes a fresh release, breaks it and returns the reader's error message. */
    private String broken(IoConsumer<Path> breaker) throws IOException {
        Path dir = tmp.resolve("broken-" + System.nanoTime());
        SyntheticRelease.write(dir);
        breaker.accept(dir);
        return assertThrows(ReleaseFormatException.class, () -> ReleaseReader.read(dir)).getMessage();
    }

    static void edit(Path file, Consumer<ObjectNode> change) throws IOException {
        ObjectNode n = SyntheticRelease.readObject(file);
        change.accept(n);
        SyntheticRelease.writeJson(file, n);
    }

    static void editArray(Path file, Consumer<ArrayNode> change) throws IOException {
        ArrayNode n = (ArrayNode) SyntheticRelease.readJson(file);
        change.accept(n);
        SyntheticRelease.writeJson(file, n);
    }
}
