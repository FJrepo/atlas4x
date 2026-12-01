package dev.atlas4x.cli;

import dev.atlas4x.cli.compare.CompareCommand;
import dev.atlas4x.cli.diff.DiffCommand;
import dev.atlas4x.cli.fetch.FetchCommand;
import dev.atlas4x.cli.grid.GridCommand;
import dev.atlas4x.cli.inspect.InspectCommand;
import dev.atlas4x.cli.publish.PublishCommand;
import dev.atlas4x.cli.publish.PublicAdvisorsCommand;
import dev.atlas4x.cli.publish.ReliefCommand;
import dev.atlas4x.cli.reconcile.ReconcileCommand;
import dev.atlas4x.cli.render.RenderCommand;
import dev.atlas4x.cli.rules.DeriveCommand;
import dev.atlas4x.cli.sources.SourcesCommand;
import dev.atlas4x.cli.stage.StageCommand;
import dev.atlas4x.cli.verify.VerifyCommand;
import io.quarkus.picocli.runtime.annotations.TopCommand;
import picocli.CommandLine.Command;

/**
 * Root of the {@code atlas} CLI. Subcommands (fetch, stage, reconcile, derive, verify, publish, render, inspect,
 * diff, sources, grid) are registered here as they are implemented; see docs/pipeline.md#running-it.
 */
@TopCommand
@Command(name = "atlas", mixinStandardHelpOptions = true, version = "atlas 0.1.0-SNAPSHOT",
        description = "Atlas4X data pipeline: builds static world releases from public data.",
        subcommands = {GridCommand.class, SourcesCommand.class, FetchCommand.class, StageCommand.class,
                ReconcileCommand.class, DeriveCommand.class, PublishCommand.class, VerifyCommand.class, RenderCommand.class,
                InspectCommand.class, CompareCommand.class, DiffCommand.class, ReliefCommand.class,
                PublicAdvisorsCommand.class})
public class AtlasCommand {
}
