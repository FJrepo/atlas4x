package dev.atlas4x.cli.stage;

import dev.atlas4x.cli.common.Files2;
import dev.atlas4x.cli.common.Mappers;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import tools.jackson.databind.JsonNode;

/** Raster helpers on top of the GDAL tools: warping to the staging grid, metadata, zonal sums. */
public final class Rasters {

    private static final List<String> COG_OPTIONS = List.of("COMPRESS=DEFLATE", "PREDICTOR=3", "BIGTIFF=IF_SAFER",
            "OVERVIEWS=NONE");
    // GDAL's sum kernel may add overlaps in a different order at chunk edges. Normalize its Float64 result
    // once, to a millionth of the source unit per pixel (well below the release's precision).
    private static final String SUM_PRECISION = "rint(A * 1000000) / 1000000";

    private Rasters() {
    }

    /** gdalwarp to EPSG:3035 on the global pixel lattice, then describe the result and its warp parameters. */
    public static Map<String, Object> warpToStagingGrid(StageContext ctx, String src, Path out, double res,
            String resampling, String dataType, String noData) throws Exception {
        double[] b = ctx.stagingBbox();
        Path dir = out.getParent();
        Files.createDirectories(dir);
        List<String> args = new ArrayList<>(List.of("gdalwarp", "--config", "CPL_TMPDIR", dir.toString(), "-overwrite",
                "-te", StageContext.num(b[0]), StageContext.num(b[1]), StageContext.num(b[2]), StageContext.num(b[3])));
        List<String> options = new ArrayList<>(List.of("-t_srs", "EPSG:3035", "-et", "0", "-wm", "256", "-tap",
                "-ovr", "NONE", "-tr", StageContext.num(res), StageContext.num(res), "-r", resampling,
                "-multi", "-wo", "NUM_THREADS=ALL_CPUS", "-ot", dataType, "-dstnodata", noData));
        if ("bilinear".equals(resampling)) {
            // GDAL otherwise selects the bilinear kernel scale separately for each processing chunk.
            options.addAll(List.of("-wo", "XSCALE=1", "-wo", "YSCALE=1"));
        }
        boolean normalize = "sum".equals(resampling);
        Path warped = normalize ? dir.resolve(out.getFileName() + ".unrounded.tif") : out;
        if (normalize) {
            options.addAll(List.of("-of", "GTiff", "-co", "TILED=YES"));
        } else {
            options.addAll(List.of("-of", "COG"));
            addCogOptions(options, "-co");
        }
        args.addAll(options);
        args.add(src);
        args.add(warped.toString());
        ctx.tools().gdal(args);
        String warpOptions = String.join(" ", options);
        if (normalize) {
            List<String> calc = new ArrayList<>(List.of("gdal", "raster", "calc", "-q", "--overwrite", "--config",
                    "CPL_TMPDIR=" + dir, "-i", "A=" + warped, "--calc", SUM_PRECISION, "--ot", dataType,
                    "--propagate-nodata", "--nodata", noData, "--of", "COG"));
            addCogOptions(calc, "--co");
            calc.add(out.toString());
            ctx.tools().gdal(calc);
            Files.delete(warped);
            warpOptions += "; gdal raster calc --calc " + SUM_PRECISION;
        }
        Map<String, Object> description = describe(ctx, out.getFileName().toString(), out);
        description.put("resampling", resampling);
        description.put("warpOptions", warpOptions);
        return description;
    }

    private static void addCogOptions(List<String> args, String flag) {
        for (String option : COG_OPTIONS) {
            args.add(flag);
            args.add(option);
        }
    }

    /** Size, CRS, resolution, bounds and band statistics of a raster (gdalinfo -json -stats). */
    private static Map<String, Object> describe(StageContext ctx, String name, Path raster) throws Exception {
        JsonNode info = Mappers.JSON.readTree(ctx.tools().gdal("gdalinfo", "-json", "-stats", raster.toString()));
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("name", name);
        m.put("path", ctx.paths().root().relativize(raster).toString().startsWith("..") ? raster.toString()
                : ctx.paths().root().relativize(raster).toString());
        m.put("bytes", Files.size(raster));
        m.put("bytesHuman", Files2.human(Files.size(raster)));
        JsonNode srs = info.path("stac").path("proj:epsg");
        m.put("epsg", srs.isMissingNode() || srs.isNull() ? null : srs.asInt());
        m.put("crsOk", !srs.isMissingNode() && srs.asInt() == StageContext.SRID);
        m.put("size", List.of(info.path("size").get(0).asInt(), info.path("size").get(1).asInt()));
        JsonNode gt = info.path("geoTransform");
        m.put("resolution", List.of(gt.get(1).asDouble(), -gt.get(5).asDouble()));
        JsonNode ext = info.path("cornerCoordinates");
        m.put("bounds", List.of(ext.path("lowerLeft").get(0).asDouble(), ext.path("lowerLeft").get(1).asDouble(),
                ext.path("upperRight").get(0).asDouble(), ext.path("upperRight").get(1).asDouble()));
        JsonNode band = info.path("bands").get(0);
        m.put("type", band.path("type").asString());
        if (band.has("noDataValue")) {
            m.put("noData", band.path("noDataValue").asString());
        }
        m.put("min", band.path("minimum").asDouble());
        m.put("max", band.path("maximum").asDouble());
        m.put("mean", band.path("mean").asDouble());
        JsonNode md = band.path("metadata").path("");
        if (md.has("STATISTICS_VALID_PERCENT")) {
            m.put("validPercent", md.path("STATISTICS_VALID_PERCENT").asDouble());
        }
        return m;
    }

    /** Registers a staged raster in {@code <schema>.raster_product} (name, path, metadata as jsonb). */
    public static void register(StageContext ctx, String schema, Map<String, Object> description) throws Exception {
        ctx.db().exec("CREATE TABLE IF NOT EXISTS " + schema + ".raster_product (name text PRIMARY KEY, path text NOT NULL, "
                + "epsg int, resolution_m double precision, metadata jsonb NOT NULL)");
        @SuppressWarnings("unchecked")
        List<Double> res = (List<Double>) description.get("resolution");
        ctx.db().update("INSERT INTO " + schema + ".raster_product VALUES (?, ?, ?, ?, ?::jsonb)", description.get("name"),
                description.get("path"), description.get("epsg"), res.getFirst(), Mappers.JSON.writeValueAsString(description));
    }

    /** Writes the core bbox as a GeoJSON polygon in EPSG:3035 (densified, for reprojection) and returns its path. */
    public static Path coreBboxZone(StageContext ctx, Path dir) throws Exception {
        double[] b = ctx.coreBbox();
        StringBuilder ring = new StringBuilder();
        int steps = 100;
        double[][] corners = {{b[0], b[1]}, {b[2], b[1]}, {b[2], b[3]}, {b[0], b[3]}};
        for (int c = 0; c < 4; c++) {
            double[] p = corners[c];
            double[] q = corners[(c + 1) % 4];
            for (int i = 0; i < steps; i++) {
                double x = p[0] + (q[0] - p[0]) * i / steps;
                double y = p[1] + (q[1] - p[1]) * i / steps;
                ring.append(String.format(Locale.ROOT, "[%.3f,%.3f],", x, y));
            }
        }
        ring.append(String.format(Locale.ROOT, "[%.3f,%.3f]", b[0], b[1]));
        String json = "{\"type\":\"FeatureCollection\",\"crs\":{\"type\":\"name\",\"properties\":{\"name\":"
                + "\"urn:ogc:def:crs:EPSG::3035\"}},\"features\":[{\"type\":\"Feature\",\"properties\":{\"zone\":\"core\"},"
                + "\"geometry\":{\"type\":\"Polygon\",\"coordinates\":[[" + ring + "]]}}]}";
        Path p = dir.resolve("core-bbox-3035.geojson");
        Files2.writeAtomic(p, json);
        return p;
    }

    /**
     * Sum of a raster over a polygon zone file, with fractional pixel coverage (exact area weighting). The zone is
     * reprojected to the raster CRS first ({@code zoneInRasterCrs}).
     */
    public static double zonalSum(StageContext ctx, String raster, Path zoneInRasterCrs) throws Exception {
        String csv = ctx.tools().gdal("gdal", "raster", "zonal-stats", "-q", "--input", raster, "--zones",
                zoneInRasterCrs.toString(), "--stat", "sum", "--pixels", "fractional", "--of", "CSV",
                "--output", "/vsistdout/");
        List<String> lines = csv.lines().filter(l -> !l.isBlank()).toList();
        if (lines.size() < 2) {
            throw new IllegalStateException("Unexpected zonal-stats output: " + csv);
        }
        String[] header = lines.get(0).split(",");
        String[] row = lines.get(1).split(",");
        for (int i = 0; i < header.length; i++) {
            if (header[i].replace("\"", "").equals("sum")) {
                return Double.parseDouble(row[i].replace("\"", ""));
            }
        }
        throw new IllegalStateException("No sum column in zonal-stats output: " + csv);
    }

    /** Reprojects a zone file to the CRS of a raster (GeoJSON, densified input). */
    public static Path zoneInCrsOf(StageContext ctx, Path zone, String raster, Path out) throws Exception {
        JsonNode info = Mappers.JSON.readTree(ctx.tools().gdal("gdalinfo", "-json", "-nomd", raster));
        String wkt = info.path("coordinateSystem").path("wkt").asString();
        Path wktFile = out.resolveSibling(out.getFileName() + ".wkt");
        Files2.writeAtomic(wktFile, wkt);
        Files.deleteIfExists(out);
        ctx.tools().gdal("ogr2ogr", "-f", "GeoJSON", "-t_srs", wktFile.toString(), out.toString(), zone.toString());
        return out;
    }
}
