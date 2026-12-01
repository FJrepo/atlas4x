package dev.atlas4x.cli.sources;

import dev.atlas4x.cli.common.Workspace;
import dev.atlas4x.cli.registry.Registry;
import java.nio.file.Path;
import java.util.concurrent.Callable;
import picocli.CommandLine.Command;
import picocli.CommandLine.Option;

/** {@code atlas sources list}. */
@Command(name = "list", mixinStandardHelpOptions = true, description = "List the registered sources.")
public class SourcesListCommand implements Callable<Integer> {

    @Option(names = "--root", description = "Repository root (default: $ATLAS_ROOT or the nearest parent with sources.yaml)")
    Path root;

    @Override
    public Integer call() throws Exception {
        Workspace ws = Workspace.load(root, null);
        Registry r = ws.registry();
        String fmt = "%-34s %-9s %-10s %-12s %-9s %6s  %s%n";
        System.out.printf(fmt, "ID", "TIER", "ACCESS", "REDISTRIB.", "AUDIT", "ASSETS", "LICENCE");
        for (Registry.Source s : r.sources()) {
            System.out.printf(fmt, s.id(), s.tier(), s.access().mode(), s.redistribution(),
                    s.audit() == null ? "-" : s.audit().status(), s.download().size(), s.licence().name());
        }
        System.out.printf("%d sources (registry schema v%d, audited %s)%n", r.sources().size(), r.schemaVersion(),
                r.auditedOn());
        return 0;
    }
}
