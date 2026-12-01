package dev.atlas4x.cli.countries.at;

import dev.atlas4x.cli.reconcile.ReconcileContext;
import dev.atlas4x.cli.reconcile.EnviRaster;
import dev.atlas4x.cli.common.Mappers;
import java.lang.foreign.Arena;
import java.nio.file.Files;
import java.nio.file.Path;
import tools.jackson.databind.JsonNode;

/** Maximum of the unresampled DEM over Austrian pixel centres. */
final class NativeSummit {

    private NativeSummit() {
    }

    record Maximum(double elevation, double lon, double lat) {
    }

    static Maximum find(ReconcileContext ctx) throws Exception {
        String product = (String) ctx.db().scalar("""
                SELECT path FROM stg_copernicus_dem_glo30.raster_product WHERE name = 'dem_25m.tif'
                """);
        Path vrt = ctx.paths().root().resolve(product).resolveSibling("dem_native_4326.vrt");
        JsonNode info = Mappers.JSON.readTree(ctx.tools().gdal("gdalinfo", "-json", "-nomd", vrt.toString()));
        JsonNode gt = info.path("geoTransform");
        int nx = info.path("size").get(0).asInt();
        int ny = info.path("size").get(1).asInt();
        double west = gt.get(0).asDouble();
        double north = gt.get(3).asDouble();
        double dx = gt.get(1).asDouble();
        double dy = gt.get(5).asDouble();
        if (Math.abs(3600 * dx - 1) > 1e-10 || Math.abs(3600 * dy + 1) > 1e-10
                || gt.get(2).asDouble() != 0 || gt.get(4).asDouble() != 0) {
            throw new IllegalStateException("Expected a north-up one-arc-second Austrian DEM mosaic");
        }

        Path work = ctx.workDir().resolve("wonders");
        Files.createDirectories(work);
        Path boundary = work.resolve("austria.geojson");
        String geometry = (String) ctx.db().scalar(ctx.sql("""
                SELECT ST_AsGeoJSON(ST_Transform(ST_Segmentize(geom, 25), 4326), 15)
                FROM {s}.country_area WHERE iso = 'AT'
                """));
        Files.writeString(boundary, geometry);
        Path maskPath = work.resolve("austria-mask");
        ctx.tools().gdal("gdal_rasterize", "-q", "-burn", "1", "-init", "0", "-ot", "Byte", "-of", "ENVI",
                "-a_srs", "EPSG:4326", "-te", Double.toString(west), Double.toString(north + dy * ny),
                Double.toString(west + dx * nx), Double.toString(north), "-ts", Integer.toString(nx),
                Integer.toString(ny), boundary.toString(), maskPath.toString());
        EnviRaster mask = EnviRaster.open(ctx.tools(), maskPath);
        EnviRaster dem = EnviRaster.export(ctx.tools(), vrt.toString(), work.resolve("dem-native"), "Float32");
        if (dem.width() != nx || dem.height() != ny || mask.width() != nx || mask.height() != ny
                || Math.abs(mask.originX() - west) > 1e-10 || Math.abs(mask.originY() - north) > 1e-10
                || Math.abs(mask.pixelX() - dx) > 1e-12 || Math.abs(mask.pixelY() - dy) > 1e-12) {
            throw new IllegalStateException("Austria mask and native DEM grids differ");
        }
        Maximum best = null;
        double elevation = Double.NEGATIVE_INFINITY;
        // North then west wins an exact tie. NoData is NaN and never beats the current maximum.
        for (int row = 0; row < ny; row += 128) {
            int end = Math.min(ny, row + 128);
            try (Arena arena = Arena.ofConfined()) {
                var samples = dem.window(arena, row, end);
                var inside = mask.window(arena, row, end);
                for (int y = row; y < end; y++) {
                    for (int x = 0; x < nx; x++) {
                        double value = samples.get(x, y);
                        if (value > elevation && Double.isFinite(value) && inside.get(x, y) == 1) {
                            elevation = value;
                            best = new Maximum(value, west + (x + 0.5) * dx, north + (y + 0.5) * dy);
                        }
                    }
                }
            }
        }
        Files.delete(dem.file());
        Files.delete(mask.file());
        if (best == null) {
            throw new IllegalStateException("No valid native DEM pixel inside Austria");
        }
        return best;
    }
}
