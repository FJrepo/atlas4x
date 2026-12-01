package dev.atlas4x.cli.rules;

import dev.atlas4x.cli.common.Mappers;
import dev.atlas4x.cli.rules.YieldInputs.Input;
import dev.atlas4x.cli.stage.Db;
import java.math.BigDecimal;
import java.sql.SQLException;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;

/** Reads reconciled facts and appends the yield rows to the ruleset's derive transaction. */
final class YieldDerivation {

    private YieldDerivation() {
    }

    static void append(Db db, String schema, Ruleset ruleset, int tiles, StringBuilder sql) throws SQLException {
        if (ruleset.yields().isEmpty()) {
            return;
        }
        String table = schema + ".derived_yield";
        sql.append("""
                CREATE TABLE IF NOT EXISTS %s (
                    ruleset_id text NOT NULL, tile_idx int NOT NULL, metric_id text NOT NULL,
                    pips int CHECK (pips BETWEEN 0 AND 5), status text, score numeric, input_values jsonb NOT NULL,
                    CHECK ((pips IS NULL AND status IS NOT NULL AND score IS NULL)
                        OR (pips IS NOT NULL AND status IS NULL AND score IS NOT NULL)),
                    PRIMARY KEY (ruleset_id, metric_id, tile_idx));
                DELETE FROM %s WHERE ruleset_id = %s;
                """.formatted(table, table, Db.lit(ruleset.id())));
        for (String name : YieldRule.NAMES) {
            YieldRule rule = ruleset.yields().get(name);
            List<Map<Integer, Input>> columns = new ArrayList<>();
            for (String input : rule.inputs()) {
                columns.add(YieldInputs.read(db, schema, input));
            }
            List<String> rows = new ArrayList<>();
            for (int i = 0; i < tiles; i++) {
                int tile = i;
                List<Input> inputs = columns.stream().map(c -> c.getOrDefault(tile, YieldInputs.UNAVAILABLE)).toList();
                List<BigDecimal> values = inputs.stream().map(Input::value).toList();
                BigDecimal score = rule.score(values);
                Integer pips = score == null ? null : rule.pips(score);
                String status = score == null ? YieldInputs.missingStatus(inputs.stream().map(Input::status).toList()) : null;
                rows.add("(" + Db.lit(ruleset.id()) + ", " + tile + ", " + Db.lit(YieldRule.metric(name))
                        + ", " + pips + ", " + (status == null ? "NULL" : Db.lit(status)) + ", " + score + ", "
                        + Db.lit(Mappers.JSON.writeValueAsString(values)) + "::jsonb)");
            }
            sql.append("INSERT INTO ").append(table).append(" VALUES\n")
                    .append(String.join(",\n", rows)).append(";\n");
        }
    }
}
