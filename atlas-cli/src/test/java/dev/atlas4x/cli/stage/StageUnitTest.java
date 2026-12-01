package dev.atlas4x.cli.stage;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNull;

import dev.atlas4x.cli.common.Mappers;
import dev.atlas4x.cli.stage.sources.GdpStager;
import java.util.List;
import org.junit.jupiter.api.Test;

class StageUnitTest {

    @Test
    void decodesSparseJsonStatWithAbsentCellsAndFlags() {
        String json = """
                {"version":"2.0","class":"dataset","id":["freq","unit","geo","time"],"size":[1,1,2,2],
                 "value":{"0":6002.52,"2":16220.27},"status":{"1":"p"},
                 "dimension":{"freq":{"category":{"index":{"A":0}}},"unit":{"category":{"index":{"MIO_EUR":0}}},
                   "geo":{"category":{"index":{"AT334":0,"AT342":1},"label":{"AT334":"Tiroler Oberland","AT342":"Rheintal"}}},
                   "time":{"category":{"index":["2023","2024"]}}}}
                """;
        List<GdpStager.Observation> obs = GdpStager.decode(Mappers.JSON.readTree(json));
        assertEquals(3, obs.size());
        assertEquals(new GdpStager.Observation("AT334", "Tiroler Oberland", "2023", "MIO_EUR", "A", 6002.52, null), obs.get(0));
        // Flag without a value is kept (value absent), cell 3 (AT342 2024) is absent and skipped.
        assertEquals("2024", obs.get(1).time());
        assertNull(obs.get(1).value());
        assertEquals("p", obs.get(1).flag());
        assertEquals(new GdpStager.Observation("AT342", "Rheintal", "2023", "MIO_EUR", "A", 16220.27, null), obs.get(2));
    }

    @Test
    void csvHeadersAreLaundered() {
        assertEquals(List.of("c_a10_0", "c_grgemakt_0", "f_isis_1", "col_4", "name", "name_2", "flache_in_ha"),
                CsvLoader.launder(List.of("C-A10-0", "C-GRGEMAKT-0", "F-ISIS-1", "", "name", "Name", "Fläche in ha")));
        assertEquals(List.of("a", "b;c", "d"), CsvLoader.splitHeader("a;\"b;c\";d", ';'));
    }

    @Test
    void stageRejectsUnpinnedChangedAndOrphanedRequestsTogether() {
        var world = new dev.atlas4x.cli.world.World(1, "test", "", "eu3035-hex5k-v1", null, 0, List.of(),
                List.of());
        var changed = new dev.atlas4x.cli.fetch.FetchPlan.Target("src", "asset", "current.json",
                "https://example.invalid/query", "POST", "SELECT * WHERE {}", null, "CC0", null);
        var absent = new dev.atlas4x.cli.fetch.FetchPlan.Target("src", "asset", "new.json",
                "https://example.invalid/new.json", "GET", null, null, "CC0", null);
        var old = new dev.atlas4x.cli.fetch.LockFile.Entry("src", "asset", "old.json",
                "https://example.invalid/old.json", null, null, 1, "a".repeat(64));
        var stale = new dev.atlas4x.cli.fetch.LockFile.Entry("src", "asset", "current.json", changed.url(), "POST",
                "b".repeat(64), 1, "a".repeat(64));
        var plan = new dev.atlas4x.cli.fetch.FetchPlan.Plan(List.of(changed, absent), List.of());
        var failure = org.junit.jupiter.api.Assertions.assertThrows(IllegalStateException.class,
                () -> StageCommand.requirePlan(world, plan, java.util.Map.of(old.key(), old, stale.key(), stale)));
        org.junit.jupiter.api.Assertions.assertTrue(failure.getMessage().contains(
                "changed request src/asset/current.json, unpinned src/asset/new.json, orphaned src/asset/old.json"));
    }

    @Test
    void envelopeAndSchemaNames() {
        assertEquals("stg_statat_municipality_register_2026", StageContext.schemaFor("statat-municipality-register-2026"));
        assertEquals("ST_MakeEnvelope(4261000, 2621000, 4362000.5, 2734000, 3035)",
                StageContext.envelopeSql(new double[] {4261000, 2621000, 4362000.5, 2734000}));
        assertEquals("atlas_2b3ab307", Tools.dbNameOf("jdbc:postgresql://127.0.0.1:47321/atlas_2b3ab307?ssl=false"));
    }
}
