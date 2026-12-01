package dev.atlas4x.cli.render;

import dev.atlas4x.cli.release.LakeShape;
import dev.atlas4x.cli.release.Model.LineFeature;
import dev.atlas4x.cli.render.Scene.EdgeKind;
import dev.atlas4x.cli.render.Scene.EdgeSymbol;
import dev.atlas4x.cli.render.Scene.MinorEdgeSymbol;
import dev.atlas4x.cli.render.Scene.Fill;
import dev.atlas4x.cli.render.Scene.FillSymbol;
import dev.atlas4x.cli.render.Scene.GradientSymbol;
import dev.atlas4x.cli.render.Scene.Hatch;
import dev.atlas4x.cli.render.Scene.LegendEntry;
import dev.atlas4x.cli.render.Scene.LegendSection;
import dev.atlas4x.cli.render.Scene.LineStyle;
import dev.atlas4x.cli.render.Scene.LineSymbol;
import dev.atlas4x.cli.render.Scene.PlaceLabel;
import dev.atlas4x.cli.render.Scene.RoadPaint;
import dev.atlas4x.cli.render.Scene.SceneEdge;
import dev.atlas4x.cli.render.Scene.SceneLines;
import dev.atlas4x.cli.render.Scene.SceneTile;
import dev.atlas4x.cli.render.Scene.SelectSymbol;
import dev.atlas4x.core.grid.Hex;
import dev.atlas4x.core.grid.HexGrid;
import dev.atlas4x.core.grid.Point;
import java.awt.AlphaComposite;
import java.awt.BasicStroke;
import java.awt.Color;
import java.awt.LinearGradientPaint;
import java.awt.Font;
import java.awt.FontMetrics;
import java.awt.Graphics2D;
import java.awt.RenderingHints;
import java.awt.Shape;
import java.awt.geom.AffineTransform;
import java.awt.geom.Ellipse2D;
import java.awt.geom.Line2D;
import java.awt.geom.Path2D;
import java.awt.geom.Rectangle2D;
import java.awt.image.BufferedImage;
import java.awt.image.DataBufferInt;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import javax.imageio.ImageIO;
import org.locationtech.jts.geom.CoordinateSequence;
import org.locationtech.jts.geom.Envelope;
import org.locationtech.jts.geom.Polygon;

/**
 * Draws a {@link Scene} with Java2D into an opaque RGB image: north up, title on top, map on the left, legend panel on
 * the right, scale bar (km) and grid-north arrow in a strip below the map (never over tiles). Lines and corridors are
 * clipped to the drawn tiles, labels stay inside the map frame. Output is deterministic for a given scene, width and
 * JVM font setup (no timestamps; the PNG writer adds no time chunk).
 */
public final class MapRenderer {

    static {
        System.setProperty("java.awt.headless", "true");
    }

    public static final int MIN_WIDTH = 400;
    public static final int MAX_WIDTH = 10000;
    /** The map is at most this many times as tall as the image is wide. */
    static final double MAX_ASPECT = 4.0;

    private final HexGrid grid = HexGrid.eu3035();
    private final Scene scene;
    private final Layout layout;
    private final List<SceneEdge> visibleEdges;
    private final List<RenderedLake> visibleLakes;
    private final LegendLayout legend;
    private final Font titleFont;
    private final Font subtitleFont;
    private final Font headingFont;
    private final Font textFont;
    private final Font smallFont;
    private final Font[] labelFonts;
    private final Font countFont;

    /** Small municipalities appear once tiles are at least this wide. */
    static final double REGIONAL_MIN_HEX_PX = 14;
    static final double MINOR_EDGE_MIN_HEX_PX = 24;
    static final Color LAKE_FILL = new Color(0x387f97);

    /** Geometry of the image; {@code pxPerMetre} maps EPSG:3035 metres to pixels. */
    public record Layout(double s, int width, int height, int margin, int titleH, int mapX, int mapY, int mapW,
            int mapH, int panelX, int panelW, double pxPerMetre, int stripY, int stripH) {
    }

    record TextLine(String text, Font font, Color color, double x, double baseline, double columnWidth) {
        void draw(Graphics2D g) {
            g.setFont(font);
            g.setColor(color);
            g.drawString(text, (float) x, (float) baseline);
        }
    }

    private record LegendMark(LegendEntry entry, double x, double y, double width, double height) {
    }

    private record LabelStyle(Font font, double radius) {
    }

    private record RenderedLake(LakeShape lake, Path2D shape) {
    }

    private record LegendLayout(List<TextLine> lines, List<LegendMark> marks, int height) {
    }

    /**
     * A placed label; {@code box} is the union of {@code textArea} and {@code dotArea}, the padded text and dot boxes
     * that later labels must not touch.
     */
    record PlacedLabel(String name, Shape dot, Shape text, Rectangle2D box, Rectangle2D textArea, Rectangle2D dotArea,
            Line2D leader, boolean clearLinework, Color ink) {
    }

    private static Rectangle2D inflate(Rectangle2D r, double d) {
        return new Rectangle2D.Double(r.getX() - d, r.getY() - d, r.getWidth() + 2 * d, r.getHeight() + 2 * d);
    }

    public MapRenderer(Scene scene, int width) {
        if (width < MIN_WIDTH || width > MAX_WIDTH) {
            throw new IllegalArgumentException("width must be in " + MIN_WIDTH + ".." + MAX_WIDTH + ": " + width);
        }
        double[] b = scene.bbox();
        if (!(b[2] > b[0]) || !(b[3] > b[1])) {
            throw new IllegalArgumentException("map extent is empty");
        }
        this.scene = scene;
        double s = Math.max(0.5, Math.min(3.0, width / 1600.0));
        titleFont = new Font(Font.SANS_SERIF, Font.BOLD, 1).deriveFont((float) (22 * s));
        subtitleFont = new Font(Font.SANS_SERIF, Font.PLAIN, 1).deriveFont((float) (13 * s));
        headingFont = new Font(Font.SANS_SERIF, Font.BOLD, 1).deriveFont((float) (14 * s));
        textFont = new Font(Font.SANS_SERIF, Font.PLAIN, 1).deriveFont((float) (12.5 * s));
        smallFont = new Font(Font.SANS_SERIF, Font.PLAIN, 1).deriveFont((float) (10.5 * s));
        countFont = new Font(Font.SANS_SERIF, Font.BOLD, 1).deriveFont((float) (12.5 * s));
        labelFonts = new Font[] {
            new Font(Font.SANS_SERIF, Font.BOLD, 1).deriveFont((float) (20 * s)),
            new Font(Font.SANS_SERIF, Font.BOLD, 1).deriveFont((float) (15 * s)),
            new Font(Font.SANS_SERIF, Font.BOLD, 1).deriveFont((float) (12.5 * s)),
            new Font(Font.SANS_SERIF, Font.PLAIN, 1).deriveFont((float) (12 * s)),
            new Font(Font.SANS_SERIF, Font.PLAIN, 1).deriveFont((float) (11.3 * s)),
            new Font(Font.SANS_SERIF, Font.PLAIN, 1).deriveFont((float) (10.5 * s))};

        int margin = (int) Math.round(16 * s);
        int titleH = (int) Math.round(70 * s);
        int panelW = (int) Math.round(300 * s);
        int mapX = margin;
        int mapY = titleH;
        int mapW = width - panelW - 3 * margin;
        double pxPerMetre = mapW / (b[2] - b[0]);
        double hexWidth = pxPerMetre * grid.spec().widthMeters();
        Rectangle2D view = new Rectangle2D.Double(b[0], b[1], b[2] - b[0], b[3] - b[1]);
        visibleEdges = scene.edges().stream()
                .filter(e -> e.keyEdge() || hexWidth >= MINOR_EDGE_MIN_HEX_PX)
                .filter(e -> view.intersectsLine(e.from().x(), e.from().y(), e.to().x(), e.to().y()))
                .toList();
        double mapHd = (b[3] - b[1]) * pxPerMetre;
        if (mapHd > MAX_ASPECT * width) {
            throw new IllegalArgumentException("map extent is too tall for its width (height/width > " + MAX_ASPECT + ")");
        }
        int mapH = (int) Math.round(mapHd);
        int panelX = mapX + mapW + margin;
        BufferedImage scratch = new BufferedImage(1, 1, BufferedImage.TYPE_INT_RGB);
        Graphics2D g = scratch.createGraphics();
        try {
            hints(g);
            legend = layoutLegend(g, panelX, mapY, panelW, s);
        } finally {
            g.dispose();
        }
        int stripY = mapY + mapH + (int) Math.round(8 * s);
        int stripH = (int) Math.round(44 * s);
        int height = Math.max(stripY + stripH, mapY + legend.height()) + margin;
        this.layout = new Layout(s, width, height, margin, titleH, mapX, mapY, mapW, mapH, panelX, panelW, pxPerMetre,
                stripY, stripH);
        Envelope viewport = new Envelope(b[0], b[2], b[1], b[3]);
        this.visibleLakes = scene.lakes().stream().sorted(Comparator.comparingDouble(LakeShape::areaKm2).reversed())
                .map(lake -> new RenderedLake(lake, lakePath(lake, viewport, hexWidth >= 45)))
                .filter(lake -> lake.shape().getCurrentPoint() != null)
                .toList();
    }

    public Layout layout() {
        return layout;
    }

    private List<PlacedLabel> lastLabels = List.of();

    /** The labels placed by the last {@link #render()}, in placement order. */
    List<PlacedLabel> placedLabels() {
        return lastLabels;
    }

    List<TextLine> textLines(Graphics2D g) {
        List<TextLine> lines = new ArrayList<>(titleLines(g));
        lines.addAll(scaleLines(g));
        lines.add(northLine(g));
        lines.addAll(legend.lines());
        return lines;
    }

    /** Pixel position of a projected point (north up). */
    public double[] toPixel(double x, double y) {
        double[] b = scene.bbox();
        return new double[] {layout.mapX + (x - b[0]) * layout.pxPerMetre, layout.mapY + (b[3] - y) * layout.pxPerMetre};
    }

    public BufferedImage render() {
        Layout l = layout;
        BufferedImage img = new BufferedImage(l.width, l.height, BufferedImage.TYPE_INT_RGB);
        Graphics2D g = img.createGraphics();
        try {
            hints(g);
            g.setColor(Palettes.BACKGROUND);
            g.fillRect(0, 0, l.width, l.height);
            titleLines(g).forEach(line -> line.draw(g));
            drawMap(g);
            drawLegend(g);
        } finally {
            g.dispose();
        }
        return img;
    }

    /** PNG bytes of {@link #render()}. */
    public byte[] renderPng() {
        return png(render());
    }

    public static byte[] png(BufferedImage img) {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        try {
            if (!ImageIO.write(img, "png", out)) {
                throw new IllegalStateException("no PNG writer available");
            }
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
        return out.toByteArray();
    }

    static void hints(Graphics2D g) {
        g.setRenderingHint(RenderingHints.KEY_ANTIALIASING, RenderingHints.VALUE_ANTIALIAS_ON);
        g.setRenderingHint(RenderingHints.KEY_TEXT_ANTIALIASING, RenderingHints.VALUE_TEXT_ANTIALIAS_ON);
        g.setRenderingHint(RenderingHints.KEY_FRACTIONALMETRICS, RenderingHints.VALUE_FRACTIONALMETRICS_ON);
        g.setRenderingHint(RenderingHints.KEY_RENDERING, RenderingHints.VALUE_RENDER_QUALITY);
        g.setRenderingHint(RenderingHints.KEY_STROKE_CONTROL, RenderingHints.VALUE_STROKE_PURE);
    }

    // ---------------------------------------------------------------- title

    private List<TextLine> titleLines(Graphics2D g) {
        Layout l = layout;
        FontMetrics tm = g.getFontMetrics(titleFont);
        FontMetrics sm = g.getFontMetrics(subtitleFont);
        int w = l.width - 2 * l.margin;
        int y = l.margin + tm.getAscent();
        return List.of(new TextLine(ellipsize(scene.title(), tm, w), titleFont, Palettes.TEXT, l.margin, y, w),
                new TextLine(ellipsize(scene.subtitle(), sm, w), subtitleFont, Palettes.TEXT_MUTED, l.margin,
                        y + tm.getDescent() + sm.getAscent() + Math.round(2 * l.s), w));
    }

    // ---------------------------------------------------------------- map

    private void drawMap(Graphics2D g) {
        Layout l = layout;
        double s = l.s;
        Shape oldClip = g.getClip();
        g.setColor(Palettes.MAP_BACKGROUND);
        g.fillRect(l.mapX, l.mapY, l.mapW, l.mapH);
        g.clipRect(l.mapX, l.mapY, l.mapW, l.mapH);

        List<Path2D> polys = new ArrayList<>(scene.tiles().size());
        for (SceneTile t : scene.tiles()) {
            Path2D poly = hexPath(t.hex());
            polys.add(poly);
            fill(g, poly, t.fill(), s);
        }
        g.setColor(Palettes.OUTLINE);
        g.setStroke(new BasicStroke((float) (0.6 * s)));
        for (Path2D poly : polys) {
            g.draw(poly);
        }
        for (RenderedLake lake : visibleLakes) {
            Path2D shape = lake.shape();
            Rectangle2D bounds = shape.getBounds2D();
            var water = (Graphics2D) g.create();
            water.clip(shape);
            water.setPaint(new java.awt.GradientPaint((float) bounds.getX(), (float) bounds.getY(),
                    new Color(0x57969e), (float) bounds.getMaxX(), (float) bounds.getMaxY(), LAKE_FILL.darker()));
            water.fill(shape);
            water.setColor(new Color(180, 216, 199, 145));
            water.setStroke(new BasicStroke((float) Math.max(1, hexPx() * 0.048)));
            water.draw(shape);
            water.dispose();
        }
        BufferedImage lines = scene.lines().stream().anyMatch(SceneLines::fadesOverFog)
                ? overlay(polys, s, Overlay.LINES) : null;
        BufferedImage edges = !visibleEdges.isEmpty() ? overlay(polys, s, Overlay.EDGES) : null;
        BufferedImage borders = scene.lines().stream().anyMatch(sl -> !sl.fadesOverFog())
                ? overlay(polys, s, Overlay.BORDERS) : null;
        // labels avoid the line layers only (never corridors), so every lens of a view gets the same labels
        List<PlacedLabel> labels = placeLabels(g, lines, borders);
        lastLabels = labels;
        if (lines != null) {
            clearLinework(lines, labels);
            g.drawImage(lines, l.mapX, l.mapY, null);
        }
        if (edges != null) {
            clearLinework(edges, labels);
            g.drawImage(edges, l.mapX, l.mapY, null);
        }
        if (scene.area() != null) {
            veilOutsideArea(g, polys);
        }
        if (borders != null) {
            g.drawImage(borders, l.mapX, l.mapY, null);
        }
        if (scene.area() != null) {
            drawAreaOutline(g, s);
        }
        if (scene.selected() != null) {
            Path2D sel = hexPath(scene.selected());
            g.setColor(Color.WHITE);
            g.setStroke(new BasicStroke((float) (6 * s), BasicStroke.CAP_ROUND, BasicStroke.JOIN_ROUND));
            g.draw(sel);
            g.setColor(Palettes.SELECT);
            g.setStroke(new BasicStroke((float) (3 * s), BasicStroke.CAP_ROUND, BasicStroke.JOIN_ROUND));
            g.draw(sel);
        }
        drawLabels(g, s, labels);
        drawLakeLabels(g, labels);
        g.setClip(oldClip);
        g.setColor(new Color(0x8a8a8a));
        g.setStroke(new BasicStroke(1f));
        g.drawRect(l.mapX, l.mapY, l.mapW, l.mapH);
        drawScaleBar(g, s);
        drawNorthArrow(g, s);
    }

    private Path2D lakePath(LakeShape lake, Envelope viewport, boolean detail) {
        Path2D path = new Path2D.Double(Path2D.WIND_EVEN_ODD);
        var geometry = detail ? lake.detail() : lake.overview();
        for (int i = 0; i < geometry.getNumGeometries(); i++) {
            Polygon part = (Polygon) geometry.getGeometryN(i);
            if (viewport.intersects(part.getEnvelopeInternal())) {
                appendLakeRing(path, part.getExteriorRing().getCoordinateSequence());
                for (int j = 0; j < part.getNumInteriorRing(); j++) {
                    appendLakeRing(path, part.getInteriorRingN(j).getCoordinateSequence());
                }
            }
        }
        return path;
    }

    private void appendLakeRing(Path2D path, CoordinateSequence ring) {
        double[] first = toPixel(ring.getX(0), ring.getY(0));
        path.moveTo(first[0], first[1]);
        for (int i = 1; i < ring.size() - 1; i++) {
            double[] p = toPixel(ring.getX(i), ring.getY(i));
            path.lineTo(p[0], p[1]);
        }
        path.closePath();
    }

    private void drawLakeLabels(Graphics2D g, List<PlacedLabel> places) {
        if (visibleLakes.isEmpty()) {
            return;
        }
        double s = layout.s;
        var font = new Font(Font.SANS_SERIF, Font.BOLD | Font.ITALIC, 1).deriveFont((float) (13 * s));
        var area = labelArea();
        var occupied = new ArrayList<>(places.stream().map(PlacedLabel::box).toList());
        for (RenderedLake rendered : visibleLakes) {
            LakeShape lake = rendered.lake();
            if (Math.sqrt(lake.areaKm2()) * 1000 * layout.pxPerMetre < 16 * s) {
                break;
            }
            double[] at = toPixel(lake.label().x(), lake.label().y());
            Shape glyphs = font.createGlyphVector(g.getFontRenderContext(), lake.name()).getOutline();
            var size = glyphs.getBounds2D();
            Shape text = AffineTransform.getTranslateInstance(at[0] - size.getCenterX(), at[1] - size.getCenterY())
                    .createTransformedShape(glyphs);
            Rectangle2D box = inflate(text.getBounds2D(), 3 * s);
            if (rendered.shape().contains(at[0], at[1]) && area.contains(box) && occupied.stream().noneMatch(box::intersects)) {
                g.setColor(Color.WHITE);
                g.setStroke(new BasicStroke((float) (2.5 * s), BasicStroke.CAP_ROUND, BasicStroke.JOIN_ROUND));
                g.draw(text);
                g.setColor(new Color(0x123e64));
                g.fill(text);
                occupied.add(box);
            }
        }
    }

    /** Lightens full-coverage tiles outside the framed area; fog tiles keep their fill. */
    static final Color AREA_VEIL = new Color(255, 255, 255, 115);
    /** Outline of the framed area: a dark line with a white casing. */
    static final Color AREA_OUTLINE = new Color(0x2a1f4f);

    private void veilOutsideArea(Graphics2D g, List<Path2D> polys) {
        Set<Hex> inside = new HashSet<>(scene.area().tiles());
        g.setColor(AREA_VEIL);
        for (int i = 0; i < polys.size(); i++) {
            SceneTile t = scene.tiles().get(i);
            if (!t.fog() && !inside.contains(t.hex())) {
                g.fill(polys.get(i));
            }
        }
    }

    /** The tile edges between an area tile and a tile outside the area, as pixel segments. */
    List<Line2D> areaBoundary() {
        Set<Hex> inside = new HashSet<>(scene.area().tiles());
        List<Line2D> out = new ArrayList<>();
        for (Hex hex : scene.area().tiles()) {
            Point c = grid.center(hex);
            List<Point> vs = grid.vertices(hex);
            for (int i = 0; i < vs.size(); i++) {
                Point a = vs.get(i);
                Point b = vs.get((i + 1) % vs.size());
                double mx = (a.x() + b.x()) / 2;
                double my = (a.y() + b.y()) / 2;
                Hex across = grid.hexAt(mx + (mx - c.x()) * 0.5, my + (my - c.y()) * 0.5);
                if (!inside.contains(across)) {
                    double[] pa = toPixel(a.x(), a.y());
                    double[] pb = toPixel(b.x(), b.y());
                    out.add(new Line2D.Double(pa[0], pa[1], pb[0], pb[1]));
                }
            }
        }
        return out;
    }

    private void drawAreaOutline(Graphics2D g, double s) {
        Path2D path = new Path2D.Double();
        for (Line2D seg : areaBoundary()) {
            path.append(seg, false);
        }
        g.setColor(new Color(255, 255, 255, 220));
        g.setStroke(new BasicStroke((float) (6.4 * s), BasicStroke.CAP_ROUND, BasicStroke.JOIN_ROUND));
        g.draw(path);
        g.setColor(AREA_OUTLINE);
        g.setStroke(new BasicStroke((float) (3.0 * s), BasicStroke.CAP_ROUND, BasicStroke.JOIN_ROUND));
        g.draw(path);
    }

    private enum Overlay { LINES, EDGES, BORDERS }

    /**
     * Lines and corridors drawn into a transparent layer of the map's size, then masked with the union of the tile
     * polygons, so nothing runs past the tiles into the frame margin.
     */
    private BufferedImage overlay(List<Path2D> polys, double s, Overlay kind) {
        boolean fade = kind != Overlay.BORDERS;
        Layout l = layout;
        BufferedImage layer = new BufferedImage(l.mapW, l.mapH, BufferedImage.TYPE_INT_ARGB);
        BufferedImage mask = new BufferedImage(l.mapW, l.mapH, BufferedImage.TYPE_INT_ARGB);
        AffineTransform shift = AffineTransform.getTranslateInstance(-l.mapX, -l.mapY);
        Graphics2D m = mask.createGraphics();
        Graphics2D g = layer.createGraphics();
        try {
            hints(m);
            m.setTransform(shift);
            m.setComposite(AlphaComposite.Src);
            m.setStroke(new BasicStroke((float) Math.max(1.0, s)));
            for (int i = 0; i < polys.size(); i++) {
                m.setColor(fade && scene.tiles().get(i).fog() ? FOG_LINE_ALPHA : Color.BLACK);
                m.fill(polys.get(i));
                m.draw(polys.get(i));
            }
            // The water surface owns its polygon even when country borders draw above the area veil.
            m.setComposite(AlphaComposite.Clear);
            for (RenderedLake lake : visibleLakes) m.fill(lake.shape());
            hints(g);
            g.setTransform(shift);
            if (kind == Overlay.EDGES) {
                drawEdges(g, s);
            } else {
                for (SceneLines sl : scene.lines()) {
                    if (sl.fadesOverFog() == fade) {
                        drawLines(g, sl, s);
                    }
                }
            }
            g.setTransform(new AffineTransform());
            g.setComposite(AlphaComposite.DstIn);
            g.drawImage(mask, 0, 0, null);
        } finally {
            m.dispose();
            g.dispose();
        }
        return layer;
    }

    /** Opacity of lines and corridors over fog tiles (mask colour). */
    static final Color FOG_LINE_ALPHA = new Color(0, 0, 0, 115);

    /** Width of one tile in px. */
    double hexPx() {
        return grid.spec().widthMeters() * layout.pxPerMetre;
    }

    /** Core and casing widths of corridor edges: grow with the tile size, within limits. */
    private double[] edgeWidths(double s) {
        double core = Math.max(1.3 * s, Math.min(3.6 * s, hexPx() * 0.1));
        return new double[] {core, core + 1.6 * s};
    }

    static final Color EDGE_CASING = new Color(0x1e1e1e);
    /** Thin corridors between passable tiles (opt-in mesh): a light core with a translucent dark casing. */
    static final Color EDGE_MINOR = new Color(250, 250, 250, 210);
    static final Color EDGE_MINOR_CASING = new Color(30, 30, 30, 120);

    private double minorEdgeWidth(double s) {
        return Math.max(0.9 * s, Math.min(1.8 * s, hexPx() * 0.04));
    }
    static final Color EDGE_ROAD = new Color(0xffffff);
    static final Color EDGE_RAIL = new Color(0xffc20e);

    private void drawEdges(Graphics2D g, double s) {
        if (visibleEdges.isEmpty()) {
            return;
        }
        double[] w = edgeWidths(s);
        List<Line2D> segs = new ArrayList<>();
        List<EdgeKind> kinds = new ArrayList<>();
        List<Line2D> minor = new ArrayList<>();
        for (SceneEdge e : visibleEdges) {
            double[] a = toPixel(e.from().x(), e.from().y());
            double[] b = toPixel(e.to().x(), e.to().y());
            Line2D seg = new Line2D.Double(a[0], a[1], b[0], b[1]);
            if (e.keyEdge()) {
                segs.add(seg);
                kinds.add(e.kind());
            } else {
                minor.add(seg);
            }
        }
        drawMinorEdges(g, minor, minorEdgeWidth(s), s);
        g.setColor(EDGE_CASING);
        g.setStroke(new BasicStroke((float) w[1], BasicStroke.CAP_ROUND, BasicStroke.JOIN_ROUND));
        segs.forEach(g::draw);
        for (int i = 0; i < segs.size(); i++) {
            drawEdgeCore(g, segs.get(i), kinds.get(i), w[0]);
        }
    }

    private static void drawMinorEdges(Graphics2D g, List<Line2D> segs, double width, double s) {
        Path2D path = new Path2D.Double();
        segs.forEach(seg -> path.append(seg, false));
        g.setColor(EDGE_MINOR_CASING);
        g.setStroke(new BasicStroke((float) (width + 1.2 * s), BasicStroke.CAP_ROUND, BasicStroke.JOIN_ROUND));
        g.draw(path);
        g.setColor(EDGE_MINOR);
        g.setStroke(new BasicStroke((float) width, BasicStroke.CAP_ROUND, BasicStroke.JOIN_ROUND));
        g.draw(path);
    }

    /**
     * Core of a corridor edge: white for road, amber for rail, amber with white dashes for road and rail. The dash
     * period divides the edge length, so every edge shows the same pattern.
     */
    private static void drawEdgeCore(Graphics2D g, Line2D seg, EdgeKind kind, double width) {
        g.setColor(kind == EdgeKind.ROAD ? EDGE_ROAD : EDGE_RAIL);
        g.setStroke(new BasicStroke((float) width, BasicStroke.CAP_ROUND, BasicStroke.JOIN_ROUND));
        g.draw(seg);
        if (kind == EdgeKind.ROAD_RAIL) {
            double len = seg.getP1().distance(seg.getP2());
            int periods = Math.max(1, (int) Math.round(len / Math.max(4 * width, 5)));
            float half = (float) (len / periods / 2);
            g.setColor(EDGE_ROAD);
            g.setStroke(new BasicStroke((float) width, BasicStroke.CAP_BUTT, BasicStroke.JOIN_ROUND, 10f,
                    new float[] {half, half}, half / 2));
            g.draw(seg);
        }
    }

    private Path2D hexPath(Hex hex) {
        Path2D p = new Path2D.Double();
        List<Point> vs = grid.vertices(hex);
        for (int i = 0; i < vs.size(); i++) {
            double[] px = toPixel(vs.get(i).x(), vs.get(i).y());
            if (i == 0) {
                p.moveTo(px[0], px[1]);
            } else {
                p.lineTo(px[0], px[1]);
            }
        }
        p.closePath();
        return p;
    }

    private static void fill(Graphics2D g, Shape shape, Fill fill, double s) {
        g.setColor(fill.color());
        g.fill(shape);
        if (fill.hatch() == Hatch.NONE) {
            return;
        }
        Shape oldClip = g.getClip();
        g.clip(shape);
        g.setColor(fill.hatchColor() != null ? fill.hatchColor() : Palettes.NO_VALUE_HATCH);
        g.setStroke(new BasicStroke((float) Math.max(0.8, 1.0 * s)));
        double sp = Math.max(3.0, 5.0 * s);
        Rectangle2D bb = shape.getBounds2D();
        double x0 = bb.getMinX();
        double x1 = bb.getMaxX();
        double y0 = bb.getMinY();
        double y1 = bb.getMaxY();
        // hatch lines are aligned to the global pixel grid, so neighbouring tiles continue the pattern
        if (fill.hatch() == Hatch.FORWARD || fill.hatch() == Hatch.CROSS) { // "/" : x + y = c
            for (double c = Math.floor((x0 + y0) / sp) * sp; c <= x1 + y1; c += sp) {
                g.draw(new Line2D.Double(c - y1, y1, c - y0, y0));
            }
        }
        if (fill.hatch() == Hatch.BACKWARD || fill.hatch() == Hatch.CROSS) { // "\" : x - y = c
            for (double c = Math.floor((x0 - y1) / sp) * sp; c <= x1 - y0; c += sp) {
                g.draw(new Line2D.Double(c + y0, y0, c + y1, y1));
            }
        }
        g.setClip(oldClip);
    }

    private void drawLines(Graphics2D g, SceneLines sl, double s) {
        LineStyle st = sl.style();
        g.setColor(st.color());
        Rectangle2D view = new Rectangle2D.Double(layout.mapX - 20, layout.mapY - 20, layout.mapW + 40,
                layout.mapH + 40);
        List<LineChains.Poly> polys = new ArrayList<>();
        for (LineFeature f : sl.layer().features()) {
            double[] c = f.coords();
            if (c.length < 4) {
                continue;
            }
            double[] xy = new double[c.length];
            double minX = Double.POSITIVE_INFINITY;
            double minY = Double.POSITIVE_INFINITY;
            double maxX = Double.NEGATIVE_INFINITY;
            double maxY = Double.NEGATIVE_INFINITY;
            for (int i = 0; i < c.length; i += 2) {
                double[] px = toPixel(c[i], c[i + 1]);
                xy[i] = px[0];
                xy[i + 1] = px[1];
                minX = Math.min(minX, px[0]);
                maxX = Math.max(maxX, px[0]);
                minY = Math.min(minY, px[1]);
                maxY = Math.max(maxY, px[1]);
            }
            if (view.intersects(minX, minY, Math.max(maxX - minX, 1e-6), Math.max(maxY - minY, 1e-6))) {
                if ("rivers".equals(sl.layer().layer())) {
                    Path2D river = new Path2D.Double();
                    appendLine(river, xy);
                    g.setStroke(stroke(st, f.lineClass(), s * riverWidthFactor(f.name())));
                    g.draw(river);
                    continue;
                }
                polys.add(new LineChains.Poly(LineStyle.clampClass(f.lineClass()), xy));
            }
        }
        if (st.dash() != null) {
            // dashed layers (railways): no interleaved double tracks, dash pattern continues along the line
            polys = LineChains.prepare(polys, Math.max(2.0, 2 * st.width() * s), Math.max(1.0, 1.5 * s));
        }
        if (!st.roads().isEmpty()) {
            Path2D[] paths = {new Path2D.Double(), new Path2D.Double(), new Path2D.Double()};
            for (LineChains.Poly poly : polys) {
                appendLine(paths[poly.lineClass() - 1], poly.xy());
            }
            for (int i = paths.length - 1; i >= 0; i--) {
                if (paths[i].getCurrentPoint() != null) drawRoad(g, paths[i], st, i + 1, hexPx() / s, s);
            }
            return;
        }
        for (LineChains.Poly poly : polys) {
            g.setStroke(stroke(st, poly.lineClass(), s));
            Path2D p = new Path2D.Double();
            appendLine(p, poly.xy());
            g.draw(p);
        }
    }

    static double riverWidthFactor(String name) {
        if (name == null) return 1;
        for (String part : name.toLowerCase(java.util.Locale.ROOT).split("/|\\s+-\\s+")) {
            switch (part.strip()) {
                case "donau", "danube", "dunaj" -> { return 2; }
                case "inn", "en", "mur", "mura", "drau", "drava", "enns", "salzach" -> { return 1.35; }
                default -> { }
            }
        }
        return 1;
    }

    private static void appendLine(Path2D path, double[] xy) {
        path.moveTo(xy[0], xy[1]);
        for (int i = 2; i < xy.length; i += 2) {
            path.lineTo(xy[i], xy[i + 1]);
        }
    }

    private static void drawRoad(Graphics2D g, Shape path, LineStyle style, int lineClass, double zoom, double s) {
        RoadPaint paint = style.roads().get(lineClass - 1);
        double width = paint.core(zoom);
        double opacity = lineClass < 3 ? 0.94
                : 0.58 + 0.27 * Math.clamp((zoom - 50) / 40, 0, 1) - 0.09 * Math.clamp((zoom - 90) / 70, 0, 1);
        if (paint.casingWidth() > 0) {
            strokeRoad(g, path, paint.casing(), (width + paint.casingWidth()) * s, opacity);
        }
        strokeRoad(g, path, paint.color(), width * s, opacity);
    }

    private static void strokeRoad(Graphics2D g, Shape path, Color color, double width, double opacity) {
        g.setColor(new Color(color.getRed(), color.getGreen(), color.getBlue(),
                (int) Math.round(opacity * color.getAlpha())));
        g.setStroke(new BasicStroke((float) width, BasicStroke.CAP_ROUND, BasicStroke.JOIN_ROUND));
        g.draw(path);
    }

    private static BasicStroke stroke(LineStyle st, int lineClass, double s) {
        float w = (float) (st.widthFor(lineClass) * s);
        if (st.dash() == null) {
            return new BasicStroke(w, BasicStroke.CAP_ROUND, BasicStroke.JOIN_ROUND);
        }
        float[] dash = new float[st.dash().length];
        for (int i = 0; i < dash.length; i++) {
            dash[i] = (float) (st.dash()[i] * s);
        }
        return new BasicStroke(w, BasicStroke.CAP_BUTT, BasicStroke.JOIN_ROUND, 10f, dash, 0f);
    }

    List<Rectangle2D> reservedBoxes(Graphics2D g) {
        Layout l = layout;
        return List.of(new Rectangle2D.Double(0, 0, l.width, l.titleH),
                new Rectangle2D.Double(l.panelX, l.mapY, l.panelW, legend.height()),
                scaleBox(g.getFontMetrics(smallFont)), northBox());
    }

    /** Where labels may go: inside the map frame and inside the extent of the drawn tiles (not in the margin). */
    Rectangle2D labelArea() {
        Layout l = layout;
        double s = l.s;
        Rectangle2D area = new Rectangle2D.Double(l.mapX + 2 * s, l.mapY + 2 * s, l.mapW - 4 * s, l.mapH - 4 * s);
        if (scene.tiles().isEmpty()) {
            return area;
        }
        Rectangle2D tiles = null;
        for (SceneTile t : scene.tiles()) {
            Rectangle2D b = hexPath(t.hex()).getBounds2D();
            if (tiles == null) {
                tiles = b;
            } else {
                tiles.add(b);
            }
        }
        Rectangle2D out = area.createIntersection(tiles);
        return out.isEmpty() ? area : out;
    }

    private LabelStyle labelStyle(int tier) {
        double s = layout.s;
        return new LabelStyle(labelFonts[tier - 1], (4.1 - 0.4 * (tier - 1)) * s);
    }

    /** Extra clearance between two labels (px at scale 1), so neighbouring names never read as one stacked label. */
    static final double LABEL_SEPARATION = 3;
    /** Placement costs: position ring (near to far, the far rings get a leader), linework, water, other dots. */
    private static final double[] RING_COST = {0, 0.6, 2.5, 3.5};
    private static final double BORDER_COST = 8;
    /** Priority labels can clear the linework behind their glyphs and therefore pay a lower placement cost. */
    private static final double LINE_COST = 5;
    private static final double CLEARED_LINE_COST = 1.5;
    private static final double WATER_COST = 3;
    private static final double PRIORITY_DOT_COST = 28;
    private static final double DOT_COST = 1;
    /** The weight of a later dot decays with its distance in the placement order. */
    private static final double DOT_DECAY = 20;
    private static final Color OUTSIDE_LABEL_INK = new Color(90, 101, 93);

    /**
     * Labels in placement order. National views keep the scene order (region winners, then population). Regional
     * views (a framed admin area, or tiles of at least {@link #REGIONAL_MIN_HEX_PX}) use
     * {@link LabelPriority#regionalOrder}: the winners of the framed area, then the other winners, then population.
     */
    List<PlaceLabel> labelOrder() {
        boolean regional = scene.area() != null || hexPx() >= REGIONAL_MIN_HEX_PX;
        return regional ? LabelPriority.regionalOrder(scene.labels(), PlaceLabel::regionWinner,
                PlaceLabel::districtWinner, PlaceLabel::inArea) : scene.labels();
    }

    List<PlacedLabel> placeLabels(Graphics2D g) {
        return placeLabels(g, null, null);
    }

    /**
     * Places labels in {@link #labelOrder} (earlier wins), each with the dot and text of its tier. Only the frame,
     * reserved boxes and earlier labels can drop a label. Linework ({@code lines}, {@code borders}), water tiles and
     * the dots of later labels only choose the position: each label takes the cheapest free position, and when every
     * position touches a line it is placed with its halo. Priority labels also clear linework and corridors behind
     * their glyphs. Overview-only placement applies below {@link #REGIONAL_MIN_HEX_PX}.
     */
    List<PlacedLabel> placeLabels(Graphics2D g, BufferedImage lines, BufferedImage borders) {
        Layout l = layout;
        double s = l.s;
        if (scene.labels().isEmpty()) {
            return List.of();
        }
        Rectangle2D mapRect = labelArea();
        List<Rectangle2D> occupied = new ArrayList<>(reservedBoxes(g));
        boolean smallTiles = hexPx() < REGIONAL_MIN_HEX_PX;
        List<PlaceLabel> eligible = new ArrayList<>();
        List<double[]> anchors = new ArrayList<>();
        for (PlaceLabel pl : labelOrder()) {
            if (smallTiles && !pl.overview()) {
                continue;
            }
            double[] px = toPixel(pl.at().x(), pl.at().y());
            if (mapRect.contains(px[0], px[1])) {
                eligible.add(pl);
                anchors.add(px);
            }
        }
        DotIndex dots = new DotIndex(anchors, 40 * s, (LABEL_SEPARATION + 9) * s);
        Set<Hex> water = new HashSet<>();
        for (SceneTile t : scene.tiles()) {
            if (t.water()) {
                water.add(t.hex());
            }
        }
        double sep = LABEL_SEPARATION * s;
        List<PlacedLabel> placed = new ArrayList<>();
        List<Rectangle2D> rows = new ArrayList<>();
        for (int k = 0; k < eligible.size(); k++) {
            PlaceLabel pl = eligible.get(k);
            double[] px = anchors.get(k);
            LabelStyle st = labelStyle(pl.tier());
            double radius = st.radius();
            double gap = (pl.tier() <= 2 ? 3 : 2) * s;
            double rowGap = st.font().getStringBounds("n", g.getFontRenderContext()).getWidth();
            boolean clearable = pl.tier() <= 3;
            Shape dot = new Ellipse2D.Double(px[0] - radius, px[1] - radius, 2 * radius, 2 * radius);
            Shape glyphs = st.font().createGlyphVector(g.getFontRenderContext(), pl.text()).getOutline();
            Rectangle2D ink = glyphs.getBounds2D();
            double offset = radius + gap;
            List<double[]> candidates = new ArrayList<>();
            addLabelOffsets(candidates, ink, offset, gap);
            addLabelOffsets(candidates, ink, offset, offset + gap);
            if (pl.tier() <= 5) {
                addLabelOffsets(candidates, ink, offset + 8 * s, gap + 12 * s);
                addLabelOffsets(candidates, ink, offset + 16 * s, gap + 24 * s);
            }
            PlacedLabel best = null;
            double bestCost = Double.POSITIVE_INFINITY;
            for (int i = 0; i < candidates.size(); i++) {
                double[] candidate = candidates.get(i);
                double tx = px[0] + candidate[0];
                double ty = px[1] + candidate[1];
                Rectangle2D textBox = new Rectangle2D.Double(tx, ty, ink.getWidth(), ink.getHeight());
                Rectangle2D textArea = inflate(textBox, gap);
                Rectangle2D dotArea = inflate(dot.getBounds2D(), gap);
                Rectangle2D box = textArea.createUnion(dotArea);
                if (!mapRect.contains(box)) {
                    continue;
                }
                // text and dot are tested separately, so a label never blocks the corner between its dot and text
                Rectangle2D spacedText = inflate(textArea, sep);
                Rectangle2D spacedDot = inflate(dotArea, sep);
                Rectangle2D row = sameRowBox(textArea, rowGap);
                if (occupied.stream().anyMatch(o -> o.intersects(spacedText) || o.intersects(spacedDot))
                        || rows.stream().anyMatch(row::intersects)) {
                    continue;
                }
                double lineShare = inkShare(textBox, lines);
                double cost = RING_COST[i / LABEL_SIDES] + 0.01 * (i % LABEL_SIDES)
                        + (inkShare(textBox, borders) > 0 ? BORDER_COST : 0)
                        + (lineShare > 0 ? (clearable ? CLEARED_LINE_COST : LINE_COST) * (1 + lineShare) : 0)
                        + WATER_COST * waterShare(textBox, water)
                        + dots.cost(textBox, k, eligible);
                if (cost >= bestCost) {
                    continue;
                }
                Shape text = AffineTransform.getTranslateInstance(tx - ink.getX(), ty - ink.getY())
                        .createTransformedShape(glyphs);
                double nearX = Math.clamp(px[0], textBox.getMinX(), textBox.getMaxX());
                double nearY = Math.clamp(px[1], textBox.getMinY(), textBox.getMaxY());
                double d = Math.hypot(px[0] - nearX, px[1] - nearY);
                Line2D leader = d > radius + 2 * gap
                        ? new Line2D.Double(px[0], px[1], nearX, nearY) : null;
                best = new PlacedLabel(pl.text(), dot, text, box, textArea, dotArea, leader,
                        clearable, pl.inArea() ? Palettes.TEXT : OUTSIDE_LABEL_INK);
                bestCost = cost;
            }
            if (best != null) {
                occupied.add(best.textArea());
                occupied.add(best.dotArea());
                rows.add(sameRowBox(best.textArea(), rowGap));
                placed.add(best);
            }
        }
        return placed;
    }

    /** Split an extra character of horizontal clearance across both labels on the same row. */
    private static Rectangle2D sameRowBox(Rectangle2D text, double gap) {
        return new Rectangle2D.Double(text.getX() - gap / 2, text.getY(), text.getWidth() + gap, text.getHeight());
    }

    /** Positions per ring of {@link #addLabelOffsets}. */
    private static final int LABEL_SIDES = 6;

    private static void addLabelOffsets(List<double[]> candidates, Rectangle2D ink, double x, double y) {
        double left = -x - ink.getWidth();
        double up = -y - ink.getHeight();
        candidates.add(new double[] {x, up});
        candidates.add(new double[] {x, y});
        candidates.add(new double[] {left, up});
        candidates.add(new double[] {left, y});
        candidates.add(new double[] {-ink.getWidth() / 2, up});
        candidates.add(new double[] {-ink.getWidth() / 2, y});
    }

    /** Share (0..1) of the pixels around {@code text} that carry linework in {@code overlay}. */
    private double inkShare(Rectangle2D text, BufferedImage overlay) {
        if (overlay == null) {
            return 0;
        }
        int[] pixels = ((DataBufferInt) overlay.getRaster().getDataBuffer()).getData();
        int left = Math.max(0, (int) Math.floor(text.getMinX() - layout.mapX - layout.s));
        int top = Math.max(0, (int) Math.floor(text.getMinY() - layout.mapY - layout.s));
        int right = Math.min(layout.mapW, (int) Math.ceil(text.getMaxX() - layout.mapX + layout.s));
        int bottom = Math.min(layout.mapH, (int) Math.ceil(text.getMaxY() - layout.mapY + layout.s));
        int hits = 0;
        for (int y = top; y < bottom; y++) {
            for (int x = left; x < right; x++) {
                if (pixels[y * layout.mapW + x] >>> 24 > 20) {
                    hits++;
                }
            }
        }
        int total = Math.max(1, (right - left) * (bottom - top));
        return hits / (double) total;
    }

    /** Share (0..1) of sample points in {@code text} that lie on water tiles. */
    private double waterShare(Rectangle2D text, Set<Hex> water) {
        if (water.isEmpty() && visibleLakes.isEmpty()) {
            return 0;
        }
        double step = 5 * layout.s;
        int nx = Math.max(2, (int) Math.ceil(text.getWidth() / step));
        int ny = Math.max(2, (int) Math.ceil(text.getHeight() / step));
        double[] b = scene.bbox();
        int hits = 0;
        for (int i = 0; i < nx; i++) {
            double px = text.getMinX() + text.getWidth() * (i + 0.5) / nx;
            for (int j = 0; j < ny; j++) {
                double py = text.getMinY() + text.getHeight() * (j + 0.5) / ny;
                double x = b[0] + (px - layout.mapX) / layout.pxPerMetre;
                double y = b[3] - (py - layout.mapY) / layout.pxPerMetre;
                if (water.contains(grid.hexAt(x, y)) || visibleLakes.stream().anyMatch(lake -> lake.shape().contains(px, py))) {
                    hits++;
                }
            }
        }
        return hits / (double) (nx * ny);
    }

    /** Anchors of the eligible labels in buckets, to find the dots a text would cover. */
    private static final class DotIndex {
        private final List<double[]> anchors;
        private final double cell;
        private final Map<Long, List<Integer>> buckets = new HashMap<>();
        /** How far beyond the text a dot still blocks its label: dot radius, gaps and the separation. */
        private final double pad;

        DotIndex(List<double[]> anchors, double cell, double pad) {
            this.anchors = anchors;
            this.cell = cell;
            this.pad = pad;
            for (int i = 0; i < anchors.size(); i++) {
                buckets.computeIfAbsent(key(cellOf(anchors.get(i)[0]), cellOf(anchors.get(i)[1])),
                        unused -> new ArrayList<>()).add(i);
            }
        }

        private int cellOf(double v) {
            return (int) Math.floor(v / cell);
        }

        private static long key(int x, int y) {
            return ((long) x << 32) ^ (y & 0xffffffffL);
        }

        /**
         * Cost of covering the dots of labels placed after {@code self}: winners and larger towns weigh more, and the
         * weight decays with the distance in the placement order, so the next important town keeps its space.
         */
        double cost(Rectangle2D text, int self, List<PlaceLabel> labels) {
            double minX = text.getMinX() - pad;
            double maxX = text.getMaxX() + pad;
            double minY = text.getMinY() - pad;
            double maxY = text.getMaxY() + pad;
            double cost = 0;
            for (int cx = cellOf(minX); cx <= cellOf(maxX); cx++) {
                for (int cy = cellOf(minY); cy <= cellOf(maxY); cy++) {
                    for (int j : buckets.getOrDefault(key(cx, cy), List.of())) {
                        double[] a = anchors.get(j);
                        if (j <= self || a[0] < minX || a[0] > maxX || a[1] < minY || a[1] > maxY) {
                            continue;
                        }
                        PlaceLabel other = labels.get(j);
                        double weight = other.tier() <= 5
                                ? PRIORITY_DOT_COST : DOT_COST;
                        cost += weight * DOT_DECAY / (DOT_DECAY + j - self);
                    }
                }
            }
            return cost;
        }
    }

    /** Keep major place names legible in dense linework while leaving the country border layer intact. */
    private void clearLinework(BufferedImage lines, List<PlacedLabel> labels) {
        Graphics2D g = lines.createGraphics();
        try {
            g.translate(-layout.mapX, -layout.mapY);
            g.setComposite(AlphaComposite.Clear);
            for (PlacedLabel label : labels) {
                if (!label.clearLinework()) {
                    continue;
                }
                Rectangle2D box = label.text().getBounds2D();
                double pad = layout.s;
                g.fill(new Rectangle2D.Double(box.getX() - pad, box.getY() - pad,
                        box.getWidth() + 2 * pad, box.getHeight() + 2 * pad));
            }
        } finally {
            g.dispose();
        }
    }

    private void drawLabels(Graphics2D g, double s, List<PlacedLabel> labels) {
        for (PlacedLabel label : labels) {
            if (label.leader() != null) {
                g.setColor(Color.WHITE);
                g.setStroke(new BasicStroke((float) (2.6 * s)));
                g.draw(label.leader());
                g.setColor(label.ink());
                g.setStroke(new BasicStroke((float) s));
                g.draw(label.leader());
            }
            g.setColor(Color.WHITE);
            g.setStroke(new BasicStroke((float) (1.2 * s)));
            g.draw(label.dot());
            g.setColor(label.ink());
            g.fill(label.dot());
            g.setColor(new Color(255, 255, 255, 230));
            g.setStroke(new BasicStroke((float) (3.2 * s), BasicStroke.CAP_ROUND, BasicStroke.JOIN_ROUND));
            g.draw(label.text());
            g.setColor(label.ink());
            g.fill(label.text());
        }
    }

    private double scaleLength() {
        return niceLength(layout.mapW * 0.2 / layout.pxPerMetre);
    }

    private Rectangle2D scaleBox(FontMetrics fm) {
        Layout l = layout;
        double nice = scaleLength();
        double barPx = nice * l.pxPerMetre;
        int pad = (int) Math.round(10 * l.s);
        String right = formatDistance(nice);
        double boxW = barPx + fm.stringWidth(right) / 2.0 + 3 * pad;
        return new Rectangle2D.Double(l.mapX, l.stripY, boxW, l.stripH);
    }

    private void drawScaleBar(Graphics2D g, double s) {
        double barPx = scaleLength() * layout.pxPerMetre;
        int pad = (int) Math.round(10 * s);
        double barH = 6 * s;
        FontMetrics fm = g.getFontMetrics(smallFont);
        Rectangle2D box = scaleBox(fm);
        double x0 = box.getX() + pad;
        double y0 = box.getY() + pad + fm.getAscent() + 3 * s;
        int segments = 4;
        for (int i = 0; i < segments; i++) {
            g.setColor(i % 2 == 0 ? Palettes.TEXT : Color.WHITE);
            g.fill(new Rectangle2D.Double(x0 + barPx * i / segments, y0, barPx / segments, barH));
        }
        g.setColor(Palettes.TEXT);
        g.setStroke(new BasicStroke((float) Math.max(0.8, 0.8 * s)));
        g.draw(new Rectangle2D.Double(x0, y0, barPx, barH));
        scaleLines(g).forEach(line -> line.draw(g));
    }

    private List<TextLine> scaleLines(Graphics2D g) {
        double s = layout.s;
        FontMetrics fm = g.getFontMetrics(smallFont);
        Rectangle2D box = scaleBox(fm);
        int pad = (int) Math.round(10 * s);
        double baseline = box.getY() + pad + fm.getAscent();
        double start = box.getX() + pad;
        double end = start + scaleLength() * layout.pxPerMetre;
        return List.of(centredLine("0", fm, start, baseline, box.getMaxX()),
                centredLine(formatDistance(scaleLength()), fm, end, baseline, box.getMaxX()));
    }

    private static TextLine centredLine(String text, FontMetrics fm, double cx, double baseline, double columnRight) {
        double x = cx - fm.stringWidth(text) / 2.0;
        return new TextLine(text, fm.getFont(), Palettes.TEXT, x, baseline, columnRight - x);
    }

    /** Largest 1, 2 or 5 × 10^k metres not above {@code metres}. */
    static double niceLength(double metres) {
        double p = Math.pow(10, Math.floor(Math.log10(metres)));
        for (double m : new double[] {5, 2, 1}) {
            if (m * p <= metres) {
                return m * p;
            }
        }
        return p;
    }

    static String formatDistance(double metres) {
        if (metres >= 1000) {
            double km = metres / 1000;
            return SceneSupport.num(km) + " km";
        }
        return SceneSupport.num(metres) + " m";
    }

    private Rectangle2D northBox() {
        Layout l = layout;
        return new Rectangle2D.Double(l.mapX + l.mapW - 32 * l.s, l.stripY, 32 * l.s, l.stripH);
    }

    private TextLine northLine(Graphics2D g) {
        Rectangle2D box = northBox();
        FontMetrics fm = g.getFontMetrics(headingFont);
        return centredLine("N", fm, box.getCenterX(), box.getMinY() + fm.getAscent(), box.getMaxX());
    }

    private void drawNorthArrow(Graphics2D g, double s) {
        Rectangle2D box = northBox();
        double cx = box.getCenterX();
        double top = box.getMinY();
        northLine(g).draw(g);
        double ay = top + 1 * s + g.getFontMetrics(headingFont).getHeight();
        double ah = Math.max(8 * s, box.getMaxY() - ay);
        Path2D arrow = new Path2D.Double();
        arrow.moveTo(cx, ay);
        arrow.lineTo(cx + 7 * s, ay + ah);
        arrow.lineTo(cx, ay + ah * 0.75);
        arrow.lineTo(cx - 7 * s, ay + ah);
        arrow.closePath();
        g.fill(arrow);
    }

    // ---------------------------------------------------------------- legend

    private LegendLayout layoutLegend(Graphics2D g, int x, int y0, int w, double s) {
        List<TextLine> lines = new ArrayList<>();
        List<LegendMark> marks = new ArrayList<>();
        double y = y0;
        double swW = 22 * s;
        double swH = 14 * s;
        double textX = x + swW + 8 * s;
        int textW = (int) (w - (textX - x));
        FontMetrics hm = g.getFontMetrics(headingFont);
        FontMetrics fm = g.getFontMetrics(textFont);
        FontMetrics sm = g.getFontMetrics(smallFont);
        FontMetrics cm = g.getFontMetrics(countFont);
        for (LegendSection sec : scene.legend()) {
            List<LegendEntry> entries = sec.entries().stream().filter(this::visibleLegendEntry).toList();
            if (entries.isEmpty()) {
                continue;
            }
            for (String line : wrap(sec.heading(), hm, w)) {
                lines.add(new TextLine(line, headingFont, Palettes.TEXT, x, y + hm.getAscent(), w));
                y += hm.getHeight();
            }
            String note = sec.note();
            if (sec.mixedCorridorNote() != null
                    && entries.stream().anyMatch(e -> e.symbol() instanceof EdgeSymbol)
                    && entries.stream().anyMatch(e -> e.symbol() instanceof MinorEdgeSymbol)) {
                note = note == null ? sec.mixedCorridorNote() : note + " " + sec.mixedCorridorNote();
            }
            if (note != null) {
                y += s;
                for (String line : wrap(note, sm, w)) {
                    lines.add(new TextLine(line, smallFont, Palettes.TEXT_MUTED, x, y + sm.getAscent(), w));
                    y += sm.getHeight();
                }
            }
            y += 4 * s;
            for (LegendEntry e : entries) {
                if (e.symbol() instanceof Scene.NoSymbol) {
                    for (String line : wrap(e.text(), sm, w)) {
                        lines.add(new TextLine(line, smallFont, Palettes.TEXT_MUTED, x, y + sm.getAscent(), w));
                        y += sm.getHeight();
                    }
                    y += 4 * s;
                    continue;
                }
                if (e.symbol() instanceof GradientSymbol) {
                    marks.add(new LegendMark(e, x, y, w, swH));
                    y += swH + 2 * s;
                    for (String line : wrap(e.text(), fm, w)) {
                        lines.add(new TextLine(line, textFont, Palettes.TEXT, x, y + fm.getAscent(), w));
                        y += fm.getHeight();
                    }
                    y += 6 * s;
                    continue;
                }
                int countW = e.count() == null ? 0 : (int) Math.ceil(cm.stringWidth(e.count()) + 8 * s);
                int rowTextW = Math.max(1, textW - countW);
                List<String> row = wrap(e.text(), fm, rowTextW);
                double rowH = Math.max(swH, row.size() * (double) fm.getHeight());
                marks.add(new LegendMark(e, x, y + Math.max(0, fm.getHeight() - swH) / 2.0, swW, swH));
                double ty = y + Math.max(0, swH - fm.getHeight()) / 2.0;
                if (e.count() != null) {
                    double cx = x + w - cm.stringWidth(e.count());
                    lines.add(new TextLine(e.count(), countFont, Palettes.TEXT, cx, ty + fm.getAscent(), x + w - cx));
                }
                for (String line : row) {
                    lines.add(new TextLine(line, textFont, Palettes.TEXT, textX, ty + fm.getAscent(), rowTextW));
                    ty += fm.getHeight();
                }
                y += rowH + 4 * s;
            }
            y += 10 * s;
        }
        for (String f : scene.footer()) {
            for (String line : wrap(f, sm, w)) {
                lines.add(new TextLine(line, smallFont, Palettes.TEXT_MUTED, x, y + sm.getAscent(), w));
                y += sm.getHeight() + s;
            }
            y += 3 * s;
        }
        return new LegendLayout(List.copyOf(lines), marks, (int) Math.ceil(y - y0));
    }

    private boolean visibleLegendEntry(LegendEntry entry) {
        return switch (entry.symbol()) {
            case MinorEdgeSymbol ignored -> visibleEdges.stream().anyMatch(e -> !e.keyEdge());
            case EdgeSymbol edge -> visibleEdges.stream().anyMatch(e -> e.keyEdge() && e.kind() == edge.kind());
            default -> true;
        };
    }

    private void drawLegend(Graphics2D g) {
        for (LegendMark mark : legend.marks()) {
            drawSymbol(g, mark.entry(), mark.x(), mark.y(), mark.width(), mark.height(), layout.s);
        }
        legend.lines().forEach(line -> line.draw(g));
    }

    private static void drawSymbol(Graphics2D g, LegendEntry e, double x, double y, double w, double h, double s) {
        Rectangle2D r = new Rectangle2D.Double(x, y, w, h);
        switch (e.symbol()) {
            case GradientSymbol gs -> {
                if (gs.colors().size() == 1) {
                    g.setColor(gs.colors().getFirst());
                } else {
                    float[] fractions = new float[gs.fractions().size()];
                    for (int i = 0; i < fractions.length; i++) {
                        fractions[i] = gs.fractions().get(i);
                    }
                    g.setPaint(new LinearGradientPaint((float) x, (float) y, (float) (x + w), (float) y,
                            fractions, gs.colors().toArray(Color[]::new)));
                }
                g.fill(r);
                g.setColor(Palettes.OUTLINE);
                g.setStroke(new BasicStroke((float) (0.8 * s)));
                g.draw(r);
            }
            case FillSymbol f -> {
                fill(g, r, f.fill(), s);
                g.setColor(Palettes.OUTLINE);
                g.setStroke(new BasicStroke((float) (0.8 * s)));
                g.draw(r);
            }
            case LineSymbol ls -> {
                var line = new Line2D.Double(x, y + h / 2, x + w, y + h / 2);
                if (ls.style().roads().isEmpty()) {
                    g.setColor(ls.style().color());
                    g.setStroke(stroke(ls.style(), ls.lineClass(), s));
                    g.draw(line);
                } else {
                    drawRoad(g, line, ls.style(), ls.lineClass(), 65, s);
                }
            }
            case MinorEdgeSymbol ignored -> drawMinorEdges(g,
                    List.of(new Line2D.Double(x + 3 * s, y + h / 2, x + w - 3 * s, y + h / 2)), 1.4 * s, s);
            case Scene.AreaSymbol ignored -> {
                Line2D seg = new Line2D.Double(x + 2 * s, y + h / 2, x + w - 2 * s, y + h / 2);
                g.setColor(new Color(255, 255, 255, 220));
                g.setStroke(new BasicStroke((float) (6.4 * s), BasicStroke.CAP_ROUND, BasicStroke.JOIN_ROUND));
                g.draw(seg);
                g.setColor(AREA_OUTLINE);
                g.setStroke(new BasicStroke((float) (3.0 * s), BasicStroke.CAP_ROUND, BasicStroke.JOIN_ROUND));
                g.draw(seg);
            }
            case Scene.OutsideAreaSymbol o -> {
                fill(g, r, Fill.solid(o.fill()), s);
                g.setColor(AREA_VEIL);
                g.fill(r);
                g.setColor(Palettes.OUTLINE);
                g.setStroke(new BasicStroke((float) (0.8 * s)));
                g.draw(r);
            }
            case Scene.DotSymbol ignored -> {
                double radius = 2.8 * s;
                Shape dot = new Ellipse2D.Double(x + w / 2 - radius, y + h / 2 - radius, 2 * radius, 2 * radius);
                g.setColor(Color.WHITE);
                g.setStroke(new BasicStroke((float) (1.2 * s)));
                g.draw(dot);
                g.setColor(Palettes.TEXT);
                g.fill(dot);
            }
            case EdgeSymbol es -> {
                double core = 2.6 * s;
                Line2D seg = new Line2D.Double(x + 3 * s, y + h / 2, x + w - 3 * s, y + h / 2);
                g.setColor(EDGE_CASING);
                g.setStroke(new BasicStroke((float) (core + 1.6 * s), BasicStroke.CAP_ROUND, BasicStroke.JOIN_ROUND));
                g.draw(seg);
                drawEdgeCore(g, seg, es.kind(), core);
            }
            case SelectSymbol ignored -> {
                g.setColor(Color.WHITE);
                g.setStroke(new BasicStroke((float) (5 * s)));
                g.draw(r);
                g.setColor(Palettes.SELECT);
                g.setStroke(new BasicStroke((float) (2.5 * s)));
                g.draw(r);
            }
            default -> {
                // text only
            }
        }
    }

    static List<String> wrap(String text, FontMetrics fm, int maxW) {
        List<String> out = new ArrayList<>();
        if (text == null || text.isBlank()) {
            return out;
        }
        StringBuilder line = new StringBuilder();
        for (String word : text.strip().split("\\s+")) {
            String candidate = line.isEmpty() ? word : line + " " + word;
            if (fm.stringWidth(candidate) <= maxW) {
                line.setLength(0);
                line.append(candidate);
            } else {
                if (!line.isEmpty()) {
                    out.add(line.toString());
                }
                line.setLength(0);
                while (fm.stringWidth(word) > maxW) {
                    int end = fittingPrefix(word, fm, maxW);
                    out.add(word.substring(0, end));
                    word = word.substring(end);
                }
                line.append(word);
            }
        }
        if (!line.isEmpty()) {
            out.add(line.toString());
        }
        return out;
    }

    /** Prefer to split after a URL separator, with a code point boundary as the fallback. */
    private static int fittingPrefix(String word, FontMetrics fm, int maxW) {
        int fit = 0;
        int separator = 0;
        while (fit < word.length()) {
            int cp = word.codePointAt(fit);
            int next = fit + Character.charCount(cp);
            if (fm.stringWidth(word.substring(0, next)) > maxW) {
                break;
            }
            fit = next;
            if (cp == '/' || cp == '-' || cp == '.') {
                separator = fit;
            }
        }
        return separator > 0 ? separator : Math.max(fit, Character.charCount(word.codePointAt(0)));
    }

    private static String ellipsize(String text, FontMetrics fm, int maxW) {
        if (text == null) {
            return "";
        }
        if (fm.stringWidth(text) <= maxW) {
            return text;
        }
        String t = text;
        while (!t.isEmpty() && fm.stringWidth(t + "…") > maxW) {
            t = t.substring(0, t.length() - 1);
        }
        return t + "…";
    }
}
