package dev.atlas4x.cli.common;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CyclicBarrier;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

class FileHelpersTest {
    @TempDir
    Path temp;

    @Test
    void withinAllowsSymlinkedAncestorsButRejectsSymlinksAtAndBelowTheBase() throws IOException {
        Path actual = Files.createDirectory(temp.resolve("actual"));
        Path base = Files.createDirectory(actual.resolve("base"));
        Path linkedAncestor = Files.createSymbolicLink(temp.resolve("linked"), actual);
        Path throughLink = linkedAncestor.resolve("base");
        assertEquals(throughLink.resolve("new/file"), SafeNames.within(throughLink, "new", "file"));
        assertThrows(IllegalArgumentException.class, () -> SafeNames.within(linkedAncestor, "base"));

        Files.createSymbolicLink(base.resolve("child"), temp);
        Files.createSymbolicLink(base.resolve("dangling"), temp.resolve("absent"));
        assertThrows(IllegalArgumentException.class, () -> SafeNames.within(throughLink, "child", "actual"));
        assertThrows(IllegalArgumentException.class, () -> SafeNames.within(throughLink, "dangling"));
    }

    @Test
    void concurrentAtomicWritesUseIndependentTemporaries() throws Exception {
        Path target = temp.resolve("output");
        int writers = 8;
        var start = new CyclicBarrier(writers);
        List<String> payloads = new ArrayList<>();
        List<Future<Void>> writes = new ArrayList<>();
        try (var pool = Executors.newFixedThreadPool(writers)) {
            for (int i = 0; i < writers; i++) {
                String payload = Character.toString('a' + i).repeat(256 * 1024);
                payloads.add(payload);
                writes.add(pool.submit(() -> {
                    start.await(10, TimeUnit.SECONDS);
                    Files2.writeAtomic(target, payload);
                    return null;
                }));
            }
            for (var write : writes) {
                write.get(10, TimeUnit.SECONDS);
            }
        }
        assertTrue(payloads.contains(Files.readString(target)));
        try (var files = Files.list(temp)) {
            assertEquals(List.of(target), files.toList());
        }
    }
}
