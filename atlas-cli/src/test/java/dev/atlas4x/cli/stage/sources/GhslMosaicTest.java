package dev.atlas4x.cli.stage.sources;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import dev.atlas4x.cli.common.AtlasPaths;
import dev.atlas4x.cli.common.Files2;
import dev.atlas4x.cli.fetch.LockFile;
import dev.atlas4x.cli.stage.Db;
import dev.atlas4x.cli.stage.SourceReport;
import dev.atlas4x.cli.stage.StageContext;
import dev.atlas4x.cli.stage.Tools;
import dev.atlas4x.cli.world.RegistryAndWorldTest;
import dev.atlas4x.cli.world.World;
import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.Connection;
import java.util.Comparator;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.TreeMap;
import java.util.stream.Stream;
import java.util.zip.ZipEntry;
import java.util.zip.ZipOutputStream;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.Assumptions;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.postgresql.ds.PGSimpleDataSource;

/**
 * GHSL mosaics (a former blocker): two synthetic source tiles of one product/epoch meeting at a seam inside the release
 * bbox are mosaicked and warped once, conserving the total across the seam; with one tile deliberately missing, the
 * staged raster keeps NoData there (not 0) and the coverage check reports it. Runs {@link GhslStager} through GDAL
 * (scripts/gdal.sh) into a scratch schema of this worktree's database (never {@code stg_ghsl}); skipped unless
 * ATLAS_JDBC_URL is set and the database is reachable.
 *
 * <pre>
 * release bbox x 4300000–4302000, y 2680000–2682000 (halo 0), 100 m pixels
 * tile R4_C19: x 4299000–4301000, every pixel 1     tile R4_C20: x 4301000–4303000, every pixel 2
 * expected core total: 10·20·1 + 10·20·2 = 600
 * </pre>
 */
class GhslMosaicTest {

    static final Path ROOT = RegistryAndWorldTest.ROOT;
    static final String WORLD = "ghsl-mosaic-it";
    static final String SCHEMA = "stg_ghsl_mosaic_test";
    static Db db;
    static Path dataDir = ROOT.resolve("data");

    @BeforeEach
    void connect() throws Exception {
        if (db != null) {
            return;
        }
        String url = System.getenv("ATLAS_JDBC_URL");
        Assumptions.assumeTrue(url != null && !url.isBlank(), "ATLAS_JDBC_URL not set: run source <(scripts/worktree-env.sh)");
        PGSimpleDataSource ds = new PGSimpleDataSource();
        ds.setURL(url);
        ds.setUser(env("ATLAS_DB_USER", dotEnv("POSTGRES_USER", "atlas")));
        ds.setPassword(env("ATLAS_DB_PASSWORD", dotEnv("POSTGRES_PASSWORD", "")));
        try (Connection c = ds.getConnection()) {
            Assumptions.assumeTrue(c.isValid(5), "database not reachable");
        } catch (java.sql.SQLException e) {
            Assumptions.abort("database not reachable: " + e.getMessage());
        }
        db = new Db(ds);
    }

    @AfterAll
    static void cleanUp() throws Exception {
        if (db != null) {
            db.exec("DROP SCHEMA IF EXISTS " + SCHEMA + " CASCADE");
        }
        Path dir = dataDir.resolve("staging").resolve(WORLD);
        if (Files.exists(dir)) {
            try (Stream<Path> s = Files.walk(dir)) {
                s.sorted(Comparator.reverseOrder()).forEach(p -> p.toFile().delete());
            }
        }
    }

    @Test
    void twoTilesAreMosaickedAcrossTheSeamAndAMissingTileStaysNoData() throws Exception {
        World world = new World(1, WORLD, "GHSL mosaic test", "eu3035-hex5k-v1",
                new World.Bbox(List.of(4300000.0, 2680000.0, 4302000.0, 2682000.0), List.of(9.6, 47.3, 9.7, 47.4),
                        List.of(9.5, 47.2, 9.8, 47.5)), 0, List.of(), List.of());
        AtlasPaths paths = new AtlasPaths(ROOT, dataDir.resolve("staging").resolve(WORLD).resolve("cache"), dataDir);
        Tools tools = new Tools(ROOT, Tools.dbNameOf(System.getenv("ATLAS_JDBC_URL")), l -> { });
        Path src = dataDir.resolve("staging").resolve(WORLD).resolve("src");
        Files.createDirectories(src);
        Map<String, LockFile.Entry> lock = new TreeMap<>();
        for (String[] asset : new String[][] {{"built-s", "GHS_BUILT_S"}, {"built-s-nres", "GHS_BUILT_S_NRES"},
                {"pop", "GHS_POP"}}) {
            for (String[] tile : new String[][] {{"R4_C19", "4299000", "1"}, {"R4_C20", "4301000", "2"}}) {
                String base = asset[1] + "_E2020_GLOBE_R2023A_54009_100_V1_0_" + tile[0];
                Path tif = syntheticTile(tools, src, base, Double.parseDouble(tile[1]), Integer.parseInt(tile[2]));
                Path zip = paths.rawFile("ghsl", asset[0], base + ".zip");
                zip(tif, zip);
                lock.put("ghsl/" + asset[0] + "/" + base + ".zip", new LockFile.Entry("ghsl", asset[0], base + ".zip",
                        "https://example.invalid/" + base + ".zip", null, null, Files.size(zip), Files2.sha256(zip)));
            }
        }

        // both tiles: one mosaic, one warp, the seam conserves the total
        StageContext ctx = new StageContext(world, paths, lock, db, tools, l -> { });
        SourceReport r = stage(ctx);
        Map<String, Object> pop = db.one("SELECT tiles, source_sum, staged_sum, within_tolerance, coverage, "
                + "coverage_complete FROM " + SCHEMA + ".sum_check WHERE asset = 'pop' AND epoch = '2020'");
        assertEquals(List.of("R4_C19", "R4_C20"), pop.get("tiles"));
        assertEquals(600.0, ((Number) pop.get("staged_sum")).doubleValue(), 1e-6, pop.toString());
        assertEquals(600.0, ((Number) pop.get("source_sum")).doubleValue(), 1e-6, pop.toString());
        assertEquals(true, pop.get("within_tolerance"));
        assertEquals(true, pop.get("coverage_complete"), pop.toString());
        assertEquals(3L, db.count("SELECT count(*) FROM " + SCHEMA + ".sum_check"), "one row per product and epoch");
        assertEquals(1L, db.count("SELECT count(*) FROM " + SCHEMA + ".raster_product WHERE name = 'pop_2020_3035_100m.tif'"));
        assertTrue(r.warnings().isEmpty(), r.warnings().toString());

        // the eastern tile deliberately missing: NoData on that side (not 0), coverage reported and warned
        lock.keySet().removeIf(k -> k.contains("R4_C20"));
        r = stage(new StageContext(world, paths, lock, db, tools, l -> { }));
        pop = db.one("SELECT tiles, staged_sum, coverage, coverage_complete FROM " + SCHEMA
                + ".sum_check WHERE asset = 'pop'");
        assertEquals(List.of("R4_C19"), pop.get("tiles"));
        assertEquals(200.0, ((Number) pop.get("staged_sum")).doubleValue(), 1e-6);
        assertEquals(false, pop.get("coverage_complete"));
        assertEquals(0.5, ((Number) pop.get("coverage")).doubleValue(), 1e-9, "half of bbox + halo has no source");
        assertTrue(r.warnings().stream().anyMatch(w -> w.contains("cover only 50.000 %")), r.warnings().toString());
        // the staged pixels east of the seam are NoData (-1), none of them 0
        Path staged = ctx.stagingDir().resolve("ghsl/pop_2020_3035_100m.tif");
        String east = tools.gdal("gdallocationinfo", "-valonly", "-geoloc", staged.toString(), "4301550", "2681050");
        String west = tools.gdal("gdallocationinfo", "-valonly", "-geoloc", staged.toString(), "4300550", "2681050");
        assertEquals("-1", east.trim());
        assertEquals("1", west.trim());
        assertFalse(GhslStager.byEpoch(List.of(Path.of("GHS_POP_E2020_x_R4_C20.zip"), Path.of("GHS_POP_E2020_x_R4_C19.zip")))
                .get("2020").getFirst().toString().contains("C20"), "tiles of one epoch are sorted by tile id");
    }

    private static SourceReport stage(StageContext ctx) throws Exception {
        db.exec("DROP SCHEMA IF EXISTS " + SCHEMA + " CASCADE; CREATE SCHEMA " + SCHEMA);
        SourceReport r = new SourceReport("ghsl", SCHEMA);
        new GhslStager().stage(ctx, r);
        return r;
    }

    /** A 20 × 40 pixel GeoTIFF (100 m, EPSG:3035) with every pixel = {@code value}, NoData -200 as in GHSL. */
    private static Path syntheticTile(Tools tools, Path dir, String base, double x0, int value) throws Exception {
        StringBuilder asc = new StringBuilder(String.format(Locale.ROOT,
                "ncols 20%nnrows 40%nxllcorner %.1f%nyllcorner 2679000.0%ncellsize 100%nNODATA_value -200%n", x0));
        for (int row = 0; row < 40; row++) {
            asc.append((value + " ").repeat(20).trim()).append('\n');
        }
        Path a = dir.resolve(base + ".asc");
        Files.writeString(a, asc);
        Path tif = dir.resolve(base + ".tif");
        Files.deleteIfExists(tif);
        tools.gdal("gdal_translate", "-q", "-a_srs", "EPSG:3035", "-ot", "Float32", "-of", "GTiff", a.toString(),
                tif.toString());
        return tif;
    }

    private static void zip(Path tif, Path zip) throws Exception {
        Files.createDirectories(zip.getParent());
        try (ZipOutputStream z = new ZipOutputStream(Files.newOutputStream(zip))) {
            z.putNextEntry(new ZipEntry(tif.getFileName().toString()));
            Files.copy(tif, z);
            z.closeEntry();
        }
    }

    static String env(String name, String fallback) {
        String v = System.getenv(name);
        return v == null || v.isBlank() ? fallback : v;
    }

    static String dotEnv(String key, String fallback) {
        try {
            for (String line : Files.readAllLines(ROOT.resolve(".env"))) {
                if (line.startsWith(key + "=")) {
                    return line.substring(key.length() + 1).replaceAll("^\"|\"$", "");
                }
            }
        } catch (java.io.IOException e) {
            // no .env: fall through
        }
        return fallback;
    }
}
