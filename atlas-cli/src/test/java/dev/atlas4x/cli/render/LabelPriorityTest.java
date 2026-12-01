package dev.atlas4x.cli.render;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import dev.atlas4x.cli.release.Model.AdminUnit;
import dev.atlas4x.cli.render.LabelPriority.Candidate;
import dev.atlas4x.cli.render.LabelPriority.Ranked;
import java.util.List;
import java.util.Map;
import java.util.Set;
import org.junit.jupiter.api.Test;

class LabelPriorityTest {

    private static AdminUnit unit(String id, String iso, String level, String code, String name, String... parents) {
        return new AdminUnit(id, iso, level, code, name, List.of(parents), null, null);
    }

    @Test
    void regionWinnersComeFirstThenThePopulationOrder() {
        List<Candidate> candidates = List.of(
                new Candidate("v1", "Village A", "state:B", 16_000),
                new Candidate("w", "Wien", "state:W", 2_000_000),
                new Candidate("e", "Eisenstadt", "state:B", 15_500),
                new Candidate("v2", "Village B", "state:B", 16_000),
                new Candidate("d", "Dornbirn", "state:V", 51_000),
                new Candidate("b", "Bregenz", "state:V", 29_000),
                new Candidate("g", "Graz", "state:S", 300_000),
                new Candidate("x", "Neighbour", null, 80_000));
        List<Ranked> ranked = LabelPriority.rank(candidates);
        // region winners: Wien, Graz, Dornbirn, and for B the more populous village (tie broken by name)
        assertEquals(List.of("Wien", "Graz", "Dornbirn", "Village A", "Neighbour", "Bregenz", "Village B",
                "Eisenstadt"), ranked.stream().map(r -> r.candidate().name()).toList());
        assertEquals(List.of(true, true, true, true, false, false, false, false),
                ranked.stream().map(Ranked::regionWinner).toList());
    }

    @Test
    void theRegionCapitalBeatsVillagesWhenItIsTheMostPopulous() {
        List<Ranked> ranked = LabelPriority.rank(List.of(
                new Candidate("v", "Village", null, 30_000),
                new Candidate("e", "Eisenstadt", "state:B", 15_500),
                new Candidate("s", "Small", "state:B", 3_000)));
        assertEquals("Eisenstadt", ranked.getFirst().candidate().name());
        assertEquals(2, ranked.getFirst().tier());
        assertEquals(6, ranked.getLast().tier());
    }

    @Test
    void tiersFollowMetropolisRegionDistrictAndPopulationOrder() {
        assertEquals(1, LabelPriority.tier(2_000_000, true, true));
        assertEquals(2, LabelPriority.tier(15_000, true, true));
        assertEquals(3, LabelPriority.tier(8_000, false, true));
        assertEquals(4, LabelPriority.tier(20_000, false, false));
        assertEquals(5, LabelPriority.tier(19_999, false, false));
        assertEquals(6, LabelPriority.tier(9_999, false, false));
    }

    @Test
    void theRegionAnchorAndAMajorityOfMunicipalAnchorsMustBeInTheWorld() {
        AdminUnit region = new AdminUnit("r", "AT", "state", "r", "Region", List.of(), null, 0);
        AdminUnit clipped = unit("x", "AT", "state", "x", "Clipped");
        AdminUnit district = new AdminUnit("d", "AT", "district", "d", "District", List.of("r"), null, 0);
        AdminUnit a = new AdminUnit("a", "AT", "municipality", "a", "A", List.of("d"), null, 1);
        AdminUnit b = unit("b", "AT", "municipality", "b", "B", "d");
        AdminUnit c = new AdminUnit("c", "AT", "municipality", "c", "C", List.of("x"), null, 2);
        assertEquals(Set.of(), LabelPriority.coveredGroups(
                LabelPriority.byId(List.of(region, clipped, district, a, b, c)), Set.of("AT"), 3));
        assertEquals(Set.of("state:r", "district:d"), LabelPriority.coveredGroups(
                LabelPriority.byId(List.of(region, clipped, district, a, c)), Set.of("AT"), 3));
    }

    @Test
    void regionsComeFromStatesThenNuts2ThenTheCountry() {
        AdminUnit state = unit("AT:state:1", "AT", "state", "1", "Burgenland");
        AdminUnit nuts = unit("AT:nuts3:AT112", "AT", "nuts3", "AT112", "Nordburgenland");
        AdminUnit district = unit("AT:bez:101", "AT", "district", "101", "Eisenstadt(Stadt)", state.id(), nuts.id());
        AdminUnit eisenstadt = unit("AT:gem:10101", "AT", "municipality", "10101", "Eisenstadt", district.id(),
                nuts.id());
        AdminUnit nutsOnly = unit("XX:gem:1", "AT", "municipality", "1", "Nuts only", nuts.id());
        AdminUnit vaduz = unit("LI:gem:7001", "LI", "municipality", "7001", "Vaduz");
        AdminUnit chur = unit("CH:gem:3901", "CH", "municipality", "3901", "Chur", "CH:canton:18");
        AdminUnit canton = unit("CH:canton:18", "CH", "state", "18", "Graubünden");
        Map<String, AdminUnit> byId = LabelPriority.byId(List.of(state, nuts, district, eisenstadt, nutsOnly, vaduz,
                chur, canton));
        Set<String> full = Set.of("AT", "LI");
        assertEquals("state:AT:state:1", LabelPriority.region(eisenstadt, byId, full));
        assertEquals("nuts2:AT11", LabelPriority.region(nutsOnly, byId, full));
        assertEquals("country:LI", LabelPriority.region(vaduz, byId, full));
        assertNull(LabelPriority.region(chur, byId, full), "fog countries get no region guarantee");
        assertEquals("state:CH:canton:18", LabelPriority.region(chur, byId, Set.of("CH")));
    }

    @Test
    void regionalViewsPutDistrictWinnersBeforeLargerTowns() {
        List<Ranked> ranked = LabelPriority.rank(List.of(
                new Candidate("i", "Innsbruck", "state:T", "district:I", 130_000),
                new Candidate("h", "Hall", "state:T", "district:IL", 14_000),
                new Candidate("t", "Telfs", "state:T", "district:IL", 16_000),
                new Candidate("w", "Wattens", "state:T", "district:IL", 8_000),
                new Candidate("k", "Kitzbuehel", "state:T", "district:K", 8_200),
                new Candidate("j", "St. Johann", "state:T", "district:K", 9_700),
                new Candidate("r", "Reutte", "state:T", "district:R", 6_800)));
        assertEquals(List.of("Innsbruck", "Telfs", "Hall", "St. Johann", "Kitzbuehel", "Wattens", "Reutte"),
                names(ranked), "national order: region winner, then population");
        assertEquals(List.of("Innsbruck", "Telfs", "St. Johann", "Reutte", "Hall", "Kitzbuehel", "Wattens"),
                names(LabelPriority.regionalOrder(ranked)), "regional order: district winners next");
        assertEquals(List.of(true, true, false, true, false, false, true),
                ranked.stream().map(Ranked::districtWinner).toList());
        // winners inside the framed area come before the winners outside it
        List<Ranked> framed = LabelPriority.regionalOrder(ranked, Ranked::regionWinner, Ranked::districtWinner,
                r -> !r.candidate().name().equals("Telfs"));
        assertEquals(List.of("Innsbruck", "St. Johann", "Reutte", "Telfs", "Hall", "Kitzbuehel", "Wattens"),
                names(framed));
    }

    @Test
    void districtsComeFromDistrictsThenNuts3() {
        AdminUnit state = unit("AT:state:7", "AT", "state", "7", "Tirol");
        AdminUnit nuts = unit("AT:nuts3:AT335", "AT", "nuts3", "AT335", "Tiroler Unterland");
        AdminUnit district = unit("AT:bez:704", "AT", "district", "704", "Kitzbühel", state.id(), nuts.id());
        AdminUnit town = unit("AT:gem:70411", "AT", "municipality", "70411", "Kitzbühel", nuts.id(), district.id());
        AdminUnit nutsOnly = unit("AT:gem:x", "AT", "municipality", "x", "Nuts only", nuts.id());
        AdminUnit loose = unit("AT:gem:y", "AT", "municipality", "y", "Loose", state.id());
        AdminUnit foreign = unit("CH:gem:1", "CH", "municipality", "1", "Foreign", district.id());
        Map<String, AdminUnit> byId = LabelPriority.byId(List.of(state, nuts, district, town, nutsOnly, loose, foreign));
        Set<String> full = Set.of("AT");
        assertEquals("district:AT:bez:704", LabelPriority.district(town, byId, full));
        assertEquals("nuts3:AT:nuts3:AT335", LabelPriority.district(nutsOnly, byId, full));
        assertNull(LabelPriority.district(loose, byId, full));
        assertNull(LabelPriority.district(foreign, byId, full));
    }

    private static List<String> names(List<Ranked> ranked) {
        return ranked.stream().map(r -> r.candidate().name()).toList();
    }

    @Test
    void cyclicParentsDoNotLoop() {
        AdminUnit a = unit("a", "AT", "district", "a", "A", "b");
        AdminUnit b = unit("b", "AT", "district", "b", "B", "a");
        AdminUnit m = unit("m", "AT", "municipality", "m", "M", "a");
        assertEquals("country:AT", LabelPriority.region(m, LabelPriority.byId(List.of(a, b, m)), Set.of("AT")));
        assertTrue(LabelPriority.rank(List.of()).isEmpty());
        assertFalse(LabelPriority.rank(List.of(new Candidate("m", "M", null, 1))).getFirst().regionWinner());
    }
}
