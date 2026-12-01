package dev.atlas4x.cli.stage.sources;

import dev.atlas4x.cli.common.Mappers;
import dev.atlas4x.cli.stage.Rasters;
import dev.atlas4x.cli.stage.SourceReport;
import dev.atlas4x.cli.stage.SourceStager;
import dev.atlas4x.cli.stage.StageContext;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.TreeMap;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import tools.jackson.databind.JsonNode;

/**
 * GHSL R2023A, 100 m Mollweide (ESRI:54009) tiles → EPSG:3035 100 m on the staging grid. All tiles of one product
 * and epoch (e.g. {@code pop} 2020, tiles R4_C19 and R4_C20) are first mosaicked into one VRT ({@code gdalbuildvrt};
 * the tiles must share CRS and pixel size), then warped once with gdalwarp {@code -r sum} (area-weighted sum of the
 * overlapping source pixels), so extensive quantities (built-up m², persons) are conserved across tile seams; both
 * CRSs are equal-area with 1 ha pixels. NoData is preserved (never 0).
 *
 * <p>Checks per product and epoch, stored in {@code sum_check} (key: asset + epoch; the tile set is recorded):
 * <ul>
 *   <li>conservation: the totals over the release bbox before (mosaic, fractional pixel coverage of the reprojected
 *       bbox polygon) and after (staged raster) differ by at most {@link #TOLERANCE};</li>
 *   <li>coverage: the share of staged pixels over bbox + halo that have a value. Below 100 % a source tile is missing
 *       (or the source has NoData there): staging warns, and {@code atlas reconcile} treats those cells as missing
 *       coverage (tile metrics {@code missing}, allocation by fallback weights, docs/pipeline.md), never as 0.</li>
 * </ul>
 */
public final class GhslStager implements SourceStager {

    /** Max relative difference of bbox totals before/after warping. */
    static final double TOLERANCE = 0.01;

    static final List<String> ASSETS = List.of("built-s", "built-s-nres", "pop");

    private static final Pattern EPOCH = Pattern.compile("_E(\\d{4})_");
    private static final Pattern TILE = Pattern.compile("_(R\\d+_C\\d+)\\.(?:zip|tif)$");

    @Override
    public String source() {
        return "ghsl";
    }

    @Override
    public void stage(StageContext ctx, SourceReport report) throws Exception {
        String s = report.schema();
        Path dir = ctx.stagingDir().resolve("ghsl");
        Files.createDirectories(dir);
        Path tmp = ctx.tmpDir("ghsl");
        Path zone = Rasters.coreBboxZone(ctx, tmp);
        ctx.db().exec("CREATE TABLE " + s + ".sum_check (asset text NOT NULL, epoch text NOT NULL, tiles text[] NOT NULL, "
                + "raster text NOT NULL, unit text NOT NULL, source_sum double precision NOT NULL, staged_sum double "
                + "precision NOT NULL, rel_diff double precision NOT NULL, within_tolerance boolean NOT NULL, "
                + "coverage double precision NOT NULL, coverage_complete boolean NOT NULL, PRIMARY KEY (asset, epoch))");
        for (String asset : ASSETS) {
            for (Map.Entry<String, List<Path>> group : byEpoch(ctx.rawFiles(source(), asset)).entrySet()) {
                stageMosaic(ctx, report, s, dir, tmp, zone, asset, group.getKey(), group.getValue());
            }
        }
    }

    /** Raw ZIPs of one asset grouped by epoch (sorted by tile id within the epoch). */
    static Map<String, List<Path>> byEpoch(List<Path> zips) {
        Map<String, List<Path>> m = new TreeMap<>();
        for (Path zip : zips) {
            m.computeIfAbsent(epoch(zip.getFileName().toString()), k -> new ArrayList<>()).add(zip);
        }
        m.values().forEach(l -> l.sort(java.util.Comparator.comparing(p -> tileId(p.getFileName().toString()))));
        return m;
    }

    private void stageMosaic(StageContext ctx, SourceReport report, String s, Path dir, Path tmp, Path zone,
            String asset, String epoch, List<Path> zips) throws Exception {
        List<String> srcs = new ArrayList<>();
        List<String> tiles = new ArrayList<>();
        for (Path zip : zips) {
            String tif = zip.getFileName().toString().replaceFirst("\\.zip$", ".tif");
            srcs.add("/vsizip/" + zip + "/" + tif);
            tiles.add(tileId(tif));
        }
        requireSameGrid(ctx, srcs);
        String base = asset.replace('-', '_') + "_" + epoch;
        Path vrt = tmp.resolve(base + "_mosaic.vrt");
        List<String> args = new ArrayList<>(List.of("gdalbuildvrt", "-q", "-overwrite", vrt.toString()));
        args.addAll(srcs);
        ctx.tools().gdal(args);
        String outName = base + "_3035_100m.tif";
        Path out = dir.resolve(outName);
        Map<String, Object> d = Rasters.warpToStagingGrid(ctx, vrt.toString(), out, 100, "sum", "Float64", "-1");
        Path zoneSrc = Rasters.zoneInCrsOf(ctx, zone, vrt.toString(), tmp.resolve("core-bbox-" + asset + ".geojson"));
        double before = Rasters.zonalSum(ctx, vrt.toString(), zoneSrc);
        double after = Rasters.zonalSum(ctx, out.toString(), zone);
        double rel = before == 0 ? (after == 0 ? 0 : 1) : Math.abs(after - before) / Math.abs(before);
        String unit = asset.equals("pop") ? "persons" : "m2";
        double coverage = coverage(d);
        boolean complete = coverage >= 1 - 1e-12;
        d.put("asset", asset);
        d.put("epoch", epoch);
        d.put("tiles", tiles);
        d.put("unit", unit);
        Map<String, Object> sum = new LinkedHashMap<>();
        sum.put("sourceSumCoreBbox", round(before));
        sum.put("stagedSumCoreBbox", round(after));
        sum.put("relDiff", rel);
        sum.put("withinTolerance", rel <= TOLERANCE);
        d.put("sum", sum);
        d.put("coverage", coverage);
        d.put("coverageComplete", complete);
        report.raster(d);
        Rasters.register(ctx, s, d);
        try (var c = ctx.db().dataSource().getConnection(); var ps = c.prepareStatement("INSERT INTO " + s
                + ".sum_check VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")) {
            ps.setString(1, asset);
            ps.setString(2, epoch);
            ps.setArray(3, c.createArrayOf("text", tiles.toArray()));
            ps.setString(4, outName);
            ps.setString(5, unit);
            ps.setDouble(6, before);
            ps.setDouble(7, after);
            ps.setDouble(8, rel);
            ps.setBoolean(9, rel <= TOLERANCE);
            ps.setDouble(10, coverage);
            ps.setBoolean(11, complete);
            ps.executeUpdate();
        }
        report.check("sum_" + asset, String.format(Locale.ROOT, "%.1f -> %.1f %s (%.4f %%), tiles %s", before, after,
                unit, rel * 100, tiles));
        report.check("coverage_" + asset, String.format(Locale.ROOT, "%.4f %% of bbox + halo", coverage * 100));
        if (rel > TOLERANCE) {
            report.warn(asset + ": bbox total changed by " + String.format(Locale.ROOT, "%.3f %%", rel * 100));
        }
        if (!complete) {
            report.warn(String.format(Locale.ROOT, "%s %s: source tiles %s cover only %.3f %% of bbox + halo; the rest "
                    + "is NoData (missing coverage, not 0) — fetch the missing GHSL tile(s)", asset, epoch, tiles,
                    coverage * 100));
        }
    }

    /** Share of staged pixels with a value (gdalinfo STATISTICS_VALID_PERCENT; 1 when not reported). */
    static double coverage(Map<String, Object> description) {
        Object v = description.get("validPercent");
        return v == null ? 1 : ((Number) v).doubleValue() / 100;
    }

    /** All mosaic inputs must share CRS and pixel size (gdalbuildvrt would otherwise skip a tile silently). */
    private static void requireSameGrid(StageContext ctx, List<String> srcs) throws Exception {
        String ref = null;
        for (String src : srcs) {
            JsonNode info = Mappers.JSON.readTree(ctx.tools().gdal("gdalinfo", "-json", "-nomd", src));
            JsonNode gt = info.path("geoTransform");
            String key = info.path("coordinateSystem").path("wkt").asString() + " | " + gt.get(1).asDouble() + " x "
                    + gt.get(5).asDouble();
            if (ref == null) {
                ref = key;
            } else if (!ref.equals(key)) {
                throw new IllegalStateException("GHSL tiles of one mosaic differ in CRS or pixel size: " + src);
            }
        }
    }

    static String epoch(String name) {
        Matcher m = EPOCH.matcher(name);
        return m.find() ? m.group(1) : "epoch";
    }

    static String tileId(String name) {
        Matcher m = TILE.matcher(name);
        return m.find() ? m.group(1) : name;
    }

    private static double round(double v) {
        return Math.round(v * 100) / 100.0;
    }
}
