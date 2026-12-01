package dev.atlas4x.cli.fetch;

import dev.atlas4x.cli.common.Files2;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.URI;
import java.net.URLEncoder;
import java.net.http.HttpClient;
import java.net.http.HttpHeaders;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.security.MessageDigest;
import java.time.Duration;
import java.util.HexFormat;
import java.util.concurrent.ScheduledThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.function.Consumer;

/**
 * Plain {@link HttpClient} downloads: streamed to a temp file in the target directory, hashed on the fly, moved
 * atomically. Retries transient failures and honours {@code Retry-After} (HTTP 429/503), as the Wikidata Query
 * Service usage policy requires. The User-Agent identifies the project only (no personal data).
 */
public final class Http {

    public static final String USER_AGENT = "Atlas4X/0.1 (non-commercial open-data atlas)";
    private static final int MAX_ATTEMPTS = 4;
    private static final long MAX_RETRY_AFTER_S = 300;
    private static final Duration BODY_STALL_TIMEOUT = Duration.ofSeconds(180);
    private static final ScheduledThreadPoolExecutor BODY_WATCHDOG = bodyWatchdog();

    private static ScheduledThreadPoolExecutor bodyWatchdog() {
        var scheduler = new ScheduledThreadPoolExecutor(1, Thread.ofPlatform().daemon().name("atlas-http-watchdog").factory());
        scheduler.setRemoveOnCancelPolicy(true);
        return scheduler;
    }

    public record Result(long size, String sha256, String etag, String lastModified, String contentType) {
    }

    public record Head(int status, Long size, String etag, String lastModified, String contentType) {
    }

    private final HttpClient client = HttpClient.newBuilder()
            .followRedirects(HttpClient.Redirect.NORMAL)
            .connectTimeout(Duration.ofSeconds(30))
            .build();

    private HttpRequest.Builder base(String url) {
        return HttpRequest.newBuilder(URI.create(url))
                .timeout(Duration.ofSeconds(180))
                .header("User-Agent", USER_AGENT);
    }

    HttpRequest request(FetchPlan.Target t) {
        HttpRequest.Builder b = base(t.url());
        if (t.accept() != null) {
            b.header("Accept", t.accept());
        }
        if (t.isPost()) {
            String form = "query=" + URLEncoder.encode(t.body(), StandardCharsets.UTF_8);
            b.header("Content-Type", "application/x-www-form-urlencoded; charset=UTF-8")
                    .POST(HttpRequest.BodyPublishers.ofString(form, StandardCharsets.UTF_8));
        } else {
            b.GET();
        }
        return b.build();
    }

    public Head head(String url) throws IOException, InterruptedException {
        HttpRequest req = base(url).method("HEAD", HttpRequest.BodyPublishers.noBody()).build();
        HttpResponse<Void> resp = client.send(req, HttpResponse.BodyHandlers.discarding());
        HttpHeaders h = resp.headers();
        Long size = h.firstValueAsLong("Content-Length").isPresent()
                ? h.firstValueAsLong("Content-Length").getAsLong() : null;
        return new Head(resp.statusCode(), size, h.firstValue("ETag").orElse(null),
                h.firstValue("Last-Modified").orElse(null), h.firstValue("Content-Type").orElse(null));
    }

    /** Downloads {@code t} to {@code tmp} (overwritten). The caller moves it into place. */
    public Result download(FetchPlan.Target t, Path tmp, Consumer<String> log) throws IOException, InterruptedException {
        IOException last = null;
        for (int attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
            HttpResponse<InputStream> resp;
            try {
                resp = client.send(request(t), HttpResponse.BodyHandlers.ofInputStream());
            } catch (IOException e) {
                last = e;
                backoff(attempt, null, t, "I/O error " + e.getMessage(), log);
                continue;
            }
            int status = resp.statusCode();
            if (status == 200) {
                try {
                    return stream(t, resp, tmp, log);
                } catch (IOException e) {
                    last = e;
                    Files.deleteIfExists(tmp);
                    backoff(attempt, null, t, "transfer failed: " + e.getMessage(), log);
                    continue;
                }
            }
            resp.body().close();
            if (status == 429 || status == 503 || status >= 500) {
                last = new IOException("HTTP " + status + " for " + t.url());
                backoff(attempt, resp.headers().firstValue("Retry-After").orElse(null), t, "HTTP " + status, log);
                continue;
            }
            throw new IOException("HTTP " + status + " for " + t.url());
        }
        throw last != null ? last : new IOException("download failed: " + t.url());
    }

    private static void backoff(int attempt, String retryAfter, FetchPlan.Target t, String why, Consumer<String> log)
            throws InterruptedException {
        if (attempt >= MAX_ATTEMPTS) {
            return;
        }
        long seconds = 5L * (long) Math.pow(3, attempt - 1);
        if (retryAfter != null) {
            try {
                seconds = Math.min(MAX_RETRY_AFTER_S, Math.max(1, Long.parseLong(retryAfter.trim())));
            } catch (NumberFormatException e) {
                seconds = 60; // HTTP-date form: wait a conservative minute
            }
        }
        log.accept(t.key() + ": " + why + ", retry " + attempt + "/" + (MAX_ATTEMPTS - 1) + " in " + seconds + " s");
        Thread.sleep(seconds * 1000);
    }

    private static Result stream(FetchPlan.Target t, HttpResponse<InputStream> resp, Path tmp, Consumer<String> log)
            throws IOException {
        HttpHeaders h = resp.headers();
        long expected = h.firstValueAsLong("Content-Length").orElse(-1);
        MessageDigest md = Files2.sha256Digest();
        long total = 0;
        long nextReport = expected > 0 ? expected / 4 : 200_000_000L;
        byte[] buf = new byte[1 << 20];
        try (InputStream in = resp.body(); OutputStream out = Files.newOutputStream(tmp)) {
            int n;
            while ((n = readBody(in, buf, BODY_STALL_TIMEOUT)) > 0) {
                out.write(buf, 0, n);
                md.update(buf, 0, n);
                total += n;
                if (total >= nextReport && expected > 50_000_000L) {
                    log.accept(String.format(java.util.Locale.ROOT, "%s: %s / %s (%d %%)", t.key(),
                            Files2.human(total), Files2.human(expected), total * 100 / expected));
                    nextReport += expected / 4;
                }
            }
        }
        if (expected >= 0 && total != expected) {
            throw new IOException("short read: " + total + " of " + expected + " bytes");
        }
        return new Result(total, HexFormat.of().formatHex(md.digest()), h.firstValue("ETag").orElse(null),
                h.firstValue("Last-Modified").orElse(null), h.firstValue("Content-Type").orElse(null));
    }

    static int readBody(InputStream in, byte[] buffer, Duration timeout) throws IOException {
        var active = new AtomicBoolean(true);
        var watchdog = BODY_WATCHDOG.schedule(() -> {
            if (active.getAndSet(false)) {
                try {
                    in.close();
                } catch (IOException ignored) {
                    // The reader still reports the stall when the stream unblocks.
                }
            }
        }, timeout.toNanos(), TimeUnit.NANOSECONDS);
        try {
            return in.read(buffer);
        } finally {
            watchdog.cancel(false);
            if (!active.getAndSet(false)) {
                throw new IOException("HTTP body stalled for " + timeout);
            }
        }
    }

    /** Atomic rename of a finished temp file into the cache. */
    public static void moveIntoPlace(Path tmp, Path target) throws IOException {
        Files.move(tmp, target, StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE);
    }
}
