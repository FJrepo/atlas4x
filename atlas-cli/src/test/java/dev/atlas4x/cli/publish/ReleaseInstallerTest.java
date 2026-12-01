package dev.atlas4x.cli.publish;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import dev.atlas4x.cli.common.AtlasPaths;
import dev.atlas4x.cli.common.Files2;
import dev.atlas4x.cli.release.ReleaseAliases;
import dev.atlas4x.cli.release.ReleaseAliases.RulesetStamp;
import dev.atlas4x.cli.release.SyntheticRelease;
import dev.atlas4x.cli.rules.Ruleset;
import dev.atlas4x.cli.verify.Verifier;
import dev.atlas4x.cli.world.RegistryAndWorldTest;
import dev.atlas4x.core.grid.Hex;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeSet;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.stream.Stream;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/**
 * Immutable release directories and a lost-update-free index (docs/release-format.md#facts-identity-and-immutable-releases): failure after
 * validation, failure after the rename, an index write that fails, identical and conflicting republishes, and
 * concurrent publishers (threads and processes).
 */
class ReleaseInstallerTest {

    @TempDir
    Path tmp;

    static Map<String, Object> title(String id) {
        return Map.of("de", id, "en", id);
    }

    @Test
    void differentRulesCannotUseTheSameRulesetIdInAnotherRevisionOrFactsRelease() throws IOException {
        Path releases = tmp.resolve("releases");
        Ruleset original = Ruleset.load(AtlasPaths.resolve(RegistryAndWorldTest.ROOT), "default");
        Path changedYaml = tmp.resolve("changed.yaml");
        Files.writeString(changedYaml, Files.readString(original.file()).replace("broadMinRelief: 250", "broadMinRelief: 251"));
        Ruleset changed = Ruleset.load(changedYaml);
        assertEquals(original.id(), changed.id());
        assertFalse(original.sha256().equals(changed.sha256()));

        String first = "fixture-2026.2+" + original.id();
        installFixture(fresh(releases, first), releases, first, new RulesetStamp(original.sha256(), true), stage -> { });
        Map<String, String> before = ReleaseInstaller.tree(releases);
        for (String id : List.of(first + ".r2", "fixture-2026.3+" + original.id() + ".r2")) {
            Path candidate = fresh(releases, id);
            Path manifest = candidate.resolve("manifest.json");
            var json = SyntheticRelease.readObject(manifest);
            json.put("releaseRevision", 2);
            json.put("ruleset", changed.id());
            SyntheticRelease.writeJson(manifest, json);

            var failure = assertThrows(ReleaseInstaller.Collision.class,
                    () -> installFixture(candidate, releases, id, new RulesetStamp(changed.sha256(), true), stage -> { }));
            assertTrue(failure.getMessage().contains(first) && failure.getMessage().contains("bump the ruleset id"));
            assertEquals(before, ReleaseInstaller.tree(releases));
        }
    }

    Path fresh(Path releases, String id) throws IOException {
        return SyntheticRelease.write(releases.resolve("." + id + ".tmp-test-" + System.nanoTime()),
                new SyntheticRelease.Variant(id, false, false, Map.of()));
    }

    /** A synthetic release whose pop.total differs (another data state). */
    Path other(Path releases, String id) throws IOException {
        Hex h = SyntheticRelease.baseHexes().get(3);
        return SyntheticRelease.write(releases.resolve("." + id + ".tmp-test-" + System.nanoTime()),
                new SyntheticRelease.Variant(id, false, false, Map.of(h, 4242.0)));
    }

    static List<Object> index(Path releases) throws IOException {
        return ReleaseIndex.read(releases.resolve(ReleaseIndex.FILE)).stream().map(e -> e.get("id")).toList();
    }

    static List<String> listing(Path releases) throws IOException {
        try (Stream<Path> s = Files.list(releases)) {
            return s.map(p -> p.getFileName().toString()).sorted().toList();
        }
    }

    @Test
    void identicalRepublishIsANoOpAndDoesNotReorderTheIndex() throws IOException {
        Path releases = tmp.resolve("releases");
        ReleaseInstaller.install(fresh(releases, "a"), releases, "a", title("a"), null, l -> { });
        ReleaseInstaller.install(fresh(releases, "b"), releases, "b", title("b"), null, l -> { });
        assertEquals(List.of("b", "a"), index(releases));
        Path again = fresh(releases, "a");
        assertEquals(ReleaseInstaller.Outcome.UNCHANGED,
                ReleaseInstaller.install(again, releases, "a", title("a"), null, l -> { }));
        assertEquals(List.of("b", "a"), index(releases));
    }

    @Test
    void republishingOneReleaseRecoversTheWholeMissingIndex() throws IOException {
        Path releases = tmp.resolve("releases");
        ReleaseInstaller.install(fresh(releases, "a"), releases, "a", title("a"), null, l -> { });
        ReleaseInstaller.install(fresh(releases, "b"), releases, "b", title("b"), null, l -> { });
        Files.delete(releases.resolve(ReleaseIndex.FILE));
        ReleaseInstaller.install(fresh(releases, "a"), releases, "a", title("a"), null, l -> { });
        assertEquals(List.of("a", "b"), index(releases));
    }

    @Test
    void differentContentUnderAnExistingIdIsRefusedAndTheLiveReleaseIsUntouched() throws IOException {
        Path releases = tmp.resolve("releases");
        ReleaseInstaller.install(fresh(releases, "a"), releases, "a", title("a"), null, l -> { });
        Map<String, String> before = ReleaseInstaller.tree(releases.resolve("a"));
        IOException e = assertThrows(IOException.class,
                () -> ReleaseInstaller.install(other(releases, "a"), releases, "a", title("a"), null, l -> { }));
        assertTrue(e.getMessage().contains("immutable") && e.getMessage().contains("tiles/pop.total.json"),
                e.getMessage());
        assertEquals(before, ReleaseInstaller.tree(releases.resolve("a")));
    }

    @Test
    void defaultAliasMovesOnIdenticalRepublishAndCollisionLeavesMetadataAlone() throws IOException {
        Path releases = tmp.resolve("releases");
        String r1 = "fixture-2026.2+rules-0.2.0";
        String r2 = r1 + ".r2";
        RulesetStamp current = new RulesetStamp("a".repeat(64), true);
        installFixture(fresh(releases, r1), releases, r1, current, stage -> { });
        installFixture(fresh(releases, r2), releases, r2, current, stage -> { });
        assertEquals(Map.of("fixture", r2), ReleaseAliases.read(releases));
        assertEquals(ReleaseInstaller.Outcome.UNCHANGED,
                installFixture(fresh(releases, r1), releases, r1, current, stage -> { }));
        assertEquals(Map.of("fixture", r1), ReleaseAliases.read(releases));
        assertEquals(List.of(r2, r1), index(releases));
        Map<String, String> before = ReleaseInstaller.tree(releases);
        for (RulesetStamp attempt : List.of(current, new RulesetStamp("b".repeat(64), true))) {
            Path changed = other(releases, r2);
            var e = assertThrows(ReleaseInstaller.Collision.class,
                    () -> installFixture(changed, releases, r2, attempt, stage -> { }));
            assertTrue(e.getMessage().contains(attempt.equals(current)
                    ? "presentation changed: increase releaseRevision in worlds/fixture.yaml"
                    : "ruleset changed: bump the ruleset id"), e.getMessage());
            assertTrue(e.getMessage().contains("manifest.json") && e.getMessage().contains("tiles/pop.total.json"));
            Publisher.deleteTree(changed);
            assertEquals(before, ReleaseInstaller.tree(releases));
        }
    }

    @Test
    void aliasWriteFailureRestoresIndexAndRulesetProvenance() throws IOException {
        Path releases = tmp.resolve("releases");
        String first = "fixture-2026.2+rules-0.2.0";
        String next = first + ".r2";
        RulesetStamp stamp = new RulesetStamp("a".repeat(64), true);
        installFixture(fresh(releases, first), releases, first, stamp, stage -> { });
        String index = Files.readString(releases.resolve(ReleaseIndex.FILE));
        Path aliases = releases.resolve(ReleaseAliases.FILE);
        Files.delete(aliases);
        assertThrows(IOException.class, () -> installFixture(fresh(releases, next), releases, next, stamp, stage -> {
            if ("installed".equals(stage)) {
                Files.createDirectory(aliases);
            }
        }));
        assertEquals(index, Files.readString(releases.resolve(ReleaseIndex.FILE)));
        assertEquals(Map.of(first, stamp), ReleaseAliases.readRulesets(releases));
        assertFalse(Files.exists(releases.resolve(next)));
    }

    @Test
    void aliasVerificationChecksWorldEditionAudienceAndDefaultProvenance() throws IOException {
        Path releases = tmp.resolve("releases");
        String id = "fixture-2026.2+rules-0.2.0.r2";
        Path target = fresh(releases, id);
        Path manifest = target.resolve("manifest.json");
        var json = SyntheticRelease.readObject(manifest);
        json.put("releaseRevision", 2);
        json.put("facts", "fixture-2026.2");
        json.put("ruleset", "rules-0.2.0");
        json.put("world", "fixture");
        SyntheticRelease.writeJson(manifest, json);
        installFixture(target, releases, id, new RulesetStamp("a".repeat(64), true), stage -> { });
        var paths = AtlasPaths.resolve(RegistryAndWorldTest.ROOT);
        assertTrue(ReleaseAliases.check(releases, paths).isEmpty());
        Files.writeString(releases.resolve(ReleaseAliases.FILE), JsonText.write(Map.of(
                "fixture-public", id, "at", id, "fixture", "fixture-2026.2+facts")));
        assertEquals(3, ReleaseAliases.check(releases, paths).size());
        Files.writeString(releases.resolve(ReleaseAliases.FILE), JsonText.write(Map.of("fixture", id)));
        Files.writeString(releases.resolve(ReleaseAliases.RULESETS_FILE), JsonText.write(Map.of(
                id, Map.of("sha256", "a".repeat(64), "defaultRuleset", false))));
        assertTrue(ReleaseAliases.check(releases, paths).getFirst().contains("rulesets/default"));
    }

    private static ReleaseInstaller.Outcome installFixture(Path fresh, Path releases, String releaseId,
            RulesetStamp stamp, ReleaseInstaller.Hook hook) throws IOException {
        try {
            return ReleaseInstaller.install(fresh, releases, releaseId, title(releaseId), null, l -> { }, hook,
                    null, "fixture", stamp);
        } finally {
            Publisher.deleteTree(fresh);
        }
    }

    @Test
    void corruptManifestHashesAreWarningsWhenReadingAndErrorsWhenInstallingOrStrictlyVerifying() throws IOException {
        Path releases = tmp.resolve("releases");
        Path candidate = fresh(releases, "a");
        Path manifestPath = candidate.resolve("manifest.json");
        var manifest = SyntheticRelease.readObject(manifestPath);
        var hashes = manifest.withObjectProperty("files");
        String payload = "extra.txt";
        Path file = Files.writeString(candidate.resolve(payload), "payload");
        String digest = "sha256:" + Files2.sha256(file);
        var unlisted = assertThrows(IOException.class,
                () -> ReleaseInstaller.install(candidate, releases, "a", title("a"), null, l -> { }));
        assertTrue(unlisted.getMessage().contains("not in manifest.files: [extra.txt]"), unlisted.getMessage());

        hashes.put(payload, "sha256:" + "0".repeat(64));
        SyntheticRelease.writeJson(manifestPath, manifest);
        assertIntegrityRejection(candidate, releases, "sha256 mismatch");

        hashes.putObject(payload);
        SyntheticRelease.writeJson(manifestPath, manifest);
        assertIntegrityRejection(candidate, releases, "not 'sha256:<64 hex>'");

        hashes.put(payload, digest);
        SyntheticRelease.writeJson(manifestPath, manifest);
        try {
            Files.setPosixFilePermissions(file, Set.of());
            if (Files.isReadable(file)) {
                // A privileged test runner can read mode-000 files. A missing file is still invalid.
                Files.delete(file);
                var failure = assertThrows(IOException.class,
                        () -> ReleaseInstaller.install(candidate, releases, "a", title("a"), null, l -> { }));
                assertTrue(failure.getMessage().contains("listed file 'extra.txt' is missing"), failure.getMessage());
            } else {
                assertIntegrityRejection(candidate, releases, "unreadable file");
            }
        } finally {
            if (Files.exists(file)) {
                Files.setPosixFilePermissions(file, java.nio.file.attribute.PosixFilePermissions.fromString("rw-------"));
            }
        }
    }

    private static void assertIntegrityRejection(Path candidate, Path releases, String detail) throws IOException {
        var failure = assertThrows(IOException.class,
                () -> ReleaseInstaller.install(candidate, releases, "a", title("a"), null, l -> { }));
        assertTrue(failure.getMessage().contains(detail), failure.getMessage());
        assertFalse(Files.exists(releases.resolve("a")));
        var verifier = new Verifier(c -> { });
        var release = verifier.verifyFiles(candidate, true);
        assertTrue(release.warnings().stream().anyMatch(warning -> warning.contains(detail)));
        var integrity = verifier.checks().stream().filter(c -> c.name().equals("integrity")).findFirst().orElseThrow();
        assertFalse(integrity.ok());
        assertTrue(integrity.detail().contains(detail), integrity.detail());
    }

    @Test
    void failureAfterValidationInstallsNothing() throws IOException {
        Path releases = tmp.resolve("releases");
        ReleaseInstaller.install(fresh(releases, "a"), releases, "a", title("a"), null, l -> { });
        String indexBefore = Files.readString(releases.resolve(ReleaseIndex.FILE));
        Path rel = fresh(releases, "b");
        IOException e = assertThrows(IOException.class, () -> ReleaseInstaller.install(rel, releases, "b", title("b"),
                null, l -> { }, stage -> {
                    if (stage.equals("validated")) {
                        throw new IOException("simulated crash after validation");
                    }
                }));
        assertEquals("simulated crash after validation", e.getMessage());
        assertFalse(Files.exists(releases.resolve("b")));
        assertEquals(indexBefore, Files.readString(releases.resolve(ReleaseIndex.FILE)));
        assertTrue(Files.isRegularFile(releases.resolve("a/manifest.json")));
    }

    @Test
    void failureAfterTheRenameRemovesTheNewReleaseAgain() throws IOException {
        Path releases = tmp.resolve("releases");
        ReleaseInstaller.install(fresh(releases, "a"), releases, "a", title("a"), null, l -> { });
        String indexBefore = Files.readString(releases.resolve(ReleaseIndex.FILE));
        Path rel = fresh(releases, "b");
        IOException e = assertThrows(IOException.class, () -> ReleaseInstaller.install(rel, releases, "b", title("b"),
                null, l -> { }, stage -> {
                    if (stage.equals("installed")) {
                        throw new IOException("simulated failure before the index update");
                    }
                }));
        assertTrue(e.getMessage().contains("was removed again"), e.getMessage());
        assertFalse(Files.exists(releases.resolve("b")));
        assertEquals(indexBefore, Files.readString(releases.resolve(ReleaseIndex.FILE)));
        assertEquals(List.of(ReleaseLock.FILE, "a", ReleaseIndex.FILE).stream().sorted().toList(),
                listing(releases).stream().filter(n -> !n.startsWith(".b.tmp-test-")).toList());
    }

    @Test
    void anIndexWriteFailureFailsThePublishAndRemovesTheRelease() throws IOException {
        Path releases = tmp.resolve("releases");
        // index.json cannot be replaced: it is a non-empty directory
        Files.createDirectories(releases.resolve(ReleaseIndex.FILE));
        Files.writeString(releases.resolve(ReleaseIndex.FILE).resolve("blocker"), "x");
        Path rel = fresh(releases, "a");
        IOException e = assertThrows(IOException.class,
                () -> ReleaseInstaller.install(rel, releases, "a", title("a"), null, l -> { }));
        assertTrue(e.getMessage().startsWith("Updating ") && e.getMessage().contains("was removed again"),
                e.getMessage());
        assertFalse(Files.exists(releases.resolve("a")));
        assertTrue(listing(releases).stream().noneMatch(n -> n.contains(".removed-") || n.contains(".index.json.tmp")),
                listing(releases).toString());
    }

    @Test
    void concurrentPublishersInThreadsLoseNoIndexEntryAndOnlyOneWinsAConflict() throws Exception {
        Path releases = tmp.resolve("releases");
        int n = 8;
        List<Path> dirs = new ArrayList<>();
        for (int i = 0; i < n; i++) {
            dirs.add(fresh(releases, "r" + i));
        }
        Path same1 = fresh(releases, "x");
        Path same2 = other(releases, "x");
        CountDownLatch start = new CountDownLatch(1);
        ExecutorService pool = Executors.newFixedThreadPool(n + 2);
        try {
            List<Future<?>> ok = new ArrayList<>();
            for (int i = 0; i < n; i++) {
                int k = i;
                ok.add(pool.submit(() -> {
                    start.await();
                    return ReleaseInstaller.install(dirs.get(k), releases, "r" + k, title("r" + k), null, l -> { });
                }));
            }
            List<String> outcomes = Collections.synchronizedList(new ArrayList<>());
            List<Future<?>> race = new ArrayList<>();
            for (Path p : List.of(same1, same2)) {
                race.add(pool.submit(() -> {
                    start.await();
                    try {
                        outcomes.add(ReleaseInstaller.install(p, releases, "x", title("x"), null, l -> { }).name());
                    } catch (IOException e) {
                        outcomes.add(e.getMessage().contains("immutable") ? "REFUSED" : "ERROR " + e.getMessage());
                    }
                    return null;
                }));
            }
            start.countDown();
            for (Future<?> f : ok) {
                f.get(60, TimeUnit.SECONDS);
            }
            for (Future<?> f : race) {
                f.get(60, TimeUnit.SECONDS);
            }
            assertEquals(List.of("INSTALLED", "REFUSED"), outcomes.stream().sorted().toList());
        } finally {
            pool.shutdownNow();
        }
        Set<Object> listed = new TreeSet<>(index(releases));
        Set<Object> expected = new TreeSet<>();
        for (int i = 0; i < n; i++) {
            expected.add("r" + i);
        }
        expected.add("x");
        assertEquals(expected, listed);
    }

    @Test
    void concurrentProcessesUpdatingTheIndexLoseNoEntry() throws Exception {
        Path releases = tmp.resolve("releases");
        int perProcess = 15;
        for (String p : List.of("p", "q")) {
            for (int i = 0; i < perProcess; i++) {
                String id = p + i;
                SyntheticRelease.write(releases.resolve(id),
                        new SyntheticRelease.Variant(id, false, false, Map.of()));
            }
        }
        List<Process> procs = new ArrayList<>();
        for (String p : List.of("p", "q")) {
            procs.add(new ProcessBuilder(Path.of(System.getProperty("java.home"), "bin", "java").toString(), "-cp",
                    System.getProperty("java.class.path"), IndexWorker.class.getName(), releases.toString(), p,
                    String.valueOf(perProcess)).inheritIO().start());
        }
        for (Process pr : procs) {
            assertTrue(pr.waitFor(120, TimeUnit.SECONDS), "worker timed out");
            assertEquals(0, pr.exitValue());
        }
        assertEquals(2 * perProcess, index(releases).size(), index(releases).toString());
    }

    /** A separate JVM that lists {@code <prefix>0 … <prefix>n-1} in the index, one update each. */
    public static final class IndexWorker {
        public static void main(String[] args) throws Exception {
            Path releases = Path.of(args[0]);
            for (int i = 0; i < Integer.parseInt(args[2]); i++) {
                ReleaseIndex.update(releases, args[1] + i, title(args[1] + i));
            }
        }
    }
}
