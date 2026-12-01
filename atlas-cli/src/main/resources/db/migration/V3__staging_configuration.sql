-- A pre-V3 generation has no recorded configuration and needs to be restaged.
ALTER TABLE staging_generation ADD COLUMN stage_config jsonb;
