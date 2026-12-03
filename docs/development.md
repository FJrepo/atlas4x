# Developing Atlas4X

## Toolchain

The supported development platform is **Linux x86_64**. The scripts use GNU coreutils, Linux
`/proc` and `ss` where they inspect local processes or ports.

| Tool | Version or requirement | Used for |
| --- | --- | --- |
| Bash, Git, GNU Make and GNU coreutils | Current stable distribution packages | Setup, build and repository scripts |
| Node.js and npm | Node `^22.22.3 \|\| ^24.15.0 \|\| >=26.0.0`, npm `11.12.1` per [web/package.json](../web/package.json). [CI](../.github/workflows/ci.yml) uses Node `24.22.3` | Angular 22, Prettier and Playwright |
| Java | 25 LTS | CLI and Java tests |
| Maven wrapper | `./mvnw` downloads Maven 3.9.16 | Java build |
| Docker Engine or Desktop with Compose v2 | Pinned images in [docker/compose.yml](../docker/compose.yml) | PostGIS, GDAL, osmium-tool, gitleaks and ShellCheck |
| `jq`, `curl`, `python3`, `tar`, `sha256sum`, `zip` | Distribution packages | CLI checks, smoke tests, relief and site tooling |
| Blender | 5.3.0 via `scripts/blender.sh` | Headless asset and relief generation |
| `ffmpeg` with libwebp and libopus, `flock` (util-linux) | Distribution packages | Advisor asset generation |
| Disk | At least 30 GB free recommended for real data | Downloads and PostGIS staging |

## Local setup

Run these commands from the repository root. The CLI wrapper reads the local database settings.
`make doctor` checks the toolchain and service availability.

```bash
make setup
make up
./mvnw -B -DskipTests package
scripts/atlas.sh --help
```

For the browser app, run `make mock` and `make web`. The main worktree uses port 47342.
Linked worktrees look for an existing server in that checkout or a free port in 47700–47899.
Set `ATLAS_WEB_PORT` to choose a port explicitly. For a real-data build, start with the
[fixture pipeline](pipeline.md#running-it). The [upstream refresh procedure](pipeline.md#rebuild-from-current-upstream-inputs)
explains how to assign a fresh facts ID when the source bytes have changed.

## Database tests

The CI PostGIS job starts with an empty atlas database on the same PostGIS image digest as
[`docker/compose.yml`](../docker/compose.yml). The tests generate small SQL, CSV, GeoJSON and raster
inputs as needed, using the pinned GDAL image for staging and raster processing. The job runs
`AllocationPipelineTest`, `GhslMosaicTest`, `LakeAndCrossCheckTest`, `PublishRegistryTest`,
`RebuildScratchTest`, `StageIntegrationTest`, `StagingGenerationsTest`, `SuppressionTest` and `ViennaPopulationTest`.

After `make setup` and `make up`, run `make test-java`. It loads the worktree's database environment
and lists classes with skipped tests at the end. For the real-fixture checks, run
`make fixture` before `ReconcileStagingCommandTest`. Reconcile and derive the fixture with the
default ruleset before running `ExplorerWriterTest.fixtureMatchesDatabaseAndIsDeterministic`.
Those two checks require downloaded source data and are outside the CI PostGIS job.

## Web CI

The GitHub Actions web job runs unit tests, checks TypeScript grid parity against the shared
vectors, builds the production app and runs only the Playwright tests tagged `@smoke` with
synthetic editions and `CI=true`. Run `make e2e-smoke` for the browser tier.
The [web README](../web/README.md#checks) shows how to reproduce the full web job locally.

## Local browser release gate

Run the full browser suite on local hardware with the required editions installed.

```bash
make e2e
```

After assembling the site with `scripts/build-site.sh` as described under [Publishing](#publishing),
run the public-site browser suite against the assembled `data/site` as part of the same release gate.

```bash
ATLAS_E2E_PUBLIC=1 make e2e
```

The public suite checks the manifest digest for the embedded edition ID, the audience gate
after an alias rollover, and the strategy worker's verification of corridor data against the
manifest inventory. Its fixtures intercept browser responses without modifying the assembled site.

## Local E2E with NVIDIA WebGL

`make e2e-gpu` is an opt-in run for local rendering work. CI and both release-gate commands
use SwiftShader. The GPU run needs Linux, `bwrap` with working user namespaces, the NVIDIA
Vulkan driver and `nvidia-smi`. On a shared host, set `ATLAS_E2E_LIMITER` to a command prefix
that reserves two browser slots (the run uses two Playwright workers); empty means no limiter.
Compare timings only on an otherwise idle host.

Use `nvidia-smi --query-gpu=index,pci.bus_id,uuid --format=csv` to identify the cards. Set the
following in the environment or in the ignored `data/local/gpu.env` as unquoted `KEY=value`
lines.

| Setting | Value |
| --- | --- |
| `ATLAS_E2E_GPU_PCI` | PCI address of the target card (GPU 1 on the shared host) |
| `ATLAS_E2E_GPU_UUID` | NVIDIA UUID of the target card |
| `ATLAS_E2E_BLOCKED_GPU_PCI` | PCI address of the protected card (GPU 0 on the shared host) |

The runner only reads `/proc/locks` for `~/.cache/gpu1.lock` (it never locks it, so other small-VRAM users keep the
GPU) and uses SwiftShader if an exclusive job such as a render holds it. Hardware mode verifies the PCI and UUID, resolves DRM render nodes through
`/dev/dri/by-path`, and starts the suite in a PID namespace with only the target GPU nodes
and NVIDIA control nodes. It verifies both the NVIDIA and SwiftShader Chromium renderers at
startup. The host monitor stops this run's sandbox process group if it detects a run process on
the protected card or loses monitoring. Press **Ctrl+C** to stop the run from its terminal.

The run prints the target card's minimum sampled free memory at two-second intervals and
peak combined framebuffer use for this run's processes from one-second samples. It warns
below the 6 GiB voice-remote reserve. Raw samples are under `data/evidence/e2e-gpu/`.
Use the `@swiftshader` tag for browser tests that require exact pixel values. The GPU run
executes those once on SwiftShader with their original assertions.

E2E builds check existing mock releases when `data/releases` is a symlink. Refresh them in
the data-owning checkout with `make mock` and `npm --prefix web run mock-release -- --public`.

## Inspect a release

Use the alias for the installed default rules edition. An immutable edition ID works in its place.

```bash
scripts/atlas.sh inspect --release at --place Wien
scripts/atlas.sh render --release at --lens terrain --area Tirol --out data/renders/tirol.png
scripts/atlas.sh verify --release at-public --strict --no-db
```

## Publishing

After deriving and publishing the [public rules edition](pipeline.md#audience-and-licence-gate),
build the static site from the repository root. Supply the destination repository and HTTPS origin.

```bash
scripts/build-site.sh --github-repo OWNER/REPO --public-origin https://your-atlas.example \
  --production --legal "$HOME/private/atlas4x-legal.json"
```

The build assembles the Angular app, public release catalogue, share previews, database ZIPs
and checksums. It verifies both the assembled release directories and freshly extracted ZIPs.
Edition payloads copied onto the site must be UTF-8 JSON (`.json`) or WebP (`.webp`), with
content that matches the extension. The site embeds the active edition ID and its manifest digest
in the page. A changed manifest for that ID is rejected, and an alias can advance to another ID.
`--voices` includes the installed voice pack. Use `--previous-site DIR` and repeat
`--launched EDITION_ID` for the public editions whose links and downloads must keep working.

Every previous catalogue entry requires `--launched ID` to retain it or `--retire ID` to remove it.
Promotion rechecks the alias under the publication lock. The build compiles the verifier from its
recorded commit and writes the launcher and runtime SHA-256 digests to `data/site-artifacts/build.json`.
Keep the site snapshot, including the per-edition `releases/<edition>.build.json` provenance records.
The artifacts directory also keeps one provenance record beside each immutable ZIP. For an older build
that predates those records, keep its original ZIP and matching active-edition `build.json` together.
Set `ATLAS_PRIVATE_DENYLIST` to a file outside the repository to scan the source snapshot and Pages
output for private terms (one literal per line). Both commands warn on stderr when the variable
is unset. Set it to `none` to opt out explicitly. Only `legal/index.html` in the assembled Pages
tree is exempt from the private-term scan. The database ZIP and public source snapshot exclude
the filled page.

### Imprint and privacy configuration

Create a UTF-8 JSON file outside the repository, such as `~/private/atlas4x-legal.json`.
Restrict access to your account, for example with `chmod 600`. Replace every placeholder in the
following JSON before building.

```json
{
  "operator": "FILL IN",
  "place": "FILL IN",
  "contact": "FILL IN",
  "purpose": { "de": "FILL IN", "en": "FILL IN" }
}
```

Use the media owner's name for `operator`, their place of residence for `place`, and the contact
address for both the imprint and privacy enquiries for `contact`. Supply the site's editorial
purpose in German and English under `purpose`. The build inserts these fields as plain text in
`data/site/legal/index.html`. Use values intended for disclosure on the website. Keep the JSON
and generated page outside Git.

Pass the file to `scripts/build-site.sh` using `--legal FILE`. A real public origin or
`--production` requires the file. An example origin such as `https://your-atlas.example`
without either flag builds a preview with a bilingual configuration notice.

### Upload and deploy

Upload the database archive against its public source commit before deploying `data/site/`.
The site serves a ZIP redirect on the literal edition path (`+` unencoded; Cloudflare Pages does not match
a percent-encoded `%2B` request against redirect rules) and a same-origin checksum. The app links that form,
and the live check follows it and verifies the downloaded bytes.
Pages serves extensionless licence files as UTF-8 plain text and third-party notices as UTF-8 Markdown.

```bash
edition=$(jq -er '."at-public"' data/releases/aliases.json)
ATLAS_PUBLIC_COMMIT="$public_source_sha" scripts/release-zip.sh upload OWNER/REPO "$edition"
scripts/release-zip.sh check https://your-atlas.example
```

See the [maintenance guide](MAINTAINING.md) for retention, deployment checks and recovery.
