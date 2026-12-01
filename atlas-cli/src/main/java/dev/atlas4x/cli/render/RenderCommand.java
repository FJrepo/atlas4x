package dev.atlas4x.cli.render;

import dev.atlas4x.cli.release.Model;
import dev.atlas4x.cli.release.Model.Lens;
import dev.atlas4x.cli.release.Release;
import dev.atlas4x.cli.release.ReleaseFormatException;
import dev.atlas4x.cli.release.ReleaseAliases;
import dev.atlas4x.cli.release.ReleaseReader;
import dev.atlas4x.core.grid.Hex;
import java.io.PrintWriter;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.Callable;
import picocli.CommandLine.Command;
import picocli.CommandLine.Model.CommandSpec;
import picocli.CommandLine.Option;
import picocli.CommandLine.ParameterException;
import picocli.CommandLine.Spec;

/** {@code atlas render}: draws one lens of a release to a PNG (Java2D, headless, deterministic). */
@Command(name = "render", mixinStandardHelpOptions = true,
        description = {"Render one lens of a release to a PNG: tiles coloured by the lens, published lake shapes, optional line layers, "
                + "corridor edges and municipality labels, legend with tile counts, title, scale bar and north arrow. "
                + "Same input gives identical bytes.",
            "Exit codes: 0 ok, 1 invalid release or render error, 2 usage error."},
        subcommands = {RenderDiffCommand.class})
public class RenderCommand implements Callable<Integer> {

    @Spec
    CommandSpec spec;

    @Option(names = "--release", paramLabel = "<dir|alias>", description = "Release directory or alias (docs/release-format.md).")
    Path release;

    @Option(names = "--lens", paramLabel = "<id>", description = "Lens id from lenses.json (default: the manifest's defaultLens).")
    String lens;

    @Option(names = "--bbox", paramLabel = "minX,minY,maxX,maxY",
            description = "Map extent in EPSG:3035 metres (default: all tiles of the release).")
    String bbox;

    @Option(names = "--width", defaultValue = "1600", paramLabel = "<px>",
            description = "Image width in pixels (default: ${DEFAULT-VALUE}; " + MapRenderer.MIN_WIDTH + ".."
                    + MapRenderer.MAX_WIDTH + "). The height follows from the extent.")
    int width;

    @Option(names = "--labels", description = "Draw municipality names at their most populous tiles, falling back to "
            + "their point-on-surface tiles: first the most populous municipality of each region (state or NUTS 2) of "
            + "the full-coverage countries; in regional views (an admin area or tiles of 14 px and more) then the most "
            + "populous municipality of each district (or NUTS 3); then the rest by population, in three size tiers. "
            + "Lines only choose the side of a label; only other labels and the frame can drop one. The label set does "
            + "not depend on the lens.")
    boolean labels;

    @Option(names = "--corridors", description = "Draw the corridor edges of edges/corridors.json between tile centres "
            + "(road, rail, road and rail) where they touch a full-coverage tile and an impassable tile.")
    boolean corridors;

    @Option(names = "--corridor-mesh", description = "With --corridors, also draw the thin corridors between two "
            + "passable tiles (from 24 px per hex).")
    boolean corridorMesh;

    @Option(names = "--area", paramLabel = "<name|id>", description = "Frame and count tiles of an admin unit, e.g. Tirol. "
            + "With --bbox, keep that extent and allow a custom area title, e.g. Arlberg.")
    String area;

    @Option(names = "--pad", paramLabel = "<metres>", description = "Margin around an admin area "
            + "(default: 2% of its longer side; use with --area and without --bbox).")
    Double pad;

    @Option(names = "--title", paramLabel = "<text>", description = "Title line instead of the derived one.")
    String title;

    @Option(names = "--lines", split = ",", paramLabel = "<layer>",
            description = "Line layers in draw order (rivers, borders-municipality, roads-major, rail, …) or 'all'. "
                    + "Country borders (borders-country) are drawn above other overlays.")
    List<String> lines = new ArrayList<>();

    @Option(names = "--select", paramLabel = "q_r", description = "Outline this tile.")
    String select;

    @Option(names = "--lang", defaultValue = "en", paramLabel = "de|en", description = "Label language (default: ${DEFAULT-VALUE}).")
    String lang;

    @Option(names = "--out", paramLabel = "<file.png>", description = "Output PNG file.")
    Path out;

    @Override
    public Integer call() throws Exception {
        if (release == null || out == null) {
            throw new ParameterException(spec.commandLine(), "atlas render needs --release and --out "
                    + "(or use 'atlas render diff')");
        }
        checkLang(spec, lang);
        checkWidth(spec, width);
        if (corridorMesh && !corridors) {
            throw new ParameterException(spec.commandLine(), "--corridor-mesh needs --corridors");
        }
        double[] box = bbox == null ? null : parseBbox(spec, bbox);
        if (pad != null && (!Double.isFinite(pad) || pad < 0 || area == null || box != null)) {
            throw new ParameterException(spec.commandLine(), "--pad must be finite and non-negative and needs --area without --bbox");
        }
        Hex selected = null;
        if (select != null) {
            try {
                selected = Hex.parseKey(select.trim());
            } catch (IllegalArgumentException e) {
                throw new ParameterException(spec.commandLine(), "--select must be q_r, e.g. 860_545: " + select);
            }
        }
        PrintWriter err = spec.commandLine().getErr();
        PrintWriter outW = spec.commandLine().getOut();
        Release rel;
        try {
            rel = ReleaseReader.read(ReleaseAliases.resolve(release, null));
        } catch (ReleaseFormatException | java.io.IOException | IllegalArgumentException e) {
            err.println(e.getMessage());
            return 1;
        }
        rel.warnings().forEach(w -> err.println("warning: " + w));
        AdminArea adminArea = null;
        if (area != null) {
            try {
                var unit = AdminArea.find(rel.units(), area);
                if (unit != null) {
                    adminArea = AdminArea.from(rel, unit);
                    if (box == null) {
                        box = adminArea.bbox(rel, pad);
                    }
                } else if (box == null) {
                    throw new IllegalArgumentException("unknown --area '" + area + "'; use a release admin unit name or ID");
                }
            } catch (IllegalArgumentException e) {
                throw new ParameterException(spec.commandLine(), e.getMessage());
            }
        }
        String lensId = lens != null ? lens : rel.manifest().defaultLens();
        if (lensId == null) {
            throw new ParameterException(spec.commandLine(), "--lens is required (the manifest has no defaultLens); "
                    + "lenses: " + lensIds(rel));
        }
        Lens l = rel.lens(lensId);
        if (l == null) {
            throw new ParameterException(spec.commandLine(), "unknown lens '" + lensId + "'; lenses: " + lensIds(rel));
        }
        List<String> layers = resolveLines(rel);
        if (selected != null && rel.indexOf(selected).isEmpty()) {
            err.println("warning: selected tile " + selected.key() + " is not part of this release");
        }
        if (labels && rel.units().stream().noneMatch(u -> "municipality".equals(u.level()))) {
            err.println("warning: --labels: the release has no municipality units");
        }
        List<Scene.SceneEdge> edges = null;
        if (corridors) {
            if (!CorridorEdges.available(rel)) {
                err.println("warning: --corridors: the release has no edges/corridors.json");
                edges = List.of();
            } else {
                try {
                    CorridorEdges.Result result = CorridorEdges.read(rel);
                    if (result.skipped() > 0) {
                        err.println("warning: --corridors: skipped " + result.skipped()
                                + " rows with an unknown tile, direction or kind");
                    }
                    edges = corridorMesh ? result.edges()
                            : result.edges().stream().filter(Scene.SceneEdge::keyEdge).toList();
                } catch (java.io.IOException e) {
                    err.println(e.getMessage());
                    return 1;
                }
            }
        }
        Scene scene = LensScene.build(rel, l, new LensScene.Options(lang, box, labels, layers, selected, edges, area,
                title, adminArea));
        MapRenderer renderer;
        try {
            renderer = new MapRenderer(scene, width);
        } catch (IllegalArgumentException e) {
            err.println("render failed: " + e.getMessage());
            return 1;
        }
        byte[] png = renderer.renderPng();
        SceneSupport.writeAtomically(out, png);
        outW.printf("wrote %s (%dx%d, lens %s, %s release tiles)%n", out, renderer.layout().width(),
                renderer.layout().height(), l.id(), SceneSupport.num(rel.tileCount()));
        return 0;
    }

    private List<String> resolveLines(Release rel) {
        List<String> out = new ArrayList<>();
        for (String raw : lines) {
            String name = raw.trim();
            if (name.isEmpty()) {
                continue;
            }
            if ("all".equals(name)) {
                for (String n : SceneSupport.LINE_ORDER) {
                    if (rel.lines().containsKey(n) && !out.contains(n)) {
                        out.add(n);
                    }
                }
                for (String n : rel.lines().keySet()) {
                    if (!out.contains(n)) {
                        out.add(n);
                    }
                }
                continue;
            }
            if (!rel.lines().containsKey(name)) {
                throw new ParameterException(spec.commandLine(), "unknown line layer '" + name
                        + "'; this release has: " + (rel.lines().isEmpty() ? "none" : String.join(", ", rel.lines().keySet())));
            }
            if (!out.contains(name)) {
                out.add(name);
            }
        }
        return out;
    }

    private static String lensIds(Release rel) {
        return String.join(", ", rel.lenses().stream().map(Lens::id).toList());
    }

    static void checkLang(CommandSpec spec, String lang) {
        if (!Model.LANGUAGES.contains(lang)) {
            throw new ParameterException(spec.commandLine(), "--lang must be de or en: " + lang);
        }
    }

    static void checkWidth(CommandSpec spec, int width) {
        if (width < MapRenderer.MIN_WIDTH || width > MapRenderer.MAX_WIDTH) {
            throw new ParameterException(spec.commandLine(), "--width must be in " + MapRenderer.MIN_WIDTH + ".."
                    + MapRenderer.MAX_WIDTH + ": " + width);
        }
    }

    static double[] parseBbox(CommandSpec spec, String value) {
        try {
            return SceneSupport.parseBbox(value);
        } catch (IllegalArgumentException e) {
            throw new ParameterException(spec.commandLine(), e.getMessage());
        }
    }
}
