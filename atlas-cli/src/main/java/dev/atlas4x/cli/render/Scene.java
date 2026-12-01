package dev.atlas4x.cli.render;

import dev.atlas4x.cli.release.LakeShape;
import dev.atlas4x.cli.release.Model.LineLayer;
import dev.atlas4x.core.grid.Hex;
import dev.atlas4x.core.grid.Point;
import java.awt.Color;
import java.util.List;

/**
 * Everything {@link MapRenderer} draws, independent of where it came from (a lens of one release or a diff of two).
 *
 * @param title    first title line
 * @param subtitle second title line (small)
 * @param bbox     map extent {@code [minX, minY, maxX, maxY]} in EPSG:3035 metres
 * @param tiles    tile fills, drawn in list order
 * @param lines    line layers, drawn in list order on top of the tiles
 * @param edges    corridor edges between tile centres, drawn on top of the lines
 * @param labels   place labels in priority order (earlier wins on overlap)
 * @param selected tile to outline, or null
 * @param legend   legend sections
 * @param footer   small text lines at the bottom of the legend panel (sources, grid)
 * @param area     framed admin unit to outline, or null
 * @param lakes    optional lake geometry
 */
public record Scene(String title, String subtitle, double[] bbox, List<SceneTile> tiles, List<SceneLines> lines,
        List<SceneEdge> edges, List<PlaceLabel> labels, Hex selected, List<LegendSection> legend, List<String> footer,
        AreaFrame area, List<LakeShape> lakes) {

    public Scene(String title, String subtitle, double[] bbox, List<SceneTile> tiles, List<SceneLines> lines,
            List<SceneEdge> edges, List<PlaceLabel> labels, Hex selected, List<LegendSection> legend,
            List<String> footer, AreaFrame area) {
        this(title, subtitle, bbox, tiles, lines, edges, labels, selected, legend, footer, area, List.of());
    }

    public Scene(String title, String subtitle, double[] bbox, List<SceneTile> tiles, List<SceneLines> lines,
            List<SceneEdge> edges, List<PlaceLabel> labels, Hex selected, List<LegendSection> legend,
            List<String> footer) {
        this(title, subtitle, bbox, tiles, lines, edges, labels, selected, legend, footer, null);
    }

    /** A scene without corridor edges. */
    public Scene(String title, String subtitle, double[] bbox, List<SceneTile> tiles, List<SceneLines> lines,
            List<PlaceLabel> labels, Hex selected, List<LegendSection> legend, List<String> footer) {
        this(title, subtitle, bbox, tiles, lines, List.of(), labels, selected, legend, footer);
    }

    /** Hatching of a tile fill. */
    public enum Hatch { NONE, FORWARD, BACKWARD, CROSS }

    /** How one tile is filled. */
    public record Fill(Color color, Hatch hatch, Color hatchColor) {

        public static Fill solid(Color c) {
            return new Fill(c, Hatch.NONE, null);
        }
    }

    /**
     * A tile and its fill; corridors and line layers other than country borders fade over {@code fog} tiles. Labels
     * avoid covering {@code water} tiles when another side is free.
     */
    public record SceneTile(Hex hex, Fill fill, boolean fog, boolean water) {

        public SceneTile(Hex hex, Fill fill, boolean fog) {
            this(hex, fill, fog, false);
        }

        public SceneTile(Hex hex, Fill fill) {
            this(hex, fill, false);
        }
    }

    /** Stroke of a line layer: width in px at scale 1 for class 1; dash pattern or null. */
    public record LineStyle(Color color, double width, float[] dash, List<RoadPaint> roads) {

        public LineStyle(Color color, double width, float[] dash) {
            this(color, width, dash, List.of());
        }

        /** Width for a feature class (1 = most important). */
        public static int clampClass(int lineClass) {
            return Math.max(1, Math.min(3, lineClass));
        }

        public double widthFor(int lineClass) {
            if (lineClass <= 1) {
                return width;
            }
            return lineClass == 2 ? width * 0.7 : width * 0.45;
        }
    }

    /** Transport stroke widths in hex units and nominal pixels. Add casing width to the core. */
    public record RoadPaint(Color color, double width, double min, double max, Color casing, double casingWidth) {
        double core(double hexPx) {
            return Math.clamp(width * hexPx, min, max);
        }
    }

    public record SceneLines(LineLayer layer, LineStyle style) {
        boolean fadesOverFog() {
            return !"borders-country".equals(layer.layer());
        }
    }

    /**
     * A place label; {@code tier} 1 (largest type) to 6 (smallest), see {@link LabelPriority}. {@code regionWinner}
     * and {@code districtWinner} mark the most populous municipality of its first- and second-level unit;
     * {@code inArea} is false for labels outside the framed admin area.
     */
    public record PlaceLabel(String text, Point at, int tier, boolean regionWinner, boolean districtWinner,
            boolean inArea, boolean overview) {

        public PlaceLabel(String text, Point at, int tier) {
            this(text, at, tier, false, false, true, tier < 5);
        }

        public PlaceLabel(String text, Point at) {
            this(text, at, 6);
        }
    }

    /**
     * The framed admin unit of a regional view: its name and the tiles assigned to it (largest area share). The
     * renderer outlines these tiles and lightens the others.
     */
    public record AreaFrame(String name, List<Hex> tiles) {
    }

    /** Legend sample of the {@link AreaFrame} outline. */
    public record AreaSymbol() implements Symbol {
    }

    /** Legend sample of the lightened tiles outside the {@link AreaFrame}. */
    public record OutsideAreaSymbol(Color fill) implements Symbol {
    }

    /** Legend sample of a label dot. */
    public record DotSymbol() implements Symbol {
    }

    /** Kind of a corridor edge (release format: {@code road}, {@code rail}, {@code road+rail}). */
    public enum EdgeKind {
        ROAD("road"), RAIL("rail"), ROAD_RAIL("road+rail");

        private final String code;

        EdgeKind(String code) {
            this.code = code;
        }

        public String code() {
            return code;
        }

        /** The kind for a release code, or null when unknown. */
        public static EdgeKind of(String code) {
            for (EdgeKind k : values()) {
                if (k.code.equals(code)) {
                    return k;
                }
            }
            return null;
        }
    }

    /**
     * One corridor edge, drawn as a segment from the centre of one tile to the centre of its neighbour.
     * {@code keyEdge}: the edge touches an impassable tile, so the corridor is what makes it passable (drawn strong);
     * other corridors join two passable tiles (drawn thin).
     */
    public record SceneEdge(Point from, Point to, EdgeKind kind, boolean keyEdge) {
    }

    /** A thin corridor between two passable tiles (any kind). */
    public record MinorEdgeSymbol() implements Symbol {
    }

    /** A legend symbol: a tile fill swatch, a line sample, the selection outline, or nothing (text only). */
    public sealed interface Symbol permits FillSymbol, LineSymbol, EdgeSymbol, MinorEdgeSymbol, SelectSymbol,
            GradientSymbol, NoSymbol, AreaSymbol, OutsideAreaSymbol, DotSymbol {
    }

    /** A corridor edge sample. */
    public record EdgeSymbol(EdgeKind kind) implements Symbol {
    }

    public record FillSymbol(Fill fill) implements Symbol {
    }

    /** A line sample in the width of {@code lineClass}. */
    public record LineSymbol(LineStyle style, int lineClass) implements Symbol {

        public LineSymbol(LineStyle style) {
            this(style, 1);
        }
    }

    public record SelectSymbol() implements Symbol {
    }

    /** A continuous colour bar with colour stops at the given fractions. */
    public record GradientSymbol(List<Color> colors, List<Float> fractions) implements Symbol {
    }

    public record NoSymbol() implements Symbol {
    }

    /** A legend row; {@code count} (or null) is right-aligned in the legend column. */
    public record LegendEntry(Symbol symbol, String text, String count) {

        public LegendEntry(Symbol symbol, String text) {
            this(symbol, text, null);
        }
    }

    /** A legend section; {@code note} (or null) is a small muted line under the heading. */
    public record LegendSection(String heading, String note, List<LegendEntry> entries, String mixedCorridorNote) {

        public LegendSection(String heading, String note, List<LegendEntry> entries) {
            this(heading, note, entries, null);
        }

        public LegendSection(String heading, List<LegendEntry> entries) {
            this(heading, null, entries);
        }
    }
}
