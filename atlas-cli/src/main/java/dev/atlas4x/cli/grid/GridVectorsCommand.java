package dev.atlas4x.cli.grid;

import dev.atlas4x.core.grid.HexGrid;
import java.nio.file.Path;
import java.util.concurrent.Callable;
import picocli.CommandLine.Command;
import picocli.CommandLine.Model.CommandSpec;
import picocli.CommandLine.Option;
import picocli.CommandLine.Spec;

/** {@code atlas grid vectors}: writes the deterministic cross-language grid test vectors. */
@Command(name = "vectors", mixinStandardHelpOptions = true,
        description = "Write deterministic JSON test vectors for the TypeScript and SQL grid ports.")
public class GridVectorsCommand implements Callable<Integer> {

    @Spec
    CommandSpec spec;

    @Option(names = "--out", required = true, paramLabel = "<file>", description = "Output JSON file.")
    Path out;

    @Override
    public Integer call() throws Exception {
        String json = new GridVectors(HexGrid.eu3035()).render();
        String sha = Output.write(out, json);
        spec.commandLine().getOut().printf("wrote %s (%d bytes, sha256 %s)%n", out, json.length(), sha);
        return 0;
    }
}
