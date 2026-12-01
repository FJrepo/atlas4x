package dev.atlas4x.cli.diff;

import dev.atlas4x.cli.release.ReleaseAliases;
import dev.atlas4x.cli.release.ReleaseFormatException;
import dev.atlas4x.cli.release.ReleaseReader;
import dev.atlas4x.cli.render.RenderDiffCommand;
import java.io.IOException;
import java.net.URI;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.HashMap;
import java.util.Map;
import java.util.concurrent.Callable;
import picocli.CommandLine;
import picocli.CommandLine.Command;
import picocli.CommandLine.Model.CommandSpec;
import picocli.CommandLine.Option;
import picocli.CommandLine.Spec;

/** Markdown comparison of two static releases. */
@Command(name = "diff", mixinStandardHelpOptions = true, description = "Compare two releases in Markdown.")
public final class DiffCommand implements Callable<Integer> {
    @Spec
    CommandSpec spec;

    @Option(names = "--a", required = true, description = "Release directory or alias before the change.")
    Path a;

    @Option(names = "--b", required = true, description = "Release directory or alias after the change.")
    Path b;

    @Option(names = "--out", description = "Markdown output file (defaults to stdout).")
    Path out;

    @Option(names = "--renders", description = "Render delta PNGs for changed numeric metrics shared by both releases.")
    boolean renders;

    @Override
    public Integer call() throws Exception {
        var stderr = spec.commandLine().getErr();
        ReleaseDiff report;
        Path beforeDir;
        Path afterDir;
        try {
            beforeDir = ReleaseAliases.resolve(a, null);
            afterDir = ReleaseAliases.resolve(b, null);
            var before = ReleaseReader.read(beforeDir);
            var after = ReleaseReader.read(afterDir);
            before.warnings().forEach(warning -> stderr.println("warning: A: " + warning));
            after.warnings().forEach(warning -> stderr.println("warning: B: " + warning));
            report = new ReleaseDiff(before, after);
        } catch (ReleaseFormatException | IOException | IllegalArgumentException e) {
            stderr.println(e.getMessage());
            return 1;
        }
        Path destination = out == null ? null : out.toAbsolutePath().normalize();
        Path parent = destination == null ? Path.of("").toAbsolutePath() : destination.getParent();
        Map<String, String> links = new HashMap<>();
        if (renders) {
            Path images = parent.resolve(destination == null ? "diff-renders" : destination.getFileName() + "-renders");
            for (var metric : report.metrics()) {
                if (!metric.renderable()) {
                    continue;
                }
                Files.createDirectories(images);
                Path image = images.resolve(metric.id() + ".png");
                int status = new CommandLine(new RenderDiffCommand()).setOut(stderr).setErr(stderr)
                        .execute("--a", beforeDir.toString(), "--b", afterDir.toString(), "--metric", metric.id(),
                                "--out", image.toString());
                if (status != 0) {
                    return status;
                }
                links.put(metric.id(), new URI(null, null,
                        parent.relativize(image).toString().replace(java.io.File.separatorChar, '/'), null).toASCIIString());
            }
        }
        String markdown = report.markdown(links::get);
        if (destination == null) {
            spec.commandLine().getOut().print(markdown);
        } else {
            Files.createDirectories(parent);
            Files.writeString(destination, markdown);
        }
        return 0;
    }
}
