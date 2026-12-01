package dev.atlas4x.cli.verify;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import dev.atlas4x.cli.publish.FactsDigest;
import dev.atlas4x.cli.publish.FactsRegistry;
import dev.atlas4x.cli.registry.Registry;
import dev.atlas4x.cli.release.Release;
import dev.atlas4x.cli.release.SyntheticRelease;
import dev.atlas4x.cli.world.RegistryAndWorldTest;
import dev.atlas4x.core.grid.Hex;
import java.io.IOException;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import tools.jackson.databind.node.ObjectNode;

/**
 * {@code atlas verify}: one facts id = one data state, recorded in the facts registry and shared by all releases of a
 * releases directory; legacy releases without a facts digest are LEGACY unless strict.
 */
class FactsIdentityTest {

    static Registry sources;

    @TempDir
    Path tmp;

    @BeforeAll
    static void load() throws IOException {
        sources = Registry.load(RegistryAndWorldTest.ROOT.resolve("sources.yaml"));
    }

    Path release(String id, String facts, Double pop, boolean withDigest) throws IOException {
        Path dir = tmp.resolve("releases").resolve(id);
        Hex h = SyntheticRelease.baseHexes().get(3);
        SyntheticRelease.write(dir, new SyntheticRelease.Variant(id, false, false,
                pop == null ? Map.of() : Map.of(h, pop)));
        ObjectNode m = SyntheticRelease.readObject(dir.resolve("manifest.json"));
        m.put("facts", facts);
        m.put("world", "w");
        if (withDigest) {
            m.put("factsDigest", FactsDigest.of(dir, sources));
        }
        SyntheticRelease.writeJson(dir.resolve("manifest.json"), m);
        return dir;
    }

    static FactsRegistry registry(String id, String digest, String status) {
        return FactsRegistry.empty().with(new FactsRegistry.Entry(id, "w", digest, status, "note"));
    }

    List<Verifier.Check> verify(Path dir, FactsRegistry facts, boolean strict) {
        List<Verifier.Check> out = new ArrayList<>();
        Verifier v = new Verifier(out::add);
        Release rel = v.verifyFiles(dir);
        out.clear();
        v.factsIdentity(dir, rel, dir.getParent(), sources, facts, strict);
        return out;
    }

    static boolean ok(List<Verifier.Check> checks, String name) {
        return checks.stream().filter(c -> c.name().equals(name)).allMatch(Verifier.Check::ok)
                && checks.stream().anyMatch(c -> c.name().equals(name));
    }

    static boolean legacy(List<Verifier.Check> checks, String name) {
        return ok(checks, name) && checks.stream().filter(c -> c.name().equals(name))
                .allMatch(c -> c.detail().startsWith(Verifier.LEGACY));
    }

    @Test
    void releasesSharingAFactsIdMustShareTheDigest() throws IOException {
        Path a = release("w-1.0+facts", "w-1.0", null, true);
        release("w-1.0+rules-0.1.0", "w-1.0", null, true);
        release("other-1.0+facts", "other-1.0", 7.0, true);
        FactsRegistry facts = registry("w-1.0", FactsDigest.recorded(a), FactsRegistry.ACTIVE);
        List<Verifier.Check> c = verify(a, facts, true);
        assertTrue(ok(c, "facts digest") && ok(c, "facts registry") && ok(c, "facts id"), c.toString());
        assertFalse(legacy(c, "facts digest"), c.toString());
        // a world view of the same facts id with other data
        release("w-1.0+rules-0.2.0", "w-1.0", 4242.0, true);
        c = verify(a, facts, true);
        assertTrue(ok(c, "facts digest") && ok(c, "facts registry"), c.toString());
        assertFalse(ok(c, "facts id"), c.toString());
        assertTrue(c.toString().contains("w-1.0+rules-0.2.0"), c.toString());
    }

    @Test
    void retiredUnregisteredAndOtherDigestFail() throws IOException {
        Path a = release("w-1.0+facts", "w-1.0", null, true);
        String d = FactsDigest.recorded(a);
        assertFalse(ok(verify(a, registry("w-1.0", d, FactsRegistry.RETIRED), false), "facts registry"));
        assertFalse(ok(verify(a, registry("w-1.0", null, FactsRegistry.RETIRED), false), "facts registry"));
        assertFalse(ok(verify(a, FactsRegistry.empty(), false), "facts registry"));
        assertFalse(ok(verify(a, registry("w-1.0", "sha256:" + "0".repeat(64), FactsRegistry.ACTIVE), false),
                "facts registry"));
        assertFalse(ok(verify(a, FactsRegistry.empty().with(new FactsRegistry.Entry("w-1.0", "v", d,
                FactsRegistry.ACTIVE, null)), false), "facts registry"));
        List<Verifier.Check> c = verify(a, registry("w-1.0", d, FactsRegistry.RETIRED), false);
        assertTrue(c.toString().contains("RETIRED") && c.toString().contains("note"), c.toString());
    }

    @Test
    void aWrongFactsDigestFails() throws IOException {
        Path a = release("w-1.0+facts", "w-1.0", null, true);
        String d = FactsDigest.recorded(a);
        ObjectNode m = SyntheticRelease.readObject(a.resolve("manifest.json"));
        m.put("factsDigest", "sha256:" + "0".repeat(64));
        SyntheticRelease.writeJson(a.resolve("manifest.json"), m);
        List<Verifier.Check> c = verify(a, registry("w-1.0", d, FactsRegistry.ACTIVE), false);
        assertFalse(ok(c, "facts digest"), c.toString());
        assertFalse(ok(c, "facts registry"), c.toString());
    }

    @Test
    void aLegacyReleaseIsLegacyUnlessStrict() throws IOException {
        Path a = release("w-1.0+facts", "w-1.0", null, false);
        assertEquals(null, FactsDigest.recorded(a));
        // a retired legacy id (the archived pre-hardening releases): a warning, not a failure
        List<Verifier.Check> c = verify(a, registry("w-1.0", null, FactsRegistry.RETIRED), false);
        assertTrue(legacy(c, "facts digest") && legacy(c, "facts registry") && ok(c, "facts id"), c.toString());
        c = verify(a, FactsRegistry.empty(), false);
        assertTrue(legacy(c, "facts digest") && legacy(c, "facts registry"), c.toString());
        // --strict (the closeout, for the releases it builds)
        c = verify(a, registry("w-1.0", null, FactsRegistry.RETIRED), true);
        assertFalse(ok(c, "facts digest"), c.toString());
        assertFalse(ok(c, "facts registry"), c.toString());
        // a digest of definition 1 (facts files only, the first hardening) is legacy as well
        ObjectNode m = SyntheticRelease.readObject(a.resolve("manifest.json"));
        m.put("factsDigest", FactsDigest.version1(FactsDigest.read(a)));
        SyntheticRelease.writeJson(a.resolve("manifest.json"), m);
        c = verify(a, registry("w-1.0", null, FactsRegistry.RETIRED), false);
        assertTrue(legacy(c, "facts digest") && legacy(c, "facts registry"), c.toString());
        assertTrue(c.toString().contains("definition 1"), c.toString());
        c = verify(a, registry("w-1.0", null, FactsRegistry.RETIRED), true);
        assertFalse(ok(c, "facts digest") || ok(c, "facts registry"), c.toString());
    }
}
