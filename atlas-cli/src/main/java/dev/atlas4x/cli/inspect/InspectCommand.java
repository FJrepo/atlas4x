package dev.atlas4x.cli.inspect;

import tools.jackson.databind.ObjectMapper;
import tools.jackson.databind.node.ObjectNode;
import dev.atlas4x.cli.inspect.PlaceMatcher.Candidate;
import dev.atlas4x.cli.inspect.PlaceMatcher.Match;
import dev.atlas4x.cli.release.Model;
import dev.atlas4x.cli.release.Release;
import dev.atlas4x.cli.release.ReleaseFormatException;
import dev.atlas4x.cli.release.ReleaseAliases;
import dev.atlas4x.cli.release.ReleaseReader;
import dev.atlas4x.cli.render.SceneSupport;
import dev.atlas4x.core.grid.Hex;
import dev.atlas4x.core.grid.HexGrid;
import java.io.PrintWriter;
import java.nio.file.Path;
import java.util.OptionalInt;
import java.util.concurrent.Callable;
import picocli.CommandLine.ArgGroup;
import picocli.CommandLine.Command;
import picocli.CommandLine.Model.CommandSpec;
import picocli.CommandLine.Option;
import picocli.CommandLine.ParameterException;
import picocli.CommandLine.Spec;

/** {@code atlas inspect}: all values and lineage of one tile of a release. */
@Command(name = "inspect", mixinStandardHelpOptions = true,
        description = {"Show everything a release says about one tile: metric values with label, unit, status, method "
                + "and sources; country shares; fragments (municipalities and shares); neighbours.",
            "Exit codes: 0 ok, 1 invalid release, tile not in release, or place not found/ambiguous, 2 usage error."})
public class InspectCommand implements Callable<Integer> {

    @Spec
    CommandSpec spec;

    @Option(names = "--release", required = true, paramLabel = "<dir|alias>", description = "Release directory or alias.")
    Path release;

    @ArgGroup(exclusive = true, multiplicity = "1")
    Target target;

    static class Target {
        @Option(names = "--tile", paramLabel = "q_r", description = "Tile address, e.g. 860_545.")
        String tile;

        @Option(names = "--place", paramLabel = "<name>",
                description = "Admin unit name (case- and diacritics-insensitive), id or code. Inspect its most "
                        + "populous tile, falling back to its point-on-surface tile. The report also shows the "
                        + "point-on-surface tile when available (query.pointOnSurfaceTile in JSON).")
        String place;

        @Option(names = "--xy", paramLabel = "x,y", description = "EPSG:3035 point (x = easting, y = northing).")
        String xy;
    }

    @Option(names = "--json", description = "Print JSON instead of text.")
    boolean json;

    @Option(names = "--lang", defaultValue = "en", paramLabel = "de|en", description = "Label language (default: ${DEFAULT-VALUE}).")
    String lang;

    @Override
    public Integer call() {
        if (!Model.LANGUAGES.contains(lang)) {
            throw new ParameterException(spec.commandLine(), "--lang must be de or en: " + lang);
        }
        PrintWriter out = spec.commandLine().getOut();
        PrintWriter err = spec.commandLine().getErr();
        Hex hex = null;
        double[] point = null;
        if (target.tile != null) {
            try {
                hex = Hex.parseKey(target.tile.trim());
            } catch (IllegalArgumentException e) {
                throw new ParameterException(spec.commandLine(), "--tile must be q_r, e.g. 860_545: " + target.tile);
            }
        } else if (target.xy != null) {
            try {
                point = SceneSupport.parseNumbers(target.xy, 2, "--xy");
                hex = HexGrid.eu3035().hexAt(point[0], point[1]);
            } catch (IllegalArgumentException e) {
                throw new ParameterException(spec.commandLine(), e.getMessage());
            }
        }
        Release rel;
        try {
            rel = ReleaseReader.read(ReleaseAliases.resolve(release, null));
        } catch (ReleaseFormatException | java.io.IOException | IllegalArgumentException e) {
            err.println(e.getMessage());
            return 1;
        }
        rel.warnings().forEach(w -> err.println("warning: " + w));

        ObjectNode query = new ObjectMapper().createObjectNode();
        int index;
        if (target.place != null) {
            Match m = PlaceMatcher.matchSettlement(rel, target.place);
            if (m.resolved() == null) {
                if (m.candidates().isEmpty()) {
                    err.println("no admin unit matches '" + target.place + "'");
                } else {
                    err.println("'" + target.place + "' is ambiguous; candidates:");
                    for (Candidate c : m.candidates()) {
                        err.println("  " + c.unit().name() + "  (" + c.unit().level() + ", " + c.unit().id() + ", tile "
                                + (c.tile() >= 0 ? rel.hex(c.tile()).key() : "none") + ")");
                    }
                }
                return 1;
            }
            index = m.resolved().tile();
            query.put("place", target.place).put("unit", m.resolved().unit().id())
                    .put("name", m.resolved().unit().name()).put("level", m.resolved().unit().level());
            int pointOnSurface = PlaceMatcher.tileOf(rel, m.resolved().unit());
            if (pointOnSurface >= 0) {
                query.put("pointOnSurfaceTile", rel.hex(pointOnSurface).key());
            }
        } else {
            OptionalInt i = rel.indexOf(hex);
            if (i.isEmpty()) {
                err.println("tile " + hex.key() + " is not part of release " + rel.manifest().releaseId());
                return 1;
            }
            index = i.getAsInt();
            if (point != null) {
                query.putArray("xy").add(point[0]).add(point[1]);
            } else {
                query.put("tile", target.tile.trim());
            }
        }
        ObjectNode report = TileReport.build(rel, index, lang, query);
        out.print(json ? TileReport.json(report) : TileReport.text(report));
        return 0;
    }
}
