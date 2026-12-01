package dev.atlas4x.cli.countries.ch;

import dev.atlas4x.cli.country.CountryModule;
import dev.atlas4x.cli.reconcile.ReconcileContext;
import dev.atlas4x.cli.stage.SourceStager;
import java.util.List;
import java.util.Optional;

/** National boundary and facts adapter. */
public final class Switzerland implements CountryModule {
    @Override
    public String iso() {
        return "CH";
    }

    @Override
    public String boundarySource() {
        return "swissboundaries3d";
    }

    @Override
    public List<SourceStager> stagers() {
        return List.of(new SwissBoundariesStager());
    }

    @Override
    public void loadAdminUnits(ReconcileContext ctx) throws Exception {
        ctx.db().exec(ctx.sql("""
                INSERT INTO {s}.admin_unit
                SELECT 'CH:canton:2026:' || code, 'CH', 'state', code, name, '{}', in_core, 'swissboundaries3d', geom
                FROM stg_swissboundaries3d.canton;
                INSERT INTO {s}.admin_unit
                SELECT 'CH:gem:2026:' || code, 'CH', 'municipality', code, name, ARRAY['CH:canton:2026:' || canton_code],
                       in_core, 'swissboundaries3d', geom
                FROM stg_swissboundaries3d.municipality WHERE country = 'CH' AND kind = 'Gemeindegebiet';
                """));
    }

    @Override
    public boolean publishMunicipalityBorders() {
        return false;
    }

    @Override
    public Optional<String> extraFragments() {
        return Optional.of("""
                SELECT 'CH:canton:2026:' || canton_code, 'CH', 'cantonal-area',
                ST_Multi(ST_Union(geom ORDER BY code))
                FROM stg_swissboundaries3d.municipality WHERE country = 'CH' AND kind <> 'Gemeindegebiet'
                GROUP BY canton_code
                """);
    }
}
