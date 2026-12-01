package dev.atlas4x.cli.fetch;

import dev.atlas4x.cli.common.Files2;
import dev.atlas4x.cli.common.SafeNames;
import dev.atlas4x.cli.registry.Registry;
import dev.atlas4x.cli.world.World;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

/** Expands a world's inputs into concrete download targets. */
public final class FetchPlan {

    /** One file to download into {@code raw/<source>/<asset>/<file>}. */
    public record Target(String source, String asset, String file, String url, String method, String body,
            String accept, String licence, String licenceUrl) {

        public String key() {
            return source + "/" + asset + "/" + file;
        }

        public boolean isPost() {
            return "POST".equals(method);
        }

        /** sha256 of the request body (POST queries), null for plain GETs. */
        public String requestSha256() {
            return body == null ? null : Files2.sha256(body);
        }
    }

    /** An input that is skipped (credential not configured). */
    public record Skipped(String source, String asset, String reason) {
    }

    public record Plan(List<Target> targets, List<Skipped> skipped) {
    }

    public static final String SPARQL_ACCEPT = "application/sparql-results+json";

    private FetchPlan() {
    }

    /**
     * @param onlySource restrict to one source id (null = all)
     * @param credentials configured credential names (e.g. "clms")
     */
    public static Plan plan(World world, Registry registry, Path root, String onlySource, Set<String> credentials)
            throws IOException {
        if (onlySource != null && world.inputsOf(onlySource).isEmpty()) {
            throw new IllegalArgumentException("World '" + world.id() + "' has no input from source '"
                    + onlySource + "'");
        }
        List<Target> targets = new ArrayList<>();
        List<Skipped> skipped = new ArrayList<>();
        Set<String> keys = new HashSet<>();
        List<World.Input> selectedInputs = world.inputsOf(onlySource == null ? "" : onlySource);
        for (World.Input in : world.inputs()) {
            if (in.reuseSource() != null || (onlySource != null && !in.source().equals(onlySource)
                    && selectedInputs.stream().noneMatch(reused -> in.source().equals(reused.reuseSource())
                            && in.asset().equals(reused.asset())))) {
                continue;
            }
            Registry.Source src = registry.require(in.source());
            Registry.Asset asset = src.asset(in.asset()).orElseThrow();
            if (in.requiresCredential() != null && !credentials.contains(in.requiresCredential())) {
                skipped.add(new Skipped(in.source(), in.asset(), credentialMessage(in.requiresCredential())));
                continue;
            }
            if (in.requiresCredential() != null) {
                // Authenticated acquisition is not yet implemented.
                skipped.add(new Skipped(in.source(), in.asset(), "authenticated " + in.requiresCredential()
                        + " download is not implemented yet (see docs/pipeline.md)"));
                continue;
            }
            for (World.Item item : in.itemsOrEmpty()) {
                Target t = target(world, src, asset, item, root);
                if (!keys.add(t.key())) {
                    throw new IllegalArgumentException("Two items map to the same cache file " + t.key());
                }
                targets.add(t);
            }
        }
        return new Plan(targets, skipped);
    }

    static String credentialMessage(String credential) {
        if ("clms".equals(credential)) {
            return "needs CLMS service key — see sources.yaml (set ATLAS_CLMS_SERVICE_KEY to the service-key JSON)";
        }
        return "needs credential " + credential;
    }

    static Target target(World world, Registry.Source src, Registry.Asset asset, World.Item item, Path root)
            throws IOException {
        String licence = src.licence().name();
        String licenceUrl = src.licence().url();
        // the same checks for every target (GET and SPARQL): ids and file name are safe path segments
        SafeNames.id(src.id(), "source id");
        SafeNames.id(asset.id(), "asset id");
        if (item.sparql() != null) {
            Path q = SafeNames.within(root, item.sparql());
            String file = cacheFileName(src, asset, item.file(), "sparql " + item.sparql());
            String query = expandQuery(Files.readString(q), world.bbox().wgs84WithHalo());
            return new Target(src.id(), asset.id(), file, asset.url(), "POST", query, SPARQL_ACCEPT,
                    licence, licenceUrl);
        }
        String url = UrlTemplate.expand(asset.url(), item.paramsOrEmpty());
        String file = cacheFileName(src, asset, item.file() != null ? item.file() : UrlTemplate.fileName(url), url);
        String accept = file.toLowerCase(Locale.ROOT).endsWith(".json") ? "application/json" : null;
        return new Target(src.id(), asset.id(), file, url, "GET", null, accept, licence, licenceUrl);
    }

    /** A cache file name: a safe basename ({@link SafeNames#basename}) and, if the asset lists files, one of them. */
    static String cacheFileName(Registry.Source src, Registry.Asset asset, String file, String what) {
        try {
            SafeNames.basename(file);
        } catch (IllegalArgumentException e) {
            throw new IllegalArgumentException("Bad cache file name '" + file + "' for " + what, e);
        }
        List<String> listed = asset.filesOrEmpty();
        if (!listed.isEmpty() && !listed.contains(file)) {
            throw new IllegalArgumentException(src.id() + "/" + asset.id() + ": file " + file
                    + " is not listed in sources.yaml " + listed);
        }
        return file;
    }

    /** Replaces {west} {south} {east} {north} in a query with the given WGS84 envelope. */
    static String expandQuery(String query, List<Double> wsen) {
        Map<String, String> vals = new LinkedHashMap<>();
        vals.put("west", fmt(wsen.get(0)));
        vals.put("south", fmt(wsen.get(1)));
        vals.put("east", fmt(wsen.get(2)));
        vals.put("north", fmt(wsen.get(3)));
        String out = query;
        for (Map.Entry<String, String> e : vals.entrySet()) {
            out = out.replace("{" + e.getKey() + "}", e.getValue());
        }
        return out;
    }

    private static String fmt(double d) {
        return java.math.BigDecimal.valueOf(d).stripTrailingZeros().toPlainString();
    }
}
