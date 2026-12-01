package dev.atlas4x.cli.fetch;

import static org.junit.jupiter.api.Assertions.assertArrayEquals;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.sun.net.httpserver.HttpServer;
import dev.atlas4x.cli.common.AtlasPaths;
import dev.atlas4x.cli.common.Files2;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** Fetcher against a local HTTP server: cache, lock pinning, provenance, offline, force, POST queries. */
class FetcherTest {

    @TempDir
    Path tmp;

    HttpServer server;
    final AtomicReference<byte[]> body = new AtomicReference<>("hello atlas".getBytes(StandardCharsets.UTF_8));
    final AtomicInteger requests = new AtomicInteger();
    final AtomicReference<String> lastUserAgent = new AtomicReference<>();
    final AtomicReference<String> lastPostBody = new AtomicReference<>();
    final List<String> log = new ArrayList<>();
    Fetcher fetcher;
    String base;

    @BeforeEach
    void start() throws Exception {
        server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/", ex -> {
            requests.incrementAndGet();
            lastUserAgent.set(ex.getRequestHeaders().getFirst("User-Agent"));
            if (ex.getRequestMethod().equals("POST")) {
                lastPostBody.set(new String(ex.getRequestBody().readAllBytes(), StandardCharsets.UTF_8));
            }
            byte[] b = body.get();
            ex.getResponseHeaders().add("ETag", "\"v1\"");
            ex.getResponseHeaders().add("Last-Modified", "Wed, 01 Apr 2026 17:37:00 GMT");
            ex.sendResponseHeaders(200, b.length);
            ex.getResponseBody().write(b);
            ex.close();
        });
        server.start();
        base = "http://127.0.0.1:" + server.getAddress().getPort();
        AtlasPaths paths = new AtlasPaths(tmp, tmp.resolve("cache"), tmp.resolve("data"));
        fetcher = new Fetcher(paths, new Http(), log::add);
    }

    @AfterEach
    void stop() {
        server.stop(0);
    }

    FetchPlan.Target target() {
        return new FetchPlan.Target("src", "asset", "file.zip", base + "/file.zip", "GET", null, null, "CC BY 4.0",
                "https://creativecommons.org/licenses/by/4.0/legalcode");
    }

    @Test
    void downloadWritesFileProvenanceAndEntry() throws Exception {
        Fetcher.Outcome o = fetcher.fetch(target(), null, false, false);
        assertEquals(Fetcher.Status.DOWNLOADED, o.status(), o.message());
        Path file = tmp.resolve("cache/raw/src/asset/file.zip");
        assertArrayEquals(body.get(), Files.readAllBytes(file));
        assertEquals(Files2.sha256(body.get()), o.entry().sha256());
        assertEquals(body.get().length, o.entry().size());
        assertNull(o.entry().method());
        Provenance p = Provenance.read(file);
        assertNotNull(p);
        assertEquals(o.entry().sha256(), p.sha256());
        assertEquals(base + "/file.zip", p.url());
        assertEquals("\"v1\"", p.etag());
        assertEquals("Wed, 01 Apr 2026 17:37:00 GMT", p.lastModified());
        assertEquals("CC BY 4.0", p.licence());
        assertNotNull(p.fetchedAt());
        assertEquals(Http.USER_AGENT, lastUserAgent.get());
        try (var files = Files.list(file.getParent())) {
            assertEquals(2, files.count(), "no temp files left behind");
        }
    }

    @Test
    void cachedAndPinnedIsNotDownloadedAgain() {
        LockFile.Entry pinned = fetcher.fetch(target(), null, false, false).entry();
        int before = requests.get();
        Fetcher.Outcome again = fetcher.fetch(target(), pinned, false, false);
        assertEquals(Fetcher.Status.CACHED, again.status());
        assertEquals(pinned, again.entry());
        assertEquals(before, requests.get());
        assertEquals(Fetcher.Status.CACHED, fetcher.fetch(target(), pinned, false, true).status());
    }

    @Test
    void cachedButUnpinnedIsAdopted() throws Exception {
        Path file = tmp.resolve("cache/raw/src/asset/file.zip");
        Files.createDirectories(file.getParent());
        Files.write(file, body.get());
        Fetcher.Outcome o = fetcher.fetch(target(), null, false, false);
        assertEquals(Fetcher.Status.ADOPTED, o.status());
        assertEquals(0, requests.get());
        assertEquals(Files2.sha256(body.get()), Provenance.read(file).sha256());
        assertNull(Provenance.read(file).fetchedAt());
    }

    @Test
    void refusesToAdoptDamagedBytesEvenWhenProvenanceRequestMatches() throws Exception {
        var target = target();
        assertEquals(Fetcher.Status.DOWNLOADED, fetcher.fetch(target, null, false, false).status());
        Path file = tmp.resolve("cache/raw/src/asset/file.zip");
        String provenance = Files.readString(Provenance.pathFor(file));
        byte[] damaged = Files.readAllBytes(file);
        damaged[0] ^= 1;
        Files.write(file, damaged);
        var outcome = fetcher.fetch(target, null, false, false);
        assertEquals(Fetcher.Status.FAILED, outcome.status());
        assertNull(outcome.entry());
        assertEquals(provenance, Files.readString(Provenance.pathFor(file)));
        assertEquals(1, requests.get());
    }

    @Test
    void cachedFromDifferentUrlOrQueryIsNotAdopted() throws Exception {
        var originalGet = target();
        var changedGet = new FetchPlan.Target("src", "asset", "file.zip", originalGet.url() + "?year=2024", "GET",
                null, null, "CC0", null);
        var originalPost = new FetchPlan.Target("src", "asset", "post.json", base + "/query", "POST",
                "SELECT * WHERE {} LIMIT 1", null, "CC0", null);
        var changedPost = new FetchPlan.Target("src", "asset", "post.json", base + "/query", "POST",
                "SELECT * WHERE {} LIMIT 2", null, "CC0", null);
        for (var targets : List.of(List.of(originalGet, changedGet), List.of(originalPost, changedPost))) {
            var original = targets.getFirst();
            var changed = targets.getLast();
            assertEquals(Fetcher.Status.DOWNLOADED, fetcher.fetch(original, null, false, false).status());
            assertEquals(Fetcher.Status.ADOPTED, fetcher.fetch(original, null, false, false).status());
            int before = requests.get();
            assertEquals(Fetcher.Status.FAILED, fetcher.fetch(changed, null, false, true).status());
            assertEquals(before, requests.get());
            assertEquals(Fetcher.Status.DOWNLOADED, fetcher.fetch(changed, null, false, false).status());
            assertEquals(before + 1, requests.get());
        }
    }

    @Test
    void stalledHttpResponseBodyIsUnblockedAndReported() throws Exception {
        var release = new java.util.concurrent.CountDownLatch(1);
        server.createContext("/stall", exchange -> {
            try (exchange) {
                exchange.sendResponseHeaders(200, 1024);
                exchange.getResponseBody().write(1);
                exchange.getResponseBody().flush();
                release.await(5, java.util.concurrent.TimeUnit.SECONDS);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
        });
        try (var client = java.net.http.HttpClient.newHttpClient()) {
            var request = java.net.http.HttpRequest.newBuilder(java.net.URI.create(base + "/stall")).build();
            var response = client.send(request, java.net.http.HttpResponse.BodyHandlers.ofInputStream());
            try (var stream = response.body()) {
                var buffer = new byte[1024];
                assertEquals(1, Http.readBody(stream, buffer, java.time.Duration.ofSeconds(2)));
                var error = org.junit.jupiter.api.Assertions.assertThrows(java.io.IOException.class,
                        () -> Http.readBody(stream, buffer, java.time.Duration.ofMillis(100)));
                assertTrue(error.getMessage().contains("body stalled"), error.getMessage());
            } finally {
                release.countDown();
            }
        }
    }

    @Test
    void offlineFailsWhenMissing() {
        Fetcher.Outcome o = fetcher.fetch(target(), null, false, true);
        assertEquals(Fetcher.Status.FAILED, o.status());
        assertTrue(o.message().contains("offline"), o.message());
        assertEquals(0, requests.get());
    }

    @Test
    void upstreamChangeIsRejectedUnlessForced() throws Exception {
        LockFile.Entry pinned = fetcher.fetch(target(), null, false, false).entry();
        Path file = tmp.resolve("cache/raw/src/asset/file.zip");
        Files.delete(file);
        body.set("new upstream bytes".getBytes(StandardCharsets.UTF_8));
        Fetcher.Outcome rejected = fetcher.fetch(target(), pinned, false, false);
        assertEquals(Fetcher.Status.FAILED, rejected.status());
        assertTrue(rejected.message().contains("--force"), rejected.message());
        assertTrue(Files.notExists(file));
        Fetcher.Outcome forced = fetcher.fetch(target(), pinned, true, false);
        assertEquals(Fetcher.Status.UPDATED, forced.status());
        assertEquals(Files2.sha256(body.get()), forced.entry().sha256());
    }

    @Test
    void corruptedCacheIsDetected() throws Exception {
        LockFile.Entry pinned = fetcher.fetch(target(), null, false, false).entry();
        Files.writeString(tmp.resolve("cache/raw/src/asset/file.zip"), "tampered");
        Fetcher.Outcome o = fetcher.fetch(target(), pinned, false, false);
        assertEquals(Fetcher.Status.FAILED, o.status());
        assertTrue(o.message().contains("differs from the lock"), o.message());
    }

    @Test
    void postQueryIsPinnedWithRequestHash() throws Exception {
        String query = "SELECT ?item WHERE { ?item wdt:P31 wd:Q8502 }";
        FetchPlan.Target t = new FetchPlan.Target("wikidata", "sparql", "q.json", base + "/sparql", "POST", query,
                FetchPlan.SPARQL_ACCEPT, "CC0", null);
        Fetcher.Outcome o = fetcher.fetch(t, null, false, false);
        assertEquals(Fetcher.Status.DOWNLOADED, o.status(), o.message());
        assertEquals("POST", o.entry().method());
        assertEquals(Files2.sha256(query), o.entry().requestSha256());
        assertTrue(lastPostBody.get().startsWith("query=SELECT"), lastPostBody.get());
        assertEquals(query, Provenance.read(tmp.resolve("cache/raw/wikidata/sparql/q.json")).request());
        // A changed query is a new request: re-downloaded even though the file is cached.
        FetchPlan.Target changed = new FetchPlan.Target("wikidata", "sparql", "q.json", base + "/sparql", "POST",
                query + " LIMIT 1", FetchPlan.SPARQL_ACCEPT, "CC0", null);
        int before = requests.get();
        assertEquals(Fetcher.Status.DOWNLOADED, fetcher.fetch(changed, o.entry(), false, false).status());
        assertEquals(before + 1, requests.get());
    }
}
