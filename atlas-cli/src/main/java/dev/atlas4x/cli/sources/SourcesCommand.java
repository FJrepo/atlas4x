package dev.atlas4x.cli.sources;

import picocli.CommandLine.Command;

/** {@code atlas sources}: the source registry (sources.yaml). */
@Command(name = "sources", mixinStandardHelpOptions = true,
        description = "Source registry (sources.yaml): list sources, check upstream URLs against the lock.",
        subcommands = {SourcesListCommand.class, SourcesCheckCommand.class})
public class SourcesCommand {
}
