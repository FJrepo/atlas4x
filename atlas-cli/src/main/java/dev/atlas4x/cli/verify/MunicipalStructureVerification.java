package dev.atlas4x.cli.verify;

import dev.atlas4x.cli.common.Mappers;
import dev.atlas4x.cli.country.CountryModule;
import dev.atlas4x.cli.country.CountryModules;
import dev.atlas4x.cli.country.MunicipalProfile;
import dev.atlas4x.cli.country.MunicipalProfile.Topic;
import dev.atlas4x.cli.release.Explorer;
import dev.atlas4x.cli.release.Release;
import dev.atlas4x.cli.stage.Db;
import java.io.IOException;
import java.nio.file.Path;
import java.sql.SQLException;
import java.util.List;
import java.util.HashMap;
import java.util.Map;
import java.util.Optional;
import tools.jackson.databind.JsonNode;

/** Checks the additive Explorer columns and trend against their published totals. */
final class MunicipalStructureVerification {
    private MunicipalStructureVerification() {
    }

    static Optional<MunicipalProfile> profile(Release release) {
        return CountryModules.all().stream().map(CountryModule::municipalProfile).flatMap(Optional::stream)
                .filter(profile -> release.manifest().files().containsKey(profile.trend().file())
                        || profile.factsId().equals(release.manifest().facts())).findFirst();
    }

    static void check(Path dir, Release release, MunicipalProfile profile) throws IOException {
        require(release.manifest().files().containsKey(profile.trend().file()), "missing trend inventory entry");
        require(release.explorer() != null, "missing Explorer tables");
        var level = release.explorer().levels().stream().filter(l -> l.id().equals("municipality"))
                .findFirst().orElseThrow();
        Map<String, Explorer.Column> columns = new HashMap<>();
        level.columns().forEach(column -> columns.put(column.id(), column));
        JsonNode catalog = Mappers.JSON.readTree(dir.resolve(Explorer.CATALOG).toFile()).path("columns");
        Map<String, JsonNode> descriptors = new HashMap<>();
        for (JsonNode descriptor : catalog) {
            if ("municipality".equals(descriptor.path("level").asString())) {
                descriptors.put(descriptor.path("id").asString(), descriptor);
            }
        }
        int rows = level.units().size();
        boolean[] reported = new boolean[rows];
        int covered = 0;
        for (int row = 0; row < rows; row++) {
            reported[row] = level.units().get(row).id().startsWith(profile.unitPrefix());
            if (reported[row]) {
                covered++;
            }
        }
        require(covered == profile.municipalityCount(), "wrong municipality count for " + profile.iso());
        checkTrend(dir, level, columns.get("pop.total"), reported, profile);
        var age = profile.median();
        var median = column(columns, descriptors, age.id(), age.source(), "years", age.period(), profile);
        var reference = descriptors.get(age.id()).path("nationalReferenceByCountry").path(profile.iso());
        age(reference.asDouble(Double.NaN), profile.iso());
        for (int row = 0; row < rows; row++) {
            Double value = reported(median, row, reported[row]);
            if (value != null) {
                age(value, level.units().get(row).id());
            }
        }
        for (var topic : profile.topics()) {
            checkTopic(level, columns, descriptors, topic, reported, profile);
        }
    }

    static void checkDatabase(Path dir, Release release, Db db, String schema, MunicipalProfile profile)
            throws IOException, SQLException {
        var level = release.explorer().levels().stream().filter(l -> l.id().equals("municipality"))
                .findFirst().orElseThrow();
        var rows = new HashMap<String, Integer>();
        for (int i = 0; i < level.units().size(); i++) {
            String id = level.units().get(i).id();
            if (id.startsWith(profile.unitPrefix())) {
                rows.put(id.substring(profile.unitPrefix().length()), i);
            }
        }
        var columns = new HashMap<String, Explorer.Column>();
        level.columns().forEach(column -> columns.put(column.id(), column));
        for (var topic : profile.topics()) {
            var dbRows = db.query("SELECT gkz, counts FROM " + schema + ".municipal_structure WHERE topic = ?"
                    + " AND gkz <> ?", topic.id(), profile.iso());
            require(dbRows.size() == rows.size(), "facts coverage differs for " + topic.id());
            for (var row : dbRows) {
                Integer index = rows.get(row.get("gkz"));
                var counts = (List<?>) row.get("counts");
                require(index != null && counts.size() == topic.bands().size(), "unexpected facts row " + row);
                for (int i = 0; i < counts.size(); i++) {
                    String column = topic.column(topic.bands().get(i), "count");
                    require(sameNumber(columns.get(column).values().get(index), counts.get(i)),
                            "facts differ for " + row.get("gkz") + "/" + column);
                }
            }
        }
        JsonNode trend = Mappers.JSON.readTree(dir.resolve(profile.trend().file()).toFile());
        var national = descriptorsForMedian(dir, profile);
        var dbRows = db.query("SELECT gkz, value, counts FROM " + schema + ".municipal_median_age JOIN "
                + schema + ".municipal_population_trend USING (gkz)");
        require(dbRows.size() == rows.size() + 1, "facts coverage differs for median age or trend");
        for (var row : dbRows) {
            String gkz = (String) row.get("gkz");
            boolean country = profile.iso().equals(gkz);
            Integer index = rows.get(gkz);
            require(country || index != null, "unexpected facts municipality " + gkz);
            Object publishedMedian = country ? national.doubleValue()
                    : columns.get(profile.median().id()).values().get(index);
            require(sameNumber(publishedMedian, row.get("value")), "median age differs from facts for " + gkz);
            JsonNode series = country ? trend.path("national").path(profile.iso()) : trend.path("values").get(index);
            var counts = (List<?>) row.get("counts");
            require(series.size() == counts.size(), "trend length differs from facts for " + gkz);
            for (int i = 0; i < counts.size(); i++) {
                require(sameNumber(series.get(i).longValue(), counts.get(i)), "trend differs from facts for " + gkz);
            }
        }
    }

    private static JsonNode descriptorsForMedian(Path dir, MunicipalProfile profile) throws IOException {
        return Mappers.JSON.readTree(dir.resolve(Explorer.CATALOG).toFile()).path("columns").valueStream()
                .filter(desc -> profile.median().id().equals(desc.path("id").asString())
                        && "municipality".equals(desc.path("level").asString()))
                .findFirst().orElseThrow().path("nationalReferenceByCountry").path(profile.iso());
    }

    private static boolean sameNumber(Object a, Object b) {
        return a instanceof Number x && b instanceof Number y && x.doubleValue() == y.doubleValue();
    }

    private static void checkTrend(Path dir, Explorer.Level level, Explorer.Column population, boolean[] reported,
            MunicipalProfile profile)
            throws IOException {
        JsonNode trend = Mappers.JSON.readTree(dir.resolve(profile.trend().file()).toFile());
        var expectedYears = profile.trend().years();
        JsonNode years = trend.path("years");
        JsonNode values = trend.path("values");
        JsonNode statuses = trend.path("status");
        JsonNode national = trend.path("national").path(profile.iso());
        require(years.isArray() && years.size() == expectedYears.size()
                && values.isArray() && values.size() == reported.length
                && statuses.isObject() && statuses.size() == reported.length - profile.municipalityCount()
                && national.isArray() && national.size() == expectedYears.size(), "invalid trend shape");
        require(trend.path("sources").valueStream().anyMatch(value -> profile.trend().source().equals(value.asString())),
                "missing trend credit");
        long[] sums = new long[expectedYears.size()];
        for (int row = 0; row < reported.length; row++) {
            JsonNode series = values.get(row);
            JsonNode status = statuses.get(Integer.toString(row));
            if (!reported[row]) {
                require(series.isNull() && status != null && "not_reported".equals(status.asString()),
                        "invalid neighbour trend at row " + row);
                continue;
            }
            require(series.isArray() && series.size() == expectedYears.size() && status == null,
                    "missing trend at row " + row);
            for (int year = 0; year < expectedYears.size(); year++) {
                sums[year] += count(series.get(year), "trend row " + row);
            }
            require(sameNumber(series.get(expectedYears.size() - 1).longValue(), population.values().get(row)),
                    "2026 trend differs from population at " + level.units().get(row).id());
        }
        for (int year = 0; year < expectedYears.size(); year++) {
            require(years.get(year).isIntegralNumber() && years.get(year).intValue() == expectedYears.get(year),
                    "wrong trend year at index " + year);
            require(count(national.get(year), "national trend") == sums[year], "national trend sum mismatch");
        }
    }

    private static void checkTopic(Explorer.Level level, Map<String, Explorer.Column> columns,
            Map<String, JsonNode> descriptors, Topic topic, boolean[] reported, MunicipalProfile profile) throws IOException {
        var bands = topic.bands();
        var counts = new Explorer.Column[bands.size()];
        var shares = new Explorer.Column[bands.size()];
        var nationalCounts = new long[bands.size()];
        for (int i = 0; i < bands.size(); i++) {
            counts[i] = column(columns, descriptors, topic.column(bands.get(i), "count"), topic.source(), "persons",
                    topic.period(), profile);
            shares[i] = column(columns, descriptors, topic.column(bands.get(i), "share"), topic.source(), "share",
                    topic.period(), profile);
        }
        for (int row = 0; row < reported.length; row++) {
            long[] values = new long[bands.size()];
            double[] fractions = new double[bands.size()];
            long total = 0;
            for (int i = 0; i < bands.size(); i++) {
                Double n = reported(counts[i], row, reported[row]);
                Double fraction = reported(shares[i], row, reported[row]);
                if (n == null) {
                    continue;
                }
                require(n >= 0 && n == Math.rint(n), "invalid count in " + counts[i].id());
                values[i] = n.longValue();
                fractions[i] = fraction;
                nationalCounts[i] += values[i];
                total += values[i];
            }
            if (!reported[row]) {
                continue;
            }
            require(total > 0, "zero denominator at " + level.units().get(row).id() + "/" + topic.id());
            if (topic.residentPopulation()) {
                require(total == ((Number) columns.get("pop.total").values().get(row)).doubleValue(),
                        "resident count mismatch for " + level.units().get(row).id() + "/" + topic.id());
            }
            for (int i = 0; i < bands.size(); i++) {
                require(Math.abs(fractions[i] - (double) values[i] / total) <= 5.1e-9,
                        "share/count mismatch at " + level.units().get(row).id() + "/" + shares[i].id());
            }
        }
        long nationalTotal = java.util.Arrays.stream(nationalCounts).sum();
        for (int i = 0; i < bands.size(); i++) {
            var count = descriptors.get(counts[i].id()).path("nationalReferenceByCountry").path(profile.iso());
            var share = descriptors.get(shares[i].id()).path("comparisonByCountry").path(profile.iso());
            require(count(count, counts[i].id()) == nationalCounts[i]
                    && Math.abs(share.asDouble(Double.NaN) - (double) nationalCounts[i] / nationalTotal) <= 5.1e-13,
                    "national comparison mismatch for " + counts[i].id());
        }
    }

    private static Explorer.Column column(Map<String, Explorer.Column> columns, Map<String, JsonNode> descriptors,
            String id, String source, String unit, String period, MunicipalProfile profile) throws IOException {
        var column = columns.get(id);
        var descriptor = descriptors.get(id);
        require(column != null && descriptor != null && column.unit().equals(unit) && column.sources().contains(source)
                && period.equals(descriptor.path("referencePeriod").asString())
                && !descriptor.path("methodText").path("de").asString().isBlank()
                && !descriptor.path("methodText").path("en").asString().isBlank(),
                "missing column metadata for " + id);
        var coverage = descriptor.path("coverageByCountry").path(profile.iso());
        require(coverage.path("reported").asInt() == profile.municipalityCount()
                && coverage.path("total").asInt() == profile.municipalityCount(),
                "invalid national coverage for " + id);
        return column;
    }

    private static Double reported(Explorer.Column column, int row, boolean reported) throws IOException {
        Object value = column.values().get(row);
        String status = column.status().get(row);
        require(reported ? value instanceof Double && status == null : value == null && "not_reported".equals(status),
                "invalid coverage in " + column.id() + " at row " + row);
        return (Double) value;
    }

    private static void age(double value, String label) throws IOException {
        require(value >= 0 && value <= 120 && value * 2 == Math.rint(value * 2), "invalid median age for " + label);
    }

    private static long count(JsonNode node, String label) throws IOException {
        require(node.isIntegralNumber() && node.canConvertToLong() && node.longValue() >= 0,
                "invalid count in " + label);
        return node.longValue();
    }

    private static void require(boolean condition, String message) throws IOException {
        if (!condition) {
            throw new IOException(message);
        }
    }
}
