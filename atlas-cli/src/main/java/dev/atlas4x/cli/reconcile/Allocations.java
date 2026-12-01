package dev.atlas4x.cli.reconcile;

import dev.atlas4x.cli.country.CountryModule;
import dev.atlas4x.cli.country.CountryModules;
import dev.atlas4x.cli.world.World;
import dev.atlas4x.core.stats.Allocation;
import dev.atlas4x.core.stats.TileState;
import java.io.StringReader;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.TreeMap;

/**
 * Extensive quantities: observation (as published, per source zone) → allocation (per fragment, with method and
 * weight) → tile value. Both source-zone totals and tile totals can be reconstructed from {@code allocation};
 * rows with {@code tile_idx IS NULL} hold the part of a zone outside the release tiles.
 *
 * <ul>
 *   <li>{@code pop.total}, full countries: municipal totals → fragments by GHSL population (fallback: area). The part of a
 *       municipality outside the release tiles is one remainder row; for the part outside the staged rasters its GHSL
 *       population is extrapolated with the municipality's mean GHSL density inside them.</li>
 *   <li>{@code pop.total}, fog countries: 2021 census grid (1 km), area-weighted over the land of the countries
 *       listed in each cell's {@code CNTR_ID}, keeping only the contributions on fog fragments.</li>
 *   <li>{@code gdp.total}: NUTS-3 GDP → municipalities by workplace employment when enabled → fragments by GHSL
 *       non-residential built-up area (fallback: population). Municipalities without workplace counts use the
 *       regional job-to-area ratio. Outside staged boundaries the area proxy is extrapolated from population.</li>
 *   <li>Missing GHSL coverage (NoData cells of a unit, {@code unit_raster.ghsl_missing_cells} &gt; 0, e.g. a GHSL tile
 *       that was not fetched) is never read as 0 weight: such a municipality's population is allocated by area
 *       (method {@code area-ghsl-gap}). The affected municipality uses that population allocation to distribute
 *       its GDP. The original single-stage GDP model falls back to population across the entire region.</li>
 * </ul>
 */
public final class Allocations {

    static final double CELL_AREA_M2 = 100 * 100;

    private Allocations() {
    }

    static void createTables(ReconcileContext ctx) throws Exception {
        ctx.db().exec(ctx.sql("""
                CREATE TABLE {s}.observation (metric_id text NOT NULL, zone_id text NOT NULL, value double precision,
                    status text, source text NOT NULL, period text, PRIMARY KEY (metric_id, zone_id));
                CREATE TABLE {s}.allocation (metric_id text NOT NULL, zone_id text NOT NULL, unit_id text NOT NULL,
                    tile_idx int, method text NOT NULL, weight double precision NOT NULL, value double precision);
                CREATE INDEX ON {s}.allocation (metric_id, tile_idx, unit_id);
                CREATE INDEX ON {s}.allocation (metric_id, zone_id);
                """));
    }

    // -------------------------------------------------------------------------------------------- population

    /** Per unit: allocated value per tile index, and the remainder outside the release tiles. */
    public record UnitAllocation(Map<Integer, Double> byTile, double remainder) {
    }

    static List<String> fullPopulationCountries(World world) {
        return CountryModules.full(world).stream().map(CountryModule::iso).toList();
    }

    static List<String> fogCountries(World world) {
        return countries(world, "fog");
    }

    private static List<String> countries(World world, String role) {
        return world.countries().stream().filter(c -> role.equals(c.role()) && c.boundarySource() != null)
                .map(World.Country::code).toList();
    }

    static Map<String, UnitAllocation> population(ReconcileContext ctx, int tileCount, String censusFootprints)
            throws Exception {
        Map<String, MunicipalPopulation> totals = new TreeMap<>();
        List<String> full = fullPopulationCountries(ctx.world());
        for (var country : CountryModules.full(ctx.world())) {
            var population = country.population().orElseThrow();
            for (var row : ctx.db().query(population.query())) {
                if (row.get("population") instanceof Number total) {
                    String id = (String) row.get("id");
                    if (totals.putIfAbsent(id, new MunicipalPopulation(total.doubleValue(), population)) != null) {
                        throw new IllegalStateException("Duplicate population total for " + id);
                    }
                }
            }
        }
        Map<String, UnitInfo> units = unitInfo(ctx, full);
        Map<String, List<Frag>> frags = fragments(ctx, full);
        List<String> missing = units.keySet().stream().filter(u -> frags.containsKey(u) && !totals.containsKey(u))
                .toList();
        if (!missing.isEmpty()) {
            throw new IllegalStateException("No population total for units with fragments: " + missing);
        }
        StringBuilder obs = new StringBuilder();
        StringBuilder alloc = new StringBuilder();
        Map<String, UnitAllocation> out = new TreeMap<>();
        int fallbacks = 0;
        int ghslGaps = 0;
        double sourceSum = 0;
        double inRelease = 0;
        for (Map.Entry<String, UnitInfo> e : units.entrySet()) {
            String unit = e.getKey();
            UnitInfo u = e.getValue();
            MunicipalPopulation observation = totals.get(unit);
            if (observation == null) {
                continue; // a staged unit without population and without fragments (outside the release)
            }
            double total = observation.total();
            List<Frag> fs = frags.getOrDefault(unit, List.of());
            double[] w = new double[fs.size() + 1];
            double[] fb = new double[fs.size() + 1];
            double fragArea = 0;
            for (int i = 0; i < fs.size(); i++) {
                w[i] = fs.get(i).popWeight();
                fb[i] = fs.get(i).area();
                fragArea += fs.get(i).area();
            }
            w[fs.size()] = u.popOutsideRelease() + u.popDensity() * u.areaOutsideRaster();
            fb[fs.size()] = Math.max(0, u.area() - fragArea);
            boolean gap = u.ghslMissingCells() > 0;
            if (gap) {
                java.util.Arrays.fill(w, 0); // missing GHSL coverage: the weights are incomplete, use the area
                ghslGaps++;
            }
            Allocation.Result r = Allocation.allocate(total, w, fb);
            if (!r.ok()) {
                throw new IllegalStateException("Cannot allocate the population of " + unit);
            }
            String method = gap ? "area-ghsl-gap" : r.usedFallback() ? "area" : "ghsl-pop";
            fallbacks += r.usedFallback() ? 1 : 0;
            obs.append(row("pop.total", unit, total, null, observation.input().source(), observation.input().period()));
            Map<Integer, Double> byTile = new TreeMap<>();
            for (int i = 0; i < fs.size(); i++) {
                byTile.put(fs.get(i).tile(), r.values()[i]);
                alloc.append(row("pop.total", unit, unit, fs.get(i).tile(), method, r.usedFallback() ? fb[i] : w[i],
                        r.values()[i]));
                inRelease += r.values()[i];
            }
            double rem = r.values()[fs.size()];
            alloc.append(row("pop.total", unit, unit, null, method, r.usedFallback() ? fb[fs.size()] : w[fs.size()],
                    rem));
            out.put(unit, new UnitAllocation(byTile, rem));
            sourceSum += total;
        }
        ctx.db().copyIn(ctx.schema() + ".observation", "(FORMAT text)", new StringReader(obs.toString()));
        ctx.db().copyIn(ctx.schema() + ".allocation", "(FORMAT text)", new StringReader(alloc.toString()));
        ctx.check("populationFull", Map.of("units", out.size(), "areaFallbacks", fallbacks,
                "ghslGapUnits", ghslGaps, "sourceTotal", sourceSum, "allocatedToReleaseTiles", round1(inRelease)));
        ctx.log(String.format(Locale.ROOT, "  Municipal population: %d units, source %.0f, in release tiles %.1f, "
                + "area fallbacks %d", out.size(), sourceSum, inRelease, fallbacks));
        censusFog(ctx, CENSUS_GRID, censusFootprints);
        popMetrics(ctx, tileCount);
        return out;
    }

    private record MunicipalPopulation(double total, CountryModule.Population input) {
    }

    /** The staged 2021 census grid (grd_id, t, cntr_id, geom; -8888 confidential, -9999 not available). */
    static final String CENSUS_GRID = "stg_eurostat_geostat_2021.census_grid";

    /**
     * Fog population from the census grid. A cell published as -8888 (confidential) or -9999 (not available) becomes
     * an observation without value (status {@code suppressed} / {@code missing}) and allocations without value; the
     * tiles it touches get that status in {@link #popMetrics}, so the cell is in no total.
     */
    static void censusFog(ReconcileContext ctx, String censusGrid, String supplementalFootprints) throws Exception {
        List<String> fog = fogCountries(ctx.world());
        if (fog.isEmpty()) {
            return;
        }
        ctx.db().update(ctx.sql("""
                CREATE TABLE {s}.census_cell AS
                SELECT c.grd_id, c.t, c.cntr_id, c.geom, codes.iso AS country_codes
                FROM CENSUS_GRID c CROSS JOIN LATERAL (SELECT string_to_array(c.cntr_id, '-') AS iso) codes
                WHERE codes.iso && ?::text[]
                  AND EXISTS (SELECT 1 FROM {s}.fragment f JOIN {s}.frag_src s USING (unit_id)
                              WHERE f.iso = ANY(codes.iso) AND f.iso = ANY(?::text[])
                                AND s.kind IN ('municipality', 'country') AND ST_Intersects(f.geom, c.geom))
                """).replace("CENSUS_GRID", checkTable(censusGrid)), fog.toArray(String[]::new), fog.toArray(String[]::new));
        // Keep canonical land for loaded countries, excluding separate cantonal lake areas. For any other
        // country named by the cells, the supplementary footprints supply denominator area only.
        ctx.db().exec(ctx.sql("""
                CREATE TABLE {s}.census_land AS
                SELECT iso, ST_Subdivide(geom, 256) AS geom FROM {s}.frag_src WHERE kind IN ('municipality', 'country');
                """));
        if (supplementalFootprints != null) {
            ctx.db().exec(ctx.sql("""
                    INSERT INTO {s}.census_land
                    SELECT g.iso, ST_Subdivide(g.geom, 256) FROM FOOTPRINTS g
                    JOIN (SELECT DISTINCT unnest(country_codes) AS iso FROM {s}.census_cell) named USING (iso)
                    WHERE NOT EXISTS (SELECT 1 FROM {s}.census_land l WHERE l.iso = g.iso);
                    """).replace("FOOTPRINTS", checkTable(supplementalFootprints)));
        }
        // A boundary-only touch never emits an allocation. A missing footprint for a contributing cell
        // must fail instead of silently assigning the other country's population to the loaded fragments.
        List<Map<String, Object>> uncovered = ctx.db().query(ctx.sql("""
                WITH covered AS (SELECT DISTINCT iso FROM {s}.census_land)
                SELECT DISTINCT code.iso FROM {s}.census_cell c CROSS JOIN LATERAL unnest(c.country_codes) code(iso)
                WHERE NOT EXISTS (SELECT 1 FROM covered WHERE covered.iso = code.iso)
                  AND EXISTS (SELECT 1 FROM {s}.fragment f JOIN {s}.frag_src s USING (unit_id)
                              WHERE f.iso = ANY(c.country_codes) AND f.iso = ANY(?::text[])
                                AND s.kind IN ('municipality', 'country') AND ST_Intersects(f.geom, c.geom)
                                AND ST_Area(ST_Intersection(f.geom, c.geom)) > 0)
                ORDER BY code.iso
                """), (Object) fog.toArray(String[]::new));
        if (!uncovered.isEmpty()) {
            throw new IllegalStateException("Missing census denominator footprints for " + uncovered
                    + " (check the world's country footprint inputs and re-run atlas stage)");
        }
        ctx.db().exec(ctx.sql("""
                CREATE INDEX ON {s}.census_land USING gist (geom);
                ANALYZE {s}.census_land;
                ALTER TABLE {s}.census_cell ADD COLUMN denom_m2 double precision;
                UPDATE {s}.census_cell c SET denom_m2 = (
                    SELECT coalesce(sum(ST_Area(ST_Intersection(c.geom, a.geom))), 0) FROM {s}.census_land a
                    WHERE a.iso = ANY(c.country_codes) AND ST_Intersects(a.geom, c.geom));
                INSERT INTO {s}.observation
                SELECT 'pop.total', 'census:' || grd_id, CASE WHEN t >= 0 THEN t END,
                       CASE WHEN t = -8888 THEN 'suppressed' WHEN t < 0 OR t IS NULL THEN 'missing' END,
                       'eurostat-geostat-2021', '2021-01-01'
                FROM {s}.census_cell;
                """));
        ctx.db().update(ctx.sql("""
                INSERT INTO {s}.allocation
                SELECT 'pop.total', 'census:' || c.grd_id, f.unit_id, f.tile_idx, 'census-area', x.area / c.denom_m2,
                       CASE WHEN c.t >= 0 THEN c.t * x.area / c.denom_m2 END
                FROM {s}.census_cell c
                JOIN {s}.fragment f ON f.iso = ANY(c.country_codes) AND f.iso = ANY(?::text[])
                                      AND ST_Intersects(f.geom, c.geom)
                JOIN {s}.frag_src s ON s.unit_id = f.unit_id AND s.kind IN ('municipality', 'country')
                CROSS JOIN LATERAL (SELECT ST_Area(ST_Intersection(c.geom, f.geom)) AS area) x
                WHERE c.denom_m2 > 0 AND x.area > 0
                ORDER BY c.grd_id, f.tile_idx, f.unit_id;
                """), (Object) fog.toArray(String[]::new));
        Map<String, Object> c = ctx.db().one(ctx.sql("""
                SELECT count(*) AS cells, count(*) FILTER (WHERE t = -8888) AS suppressed,
                       count(*) FILTER (WHERE t = -9999) AS missing,
                       (SELECT round(sum(value)::numeric, 1) FROM {s}.allocation
                        WHERE metric_id = 'pop.total' AND method = 'census-area') AS allocated_to_fog_fragments
                FROM {s}.census_cell
                """));
        ctx.check("populationFog", c);
        ctx.log("  Fog census " + fog + ": " + c);
    }

    private static String checkTable(String t) {
        if (!t.matches("[a-z0-9_]+\\.[a-z0-9_]+")) {
            throw new IllegalArgumentException("not a schema-qualified table name: " + t);
        }
        return t;
    }

    /**
     * {@code pop.total} and {@code pop.density} per tile from the allocations. A tile with an allocation from a
     * suppressed observation gets status {@code suppressed}, one with any other allocation without value
     * {@code missing}; both have no value, so no published total contains the cell (fragments whose allocations are
     * all known keep their own value in {@code tiles/fragments.json}). Tiles without a known country, and tiles of
     * majority unassigned water ({@link TileState#majorityUnassignedWater}: undetermined share &gt; Σ known shares), are
     * {@code outside}; the population of their units stays in {@code tiles/fragments.json}. Tiles covered only
     * by countries without a population source get {@code not_reported}.
     */
    static void popMetrics(ReconcileContext ctx, int n) throws Exception {
        double[] pop = new double[n];
        String[] status = new String[n];
        Shares sh = shares(ctx, n);
        double[] known = sh.known();
        double[] area = sh.area();
        double[] reporting = sh.populationReporting();
        for (Map<String, Object> r : ctx.db().query(ctx.sql("""
                SELECT a.tile_idx, sum(a.value ORDER BY a.zone_id, a.unit_id) AS v, bool_or(a.value IS NULL) AS has_null,
                       bool_or(o.status = 'suppressed') AS suppressed
                FROM {s}.allocation a JOIN {s}.observation o ON o.metric_id = a.metric_id AND o.zone_id = a.zone_id
                WHERE a.metric_id = 'pop.total' AND a.tile_idx IS NOT NULL GROUP BY a.tile_idx
                """))) {
            int i = ((Number) r.get("tile_idx")).intValue();
            pop[i] = r.get("v") == null ? 0 : ((Number) r.get("v")).doubleValue();
            if (Boolean.TRUE.equals(r.get("suppressed"))) {
                status[i] = "suppressed";
            } else if (Boolean.TRUE.equals(r.get("has_null"))) {
                status[i] = "missing";
            }
        }
        double[] density = new double[n];
        String[] dStatus = new String[n];
        int lake = 0;
        for (int i = 0; i < n; i++) {
            String outside = TileState.outsideStatus(sh.undetermined()[i], known[i]);
            if (outside != null) {
                status[i] = outside;
                lake += known[i] > 0 ? 1 : 0;
            } else if (reporting[i] <= 0) {
                status[i] = "not_reported";
            }
            if (status[i] != null) {
                pop[i] = Double.NaN;
                density[i] = Double.NaN;
                dStatus[i] = status[i];
            } else {
                density[i] = pop[i] / (area[i] * reporting[i]) * 1e6;
            }
        }
        TileMetrics.insert(ctx, "pop.total", pop, status);
        TileMetrics.insert(ctx, "pop.density", density, dStatus);
        ctx.check("majorityUnassignedWaterTiles", lake);
    }

    /** Per tile: area, Σ share of known countries, {@code undetermined} share (from {@code tile_country_share}). */
    record Shares(double[] area, double[] known, double[] undetermined, double[] gdpReporting, double[] populationReporting) {
    }

    static Shares shares(ReconcileContext ctx, int n) throws Exception {
        double[] area = new double[n];
        double[] known = new double[n];
        double[] und = new double[n];
        double[] gdpReporting = new double[n];
        double[] populationReporting = new double[n];
        List<String> reportingCountries = new ArrayList<>(fullPopulationCountries(ctx.world()));
        reportingCountries.addAll(fogCountries(ctx.world()));
        var gdpCountries = CountryModules.full(ctx.world()).stream().filter(c -> c.gdp().isPresent())
                .map(CountryModule::iso).toArray(String[]::new);
        for (Map<String, Object> r : ctx.db().query(ctx.sql("""
                SELECT t.idx, t.area_m2,
                       coalesce((SELECT sum(share ORDER BY iso) FROM {s}.tile_country_share s
                                 WHERE s.tile_idx = t.idx AND s.iso <> 'undetermined'), 0) AS known,
                       coalesce((SELECT sum(share) FROM {s}.tile_country_share s
                                 WHERE s.tile_idx = t.idx AND s.iso = 'undetermined'), 0) AS und,
                       coalesce((SELECT sum(share ORDER BY iso) FROM {s}.tile_country_share s
                                 WHERE s.tile_idx = t.idx AND s.iso = ANY(?::text[])), 0) AS gdp_reporting,
                       coalesce((SELECT sum(share ORDER BY iso) FROM {s}.tile_country_share s
                                 WHERE s.tile_idx = t.idx AND s.iso = ANY(?::text[])), 0) AS pop_reporting
                FROM {s}.tile t ORDER BY t.idx
                """), gdpCountries, reportingCountries.toArray(String[]::new))) {
            int i = ((Number) r.get("idx")).intValue();
            area[i] = ((Number) r.get("area_m2")).doubleValue();
            known[i] = ((Number) r.get("known")).doubleValue();
            und[i] = ((Number) r.get("und")).doubleValue();
            gdpReporting[i] = ((Number) r.get("gdp_reporting")).doubleValue();
            populationReporting[i] = ((Number) r.get("pop_reporting")).doubleValue();
        }
        return new Shares(area, known, und, gdpReporting, populationReporting);
    }

    // -------------------------------------------------------------------------------------------- GDP

    static void gdp(ReconcileContext ctx, int n, Map<String, UnitAllocation> pop) throws Exception {
        List<Map<String, Object>> summary = new ArrayList<>();
        for (var country : CountryModules.full(ctx.world())) {
            if (country.gdp().isPresent()) {
                allocateGdp(ctx, pop, country, country.gdp().orElseThrow(), summary);
            }
        }
        ctx.check("gdp", summary);
        ctx.log("  GDP: " + summary);
        gdpMetrics(ctx, n);
    }

    private record GdpMember(String id, double population, Double workers) {
    }

    private static void allocateGdp(ReconcileContext ctx, Map<String, UnitAllocation> pop, CountryModule country,
            CountryModule.Gdp gdp, List<Map<String, Object>> summary) throws Exception {
        List<Map<String, Object>> regions = ctx.db().query(gdp.regions());
        Map<String, Double> workers = new TreeMap<>();
        if (ctx.world().gdpByWorkplace() && gdp.workplaces() != null) {
            for (var r : ctx.db().query(gdp.workplaces())) {
                workers.put((String) r.get("id"), d(r, "workers"));
            }
        }
        Map<String, List<GdpMember>> registerByRegion = new TreeMap<>();
        for (var r : ctx.db().query(gdp.members())) {
            String id = (String) r.get("id");
            registerByRegion.computeIfAbsent((String) r.get("geo"), k -> new ArrayList<>())
                    .add(new GdpMember(id, d(r, "population"), workers.get(id)));
        }
        Map<String, UnitInfo> units = unitInfo(ctx, List.of(country.iso()));
        Map<String, List<Frag>> frags = fragments(ctx, List.of(country.iso()));
        StringBuilder obs = new StringBuilder();
        StringBuilder alloc = new StringBuilder();
        for (Map<String, Object> region : regions) {
            String geo = (String) region.get("geo");
            String zone = gdp.zonePrefix() + geo;
            double total = ((Number) region.get("value")).doubleValue();
            String year = String.valueOf(region.get("year"));
            List<GdpMember> members = registerByRegion.getOrDefault(geo, List.of());
            double stagedJobs = 0;
            double stagedPop = 0;
            boolean gap = false;
            for (var m : members) {
                UnitInfo u = units.get(m.id());
                if (u != null) {
                    gap |= u.ghslMissingCells() > 0;
                    stagedJobs += u.nresInRaster() + u.nresDensity() * u.areaOutsideRaster();
                    stagedPop += m.population();
                }
            }
            double jobsPerPerson = stagedPop > 0 ? stagedJobs / stagedPop : 0;
            List<String> rowUnit = new ArrayList<>();
            List<Integer> rowTile = new ArrayList<>();
            List<Double> rowW = new ArrayList<>();
            List<Double> rowFb = new ArrayList<>();
            int staged = 0;
            int[] starts = new int[members.size() + 1];
            for (int member = 0; member < members.size(); member++) {
                var m = members.get(member);
                starts[member] = rowUnit.size();
                String id = m.id();
                UnitInfo u = units.get(id);
                if (u == null) {
                    rowUnit.add(id);
                    rowTile.add(null);
                    rowW.add(m.population() * jobsPerPerson);
                    rowFb.add(m.population());
                    continue;
                }
                staged++;
                UnitAllocation pa = pop.get(id);
                for (Frag f : frags.getOrDefault(id, List.of())) {
                    rowUnit.add(id);
                    rowTile.add(f.tile());
                    rowW.add(f.jobWeight());
                    rowFb.add(pa == null ? 0 : pa.byTile().getOrDefault(f.tile(), 0.0));
                }
                rowUnit.add(id);
                rowTile.add(null);
                rowW.add(u.nresOutsideRelease() + u.nresDensity() * u.areaOutsideRaster());
                rowFb.add(pa == null ? m.population() : pa.remainder());
            }
            starts[members.size()] = rowUnit.size();
            double[] w = rowW.stream().mapToDouble(Double::doubleValue).toArray();
            double[] fb = rowFb.stream().mapToDouble(Double::doubleValue).toArray();
            String[] methods = new String[w.length];
            double[] values = workplaceGdp(total, members, starts, units, w, fb, methods);
            String method = "workplaces-with-floor-area-fallback";
            if (values == null) {
                // Legacy model, also used when this region has no usable workplace series.
                if (gap) {
                    java.util.Arrays.fill(w, 0);
                }
                Allocation.Result r = Allocation.allocate(total, w, fb);
                if (!r.ok()) {
                    throw new IllegalStateException("Cannot allocate the GDP of " + zone);
                }
                method = gap ? "population-ghsl-gap" : r.usedFallback() ? "population" : "ghsl-nres";
                java.util.Arrays.fill(methods, method);
                w = r.usedFallback() ? fb : w;
                values = r.values();
            }
            obs.append(row("gdp.total", zone, total, null, gdp.source(), year));
            double inRelease = 0;
            for (int i = 0; i < w.length; i++) {
                alloc.append(row("gdp.total", zone, rowUnit.get(i), rowTile.get(i), methods[i], w[i], values[i]));
                if (rowTile.get(i) != null) {
                    inRelease += values[i];
                }
            }
            Map<String, Object> s = new LinkedHashMap<>();
            s.put("region", geo);
            s.put("year", year);
            s.put("source", total);
            s.put("municipalities", members.size());
            s.put("staged", staged);
            s.put("method", method);
            s.put("inReleaseTiles", Math.round(inRelease * 100) / 100.0);
            summary.add(s);
        }
        ctx.db().copyIn(ctx.schema() + ".observation", "(FORMAT text)", new StringReader(obs.toString()));
        ctx.db().copyIn(ctx.schema() + ".allocation", "(FORMAT text)", new StringReader(alloc.toString()));
    }

    private static double[] workplaceGdp(double total, List<GdpMember> members, int[] starts,
            Map<String, UnitInfo> units, double[] floor, double[] residents, String[] methods) {
        if (members.stream().noneMatch(m -> m.workers() != null && m.workers() > 0)) {
            return null;
        }
        double[] weights = new double[members.size()];
        double[] floorTotals = new double[members.size()];
        double knownWorkers = 0;
        double knownFloor = 0;
        for (int i = 0; i < members.size(); i++) {
            for (int j = starts[i]; j < starts[i + 1]; j++) {
                floorTotals[i] += floor[j];
            }
            if (members.get(i).workers() != null) {
                knownWorkers += members.get(i).workers();
                knownFloor += floorTotals[i];
            }
        }
        for (int i = 0; i < members.size(); i++) {
            Double workers = members.get(i).workers();
            // Convert the fallback area to the same unit as the other regional weights.
            weights[i] = workers == null ? floorTotals[i] * (knownFloor > 0 ? knownWorkers / knownFloor : 0) : workers;
        }
        double[] municipal = Allocation.proportional(total, weights);
        double[] values = new double[floor.length];
        for (int i = 0; i < members.size(); i++) {
            int start = starts[i];
            int end = starts[i + 1];
            var unit = units.get(members.get(i).id());
            String regionalMethod = members.get(i).workers() == null ? "imputed-workplaces" : "aest-workplaces";
            if (unit == null) {
                values[start] = municipal[i];
                floor[start] = weights[i];
                methods[start] = regionalMethod + "/outside-release";
                continue;
            }
            boolean gap = unit.ghslMissingCells() > 0;
            double[] primary = gap ? new double[end - start] : java.util.Arrays.copyOfRange(floor, start, end);
            double[] fallback = java.util.Arrays.copyOfRange(residents, start, end);
            Allocation.Result local = Allocation.allocate(municipal[i], primary, fallback);
            String localMethod = local.usedFallback() ? "population" : "ghsl-nres";
            double[] used = local.usedFallback() ? fallback : primary;
            if (!local.ok()) {
                // Preserve the municipality's total even if its spatial weights are all zero.
                values[end - 1] = municipal[i];
                localMethod = "unlocated";
            } else {
                System.arraycopy(local.values(), 0, values, start, end - start);
            }
            System.arraycopy(used, 0, floor, start, end - start);
            java.util.Arrays.fill(methods, start, end, regionalMethod + "/" + localMethod);
        }
        return values;
    }

    private static void gdpMetrics(ReconcileContext ctx, int n) throws Exception {
        double[] v = new double[n];
        String[] status = new String[n];
        int mixed = 0;
        double mixedGdp = 0;
        int lake = 0;
        Shares sh = shares(ctx, n);
        for (Map<String, Object> r : ctx.db().query(ctx.sql("""
                SELECT t.idx,
                       (SELECT sum(value ORDER BY zone_id, unit_id) FROM {s}.allocation a
                        WHERE a.metric_id = 'gdp.total' AND a.tile_idx = t.idx) AS v
                FROM {s}.tile t ORDER BY t.idx
                """))) {
            int i = ((Number) r.get("idx")).intValue();
            double reported = sh.gdpReporting()[i];
            double known = sh.known()[i];
            // GDP allocations for these tiles remain in tiles/fragments.json.
            String outside = TileState.outsideStatus(sh.undetermined()[i], known);
            if (outside != null) {
                v[i] = Double.NaN;
                status[i] = outside;
                lake += known > 0 ? 1 : 0;
                continue;
            }
            if (reported > 0 && r.get("v") != null) {
                v[i] = ((Number) r.get("v")).doubleValue();
                if (known - reported > 1e-9) {
                    mixed++;
                    mixedGdp += v[i];
                }
            } else {
                v[i] = Double.NaN;
                status[i] = reported > 0 ? "missing" : known > 0 ? "not_reported" : "outside";
            }
        }
        TileMetrics.insert(ctx, "gdp.total", v, status);
        ctx.check("gdpMixedTiles", Map.of("tiles", mixed, "reportedGdp", Math.round(mixedGdp * 100) / 100.0));
        ctx.check("gdpMajorityUnassignedWaterTiles", lake);
    }

    // -------------------------------------------------------------------------------------------- inputs

    public record UnitInfo(double area, double areaOutsideRaster, long cells, double popInRaster, double nresInRaster,
            double popOutsideRelease, double nresOutsideRelease, long ghslMissingCells) {

        public double popDensity() {
            return cells > 0 ? popInRaster / (cells * CELL_AREA_M2) : 0;
        }

        public double nresDensity() {
            return cells > 0 ? nresInRaster / (cells * CELL_AREA_M2) : 0;
        }
    }

    public record Frag(int tile, double area, double popWeight, double jobWeight) {
    }

    public static Map<String, UnitInfo> unitInfo(ReconcileContext ctx, List<String> countries) throws Exception {
        Map<String, UnitInfo> m = new TreeMap<>();
        for (Map<String, Object> r : ctx.db().query(ctx.sql("""
                SELECT s.unit_id, s.area_m2, greatest(s.area_m2 - ST_Area(ST_Intersection(s.geom, ENV)), 0) AS outside,
                       u.cells, u.pop_in_raster, u.nres_in_raster, u.pop_outside_release, u.nres_outside_release,
                       u.ghsl_missing_cells
                FROM {s}.frag_src s JOIN {s}.unit_raster u USING (unit_id)
                WHERE s.iso = ANY(?::text[]) AND s.kind = 'municipality' ORDER BY s.unit_id
                """.replace("ENV", ctx.stagingEnvelopeSql())), (Object) countries.toArray(String[]::new))) {
            m.put((String) r.get("unit_id"), new UnitInfo(d(r, "area_m2"), d(r, "outside"),
                    ((Number) r.get("cells")).longValue(), d(r, "pop_in_raster"), d(r, "nres_in_raster"),
                    d(r, "pop_outside_release"), d(r, "nres_outside_release"),
                    ((Number) r.get("ghsl_missing_cells")).longValue()));
        }
        return m;
    }

    public static Map<String, List<Frag>> fragments(ReconcileContext ctx, List<String> countries) throws Exception {
        Map<String, List<Frag>> m = new TreeMap<>();
        for (Map<String, Object> r : ctx.db().query(ctx.sql("""
                SELECT unit_id, tile_idx, area_m2, pop_weight, job_weight FROM {s}.fragment
                WHERE iso = ANY(?::text[]) ORDER BY unit_id, tile_idx
                """), (Object) countries.toArray(String[]::new))) {
            m.computeIfAbsent((String) r.get("unit_id"), k -> new ArrayList<>()).add(new Frag(
                    ((Number) r.get("tile_idx")).intValue(), d(r, "area_m2"), d(r, "pop_weight"), d(r, "job_weight")));
        }
        return m;
    }

    private static double d(Map<String, Object> r, String k) {
        Object v = r.get(k);
        return v == null ? 0 : ((Number) v).doubleValue();
    }

    private static double round1(double v) {
        return Math.round(v * 10) / 10.0;
    }

    public static String row(Object... cols) {
        StringBuilder b = new StringBuilder();
        for (int i = 0; i < cols.length; i++) {
            Object c = cols[i];
            b.append(i == 0 ? "" : "\t").append(c == null ? "\\N" : c.toString()
                    .replace("\\", "\\\\").replace("\t", "\\t").replace("\n", "\\n").replace("\r", "\\r"));
        }
        return b.append('\n').toString();
    }
}
