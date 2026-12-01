# Atlas4X repository conventions

Read [CONTRIBUTING.md](CONTRIBUTING.md) for setup, style, checks and the grid and release change process.
The [architecture](docs/ARCHITECTURE.md), [grid specification](docs/grid.md) and
[release contract](docs/release-format.md) describe the system.

- Use Java 25, the Maven wrapper, Quarkus and Picocli for the CLI, Jackson 3 for Java JSON/YAML,
  and Angular 22 for the web app. Keep `atlas-core` framework-free. Verify new dependency versions
  against their upstream registry and pin stable versions.
- Scope changes to the task and update the affected README and docs. Keep raw and generated data,
  secrets and local evidence out of Git. Use the pre-commit hook and work on a branch.
- Keep the Java, TypeScript and SQL grid implementations aligned. Coordinate grid and release-format
  changes with the maintainers. Coordinate changes to repository guards and `.gitignore` as well.
- Run `make test-java`, applicable web checks and `make check` before reporting a change. Report
  the commands, results and any skipped checks.
