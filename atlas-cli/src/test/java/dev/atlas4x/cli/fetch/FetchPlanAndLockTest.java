package dev.atlas4x.cli.fetch;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import dev.atlas4x.cli.registry.Registry;
import dev.atlas4x.cli.world.RegistryAndWorldTest;
import dev.atlas4x.cli.world.World;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Random;
import java.util.Set;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

class FetchPlanAndLockTest {

    static final Path ROOT = RegistryAndWorldTest.ROOT;

    @TempDir
    Path tmp;

    static FetchPlan.Plan fixturePlan(Set<String> credentials) throws IOException {
        Registry r = Registry.load(ROOT.resolve("sources.yaml"));
        World w = World.load(ROOT.resolve("worlds/fixture.yaml"), r);
        return FetchPlan.plan(w, r, ROOT, null, credentials);
    }

    @Test
    void fixturePlanExpandsAllInputs() throws IOException {
        FetchPlan.Plan plan = fixturePlan(Set.of());
        assertEquals(31, plan.targets().size());
        assertEquals(List.of("corine-land-cover", "eu-hydro"), plan.skipped().stream().map(FetchPlan.Skipped::source).toList());
        assertTrue(plan.skipped().getFirst().reason().startsWith("needs CLMS service key — see sources.yaml"));
        FetchPlan.Target gdp = plan.targets().stream().filter(t -> t.source().equals("eurostat-gdp-nuts3")).findFirst()
                .orElseThrow();
        assertEquals("https://ec.europa.eu/eurostat/api/dissemination/statistics/1.0/data/nama_10r_3gdp?lang=EN&freq=A"
                + "&unit=MIO_EUR&geo=AT331&geo=AT334&geo=AT341&geo=AT342&time=2023", gdp.url());
        assertEquals("nama_10r_3gdp_MIO_EUR_2023.json", gdp.file());
        FetchPlan.Target osm = plan.targets().stream().filter(t -> t.file().equals("schwaben-latest.osm.pbf")).findFirst()
                .orElseThrow();
        assertEquals("https://download.geofabrik.de/europe/germany/bayern/schwaben-latest.osm.pbf", osm.url());
        FetchPlan.Target wd = plan.targets().stream().filter(t -> t.key().equals("wikidata/sparql/mountains.json"))
                .findFirst().orElseThrow();
        assertTrue(wd.isPost());
        assertTrue(wd.body().contains("Point(9.2 46.69)") && wd.body().contains("Point(10.55 47.72)"), wd.body());
        assertFalse(wd.body().contains("{west}"));
        assertEquals(64, wd.requestSha256().length());
        var keys = plan.targets().stream().map(FetchPlan.Target::key).toList();
        assertTrue(keys.containsAll(List.of(
                "statat-aest-municipal/ogd-csv/OGDEXT_AEST_GEMTAB_1.csv",
                "statat-aest-municipal/labour-force-2024/aest-labour-force-2024.csv",
                "ams-unemployment/municipal-csv/AL_SC_Geschlecht_Gemeinden.csv")));
        assertEquals(keys.size(), keys.stream().distinct().count());
    }

    @Test
    void sparqlTargetsGetTheSameFileNameCheckAsDownloads() throws IOException {
        Registry r = Registry.load(ROOT.resolve("sources.yaml"));
        Path f = tmp.resolve("fixture.yaml");
        Files.writeString(f, Files.readString(ROOT.resolve("worlds/fixture.yaml"))
                .replace("file: mountains.json", "file: ../../mountains.json"));
        World w = World.load(f); // not validated: the plan itself must refuse the name
        IllegalArgumentException e = org.junit.jupiter.api.Assertions.assertThrows(IllegalArgumentException.class,
                () -> FetchPlan.plan(w, r, ROOT, "wikidata", Set.of()));
        assertTrue(e.getMessage().contains("Bad cache file name '../../mountains.json'"), e.getMessage());
    }

    @Test
    void credentialPresentStillSkipsUntilImplemented() throws IOException {
        FetchPlan.Plan plan = fixturePlan(Set.of("clms"));
        assertEquals(2, plan.skipped().size());
        assertTrue(plan.skipped().getFirst().reason().contains("not implemented"));
    }

    @Test
    void naturaReusesTheNationalParksPinWithItsOwnLineage() throws IOException {
        Registry registry = Registry.load(ROOT.resolve("sources.yaml"));
        World world = World.load(ROOT.resolve("worlds/at.yaml"), registry);
        String assetAndFile = "/official-protected-areas/SG_AT_2026.zip";
        String originalKey = "at-national-parks" + assetAndFile;
        String aliasKey = "at-natura-2000" + assetAndFile;

        var all = FetchPlan.plan(world, registry, ROOT, null, Set.of()).targets();
        var natura = FetchPlan.plan(world, registry, ROOT, "at-natura-2000", Set.of()).targets();
        assertEquals(List.of(originalKey), natura.stream().map(FetchPlan.Target::key).toList());
        assertEquals(natura, all.stream().filter(t -> t.file().equals("SG_AT_2026.zip")).toList());

        var pinned = LockFile.read(ROOT.resolve("worlds/at.lock.json"), "at").byKey();
        var resolved = LockFile.withReusedInputs(world, pinned);
        assertFalse(pinned.containsKey(aliasKey));
        assertEquals(pinned.get(originalKey), resolved.get(originalKey));
        assertEquals("at-natura-2000", resolved.get(aliasKey).source());
        assertEquals(pinned.get(originalKey).sha256(), resolved.get(aliasKey).sha256());
        assertEquals(pinned.get(originalKey).size(), resolved.get(aliasKey).size());
    }

    @Test
    void lockIsDeterministic() throws IOException {
        List<LockFile.Entry> entries = new ArrayList<>();
        for (String s : List.of("osm", "bev-boundaries", "ghsl", "wikidata")) {
            for (String f : List.of("b.zip", "a.zip")) {
                entries.add(new LockFile.Entry(s, "asset", f, "https://h/" + f, s.equals("wikidata") ? "POST" : null,
                        s.equals("wikidata") ? "ab".repeat(32) : null, 42, "cd".repeat(32)));
            }
        }
        String first = LockFile.of("fixture", entries).toJson();
        for (long seed = 0; seed < 5; seed++) {
            List<LockFile.Entry> shuffled = new ArrayList<>(entries);
            Collections.shuffle(shuffled, new Random(seed));
            assertEquals(first, LockFile.of("fixture", shuffled).toJson());
        }
        assertTrue(first.indexOf("bev-boundaries") < first.indexOf("\"ghsl\""));
        assertTrue(first.indexOf("\"a.zip\"") < first.indexOf("\"b.zip\""));
        assertFalse(first.contains("fetchedAt"));
        assertFalse(first.contains("null"));
        assertTrue(first.endsWith("}\n"));

        Path f = tmp.resolve("fixture.lock.json");
        assertTrue(LockFile.of("fixture", entries).write(f));
        assertFalse(LockFile.of("fixture", entries).write(f), "unchanged content is not rewritten");
        LockFile back = LockFile.read(f, "fixture");
        assertEquals(LockFile.of("fixture", entries), back);
        assertEquals(first, Files.readString(f));
        assertNull(back.byKey().get("osm/asset/a.zip").method());
    }
}
