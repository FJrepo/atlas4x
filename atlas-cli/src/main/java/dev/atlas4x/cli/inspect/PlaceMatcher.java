package dev.atlas4x.cli.inspect;

import dev.atlas4x.cli.release.Model.AdminUnit;
import dev.atlas4x.cli.release.Release;
import dev.atlas4x.core.grid.HexGrid;
import java.text.Normalizer;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.OptionalInt;
import java.util.Set;
import java.util.function.ToIntFunction;

/**
 * Finds the admin unit for a place name, case- and diacritics-insensitive ("horbranz" finds "Hörbranz").
 *
 * <p>Exact (normalised) name matches win over substring matches; an exact id or code match counts as exact. If the
 * candidates point at more than one tile, a single municipality among them wins; otherwise the result is ambiguous.
 */
public final class PlaceMatcher {

    private PlaceMatcher() {
    }

    /** A candidate unit and the tile index it resolves to (-1 if none). */
    public record Candidate(AdminUnit unit, int tile) {
    }

    /** The resolved candidate, or null with all candidates listed. */
    public record Match(Candidate resolved, List<Candidate> candidates) {
    }

    public static Match match(Release rel, String query) {
        return match(rel, query, unit -> tileOf(rel, unit));
    }

    static Match matchSettlement(Release rel, String query) {
        return match(rel, query, unit -> rel.settlementTile(unit).orElseGet(() -> tileOf(rel, unit)));
    }

    private static Match match(Release rel, String query, ToIntFunction<AdminUnit> tile) {
        String q = normalize(query);
        List<Candidate> exact = new ArrayList<>();
        List<Candidate> partial = new ArrayList<>();
        for (AdminUnit u : rel.units()) {
            String name = normalize(u.name());
            if (name.equals(q) || u.id().equals(query.trim()) || (u.code() != null && u.code().equals(query.trim()))) {
                exact.add(new Candidate(u, tile.applyAsInt(u)));
            } else if (!q.isEmpty() && name.contains(q)) {
                partial.add(new Candidate(u, tile.applyAsInt(u)));
            }
        }
        List<Candidate> cands = exact.isEmpty() ? partial : exact;
        if (cands.isEmpty()) {
            return new Match(null, List.of());
        }
        Set<Integer> tiles = new LinkedHashSet<>();
        cands.forEach(c -> tiles.add(c.tile()));
        if (tiles.size() == 1 && cands.getFirst().tile() >= 0) {
            return new Match(preferMunicipality(cands), cands);
        }
        List<Candidate> munis = cands.stream().filter(c -> "municipality".equals(c.unit().level()) && c.tile() >= 0)
                .toList();
        if (munis.size() == 1) {
            return new Match(munis.getFirst(), cands);
        }
        return new Match(null, cands);
    }

    private static Candidate preferMunicipality(List<Candidate> cands) {
        return cands.stream().filter(c -> "municipality".equals(c.unit().level())).findFirst()
                .orElse(cands.getFirst());
    }

    /** The unit's {@code tile}, else the release tile containing its centroid, else -1. */
    static int tileOf(Release rel, AdminUnit u) {
        if (u.tile() != null) {
            return u.tile();
        }
        if (u.centroid() != null) {
            OptionalInt i = rel.indexOf(HexGrid.eu3035().hexAt(u.centroid()));
            return i.orElse(-1);
        }
        return -1;
    }

    /** Lower case, without diacritics, ß → ss, whitespace collapsed. */
    public static String normalize(String s) {
        String d = Normalizer.normalize(s, Normalizer.Form.NFD).replaceAll("\\p{M}+", "");
        return d.toLowerCase(Locale.ROOT).replace("ß", "ss").trim().replaceAll("\\s+", " ");
    }
}
