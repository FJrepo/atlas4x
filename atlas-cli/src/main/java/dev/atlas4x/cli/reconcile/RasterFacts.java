package dev.atlas4x.cli.reconcile;

import dev.atlas4x.cli.stage.StageContext;
import dev.atlas4x.core.grid.Hex;
import dev.atlas4x.core.stats.Percentiles;
import java.io.StringReader;
import java.lang.foreign.Arena;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.TreeMap;
import java.util.stream.Stream;

/**
 * Raster facts in Java (not PostGIS raster): the staged EPSG:3035 rasters are exported by GDAL to raw ENVI files, read in bands, and
 * every cell is assigned to a tile by {@code hexAt(cell centre)}, exactly the point → hex semantics of the grid spec.
 *
 * <ul>
 *   <li>{@code dem_25m}: elevation mean/min/p10/p50/p90; slope ({@code gdaldem slope}, Horn, degrees) mean and shares
 *       below 5°/12° and above 30°; {@code lowland.share}.</li>
 *   <li>{@code dem_max_100m}: {@code elev.max}.</li>
 *   <li>GHSL 100 m: built-up and non-residential built-up area, GHSL population, built-up share.</li>
 *   <li>Fragment weights: the allocation units ({@code frag_src}) rasterized onto the GHSL grid (cell centre),
 *       GHSL population and non-residential built-up summed per (tile, unit) → {@code fragment.pop_weight},
 *       {@code fragment.job_weight}; per unit also the totals inside the raster and outside the release tiles
 *       ({@code unit_raster}).</li>
 *   <li>Missing GHSL coverage (NoData cells, e.g. a source tile that was not fetched) is never counted as 0: a tile
 *       with such a cell gets the GHSL metrics {@code built.*} and {@code ghsl.pop} without value (status
 *       {@code missing}), and a unit with such a cell is flagged ({@code unit_raster.ghsl_missing_cells}), so its
 *       allocation uses the fallback weights ({@link Allocations}).</li>
 *   <li>Cross-check: three tiles against {@code gdal raster zonal-stats} on the hex polygons (centre and fractional
 *       pixels); the pixel-centre result must agree with the Java value within {@link #CENTRE_TOLERANCE}.</li>
 * </ul>
 */
final class RasterFacts {

    private static final int DEM_BAND_HEX_ROWS = 4;
    private static final int GHSL_BAND_PIXEL_ROWS = 256;
    // A 5 km hex covers 34,641 cells at 25 m. Allow one full pixel row (200 cells) for centre sampling.
    private static final long DEM_CELLS_PER_TILE = 34_641;
    private static final long DEM_CELL_TOLERANCE = 200;

    private RasterFacts() {
    }

    /**
     * Relative tolerance of the pixel-centre cross-check (Java cell-centre assignment vs {@code gdal raster zonal-stats
     * --pixels default}, which also takes the pixels whose centre lies inside the hex). Both use the same rule, so they
     * differ only by cells whose centre lies exactly on a tile boundary (none for the 25/100 m grids against the hex
     * edges in the fixture) and by float summation order: 1e-6 relative, plus an absolute 1e-6 for zero values.
     */
    static final double CENTRE_TOLERANCE = 1e-6;

    record Inputs(Path dem25, Path demMax100, Path built, Path builtNres, Path pop) {
    }

    /** Per-tile results kept for the cross-check and the allocation steps. */
    record Result(double[] elevMean, double[] ghslPop, double[] built, double[] slopeMean) {
    }

    private static final class UnitWeights {
        final Map<Integer, Weights> tiles = new TreeMap<>();
        long cells;
        long missing;
    }

    private static final class Weights {
        double pop;
        double nres;
        double built;
    }

    static Inputs inputs(ReconcileContext ctx) throws Exception {
        Path root = ctx.paths().root();
        return new Inputs(root.resolve(path(ctx, "stg_copernicus_dem_glo30", "dem_25m.tif")),
                root.resolve(path(ctx, "stg_copernicus_dem_glo30", "dem_max_100m.tif")),
                root.resolve(path(ctx, "stg_ghsl", "built_s_2%")),
                root.resolve(path(ctx, "stg_ghsl", "built_s_nres_%")),
                root.resolve(path(ctx, "stg_ghsl", "pop_%")));
    }

    private static String path(ReconcileContext ctx, String schema, String namePattern) throws Exception {
        List<Map<String, Object>> rows = ctx.db().query("SELECT path, metadata->>'warpOptions' AS warp_options FROM " + schema
                + ".raster_product WHERE name LIKE ? ORDER BY name", namePattern);
        if (rows.size() != 1) {
            throw new IllegalStateException(schema + ".raster_product: expected one raster like '" + namePattern
                    + "', found " + rows.size() + " (run atlas stage)");
        }
        String p = (String) rows.getFirst().get("path");
        if (rows.getFirst().get("warp_options") == null) {
            throw new IllegalStateException("Staged raster has no exact warp lineage: " + p + " (re-run atlas stage)");
        }
        if (!Files.isRegularFile(ctx.paths().root().resolve(p))) {
            throw new IllegalStateException("Staged raster missing: " + p + " (run atlas stage)");
        }
        return p;
    }

    static Result run(ReconcileContext ctx, TileIndex tiles) throws Exception {
        for (int i = 1; i < tiles.size(); i++) {
            if (tiles.hex(i).r() < tiles.hex(i - 1).r()) {
                throw new IllegalStateException("Raster bands require tiles ordered by ascending r at " + tiles.hex(i).key());
            }
        }
        Inputs in = inputs(ctx);
        Path work = ctx.workDir();
        deleteTree(work);
        Files.createDirectories(work);
        var tools = ctx.tools();

        ctx.log("  exporting rasters (ENVI) and computing slope");
        tools.gdal("gdaldem", "slope", "-q", "-compute_edges", "-of", "ENVI", in.dem25().toString(),
                work.resolve("slope_25m").toString());
        EnviRaster slope = EnviRaster.open(tools, work.resolve("slope_25m"));
        EnviRaster dem = EnviRaster.export(tools, in.dem25().toString(), work.resolve("dem_25m"), "Float32");
        EnviRaster demMax = EnviRaster.export(tools, in.demMax100().toString(), work.resolve("dem_max_100m"), "Float32");
        EnviRaster built = EnviRaster.export(tools, in.built().toString(), work.resolve("built_s_100m"), "Float64");
        EnviRaster nres = EnviRaster.export(tools, in.builtNres().toString(), work.resolve("built_nres_100m"), "Float64");
        EnviRaster pop = EnviRaster.export(tools, in.pop().toString(), work.resolve("ghsl_pop_100m"), "Float64");
        double x0 = built.originX();
        double y1 = built.originY();
        double x1 = x0 + built.width() * built.pixelX();
        double y0 = y1 + built.height() * built.pixelY();
        tools.gdal("gdal_rasterize", "-q", "-of", "ENVI", "-ot", "Int32", "-init", "0", "-a", "uidx",
                "-te", StageContext.num(x0), StageContext.num(y0), StageContext.num(x1), StageContext.num(y1),
                "-tr", StageContext.num(built.pixelX()), StageContext.num(-built.pixelY()),
                // later features overwrite earlier ones: the country with precedence is burned last, so it keeps
                // the cells where boundaries of two countries overlap (as in the fragments)
                "-sql", "SELECT uidx, geom FROM " + ctx.schema() + ".frag_src ORDER BY " + ctx.precedenceSql("iso")
                        + " DESC, uidx", "PG:",
                work.resolve("units_100m").toString());
        EnviRaster units = EnviRaster.open(tools, work.resolve("units_100m"));
        requireSameGrid(dem, slope);
        for (EnviRaster r : List.of(demMax, nres, pop, units)) {
            requireSameGrid(built, r);
        }
        ctx.check("rasters", Map.of("dem25", dem.toString(), "ghsl", built.toString(),
                "units", units.toString()));

        int n = tiles.size();
        Result res = dem25(ctx, tiles, dem, slope);
        double[] elevMax = new double[n];
        Arrays.fill(elevMax, Double.NaN);
        double[] builtSum = new double[n];
        double[] nresSum = new double[n];
        double[] popSum = new double[n];
        long[] ghslCells = new long[n];
        long[] ghslMissing = new long[n];
        long missingGhsl = 0;
        int maxUnit = (int) ctx.db().count(ctx.sql("SELECT coalesce(max(uidx), 0) FROM {s}.frag_src"));
        UnitWeights[] unitWeights = new UnitWeights[maxUnit + 1];
        Arrays.setAll(unitWeights, ignored -> new UnitWeights());
        for (int first = 0; first < built.height(); first += GHSL_BAND_PIXEL_ROWS) {
            int end = Math.min(first + GHSL_BAND_PIXEL_ROWS, built.height());
            try (Arena arena = Arena.ofConfined()) {
                var popWindow = pop.window(arena, first, end);
                var nresWindow = nres.window(arena, first, end);
                var builtWindow = built.window(arena, first, end);
                var demMaxWindow = demMax.window(arena, first, end);
                var unitsWindow = units.window(arena, first, end);
                for (int row = first; row < end; row++) {
                    double y = built.centreY(row);
                    for (int col = 0; col < built.width(); col++) {
                        double x = built.centreX(col);
                        int t = tiles.indexAt(x, y);
                        double p = popWindow.get(col, row);
                        double nr = nresWindow.get(col, row);
                        double b = builtWindow.get(col, row);
                        boolean missing = Double.isNaN(p) || Double.isNaN(nr) || Double.isNaN(b);
                        if (missing) {
                            // missing coverage: the cell adds nothing to the sums, and the tile and unit are flagged below
                            if (t >= 0) {
                                missingGhsl++;
                                ghslMissing[t]++;
                            }
                            p = Double.isNaN(p) ? 0 : p;
                            nr = Double.isNaN(nr) ? 0 : nr;
                            b = Double.isNaN(b) ? 0 : b;
                        }
                        if (t >= 0) {
                            double m = demMaxWindow.get(col, row);
                            if (!Double.isNaN(m) && (Double.isNaN(elevMax[t]) || m > elevMax[t])) {
                                elevMax[t] = m;
                            }
                            builtSum[t] += b;
                            nresSum[t] += nr;
                            popSum[t] += p;
                            ghslCells[t]++;
                        }
                        int u = unitsWindow.getInt32(col, row);
                        if (u > 0 && u <= maxUnit) {
                            UnitWeights unit = unitWeights[u];
                            unit.cells++;
                            unit.missing += missing ? 1 : 0;
                            if (p != 0 || nr != 0 || b != 0) {
                                Weights weight = unit.tiles.computeIfAbsent(t, ignored -> new Weights());
                                weight.pop += p;
                                weight.nres += nr;
                                weight.built += b;
                            }
                        }
                    }
                }
            }
        }
        ctx.check("ghslCellsWithoutValueInTiles", missingGhsl);
        double[] tileArea = tileAreas(ctx, n);
        double[] builtShare = new double[n];
        for (int t = 0; t < n; t++) {
            builtShare[t] = builtSum[t] / tileArea[t];
        }
        // tiles with missing GHSL coverage publish no GHSL value (status missing), never a partial sum or 0
        int tilesMissing = 0;
        double[][] ghslMetrics = {builtSum.clone(), nresSum.clone(), popSum.clone(), builtShare};
        for (int t = 0; t < n; t++) {
            if (ghslMissing[t] > 0) {
                tilesMissing++;
                for (double[] m : ghslMetrics) {
                    m[t] = Double.NaN;
                }
            }
        }
        TileMetrics.insert(ctx, "elev.max", elevMax, null);
        TileMetrics.insert(ctx, "built.area", ghslMetrics[0], null);
        TileMetrics.insert(ctx, "built.nres.area", ghslMetrics[1], null);
        TileMetrics.insert(ctx, "ghsl.pop", ghslMetrics[2], null);
        TileMetrics.insert(ctx, "built.share", ghslMetrics[3], null);
        ctx.check("ghslTilesWithMissingCoverage", tilesMissing);
        long minCells = Arrays.stream(ghslCells).min().orElse(0);
        long maxCells = Arrays.stream(ghslCells).max().orElse(0);
        ctx.check("ghslCellsPerTile", List.of(minCells, maxCells));

        // fragment weights and unit totals
        ctx.db().exec(ctx.sql("""
                CREATE TABLE {s}.unit_raster (unit_id text PRIMARY KEY, uidx int NOT NULL, cells bigint NOT NULL,
                    pop_in_raster double precision NOT NULL, nres_in_raster double precision NOT NULL,
                    pop_outside_release double precision NOT NULL, nres_outside_release double precision NOT NULL,
                    ghsl_missing_cells bigint NOT NULL, built_in_raster double precision NOT NULL)
                """));
        List<Map<String, Object>> srcs = ctx.db().query(ctx.sql("SELECT uidx, unit_id FROM {s}.frag_src ORDER BY uidx"));
        StringBuilder ur = new StringBuilder();
        StringBuilder fw = new StringBuilder();
        for (Map<String, Object> s : srcs) {
            int u = ((Number) s.get("uidx")).intValue();
            UnitWeights unit = unitWeights[u];
            double tp = 0;
            double tn = 0;
            double tb = 0;
            // Sum in ascending tile order, including the outside bucket (-1) first, as in the dense array.
            for (var entry : unit.tiles.entrySet()) {
                int t = entry.getKey();
                Weights weight = entry.getValue();
                tp += weight.pop;
                tn += weight.nres;
                tb += weight.built;
                if (t >= 0) {
                    fw.append(t).append('\t').append(u).append('\t').append(weight.pop).append('\t')
                            .append(weight.nres).append('\t').append(weight.built).append('\n');
                }
            }
            Weights outside = unit.tiles.getOrDefault(-1, new Weights());
            ur.append(s.get("unit_id")).append('\t').append(u).append('\t').append(unit.cells).append('\t').append(tp)
                    .append('\t').append(tn).append('\t').append(outside.pop).append('\t').append(outside.nres)
                    .append('\t').append(unit.missing).append('\t').append(tb).append('\n');
        }
        ctx.db().copyIn(ctx.schema() + ".unit_raster", "(FORMAT text)", new StringReader(ur.toString()));
        try (var c = ctx.db().dataSource().getConnection(); var st = c.createStatement()) {
            st.execute("""
                    CREATE TEMP TABLE frag_weight (tile_idx int, uidx int, pop double precision, nres double precision,
                        built double precision)
                    """);
            c.unwrap(org.postgresql.PGConnection.class).getCopyAPI().copyIn("COPY frag_weight FROM STDIN (FORMAT text)",
                    new StringReader(fw.toString()));
            st.execute(ctx.sql("""
                    UPDATE {s}.fragment f SET pop_weight = w.pop, job_weight = w.nres, built_weight = w.built
                    FROM frag_weight w JOIN {s}.frag_src s ON s.uidx = w.uidx
                    WHERE f.tile_idx = w.tile_idx AND f.unit_id = s.unit_id
                    """));
        }
        Map<String, Object> lost = ctx.db().one(ctx.sql("""
                SELECT round(sum(pop_in_raster - pop_outside_release)::numeric, 1) AS pop_in_release_tiles,
                       round((SELECT sum(pop_weight) FROM {s}.fragment)::numeric, 1) AS pop_on_fragments
                FROM {s}.unit_raster
                """));
        ctx.check("ghslPopOnFragments", lost);
        ctx.log("  GHSL pop of units in release tiles vs on kept fragments: " + lost);
        crossCheck(ctx, tiles, in, res, popSum, builtSum);
        return new Result(res.elevMean(), popSum, builtSum, res.slopeMean());
    }

    private static Result dem25(ReconcileContext ctx, TileIndex tiles, EnviRaster dem, EnviRaster slope)
            throws Exception {
        int n = tiles.size();
        DemMetrics facts = new DemMetrics(n);

        // Tiles are in r/q order. Each band owns complete tiles and reads through their north/south vertices.
        // Neighbouring bands may read the same rows, but each tile only sees its own cells, in original scan order.
        for (int tileStart = 0; tileStart < n;) {
            Hex south = tiles.hex(tileStart);
            int tileEnd = tileStart + 1;
            while (tileEnd < n && tiles.hex(tileEnd).r() - south.r() < DEM_BAND_HEX_ROWS) {
                tileEnd++;
            }
            var southVertex = ctx.grid().vertices(south).get(3);
            var northVertex = ctx.grid().vertices(tiles.hex(tileEnd - 1)).getFirst();
            int first = rasterRow(dem, northVertex.y(), -1);
            int end = rasterRow(dem, southVertex.y(), 2);
            try (Arena arena = Arena.ofConfined()) {
                var demWindow = dem.window(arena, first, end);
                var slopeWindow = slope.window(arena, first, end);
                demBand(tiles, dem, demWindow, slopeWindow, tileStart, tileEnd, first, end, facts);
            }
            tileStart = tileEnd;
        }
        double[] bbox = ctx.bbox();
        for (int t = 0; t < n; t++) {
            Hex hex = tiles.hex(t);
            boolean interior = ctx.grid().vertices(hex).stream()
                    .allMatch(v -> v.x() > bbox[0] && v.x() < bbox[2] && v.y() > bbox[1] && v.y() < bbox[3]);
            if (interior && Math.abs(facts.cells[t] - DEM_CELLS_PER_TILE) > DEM_CELL_TOLERANCE) {
                throw new IllegalStateException("DEM tile " + hex.key() + " has " + facts.cells[t]
                        + " cells; expected " + DEM_CELLS_PER_TILE + " ± " + DEM_CELL_TOLERANCE);
            }
        }
        TileMetrics.insert(ctx, "elev.mean", facts.mean, null);
        TileMetrics.insert(ctx, "elev.min", facts.min, null);
        TileMetrics.insert(ctx, "elev.p10", facts.p10, null);
        TileMetrics.insert(ctx, "elev.p50", facts.p50, null);
        TileMetrics.insert(ctx, "elev.p90", facts.p90, null);
        TileMetrics.insert(ctx, "slope.mean", facts.slopeMean, null);
        TileMetrics.insert(ctx, "slope.share.lt5", facts.s5, null);
        TileMetrics.insert(ctx, "slope.share.lt12", facts.s12, null);
        TileMetrics.insert(ctx, "slope.share.gt30", facts.s30, null);
        TileMetrics.insert(ctx, "lowland.share", facts.lowShare, null);
        long minCells = Arrays.stream(facts.cells).min().orElse(0);
        long maxCells = Arrays.stream(facts.cells).max().orElse(0);
        long noData = 0;
        for (int t = 0; t < n; t++) {
            noData += facts.cells[t] - facts.counts[t];
        }
        ctx.check("dem25CellsPerTile", List.of(minCells, maxCells));
        ctx.check("dem25NoDataCellsInTiles", noData);
        ctx.log(String.format(Locale.ROOT, "  dem_25m: %d–%d cells per tile, %d nodata cells in tiles", minCells,
                maxCells, noData));
        return new Result(facts.mean, null, null, facts.slopeMean);
    }

    private static int rasterRow(EnviRaster raster, double y, int padding) {
        int row = (int) Math.floor((y - raster.originY()) / raster.pixelY() - 0.5);
        return Math.clamp(row + padding, 0, raster.height());
    }

    private static void demBand(TileIndex tiles, EnviRaster dem, EnviRaster.Window demWindow,
            EnviRaster.Window slopeWindow, int tileStart, int tileEnd, int first, int end, DemMetrics facts) {
        int n = tileEnd - tileStart;
        int w = dem.width();
        int[] tileOf = new int[Math.multiplyExact(w, end - first)];
        int[] cnt = new int[n];
        for (int row = first; row < end; row++) {
            double y = dem.centreY(row);
            for (int col = 0; col < w; col++) {
                int t = tiles.indexAt(dem.centreX(col), y) - tileStart;
                if (t < 0 || t >= n) {
                    t = -1;
                }
                tileOf[(row - first) * w + col] = t;
                if (t >= 0 && !Double.isNaN(demWindow.get(col, row))) {
                    cnt[t]++;
                }
            }
        }
        float[][] vals = new float[n][];
        for (int t = 0; t < n; t++) {
            vals[t] = new float[cnt[t]];
        }
        int[] fill = new int[n];
        double[] sum = new double[n];
        double[] slopeSum = new double[n];
        long[] slopeN = new long[n];
        long[] lt5 = new long[n];
        long[] lt12 = new long[n];
        long[] gt30 = new long[n];
        long[] cells = new long[n];
        for (int row = first; row < end; row++) {
            for (int col = 0; col < w; col++) {
                int t = tileOf[(row - first) * w + col];
                if (t < 0) {
                    continue;
                }
                cells[t]++;
                double e = demWindow.get(col, row);
                if (!Double.isNaN(e)) {
                    vals[t][fill[t]++] = (float) e;
                    sum[t] += e;
                }
                double s = slopeWindow.get(col, row);
                if (!Double.isNaN(s)) {
                    slopeSum[t] += s;
                    slopeN[t]++;
                    if (s < 5) {
                        lt5[t]++;
                    }
                    if (s < 12) {
                        lt12[t]++;
                    }
                    if (s > 30) {
                        gt30[t]++;
                    }
                }
            }
        }
        for (int t = 0; t < n; t++) {
            float[] v = vals[t];
            Arrays.sort(v);
            facts.mean[tileStart + t] = v.length == 0 ? Double.NaN : sum[t] / v.length;
            facts.min[tileStart + t] = v.length == 0 ? Double.NaN : v[0];
            facts.p10[tileStart + t] = Percentiles.sorted(v, v.length, 0.10);
            facts.p50[tileStart + t] = Percentiles.sorted(v, v.length, 0.50);
            facts.p90[tileStart + t] = Percentiles.sorted(v, v.length, 0.90);
            vals[t] = null;
        }
        long[] lowN = new long[n];
        long[] low = new long[n];
        for (int row = first; row < end; row++) {
            for (int col = 0; col < w; col++) {
                int t = tileOf[(row - first) * w + col];
                if (t < 0) {
                    continue;
                }
                double e = demWindow.get(col, row);
                double s = slopeWindow.get(col, row);
                if (Double.isNaN(e) || Double.isNaN(s)) {
                    continue;
                }
                lowN[t]++;
                if (e <= facts.p10[tileStart + t] + 100 && s < 12) {
                    low[t]++;
                }
            }
        }
        for (int t = 0; t < n; t++) {
            facts.slopeMean[tileStart + t] = slopeN[t] == 0 ? Double.NaN : slopeSum[t] / slopeN[t];
            facts.s5[tileStart + t] = slopeN[t] == 0 ? Double.NaN : lt5[t] / (double) slopeN[t];
            facts.s12[tileStart + t] = slopeN[t] == 0 ? Double.NaN : lt12[t] / (double) slopeN[t];
            facts.s30[tileStart + t] = slopeN[t] == 0 ? Double.NaN : gt30[t] / (double) slopeN[t];
            facts.lowShare[tileStart + t] = lowN[t] == 0 ? Double.NaN : low[t] / (double) lowN[t];
        }
        System.arraycopy(cnt, 0, facts.counts, tileStart, n);
        System.arraycopy(cells, 0, facts.cells, tileStart, n);
    }

    private static final class DemMetrics {
        final double[] mean;
        final double[] min;
        final double[] p10;
        final double[] p50;
        final double[] p90;
        final double[] slopeMean;
        final double[] s5;
        final double[] s12;
        final double[] s30;
        final double[] lowShare;
        final long[] cells;
        final int[] counts;

        DemMetrics(int n) {
            mean = new double[n];
            min = new double[n];
            p10 = new double[n];
            p50 = new double[n];
            p90 = new double[n];
            slopeMean = new double[n];
            s5 = new double[n];
            s12 = new double[n];
            s30 = new double[n];
            lowShare = new double[n];
            cells = new long[n];
            counts = new int[n];
        }
    }

    private static double[] tileAreas(ReconcileContext ctx, int n) throws Exception {
        double[] a = new double[n];
        for (Map<String, Object> r : ctx.db().query(ctx.sql("SELECT idx, area_m2 FROM {s}.tile ORDER BY idx"))) {
            a[((Number) r.get("idx")).intValue()] = ((Number) r.get("area_m2")).doubleValue();
        }
        return a;
    }

    private static void requireSameGrid(EnviRaster a, EnviRaster b) {
        if (!a.sameGrid(b)) {
            throw new IllegalStateException("Rasters are not on the same grid: " + a + " vs " + b);
        }
    }

    // ------------------------------------------------------------------------------------------ cross-check

    /**
     * Compares the Java sums/means of three tiles with {@code gdal raster zonal-stats} on the hex polygons, once with
     * pixel centres inside the polygon (should match exactly, up to cells centred on a tile boundary) and once with
     * fractional pixel coverage (area-weighted; small differences are expected).
     */
    private static void crossCheck(ReconcileContext ctx, TileIndex tiles, Inputs in, Result dem, double[] pop,
            double[] built) throws Exception {
        List<Integer> pick = new ArrayList<>();
        int vaduz = tiles.indexOf(new Hex(549, 616));
        if (vaduz >= 0) {
            pick.add(vaduz);
        }
        Integer[] byPop = boxedOrder(pop);
        for (Integer t : byPop) {
            if (!pick.contains(t)) {
                pick.add(t);
                break;
            }
        }
        Integer[] byElev = boxedOrder(dem.elevMean());
        for (Integer t : byElev) {
            if (!pick.contains(t)) {
                pick.add(t);
                break;
            }
        }
        ctx.db().exec(ctx.sql("DROP TABLE IF EXISTS {s}.xcheck_zone; CREATE TABLE {s}.xcheck_zone AS "
                + "SELECT idx, geom FROM {s}.tile WHERE idx IN (" + pick.stream().map(String::valueOf)
                        .reduce((a, b) -> a + "," + b).orElse("-1") + ")"));
        Path zones = ctx.workDir().resolve("xcheck-zones.geojson");
        Files.deleteIfExists(zones);
        ctx.tools().gdal("ogr2ogr", "-f", "GeoJSON", zones.toString(), "PG:", "-sql",
                "SELECT idx, geom FROM " + ctx.schema() + ".xcheck_zone ORDER BY idx");
        List<Map<String, Object>> rows = new ArrayList<>();
        record Probe(String metric, Path raster, String stat, double[] java) {
        }
        List<Probe> probes = List.of(new Probe("ghsl.pop", in.pop(), "sum", pop),
                new Probe("built.area", in.built(), "sum", built),
                new Probe("elev.mean", in.dem25(), "mean", dem.elevMean()));
        List<String> beyond = new ArrayList<>();
        double worst = 0;
        for (Probe p : probes) {
            Map<Integer, Double> centre = zonal(ctx, zones, p.raster(), p.stat(), "default");
            Map<Integer, Double> fractional = zonal(ctx, zones, p.raster(), p.stat(), "fractional");
            for (int t : pick) {
                Map<String, Object> r = new LinkedHashMap<>();
                r.put("tile", tiles.hex(t).key());
                r.put("metric", p.metric());
                r.put("java", round(p.java()[t]));
                r.put("gdalCentre", round(centre.get(t)));
                r.put("gdalFractional", round(fractional.get(t)));
                r.put("relDiffCentre", relDiff(p.java()[t], centre.get(t)));
                r.put("relDiffFractional", relDiff(p.java()[t], fractional.get(t)));
                rows.add(r);
                double d = centreDiff(p.java()[t], centre.get(t));
                worst = Math.max(worst, d);
                if (!(d <= CENTRE_TOLERANCE)) {
                    beyond.add(r.toString());
                }
            }
        }
        ctx.db().exec(ctx.sql("DROP TABLE {s}.xcheck_zone"));
        ctx.check("rasterCrossCheck", rows);
        ctx.check("rasterCrossCheckCentre", Map.of("maxRelDiff", worst, "tolerance", CENTRE_TOLERANCE,
                "withinTolerance", beyond.isEmpty()));
        for (Map<String, Object> r : rows) {
            ctx.log("  cross-check " + r);
        }
        if (!beyond.isEmpty()) {
            throw new IllegalStateException("Raster cross-check: Java and GDAL pixel-centre results differ by more than "
                    + CENTRE_TOLERANCE + " (relative): " + beyond);
        }
    }

    /**
     * Relative difference of the Java value and the GDAL pixel-centre value ({@code |a - b| / max(|a|, |b|)}, 0 when
     * both are 0 or both are NaN, absolute below 1); NaN when only one has a value (never within tolerance).
     */
    static double centreDiff(double java, Double gdal) {
        double g = gdal == null ? Double.NaN : gdal;
        if (Double.isNaN(java) || Double.isNaN(g)) {
            return Double.isNaN(java) && Double.isNaN(g) ? 0 : Double.NaN;
        }
        return Math.abs(java - g) / Math.max(1, Math.max(Math.abs(java), Math.abs(g)));
    }

    private static Map<Integer, Double> zonal(ReconcileContext ctx, Path zones, Path raster, String stat,
            String pixels) throws Exception {
        String csv = ctx.tools().gdal("gdal", "raster", "zonal-stats", "-q", "--input", raster.toString(), "--zones",
                zones.toString(), "--include-field", "idx", "--stat", stat,
                "--pixels", pixels, "--of", "CSV", "--output", "/vsistdout/");
        List<String> lines = csv.lines().filter(l -> !l.isBlank()).toList();
        String[] header = lines.getFirst().replace("\"", "").split(",");
        int iIdx = Arrays.asList(header).indexOf("idx");
        int iStat = Arrays.asList(header).indexOf(stat);
        if (iIdx < 0 || iStat < 0) {
            throw new IllegalStateException("Unexpected zonal-stats output: " + csv);
        }
        Map<Integer, Double> out = new LinkedHashMap<>();
        for (String l : lines.subList(1, lines.size())) {
            String[] f = l.replace("\"", "").split(",");
            out.put(Integer.parseInt(f[iIdx]), Double.parseDouble(f[iStat]));
        }
        return out;
    }

    private static Integer[] boxedOrder(double[] v) {
        Integer[] o = new Integer[v.length];
        for (int i = 0; i < o.length; i++) {
            o[i] = i;
        }
        Arrays.sort(o, Comparator.<Integer>comparingDouble(i -> Double.isNaN(v[i]) ? Double.NEGATIVE_INFINITY : v[i])
                .reversed().thenComparing(Comparator.naturalOrder()));
        return o;
    }

    private static Object round(Double v) {
        return v == null || v.isNaN() ? null : Math.round(v * 1000) / 1000.0;
    }

    private static Object relDiff(double a, Double b) {
        if (b == null || b.isNaN() || Double.isNaN(a)) {
            return null;
        }
        double d = b == 0 ? (a == 0 ? 0 : 1) : (a - b) / b;
        return Double.parseDouble(String.format(Locale.ROOT, "%.3e", d));
    }

    static void deleteTree(Path dir) throws Exception {
        if (!Files.exists(dir)) {
            return;
        }
        try (Stream<Path> s = Files.walk(dir)) {
            for (Path p : s.sorted(Comparator.reverseOrder()).toList()) {
                Files.delete(p);
            }
        }
    }
}
