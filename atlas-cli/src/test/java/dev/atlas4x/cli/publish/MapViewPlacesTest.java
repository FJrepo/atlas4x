package dev.atlas4x.cli.publish;

import static org.junit.jupiter.api.Assertions.assertEquals;

import dev.atlas4x.cli.common.Mappers;
import java.util.Set;
import org.junit.jupiter.api.Test;

class MapViewPlacesTest {
    @Test
    void portsTheWebHoverSettlementAndPopulationTieRules() {
        var units = Mappers.JSON.readTree("""
                [
                  {"id":"a","iso":"AT","level":"municipality","name":"Zed","tile":2},
                  {"id":"b","iso":"AT","level":"municipality","name":"Alpha","tile":null},
                  {"id":"c","iso":"AT","level":"municipality","name":"Alpha","tile":2},
                  {"id":"f","iso":"CH","level":"municipality","name":"Fog","tile":2},
                  {"id":"n","iso":"AT","level":"municipality","name":"No anchor","tile":null},
                  {"id":"s","iso":"AT","level":"state","name":"State","tile":2},
                  {"id":"z","iso":"AT","level":"municipality","name":"Centroid","tile":3}
                ]
                """);
        var fragments = Mappers.JSON.readTree("""
                {
                  "tile":      [1,   1,   0,   0,   2,   2,    3,   3],
                  "unit":      ["b", "a", "a", "b", "f", "s",  "c", "z"],
                  "areaShare": [0.4, 0.4, 0.1, 0.3, 0.2, 0.8,  0,   0],
                  "pop":       [5,   5,   5,   5,   9,   9,    10,  null]
                }
                """);
        var actual = MapViewPlaces.derive(4, units, fragments, Set.of("AT"));
        assertEquals(Mappers.JSON.readTree("""
                {
                  "dominantMunicipality": [1, 1, 3, null],
                  "settlementTile": [0, 0, 3, null, null, null, 3],
                  "settlementPopulation": [10, 10, 10, null, null, null, 0],
                  "populationRank": [2, 0, 1, null, null, null, 3]
                }
                """), Mappers.JSON.readTree(JsonText.write(actual)));
    }
}
