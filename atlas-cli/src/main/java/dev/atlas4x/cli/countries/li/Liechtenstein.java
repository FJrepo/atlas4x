package dev.atlas4x.cli.countries.li;

import dev.atlas4x.cli.country.CountryModule;
import dev.atlas4x.cli.reconcile.ReconcileContext;
import dev.atlas4x.cli.stage.SourceStager;
import java.util.List;
import java.util.Optional;

/** National boundary and facts adapter. */
public final class Liechtenstein implements CountryModule {
    @Override
    public String iso() {
        return "LI";
    }

    @Override
    public String boundarySource() {
        return "swissboundaries3d";
    }

    @Override
    public List<SourceStager> stagers() {
        return List.of(new PopulationStager());
    }

    @Override
    public void loadAdminUnits(ReconcileContext ctx) throws Exception {
        ctx.db().exec(ctx.sql("""
                INSERT INTO {s}.admin_unit
                SELECT 'LI:gem:2026:' || code, 'LI', 'municipality', code, name, '{}', in_core, 'swissboundaries3d', geom
                FROM stg_swissboundaries3d.municipality WHERE country = 'LI' AND kind = 'Gemeindegebiet';
                """));
    }

    @Override
    public Optional<Population> population() {
        return Optional.of(new Population("li-population", "2025-12-31", """
                SELECT 'LI:gem:2026:' || code AS id, population FROM stg_li_population.municipality_population
                """));
    }
}
