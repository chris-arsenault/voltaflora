-- Store documents once, as plain text.
--
-- An item owns one document. A project owns one more document for each of its
-- instruments, send effects, sequence and kit, and keeps only its own session
-- lines. The old components are gzipped, which SQL cannot read, so the API
-- copies them into this table when it starts. Until migration 011 or later
-- removes them, the old tables stay as they are.

CREATE TABLE documents (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    item_id UUID UNIQUE REFERENCES catalog_items(id) ON DELETE CASCADE,
    project_id UUID REFERENCES documents(id) ON DELETE CASCADE,
    part TEXT CHECK (part ~ '^(instrument-[1-4](-b)?|send-[abc]|sketch|kit)$'),
    kind_code SMALLINT NOT NULL CHECK (kind_code BETWEEN 0 AND 6),
    name TEXT NOT NULL,
    body TEXT NOT NULL CHECK (octet_length(body) <= 1048576),
    text_size INTEGER NOT NULL DEFAULT 0,
    module_slugs TEXT[] NOT NULL DEFAULT '{}',
    bank_slugs TEXT[] NOT NULL DEFAULT '{}',
    instrument_count SMALLINT NOT NULL DEFAULT 0,
    voice_count SMALLINT NOT NULL DEFAULT 0,
    module_count SMALLINT NOT NULL DEFAULT 0,
    wire_count SMALLINT NOT NULL DEFAULT 0,
    mod_count SMALLINT NOT NULL DEFAULT 0,
    pad_count SMALLINT NOT NULL DEFAULT 0,
    bars SMALLINT NOT NULL DEFAULT 0,
    bpm_x100 INTEGER NOT NULL DEFAULT 0,
    meter_packed SMALLINT NOT NULL DEFAULT 0,
    note_count INTEGER NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    -- A document belongs to an item, or is a named part of a project.
    CHECK ((item_id IS NULL) <> (project_id IS NULL)),
    CHECK ((project_id IS NULL) = (part IS NULL)),
    UNIQUE (project_id, part)
);

CREATE INDEX idx_documents_module_slugs ON documents USING gin(module_slugs);
CREATE INDEX idx_documents_bank_slugs ON documents USING gin(bank_slugs);

-- Items saved from now on have no component.
ALTER TABLE catalog_items ALTER COLUMN root_sha256 DROP NOT NULL;

CREATE OR REPLACE VIEW public_catalog_og AS
SELECT
    i.slug::text AS slug,
    i.title::text AS title,
    (CASE i.kind_code
        WHEN 0 THEN 'Project'
        WHEN 1 THEN 'Patch'
        WHEN 2 THEN 'Kit'
        WHEN 3 THEN 'Sequence'
        WHEN 4 THEN 'Notes'
        WHEN 5 THEN 'Drums'
        WHEN 6 THEN 'Effect'
        ELSE 'Sound'
    END)::text AS kind_label,
    (CASE
        WHEN i.is_official THEN 'Voltaflora'
        ELSE COALESCE(u.handle, 'Community')
    END)::text AS author_label,
    (CASE
        WHEN length(btrim(i.summary)) > 0 THEN i.summary || ' · '
        ELSE ''
    END || (CASE i.kind_code
        WHEN 0 THEN 'Project'
        WHEN 1 THEN 'Patch'
        WHEN 2 THEN 'Kit'
        WHEN 3 THEN 'Sequence'
        WHEN 4 THEN 'Notes'
        WHEN 5 THEN 'Drums'
        WHEN 6 THEN 'Effect'
        ELSE 'Sound'
    END) || CASE
        WHEN d.module_count > 0 THEN ' · ' || d.module_count::text || ' modules'
        ELSE ''
    END || ' in Voltaflora')::text AS og_description
FROM catalog_items i
LEFT JOIN documents d ON d.item_id = i.id
LEFT JOIN users u ON u.sub = i.owner_sub
WHERE i.visibility IN ('link', 'public');
