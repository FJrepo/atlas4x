package dev.atlas4x.cli.reconcile;

import java.io.StringReader;

/** Writes per-tile metric values into {@code tile_metric} (NaN = no value; status optional). */
final class TileMetrics {

    private TileMetrics() {
    }

    static void create(ReconcileContext ctx) throws Exception {
        ctx.db().exec(ctx.sql("""
                CREATE TABLE {s}.tile_metric (tile_idx int NOT NULL, metric_id text NOT NULL, value double precision,
                    status text CHECK (status IN ('suppressed', 'not_reported', 'missing', 'outside')),
                    PRIMARY KEY (tile_idx, metric_id))
                """));
    }

    /** Inserts one metric for all tiles; {@code status} may be null (then NaN values get status 'missing'). */
    static void insert(ReconcileContext ctx, String metric, double[] values, String[] status) throws Exception {
        StringBuilder b = new StringBuilder();
        for (int i = 0; i < values.length; i++) {
            double v = values[i];
            String st = status == null ? null : status[i];
            boolean hasValue = Double.isFinite(v) && st == null;
            if (!hasValue && st == null) {
                st = "missing";
            }
            b.append(i).append('\t').append(metric).append('\t').append(hasValue ? Double.toString(v) : "\\N")
                    .append('\t').append(st == null ? "\\N" : st).append('\n');
        }
        ctx.db().copyIn(ctx.schema() + ".tile_metric (tile_idx, metric_id, value, status)", "(FORMAT text)",
                new StringReader(b.toString()));
    }
}
