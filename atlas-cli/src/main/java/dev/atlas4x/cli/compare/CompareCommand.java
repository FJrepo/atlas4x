package dev.atlas4x.cli.compare;

import dev.atlas4x.cli.common.Mappers;
import dev.atlas4x.cli.release.Release;
import dev.atlas4x.cli.release.ReleaseFormatException;
import dev.atlas4x.cli.release.ReleaseAliases;
import dev.atlas4x.cli.release.ReleaseReader;
import java.nio.file.Path;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.concurrent.Callable;
import picocli.CommandLine.Command;
import picocli.CommandLine.Option;

/** {@code atlas compare}: one country's tiles and contributions in two releases (see {@link ReleaseComparison}). */
@Command(name = "compare", mixinStandardHelpOptions = true,
        description = {"Compare one country in two releases of the same grid, e.g. a full world and a world with only",
            "that country: (a) geography (its tile set and order, EU-tier facts, terrain, passability, corridors,",
            "crossings) and (b) its contributions (share, population allocated from its units, GDP per tile) must be",
            "identical within 1e-9 relative as published; (c) composition-dependent values (pop.total and pop.density",
            "on mixed tiles, majority country/role, other countries' shares) are only counted.",
            "Exit codes: 0 (a) and (b) identical, 1 a difference, 2 unreadable release."})
public class CompareCommand implements Callable<Integer> {

    @Option(names = "--a", required = true, paramLabel = "<dir|alias>", description = "First release directory or alias.")
    Path a;

    @Option(names = "--b", required = true, paramLabel = "<dir|alias>", description = "Second release directory or alias.")
    Path b;

    @Option(names = "--iso", required = true, paramLabel = "<code>", description = "Country (ISO alpha-2), e.g. AT.")
    String iso;

    @Option(names = "--json", description = "Print JSON instead of text.")
    boolean json;

    @Override
    public Integer call() throws Exception {
        if (!iso.matches("[A-Z]{2}")) {
            System.err.println("ERROR --iso must be an upper-case ISO alpha-2 code: " + iso);
            return 2;
        }
        Release ra;
        Release rb;
        try {
            ra = ReleaseReader.read(ReleaseAliases.resolve(a, null));
            rb = ReleaseReader.read(ReleaseAliases.resolve(b, null));
        } catch (ReleaseFormatException | java.io.IOException | IllegalArgumentException e) {
            System.err.println("ERROR " + e.getMessage());
            return 2;
        }
        ReleaseComparison.Result r = ReleaseComparison.compare(ra, rb, iso);
        if (json) {
            Map<String, Object> o = new LinkedHashMap<>();
            o.put("a", ra.manifest().releaseId());
            o.put("b", rb.manifest().releaseId());
            o.putAll(r.json());
            System.out.print(Mappers.toJson(o));
        } else {
            print(ra, rb, r);
        }
        return r.ok() ? 0 : 1;
    }

    private static void print(Release ra, Release rb, ReleaseComparison.Result r) {
        System.out.println("atlas compare --iso " + r.iso());
        System.out.println("  A " + ra.manifest().releaseId() + " (" + ra.manifest().countries().size()
                + " countries, " + ra.tileCount() + " tiles)");
        System.out.println("  B " + rb.manifest().releaseId() + " (" + rb.manifest().countries().size()
                + " countries, " + rb.tileCount() + " tiles)");
        ReleaseComparison.Category g = r.geography();
        System.out.printf("%s (a) geography      %d compared, %d differ — %s%n", g.identical() ? "PASS" : "FAIL",
                g.compared(), g.differing(), g.details());
        g.samples().forEach(s -> System.out.println("       " + s));
        ReleaseComparison.Category c = r.contributions();
        System.out.printf("%s (b) %s contributions %d compared, %d differ — %s; totals %s%n",
                c.identical() ? "PASS" : "FAIL", r.iso(), c.compared(), c.differing(), c.details(), r.totals());
        c.samples().forEach(s -> System.out.println("       " + s));
        System.out.println("INFO (c) composition-dependent (allowed to differ), tiles: " + r.composition());
        System.out.println("compare: " + (r.ok() ? "OK" : "FAILED"));
    }
}
