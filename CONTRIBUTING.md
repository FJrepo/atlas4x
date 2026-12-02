# Contributing to Atlas4X

Start with the [Quick start](README.md#quick-start) on Linux x86_64. The mock release is enough for most web changes. Use the [data pipeline](docs/pipeline.md) when a change needs real geography, staging or publication.

## Workflow

1. Open an issue for proposed features, new sources or changes to published data. Describe the problem, affected edition and expected result.
2. Create a branch from `main`. Keep changes focused, include regression coverage where behavior changes, and update the README and affected docs.
3. Run the checks below and list the commands and results in your pull request. For visible changes, show the affected map view in both themes and include a narrow viewport when layout changes.
4. Keep credentials, downloads, releases and diagnostic captures in local storage. Small synthetic regression fixtures belong under `fixtures/`.

Report vulnerabilities using [SECURITY.md](SECURITY.md).

## Checks

| Change | Commands |
| --- | --- |
| Any change | `make check` |
| Java, SQL or pipeline | `./mvnw -B verify`. For database tests, run `make setup && make up` followed by `make test-java` |
| Angular, TypeScript or CSS | `npm --prefix web ci`, `npm --prefix web run format`, `npm --prefix web test` |
| Browser behavior | Run `npx playwright install chromium` from `web/` once, then `make e2e-smoke` from the root |

Publishing regression tests run locally with a mock GitHub destination and disposable source snapshots:

```bash
scripts/test-public-export.sh
scripts/test-release-notes.sh
scripts/test-release-zip.sh
scripts/test-site-promotion.sh
scripts/test-doc-refs.sh
node --test web/scripts/assemble-site.test.mjs web/scripts/share-previews.test.mjs
```

Install web dependencies before `make check` to make Prettier available. The check also uses Docker for repository guards. Java integration tests report skips when the database or real fixture inputs are absent. State those skips in the pull request. The browser suite uses synthetic releases on a fresh checkout and exercises installed editions when available.

GitHub Actions runs the web unit tests, grid parity tests, production build and mock Playwright smoke tests. On local hardware, run the full `make e2e` with the required editions installed before release. After assembling the public site with `scripts/build-site.sh`, run `ATLAS_E2E_PUBLIC=1 make e2e` as part of the same [local release gate](docs/development.md#local-browser-release-gate).

Run `make clean-procs` to recover an interrupted local build or test.

## Releases

Tag app and site releases `vX.Y.Z` using [SemVer](https://semver.org/spec/v2.0.0.html).
Bump major for incompatible changes to public interfaces, minor for compatible features, and patch
for compatible fixes. Bundle routine changes for the next release and reserve hotfixes for real
regressions. Keep data editions as separate GitHub releases with their ODbL ZIPs. App notes name
the edition shipped by the site.

1. Move the changes from **Unreleased** into a dated version in [CHANGELOG.md](CHANGELOG.md) and
   merge it. Run the [local batch gate](docs/development.md#local-browser-release-gate) on the candidate
   and confirm CI on `main`. Use inline Markdown links for repository docs and preview the notes
   with `bash scripts/release-notes.sh X.Y.Z`. Update the README's download link if the default
   edition changes.
2. Deploy the verified site locally following [Upload and deploy](docs/development.md#upload-and-deploy).
3. Tag the corresponding commit reachable from `main` in the public repository and push the
   `vX.Y.Z` tag there. The [release workflow](.github/workflows/release.yml) validates the tag
   and changelog, reruns CI on the tagged commit, and publishes the notes as the latest GitHub release.

## Style and contracts

- Use Java 25 and the Maven wrapper. Keep `atlas-core` framework-free. Use Jackson 3 in `atlas-cli` and put country-specific production logic in country modules or world configuration.
- Run Prettier for web changes. Maintain the German and English strings together when changing UI copy.
- Write Bash scripts with `#!/usr/bin/env bash` and `set -euo pipefail`. Run `make shellcheck`. Use the documented non-default ports and check availability before starting services.
- Use the pre-commit hook installed by `make setup`. Consult the [licence table](README.md#licences) before adding assets or fixtures.

Discuss changes to the [grid](docs/grid.md) or [release format](docs/release-format.md) before implementing them. A grid proposal needs maintainer agreement and matching Java, TypeScript and SQL behavior, verified against shared vectors. For release-format changes, coordinate the publisher, verifier, web reader and conformance fixtures. Bump `formatVersion` for incompatible changes and describe the compatibility or migration plan. Propose additions to the existing version as optional fields when older readers can still open the release.
