package dev.atlas4x.cli.fetch;

import dev.atlas4x.cli.common.Files2;
import dev.atlas4x.cli.common.Mappers;
import dev.atlas4x.cli.common.SafeNames;
import dev.atlas4x.cli.world.World;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Collection;
import java.util.Comparator;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;

/**
 * {@code worlds/<id>.lock.json}: the pinned raw snapshot of a world. Deterministic: entries sorted by
 * source/asset/file, no timestamps, so identical inputs give byte-identical lock files. Committed to git.
 */
public record LockFile(int lockVersion, String world, List<Entry> inputs) {

    public static final int VERSION = 1;

    /** One pinned file. {@code method}/{@code requestSha256} only for POST queries. */
    public record Entry(String source, String asset, String file, String url, String method, String requestSha256,
            long size, String sha256) {

        public String key() {
            return source + "/" + asset + "/" + file;
        }
    }

    public static final Comparator<Entry> ORDER = Comparator.comparing(Entry::source).thenComparing(Entry::asset)
            .thenComparing(Entry::file);

    public static LockFile empty(String world) {
        return new LockFile(VERSION, world, List.of());
    }

    public static LockFile read(Path file, String world) throws IOException {
        if (!Files.isRegularFile(file)) {
            return empty(world);
        }
        LockFile lock = Mappers.JSON.readValue(Files.readString(file), LockFile.class);
        if (lock.lockVersion() != VERSION) {
            throw new IOException(file + ": unsupported lockVersion " + lock.lockVersion());
        }
        if (!world.equals(lock.world())) {
            throw new IOException(file + ": lock is for world '" + lock.world() + "', expected '" + world + "'");
        }
        for (Entry e : lock.inputs() == null ? List.<Entry>of() : lock.inputs()) {
            try {
                SafeNames.id(e.source(), "source id");
                SafeNames.id(e.asset(), "asset id");
                SafeNames.basename(e.file());
            } catch (IllegalArgumentException ex) {
                throw new IOException(file + ": unsafe lock entry " + e.source() + "/" + e.asset() + "/" + e.file()
                        + ": " + ex.getMessage(), ex);
            }
        }
        return lock;
    }

    public Map<String, Entry> byKey() {
        Map<String, Entry> m = new TreeMap<>();
        for (Entry e : inputs == null ? List.<Entry>of() : inputs) {
            m.put(e.key(), e);
        }
        return m;
    }

    /** Resolve staged source identities from the lock, including declared uses of the same bytes. */
    public static Map<String, Entry> withReusedInputs(World world, Map<String, Entry> pinned) {
        Map<String, Entry> resolved = new TreeMap<>(pinned);
        for (var input : world.inputsOrEmpty()) {
            if (input.reuseSource() == null) {
                continue;
            }
            resolved.values().removeIf(e -> e.source().equals(input.source()) && e.asset().equals(input.asset()));
            for (Entry entry : pinned.values()) {
                if (entry.source().equals(input.reuseSource()) && entry.asset().equals(input.asset())) {
                    Entry alias = new Entry(input.source(), entry.asset(), entry.file(), entry.url(), entry.method(),
                            entry.requestSha256(), entry.size(), entry.sha256());
                    resolved.put(alias.key(), alias);
                }
            }
        }
        return resolved;
    }

    public static LockFile of(String world, Collection<Entry> entries) {
        List<Entry> sorted = new ArrayList<>(entries);
        sorted.sort(ORDER);
        return new LockFile(VERSION, world, List.copyOf(sorted));
    }

    public String toJson() {
        return Mappers.toJson(this);
    }

    /** Writes the lock if its content changed. Returns true when the file was (re)written. */
    public boolean write(Path file) throws IOException {
        String json = toJson();
        if (Files.isRegularFile(file) && Files.readString(file).equals(json)) {
            return false;
        }
        Files2.writeAtomic(file, json);
        return true;
    }
}
