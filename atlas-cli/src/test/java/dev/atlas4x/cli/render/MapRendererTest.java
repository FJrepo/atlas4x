package dev.atlas4x.cli.render;

import static org.junit.jupiter.api.Assertions.assertArrayEquals;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import dev.atlas4x.cli.release.Model.LineFeature;
import dev.atlas4x.cli.release.Model.LineLayer;
import dev.atlas4x.cli.release.Release;
import dev.atlas4x.cli.release.ReleaseReader;
import dev.atlas4x.cli.release.SyntheticRelease;
import dev.atlas4x.core.grid.Hex;
import dev.atlas4x.core.grid.Point;
import java.awt.Color;
import java.awt.Graphics2D;
import java.awt.geom.Rectangle2D;
import java.awt.image.BufferedImage;
import java.io.ByteArrayInputStream;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import javax.imageio.ImageIO;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

class MapRendererTest {

    @Test
    void onlyNamedMainRiverReachesGetWider() {
        assertEquals(2, MapRenderer.riverWidthFactor("Donau / Dunaj"));
        assertEquals(1.35, MapRenderer.riverWidthFactor("Drau - Drava"));
        assertEquals(1, MapRenderer.riverWidthFactor("Donaukanal"));
        assertEquals(1, MapRenderer.riverWidthFactor(null));
    }

    @Test
    void exportedRiverInkUsesTheNamedWidthOnSameClassReaches() {
        var tiles = List.of(new Scene.SceneTile(new Hex(0, 0), Scene.Fill.solid(Color.BLACK)));
        var layer = new LineLayer("rivers", List.of(
                new LineFeature("Donau", 1, new double[] {-1200, 1200, 1200, 1200}),
                new LineFeature("Inn", 1, new double[] {-1200, 0, 1200, 0}),
                new LineFeature("Bach", 1, new double[] {-1200, -1200, 1200, -1200})));
        var style = SceneSupport.lineStyle("rivers");
        var renderer = new MapRenderer(new Scene("Map", "", new double[] {-3000, -3000, 3000, 3000},
                tiles, List.of(new Scene.SceneLines(layer, style)), List.of(), null, List.of(), List.of()), 1600);
        var image = renderer.render();
        // Integrate the blue channel across each stroke, including its anti-aliased edges.
        var ink = new ArrayList<Integer>();
        for (int centre : List.of(1200, 0, -1200)) {
            double[] point = renderer.toPixel(0, centre);
            int sum = 0;
            for (int offset = -9; offset <= 9; offset++) {
                sum += image.getRGB((int) point[0], (int) point[1] + offset) & 255;
            }
            ink.add(sum);
        }
        assertEquals(2, (double) ink.get(0) / ink.get(2), 0.12);
        assertEquals(1.35, (double) ink.get(1) / ink.get(2), 0.12);
    }

    @TempDir
    Path tmp;

    private static LensScene.Options plain(String lang) {
        return new LensScene.Options(lang, null, false, List.of(), null);
    }

    @Test
    void categoricalTileCentreHasItsCategoryColour() throws Exception {
        Release rel = ReleaseReader.read(SyntheticRelease.write(tmp.resolve("rel")));
        MapRenderer r = new MapRenderer(LensScene.build(rel, rel.lens("terrain"), plain("en")), 1000);
        BufferedImage img = r.render();
        for (int i = 0; i < rel.tileCount(); i++) {
            Hex h = rel.hex(i);
            if (rel.fog(i) || h.equals(SyntheticRelease.NULL_COUNTRY)) {
                continue;
            }
            int expected = Integer.parseInt(SyntheticRelease.TERRAIN_COLORS.get(SyntheticRelease.terrain(h)).substring(1), 16);
            Point c = SyntheticRelease.GRID.center(h);
            double[] px = r.toPixel(c.x(), c.y());
            assertEquals(expected, img.getRGB((int) px[0], (int) px[1]) & 0xffffff, "tile " + h);
        }
        // a fog tile is desaturated, so it differs from its category colour
        Hex fog = SyntheticRelease.EXTRA_EAST;
        Point c = SyntheticRelease.GRID.center(fog);
        double[] px = r.toPixel(c.x(), c.y());
        int cat = Integer.parseInt(SyntheticRelease.TERRAIN_COLORS.get(SyntheticRelease.terrain(fog)).substring(1), 16);
        int expectedFog = Palettes.fog(new java.awt.Color(cat)).getRGB() & 0xffffff;
        assertEquals(expectedFog, img.getRGB((int) px[0], (int) px[1]) & 0xffffff);
    }

    @Test
    void renderIsDeterministicAndHasTheExpectedSize() throws Exception {
        Path dir = SyntheticRelease.write(tmp.resolve("rel"));
        LensScene.Options o = new LensScene.Options("de", null, true, List.of("rivers", "borders-country"),
                SyntheticRelease.CENTER);
        Release r1 = ReleaseReader.read(dir);
        Release r2 = ReleaseReader.read(dir);
        MapRenderer m1 = new MapRenderer(LensScene.build(r1, r1.lens("population"), o), 1200);
        byte[] a = m1.renderPng();
        byte[] b = new MapRenderer(LensScene.build(r2, r2.lens("population"), o), 1200).renderPng();
        assertArrayEquals(a, b);
        BufferedImage img = ImageIO.read(new ByteArrayInputStream(a));
        assertEquals(1200, img.getWidth());
        assertEquals(m1.layout().height(), img.getHeight());
        assertTrue(img.getHeight() > 400, "height " + img.getHeight());
        // no time chunk in the PNG
        assertTrue(!new String(a, java.nio.charset.StandardCharsets.ISO_8859_1).contains("tIME"));
    }

    @Test
    void everyLensRenders() throws Exception {
        Release rel = ReleaseReader.read(SyntheticRelease.write(tmp.resolve("rel")));
        for (var lens : rel.lenses()) {
            for (String lang : List.of("de", "en")) {
                MapRenderer r = new MapRenderer(LensScene.build(rel, lens, new LensScene.Options(lang, null, true,
                        List.of("borders-municipality", "rivers", "roads-major", "rail", "borders-country"),
                        SyntheticRelease.CENTER)), 800);
                assertEquals(800, r.render().getWidth(), lens.id());
            }
        }
    }

    @Test
    void everyTextLineFitsItsColumnIncludingLongLegendWordsAndDois() {
        String doi = "https://doi.org/10.2905/JRC-"
                + "EXTREMELY-LONG-IDENTIFIER.WITH-MULTIPLE-SEPARATORS/".repeat(4);
        String unbroken = "m".repeat(240);
        var legend = new Scene.LegendSection(unbroken, List.of(
                new Scene.LegendEntry(new Scene.FillSymbol(Scene.Fill.solid(Color.GREEN)), unbroken),
                new Scene.LegendEntry(new Scene.GradientSymbol(List.of(Color.BLUE, Color.RED), List.of(0f, 1f)), doi)));
        var scene = new Scene(unbroken, doi, new double[] {0, 0, 50000, 50000}, List.of(), List.of(), List.of(),
                null, List.of(legend), List.of("Source " + doi));

        for (int width : List.of(MapRenderer.MIN_WIDTH, 1600)) {
            var renderer = new MapRenderer(scene, width);
            BufferedImage image = renderer.render();
            Graphics2D g = image.createGraphics();
            try {
                MapRenderer.hints(g);
                var lines = renderer.textLines(g);
                for (var line : lines) {
                    var fm = g.getFontMetrics(line.font());
                    assertTrue(fm.stringWidth(line.text()) <= line.columnWidth(), line.toString());
                    assertTrue(line.x() >= 0 && line.x() + line.columnWidth() <= width, line.toString());
                    assertTrue(line.baseline() - fm.getAscent() >= 0
                            && line.baseline() + fm.getDescent() <= image.getHeight(), line.toString());
                }
                String panelText = String.join("", lines.stream().filter(l -> l.x() >= renderer.layout().panelX())
                        .map(MapRenderer.TextLine::text).toList()).replace(" ", "");
                assertEquals(unbroken + unbroken + doi + "Source" + doi, panelText);
                assertTrue(lines.stream().anyMatch(l -> l.text().startsWith("https://doi.") && !l.text().equals(doi)));
            } finally {
                g.dispose();
            }
        }
    }

    @Test
    void labelBoxesAvoidReservedBoxesAndOtherLabels() {
        double[] bbox = {0, 0, 50000, 50000};
        var empty = new Scene("Title", "Subtitle", bbox, List.of(), List.of(), List.of(),
                null, List.of(new Scene.LegendSection("Legend", List.of())), List.of());
        var renderer = new MapRenderer(empty, 1000);
        Graphics2D g = renderer.render().createGraphics();
        try {
            MapRenderer.hints(g);
            var layout = renderer.layout();
            var boxes = renderer.reservedBoxes(g);
            var labels = new ArrayList<Scene.PlaceLabel>();
            for (Rectangle2D box : boxes) {
                labels.add(new Scene.PlaceLabel("Obscured", new Point(
                        (box.getMinX() + 2 - layout.mapX()) / layout.pxPerMetre(),
                        bbox[3] - (box.getCenterY() - layout.mapY()) / layout.pxPerMetre())));
            }
            labels.add(new Scene.PlaceLabel("Visible", new Point(25000, 25000)));
            labels.add(new Scene.PlaceLabel("Collision", new Point(25000, 25000)));
            var scene = new Scene(empty.title(), empty.subtitle(), bbox, empty.tiles(), empty.lines(),
                    labels, null, empty.legend(), empty.footer());
            var placed = new MapRenderer(scene, 1000).placeLabels(g);
            assertEquals(1, placed.size());
            var box = placed.getFirst().box();
            assertTrue(box.contains(renderer.toPixel(25000, 25000)[0], renderer.toPixel(25000, 25000)[1]));
            for (Rectangle2D reserved : boxes) {
                assertFalse(box.intersects(reserved));
            }
        } finally {
            g.dispose();
        }
    }

    @Test
    void labelsAvoidTheAnchorRowAndChooseTheSideWithoutLinework() {
        var scene = new Scene("Map", "", new double[] {0, 0, 50000, 50000}, List.of(), List.of(),
                List.of(new Scene.PlaceLabel("Innsbruck", new Point(25000, 25000), 1)), null, List.of(), List.of());
        var renderer = new MapRenderer(scene, 1600);
        var l = renderer.layout();
        var lines = new BufferedImage(l.mapW(), l.mapH(), BufferedImage.TYPE_INT_ARGB);
        double[] anchor = renderer.toPixel(25000, 25000);
        Graphics2D lineGraphics = lines.createGraphics();
        lineGraphics.setColor(Color.BLACK);
        lineGraphics.fillRect(0, 0, l.mapW(), (int) (anchor[1] - l.mapY()) + 1);
        lineGraphics.dispose();
        Graphics2D g = renderer.render().createGraphics();
        try {
            var above = renderer.placeLabels(g).getFirst();
            var below = renderer.placeLabels(g, lines, null).getFirst();
            assertTrue(above.text().getBounds2D().getMaxY() < anchor[1]);
            assertTrue(below.text().getBounds2D().getMinY() > anchor[1]);
            assertEquals(anchor[0], below.dot().getBounds2D().getCenterX());
            assertEquals(anchor[1], below.dot().getBounds2D().getCenterY());
            assertTrue(below.clearLinework(), "large labels clear terrain and corridor linework behind their glyphs");
        } finally {
            g.dispose();
        }
    }

    @Test
    void linesNeverDropALabelTheyOnlyChooseItsSide() {
        var scene = new Scene("Map", "", new double[] {0, 0, 50000, 50000}, List.of(), List.of(),
                List.of(new Scene.PlaceLabel("Kitzbühel", new Point(25000, 25000), 6),
                        new Scene.PlaceLabel("Reutte", new Point(10000, 10000), 6)), null, List.of(), List.of());
        var renderer = new MapRenderer(scene, 1600);
        var l = renderer.layout();
        var full = new BufferedImage(l.mapW(), l.mapH(), BufferedImage.TYPE_INT_ARGB);
        Graphics2D lineGraphics = full.createGraphics();
        lineGraphics.setColor(Color.BLACK);
        lineGraphics.fillRect(0, 0, l.mapW(), l.mapH());
        lineGraphics.dispose();
        Graphics2D g = renderer.render().createGraphics();
        try {
            var withLines = renderer.placeLabels(g, full, null);
            var withBorders = renderer.placeLabels(g, null, full);
            assertEquals(List.of("Kitzbühel", "Reutte"), withLines.stream().map(MapRenderer.PlacedLabel::name).toList());
            assertEquals(List.of("Kitzbühel", "Reutte"), withBorders.stream().map(MapRenderer.PlacedLabel::name).toList());
            assertFalse(withLines.getFirst().clearLinework(), "small labels keep the lines and rely on their halo");
        } finally {
            g.dispose();
        }
    }

    @Test
    void regionalViewsPlaceDistrictWinnersBeforeLargerTowns() {
        for (boolean regional : new boolean[] {false, true}) {
            double size = regional ? 50000 : 2_000_000;
            Point at = new Point(size / 2, size / 4);
            var labels = List.of(new Scene.PlaceLabel("Larger", at, 2, false, false, true, true),
                    new Scene.PlaceLabel("Winner", at, 2, false, true, true, true));
            var scene = new Scene("Map", "", new double[] {0, 0, size, size / 2}, List.of(), List.of(), List.of(),
                    labels, null, List.of(), List.of(), null);
            var renderer = new MapRenderer(scene, 1600);
            assertEquals(regional, renderer.hexPx() >= MapRenderer.REGIONAL_MIN_HEX_PX);
            renderer.render();
            assertEquals(List.of(regional ? "Winner" : "Larger"),
                    renderer.placedLabels().stream().map(MapRenderer.PlacedLabel::name).toList());
        }
    }

    @Test
    void labelsDoNotStackOrTouch() {
        var labels = new ArrayList<Scene.PlaceLabel>();
        for (int i = 0; i < 40; i++) {
            labels.add(new Scene.PlaceLabel("Place " + i, new Point(20000 + (i % 8) * 1500, 20000 + (i / 8) * 900), 6));
        }
        var scene = new Scene("Map", "", new double[] {0, 0, 50000, 50000}, List.of(), List.of(), labels, null,
                List.of(), List.of());
        var renderer = new MapRenderer(scene, 1600);
        renderer.render();
        var placed = renderer.placedLabels();
        assertTrue(placed.size() > 1);
        double sep = MapRenderer.LABEL_SEPARATION * renderer.layout().s();
        for (int i = 0; i < placed.size(); i++) {
            for (int j = i + 1; j < placed.size(); j++) {
                Rectangle2D a = placed.get(i).textArea();
                Rectangle2D b = placed.get(j).textArea();
                var spaced = new Rectangle2D.Double(a.getX() - sep, a.getY() - sep, a.getWidth() + 2 * sep,
                        a.getHeight() + 2 * sep);
                assertFalse(spaced.intersects(b), placed.get(i).name() + " touches " + placed.get(j).name());
                assertFalse(spaced.intersects(placed.get(j).dotArea()));
                if (a.getMinY() < b.getMaxY() && a.getMaxY() > b.getMinY()) {
                    double horizontalGap = Math.max(a.getMinX() - b.getMaxX(), b.getMinX() - a.getMaxX());
                    assertTrue(horizontalGap >= 6 * renderer.layout().s(),
                            placed.get(i).name() + " runs into " + placed.get(j).name());
                }
            }
        }
    }

    @Test
    void areaOutlineFollowsTheOuterTileEdgesAndLightensTheRest() {
        Hex a = SyntheticRelease.CENTER;
        Hex b = a.neighbour(dev.atlas4x.core.grid.Direction.E);
        Hex outside = b.neighbour(dev.atlas4x.core.grid.Direction.E);
        Color fill = new Color(0x3b7a3b);
        var tiles = List.of(new Scene.SceneTile(a, Scene.Fill.solid(fill)), new Scene.SceneTile(b, Scene.Fill.solid(fill)),
                new Scene.SceneTile(outside, Scene.Fill.solid(fill)));
        var grid = SyntheticRelease.GRID;
        double[] bbox = SceneSupport.extent(List.of(a, b, outside));
        for (List<Hex> area : List.of(List.of(a), List.of(a, b))) {
            var scene = new Scene("Map", "", bbox, tiles, List.of(), List.of(), List.of(), null, List.of(), List.of(),
                    new Scene.AreaFrame("Area", area));
            var renderer = new MapRenderer(scene, 1200);
            assertEquals(area.size() == 1 ? 6 : 10, renderer.areaBoundary().size(), "shared edges are not outlined");
            var image = renderer.render();
            Point c = grid.center(outside);
            assertNotEquals(fill.getRGB(), pixel(renderer, image, c.x(), c.y()), "tiles outside the area are lightened");
            Point inside = grid.center(a);
            assertEquals(fill.getRGB(), pixel(renderer, image, inside.x(), inside.y()));
        }
    }

    @Test
    void countryBordersStaySolidAcrossFogWhileRailFades() {
        var tiles = List.of(new Scene.SceneTile(new Hex(0, 0), Scene.Fill.solid(Color.WHITE)),
                new Scene.SceneTile(new Hex(1, 0), Scene.Fill.solid(Color.WHITE), true));
        var lines = List.of(testLine("borders-country", 0, Color.BLACK), testLine("rail", 1000, Color.RED));
        var renderer = new MapRenderer(new Scene("Map", "", new double[] {-2500, -3000, 7500, 3000}, tiles,
                lines, List.of(), null, List.of(), List.of()), 800);
        var image = renderer.render();
        assertEquals(Color.BLACK.getRGB(), pixel(renderer, image, 1000, 0));
        assertEquals(Color.BLACK.getRGB(), pixel(renderer, image, 4500, 0));
        assertEquals(Color.RED.getRGB(), pixel(renderer, image, 1000, 1000));
        assertEquals(new Color(255, 140, 140).getRGB(), pixel(renderer, image, 4500, 1000));
    }

    @Test
    void roadClassesUseDistinctCasedHighwayStylesAtOverviewScale() {
        Color background = new Color(0x28632e);
        var tiles = List.of(new Scene.SceneTile(new Hex(0, 0), Scene.Fill.solid(background)));
        var layer = new LineLayer("roads-major", List.of(
                new LineFeature("A1", 1, new double[] {-1700, 1600, 1700, 1600}),
                new LineFeature("S6", 2, new double[] {-1700, 0, 1700, 0}),
                new LineFeature("B1", 3, new double[] {-1700, -1600, 1700, -1600})));
        var style = SceneSupport.roadStyle(false);
        assertEquals(new Color(0xffe2ac), style.roads().get(0).color());
        assertEquals(new Color(0xe2af72), style.roads().get(1).color());
        assertEquals(new Color(0xe6c477), style.roads().get(2).color());
        assertEquals(2, style.roads().get(0).core(15));
        assertEquals(1.45, style.roads().get(1).core(15));
        assertEquals(0.5, style.roads().get(2).core(15));
        var renderer = new MapRenderer(new Scene("Map", "", new double[] {-4000, -4000, 400000, 4000},
                tiles, List.of(new Scene.SceneLines(layer, style)), List.of(), null, List.of(), List.of()), 1600);
        var image = renderer.render();
        int motorway = pixel(renderer, image, 0, 1600);
        int trunk = pixel(renderer, image, 0, 0);
        int primary = pixel(renderer, image, 0, -1600);
        assertNotEquals(motorway, trunk);
        assertNotEquals(trunk, primary);
        assertNotEquals(background.getRGB(), primary);
        var centre = renderer.toPixel(0, 1600);
        var casing = new Color(image.getRGB((int) centre[0], (int) centre[1] - 1));
        assertTrue(casing.getGreen() < new Color(motorway).getGreen(), "dark casing around the warm core");
    }

    @Test
    void minorCorridorAndItsSwatchAppearOnlyAtLargerHexSizes() {
        var tiles = List.of(new Scene.SceneTile(new Hex(0, 0), Scene.Fill.solid(Color.BLACK)),
                new Scene.SceneTile(new Hex(1, 0), Scene.Fill.solid(Color.BLACK)),
                new Scene.SceneTile(new Hex(2, 0), Scene.Fill.solid(Color.BLACK)));
        var minor = new Scene.SceneEdge(new Point(0, 0), new Point(5000, 0), Scene.EdgeKind.ROAD, false);
        var key = new Scene.SceneEdge(new Point(5000, 0), new Point(10000, 0), Scene.EdgeKind.ROAD, true);
        var legend = new Scene.LegendSection("Corridors", "Road corridors can follow tertiary roads.", List.of(
                new Scene.LegendEntry(new Scene.MinorEdgeSymbol(), "Thin corridor"),
                new Scene.LegendEntry(new Scene.EdgeSymbol(Scene.EdgeKind.ROAD), "Key corridor")), "Bold corridors bridge impassable edges.");
        for (boolean largeTiles : new boolean[] {false, true}) {
            double right = largeTiles ? 20000 : 300000;
            var renderer = new MapRenderer(new Scene("Map", "", new double[] {-2500, -5000, right, 5000}, tiles,
                    List.of(), List.of(minor, key), List.of(), null, List.of(legend), List.of()), 800);
            var image = renderer.render();
            assertEquals(largeTiles, renderer.hexPx() >= MapRenderer.MINOR_EDGE_MIN_HEX_PX);
            assertEquals(largeTiles, pixel(renderer, image, 1600, 0) != Color.BLACK.getRGB());
            assertNotEquals(Color.BLACK.getRGB(), pixel(renderer, image, 6600, 0));
            Graphics2D g = image.createGraphics();
            try {
                var text = renderer.textLines(g).stream().map(MapRenderer.TextLine::text).toList();
                assertEquals(largeTiles, text.contains("Thin corridor"));
                assertTrue(text.contains("Key corridor"));
                assertEquals(largeTiles, text.stream().anyMatch(line -> line.contains("Bold corridors")));
            } finally {
                g.dispose();
            }
        }
    }

    private static Scene.SceneLines testLine(String layer, double y, Color color) {
        return new Scene.SceneLines(new LineLayer(layer, List.of(new LineFeature(null, 1,
                new double[] {0, y, 5000, y}))), new Scene.LineStyle(color, 8, null));
    }

    private static int pixel(MapRenderer renderer, BufferedImage image, double x, double y) {
        double[] point = renderer.toPixel(x, y);
        return image.getRGB((int) point[0], (int) point[1]);
    }

    @Test
    void sequentialClassesFollowTheBreaks() {
        double[] breaks = {0, 50, 200, 1000};
        assertEquals(0, LensScene.classOf(-5, breaks));
        assertEquals(0, LensScene.classOf(0, breaks));
        assertEquals(0, LensScene.classOf(49.9, breaks));
        assertEquals(1, LensScene.classOf(50, breaks));
        assertEquals(3, LensScene.classOf(1e9, breaks));
        assertArrayEquals(new double[] {1, 3, 5}, LensScene.deriveBreaks(new double[] {1, 3, 5, 0},
                new boolean[] {true, true, true, false}, true));
        // Shared reference vector from docs/map-palettes.md and palette.spec.ts.
        int[] population = {0x472d7b, 0x355f8c, 0x238b8c, 0x33b37a, 0x8dd444, 0xfde725};
        for (int i = 0; i < population.length; i++) {
            assertEquals(new Color(population[i]), Palettes.sequentialClass("pop.total", i, population.length));
        }
        assertEquals(new Color(0xbf940b), Palettes.sequentialClass("gdp.total", 3, 6));
        assertEquals(new Color(0x664734), Palettes.sequentialClass("unemployment.ams", 1, 6));
    }

    @Test
    void austrianPopulationBandsMatchTheWebPalette() {
        double[] published = {0, 93, 490, 1_000, 1_800, 3_400};
        double[] breaks = Palettes.mapClassBreaks("pop.total", published);
        assertArrayEquals(new double[] {0, 93, 490, 1_000, 1_800, 3_400, 10_000, 120_000}, breaks);
        assertEquals(5, LensScene.classOf(9_999.9, breaks));
        assertEquals(6, LensScene.classOf(10_000, breaks));
        assertEquals(6, LensScene.classOf(119_999.9, breaks));
        assertEquals(7, LensScene.classOf(120_000, breaks));
        int[] colors = {0x472d7b, 0x3b528b, 0x2c728e, 0x21918c, 0x28ae80, 0x5ec962, 0xaddc30, 0xfde725};
        for (int i = 0; i < colors.length; i++) {
            assertEquals(new Color(colors[i]), Palettes.sequentialClass("pop.total", i, colors.length));
        }
        assertArrayEquals(published, Palettes.mapClassBreaks("workplace.total", published));
    }

    @Test
    void niceScaleBarLengths() {
        assertEquals(10000, MapRenderer.niceLength(12345));
        assertEquals(5000, MapRenderer.niceLength(9999));
        assertEquals(2000, MapRenderer.niceLength(2000));
        assertEquals("10 km", MapRenderer.formatDistance(10000));
        assertEquals("500 m", MapRenderer.formatDistance(500));
    }

    @Test
    void diffSummaryCountsChanges() throws Exception {
        Path a = SyntheticRelease.write(tmp.resolve("a"));
        Hex inc = SyntheticRelease.baseHexes().get(12);
        Hex dec = SyntheticRelease.baseHexes().get(10);
        Path b = SyntheticRelease.write(tmp.resolve("b"), new SyntheticRelease.Variant("synthetic-b", true, true,
                Map.of(inc, SyntheticRelease.pop(inc) + 500, dec, SyntheticRelease.pop(dec) - 120)));
        DiffScene.Summary s = DiffScene.build(ReleaseReader.read(a), ReleaseReader.read(b), "pop.total", false, "en",
                null).summary();
        assertEquals(20, s.tilesA());
        assertEquals(20, s.tilesB());
        assertEquals(19, s.common());
        assertEquals(1, s.onlyA());
        assertEquals(1, s.onlyB());
        assertEquals(2, s.changed());
        assertEquals(3, s.noValue());
        assertEquals(14, s.unchanged());
        assertEquals(inc, s.maxIncrease().hex());
        assertEquals(500, s.maxIncrease().delta());
        assertEquals(dec, s.maxDecrease().hex());
        assertEquals(-120, s.maxDecrease().delta());

        DiffScene.Summary rel = DiffScene.build(ReleaseReader.read(a), ReleaseReader.read(b), "pop.total", true, "en",
                null).summary();
        assertEquals(500 / 8640.0, rel.maxIncrease().delta(), 1e-12);
        assertEquals(-120 / 6000.0, rel.maxDecrease().delta(), 1e-12);

        DiffScene.Summary cat = DiffScene.build(ReleaseReader.read(a), ReleaseReader.read(b), "terrain.class", false,
                "en", null).summary();
        assertEquals(0, cat.changed());
        assertEquals(19, cat.unchanged());
    }
}
