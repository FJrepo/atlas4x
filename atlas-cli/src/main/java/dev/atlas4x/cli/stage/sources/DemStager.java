package dev.atlas4x.cli.stage.sources;

import dev.atlas4x.cli.stage.Rasters;
import dev.atlas4x.cli.stage.SourceReport;
import dev.atlas4x.cli.stage.SourceStager;
import dev.atlas4x.cli.stage.StageContext;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;

/**
 * Copernicus GLO-30 (1° geocells, EPSG:4326, EGM2008 heights) → EPSG:3035 COGs on the staging grid
 * (bbox + halo) under {@code data/staging/<world>/dem/}:
 * <ul>
 *   <li>{@code dem_25m.tif}: bilinear, for slope/terrain derivatives;</li>
 *   <li>{@code dem_100m.tif}: average of the native ~30 m pixels;</li>
 *   <li>{@code dem_max_100m.tif}: maximum of the native pixels per 100 m cell (keeps summits, which averaging
 *       flattens; for peak heights and "highest point" facts later);</li>
 *   <li>{@code dem_native_4326.vrt}: mosaic of the untouched cache files at native resolution, for anything
 *       that needs the 30 m source values later (references the generation's verified inputs).</li>
 * </ul>
 * Heights stay as delivered (surface model, EGM2008, metres). Nothing is loaded into PostGIS.
 */
public final class DemStager implements SourceStager {

    public static final String SOURCE = "copernicus-dem-glo30";

    @Override
    public String source() {
        return SOURCE;
    }

    @Override
    public int stageVersion() {
        return 2;
    }

    @Override
    public boolean retainsRawInputs() {
        return true;
    }

    @Override
    public void stage(StageContext ctx, SourceReport report) throws Exception {
        List<Path> tiles = ctx.rawFiles(source(), "aws-cog");
        Path dir = ctx.stagingDir().resolve("dem");
        Files.createDirectories(dir);
        Path vrt = dir.resolve("dem_native_4326.vrt");
        List<String> args = new ArrayList<>(List.of("gdalbuildvrt", "-strict", "-resolution", "same", "-overwrite", vrt.toString()));
        tiles.forEach(t -> args.add(t.toString()));
        ctx.tools().gdal(args);
        record Product(String file, double res, String resampling) {
        }
        for (Product p : List.of(new Product("dem_25m.tif", 25, "bilinear"), new Product("dem_100m.tif", 100, "average"),
                new Product("dem_max_100m.tif", 100, "max"))) {
            Path out = dir.resolve(p.file());
            Map<String, Object> d = Rasters.warpToStagingGrid(ctx, vrt.toString(), out, p.res(), p.resampling(),
                    "Float32", "-9999");
            report.raster(d);
            Rasters.register(ctx, report.schema(), d);
            Object valid = d.get("validPercent");
            if (valid instanceof Double v && v < 100.0) {
                report.warn(p.file() + ": only " + v + " % valid pixels (staging bbox not fully covered by the geocells)");
            }
        }
        report.check("geocells", tiles.stream().map(t -> t.getFileName().toString()).toList());
        report.check("verticalDatum", "EGM2008 (EPSG:3855), surface model; heights unchanged");
    }
}
