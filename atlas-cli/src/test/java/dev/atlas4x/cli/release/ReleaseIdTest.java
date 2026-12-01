package dev.atlas4x.cli.release;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;

import dev.atlas4x.cli.common.Mappers;
import java.math.BigInteger;
import java.util.List;
import org.junit.jupiter.api.Test;

class ReleaseIdTest {
    @Test
    void parsesExistingAndRevisedEditions() {
        for (String id : List.of("at-2026.1+rules-0.2.0", "fixture-2026.2+rules-0.2.0.r2-public",
                "fixture-at-2026.2+facts.r10")) {
            assertEquals(id, ReleaseId.parse(id).toString());
        }
        for (String suffix : List.of(".r0", ".r1", ".r02", ".r2.0", "-public.r2", "-public-public")) {
            assertThrows(IllegalArgumentException.class, () -> ReleaseId.parse("fixture-2026.2+facts" + suffix));
        }
    }

    @Test
    void manifestRevisionIsAnIntegerMatchingTheSuffixAndOnlyPresentAfterRevisionOne() {
        var manifest = Mappers.JSON.createObjectNode().put("releaseId", "fixture-2026.2+facts");
        assertEquals(BigInteger.ONE, ReleaseId.fromManifest(manifest).revision());
        manifest.put("releaseRevision", 1);
        assertThrows(IllegalArgumentException.class, () -> ReleaseId.fromManifest(manifest));
        manifest.put("releaseId", "fixture-2026.2+facts.r2");
        assertThrows(IllegalArgumentException.class, () -> ReleaseId.fromManifest(manifest));
        manifest.put("releaseRevision", "2");
        assertThrows(IllegalArgumentException.class, () -> ReleaseId.fromManifest(manifest));
        manifest.put("releaseRevision", 2);
        assertEquals(BigInteger.TWO, ReleaseId.fromManifest(manifest).revision());
    }
}
