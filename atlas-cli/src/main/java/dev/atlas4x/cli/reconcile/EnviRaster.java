package dev.atlas4x.cli.reconcile;

import dev.atlas4x.cli.common.Mappers;
import dev.atlas4x.cli.stage.Tools;
import java.io.IOException;
import java.lang.foreign.Arena;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.channels.FileChannel;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardOpenOption;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;
import tools.jackson.databind.JsonNode;

/**
 * A single-band raster exported by GDAL as ENVI (raw, band-sequential, no compression) and read through
 * memory-mapped row windows.
 * Size, data type and byte order come from the {@code .hdr}; the geotransform and nodata value from
 * {@code gdalinfo -json} of the same file. North-up rasters only.
 */
public final class EnviRaster {

    private final Path file;
    private final int width;
    private final int height;
    private final int dataType;
    private final double originX;
    private final double originY;
    private final double pixelX;
    private final double pixelY;
    private final Double noData;
    private final int offset;
    private final ByteOrder byteOrder;

    private EnviRaster(Path file, int width, int height, int dataType, double[] gt, Double noData,
            int offset, ByteOrder byteOrder) {
        this.file = file;
        this.width = width;
        this.height = height;
        this.dataType = dataType;
        this.originX = gt[0];
        this.pixelX = gt[1];
        this.originY = gt[3];
        this.pixelY = gt[5];
        this.noData = noData;
        this.offset = offset;
        this.byteOrder = byteOrder;
    }

    /** Exports {@code src} (band 1) to ENVI with the given GDAL output type and opens it. */
    public static EnviRaster export(Tools tools, String src, Path out, String gdalType) throws Exception {
        Files.createDirectories(out.getParent());
        tools.gdal("gdal_translate", "-q", "-of", "ENVI", "-ot", gdalType, "-b", "1", src, out.toString());
        return open(tools, out);
    }

    public static EnviRaster open(Tools tools, Path file) throws Exception {
        Path hdr = file.resolveSibling(file.getFileName() + ".hdr");
        if (!Files.isRegularFile(hdr)) {
            String name = file.getFileName().toString();
            int dot = name.lastIndexOf('.');
            hdr = file.resolveSibling((dot > 0 ? name.substring(0, dot) : name) + ".hdr");
        }
        Map<String, String> h = parseHeader(Files.readString(hdr));
        int width = Integer.parseInt(h.get("samples"));
        int height = Integer.parseInt(h.get("lines"));
        int bands = Integer.parseInt(h.getOrDefault("bands", "1"));
        int type = Integer.parseInt(h.get("data type"));
        int offset = Integer.parseInt(h.getOrDefault("header offset", "0"));
        int byteOrder = Integer.parseInt(h.getOrDefault("byte order", "0"));
        if (bands != 1) {
            throw new IOException(file + ": expected 1 band, got " + bands);
        }
        JsonNode info = Mappers.JSON.readTree(tools.gdal("gdalinfo", "-json", "-nomd", file.toString()));
        JsonNode gtNode = info.path("geoTransform");
        double[] gt = new double[6];
        for (int i = 0; i < 6; i++) {
            gt[i] = gtNode.get(i).asDouble();
        }
        if (gt[2] != 0 || gt[4] != 0 || gt[5] >= 0) {
            throw new IOException(file + ": raster is not north-up");
        }
        JsonNode band = info.path("bands").get(0);
        Double noData = band.has("noDataValue") && band.get("noDataValue").isNumber()
                ? band.get("noDataValue").asDouble() : null;
        long bytes = (long) width * height * bytesPer(type);
        if (Files.size(file) < offset + bytes) {
            throw new IOException(file + ": file is shorter than its header says");
        }
        return new EnviRaster(file, width, height, type, gt, noData, offset,
                byteOrder == 1 ? ByteOrder.BIG_ENDIAN : ByteOrder.LITTLE_ENDIAN);
    }

    static Map<String, String> parseHeader(String text) {
        Map<String, String> m = new HashMap<>();
        for (String line : text.split("\n")) {
            int eq = line.indexOf('=');
            if (eq > 0) {
                m.put(line.substring(0, eq).trim().toLowerCase(Locale.ROOT), line.substring(eq + 1).trim());
            }
        }
        return m;
    }

    private static int bytesPer(int type) {
        return switch (type) {
            case 1 -> 1;
            case 2, 12 -> 2;
            case 3, 4, 13 -> 4;
            case 5 -> 8;
            default -> throw new IllegalArgumentException("Unsupported ENVI data type " + type);
        };
    }

    public int width() {
        return width;
    }

    public int height() {
        return height;
    }

    public double originX() {
        return originX;
    }

    public double originY() {
        return originY;
    }

    public double pixelX() {
        return pixelX;
    }

    /** Negative for north-up rasters. */
    public double pixelY() {
        return pixelY;
    }

    public Path file() {
        return file;
    }

    /** Cell centre x of column {@code col}. */
    public double centreX(int col) {
        return originX + (col + 0.5) * pixelX;
    }

    /** Cell centre y of row {@code row}. */
    public double centreY(int row) {
        return originY + (row + 0.5) * pixelY;
    }

    /** Maps whole rows in [first, end), releasing them when the caller closes the arena. */
    public Window window(Arena arena, int first, int end) throws IOException {
        long rowBytes = (long) width * bytesPer(dataType);
        try (FileChannel ch = FileChannel.open(file, StandardOpenOption.READ)) {
            ByteBuffer data = ch.map(FileChannel.MapMode.READ_ONLY, offset + first * rowBytes,
                    (end - first) * rowBytes, arena).asByteBuffer().order(byteOrder);
            return new Window(data, first);
        }
    }

    public final class Window {
        private final ByteBuffer data;
        private final int first;

        private Window(ByteBuffer data, int first) {
            this.data = data;
            this.first = first;
        }

        /** Value at (col, row) as double; NaN for nodata. Row is in the full raster's coordinates. */
        public double get(int col, int row) {
            int i = (row - first) * width + col;
            double v = switch (dataType) {
                case 1 -> data.get(i) & 0xff;
                case 2 -> data.getShort(i * 2);
                case 12 -> data.getShort(i * 2) & 0xffff;
                case 3 -> data.getInt(i * 4);
                case 13 -> data.getInt(i * 4) & 0xffffffffL;
                case 4 -> data.getFloat(i * 4);
                case 5 -> data.getDouble(i * 8);
                default -> throw new IllegalStateException();
            };
            if (noData != null && (v == noData || (dataType == 4 && (float) v == noData.floatValue()))) {
                return Double.NaN;
            }
            return v;
        }

        /** Integer value of an Int32 raster (nodata is not interpreted). */
        int getInt32(int col, int row) {
            if (dataType != 3) {
                throw new IllegalStateException(file + " is not an Int32 raster");
            }
            return data.getInt(((row - first) * width + col) * 4);
        }
    }

    /** True if both rasters have the same size and geotransform. */
    public boolean sameGrid(EnviRaster o) {
        return width == o.width && height == o.height && originX == o.originX && originY == o.originY
                && pixelX == o.pixelX && pixelY == o.pixelY;
    }

    @Override
    public String toString() {
        return String.format(Locale.ROOT, "%s %dx%d origin (%.1f, %.1f) pixel %.1f", file.getFileName(), width,
                height, originX, originY, pixelX);
    }
}
