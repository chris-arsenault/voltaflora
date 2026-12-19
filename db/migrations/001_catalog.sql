-- Normalized, bit-packed content catalog and Merkle-DAG component store for Voltaflora.
-- Roles, database creation, and grants are managed by the platform db-migrate service.

CREATE TABLE users (
    sub TEXT PRIMARY KEY CHECK (length(btrim(sub)) >= 1 AND length(sub) <= 128),
    handle TEXT NOT NULL UNIQUE CHECK (length(btrim(handle)) >= 1 AND length(handle) <= 80),
    display_name TEXT NOT NULL DEFAULT '' CHECK (length(display_name) <= 96),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE ref_modules (
    code SMALLINT PRIMARY KEY CHECK (code >= 0 AND code < 128),
    slug TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    family TEXT NOT NULL,
    is_builtin BOOLEAN NOT NULL DEFAULT FALSE
);

CREATE TABLE ref_sample_banks (
    code SMALLINT PRIMARY KEY CHECK (code >= 0 AND code < 64),
    slug TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    bank_group TEXT NOT NULL DEFAULT ''
);

-- Content-addressed DAG nodes. Leaf kinds (1=patch, 4=notes, 5=drums, 6=fx) store
-- raw DEFLATE VF\x01 payloads; composite kinds (0=project, 2=kit, 3=sketch) store
-- raw DEFLATE C\x01 own headers and reference child components in component_refs.
CREATE TABLE components (
    sha256 BYTEA PRIMARY KEY CHECK (octet_length(sha256) = 32),
    codec_version SMALLINT NOT NULL DEFAULT 1 CHECK (codec_version = 1),
    kind_code SMALLINT NOT NULL CHECK (kind_code BETWEEN 0 AND 6),
    own_bytes BYTEA NOT NULL CHECK (octet_length(own_bytes) > 0 AND octet_length(own_bytes) <= 262144),
    raw_size INTEGER NOT NULL CHECK (raw_size > 0 AND raw_size <= 1048576),
    packed_size INTEGER GENERATED ALWAYS AS (octet_length(own_bytes)) STORED,
    module_bits BIT(128) NOT NULL DEFAULT B'0'::bit(128),
    bank_bits BIT(64) NOT NULL DEFAULT B'0'::bit(64),
    feature_bits SMALLINT NOT NULL DEFAULT 0,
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
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_components_kind ON components(kind_code);

CREATE TABLE component_refs (
    parent_sha256 BYTEA NOT NULL REFERENCES components(sha256) ON DELETE CASCADE,
    role TEXT NOT NULL CHECK (
        role IN (
            'inst_a',
            'inst_b',
            'send_fx',
            'kit',
            'sketch',
            'kit_pad',
            'kit_bus',
            'notes_track',
            'drums_track'
        )
    ),
    slot SMALLINT NOT NULL CHECK (slot >= 0 AND slot < 256),
    child_sha256 BYTEA NOT NULL REFERENCES components(sha256) ON DELETE RESTRICT,
    PRIMARY KEY (parent_sha256, role, slot)
);

CREATE INDEX idx_component_refs_child ON component_refs(child_sha256);

CREATE TABLE component_modules (
    component_sha256 BYTEA NOT NULL REFERENCES components(sha256) ON DELETE CASCADE,
    module_code SMALLINT NOT NULL REFERENCES ref_modules(code),
    PRIMARY KEY (component_sha256, module_code)
);

CREATE INDEX idx_component_modules_code ON component_modules(module_code);

CREATE TABLE component_sample_banks (
    component_sha256 BYTEA NOT NULL REFERENCES components(sha256) ON DELETE CASCADE,
    bank_code SMALLINT NOT NULL REFERENCES ref_sample_banks(code),
    PRIMARY KEY (component_sha256, bank_code)
);

CREATE INDEX idx_component_sample_banks_code ON component_sample_banks(bank_code);

CREATE TABLE catalog_items (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    slug TEXT NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND length(slug) <= 120),
    owner_sub TEXT REFERENCES users(sub) ON DELETE SET NULL,
    kind_code SMALLINT NOT NULL CHECK (kind_code BETWEEN 0 AND 6),
    root_sha256 BYTEA NOT NULL REFERENCES components(sha256) ON DELETE RESTRICT,
    title TEXT NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 96),
    summary TEXT NOT NULL DEFAULT '' CHECK (length(summary) <= 500),
    category TEXT NOT NULL DEFAULT 'General' CHECK (length(btrim(category)) BETWEEN 1 AND 48),
    audition_style TEXT NOT NULL DEFAULT '' CHECK (length(audition_style) <= 32),
    play_hint TEXT NOT NULL DEFAULT '' CHECK (length(play_hint) <= 120),
    visibility TEXT NOT NULL DEFAULT 'private' CHECK (visibility IN ('private', 'public')),
    is_official BOOLEAN NOT NULL DEFAULT FALSE,
    sort_rank SMALLINT NOT NULL DEFAULT 100,
    search_text TEXT NOT NULL DEFAULT '',
    search_tsv TSVECTOR GENERATED ALWAYS AS (
        setweight(to_tsvector('english', coalesce(title, '')), 'A')
        || setweight(to_tsvector('english', coalesce(category, '')), 'B')
        || setweight(to_tsvector('english', coalesce(summary, '') || ' ' || coalesce(search_text, '')), 'C')
    ) STORED,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CHECK (NOT is_official OR visibility = 'public')
);

CREATE INDEX idx_catalog_items_search ON catalog_items USING gin(search_tsv);
CREATE INDEX idx_catalog_items_public_browse ON catalog_items(visibility, kind_code, is_official, sort_rank, created_at DESC);
CREATE INDEX idx_catalog_items_owner ON catalog_items(owner_sub, updated_at DESC);
CREATE INDEX idx_catalog_items_root ON catalog_items(root_sha256);

CREATE TABLE catalog_item_tags (
    item_id UUID NOT NULL REFERENCES catalog_items(id) ON DELETE CASCADE,
    tag TEXT NOT NULL CHECK (tag ~ '^[a-z0-9][a-z0-9_-]{0,31}$'),
    PRIMARY KEY (item_id, tag)
);

CREATE INDEX idx_catalog_item_tags_tag ON catalog_item_tags(tag);

CREATE TABLE user_stars (
    user_sub TEXT NOT NULL REFERENCES users(sub) ON DELETE CASCADE,
    item_id UUID NOT NULL REFERENCES catalog_items(id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (user_sub, item_id)
);

CREATE INDEX idx_user_stars_item ON user_stars(item_id);

-- Public OpenGraph view with strictly TEXT columns for og-server dynamic route rendering.
CREATE VIEW public_catalog_og AS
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
    COALESCE(u.handle, CASE WHEN i.is_official THEN 'Voltaflora' ELSE 'Community' END)::text AS author_label,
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
        WHEN c.module_count > 0 THEN ' · ' || c.module_count::text || ' modules'
        ELSE ''
    END || ' in Voltaflora')::text AS og_description
FROM catalog_items i
JOIN components c ON c.sha256 = i.root_sha256
LEFT JOIN users u ON u.sub = i.owner_sub
WHERE i.visibility = 'public';
