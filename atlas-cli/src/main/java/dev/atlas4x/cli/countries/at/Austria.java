package dev.atlas4x.cli.countries.at;

import static dev.atlas4x.cli.reconcile.FactInputs.union;

import dev.atlas4x.cli.common.InputLineage.Input;
import dev.atlas4x.cli.stage.SourceReport;
import dev.atlas4x.cli.reconcile.Allocations.UnitAllocation;
import dev.atlas4x.cli.reconcile.FactInputs;
import dev.atlas4x.cli.reconcile.TileIndex;
import dev.atlas4x.cli.stage.StageContext;
import dev.atlas4x.cli.stage.sources.GdpStager;
import dev.atlas4x.cli.world.World;
import dev.atlas4x.cli.facts.MetricCatalog.MetricDef;
import dev.atlas4x.cli.facts.MetricCatalog.LensDef;
import dev.atlas4x.cli.facts.LabourMetrics;
import dev.atlas4x.cli.facts.VisitorMetrics;
import dev.atlas4x.cli.release.UnescoFeature;
import dev.atlas4x.cli.release.WonderFeature;
import dev.atlas4x.cli.country.CountryModule;
import dev.atlas4x.cli.country.MunicipalProfile;
import dev.atlas4x.cli.reconcile.ReconcileContext;
import dev.atlas4x.cli.stage.SourceStager;
import dev.atlas4x.cli.stage.Db;
import dev.atlas4x.cli.rules.YieldRule;
import java.io.IOException;
import java.nio.file.Path;
import java.sql.SQLException;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.stream.Stream;
import java.util.Optional;

/** National boundary and facts adapter. */
public final class Austria implements CountryModule {
    private static final String REGISTER = "statat-municipality-register-2026";
    private static final String REGISTER_SCHEMA = StageContext.schemaFor(REGISTER);
    private static final String POPULATION = "statat-population-2026";

    @Override
    public String iso() {
        return "AT";
    }

    @Override
    public String boundarySource() {
        return "bev-boundaries";
    }

    @Override
    public boolean reportsMetric(String id) {
        return YieldRule.UNESCO_COUNT.equals(id) || CountryModule.super.reportsMetric(id);
    }

    @Override
    public boolean usesJointTourismReport(String municipalityId) {
        return TourismStager.OBERTAUERN_GKZ.stream().anyMatch(code -> municipalityId.equals("AT:gem:2026:" + code));
    }

    @Override
    public Map<String, Map<String, String>> municipalYieldInputGaps(Db db, String schema) throws SQLException {
        return TourismFacts.municipalInputGaps(db, schema);
    }

    @Override
    public List<SourceStager> stagers() {
        return List.of(new BevBoundariesStager(), new MunicipalityRegisterStager(), new AestMunicipalStager(),
                new AmsUnemploymentStager(), new NationalParksStager(), new Natura2000Stager(), new SpartacusStager(),
                new TourismStager(), new BdaMonumentsStager(), new WikidataHeritageStager(), new PopulationStager(),
                new AestStructureStager(), MunicipalPopulationWorkbook.BIRTHPLACE, MunicipalPopulationWorkbook.TREND);
    }

    @Override
    public void loadAdminUnits(ReconcileContext ctx) throws Exception {
        String status = ctx.world().reconcilesMunicipalityStatus() ? """
                CASE coalesce(r.status, '')
                    WHEN 'SR' THEN 'statutory-city'
                    WHEN 'ST' THEN 'town'
                    WHEN 'M' THEN 'market'
                    WHEN '' THEN CASE WHEN r.gkz IS NOT NULL THEN 'municipality' END
                END
                """ : "NULL";
        ctx.db().exec(ctx.sql("""
                INSERT INTO {s}.admin_unit
                SELECT 'AT:state:2026:' || state_code, 'AT', 'state', state_code, name, '{}', in_core,
                       'bev-boundaries', geom
                FROM stg_bev_boundaries.state;
                INSERT INTO {s}.admin_unit
                SELECT 'AT:nuts3:2024:' || r.nuts3, 'AT', 'nuts3', r.nuts3, min(r.nuts3_name), '{}', bool_or(m.in_core),
                       'statat-municipality-register-2026', ST_Multi(ST_Union(m.geom ORDER BY m.gkz))
                FROM stg_bev_boundaries.municipality m JOIN REG.municipality r USING (gkz)
                WHERE r.nuts3 IS NOT NULL
                GROUP BY r.nuts3;
                INSERT INTO {s}.admin_unit
                SELECT 'AT:bez:2026:' || d.district_code, 'AT', 'district', d.district_code, d.name,
                       ARRAY['AT:state:2026:' || d.state_code]
                         || coalesce((SELECT array_agg('AT:nuts3:2024:' || n.nuts3 ORDER BY n.nuts3)
                                      FROM REG.district_nuts3 n WHERE n.district_code = d.district_code), '{}'),
                       d.in_core, 'bev-boundaries', d.geom
                FROM stg_bev_boundaries.district d;
                INSERT INTO {s}.admin_unit
                SELECT 'AT:gem:2026:' || m.gkz, 'AT', 'municipality', m.gkz, coalesce(r.name, m.name),
                       ARRAY['AT:bez:2026:' || m.district_code]
                         || CASE WHEN r.nuts3 IS NULL THEN '{}'::text[] ELSE ARRAY['AT:nuts3:2024:' || r.nuts3] END,
                       m.in_core, 'bev-boundaries', m.geom, MUNICIPALITY_STATUS
                FROM stg_bev_boundaries.municipality m LEFT JOIN REG.municipality r
                    ON r.gkz = m.gkz AND r.kind = 'municipality';
                """.replace("REG", REGISTER_SCHEMA).replace("MUNICIPALITY_STATUS", status)));
    }

    @Override
    public List<String> adminSources() {
        return List.of(REGISTER);
    }

    @Override
    public void checkAdminUnits(ReconcileContext ctx) throws Exception {
        var unmatched = ctx.db().query(ctx.sql("""
                SELECT u.code AS gkz FROM {s}.admin_unit u
                WHERE u.iso = 'AT' AND u.level = 'municipality'
                    AND ((? AND u.status IS NULL) OR NOT EXISTS (
                        SELECT 1 FROM REG.municipality r WHERE r.gkz = u.code AND r.nuts3 IS NOT NULL))
                ORDER BY u.code
                """.replace("REG", REGISTER_SCHEMA)), ctx.world().reconcilesMunicipalityStatus());
        if (!unmatched.isEmpty()) {
            throw new IllegalStateException("BEV municipality codes without a register status or NUTS-3 region: " + unmatched);
        }
        if (ctx.world().reconcilesMunicipalityStatus()) {
            ctx.check("austrianMunicipalityStatus", ctx.db().query(ctx.sql("""
                    SELECT status, count(*) AS n FROM {s}.admin_unit
                    WHERE iso = 'AT' AND level = 'municipality' AND in_core GROUP BY status ORDER BY status
                    """)));
        }
        if (ctx.world().input("bev-boundaries", "national").isPresent()) {
            List<Map<String, Object>> missing = ctx.db().query(ctx.sql("""
                    SELECT r.gkz FROM REG.municipality r WHERE r.kind = 'municipality'
                    AND NOT EXISTS (SELECT 1 FROM {s}.admin_unit u
                        WHERE u.id = 'AT:gem:2026:' || r.gkz AND u.in_core)
                    ORDER BY r.gkz
                    """.replace("REG", REGISTER_SCHEMA)));
            if (!missing.isEmpty()) {
                throw new IllegalStateException("National BEV extent misses register municipalities: " + missing);
            }
        }
    }

    @Override
    public Optional<Population> population() {
        return Optional.of(new Population(POPULATION, "2026-01-01", """
                SELECT 'AT:gem:2026:' || gkz AS id, population
                FROM stg_statat_population_2026.municipality_population WHERE year = 2026
                """));
    }

    @Override
    public Optional<Gdp> gdp() {
        return Optional.of(new Gdp(GdpStager.SOURCE, "AT:nuts3:2024:", """
                SELECT DISTINCT ON (geo) geo, year, value FROM stg_eurostat_gdp_nuts3.gdp_nuts3
                WHERE unit = 'MIO_EUR' AND value IS NOT NULL AND geo LIKE 'AT%'
                ORDER BY geo, year DESC
                """, """
                SELECT 'AT:gem:2026:' || gkz AS id, nuts3 AS geo, population_2026 AS population
                FROM stg_statat_municipality_register_2026.municipality
                WHERE kind = 'municipality' AND nuts3 IS NOT NULL ORDER BY gkz
                """, AestMunicipalStager.SOURCE, """
                SELECT 'AT:gem:2026:' || gkz AS id, workers
                FROM stg_statat_aest_municipal.municipality WHERE workers > 0 ORDER BY gkz
                """));
    }

    @Override
    public List<String> gdpStageSources() {
        return List.of(boundarySource(), REGISTER);
    }

    @Override
    public void checkStagedGdp(StageContext ctx, SourceReport report) throws Exception {
        String reg = REGISTER_SCHEMA;
        String bev = StageContext.schemaFor(boundarySource());
        if (ctx.hasUpstreamTable(REGISTER, "municipality") && ctx.hasUpstreamTable(boundarySource(), "municipality")) {
            var missing = ctx.db().query("SELECT DISTINCT r.nuts3 FROM " + bev + ".municipality b JOIN "
                    + reg + ".municipality r USING (gkz) WHERE b.in_core AND r.nuts3 NOT IN (SELECT geo FROM " + report.schema()
                    + ".gdp_nuts3 WHERE unit = 'MIO_EUR' AND value IS NOT NULL) ORDER BY 1");
            report.check("fixtureNuts3WithoutGdp", missing);
            if (ctx.world().input(boundarySource(), "national").isPresent() && !missing.isEmpty()) {
                throw new IllegalStateException("Missing national GDP observations: " + missing);
            }
        }
    }

    @Override
    public List<String> factSources(World world, World stagingWorld) {
        var optional = List.of(AestMunicipalStager.SOURCE, AmsUnemploymentStager.SOURCE, NationalParksStager.SOURCE,
                Natura2000Stager.SOURCE, SpartacusStager.SOURCE, TourismStager.SOURCE, BdaMonumentsStager.SOURCE,
                WikidataHeritageStager.SOURCE, AestStructureStager.SOURCE,
                MunicipalPopulationWorkbook.BIRTHPLACE.source(), MunicipalStructure.TREND_SOURCE);
        var sources = new ArrayList<>(stagingWorld.inputsOrEmpty().stream().map(World.Input::source)
                .filter(optional::contains).distinct().toList());
        if (sources.contains(BdaMonumentsStager.SOURCE) && !sources.contains(WikidataHeritageStager.SOURCE)) {
            throw new IllegalStateException("World " + stagingWorld.id() + " requires both " + BdaMonumentsStager.SOURCE
                    + " and " + WikidataHeritageStager.SOURCE + " for monument reconciliation");
        }
        if (WonderFacts.enabled(world)) {
            boolean unesco = stagingWorld.input(WikidataHeritageStager.SOURCE, "sparql").stream()
                    .flatMap(input -> input.itemsOrEmpty().stream())
                    .anyMatch(item -> WikidataHeritageStager.UNESCO_FILE.equals(item.file()));
            if (!sources.contains(NationalParksStager.SOURCE) || !unesco) {
                throw new IllegalStateException("World " + stagingWorld.id() + " must declare "
                        + NationalParksStager.SOURCE + " and " + WikidataHeritageStager.SOURCE + "/"
                        + WikidataHeritageStager.UNESCO_FILE + " staging inputs for wonders");
            }
            sources.add(WonderFacts.WIKIDATA);
        }
        return sources;
    }

    @Override
    public List<String> rasterSources() {
        return List.of(SpartacusStager.SOURCE);
    }

    @Override
    public void reconcile(ReconcileContext ctx, TileIndex tiles, Map<String, UnitAllocation> population,
            Set<String> staged, Steps steps) throws Exception {
        boolean aest = staged.contains(AestMunicipalStager.SOURCE);
        boolean ams = staged.contains(AmsUnemploymentStager.SOURCE);
        if (aest || ams) {
            steps.run("labour and education", () -> LabourAllocations.run(ctx, population, aest, ams));
        }
        if (staged.contains(MunicipalStructure.TREND_SOURCE)) {
            steps.run("municipal structure", () -> MunicipalStructure.reconcile(ctx));
        }
        boolean parks = staged.contains(NationalParksStager.SOURCE);
        boolean natura = staged.contains(Natura2000Stager.SOURCE);
        boolean climate = staged.contains(SpartacusStager.SOURCE);
        if (parks || natura || climate) {
            steps.run("protected areas and climate", () -> EnvironmentalFacts.run(ctx, parks, natura, climate));
        }
        if (staged.contains(TourismStager.SOURCE)) {
            steps.run("tourism", () -> TourismFacts.run(ctx));
        }
        if (staged.contains(WikidataHeritageStager.SOURCE)) {
            steps.run("UNESCO", () -> HeritageFacts.unesco(ctx, tiles));
        }
        if (staged.contains(BdaMonumentsStager.SOURCE)) {
            steps.run("listed monuments", () -> HeritageFacts.monuments(ctx, tiles));
        }
        if (WonderFacts.enabled(ctx.world())) {
            steps.run("wonders", () -> WonderFacts.run(ctx, tiles));
        }
    }

    @Override
    public boolean supportsWonders() {
        return true;
    }

    @Override
    public boolean hasDistricts() {
        return true;
    }

    @Override
    public List<Input> curatedInputPins(Path root, List<Input> consumed) throws IOException {
        if (consumed.stream().noneMatch(input -> CuratedWikidata.SOURCE.equals(input.source())
                && CuratedWikidata.ASSET.equals(input.asset()))) {
            return List.of();
        }
        return CuratedWikidata.load(root).stream().map(CuratedWikidata.Curated::input).toList();
    }

    @Override
    public void contributeLineage(FactInputs inputs, World world) {
        MunicipalStructure.contributeLineage(inputs);
        var register = inputs.source(REGISTER);
        var ghslPop = inputs.asset("ghsl", "pop");
        var nres = inputs.asset("ghsl", "built-s-nres");
        var dem = inputs.source("copernicus-dem-glo30");
        var osm = inputs.source("osm");
        var shares = inputs.forLayer("tiles/country-shares.json");
        var municipalityBorders = inputs.municipalityBorders(world);
        var population = inputs.source(POPULATION);
        for (var model : AustrianLabourMetrics.METRICS) {
            String id = model.id();
            var source = inputs.source(model.sources().getFirst());
            if (source.isEmpty()) {
                continue;
            }
            var stats = AmsUnemploymentStager.SOURCE.equals(model.sources().getFirst())
                    || LabourMetrics.AEST_RATE.equals(id) ? source : inputs.asset(AestMunicipalStager.SOURCE, "ogd-csv");
            var tileWeights = LabourMetrics.WORKERS.equals(id) || LabourMetrics.DENSITY.equals(id)
                    ? union(ghslPop, nres) : ghslPop;
            inputs.metric(union(stats, register, tileWeights, shares), id);
            var admin = LabourMetrics.DENSITY.equals(id) ? union(stats, register, municipalityBorders)
                    : union(stats, register);
            inputs.layer(admin, "explorer/municipality/" + id + ".json", "explorer/district/" + id + ".json");
        }
        for (var model : AustrianEnvironmentMetrics.METRICS) {
            var input = inputs.source(model.sources().getFirst());
            if (!input.isEmpty()) {
                var geometries = inputs.source(boundarySource());
                inputs.metric(union(input, geometries), model.id());
                inputs.layer(union(input, geometries), "explorer/municipality/" + model.id() + ".json");
            }
        }
        var bev = inputs.source(boundarySource());
        var heritage = inputs.source(WikidataHeritageStager.SOURCE);
        if (!heritage.isEmpty()) {
            inputs.layer(union(bev, heritage.stream().filter(e -> e.file().equals(WikidataHeritageStager.UNESCO_FILE)).toList()),
                    UnescoFeature.FILE);
        }
        if (WonderFacts.enabled(world)) {
            var summits = inputs.source(WonderFacts.WIKIDATA).stream()
                    .filter(e -> e.file().equals(world.stagingWorldId() + "-mountains.json")).toList();
            inputs.layer(union(bev, dem, osm, inputs.source(NationalParksStager.SOURCE), summits,
                    heritage.stream().filter(e -> e.file().equals(WikidataHeritageStager.UNESCO_FILE)).toList()),
                    WonderFeature.FILE);
        }
        var monuments = inputs.source(BdaMonumentsStager.SOURCE);
        if (!monuments.isEmpty()) {
            inputs.metric(union(bev, monuments, heritage.stream()
                    .filter(e -> e.file().equals(WikidataHeritageStager.HERIS_FILE)).toList()), VisitorMetrics.MONUMENTS);
            inputs.layer(union(bev, monuments), "explorer/municipality/" + VisitorMetrics.MONUMENTS + ".json");
        }
        for (var season : TourismStager.SEASONS) {
            var report = inputs.asset(TourismStager.SOURCE, season.asset());
            if (!report.isEmpty()) {
                var built = inputs.asset("ghsl", "built-s");
                inputs.metric(union(report, bev, built, osm), season.nights());
                inputs.metric(union(report, bev, built, osm, population), season.intensity());
                inputs.layer(report, "explorer/municipality/" + season.nights() + ".json");
                inputs.layer(union(report, population), "explorer/municipality/" + season.intensity() + ".json");
            }
        }
    }

    @Override
    public List<MetricDef> metrics() {
        return Stream.of(AustrianLabourMetrics.METRICS, AustrianEnvironmentMetrics.METRICS, AustrianVisitorMetrics.METRICS)
                .flatMap(List::stream).toList();
    }

    @Override
    public List<LensDef> lenses() {
        return Stream.of(AustrianLabourMetrics.LENSES, AustrianEnvironmentMetrics.LENSES, AustrianVisitorMetrics.LENSES)
                .flatMap(List::stream).toList();
    }

    @Override
    public Optional<MunicipalProfile> municipalProfile() {
        return Optional.of(MunicipalStructure.PROFILE);
    }

    @Override
    public List<MunicipalMetric> municipalMetrics() {
        var environment = AustrianEnvironmentMetrics.METRICS.stream()
                .map(m -> new MunicipalMetric(m.id(), "environment_unit_metric",
                        "share".equals(m.unit()) ? "share" : "area-mean", false));
        var tourism = AustrianVisitorMetrics.METRICS.stream().filter(m -> m.id().startsWith("tourism."))
                .map(m -> new MunicipalMetric(m.id(), "tourism_unit_metric", "observation", "nights".equals(m.unit())));
        return Stream.concat(Stream.concat(environment, tourism),
                Stream.of(new MunicipalMetric(VisitorMetrics.MONUMENTS, "heritage_unit_metric", "observation", false)))
                .toList();
    }
}
