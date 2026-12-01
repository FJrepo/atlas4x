package dev.atlas4x.cli.countries.at;

import static org.junit.jupiter.api.Assertions.assertEquals;

import dev.atlas4x.cli.stage.Db;
import dev.atlas4x.cli.world.RegistryAndWorldTest;
import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.Connection;
import java.util.ArrayList;
import java.util.List;
import java.util.Set;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.Assumptions;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.postgresql.ds.PGSimpleDataSource;

/**
 * Vienna (a former blocker): the OGD population file has Vienna's 23 districts (GKZ 90101–92301) but no row for the
 * city, while the register and the BEV boundaries key Vienna as municipality 90001. A synthetic population table in a
 * scratch schema of this worktree's database runs {@link PopulationStager#municipalityTables}: 90001 is materialised
 * from the districts with their lineage, and Vienna counts exactly once in the municipal and the national total.
 * Skipped unless ATLAS_JDBC_URL is set and the database is reachable.
 */
class ViennaPopulationTest {

    static final String SCHEMA = "stg_vienna_test";
    static Db db;

    @BeforeEach
    void connect() throws Exception {
        if (db != null) {
            return;
        }
        String url = System.getenv("ATLAS_JDBC_URL");
        Assumptions.assumeTrue(url != null && !url.isBlank(), "ATLAS_JDBC_URL not set: run source <(scripts/worktree-env.sh)");
        PGSimpleDataSource ds = new PGSimpleDataSource();
        ds.setURL(url);
        ds.setUser(env("ATLAS_DB_USER", dotEnv("POSTGRES_USER", "atlas")));
        ds.setPassword(env("ATLAS_DB_PASSWORD", dotEnv("POSTGRES_PASSWORD", "")));
        try (Connection c = ds.getConnection()) {
            Assumptions.assumeTrue(c.isValid(5), "database not reachable");
        } catch (java.sql.SQLException e) {
            Assumptions.abort("database not reachable: " + e.getMessage());
        }
        db = new Db(ds);
    }

    @AfterAll
    static void dropSchema() throws Exception {
        if (db != null) {
            db.exec("DROP SCHEMA IF EXISTS " + SCHEMA + " CASCADE");
        }
    }

    @Test
    void viennaIsMaterialisedFromItsDistrictsAndCountsOnce() throws Exception {
        db.exec("DROP SCHEMA IF EXISTS " + SCHEMA + " CASCADE; CREATE SCHEMA " + SCHEMA);
        db.exec("CREATE TABLE " + SCHEMA + ".population (gkz text, municipality_code text, year int, sex text, "
                + "persons int); CREATE TABLE " + SCHEMA + ".code_municipality (code text, name text)");
        StringBuilder rows = new StringBuilder();
        long districts = 0;
        for (int d = 1; d <= 23; d++) {
            String gkz = String.format("9%02d01", d);
            int m = 1000 * d;
            int f = 1000 * d + 7;
            districts += m + f;
            rows.append(String.format(",('%1$s', 'GRGEMAKT-%1$s', 2026, 'm', %2$d), ('%1$s', 'GRGEMAKT-%1$s', 2026, 'f', %3$d)",
                    gkz, m, f));
            db.update("INSERT INTO " + SCHEMA + ".code_municipality VALUES (?, ?)", "GRGEMAKT-" + gkz,
                    "Wien " + d + ". <" + gkz + ">");
        }
        // a normal municipality (Bregenz) and an unclassifiable row (no GKZ) that is in no municipality
        rows.append(",('80207', 'GRGEMAKT-80207', 2026, 'm', 15000), ('80207', 'GRGEMAKT-80207', 2026, 'f', 15500)");
        rows.append(",(NULL, 'GRGEMAKT-0', 2026, 'm', 3)");
        db.exec("INSERT INTO " + SCHEMA + ".population VALUES " + rows.substring(1));
        db.update("INSERT INTO " + SCHEMA + ".code_municipality VALUES ('GRGEMAKT-80207', 'Bregenz <80207>')");

        PopulationStager.municipalityTables(db, SCHEMA);

        // the city row: Σ of its districts, with their GKZ as lineage
        assertEquals(districts, db.count("SELECT population FROM " + SCHEMA + ".municipality_population WHERE gkz = '90001'"));
        assertEquals("Wien", db.scalar("SELECT name FROM " + SCHEMA + ".municipality_population WHERE gkz = '90001'"));
        List<String> lineage = new ArrayList<>();
        Object arr = db.scalar("SELECT source_gkz FROM " + SCHEMA + ".municipality_population WHERE gkz = '90001'");
        for (Object o : (List<?>) arr) {
            lineage.add((String) o);
        }
        assertEquals(23, lineage.size());
        assertEquals("90101", lineage.getFirst());
        assertEquals("92301", lineage.getLast());
        // the districts are kept separately, not as municipalities
        assertEquals(23L, db.count("SELECT count(*) FROM " + SCHEMA + ".vienna_district_population"));
        assertEquals(0L, db.count("SELECT count(*) FROM " + SCHEMA + ".municipality_population "
                + "WHERE gkz::int BETWEEN 90101 AND 92399"));
        assertEquals(List.of("80207"), db.scalar("SELECT source_gkz FROM " + SCHEMA
                + ".municipality_population WHERE gkz = '80207'"));
        // Vienna once in the municipal total, which is the national total of classifiable persons
        long municipal = db.count("SELECT sum(population) FROM " + SCHEMA + ".municipality_population");
        long national = db.count("SELECT sum(persons) FROM " + SCHEMA + ".population WHERE gkz IS NOT NULL");
        assertEquals(national, municipal);
        assertEquals(districts + 30500, municipal);
        assertEquals(1L, db.count("SELECT count(*) FROM " + SCHEMA + ".municipality_population WHERE gkz = '90001'"));
    }

    @Test
    void csvCrossCheckIncludesViennaDistrictsExactlyOnce(@TempDir Path tmp) throws Exception {
        Path csv = tmp.resolve("population.csv");
        Files.writeString(csv, """
                C-A10-0;C-C11-0;C-GRGEMAKT-0;C-GALTEJ112-0;F-ISIS-1
                A10-2026;C11-1;GRGEMAKT-90101;GALTEJ112-1;10
                A10-2026;C11-1;GRGEMAKT-92301;GALTEJ112-1;20
                A10-2026;C11-1;GRGEMAKT-90001;GALTEJ112-1;30
                A10-2026;C11-1;GRGEMAKT-80207;GALTEJ112-1;40
                """);

        assertEquals(70, PopulationStager.sumFromCsv(csv, Set.of("90001", "80207")));
        assertEquals(40, PopulationStager.sumFromCsv(csv, Set.of("80207")));
    }

    private static String env(String k, String def) {
        String v = System.getenv(k);
        return v == null || v.isBlank() ? def : v;
    }

    private static String dotEnv(String key, String def) {
        try {
            for (String line : Files.readAllLines(RegistryAndWorldTest.ROOT.resolve(".env"))) {
                if (line.startsWith(key + "=")) {
                    return line.substring(key.length() + 1).trim();
                }
            }
        } catch (java.io.IOException e) {
            return def;
        }
        return def;
    }
}
