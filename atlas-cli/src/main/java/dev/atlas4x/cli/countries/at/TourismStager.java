package dev.atlas4x.cli.countries.at;

import dev.atlas4x.cli.common.Mappers;
import dev.atlas4x.cli.stage.Db;
import dev.atlas4x.cli.stage.SourceReport;
import dev.atlas4x.cli.stage.SourceStager;
import dev.atlas4x.cli.stage.StageContext;
import dev.atlas4x.cli.world.World;
import java.io.StringReader;
import java.util.List;
import java.util.Objects;
import java.util.stream.Collectors;

public final class TourismStager implements SourceStager {

    public static final String SOURCE = "statat-tourism-municipal";
    static final List<String> OBERTAUERN_GKZ = List.of("50422", "50512");
    public static final String OBERTAUERN_MEMBERS = OBERTAUERN_GKZ.stream().map(Db::lit).collect(Collectors.joining(", "));
    public static final String OBERTAUERN_ZONE = "AT:tourism:obertauern";

    public record Season(String asset, String nights, String intensity, String period, String de, String en) {
    }

    public static final List<Season> SEASONS = List.of(
            new Season("summer-nights", "tourism.summer.nights", "tourism.summer.intensity",
                    "2025-05/2025-10", "Sommer 2025", "Summer 2025"),
            new Season("winter-nights", "tourism.winter.nights", "tourism.winter.intensity",
                    "2024-11/2025-04", "Winter 2024/25", "Winter 2024/25"));

    @Override
    public String source() {
        return SOURCE;
    }

    @Override
    public List<String> upstreamSources(World world) {
        return List.of("statat-municipality-register-2026");
    }

    @Override
    public void stage(StageContext ctx, SourceReport report) throws Exception {
        String table = report.schema() + ".season";
        ctx.db().exec("CREATE TABLE " + table + " (asset text, gkz text, nights bigint, PRIMARY KEY (asset, gkz))");
        for (Season season : SEASONS) {
            var file = ctx.rawFiles(SOURCE, season.asset()).getFirst();
            var features = Mappers.JSON.readTree(file.toFile()).path("features");
            if (!features.isArray() || features.isEmpty()) {
                throw new IllegalStateException("Missing STATatlas features: " + file);
            }
            StringBuilder copy = new StringBuilder();
            for (var feature : features) {
                var data = feature.path("properties");
                String gkz = data.path("ID").asString("");
                var nights = data.path("V1");
                if (!gkz.matches("[1-9][0-9]{4}") || !feature.path("geometry").isNull()
                        || !Objects.equals(nights, data.path("V1_ABS")) || !nights.isNull()
                        && (!nights.isNumber() || nights.decimalValue().signum() < 0
                            || nights.decimalValue().stripTrailingZeros().scale() > 0)) {
                    throw new IllegalStateException("Invalid STATatlas table row: " + data);
                }
                copy.append(season.asset()).append('\t').append(gkz).append('\t')
                        .append(nights.isNull() ? "\\N" : nights.decimalValue().longValueExact()).append('\n');
            }
            ctx.db().copyIn(table, "(FORMAT text)", new StringReader(copy.toString()));
        }
        String register = ctx.requireUpstreamSchema("statat-municipality-register-2026");
        var gaps = ctx.db().query("""
                WITH expected AS (
                    SELECT a.asset, m.gkz FROM (SELECT DISTINCT asset FROM %1$s) a
                    CROSS JOIN %2$s.municipality m
                    WHERE m.kind = 'municipality'
                )
                SELECT e.asset, e.gkz, s.asset, s.gkz FROM expected e FULL JOIN %1$s s USING (asset, gkz)
                WHERE e.gkz IS NULL OR s.gkz IS NULL
                """.formatted(table, register));
        if (!gaps.isEmpty()) {
            throw new IllegalStateException("STATatlas municipality keys do not match the 2026 register: " + gaps);
        }
        // STATatlas repeats one joint Obertauern report on the two municipal map rows.
        var joint = ctx.db().query("""
                SELECT asset, count(DISTINCT nights) AS values
                FROM %s WHERE gkz IN (%s) GROUP BY asset
                HAVING count(*) <> 2 OR count(nights) <> 2 OR count(DISTINCT nights) <> 1
                """.formatted(table, OBERTAUERN_MEMBERS));
        if (!joint.isEmpty()) {
            throw new IllegalStateException("Obertauern joint tourism reports disagree: " + joint);
        }
        report.check("coverage", ctx.db().query("""
                WITH reporting_zones AS (
                    SELECT asset, CASE WHEN gkz IN (%s) THEN '%s' ELSE gkz END AS zone,
                           max(nights) AS nights
                    FROM %s GROUP BY asset, zone
                )
                SELECT asset, count(nights) AS reported, count(*) - count(nights) AS missing,
                       sum(nights) AS nights FROM reporting_zones GROUP BY asset ORDER BY asset
                """.formatted(OBERTAUERN_MEMBERS, OBERTAUERN_ZONE, table)));
    }
}
