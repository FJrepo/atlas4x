package dev.atlas4x.cli.sources;

import dev.atlas4x.cli.common.Files2;
import dev.atlas4x.cli.common.Workspace;
import dev.atlas4x.cli.fetch.FetchPlan;
import dev.atlas4x.cli.fetch.Http;
import dev.atlas4x.cli.fetch.LockFile;
import dev.atlas4x.cli.fetch.Provenance;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.concurrent.Callable;
import picocli.CommandLine.Command;
import picocli.CommandLine.Option;

/**
 * {@code atlas sources check}: HEAD every input URL of a world and compare status, size, ETag and Last-Modified
 * with the lock (size) and the cached provenance (ETag, Last-Modified). Read-only: never downloads.
 */
@Command(name = "check", mixinStandardHelpOptions = true,
        description = {"HEAD each input URL of a world; compare size with the lock and ETag/Last-Modified with the",
            "cached provenance. Statuses: OK, CHANGED, UNPINNED, HTTP <code>, ERROR, SKIP."})
public class SourcesCheckCommand implements Callable<Integer> {

    @Option(names = "--source", description = "Only this source id")
    String source;

    @Option(names = "--world", defaultValue = "fixture", description = "World whose inputs are checked. Default: ${DEFAULT-VALUE}")
    String worldId;

    @Option(names = "--root", description = "Repository root (default: $ATLAS_ROOT or the nearest parent with sources.yaml)")
    Path root;

    record Row(String status, String key, String detail) {
    }

    @Override
    public Integer call() throws Exception {
        Workspace ws = Workspace.load(root, worldId);
        if (ws.sharedStagingMessage("sources check") != null) {
            System.err.println(ws.sharedStagingMessage("sources check"));
            return 2;
        }
        if (source != null) {
            ws.registry().require(source);
        }
        FetchPlan.Plan plan = FetchPlan.plan(ws.world(), ws.registry(), ws.paths().root(), source,
                Workspace.configuredCredentials());
        Map<String, LockFile.Entry> pinned = LockFile.read(ws.paths().lockFile(ws.world().id()), ws.world().id()).byKey();
        Http http = new Http();
        List<Row> rows = new ArrayList<>();
        int errors = 0;
        for (FetchPlan.Skipped s : plan.skipped()) {
            rows.add(new Row("SKIP", s.source() + "/" + s.asset(), s.reason()));
        }
        for (FetchPlan.Target t : plan.targets()) {
            if (t.isPost()) {
                rows.add(new Row("SKIP", t.key(), "POST query, not checkable with HEAD"));
                continue;
            }
            try {
                Http.Head h = http.head(t.url());
                if (h.status() < 200 || h.status() >= 300) {
                    rows.add(new Row("HTTP " + h.status(), t.key(), t.url()));
                    errors++;
                    continue;
                }
                LockFile.Entry e = pinned.get(t.key());
                Provenance p = Provenance.read(ws.paths().rawFile(t.source(), t.asset(), t.file()));
                List<String> diffs = new ArrayList<>();
                if (e != null && h.size() != null && h.size() != e.size()) {
                    diffs.add("size " + e.size() + " -> " + h.size());
                }
                if (p != null && p.etag() != null && h.etag() != null && !Objects.equals(p.etag(), h.etag())) {
                    diffs.add("ETag " + p.etag() + " -> " + h.etag());
                }
                if (p != null && p.lastModified() != null && h.lastModified() != null
                        && !Objects.equals(p.lastModified(), h.lastModified())) {
                    diffs.add("Last-Modified " + p.lastModified() + " -> " + h.lastModified());
                }
                String size = h.size() == null ? "size n/a" : Files2.human(h.size());
                String lm = h.lastModified() == null ? "" : ", Last-Modified " + h.lastModified();
                if (!diffs.isEmpty()) {
                    rows.add(new Row("CHANGED", t.key(), String.join("; ", diffs)));
                } else if (e == null) {
                    rows.add(new Row("UNPINNED", t.key(), size + lm));
                } else {
                    rows.add(new Row("OK", t.key(), size + lm));
                }
            } catch (Exception ex) {
                rows.add(new Row("ERROR", t.key(), ex.getClass().getSimpleName() + ": " + ex.getMessage()));
                errors++;
            }
        }
        for (Row r : rows) {
            System.out.printf("%-9s %-75s %s%n", r.status(), r.key(), r.detail());
        }
        long changed = rows.stream().filter(r -> r.status().equals("CHANGED")).count();
        System.out.printf("%d checked, %d changed, %d errors%n", rows.size(), changed, errors);
        return errors > 0 ? 1 : 0;
    }
}
