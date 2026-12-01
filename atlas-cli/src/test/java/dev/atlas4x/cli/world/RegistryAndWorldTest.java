package dev.atlas4x.cli.world;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import dev.atlas4x.cli.registry.Registry;
import java.io.IOException;
import java.math.BigInteger;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

public class RegistryAndWorldTest {

    /** Repository root as seen from the atlas-cli module (surefire working directory). */
    public static final Path ROOT = Path.of("..").toAbsolutePath().normalize();

    @TempDir
    Path tmp;

    @Test
    void registryParsesAndValidates() throws IOException {
        Registry r = Registry.load(ROOT.resolve("sources.yaml"));
        assertEquals(1, r.schemaVersion());
        // Earlier sources stay registered; audits only add entries.
        for (String id : List.of("eurostat-geostat-2021", "gisco-countries", "ghsl")) {
            assertTrue(r.sources().stream().anyMatch(s -> s.id().equals(id)), id);
        }
        assertTrue(r.sources().size() >= 14, "registry lost entries: " + r.sources().size());
        assertEquals("no", r.require("gisco-countries").redistribution());
        Registry.Source ghsl = r.require("ghsl");
        assertEquals("CC BY 4.0 International", ghsl.licence().name());
        assertEquals(List.of("GHS_POP_E2020_GLOBE_R2023A_54009_100_V1_0_R4_C19.zip",
                "GHS_POP_E2020_GLOBE_R2023A_54009_100_V1_0_R4_C20.zip"), ghsl.asset("pop").orElseThrow().files());
        assertEquals("token", r.require("corine-land-cover").access().mode());
    }

    @Test
    void registryRejectsDuplicateIds() throws IOException {
        Path f = tmp.resolve("sources.yaml");
        Files.writeString(f, """
                schemaVersion: 1
                auditedOn: "2026-01-01"
                sources:
                  - {id: a, licence: {name: L}, access: {mode: anonymous}, download: [{id: x, url: "https://e/x"}]}
                  - {id: a, licence: {name: L}, access: {mode: anonymous}, download: [{id: x, url: "https://e/x"}]}
                """);
        IOException e = assertThrows(IOException.class, () -> Registry.load(f));
        assertTrue(e.getMessage().contains("duplicate source id: a"), e.getMessage());
    }

    @Test
    void fixtureWorldParsesAndValidates() throws IOException {
        Registry r = Registry.load(ROOT.resolve("sources.yaml"));
        World w = World.load(ROOT.resolve("worlds/fixture.yaml"), r);
        assertEquals("fixture", w.id());
        assertEquals("eu3035-hex5k-v1", w.gridId());
        assertEquals(List.of(4271000.0, 2631000.0, 4352000.0, 2724000.0), w.bbox().epsg3035());
        assertEquals(10000.0, w.stagingHaloM());
        assertEquals(List.of("AT", "LI"), w.countryCodes("full"));
        assertEquals(List.of("CH", "DE"), w.countryCodes("fog"));
        assertEquals("clms", w.input("corine-land-cover", "clc2018-status").orElseThrow().requiresCredential());
        assertEquals(4, w.input("copernicus-dem-glo30", "aws-cog").orElseThrow().items().size());
        double[] halo = w.bbox().epsg3035WithHalo(w.stagingHaloM());
        assertEquals(4261000.0, halo[0]);
        assertEquals(2734000.0, halo[3]);
    }

    @Test
    void austriaOnlyWorldReusesTheFixtureStaging() throws IOException {
        Registry r = Registry.load(ROOT.resolve("sources.yaml"));
        World full = World.load(ROOT.resolve("worlds/fixture.yaml"), r);
        World at = World.load(ROOT.resolve("worlds/fixture-at.yaml"), r);
        assertEquals("fixture", at.stagingWorldId());
        assertEquals("fixture", full.stagingWorldId());
        assertEquals(full.bbox().epsg3035(), at.bbox().epsg3035());
        assertEquals(full.stagingHaloM(), at.stagingHaloM());
        assertEquals(List.of("AT"), at.loadedCountries());
        assertEquals(List.of("AT", "LI", "CH"), full.loadedCountries(), "DE has no boundary source");
        assertTrue(at.inputsOrEmpty().isEmpty());
        assertTrue(new dev.atlas4x.cli.common.Workspace(null, r, at).sharedStagingMessage("stage")
                .contains("atlas stage --world fixture"));
        Path f = tmp.resolve("self.yaml");
        Files.writeString(f, Files.readString(ROOT.resolve("worlds/fixture.yaml")).replace("id: fixture\n",
                "id: fixture\nstagingWorld: fixture\n"));
        String msg = assertThrows(IOException.class, () -> World.load(f, r)).getMessage();
        assertTrue(msg.contains("stagingWorld must be the id of another world"), msg);
        assertTrue(msg.contains("has no inputs of its own"), msg);
    }

    @Test
    void worldValidationReportsProblems() throws IOException {
        Registry r = Registry.load(ROOT.resolve("sources.yaml"));
        Path f = tmp.resolve("bad.yaml");
        Files.writeString(f, """
                schemaVersion: 1
                id: bad
                name: bad
                gridId: eu3035-hex5k-v1
                bbox: {epsg3035: [10, 0, 5, 1], wgs84: [9, 46, 10, 47], wgs84WithHalo: [9.5, 46, 10, 47]}
                stagingHaloM: 0
                countries: [{code: AT, role: capital}]
                inputs:
                  - {source: nope, asset: x, items: [{}]}
                  - {source: ghsl, asset: pop}
                  - {source: osm, asset: alpine-extracts, requiresCredential: magic}
                """);
        IOException e = assertThrows(IOException.class, () -> World.load(f, r));
        String msg = e.getMessage();
        assertTrue(msg.contains("bbox.epsg3035 must be"), msg);
        assertTrue(msg.contains("wgs84WithHalo must contain"), msg);
        assertTrue(msg.contains("role must be"), msg);
        assertTrue(msg.contains("unknown source nope"), msg);
        assertTrue(msg.contains("ghsl/pop: no items"), msg);
        assertTrue(msg.contains("unknown credential magic"), msg);
    }

    @Test
    void rejectsUnsupportedGridInvalidFactsAndClippedRasterCoverage() throws Exception {
        Registry r = Registry.load(ROOT.resolve("sources.yaml"));
        String fixture = Files.readString(ROOT.resolve("worlds/fixture.yaml"));
        Path f = tmp.resolve("world.yaml");
        Files.writeString(f, fixture.replace("gridId: eu3035-hex5k-v1", "gridId: future-grid"));
        assertTrue(assertThrows(IOException.class, () -> World.load(f)).getMessage().contains("gridId"));
        Files.writeString(f, fixture.replace("gridId: eu3035-hex5k-v1", ""));
        assertTrue(assertThrows(IOException.class, () -> World.load(f, r)).getMessage().contains("gridId"));
        Files.writeString(f, fixture.replaceFirst("facts: [^\\r\\n]+", "facts: fixture-local-2026.11.29"));
        assertTrue(assertThrows(IOException.class, () -> World.load(f)).getMessage().contains("release.facts"));
        Files.writeString(f, fixture.replaceFirst("facts: [^\\r\\n]+", "facts: fixture-local-20261129.1"));
        assertEquals("fixture-local-20261129.1", World.load(f, r).release().facts());
        Files.writeString(f, fixture.replace("stagingHaloM: 10000", "stagingHaloM: 0"));
        assertTrue(assertThrows(IOException.class, () -> World.load(f, r)).getMessage().contains("clipped hex"));
    }

    @Test
    void worldRejectsUnknownFields() throws IOException {
        Path f = tmp.resolve("typo.yaml");
        Files.writeString(f, "schemaVersion: 1\nid: t\nhalo: 5\n");
        IOException e = assertThrows(IOException.class, () -> World.load(f));
        assertFalse(e.getMessage().isBlank());
    }

    @Test
    void worldAcceptsOnlyPositiveIntegerReleaseRevisions() throws IOException {
        String fixture = Files.readString(ROOT.resolve("worlds/fixture.yaml"))
                .replaceFirst("(?m)^releaseRevision:.*\\R", "");
        Path f = tmp.resolve("revision.yaml");
        for (String value : List.of("", "releaseRevision: 1\n", "releaseRevision: 2\n")) {
            Files.writeString(f, value + fixture);
            assertEquals(BigInteger.valueOf(value.contains("2") ? 2 : 1), World.load(f).releaseRevision());
        }
        for (String invalid : List.of("0", "-1", "2.0", "'2'", "true", "null")) {
            Files.writeString(f, "releaseRevision: " + invalid + "\n" + fixture);
            assertTrue(assertThrows(IOException.class, () -> World.load(f)).getMessage()
                    .contains("releaseRevision must be an integer >= 1"), invalid);
        }
    }
}
