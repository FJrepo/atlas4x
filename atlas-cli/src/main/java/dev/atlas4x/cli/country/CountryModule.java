package dev.atlas4x.cli.country;

import dev.atlas4x.cli.common.InputLineage.Input;
import dev.atlas4x.cli.stage.Db;
import dev.atlas4x.cli.stage.SourceReport;
import dev.atlas4x.cli.stage.StageContext;
import dev.atlas4x.cli.facts.MetricCatalog.LensDef;
import dev.atlas4x.cli.facts.MetricCatalog.MetricDef;
import dev.atlas4x.cli.reconcile.Allocations.UnitAllocation;
import dev.atlas4x.cli.reconcile.FactInputs;
import dev.atlas4x.cli.reconcile.ReconcileContext;
import dev.atlas4x.cli.reconcile.TileIndex;
import dev.atlas4x.cli.stage.SourceStager;
import dev.atlas4x.cli.world.World;
import java.io.IOException;
import java.nio.file.Path;
import java.sql.SQLException;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;

/** Country-specific inputs and transformations. Implementations are discovered with ServiceLoader. */
public interface CountryModule {
    String iso();

    String boundarySource();

    /** Country stagers in dependency order. A shared source only needs one stager. */
    List<SourceStager> stagers();

    /** Additional required sources for loading admin units from the declared boundary source. */
    default List<String> adminSources() {
        return List.of();
    }

    void loadAdminUnits(ReconcileContext ctx) throws Exception;

    default void checkAdminUnits(ReconcileContext ctx) throws Exception {
    }

    /** Additional rows for frag_src besides municipalities, with columns unit_id, iso, kind and geom. */
    default Optional<String> extraFragments() {
        return Optional.empty();
    }

    default boolean publishMunicipalityBorders() {
        return true;
    }

    default boolean supportsWonders() {
        return false;
    }

    default boolean hasDistricts() {
        return false;
    }

    /** The query returns staged municipal totals as id and population. The period is an ISO reference date. */
    record Population(String source, String period, String query) {
    }

    default Optional<Population> population() {
        return Optional.empty();
    }

    /** GDP regions, complete member registers and the optional municipal workplace series (id, workers). */
    record Gdp(String source, String zonePrefix, String regions, String members, String workplaceSource,
            String workplaces) {
    }

    default Optional<Gdp> gdp() {
        return Optional.empty();
    }

    /** Staged datasets used by this country's GDP validation hook. */
    default List<String> gdpStageSources() {
        return List.of();
    }

    default void checkStagedGdp(StageContext ctx, SourceReport report) throws Exception {
    }

    default boolean reportsMetric(String id) {
        return "gdp.total".equals(id) ? gdp().isPresent() : metrics().stream().anyMatch(m -> m.id().equals(id));
    }

    /** Whether individual municipal tourism columns omit this unit's joint report. */
    default boolean usesJointTourismReport(String municipalityId) {
        return false;
    }

    /** Local gaps that cannot be inferred from tile inputs shared with neighbouring municipalities. */
    default Map<String, Map<String, String>> municipalYieldInputGaps(Db db, String schema)
            throws SQLException {
        return Map.of();
    }

    /** Other dependencies for full coverage, including optional sources selected by the staging world. */
    default List<String> factSources(World world, World stagingWorld) {
        return List.of();
    }

    @FunctionalInterface
    interface Step {
        void run() throws Exception;
    }

    @FunctionalInterface
    interface Steps {
        void run(String name, Step step) throws Exception;
    }

    default void reconcile(ReconcileContext ctx, TileIndex tiles, Map<String, UnitAllocation> population,
            Set<String> staged, Steps steps) throws Exception {
    }

    default void contributeLineage(FactInputs inputs, World world) {
    }

    /** Pins for repository-curated inputs present in this facts run, for verification alongside the staging lock. */
    default List<Input> curatedInputPins(Path root, List<Input> consumed) throws IOException {
        return List.of();
    }

    /** Country raster staging sources that record GDAL warp options in raster_product. */
    default List<String> rasterSources() {
        return List.of();
    }

    default List<MetricDef> metrics() {
        return List.of();
    }

    default List<LensDef> lenses() {
        return List.of();
    }

    default Optional<MunicipalProfile> municipalProfile() {
        return Optional.empty();
    }

    /** Explorer columns backed by a table with (unit_id, metric_id, value). */
    record MunicipalMetric(String id, String table, String aggregation, boolean measured) {
    }

    default List<MunicipalMetric> municipalMetrics() {
        return List.of();
    }
}
