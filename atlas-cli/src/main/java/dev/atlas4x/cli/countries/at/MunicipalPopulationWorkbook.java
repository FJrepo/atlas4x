package dev.atlas4x.cli.countries.at;

import dev.atlas4x.cli.stage.SourceReport;
import dev.atlas4x.cli.stage.SourceStager;
import dev.atlas4x.cli.stage.StageContext;
import java.io.IOException;
import java.util.List;

/** The publisher's two 2026-geography population workbooks. Keep Vienna's municipal total, never its districts. */
enum MunicipalPopulationWorkbook implements SourceStager {
    BIRTHPLACE("statat-birthplace-2026", "Geburtsland"),
    TREND("statat-population-trend", "Insgesamt");

    private final String source;
    private final String sheet;

    MunicipalPopulationWorkbook(String source, String sheet) {
        this.source = source;
        this.sheet = sheet;
    }

    @Override
    public String source() {
        return source;
    }

    @Override
    public void stage(StageContext ctx, SourceReport report) throws Exception {
        String schema = report.schema();
        var file = ctx.rawFiles(source(), "workbook").getFirst();
        ctx.ogrTableToPostgis(file.toString(), sheet, schema, "raw",
                List.of("-oo", "HEADERS=DISABLE", "-oo", "FIELD_TYPES=STRING"));
        String selection = switch (this) {
            case BIRTHPLACE -> """
                    field3::bigint AS total,
                    ARRAY[field4::bigint, field7::bigint, field17::bigint,
                          field22::bigint + field23::bigint + field26::bigint + field28::bigint, field29::bigint]
                          AS counts
                    """;
            case TREND -> """
                    field27::bigint AS total,
                    ARRAY[field21::bigint, field22::bigint, field23::bigint, field24::bigint, field25::bigint,
                          field26::bigint, field27::bigint] AS counts
                    """;
        };
        if (this == BIRTHPLACE && ctx.db().count("SELECT count(*) FROM " + schema
                + ".raw WHERE field4 = 'Österreich' AND field7 LIKE 'EU- und EFTA-Staaten%'"
                + " AND field17 IS NULL") == 0) {
            throw new IOException("Unexpected Geburtsland workbook columns");
        }
        if (this == TREND) {
            var header = ctx.db().one("SELECT field21, field22, field23, field24, field25, field26, field27 FROM "
                    + schema + ".raw WHERE field1 = 'Gebietseinheit'");
            for (int i = 0; i < MunicipalStructure.YEARS.size(); i++) {
                String date = MunicipalStructure.YEARS.get(i) + "-01-01T00:00:00";
                if (!date.equals(header.get("field" + (21 + i)))) {
                    throw new IOException("Unexpected population trend workbook year " + date);
                }
            }
        }
        ctx.db().exec("""
                CREATE TABLE %1$s.municipality AS
                    SELECT field1 AS gkz, %2$s FROM %1$s.raw
                    WHERE field1 = 'AT' OR field1 ~ '^[0-9]{5}$';
                ALTER TABLE %1$s.municipality ADD PRIMARY KEY (gkz);
                DROP TABLE %1$s.raw;
                """.formatted(schema, selection));
        for (int i = 1; i <= (this == TREND ? 7 : 5); i++) {
            long rows = ctx.db().count("SELECT count(*) FROM " + schema + ".municipality WHERE counts[" + i
                    + "] >= 0");
            boolean sumsMatch = (Boolean) ctx.db().scalar("SELECT sum(counts[" + i + "]) FILTER (WHERE gkz <> 'AT')"
                    + " = max(counts[" + i + "]) FILTER (WHERE gkz = 'AT') FROM " + schema + ".municipality");
            if (rows != 2093 || !sumsMatch) {
                throw new IOException("Incomplete " + source + " workbook column " + i);
            }
        }
        if (this == BIRTHPLACE && ctx.db().count("SELECT count(*) FROM " + schema
                + ".municipality WHERE total IS DISTINCT FROM (SELECT sum(n) FROM unnest(counts) AS a(n))") != 0) {
            throw new IOException("Birthplace groups must sum to the resident population");
        }
        report.check("municipalities", 2092);
    }
}
