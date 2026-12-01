package dev.atlas4x.cli.countries.at;

import dev.atlas4x.cli.stage.CsvLoader;
import dev.atlas4x.cli.stage.SourceReport;
import dev.atlas4x.cli.stage.SourceStager;
import dev.atlas4x.cli.stage.StageContext;
import java.nio.charset.StandardCharsets;
import java.util.List;

public final class BdaMonumentsStager implements SourceStager {

    public static final String SOURCE = "bda-monuments-2026";
    private static final List<String> ASSETS = List.of("burgenland", "kaernten", "niederoesterreich",
            "oberoesterreich", "salzburg", "steiermark", "tirol", "vorarlberg", "wien");

    @Override
    public String source() {
        return SOURCE;
    }

    @Override
    public void stage(StageContext ctx, SourceReport report) throws Exception {
        String s = report.schema();
        ctx.db().exec("CREATE TABLE " + s + ".listing (land text, heris text CHECK (heris ~ '^[0-9]+$'), "
                + "municipality text, cadastral text, PRIMARY KEY (land, heris))");
        for (String asset : ASSETS) {
            var file = ctx.rawFiles(SOURCE, asset).getFirst();
            long rows = CsvLoader.load(ctx.db(), file, StandardCharsets.UTF_8, ';', s, "csv");
            ctx.db().update("INSERT INTO " + s + ".listing SELECT ?, trim(heris_id), trim(gemeinde), trim(kg) FROM "
                    + s + ".csv", asset);
            report.check(asset + "Rows", rows);
        }
        ctx.db().exec("DROP TABLE " + s + ".csv; CREATE INDEX ON " + s + ".listing (heris)");
    }
}
