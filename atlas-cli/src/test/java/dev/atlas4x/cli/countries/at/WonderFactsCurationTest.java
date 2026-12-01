package dev.atlas4x.cli.countries.at;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import dev.atlas4x.cli.common.AtlasPaths;
import dev.atlas4x.cli.common.Files2;
import dev.atlas4x.cli.common.Mappers;
import dev.atlas4x.cli.countries.at.CuratedWikidata.Curated;
import dev.atlas4x.cli.release.Model.AdminUnit;
import dev.atlas4x.cli.release.ReleaseReader;
import dev.atlas4x.cli.release.WonderFeature;
import dev.atlas4x.core.grid.HexGrid;
import java.io.IOException;
import java.math.BigDecimal;
import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.PreparedStatement;
import java.util.Arrays;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.function.Function;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.stream.Collectors;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.postgresql.ds.PGSimpleDataSource;
import tools.jackson.databind.JsonNode;

class WonderFactsCurationTest {
    private static final Path ROOT = AtlasPaths.resolve(null).root();
    private static final String WIKIDATA = "https://www.wikidata.org/wiki/";
    private static final String REVISION_LINK = WIKIDATA + "Special:PermanentLink/";
    // Editorial English names retained by COPY. Every other name follows the pinned Wikidata label.
    private static final Map<String, String> ENGLISH_NAMES = Map.of(
            "weisskugel", "Weisskugel",
            "burg-kreuzenstein", "Kreuzenstein Castle",
            "grazer-uhrturm", "Graz Clock Tower",
            "esterhazy", "Esterházy Palace",
            "kraftwerk-kaprun", "Kaprun Hydroelectric Power Plants",
            "erzberg", "Erzberg Mine");
    private static final Pattern COORDINATE_LINK = Pattern.compile(
            "\\[(Q[1-9][0-9]*)\\]\\(" + Pattern.quote(REVISION_LINK) + "([1-9][0-9]*)#P625\\)");
    private static final Pattern SURVEY_LINK = Pattern.compile("\\[([0-9]+(?:\\.[0-9]+)?) m\\]\\("
            + Pattern.quote(REVISION_LINK)
            + "([1-9][0-9]*)#(Q[1-9][0-9]*\\$[0-9a-fA-F-]{36})\\) · \\[[^]]+\\]\\((https://[^)]+)\\)");
    private static final Pattern MUNICIPALITY = Pattern.compile("(.+) \\(([0-9]{5})\\)");
    private static final Pattern OFFICIAL_MAP_ITEM = Pattern.compile(Pattern.quote(WIKIDATA) + "(Q[1-9][0-9]*)");

    @Test
    void inventoryMatchesTheStrictC1Loader() throws IOException {
        var curated = curated();
        var inventory = inventory();
        assertFalse(curated.isEmpty());
        assertEquals(curated.keySet().stream().sorted().toList(),
                inventory.stream().map(InventoryRow::id).sorted().toList());
        Set<String> qids = new HashSet<>();
        for (InventoryRow row : inventory) {
            String id = row.id();
            Curated entry = curated.get(id);
            assertTrue(id.matches("[a-z][a-z0-9-]+"), id);
            assertTrue(qids.add(entry.qid()), () -> "Duplicate curated QID " + entry.qid());
            assertEquals(entry.qid(), row.qid(), id);
            assertEquals(row.revision(), Long.toString(entry.revision()), id);
            assertEquals(entry.lon(), row.lon(), id);
            assertEquals(entry.lat(), row.lat(), id);
            assertTrue(Math.abs(entry.lon()) <= 180 && Math.abs(entry.lat()) <= 90, id);
            assertEquals(entry.name().de(), row.name(), id);
            assertFalse(entry.name().de().isBlank(), id);
            assertFalse(entry.name().en().isBlank(), id);
            assertFalse(entry.reason().de().isBlank(), id);
            assertFalse(entry.reason().en().isBlank(), id);
            assertTrue(Set.of("nature", "culture", "technology").contains(row.group()), id);
            assertTrue(row.kind().matches("[a-z]+(?:-[a-z]+)*"), id);
            assertTrue(row.tier() >= 1 && row.tier() <= 3, id);
            if ("peak".equals(row.kind())) {
                assertEquals("nature", row.group(), id);
                Matcher survey = match(SURVEY_LINK, row.elevation());
                assertTrue(new BigDecimal(survey.group(1)).signum() > 0, id);
                assertEquals(row.revision(), survey.group(2), id);
                assertTrue(survey.group(3).startsWith(row.qid() + "$"), id);
            } else {
                assertEquals("—", row.elevation(), id);
            }
        }
    }

    @Test
    @EnabledIfEnvironmentVariable(named = "ATLAS_TEST_LANDMARK_WIKIDATA_DIR", matches = ".+")
    void everyEntryMatchesItsPinnedWikidataRevision() throws IOException {
        Path cache = Path.of(System.getenv("ATLAS_TEST_LANDMARK_WIKIDATA_DIR"));
        var curated = curated();
        for (InventoryRow row : inventory()) {
            Curated entry = curated.get(row.id());
            Path revision = cache.resolve(row.qid() + "-" + row.revision() + ".json");
            assertEquals(entry.revisionSha256(), Files2.sha256(revision), revision.toString());
            JsonNode entity = readJson(revision).path("entities").path(row.qid());
            assertEquals(entry.qid(), entity.path("id").asString(), revision.toString());
            assertEquals(row.revision(), entity.path("lastrevid").asString(), revision.toString());
            assertEquals(entry.name().de(), label(entity, "de"), row.id());
            assertEquals(ENGLISH_NAMES.getOrDefault(row.id(), label(entity, "en")), entry.name().en(), row.id());

            JsonNode claims = entity.path("claims");
            assertTrue(claims.path("P625").valueStream()
                    .filter(s -> !"deprecated".equals(s.path("rank").asString()))
                    .map(WonderFactsCurationTest::claimValue)
                    .anyMatch(v -> "http://www.wikidata.org/entity/Q2".equals(v.path("globe").asString())
                            && entry.lon() == v.path("longitude").asDouble()
                            && entry.lat() == v.path("latitude").asDouble()), row.id() + " P625");

            if ("peak".equals(row.kind())) {
                assertSurveyHeight(row, claims);
            }
        }
    }

    @Test
    @EnabledIfEnvironmentVariable(named = "ATLAS_TEST_LANDMARK_JDBC_URL", matches = ".+")
    void everyPointIsCoveredByAustriaAndItsNamedReleaseMunicipality() throws Exception {
        Path path = Path.of(System.getenv("ATLAS_TEST_LANDMARK_RELEASE"));
        var release = ReleaseReader.read(path);
        var units = release.units().stream().collect(Collectors.toMap(AdminUnit::id, Function.identity()));
        var ds = new PGSimpleDataSource();
        ds.setURL(System.getenv("ATLAS_TEST_LANDMARK_JDBC_URL"));
        ds.setUser(System.getenv().getOrDefault("ATLAS_DB_USER", "atlas"));
        ds.setPassword(System.getenv().getOrDefault("ATLAS_DB_PASSWORD", ""));
        try (var connection = ds.getConnection()) {
            connection.setReadOnly(true);
            try (var statement = connection.createStatement();
                    var facts = statement.executeQuery("SELECT payload FROM w_at.wonder_features");
                    PreparedStatement location = connection.prepareStatement("""
                            WITH p AS (SELECT ST_Transform(ST_SetSRID(ST_MakePoint(?, ?), 4326), 3035) AS geom)
                            SELECT ST_X(p.geom), ST_Y(p.geom),
                                   EXISTS (SELECT 1 FROM w_at.country_area_sub a
                                           WHERE a.iso = 'AT' AND ST_Covers(a.geom, p.geom)),
                                   EXISTS (SELECT 1 FROM w_at.admin_unit a
                                           WHERE a.iso = 'AT' AND a.level = 'municipality' AND a.id = ?
                                             AND ST_Covers(a.geom, p.geom))
                            FROM p
                            """)) {
                assertTrue(facts.next(), "The facts database has no published wonders");
                assertEquals(Files.readString(path.resolve(WonderFeature.FILE)), facts.getString(1),
                        "The facts database must correspond to the release being checked");
                var curated = curated();
                var grid = HexGrid.eu3035();
                for (InventoryRow row : inventory()) {
                    Curated entry = curated.get(row.id());
                    String municipalityId = "AT:gem:2026:" + row.gkz();
                    AdminUnit unit = units.get(municipalityId);
                    assertNotNull(unit, municipalityId + " is absent from the release");
                    assertEquals(row.municipality(), unit.name(), row.id());

                    location.setDouble(1, entry.lon());
                    location.setDouble(2, entry.lat());
                    location.setString(3, municipalityId);
                    try (var result = location.executeQuery()) {
                        assertTrue(result.next(), row.id());
                        assertTrue(result.getBoolean(3), row.id() + " lies outside Austria");
                        assertTrue(result.getBoolean(4), row.id() + " lies outside " + row.municipality());
                        assertTrue(release.indexOf(grid.hexAt(result.getDouble(1), result.getDouble(2))).isPresent(),
                                row.id() + " lies outside the release grid");
                    }
                }
            }
        }
    }

    private static void assertSurveyHeight(InventoryRow row, JsonNode claims) {
        Matcher survey = match(SURVEY_LINK, row.elevation());
        JsonNode statement = claims.path("P2044").valueStream()
                .filter(s -> survey.group(3).equals(s.path("id").asString()))
                .findFirst().orElseThrow(() -> new AssertionError(row.id() + " P2044 statement absent"));
        assertFalse("deprecated".equals(statement.path("rank").asString()), row.id());
        JsonNode quantity = claimValue(statement);
        assertEquals("http://www.wikidata.org/entity/Q11573", quantity.path("unit").asString(), row.id());
        assertEquals(0, new BigDecimal(survey.group(1)).compareTo(new BigDecimal(quantity.path("amount").asString())),
                row.id() + " differs from P2044");
        String link = survey.group(4);
        Matcher item = OFFICIAL_MAP_ITEM.matcher(link);
        boolean statedIn = item.matches();
        String property = statedIn ? "P248" : "P854";
        String value = statedIn ? item.group(1) : link;
        assertTrue(statement.path("references").valueStream()
                .flatMap(r -> r.path("snaks").path(property).valueStream())
                .map(snak -> snak.path("datavalue").path("value"))
                .map(v -> statedIn ? v.path("id").asString() : v.asString())
                .anyMatch(value::equals), row.id() + " survey reference is absent from P2044");
    }

    private static JsonNode claimValue(JsonNode statement) {
        return statement.path("mainsnak").path("datavalue").path("value");
    }

    private static String label(JsonNode entity, String language) {
        JsonNode labels = entity.path("labels");
        return labels.optional(language).orElseGet(() -> labels.path("mul")).path("value").asString();
    }

    private static JsonNode readJson(Path path) throws IOException {
        return Mappers.JSON.readTree(Files.readString(path));
    }

    private static Map<String, Curated> curated() throws IOException {
        Curated[] entries = Mappers.YAML_STRICT.readValue(Files.readString(ROOT.resolve("curation/wonders.yaml")),
                Curated[].class);
        return Arrays.stream(entries).collect(Collectors.toMap(Curated::id, Function.identity()));
    }

    private static List<InventoryRow> inventory() throws IOException {
        try (var lines = Files.lines(ROOT.resolve("docs/landmark-curation.md"))) {
            return lines.filter(l -> l.startsWith("| `")).map(InventoryRow::parse).toList();
        }
    }

    private static Matcher match(Pattern pattern, String value) {
        Matcher matcher = pattern.matcher(value);
        assertTrue(matcher.matches(), () -> "Invalid curation inventory field " + value);
        return matcher;
    }

    private record InventoryRow(String id, String name, String group, String kind, int tier, double lon, double lat,
            String municipality, String gkz, String qid, String revision, String elevation) {
        private static InventoryRow parse(String line) {
            String[] cells = line.substring(2, line.length() - 2).split(" \\| ", -1);
            assertEquals(10, cells.length, line);
            Matcher municipality = match(MUNICIPALITY, cells[7]);
            Matcher source = match(COORDINATE_LINK, cells[8]);
            return new InventoryRow(cells[0].replace("`", ""), cells[1], cells[2], cells[3],
                    Integer.parseInt(cells[4]), Double.parseDouble(cells[5]), Double.parseDouble(cells[6]),
                    municipality.group(1), municipality.group(2), source.group(1), source.group(2), cells[9]);
        }
    }
}
