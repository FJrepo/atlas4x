# Maintaining Atlas4X

Refresh an edition when the required source snapshots, reuse terms and build inputs are
available. Label each metric with its observation period. Complete tourism seasons and
municipal boundary vintages can differ from the date of publication.

## Edition identity

Editions are immutable. Corrections never edit a published edition:

- corrected data → new facts ID;
- changed rules → new ruleset ID;
- presentation-only change → `.rN` revision.

A correction gets an **erratum** in the release notes that links the affected and the replacement edition. Details are in
[release-format.md](release-format.md).

## Municipal mergers and splits

Municipal codes (GKZ) change at the turn of the year. Before refreshing municipal data:

1. Load the dated predecessor/successor table of the municipal register.
2. Check every retired and every new GKZ against all sources.
3. Map mergers through the official concordance. Leave splits **missing** unless the publisher provides an allocation.
4. Update the expected municipality count in the stagers. It is currently a fixed check, as is the Fürstenfeld remap.

## Releasing an edition

1. Preserve the previous raw bytes and their provenance. Fetch the new inputs, stage and reconcile.
2. Derive the default rules edition. Publish facts, local rules and public rules, and verify
   the public edition with `--strict` against its publishing database.
3. Compare the edition with its predecessor. Inspect changed totals, unmatched municipal codes,
   missing versus zero values, Vienna commuting and the joint Obertauern tourism report.
4. If serving voices, regenerate the pack to match the published text.
5. Assemble the site with the list of retained public editions. The build verifies the assembled
   release directories and freshly extracted database ZIPs before promoting the public alias.
6. Upload the ZIP assets, deploy the site, then test the downloads and a pinned map link.

See [publishing](development.md#publishing) for commands.

## Shared links and old editions

The Share button copies links that pin the resolved edition. Keep every launched public edition's files addressable after the next
deployment. Old links must keep working, and the archive lists the retained editions. Test one retained link with the new client.

The site builds preview cards for Wien, the Wiener Riesenrad viewshed and Population in both languages.
`/s/index.json` maps each preview edition key to its full immutable ID, including the ruleset and
revision, and records the SHA-256 of its verified manifest. Every card directory contains an
`index.html` and a `card.png`. Pages serves the directory
URL as the canonical address. Metadata and the **Open map** link work with JavaScript disabled.
The preview action shares the canonical target. Use the regular Share action to include camera,
selection and other current settings. [Cloudflare Pages route matching](https://developers.cloudflare.com/pages/configuration/serving-pages/#route-matching)

Keep a snapshot of the complete Pages directory with each deployment. Pass it as
`--previous-site DIR`. Repeat `--launched EDITION_ID` for every previous edition to retain,
including the current edition on a rebuild. Use `--retire EDITION_ID` to remove one deliberately.
Retention verifies original release bytes, ZIP digest and per-edition source provenance.
Retained previews keep their URLs and PNGs. The builder upgrades older HTML credits once to add
source and licence links. Use the same `--public-origin` because those pages embed their canonical
and image URLs.

The Pages assembler gives hashed Angular bundles and files under each edition
directory a one-year immutable cache lifetime. Publication binds the edition ID
to its manifest and complete file inventory. Changed bytes require a new ID,
including a release revision for presentation-only changes. The root document,
alias, catalogue and share index revalidate so a returning visitor can discover
the new edition.

## Database download (ODbL)

The site serves a redirect from `/releases/<edition>.zip` to the verified release asset.
Save the downloaded asset as `atlas4x-odbl.zip` beside `<edition>.zip.sha256`. From that directory,
run `sha256sum -c "<edition>.zip.sha256"`. The uploader compares the public snapshot's `SOURCE_COMMIT`
with the original site build record for that edition and ZIP digest before changing the remote release.
Use the full commit SHA from the public source repository for that edition:

```bash
ATLAS_PUBLIC_COMMIT="$public_source_sha" scripts/release-zip.sh upload OWNER/REPO "$edition"
```

## Sources and software

Check the [registry](../sources.yaml) and [audit](sources-audit.md) before refreshing an
input. Check an actual downloaded file as well as its HTTP status. Keep the last audited
pin and its reference period if an upstream source becomes unavailable. Review changes
to access, attribution or reuse terms before publishing the affected data.

Review dependency changes against the Java, PostGIS and browser checks. Run the packaging
tests when changing publication. Report security issues through [SECURITY.md](../SECURITY.md).

## After deployment

Open the public alias and a retained deep link. Check that the edition and legend load.
Visit a static preview, load its image, and follow its map link. Run
`scripts/release-zip.sh check https://your-atlas.example` against the deployed origin
to check the anonymous download and checksum.

## Backups and recovery

Keep digest-addressed copies of mutable upstream downloads, provenance, source locks,
world definitions, relief bundles, voice packs and served artifacts. Keep a versioned
copy away from the build machine. When the storage or build process changes, restore
one edition and verify its files against the saved manifest before relying on the backup.

Data error reports should identify the edition, place, observation period and source.
See [CONTRIBUTING.md](../CONTRIBUTING.md) for the issue and review workflow.
