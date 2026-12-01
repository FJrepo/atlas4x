package dev.atlas4x.cli.publish;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import dev.atlas4x.cli.common.Files2;
import dev.atlas4x.cli.common.InputLineage;
import dev.atlas4x.cli.common.Mappers;
import dev.atlas4x.cli.fetch.LockFile;
import dev.atlas4x.cli.registry.Registry;
import dev.atlas4x.cli.release.Explorer;
import dev.atlas4x.cli.release.ReleaseReader;
import dev.atlas4x.cli.release.SyntheticRelease;
import dev.atlas4x.cli.world.RegistryAndWorldTest;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.function.UnaryOperator;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import tools.jackson.databind.node.ArrayNode;
import tools.jackson.databind.node.ObjectNode;

/**
 * The licence gate of public releases (docs/pipeline.md#audience-and-licence-gate) on the synthetic release, rewired to real
 * {@code sources.yaml} sources: the Copernicus DEM (conditional, a required liability notice), OSM (conditional,
 * ODbL), Statistik Austria population and GHSL.
 */
class LicenceGateTest {

    static final List<String> SOURCES = List.of("copernicus-dem-glo30", "ghsl", "osm", "statat-population-2026");

    @TempDir
    Path tmp;

    Registry registry;

    @BeforeEach
    void load() throws IOException {
        registry = Registry.load(RegistryAndWorldTest.ROOT.resolve("sources.yaml"));
    }

    /** The synthetic release as a public release whose credits come from the registry like atlas publish's. */
    Path publicRelease(Path dir) throws IOException {
        SyntheticRelease.write(dir);
        Path metrics = dir.resolve("metrics.json");
        Files.writeString(metrics, Files.readString(metrics).replace("\"copernicus-dem\"", "\"copernicus-dem-glo30\"")
                .replace("\"corine-lc\"", "\"osm\"").replace("\"ghsl-pop\"", "\"ghsl\"")
                .replace("\"ghsl-built\"", "\"ghsl\""));
        List<Object> credits = new ArrayList<>();
        for (String id : SOURCES) {
            credits.add(Publisher.credit(registry.require(id), "2026-11-26"));
        }
        Files.writeString(dir.resolve("credits.json"), JsonText.write(credits));
        ObjectNode m = SyntheticRelease.readObject(dir.resolve("manifest.json"));
        m.put("audience", "public");
        m.put("databaseLicence", "ODbL-1.0");
        rehash(dir, m);
        return dir;
    }

    static void rehash(Path dir, ObjectNode m) throws IOException {
        for (String f : List.of("metrics.json", "credits.json")) {
            ((ObjectNode) m.get("files")).put(f, "sha256:" + Files2.sha256(dir.resolve(f)));
        }
        SyntheticRelease.writeJson(dir.resolve("manifest.json"), m);
    }

    /** Applies {@code edit} to the credit entry of {@code source} and re-hashes the manifest. */
    static void editCredit(Path dir, String source, java.util.function.Consumer<ObjectNode> edit) throws IOException {
        ArrayNode credits = (ArrayNode) SyntheticRelease.readJson(dir.resolve("credits.json"));
        for (var c : credits) {
            if (c.path("source").asString().equals(source)) {
                edit.accept((ObjectNode) c);
            }
        }
        SyntheticRelease.writeJson(dir.resolve("credits.json"), credits);
        rehash(dir, SyntheticRelease.readObject(dir.resolve("manifest.json")));
    }

    Registry with(String id, UnaryOperator<Registry.Source> change) {
        List<Registry.Source> list = new ArrayList<>();
        for (Registry.Source s : registry.sources()) {
            list.add(s.id().equals(id) ? change.apply(s) : s);
        }
        return new Registry(registry.schemaVersion(), registry.auditedOn(), list);
    }

    static Registry.Source copy(Registry.Source s, List<Registry.Asset> download, String redistribution,
            Registry.Audit audit) {
        return new Registry.Source(s.id(), s.name(), s.owner(), s.tier(), s.landingUrl(), download, s.access(),
                s.licence(), s.attribution(), redistribution, s.shareAlike(), s.commercialUse(), audit,
                s.requiredNotices(), s.changes());
    }

    @Test
    void registryDeclaresTheRequiredNotices() {
        assertTrue(registry.require("copernicus-dem-glo30").requiredNoticesOrEmpty().getFirst()
                .contains("do not incur any liability"));
        assertTrue(registry.require("osm").requiredNoticesOrEmpty().getFirst()
                .contains("https://opendatacommons.org/licenses/odbl/1-0/"));
    }

    @Test
    void aCompletePublicReleasePassesAndInstalls() throws IOException {
        Path rel = publicRelease(tmp.resolve("releases/.r.tmp"));
        setReleaseId(rel, "r");
        assertEquals(List.of(), LicenceGate.check(rel, registry));
        Path releases = tmp.resolve("releases");
        ReleaseInstaller.install(rel, releases, "r", Map.<String, Object>of("en", "r"), registry, l -> { });
        assertTrue(Files.isRegularFile(releases.resolve("r/credits.json")));
    }

    @Test
    void removingOneRequiredNoticeFailsTheGateAndPublishInstallsNothing() throws IOException {
        Path releases = tmp.resolve("releases");
        Path rel = publicRelease(releases.resolve(".r.tmp"));
        setReleaseId(rel, "r");
        editCredit(rel, "copernicus-dem-glo30", c -> c.remove("notices"));
        List<String> problems = LicenceGate.check(rel, registry);
        assertEquals(1, problems.size(), problems.toString());
        assertTrue(problems.getFirst().startsWith("copernicus-dem-glo30: required notice missing"), problems.toString());
        IOException e = assertThrows(IOException.class,
                () -> ReleaseInstaller.install(rel, releases, "r", Map.<String, Object>of("en", "r"), registry, l -> { }));
        assertTrue(e.getMessage().contains("Licence gate refused") && e.getMessage().contains("nothing installed"),
                e.getMessage());
        assertFalse(Files.exists(releases.resolve("r")));
        assertFalse(Files.exists(releases.resolve(ReleaseIndex.FILE)));
        // a local release is not gated
        ReleaseInstaller.install(rel, releases, "r", Map.<String, Object>of("en", "r"), null, l -> { });
        assertTrue(Files.isRegularFile(releases.resolve("r/manifest.json")));
    }

    @Test
    void anUncreditedExplorerOnlySourceStopsPublicInstallation() throws Exception {
        Path releases = tmp.resolve("releases");
        Path rel = publicRelease(releases.resolve(".r.tmp"));
        setReleaseId(rel, "r");
        String source = "at-national-parks";
        Map<String, String> areaFiles = Map.of(
                Explorer.CATALOG, """
                        {"levels":[{"id":"municipality","label":{"de":"Gemeinden","en":"Municipalities"},"count":1}],
                         "columns":[{"id":"park.share","level":"municipality","label":{"de":"Anteil","en":"Share"},
                                     "unit":"share","kind":"intensive","method":"measured","aggregation":"share",
                                     "sources":["at-national-parks"]}]}
                        """,
                "explorer/municipality/units.json", """
                        {"id":["example"],"name":["Example"],"parents":[[]],"tiles":[[0]],"labelTile":[0]}
                        """,
                "explorer/municipality/park.share.json", """
                        {"column":"park.share","level":"municipality","values":[0.5]}
                        """);
        Path manifest = rel.resolve("manifest.json");
        ObjectNode m = SyntheticRelease.readObject(manifest);
        ObjectNode files = (ObjectNode) m.get("files");
        Files.createDirectories(rel.resolve("explorer/municipality"));
        for (var file : areaFiles.entrySet()) {
            Path output = rel.resolve(file.getKey());
            Files.writeString(output, file.getValue());
            files.put(file.getKey(), "sha256:" + Files2.sha256(output));
        }
        SyntheticRelease.writeJson(manifest, m);

        assertEquals(List.of(source), ReleaseReader.read(rel).explorer().levels().getFirst().columns().getFirst().sources());
        assertEquals(List.of(source + ": no entry in credits.json"), LicenceGate.check(rel, registry));
        IOException refusal = assertThrows(IOException.class,
                () -> ReleaseInstaller.install(rel, releases, "r", Map.of("en", "r"), registry, l -> { }));
        assertTrue(refusal.getMessage().contains("Licence gate refused")
                && refusal.getMessage().contains(source + ": no entry in credits.json"), refusal.getMessage());
        assertFalse(Files.exists(releases.resolve("r")));
        assertFalse(Files.exists(releases.resolve(ReleaseIndex.FILE)));

        Path credits = rel.resolve("credits.json");
        ArrayNode withCredit = (ArrayNode) SyntheticRelease.readJson(credits);
        withCredit.add((tools.jackson.databind.JsonNode) Mappers.JSON.valueToTree(
                Publisher.credit(registry.require(source), "2026-11-27")));
        SyntheticRelease.writeJson(credits, withCredit);
        rehash(rel, m);
        assertEquals(ReleaseInstaller.Outcome.INSTALLED,
                ReleaseInstaller.install(rel, releases, "r", Map.of("en", "r"), registry, l -> { }));
    }

    private static void setReleaseId(Path dir, String id) throws IOException {
        var manifest = SyntheticRelease.readObject(dir.resolve("manifest.json"));
        manifest.put("releaseId", id);
        SyntheticRelease.writeJson(dir.resolve("manifest.json"), manifest);
    }

    @Test
    void anUnconsumedAssetOfACreditedSourceIsExcludedAndRefusedByThePublicGate() throws IOException {
        String digest = "a".repeat(64);
        var consumed = new LockFile.Entry("ghsl", "pop", "population.zip", "https://example.invalid/pop",
                null, null, 1, digest);
        var extra = new LockFile.Entry("ghsl", "built-s", "built.zip", "https://example.invalid/built",
                null, null, 1, digest);
        var lineage = InputLineage.record(Map.of("tiles/ghsl.pop.json", List.of(consumed),
                "tiles/pop.total.json", List.of(consumed)));
        List<Map<String, Object>> expected = Publisher.inputs(lineage);
        assertEquals(List.of(InputLineage.Input.from(consumed).manifestEntry()), expected);

        Path releases = tmp.resolve("releases");
        Path dir = publicRelease(releases.resolve(".lineage.tmp"));
        var manifest = SyntheticRelease.readObject(dir.resolve("manifest.json"));
        manifest.put("releaseId", "lineage");
        manifest.set("inputs", Mappers.JSON.valueToTree(List.of(
                expected.getFirst(), InputLineage.Input.from(extra).manifestEntry())));
        SyntheticRelease.writeJson(dir.resolve("manifest.json"), manifest);
        assertEquals(List.of(), LicenceGate.check(dir, registry), "the extra asset passes the source-level checks");

        IOException failure = assertThrows(IOException.class, () -> ReleaseInstaller.install(dir, releases, "lineage",
                Map.of("en", "Lineage"), registry, s -> { }, s -> { }, lineage));
        assertTrue(failure.getMessage().contains("unaccounted manifest input: ghsl/built-s/built.zip"),
                failure.getMessage());
        assertFalse(Files.exists(releases.resolve("lineage")));

        manifest.set("inputs", Mappers.JSON.valueToTree(expected));
        SyntheticRelease.writeJson(dir.resolve("manifest.json"), manifest);
        assertEquals(ReleaseInstaller.Outcome.INSTALLED, ReleaseInstaller.install(dir, releases, "lineage",
                Map.of("en", "Lineage"), registry, s -> { }, s -> { }, lineage));
    }

    @Test
    void conditionalSourcesNeedChangeNoteExactAttributionAndOdbl() throws IOException {
        Path rel = publicRelease(tmp.resolve("rel"));
        editCredit(rel, "osm", c -> {
            c.remove("changes");
            c.put("url", "https://www.openstreetmap.org/");
            c.put("licenceUrl", "https://example.org/licence");
            c.remove("notices");
        });
        editCredit(rel, "copernicus-dem-glo30", c -> c.put("attribution", "Copernicus DEM"));
        ObjectNode m = SyntheticRelease.readObject(rel.resolve("manifest.json"));
        m.remove("databaseLicence");
        rehash(rel, m);
        String all = String.join("\n", LicenceGate.check(rel, registry));
        for (String expected : List.of("osm: change note", "osm: credit does not link the ODbL",
                "osm: credit url must be https://www.openstreetmap.org/copyright", "osm: required notice missing",
                "copernicus-dem-glo30: credit attribution differs", "manifest.databaseLicence must be ODbL-1.0")) {
            assertTrue(all.contains(expected), expected + " in\n" + all);
        }
    }

    @Test
    void nonRedistributableUnauditedAndGiscoBoundaryInputsAreRefused() throws IOException {
        Path rel = publicRelease(tmp.resolve("rel"));
        Registry no = with("ghsl", s -> copy(s, s.download(), "no", s.audit()));
        assertTrue(String.join("\n", LicenceGate.check(rel, no)).contains("ghsl: redistribution: no"));
        Registry partly = with("ghsl", s -> copy(s, s.download(), s.redistribution(), new Registry.Audit("partly")));
        assertTrue(String.join("\n", LicenceGate.check(rel, partly)).contains("ghsl: audit status is partly"));
        Registry gisco = with("ghsl", s -> copy(s, List.of(new Registry.Asset("nuts",
                "https://gisco-services.ec.europa.eu/distribution/v2/nuts/gpkg/NUTS_RG_01M_2024_3035.gpkg", null,
                List.of(), "GeoPackage", "EPSG:3035", null, null, null)), s.redistribution(), s.audit()));
        assertTrue(String.join("\n", LicenceGate.check(rel, gisco)).contains("ghsl: GISCO administrative boundaries"));
        // the 2021 census grid is a separate CC BY 4.0 product on the same host, not a boundary product
        for (Registry.Asset a : registry.require("eurostat-geostat-2021").download()) {
            assertFalse(LicenceGate.GISCO_BOUNDARIES.matcher(a.url()).matches(), a.url());
        }
    }

    @Test
    void localReleasesAreNotPublic() throws IOException {
        Path rel = SyntheticRelease.write(tmp.resolve("rel"));
        assertTrue(LicenceGate.check(rel, registry).getFirst().contains("not public"));
    }

    @Test
    void attributionWithAccessDate() {
        String t = "Source: X, {accessDate}. Modified by Atlas4X.";
        assertTrue(LicenceGate.attributionMatches(t, "Source: X, 2026-11-26. Modified by Atlas4X."));
        assertTrue(LicenceGate.attributionMatches(t, "Source: X, n.d.. Modified by Atlas4X."));
        assertFalse(LicenceGate.attributionMatches(t, "Source: X, yesterday. Modified by Atlas4X."));
        assertFalse(LicenceGate.attributionMatches("© BEV (CC BY 4.0)", "© BEV"));
        assertTrue(LicenceGate.attributionMatches(" © BEV (CC BY 4.0) ", "© BEV (CC BY 4.0)"));
    }

    @Test
    void creditCarriesNoticesAndChangeNote() {
        Map<String, Object> c = Publisher.credit(registry.require("osm"), "2026-11-26");
        assertEquals(LicenceGate.OSM_COPYRIGHT, c.get("url"));
        assertEquals(LicenceGate.CHANGES_NOTE, c.get("changes"));
        assertEquals(registry.require("osm").requiredNoticesOrEmpty(), c.get("notices"));
        assertFalse(Publisher.credit(registry.require("ghsl"), "2026-11-26").containsKey("notices"));
    }

    @Test
    void verifiedTourismCreditCarriesTheModellingNote() throws IOException {
        var tourism = registry.require("statat-tourism-municipal");
        var credit = Publisher.credit(tourism, "2026-11-26");
        assertTrue(credit.get("changes").toString().contains("joint Obertauern report"));
        Path release = publicRelease(tmp.resolve("rel"));
        Path credits = release.resolve("credits.json");
        var entries = (ArrayNode) SyntheticRelease.readJson(credits);
        entries.add(Mappers.JSON.valueToTree(credit));
        SyntheticRelease.writeJson(credits, entries);
        rehash(release, SyntheticRelease.readObject(release.resolve("manifest.json")));
        assertEquals(List.of(), LicenceGate.check(release, registry));
        editCredit(release, tourism.id(), c -> c.put("changes", "Changes not specified"));
        assertTrue(LicenceGate.check(release, registry).getFirst().contains("statat-tourism-municipal: change note"));
    }
}
