-- Atlas4X staging bookkeeping (schema "meta", created by Flyway). Written by `atlas stage`.
-- stage_run: one row per `atlas stage` invocation. source_snapshot: one row per staged source and run, with the
-- pinned raw inputs (from worlds/<world>.lock.json) and the per-table report.

CREATE TABLE stage_run (
    id            bigserial PRIMARY KEY,
    world         text        NOT NULL,
    sources       text[]      NOT NULL,
    atlas_version text        NOT NULL,
    started_at    timestamptz NOT NULL DEFAULT now(),
    finished_at   timestamptz,
    status        text        NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'ok', 'failed')),
    message       text
);

CREATE TABLE source_snapshot (
    id           bigserial PRIMARY KEY,
    stage_run_id bigint      NOT NULL REFERENCES stage_run (id) ON DELETE CASCADE,
    world        text        NOT NULL,
    source_id    text        NOT NULL,
    schema_name  text        NOT NULL,
    status       text        NOT NULL CHECK (status IN ('ok', 'failed')),
    inputs       jsonb       NOT NULL,
    report       jsonb,
    message      text,
    staged_at    timestamptz NOT NULL DEFAULT now(),
    UNIQUE (stage_run_id, source_id)
);

CREATE INDEX source_snapshot_world_source ON source_snapshot (world, source_id, staged_at DESC);

-- Latest successful snapshot per world and source: what the stg_* schemas currently hold.
CREATE VIEW current_source_snapshot AS
SELECT DISTINCT ON (world, source_id) *
FROM source_snapshot
WHERE status = 'ok'
ORDER BY world, source_id, staged_at DESC, id DESC;
