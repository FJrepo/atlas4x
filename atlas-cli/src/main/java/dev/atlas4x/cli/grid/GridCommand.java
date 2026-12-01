package dev.atlas4x.cli.grid;

import picocli.CommandLine.Command;

/** {@code atlas grid}: utilities around the normative hex grid (docs/grid.md). */
@Command(name = "grid", mixinStandardHelpOptions = true,
        description = "Hex grid utilities (grid eu3035-hex5k-v1): test vectors and tile lists.",
        subcommands = {GridVectorsCommand.class, GridTilesCommand.class})
public class GridCommand {
}
