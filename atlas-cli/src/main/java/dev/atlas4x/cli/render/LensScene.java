package dev.atlas4x.cli.render;

import static dev.atlas4x.cli.render.SceneSupport.num;
import static dev.atlas4x.cli.render.SceneSupport.t;

import dev.atlas4x.cli.release.Model.AdminUnit;
import dev.atlas4x.cli.release.Model.Category;
import dev.atlas4x.cli.release.Model.Lens;
import dev.atlas4x.cli.release.Model.LineLayer;
import dev.atlas4x.cli.release.Model.Metric;
import dev.atlas4x.cli.release.MetricValues;
import dev.atlas4x.cli.release.Release;
import dev.atlas4x.cli.render.Scene.Fill;
import dev.atlas4x.cli.render.Scene.FillSymbol;
import dev.atlas4x.cli.render.Scene.Hatch;
import dev.atlas4x.cli.render.Scene.LegendEntry;
import dev.atlas4x.cli.render.Scene.LegendSection;
import dev.atlas4x.cli.render.Scene.EdgeKind;
import dev.atlas4x.cli.render.Scene.EdgeSymbol;
import dev.atlas4x.cli.render.Scene.MinorEdgeSymbol;
import dev.atlas4x.cli.render.Scene.LineStyle;
import dev.atlas4x.cli.render.Scene.LineSymbol;
import dev.atlas4x.cli.render.Scene.SceneEdge;
import dev.atlas4x.cli.render.Scene.PlaceLabel;
import dev.atlas4x.cli.render.Scene.SceneLines;
import dev.atlas4x.cli.render.Scene.SceneTile;
import dev.atlas4x.cli.render.Scene.SelectSymbol;
import dev.atlas4x.core.grid.Hex;
import dev.atlas4x.core.grid.HexGrid;
import java.awt.Color;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.TreeMap;
import java.util.TreeSet;
import java.util.function.DoubleFunction;

/**
 * Builds the {@link Scene} of one lens of one release.
 *
 * <p>Classification: categorical lenses use the metric's {@code scale.categories} colours. Sequential lenses use
 * {@code scale.breaks} as class lower bounds (values below the first break fall into the first class); without breaks,
 * or for {@code perCapitaOf} lenses, six classes are derived from the data (quantiles for {@code quantile} scales,
 * equal intervals otherwise). Temperature is centred on the tile mean. Other diverging lenses are centred on zero.
 */
public final class LensScene {

    static final int DERIVED_CLASSES = 6;

    private LensScene() {
    }

    /**
     * Options of {@code atlas render} besides the release and lens.
     *
     * @param corridors corridor edges to draw (see {@link CorridorEdges}), or null for none
     * @param area      custom name of the map extent, appended to the title and naming the counted area;
     *                  null derives "around &lt;largest municipality&gt;" for a bbox and nothing for the full extent
     * @param title     the whole title line instead of the derived one, or null
     * @param adminArea resolved unit and its tile membership, or null for a full release or custom crop
     */
    public record Options(String lang, double[] bbox, boolean labels, List<String> lines, Hex selected,
            List<SceneEdge> corridors, String area, String title, AdminArea adminArea) {

        public Options(String lang, double[] bbox, boolean labels, List<String> lines, Hex selected) {
            this(lang, bbox, labels, lines, selected, null, null, null);
        }

        public Options(String lang, double[] bbox, boolean labels, List<String> lines, Hex selected,
                List<SceneEdge> corridors, String area, String title) {
            this(lang, bbox, labels, lines, selected, corridors, area, title, null);
        }
    }

    public static Scene build(Release rel, Lens lens, Options o) {
        String lang = o.lang();
        Metric m = rel.metric(lens.metric());
        Metric den = lens.perCapitaOf() != null ? rel.metric(lens.perCapitaOf()) : null;
        MetricValues absolute = rel.values(m.id());
        MetricValues v = den == null ? absolute : perCapita(absolute, rel.values(den.id()));
        int n = rel.tileCount();
        boolean[] counted = countedTiles(rel, o.bbox(), o.adminArea());

        double[] value = new double[n];
        boolean[] present = new boolean[n];
        for (int i = 0; i < n; i++) {
            if (!m.categorical() && !v.isNull(i)) {
                value[i] = v.number(i);
                present[i] = true;
            }
        }

        List<SceneTile> tiles = new ArrayList<>(n);
        List<LegendEntry> valueEntries = new ArrayList<>();
        Fill[] fills = new Fill[n];
        boolean diverging = !m.categorical() && "diverging".equals(lens.palette());
        Color sampleColor;
        String paletteNote;
        if (m.categorical()) {
            Map<String, Integer> counts = new TreeMap<>();
            Map<String, Integer> fogCounts = new HashMap<>();
            for (int i = 0; i < n; i++) {
                String code = v.code(i);
                if (code != null) {
                    if (counted[i]) {
                        counts.merge(code, 1, Integer::sum);
                    }
                    if (rel.fog(i)) {
                        fogCounts.merge(code, 1, Integer::sum);
                    }
                    fills[i] = Fill.solid(new Color(m.scale().category(code).rgb()));
                }
            }
            for (Category c : m.scale().categories()) {
                valueEntries.add(new LegendEntry(new FillSymbol(Fill.solid(new Color(c.rgb()))),
                        c.label().get(lang), num(counts.getOrDefault(c.code(), 0), lang)));
            }
            sampleColor = m.scale().categories().stream()
                    .max(Comparator.comparingInt(c -> fogCounts.getOrDefault(c.code(), 0)))
                    .map(c -> new Color(c.rgb())).orElse(Palettes.NO_VALUE);
            paletteNote = t(lang, "Colours: categories of the metric", "Farben: Kategorien der Kennzahl");
        } else if (diverging) {
            boolean temperature = "climate.temperature".equals(m.id());
            ContinuousScale scale = continuousScale(value, present, temperature);
            DoubleFunction<Color> palette = temperature ? Palettes::temperature : Palettes::diverging;
            for (int i = 0; i < n; i++) {
                if (present[i]) {
                    fills[i] = Fill.solid(palette.apply(scale.normalize(value[i])));
                }
            }
            String centre = num(scale.mean(), lang);
            if (temperature) {
                centre = num(Math.round(scale.mean() * 10) / 10.0, lang) + t(lang, " mean", " Mittel");
            }
            String marks = scale.low() == scale.high() ? centre
                    : num(scale.low(), lang) + "   …   " + centre + "   …   " + num(scale.high(), lang);
            valueEntries.add(new LegendEntry(Palettes.gradient(palette, scale.normalize(scale.low()),
                    scale.normalize(scale.high())), marks));
            sampleColor = palette.apply(0.5);
            paletteNote = temperature
                    ? t(lang, "Palette: blue–red around the release tile mean",
                            "Farben: Blau–Rot um das Mittel der Kartenfelder")
                    : t(lang, "Palette: ColorBrewer RdBu (blue = negative, red = positive)",
                            "Palette: ColorBrewer RdBu (blau = negativ, rot = positiv)");
        } else {
            double[] breaks = m.scale().breaks();
            boolean derived = breaks.length == 0 || den != null;
            if (derived) {
                breaks = deriveBreaks(value, present, "quantile".equals(m.scale().type()));
            } else {
                breaks = Palettes.mapClassBreaks(m.id(), breaks);
            }
            int classes = Math.max(1, breaks.length);
            int[] counts = new int[classes];
            Fill[] classFills = new Fill[classes];
            for (int c = 0; c < classes; c++) {
                classFills[c] = Fill.solid(Palettes.sequentialClass(m.id(), c, classes));
            }
            for (int i = 0; i < n; i++) {
                if (present[i]) {
                    int c = classOf(value[i], breaks);
                    if (counted[i]) {
                        counts[c]++;
                    }
                    fills[i] = classFills[c];
                }
            }
            for (int c = 0; c < classes; c++) {
                String range = breaks.length == 0 ? t(lang, "all values", "alle Werte")
                        : c < classes - 1 ? num(breaks[c], lang) + " – " + num(breaks[c + 1], lang)
                        : "≥ " + num(breaks[c], lang);
                valueEntries.add(new LegendEntry(new FillSymbol(classFills[c]),
                        range, num(counts[c], lang)));
            }
            sampleColor = classFills[classes / 2].color();
            paletteNote = t(lang, "Palette: metric family (dark = low, bright = high)",
                    "Farben: Kennzahlfamilie (dunkel = wenig, hell = viel)")
                    + (derived ? t(lang, "; classes derived from the data", "; Klassen aus den Daten abgeleitet") : "");
        }

        boolean[] water = waterTiles(rel);
        Set<Integer> shapedWaterTiles = new HashSet<>();
        rel.lakeShapes().forEach(lake -> shapedWaterTiles.addAll(lake.waterTiles()));
        boolean terrainLens = "terrain.class".equals(m.id());
        Map<String, Integer> nullCounts = new TreeMap<>(); // "" = null without status
        boolean hasFog = false;
        for (int i = 0; i < n; i++) {
            Fill f = fills[i];
            if (terrainLens && shapedWaterTiles.contains(i)) {
                f = Fill.solid(new Color(0xb4b789));
            }
            if (f == null) {
                String status = v.status(i);
                if (counted[i]) {
                    nullCounts.merge(status == null ? "" : status, 1, Integer::sum);
                }
                f = nullFill(status);
            } else if (rel.fog(i)) {
                f = new Fill(Palettes.fog(f.color()), f.hatch(), f.hatchColor());
                hasFog = true;
            }
            tiles.add(new SceneTile(rel.hex(i), f, rel.fog(i),
                    water != null && water[i] && !shapedWaterTiles.contains(i)));
        }

        List<LegendSection> legend = new ArrayList<>();
        LegendSection legendCorridors = null;
        String unit = SceneSupport.unitLabel(m.unit(), lang);
        if (!unit.isEmpty() && den != null) {
            String denUnit = "persons".equals(den.unit()) ? t(lang, "persons", "Person")
                    : SceneSupport.unitLabel(den.unit(), lang);
            unit += " " + t(lang, "per", "je") + " " + (denUnit.isEmpty() ? den.id() : denUnit);
        }
        String heading = lens.label().get(lang).equals(m.label().get(lang)) ? m.label().get(lang)
                : lens.label().get(lang) + ": " + m.label().get(lang);
        String world = rel.manifest().title().get(lang);
        String area = o.adminArea() != null ? o.adminArea().unit().name()
                : o.area() != null && !o.area().isBlank() ? o.area().strip()
                : o.bbox() != null ? derivedArea(rel, o.bbox(), lang) : null;
        String countNote = diverging ? null : o.adminArea() != null ? areaCountNote(area, lang)
                : countNote(world, area, o.bbox() != null, lang);
        legend.add(new LegendSection(unit.isEmpty() ? heading : heading + " (" + unit + ")", countNote, valueEntries));
        if (!nullCounts.isEmpty()) {
            List<LegendEntry> entries = new ArrayList<>();
            nullCounts.forEach((st, c) -> {
                String code = st.isEmpty() ? null : st;
                entries.add(new LegendEntry(new FillSymbol(nullFill(code)), SceneSupport.statusLabel(code, lang),
                        num(c, lang)));
            });
            legend.add(new LegendSection(t(lang, "No value", "Kein Wert"), entries));
        }

        List<LegendEntry> mapEntries = new ArrayList<>();
        if (!terrainLens && !rel.lakeShapes().isEmpty()) {
            mapEntries.add(new LegendEntry(new FillSymbol(Fill.solid(MapRenderer.LAKE_FILL)), t(lang, "Water", "Wasser")));
        }
        Scene.AreaFrame frame = null;
        if (o.adminArea() != null) {
            List<Hex> frameTiles = new ArrayList<>();
            boolean outside = false;
            for (int i = 0; i < n; i++) {
                if (counted[i]) {
                    frameTiles.add(rel.hex(i));
                } else if (!rel.fog(i)) {
                    outside = true;
                }
            }
            frame = new Scene.AreaFrame(area, frameTiles);
            mapEntries.add(new LegendEntry(new Scene.AreaSymbol(), t(lang,
                    area + ": outline of the tiles assigned to it (largest area share)",
                    area + ": Umriss der zugeordneten Kartenfelder (größter Flächenanteil)")));
            if (outside) {
                mapEntries.add(new LegendEntry(new Scene.OutsideAreaSymbol(sampleColor), t(lang,
                        "Outside " + area + " — lightened", "Außerhalb von " + area + " — aufgehellt")));
            }
        }
        if (hasFog) {
            mapEntries.add(new LegendEntry(new FillSymbol(Fill.solid(Palettes.fog(sampleColor))),
                    t(lang, "Neighbour / outside coverage — colours desaturated, excluded from tile counts",
                            "Nachbargebiet / außerhalb der Abdeckung — Farben entsättigt, von der Zählung ausgenommen")));
            if (o.lines().stream().anyMatch(name -> !"borders-country".equals(name))) {
                mapEntries.add(new LegendEntry(new Scene.NoSymbol(), o.lines().contains("rail")
                        ? t(lang, "Railways and other line layers fade in neighbour tiles. Country borders stay solid.",
                                "Bahnstrecken und andere Linien verblassen im Nachbargebiet. Staatsgrenzen bleiben kräftig.")
                        : t(lang, "Line layers fade in neighbour tiles. Country borders stay solid.",
                                "Linien verblassen im Nachbargebiet. Staatsgrenzen bleiben kräftig.")));
            }
        }
        List<SceneLines> lines = new ArrayList<>();
        for (String name : o.lines()) {
            LineLayer layer = rel.lines().get(name);
            boolean roads = "roads-major".equals(name);
            LineStyle style = roads ? SceneSupport.roadStyle("population".equals(lens.id()))
                    : SceneSupport.lineStyle(name);
            lines.add(new SceneLines(layer, style));
            Set<Integer> classes = new TreeSet<>();
            layer.features().forEach(f -> classes.add(LineStyle.clampClass(f.lineClass())));
            if (!roads && classes.size() <= 1) {
                mapEntries.add(new LegendEntry(new LineSymbol(style, classes.isEmpty() ? 1 : classes.iterator().next()),
                        lineLabel(name, lang)));
            } else {
                for (int c : classes) {
                    mapEntries.add(new LegendEntry(new LineSymbol(style, c), lineClassLabel(name, c, lang)));
                }
            }
        }
        List<SceneEdge> edges = o.corridors() == null ? List.of() : o.corridors();
        if (o.corridors() != null) {
            Set<EdgeKind> kinds = new TreeSet<>();
            boolean minor = false;
            for (SceneEdge e : edges) {
                if (e.keyEdge()) {
                    kinds.add(e.kind());
                } else {
                    minor = true;
                }
            }
            List<LegendEntry> corridorEntries = new ArrayList<>();
            for (EdgeKind k : EdgeKind.values()) {
                if (kinds.contains(k)) {
                    corridorEntries.add(new LegendEntry(new EdgeSymbol(k), corridorLabel(k, lang)));
                }
            }
            if (minor) {
                corridorEntries.add(new LegendEntry(new MinorEdgeSymbol(), t(lang,
                        "Corridor between two passable tiles (any kind)",
                        "Korridor zwischen zwei passierbaren Kartenfeldern (jede Art)")));
            }
            legendCorridors = new LegendSection(t(lang, "Corridors (edges between tile centres)",
                    "Korridore (Kanten zwischen Kartenfeldmitten)"),
                    t(lang, "Corridors can make impassable crossings passable. Road corridors can follow "
                            + "secondary and tertiary roads omitted from the road lines. "
                            + "Corridors appear where an edge touches a full-coverage tile.",
                            "Korridore können unpassierbare Übergänge passierbar machen. "
                            + "Straßenkorridore können Sekundär- und Tertiärstraßen folgen, die in den Straßenlinien fehlen. "
                            + "Korridore erscheinen an Kanten, die ein voll abgedecktes Kartenfeld berühren.")
                            + (hasFog ? t(lang, " Corridors fade over neighbour tiles.",
                                    " Korridore verblassen im Nachbargebiet.") : ""),
                    corridorEntries, t(lang, "Bold corridors make an impassable crossing passable.",
                            "Kräftige Korridore machen einen unpassierbaren Übergang passierbar."));
        }
        List<PlaceLabel> labels = o.labels() ? labels(rel, o.adminArea()) : List.of();
        if (!labels.isEmpty()) {
            mapEntries.add(new LegendEntry(new Scene.DotSymbol(), t(lang,
                    "Place names: the dot marks the municipality's most populous tile",
                    "Ortsnamen: Der Punkt markiert das bevölkerungsreichste Kartenfeld der Gemeinde")));
        }
        if (o.selected() != null) {
            mapEntries.add(new LegendEntry(new SelectSymbol(),
                    t(lang, "Selected tile ", "Ausgewähltes Kartenfeld ") + o.selected().key()));
        }
        if (legendCorridors != null) {
            legend.add(legendCorridors);
        }
        if (!mapEntries.isEmpty()) {
            legend.add(new LegendSection(t(lang, "Map", "Karte"), mapEntries));
        }

        double[] bbox = o.bbox() != null ? o.bbox()
                : SceneSupport.extent(tiles.stream().map(SceneTile::hex).toList());

        String title = o.title() != null && !o.title().isBlank() ? o.title().strip()
                : world + " — " + lens.label().get(lang) + (area != null ? " · " + area : "");
        String period = SceneSupport.referencePeriod(m, lang);
        String subtitle = rel.manifest().releaseId() + " · " + t(lang, "lens ", "Kartenansicht ") + lens.id() + " → "
                + m.id() + (den != null ? " / " + den.id() : "")
                + (m.method() != null && (!"rule".equals(m.method()) || "de".equals(lang))
                        ? " · " + SceneSupport.methodLabel(m.method(), lang) : "")
                + (period != null ? " · " + period : "")
                + " · " + num(rel.tileCount(), lang) + t(lang, " tiles", " Kartenfelder");

        List<String> footer = new ArrayList<>();
        footer.add(paletteNote + ".");
        Set<String> sources = new LinkedHashSet<>(m.sources());
        if (den != null) {
            sources.addAll(den.sources());
        }
        if (!rel.lakeShapes().isEmpty()) {
            sources.add("osm");
        }
        footer.addAll(SceneSupport.mapCredits(rel, sources));
        footer.add(t(lang, "Grid ", "Raster ") + rel.manifest().gridId() + ", EPSG:3035, "
                + t(lang, "grid north up.", "Gitternord oben."));
        return new Scene(title, subtitle, bbox, tiles, lines, edges, labels, o.selected(), legend, footer, frame,
                rel.lakeShapes());
    }

    static MetricValues perCapita(MetricValues numerator, MetricValues denominator) {
        double[] values = new double[numerator.size()];
        boolean[] present = new boolean[numerator.size()];
        Map<Integer, String> statuses = new TreeMap<>();
        for (int i = 0; i < values.length; i++) {
            boolean denominatorMissing = denominator.isNull(i);
            if (!denominatorMissing && denominator.number(i) == 0) {
                statuses.put(i, "missing");
                continue;
            }
            if (numerator.isNull(i) || denominatorMissing) {
                String status = numerator.status(i);
                statuses.put(i, Objects.requireNonNullElse(status != null ? status : denominator.status(i), "missing"));
                continue;
            }
            values[i] = numerator.number(i) / denominator.number(i);
            present[i] = Double.isFinite(values[i]);
            if (!present[i]) {
                statuses.put(i, "missing");
            }
        }
        return MetricValues.numeric(numerator.metric(), values, present, statuses);
    }

    static Fill nullFill(String status) {
        return "outside".equals(status) ? Fill.solid(Palettes.OUTSIDE)
                : new Fill(Palettes.NO_VALUE, Hatch.FORWARD, Palettes.NO_VALUE_HATCH);
    }

    record ContinuousScale(double mean, double radius, double low, double high) {
        double normalize(double value) {
            return radius == 0 ? 0 : (value - mean) / radius;
        }
    }

    static ContinuousScale continuousScale(double[] values, boolean[] present, boolean temperature) {
        double[] sorted = sortedValues(values, present);
        if (sorted.length == 0) {
            return new ContinuousScale(0, 0, 0, 0);
        }
        double min = sorted[0];
        double max = sorted[sorted.length - 1];
        if (!temperature) {
            double radius = Math.max(Math.abs(min), Math.abs(max));
            return new ContinuousScale(0, radius, -radius, radius);
        }
        double sum = 0;
        for (double value : sorted) {
            sum += value;
        }
        double mean = min == max ? min : sum / sorted.length;
        double p02 = sorted[(int) (0.02 * sorted.length)];
        double p98 = sorted[(int) (0.98 * sorted.length)];
        double radius = Math.ceil(Math.max(mean - p02, p98 - mean));
        return new ContinuousScale(mean, radius, Math.max(min, mean - radius), Math.min(max, mean + radius));
    }

    /** Index of the class of {@code v}: the last break not above v (values below the first break: class 0). */
    static int classOf(double v, double[] breaks) {
        int c = 0;
        for (int i = 1; i < breaks.length; i++) {
            if (v >= breaks[i]) {
                c = i;
            }
        }
        return c;
    }

    private static double[] sortedValues(double[] value, boolean[] present) {
        double[] sorted = new double[value.length];
        int count = 0;
        for (int i = 0; i < value.length; i++) {
            if (present[i]) {
                sorted[count++] = value[i];
            }
        }
        Arrays.sort(sorted, 0, count);
        return Arrays.copyOf(sorted, count);
    }

    /** Up to six class lower bounds from the data: quantiles or equal intervals; distinct and increasing. */
    static double[] deriveBreaks(double[] value, boolean[] present, boolean quantile) {
        double[] sorted = sortedValues(value, present);
        int k = sorted.length;
        if (k == 0) {
            return new double[0];
        }
        double[] raw = new double[DERIVED_CLASSES];
        for (int c = 0; c < DERIVED_CLASSES; c++) {
            raw[c] = quantile
                    ? sorted[(int) Math.floor((double) c * k / DERIVED_CLASSES)]
                    : sorted[0] + (sorted[k - 1] - sorted[0]) * c / DERIVED_CLASSES;
        }
        return Arrays.stream(raw).distinct().sorted().toArray();
    }

    static String lineLabel(String layer, String lang) {
        return switch (layer) {
            case "rivers" -> t(lang, "Rivers", "Flüsse");
            case "borders-country" -> t(lang, "Country borders", "Staatsgrenzen");
            case "borders-municipality" -> t(lang, "Municipality borders", "Gemeindegrenzen");
            case "roads-major" -> t(lang, "Major roads", "Hauptstraßen");
            case "rail" -> t(lang, "Railways", "Bahnstrecken");
            default -> layer;
        };
    }

    static String lineClassLabel(String layer, int lineClass, String lang) {
        return switch (layer + ":" + lineClass) {
            case "rivers:1" -> t(lang, "Major rivers (≥ 50 km)", "Große Flüsse (≥ 50 km)");
            case "rivers:2" -> t(lang, "Other rivers", "Weitere Flüsse");
            case "roads-major:1" -> t(lang, "Motorways", "Autobahnen");
            case "roads-major:2" -> t(lang, "Expressways", "Schnellstraßen");
            case "roads-major:3" -> t(lang, "Primary roads", "Hauptstraßen");
            case "rail:1" -> t(lang, "Main railways", "Hauptbahnen");
            case "rail:2" -> t(lang, "Branch railways", "Nebenbahnen");
            default -> lineLabel(layer, lang) + " (" + t(lang, "class ", "Klasse ") + lineClass + ")";
        };
    }

    static String corridorLabel(EdgeKind kind, String lang) {
        return switch (kind) {
            case ROAD -> t(lang, "Road", "Straße");
            case RAIL -> t(lang, "Railway", "Bahn");
            case ROAD_RAIL -> t(lang, "Road and railway", "Straße und Bahn");
        };
    }

    /**
     * Tiles counted in the legend: full-coverage tiles ({@link Release#fog} false: at least 25 % of the tile in the
     * manifest's {@code full} countries, the same countries whose admin totals the web header shows) whose centre
     * lies inside the bbox (all of them without a bbox). Fog tiles are drawn but never counted.
     */
    private static boolean[] countedTiles(Release rel, double[] bbox, AdminArea area) {
        HexGrid grid = HexGrid.eu3035();
        boolean[] out = new boolean[rel.tileCount()];
        for (int i = 0; i < out.length; i++) {
            if (rel.fog(i)) {
                continue;
            }
            if (area != null) {
                out[i] = area.tiles().get(i);
                continue;
            }
            if (bbox != null) {
                var c = grid.center(rel.hex(i));
                if (c.x() < bbox[0] || c.x() > bbox[2] || c.y() < bbox[1] || c.y() > bbox[3]) {
                    continue;
                }
            }
            out[i] = true;
        }
        return out;
    }

    /** The note above the counted legend entries, naming the counted area. */
    static String countNote(String world, String area, boolean cropped, String lang) {
        if (!cropped) {
            return t(lang, "Tiles in " + world + " (full coverage only)", "Kartenfelder in " + world + " (nur volle Abdeckung)");
        }
        String view = area != null ? area : t(lang, "this view", "dieser Ausschnitt");
        return t(lang, "Tiles in " + world + " in view: " + view + " (full coverage only)",
                "Kartenfelder in " + world + " im Ausschnitt " + view + " (nur volle Abdeckung)");
    }

    /** The note above the counted legend entries of an admin area (majority assignment, see {@link AdminArea}). */
    static String areaCountNote(String area, String lang) {
        return t(lang, "Tiles in " + area + " (full coverage only). Each tile counts for the unit with the largest "
                + "share of its area, so neighbouring units never share a tile.",
                "Kartenfelder in " + area + " (nur volle Abdeckung). Jedes Kartenfeld zählt für die Einheit mit dem größten "
                + "Anteil an seiner Fläche, Nachbareinheiten teilen sich also kein Kartenfeld.");
    }

    /**
     * Water tiles of the release, independent of the lens: {@code terrain.class} = {@code water} when the release has
     * that metric, else null.
     */
    static boolean[] waterTiles(Release rel) {
        Metric terrain = rel.metric("terrain.class");
        if (terrain == null || !terrain.categorical()) {
            return null;
        }
        MetricValues values = rel.values(terrain.id());
        if (values == null) {
            return null;
        }
        boolean[] out = new boolean[rel.tileCount()];
        for (int i = 0; i < out.length; i++) {
            out[i] = "water".equals(values.code(i));
        }
        return out;
    }

    /** "around &lt;most populous full-coverage municipality with its label tile in the bbox&gt;", or null. */
    static String derivedArea(Release rel, double[] bbox, String lang) {
        HexGrid grid = HexGrid.eu3035();
        Set<String> full = fullCountries(rel);
        AdminUnit best = null;
        double bestPop = -1;
        for (AdminUnit u : rel.units()) {
            if (!"municipality".equals(u.level()) || !full.contains(u.iso())) {
                continue;
            }
            var tile = rel.settlementTile(u);
            if (tile.isEmpty() || rel.fog(tile.getAsInt())) {
                continue;
            }
            var c = grid.center(rel.hex(tile.getAsInt()));
            if (c.x() < bbox[0] || c.x() > bbox[2] || c.y() < bbox[1] || c.y() > bbox[3]) {
                continue;
            }
            double pop = rel.unitPopulation(u);
            if (pop > bestPop || (pop == bestPop && u.name().compareTo(best.name()) < 0)) {
                best = u;
                bestPop = pop;
            }
        }
        return best == null ? null : t(lang, "around ", "um ") + best.name();
    }

    /**
     * Municipality labels in {@link LabelPriority} order (region winners of full-coverage countries first, then by
     * population), anchored at their settlement tile centres, with their size tiers.
     */
    static List<PlaceLabel> labels(Release rel) {
        return labels(rel, null);
    }

    /**
     * Labels from lens-independent inputs only (admin units, fragments, tiles), so every lens of a view gets the same
     * label set. {@code area} marks which labels lie on tiles assigned to the framed unit.
     */
    static List<PlaceLabel> labels(Release rel, AdminArea area) {
        HexGrid grid = HexGrid.eu3035();
        Set<String> full = fullCountries(rel);
        Map<String, AdminUnit> byId = LabelPriority.byId(rel.units());
        Map<String, AdminUnit> municipalities = new HashMap<>();
        Set<String> covered = LabelPriority.coveredGroups(byId, full, rel.tileCount());
        List<LabelPriority.Candidate> candidates = new ArrayList<>();
        for (AdminUnit u : rel.units()) {
            if (!"municipality".equals(u.level()) || !full.contains(u.iso()) || rel.settlementTile(u).isEmpty()
                    || municipalities.putIfAbsent(u.id(), u) != null) {
                continue;
            }
            String region = LabelPriority.region(u, byId, full);
            String district = LabelPriority.district(u, byId, full);
            candidates.add(new LabelPriority.Candidate(u.id(), u.name(), covered.contains(region) ? region : null,
                    covered.contains(district) ? district : null, rel.unitPopulation(u)));
        }
        List<PlaceLabel> out = new ArrayList<>();
        for (LabelPriority.Ranked r : LabelPriority.rank(candidates)) {
            AdminUnit u = municipalities.get(r.candidate().id());
            int tile = rel.settlementTile(u).getAsInt();
            out.add(new PlaceLabel(u.name(), grid.center(rel.hex(tile)), r.tier(), r.regionWinner(),
                    r.districtWinner(), area == null || area.tiles().get(tile), r.overview()));
        }
        return out;
    }

    private static Set<String> fullCountries(Release rel) {
        Set<String> full = new HashSet<>();
        rel.manifest().countries().forEach(c -> {
            if ("full".equals(c.role())) {
                full.add(c.iso());
            }
        });
        return full;
    }
}
