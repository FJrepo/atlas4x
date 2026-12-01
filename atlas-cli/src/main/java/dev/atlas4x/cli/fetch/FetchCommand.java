package dev.atlas4x.cli.fetch;

import dev.atlas4x.cli.common.Files2;
import dev.atlas4x.cli.common.Workspace;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.Callable;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import picocli.CommandLine.Command;
import picocli.CommandLine.Option;

/** {@code atlas fetch}: the only online step. Downloads a world's inputs into the raw cache and pins them. */
@Command(name = "fetch", mixinStandardHelpOptions = true,
        description = {"Download a world's inputs into the raw cache ($ATLAS_CACHE_DIR/raw/<source>/<asset>/<file>)",
            "and pin them in worlds/<world>.lock.json. Cached files that match the lock are not downloaded again."})
public class FetchCommand implements Callable<Integer> {

    @Option(names = "--world", defaultValue = "fixture", description = "World id (worlds/<id>.yaml). Default: ${DEFAULT-VALUE}")
    String worldId;

    @Option(names = "--source", description = "Only this source id")
    String source;

    @Option(names = "--force", description = "Re-download even if cached, and re-pin changed upstream content")
    boolean force;

    @Option(names = "--offline", description = "Do not download; fail if any input is missing or not pinned")
    boolean offline;

    @Option(names = "--parallel", defaultValue = "3", description = "Inputs downloaded in parallel (items of one "
            + "input are sequential). Default: ${DEFAULT-VALUE}")
    int parallel;

    @Option(names = "--root", description = "Repository root (default: $ATLAS_ROOT or the nearest parent with sources.yaml)")
    Path root;

    @Override
    public Integer call() throws Exception {
        if (force && offline) {
            System.err.println("--force and --offline exclude each other");
            return 2;
        }
        Workspace ws = Workspace.load(root, worldId);
        if (ws.sharedStagingMessage("fetch") != null) {
            System.err.println(ws.sharedStagingMessage("fetch"));
            return 2;
        }
        FetchPlan.Plan plan = FetchPlan.plan(ws.world(), ws.registry(), ws.paths().root(), source,
                Workspace.configuredCredentials());
        // Keys of the complete world (all sources), used to drop stale lock entries.
        Set<String> worldKeys = new HashSet<>();
        for (FetchPlan.Target t : FetchPlan.plan(ws.world(), ws.registry(), ws.paths().root(), null,
                Workspace.configuredCredentials()).targets()) {
            worldKeys.add(t.key());
        }
        Path lockPath = ws.paths().lockFile(ws.world().id());
        LockFile lock = LockFile.read(lockPath, ws.world().id());
        Map<String, LockFile.Entry> pinned = lock.byKey();

        System.out.printf("atlas fetch --world %s%s: %d files, cache %s%n", ws.world().id(),
                source == null ? "" : " --source " + source, plan.targets().size(), ws.paths().rawDir());
        for (FetchPlan.Skipped s : plan.skipped()) {
            System.out.printf("SKIP %s/%s: %s%n", s.source(), s.asset(), s.reason());
        }

        Fetcher fetcher = new Fetcher(ws.paths(), new Http(), FetchCommand::log);
        Map<String, List<FetchPlan.Target>> byInput = new LinkedHashMap<>();
        for (FetchPlan.Target t : plan.targets()) {
            byInput.computeIfAbsent(t.source() + "/" + t.asset(), k -> new ArrayList<>()).add(t);
        }
        long start = System.nanoTime();
        List<Fetcher.Outcome> outcomes = Collections.synchronizedList(new ArrayList<>());
        try (ExecutorService pool = Executors.newFixedThreadPool(Math.max(1, parallel))) {
            List<Future<?>> futures = new ArrayList<>();
            for (List<FetchPlan.Target> group : byInput.values()) {
                futures.add(pool.submit(() -> {
                    for (FetchPlan.Target t : group) {
                        Fetcher.Outcome o = fetcher.fetch(t, pinned.get(t.key()), force, offline);
                        outcomes.add(o);
                        log(String.format(Locale.ROOT, "%-10s %s%s", o.status(), t.key(),
                                o.message() == null ? "" : "  (" + o.message() + ")"));
                    }
                }));
            }
            for (Future<?> f : futures) {
                f.get();
            }
        }
        double seconds = (System.nanoTime() - start) / 1e9;

        List<Fetcher.Outcome> sorted = new ArrayList<>(outcomes);
        sorted.sort((a, b) -> a.target().key().compareTo(b.target().key()));
        long downloaded = 0;
        long total = 0;
        int failed = 0;
        System.out.println();
        System.out.printf("%-10s %10s %8s  %s%n", "STATUS", "SIZE", "SECONDS", "SOURCE/ASSET/FILE");
        for (Fetcher.Outcome o : sorted) {
            long size = o.entry() == null ? 0 : o.entry().size();
            total += size;
            downloaded += o.downloadedBytes();
            if (o.status() == Fetcher.Status.FAILED) {
                failed++;
            }
            System.out.printf(Locale.ROOT, "%-10s %10s %8.1f  %s%n", o.status(), Files2.human(size), o.seconds(),
                    o.target().key());
        }
        System.out.printf(Locale.ROOT, "%d files, %s in cache, %s downloaded in %.1f s, %d failed, %d skipped%n",
                sorted.size(), Files2.human(total), Files2.human(downloaded), seconds, failed, plan.skipped().size());

        if (!offline) {
            Map<String, LockFile.Entry> next = new LinkedHashMap<>(pinned);
            next.keySet().retainAll(worldKeys);
            for (Fetcher.Outcome o : sorted) {
                if (o.entry() != null) {
                    next.put(o.target().key(), o.entry());
                }
            }
            boolean written = LockFile.of(ws.world().id(), next.values()).write(lockPath);
            System.out.println((written ? "Lock updated: " : "Lock unchanged: ") + lockPath);
        }
        if (failed > 0) {
            for (Fetcher.Outcome o : sorted) {
                if (o.status() == Fetcher.Status.FAILED) {
                    System.err.println("FAILED " + o.target().key() + ": " + o.message());
                }
            }
            return 1;
        }
        return 0;
    }

    static synchronized void log(String line) {
        System.out.println(line);
    }
}
