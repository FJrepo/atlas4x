package dev.atlas4x.cli.stage.sources;

import dev.atlas4x.cli.stage.SourceReport;
import dev.atlas4x.cli.stage.SourceStager;
import dev.atlas4x.cli.stage.StageContext;
import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.io.StringReader;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import dev.atlas4x.cli.common.SafeNames;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.zip.ZipEntry;
import java.util.zip.ZipFile;

/**
 * Eurostat 2021 census grid V3 (1 km, EPSG:3035). The CSV member of the cached ZIP is streamed (no extraction of
 * the 1.3 GB GeoPackage); cells whose square intersects bbox + halo are kept with all attributes. GRD_ID encodes
 * the lower-left corner ({@code CRS3035RES1000mN<y>E<x>}), from which the cell polygon is built. The special
 * values -8888 (confidential) and -9999 (not available) are kept as published (not reported ≠ zero).
 */
public final class CensusGridStager implements SourceStager {

    static final Pattern GRD = Pattern.compile("CRS3035RES(\\d+)mN(\\d+)E(\\d+)");
    static final String MEMBER = "ESTAT_Census_2021_V3.csv";

    /**
     * The expected columns of the V3 CSV (lower case; GRD_ID first). The header is checked against this list before any
     * DDL, so no downloaded text becomes an SQL identifier unchecked.
     */
    static final List<String> COLUMNS = List.of("grd_id", "t", "m", "f", "y_lt15", "y_1564", "y_ge65", "emp", "nat",
            "eu_oth", "oth", "same", "chg_in", "chg_out", "land_surface", "populated", "cntr_id");

    /**
     * The census CSV header as column names: BOM stripped, trimmed, lower case; each must be a plain SQL identifier
     * ({@link SafeNames#sqlIdentifier}), unique, and the set must be exactly {@link #COLUMNS} with GRD_ID first.
     */
    static List<String> columns(String headerLine) {
        if (headerLine == null) {
            throw new IllegalStateException("Census CSV is empty (no header)");
        }
        List<String> cols = new ArrayList<>();
        for (String h : headerLine.replace("﻿", "").split(",", -1)) {
            String c = h.trim().toLowerCase(Locale.ROOT);
            try {
                SafeNames.sqlIdentifier(c);
            } catch (IllegalArgumentException e) {
                throw new IllegalStateException("Unexpected census CSV header (" + e.getMessage() + "): " + headerLine);
            }
            if (cols.contains(c)) {
                throw new IllegalStateException("Duplicate census CSV column " + c + ": " + headerLine);
            }
            cols.add(c);
        }
        if (!cols.getFirst().equals("grd_id") || !new HashSet<>(cols).equals(new HashSet<>(COLUMNS))) {
            throw new IllegalStateException("Unexpected census CSV header: " + headerLine + " (expected the columns "
                    + COLUMNS + ", GRD_ID first)");
        }
        return cols;
    }

    @Override
    public String source() {
        return "eurostat-geostat-2021";
    }

    @Override
    public void stage(StageContext ctx, SourceReport report) throws Exception {
        String s = report.schema();
        Path zipPath = ctx.rawFiles(source(), "census-grid-v3").getFirst();
        double[] b = ctx.stagingBbox();
        StringBuilder rows = new StringBuilder();
        List<String> header;
        long scanned = 0;
        long kept = 0;
        long unallocated = 0;
        try (ZipFile zip = new ZipFile(zipPath.toFile())) {
            ZipEntry entry = zip.stream().filter(e -> e.getName().endsWith("/" + MEMBER) || e.getName().equals(MEMBER))
                    .findFirst().orElseThrow(() -> new IllegalStateException(MEMBER + " not found in " + zipPath));
            try (BufferedReader r = new BufferedReader(new InputStreamReader(zip.getInputStream(entry),
                    StandardCharsets.UTF_8), 1 << 20)) {
                header = columns(r.readLine());
                String line;
                while ((line = r.readLine()) != null) {
                    scanned++;
                    int comma = line.indexOf(',');
                    Matcher m = GRD.matcher(line.substring(0, comma));
                    if (!m.matches()) {
                        unallocated++;
                        continue;
                    }
                    double res = Double.parseDouble(m.group(1));
                    double y = Double.parseDouble(m.group(2));
                    double x = Double.parseDouble(m.group(3));
                    if (x + res > b[0] && x < b[2] && y + res > b[1] && y < b[3]) {
                        rows.append(line).append('\n');
                        kept++;
                    }
                }
            }
        }
        StringBuilder ddl = new StringBuilder("CREATE TABLE " + s + ".census_grid_raw (");
        for (int i = 0; i < header.size(); i++) {
            ddl.append(i == 0 ? "" : ", ").append(header.get(i)).append(" text");
        }
        ctx.db().exec(ddl.append(")").toString());
        ctx.db().copyIn(s + ".census_grid_raw", "(FORMAT csv)", new StringReader(rows.toString()));
        StringBuilder cols = new StringBuilder();
        for (String c : header) {
            switch (c) {
                case "grd_id", "cntr_id" -> cols.append(", ").append(c);
                case "land_surface" -> cols.append(", nullif(").append(c).append(", '')::double precision AS ").append(c);
                default -> cols.append(", nullif(").append(c).append(", '')::bigint AS ").append(c);
            }
        }
        ctx.db().exec("""
                CREATE TABLE %1$s.census_grid AS
                SELECT %2$s,
                       ST_MakeEnvelope(substring(grd_id from 'E([0-9]+)$')::float8, substring(grd_id from 'N([0-9]+)E')::float8,
                                       substring(grd_id from 'E([0-9]+)$')::float8 + substring(grd_id from 'RES([0-9]+)m')::float8,
                                       substring(grd_id from 'N([0-9]+)E')::float8 + substring(grd_id from 'RES([0-9]+)m')::float8,
                                       3035)::geometry(Polygon, 3035) AS geom
                FROM %1$s.census_grid_raw ORDER BY grd_id;
                ALTER TABLE %1$s.census_grid ADD PRIMARY KEY (grd_id);
                ALTER TABLE %1$s.census_grid ADD COLUMN in_core boolean;
                UPDATE %1$s.census_grid SET in_core = ST_Intersects(geom, %3$s) AND NOT ST_Touches(geom, %3$s);
                CREATE INDEX ON %1$s.census_grid USING gist (geom);
                DROP TABLE %1$s.census_grid_raw;
                """.formatted(s, cols.substring(2), ctx.coreEnvelopeSql()));
        report.check("csvRowsScanned", scanned);
        report.check("cellsWithoutGeometry", unallocated);
        report.check("cellsInStagingBbox", kept);
        report.check("coreBbox", ctx.db().one("SELECT count(*) AS cells, sum(t) FILTER (WHERE t >= 0) AS population_t, "
                + "count(*) FILTER (WHERE t = -8888) AS t_confidential, count(*) FILTER (WHERE t = -9999) AS t_unavailable "
                + "FROM " + s + ".census_grid WHERE in_core"));
        report.check("cellsByReportingCountries", ctx.db().query("SELECT cntr_id, count(*) AS cells, sum(t) FILTER "
                + "(WHERE t >= 0) AS population_t FROM " + s + ".census_grid GROUP BY 1 ORDER BY 1"));
    }
}
