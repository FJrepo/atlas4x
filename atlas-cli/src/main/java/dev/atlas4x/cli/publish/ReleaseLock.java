package dev.atlas4x.cli.publish;

import java.io.IOException;
import java.nio.channels.FileChannel;
import java.nio.channels.FileLock;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardOpenOption;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.locks.ReentrantLock;

/**
 * An exclusive OS file lock plus a reentrant in-JVM lock per file. The releases directory lock
 * ({@code <releases>/.publish.lock}) protects installation and index updates. Registry writers use a separate
 * sibling lock file so they serialize across releases directories and retain the lock across atomic replacement
 * of the registry.
 */
public final class ReleaseLock implements AutoCloseable {

    public static final String FILE = ".publish.lock";

    private static final Map<Path, ReentrantLock> LOCKS = new ConcurrentHashMap<>();
    private static final Map<Path, FileHold> HOLDS = new ConcurrentHashMap<>();

    private record FileHold(FileChannel channel, FileLock lock) {
    }

    private final Path file;
    private final ReentrantLock lock;

    private ReleaseLock(Path file, ReentrantLock lock) {
        this.file = file;
        this.lock = lock;
    }

    /** Blocks until this thread holds the lock of {@code releasesDir} (created if missing). Reentrant. */
    public static ReleaseLock acquire(Path releasesDir) throws IOException {
        return acquireFile(releasesDir.resolve(FILE));
    }

    static ReleaseLock acquireRegistry(Path registry) throws IOException {
        return acquireFile(registry.resolveSibling("." + registry.getFileName() + ".lock"));
    }

    private static ReleaseLock acquireFile(Path lockFile) throws IOException {
        Path parent = lockFile.toAbsolutePath().getParent();
        Files.createDirectories(parent);
        Path file = parent.toRealPath().resolve(lockFile.getFileName());
        ReentrantLock l = LOCKS.computeIfAbsent(file, k -> new ReentrantLock());
        l.lock();
        try {
            if (l.getHoldCount() == 1) {
                FileChannel ch = FileChannel.open(file, StandardOpenOption.CREATE, StandardOpenOption.WRITE);
                try {
                    HOLDS.put(file, new FileHold(ch, ch.lock()));
                } catch (IOException | RuntimeException e) {
                    ch.close();
                    throw e;
                }
            }
        } catch (IOException | RuntimeException e) {
            l.unlock();
            throw e;
        }
        return new ReleaseLock(file, l);
    }

    /** True if the current thread holds the lock of {@code releasesDir}. */
    public static boolean heldByCurrentThread(Path releasesDir) {
        try {
            ReentrantLock l = LOCKS.get(releasesDir.toRealPath().resolve(FILE));
            return l != null && l.isHeldByCurrentThread();
        } catch (IOException e) {
            return false;
        }
    }

    @Override
    public void close() throws IOException {
        try {
            if (lock.getHoldCount() == 1) {
                FileHold h = HOLDS.remove(file);
                if (h != null) {
                    try {
                        h.lock().release();
                    } finally {
                        h.channel().close();
                    }
                }
            }
        } finally {
            lock.unlock();
        }
    }
}
