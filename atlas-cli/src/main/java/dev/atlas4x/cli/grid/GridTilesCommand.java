package dev.atlas4x.cli.grid;

import dev.atlas4x.core.grid.Hex;
import dev.atlas4x.core.grid.HexGrid;
import java.nio.file.Path;
import java.util.List;
import java.util.StringJoiner;
import java.util.concurrent.Callable;
import picocli.CommandLine.Command;
import picocli.CommandLine.Model.CommandSpec;
import picocli.CommandLine.Option;
import picocli.CommandLine.ParameterException;
import picocli.CommandLine.Spec;

/** {@code atlas grid tiles}: lists every tile whose cell intersects a bbox, as columnar JSON. */
@Command(name = "tiles", mixinStandardHelpOptions = true,
        description = "List all tiles whose cell intersects an EPSG:3035 bbox (order: r ascending, then q).")
public class GridTilesCommand implements Callable<Integer> {

    @Spec
    CommandSpec spec;

    @Option(names = "--bbox", required = true, paramLabel = "minX,minY,maxX,maxY",
            description = "Bounding box in EPSG:3035 metres (x = easting, y = northing).")
    String bbox;

    @Option(names = "--out", required = true, paramLabel = "<file>", description = "Output JSON file.")
    Path out;

    @Override
    public Integer call() throws Exception {
        double[] b = parseBbox(bbox);
        HexGrid grid = HexGrid.eu3035();
        List<Hex> hexes;
        try {
            hexes = grid.hexesIntersecting(b[0], b[1], b[2], b[3]);
        } catch (IllegalArgumentException e) {
            throw new ParameterException(spec.commandLine(), "invalid --bbox: " + e.getMessage(), e);
        }
        String json = render(grid.spec().id(), hexes);
        String sha = Output.write(out, json);
        spec.commandLine().getOut().printf("wrote %s (%d tiles, sha256 %s)%n", out, hexes.size(), sha);
        return 0;
    }

    double[] parseBbox(String value) {
        String[] parts = value.split(",", -1);
        if (parts.length != 4) {
            throw new ParameterException(spec.commandLine(), "--bbox needs 4 comma-separated numbers: " + value);
        }
        double[] b = new double[4];
        for (int i = 0; i < 4; i++) {
            try {
                b[i] = Double.parseDouble(parts[i].trim());
            } catch (NumberFormatException e) {
                throw new ParameterException(spec.commandLine(), "--bbox: not a number: " + parts[i]);
            }
        }
        return b;
    }

    static String render(String gridId, List<Hex> hexes) {
        StringJoiner qs = new StringJoiner(",", "[", "]");
        StringJoiner rs = new StringJoiner(",", "[", "]");
        for (Hex h : hexes) {
            qs.add(Integer.toString(h.q()));
            rs.add(Integer.toString(h.r()));
        }
        return "{\"grid\":" + Json.str(gridId) + ",\"count\":" + hexes.size() + ",\"q\":" + qs + ",\"r\":" + rs + "}\n";
    }
}
