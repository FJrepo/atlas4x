package dev.atlas4x.cli.stage;

import dev.atlas4x.cli.common.Mappers;
import dev.atlas4x.cli.fetch.LockFile;
import java.io.IOException;
import java.sql.Array;
import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Types;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Runs stagers in order. Per source: check the pinned raw files against the lock (size and SHA-256), build a new
 * staging generation ({@code stg_<source>__g<id>} and its raster directory, {@link StagingGenerations}), stage into
 * it, collect table statistics, and only on success activate it ({@code stg_<source>} then shows it) together with
 * the {@code meta.source_snapshot} row, in one transaction. A failing source is recorded, its generation dropped, the
 * previously active generation kept, and the other sources still run. Superseded generations are dropped at the end.
 */
public final class StageRunner {

    public static final String ATLAS_VERSION = "0.1.0-SNAPSHOT";

    private final StageContext ctx;

    public StageRunner(StageContext ctx) {
        this.ctx = ctx;
    }

    /** Runs the stagers; returns their reports keyed by source id (in run order). */
    public Map<String, SourceReport> run(List<SourceStager> stagers) throws SQLException, IOException {
        try (var lock = DbLease.exclusive(ctx.db(), "stage-run:" + ctx.world().id())) {
            StagingGenerations gens = new StagingGenerations(ctx.db());
            gens.sweepInterrupted(ctx.world(), ctx.worldStagingDir(), ctx::log);
            return run(stagers, gens);
        }
    }

    private Map<String, SourceReport> run(List<SourceStager> stagers, StagingGenerations gens) throws SQLException {
        long runId = startRun(stagers.stream().map(SourceStager::source).toList());
        Map<String, SourceReport> reports = new LinkedHashMap<>();
        boolean failed = false;
        for (SourceStager s : stagers) {
            long start = System.nanoTime();
            List<LockFile.Entry> inputs = ctx.lockEntries(s.source());
            SourceReport report;
            StagingGenerations.Generation g;
            Map<String, Long> upstream;
            try {
                upstream = StagingGenerations.upstreamGenerations(ctx.db(), ctx.world(), s);
                ctx.snapshotPinned(s.source());
                g = gens.create(ctx.world(), s, inputs, upstream, runId, ctx.worldStagingDir());
                report = new SourceReport(s.source(), g.schema());
            } catch (Exception e) {
                discardPendingRaw();
                failed = true;
                report = new SourceReport(s.source(), StageContext.schemaFor(s.source()));
                report.fail(e.getClass().getSimpleName() + ": " + e.getMessage());
                ctx.log("FAILED " + s.source() + " before staging: " + e.getMessage());
                report.seconds((System.nanoTime() - start) / 1e9);
                recordSnapshot(runId, report, null);
                reports.put(s.source(), report);
                continue;
            }
            ctx.log("== " + s.source() + " -> " + g.schema() + " (" + g.rasterDir() + ")");
            ctx.generationDir(g.rasterDir());
            try (var dependencies = upstream.isEmpty() ? null
                    : StagingGenerations.lease(ctx.db(), upstream, ctx::log)) {
                ctx.upstreamGenerations(upstream);
                ctx.installRawSnapshot();
                s.stage(ctx, report);
                report.collectTables(ctx);
                if (!s.retainsRawInputs()) {
                    ctx.discardRawSnapshot();
                }
            } catch (Exception e) {
                discardPendingRaw();
                report.fail(e.getClass().getSimpleName() + ": " + e.getMessage());
            } finally {
                ctx.generationDir(null);
                ctx.upstreamGenerations(Map.of());
            }
            report.seconds((System.nanoTime() - start) / 1e9);
            if (report.status().equals("ok")) {
                try {
                    StagingGenerations.Generation gen = g;
                    SourceReport rep = report;
                    gens.activate(g, c -> insertSnapshot(c, runId, rep, gen.id()));
                    ctx.log("   active: " + StageContext.schemaFor(s.source()) + " -> " + g.schema());
                } catch (Exception e) {
                    report.fail("activation failed: " + e.getMessage());
                }
            }
            if (!report.status().equals("ok")) {
                failed = true;
                ctx.log("FAILED " + s.source() + ": " + report.toMap().get("error") + " (generation " + g.schema()
                        + " dropped; the active generation is unchanged)");
                try {
                    gens.fail(g);
                } catch (Exception e) {
                    ctx.log("warning: cannot drop " + g.schema() + ": " + e.getMessage());
                }
                recordSnapshot(runId, report, g.id());
            }
            reports.put(s.source(), report);
        }
        try {
            gens.collectGarbage(stagers.stream().map(SourceStager::source).toList(), ctx::log);
        } catch (Exception e) {
            ctx.log("warning: dropping superseded staging generations failed: " + e.getMessage());
        }
        finishRun(runId, failed ? "failed" : "ok", failed ? "see source_snapshot.message" : null);
        return reports;
    }

    private void discardPendingRaw() {
        try {
            ctx.discardPendingRawSnapshot();
        } catch (IOException e) {
            ctx.log("warning: cannot remove the pending raw input snapshot: " + e.getMessage());
        }
    }

    private long startRun(List<String> sources) throws SQLException {
        try (Connection c = ctx.db().dataSource().getConnection();
                PreparedStatement ps = c.prepareStatement(
                        "INSERT INTO meta.stage_run (world, sources, atlas_version) VALUES (?, ?, ?) RETURNING id")) {
            Array arr = c.createArrayOf("text", sources.toArray());
            ps.setString(1, ctx.world().id());
            ps.setArray(2, arr);
            ps.setString(3, ATLAS_VERSION);
            try (ResultSet rs = ps.executeQuery()) {
                rs.next();
                return rs.getLong(1);
            }
        }
    }

    private void finishRun(long runId, String status, String message) throws SQLException {
        ctx.db().update("UPDATE meta.stage_run SET finished_at = now(), status = ?, message = ? WHERE id = ?", status,
                message, runId);
    }

    private void recordSnapshot(long runId, SourceReport report, Long generationId) throws SQLException {
        try (Connection c = ctx.db().dataSource().getConnection()) {
            insertSnapshot(c, runId, report, generationId);
        }
    }

    private void insertSnapshot(Connection c, long runId, SourceReport report, Long generationId) throws SQLException {
        List<LockFile.Entry> inputs = ctx.lockEntries(report.source());
        try (PreparedStatement ps = c.prepareStatement("INSERT INTO meta.source_snapshot (stage_run_id, world, "
                + "source_id, schema_name, status, inputs, report, message, generation_id) "
                + "VALUES (?, ?, ?, ?, ?, ?::jsonb, ?::jsonb, ?, ?)")) {
            ps.setLong(1, runId);
            ps.setString(2, ctx.world().id());
            ps.setString(3, report.source());
            ps.setString(4, report.schema());
            ps.setString(5, report.status());
            ps.setString(6, Mappers.JSON.writeValueAsString(inputs));
            ps.setString(7, Mappers.JSON.writeValueAsString(report.toMap()));
            ps.setString(8, (String) report.toMap().get("error"));
            if (generationId == null) {
                ps.setNull(9, Types.BIGINT);
            } else {
                ps.setLong(9, generationId);
            }
            ps.executeUpdate();
        }
    }
}
