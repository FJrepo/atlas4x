package dev.atlas4x.cli.countries.at;

import dev.atlas4x.cli.stage.Rasters;
import dev.atlas4x.cli.stage.SourceReport;
import dev.atlas4x.cli.stage.SourceStager;
import dev.atlas4x.cli.stage.StageContext;
import io.jhdf.HdfFile;
import io.jhdf.api.Node;
import java.io.BufferedOutputStream;
import java.io.DataOutputStream;
import java.io.IOException;
import java.lang.reflect.Array;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.LocalDate;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;

/** Computes annual climatologies on the native grid before reprojecting them to the Atlas4X staging grid. */
public final class SpartacusStager implements SourceStager {

    public static final String SOURCE = "geosphere-spartacus-normals";
    public static final String ASSET = "annual-grid";
    public static final String SCHEMA = "stg_geosphere_spartacus_normals";
    private static final String CRS = "EPSG:3416";
    private static final int YEARS = 30;
    private static final int PIXEL = 1000;
    private static final int NO_DATA = -9999;

    public enum Variable {
        TEMPERATURE("TM", "degC", 1),
        PRECIPITATION("RR", "kg m-2", 1),
        SUNSHINE("SA", "s", 3600);

        private final String field;
        private final String units;
        private final int divisor;

        Variable(String field, String units, int divisor) {
            this.field = field;
            this.units = units;
            this.divisor = divisor;
        }

        public String field() {
            return field;
        }

        public String raster() {
            return field + "-normal-3035.tif";
        }
    }

    @Override
    public String source() {
        return SOURCE;
    }

    @Override
    public void stage(StageContext ctx, SourceReport report) throws Exception {
        Path dir = ctx.stagingDir().resolve("climate");
        Files.createDirectories(dir);
        var inputs = ctx.rawFiles(SOURCE, ASSET);
        for (Variable variable : Variable.values()) {
            var buildVrt = new ArrayList<>(List.of("gdalbuildvrt", "-q", "-strict", dir.resolve("mosaic.vrt").toString()));
            int count = 0;
            for (Path input : inputs) {
                buildVrt.add(nativeNormal(input, dir, variable, count++).toString());
            }
            ctx.tools().gdal(buildVrt);
            var raster = Rasters.warpToStagingGrid(ctx, dir.resolve("mosaic.vrt").toString(),
                    dir.resolve(variable.raster()), PIXEL, "average", "Float32", Integer.toString(NO_DATA));
            report.raster(raster);
            Rasters.register(ctx, report.schema(), raster);
            for (int i = 0; i < count; i++) {
                Files.delete(dir.resolve("native-" + i + ".vrt"));
                Files.delete(dir.resolve("native-" + i + ".bin"));
            }
            Files.delete(dir.resolve("mosaic.vrt"));
        }
        report.check("referencePeriod", "1991–2020");
        report.check("minimumAnnualObservations", YEARS);
    }

    private static Path nativeNormal(Path input, Path dir, Variable variable, int index) throws IOException {
        try (var hdf = new HdfFile(input)) {
            require(CRS.equals(attribute(hdf, "crs")), "expected " + CRS);
            var time = hdf.getDatasetByPath("/time");
            require("days since 1961-01-01".equals(attribute(time, "units")), "unexpected time units");
            require(Arrays.equals((double[]) time.getDataFlat(), expectedDates()), "expected annual 1991–2020 bands");
            double[] x = axis(hdf, "x");
            double[] y = axis(hdf, "y");
            var samples = hdf.getDatasetByPath("/" + variable.field);
            require(Arrays.equals(samples.getDimensions(), new int[] {YEARS, y.length, x.length}),
                    "expected [time, y, x] dimensions");
            require(variable.units.equals(attribute(samples, "units")), "unexpected " + variable.field + " units");
            int fill = ((Number) attribute(samples, "_FillValue")).intValue();
            double scale = ((Number) attribute(samples, "scale_factor")).doubleValue() / variable.divisor;
            double offset = samples.getAttribute("add_offset") == null ? 0.0
                    : ((Number) attribute(samples, "add_offset")).doubleValue() / variable.divisor;
            require(scale > 0 && Double.isFinite(scale) && Double.isFinite(offset), "invalid packing metadata");
            int[] packed = (int[]) samples.getDataFlat();

            String raw = "native-" + index + ".bin";
            try (var out = new DataOutputStream(new BufferedOutputStream(Files.newOutputStream(dir.resolve(raw))))) {
                int cells = x.length * y.length;
                // The provider's native y axis increases northward. GDAL rows run from north to south.
                for (int row = y.length - 1; row >= 0; row--) {
                    for (int col = 0; col < x.length; col++) {
                        long sum = 0;
                        boolean valid = true;
                        for (int year = 0; year < YEARS; year++) {
                            int value = packed[year * cells + row * x.length + col];
                            if (value == fill) {
                                valid = false;
                                break;
                            }
                            sum += value;
                        }
                        out.writeDouble(valid ? sum * scale / YEARS + offset : NO_DATA);
                    }
                }
            }

            Path vrt = dir.resolve("native-" + index + ".vrt");
            Files.writeString(vrt, """
                    <VRTDataset rasterXSize="%d" rasterYSize="%d">
                      <SRS dataAxisToSRSAxisMapping="2,1">%s</SRS>
                      <GeoTransform>%s, 1000, 0, %s, 0, -1000</GeoTransform>
                      <VRTRasterBand dataType="Float64" band="1" subClass="VRTRawRasterBand">
                        <NoDataValue>%d</NoDataValue>
                        <SourceFilename relativeToVRT="1">%s</SourceFilename>
                        <ImageOffset>0</ImageOffset><PixelOffset>8</PixelOffset><LineOffset>%d</LineOffset>
                        <ByteOrder>MSB</ByteOrder>
                      </VRTRasterBand>
                    </VRTDataset>
                    """.formatted(x.length, y.length, CRS, x[0] - PIXEL / 2.0, y[y.length - 1] + PIXEL / 2.0,
                    NO_DATA, raw, x.length * Double.BYTES));
            return vrt;
        } catch (RuntimeException e) {
            throw new IOException(input.getFileName() + " / " + variable.field + ": " + e.getMessage(), e);
        }
    }

    private static double[] expectedDates() {
        var origin = LocalDate.of(1961, 1, 1);
        return java.util.stream.IntStream.range(1991, 1991 + YEARS)
                .mapToDouble(year -> ChronoUnit.DAYS.between(origin, LocalDate.of(year, 1, 1))).toArray();
    }

    private static double[] axis(HdfFile hdf, String name) {
        double[] coordinates = (double[]) hdf.getDatasetByPath("/" + name).getDataFlat();
        require(coordinates.length > 1 && coordinates[0] % PIXEL == PIXEL / 2.0, "invalid " + name + " axis");
        for (int i = 1; i < coordinates.length; i++) {
            require(coordinates[i] - coordinates[i - 1] == PIXEL, "irregular " + name + " axis");
        }
        return coordinates;
    }

    private static Object attribute(Node node, String key) {
        var attr = node.getAttribute(key);
        require(attr != null, "missing " + node.getName() + " attribute " + key);
        Object data = attr.getData();
        return data.getClass().isArray() && Array.getLength(data) == 1 ? Array.get(data, 0) : data;
    }

    private static void require(boolean condition, String detail) {
        if (!condition) {
            throw new IllegalArgumentException(detail);
        }
    }
}
