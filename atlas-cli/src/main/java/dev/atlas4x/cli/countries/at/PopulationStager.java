package dev.atlas4x.cli.countries.at;

import dev.atlas4x.cli.stage.CsvLoader;
import dev.atlas4x.cli.stage.SourceReport;
import dev.atlas4x.cli.stage.SourceStager;
import dev.atlas4x.cli.stage.StageContext;
import dev.atlas4x.cli.world.World;
import java.io.BufferedReader;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * Statistik Austria OGD population 1 Jan 2026 by municipality, sex and single year of age (semicolon CSV plus
 * code lists). The national file is loaded as is ({@code population_raw}); {@code population} decodes the codes;
 * {@code municipality_population} sums the disjoint sex × age partition per GKZ. Code GRGEMAKT-0
 * ("not classifiable") is kept in the detail but has no GKZ.
 */
public final class PopulationStager implements SourceStager {

    static final String PREFIX = "OGD_bevstandjbab2002_BevStand_2026";

    @Override
    public String source() {
        return "statat-population-2026";
    }

    @Override
    public List<String> upstreamSources(World world) {
        return List.of("bev-boundaries", "statat-municipality-register-2026");
    }

    @Override
    public void stage(StageContext ctx, SourceReport report) throws Exception {
        String s = report.schema();
        Path main = ctx.rawFile(source(), "ogd-csv", PREFIX + ".csv");
        long rows = CsvLoader.load(ctx.db(), main, StandardCharsets.UTF_8, ';', s, "population_raw");
        report.check("rawRows", rows);
        Map<String, String> codeLists = new LinkedHashMap<>();
        codeLists.put("_C-A10-0", "code_year");
        codeLists.put("_C-C11-0", "code_sex");
        codeLists.put("_C-GRGEMAKT-0", "code_municipality");
        codeLists.put("_C-GALTEJ112-0", "code_age");
        codeLists.put("_HEADER", "code_dimension");
        for (Map.Entry<String, String> e : codeLists.entrySet()) {
            CsvLoader.load(ctx.db(), ctx.rawFile(source(), "ogd-csv", PREFIX + e.getKey() + ".csv"),
                    StandardCharsets.UTF_8, ';', s, e.getValue());
        }
        ctx.db().exec("""
                CREATE TABLE %1$s.population AS
                SELECT CASE WHEN p.c_grgemakt_0 ~ '^GRGEMAKT-[0-9]{5}$' THEN substr(p.c_grgemakt_0, 10) END AS gkz,
                       p.c_grgemakt_0 AS municipality_code,
                       y.name::int AS year,
                       CASE p.c_c11_0 WHEN 'C11-1' THEN 'm' WHEN 'C11-2' THEN 'f' END AS sex,
                       p.c_galtej112_0 AS age_code,
                       a.name AS age_label,
                       nullif(regexp_replace(a.name, '[^0-9].*$', ''), '')::int AS age_years,
                       p.f_isis_1::int AS persons
                FROM %1$s.population_raw p
                LEFT JOIN %1$s.code_year y ON y.code = p.c_a10_0
                LEFT JOIN %1$s.code_age a ON a.code = p.c_galtej112_0;
                CREATE INDEX ON %1$s.population (gkz);
                DROP TABLE %1$s.population_raw;
                """.formatted(s));
        municipalityTables(ctx.db(), s);
        report.check("undecodedRows", ctx.db().count("SELECT count(*) FROM " + s
                + ".population WHERE sex IS NULL OR year IS NULL OR age_label IS NULL"));
        report.check("unclassifiablePersons", ctx.db().count("SELECT coalesce(sum(persons), 0) FROM " + s
                + ".population WHERE gkz IS NULL"));
        report.check("nationalTotal", ctx.db().count("SELECT sum(persons) FROM " + s + ".population"));
        // Vienna counts once: Σ municipality_population (with 90001, without districts) = Σ classifiable persons
        report.check("municipalTotalEqualsNational", ctx.db().scalar("SELECT (SELECT sum(population) FROM " + s
                + ".municipality_population) = (SELECT sum(persons) FROM " + s + ".population WHERE gkz IS NOT NULL)"));

        String reg = StageContext.schemaFor("statat-municipality-register-2026");
        if (ctx.hasUpstreamTable("statat-municipality-register-2026", "municipality")) {
            // municipalities (Vienna as 90001, materialised from its districts) and the districts separately
            report.check("registerPopulationMismatches", ctx.db().query("SELECT p.gkz, p.population, r.population_2026 "
                    + "FROM (SELECT * FROM " + s + ".municipality_population WHERE year = 2026) p FULL JOIN (SELECT * FROM "
                    + reg + ".municipality WHERE kind = 'municipality') r USING (gkz) "
                    + "WHERE p.population IS DISTINCT FROM r.population_2026 ORDER BY 1"));
            report.check("registerViennaDistrictMismatches", ctx.db().query("SELECT p.gkz, p.population, "
                    + "r.population_2026 FROM (SELECT * FROM " + s + ".vienna_district_population WHERE year = 2026) p "
                    + "FULL JOIN (SELECT * FROM " + reg + ".municipality WHERE kind = 'vienna_district') r USING (gkz) "
                    + "WHERE p.population IS DISTINCT FROM r.population_2026 ORDER BY 1"));
            report.check("vienna90001EqualsDistrictSum", ctx.db().scalar("SELECT (SELECT population_2026 FROM " + reg
                    + ".municipality WHERE gkz = '90001') = (SELECT sum(population) FROM " + s
                    + ".vienna_district_population WHERE year = 2026)"));
        } else {
            report.warn("register not staged: population cross-check skipped");
        }
        fixtureCheck(ctx, report, s, main);
    }

    /** Vienna as a whole: the register and boundary key of the city (the OGD file has its 23 districts only). */
    static final String VIENNA = "90001";

    /**
     * From {@code population} (decoded detail with {@code gkz}) and {@code code_municipality}:
     * <ul>
     *   <li>{@code vienna_district_population}: Vienna's 23 districts (GKZ 90101–92399) per year, as published;</li>
     *   <li>{@code municipality_population}: one row per municipality and year, with Vienna materialised as
     *       municipality {@value #VIENNA} = Σ of its districts (the key the register and the BEV boundaries use for
     *       the city); the districts themselves are not in this table, so Vienna counts exactly once in any sum over
     *       it. {@code source_gkz} is the lineage: the GKZ of the published rows summed into the row (the 23 district
     *       GKZ for Vienna, the municipality's own GKZ otherwise).</li>
     * </ul>
     */
    static void municipalityTables(dev.atlas4x.cli.stage.Db db, String s) throws Exception {
        db.exec("""
                CREATE TABLE %1$s.municipality_population_detail AS
                SELECT p.gkz, regexp_replace(m.name, '\\s*<[0-9]+>$', '') AS name, p.year,
                       sum(p.persons)::int AS population,
                       sum(p.persons) FILTER (WHERE p.sex = 'm')::int AS male,
                       sum(p.persons) FILTER (WHERE p.sex = 'f')::int AS female
                FROM %1$s.population p
                LEFT JOIN %1$s.code_municipality m ON m.code = p.municipality_code
                WHERE p.gkz IS NOT NULL
                GROUP BY p.gkz, m.name, p.year;
                CREATE TABLE %1$s.vienna_district_population AS
                SELECT gkz, name, year, population, male, female FROM %1$s.municipality_population_detail
                WHERE gkz::int BETWEEN 90101 AND 92399 ORDER BY gkz, year;
                ALTER TABLE %1$s.vienna_district_population ADD PRIMARY KEY (gkz, year);
                CREATE TABLE %1$s.municipality_population AS
                SELECT gkz, name, year, population, male, female, ARRAY[gkz] AS source_gkz
                FROM %1$s.municipality_population_detail
                WHERE gkz::int NOT BETWEEN 90101 AND 92399 AND gkz <> '%2$s'
                UNION ALL
                SELECT '%2$s', 'Wien', year, sum(population)::int, sum(male)::int, sum(female)::int,
                       array_agg(gkz ORDER BY gkz)
                FROM %1$s.vienna_district_population GROUP BY year
                ORDER BY 1, 3;
                ALTER TABLE %1$s.municipality_population ADD PRIMARY KEY (gkz, year);
                DROP TABLE %1$s.municipality_population_detail;
                """.formatted(s, VIENNA));
    }

    /** AT municipalities in the fixture: staged sum vs an independent sum streamed from the raw CSV. */
    static void fixtureCheck(StageContext ctx, SourceReport report, String s, Path csv) throws Exception {
        String bev = StageContext.schemaFor("bev-boundaries");
        if (!ctx.hasUpstreamTable("bev-boundaries", "municipality")) {
            report.warn("bev-boundaries not staged: fixture population check skipped");
            return;
        }
        report.check("boundaryMunicipalitiesWithoutPopulation", ctx.db().query("SELECT b.gkz, b.name FROM " + bev
                + ".municipality b LEFT JOIN " + s + ".municipality_population p USING (gkz) WHERE p.gkz IS NULL"));
        for (String scope : List.of("core", "staging")) {
            String where = scope.equals("core") ? " WHERE b.in_core" : "";
            List<Map<String, Object>> ids = ctx.db().query("SELECT gkz FROM " + bev + ".municipality b" + where);
            Set<String> gkz = new HashSet<>();
            ids.forEach(r -> gkz.add((String) r.get("gkz")));
            long staged = ctx.db().count("SELECT coalesce(sum(p.population), 0) FROM " + bev + ".municipality b JOIN " + s
                    + ".municipality_population p USING (gkz)" + where);
            long source = sumFromCsv(csv, gkz);
            Map<String, Object> c = new LinkedHashMap<>();
            c.put("municipalities", gkz.size());
            c.put("stagedPopulation", staged);
            c.put("sourceCsvPopulation", source);
            c.put("equal", staged == source);
            report.check("fixtureAt_" + scope, c);
            if (staged != source) {
                report.warn("AT population sum differs for " + scope + ": staged " + staged + " vs CSV " + source);
            }
        }
    }

    static long sumFromCsv(Path csv, Set<String> gkz) throws IOException {
        long sum = 0;
        boolean vienna = gkz.contains(VIENNA);
        try (BufferedReader r = Files.newBufferedReader(csv, StandardCharsets.UTF_8)) {
            String header = r.readLine();
            if (header == null || !header.contains("C-GRGEMAKT-0")) {
                throw new IOException("Unexpected header in " + csv);
            }
            String line;
            while ((line = r.readLine()) != null) {
                String[] f = line.split(";", -1);
                if (f.length < 5 || !f[2].startsWith("GRGEMAKT-")) {
                    continue;
                }
                String code = f[2].substring(9);
                boolean district = code.length() == 5 && code.compareTo("90101") >= 0 && code.compareTo("92399") <= 0;
                // The published detail contains Vienna's districts. Ignore any city roll-up in a raw extract.
                if (!code.equals(VIENNA) && (gkz.contains(code) || (vienna && district))) {
                    sum += Long.parseLong(f[4].trim());
                }
            }
        }
        return sum;
    }
}
