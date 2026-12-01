# Atlas4X CLI

Build the CLI with `./mvnw -B -DskipTests package` from the repository root. Use
`scripts/atlas.sh --help` to list commands and [the pipeline guide](../docs/pipeline.md) to prepare staged facts.

## Staging and concurrent builds

`stage` checks the world's fetch plan against its lock and sweeps interrupted generations. Reconcile
requires the current stager version and upstream generations. Reconcile and derive lock their destination schema
exclusively, and publish and database verification take a shared read lock.

`publish --register` serializes registry updates across output directories using
`worlds/.facts-registry.json.lock`. The installer saves the registry after the release and its metadata are in place.
The installer and `verify --strict` reject mismatched hashes, malformed hashes and unreadable listed files. Stage the
updated `worlds/facts-registry.json` when recording a new facts ID.

`verify --rebuild` uses a unique schema and raster scratch directory for each run. It removes its scratch
schema and directory after verification, including the rebuilt release files. Pass `--keep` to retain them.
Run database-backed verification in the database that published the edition.

## Publish the default Austria edition

With the locked inputs staged, run:

```bash
scripts/atlas.sh reconcile --world at
scripts/atlas.sh derive --world at --ruleset default
scripts/atlas.sh publish --world at --ruleset default
scripts/atlas.sh verify --release at --rebuild --strict
```

The local alias resolves to `at-2026.16+rules-0.4.1.r3`. Use `--audience public` on publish
to run the licence gate and install the public edition under `at-public`. The same commands
accept `fixture` and `fixture-at` as world names. Inspect a hex with
`scripts/atlas.sh inspect --release fixture --place Bregenz`.

See the [release contract](../docs/release-format.md) for lake geometry, relief inventories and
yield traces, and the [publication guide](../docs/development.md#publishing) for site assembly.
