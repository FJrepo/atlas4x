package dev.atlas4x.cli.fetch;

import dev.atlas4x.cli.common.AtlasPaths;
import dev.atlas4x.cli.common.Files2;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.Objects;
import java.util.function.Consumer;

/**
 * Brings one {@link FetchPlan.Target} into the raw cache and returns its lock entry.
 *
 * <ul>
 *   <li>Cached and matching the lock: nothing is downloaded.</li>
 *   <li>Cached but not in the lock: adopted (hashed, pinned).</li>
 *   <li>Not cached: downloaded; if the lock pins different bytes for the same request, the download is rejected
 *       unless {@code force} (upstream changed: re-pin deliberately).</li>
 *   <li>{@code offline}: never downloads; every target must be cached and pinned.</li>
 * </ul>
 */
public final class Fetcher {

    public enum Status { CACHED, ADOPTED, DOWNLOADED, UPDATED, FAILED }

    public record Outcome(FetchPlan.Target target, Status status, LockFile.Entry entry, long downloadedBytes,
            double seconds, String message) {
    }

    private final AtlasPaths paths;
    private final Http http;
    private final Consumer<String> log;

    public Fetcher(AtlasPaths paths, Http http, Consumer<String> log) {
        this.paths = paths;
        this.http = http;
        this.log = log;
    }

    static LockFile.Entry entryFor(FetchPlan.Target t, long size, String sha256) {
        return new LockFile.Entry(t.source(), t.asset(), t.file(), t.url(), t.isPost() ? t.method() : null,
                t.requestSha256(), size, sha256);
    }

    /** True when the pinned entry describes the same request as the target (URL, method, query). */
    public static boolean sameRequest(LockFile.Entry pinned, FetchPlan.Target t) {
        return pinned.url().equals(t.url()) && (pinned.method() == null ? "GET" : pinned.method()).equals(t.method())
                && Objects.equals(pinned.requestSha256(), t.requestSha256());
    }

    public Outcome fetch(FetchPlan.Target t, LockFile.Entry pinned, boolean force, boolean offline) {
        long start = System.nanoTime();
        Path file = paths.rawFile(t.source(), t.asset(), t.file());
        try {
            boolean requestChanged = pinned != null && !sameRequest(pinned, t);
            boolean cached = Files.isRegularFile(file);
            Provenance previous = cached && pinned == null && !force ? Provenance.read(file) : null;
            boolean differentCacheRequest = previous != null && !sameRequest(previous, t);
            if (cached && !force && !requestChanged && !differentCacheRequest) {
                long size = Files.size(file);
                String sha = Files2.sha256(file);
                if (pinned != null) {
                    if (pinned.sha256().equals(sha) && pinned.size() == size) {
                        ensureProvenance(t, file, size, sha);
                        return new Outcome(t, Status.CACHED, pinned, 0, secs(start), null);
                    }
                    return fail(t, start, "cached file differs from the lock (sha256 " + abbrev(sha) + " vs "
                            + abbrev(pinned.sha256()) + "); rerun with --force to re-download and re-pin");
                }
                if (offline) {
                    return fail(t, start, "cached but not pinned in the lock (run atlas fetch online)");
                }
                if (previous == null && !provenance(t, size, sha, null, null, null, null).writeIfAbsent(file)) {
                    previous = Provenance.read(file);
                    if (previous == null || !sameRequest(previous, t)) {
                        return fail(t, start, "cache provenance changed while adopting; retry the fetch");
                    }
                }
                if (previous != null && (!sha.equals(previous.sha256()) || previous.size() != size)) {
                    return fail(t, start, "cached file differs from its provenance; rerun with --force to re-download");
                }
                return new Outcome(t, Status.ADOPTED, entryFor(t, size, sha), 0, secs(start), "adopted from cache");
            }
            if (offline) {
                return fail(t, start, requestChanged || differentCacheRequest ? "request changed since the lock (fetch online)"
                        : "missing in the raw cache (offline): " + file);
            }
            Files.createDirectories(file.getParent());
            Path tmp = file.resolveSibling("." + t.file() + ".part-" + ProcessHandle.current().pid());
            try {
                log.accept("GET  " + t.key() + " <- " + (t.isPost() ? t.url() + " (POST query)" : t.url()));
                Http.Result r = http.download(t, tmp, log);
                if (pinned != null && !requestChanged && !force && !pinned.sha256().equals(r.sha256())) {
                    return fail(t, start, "upstream content differs from the lock (sha256 " + abbrev(r.sha256())
                            + " vs " + abbrev(pinned.sha256()) + "); rerun with --force to accept the new snapshot");
                }
                Http.moveIntoPlace(tmp, file);
                provenance(t, r.size(), r.sha256(), Instant.now().truncatedTo(ChronoUnit.SECONDS).toString(),
                        r.etag(), r.lastModified(), r.contentType()).write(file);
                Status status = pinned != null && !pinned.sha256().equals(r.sha256()) ? Status.UPDATED
                        : Status.DOWNLOADED;
                return new Outcome(t, status, entryFor(t, r.size(), r.sha256()), r.size(), secs(start), null);
            } finally {
                Files.deleteIfExists(tmp);
            }
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            return fail(t, start, "interrupted");
        } catch (IOException | RuntimeException e) {
            return fail(t, start, e.getClass().getSimpleName() + ": " + e.getMessage());
        }
    }

    private void ensureProvenance(FetchPlan.Target t, Path file, long size, String sha) throws IOException {
        Provenance p = Provenance.read(file);
        if (p != null && sameRequest(p, t) && sha.equals(p.sha256()) && p.size() == size) {
            return;
        }
        provenance(t, size, sha, null, null, null, null).write(file);
    }

    private static boolean sameRequest(Provenance p, FetchPlan.Target t) {
        return t.url().equals(p.url()) && t.method().equals(p.method())
                && Objects.equals(t.requestSha256(), p.requestSha256());
    }

    private Provenance provenance(FetchPlan.Target t, long size, String sha, String fetchedAt, String etag,
            String lastModified, String contentType) {
        return new Provenance(Provenance.VERSION, t.source(), t.asset(), t.file(), t.url(), t.method(), t.body(),
                t.requestSha256(), fetchedAt, size, sha, etag, lastModified, contentType, t.licence(), t.licenceUrl(),
                Http.USER_AGENT);
    }

    private static Outcome fail(FetchPlan.Target t, long start, String message) {
        return new Outcome(t, Status.FAILED, null, 0, secs(start), message);
    }

    private static double secs(long start) {
        return (System.nanoTime() - start) / 1e9;
    }

    private static String abbrev(String sha) {
        return sha == null ? "null" : sha.substring(0, Math.min(12, sha.length()));
    }
}
