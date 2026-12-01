package dev.atlas4x.cli.publish;

import dev.atlas4x.cli.common.Files2;
import dev.atlas4x.cli.common.InputLineage;
import dev.atlas4x.cli.common.Mappers;
import dev.atlas4x.cli.common.SafeNames;
import dev.atlas4x.cli.registry.Registry;
import dev.atlas4x.cli.release.ReleaseAliases;
import dev.atlas4x.cli.release.ReleaseAliases.RulesetStamp;
import dev.atlas4x.cli.release.Release;
import dev.atlas4x.cli.release.ReleaseFormatException;
import dev.atlas4x.cli.release.ReleaseId;
import dev.atlas4x.cli.release.ReleaseReader;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.TreeMap;
import java.util.TreeSet;
import java.util.function.Consumer;
import java.util.stream.Stream;

/**
 * Installs a release written into a temporary directory as an <em>immutable</em> release directory:
 * <ol>
 *   <li>validate it (the {@link ReleaseReader} of {@code atlas render}; the {@link LicenceGate} for public releases);</li>
 *   <li>if {@code <releases>/<id>/} exists: identical bytes → no-op (the index is made to list it), different bytes
 *       → refused (a live directory is never replaced or changed);</li>
 *   <li>else rename the temporary directory to {@code <releases>/<id>/} (one atomic {@code rename(2)} into a new
 *       name: readers see nothing or the complete release);</li>
 *   <li>write rules provenance, update {@code index.json}, move the alias, then save any facts registration.
 *       On failure, restore metadata already written and remove any directory newly installed by this call.</li>
 * </ol>
 * Runs under the {@link ReleaseLock} (taken here; reentrant, so a caller that also chose the facts id under it keeps
 * one critical section). If the process dies between steps 3 and 4, the release directory exists
 * but is not listed in the index; the next identical publish adopts it (step 2 lists it), or it can be removed.
 */
public final class ReleaseInstaller {

    /** Test seam: called after validation ({@code "validated"}) and after the rename ({@code "installed"}). */
    @FunctionalInterface
    public interface Hook {
        void at(String stage) throws IOException;
    }

    public enum Outcome { INSTALLED, UNCHANGED }

    record RegistryUpdate(Path file, FactsRegistry next) {
    }

    public static final class Collision extends IOException {
        Collision(String message) {
            super(message);
        }
    }

    private ReleaseInstaller() {
    }

    public static Outcome install(Path tmp, Path releasesDir, String releaseId, Map<String, Object> indexTitle,
            Registry gateRegistry, Consumer<String> log) throws IOException {
        return install(tmp, releasesDir, releaseId, indexTitle, gateRegistry, log, stage -> { });
    }

    public static Outcome install(Path tmp, Path releasesDir, String releaseId, Map<String, Object> indexTitle,
            Registry gateRegistry, Consumer<String> log, Hook hook) throws IOException {
        return install(tmp, releasesDir, releaseId, indexTitle, gateRegistry, log, hook, null);
    }

    /** When reconcile recorded per-layer lineage, the public gate checks the complete input tuples against it. */
    public static Outcome install(Path tmp, Path releasesDir, String releaseId, Map<String, Object> indexTitle,
            Registry gateRegistry, Consumer<String> log, Hook hook, InputLineage lineage) throws IOException {
        return install(tmp, releasesDir, releaseId, indexTitle, gateRegistry, log, hook, lineage, null, null);
    }

    static Outcome install(Path tmp, Path releasesDir, String releaseId, Map<String, Object> indexTitle,
            Registry gateRegistry, Consumer<String> log, Hook hook, InputLineage lineage, String world,
            RulesetStamp ruleset) throws IOException {
        return install(tmp, releasesDir, releaseId, indexTitle, gateRegistry, log, hook, lineage, world, ruleset, null);
    }

    static Outcome install(Path tmp, Path releasesDir, String releaseId, Map<String, Object> indexTitle,
            Registry gateRegistry, Consumer<String> log, Hook hook, InputLineage lineage, String world,
            RulesetStamp ruleset, RegistryUpdate registration) throws IOException {
        try (ReleaseLock lock = ReleaseLock.acquire(releasesDir)) {
            return installLocked(tmp, releasesDir, releaseId, indexTitle, gateRegistry, log, hook, lineage, world,
                    ruleset, registration);
        }
    }

    private static Outcome installLocked(Path tmp, Path releasesDir, String releaseId, Map<String, Object> indexTitle,
            Registry gateRegistry, Consumer<String> log, Hook hook, InputLineage lineage, String world,
            RulesetStamp ruleset, RegistryUpdate registration) throws IOException {
        validate(tmp, releaseId, gateRegistry, lineage);
        Path target = SafeNames.within(releasesDir, SafeNames.basename(releaseId));
        boolean exists = Files.exists(target);
        Path rulesFile = releasesDir.resolve(ReleaseAliases.RULESETS_FILE);
        Map<String, RulesetStamp> rulesets = ruleset == null ? Map.of() : ReleaseAliases.readRulesets(releasesDir);
        RulesetStamp recorded = exists ? rulesets.get(releaseId) : null;
        if (exists) {
            List<String> differences = differences(tmp, target);
            if (!differences.isEmpty()) {
                String fix = recorded != null && !recorded.sha256().equals(ruleset.sha256())
                        ? "ruleset changed: bump the ruleset id"
                        : "presentation changed: increase releaseRevision in worlds/" + world + ".yaml";
                throw new Collision("Release " + releaseId + " already exists with different content (differs: "
                        + String.join(", ", differences) + "). Releases are immutable; " + fix);
            }
        }
        if (ruleset != null) {
            String edition = ReleaseId.parse(releaseId).edition();
            for (var entry : rulesets.entrySet()) {
                String installed = entry.getKey();
                if (ReleaseId.parse(installed).edition().equals(edition)
                        && !entry.getValue().sha256().equals(ruleset.sha256())
                        && Files.isDirectory(SafeNames.within(releasesDir, installed))) {
                    throw new Collision("Ruleset " + edition + " has a different SHA-256 in installed release "
                            + installed + "; ruleset changed: bump the ruleset id");
                }
            }
        }
        hook.at("validated");

        boolean moveAlias = ruleset != null && ruleset.defaultRuleset();
        Map<String, String> aliases = moveAlias ? ReleaseAliases.read(releasesDir) : Map.of();
        String alias = moveAlias ? world + (gateRegistry == null ? "" : "-public") : null;
        boolean aliasChanged = moveAlias && !releaseId.equals(aliases.put(alias, releaseId));
        RulesetStamp stamp = recorded == null ? ruleset
                : new RulesetStamp(recorded.sha256(), recorded.defaultRuleset() || moveAlias);
        boolean rulesChanged = stamp != null && !stamp.equals(rulesets.put(releaseId, stamp));
        byte[] previousRules = rulesChanged ? snapshot(rulesFile) : null;
        Path index = releasesDir.resolve(ReleaseIndex.FILE);
        boolean restoreIndex = aliasChanged || registration != null;
        byte[] previousIndex = restoreIndex ? snapshot(index) : null;
        Path aliasesFile = releasesDir.resolve(ReleaseAliases.FILE);
        byte[] previousAliases = aliasChanged && registration != null ? snapshot(aliasesFile) : null;
        if (!exists) {
            Files.move(tmp, target, StandardCopyOption.ATOMIC_MOVE);
        }
        boolean wroteRules = false;
        boolean wroteIndex = false;
        boolean wroteAliases = false;
        try {
            if (!exists) {
                hook.at("installed");
            }
            if (rulesChanged) {
                Files2.writeAtomic(rulesFile, Mappers.toJson(rulesets));
                wroteRules = true;
            }
            if (exists) {
                ReleaseIndex.ensure(releasesDir, releaseId, indexTitle);
            } else {
                ReleaseIndex.update(releasesDir, releaseId, indexTitle);
            }
            wroteIndex = true;
            if (aliasChanged) {
                Files2.writeAtomic(aliasesFile, JsonText.write(aliases));
                wroteAliases = true;
            }
            if (registration != null) {
                registration.next().save(registration.file());
            }
        } catch (IOException | RuntimeException e) {
            try {
                if (wroteAliases) {
                    restore(aliasesFile, previousAliases);
                }
                if (wroteIndex && restoreIndex) {
                    restore(index, previousIndex);
                }
                if (wroteRules) {
                    restore(rulesFile, previousRules);
                }
                if (!exists) {
                    remove(target);
                }
            } catch (IOException rollback) {
                e.addSuppressed(rollback);
                throw new IOException("Updating release metadata failed and rollback failed for " + releaseId, e);
            }
            throw new IOException("Updating release metadata failed"
                    + (exists ? "" : ", so the new release " + releaseId + " was removed again")
                    + ": " + e.getMessage(), e);
        }
        if (exists) {
            log.accept("Release " + releaseId + " is already published with identical content: nothing to do");
            return Outcome.UNCHANGED;
        }
        return Outcome.INSTALLED;
    }

    private static byte[] snapshot(Path path) throws IOException {
        return Files.isRegularFile(path, LinkOption.NOFOLLOW_LINKS) ? Files.readAllBytes(path) : null;
    }

    private static void restore(Path path, byte[] previous) throws IOException {
        if (previous == null) {
            Files.deleteIfExists(path);
        } else {
            Files2.writeAtomic(path, previous);
        }
    }

    static Release readIntact(Path dir) throws IOException, ReleaseFormatException {
        var release = ReleaseReader.read(dir);
        if (!release.integrityProblems().isEmpty()) {
            throw new ReleaseFormatException(dir, release.integrityProblems());
        }
        var unlisted = release.unlistedFiles();
        if (!unlisted.isEmpty()) {
            throw new ReleaseFormatException(dir, List.of("not in manifest.files: " + unlisted));
        }
        return release;
    }

    /** {@link ReleaseReader} and, for public releases ({@code gateRegistry} not null), the licence gate. */
    private static void validate(Path dir, String releaseId, Registry gateRegistry, InputLineage lineage)
            throws IOException {
        try {
            var release = readIntact(dir);
            String declared = release.manifest().releaseId();
            if (!releaseId.equals(declared)) {
                throw new IOException("manifest releaseId " + declared + " does not match installation id " + releaseId);
            }
        } catch (ReleaseFormatException e) {
            throw new IOException("The new release is invalid, nothing installed (existing releases kept):\n"
                    + e.getMessage(), e);
        }
        if (gateRegistry != null) {
            List<String> problems = new java.util.ArrayList<>(LicenceGate.check(dir, gateRegistry));
            if (lineage != null) {
                try {
                    problems.addAll(lineage.check(Mappers.JSON.readTree(dir.resolve("manifest.json")).path("inputs")));
                } catch (RuntimeException e) {
                    problems.add("invalid input lineage: " + e.getMessage());
                }
            }
            if (!problems.isEmpty()) {
                throw new IOException("Licence gate refused the public release, nothing installed (existing releases "
                        + "kept):\n  " + String.join("\n  ", problems));
            }
        }
    }

    /** Renames a directory away (it disappears for readers at once) and deletes it. */
    static void remove(Path dir) throws IOException {
        Path gone = dir.resolveSibling("." + dir.getFileName() + ".removed-" + ProcessHandle.current().pid() + "-"
                + Thread.currentThread().threadId());
        Publisher.deleteTree(gone);
        Files.move(dir, gone, StandardCopyOption.ATOMIC_MOVE);
        Publisher.deleteTree(gone);
    }

    /** Relative path → sha256 of every regular file below {@code dir}. */
    static Map<String, String> tree(Path dir) throws IOException {
        Map<String, String> m = new TreeMap<>();
        try (Stream<Path> s = Files.walk(dir)) {
            for (Path p : s.filter(Files::isRegularFile).toList()) {
                m.put(dir.relativize(p).toString().replace('\\', '/'), Files2.sha256(p));
            }
        }
        return m;
    }

    private static List<String> differences(Path fresh, Path live) throws IOException {
        Map<String, String> a = tree(fresh);
        Map<String, String> b = tree(live);
        var all = new TreeSet<>(a.keySet());
        all.addAll(b.keySet());
        return all.stream().filter(f -> !Objects.equals(a.get(f), b.get(f))).toList();
    }

    /** Deletes temporary publish directories ({@code .<…>.tmp-<pid>-…}) left behind by processes that are gone. */
    static void removeStaleTemporaries(Path releasesDir, Consumer<String> log) throws IOException {
        if (!Files.isDirectory(releasesDir)) {
            return;
        }
        List<Path> dirs;
        try (Stream<Path> s = Files.list(releasesDir)) {
            dirs = s.filter(Files::isDirectory).toList();
        }
        java.util.regex.Pattern p = java.util.regex.Pattern.compile("^\\..*\\.(tmp|removed)-([0-9]+)(-[0-9]+)?$");
        for (Path d : dirs) {
            java.util.regex.Matcher m = p.matcher(d.getFileName().toString());
            if (m.matches()) {
                long pid = Long.parseLong(m.group(2));
                if (ProcessHandle.of(pid).map(ProcessHandle::isAlive).orElse(false)) {
                    continue;
                }
                log.accept("Removing stale temporary directory " + d);
                Publisher.deleteTree(d);
            }
        }
    }
}
