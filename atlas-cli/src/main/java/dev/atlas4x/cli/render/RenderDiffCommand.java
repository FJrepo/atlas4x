package dev.atlas4x.cli.render;

import dev.atlas4x.cli.release.Release;
import dev.atlas4x.cli.release.ReleaseFormatException;
import dev.atlas4x.cli.release.ReleaseAliases;
import dev.atlas4x.cli.release.ReleaseReader;
import java.io.PrintWriter;
import java.nio.file.Path;
import java.util.concurrent.Callable;
import picocli.CommandLine.Command;
import picocli.CommandLine.Model.CommandSpec;
import picocli.CommandLine.Option;
import picocli.CommandLine.Spec;

/** {@code atlas render diff}: per-tile difference map of one metric between two releases, plus a text summary. */
@Command(name = "diff", mixinStandardHelpOptions = true,
        description = {"Render the per-tile difference of one metric between release A and B (B - A, or relative "
                + "with --relative) to a PNG and print a summary: changed tiles, max increase/decrease with q_r.",
            "Tiles present in only one release are marked. Exit codes: 0 ok, 1 invalid release or metric, 2 usage error."})
public class RenderDiffCommand implements Callable<Integer> {

    @Spec
    CommandSpec spec;

    @Option(names = "--a", required = true, paramLabel = "<dir|alias>", description = "Release A (before).")
    Path a;

    @Option(names = "--b", required = true, paramLabel = "<dir|alias>", description = "Release B (after).")
    Path b;

    @Option(names = "--metric", required = true, paramLabel = "<id>", description = "Metric id, e.g. pop.total.")
    String metric;

    @Option(names = "--relative", description = "Relative difference (B - A) / |A| instead of B - A.")
    boolean relative;

    @Option(names = "--bbox", paramLabel = "minX,minY,maxX,maxY",
            description = "Map extent in EPSG:3035 metres (default: all tiles of both releases).")
    String bbox;

    @Option(names = "--width", defaultValue = "1600", paramLabel = "<px>", description = "Image width in pixels (default: ${DEFAULT-VALUE}).")
    int width;

    @Option(names = "--lang", defaultValue = "en", paramLabel = "de|en", description = "Label language (default: ${DEFAULT-VALUE}).")
    String lang;

    @Option(names = "--out", required = true, paramLabel = "<file.png>", description = "Output PNG file.")
    Path out;

    @Override
    public Integer call() throws Exception {
        RenderCommand.checkLang(spec, lang);
        RenderCommand.checkWidth(spec, width);
        double[] box = bbox == null ? null : RenderCommand.parseBbox(spec, bbox);
        PrintWriter err = spec.commandLine().getErr();
        PrintWriter outW = spec.commandLine().getOut();
        Release ra;
        Release rb;
        try {
            ra = ReleaseReader.read(ReleaseAliases.resolve(a, null));
            rb = ReleaseReader.read(ReleaseAliases.resolve(b, null));
        } catch (ReleaseFormatException | java.io.IOException | IllegalArgumentException e) {
            err.println(e.getMessage());
            return 1;
        }
        ra.warnings().forEach(w -> err.println("warning: A: " + w));
        rb.warnings().forEach(w -> err.println("warning: B: " + w));
        DiffScene.Result result;
        MapRenderer renderer;
        try {
            result = DiffScene.build(ra, rb, metric, relative, lang, box);
            renderer = new MapRenderer(result.scene(), width);
        } catch (IllegalArgumentException e) {
            err.println("diff failed: " + e.getMessage());
            return 1;
        }
        SceneSupport.writeAtomically(out, renderer.renderPng());
        outW.print(result.summary().text());
        outW.printf("wrote %s (%dx%d)%n", out, renderer.layout().width(), renderer.layout().height());
        return 0;
    }
}
