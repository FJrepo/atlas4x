# Atlas4X — `make` (or `make help`) lists the targets.
SHELL := /usr/bin/env bash
.SHELLFLAGS := -euo pipefail -c
.DEFAULT_GOAL := help

MVNW := ./mvnw -B
NPM_WEB := npm --prefix web

.PHONY: help setup doctor start stop status up down psql build test test-java test-web web mock e2e e2e-gpu e2e-smoke check shellcheck clean fixture at \
	web-deps clean-procs first-map-site first-map-bench first-map-screens

help: ## Show this help
	@echo "Atlas4X make targets:"
	@awk 'BEGIN { FS = ":.*## " } /^[a-zA-Z0-9_-]+:.*## / { printf "  %-11s %s\n", $$1, $$2 }' $(MAKEFILE_LIST)
	@echo
	@echo "Quick start: make setup && make mock && make web"
	@echo 'Worktree env: atlas_env="$$(scripts/worktree-env.sh)" && eval "$$atlas_env"'

setup: ## One-time setup: .env (random DB password), ~/.cache/atlas4x, git hooks
	@scripts/setup.sh

doctor: ## Check Java 25, Maven wrapper, Node, Docker, ports, disk, cache, setup
	@scripts/doctor.sh

start: ## Start the local stack: Docker (if needed), PostGIS and the web dev server; prints the map URL
	@scripts/stack.sh start

stop: ## Stop the web dev server; keep PostGIS if there are linked worktrees or other databases in use (FORCE=1 to override)
	@scripts/stack.sh stop $(if $(filter 1,$(FORCE)),--force,)

status: ## Show what runs: Docker, PostGIS (+ DBs in use), web server, releases, worktrees
	@scripts/stack.sh status

up: ## Start the shared PostGIS (127.0.0.1:47321), wait until healthy, create this worktree's DB
	@scripts/dev-up.sh

down: ## Stop the shared PostGIS when other worktrees and clients are absent (FORCE=1 to override)
	@scripts/dev-down.sh $(if $(filter 1,$(FORCE)),--force,)

psql: ## Open psql on this worktree's database
	@scripts/psql.sh

build: web-deps ## Build Java (skip tests) and the web app
	scripts/test-run.sh maven $(MVNW) -DskipTests package
	scripts/test-run.sh build $(NPM_WEB) run build

fixture: ## Build the CLI, then fetch (cached) and stage the fixture world into this worktree's DB
	$(MVNW) -q -DskipTests package
	scripts/atlas.sh fetch --world fixture
	scripts/atlas.sh stage --world fixture

at: ## Build and publish the local Austria world from the pinned source data
	$(MVNW) -q -DskipTests package
	scripts/atlas.sh fetch --world at
	scripts/atlas.sh stage --world at
	scripts/atlas.sh reconcile --world at
	scripts/atlas.sh derive --world at --ruleset default
	scripts/atlas.sh publish --world at
	scripts/atlas.sh publish --world at --ruleset default

test: test-java ## Run all tests: Java, then web
	$(MAKE) --no-print-directory test-web

test-java: ## Java build + tests with the worktree database and a skip summary
	@atlas_env="$$(scripts/worktree-env.sh)" || exit $$?; \
	eval "$$atlas_env"; \
	scripts/test-run.sh maven $(MVNW) -Dstyle.color=never verify | awk '\
		{ print; fflush() } \
		/Tests run: .*Skipped: .* -- in / { \
			classes++; \
			line = $$0; sub(/^.*Skipped: /, "", line); \
			if (line + 0 > 0) { \
				count = line + 0; sub(/^.* -- in /, "", line); \
				skipped[++n] = line " (" count " skipped)"; \
			} \
		} \
		END { \
			if (n > 0) { \
				printf "\nWARNING: %d Java test classes reported skips (including any PostGIS skips):\n", n; \
				for (i = 1; i <= n; i++) print "  " skipped[i]; \
			} else if (classes > 0) print "\nJava test skip summary: no classes reported skips."; \
			else print "\nWARNING: Java test skip summary unavailable (no class results)."; \
		}'

test-web: web-deps ## Web unit tests (npm --prefix web test)
	scripts/test-run.sh test-web $(NPM_WEB) test

web: web-deps ## Angular dev server on this worktree's port (ATLAS_WEB_PORT overrides)
	@port="$$(scripts/worktree-env.sh --web-port)" || exit 1; \
	$(NPM_WEB) start -- --port "$$port"

mock: web-deps ## Generate the mock release for the web app (npm run mock-release)
	$(NPM_WEB) run mock-release

e2e: web-deps ## Playwright end-to-end tests (npm run e2e)
	$(NPM_WEB) run e2e

e2e-gpu: web-deps ## Local Playwright with isolated NVIDIA WebGL and SwiftShader pixel checks
	@scripts/e2e-gpu.sh

e2e-smoke: web-deps ## Playwright smoke tests with mock editions (npm run e2e-smoke)
	$(NPM_WEB) run e2e-smoke

clean-procs: ## Stop owned test and build processes for this worktree
	@scripts/test-run.sh clean

check: ## Repository guards + web formatting + shellcheck + script tests
	@scripts/check-repo.sh
	@scripts/test-check-local-paths.sh
	@scripts/check-format.sh
	@scripts/shellcheck.sh
	@scripts/test-release-notes.sh
	@python3 scripts/test-e2e-gpu.py

shellcheck: ## Lint the Bash scripts with the pinned shellcheck image
	@scripts/shellcheck.sh

clean: ## Remove build outputs (Maven target/, web dist/). Never touches data/ or the database
	$(MVNW) -q clean
	rm -rf web/dist web/.angular/cache

web-deps:
	@if [[ ! -d web/node_modules ]]; then $(NPM_WEB) ci; fi

BENCH_SITE ?= data/bytes/site
BENCH_OUT ?= data/bytes/measurement
BENCH_RUNS ?= 9

first-map-site: web-deps ## Assemble a benchmark copy of the public edition (use a fresh BENCH_SITE)
	timeout 3600 scripts/test-run.sh build scripts/first-map-site.sh "$(BENCH_SITE)"

first-map-bench: web-deps ## Measure the assembled public site in Chromium
	timeout 3600 node web/scripts/first-map-bench.mjs --site "$(BENCH_SITE)" --out "$(BENCH_OUT)" --runs "$(BENCH_RUNS)"

first-map-screens: web-deps ## Capture the settled first-map screenshot matrix
	timeout 3600 node web/scripts/first-map-bench.mjs --screens --site "$(BENCH_SITE)" --out "$(BENCH_OUT)"
