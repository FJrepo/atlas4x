package dev.atlas4x.cli.reconcile;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import dev.atlas4x.cli.world.RegistryAndWorldTest;
import dev.atlas4x.cli.world.World;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** Machine-independent lineage: pinned image digests in the toolchain and the pinned snapshot date of a world. */
class ReconcilerToolchainTest {

    @TempDir
    Path tmp;

    @Test
    void everyComposeImageIsPinnedToADigest() throws Exception {
        Map<String, String> images = Reconciler.images(RegistryAndWorldTest.ROOT.resolve("docker/compose.yml"));
        assertTrue(images.keySet().containsAll(java.util.List.of("image.postgis", "image.gdal", "image.osmium",
                "image.gitleaks", "image.shellcheck")), images.toString());
        images.forEach((k, v) -> assertTrue(v.matches("[a-z0-9./_-]+:[A-Za-z0-9._-]+@sha256:[0-9a-f]{64}"),
                k + " is not pinned to a digest: " + v));
    }

    @Test
    void imagesAreReadFromTheServicesSection() throws Exception {
        Path f = tmp.resolve("compose.yml");
        Files.writeString(f, """
                name: x
                services:
                  db:
                    # comment
                    image: "postgis/postgis:19-3.7@sha256:abc"
                    ports: ["1:2"]
                  tool:
                    image: ghcr.io/osgeo/gdal:3 # trailing comment
                volumes:
                  image:
                    image: not-a-service
                """);
        assertEquals(Map.of("image.db", "postgis/postgis:19-3.7@sha256:abc", "image.tool", "ghcr.io/osgeo/gdal:3"),
                Reconciler.images(f));
    }

    @Test
    void theFixtureWorldPinsItsSnapshotDateAndVariantsInheritIt() throws Exception {
        World fixture = World.load(RegistryAndWorldTest.ROOT.resolve("worlds/fixture.yaml"));
        assertTrue(fixture.snapshotDate().matches("\\d{4}-\\d{2}-\\d{2}"), fixture.snapshotDate());
        World at = World.load(RegistryAndWorldTest.ROOT.resolve("worlds/fixture-at.yaml"));
        assertEquals("fixture", at.stagingWorldId());
        assertEquals(null, at.snapshotDate());
    }
}
