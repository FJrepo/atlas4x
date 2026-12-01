-- Staging generations (docs/pipeline.md, "Stage"). `atlas stage` builds every source into a NEW schema
-- stg_<source>__g<id> and raster directory data/staging/<world>/generations/<source>__g<id>/ and activates it only after
-- success: the stable schema stg_<source> then holds one view per table of that generation (switched in one
-- transaction). A failed or interrupted stage never touches the active generation. Each snapshot records its
-- generation; reconcile activates exactly the generations of its snapshots and holds a shared advisory lock while it
-- reads them (activation takes the exclusive lock).

CREATE TABLE staging_generation (
    id           bigserial PRIMARY KEY,
    world        text        NOT NULL,
    source_id    text        NOT NULL,
    schema_name  text        UNIQUE,
    raster_dir   text,
    input_digest text        NOT NULL,
    stage_run_id bigint      REFERENCES stage_run (id) ON DELETE SET NULL,
    status       text        NOT NULL DEFAULT 'building'
                             CHECK (status IN ('building', 'ready', 'failed', 'dropped')),
    created_at   timestamptz NOT NULL DEFAULT now(),
    finished_at  timestamptz
);

CREATE INDEX staging_generation_world_source ON staging_generation (world, source_id, id DESC);

-- The generation that stg_<source> currently shows (one per source and database).
CREATE TABLE active_generation (
    source_id     text        PRIMARY KEY,
    generation_id bigint      NOT NULL REFERENCES staging_generation (id),
    activated_at  timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE source_snapshot ADD COLUMN generation_id bigint REFERENCES staging_generation (id);

-- Snapshots from before generations have no generation_id: reconcile asks to re-stage them.
CREATE OR REPLACE VIEW current_source_snapshot AS
SELECT DISTINCT ON (world, source_id) *
FROM source_snapshot
WHERE status = 'ok'
ORDER BY world, source_id, staged_at DESC, id DESC;
