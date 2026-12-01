package dev.atlas4x.cli.publish.explorer;

import static dev.atlas4x.cli.publish.explorer.ExplorerWriter.label;
import static dev.atlas4x.cli.publish.explorer.ExplorerWriter.object;

import dev.atlas4x.cli.common.InputLineage;
import dev.atlas4x.cli.country.MunicipalProfile;
import dev.atlas4x.cli.publish.explorer.ExplorerWriter.Column;
import dev.atlas4x.cli.publish.explorer.ExplorerWriter.Level;
import dev.atlas4x.cli.publish.explorer.ExplorerWriter.Output;
import dev.atlas4x.cli.stage.Db;
import java.io.IOException;
import java.math.BigDecimal;
import java.math.RoundingMode;
import java.sql.SQLException;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/** Reuses Explorer's ordinary numeric column files and adds one row-aligned population series. */
final class MunicipalStructureWriter {
    private static final String PREFIX = "explorer/municipality/";
    private static final int SHARE_DECIMALS = 8;

    private MunicipalStructureWriter() {
    }

    static void write(Db db, String schema, InputLineage lineage, MunicipalProfile profile, Level level,
            List<Map<String, Object>> rows, List<Map<String, Object>> descriptors, Output out) throws SQLException, IOException {
        if (!"municipality".equals(level.id()) || !lineage.layers().containsKey(profile.trend().file())) {
            return;
        }
        Map<String, Map<String, Object>> units = new HashMap<>();
        rows.stream().filter(row -> profile.iso().equals(row.get("iso")))
                .forEach(row -> units.put(gkz(row, profile), row));

        Map<String, List<Number>> national = new HashMap<>();
        for (var row : db.query("SELECT gkz, topic, counts FROM " + schema + ".municipal_structure")) {
            String gkz = (String) row.get("gkz");
            String id = (String) row.get("topic");
            List<Number> counts = counts(row);
            if (gkz.equals(profile.iso())) {
                national.put(id, counts);
                continue;
            }
            var unit = units.get(gkz);
            var topic = profile.topics().stream().filter(t -> t.id().equals(id)).findFirst().orElseThrow();
            long total = sum(counts);
            if (total <= 0 || counts.size() != topic.bands().size() || unit == null) {
                throw new IllegalStateException("Invalid municipal structure row " + gkz + "/" + id);
            }
            for (int i = 0; i < counts.size(); i++) {
                var band = topic.bands().get(i);
                unit.put(topic.column(band, "count"), counts.get(i));
                unit.put(topic.column(band, "share"), share(counts.get(i), total));
            }
        }
        var median = profile.median();
        Number nationalMedian = null;
        for (var row : db.query("SELECT gkz, value FROM " + schema + ".municipal_median_age")) {
            if (profile.iso().equals(row.get("gkz"))) {
                nationalMedian = (Number) row.get("value");
            } else {
                units.get(row.get("gkz")).put(median.id(), row.get("value"));
            }
        }

        for (var topic : profile.topics()) {
            List<Number> reference = national.get(topic.id());
            long total = sum(reference);
            for (int i = 0; i < topic.bands().size(); i++) {
                var band = topic.bands().get(i);
                String count = topic.column(band, "count");
                String share = topic.column(band, "share");
                column(level, rows, descriptors, out, lineage, profile.iso(),
                        new Column(count, count, band.de(), band.en(), "persons", "extensive", "measured",
                                "sum", 0),
                        topic.period(), topic.methodDe(), topic.methodEn(), reference.get(i));
                column(level, rows, descriptors, out, lineage, profile.iso(),
                        new Column(share, share, band.de(), band.en(), "share", "intensive", "measured",
                                "share", SHARE_DECIMALS),
                        topic.period(), topic.methodDe(), topic.methodEn(), share(reference.get(i), total));
            }
        }
        column(level, rows, descriptors, out, lineage, profile.iso(),
                new Column(median.id(), median.id(), "Medianalter", "Median age", "years", "intensive", "measured",
                        "observation", 1), median.period(), median.methodDe(), median.methodEn(), nationalMedian);
        trend(db, schema, lineage, profile, rows, out);
    }

    private static void column(Level level, List<Map<String, Object>> rows, List<Map<String, Object>> descriptors,
            Output out, InputLineage lineage, String country, Column column, String period, String methodDe,
            String methodEn, Number national) throws IOException {
        String path = PREFIX + column.id() + ".json";
        var descriptor = column.descriptor(level, lineage.sourcesFor(path));
        descriptor.put("referencePeriod", period);
        descriptor.put("methodText", label(methodDe, methodEn));
        if (column.unit().equals("share")) {
            descriptor.put("comparisonByCountry", Map.of(country, national));
        } else {
            descriptor.put("nationalReferenceByCountry", Map.of(country, national));
        }
        Map<String, Map<String, Long>> coverage = new java.util.TreeMap<>();
        for (var row : rows) {
            String iso = (String) row.get("iso");
            var counts = coverage.computeIfAbsent(iso, key -> objectCounts());
            counts.merge("total", 1L, Long::sum);
            if (row.get(column.key()) != null) {
                counts.merge("reported", 1L, Long::sum);
            } else if (!country.equals(iso)) {
                row.put(column.key() + ".status", "not_reported");
            }
        }
        descriptor.put("coverageByCountry", coverage);
        descriptors.add(descriptor);
        out.write(path, ExplorerWriter.columnFile(level, column, rows, rows.size(), List.of()));
    }

    private static Map<String, Long> objectCounts() {
        Map<String, Long> counts = new LinkedHashMap<>();
        counts.put("reported", 0L);
        counts.put("total", 0L);
        return counts;
    }

    private static void trend(Db db, String schema, InputLineage lineage, MunicipalProfile profile,
            List<Map<String, Object>> rows, Output out)
            throws SQLException, IOException {
        Map<String, List<Number>> series = new HashMap<>();
        for (var row : db.query("SELECT gkz, counts FROM " + schema + ".municipal_population_trend")) {
            series.put((String) row.get("gkz"), counts(row));
        }
        List<List<Number>> values = new ArrayList<>();
        Map<String, String> status = new LinkedHashMap<>();
        for (var row : rows) {
            List<Number> counts = profile.iso().equals(row.get("iso")) ? series.get(gkz(row, profile)) : null;
            if (counts == null) {
                status.put(Integer.toString(values.size()), "not_reported");
            }
            values.add(counts);
        }
        String file = profile.trend().file();
        out.write(file, object("years", profile.trend().years(), "values", values, "status", status,
                "national", Map.of(profile.iso(), series.get(profile.iso())), "sources", lineage.sourcesFor(file)));
    }

    private static String gkz(Map<String, Object> row, MunicipalProfile profile) {
        return ((String) row.get("id")).substring(profile.unitPrefix().length());
    }

    private static List<Number> counts(Map<String, Object> row) {
        return ((List<?>) row.get("counts")).stream().map(Number.class::cast).toList();
    }

    private static long sum(List<Number> numbers) {
        return numbers.stream().mapToLong(Number::longValue).sum();
    }

    private static BigDecimal share(Number count, long total) {
        return BigDecimal.valueOf(count.longValue()).divide(BigDecimal.valueOf(total), 12, RoundingMode.HALF_UP);
    }
}
