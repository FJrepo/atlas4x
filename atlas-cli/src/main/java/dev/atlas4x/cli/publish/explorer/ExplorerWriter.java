package dev.atlas4x.cli.publish.explorer;

import dev.atlas4x.cli.country.CountryModule;
import dev.atlas4x.cli.country.CountryModules;
import dev.atlas4x.cli.reconcile.ReconcileContext;
import dev.atlas4x.cli.world.World;
import dev.atlas4x.cli.common.InputLineage;
import dev.atlas4x.cli.facts.FactsSchema;
import dev.atlas4x.cli.facts.LabourMetrics;
import dev.atlas4x.cli.facts.MetricCatalog;
import dev.atlas4x.cli.rules.Deriver;
import dev.atlas4x.cli.rules.YieldInputs;
import dev.atlas4x.cli.rules.YieldRule;
import dev.atlas4x.cli.stage.Db;
import dev.atlas4x.core.stats.Rounding;
import java.io.IOException;
import java.math.BigDecimal;
import java.math.RoundingMode;
import java.sql.SQLException;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;

/** Publishes administrative tables from unrounded world facts. */
public final class ExplorerWriter {

    @FunctionalInterface
    public interface Output {
        void write(String path, Object content) throws IOException;
    }

    record Level(String id, String de, String en) {
    }

    record Column(String id, String key, String de, String en, String unit, String kind, String method,
            String aggregation, int decimals) {
        static Column metric(String id, String key, String aggregation) {
            var metric = MetricCatalog.metric(id);
            return new Column(id, key, metric.labelDe(), metric.labelEn(), metric.unit(), metric.kind(),
                    metric.method(), aggregation, metric.decimals());
        }

        Column measured() {
            return new Column(id, key, de, en, unit, kind, "measured", aggregation, decimals);
        }

        Map<String, Object> descriptor(Level level, List<String> sources) {
            return object("id", id, "level", level.id(), "label", label(de, en), "unit", unit,
                    "kind", kind, "method", method, "aggregation", aggregation, "sources", sources);
        }
    }

    private static final List<Level> LEVELS = List.of(new Level("municipality", "Gemeinden", "Municipalities"),
            new Level("district", "Bezirke", "Districts"));
    private static final List<Column> COLUMNS = List.of(
            new Column("pop.total", "pop", "Bevölkerung", "Population", "persons", "extensive", "measured",
                    "observation", 1),
            new Column("pop.density", "density", "Bevölkerungsdichte", "Population density", "persons/km²",
                    "intensive", "modelled", "area-mean", 1),
            new Column("area.km2", "area", "Fläche", "Area", "km²", "extensive", "measured", "sum",
                    2),
            Column.metric("gdp.total", "gdp", "sum"),
            Column.metric("built.share", "built", "area-mean"),
            Column.metric("elev.mean", "elev", "area-mean"));
    private static final List<Column> LABOUR = List.of(
            Column.metric(LabourMetrics.WORKERS, "workers", "sum").measured(),
            Column.metric(LabourMetrics.DENSITY, "job_density", "area-mean"),
            Column.metric(LabourMetrics.SECONDARY, "secondary", "share"),
            Column.metric(LabourMetrics.TERTIARY, "tertiary", "share"),
            Column.metric(LabourMetrics.AEST_RATE, "aest_rate", "share"),
            Column.metric(LabourMetrics.AMS_COUNT, "ams_count", "sum").measured());
    private static final Column TERRAIN = new Column("terrain.dominant", "terrain", "Vorherrschendes Gelände",
            "Dominant terrain", "class", "categorical", "rule", "dominant", 0);

    private ExplorerWriter() {
    }

    public static void write(Db db, String schema, World world, String ruleset, InputLineage lineage,
            Map<String, YieldRule> yields, Output out)
            throws SQLException, IOException {
        FactsSchema.check(schema);
        boolean labour = LABOUR.stream()
                .anyMatch(c -> lineage.layers().containsKey("explorer/municipality/" + c.id() + ".json"));
        var countries = CountryModules.full(world);
        var municipal = countries.stream().flatMap(c -> c.municipalMetrics().stream())
                .filter(m -> lineage.layers().containsKey("explorer/municipality/" + m.id() + ".json")).toList();
        var municipalColumns = municipal.stream().map(m -> {
            var column = Column.metric(m.id(), m.id(), m.aggregation());
            return m.measured() ? column.measured() : column;
        }).toList();
        var populationCountries = CountryModules.boundaries(world).stream().filter(c -> c.population().isPresent())
                .map(CountryModule::iso).toList();
        String sql = query(schema, ruleset != null, labour, ReconcileContext.countryArraySql(populationCountries));
        var rows = ruleset == null ? db.query(sql) : db.query(sql, ruleset);
        checkPopulation(db, schema, rows);
        for (String table : municipal.stream().map(CountryModule.MunicipalMetric::table).distinct().toList()) {
            addMunicipalMetrics(db, schema, rows, table);
        }

        if (!yields.isEmpty()) {
            addMunicipalYields(db, schema, rows, ruleset, yields, countries);
        }

        List<Map<String, Object>> levels = new ArrayList<>();
        List<Map<String, Object>> columns = new ArrayList<>();
        for (Level level : LEVELS) {
            var levelRows = rows.stream().filter(row -> level.id().equals(row.get("level"))).toList();
            if (levelRows.isEmpty()) {
                continue;
            }
            String prefix = "explorer/" + level.id() + "/";
            levels.add(object("id", level.id(), "label", label(level.de(), level.en()), "count", levelRows.size()));
            var units = unitColumns(levelRows);
            out.write(prefix + "units.json", units);
            List<Column> levelColumns = new ArrayList<>(COLUMNS);
            if (level.id().equals("district")) {
                levelColumns.set(0, new Column("pop.total", "pop", "Bevölkerung", "Population", "persons",
                        "extensive", "measured", "sum", 1));
            }
            LABOUR.stream().filter(c -> lineage.layers().containsKey(prefix + c.id() + ".json"))
                    .forEach(levelColumns::add);
            municipalColumns.stream()
                    .filter(c -> lineage.layers().containsKey(prefix + c.id() + ".json"))
                    .forEach(levelColumns::add);
            if (ruleset != null) {
                levelColumns.add(TERRAIN);
            }
            if ("municipality".equals(level.id()) && !yields.isEmpty()) {
                for (String name : YieldRule.NAMES) {
                    var yield = yields.get(name);
                    String id = YieldRule.metric(name);
                    levelColumns.add(new Column(id, id, yield.label().get("de"), yield.label().get("en"),
                            "pips", "extensive", "rule", "sum", 0));
                }
            }
            for (Column column : levelColumns) {
                String path = prefix + column.id() + ".json";
                var yield = column.id().startsWith("yield.") ? yields.get(column.id().substring(6)) : null;
                var sources = yield == null ? lineage.sourcesFor(path) : java.util.stream.Stream
                        .concat(yield.sources(lineage).stream(), lineage.sourcesFor("admin/units.json").stream())
                        .distinct().sorted().toList();
                var descriptor = column.descriptor(level, sources);
                if ("municipality".equals(level.id())) {
                    var comparisons = switch (column.id()) {
                        case LabourMetrics.SECONDARY -> comparisons(levelRows, "secondary_count", "residents15");
                        case LabourMetrics.TERTIARY -> comparisons(levelRows, "tertiary_count", "residents15");
                        case LabourMetrics.AEST_RATE -> comparisons(levelRows, "aest_count", "labour_force");
                        default -> Map.<String, BigDecimal>of();
                    };
                    if (!comparisons.isEmpty()) {
                        descriptor.put("comparisonByCountry", comparisons);
                    }
                }
                columns.add(descriptor);
                out.write(path, columnFile(level, column, levelRows, units.get("id").size(), countries));
            }
            for (var country : countries) {
                var profile = country.municipalProfile();
                if (profile.isPresent()) {
                    MunicipalStructureWriter.write(db, schema, lineage, profile.orElseThrow(), level, levelRows, columns,
                            out);
                }
            }
        }
        if (!levels.isEmpty()) {
            out.write("explorer/catalog.json", object("levels", levels, "columns", columns));
        }
    }

    /** Sum the unrounded matched numerators and eligible denominators of covered municipalities. */
    static Map<String, BigDecimal> comparisons(List<Map<String, Object>> rows, String numerator, String denominator) {
        Map<String, BigDecimal> counts = new TreeMap<>();
        Map<String, BigDecimal> eligible = new TreeMap<>();
        for (var row : rows) {
            if (row.get(numerator) instanceof BigDecimal count && row.get(denominator) instanceof BigDecimal base
                    && base.signum() > 0) {
                String iso = (String) row.get("iso");
                counts.merge(iso, count, BigDecimal::add);
                eligible.merge(iso, base, BigDecimal::add);
            }
        }
        counts.replaceAll((iso, count) -> count.divide(eligible.get(iso), 12, RoundingMode.HALF_UP));
        return counts;
    }

    private static void addMunicipalMetrics(Db db, String schema, List<Map<String, Object>> rows, String table)
            throws SQLException {
        var unitsById = new java.util.HashMap<String, Map<String, Object>>();
        rows.forEach(row -> unitsById.put((String) row.get("id"), row));
        for (var metric : db.query("SELECT unit_id, metric_id, value FROM " + schema + "." + table)) {
            var unit = unitsById.get(metric.get("unit_id"));
            if (unit != null) {
                unit.put((String) metric.get("metric_id"), metric.get("value"));
            }
        }
    }

    /** Sum exact municipal shares of scored hexes. Column publishing rounds the final total. */
    static void addMunicipalYields(Db db, String schema, List<Map<String, Object>> rows, String ruleset,
            Map<String, YieldRule> yields, List<CountryModule> countries) throws SQLException {
        var units = new java.util.HashMap<String, Map<String, Object>>();
        rows.forEach(row -> units.put((String) row.get("id"), row));
        Map<String, Map<String, String>> inputGaps = new java.util.HashMap<>();
        for (var country : countries) {
            inputGaps.putAll(country.municipalYieldInputGaps(db, schema));
        }
        Map<String, List<String>> inputs = new TreeMap<>();
        Map<String, java.util.Set<String>> reporting = new TreeMap<>();
        for (var entry : yields.entrySet()) {
            String metric = YieldRule.metric(entry.getKey());
            var operands = entry.getValue().inputs().stream().map(YieldRule::sourceMetric).toList();
            inputs.put(metric, operands);
            var nationalInputs = CountryModules.nationalMetricInputs(operands);
            if (!nationalInputs.isEmpty()) {
                reporting.put(metric, countries.stream().filter(c -> nationalInputs.stream().allMatch(c::reportsMetric))
                        .map(CountryModule::iso).collect(java.util.stream.Collectors.toSet()));
            }
        }
        for (var total : db.query("""
                SELECT f.unit_id, m.metric_id, sum(f.area_share::numeric * y.pips) AS value,
                       array_agg(DISTINCT coalesce(y.status, 'missing')) FILTER (WHERE y.pips IS NULL) AS statuses
                FROM %1$s.fragment f JOIN %1$s.admin_unit u ON u.id = f.unit_id AND u.level = 'municipality'
                CROSS JOIN unnest(?::text[]) m(metric_id)
                LEFT JOIN %1$s.derived_yield y
                    ON y.tile_idx = f.tile_idx AND y.metric_id = m.metric_id AND y.ruleset_id = ?
                GROUP BY f.unit_id, m.metric_id
                """.formatted(schema), inputs.keySet().toArray(String[]::new), ruleset)) {
            var unit = units.get(total.get("unit_id"));
            if (unit == null) {
                throw new IllegalStateException("Municipal yield with no Explorer unit " + total.get("unit_id"));
            }
            String metric = (String) total.get("metric_id");
            var reporters = reporting.get(metric);
            var gaps = inputGaps.getOrDefault(total.get("unit_id"), Map.of());
            var localStatuses = inputs.get(metric).stream().filter(gaps::containsKey).map(gaps::get).toList();
            if (reporters != null && !reporters.contains(unit.get("iso"))) {
                unit.put(metric + ".status", "not_reported");
            } else if (!localStatuses.isEmpty()) {
                unit.put(metric + ".status", YieldInputs.missingStatus(localStatuses));
            } else if (total.get("value") != null) {
                unit.put(metric, total.get("value"));
            } else {
                var statuses = ((List<?>) total.get("statuses")).stream().map(String.class::cast).toList();
                unit.put(metric + ".status", YieldInputs.municipalMissingStatus(statuses));
            }
        }
    }

    static Map<String, List<Object>> unitColumns(List<Map<String, Object>> rows) {
        var keys = List.of("id", "name", "parents", "tiles", "label_tile");
        Map<String, List<Object>> units = new LinkedHashMap<>();
        String previous = null;
        for (var row : rows) {
            String id = (String) row.get("id");
            if (previous != null && previous.compareTo(id) >= 0) {
                throw new IllegalStateException("Explorer units must be strictly sorted: " + previous + ", " + id);
            }
            if (!(row.get("tiles") instanceof List<?> tiles) || !tiles.contains(row.get("label_tile"))) {
                throw new IllegalStateException("Explorer labelTile is not a member tile for " + id);
            }
            previous = id;
        }
        for (String key : keys) {
            units.put(key.equals("label_tile") ? "labelTile" : key, rows.stream().map(row -> row.get(key)).toList());
        }
        return units;
    }

    static Map<String, Object> columnFile(Level level, Column column, List<Map<String, Object>> rows,
            int expected, List<CountryModule> countries) {
        var providers = CountryModules.all().stream()
                .filter(c -> c.reportsMetric(column.id())
                        || c.municipalMetrics().stream().anyMatch(m -> m.id().equals(column.id())))
                .toList();
        var reportingCountries = providers.stream().filter(countries::contains).map(CountryModule::iso)
                .collect(java.util.stream.Collectors.toSet());
        List<Object> values = new ArrayList<>();
        Map<String, String> statuses = new LinkedHashMap<>();
        for (var row : rows) {
            Object value = row.get(column.key());
            if (value == null) {
                String status = (String) row.get(switch (column.key()) {
                    case "pop", "density" -> "pop_status";
                    default -> column.key() + ".status";
                });
                if (status == null) {
                    status = !providers.isEmpty() && !reportingCountries.contains(row.get("iso"))
                            ? "not_reported" : "missing";
                }
                statuses.put(Integer.toString(values.size()), status);
            }
            values.add(value instanceof Number n ? Rounding.roundPositive(n.doubleValue(), column.decimals()) : value);
        }
        if (values.size() != expected) {
            throw new IllegalStateException("Misaligned Explorer column " + level.id() + "/" + column.id());
        }
        return object("column", column.id(), "level", level.id(), "values", values, "status", statuses);
    }

    private static void checkPopulation(Db db, String schema, List<Map<String, Object>> rows) throws SQLException {
        BigDecimal source = (BigDecimal) db.scalar("""
                SELECT coalesce(sum(o.value::numeric), 0)
                FROM {s}.observation o JOIN {s}.admin_unit u ON u.id = o.zone_id
                WHERE o.metric_id = 'pop.total' AND u.level = 'municipality'
                  AND EXISTS (SELECT 1 FROM {s}.fragment f WHERE f.unit_id = u.id)
                """.replace("{s}", schema));
        BigDecimal published = rows.stream()
                .filter(row -> "municipality".equals(row.get("level")))
                .map(row -> (Number) row.get("pop")).filter(java.util.Objects::nonNull)
                .map(value -> Rounding.roundPositive(value.doubleValue(), COLUMNS.getFirst().decimals()))
                .reduce(BigDecimal.ZERO, BigDecimal::add);
        if (source.compareTo(published) != 0) {
            throw new IllegalStateException("Explorer municipal population " + published + " != source total " + source);
        }
    }

    // Sum numeric casts so the database can aggregate in any order without floating-point drift.
    // Unit totals include off-map allocations. Tile membership and raster summaries use in-release fragments.
    private static String query(String schema, boolean withTerrain, boolean withLabour, String populationCountries) {
        String terrain = withTerrain ? """
                LEFT JOIN {s}.derived_tile_metric terrain ON terrain.tile_idx = f.tile_idx
                    AND terrain.metric_id = '%s' AND terrain.ruleset_id = ?
                """.formatted(Deriver.TERRAIN) : "";
        String labour = withLabour ? """
                ), labour AS (
                    SELECT m.id, sum(o.value::numeric) FILTER (WHERE o.metric_id = 'workplace.total') AS workers,
                           sum(o.value::numeric) FILTER (WHERE o.metric_id = 'education.residents15') AS residents15,
                           sum(o.value::numeric) FILTER (WHERE o.metric_id = 'education.secondary.estimated') AS secondary,
                           sum(o.value::numeric) FILTER (WHERE o.metric_id = 'education.tertiary.estimated') AS tertiary,
                           sum(o.value::numeric) FILTER (WHERE o.metric_id = 'unemployment.labourforce15') AS labour_force,
                           sum(o.value::numeric) FILTER (WHERE o.metric_id = 'unemployment.aest.estimated') AS aest_count,
                           sum(o.value::numeric) FILTER (WHERE o.metric_id = 'unemployment.ams') AS ams_count
                    FROM membership m JOIN {s}.observation o ON o.zone_id = m.member
                    WHERE o.metric_id IN ('workplace.total', 'education.residents15', 'education.secondary.estimated',
                        'education.tertiary.estimated', 'unemployment.labourforce15', 'unemployment.aest.estimated',
                        'unemployment.ams')
                    GROUP BY m.id
                """ : "";
        String labourColumns = withLabour ? """
                , l.workers, l.workers / nullif(t.area, 0) AS job_density,
                  l.secondary / nullif(l.residents15, 0) AS secondary,
                  l.tertiary / nullif(l.residents15, 0) AS tertiary,
                  l.aest_count / nullif(l.labour_force, 0) AS aest_rate, l.ams_count,
                  l.secondary AS secondary_count, l.tertiary AS tertiary_count, l.residents15,
                  l.aest_count, l.labour_force
                """ : "";
        return """
                WITH visible AS (
                    SELECT u.id, u.iso, u.parents, ST_Area(u.geom)::numeric AS area,
                           o.value::numeric AS pop, coalesce(o.status,
                               CASE WHEN u.iso <> ALL({population_countries}) THEN 'not_reported' END) AS pop_status
                    FROM {s}.admin_unit u
                    LEFT JOIN {s}.observation o ON o.zone_id = u.id AND o.metric_id = 'pop.total'
                    WHERE u.level = 'municipality'
                      AND EXISTS (SELECT 1 FROM {s}.fragment f WHERE f.unit_id = u.id)
                ), membership AS (
                    SELECT id AS member, id FROM visible
                    UNION ALL
                    SELECT DISTINCT v.id, d.id
                    FROM visible v JOIN {s}.admin_unit d ON d.id = ANY(v.parents)
                    WHERE d.iso = v.iso AND d.level = 'district'
                {labour_cte}
                ), gdp AS (
                    SELECT a.unit_id, sum(a.value::numeric) AS value
                    FROM {s}.allocation a JOIN visible v ON v.id = a.unit_id
                    WHERE a.metric_id = 'gdp.total' GROUP BY a.unit_id
                ), totals AS (
                    SELECT m.id, sum(v.area) / 1000000 AS area,
                           CASE WHEN count(v.pop) = count(*) THEN sum(v.pop) END AS pop,
                           min(v.pop_status) AS pop_status, sum(g.value) AS gdp
                    FROM membership m JOIN visible v ON v.id = m.member
                    LEFT JOIN gdp g ON g.unit_id = m.member GROUP BY m.id
                ), population_by_fragment AS (
                    SELECT unit_id, tile_idx, sum(value::numeric) AS pop
                    FROM {s}.allocation WHERE metric_id = 'pop.total' AND tile_idx IS NOT NULL
                    GROUP BY unit_id, tile_idx
                ), tiles AS (
                    SELECT m.id, f.tile_idx, sum(f.area_m2::numeric) AS area,
                           sum(p.pop) AS pop, b.value::numeric AS built, e.value::numeric AS elev, {terrain_code} AS code
                    FROM {s}.fragment f JOIN membership m ON m.member = f.unit_id
                    LEFT JOIN population_by_fragment p ON p.unit_id = f.unit_id AND p.tile_idx = f.tile_idx
                    LEFT JOIN {s}.tile_metric b ON b.tile_idx = f.tile_idx AND b.metric_id = 'built.share'
                    LEFT JOIN {s}.tile_metric e ON e.tile_idx = f.tile_idx AND e.metric_id = 'elev.mean'
                    {terrain_join}
                    GROUP BY m.id, f.tile_idx, b.value, e.value, {terrain_group}
                ), coverage AS (
                    SELECT id, array_agg(tile_idx ORDER BY tile_idx) AS tiles,
                           (array_agg(tile_idx ORDER BY pop DESC NULLS LAST, tile_idx))[1] AS label_tile,
                           sum(built * area) / nullif(sum(area) FILTER (WHERE built IS NOT NULL), 0) AS built,
                           sum(elev * area) / nullif(sum(area) FILTER (WHERE elev IS NOT NULL), 0) AS elev
                    FROM tiles GROUP BY id
                ), dominant AS (
                    SELECT DISTINCT ON (id) id, code
                    FROM tiles WHERE code IS NOT NULL
                    GROUP BY id, code ORDER BY id, sum(area) DESC, code COLLATE "C"
                )
                SELECT u.id, u.iso, u.level, u.name, u.parents, c.tiles, c.label_tile, t.pop, t.pop_status,
                       t.pop / nullif(t.area, 0) AS density, t.area, t.gdp, c.built, c.elev, d.code AS terrain {labour_columns}
                FROM totals t JOIN {s}.admin_unit u USING (id)
                JOIN coverage c USING (id) LEFT JOIN dominant d USING (id)
                {labour_join}
                ORDER BY u.id COLLATE "C"
                """.replace("{population_countries}", populationCountries)
                .replace("{terrain_code}", withTerrain ? "terrain.code" : "NULL::text")
                .replace(", {terrain_group}", withTerrain ? ", terrain.code" : "")
                .replace("{terrain_join}", terrain)
                .replace("{labour_cte}", labour)
                .replace("{labour_columns}", labourColumns)
                .replace("{labour_join}", withLabour ? "LEFT JOIN labour l USING (id)" : "")
                .replace("{s}", schema);
    }

    static Map<String, Object> label(String de, String en) {
        return object("de", de, "en", en);
    }

    static Map<String, Object> object(Object... pairs) {
        Map<String, Object> map = new LinkedHashMap<>();
        for (int i = 0; i < pairs.length; i += 2) {
            map.put((String) pairs[i], pairs[i + 1]);
        }
        return map;
    }
}
