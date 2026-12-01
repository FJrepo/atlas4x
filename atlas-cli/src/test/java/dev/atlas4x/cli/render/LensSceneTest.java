package dev.atlas4x.cli.render;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import dev.atlas4x.cli.release.Release;
import dev.atlas4x.cli.release.ReleaseReader;
import dev.atlas4x.cli.release.SyntheticRelease;
import dev.atlas4x.cli.render.Scene.EdgeKind;
import dev.atlas4x.cli.render.Scene.LegendEntry;
import dev.atlas4x.cli.render.Scene.LegendSection;
import dev.atlas4x.core.grid.Direction;
import dev.atlas4x.core.grid.Hex;
import dev.atlas4x.core.grid.Point;
import java.awt.image.BufferedImage;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

class LensSceneTest {

    @TempDir
    Path tmp;

    private static Map<String, Integer> expectedCounts(Release rel, double[] bbox) {
        Map<String, Integer> out = new TreeMap<>();
        var values = rel.values("terrain.class");
        for (int i = 0; i < rel.tileCount(); i++) {
            Point c = SyntheticRelease.GRID.center(rel.hex(i));
            boolean inView = bbox == null || (c.x() >= bbox[0] && c.x() <= bbox[2] && c.y() >= bbox[1] && c.y() <= bbox[3]);
            if (!rel.fog(i) && inView && values.code(i) != null) {
                out.merge(values.code(i), 1, Integer::sum);
            }
        }
        return out;
    }

    private static Map<String, Integer> legendCounts(Release rel, LegendSection section) {
        Map<String, Integer> out = new TreeMap<>();
        var categories = rel.metric("terrain.class").scale().categories();
        for (int k = 0; k < categories.size(); k++) {
            LegendEntry e = section.entries().get(k);
            assertEquals(categories.get(k).label().en(), e.text());
            int count = Integer.parseInt(e.count().replace(",", ""));
            if (count > 0) {
                out.put(categories.get(k).code(), count);
            }
        }
        return out;
    }

    @Test
    void temperatureGradientUsesTheMeanAndTheObservedExtent() {
        var scale = LensScene.continuousScale(new double[] {4, 6, 10, 12, 13, 99},
                new boolean[] {true, true, true, true, true, false}, true);
        assertEquals(9, scale.mean());
        assertEquals(5, scale.radius());
        assertEquals(4, scale.low());
        assertEquals(13, scale.high());
        var gradient = Palettes.gradient(Palettes::temperature, scale.normalize(scale.low()),
                scale.normalize(scale.high()));
        assertEquals(new java.awt.Color(0x00386a), gradient.colors().getFirst());
        assertEquals(new java.awt.Color(0x932c21), gradient.colors().getLast());
        int neutral = gradient.colors().indexOf(new java.awt.Color(0xebebeb));
        assertEquals(5f / 9f, gradient.fractions().get(neutral));
    }

    @Test
    void legendCountsOnlyFullCoverageTilesInTheView() throws Exception {
        Release rel = ReleaseReader.read(SyntheticRelease.write(tmp.resolve("rel")));
        int fog = 0;
        for (int i = 0; i < rel.tileCount(); i++) {
            fog += rel.fog(i) ? 1 : 0;
        }
        assertTrue(fog > 0, "the synthetic release has fog tiles");

        Scene full = LensScene.build(rel, rel.lens("terrain"), new LensScene.Options("en", null, false, List.of(), null));
        LegendSection section = full.legend().getFirst();
        assertEquals(expectedCounts(rel, null), legendCounts(rel, section));
        assertEquals("Tiles in Synthetic test region Bregenz (full coverage only)", section.note());
        assertEquals("Synthetic test region Bregenz — Terrain", full.title());

        Point c = SyntheticRelease.GRID.center(SyntheticRelease.CENTER);
        double[] bbox = {c.x() - 6000, c.y() - 6000, c.x() + 6000, c.y() + 6000};
        Scene crop = LensScene.build(rel, rel.lens("terrain"),
                new LensScene.Options("en", bbox, false, List.of(), null, null, "Centre", null));
        Map<String, Integer> cropCounts = legendCounts(rel, crop.legend().getFirst());
        assertEquals(expectedCounts(rel, bbox), cropCounts);
        assertNotEquals(expectedCounts(rel, null), cropCounts, "a crop counts only its own tiles");
        assertEquals("Tiles in Synthetic test region Bregenz in view: Centre (full coverage only)",
                crop.legend().getFirst().note());
        assertEquals("Synthetic test region Bregenz — Terrain · Centre", crop.title());

        Scene derived = LensScene.build(rel, rel.lens("terrain"),
                new LensScene.Options("de", bbox, false, List.of(), null, null, null, "Eigener Titel"));
        assertEquals("Eigener Titel", derived.title());
        assertTrue(derived.legend().getFirst().note().contains("im Ausschnitt um "), derived.legend().getFirst().note());
    }

    @Test
    void germanPopulationLegendUsesDisplayLabels() throws Exception {
        Release rel = ReleaseReader.read(SyntheticRelease.write(tmp.resolve("rel")));
        var options = new LensScene.Options("de", null, false, List.of(), null);
        Scene population = LensScene.build(rel, rel.lens("population"), options);
        assertTrue(population.legend().getFirst().heading().endsWith("(Personen)"));
        assertTrue(population.subtitle().contains(" · modelliert · "));
        assertEquals("Anteil", SceneSupport.unitLabel("share", "de"));
        assertEquals("Nächtigungen", SceneSupport.unitLabel("nights", "de"));
        assertEquals("Nächtigungen je Einwohner", SceneSupport.unitLabel("nights/resident", "de"));
        assertEquals("Aus Geheimhaltungsgründen nicht veröffentlicht", SceneSupport.statusLabel("suppressed", "de"));
    }

    @Test
    void aRoadLayerWithOneClassKeepsTheHighwayCasingInPopulation() throws Exception {
        Release rel = ReleaseReader.read(SyntheticRelease.write(tmp.resolve("rel")));
        Scene scene = LensScene.build(rel, rel.lens("population"),
                new LensScene.Options("de", null, false, List.of("roads-major"), null));
        var entry = scene.legend().getLast().entries().stream()
                .filter(e -> e.symbol() instanceof Scene.LineSymbol).findFirst().orElseThrow();
        assertEquals("Autobahnen", entry.text());
        var roads = ((Scene.LineSymbol) entry.symbol()).style().roads();
        assertEquals(SceneSupport.roadStyle(false).roads().subList(0, 2), roads.subList(0, 2));
        assertEquals(new java.awt.Color(0x283949), roads.getFirst().casing());
        assertEquals(new java.awt.Color(0x99536477, true), roads.get(2).casing());
        assertTrue(roads.stream().allMatch(road -> road.casingWidth() == 2));
    }

    @Test
    void labelsCarryRegionPriorityAndTiers() throws Exception {
        Release rel = ReleaseReader.read(SyntheticRelease.write(tmp.resolve("rel")));
        List<Scene.PlaceLabel> labels = LensScene.labels(rel);
        assertTrue(labels.size() >= 2);
        // All Austrian municipalities share one region, so the most populous one is the region winner.
        assertTrue(labels.getFirst().tier() <= 2, labels.toString());
        assertTrue(labels.stream().allMatch(l -> l.tier() >= 1 && l.tier() <= 6));
        assertTrue(labels.stream().noneMatch(l -> l.text().equals("St. Gallen")));
    }

    @Test
    void labelsDoNotDependOnTheLensOrTheCorridors() throws Exception {
        Release rel = ReleaseReader.read(SyntheticRelease.write(tmp.resolve("lenses")));
        Point centre = SyntheticRelease.GRID.center(SyntheticRelease.CENTER);
        List<Scene.SceneEdge> edges = new ArrayList<>();
        for (Direction d : Direction.values()) {
            edges.add(new Scene.SceneEdge(centre, SyntheticRelease.GRID.center(SyntheticRelease.CENTER.neighbour(d)),
                    EdgeKind.ROAD, true));
        }
        List<List<String>> placed = new ArrayList<>();
        List<List<java.awt.geom.Rectangle2D>> boxes = new ArrayList<>();
        for (String lens : List.of("terrain", "elevation", "population")) {
            Scene scene = LensScene.build(rel, rel.lens(lens), new LensScene.Options("en", null, true,
                    List.copyOf(rel.lines().keySet()), null, "terrain".equals(lens) ? null : edges, null, null));
            MapRenderer renderer = new MapRenderer(scene, 1600);
            renderer.render();
            placed.add(renderer.placedLabels().stream().map(MapRenderer.PlacedLabel::name).toList());
            boxes.add(renderer.placedLabels().stream().map(MapRenderer.PlacedLabel::box).toList());
        }
        assertTrue(placed.getFirst().size() >= 2, placed.toString());
        assertEquals(placed.getFirst(), placed.get(1));
        assertEquals(placed.getFirst(), placed.get(2));
        assertEquals(boxes.getFirst(), boxes.get(1), "same positions with and without corridors");
        assertEquals(boxes.getFirst(), boxes.get(2));
    }

    @Test
    void corridorsAreReadBetweenTileCentresAndSkipFogOnlyEdges() throws Exception {
        Path dir = SyntheticRelease.write(tmp.resolve("rel"));
        Release rel = ReleaseReader.read(dir);
        int centre = rel.indexOf(SyntheticRelease.CENTER).getAsInt();
        Hex east = SyntheticRelease.CENTER.neighbour(Direction.E);
        Hex ne = SyntheticRelease.CENTER.neighbour(Direction.NE);
        int fogPair = -1;
        for (int i = 0; i < rel.tileCount() && fogPair < 0; i++) {
            var other = rel.indexOf(rel.hex(i).neighbour(Direction.E));
            if (rel.fog(i) && other.isPresent() && rel.fog(other.getAsInt())) {
                fogPair = i;
            }
        }
        assertTrue(fogPair >= 0, "the synthetic release has two neighbouring fog tiles");
        List<Integer> tile = new ArrayList<>(List.of(centre, centre, fogPair, centre, 99999));
        List<String> dirs = List.of("E", "NE", "E", "NW", "E");
        List<String> kinds = List.of("road", "road+rail", "rail", "canal", "road");
        java.nio.file.Files.createDirectories(dir.resolve("edges"));
        SyntheticRelease.writeJson(dir.resolve(CorridorEdges.FILE), Map.of("tile", tile, "dir", dirs, "kind", kinds,
                "cost", List.of(1, 1, 1, 1, 1)));
        CorridorEdges.Result result = CorridorEdges.read(rel);
        assertEquals(2, result.skipped(), "unknown kind and tile index");
        assertEquals(List.of(EdgeKind.ROAD, EdgeKind.ROAD_RAIL), result.edges().stream().map(Scene.SceneEdge::kind).toList());
        assertEquals(SyntheticRelease.GRID.center(east), result.edges().getFirst().to());
        assertEquals(SyntheticRelease.GRID.center(ne), result.edges().get(1).to());
        assertTrue(result.edges().stream().allMatch(Scene.SceneEdge::keyEdge), "without terrain.passable all are key edges");

        Scene scene = LensScene.build(rel, rel.lens("terrain"),
                new LensScene.Options("en", null, false, List.of(), null, result.edges(), null, null));
        LegendSection corridors = scene.legend().stream().filter(s -> s.heading().startsWith("Corridors"))
                .findFirst().orElseThrow();
        assertTrue(corridors.note().contains("secondary and tertiary roads"));
        assertEquals(List.of("Road", "Road and railway"), corridors.entries().stream().map(LegendEntry::text).toList());

        MapRenderer r = new MapRenderer(scene, 1600);
        BufferedImage img = r.render();
        Point a = SyntheticRelease.GRID.center(SyntheticRelease.CENTER);
        Point b = SyntheticRelease.GRID.center(east);
        double[] mid = r.toPixel((a.x() + b.x()) / 2, (a.y() + b.y()) / 2);
        assertEquals(0xffffff, img.getRGB((int) mid[0], (int) mid[1]) & 0xffffff, "white road core between centres");
    }

    @Test
    void fogStaysDarkerThanOutsideAndTheBackground() {
        for (int rgb : new int[] {0xffffff, 0xe6dd8c, 0x74c7ec, 0x000000, 0x8a6a55}) {
            var f = Palettes.fog(new java.awt.Color(rgb));
            int max = Math.max(f.getRed(), Math.max(f.getGreen(), f.getBlue()));
            assertTrue(max <= 233 && max < Palettes.OUTSIDE.getRed(), Integer.toHexString(rgb));
            assertTrue(Math.min(f.getRed(), Math.min(f.getGreen(), f.getBlue())) >= 80, Integer.toHexString(rgb));
        }
        // reference values of docs/map-palettes.md
        Map<Integer, String> reference = Map.of(0xff0000, "#a36e6e", 0x5e8c61, "#939d94", 0x7a6e7d, "#979497",
                0xe6dd8c, "#d4d2c1");
        reference.forEach((in, out) -> assertEquals(out,
                "#%06x".formatted(Palettes.fog(new java.awt.Color(in)).getRGB() & 0xffffff)));
    }
}
