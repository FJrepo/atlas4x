package dev.atlas4x.cli.render;

import dev.atlas4x.cli.release.Model.Metric;
import dev.atlas4x.cli.release.Release;
import dev.atlas4x.cli.render.Scene.LineStyle;
import dev.atlas4x.cli.render.Scene.RoadPaint;
import dev.atlas4x.core.grid.Hex;
import dev.atlas4x.core.grid.HexGrid;
import dev.atlas4x.core.grid.Point;
import java.awt.Color;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.text.DecimalFormat;
import java.text.DecimalFormatSymbols;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.Collection;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;

/** Shared helpers for building scenes: texts, number format, line styles, extents, file output. */
public final class SceneSupport {

    private static final String OSM_CREDIT = "© OpenStreetMap contributors";
    static final String OSM_MAP_CREDIT = OSM_CREDIT + " · openstreetmap.org/copyright";

    private SceneSupport() {
    }

    /** The metric attributions and release notices that need to travel with a standalone image. */
    static List<String> mapCredits(Release release, Collection<String> metricSources) {
        var lines = new LinkedHashSet<String>();
        if (release.credit("osm") != null || release.credit("osm-fog-boundaries") != null) {
            lines.add(OSM_MAP_CREDIT);
        }
        for (var credit : release.credits()) {
            if (metricSources.contains(credit.source()) || !credit.notices().isEmpty()
                    || credit.source().startsWith("gisco-")) {
                String attribution = credit.attribution();
                if (attribution == null || !attribution.equals(OSM_CREDIT) || !lines.contains(OSM_MAP_CREDIT)) {
                    lines.add(attribution == null ? credit.source() : attribution);
                }
                lines.addAll(credit.notices());
            }
        }
        return List.copyOf(lines);
    }

    /** Drawing order of {@code --lines all}: area-like layers first, country borders last. */
    public static final List<String> LINE_ORDER =
            List.of("borders-municipality", "rivers", "roads-major", "rail", "borders-country");

    private static final Map<String, LineStyle> LINE_STYLES = Map.of(
            "rivers", new LineStyle(new Color(0x357e98), 3.0, null),
            "borders-country", new LineStyle(new Color(0x1f1f1f), 2.4, null),
            "borders-municipality", new LineStyle(new Color(0x5a5a5a), 0.9, new float[] {4f, 3f}),
            "rail", new LineStyle(new Color(0x111111), 1.6, new float[] {6f, 3.5f}));
    private static final LineStyle OTHER_LINES = new LineStyle(new Color(0x444444), 1.4, null);

    public static LineStyle lineStyle(String layer) {
        return LINE_STYLES.getOrDefault(layer, OTHER_LINES);
    }

    static LineStyle roadStyle(boolean population) {
        Color populationCasing = new Color(0x99536477, true);
        Color casing = new Color(0x283949);
        Color primary = new Color(0xe6c477);
        return new LineStyle(primary, 0, null, List.of(
                new RoadPaint(new Color(0xffe2ac), 0.027, 2, 4.5, casing, 2),
                new RoadPaint(new Color(0xe2af72), 0.022, 1.45, 3.5, casing, 2),
                new RoadPaint(primary, 0.018 / Math.sqrt(3), 0.5, Double.MAX_VALUE,
                        populationCasing, population ? 2 : 0)));
    }

    /** English or German text. */
    public static String t(String lang, String en, String de) {
        return "de".equals(lang) ? de : en;
    }

    static String unitLabel(String unit, String lang) {
        if (unit == null) {
            return "";
        }
        if (!"de".equals(lang)) {
            return unit;
        }
        return switch (unit) {
            case "class" -> "";
            case "persons" -> "Personen";
            case "persons/km²" -> "Personen/km²";
            case "share" -> "Anteil";
            case "monuments" -> "Denkmale";
            case "site" -> "Stätte";
            case "sites" -> "Stätten";
            case "nights" -> "Nächtigungen";
            case "nights/resident" -> "Nächtigungen je Einwohner";
            case "jobs" -> "Arbeitsplätze";
            case "MIO EUR" -> "Mio. €";
            default -> unit;
        };
    }

    static String methodLabel(String method, String lang) {
        if (!"de".equals(lang)) {
            return method;
        }
        return switch (method) {
            case "measured" -> "gemessen";
            case "modelled" -> "modelliert";
            case "rule" -> "regelbasiert";
            default -> method;
        };
    }

    static String referencePeriod(Metric metric, String lang) {
        if (!"de".equals(lang) || metric.referencePeriodByArea().isEmpty()) {
            return metric.referencePeriod();
        }
        var formatter = DateTimeFormatter.ofPattern("d.M.uuuu", Locale.GERMAN);
        List<String> periods = new ArrayList<>();
        var neighbourDates = new LinkedHashSet<String>();
        for (var area : metric.referencePeriodByArea()) {
            String date = formatter.format(area.date());
            if ("full".equals(area.scope())) {
                periods.add(Locale.of("", area.iso()).getDisplayCountry(Locale.GERMAN) + ": " + date);
            } else {
                neighbourDates.add(date);
            }
        }
        neighbourDates.forEach(date -> periods.add("Nachbargebiete: " + date));
        return String.join(" · ", periods);
    }

    /** Human label of a missing-value status code ({@code null} = no status given). */
    public static String statusLabel(String status, String lang) {
        if (status == null) {
            return t(lang, "no value", "kein Wert");
        }
        return switch (status) {
            case "suppressed" -> t(lang, "suppressed (confidentiality)", "Aus Geheimhaltungsgründen nicht veröffentlicht");
            case "not_reported" -> t(lang, "not reported", "nicht gemeldet");
            case "missing" -> t(lang, "missing", "fehlt");
            case "outside" -> t(lang, "outside the data area", "außerhalb des Datengebiets");
            default -> status;
        };
    }

    /** Locale-independent number format: grouping ',' and at most 3 decimals (fewer for large values). */
    public static String num(double v) {
        return num(v, "en");
    }

    static String num(double v, String lang) {
        if (!Double.isFinite(v)) {
            return String.valueOf(v);
        }
        String pattern = Math.abs(v) >= 1000 ? "#,##0" : Math.abs(v) >= 10 ? "#,##0.#" : "#,##0.###";
        DecimalFormat f = new DecimalFormat(pattern,
                DecimalFormatSymbols.getInstance("de".equals(lang) ? Locale.GERMAN : Locale.ROOT));
        String s = f.format(v);
        return "-0".equals(s) ? "0" : s;
    }

    /** Signed number ({@code +12}, {@code -3.5}, {@code 0}). */
    public static String signed(double v) {
        return v > 0 ? "+" + num(v) : num(v);
    }

    /** Extent of the cells of the given tiles plus a margin of 2 % of the larger side. */
    public static double[] extent(Collection<Hex> hexes) {
        return extent(hexes, null);
    }

    static double[] extent(Collection<Hex> hexes, Double padding) {
        HexGrid grid = HexGrid.eu3035();
        double minX = Double.POSITIVE_INFINITY;
        double minY = Double.POSITIVE_INFINITY;
        double maxX = Double.NEGATIVE_INFINITY;
        double maxY = Double.NEGATIVE_INFINITY;
        for (Hex h : hexes) {
            for (Point p : grid.vertices(h)) {
                minX = Math.min(minX, p.x());
                minY = Math.min(minY, p.y());
                maxX = Math.max(maxX, p.x());
                maxY = Math.max(maxY, p.y());
            }
        }
        if (minX > maxX) {
            throw new IllegalArgumentException("no tiles to draw");
        }
        double pad = padding != null ? padding : 0.02 * Math.max(maxX - minX, maxY - minY);
        return new double[] {minX - pad, minY - pad, maxX + pad, maxY + pad};
    }

    /** Parses {@code minX,minY,maxX,maxY}. */
    public static double[] parseBbox(String value) {
        double[] b = parseNumbers(value, 4, "--bbox");
        if (!(b[0] < b[2]) || !(b[1] < b[3])) {
            throw new IllegalArgumentException("--bbox min must be < max: " + value);
        }
        return b;
    }

    /** Parses {@code n} comma-separated finite numbers. */
    public static double[] parseNumbers(String value, int n, String option) {
        String[] parts = value.split(",", -1);
        if (parts.length != n) {
            throw new IllegalArgumentException(option + " needs " + n + " comma-separated numbers: " + value);
        }
        double[] out = new double[n];
        for (int i = 0; i < n; i++) {
            try {
                out[i] = Double.parseDouble(parts[i].trim());
            } catch (NumberFormatException e) {
                throw new IllegalArgumentException(option + ": not a number: " + parts[i]);
            }
            if (!Double.isFinite(out[i])) {
                throw new IllegalArgumentException(option + ": not a finite number: " + parts[i]);
            }
        }
        return out;
    }

    /** Writes bytes atomically (sibling temp file + move). */
    public static void writeAtomically(Path out, byte[] bytes) throws IOException {
        Path abs = out.toAbsolutePath();
        Path dir = abs.getParent();
        if (dir != null) {
            Files.createDirectories(dir);
        }
        Path tmp = abs.resolveSibling("." + abs.getFileName() + "." + ProcessHandle.current().pid() + ".tmp");
        try {
            Files.write(tmp, bytes);
            Files.move(tmp, abs, StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE);
        } finally {
            Files.deleteIfExists(tmp);
        }
    }
}
