package dev.atlas4x.cli.publish;

import dev.atlas4x.cli.common.Files2;
import dev.atlas4x.cli.common.Workspace;
import dev.atlas4x.cli.facts.FactsSchema;
import dev.atlas4x.cli.stage.Db;
import io.agroal.api.AgroalDataSource;
import jakarta.enterprise.inject.Instance;
import jakarta.inject.Inject;
import java.nio.file.Path;
import java.util.Map;
import java.util.TreeMap;
import java.util.concurrent.Callable;
import picocli.CommandLine.Command;
import picocli.CommandLine.Option;

@Command(name = "relief", mixinStandardHelpOptions = true,
        description = "Print the DEM path for the world's completed facts run, or validate a relief product and print its pin.")
public class ReliefCommand implements Callable<Integer> {
    @Option(names = "--world", required = true, description = "World id.")
    String world;

    @Option(names = "--root", description = "Repository root.")
    Path root;

    @Option(names = "--pin", description = "Validate the local relief product and print the world pin.")
    boolean pin;

    @Option(names = "--public", description = "With --pin, hash the public index without generator.device.")
    boolean publicAudience;

    @Inject
    Instance<AgroalDataSource> dataSource;

    @Override
    public Integer call() throws Exception {
        Workspace ws = Workspace.load(root, world);
        Path dem = Relief.factsDem(new Db(dataSource.get()), FactsSchema.schemaFor(world), ws.paths().root());
        if (!pin) {
            System.out.println(dem);
            return 0;
        }
        Path product = Relief.productDir(ws.paths().root(), world);
        Relief.Plan plan = Relief.plan(product, world, Files2.sha256(dem), ws.world().bbox().epsg3035WithHalo(0));
        Map<String, String> hashes = new TreeMap<>();
        hashes.put(Relief.INDEX, "sha256:" + Files2.sha256(plan.indexText(publicAudience)));
        for (var tile : plan.tiles().entrySet()) {
            hashes.put(tile.getKey(), "sha256:" + Files2.sha256(tile.getValue()));
        }
        System.out.println(Relief.bundleDigest(hashes));
        return 0;
    }
}
