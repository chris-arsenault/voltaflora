-- Rollback for 003_gzip_agent_text.sql
DELETE FROM catalog_items WHERE is_official = TRUE;
DELETE FROM component_refs WHERE parent_sha256 IN (SELECT sha256 FROM components WHERE codec_version = 2);
DELETE FROM components WHERE codec_version = 2;

DROP INDEX IF EXISTS idx_components_module_slugs;
DROP INDEX IF EXISTS idx_components_bank_slugs;
ALTER TABLE components DROP COLUMN IF EXISTS module_slugs;
ALTER TABLE components DROP COLUMN IF EXISTS bank_slugs;
ALTER TABLE components DROP CONSTRAINT IF EXISTS components_codec_version_check;
ALTER TABLE components ALTER COLUMN codec_version SET DEFAULT 1;
ALTER TABLE components ADD CONSTRAINT components_codec_version_check CHECK (codec_version = 1);

CREATE TABLE IF NOT EXISTS ref_modules (
    code SMALLINT PRIMARY KEY CHECK (code >= 0 AND code < 128),
    slug TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    family TEXT NOT NULL,
    is_builtin BOOLEAN NOT NULL DEFAULT FALSE
);

CREATE TABLE IF NOT EXISTS ref_sample_banks (
    code SMALLINT PRIMARY KEY CHECK (code >= 0 AND code < 64),
    slug TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    bank_group TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS component_modules (
    component_sha256 BYTEA NOT NULL REFERENCES components(sha256) ON DELETE CASCADE,
    module_code SMALLINT NOT NULL REFERENCES ref_modules(code),
    PRIMARY KEY (component_sha256, module_code)
);

CREATE TABLE IF NOT EXISTS component_sample_banks (
    component_sha256 BYTEA NOT NULL REFERENCES components(sha256) ON DELETE CASCADE,
    bank_code SMALLINT NOT NULL REFERENCES ref_sample_banks(code),
    PRIMARY KEY (component_sha256, bank_code)
);
